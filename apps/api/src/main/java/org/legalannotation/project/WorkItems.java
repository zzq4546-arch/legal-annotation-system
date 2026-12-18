package org.legalannotation.project;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
class WorkItems {
    record Task(String title, UUID document, UUID guide, List<UUID> annotators, UUID lead) {
        static Task trial(JsonNode input) {
            Inputs.fields(input,"title","document_version_id","guide_version_id","annotator_id","lead_user_id","reason");
            var annotator = Inputs.id(input.get("annotator_id"));
            var lead = Inputs.id(input.get("lead_user_id"));
            if (annotator.equals(lead)) throw ProjectError.invalid("试标员和主裁须使用不同账号。");
            return new Task(Inputs.text(input.get("title"),200),Inputs.id(input.get("document_version_id")),
                    Inputs.id(input.get("guide_version_id")),List.of(annotator),lead);
        }

        static Task parse(JsonNode input) {
            Inputs.fields(input,"title","document_version_id","guide_version_id","annotator_ids","lead_user_id");
            return formal(input,Inputs.id(input.get("document_version_id")),Inputs.text(input.get("title"),200));
        }

        static Task formal(JsonNode input, UUID version, String title) {
            var ids = input.get("annotator_ids");
            if (!ids.isArray() || ids.size() != 2) throw ProjectError.invalid("请选择两名标注员。");
            var pair = List.of(Inputs.id(ids.get(0)), Inputs.id(ids.get(1)));
            var lead = Inputs.id(input.get("lead_user_id"));
            if (java.util.stream.Stream.of(pair.getFirst(),pair.getLast(),lead).distinct().count()!=3) {
                throw ProjectError.invalid("主裁和两名标注员必须是三个不同账号。");
            }
            return new Task(title,version,Inputs.id(input.get("guide_version_id")),pair,lead);
        }
    }

    record Work(UUID task_id, UUID work_item_id, UUID document_version_id, UUID guide_version_id,
                UUID lead_user_id, String stage, UUID current_review_id, UUID result_id,
                String title, boolean paused, int read_count, UUID segment_review_id, JsonNode review_history,
                String trial_reason) {
        int requiredCount() { return trial_reason==null ? 2 : 1; }
    }
    record Slot(UUID assignment_id, String login, boolean acknowledged, boolean revoked) {}

    private final JdbcClient db;
    private final ProjectAccess access;
    private final tools.jackson.databind.ObjectMapper json;
    private final AdminSupport support;

    WorkItems(JdbcClient db, ProjectAccess access, tools.jackson.databind.ObjectMapper json, AdminSupport support) {
        this.json = json;
        this.db = db;
        this.access = access;
        this.support = support;
    }

    private static final String OVERVIEW = """
            SELECT w.*, (SELECT r.id FROM reviews r WHERE r.work_item_id=w.id AND
                (r.status IN ('OPEN','SIGNED') OR (w.stage='TRIAL_COMPLETED' AND r.phase='RELATING'
                  AND r.status='APPROVED'))) AS review_id,
                   (SELECT f.id FROM final_results f WHERE f.work_item_id=w.id) AS result_id,
                   (SELECT s.review_id FROM segment_sets s JOIN work_items k ON k.current_segment_set_id=s.id
                    WHERE k.id=w.id) AS segment_review_id,
                   CASE WHEN w.lead_id=:viewer THEN (SELECT jsonb_agg(jsonb_build_object(
                        'id',r.id,'phase',r.phase,'status',r.status) ORDER BY r.phase,r.id)
                        FROM reviews r WHERE r.work_item_id=w.id AND r.status IN ('APPROVED','SUPERSEDED')) END AS history
            FROM round_readiness w
            """;

