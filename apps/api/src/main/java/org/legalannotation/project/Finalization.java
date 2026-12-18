package org.legalannotation.project;

import java.net.URI;
import java.util.*;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.FinalResults.Result;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.Reviews.Review;

@Service
class Finalization {
    private final ProjectAccess access;
    private final Reviews reviews;
    private final FinalResults results;
    private final Receipts receipts;
    private final JdbcClient db;
    private final ObjectMapper json;
    private final AdminSupport support;

    Finalization(ProjectAccess access, Reviews reviews, FinalResults results, Receipts receipts,
                 JdbcClient db, ObjectMapper json, AdminSupport support) {
        this.access = access;
        this.reviews = reviews;
        this.results = results;
        this.receipts = receipts;
        this.db = db;
        this.json = json;
        this.support = support;
    }

    // 项目写锁先于轮次、审查行锁。重试也要重新核权，但不能让已签发状态挡住原请求。
    @Transactional
    ResponseEntity<?> sign(UUID project, UUID id, String key, String tag, JsonNode body) {
        Actor actor = access.writer(project);
        UUID work = lock(actor,id);
        Inputs.fields(body,"input_sha256");
        String digest = Inputs.text(body.get("input_sha256"),64);
        if (!digest.matches("[0-9a-f]{64}")) throw ProjectError.malformed();
        var request = receipts.request(actor,"finalize",key,List.of(id,tag,digest));
        boolean repeated = results.repeated(request,work);
        var existing = results.existing(work);
        if (existing.isPresent()) {
            Result result = existing.get();
            requireSame(result,id,tag,digest);
            if (!repeated) results.remember(request,result);
            return response(project,result,200);
        }

        Review review = reviews.read(actor,id);
        if (!review.tag().equals(tag)) {
            return ResponseEntity.status(412).body(new DraftController.Conflict("REVIEW_VERSION_CONFLICT",
                    "审查已变更，请刷新后重新核对。",org.legalannotation.ops.RequestLog.id(),review.tag(),review.revision()));
        }
        requireInputs(review,digest);
        requireReady(review);
        var result = results.freeze(actor,review);
        results.remember(request,result);
        access.audit(actor,work,"FINALIZED",Map.of("review_id",id,"revision",review.revision(),
                "result_id",result.result_id(),"input_sha256",digest));
        notifyFinalized(project, work, result);
        return response(project,result,201);
    }

    // M6-09B 通知：正式定稿只签发一次；通知所有有效项目成员及签发人，按 定稿+用户 去重。
    private void notifyFinalized(UUID project, UUID work, Result result) {
        var info=db.sql("SELECT t.title,p.name FROM work_items w JOIN tasks t ON t.id=w.task_id JOIN projects p ON p.id=w.project_id WHERE w.id=?")
                .param(work).query((r,i) -> new Object[]{r.getString(1),r.getString(2)}).single();
        var users=db.sql("""
                SELECT id FROM users u WHERE u.enabled AND (
                  u.id IN (SELECT user_id FROM project_members WHERE project_id=? AND active)
                  OR u.id IN (SELECT user_id FROM assignments WHERE project_id=?))
                """).param(project).param(project).query(UUID.class).list();
        for (UUID user : users) support.notify(user,"RESEARCH_FINALIZED","研究成果已定稿",
                "项目「"+info[1]+"」的任务「"+info[0]+"」已由主裁签发定稿，可在定稿下载中按权限查看。",
                "/#/projects/"+project+"?tab=定稿下载","finalized:"+result.result_id()+":"+user);
    }

    private UUID lock(Actor actor, UUID id) {
        if (!actor.reviewer()) throw ProjectError.missing();
        var work = db.sql("""
                SELECT w.id FROM work_items w JOIN reviews r ON w.id=r.work_item_id
                WHERE r.id=? AND w.project_id=? AND w.lead_id=? AND r.phase='RELATING' AND w.trial_reason IS NULL
                FOR UPDATE OF w
                """).param(id).param(actor.project()).param(actor.user()).query(UUID.class)
                .optional().orElseThrow(ProjectError::missing);
        db.sql("SELECT id FROM reviews WHERE id=? FOR UPDATE").param(id).query(UUID.class).single();
        return work;
    }

    private void requireSame(Result result, UUID id, String tag, String digest) {
        String original = "\"review-" + result.review_id() + "-OPEN-r" + result.review_revision() + "\"";
        if (!result.review_id().equals(id) || !original.equals(tag) || !result.input_sha256().equals(digest)) {
            throw new ProjectError(409,"ALREADY_FINALIZED","本轮已经签发其他版本，请刷新查看定稿。");
        }
    }

    // 与 ReviewInputs.advance 使用同一快照顺序和摘要字段。两份当前提交必须来自不同席位和同一统一切分。
    private void requireInputs(Review review, String digest) {
        boolean valid = db.sql("""
                SELECT count(DISTINCT a.user_id)=2 AND count(*)=2 AND
                    sha256(convert_to(concat_ws('|',w.policy_version,encode(g.rules_sha256,'hex'),
                        w.document_version_id,string_agg(s.id::text,'|' ORDER BY s.id)),'UTF8'))=r.input_sha256
                FROM reviews r JOIN work_items w ON w.id=r.work_item_id
                JOIN guide_versions g ON g.id=w.guide_version_id
                JOIN review_inputs i ON i.review_id=r.id
                JOIN submissions s ON s.id=i.submission_id
                JOIN phase_progress p ON p.id=s.progress_id
                JOIN assignments a ON a.id=i.assignment_id
                WHERE r.id=? AND w.stage='FINAL_REVIEW' AND r.status='OPEN' AND s.diagram_confirmed
                  AND p.is_current AND p.state='SUBMITTED' AND p.segment_set_id=w.current_segment_set_id
                  AND a.revoked_at IS NULL AND a.user_id<>w.lead_id
                GROUP BY w.policy_version,g.rules_sha256,w.document_version_id,r.input_sha256
                """).param(review.review_id()).query(Boolean.class).optional().orElse(false);
        if (!valid || !review.input_sha256().equals(digest)) {
            throw new ProjectError(409,"REVIEW_INPUT_CHANGED","终审输入已变化，请重新核对两份有效提交。");
        }
    }

    private void requireReady(Review review) {
        if (review.candidate()==null || !Objects.equals(review.diagram_checked_revision(),review.revision())) {
            throw blocked();
        }
        if (review.hasBlockingIssues()) throw blocked();
        ExpertLedger.requireResolved(review.expert_events());
        if (review.candidate().graph().path("spans").isEmpty()) throw blocked();
        var decisions = review.issues().stream().map(ReviewDrafts.Issue::decision).toList();
        new ReviewChoices(review,review.candidate()).validate(json.valueToTree(decisions));
        DiagramRules.check(review.candidate().graph(),review.candidate().layout(),true);
    }

    private ProjectError blocked() {
        return new ProjectError(409,"SIGNATURE_BLOCKED","请先保存裁定稿，处理全部分歧和疑难项，并确认本版图示。");
    }

    private ResponseEntity<Result> response(UUID project, Result result, int status) {
        var uri = URI.create("/api/v1/projects/" + project + "/results/" + result.result_id());
        return ResponseEntity.status(status).location(uri).body(result);
    }
}
