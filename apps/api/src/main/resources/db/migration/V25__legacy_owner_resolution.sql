-- M6-09B 第二轮：V23→V25 迁移兼容性专项。只做后续修订，不修改已应用的 V24。
--
-- 1) V24 以 `ORDER BY m.user_id LIMIT 1` 回填历史项目的 owner_id/created_by，多个候选时会静默选择；
--    V25 按“唯一合格负责人”规则重新判定，0 个或多个候选一律置 NULL，并把本次判定追加到系统审计。
-- 2) V24 把历史 active=false 映射为 ARCHIVED，却保留 active=false，/me 只查 p.active，于是历史归档项目被隐藏；
--    V25 统一 active = (status <> 'DELETED') 并加 CHECK，历史归档项目变为 active=true/status='ARCHIVED'（只读可查）。
-- 3) V24 把 projects.code 改为 NOT NULL 且不再有默认值，破坏只提供 name 的既有 INSERT
--    （LocalAccounts 及多个 M6-08 回归 helper）。V25 用 BEFORE INSERT 触发器补齐缺失/空白 code。
--
-- 历史项目判定（在真实 V23→V24 lab 迁移上实测后确定，详见 m6-09b/02 报告）：
--   Flyway 的 installed_on 是迁移事务开始前由 JVM 记录的时刻（timestamp without time zone）；
--   V24 的 `ADD COLUMN created_at timestamptz NOT NULL DEFAULT now()` 取 V24 事务开始时刻。
--   实测 installed_on=01:34:32.762671、execution_time=113ms、历史项目 created_at=01:34:32.812329，
--   历史 created_at 晚于 installed_on 约 50ms，直接用 `created_at <= installed_on` 选不中任何历史项目。
--   故边界取“V24 结束上界 + 1 秒余量”：
--       installed_on + execution_time 毫秒 + interval '1 second'
--   并叠加 V24 只对历史项目写入的回填特征 `code = 'LEGACY-' || id 前 8 位 hex`。
--   新项目 created_at 晚于 V24 结束上界且 code 不是 LEGACY 回填值，不会命中；不依赖启发式静默跳过。

-- ---------- 1. 历史项目负责人/创建者重新判定 + 系统审计 ----------
DO $legacy_owner$
DECLARE
    v24 record;
    v24_installed timestamptz;
    v24_boundary timestamptz;
    p record;
    qualified uuid[];
    qualified_count integer;
    manager_count integer;
    sole_manager uuid;
    new_owner uuid;
    new_created_by uuid;
    action text;
    reason text;
BEGIN
    SELECT installed_on, execution_time
      INTO v24
      FROM flyway_schema_history
     WHERE version = '24' AND success
     ORDER BY installed_rank DESC
     LIMIT 1;
    IF NOT FOUND THEN
        -- 空库手工重建（没有真实 V24 历史记录）时没有历史项目可判定；
        -- 一旦已有项目却缺少 V24 历史，必须显式失败，不能静默跳过。
        IF EXISTS (SELECT 1 FROM projects) THEN
            RAISE EXCEPTION 'V25 无法确定历史项目：flyway_schema_history 缺少成功的 V24 记录';
        END IF;
        RETURN;
    END IF;

    -- installed_on 是不带时区的 timestamp（Flyway/JVM 本地时间）；按当前会话时区解释为本机时刻。
    -- 单机部署中数据库与迁移 JVM 在同一台机器、同一时区。+1 秒余量吸收 execution_time 取整与计时误差。
    v24_installed := v24.installed_on AT TIME ZONE pg_catalog.current_setting('TimeZone');
    v24_boundary := v24_installed
        + make_interval(secs => coalesce(v24.execution_time, 0) / 1000.0)
        + interval '1 second';

    FOR p IN
        SELECT id, owner_id, created_by
          FROM projects
         WHERE created_at <= v24_boundary
           AND upper(code) = 'LEGACY-' || upper(substr(replace(id::text, '-', ''), 1, 8))
         ORDER BY id
         FOR UPDATE
    LOOP
        -- 合格负责人候选：成员有效（m.active）、有管理权（m.can_manage）、账号启用（u.enabled），
        -- 且已激活可登录（password_hash <> '!'）。密码哈希为 '!' 的待激活账号不是合格负责人。
        SELECT coalesce(array_agg(m.user_id ORDER BY m.user_id), ARRAY[]::uuid[])
          INTO qualified
          FROM project_members m
          JOIN users u ON u.id = m.user_id
         WHERE m.project_id = p.id
           AND m.active
           AND m.can_manage
           AND u.enabled
           AND u.password_hash <> '!';
        qualified_count := cardinality(qualified);

        -- created_by 不是“负责人”的合格候选：只按 V24 当时回填的依据（can_manage 成员）判断唯一性。
        -- 恰好 1 位 can_manage 成员才保留该成员，否则 NULL，不再按 UUID 取最小。
        SELECT count(*), (array_agg(m.user_id ORDER BY m.user_id))[1]
          INTO manager_count, sole_manager
          FROM project_members m
         WHERE m.project_id = p.id
           AND m.can_manage;

        new_owner := CASE WHEN qualified_count = 1 THEN qualified[1] ELSE NULL END;
        new_created_by := CASE WHEN manager_count = 1 THEN sole_manager ELSE NULL END;

        IF qualified_count = 1 THEN
            action := 'LEGACY_OWNER_RESOLVED';
            reason := '历史项目负责人按 V25 规则唯一确定：1 位合格负责人（成员 active 且 can_manage，账号 enabled 且已激活）。created_by 仅在 can_manage 成员唯一时保留，否则置空。';
        ELSIF qualified_count = 0 THEN
            action := 'LEGACY_OWNER_UNRESOLVED';
            reason := '历史项目无合格负责人（0 位候选），负责人置空，等待人工指派；created_by 仅在 can_manage 成员唯一时保留，否则置空。';
        ELSE
            action := 'LEGACY_OWNER_UNRESOLVED';
            reason := '历史项目存在 ' || qualified_count || ' 位合格负责人，无法唯一确定，负责人置空，等待人工指派；created_by 仅在 can_manage 成员唯一时保留，否则置空。';
        END IF;

        UPDATE projects
           SET owner_id = new_owner,
               created_by = new_created_by
         WHERE id = p.id;

        -- 只追加系统审计：actor_login='system'、actor_id=NULL；details 必须是 jsonb object（V24 CHECK）。
        -- previous_owner/previous_created_by 记录 V25 修改前的 V24 回填结果，便于解释“之前随意选了谁”。
        INSERT INTO management_audit_events
            (actor_id, actor_login, action, object_type, object_id, project_id, result, reason, details)
        VALUES
            (NULL, 'system', action, 'project', p.id::text, p.id, 'SUCCESS', reason,
             jsonb_build_object(
                 'rule', 'owner 候选 = project_members.active AND can_manage AND users.enabled AND users.password_hash <> ''!''；恰好 1 位候选才设为 owner，0 位或多于 1 位置 NULL',
                 'previous_owner', p.owner_id,
                 'candidates', to_jsonb(qualified),
                 'count', qualified_count,
                 'owner', new_owner,
                 'created_by_rule', 'created_by 仅在 can_manage 成员恰好 1 位时保留该成员，否则置 NULL（不按 UUID 取最小）',
                 'previous_created_by', p.created_by,
                 'can_manage_count', manager_count,
                 'created_by', new_created_by,
                 'legacy_scope', 'V24 之前已有项目：created_at <= V24 installed_on + execution_time + 1s，且 code 为 V24 的 LEGACY-<id前8位> 回填值'
             ));
    END LOOP;
