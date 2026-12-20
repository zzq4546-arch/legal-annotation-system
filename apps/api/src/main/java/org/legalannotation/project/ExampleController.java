package org.legalannotation.project;

import java.time.Instant;
import java.util.UUID;
import org.legalannotation.auth.Accounts.Identity;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1")
class ExampleController {
    record Summary(UUID example_id, String title, Instant opens_at, Instant closes_at,
                   String release_policy, String availability, Integer retry_limit, boolean short_practice) {}

    private final JdbcClient db;
    private final ProjectAccess access;
    private final Receipts receipts;
    private final ResultExports results;
    private final TeachingExamples examples;

    ExampleController(JdbcClient db, ProjectAccess access, Receipts receipts, ResultExports results,
                      TeachingExamples examples) {
        this.db = db;
        this.access = access;
        this.receipts = receipts;
        this.results = results;
        this.examples = examples;
    }

    @GetMapping("/projects/{project}/example-sources")
    Page<ResultExports.Entry> sources(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return results.exampleSources(access.member(project),page);
    }

    @GetMapping("/projects/{project}/example-sources/{id}")
    TeachingExamples.Preview preview(@PathVariable UUID project, @PathVariable UUID id) {
        return examples.preview(access.member(project),id);
    }

    @PostMapping("/projects/{project}/examples")
    @Transactional
    ResponseEntity<TeachingExamples.Batch> publish(@PathVariable UUID project, @RequestBody JsonNode body,
                                                 @RequestHeader("Idempotency-Key") String key) {
        var actor = access.writer(project);
        actor.requirePublisher();
        var form = ExamplePublication.parse(body);
        var request = receipts.request(actor,"examples",key,form);
        var replay = receipts.previous(request, TeachingExamples.Batch.class);
        if (replay.isPresent()) return ResponseEntity.ok(replay.get());
        var batch = examples.publish(actor,form);
        receipts.save(request,batch);
        return ResponseEntity.status(201).body(batch);
    }

    @GetMapping("/projects/{project}/classes/{room}/examples")
    Page<Summary> history(@PathVariable UUID project, @PathVariable UUID room, @ModelAttribute PageQuery page) {
        var actor = access.member(project);
        actor.requirePublisher();
        var query = db.sql("""
                SELECT x.id,x.title,x.opens_at,x.closes_at,x.release_policy,
                    CASE WHEN statement_timestamp()<x.opens_at THEN 'UPCOMING'
                         WHEN statement_timestamp()>=x.closes_at THEN 'CLOSED' ELSE 'OPEN' END,x.retry_limit,x.starter_graph IS NOT NULL
                FROM examples x JOIN classes c ON c.id=x.class_id
                WHERE x.project_id=:project AND c.teacher_id=:teacher AND c.id=:room
                ORDER BY x.published_at DESC,x.id LIMIT :size OFFSET :skip
                """).param("project",project).param("teacher",actor.user()).param("room",room);
        return summaries(query,page);
    }

    // 学生可以看到预告与截止时间。名单查询和正文查询均从会话获取身份，禁止指定他人。
    @GetMapping("/practice/classes/{room}/examples")
    Page<Summary> list(@AuthenticationPrincipal Identity user, @PathVariable UUID room, @ModelAttribute PageQuery page) {
        var query = db.sql("""
                SELECT x.id,x.title,x.opens_at,x.closes_at,x.release_policy,x.availability,e.retry_limit,e.starter_graph IS NOT NULL FROM student_examples x
                JOIN examples e ON e.id=x.id
                WHERE x.class_id=:room AND x.student_id=:student
                ORDER BY x.opens_at DESC,x.batch_id,x.position LIMIT :size OFFSET :skip
                """).param("room",room).param("student",user.id());
        return summaries(query,page);
    }

    private Page<Summary> summaries(JdbcClient.StatementSpec query, PageQuery page) {
        return page.fetch(query,(r,i) -> new Summary(r.getObject(1,UUID.class),r.getString(2),
                r.getTimestamp(3).toInstant(),r.getTimestamp(4).toInstant(),r.getString(5),r.getString(6),r.getObject(7,Integer.class),r.getBoolean(8)));
    }

    @GetMapping("/practice/examples/{id}")
    TeachingExamples.Preview open(@AuthenticationPrincipal Identity user, @PathVariable UUID id) {
        return db.sql("""
                SELECT body,guide_version,guide_content FROM student_examples
                WHERE id=? AND student_id=? AND availability='OPEN'
                """).param(id).param(user.id()).query((r,i) -> new TeachingExamples.Preview(
                        r.getString(1),r.getString(2),r.getString(3))).optional().orElseThrow(ProjectError::missing);
    }
}
