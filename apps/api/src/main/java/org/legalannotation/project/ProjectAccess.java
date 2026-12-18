package org.legalannotation.project;

import java.util.UUID;

import org.legalannotation.auth.Accounts.Identity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

@Service
class ProjectAccess {
    record Actor(UUID project, UUID user, boolean manager, boolean annotator, boolean reviewer, boolean exporter,
                 boolean teacher, boolean publisher, String projectStatus) {
        boolean writable() { return "IN_PROGRESS".equals(projectStatus) || "DRAFT".equals(projectStatus) && manager; }
        boolean readOnly() { return "PAUSED".equals(projectStatus) || "COMPLETED".equals(projectStatus) || "ARCHIVED".equals(projectStatus); }
        private static void require(boolean allowed) {
            if (!allowed) throw ProjectError.forbidden();
        }

        void requirePublisher() {
            requireTeacher();
            require(publisher);
        }

        void requireTeacher() {
            require(teacher);
        }

        void requireExport() {
            require(exporter);
        }

        void requireManager() {
            require(manager);
        }

        void requireAnnotator() {
            require(annotator);
        }
    }

    private final JdbcClient db;
    private final ObjectMapper json;

    ProjectAccess(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    Actor member(UUID project) {
        var identity = (Identity) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        return db.sql("""
                SELECT m.project_id, m.user_id, m.can_manage, m.can_annotate, m.can_review, m.can_export, m.can_teach, m.can_publish_examples, p.status
                FROM project_members m JOIN projects p ON p.id=m.project_id
                JOIN users u ON u.id=m.user_id
                WHERE p.id=? AND m.user_id=? AND p.active AND m.active AND u.enabled AND u.auth_version=?
                """).param(project).param(identity.id()).param(identity.version())
                .query((row, i) -> new Actor(project, identity.id(), row.getBoolean("can_manage"),
                        row.getBoolean("can_annotate"), row.getBoolean("can_review"), row.getBoolean("can_export"),
                        row.getBoolean("can_teach"), row.getBoolean("can_publish_examples"), row.getString("status")))
                .optional().orElseThrow(ProjectError::missing);
    }

    // 试点每个项目的写操作按事务排队。等锁后重新查权限，避免核权与撤权之间的竞态。
    Actor writer(UUID project) {
        lock(project);
        var actor = member(project);
        requireWritable(actor, false);
        return actor;
    }

    private static void requireWritable(Actor actor, boolean personalDraft) {
        String status = actor.projectStatus();
        if ("DELETED".equals(status) || "ARCHIVED".equals(status) || "COMPLETED".equals(status))
            throw new ProjectError(409,"PROJECT_READ_ONLY","项目已归档或只读，不能修改研究数据。");
        if ("PAUSED".equals(status))
            throw new ProjectError(409,"PROJECT_PAUSED","项目已暂停，请等待负责人恢复后再继续。");
        if (personalDraft || "DRAFT".equals(status)) {
            if (!"IN_PROGRESS".equals(status)) {
                if ("DRAFT".equals(status) && actor.manager()) return;
                throw new ProjectError(409,"PROJECT_NOT_STARTED","项目尚未启动，暂不能进行研究操作。");
            }
        }
    }

    // 个人草稿只写自己的 progress_id。共享锁允许不同草稿并行，但与提交、撤权、
    // 分派调整及裁决的同键排他锁互斥。等锁后重查权限，同一行仍由唯一键和修订号仲裁。
    Actor draftWriter(UUID project) {
        db.sql("SELECT pg_advisory_xact_lock_shared(hashtextextended(?::text, 0))")
                .param(project).query((row, i) -> true).single();
        var actor = member(project);
        if (!"IN_PROGRESS".equals(actor.projectStatus()))
            throw new ProjectError(409,"PROJECT_NOT_RUNNING","只有进行中的项目可以保存或提交研究草稿。");
        return actor;
    }

    // 学生不是研究项目成员，写入练习时也要与退班、撤权排队，锁后另查在班状态。
    void lock(UUID project) {
        db.sql("SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))")
                .param(project).query((row, i) -> true).single();
    }

    // 后台作业没有浏览器会话，按生成者当前账号、成员状态和项目权限核验。
    Actor exporter(UUID project, UUID user) {
        boolean allowed = db.sql("""
                SELECT EXISTS (SELECT FROM project_members m JOIN projects p ON p.id=m.project_id
                    JOIN users u ON u.id=m.user_id WHERE m.project_id=? AND m.user_id=?
                    AND p.active AND m.active AND m.can_export AND u.enabled)
                """).param(project).param(user).query(Boolean.class).single();
        if (!allowed) throw ProjectError.forbidden();
        return new Actor(project,user,false,false,false,true,false,false,"IN_PROGRESS");
    }

    Actor manager(UUID project) {
        var actor = writer(project);
        actor.requireManager();
        return actor;
    }

    void audit(Actor actor, UUID work, String action, Object details) {
        db.sql("""
                INSERT INTO audit_events(project_id, work_item_id, actor_id, action, details, occurred_at)
                VALUES (?, ?, ?, ?, ?::jsonb, clock_timestamp())
                """).param(actor.project()).param(work).param(actor.user()).param(action)
                .param(json.writeValueAsString(details)).update();
    }
}
