package org.legalannotation.project;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}/classes")
class ClassController {
    record Classroom(UUID class_id, String name) {}
    record Roster(UUID revision, List<String> students) {}
    record Change(String login, boolean enrolled, UUID revision) {
        static Change parse(JsonNode body) {
            Inputs.fields(body, "login", "enrolled", "revision");
            if (!body.get("enrolled").isBoolean()) throw ProjectError.malformed();
            return new Change(Inputs.text(body.get("login"), 120), body.get("enrolled").asBoolean(),
                    Inputs.id(body.get("revision")));
        }
    }

    private final JdbcClient db;
    private final ProjectAccess access;
    private final Receipts receipts;

    ClassController(JdbcClient db, ProjectAccess access, Receipts receipts) {
        this.db = db;
        this.access = access;
        this.receipts = receipts;
    }

    @GetMapping
    Page<Classroom> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        var teacher = access.member(project);
        teacher.requireTeacher();
        var query = db.sql("""
                SELECT id, name FROM classes WHERE project_id=:project AND teacher_id=:teacher
                ORDER BY created_at DESC, id LIMIT :size OFFSET :skip
                """).param("project", project).param("teacher", teacher.user());
        return page.fetch(query, (row, i) -> new Classroom(row.getObject(1, UUID.class), row.getString(2)));
    }

    @PostMapping
    @Transactional
    ResponseEntity<Classroom> create(@PathVariable UUID project, @RequestBody JsonNode body,
                                     @RequestHeader("Idempotency-Key") String key) {
        var teacher = access.writer(project);
        teacher.requireTeacher();
        Inputs.fields(body, "name");
        var name = Inputs.text(body.get("name"), 100);
        var request = receipts.request(teacher, "class", key, name);
        var previous = receipts.previous(request, Classroom.class);
        if (previous.isPresent()) return ResponseEntity.ok(previous.get());
        UUID id = db.sql("""
                INSERT INTO classes(project_id, teacher_id, name) VALUES (?, ?, ?)
                ON CONFLICT (project_id, teacher_id, name) DO NOTHING RETURNING id
                """).param(project).param(teacher.user()).param(name).query(UUID.class).optional()
                .orElseThrow(() -> ProjectError.conflict("已创建同名班级，请刷新列表或更换名称。"));
        var result = new Classroom(id, name);
        receipts.save(request, result);
        access.audit(teacher, null, "CLASS_CREATED", Map.of("class_id", id));
        return ResponseEntity.status(201).body(result);
    }

    @GetMapping("/{id}/members")
    Roster members(@PathVariable UUID project, @PathVariable UUID id) {
        return roster(access.member(project), id);
    }

    // 用同一条查询读出版本和名单，避免把新版本号配给旧名单。即使同项目教师也不能互查。
    private Roster roster(Actor teacher, UUID id) {
        teacher.requireTeacher();
        return db.sql("""
                SELECT c.revision, ARRAY(
                    SELECT u.login FROM enrollments e JOIN users u ON u.id=e.student_id
                    WHERE e.class_id=c.id AND e.active ORDER BY u.login
                ) FROM classes c WHERE c.project_id=? AND c.teacher_id=? AND c.id=?
                """).param(teacher.project()).param(teacher.user()).param(id)
                .query((row, i) -> new Roster(row.getObject(1, UUID.class),
                        List.of((String[]) row.getArray(2).getArray())))
                .optional().orElseThrow(ProjectError::missing);
    }

    @PutMapping("/{id}/members")
    @Transactional
    Roster change(@PathVariable UUID project, @PathVariable UUID id, @RequestBody JsonNode body) {
        var teacher = access.writer(project);
        db.sql("SELECT id FROM classes WHERE project_id=? AND teacher_id=? AND id=? FOR UPDATE")
                .param(project).param(teacher.user()).param(id).query(UUID.class).optional()
                .orElseThrow(ProjectError::missing);
        var current = roster(teacher, id);
        var change = Change.parse(body);
        // 已达目标的网络重试只读回当前名单。退班再入班后，旧请求不能撤销新决定。
        var student = student(teacher, id, change);
        if (current.students().contains(student.login()) == change.enrolled()) return current;
        if (!current.revision().equals(change.revision())) {
            throw ProjectError.conflict("名单已变动，请刷新名单后再操作。");
        }
        db.sql("""
                INSERT INTO enrollments(class_id, student_id, active) VALUES (?, ?, ?)
                ON CONFLICT (class_id, student_id) DO UPDATE SET active=excluded.active
                """).param(id).param(student.id()).param(change.enrolled()).update();
        db.sql("UPDATE classes SET revision=gen_random_uuid() WHERE id=?").param(id).update();
        access.audit(teacher, null, change.enrolled() ? "STUDENT_ENROLLED" : "STUDENT_REMOVED",
                Map.of("class_id", id, "student_id", student.id()));
        return roster(teacher, id);
    }

    record Student(UUID id, String login) {}

    // 允许移出已停用的账号，添加时只接受可用账号。教师不可加入自己的班级。
    private Student student(Actor teacher, UUID id, Change change) {
        return db.sql("""
                SELECT id, login FROM users u WHERE login=lower(?) AND id<>?
                AND (enabled OR (NOT ? AND EXISTS (
                    SELECT FROM enrollments WHERE class_id=? AND student_id=u.id)))
                """).param(change.login()).param(teacher.user()).param(change.enrolled()).param(id)
                .query((row, i) -> new Student(row.getObject(1, UUID.class), row.getString(2)))
                .optional().orElseThrow(() -> ProjectError.invalid("请填写其他可用学生的完整账号。"));
    }
}
