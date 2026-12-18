-- M6-09 管理平台：在既有账号、项目、成员和审计思想上扩展，不另建平行体系。
-- 历史用户默认普通用户；历史项目按原有 active 标记映射为 IN_PROGRESS/ARCHIVED，不自动升级任何人为全局管理员。
ALTER TABLE users
    ADD COLUMN display_name text NOT NULL DEFAULT '',
    ADD COLUMN email text,
    ADD COLUMN school text NOT NULL DEFAULT '',
    ADD COLUMN college text NOT NULL DEFAULT '',
    ADD COLUMN team text NOT NULL DEFAULT '',
    ADD COLUMN system_role text NOT NULL DEFAULT 'USER' CHECK (system_role IN ('USER','ADMIN','SUPER_ADMIN')),
    ADD COLUMN can_create_projects boolean NOT NULL DEFAULT false,
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN last_login_at timestamptz;
UPDATE users SET display_name = login WHERE display_name = '';
CREATE UNIQUE INDEX users_email_lower ON users(lower(email)) WHERE email IS NOT NULL AND email <> '';

ALTER TABLE projects
    ADD COLUMN code text,
    ADD COLUMN description text NOT NULL DEFAULT '',
    ADD COLUMN project_type text NOT NULL DEFAULT 'RESEARCH' CHECK (project_type IN ('RESEARCH','TEACHING')),
    ADD COLUMN college text NOT NULL DEFAULT '',
    ADD COLUMN team text NOT NULL DEFAULT '',
    ADD COLUMN status text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('DRAFT','IN_PROGRESS','PAUSED','COMPLETED','ARCHIVED','DELETED')),
    ADD COLUMN owner_id uuid REFERENCES users(id),
    ADD COLUMN status_reason text,
    ADD COLUMN paused_at timestamptz,
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN created_by uuid REFERENCES users(id),
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN expected_end date;
UPDATE projects p SET
    status = CASE WHEN p.active THEN 'IN_PROGRESS' ELSE 'ARCHIVED' END,
    archived_at = CASE WHEN p.active THEN NULL ELSE now() END,
    code = coalesce(p.code, 'LEGACY-' || left(replace(p.id::text,'-',''), 8)),
    owner_id = (SELECT m.user_id FROM project_members m JOIN users u ON u.id=m.user_id
                WHERE m.project_id=p.id AND m.active AND m.can_manage AND u.enabled
                ORDER BY m.user_id LIMIT 1),
    created_by = (SELECT m.user_id FROM project_members m WHERE m.project_id=p.id AND m.can_manage ORDER BY m.user_id LIMIT 1);
ALTER TABLE projects ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX projects_code_upper ON projects(upper(code));
CREATE INDEX projects_status_owner ON projects(status, owner_id);

CREATE TABLE registration_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    login text NOT NULL CHECK (login = lower(btrim(login)) AND length(login) BETWEEN 3 AND 64),
    display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
    email text NOT NULL CHECK (position('@' in email) > 1),
    school text NOT NULL DEFAULT '', college text NOT NULL DEFAULT '', team text NOT NULL DEFAULT '',
    purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 2 AND 1000),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
    reason text, reviewed_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz
);
CREATE UNIQUE INDEX registration_one_pending_login ON registration_requests(login) WHERE status='PENDING';
CREATE INDEX registration_status_time ON registration_requests(status, created_at DESC);

CREATE TABLE invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id),
    token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash)=32),
    capabilities jsonb NOT NULL CHECK (jsonb_typeof(capabilities)='array'),
    created_by uuid NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL,
    max_uses integer NOT NULL CHECK (max_uses BETWEEN 1 AND 1000),
    used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invites_project_time ON invites(project_id, created_at DESC);

CREATE TABLE user_import_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_by uuid NOT NULL REFERENCES users(id),
    rows jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), committed_at timestamptz, result jsonb
);

CREATE TABLE special_access_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id), requester_id uuid NOT NULL REFERENCES users(id),
    approver_id uuid REFERENCES users(id), scopes jsonb NOT NULL CHECK (jsonb_typeof(scopes)='array'),
    reason text NOT NULL, hours integer NOT NULL DEFAULT 2 CHECK (hours BETWEEN 1 AND 24), status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','REVOKED','EXPIRED')),
    block_reason text, starts_at timestamptz, expires_at timestamptz, decided_at timestamptz,
    revoked_at timestamptz, decision_reason text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX special_access_status_time ON special_access_requests(status, created_at DESC);

