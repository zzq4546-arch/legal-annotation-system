-- 预检固定原包和解析结果。只有确认写入历史索引后才可读取，外来 ID 绝不作为正式业务外键。
CREATE TABLE import_plans (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    digest text NOT NULL CHECK (length(digest)=64),
    source_hash text NOT NULL,
    source_bytes bytea NOT NULL CHECK (encode(sha256(source_bytes),'hex')=source_hash),
    samples jsonb NOT NULL CHECK (jsonb_typeof(samples)='object'),
    UNIQUE (project_id,id),
    FOREIGN KEY (project_id,created_by) REFERENCES project_members(project_id,user_id)
);
CREATE TABLE historical_samples (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    source_id text NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (project_id,source_id),
    FOREIGN KEY (project_id,plan_id) REFERENCES import_plans(project_id,id)
);
CREATE INDEX history_by_project ON historical_samples(project_id,imported_at DESC,id);
GRANT SELECT,INSERT ON import_plans,historical_samples TO "${appRole}";

ALTER TABLE audit_events DROP CONSTRAINT audit_scope;
ALTER TABLE audit_events ADD CONSTRAINT audit_scope CHECK (
    work_item_id IS NOT NULL OR action IN
    ('MEMBER_CHANGED','MEMBER_REVOKED','GUIDE_PUBLISHED','GUIDE_READ','DOCUMENT_FROZEN',
     'CLASS_CREATED','STUDENT_ENROLLED','STUDENT_REMOVED','IMPORT_CREATED','IMPORT_RETRIED',
     'IMPORT_CANCELLED','IMPORT_CONFIRMED','IMPORT_ASSIGNED','HISTORY_IMPORTED')
);
