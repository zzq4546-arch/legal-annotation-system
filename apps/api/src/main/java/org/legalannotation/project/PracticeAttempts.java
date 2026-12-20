package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.legalannotation.auth.Accounts.Identity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
class PracticeAttempts {
    record Attempt(UUID attempt_id, UUID example_id, int attempt_no, long revision, String text,
                   JsonNode mapping, boolean manual_only, JsonNode graph, JsonNode layout, Instant submitted_at) {
        String tag() {
            return new DraftTag(attempt_id,revision).header();
        }

        void requireDraft() {
            if (submitted_at!=null) throw ProjectError.conflict("此练习已经提交，请从历史记录查看。");
        }

        void verify(DraftTag expected) {
            // 交卷也推进一个修订。只有当初提交的版本才是等价重试。
            long saved = submitted_at==null ? revision : revision-1;
            if (!attempt_id.equals(expected.progress()) || saved!=expected.revision()) throw conflict();
        }
    }

    record Source(UUID example, String text, Integer retryLimit, boolean open, JsonNode starter) {
        void requireOpen() {
            if (!open) throw ProjectError.missing();
        }

        void checkGivenPropositions(PracticeEdit edit) {
            if (starter==null) return;
            if (!text.equals(edit.text()) || !starter.get("spans").equals(edit.graph().get("spans")) ||
                    !starter.get("units").equals(edit.graph().get("units"))) {
                throw ProjectError.invalid("短练的正文、给定命题和单元不能修改。");
            }
        }
    }

    private final JdbcClient db;
    private final ObjectMapper json;
    private final ProjectAccess access;

    PracticeAttempts(JdbcClient db, ObjectMapper json, ProjectAccess access) {
        this.db = db;
        this.json = json;
        this.access = access;
    }

    // set_config 的第三个参数将行级身份限制在当前事务，连接池复用不会继承身份。
    void identify(Identity user) {
        db.sql("SELECT set_config('annotation.student_id',?,true)")
                .param(user.id().toString()).query(String.class).single();
    }

    Source lockAttempt(Identity user, UUID id) {
        UUID example = db.sql("SELECT example_id FROM practice_attempts WHERE id=? AND student_id=?")
                .param(id).param(user.id()).query(UUID.class).optional().orElseThrow(ProjectError::missing);
        return lockSource(user,example);
    }

    Source lockSource(Identity user, UUID example) {
        var project = db.sql("SELECT project_id FROM student_examples WHERE student_id=? AND id=?")
                .param(user.id()).param(example).query(UUID.class).optional().orElseThrow(ProjectError::missing);
        access.lock(project);
        return db.sql("""
                SELECT x.body,e.retry_limit,x.availability='OPEN',e.starter_graph
                FROM student_examples x JOIN examples e ON e.id=x.id
                WHERE x.student_id=? AND x.id=?
                """).param(user.id()).param(example).query((r,i) ->
                        new Source(example,r.getString(1),r.getObject(2,Integer.class),r.getBoolean(3),
                                r.getString(4)==null ? null : json.readTree(r.getString(4))))
                .optional().orElseThrow(ProjectError::missing);
    }

    Attempt load(Identity user, UUID id) {
        return db.sql("""
                SELECT a.* FROM practice_attempts a JOIN student_examples x
                    ON x.id=a.example_id AND x.student_id=a.student_id
                WHERE a.id=? AND a.student_id=? AND (x.availability='OPEN' OR a.submitted_at IS NOT NULL)
                """).param(id).param(user.id()).query(this::attempt).optional().orElseThrow(ProjectError::missing);
    }

    record Started(UUID attempt_id, boolean created) {}

    Started start(Identity user, Source source) {
        source.requireOpen();
        var latest = db.sql("""
                SELECT id,submitted_at FROM practice_attempts WHERE example_id=? AND student_id=?
                ORDER BY attempt_no DESC LIMIT 1
                """).param(source.example()).param(user.id()).query((r,i) -> {
                    if (r.getTimestamp(2)!=null) throw ProjectError.conflict("本次已经提交，请从历史记录选择重新练习。");
                    return new Started(r.getObject(1,UUID.class),false);
                }).optional();
        return latest.orElseGet(() -> create(user,source,1));
    }

