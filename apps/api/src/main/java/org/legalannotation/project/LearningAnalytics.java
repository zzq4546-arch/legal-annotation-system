package org.legalannotation.project;

import java.util.*;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class LearningAnalytics {
    enum Topic { SEGMENT, LABEL, DIRECTION }
    enum Outcome { CORRECT, INCORRECT, REVIEW }
    record Learner(UUID student_id, String login, boolean eligible,
                   PracticeFeedback.Entry first, PracticeFeedback.Entry latest,
                   Map<Topic,Outcome> first_outcomes, Map<Topic,Outcome> latest_outcomes) {}
    record Progress(UUID example_id, UUID followup_of, UUID roster_revision, boolean frozen_roster,
                    List<Topic> topics, List<Learner> learners) {}
    record Answer(UUID student, PracticeFeedback.Entry entry, Map<Topic,Outcome> outcomes) {}
    private record Exercise(UUID classId, UUID previous, UUID revision, boolean frozen, List<Topic> topics) {}
    private record Member(UUID id, String login, boolean eligible) {}

    private final JdbcClient db;
    private final ObjectMapper json;
    private final PracticeFeedback feedback;

    LearningAnalytics(JdbcClient db, ObjectMapper json, PracticeFeedback feedback) {
        this.db = db;
        this.json = json;
        this.feedback = feedback;
    }

    Progress progress(Actor actor, UUID example) {
        feedback.identifyTeacher(actor);
        var exercise = exercise(actor,example);
        var members = db.sql("""
                SELECT u.id,u.login,e.active AND u.enabled AS eligible
                FROM enrollments e JOIN users u ON u.id=e.student_id
                WHERE e.class_id=:class AND (
                    EXISTS (SELECT FROM example_recipients t WHERE t.example_id=:example AND t.student_id=u.id)
                    OR (NOT :frozen AND (e.active OR EXISTS (
                        SELECT FROM practice_reviews p WHERE p.example_id=:example AND p.student_id=u.id
                    )))
                ) ORDER BY u.login
                """).param("example",example).param("class",exercise.classId()).param("frozen",exercise.frozen())
                .query((r,i) -> new Member(r.getObject(1,UUID.class),r.getString(2),r.getBoolean(3))).list();
        var attempts = attempts(example,exercise.topics());
        var learners = members.stream().map(member -> learner(member,attempts.get(member.id()))).toList();
        return new Progress(example,exercise.previous(),exercise.revision(),exercise.frozen(),exercise.topics(),learners);
    }

    private Exercise exercise(Actor actor, UUID example) {
        return db.sql("""
                SELECT c.id,x.followup_of,c.revision,x.frozen_roster,x.topics
                FROM examples x JOIN classes c ON c.id=x.class_id
                WHERE x.id=? AND x.project_id=? AND c.teacher_id=?
                """).param(example).param(actor.project()).param(actor.user()).query((r,i) -> new Exercise(
                r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getObject(3,UUID.class),r.getBoolean(4),
                Arrays.stream((String[])r.getArray(5).getArray()).map(Topic::valueOf).toList()))
                .optional().orElseThrow(ProjectError::missing);
    }

    private Map<UUID,List<Answer>> attempts(UUID example, List<Topic> topics) {
        var rows = db.sql("""
                SELECT p.*, COALESCE(
                    (SELECT jsonb_object_agg(topic,outcome) FROM (
                        SELECT DISTINCT ON (topic) topic,outcome FROM practice_topic_reviews q
                        WHERE q.attempt_id=p.id ORDER BY topic,created_at DESC,request_key DESC
                    ) latest),'{}'::jsonb) AS overrides
                FROM (
                    SELECT r.*, row_number() OVER (PARTITION BY student_id ORDER BY attempt_no) AS first_rank,
                       row_number() OVER (PARTITION BY student_id ORDER BY attempt_no DESC) AS last_rank
                    FROM practice_reviews r WHERE r.example_id=?
                ) p WHERE first_rank=1 OR last_rank=1 ORDER BY student_id,attempt_no
                """).param(example).query((r,i) -> {
            var entry = new PracticeFeedback.Entry(r.getObject("id",UUID.class),r.getInt("attempt_no"),
                    r.getObject("submitted_at",java.time.OffsetDateTime.class).toInstant(),
                    r.getBoolean("manual_only"),r.getBoolean("released"));
            var answer = PracticeComparison.answer(example,json.readTree(r.getString("answer")),r.getInt("original_start"));
            var outcomes = evaluate(entry.manual_only(),json.readTree(r.getString("graph")),
                    json.readTree(r.getString("mapping")),answer,topics);
            var overrides = json.readTree(r.getString("overrides"));
            outcomes.replaceAll((topic,outcome) -> overrides.has(topic.name())
                    ? Outcome.valueOf(overrides.get(topic.name()).asString()) : outcome);
            return new Answer(r.getObject("student_id",UUID.class),entry,outcomes);
        }).list();
        return rows.stream().collect(java.util.stream.Collectors.groupingBy(Answer::student));
    }

    static Map<Topic,Outcome> evaluate(boolean manual, JsonNode graph, JsonNode mapping,
                                       JsonNode standard, List<Topic> topics) {
        var result = new EnumMap<Topic,Outcome>(Topic.class);
        var rows = manual ? List.<GraphComparison.Row>of() : PracticeComparison.compare(graph,mapping,standard);
        var spans = rows.stream().filter(row -> row.object_key().startsWith("span:")).toList();
        boolean boundariesDiffer = spans.stream().anyMatch(row -> row.left()==null || row.right()==null);
        for (var topic : topics) {
            var outcome = manual || (boundariesDiffer && topic!=Topic.SEGMENT) ? Outcome.REVIEW : switch (topic) {
                case SEGMENT -> boundariesDiffer ? Outcome.INCORRECT : Outcome.CORRECT;
                case LABEL -> spans.stream().anyMatch(row -> row.differences().contains("LABEL"))
                        ? Outcome.INCORRECT : Outcome.CORRECT;
                case DIRECTION -> direction(rows,standard);
            };
            result.put(topic,outcome);
        }
        return result;
    }

    private static Outcome direction(List<GraphComparison.Row> rows, JsonNode standard) {
        var support = new HashSet<UUID>();
        for (var link : standard.get("relations")) {
            if (link.get("type").asString().equals("S")) support.add(Inputs.id(link.get("id")));
        }
        if (support.isEmpty()) return Outcome.REVIEW;
        var expected = rows.stream().filter(row -> row.right()!=null && support.contains(row.right().id())).toList();
        if (expected.stream().anyMatch(row -> row.differences().contains("DIRECTION"))) return Outcome.INCORRECT;
        return expected.stream().anyMatch(row -> row.left()==null) ? Outcome.REVIEW : Outcome.CORRECT;
    }

    private static Learner learner(Member member, List<Answer> answers) {
        if (answers==null) return new Learner(member.id(),member.login(),member.eligible(),null,null,Map.of(),Map.of());
        var first = answers.getFirst();
        var last = answers.getLast();
        return new Learner(member.id(),member.login(),member.eligible(),first.entry(),last.entry(),first.outcomes(),last.outcomes());
    }

    UUID followupClass(Actor actor, UUID example) {
        return exercise(actor,example).classId();
    }

    static Topic topic(JsonNode value) {
        try {
            return Topic.valueOf(Inputs.text(value,16));
        } catch (IllegalArgumentException error) {
            throw ProjectError.malformed();
        }
    }
}
