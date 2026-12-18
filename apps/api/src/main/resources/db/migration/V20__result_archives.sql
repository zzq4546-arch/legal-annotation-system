-- 旧指南从未接收附件，仍使用当时的发布文本。新附件与发布记录同时冻结。
ALTER TABLE guide_versions ADD COLUMN source_format text,
    ADD COLUMN source_bytes bytea, ADD COLUMN source_sha256 bytea,
    ADD CONSTRAINT guide_source_check CHECK (
        (source_format IS NULL AND source_bytes IS NULL AND source_sha256 IS NULL)
        OR (source_format IS NOT NULL AND source_format IN ('docx','pdf','txt')
            AND source_bytes IS NOT NULL AND source_sha256 IS NOT NULL
            AND octet_length(source_bytes) BETWEEN 1 AND 10485760 AND source_sha256=sha256(source_bytes)));

ALTER TABLE work_items DROP CONSTRAINT work_items_stage_check,
    ADD CONSTRAINT work_items_stage_check CHECK (
        stage IN ('PREPARING','SEGMENTING','SEGMENT_REVIEW','LABELING','LABEL_REVIEW','RELATING','FINAL_REVIEW')
        OR (stage IN ('FINALIZED','ARCHIVED') AND trial_reason IS NULL)
        OR (stage='TRIAL_COMPLETED' AND trial_reason IS NOT NULL));

CREATE TRIGGER protect_archived_round BEFORE UPDATE OF stage ON work_items
    FOR EACH ROW WHEN (OLD.stage='ARCHIVED' AND NEW.stage IS DISTINCT FROM OLD.stage)
    EXECUTE FUNCTION reject_snapshot_change();

-- 输入顺序和模式不可修改。重试或重新生成另建作业，保留原清单、摘要和发放记录。
CREATE TABLE archive_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    mode text NOT NULL CHECK (mode IN ('RESEARCH','TRAINING')),
    prefix text NOT NULL CHECK (char_length(prefix) BETWEEN 1 AND 48),
    result_ids jsonb NOT NULL CHECK (jsonb_typeof(result_ids)='array' AND jsonb_array_length(result_ids) BETWEEN 1 AND 20),
    state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED','RUNNING','READY','FAILED')),
    progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND jsonb_array_length(result_ids)),
    lease_until timestamptz,
    failure text,
    finished_at timestamptz,
    expires_at timestamptz,
    manifest jsonb,
    digest bytea,
    content bytea,
    UNIQUE (project_id,id),
    FOREIGN KEY (project_id,created_by) REFERENCES project_members(project_id,user_id),
    CHECK ((state='RUNNING')=(lease_until IS NOT NULL)),
    CHECK ((state='FAILED')=(failure IS NOT NULL)),
    CHECK ((state IN ('READY','FAILED'))=(finished_at IS NOT NULL)),
    CHECK ((state='READY' AND content IS NOT NULL AND manifest IS NOT NULL AND digest IS NOT NULL
             AND digest=sha256(content) AND progress=jsonb_array_length(result_ids))
        OR (state<>'READY' AND content IS NULL AND manifest IS NULL AND digest IS NULL))
);
CREATE INDEX archives_by_project ON archive_jobs(project_id,created_at DESC,id);
CREATE INDEX archives_pending ON archive_jobs(state,created_at) WHERE state IN ('QUEUED','RUNNING');
CREATE TRIGGER frozen_archive BEFORE UPDATE OR DELETE ON archive_jobs
    FOR EACH ROW WHEN (OLD.state IN ('READY','FAILED')) EXECUTE FUNCTION reject_snapshot_change();
GRANT SELECT,INSERT,UPDATE (state,progress,lease_until,failure,finished_at,expires_at,manifest,digest,content)
    ON archive_jobs TO "${appRole}";

CREATE TABLE file_downloads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    archive_id uuid,
    work_item_id uuid,
    result_id uuid,
    filename text NOT NULL,
    size_bytes integer NOT NULL CHECK (size_bytes>0),
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    FOREIGN KEY (project_id,actor_id) REFERENCES project_members(project_id,user_id),
    FOREIGN KEY (project_id,archive_id) REFERENCES archive_jobs(project_id,id),
    FOREIGN KEY (project_id,work_item_id,result_id) REFERENCES final_results(project_id,work_item_id,id),
    CHECK ((archive_id IS NULL AND work_item_id IS NOT NULL AND result_id IS NOT NULL)
        OR (archive_id IS NOT NULL AND work_item_id IS NULL AND result_id IS NULL))
);
CREATE INDEX downloads_by_project ON file_downloads(project_id,occurred_at DESC,id);
CREATE TRIGGER frozen_download BEFORE UPDATE OR DELETE ON file_downloads
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
GRANT SELECT,INSERT ON file_downloads TO "${appRole}";
