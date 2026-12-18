package org.legalannotation.project;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.Reviews.Review;

// 调用方持有项目写锁。所有判断都重新读取当前尝试和审查版本，不能用页面上的旧指标放行。
@Service
class ReviewActions {
    private final JdbcClient db;
    private final ObjectMapper json;
    private final ProjectAccess access;
    private final ReviewInputs inputs;
    private final WorkItems work;
    private final AdminSupport support;

    ReviewActions(JdbcClient db, ObjectMapper json, ProjectAccess access, ReviewInputs inputs, WorkItems work, AdminSupport support) {
        this.db = db;
        this.json = json;
        this.access = access;
        this.inputs = inputs;
        this.work = work;
        this.support = support;
    }

    void requireCurrent(Review review, JsonNode body) {
        if (!review.input_sha256().equals(body.path("input_sha256").asString(""))) {
            throw ProjectError.conflict("输入摘要已变更，请刷新轮次。");
        }
        var current = inputs.current(review.work_item_id(),review.phase());
        if (current.size()!=review.requiredCount() || !Set.copyOf(current).equals(Set.copyOf(review.inputs()))) {
            throw ProjectError.conflict("审查已失效。");
        }
        boolean available = db.sql("""
                SELECT stage NOT IN ('FINALIZED','ARCHIVED','PREPARING','TRIAL_COMPLETED') FROM work_items WHERE id=?
                """).param(review.work_item_id()).query(Boolean.class).single();
        if (!available) throw ProjectError.conflict("当前阶段不可退回或发布。");
    }

    WorkItems.Work align(Actor actor, Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256","segments","reason");
        requireOpen(review,"SEGMENTING");
        if (review.trial_reason()==null && !review.segmentation_metric().passes()) {
            throw ProjectError.invalid("一致率必须严格超过 80%。");
        }
        String reason = Inputs.text(body.get("reason"),2000);
        var spans = unify(review,body.get("segments"));
        var id = db.sql("""
                INSERT INTO segment_sets(project_id,work_item_id,review_id,version_no,segments,published_by)
                SELECT ?,?,?,coalesce(max(version_no),0)+1,?::jsonb,? FROM segment_sets WHERE work_item_id=?
                RETURNING id
                """).param(actor.project()).param(review.work_item_id()).param(review.review_id())
                .param(spans.toString()).param(actor.user()).param(review.work_item_id()).query(UUID.class).single();
        db.sql("UPDATE work_items SET current_segment_set_id=? WHERE id=?").param(id).param(review.work_item_id()).update();
        return approve(actor,review,"LABELING",reason);
    }

    private JsonNode unify(Review review, JsonNode coordinates) {
        if (!coordinates.isArray() || coordinates.size()>10000) throw ProjectError.invalid("区间数量不合法。");
        var graph = json.createObjectNode();
        var spans = graph.putArray("spans");
        for (var pair : coordinates) {
            Inputs.fields(pair,"start","end");
            var row = spans.addObject();
            row.put("id",UUID.randomUUID().toString()).put("kind","pending").putNull("label").putNull("unit_id");
            row.set("start",pair.get("start"));
            row.set("end",pair.get("end"));
        }
        var doc = review.document();
        var edit = new DraftEdit(graph,json.createObjectNode());
        edit.checkSegments(doc.text(),doc.reasoning_span());
        edit.requireCoverage(doc.text(),doc.reasoning_span());
        return spans;
    }

    static void requireOpen(Review review, String phase) {
        if (!review.status().equals("OPEN") || !review.phase().equals(phase)) {
            throw ProjectError.conflict("当前审查已关闭或阶段不匹配。");
        }
    }

    WorkItems.Work approveLabels(Actor actor, Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256");
        requireOpen(review,"LABELING");
        String reason = review.trial_reason()==null ? "主裁确认两份独立要素快照。" : "主裁确认单人试标要素。";
        return approve(actor,review,"RELATING",reason);
    }

