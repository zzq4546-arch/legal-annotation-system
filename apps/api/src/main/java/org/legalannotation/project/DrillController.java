package org.legalannotation.project;

import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import org.legalannotation.auth.Accounts.Identity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

/** 短练只使用独立教学题，交卷立即反馈，不读取或复制研究答案。 */
@RestController
@RequestMapping("/api/v1")
class DrillController {
    record Question(String id, String topic, String title, String material, String prompt,
                    String a, String b, Integer correct, String explanation, String follow_up) {}
    record Lesson(UUID id, UUID room, Question question, List<Integer> choices) {}
    record Mark(String login, String question, Integer first, Integer latest, int attempts) {}
    record Report(List<Question> questions, List<Mark> marks) {}

    private final JdbcClient db;
    private final ProjectAccess access;
    private final PracticeAttempts practice;

    DrillController(JdbcClient db, ProjectAccess access, PracticeAttempts practice) {
        this.db = db;
        this.access = access;
        this.practice = practice;
    }

    private void teacher(UUID project, UUID room, boolean writing) {
        var actor = writing ? access.writer(project) : access.member(project);
        if (writing) actor.requirePublisher();
        else actor.requireTeacher();
        db.sql("SELECT id FROM classes WHERE project_id=? AND teacher_id=? AND id=?")
                .param(project).param(actor.user()).param(room).query(UUID.class)
                .optional().orElseThrow(ProjectError::missing);
        db.sql("SELECT set_config('annotation.teacher_id',?,true)")
                .param(actor.user().toString()).query(String.class).single();
    }

    @Transactional(readOnly=true)
    @GetMapping("/projects/{project}/classes/{room}/drills")
    Report report(@PathVariable UUID project, @PathVariable UUID room) {
        teacher(project, room, false);
        var questions = db.sql("SELECT * FROM drill_questions ORDER BY id").query(Question.class).list();
        var marks = db.sql("""
                SELECT u.login, d.question_id, min(a.choice) FILTER (WHERE a.attempt_no=1),
                       (array_agg(a.choice ORDER BY a.attempt_no DESC))[1], count(a.attempt_no)
                FROM drill_assignments d JOIN enrollments e USING(class_id,student_id)
                JOIN users u ON u.id=d.student_id
                LEFT JOIN drill_answers a ON a.assignment_id=d.id
                WHERE d.class_id=? AND e.active
                GROUP BY u.login,d.question_id ORDER BY u.login
                """).param(room).query((r,i) -> new Mark(r.getString(1),r.getString(2),
                        r.getObject(3,Integer.class),r.getObject(4,Integer.class),r.getInt(5))).list();
        return new Report(questions,marks);
    }

    @Transactional
    @PostMapping("/projects/{project}/classes/{room}/drills")
    void publish(@PathVariable UUID project, @PathVariable UUID room, @RequestBody JsonNode body) {
        teacher(project, room, true);
        Inputs.fields(body,"question","students");
        var question = Inputs.text(body.get("question"),64);
        var students = body.get("students");
        if (!students.isArray() || students.size()<1 || students.size()>500)
            throw ProjectError.invalid("请选择 1 至 500 名学生。");
        var logins = new HashSet<String>();
        for (var node : students) logins.add(Inputs.text(node,120));
        // 只允许当前班级的有效账号。部分名单变动时整笔回滚，重发同题保留原始作答。
        int matched = db.sql("""
                WITH targets AS (
                    SELECT e.class_id,e.student_id,q.id FROM enrollments e
                    JOIN users u ON e.student_id=u.id CROSS JOIN drill_questions q
                    WHERE e.class_id=:room AND e.active AND u.enabled AND u.login IN (:logins) AND q.id=:question
                ), sent AS (
                    INSERT INTO drill_assignments(class_id,student_id,question_id)
                    SELECT * FROM targets ON CONFLICT DO NOTHING
                ) SELECT count(*) FROM targets
                """).param("room",room).param("logins",logins).param("question",question).query(Integer.class).single();
        if (matched!=logins.size()) throw ProjectError.conflict("名单或练习有变化，请刷新后再发布。");
    }

    private static final String SOURCE = """
            FROM drill_assignments d JOIN enrollments e USING(class_id,student_id)
            JOIN classes c ON c.id=d.class_id JOIN projects p ON p.id=c.project_id
            JOIN project_members m ON m.project_id=c.project_id AND m.user_id=c.teacher_id
            JOIN users t ON t.id=c.teacher_id JOIN users s ON s.id=d.student_id
            JOIN drill_questions q ON q.id=d.question_id
            WHERE d.student_id=? AND s.enabled AND s.auth_version=? AND e.active AND t.enabled
              AND p.active AND m.active AND m.can_teach
            """;

    @Transactional(readOnly=true)
    @GetMapping("/practice/drills")
    List<Lesson> inbox(@AuthenticationPrincipal Identity user) {
        practice.identify(user);
        return db.sql("""
                SELECT d.id,d.class_id,q.id AS question_id_alias,q.*,
                  ARRAY(SELECT a.choice::int FROM drill_answers a WHERE a.assignment_id=d.id ORDER BY a.attempt_no) AS choices
                """ + SOURCE + " ORDER BY d.assigned_at DESC,d.id")
                .param(user.id()).param(user.version()).query((r,i) -> {
                    var choices = List.of((Integer[])r.getArray("choices").getArray());
                    var q = new Question(r.getString("question_id_alias"),r.getString("topic"),r.getString("title"),
                            r.getString("material"),r.getString("prompt"),r.getString("a"),r.getString("b"),
                            choices.isEmpty()?null:r.getInt("correct"),choices.isEmpty()?null:r.getString("explanation"),null);
                    return new Lesson(r.getObject(1,UUID.class),r.getObject(2,UUID.class),q,choices);
                }).list();
    }

    @Transactional
    @PostMapping("/practice/drills/{id}")
    void answer(@AuthenticationPrincipal Identity user, @PathVariable UUID id, @RequestBody JsonNode body) {
        Inputs.fields(body,"attempt","choice");
        int number = integer(body.get("attempt"));
        int choice = integer(body.get("choice"));
        if (number<1 || choice<0 || choice>1) throw ProjectError.malformed();
        practice.identify(user);
        var project = db.sql("SELECT c.project_id " + SOURCE + " AND d.id=?")
                .param(user.id()).param(user.version()).param(id).query(UUID.class).optional().orElseThrow(ProjectError::missing);
        access.lock(project);
        var status = db.sql("SELECT p.status " + SOURCE + " AND d.id=?")
                .param(user.id()).param(user.version()).param(id).query(String.class).optional().orElseThrow(ProjectError::missing);
        if (!List.of("IN_PROGRESS","DRAFT").contains(status)) throw ProjectError.conflict("当前项目暂停或只读。");
        // 事务锁后重读，丢响应重试不能算成新的一次，也不能覆盖另一窗口的答案。
        var previous = db.sql("SELECT choice FROM drill_answers WHERE assignment_id=? ORDER BY attempt_no")
                .param(id).query(Integer.class).list();
        if (number<=previous.size() && previous.get(number-1)==choice) return;
        if (number!=previous.size()+1) throw ProjectError.conflict("作答记录已变化，请刷新后查看。");
        db.sql("INSERT INTO drill_answers(assignment_id,attempt_no,choice) VALUES (?,?,?)")
                .param(id).param(number).param(choice).update();
    }

    private static int integer(JsonNode node) {
        if (!node.isInt()) throw ProjectError.malformed();
        return node.asInt();
    }
}
