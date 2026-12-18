package org.legalannotation.project;

import java.security.MessageDigest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.Receipts.Request;
import org.legalannotation.project.Reviews.Review;

@Repository
class FinalResults {
    record Result(UUID result_id, UUID work_item_id, UUID review_id, long review_revision,
                  String input_sha256, UUID signed_by, String signed_at, String stage) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    FinalResults(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    private Result row(ResultSet r, int index) throws SQLException {
        return new Result(r.getObject("id",UUID.class),r.getObject("work_item_id",UUID.class),
                r.getObject("review_id",UUID.class),r.getLong("review_revision"),
                HexFormat.of().formatHex(r.getBytes("input_sha256")),r.getObject("signed_by",UUID.class),
                r.getTimestamp("signed_at").toInstant().toString(),"FINALIZED");
    }

    private static final String READ = """
            SELECT id,work_item_id,review_id,review_revision,input_sha256,signed_by,signed_at
            FROM final_results
            """;

    Result get(Actor actor, UUID id) {
        return db.sql(READ + " WHERE project_id=? AND id=? AND (? OR (signed_by=? AND ?))")
                .param(actor.project()).param(id).param(actor.manager() || actor.exporter()).param(actor.user()).param(actor.reviewer())
                .query(this::row).optional().orElseThrow(ProjectError::missing);
    }

    Optional<Result> existing(UUID work) {
        return db.sql(READ + " WHERE work_item_id=?").param(work).query(this::row).optional();
    }

    // 回执按轮次和签发人隔离。不同键可指向同一结果，旧键不得换用其他修订或输入。
    boolean repeated(Request request, UUID work) {
        var digest = db.sql("""
                SELECT request_sha256 FROM finalize_requests
                WHERE project_id=? AND work_item_id=? AND actor_id=? AND idempotency_key=?
                """).param(request.actor().project()).param(work).param(request.actor().user()).param(request.key())
                .query((r,i) -> r.getBytes(1)).optional();
        if (digest.isEmpty()) return false;
        if (!MessageDigest.isEqual(digest.get(),request.digest())) {
            throw new ProjectError(409,"IDEMPOTENCY_KEY_REUSED","该签发请求编号已用于其他内容。");
        }
        return true;
    }

    void remember(Request request, Result result) {
        db.sql("""
                INSERT INTO finalize_requests(project_id,work_item_id,actor_id,idempotency_key,request_sha256,result_id)
                VALUES (?,?,?,?,?,?)
                """).param(request.actor().project()).param(result.work_item_id()).param(request.actor().user())
                .param(request.key()).param(request.digest()).param(result.result_id()).update();
    }

    // 从同一锁定修订复制图和布局。映射以来源提交 ID 为首层键，与图一起计算内容摘要。
    Result freeze(Actor actor, Review review) {
        String mapping = json.writeValueAsString(review.sourceMap());
        db.sql("""
                INSERT INTO final_results(project_id,work_item_id,review_id,review_revision,input_sha256,
                                          graph,layout,source_map,content_sha256,signed_by)
                SELECT project_id,work_item_id,id,revision,input_sha256,candidate,layout,mapping,
                    sha256(convert_to(jsonb_build_array(candidate,layout,mapping)::text,'UTF8')),?
                FROM reviews CROSS JOIN (SELECT ?::jsonb AS mapping) m WHERE id=? AND revision=?
                """).param(actor.user()).param(mapping).param(review.review_id()).param(review.revision()).update();
        db.sql("UPDATE reviews SET status='SIGNED' WHERE id=?").param(review.review_id()).update();
        db.sql("UPDATE work_items SET stage='FINALIZED' WHERE id=?").param(review.work_item_id()).update();
        return existing(review.work_item_id()).orElseThrow();
    }
}
