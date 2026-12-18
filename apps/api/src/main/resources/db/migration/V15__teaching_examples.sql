-- 研究材料的教学发布另行授权，旧成员和已有班级均不会自动开放。
ALTER TABLE project_members ADD COLUMN can_publish_examples boolean NOT NULL DEFAULT false;
GRANT SELECT (can_publish_examples), UPDATE (can_publish_examples) ON project_members TO "${appRole}";
CREATE OR REPLACE TRIGGER member_permissions_removed AFTER UPDATE ON project_members
    FOR EACH ROW WHEN (OLD.active AND (NOT NEW.active OR
        (OLD.can_manage AND NOT NEW.can_manage) OR
        (OLD.can_annotate AND NOT NEW.can_annotate) OR
        (OLD.can_review AND NOT NEW.can_review) OR
        (OLD.can_export AND NOT NEW.can_export) OR
        (OLD.can_teach AND NOT NEW.can_teach) OR
        (OLD.can_publish_examples AND NOT NEW.can_publish_examples)))
    EXECUTE FUNCTION expire_member_sessions();

ALTER TABLE classes ADD UNIQUE (project_id, id);
CREATE TABLE examples (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    class_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    position integer NOT NULL CHECK (position BETWEEN 1 AND 10),
    title text NOT NULL CHECK (btrim(title)<>''),
    opens_at timestamptz NOT NULL,
    closes_at timestamptz NOT NULL CHECK (closes_at > opens_at),
    release_policy text NOT NULL CHECK (release_policy IN ('AFTER_SUBMISSION','AFTER_CLOSE')),
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    body text NOT NULL CHECK (body <> ''),
    guide_version text NOT NULL,
    guide_content text NOT NULL,
    UNIQUE (batch_id, position),
    FOREIGN KEY (project_id, class_id) REFERENCES classes(project_id, id)
);
CREATE INDEX examples_by_class ON examples(class_id, published_at DESC);

-- 答案使用定稿全文坐标。学生只看到截取的说理范围，日后对照时再加上原起点。
CREATE TABLE example_answers (
    example_id uuid PRIMARY KEY REFERENCES examples(id),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    result_id uuid NOT NULL,
    original_start integer NOT NULL CHECK (original_start >= 0),
    source_sha256 bytea NOT NULL CHECK (octet_length(source_sha256)=32),
    graph jsonb NOT NULL,
    layout jsonb NOT NULL,
    FOREIGN KEY (project_id, work_item_id, result_id)
        REFERENCES final_results(project_id, work_item_id, id)
);
CREATE TRIGGER frozen_example BEFORE UPDATE OR DELETE ON examples
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_answer BEFORE UPDATE OR DELETE ON example_answers
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
GRANT SELECT, INSERT ON examples TO "${appRole}";
GRANT INSERT ON example_answers TO "${appRole}";

-- 学生入口统一按本人在班状态和发布教师的实时权限过滤，不依赖研究项目成员身份。
CREATE VIEW student_examples AS
SELECT x.*, e.student_id,
    CASE WHEN statement_timestamp()<x.opens_at THEN 'UPCOMING'
         WHEN statement_timestamp()>=x.closes_at THEN 'CLOSED' ELSE 'OPEN' END AS availability
FROM examples x
JOIN classes c ON c.id=x.class_id
JOIN enrollments e ON e.class_id=c.id AND e.active
JOIN projects p ON p.id=c.project_id AND p.active
JOIN project_members m ON m.project_id=c.project_id AND m.user_id=c.teacher_id
JOIN users t ON t.id=c.teacher_id AND t.enabled
JOIN users s ON s.id=e.student_id AND s.enabled
WHERE m.active AND m.can_teach AND m.can_publish_examples;
GRANT SELECT ON student_examples TO "${appRole}";
