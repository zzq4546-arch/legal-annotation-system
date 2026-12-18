-- 旧成员不自动获得教学权限。教师降权后，旧会话与其他项目权限降级一样失效。
ALTER TABLE project_members ADD COLUMN can_teach boolean NOT NULL DEFAULT false;
GRANT SELECT (can_teach), UPDATE (can_teach) ON project_members TO "${appRole}";
CREATE OR REPLACE TRIGGER member_permissions_removed AFTER UPDATE ON project_members
    FOR EACH ROW WHEN (OLD.active AND (NOT NEW.active OR
        (OLD.can_manage AND NOT NEW.can_manage) OR
        (OLD.can_annotate AND NOT NEW.can_annotate) OR
        (OLD.can_review AND NOT NEW.can_review) OR
        (OLD.can_export AND NOT NEW.can_export) OR
        (OLD.can_teach AND NOT NEW.can_teach)))
    EXECUTE FUNCTION expire_member_sessions();

CREATE TABLE classes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    teacher_id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (project_id, teacher_id) REFERENCES project_members(project_id, user_id),
    UNIQUE (project_id, teacher_id, name)
);

-- 学生只需有效账号。退班保留记录，未来的个人尝试可继续引用同一身份。
CREATE TABLE enrollments (
    class_id uuid NOT NULL REFERENCES classes(id),
    student_id uuid NOT NULL REFERENCES users(id),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (class_id, student_id)
);
CREATE INDEX active_student_classes ON enrollments(student_id, class_id) WHERE active;
GRANT SELECT, INSERT, UPDATE (revision) ON classes TO "${appRole}";
GRANT SELECT, INSERT, UPDATE (active) ON enrollments TO "${appRole}";

ALTER TABLE audit_events DROP CONSTRAINT audit_scope;
ALTER TABLE audit_events ADD CONSTRAINT audit_scope CHECK (
    work_item_id IS NOT NULL OR action IN
    ('MEMBER_CHANGED','MEMBER_REVOKED','GUIDE_PUBLISHED','GUIDE_READ','DOCUMENT_FROZEN',
     'CLASS_CREATED','STUDENT_ENROLLED','STUDENT_REMOVED')
);