END
$legacy_owner$;

-- ---------- 2. 统一 active 与 status，并约束二者一致 ----------
-- 历史 active=false（V24 已映射为 ARCHIVED）变为 active=true，使 /me 与只读访问可查到；
-- status='DELETED' 的行保持 active=false。此更新对全部项目执行，不只历史项目。
UPDATE projects
   SET active = (status <> 'DELETED')
 WHERE active IS DISTINCT FROM (status <> 'DELETED');

ALTER TABLE projects
    ADD CONSTRAINT projects_active_status_consistent
    CHECK (active = (status <> 'DELETED'));

-- ---------- 3. projects.code 缺失时自动生成合法唯一编号 ----------
-- 旧 INSERT 路径只给 name（或 id,name），V24 的 NOT NULL 约束在默认值之前直接拒绝。
-- BEFORE INSERT 触发器在 NOT NULL 校验前补齐 code：以项目 id 的 hex 生成 'P' + 至少 12 位
-- （[A-Z0-9][A-Z0-9_-]{2,31}，总长 13–32）。候选被已有 code（不区分大小写）占用时逐位加长 id 前缀；
-- 显式传入非空 code 时原样放行，不覆盖。
CREATE FUNCTION fill_missing_project_code() RETURNS trigger
LANGUAGE plpgsql AS $fill_code$
DECLARE
    hex_id text;
    candidate text;
    length_used integer := 12;
    taken boolean;
BEGIN
    IF NEW.code IS NOT NULL AND btrim(NEW.code) <> '' THEN
        RETURN NEW;
    END IF;
    IF NEW.id IS NULL THEN
        RAISE EXCEPTION '项目编号自动生成需要项目 id';
    END IF;
    hex_id := upper(replace(NEW.id::text, '-', ''));
    LOOP
        candidate := 'P' || substr(hex_id, 1, length_used);
        SELECT EXISTS (SELECT 1 FROM projects WHERE upper(code) = candidate) INTO taken;
        IF NOT taken THEN
            NEW.code := candidate;
            RETURN NEW;
        END IF;
        length_used := length_used + 1;
        IF length_used > 31 THEN
            RAISE EXCEPTION '无法为项目 % 生成唯一编号：id 前缀候选均被占用', NEW.id;
        END IF;
    END LOOP;
END
$fill_code$;
REVOKE ALL ON FUNCTION fill_missing_project_code() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fill_missing_project_code() TO "${appRole}";
CREATE TRIGGER projects_fill_missing_code
    BEFORE INSERT ON projects
    FOR EACH ROW EXECUTE FUNCTION fill_missing_project_code();
