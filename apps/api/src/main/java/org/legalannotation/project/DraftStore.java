package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
class DraftStore {
    record Draft(UUID progress_id, long revision, JsonNode graph, JsonNode layout, OffsetDateTime updated_at) {
        String tag() {
            return new DraftTag(progress_id, revision).header();
        }
    }

    private final JdbcClient db;
    private final ObjectMapper json;

    DraftStore(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    // true 将身份限制在这一次数据库事务里。连接回到连接池后不能沿用上一个人的身份。
    void identify(ProjectAccess.Actor actor) {
        db.sql("""
                SELECT set_config('annotation.project_id', ?, true),
                       set_config('annotation.actor_id', ?, true)
                """).param(actor.project().toString()).param(actor.user().toString())
                .query((row, i) -> true).single();
    }

    Draft read(UUID progress) {
        return db.sql("SELECT * FROM drafts WHERE progress_id=?").param(progress)
                .query(this::draft).optional().orElseThrow(() ->
                        new ProjectError(404, "DRAFT_NOT_CREATED", "当前尝试还没有保存过。"));
    }

    Optional<Draft> create(UUID progress, DraftEdit edit) {
        return db.sql("""
                INSERT INTO drafts(progress_id, payload, layout) VALUES (?, ?::jsonb, ?::jsonb)
                ON CONFLICT (progress_id) DO NOTHING RETURNING revision, updated_at
                """).param(progress).param(edit.graph().toString()).param(edit.layout().toString())
                .query((row, i) -> saved(row, progress, edit)).optional();
    }

    // 把检查修订和更新放进同一句 SQL。没有匹配行就不改动任何内容，交由调用方报告冲突。
    Optional<Draft> update(UUID progress, DraftTag expected, DraftEdit edit) {
        if (!expected.progress().equals(progress)) return Optional.empty();
        return db.sql("""
                UPDATE drafts SET payload=?::jsonb, layout=?::jsonb,
                    revision=revision+1, updated_at=clock_timestamp()
                WHERE progress_id=? AND revision=? RETURNING revision, updated_at
                """).param(edit.graph().toString()).param(edit.layout().toString())
                .param(progress).param(expected.revision())
                .query((row, i) -> saved(row, progress, edit)).optional();
    }

    // 数据库只生成修订号和时间，图和布局已由服务端校验，原样写入。
    // 仅在写入命中时复用这次请求的内容，避免在事务内回传、解析整份 JSONB。
    private Draft saved(ResultSet row, UUID progress, DraftEdit edit) throws SQLException {
        return new Draft(progress, row.getLong("revision"), edit.graph(), edit.layout(),
                row.getObject("updated_at", OffsetDateTime.class));
    }

    private Draft draft(ResultSet row, int index) throws SQLException {
        return new Draft(row.getObject("progress_id", UUID.class), row.getLong("revision"),
                json.readTree(row.getString("payload")), json.readTree(row.getString("layout")),
                row.getObject("updated_at", OffsetDateTime.class));
    }
}
