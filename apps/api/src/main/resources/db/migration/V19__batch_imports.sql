-- 原件以项目和内容摘要寻址，不对外暴露存储路径。只在仍有待处理项引用时保留。
CREATE TABLE import_objects (
    project_id uuid NOT NULL REFERENCES projects(id),
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    content bytea NOT NULL,
    PRIMARY KEY (project_id,digest)
);

CREATE TABLE import_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    created_by uuid NOT NULL,
    name text NOT NULL CHECK (btrim(name)<>''),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (project_id,id),
    FOREIGN KEY (project_id,created_by) REFERENCES project_members(project_id,user_id)
);
CREATE INDEX imports_by_project ON import_batches(project_id,created_at DESC,id);

-- 每一项是一个持久化解析作业。revision 标识用户重试，lease_token 标识一次后台领取。
CREATE TABLE import_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    position integer NOT NULL CHECK (position BETWEEN 1 AND 20),
    filename text NOT NULL,
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    object_digest bytea,
    requested_by uuid NOT NULL,
    revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
    state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN
        ('QUEUED','RUNNING','READY','FAILED','CANCELLED','CONFIRMED','ASSIGNED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
    next_run timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_token uuid,
    lease_until timestamptz,
    failure text,
    extraction jsonb,
    document_version_id uuid,
    work_item_id uuid UNIQUE,
    UNIQUE (batch_id,position),
    FOREIGN KEY (project_id,batch_id) REFERENCES import_batches(project_id,id),
    FOREIGN KEY (project_id,object_digest) REFERENCES import_objects(project_id,digest),
    FOREIGN KEY (project_id,requested_by) REFERENCES project_members(project_id,user_id),
    FOREIGN KEY (project_id,document_version_id) REFERENCES document_versions(project_id,id),
    FOREIGN KEY (project_id,work_item_id) REFERENCES work_items(project_id,id),
    CHECK ((state='RUNNING')=(lease_token IS NOT NULL)),
    CHECK ((state='RUNNING')=(lease_until IS NOT NULL)),
    CHECK ((state='READY')=(extraction IS NOT NULL)),
    CHECK ((state IN ('CONFIRMED','ASSIGNED'))=(document_version_id IS NOT NULL)),
    CHECK ((state='ASSIGNED')=(work_item_id IS NOT NULL)),
    CHECK ((state IN ('CONFIRMED','ASSIGNED'))=(object_digest IS NULL)),
    CHECK (object_digest IS NULL OR digest=object_digest),
    CHECK (state<>'FAILED' OR failure IS NOT NULL)
);
CREATE INDEX pending_imports ON import_items(next_run,id) WHERE state='QUEUED';
CREATE INDEX leased_imports ON import_items(lease_until) WHERE state='RUNNING';
CREATE INDEX referenced_imports ON import_items(project_id,object_digest);
GRANT SELECT, INSERT, DELETE ON import_objects TO "${appRole}";
GRANT SELECT, INSERT ON import_batches TO "${appRole}";
GRANT SELECT, INSERT, UPDATE (state,attempts,lease_token,lease_until,next_run,extraction,failure,
    filename,digest,object_digest,revision,requested_by,document_version_id,work_item_id)
    ON import_items TO "${appRole}";

-- 保留换件前的失败和失联记录。只记录固定业务提示，不落原文、数据库异常或文件内容。
CREATE TABLE import_failures (
    item_id uuid NOT NULL REFERENCES import_items(id),
    revision integer NOT NULL,
    attempt integer NOT NULL,
    filename text NOT NULL,
    reason text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (item_id,revision,attempt)
);
CREATE FUNCTION record_import_failure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO import_failures(item_id,revision,attempt,filename,reason)
    VALUES (OLD.id,OLD.revision,OLD.attempts,OLD.filename,
        coalesce(NEW.failure,'解析租约超时，已由后台重新领取。'));
    RETURN NEW;
END;
$$;
CREATE TRIGGER import_failure AFTER UPDATE ON import_items
    FOR EACH ROW WHEN (OLD.state='RUNNING' AND (NEW.state IN ('FAILED','QUEUED') OR
        (NEW.state='RUNNING' AND NEW.lease_token IS DISTINCT FROM OLD.lease_token)))
    EXECUTE FUNCTION record_import_failure();
GRANT SELECT, INSERT ON import_failures TO "${appRole}";

ALTER TABLE audit_events DROP CONSTRAINT audit_scope;
ALTER TABLE audit_events ADD CONSTRAINT audit_scope CHECK (
    work_item_id IS NOT NULL OR action IN
    ('MEMBER_CHANGED','MEMBER_REVOKED','GUIDE_PUBLISHED','GUIDE_READ','DOCUMENT_FROZEN',
     'CLASS_CREATED','STUDENT_ENROLLED','STUDENT_REMOVED','IMPORT_CREATED','IMPORT_RETRIED',
     'IMPORT_CANCELLED','IMPORT_CONFIRMED','IMPORT_ASSIGNED')
);