    // 重试锚定上一次交卷。同一个请求无论重发多少次，只能得到紧接着的那份副本。
    Started retry(Identity user, UUID id, Source source) {
        source.requireOpen();
        var prior = load(user,id);
        if (prior.submitted_at()==null) throw ProjectError.conflict("请先提交本次练习。");
        if (source.retryLimit()!=null && prior.attempt_no()>source.retryLimit()) {
            throw ProjectError.conflict("已达到教师设置的重试次数。");
        }
        int next = Math.incrementExact(prior.attempt_no());
        return db.sql("""
                SELECT id FROM practice_attempts WHERE example_id=? AND student_id=? AND attempt_no=?
                """).param(source.example()).param(user.id()).param(next).query(UUID.class).optional()
                .map(value -> new Started(value,false)).orElseGet(() -> create(user,source,next));
    }

    private Started create(Identity user, Source source, int number) {
        var emptyGraph = Map.of("schema_version","2.0","offset_unit","utf16","document_version_id",source.example(),
                "guide_version_id",source.example(),"spans",List.of(),"relations",List.of(),"units",List.of());
        var mapping = PracticeMapping.derive(source.text(),source.text());
        var id = db.sql("""
                INSERT INTO practice_attempts(example_id,student_id,body,mapping,manual_only,graph,attempt_no)
                SELECT id,student_id,body,?::jsonb,false,?::jsonb,? FROM student_examples
                WHERE id=? AND student_id=? AND availability='OPEN' RETURNING id
                """).param(json.writeValueAsString(mapping.ranges())).param(source.starter()==null ? json.writeValueAsString(emptyGraph) : source.starter().toString()).param(number)
                .param(source.example()).param(user.id()).query(UUID.class).optional().orElseThrow(ProjectError::missing);
        return new Started(id,true);
    }

    // 保留版本条件和数据库时间检查，防止校验期间跨过截止时间。
    Attempt update(Identity user, DraftTag tag, PracticeEdit edit, PracticeMapping mapping) {
        return db.sql("""
                UPDATE practice_attempts a SET revision=revision+1, updated_at=clock_timestamp(), body=?,
                    graph=?::jsonb, layout=?::jsonb, mapping=?::jsonb, manual_only=?
                WHERE id=? AND student_id=? AND revision=? AND submitted_at IS NULL AND EXISTS (
                    SELECT FROM student_examples x WHERE x.id=a.example_id AND x.student_id=a.student_id
                        AND x.availability='OPEN')
                RETURNING a.*
                """).param(edit.text()).param(edit.graph().toString()).param(edit.layout().toString())
                .param(json.writeValueAsString(mapping.ranges())).param(mapping.requiresManual(edit.graph().get("spans")))
                .param(tag.progress()).param(user.id()).param(tag.revision())
                .query(this::attempt).optional().orElseThrow(() -> {
                    load(user,tag.progress()).requireDraft();
                    return conflict();
                });
    }

    Attempt submit(Identity user, Attempt saved, Source source) {
        source.requireOpen();
        var edit = new PracticeEdit(saved.text(),saved.graph(),saved.layout());
        edit.requireComplete(source.example());
        source.checkGivenPropositions(edit);
        if (source.starter()!=null) {
            var relations = saved.graph().get("relations");
            if (relations.size()!=1 || !"S".equals(relations.get(0).get("type").asString())) {
                throw ProjectError.invalid("请在两个给定命题之间选择一条支持关系。");
            }
        }
        return db.sql("""
                UPDATE practice_attempts a SET revision=revision+1,submitted_at=statement_timestamp()
                WHERE id=? AND student_id=? AND revision=? AND submitted_at IS NULL AND EXISTS (
                    SELECT FROM student_examples x WHERE x.id=a.example_id AND x.student_id=a.student_id
                        AND x.availability='OPEN')
                RETURNING a.*
                """).param(saved.attempt_id()).param(user.id()).param(saved.revision())
                .query(this::attempt).optional().orElseThrow(ProjectError::missing);
    }

    static ProjectError conflict() {
        return new ProjectError(412,"ATTEMPT_CONFLICT","其他窗口已更新练习，请核对最新版本。");
    }

    private Attempt attempt(ResultSet row, int index) throws SQLException {
        var submitted = row.getTimestamp("submitted_at");
        return new Attempt(row.getObject("id",UUID.class),row.getObject("example_id",UUID.class),
                row.getInt("attempt_no"),row.getLong("revision"),row.getString("body"),
                json.readTree(row.getString("mapping")),row.getBoolean("manual_only"),
                json.readTree(row.getString("graph")),json.readTree(row.getString("layout")),
                submitted==null ? null : submitted.toInstant());
    }
}
