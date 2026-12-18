ALTER TABLE phase_progress ADD COLUMN return_reason text,
    ADD COLUMN source_submission_id uuid,
    ADD FOREIGN KEY (project_id,work_item_id,assignment_id,phase,source_submission_id)
        REFERENCES submissions(project_id,work_item_id,assignment_id,phase,id);
ALTER TABLE reviews ADD COLUMN reason text;
GRANT UPDATE (is_current) ON phase_progress TO "${appRole}";
GRANT UPDATE (current_segment_set_id) ON work_items TO "${appRole}";
GRANT UPDATE (revision,status,reason) ON reviews TO "${appRole}";
GRANT SELECT,INSERT ON segment_sets TO "${appRole}";
