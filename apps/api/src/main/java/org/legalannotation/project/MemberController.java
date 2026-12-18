package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import org.legalannotation.auth.ProjectRoles;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}/members")
class MemberController {
    record Member(UUID user_id, String login, List<String> capabilities) {}
    private final JdbcClient db;
    private final ProjectAccess access;

    MemberController(JdbcClient db, ProjectAccess access) {
        this.db = db;
        this.access = access;
    }

    @GetMapping
    Page<Member> members(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        access.member(project).requireManager();
        var query = db.sql("""
                SELECT u.id, u.login, m.can_manage, m.can_annotate, m.can_review, m.can_export, m.can_teach, m.can_publish_examples
                FROM project_members m JOIN users u ON u.id=m.user_id
                WHERE m.project_id=:project AND u.enabled AND m.active
                ORDER BY u.login, u.id LIMIT :size OFFSET :skip
                """).param("project", project);
        return page.fetch(query, MemberController::read);
    }

    private static Member read(ResultSet row, int index) throws SQLException {
        return new Member(row.getObject("id", UUID.class), row.getString("login"), ProjectRoles.read(row));
    }

    @PutMapping
    @Transactional
    Member change(@PathVariable UUID project, @RequestBody JsonNode input) {
        var actor = access.manager(project);
        Inputs.fields(input, "login", "previous", "capabilities");
        var login = Inputs.text(input.get("login"), 120);
        var previous = roles(input.get("previous"));
        var next = roles(input.get("capabilities"));
        var target = findAccount(project, login);
        var current = Set.copyOf(target.capabilities());
        if (current.equals(next)) return target;
        if (!current.equals(previous)) throw ProjectError.conflict("权限已变动，请刷新成员列表。");
        if (removesManager(current, next)) {
            requireAnotherManager(project, target.user_id());
        }
        save(project, target.user_id(), next);
        access.audit(actor, null, next.isEmpty() ? "MEMBER_REVOKED" : "MEMBER_CHANGED",
                Map.of("user_id", target.user_id(), "before", current, "after", next));
        return new Member(target.user_id(), target.login(), List.copyOf(next));
    }

    private boolean validRole(JsonNode value) {
        return value.isString() && ProjectRoles.NAMES.contains(value.asString());
    }

    private boolean removesManager(Set<String> before, Set<String> after) {
        return before.contains("MANAGE_WORK") && !after.contains("MANAGE_WORK");
    }

    private Set<String> roles(JsonNode node) {
        if (!node.isArray()) throw ProjectError.malformed();
        var roles = new java.util.HashSet<String>();
        for (var role : node) {
            if (!validRole(role) || !roles.add(role.asString())) {
                throw ProjectError.malformed();
            }
        }
        return roles;
    }

    // 新增成员只接受完整账号，不能浏览项目外的用户列表。
    private Member findAccount(UUID project, String login) {
        return db.sql("""
                SELECT u.id, u.login, m.can_manage, m.can_annotate, m.can_review, m.can_export, m.can_teach, m.can_publish_examples
                FROM users u LEFT JOIN project_members m ON m.user_id=u.id AND m.project_id=? AND m.active
                WHERE u.enabled AND u.password_hash<>'!' AND u.login=lower(?)
                """).param(project).param(login).query(MemberController::read)
                .optional().orElseThrow(() -> ProjectError.invalid("请核对目标账号是否可用。"));
    }

    private void requireAnotherManager(UUID project, UUID target) {
        boolean another = db.sql("""
                SELECT EXISTS(SELECT FROM project_members m JOIN users u ON u.id=m.user_id
                  WHERE project_id=? AND user_id<>? AND active AND can_manage AND u.enabled AND u.password_hash<>'!')
                """).param(project).param(target).query(Boolean.class).single();
        if (!another) throw ProjectError.conflict("项目必须保留至少一位可用的负责人。");
    }

    private void save(UUID project, UUID user, Set<String> roles) {
        db.sql("""
                INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples)
                VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,user_id) DO UPDATE SET
                active=excluded.active, can_manage=excluded.can_manage,
                can_annotate=excluded.can_annotate, can_review=excluded.can_review, can_export=excluded.can_export,
                can_teach=excluded.can_teach, can_publish_examples=excluded.can_publish_examples
                """).param(project).param(user).param(!roles.isEmpty()).param(roles.contains("MANAGE_WORK"))
                .param(roles.contains("ANNOTATE")).param(roles.contains("LEAD_REVIEW")).param(roles.contains("EXPORT"))
                .param(roles.contains("TEACH")).param(roles.contains("PUBLISH_EXAMPLES")).update();
    }
}
