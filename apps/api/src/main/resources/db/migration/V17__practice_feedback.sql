-- NULL 表示不限重试次数。旧发布保持不限，0 仅允许首次作答。
ALTER TABLE examples ADD COLUMN retry_limit integer CHECK (retry_limit BETWEEN 0 AND 2147483646);
ALTER TABLE practice_attempts ADD COLUMN submitted_at timestamptz;
GRANT INSERT (attempt_no), UPDATE (submitted_at) ON practice_attempts TO "${appRole}";
CREATE UNIQUE INDEX one_open_attempt ON practice_attempts(example_id,student_id)
    WHERE submitted_at IS NULL;
CREATE INDEX submitted_by_example ON practice_attempts(example_id,submitted_at DESC)
    WHERE submitted_at IS NOT NULL;

-- 一次尝试本身就是交卷快照。交卷只允许记录时刻和推进修订，已交卷永远不可再写。
CREATE FUNCTION protect_practice_submission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.submitted_at IS NOT NULL THEN
        RAISE EXCEPTION 'submitted practice is immutable';
    END IF;
    IF NEW.submitted_at IS NOT NULL AND (
        NEW.revision<>OLD.revision+1 OR
        (to_jsonb(NEW)-'revision'-'submitted_at')<>(to_jsonb(OLD)-'revision'-'submitted_at')
    ) THEN
        RAISE EXCEPTION 'cannot edit practice during submission';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER freeze_practice BEFORE UPDATE ON practice_attempts
    FOR EACH ROW EXECUTE FUNCTION protect_practice_submission();

-- 视图由迁移账号持有。只在当前事务中授权给建班教师或反馈已开放的提交本人。
-- 继续禁止应用直接 SELECT example_answers，学生端无法读取来源编号、内部说明和布局。
CREATE VIEW practice_reviews WITH (security_barrier=true) AS
SELECT a.id,a.example_id,a.attempt_no,a.student_id,a.submitted_at,a.body,a.graph,a.layout,
       a.manual_only,a.mapping,x.body AS original,x.project_id,c.teacher_id,u.login,
       (x.availability='CLOSED' OR x.release_policy='AFTER_SUBMISSION') AS released,
       k.original_start,k.graph AS answer
FROM practice_attempts a
JOIN student_examples x ON x.id=a.example_id AND x.student_id=a.student_id
JOIN classes c ON c.id=x.class_id
JOIN users u ON u.id=a.student_id
JOIN example_answers k ON k.example_id=x.id AND k.project_id=x.project_id
WHERE a.submitted_at IS NOT NULL AND (
    (a.student_id=nullif(current_setting('annotation.student_id',true),'')::uuid
        AND (x.availability='CLOSED' OR x.release_policy='AFTER_SUBMISSION'))
    OR (c.teacher_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid
        AND x.project_id=nullif(current_setting('annotation.project_id',true),'')::uuid)
);
GRANT SELECT ON practice_reviews TO "${appRole}";

CREATE TABLE practice_messages (
    attempt_id uuid NOT NULL REFERENCES practice_attempts(id),
    author_id uuid NOT NULL REFERENCES users(id),
    request_key uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('REVIEW_REQUEST','TEACHER_NOTE')),
    body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (attempt_id,author_id,request_key)
);
CREATE TRIGGER frozen_practice_message BEFORE UPDATE OR DELETE ON practice_messages
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
ALTER TABLE practice_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_practice_messages ON practice_messages FOR SELECT TO "${appRole}"
    USING (EXISTS (SELECT FROM practice_reviews r WHERE r.id=attempt_id));
CREATE POLICY add_practice_message ON practice_messages FOR INSERT TO "${appRole}"
    WITH CHECK (EXISTS (SELECT FROM practice_reviews r WHERE r.id=attempt_id AND
        ((kind='TEACHER_NOTE' AND author_id=r.teacher_id
          AND author_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid)
         OR (kind='REVIEW_REQUEST' AND author_id=r.student_id
          AND author_id=nullif(current_setting('annotation.student_id',true),'')::uuid))));
GRANT SELECT, INSERT (attempt_id,author_id,request_key,kind,body) ON practice_messages TO "${appRole}";
