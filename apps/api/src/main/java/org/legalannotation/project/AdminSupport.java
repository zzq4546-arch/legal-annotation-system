package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.legalannotation.auth.Accounts;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

// M6-09 管理平台的共用身份、审计、通知、设置与一次性凭证工具。所有敏感令牌只返回一次，不写日志/审计。
@Service
class AdminSupport {
    record Staff(UUID id, String login, String role) {
        boolean superAdmin() { return "SUPER_ADMIN".equals(role); }
    }
    record Settings(String system_name, String institution, String login_notice, boolean registration_enabled,
                    boolean invitation_enabled, int default_invite_hours, boolean maintenance, OffsetDateTime updated_at) {}
    record UserRef(UUID id, String login, String display_name, String system_role, boolean enabled, boolean can_create_projects) {}
    private static final SecureRandom RANDOM = new SecureRandom();
    private final JdbcClient db;
    private final ObjectMapper json;

    AdminSupport(JdbcClient db, ObjectMapper json) { this.db = db; this.json = json; }

    Accounts.Identity me() {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof Accounts.Identity id)) throw ProjectError.forbidden();
        return id;
    }

    Staff staff() {
        var id = me();
        return db.sql("SELECT id,login,system_role FROM users WHERE id=? AND enabled AND auth_version=? AND system_role IN ('ADMIN','SUPER_ADMIN')")
                .param(id.id()).param(id.version()).query((r,i) -> new Staff(r.getObject(1,UUID.class),r.getString(2),r.getString(3)))
                .optional().orElseThrow(ProjectError::forbidden);
    }

    Optional<Staff> staffOptional() {
        try { return Optional.of(staff()); } catch (ProjectError denied) { return Optional.empty(); }
    }

    Staff requireSuper() {
        var staff = staff();
        if (!staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","此操作仅限超级管理员。");
        return staff;
    }

    Optional<UserRef> userByLogin(String login) {
        return db.sql("SELECT id,login,display_name,system_role,enabled,can_create_projects FROM users WHERE login=lower(btrim(?))")
                .param(login).query((r,i) -> new UserRef(r.getObject(1,UUID.class),r.getString(2),r.getString(3),r.getString(4),r.getBoolean(5),r.getBoolean(6))).optional();
    }

    UserRef userById(UUID id) {
        return db.sql("SELECT id,login,display_name,system_role,enabled,can_create_projects FROM users WHERE id=?")
                .param(id).query((r,i) -> new UserRef(r.getObject(1,UUID.class),r.getString(2),r.getString(3),r.getString(4),r.getBoolean(5),r.getBoolean(6)))
                .optional().orElseThrow(ProjectError::missing);
    }

    void audit(Accounts.Identity actor, String action, String objectType, Object objectId, UUID projectId,
               String result, String reason, Map<String,?> details) {
        auditRaw(actor == null ? null : actor.id(), actor == null ? "system" : actor.login(), action, objectType, objectId, projectId, result, reason, details);
    }

    void auditReady(Staff actor, String action, String objectType, Object objectId, UUID projectId,
                    String result, String reason, Map<String,?> details) {
        auditRaw(actor.id(), actor.login(), action, objectType, objectId, projectId, result, reason, details);
    }

    private void auditRaw(UUID actorId, String login, String action, String objectType, Object objectId, UUID projectId,
                          String result, String reason, Map<String,?> details) {
        db.sql("""
                INSERT INTO management_audit_events(actor_id,actor_login,action,object_type,object_id,project_id,result,reason,details,request_id)
                VALUES (?,?,?,?,?,?,?,?,?::jsonb,?)
                """).param(actorId).param(login).param(action).param(objectType).param(objectId == null ? null : objectId.toString())
                .param(projectId).param(result).param(reason).param(json.writeValueAsString(details == null ? Map.of() : details))
                .param(org.legalannotation.ops.RequestLog.id()).update();
    }

    void notify(UUID userId, String kind, String title, String body, String link, String dedupe) {
        db.sql("""
                INSERT INTO notifications(user_id,kind,title,body,link,dedupe_key) VALUES (?,?,?,?,?,?)
                ON CONFLICT (user_id,dedupe_key) DO NOTHING
                """).param(userId).param(kind).param(title).param(body == null ? "" : body).param(link).param(dedupe).update();
    }

    Settings settings() {
        return db.sql("SELECT system_name,institution,login_notice,registration_enabled,invitation_enabled,default_invite_hours,maintenance,updated_at FROM system_settings WHERE id=1")
                .query((r,i) -> new Settings(r.getString(1),r.getString(2),r.getString(3),r.getBoolean(4),r.getBoolean(5),r.getInt(6),r.getBoolean(7),r.getObject(8,OffsetDateTime.class))).single();
    }

    static String token() {
        byte[] bytes = new byte[32]; RANDOM.nextBytes(bytes);
        return HexFormat.of().formatHex(bytes);
    }

    static String sha256(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    // 返回一次性的账号激活/重置设置码；只存摘要，不存明文。
    String activationCode(UUID userId, int hours) {
        String code = token();
        db.sql("SELECT admin_issue_account_code(?,decode(?, 'hex'),?)").param(userId).param(sha256(code)).param(hours)
                .query((r,i) -> true).single();
        return code;
    }

    boolean lastSuperAdmin(UUID target) {
        boolean isSuper = db.sql("SELECT system_role='SUPER_ADMIN' FROM users WHERE id=?").param(target).query(Boolean.class).optional().orElse(false);
        if (!isSuper) return false;
        long others = db.sql("SELECT count(*) FROM users WHERE system_role='SUPER_ADMIN' AND enabled AND password_hash<>'!' AND id<>?")
                .param(target).query(Long.class).single();
        return others == 0;
    }

    // 停用/移除前检查唯一有效项目负责人，不删除历史成果。
    String blockedBySoleProjectManager(UUID userId) {
        var row = db.sql("""
                SELECT p.name FROM projects p JOIN project_members m ON m.project_id=p.id AND m.user_id=?
                WHERE p.status IN ('IN_PROGRESS','DRAFT','PAUSED') AND m.active AND m.can_manage
                  AND NOT EXISTS (SELECT FROM project_members x JOIN users u ON u.id=x.user_id
                    WHERE x.project_id=p.id AND x.user_id<>? AND x.active AND x.can_manage AND u.enabled AND u.password_hash<>'!')
                ORDER BY p.name LIMIT 1
                """).param(userId).param(userId).query(String.class).optional();
        return row.orElse(null);
    }

    static List<String> stringList(tools.jackson.databind.JsonNode node) {
        if (node == null || !node.isArray()) throw ProjectError.malformed();
        var list = new java.util.ArrayList<String>();
        for (var x : node) { if (!x.isString() || list.contains(x.asString())) throw ProjectError.malformed(); list.add(x.asString()); }
        return list;
    }

    static String validEmail(String value) {
        String email = value == null ? "" : value.strip().toLowerCase();
        if (!email.isEmpty() && !email.matches("[^@\\s]+@[^@\\s]+\\.[^@\\s]+")) throw ProjectError.invalid("请填写有效的邮箱地址。");
        return email;
    }
}
