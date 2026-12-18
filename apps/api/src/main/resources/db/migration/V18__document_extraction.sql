-- 已冻结的旧 TXT 不回写。其提取稿与正文一致，由读取接口标记为旧版本。
ALTER TABLE document_versions ADD COLUMN extraction jsonb
    CHECK (extraction IS NULL OR jsonb_typeof(extraction)='object');
CREATE INDEX document_versions_by_original ON document_versions(project_id,original_sha256,confirmed_at DESC);
