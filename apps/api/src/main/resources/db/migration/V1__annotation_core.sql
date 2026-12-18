-- 首条双人流程的 PostgreSQL / Flyway 迁移稿，在空数据库中执行。
-- 运行账号由部署环境授予最小权限，建表和应用运行使用不同账号。

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    login text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    CHECK (login <> '' AND login = lower(btrim(login)))
);

CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL
);

CREATE TABLE project_members (
    project_id uuid NOT NULL REFERENCES projects(id),
    user_id uuid NOT NULL REFERENCES users(id),
    active boolean NOT NULL DEFAULT true,
    can_manage boolean NOT NULL DEFAULT false,
    can_annotate boolean NOT NULL DEFAULT false,
    can_review boolean NOT NULL DEFAULT false,
    PRIMARY KEY (project_id, user_id)
);

CREATE TABLE documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id),
    title text NOT NULL,
    UNIQUE (project_id, id)
);

-- 负责人确认文件和范围后写入一份冻结版本。UTF-16 上界由 Java 校验。
CREATE TABLE document_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    version_no integer NOT NULL CHECK (version_no > 0),
    original_filename text NOT NULL,
    original_bytes bytea NOT NULL,
    original_sha256 bytea NOT NULL CHECK (octet_length(original_sha256) = 32),
    body text NOT NULL CHECK (body <> ''),
    body_sha256 bytea NOT NULL CHECK (octet_length(body_sha256) = 32),
    reasoning_start integer NOT NULL CHECK (reasoning_start >= 0),
    reasoning_end integer NOT NULL CHECK (reasoning_end > reasoning_start),
    metadata jsonb NOT NULL DEFAULT '{}',
    confirmed_by uuid NOT NULL,
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, id),
    UNIQUE (document_id, version_no),
    FOREIGN KEY (project_id, document_id) REFERENCES documents(project_id, id),
    FOREIGN KEY (project_id, confirmed_by) REFERENCES project_members(project_id, user_id),
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE TABLE guide_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id),
    version text NOT NULL,
    rules jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object'),
    rules_sha256 bytea NOT NULL CHECK (octet_length(rules_sha256) = 32),
    published_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, id),
    UNIQUE (project_id, version)
);

CREATE TABLE guide_acknowledgements (
    project_id uuid NOT NULL,
    guide_version_id uuid NOT NULL,
    user_id uuid NOT NULL,
    acknowledged_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guide_version_id, user_id),
    FOREIGN KEY (project_id, guide_version_id) REFERENCES guide_versions(project_id, id),
    FOREIGN KEY (project_id, user_id) REFERENCES project_members(project_id, user_id)
);

CREATE TABLE tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    guide_version_id uuid NOT NULL,
    title text NOT NULL,
    created_by uuid NOT NULL,
    UNIQUE (project_id, id, guide_version_id),
    FOREIGN KEY (project_id, guide_version_id) REFERENCES guide_versions(project_id, id),
    FOREIGN KEY (project_id, created_by) REFERENCES project_members(project_id, user_id)
);

CREATE TABLE work_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    task_id uuid NOT NULL,
    document_version_id uuid NOT NULL,
    guide_version_id uuid NOT NULL,
    round_no integer NOT NULL CHECK (round_no > 0),
    lead_id uuid NOT NULL,
    policy_version text NOT NULL,
    stage text NOT NULL DEFAULT 'PREPARING' CHECK (stage IN (
        'PREPARING', 'SEGMENTING', 'SEGMENT_REVIEW', 'LABELING',
        'LABEL_REVIEW', 'RELATING', 'FINAL_REVIEW', 'FINALIZED'
    )),
    current_segment_set_id uuid,
    UNIQUE (project_id, id),
    UNIQUE (project_id, id, lead_id),
    UNIQUE (task_id, document_version_id, round_no),
    FOREIGN KEY (project_id, task_id, guide_version_id)
        REFERENCES tasks(project_id, id, guide_version_id),
    FOREIGN KEY (project_id, document_version_id) REFERENCES document_versions(project_id, id),
    FOREIGN KEY (project_id, lead_id) REFERENCES project_members(project_id, user_id)
);

CREATE TABLE assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    user_id uuid NOT NULL,
    slot smallint NOT NULL CHECK (slot IN (1, 2)),
    assigned_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    UNIQUE (project_id, work_item_id, id),
    FOREIGN KEY (project_id, work_item_id) REFERENCES work_items(project_id, id),
    FOREIGN KEY (project_id, user_id) REFERENCES project_members(project_id, user_id)
);

CREATE UNIQUE INDEX assignments_active_slot ON assignments(work_item_id, slot)
    WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX assignments_active_user ON assignments(work_item_id, user_id)
    WHERE revoked_at IS NULL;
CREATE INDEX assignments_inbox ON assignments(project_id, user_id, assigned_at, id)
    WHERE revoked_at IS NULL;

