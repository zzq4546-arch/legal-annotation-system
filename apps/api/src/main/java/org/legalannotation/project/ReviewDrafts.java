package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.GraphComparison.Row;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.Reviews.Review;

@Repository
class ReviewDrafts {
    record Issue(UUID issue_id, String object_key, boolean blocking, boolean resolved, JsonNode decision) {}
    private final JdbcClient db;
    private final ObjectMapper json;
    private final ProjectAccess access;

    ReviewDrafts(JdbcClient db, ObjectMapper json, ProjectAccess access) {
        this.db = db;
        this.json = json;
        this.access = access;
    }

    // 旧审查也可直接只读打开。分歧 ID 在同一次审查内稳定，第一次保存时才落库。
    List<Issue> issues(UUID review, List<Row> rows) {
        if (rows.isEmpty()) return List.of();
        var decisions = db.sql("""
                SELECT DISTINCT ON (i.id) i.id,d.decision || jsonb_build_object('reason',d.reason)
                FROM review_issues i JOIN review_decisions d ON d.issue_id=i.id
                WHERE i.review_id=? AND i.resolved ORDER BY i.id,d.review_revision DESC
                """).param(review).query((r,n) -> Map.entry(r.getObject(1,UUID.class),json.readTree(r.getString(2))))
                .list().stream().collect(java.util.stream.Collectors.toMap(Map.Entry::getKey,Map.Entry::getValue));
        return rows.stream().filter(row -> !row.differences().isEmpty()).map(row -> {
            var id = UUID.nameUUIDFromBytes((review + "/" + row.object_key()).getBytes(StandardCharsets.UTF_8));
            return new Issue(id,row.object_key(),true,decisions.containsKey(id),decisions.get(id));
        }).toList();
    }

    // 项目写锁和 If-Match 已由控制器核对。整图、未决状态、追加的决定和审计同事务提交。
    void save(Actor actor, Review review, JsonNode body) {
        ReviewActions.requireOpen(review,"RELATING");
        Inputs.fields(body,"input_sha256","graph","layout","decisions");
        var edit = new DraftEdit(body.get("graph"),body.get("layout"));
        var changes = new ReviewChoices(review,edit).validate(body.get("decisions"));
        int count = db.sql("""
                UPDATE reviews r SET candidate=?::jsonb,layout=?::jsonb,revision=revision+1,diagram_checked_revision=NULL
                FROM work_items w WHERE w.id=r.work_item_id AND w.stage='FINAL_REVIEW' AND r.id=? AND r.revision=?
                """).param(edit.graph().toString()).param(edit.layout().toString())
                .param(review.review_id()).param(review.revision()).update();
        if (count!=1) throw ProjectError.conflict("终审已变更，请重新打开轮次。");
        recordChanges(actor,review,changes);
        access.audit(actor,review.work_item_id(),"REVIEW_DRAFT_SAVED",Map.of("review_id",review.review_id(),
                "input_sha256",review.input_sha256(),"revision",review.revision()+1,"resolved",changes.size()));
    }

    private void recordChanges(Actor actor, Review review, Map<UUID,JsonNode> choices) {
        var changed = new ArrayList<Issue>();
        for (var issue : review.issues()) {
            var decision = choices.get(issue.issue_id());
            if (review.candidate()!=null && Objects.equals(decision,issue.decision())) continue;
            changed.add(new Issue(issue.issue_id(),issue.object_key(),true,decision!=null,decision));
        }
        if (changed.isEmpty()) return;
        // 只写变化项。取消决定时恢复待处理，保留原理由与作者供历史追踪。
        db.sql("""
                WITH items AS (
                    SELECT * FROM jsonb_to_recordset(?::jsonb)
                    AS x(issue_id uuid,object_key text,resolved boolean,decision jsonb)
                ), saved AS (
                    INSERT INTO review_issues(id,project_id,work_item_id,phase,review_id,object_key,resolved)
                    SELECT issue_id,?,?,'RELATING',?,object_key,resolved FROM items
                    ON CONFLICT (review_id,object_key) DO UPDATE SET resolved=excluded.resolved RETURNING id
                )
                INSERT INTO review_decisions(project_id,issue_id,author_id,review_revision,decision,reason)
                SELECT ?,id,?,?,decision-'reason',decision->>'reason' FROM saved JOIN items ON issue_id=id WHERE resolved
                """).param(json.writeValueAsString(changed)).param(actor.project()).param(review.work_item_id())
                .param(review.review_id()).param(actor.project()).param(actor.user()).param(review.revision()+1).update();
    }
}
