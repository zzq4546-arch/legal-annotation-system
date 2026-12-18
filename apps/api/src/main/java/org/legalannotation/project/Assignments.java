package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.UUID;

import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

// 列表、领取和草稿共用这一套归属与轮次检查，防止从不同入口读到不同范围。
@Service
class Assignments {
    record Progress(UUID progress_id, String phase, int attempt, String state,
                    UUID segment_set_id, UUID submission_id, String return_reason) {}
    record Summary(UUID assignment_id, UUID work_item_id, String work_item_stage,
                   String document_title, Progress my_progress, String task_title,
                   UUID guide_version_id, boolean acknowledged, boolean paused, String trial_reason, String trial_feedback) {}
    record History(UUID submission_id, String phase, int attempt) {}

    private List<History> history(UUID assignment) {
        return db.sql("""
                SELECT s.id,p.phase,p.attempt FROM submissions s JOIN phase_progress p ON p.id=s.progress_id
                WHERE s.assignment_id=? ORDER BY s.submitted_at DESC
                """).param(assignment).query((r,i) -> new History(r.getObject(1,UUID.class),
                        r.getString(2),r.getInt(3))).list();
    }

    record Assignment(UUID assignment_id, UUID work_item_id, String work_item_stage,
                      Documents.Document document, GuideSummary guide, Progress my_progress,
                      boolean may_edit, boolean may_submit, DraftEdit initial_draft, List<History> history,
                      String trial_reason, String trial_feedback) {}

    // 盲标列表和详情必须走同一条归属查询。列表里不返回其他人的账号、状态或正文。
    private static final String MINE = """
            SELECT a.id, a.work_item_id, w.stage, d.title, w.title AS task_title,
                   w.document_version_id, w.guide_version_id, g.version, encode(g.rules_sha256,'hex') AS digest,
                   p.id AS progress_id, p.phase, p.attempt, p.state, p.segment_set_id, p.return_reason, s.id AS submission_id, ack.user_id IS NOT NULL AS acknowledged,
                   (NOT w.lead_valid OR w.valid_count<>w.required_count) AS paused,w.trial_reason,w.trial_feedback
            FROM assignments a JOIN round_readiness w ON w.id=a.work_item_id
            JOIN document_versions v ON v.id=w.document_version_id JOIN documents d ON d.id=v.document_id
            JOIN guide_versions g ON g.id=w.guide_version_id
            LEFT JOIN guide_acknowledgements ack ON ack.guide_version_id=g.id AND ack.user_id=a.user_id
            JOIN phase_progress p ON p.assignment_id=a.id AND p.is_current AND p.phase=
              CASE WHEN w.stage IN ('LABELING','LABEL_REVIEW') THEN 'LABELING'
                   WHEN w.stage IN ('RELATING','FINAL_REVIEW','FINALIZED','ARCHIVED','TRIAL_COMPLETED') THEN 'RELATING' ELSE 'SEGMENTING' END
            LEFT JOIN submissions s ON s.progress_id=p.id
            WHERE a.project_id=:project AND a.user_id=:user AND a.revoked_at IS NULL
            """;
    private static final String PRIORITY = """
            ORDER BY (p.state='IN_PROGRESS') DESC, (w.stage='SEGMENTING') DESC, a.assigned_at,a.id
            """;
    private final JdbcClient db;
    private final ProjectAccess access;
    private final Documents documents;
    private final StartingDraft initialDraft;

    Assignments(JdbcClient db, ProjectAccess access, Documents documents, StartingDraft initialDraft) {
        this.initialDraft = initialDraft;
        this.db = db;
        this.access = access;
        this.documents = documents;
    }

    private JdbcClient.StatementSpec mine(Actor actor, String clause) {
        actor.requireAnnotator();
        return db.sql(MINE + clause).param("project",actor.project()).param("user",actor.user());
    }

    Page<Summary> list(Actor actor, PageQuery page) {
        var query = mine(actor, PRIORITY + " LIMIT :size OFFSET :skip");
        return page.fetch(query, this::summary);
    }

