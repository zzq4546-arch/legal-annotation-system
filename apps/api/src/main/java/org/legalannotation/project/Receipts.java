package org.legalannotation.project;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;

@Service
class Receipts {
    record Request(Actor actor, String action, String key, byte[] digest) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    Receipts(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    static byte[] sha256(byte[] data) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(data);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    // 调用方先获取项目写锁，指纹只取规范化后的业务字段，不含 CSRF 或 multipart 边界。
    Request request(Actor actor, String action, String key, Object input) {
        if (key.isBlank() || key.length() > 128) throw ProjectError.malformed();
        return new Request(actor, action, key, sha256(json.writeValueAsBytes(input)));
    }

    <T> Optional<T> previous(Request request, Class<T> type) {
        return db.sql("""
                SELECT digest, result FROM operation_receipts
                WHERE project_id=? AND actor_id=? AND operation=? AND request_key=?
                """).param(request.actor().project()).param(request.actor().user())
                .param(request.action()).param(request.key()).query((row, index) -> {
                    if (!MessageDigest.isEqual(row.getBytes("digest"), request.digest())) {
                        throw new ProjectError(409, "IDEMPOTENCY_KEY_REUSED", "该请求编号已用于其他内容。");
                    }
                    return json.readValue(row.getString("result"), type);
                }).optional();
    }

    void save(Request request, Object result) {
        db.sql("""
                INSERT INTO operation_receipts(project_id, actor_id, operation, request_key, digest, result)
                VALUES (?, ?, ?, ?, ?, ?::jsonb)
                """).param(request.actor().project()).param(request.actor().user())
                .param(request.action()).param(request.key()).param(request.digest())
                .param(json.writeValueAsString(result)).update();
    }
}
