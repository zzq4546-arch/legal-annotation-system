package org.legalannotation.auth;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
public class Accounts implements AuthenticationManager {
    public record Identity(UUID id, String login, long version) {}
    record Project(UUID project_id, String name, String status, List<String> capabilities) {}
    record StudentClass(UUID class_id, String name, String teacher) {}
    record Me(UUID user_id, String login, List<Project> projects, List<StudentClass> classes,
                String display_name, String email, String school, String college, String team,
                String system_role, boolean can_create_projects, String account_status) {}
    private record Account(Identity identity, String hash, boolean enabled) {}

    private final JdbcClient jdbc;
    private final PasswordEncoder passwords;
    private final String dummyHash;

    Accounts(JdbcClient jdbc, PasswordEncoder passwords) {
        this.jdbc = jdbc;
        this.passwords = passwords;
        this.dummyHash = passwords.encode(UUID.randomUUID().toString());
    }

    private Account findAccount(String login) {
        return jdbc.sql("""
                SELECT id, login, auth_version, password_hash, enabled
                FROM users WHERE login = lower(btrim(?))
                """).param(login).query((row, index) -> {
                    var identity = new Identity(row.getObject("id", UUID.class),
                            row.getString("login"), row.getLong("auth_version"));
                    return new Account(identity, row.getString("password_hash"), row.getBoolean("enabled"));
                }).optional().orElse(null);
    }

    @Override
    public Authentication authenticate(Authentication input) {
        var account = findAccount(input.getName());
        // 未知账号也做一次密码校验，避免通过快速失败判断账号是否存在。
        String hash = account == null || account.hash().equals("!") ? dummyHash : account.hash();
        boolean matches = passwords.matches((String) input.getCredentials(), hash);
        if (!matches || account == null || !account.enabled() || account.hash().equals("!")) {
            throw new BadCredentialsException("账号或密码错误");
        }
        return UsernamePasswordAuthenticationToken.authenticated(account.identity(), null, List.of());
    }

    boolean redeem(String login, String code, String password) {
        return jdbc.sql("SELECT redeem_account_code(lower(?),sha256(convert_to(?, 'UTF8')),?)")
                .param(login).param(code).param(passwords.encode(password)).query(Boolean.class).single();
    }

    boolean valid(Identity user) {
        return jdbc.sql("SELECT EXISTS(SELECT FROM users WHERE id = ? AND enabled AND auth_version = ?)")
                .param(user.id()).param(user.version()).query(Boolean.class).single();
    }

    Me current(Identity user) {
        var projects = jdbc.sql("""
                SELECT p.id, p.name, p.status, m.can_manage, m.can_annotate, m.can_review, m.can_export, m.can_teach, m.can_publish_examples
                FROM project_members m JOIN projects p ON p.id = m.project_id
                WHERE m.user_id = ? AND m.active AND p.active AND p.status <> 'DELETED' ORDER BY p.name, p.id
                """).param(user.id()).query(Accounts::readProject).list();
        var profile = jdbc.sql("""
                SELECT display_name,email,school,college,team,system_role,can_create_projects,
                       CASE WHEN NOT enabled THEN 'DISABLED' WHEN password_hash='!' THEN 'PENDING' ELSE 'ACTIVE' END AS account_status
                FROM users WHERE id=?
                """)
                .param(user.id()).query((row, index) -> new Object[] { row.getString("display_name"), row.getString("email"),
                        row.getString("school"), row.getString("college"), row.getString("team"), row.getString("system_role"),
                        row.getBoolean("can_create_projects"), row.getString("account_status") }).single();
        return new Me(user.id(), user.login(), projects, studentClasses(user.id()), (String) profile[0], (String) profile[1],
                (String) profile[2], (String) profile[3], (String) profile[4], (String) profile[5], (Boolean) profile[6], (String) profile[7]);
    }

    // 入班不产生项目授权。学生首页只看到自己的有效班级，教师停用或失去权限时暂停展示。
    private List<StudentClass> studentClasses(UUID student) {
        return jdbc.sql("""
                SELECT c.id, c.name, t.login FROM enrollments e
                JOIN classes c ON c.id=e.class_id
                JOIN projects p ON p.id=c.project_id AND p.active
                JOIN project_members m ON m.project_id=c.project_id AND m.user_id=c.teacher_id
                JOIN users t ON t.id=c.teacher_id AND t.enabled
                WHERE e.student_id=? AND e.active AND m.active AND m.can_teach
                ORDER BY c.created_at DESC, c.id
                """).param(student).query((row, i) -> new StudentClass(row.getObject(1, UUID.class),
                        row.getString(2), row.getString(3))).list();
    }

    private static Project readProject(ResultSet row, int index) throws SQLException {
        return new Project(row.getObject("id", UUID.class), row.getString("name"), row.getString("status"), ProjectRoles.read(row));
    }

    void touchLogin(Identity user) {
        jdbc.sql("UPDATE users SET last_login_at=clock_timestamp() WHERE id=?").param(user.id()).update();
    }
}