CREATE TABLE phase_progress (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    phase text NOT NULL CHECK (phase IN ('SEGMENTING', 'LABELING', 'RELATING')),
    attempt integer NOT NULL CHECK (attempt > 0),
    state text NOT NULL DEFAULT 'READY' CHECK (state IN ('READY', 'IN_PROGRESS', 'SUBMITTED', 'RETURNED')),
    is_current boolean NOT NULL DEFAULT true,
    segment_set_id uuid,
    base_label_submission_id uuid,
    -- 让外键明确约束关系阶段的基础快照来自本人的标签阶段。
    base_label_phase text GENERATED ALWAYS AS ('LABELING'::text) STORED,
    UNIQUE (project_id, work_item_id, assignment_id, phase, id),
    UNIQUE (assignment_id, phase, attempt),
    FOREIGN KEY (project_id, work_item_id, assignment_id)
        REFERENCES assignments(project_id, work_item_id, id),
    CHECK ((phase = 'SEGMENTING') = (segment_set_id IS NULL)),
    CHECK ((phase = 'RELATING') = (base_label_submission_id IS NOT NULL))
);

CREATE UNIQUE INDEX phase_progress_current ON phase_progress(assignment_id, phase)
    WHERE is_current;

CREATE TABLE drafts (
    progress_id uuid PRIMARY KEY REFERENCES phase_progress(id),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    layout jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(layout) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- 只认事务内由已登录后端设置的身份。主裁审查走 submissions。
ALTER TABLE drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY drafts_for_assignee ON drafts
    FOR ALL
    USING (EXISTS (
        SELECT 1
        FROM phase_progress AS p
        JOIN assignments AS a
          ON a.project_id = p.project_id AND a.work_item_id = p.work_item_id AND a.id = p.assignment_id
        JOIN project_members AS m ON m.project_id = a.project_id AND m.user_id = a.user_id
        JOIN users AS u ON u.id = m.user_id
        WHERE p.id = drafts.progress_id
          AND p.project_id::text = current_setting('annotation.project_id', true)
          AND a.user_id::text = current_setting('annotation.actor_id', true)
          AND a.revoked_at IS NULL
          AND m.active AND m.can_annotate AND u.enabled
    ));

CREATE TABLE submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    phase text NOT NULL,
    progress_id uuid NOT NULL UNIQUE,
    draft_revision bigint NOT NULL CHECK (draft_revision > 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
    content_sha256 bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, work_item_id, assignment_id, phase, id),
    FOREIGN KEY (project_id, work_item_id, assignment_id, phase, progress_id)
        REFERENCES phase_progress(project_id, work_item_id, assignment_id, phase, id)
);

ALTER TABLE phase_progress ADD CONSTRAINT relating_uses_own_label_submission
    FOREIGN KEY (project_id, work_item_id, assignment_id, base_label_phase, base_label_submission_id)
    REFERENCES submissions(project_id, work_item_id, assignment_id, phase, id);

CREATE TABLE reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    phase text NOT NULL CHECK (phase IN ('SEGMENTING', 'LABELING', 'RELATING')),
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPROVED', 'SUPERSEDED', 'SIGNED')),
    input_sha256 bytea NOT NULL CHECK (octet_length(input_sha256) = 32),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    candidate jsonb CHECK (jsonb_typeof(candidate) = 'object'),
    layout jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(layout) = 'object'),
    diagram_checked_revision bigint CHECK (diagram_checked_revision = revision),
    UNIQUE (project_id, work_item_id, phase, id),
    UNIQUE (project_id, work_item_id, phase, id, revision, input_sha256),
    UNIQUE (work_item_id, phase, input_sha256),
    FOREIGN KEY (project_id, work_item_id) REFERENCES work_items(project_id, id),
    CHECK (diagram_checked_revision IS NULL OR (phase = 'RELATING' AND candidate IS NOT NULL)),
    CHECK (status <> 'SIGNED' OR (phase = 'RELATING' AND diagram_checked_revision IS NOT NULL))
);

CREATE UNIQUE INDEX reviews_open_phase ON reviews(work_item_id, phase) WHERE status = 'OPEN';

CREATE TABLE review_inputs (
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    phase text NOT NULL,
    review_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    submission_id uuid NOT NULL,
    PRIMARY KEY (review_id, assignment_id),
    FOREIGN KEY (project_id, work_item_id, phase, review_id)
        REFERENCES reviews(project_id, work_item_id, phase, id),
    FOREIGN KEY (project_id, work_item_id, assignment_id, phase, submission_id)
        REFERENCES submissions(project_id, work_item_id, assignment_id, phase, id)
);

CREATE TABLE segment_sets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    review_id uuid NOT NULL UNIQUE,
    review_phase text GENERATED ALWAYS AS ('SEGMENTING'::text) STORED,
    version_no integer NOT NULL CHECK (version_no > 0),
    segments jsonb NOT NULL CHECK (jsonb_typeof(segments) = 'array'),
    published_by uuid NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, work_item_id, id),
    UNIQUE (work_item_id, version_no),
    FOREIGN KEY (project_id, work_item_id, review_phase, review_id)
        REFERENCES reviews(project_id, work_item_id, phase, id),
    FOREIGN KEY (project_id, published_by) REFERENCES project_members(project_id, user_id)
);