    private Summary summary(ResultSet row, int index) throws SQLException {
        var progress = new Progress(row.getObject("progress_id",UUID.class), row.getString("phase"),
                row.getInt("attempt"), row.getString("state"), row.getObject("segment_set_id",UUID.class),
                row.getObject("submission_id",UUID.class), row.getString("return_reason"));
        return new Summary(row.getObject("id",UUID.class), row.getObject("work_item_id",UUID.class),
                row.getString("stage"), row.getString("title"), progress, row.getString("task_title"),
                row.getObject("guide_version_id",UUID.class), row.getBoolean("acknowledged"), row.getBoolean("paused"),
                row.getString("trial_reason"),row.getString("trial_feedback"));
    }

    Assignment next(Actor actor) {
        var id = mine(actor, """
                AND w.stage=p.phase AND w.lead_valid AND w.valid_count=w.required_count
                AND ack.user_id IS NOT NULL AND p.state IN ('IN_PROGRESS','READY')
                """ + PRIORITY + " LIMIT 1").query((row,i) -> row.getObject("id",UUID.class))
                .optional().orElseThrow(() -> ProjectError.conflict("暂无可领取的任务。"));
        return open(actor, id, true);
    }

    Assignment forDraft(Actor actor, UUID id, UUID progress) {
        // 新尝试即使还未领取，旧页也必须收到只读提示，不能把旧内容带到新尝试。
        return load(actor,id,false,progress);
    }

    private record Owned(Summary item, UUID document, GuideSummary guide) {}

    Assignment open(Actor actor, UUID id, boolean claim) {
        return load(actor,id,claim,null);
    }

    private Assignment load(Actor actor, UUID id, boolean claim, UUID expected) {
        var owned = mine(actor, " AND a.id=:id").param("id",id).query((row,i) ->
                new Owned(summary(row,i), row.getObject("document_version_id",UUID.class),
                        new GuideSummary(row.getObject("guide_version_id",UUID.class),
                                row.getString("version"),row.getString("digest"))))
                .optional().orElseThrow(ProjectError::missing);
        var item = owned.item();
        requireReady(item);
        var progress = item.my_progress();
        requireExpected(progress,expected);
        if (claim && progress.state().equals("READY")) progress = begin(actor, item);
        boolean editing = progress.state().equals("IN_PROGRESS");
        requireClaimed(progress);
        var initial = initialDraft.read(progress,owned.document(), item.guide_version_id());
        return new Assignment(id, item.work_item_id(), item.work_item_stage(),
                documents.read(actor.project(), owned.document()), owned.guide(), progress, editing, editing, editing ? initial : null,
                expected == null ? history(id) : List.of(),item.trial_reason(),item.trial_feedback());
    }

    private void requireExpected(Progress progress, UUID expected) {
        if (expected == null) return;
        if (!progress.progress_id().equals(expected) || progress.submission_id()!=null) {
            throw new ProjectError(409, "PROGRESS_STALE", "当前尝试已变更，请重新打开任务。");
        }
    }

    private void requireClaimed(Progress progress) {
        if (!List.of("IN_PROGRESS", "SUBMITTED").contains(progress.state())) throw ProjectError.conflict("请先领取本人任务。");
    }

    private void requireReady(Summary item) {
        if (item.paused()) throw ProjectError.conflict("分派或人员资格不完整，任务已暂停。");
        if (!item.acknowledged()) throw ProjectError.conflict("请先确认已阅读本轮指南。");
        if (item.work_item_stage().equals("PREPARING")) throw ProjectError.conflict("任务尚未开启。");
    }

    private Progress begin(Actor actor, Summary item) {
        var progress = item.my_progress();
        db.sql("UPDATE phase_progress SET state='IN_PROGRESS' WHERE id=? AND state='READY'")
                .param(progress.progress_id()).update();
        access.audit(actor, item.work_item_id(), "ASSIGNMENT_CLAIMED", java.util.Map.of("assignment_id",item.assignment_id()));
        return new Progress(progress.progress_id(),progress.phase(),progress.attempt(),"IN_PROGRESS",progress.segment_set_id(),null,progress.return_reason());
    }
}
