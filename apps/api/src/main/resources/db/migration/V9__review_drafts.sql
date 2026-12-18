-- 复用 V1 的裁定稿与决定表。历史审查首次保存时才登记分歧，不修改既有快照。
GRANT UPDATE (candidate, layout, diagram_checked_revision) ON reviews TO "${appRole}";
GRANT SELECT, INSERT, UPDATE (resolved) ON review_issues TO "${appRole}";
GRANT SELECT, INSERT ON review_decisions TO "${appRole}";
