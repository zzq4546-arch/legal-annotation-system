-- 仅用于已应用 V1 的隔离空库。需要建角色权限。所有账号和内容均为合成数据。
BEGIN;

CREATE FUNCTION pg_temp.demo_id(n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
    SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

CREATE ROLE annotation_m003_demo NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO annotation_m003_demo;
GRANT SELECT (id, enabled) ON users TO annotation_m003_demo;
GRANT SELECT ON project_members, assignments, phase_progress, drafts TO annotation_m003_demo;
GRANT INSERT ON drafts TO annotation_m003_demo;
GRANT UPDATE (payload, layout, revision, updated_at) ON drafts TO annotation_m003_demo;

INSERT INTO users (id, login, password_hash) VALUES
    (pg_temp.demo_id(1), 'demo-a', 'fixture-no-login'),
    (pg_temp.demo_id(2), 'demo-b', 'fixture-no-login'),
    (pg_temp.demo_id(3), 'demo-lead', 'fixture-no-login'),
    (pg_temp.demo_id(4), 'demo-outsider', 'fixture-no-login');
INSERT INTO projects (id, name) VALUES
    (pg_temp.demo_id(10), '隔离演练'), (pg_temp.demo_id(20), '其他项目');
INSERT INTO project_members (project_id, user_id, can_manage, can_annotate, can_review) VALUES
    (pg_temp.demo_id(10), pg_temp.demo_id(1), false, true, false),
    (pg_temp.demo_id(10), pg_temp.demo_id(2), false, true, false),
    (pg_temp.demo_id(10), pg_temp.demo_id(3), true, false, true),
    (pg_temp.demo_id(20), pg_temp.demo_id(4), true, true, false);

INSERT INTO documents (id, project_id, title)
VALUES (pg_temp.demo_id(11), pg_temp.demo_id(10), '合成文书');
INSERT INTO document_versions (
    id, project_id, document_id, version_no, original_filename, original_bytes,
    original_sha256, body, body_sha256, reasoning_start, reasoning_end, confirmed_by
)
SELECT pg_temp.demo_id(12), pg_temp.demo_id(10), pg_temp.demo_id(11), 1,
       'demo.txt', convert_to(body, 'UTF8'), sha256(convert_to(body, 'UTF8')),
       body, sha256(convert_to(body, 'UTF8')), 0, 11, pg_temp.demo_id(3)
FROM (VALUES ('原告已付款。被告确认。')) AS sample(body);
INSERT INTO guide_versions (id, project_id, version, rules, rules_sha256)
VALUES (pg_temp.demo_id(13), pg_temp.demo_id(10), '1.2-demo', '{}', sha256(convert_to('{}', 'UTF8')));
INSERT INTO guide_acknowledgements (project_id, guide_version_id, user_id) VALUES
    (pg_temp.demo_id(10), pg_temp.demo_id(13), pg_temp.demo_id(1)),
    (pg_temp.demo_id(10), pg_temp.demo_id(13), pg_temp.demo_id(2));
INSERT INTO tasks (id, project_id, guide_version_id, title, created_by)
VALUES (pg_temp.demo_id(14), pg_temp.demo_id(10), pg_temp.demo_id(13), '首条流程演练', pg_temp.demo_id(3));

INSERT INTO work_items (
    id, project_id, task_id, document_version_id, guide_version_id, round_no, lead_id, policy_version, stage
)
SELECT pg_temp.demo_id(id), pg_temp.demo_id(10), pg_temp.demo_id(14),
       pg_temp.demo_id(12), pg_temp.demo_id(13), round_no, pg_temp.demo_id(3), 'demo', stage
FROM (VALUES (21, 1, 'SEGMENTING'), (22, 2, 'FINAL_REVIEW')) AS item(id, round_no, stage);
INSERT INTO assignments (id, project_id, work_item_id, user_id, slot)
SELECT pg_temp.demo_id(id), pg_temp.demo_id(10), pg_temp.demo_id(round_id), pg_temp.demo_id(actor), slot
FROM (VALUES (31, 21, 1, 1), (32, 21, 2, 2), (33, 22, 1, 1), (34, 22, 2, 2))
    AS row(id, round_id, actor, slot);

INSERT INTO phase_progress (id, project_id, work_item_id, assignment_id, phase, attempt, state)
SELECT pg_temp.demo_id(id), pg_temp.demo_id(10), pg_temp.demo_id(round_id), pg_temp.demo_id(assignment),
       'SEGMENTING', 1, state
FROM (VALUES (41, 21, 31, 'IN_PROGRESS'), (42, 21, 32, 'IN_PROGRESS'),
             (43, 22, 33, 'SUBMITTED'), (44, 22, 34, 'SUBMITTED')) AS row(id, round_id, assignment, state);
INSERT INTO drafts (progress_id, payload) VALUES
    (pg_temp.demo_id(41), '{"marker":"甲的草稿"}'), (pg_temp.demo_id(42), '{"marker":"乙的草稿"}');

INSERT INTO submissions (
    id, project_id, work_item_id, assignment_id, phase, progress_id, draft_revision, payload, layout, content_sha256
)
SELECT pg_temp.demo_id(s.id), p.project_id, p.work_item_id, p.assignment_id, p.phase, p.id,
       1, '{}', '{}', sha256(convert_to(s.id::text, 'UTF8'))
FROM (VALUES (51, 43), (52, 44)) AS s(id, progress)
JOIN phase_progress AS p ON p.id = pg_temp.demo_id(s.progress);
INSERT INTO reviews (id, project_id, work_item_id, phase, status, input_sha256)
VALUES (pg_temp.demo_id(61), pg_temp.demo_id(10), pg_temp.demo_id(22), 'SEGMENTING', 'APPROVED',
        sha256(convert_to('segment-input', 'UTF8')));
INSERT INTO review_inputs (project_id, work_item_id, phase, review_id, assignment_id, submission_id)
SELECT project_id, work_item_id, phase, pg_temp.demo_id(61), assignment_id, id
FROM submissions WHERE work_item_id = pg_temp.demo_id(22) AND phase = 'SEGMENTING';
INSERT INTO segment_sets (id, project_id, work_item_id, review_id, version_no, segments, published_by)
VALUES (pg_temp.demo_id(65), pg_temp.demo_id(10), pg_temp.demo_id(22), pg_temp.demo_id(61),
        1, '[{"start":0,"end":6},{"start":6,"end":11}]', pg_temp.demo_id(3));
INSERT INTO segmentation_metrics (review_id, project_id, work_item_id, metric_version, matched, denominator)
VALUES (pg_temp.demo_id(61), pg_temp.demo_id(10), pg_temp.demo_id(22), 'metrics-v1', 2, 2);
UPDATE work_items SET current_segment_set_id = pg_temp.demo_id(65) WHERE id = pg_temp.demo_id(22);

INSERT INTO phase_progress (
    id, project_id, work_item_id, assignment_id, phase, attempt, state, segment_set_id
)
SELECT pg_temp.demo_id(id), pg_temp.demo_id(10), pg_temp.demo_id(22), pg_temp.demo_id(assignment),
       'LABELING', 1, 'SUBMITTED', pg_temp.demo_id(65)
FROM (VALUES (45, 33), (46, 34)) AS row(id, assignment);
INSERT INTO submissions (
    id, project_id, work_item_id, assignment_id, phase, progress_id, draft_revision, payload, layout, content_sha256
)
SELECT pg_temp.demo_id(s.id), p.project_id, p.work_item_id, p.assignment_id, p.phase, p.id,
       1, '{}', '{}', sha256(convert_to(s.id::text, 'UTF8'))
FROM (VALUES (53, 45), (54, 46)) AS s(id, progress)
JOIN phase_progress AS p ON p.id = pg_temp.demo_id(s.progress);
INSERT INTO phase_progress (
    id, project_id, work_item_id, assignment_id, phase, attempt, state, segment_set_id, base_label_submission_id
)
SELECT pg_temp.demo_id(id), pg_temp.demo_id(10), pg_temp.demo_id(22), pg_temp.demo_id(assignment),
       'RELATING', 1, 'SUBMITTED', pg_temp.demo_id(65), pg_temp.demo_id(label_submission)
FROM (VALUES (47, 33, 53), (48, 34, 54)) AS row(id, assignment, label_submission);
INSERT INTO submissions (
    id, project_id, work_item_id, assignment_id, phase, progress_id, draft_revision, payload, layout, content_sha256
)
SELECT pg_temp.demo_id(s.id), p.project_id, p.work_item_id, p.assignment_id, p.phase, p.id,
       1, '{}', '{}', sha256(convert_to(s.id::text, 'UTF8'))
FROM (VALUES (55, 47), (56, 48)) AS s(id, progress)
JOIN phase_progress AS p ON p.id = pg_temp.demo_id(s.progress);
INSERT INTO reviews (id, project_id, work_item_id, phase, input_sha256, candidate, diagram_checked_revision)
VALUES (pg_temp.demo_id(63), pg_temp.demo_id(10), pg_temp.demo_id(22), 'RELATING',
        sha256(convert_to('final-input', 'UTF8')), '{"fixture":"裁定候选稿"}', 1);
INSERT INTO review_inputs (project_id, work_item_id, phase, review_id, assignment_id, submission_id)
SELECT project_id, work_item_id, phase, pg_temp.demo_id(63), assignment_id, id
FROM submissions WHERE work_item_id = pg_temp.demo_id(22) AND phase = 'RELATING';

COMMIT;