CREATE TABLE notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
    kind text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '', link text,
    read_at timestamptz, dedupe_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id, dedupe_key)
);
CREATE INDEX notifications_unread ON notifications(user_id, read_at, created_at DESC);

CREATE TABLE project_creator_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id), reason text NOT NULL,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
    reviewed_by uuid REFERENCES users(id), decision_reason text, created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz
);
CREATE UNIQUE INDEX creator_request_one_pending ON project_creator_requests(user_id) WHERE status='PENDING';

CREATE TABLE system_settings (
    id smallint PRIMARY KEY CHECK (id=1), system_name text NOT NULL DEFAULT '法律论证标注系统',
    institution text NOT NULL DEFAULT '南京大学', login_notice text NOT NULL DEFAULT '',
    registration_enabled boolean NOT NULL DEFAULT true, invitation_enabled boolean NOT NULL DEFAULT true,
    default_invite_hours integer NOT NULL DEFAULT 72 CHECK (default_invite_hours BETWEEN 1 AND 720),
    maintenance boolean NOT NULL DEFAULT false, updated_by uuid REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO system_settings(id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE management_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), occurred_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid, actor_login text NOT NULL DEFAULT 'system', action text NOT NULL,
    object_type text NOT NULL, object_id text, project_id uuid, result text NOT NULL DEFAULT 'SUCCESS',
    reason text, details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details)='object'), request_id uuid
);
CREATE INDEX management_audit_time ON management_audit_events(occurred_at DESC);
CREATE INDEX management_audit_action ON management_audit_events(action, occurred_at DESC);
CREATE FUNCTION reject_management_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '管理审计记录只允许追加'; END; $$;
CREATE TRIGGER frozen_management_audit BEFORE UPDATE OR DELETE ON management_audit_events
    FOR EACH ROW EXECUTE FUNCTION reject_management_audit_change();

-- 应用运行角色的最小列级授权（管理后台需要；不授予删除审计或迁移身份）。
GRANT SELECT (display_name,email,school,college,team,system_role,can_create_projects,created_at,last_login_at) ON users TO "${appRole}";
GRANT INSERT (login,password_hash,display_name,email,school,college,team,system_role,can_create_projects,enabled,created_at) ON users TO "${appRole}";
GRANT UPDATE (login,enabled,password_hash,display_name,email,school,college,team,system_role,can_create_projects,last_login_at,auth_version) ON users TO "${appRole}";
GRANT SELECT (code,description,project_type,college,team,status,owner_id,status_reason,paused_at,archived_at,created_by,created_at,expected_end) ON projects TO "${appRole}";
GRANT INSERT (id,name,active,code,description,project_type,college,team,status,owner_id,created_by,created_at,expected_end) ON projects TO "${appRole}";
GRANT UPDATE (name,active,description,project_type,college,team,status,owner_id,status_reason,paused_at,archived_at,expected_end) ON projects TO "${appRole}";
GRANT INSERT ON project_members TO "${appRole}";
GRANT UPDATE (active,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples) ON project_members TO "${appRole}";
GRANT SELECT, INSERT, UPDATE ON registration_requests, invites, user_import_plans, special_access_requests, project_creator_requests, notifications, system_settings TO "${appRole}";
GRANT SELECT, INSERT ON management_audit_events TO "${appRole}";
CREATE FUNCTION admin_issue_account_code(uid uuid, token_hash bytea, hours integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF hours < 1 OR hours > 72 THEN RAISE EXCEPTION 'invalid hours'; END IF;
  INSERT INTO public.account_codes(user_id,digest,expires_at) VALUES (uid,token_hash,now()+make_interval(hours=>hours))
  ON CONFLICT (user_id) DO UPDATE SET digest=EXCLUDED.digest,expires_at=EXCLUDED.expires_at;
END; $fn$;
REVOKE ALL ON FUNCTION admin_issue_account_code(uuid,bytea,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_issue_account_code(uuid,bytea,integer) TO "${appRole}";
