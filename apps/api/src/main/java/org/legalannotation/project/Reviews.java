package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.*;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.ReviewInputs.Input;

@Repository
class Reviews {
    record Impact(UUID progress_id, int slot, String phase, int attempt, String state, UUID segment_set_id,
                  UUID submission_id) {}
    record Metric(String metric_version, int matched, int denominator, boolean passes) {}
    record Review(UUID review_id, UUID work_item_id, String phase, String status, long revision, String input_sha256,
                  List<Input> inputs, Metric segmentation_metric, DraftEdit candidate, Long diagram_checked_revision,
                  List<ReviewDrafts.Issue> issues, Documents.Document document, List<Impact> impact, String impact_sha256, String reason,
                  List<GraphComparison.Row> comparison, List<ExpertLedger.Event> expert_events, @JsonIgnore JsonNode baseline,
                  String trial_reason) {
        int requiredCount() { return trial_reason==null ? 2 : 1; }

        @JsonProperty("source_map")
        Map<UUID,Map<UUID,UUID>> sourceMap() {
            if (candidate==null) return Map.of();
            return new GraphComparison(candidate.graph()).mapping(inputs,comparison);
        }

        boolean hasBlockingIssues() {
            return issues.stream().anyMatch(i -> i.blocking() && !i.resolved());
        }

        String tag() {
            return "\"review-" + review_id + "-" + status + "-r" + revision + "\"";
        }
    }
    private final JdbcClient db;
    private final Documents documents;
    private final Submissions submissions;
    private final ReviewDrafts drafts;
    private final ObjectMapper json;

    private final ExpertLedger ledger;

    Reviews(JdbcClient db, Documents documents, Submissions submissions, ReviewDrafts drafts, ObjectMapper json,
            ExpertLedger ledger) {
        this.ledger = ledger;
        this.drafts = drafts;
        this.json = json;
        this.submissions = submissions;
        this.db = db;
        this.documents = documents;
    }

    private record Header(UUID work, String phase, String status, long revision, String digest, UUID document,
                          String reason, DraftEdit candidate, Long checked, String trialReason) {}

    private DraftEdit candidate(String graph, String layout) {
        return graph==null ? null : new DraftEdit(json.readTree(graph),json.readTree(layout));
    }

    // 即使兼任管理者，也只有实际获派且仍有效的主裁能看到审查材料。
    Review read(Actor actor, UUID id) {
        if (!actor.reviewer()) throw ProjectError.missing();
        var row = db.sql("""
                SELECT r.work_item_id,r.phase,r.status,r.revision,encode(r.input_sha256,'hex') AS digest,
                       w.document_version_id,r.reason,r.candidate,r.layout,r.diagram_checked_revision,w.trial_reason
                FROM reviews r JOIN round_readiness w ON w.id=r.work_item_id
                WHERE r.id=? AND r.project_id=? AND w.lead_id=? AND w.lead_valid AND w.valid_count=w.required_count
                """).param(id).param(actor.project()).param(actor.user()).query((r,i) -> new Header(r.getObject(1,UUID.class),
                        r.getString(2),r.getString(3),r.getLong(4),r.getString(5),r.getObject(6,UUID.class),r.getString(7),
                        candidate(r.getString(8),r.getString(9)),r.getObject(10,Long.class),r.getString(11)))
                .optional().orElseThrow(ProjectError::missing);
        var impact = impact(row.work());
        var digest = Receipts.sha256(impact.toString().getBytes(StandardCharsets.UTF_8));
        var inputs = inputs(id);
        var graphs = comparisonGraphs(actor,row,inputs);
        var comparison = compare(graphs);
        return new Review(id,row.work(),row.phase(),row.status(),row.revision(),row.digest(),inputs,metric(id),
                row.candidate(),row.checked(),drafts.issues(id,comparison),documents.read(actor.project(),row.document()),
                impact,HexFormat.of().formatHex(digest),row.reason(),comparison,
                graphs.isEmpty() ? List.of() : ledger.read(id),graphs.isEmpty() ? null : graphs.getFirst(),row.trialReason());
    }

    private List<GraphComparison.Row> compare(List<JsonNode> graphs) {
        if (graphs.isEmpty()) return List.of();
        return new GraphComparison(graphs.getFirst()).compare(new GraphComparison(graphs.getLast()));
    }

    private List<JsonNode> comparisonGraphs(Actor actor, Header row, List<Input> inputs) {
        // 单人试标只读原提交，不生成虚构的第二份输入、分歧或一致率。
        if (row.trialReason()!=null || !row.phase().equals("RELATING")) return List.of();
        if (inputs.size()!=2) throw ProjectError.conflict("终审需要两份有效快照。");
        return inputs.stream().map(input -> submissions.get(actor,input.submission_id()).graph()).toList();
    }

    private List<Impact> impact(UUID work) {
        return db.sql("""
                SELECT p.id,a.slot,p.phase,p.attempt,p.state,p.segment_set_id,s.id FROM phase_progress p
                JOIN assignments a ON a.id=p.assignment_id LEFT JOIN submissions s ON s.progress_id=p.id
                WHERE p.work_item_id=? AND p.is_current AND a.revoked_at IS NULL ORDER BY p.phase,a.slot
                """).param(work).query((r,i) -> new Impact(r.getObject(1,UUID.class),r.getInt(2),
                        r.getString(3),r.getInt(4),r.getString(5),r.getObject(6,UUID.class),
                        r.getObject(7,UUID.class))).list();
    }

    List<Input> inputs(UUID id) {
        return db.sql("""
                SELECT i.assignment_id,i.submission_id FROM review_inputs i
                JOIN assignments a ON a.id=i.assignment_id WHERE i.review_id=? ORDER BY a.slot
                """).param(id).query((r,i) -> new Input(r.getObject(1,UUID.class),r.getObject(2,UUID.class))).list();
    }

    private Metric metric(UUID id) {
        return db.sql("SELECT * FROM segmentation_metrics WHERE review_id=?").param(id)
                .query((r,i) -> new Metric(r.getString("metric_version"),r.getInt("matched"),
                        r.getInt("denominator"),r.getBoolean("passes"))).optional().orElse(null);
    }
}
