package org.legalannotation.project;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

// 仅取有效分派在当前尝试的快照。上一次被退回的输入仍可读，但不再参与新审查。
@Repository
class ReviewInputs {
    record Input(UUID assignment_id, UUID submission_id) {}
    private final JdbcClient db;
    private final AdminSupport support;

    ReviewInputs(JdbcClient db, AdminSupport support) {
        this.db = db;
        this.support = support;
    }

    List<Input> current(UUID work, String phase) {
        return db.sql("""
                SELECT s.assignment_id,s.id FROM submissions s
                JOIN phase_progress p ON p.id=s.progress_id JOIN assignments a ON a.id=s.assignment_id
                WHERE s.work_item_id=? AND s.phase=? AND p.is_current AND p.state='SUBMITTED'
                  AND a.revoked_at IS NULL ORDER BY s.id
                """).param(work).param(phase).query((r,i) ->
                        new Input(r.getObject(1,UUID.class),r.getObject(2,UUID.class))).list();
    }

    private void score(UUID id) {
        int count = db.sql("""
                INSERT INTO segmentation_metrics(review_id,project_id,work_item_id,metric_version,matched,denominator)
                SELECT * FROM segment_scores WHERE review_id=?
                """).param(id).update();
        if (count != 1) throw ProjectError.conflict("无法确认两份有效的切分快照。");
    }

    // 由项目写事务串行执行。快照、两份输入引用和阶段变更同成同败。
    String advance(UUID work, String phase) {
        var inputs = current(work, phase);
        int required = db.sql("SELECT required_count FROM round_readiness WHERE id=?")
                .param(work).query(Integer.class).single();
        if (inputs.size()!=required) return phase;
        UUID review = createReview(work,phase,inputs);
        if (required==2 && phase.equals("SEGMENTING")) score(review);
        String stage = move(work,phase);
        notifyPending(work,phase,review);
        return stage;
    }

    // M6-09B 通知：某个阶段收齐全部有效提交后，通知该任务主裁有待裁定事项（按审查去重）。
    private void notifyPending(UUID work, String phase, UUID review) {
        var row=db.sql("""
                SELECT w.lead_id,w.project_id,t.title,p.name FROM work_items w JOIN tasks t ON t.id=w.task_id
                JOIN projects p ON p.id=w.project_id WHERE w.id=?
                """).param(work).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getString(3),r.getString(4)}).single();
        String label=switch (phase) { case "SEGMENTING" -> "切分一致性"; case "LABELING" -> "命题标注"; default -> "论证关系"; };
        support.notify((UUID)row[0],"REVIEW_PENDING","收到待裁定事项",
                "项目「"+row[3]+"」的任务「"+row[2]+"」的"+label+"阶段已收齐提交，等待你裁定。",
                "/#/projects/"+row[1]+"?tab=任务轮次","review-pending:"+review);
    }

    // 单人摘要只纳入真实的提交 ID，concat_ws 跳过空的第二席。双人摘要字段与顺序保持不变。
    private UUID createReview(UUID work, String phase, List<Input> inputs) {
        var review = db.sql("""
                INSERT INTO reviews(project_id,work_item_id,phase,input_sha256)
                SELECT w.project_id,w.id,?,sha256(convert_to(concat_ws('|',w.policy_version,
                    encode(g.rules_sha256,'hex'),w.document_version_id,?,?::uuid),'UTF8'))
                FROM work_items w JOIN guide_versions g ON g.id=w.guide_version_id
                WHERE w.id=? AND w.stage=? RETURNING id
                """).param(phase).param(inputs.getFirst().submission_id())
                .param(inputs.size()==2 ? inputs.getLast().submission_id() : null)
                .param(work).param(phase).query(UUID.class).single();
        for (var input : inputs) {
            db.sql("""
                    INSERT INTO review_inputs(project_id,work_item_id,phase,review_id,assignment_id,submission_id)
                    SELECT project_id,work_item_id,phase,?,assignment_id,id FROM submissions WHERE id=?
                    """).param(review).param(input.submission_id()).update();
        }
        return review;
    }

    private String move(UUID work, String phase) {
        var stage = switch (phase) {
            case "SEGMENTING" -> "SEGMENT_REVIEW";
            case "LABELING" -> "LABEL_REVIEW";
            default -> "FINAL_REVIEW";
        };
        db.sql("UPDATE work_items SET stage=? WHERE id=?").param(stage).param(work).update();
        return stage;
    }
}
