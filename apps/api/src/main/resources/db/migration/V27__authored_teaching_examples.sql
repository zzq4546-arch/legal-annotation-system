ALTER TABLE examples ADD COLUMN starter_graph jsonb
    CHECK (starter_graph IS NULL OR (jsonb_typeof(starter_graph)='object' AND starter_graph->'relations'='[]'::jsonb));

ALTER TABLE example_answers ALTER COLUMN work_item_id DROP NOT NULL;
ALTER TABLE example_answers ALTER COLUMN result_id DROP NOT NULL;
ALTER TABLE example_answers ADD COLUMN personal_document_id uuid;
ALTER TABLE example_answers ADD COLUMN personal_revision bigint;
ALTER TABLE example_answers ADD CONSTRAINT example_personal_source
    FOREIGN KEY (personal_document_id,personal_revision) REFERENCES personal_document_versions(document_id,revision);
ALTER TABLE example_answers ADD CONSTRAINT example_one_source CHECK (
    (work_item_id IS NOT NULL AND result_id IS NOT NULL AND personal_document_id IS NULL AND personal_revision IS NULL)
    OR (work_item_id IS NULL AND result_id IS NULL AND personal_document_id IS NOT NULL AND personal_revision IS NOT NULL)
);

ALTER TABLE audit_events DROP CONSTRAINT audit_scope;
ALTER TABLE audit_events ADD CONSTRAINT audit_scope CHECK (
    work_item_id IS NOT NULL OR action IN
    ('MEMBER_CHANGED','MEMBER_REVOKED','GUIDE_PUBLISHED','GUIDE_READ','DOCUMENT_FROZEN',
     'CLASS_CREATED','STUDENT_ENROLLED','STUDENT_REMOVED','IMPORT_CREATED','IMPORT_RETRIED',
     'IMPORT_CANCELLED','IMPORT_CONFIRMED','IMPORT_ASSIGNED','HISTORY_IMPORTED','PERSONAL_EXAMPLE_PUBLISHED')
);