ALTER TABLE work_items ADD CONSTRAINT work_items_current_segment_set
    FOREIGN KEY (project_id, id, current_segment_set_id)
    REFERENCES segment_sets(project_id, work_item_id, id);

ALTER TABLE phase_progress ADD CONSTRAINT progress_uses_same_round_segment_set
    FOREIGN KEY (project_id, work_item_id, segment_set_id)
    REFERENCES segment_sets(project_id, work_item_id, id);

CREATE TABLE segmentation_metrics (
    review_id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    phase text GENERATED ALWAYS AS ('SEGMENTING'::text) STORED,
    metric_version text NOT NULL CHECK (metric_version = 'metrics-v1'),
    matched integer NOT NULL CHECK (matched >= 0),
    denominator integer NOT NULL CHECK (denominator > 0 AND matched <= denominator),
    passes boolean GENERATED ALWAYS AS (matched::bigint * 5 > denominator::bigint * 4) STORED,
    FOREIGN KEY (project_id, work_item_id, phase, review_id)
        REFERENCES reviews(project_id, work_item_id, phase, id)
);

CREATE TABLE review_issues (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    phase text NOT NULL,
    review_id uuid NOT NULL,
    object_key text NOT NULL,
    blocking boolean NOT NULL DEFAULT true,
    resolved boolean NOT NULL DEFAULT false,
    UNIQUE (project_id, id),
    UNIQUE (review_id, object_key),
    FOREIGN KEY (project_id, work_item_id, phase, review_id)
        REFERENCES reviews(project_id, work_item_id, phase, id)
);

CREATE INDEX review_pending_blockers ON review_issues(review_id) WHERE blocking AND NOT resolved;

CREATE TABLE review_decisions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    issue_id uuid NOT NULL,
    author_id uuid NOT NULL,
    review_revision bigint NOT NULL CHECK (review_revision > 0),
    decision jsonb NOT NULL CHECK (jsonb_typeof(decision) = 'object'),
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    decided_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (issue_id, review_revision),
    FOREIGN KEY (project_id, issue_id) REFERENCES review_issues(project_id, id),
    FOREIGN KEY (project_id, author_id) REFERENCES project_members(project_id, user_id)
);

CREATE TABLE final_results (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL UNIQUE,
    review_id uuid NOT NULL,
    phase text GENERATED ALWAYS AS ('RELATING'::text) STORED,
    review_revision bigint NOT NULL CHECK (review_revision > 0),
    input_sha256 bytea NOT NULL CHECK (octet_length(input_sha256) = 32),
    graph jsonb NOT NULL CHECK (jsonb_typeof(graph) = 'object'),
    layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
    source_map jsonb NOT NULL CHECK (jsonb_typeof(source_map) = 'object'),
    content_sha256 bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
    signed_by uuid NOT NULL,
    signed_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, work_item_id, id),
    FOREIGN KEY (project_id, work_item_id, phase, review_id, review_revision, input_sha256)
        REFERENCES reviews(project_id, work_item_id, phase, id, revision, input_sha256),
    FOREIGN KEY (project_id, work_item_id, signed_by) REFERENCES work_items(project_id, id, lead_id)
);

CREATE TABLE finalize_requests (
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
    request_sha256 bytea NOT NULL CHECK (octet_length(request_sha256) = 32),
    result_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, work_item_id, actor_id, idempotency_key),
    FOREIGN KEY (project_id, work_item_id, result_id)
        REFERENCES final_results(project_id, work_item_id, id),
    FOREIGN KEY (project_id, actor_id) REFERENCES project_members(project_id, user_id)
);

CREATE TABLE audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
    occurred_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (project_id, work_item_id) REFERENCES work_items(project_id, id),
    FOREIGN KEY (project_id, actor_id) REFERENCES project_members(project_id, user_id)
);

CREATE INDEX audit_round_time ON audit_events(project_id, work_item_id, occurred_at);
CREATE UNIQUE INDEX audit_one_finalization ON audit_events(work_item_id) WHERE action = 'FINALIZED';

CREATE FUNCTION reject_snapshot_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '表 % 中的记录只允许追加', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER frozen_document_version BEFORE UPDATE OR DELETE ON document_versions
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_guide_version BEFORE UPDATE OR DELETE ON guide_versions
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_submission BEFORE UPDATE OR DELETE ON submissions
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_review_inputs BEFORE UPDATE OR DELETE ON review_inputs
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_segment_set BEFORE UPDATE OR DELETE ON segment_sets
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_segmentation_metrics BEFORE UPDATE OR DELETE ON segmentation_metrics
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_review_decision BEFORE UPDATE OR DELETE ON review_decisions
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_final_result BEFORE UPDATE OR DELETE ON final_results
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_finalize_request BEFORE UPDATE OR DELETE ON finalize_requests
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER frozen_audit_event BEFORE UPDATE OR DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
