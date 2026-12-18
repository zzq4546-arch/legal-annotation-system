-- 只公开末次迁移版本与成功标志，运行身份不能查看或更改迁移脚本及安装记录。
CREATE VIEW runtime_schema AS
SELECT version, success FROM flyway_schema_history
ORDER BY installed_rank DESC LIMIT 1;
GRANT SELECT ON runtime_schema TO "${appRole}";
