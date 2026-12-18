-- 教学副本独立于正式草稿。按学生、样例、次数唯一，当前只开第一次，不替学生提交。
CREATE TABLE practice_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    example_id uuid NOT NULL REFERENCES examples(id),
    student_id uuid NOT NULL REFERENCES users(id),
    attempt_no integer NOT NULL DEFAULT 1 CHECK (attempt_no>0),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
    body text NOT NULL CHECK (body<>''),
    mapping jsonb NOT NULL CHECK (jsonb_typeof(mapping)='array'),
    manual_only boolean NOT NULL,
    graph jsonb NOT NULL CHECK (jsonb_typeof(graph)='object'),
    layout jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(layout)='object'),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (example_id,student_id,attempt_no)
);
ALTER TABLE practice_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_practice ON practice_attempts TO "${appRole}"
    USING (student_id=nullif(current_setting('annotation.student_id',true),'')::uuid)
    WITH CHECK (student_id=nullif(current_setting('annotation.student_id',true),'')::uuid);
GRANT SELECT, INSERT (example_id,student_id,body,mapping,manual_only,graph),
      UPDATE (body,mapping,manual_only,graph,layout,updated_at,revision)
      ON practice_attempts TO "${appRole}";