    Page<Work> list(Actor actor, PageQuery page) {
        if (!actor.manager() && !actor.reviewer()) throw ProjectError.forbidden();
        var query = db.sql(OVERVIEW + """
                WHERE project_id=:project AND (:manager OR lead_id=:user)
                ORDER BY title,id LIMIT :size OFFSET :skip
                """).param("project",actor.project()).param("manager",actor.manager()).param("user",actor.user())
                .param("viewer",actor.user());
        return page.fetch(query, this::read);
    }

    Work get(Actor actor, UUID id) {
        var work = db.sql(OVERVIEW + " WHERE project_id=:project AND id=:id")
                .param("project",actor.project()).param("id",id).param("viewer",actor.user()).query(this::read).optional().orElseThrow(ProjectError::missing);
        if (actor.manager()) return work;
        if (actor.reviewer() && actor.user().equals(work.lead_user_id())) return work;
        throw ProjectError.missing();
    }

    private Work read(ResultSet row, int index) throws SQLException {
        boolean paused = !row.getBoolean("lead_valid") || row.getInt("valid_count") != row.getInt("required_count");
        return new Work(row.getObject("task_id",UUID.class), row.getObject("id",UUID.class),
                row.getObject("document_version_id",UUID.class), row.getObject("guide_version_id",UUID.class),
                row.getObject("lead_id",UUID.class), row.getString("stage"), row.getObject("review_id",UUID.class),
                row.getObject("result_id",UUID.class),
                row.getString("title"), paused, row.getInt("read_count"),row.getObject("segment_review_id",UUID.class),
                row.getString("history")==null ? json.createArrayNode() : json.readTree(row.getString("history")),
                row.getString("trial_reason"));
    }

    Work create(Actor actor, Task input, String trialReason) {
        checkReferences(actor.project(), input);
        var task = db.sql("INSERT INTO tasks(project_id,guide_version_id,title,created_by) VALUES (?,?,?,?) RETURNING id")
                .param(actor.project()).param(input.guide()).param(input.title()).param(actor.user())
                .query(UUID.class).single();
        var work = db.sql("""
                INSERT INTO work_items(project_id,task_id,document_version_id,guide_version_id,round_no,lead_id,policy_version,trial_reason)
                VALUES (?,?,?,?,1,?,?,?) RETURNING id
                """).param(actor.project()).param(task).param(input.document()).param(input.guide())
                .param(input.lead()).param(trialReason==null ? "metrics-v1" : "trial-v1").param(trialReason)
                .query(UUID.class).single();
        for (int i=0; i<input.annotators().size(); i++) assign(actor.project(),work,i+1,input.annotators().get(i));
        access.audit(actor,work,trialReason==null ? "TASK_CREATED" : "TRIAL_CREATED",input);
        notifyAssigned(actor.project(), work, input, trialReason==null);
        return get(actor, work);
    }

    // M6-09B 通知：任务创建时通知每位标注员与主裁（按 任务+用户 去重，幂等重试不会重复发送）。
    private void notifyAssigned(UUID project, UUID work, Task input, boolean formal) {
        String projectName=db.sql("SELECT name FROM projects WHERE id=?").param(project).query(String.class).single();
        String link="/#/projects/"+project+"?tab=我的任务";
        for (UUID user : input.annotators()) support.notify(user,"TASK_ASSIGNED",formal?"收到新的标注任务":"收到新的试标任务",
                "项目「"+projectName+"」的任务「"+input.title()+"」已分配给你，请确认标注指南后开始"+(formal?"独立切分。":"试标。"),link,"task-assigned:"+work+":"+user);
        support.notify(input.lead(),"TASK_ASSIGNED",formal?"收到新的裁定任务":"收到新的试标校准任务",
                "项目「"+projectName+"」的任务「"+input.title()+"」已分配你为主裁，请在标注员提交后审查。",link,"task-assigned:"+work+":"+input.lead());
    }

