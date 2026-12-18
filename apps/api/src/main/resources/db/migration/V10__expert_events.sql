-- 一次终审按修订追加会商记录，不覆盖问题、原始意见或主裁处理理由。
CREATE TABLE expert_events (
    project_id uuid NOT NULL,
    work_item_id uuid NOT NULL,
    phase text NOT NULL DEFAULT 'RELATING' CHECK (phase = 'RELATING'),
    review_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 1),
    case_id uuid NOT NULL,
    step text NOT NULL CHECK (step IN ('OPEN','OPINION','RESOLVE')),
    author_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'object'),
    PRIMARY KEY (review_id, revision),
    UNIQUE (review_id, case_id, step),
    FOREIGN KEY (project_id, work_item_id, phase, review_id)
        REFERENCES reviews(project_id, work_item_id, phase, id),
    FOREIGN KEY (project_id, author_id) REFERENCES project_members(project_id, user_id)
);
GRANT SELECT, INSERT ON expert_events TO "${appRole}";
