CREATE TABLE personal_documents (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users(id),
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 100),
    current_revision bigint NOT NULL DEFAULT 1 CHECK (current_revision BETWEEN 1 AND 9007199254740991),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX personal_documents_by_owner ON personal_documents(owner_id, updated_at DESC, id);

CREATE TABLE personal_document_versions (
    document_id uuid NOT NULL REFERENCES personal_documents(id),
    revision bigint NOT NULL,
    body text NOT NULL,
    graph jsonb NOT NULL,
    layout jsonb NOT NULL,
    PRIMARY KEY (document_id,revision)
);
CREATE TRIGGER frozen_personal_version BEFORE UPDATE OR DELETE ON personal_document_versions
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
ALTER TABLE personal_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_personal_document ON personal_documents TO "${appRole}"
    USING (owner_id=nullif(current_setting('annotation.personal_owner',true),'')::uuid);
ALTER TABLE personal_document_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_personal_version ON personal_document_versions TO "${appRole}"
    USING (EXISTS (SELECT FROM personal_documents d WHERE d.id=personal_document_versions.document_id));
GRANT SELECT, INSERT, UPDATE (current_revision,updated_at) ON personal_documents TO "${appRole}";
GRANT SELECT, INSERT ON personal_document_versions TO "${appRole}";

-- 历史练习继续使用动态班级名单。新发布才冻结接收名单。
ALTER TABLE examples ADD COLUMN frozen_roster boolean NOT NULL DEFAULT false;
ALTER TABLE examples ADD COLUMN topics text[] NOT NULL DEFAULT ARRAY['SEGMENT','LABEL','DIRECTION']
    CHECK (cardinality(topics)>0 AND topics <@ ARRAY['SEGMENT','LABEL','DIRECTION']);
ALTER TABLE examples ADD COLUMN followup_of uuid REFERENCES examples(id);

CREATE TABLE example_recipients (
    example_id uuid NOT NULL REFERENCES examples(id),
    student_id uuid NOT NULL REFERENCES users(id),
    source_attempt_id uuid REFERENCES practice_attempts(id),
    PRIMARY KEY (example_id,student_id)
);
CREATE TRIGGER frozen_recipient BEFORE UPDATE OR DELETE ON example_recipients
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
GRANT SELECT, INSERT ON example_recipients TO "${appRole}";

-- 保持旧视图列的顺序，例题增加内部字段时仍只返回原来公开的题面。
CREATE OR REPLACE VIEW student_examples AS
SELECT x.id,x.project_id,x.class_id,x.batch_id,x.position,x.title,x.opens_at,x.closes_at,
       x.release_policy,x.published_at,x.body,x.guide_version,x.guide_content,e.student_id,
       CASE WHEN statement_timestamp()<x.opens_at THEN 'UPCOMING'
            WHEN statement_timestamp()>=x.closes_at THEN 'CLOSED' ELSE 'OPEN' END AS availability
FROM examples x
JOIN classes c ON c.id=x.class_id
JOIN enrollments e ON e.class_id=c.id AND e.active
JOIN projects p ON p.id=c.project_id AND p.active
JOIN project_members m ON m.project_id=c.project_id AND m.user_id=c.teacher_id
JOIN users t ON t.id=c.teacher_id AND t.enabled
JOIN users s ON s.id=e.student_id AND s.enabled
WHERE m.active AND m.can_teach AND m.can_publish_examples
  AND (NOT x.frozen_roster OR EXISTS (
      SELECT FROM example_recipients r WHERE r.example_id=x.id AND r.student_id=e.student_id
  ));

-- 教师仍可回看退班学生的历史答卷。学生只在有效分派及公布后可访问答案。
CREATE OR REPLACE VIEW practice_reviews WITH (security_barrier=true) AS
SELECT a.id,a.example_id,a.attempt_no,a.student_id,a.submitted_at,a.body,a.graph,a.layout,
       a.manual_only,a.mapping,x.body AS original,x.project_id,c.teacher_id,u.login,
       (statement_timestamp()>=x.closes_at OR x.release_policy='AFTER_SUBMISSION') AS released,
       k.original_start,k.graph AS answer
FROM practice_attempts a
JOIN examples x ON x.id=a.example_id
JOIN classes c ON c.id=x.class_id
JOIN users u ON u.id=a.student_id
JOIN example_answers k ON k.example_id=x.id AND k.project_id=x.project_id
WHERE a.submitted_at IS NOT NULL AND (
    (a.student_id=nullif(current_setting('annotation.student_id',true),'')::uuid
        AND EXISTS (SELECT FROM student_examples s WHERE s.id=x.id AND s.student_id=a.student_id
            AND (s.availability='CLOSED' OR s.release_policy='AFTER_SUBMISSION')))
    OR (c.teacher_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid
        AND x.project_id=nullif(current_setting('annotation.project_id',true),'')::uuid)
);

CREATE TABLE practice_topic_reviews (
    attempt_id uuid NOT NULL REFERENCES practice_attempts(id),
    topic text NOT NULL CHECK (topic IN ('SEGMENT','LABEL','DIRECTION')),
    request_key uuid NOT NULL,
    teacher_id uuid NOT NULL REFERENCES users(id),
    previous_outcome text NOT NULL CHECK (previous_outcome IN ('CORRECT','INCORRECT','REVIEW')),
    outcome text NOT NULL CHECK (outcome IN ('CORRECT','INCORRECT')),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (attempt_id,topic,request_key)
);
CREATE INDEX latest_practice_topic_review ON practice_topic_reviews(attempt_id,topic,created_at DESC,request_key DESC);
CREATE TRIGGER frozen_topic_review BEFORE UPDATE OR DELETE ON practice_topic_reviews
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
ALTER TABLE practice_topic_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_topic_review ON practice_topic_reviews FOR SELECT TO "${appRole}"
    USING (EXISTS (SELECT FROM practice_reviews p WHERE p.id=attempt_id));
CREATE POLICY teacher_topic_review ON practice_topic_reviews FOR INSERT TO "${appRole}"
    WITH CHECK (EXISTS (SELECT FROM practice_reviews p WHERE p.id=attempt_id AND p.teacher_id=practice_topic_reviews.teacher_id
        AND p.teacher_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid));
GRANT SELECT, INSERT ON practice_topic_reviews TO "${appRole}";
