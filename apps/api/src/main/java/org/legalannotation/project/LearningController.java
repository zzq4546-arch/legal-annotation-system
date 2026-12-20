package org.legalannotation.project;

import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/projects/{project}")
class LearningController {
    private record Review(String outcome, String reason) {}

    private final ProjectAccess access;
    private final LearningAnalytics learning;
    private final PracticeFeedback feedback;
    private final JdbcClient db;
    private final ObjectMapper json;

    LearningController(ProjectAccess access, LearningAnalytics learning, PracticeFeedback feedback,
                       JdbcClient db, ObjectMapper json) {
        this.access = access;
        this.learning = learning;
        this.feedback = feedback;
        this.db = db;
        this.json = json;
    }

    @GetMapping("/examples/{example}/learning")
    @Transactional(readOnly=true, isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    LearningAnalytics.Progress progress(@PathVariable UUID project, @PathVariable UUID example) {
        return learning.progress(access.member(project),example);
    }

    @PostMapping("/practice-submissions/{attempt}/topic-reviews")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    void review(@PathVariable UUID project, @PathVariable UUID attempt, @RequestBody JsonNode body,
                @RequestHeader("Idempotency-Key") UUID key) {
        var actor = access.writer(project);
        feedback.identifyTeacher(actor);
        Inputs.fields(body,"topic","outcome","reason");
        var topic = LearningAnalytics.topic(body.get("topic"));
        var outcome = Inputs.text(body.get("outcome"),16);
        if (!List.of("CORRECT","INCORRECT").contains(outcome)) throw ProjectError.malformed();
        var reason = Inputs.text(body.get("reason"),2000);
        var previous = db.sql("""
                SELECT outcome, reason FROM practice_topic_reviews WHERE attempt_id=? AND topic=? AND request_key=?
                """).param(attempt).param(topic.name()).param(key)
                .query((row,i) -> new Review(row.getString(1),row.getString(2))).optional();
        if (previous.isPresent()) {
            if (!previous.get().equals(new Review(outcome,reason))) throw ProjectError.conflict("请求编号已用于另一条评价。");
            return;
        }
        var current = db.sql("""
                SELECT p.manual_only,p.graph,p.mapping,p.answer,p.original_start,p.example_id,
                     (SELECT q.outcome FROM practice_topic_reviews q WHERE q.attempt_id=p.id AND q.topic=?
                        ORDER BY created_at DESC,request_key DESC LIMIT 1) AS override
                FROM practice_reviews p JOIN examples e ON e.id=p.example_id
                WHERE p.id=? AND ?=ANY(e.topics)
                """).param(topic.name()).param(attempt).param(topic.name()).query((r,i) -> {
            var override = r.getString(7);
            if (override!=null) return override;
            var answer = PracticeComparison.answer(r.getObject(6,UUID.class),json.readTree(r.getString(4)),r.getInt(5));
            return LearningAnalytics.evaluate(r.getBoolean(1),json.readTree(r.getString(2)),json.readTree(r.getString(3)),
                    answer,List.of(topic)).get(topic).name();
        }).optional().orElseThrow(ProjectError::missing);
        db.sql("""
                INSERT INTO practice_topic_reviews(attempt_id,topic,request_key,teacher_id,previous_outcome,outcome,reason)
                VALUES (?,?,?,?,?,?,?)
                """).param(attempt).param(topic.name()).param(key).param(actor.user()).param(current)
                .param(outcome).param(reason).update();
    }
}
