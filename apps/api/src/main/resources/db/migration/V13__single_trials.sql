-- NULL 保留既有正式双人规则。试标原因与轮次一起创建，应用没有修改该列的权限。
ALTER TABLE work_items ADD COLUMN trial_reason text
    CHECK (trial_reason IS NULL OR char_length(btrim(trial_reason)) BETWEEN 1 AND 500);
ALTER TABLE work_items DROP CONSTRAINT work_items_stage_check,
    ADD CONSTRAINT work_items_stage_check CHECK (
        stage IN ('PREPARING','SEGMENTING','SEGMENT_REVIEW','LABELING','LABEL_REVIEW','RELATING','FINAL_REVIEW')
        OR (stage='FINALIZED' AND trial_reason IS NULL)
        OR (stage='TRIAL_COMPLETED' AND trial_reason IS NOT NULL));

CREATE VIEW round_readiness AS
    SELECT r.*,w.trial_reason,CASE WHEN w.trial_reason IS NULL THEN 2 ELSE 1 END AS required_count,
           feedback.reason AS trial_feedback
    FROM work_readiness r JOIN work_items w ON w.id=r.id
    LEFT JOIN reviews feedback ON feedback.work_item_id=r.id AND feedback.phase='RELATING'
        AND feedback.status='APPROVED' AND r.stage='TRIAL_COMPLETED';
GRANT SELECT ON round_readiness TO "${appRole}";

-- 即使其他写入口绕过业务层，也不能把单人结果计入双人指标或生成正式定稿。
CREATE FUNCTION require_formal_round() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM work_items WHERE id=NEW.work_item_id AND trial_reason IS NOT NULL) THEN
        RAISE EXCEPTION 'trial cannot produce formal data' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER formal_results_only BEFORE INSERT ON final_results
    FOR EACH ROW EXECUTE FUNCTION require_formal_round();
CREATE TRIGGER formal_metrics_only BEFORE INSERT ON segmentation_metrics
    FOR EACH ROW EXECUTE FUNCTION require_formal_round();
