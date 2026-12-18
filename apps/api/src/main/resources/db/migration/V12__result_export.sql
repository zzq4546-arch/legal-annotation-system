-- 现有成员默认不获导出权。仅授予应用读写新列的权限。
ALTER TABLE project_members ADD COLUMN can_export boolean NOT NULL DEFAULT false;
GRANT SELECT (can_export), UPDATE (can_export) ON project_members TO "${appRole}";

-- 同次撤销多项能力也只递增一次会话版本，其他能力不变时单独撤销导出同样生效。
CREATE OR REPLACE TRIGGER member_permissions_removed AFTER UPDATE ON project_members
    FOR EACH ROW WHEN (OLD.active AND (NOT NEW.active OR
        (OLD.can_manage AND NOT NEW.can_manage) OR
        (OLD.can_annotate AND NOT NEW.can_annotate) OR
        (OLD.can_review AND NOT NEW.can_review) OR
        (OLD.can_export AND NOT NEW.can_export)))
    EXECUTE FUNCTION expire_member_sessions();
