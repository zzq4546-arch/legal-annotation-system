-- 项目级操作发生在创建轮次之前，仍须记录在同一份只追加审计中。
ALTER TABLE projects ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE audit_events ALTER COLUMN work_item_id DROP NOT NULL;
ALTER TABLE audit_events ADD CONSTRAINT audit_scope CHECK (
    work_item_id IS NOT NULL OR action IN
    ('MEMBER_CHANGED','MEMBER_REVOKED','GUIDE_PUBLISHED','GUIDE_READ','DOCUMENT_FROZEN')
);

-- 降权后现存会话不能复用。只允许触发器提高版本，运行账号不能写用户表。
CREATE FUNCTION expire_member_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    UPDATE public.users SET auth_version = auth_version + 1 WHERE id = OLD.user_id;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION expire_member_sessions() FROM PUBLIC;
CREATE TRIGGER member_permissions_removed AFTER UPDATE ON project_members
    FOR EACH ROW WHEN (OLD.active AND (NOT NEW.active OR
        (OLD.can_manage AND NOT NEW.can_manage) OR
        (OLD.can_annotate AND NOT NEW.can_annotate) OR
        (OLD.can_review AND NOT NEW.can_review)))
    EXECUTE FUNCTION expire_member_sessions();

-- 按项目、操作者和动作隔离重试。文书只记录版本 ID，正文从冻结版本读取。
CREATE TABLE operation_receipts (
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL CHECK (char_length(request_key) BETWEEN 1 AND 128),
    digest bytea NOT NULL CHECK (octet_length(digest) = 32),
    result jsonb NOT NULL,
    PRIMARY KEY (project_id, actor_id, operation, request_key),
    FOREIGN KEY (project_id, actor_id) REFERENCES project_members(project_id, user_id)
);
CREATE TRIGGER frozen_receipt BEFORE UPDATE OR DELETE ON operation_receipts
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();

GRANT SELECT (active) ON projects TO "${appRole}";
GRANT INSERT, UPDATE (active, can_manage, can_annotate, can_review)
    ON project_members TO "${appRole}";
GRANT SELECT, INSERT ON documents, document_versions, guide_versions, guide_acknowledgements,
    tasks, work_items, assignments, phase_progress, operation_receipts TO "${appRole}";
GRANT UPDATE (stage) ON work_items TO "${appRole}";
GRANT UPDATE (revoked_at) ON assignments TO "${appRole}";
GRANT UPDATE (state) ON phase_progress TO "${appRole}";
GRANT INSERT ON audit_events TO "${appRole}";
CREATE INDEX document_versions_by_project ON document_versions(project_id, confirmed_at DESC, id);
CREATE INDEX project_members_by_user ON project_members(user_id, project_id) WHERE active;

-- 所有入口共用一种就绪判定。撤销一个席位或人员失去能力时轮次暂停，原阶段和进度保留。
CREATE VIEW work_readiness AS
SELECT w.id, w.project_id, w.task_id, w.document_version_id, w.guide_version_id, w.lead_id,
       w.stage, t.title, lead.active AND lead.can_review AND reviewer.enabled AS lead_valid,
       (SELECT count(*) FROM assignments a
        JOIN project_members m ON m.project_id=a.project_id AND m.user_id=a.user_id
        JOIN users u ON u.id=m.user_id
        WHERE a.work_item_id=w.id AND a.revoked_at IS NULL AND m.active AND m.can_annotate
          AND u.enabled AND a.user_id<>w.lead_id) AS valid_count,
       (SELECT count(*) FROM assignments a JOIN guide_acknowledgements g
          ON g.guide_version_id=w.guide_version_id AND g.user_id=a.user_id
        WHERE a.work_item_id=w.id AND a.revoked_at IS NULL) AS read_count
FROM work_items w JOIN tasks t ON t.id=w.task_id
JOIN project_members lead ON lead.project_id=w.project_id AND lead.user_id=w.lead_id
JOIN users reviewer ON reviewer.id=w.lead_id;
GRANT SELECT ON work_readiness TO "${appRole}";
