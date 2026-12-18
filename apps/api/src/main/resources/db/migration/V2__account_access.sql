-- 停用后即使在下一次请求前重新启用，旧会话也不能恢复。改密同理。
ALTER TABLE users ADD COLUMN auth_version bigint NOT NULL DEFAULT 0;

CREATE FUNCTION invalidate_user_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.auth_version := OLD.auth_version + 1;
    RETURN NEW;
END;
$$;

CREATE TRIGGER bump_auth_version BEFORE UPDATE OF enabled, password_hash ON users
    FOR EACH ROW WHEN (OLD.enabled IS DISTINCT FROM NEW.enabled
                    OR OLD.password_hash IS DISTINCT FROM NEW.password_hash)
    EXECUTE FUNCTION invalidate_user_sessions();

-- 运行账号只能读取登录和本人项目查询用到的列。建号由独立的本地初始化程序完成。
GRANT SELECT (id, login, password_hash, enabled, auth_version) ON users TO "${appRole}";
GRANT SELECT (id, name) ON projects TO "${appRole}";
GRANT SELECT (project_id, user_id, active, can_manage, can_annotate, can_review)
    ON project_members TO "${appRole}";
