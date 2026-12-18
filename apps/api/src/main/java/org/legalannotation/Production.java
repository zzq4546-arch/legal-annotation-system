package org.legalannotation;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.springframework.core.env.Environment;

final class Production {
    private Production() {}

    static String required(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalStateException("缺少环境变量 " + name);
        return value;
    }

    // 单机版数据库仅走回环，禁止意外回落到开发库或从连接串覆盖身份。
    static String url() {
        String url = required("LAS_JDBC");
        if (!url.matches("jdbc:postgresql://127[.]0[.]0[.]1:[0-9]{1,5}/annotation_(prod|rehearsal)"))
            throw new IllegalStateException("请使用独立的正式库或演练库");
        return url;
    }

    static void migrate() {
        Flyway.configure().dataSource(url(), "annotation_owner", required("LAS_OWNER_PASSWORD"))
                .placeholders(Map.of("appRole", "annotation_app")).cleanDisabled(true)
                .load().migrate();
    }

    static void check(Environment env) {
        if (!env.matchesProfiles("prod")) return;
        if (env.getActiveProfiles().length != 1 || !url().equals(env.getProperty("spring.datasource.url"))
                || !"annotation_app".equals(env.getProperty("spring.datasource.username"))
                || !"false".equals(env.getProperty("spring.flyway.enabled"))
                || !"true".equals(env.getProperty("server.ssl.enabled"))
                || !"true".equals(env.getProperty("server.servlet.session.cookie.secure"))
                || System.getenv("LAS_OWNER_PASSWORD") != null
                || !Files.isRegularFile(Path.of("../web/dist/index.html")))
            throw new IllegalStateException("请检查生产环境、前端构建和凭据隔离");
        required("LAS_APP_PASSWORD");
        required("LAS_TLS_PASSWORD");
    }
}
