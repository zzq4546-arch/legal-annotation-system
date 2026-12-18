package org.legalannotation.project;

import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;

@Repository
class Submissions {
    record Snapshot(UUID submission_id, UUID assignment_id, UUID progress_id, String phase,
                    long draft_revision, JsonNode graph, JsonNode layout, OffsetDateTime submitted_at) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    Submissions(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    // 重放回执也必须仍有该分派的访问资格。退回后允许原提交者核对旧回执。
    void requireOwner(Actor actor, UUID assignment) {
        actor.requireAnnotator();
        boolean active = db.sql("""
                SELECT w.lead_valid AND w.valid_count=w.required_count
                FROM assignments a JOIN round_readiness w ON w.id=a.work_item_id
                WHERE a.id=? AND a.project_id=? AND a.user_id=? AND a.revoked_at IS NULL
                """).param(assignment).param(actor.project()).param(actor.user()).query(Boolean.class)
                .optional().orElseThrow(ProjectError::missing);
        if (!active) throw ProjectError.conflict("任务已暂停。");
    }

    Snapshot get(Actor actor, UUID id) {
        return db.sql("""
                SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
                JOIN round_readiness w ON w.id=s.work_item_id
                WHERE s.id=? AND s.project_id=? AND a.revoked_at IS NULL AND w.lead_valid AND w.valid_count=w.required_count
                  AND ((a.user_id=? AND ?) OR (w.lead_id=? AND ? AND EXISTS
                       (SELECT FROM review_inputs i WHERE i.submission_id=s.id)))
                """).param(id).param(actor.project()).param(actor.user()).param(actor.annotator())
                .param(actor.user()).param(actor.reviewer()).query((r,i) -> new Snapshot(id,
                        r.getObject("assignment_id",UUID.class),r.getObject("progress_id",UUID.class),
                        r.getString("phase"),r.getLong("draft_revision"),json.readTree(r.getString("payload")),
                        json.readTree(r.getString("layout")),r.getObject("submitted_at",OffsetDateTime.class)))
                .optional().orElseThrow(ProjectError::missing);
    }

    // 直接在数据库复制同一版 JSON。提交内容不从客户端重新接收。
    UUID freeze(DraftStore.Draft draft) {
        var id = db.sql("""
                INSERT INTO submissions(project_id,work_item_id,assignment_id,phase,progress_id,
                                        draft_revision,payload,layout,content_sha256,diagram_confirmed)
                SELECT p.project_id,p.work_item_id,p.assignment_id,p.phase,p.id,d.revision,d.payload,d.layout,
                       sha256(convert_to(jsonb_build_array(d.payload,d.layout)::text,'UTF8')),p.phase='RELATING'
                FROM phase_progress p JOIN drafts d ON d.progress_id=p.id
                WHERE p.id=? AND d.revision=? AND p.is_current AND p.state='IN_PROGRESS' RETURNING id
                """).param(draft.progress_id()).param(draft.revision()).query(UUID.class)
                .optional().orElseThrow(() -> ProjectError.conflict("当前尝试不可提交。"));
        db.sql("UPDATE phase_progress SET state='SUBMITTED' WHERE id=?").param(draft.progress_id()).update();
        return id;
    }
}
