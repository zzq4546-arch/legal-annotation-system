package org.legalannotation.auth;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.SecureRandom;
import java.sql.SQLException;
import java.util.HexFormat;
import java.util.List;
import java.util.Properties;
import java.util.UUID;

import javax.sql.DataSource;

import org.flywaydb.core.Flyway;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
@Profile("local")
class LocalAccounts implements ApplicationRunner {
    private static final List<String> LOGINS = Boolean.getBoolean("las.pilot")
            ? List.of("manager", "annotator_a", "annotator_b", "reviewer", "outsider",
                    "teacher", "student_a", "student_b")
            : List.of("manager", "annotator_a", "annotator_b", "reviewer", "outsider");
    private static final Path FILE = Path.of("../../.local/accounts.properties");
    private final Flyway flyway;
    private final PasswordEncoder passwords;

    LocalAccounts(Flyway flyway, PasswordEncoder passwords) {
        this.flyway = flyway;
        this.passwords = passwords;
    }

    @Override
    public void run(ApplicationArguments args) throws Exception {
        // 仅本机试用环境通过迁移账号初始化，运行账号没有写用户表的权限。
        var source = flyway.getConfiguration().getDataSource();
        requireLocalDatabase(source);
        var values = loadOrCreateCredentials();
        var transaction = new TransactionTemplate(new JdbcTransactionManager(source));
        transaction.executeWithoutResult(tx -> seedAccounts(JdbcClient.create(source), values));
    }

    private static void requireLocalDatabase(DataSource source) throws SQLException {
        try (var connection = source.getConnection()) {
            String url = connection.getMetaData().getURL();
            if (!url.matches("jdbc:postgresql://127\\.0\\.0\\.1:[0-9]+/annotation")) {
                throw new IllegalStateException("试用账号仅允许在本机 annotation 开发库创建");
            }
        }
    }

    private static Properties loadOrCreateCredentials() throws IOException {
        var values = new Properties();
        if (Files.notExists(FILE)) {
            var random = new SecureRandom();
            values.setProperty("project", UUID.randomUUID().toString());
            for (String login : LOGINS) {
                values.setProperty(login, HexFormat.of().formatHex(random.generateSeed(12)));
                values.setProperty(login + ".id", UUID.randomUUID().toString());
            }
            Files.createDirectories(FILE.getParent());
            try (var output = Files.newOutputStream(FILE, StandardOpenOption.CREATE_NEW)) {
                values.store(output, "Local development only");
            }
        } else {
            try (var input = Files.newInputStream(FILE)) {
                values.load(input);
            }
        }
        return values;
    }

    private void seedAccounts(JdbcClient jdbc, Properties values) {
        var project = UUID.fromString(values.getProperty("project"));
        jdbc.sql("INSERT INTO projects(id, name) VALUES (?, '法律论证试点项目') ON CONFLICT (id) DO NOTHING")
                .param(project).update();
        seedGuide(jdbc, project);
        for (String login : LOGINS) {
            var id = UUID.fromString(values.getProperty(login + ".id"));
            // 已有账号保留密码、禁用状态和权限变更，同名其他账号由唯一约束拒绝。
            if (jdbc.sql("SELECT EXISTS(SELECT FROM users WHERE id = ?)").param(id)
                    .query(Boolean.class).single()) continue;
            jdbc.sql("INSERT INTO users(id, login, password_hash) VALUES (?, ?, ?)")
                    .param(id).param(login).param(passwords.encode(values.getProperty(login))).update();
            // 教师通过负责人授权，学生仅通过班级加入，不授予研究项目权限。
            if (List.of("manager", "annotator_a", "annotator_b", "reviewer").contains(login)) {
                jdbc.sql("""
                        INSERT INTO project_members(project_id, user_id, can_manage, can_annotate, can_review)
                        VALUES (?, ?, ?, ?, ?)
                        """).param(project).param(id).param(login.equals("manager"))
                        .param(login.startsWith("annotator_")).param(login.equals("reviewer")).update();
            }
        }
    }

    private void seedGuide(JdbcClient jdbc, UUID project) {
        // 本机试点的阅读版。保留版本号和依据，重启不能替换已确认的内容。
        String content = """
                中文裁判文书说理部分法律论证结构标注与图示指南 · v1.2 试点阅读版
                本页整理首轮独立切分要点。完整示例和图示见项目负责人提供的 v1.2 修订版原件。

                一、先核对范围
                只处理已确认的裁判理由。按原文位置划分可独立判断的内容，不增补隐含前提，不改写原文，不重复使用同一区间。发现边界问题时记录疑问，保留原文版本。

                二、独立切分
                两人分别完成切分，提交前不交流彼此的答案。区间包含起点、不含终点。例 “原告已依约提供劳务，” 与 “被告应支付劳务报酬。” 分别表达事实和结论。
                双人一致性按完全相同的区间数除以较多的一方区间数计算。恰好 80% 仍须修正，严格超过 80% 后才由主裁统一切分。

                三、统一切分后再标要素
                区分个别事实 SF、一般事实 GF、个别规范 SM 和一般规范 GM。合同及合同解释按 SM-C 处理。
                争议焦点 IS、态度声明 AS、总结性陈述 SS、判决依据 JG、判决结果 JD、其他非论证成分 Non-O 均不参与关系。

                四、关系与复核
                支持 S、反对 A、组合 J、匹配 M、同一 I。嵌套关系从内到外构造，不让关系直接或间接包含自身。核对图示和来源后，由主裁主动签发。
                """;
        jdbc.sql("""
                INSERT INTO guide_versions(project_id, version, rules, rules_sha256)
                SELECT ?, 'v1.2', rules, sha256(convert_to(rules::text, 'UTF8'))
                FROM (SELECT jsonb_build_object('content', ?::text) AS rules) seed
                ON CONFLICT (project_id, version) DO NOTHING
                """).param(project).param(content).update();
    }
}
