-- 只比较完整区间，忽略图内 ID 和排列。输入来自同一轮次的不可变快照。
CREATE VIEW segment_scores AS
WITH pairs AS (
    SELECT i.review_id, i.project_id, i.work_item_id, s.id, s.payload->'spans' AS spans
    FROM review_inputs i JOIN submissions s ON s.id=i.submission_id
    WHERE i.phase='SEGMENTING'
)
SELECT a.review_id,a.project_id,a.work_item_id,'metrics-v1'::text AS metric_version,
       (SELECT count(*)::integer FROM (
           SELECT x->'start',x->'end' FROM jsonb_array_elements(a.spans) x
           INTERSECT
           SELECT x->'start',x->'end' FROM jsonb_array_elements(b.spans) x
       ) common) AS matched,
       greatest(jsonb_array_length(a.spans),jsonb_array_length(b.spans)) AS denominator
FROM pairs a JOIN pairs b ON b.review_id=a.review_id AND b.id>a.id
WHERE jsonb_array_length(a.spans)>0 AND jsonb_array_length(b.spans)>0;

-- 兼容从 V5 升级时已经收齐的审查。passes 沿用 V1 的整数生成列。
INSERT INTO segmentation_metrics(review_id,project_id,work_item_id,metric_version,matched,denominator)
SELECT * FROM segment_scores ON CONFLICT (review_id) DO NOTHING;
GRANT SELECT ON segment_scores TO "${appRole}";
GRANT SELECT, INSERT ON segmentation_metrics TO "${appRole}";
