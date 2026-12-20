package org.legalannotation.ops;

import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component("schemaHealthIndicator")
class SchemaHealth implements HealthIndicator {
    private final JdbcClient db;

    SchemaHealth(JdbcClient db) { this.db = db; }

    // 迁移由独立进程运行。漏跑或应用与数据库版本不符时拒绝报告就绪。
    @Override
    public Health health() {
        try {
            boolean ok = db.sql("SELECT success AND version='27' FROM runtime_schema")
                    .query(Boolean.class).optional().orElse(false);
            return ok ? Health.up().build() : Health.down().build();
        } catch (DataAccessException unavailable) {
            return Health.down().build();
        }
    }
}