    // 校准只记录反馈。已提交的图始终只读，不走签发、正式指标或导出路径。
    WorkItems.Work completeTrial(Actor actor, Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256","feedback");
        requireOpen(review,"RELATING");
        if (review.trial_reason()==null) throw ProjectError.conflict("正式轮次须通过主裁签发完成。");
        String feedback = Inputs.text(body.get("feedback"),2000);
        recordApproval(review,feedback);
        WorkItems.Work updated=advance(actor,review,"TRIAL_COMPLETED",feedback);
        notifyAnnotators(review,"REVIEW_COMPLETED","试标校准已完成","主裁已返回试标校准意见，请查看反馈。");
        return updated;
    }

    private void recordApproval(Review review, String reason) {
        db.sql("""
                UPDATE reviews SET status='APPROVED',revision=revision+1,reason=? WHERE id=?
                """).param(reason).param(review.review_id()).update();
    }

    private WorkItems.Work approve(Actor actor, Review review, String next, String reason) {
        recordApproval(review,reason);
        for (var input : review.inputs()) start(review,input,next,null);
        WorkItems.Work updated=advance(actor,review,next,reason);
        notifyAnnotators(review,"REVIEW_COMPLETED","裁定完成",phaseDone(review.phase())+"裁定已完成，请继续下一阶段标注。");
        return updated;
    }

    // 每人每阶段的次数只增不减。重开只复制本人同阶段来源，跨阶段保留统一底稿和本人标签依据。
    private void start(Review review, ReviewInputs.Input input, String phase, String reason) {
        db.sql("""
                INSERT INTO phase_progress(project_id,work_item_id,assignment_id,phase,attempt,segment_set_id,
                                           base_label_submission_id,return_reason,source_submission_id)
                SELECT p.project_id,p.work_item_id,p.assignment_id,?,
                       (SELECT coalesce(max(attempt),0)+1 FROM phase_progress WHERE assignment_id=p.assignment_id AND phase=?),
                       CASE WHEN ?='SEGMENTING' THEN NULL ELSE w.current_segment_set_id END,
                       CASE WHEN ?='RELATING' THEN coalesce(p.base_label_submission_id,s.id) END,?,
                       CASE WHEN p.phase=? THEN s.id END
                FROM submissions s JOIN phase_progress p ON p.id=s.progress_id JOIN work_items w ON w.id=s.work_item_id
                WHERE s.id=?
                """).param(phase).param(phase).param(phase).param(phase).param(reason).param(phase)
                .param(input.submission_id()).update();
    }

    WorkItems.Work reopen(Actor actor, Review review, JsonNode body) {
        String reason = Inputs.text(body.path("reason"),2000);
        var selected = targets(review,body);
        invalidate(review);
        access.audit(actor,review.work_item_id(),"ATTEMPTS_REOPENED",Map.of("review_id",review.review_id(),"assignment_ids",selected));
        for (var input : review.inputs()) {
            if (!selected.contains(input.assignment_id())) continue;
            db.sql("""
                    UPDATE phase_progress SET state='RETURNED',is_current=false
                    WHERE id=(SELECT progress_id FROM submissions WHERE id=?)
                    """).param(input.submission_id()).update();
            start(review,input,review.phase(),reason);
            notifyAssignedUser(input.assignment_id(),"RETURN_REQUESTED","收到重做要求",
                    phaseDone(review.phase())+"阶段被退回，请查看原因并重新提交。原因："+shortReason(reason),
                    "review-return:"+review.review_id()+":"+input.assignment_id());
        }
        return advance(actor,review,review.phase(),reason);
    }

    // M6-09B 通知辅助：只发送任务标题、阶段与原因，不包含其他成员的独立标注内容。
    private String phaseDone(String phase) {
        return switch (phase) { case "SEGMENTING" -> "切分"; case "LABELING" -> "命题标注"; default -> "论证关系"; };
    }

    private String shortReason(String reason) {
        return reason.length()<=300 ? reason : reason.substring(0,300)+"…";
    }