    private void checkReferences(UUID project, Task task) {
        boolean valid = db.sql("""
                SELECT EXISTS(SELECT FROM document_versions WHERE project_id=? AND id=?)
                   AND EXISTS(SELECT FROM guide_versions WHERE project_id=? AND id=? AND published_at<=now())
                """).param(project).param(task.document()).param(project).param(task.guide())
                .query(Boolean.class).single();
        if (!valid) throw ProjectError.missing();
        boolean eligible = db.sql("""
                SELECT count(*)=? FROM project_members m JOIN users u ON u.id=m.user_id
                WHERE m.project_id=? AND m.active AND u.enabled
                  AND ((m.user_id=? AND m.can_review) OR (m.user_id IN (?,?) AND m.can_annotate))
                """).param(task.annotators().size()+1).param(project).param(task.lead()).param(task.annotators().getFirst())
                .param(task.annotators().getLast()).query(Boolean.class).single();
        if (!eligible) throw ProjectError.invalid("请重新核对标注员与主裁的项目资格。");
    }

    private void assign(UUID project, UUID work, int slot, UUID user) {
        var assignment = db.sql("""
                INSERT INTO assignments(project_id,work_item_id,user_id,slot) VALUES (?,?,?,?) RETURNING id
                """).param(project).param(work).param(user).param(slot).query(UUID.class).single();
        db.sql("""
                INSERT INTO phase_progress(project_id,work_item_id,assignment_id,phase,attempt)
                VALUES (?,?,?,'SEGMENTING',1)
                """).param(project).param(work).param(assignment).update();
    }

    Work start(Actor actor, UUID id) {
        var work = get(actor, id);
        if (!work.stage().equals("PREPARING")) throw ProjectError.conflict("此轮次已启动。");
        if (work.paused()) throw ProjectError.conflict("人员资格或分派不完整，已暂停。");
        if (work.read_count() != work.requiredCount()) throw ProjectError.conflict("所有标注员均须确认本轮指南。");
        db.sql("UPDATE work_items SET stage='SEGMENTING' WHERE project_id=? AND id=?")
                .param(actor.project()).param(id).update();
        access.audit(actor, id, "SEGMENTING_STARTED", Map.of("guide_version_id", work.guide_version_id()));
        return get(actor, id);
    }

    List<Slot> slots(Actor actor, UUID work) {
        actor.requireManager();
        get(actor, work);
        return db.sql("""
                SELECT a.id,u.login,g.user_id IS NOT NULL AS acknowledged,a.revoked_at IS NOT NULL AS revoked
                FROM assignments a JOIN users u ON u.id=a.user_id JOIN work_items w ON w.id=a.work_item_id
                LEFT JOIN guide_acknowledgements g ON g.user_id=a.user_id AND g.guide_version_id=w.guide_version_id
                WHERE a.project_id=? AND a.work_item_id=? ORDER BY a.slot
                """).param(actor.project()).param(work).query((r,i) -> new Slot(r.getObject("id",UUID.class),
                        r.getString("login"),r.getBoolean("acknowledged"),r.getBoolean("revoked"))).list();
    }

    void revoke(Actor actor, UUID work, UUID id, String reason) {
        var stage = get(actor, work).stage();
        if (!List.of("PREPARING","SEGMENTING").contains(stage)) throw ProjectError.conflict("当前阶段不可撤销。");
        var state = db.sql("""
                SELECT state FROM phase_progress WHERE project_id=? AND work_item_id=? AND assignment_id=?
                AND phase='SEGMENTING' AND is_current
                """).param(actor.project()).param(work).param(id).query(String.class)
                .optional().orElseThrow(ProjectError::missing);
        if (state.equals("SUBMITTED")) throw ProjectError.conflict("已提交的输入不能直接移除。");
        int changed = db.sql("""
                UPDATE assignments SET revoked_at=clock_timestamp()
                WHERE project_id=? AND work_item_id=? AND id=? AND revoked_at IS NULL
                """).param(actor.project()).param(work).param(id).update();
        if (changed == 1) access.audit(actor, work, "ASSIGNMENT_REVOKED",
                Map.of("assignment_id", id, "previous_state", state, "reason", reason));
    }
}
