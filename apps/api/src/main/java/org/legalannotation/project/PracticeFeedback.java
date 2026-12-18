package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.legalannotation.auth.Accounts.Identity;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
class PracticeFeedback {
    record Entry(UUID attempt_id, int attempt_no, Instant submitted_at, boolean manual_only, boolean released) {}
    record Student(String login, Entry attempt, boolean needs_reply) {}
    record Message(String kind, String text, Instant created_at) {}
    record Feedback(Entry attempt, String text, JsonNode graph, JsonNode layout, String original,
                    JsonNode standard, List<GraphComparison.Row> comparison, List<Message> messages) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    PracticeFeedback(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    void identifyTeacher(Actor actor) {
        actor.requirePublisher();
        db.sql("SELECT set_config('annotation.teacher_id',?,true), set_config('annotation.project_id',?,true)")
                .param(actor.user().toString()).param(actor.project().toString()).query((r,i) -> true).single();
    }

    Page<Entry> history(Identity user, UUID example, PageQuery page) {
        // 此处只读个人版本列表。未到反馈时间的答卷也可回看，但不能查询答案或教师留言。
        var query = db.sql("""
                SELECT a.id,a.attempt_no,a.submitted_at,a.manual_only,
                       a.submitted_at IS NOT NULL AND (x.availability='CLOSED'
                          OR x.release_policy='AFTER_SUBMISSION') AS released
                FROM practice_attempts a JOIN student_examples x ON x.id=a.example_id AND x.student_id=a.student_id
                WHERE a.example_id=:example AND a.student_id=:student
                  AND (a.submitted_at IS NOT NULL OR x.availability='OPEN')
                ORDER BY a.attempt_no DESC LIMIT :size OFFSET :skip
                """).param("example",example).param("student",user.id());
        return page.fetch(query,(r,i) -> entry(r));
    }

    Page<Student> submissions(UUID example, PageQuery page) {
        var query = db.sql("""
                SELECT r.id,r.attempt_no,r.submitted_at,r.manual_only,r.released,r.login,
                    coalesce((SELECT m.kind='REVIEW_REQUEST' FROM practice_messages m WHERE m.attempt_id=r.id
                              ORDER BY m.created_at DESC,m.request_key DESC LIMIT 1),false) AS needs_reply
                FROM practice_reviews r WHERE r.example_id=:example
                ORDER BY r.submitted_at DESC,r.id LIMIT :size OFFSET :skip
                """).param("example",example);
        return page.fetch(query,(r,i) -> new Student(r.getString("login"),entry(r),r.getBoolean("needs_reply")));
    }

    private Entry entry(ResultSet row) throws SQLException {
        var submitted = row.getTimestamp("submitted_at");
        return new Entry(row.getObject("id",UUID.class),row.getInt("attempt_no"),
                submitted==null ? null : submitted.toInstant(),row.getBoolean("manual_only"),row.getBoolean("released"));
    }

    Feedback detail(UUID id, boolean teacher) {
        var messages = db.sql("""
                SELECT kind,body,created_at FROM practice_messages WHERE attempt_id=? ORDER BY created_at,request_key
                """).param(id).query((r,i) -> new Message(r.getString(1),r.getString(2),r.getTimestamp(3).toInstant())).list();
        return db.sql("SELECT * FROM practice_reviews WHERE id=?").param(id)
                .query((r,i) -> build(r,teacher,messages)).optional().orElseThrow(ProjectError::missing);
    }

    private Feedback build(ResultSet row, boolean teacher, List<Message> messages) throws SQLException {
        var info = entry(row);
        var copy = json.readTree(row.getString("graph"));
        var layout = json.readTree(row.getString("layout"));
        // 映射不稳定时学生只看自己的答卷和教师文字。教师可参考标准图，双方都不生成自动差异。
        var standard = info.manual_only() && !teacher ? null : PracticeComparison.answer(
                row.getObject("example_id",UUID.class),json.readTree(row.getString("answer")),row.getInt("original_start"));
        var rows = info.manual_only() ? List.<GraphComparison.Row>of() :
                PracticeComparison.compare(copy,json.readTree(row.getString("mapping")),standard);
        return new Feedback(info,row.getString("body"),copy,layout,row.getString("original"),standard,rows,messages);
    }

    void addMessage(UUID attempt, UUID author, UUID key, String kind, JsonNode input) {
        Inputs.fields(input,"text");
        var text = Inputs.text(input.get("text"),2000);
        // 视图仅包含获准查阅的已交卷尝试。先核权再按请求键确认，重发不会追加第二条评语。
        db.sql("SELECT id FROM practice_reviews WHERE id=?").param(attempt)
                .query(UUID.class).optional().orElseThrow(ProjectError::missing);
        int added = db.sql("""
                INSERT INTO practice_messages(attempt_id,author_id,request_key,kind,body)
                VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING
                """).param(attempt).param(author).param(key).param(kind).param(text).update();
        if (added==1) return;
        var original = db.sql("""
                SELECT body FROM practice_messages WHERE attempt_id=? AND author_id=? AND request_key=?
                """).param(attempt).param(author).param(key).query(String.class).single();
        if (!text.equals(original)) throw ProjectError.conflict("该请求编号已用于另一条内容。");
    }
}