    private void notifyAnnotators(Review review, String kind, String title, String body) {
        var ctx=db.sql("SELECT w.project_id,t.title,p.name FROM work_items w JOIN tasks t ON t.id=w.task_id JOIN projects p ON p.id=w.project_id WHERE w.id=?")
                .param(review.work_item_id()).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getString(2),r.getString(3)}).single();
        for (var input : review.inputs()) {
            UUID user=db.sql("SELECT user_id FROM assignments WHERE id=?").param(input.assignment_id()).query(UUID.class).single();
            support.notify(user,kind,title,"项目「"+ctx[2]+"」的任务「"+ctx[1]+"」："+body,
                    "/#/projects/"+ctx[0]+"?tab=我的任务","review-event:"+review.review_id()+":"+input.assignment_id()+":"+kind);
        }
    }

    private void notifyAssignedUser(UUID assignment, String kind, String title, String body, String dedupe) {
        var row=db.sql("""
                SELECT a.user_id,w.project_id,t.title,p.name FROM assignments a JOIN work_items w ON w.id=a.work_item_id
                JOIN tasks t ON t.id=w.task_id JOIN projects p ON p.id=w.project_id WHERE a.id=?
                """).param(assignment).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getString(3),r.getString(4)}).single();
        support.notify((UUID)row[0],kind,title,"项目「"+row[3]+"」的任务「"+row[2]+"」："+body,"/#/projects/"+row[1]+"?tab=我的任务",dedupe);
    }

    private Set<UUID> targets(Review review, JsonNode body) {
        if (review.status().equals("APPROVED")) {
            Inputs.fields(body,"input_sha256","assignment_ids","reason","impact_sha256");
            if (!review.impact_sha256().equals(body.get("impact_sha256").asString(""))) {
                throw ProjectError.conflict("受影响的版本已变化，请重新预览。");
            }
        } else {
            requireOpen(review,review.phase());
            Inputs.fields(body,"input_sha256","assignment_ids","reason");
        }
        return selection(review,body.get("assignment_ids"));
    }

    private boolean validCount(JsonNode ids) {
        return ids.isArray() && ids.size() > 0 && ids.size() <= 2;
    }

    private Set<UUID> selection(Review review, JsonNode ids) {
        if (!validCount(ids)) throw ProjectError.malformed();
        var members = review.inputs().stream().map(ReviewInputs.Input::assignment_id).toList();
        var selected = new HashSet<UUID>();
        for (var value : ids) {
            UUID id = Inputs.id(value);
            if (!members.contains(id) || !selected.add(id)) throw ProjectError.invalid("请选择本次审查中的分派。");
        }
        return selected;
    }

    // 上游重做让两个席位的下游版本同时失效。快照、底稿和审查输入一律保留。
    private void invalidate(Review review) {
        UUID workId = review.work_item_id();
        var sequence = List.of("SEGMENTING","LABELING","RELATING");
        for (var later : sequence.subList(sequence.indexOf(review.phase())+1,sequence.size())) {
            db.sql("UPDATE phase_progress SET is_current=false WHERE work_item_id=? AND is_current AND phase=?")
                    .param(workId).param(later).update();
            db.sql("""
                    UPDATE reviews SET status='SUPERSEDED',revision=revision+1,diagram_checked_revision=NULL
                    WHERE work_item_id=? AND phase=? AND status IN ('OPEN','APPROVED')
                    """).param(workId).param(later).update();
        }
        if (review.phase().equals("SEGMENTING")) {
            db.sql("UPDATE work_items SET current_segment_set_id=NULL WHERE id=?").param(workId).update();
        }
        db.sql("UPDATE reviews SET status='SUPERSEDED',revision=revision+1,diagram_checked_revision=NULL WHERE id=?")
                .param(review.review_id()).update();
    }

    private WorkItems.Work advance(Actor actor, Review review, String next, String reason) {
        db.sql("UPDATE work_items SET stage=? WHERE id=?").param(next).param(review.work_item_id()).update();
        access.audit(actor,review.work_item_id(),next.equals(review.phase()) ? "REVIEW_RETURNED" : "REVIEW_APPROVED",
                Map.of("review_id",review.review_id(),"input_sha256",review.input_sha256(),"reason",reason,
                        "next",next,"impact",review.impact()));
        return work.get(actor,review.work_item_id());
    }
}
