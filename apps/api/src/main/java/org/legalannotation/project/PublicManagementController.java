package org.legalannotation.project;

import java.util.*;
import java.time.OffsetDateTime;
import org.legalannotation.auth.Accounts;
import org.legalannotation.auth.ProjectRoles;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1")
class PublicManagementController {
    private final JdbcClient db;
    private final AdminSupport support;
    private final PasswordEncoder passwords;
    private final ObjectMapper json;
    PublicManagementController(JdbcClient db, AdminSupport support, PasswordEncoder passwords, ObjectMapper json) {
        this.db = db; this.support = support; this.passwords = passwords; this.json = json;
    }

    @PostMapping("/me/project-creator-requests")
    @Transactional
    Map<String,Object> requestProjectCreator(@AuthenticationPrincipal Accounts.Identity me, @RequestBody JsonNode body) {
        String why=Inputs.text(body.get("reason"),1000);
        boolean allowed=db.sql("SELECT can_create_projects FROM users WHERE id=?").param(me.id()).query(Boolean.class).single();
        if(allowed) throw ProjectError.conflict("你已具备项目创建权限。");
        boolean pending=db.sql("SELECT EXISTS(SELECT FROM project_creator_requests WHERE user_id=? AND status='PENDING')").param(me.id()).query(Boolean.class).single();
        if(pending) throw ProjectError.conflict("已有的项目创建权限申请正在审核中。");
        UUID id=db.sql("INSERT INTO project_creator_requests(user_id,reason) VALUES (?,?) RETURNING id").param(me.id()).param(why).query(UUID.class).single();
        var admins=db.sql("SELECT id FROM users WHERE system_role IN ('ADMIN','SUPER_ADMIN') AND enabled AND password_hash<>'!'").query(UUID.class).list();
        for(UUID admin:admins) support.notify(admin,"CREATOR_REQUESTED","收到项目创建权限申请","有用户申请项目创建权限，请审核。","/", "creator-request:"+id);
        return Map.of("id",id,"status","PENDING");
    }

    @GetMapping("/me/project-creator-requests")
    List<Map<String,Object>> myCreatorRequests(@AuthenticationPrincipal Accounts.Identity me) {
        return db.sql("SELECT id,reason,status,decision_reason,created_at,reviewed_at FROM project_creator_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 10")
                .param(me.id()).query((r,i) -> { Map<String,Object> m=new LinkedHashMap<>(); m.put("id",r.getObject(1,UUID.class)); m.put("reason",r.getString(2)); m.put("status",r.getString(3)); m.put("decision_reason",r.getString(4)); m.put("created_at",r.getObject(5,OffsetDateTime.class)); m.put("reviewed_at",r.getObject(6,OffsetDateTime.class)); return m; }).list();
    }

    @GetMapping("/public/config")
    Map<String,Object> config() {
        var s = support.settings();
        return Map.of("name", s.system_name(), "institution", s.institution(), "login_notice", s.login_notice(),
                "registration_enabled", s.registration_enabled(), "invitation_enabled", s.invitation_enabled(),
                "maintenance", s.maintenance(), "version", "M6-09");
    }

    @PostMapping("/public/registrations")
    @Transactional
    Map<String,Object> apply(@RequestBody JsonNode body) {
        if (!support.settings().registration_enabled()) throw new ProjectError(403,"REGISTRATION_CLOSED","当前未开放自主注册申请。");
        requireFields(body, "login", "display_name", "email", "purpose");
        String login = registerLogin(body.get("login"));
        String name = Inputs.text(body.get("display_name"), 120);
        String email = AdminSupport.validEmail(Inputs.text(body.get("email"), 200));
        if (email.isEmpty()) throw ProjectError.invalid("请填写邮箱。");
        String school = optionalText(body.get("school"), 200), college = optionalText(body.get("college"), 200), team = optionalText(body.get("team"), 200);
        String purpose = Inputs.text(body.get("purpose"), 1000);
        if (support.userByLogin(login).isPresent()) throw ProjectError.conflict("该登录名已存在，请直接登录或更换登录名。");
        if (db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single())
            throw ProjectError.conflict("该邮箱已对应已有账号。");
        var id = db.sql("""
                INSERT INTO registration_requests(login,display_name,email,school,college,team,purpose)
                VALUES (?,?,?,?,?,?,?) RETURNING id
                """).param(login).param(name).param(email).param(school).param(college).param(team).param(purpose)
                .query(UUID.class).single();
        return Map.of("id", id, "status", "PENDING");
    }

    @GetMapping("/public/invites/{token}")
    Map<String,Object> invite(@PathVariable String token) {
        var row = validInvite(token, true);
        return Map.of("project_id", row.get("project_id"), "project_name", row.get("project_name"),
                "project_type", row.get("project_type"), "capabilities", json.readTree(row.get("capabilities").toString()),
                "expires_at", row.get("expires_at").toString(), "remaining", row.get("remaining"));
    }

    @PostMapping("/public/invites/{token}/register")
    @Transactional
    Map<String,Object> registerByInvite(@PathVariable String token, @RequestBody JsonNode body) {
        requireFields(body, "login", "password", "display_name");
        String login = registerLogin(body.get("login"));
        String password = body.get("password").asString("");
        if (password.length() < 12 || password.length() > 1024) throw ProjectError.invalid("密码长度至少 12 位。");
        String name = Inputs.text(body.get("display_name"), 120);
        String email = AdminSupport.validEmail(body.path("email").asString(""));
        var inv = lockValidInvite(token);
        if (support.userByLogin(login).isPresent()) throw ProjectError.conflict("该登录名已存在，请登录后接受邀请。");
        if (!email.isEmpty() && db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single())
            throw ProjectError.conflict("该邮箱已对应已有账号。");
        UUID userId = db.sql("""
                INSERT INTO users(login,password_hash,display_name,email,school,college,team,enabled)
                VALUES (?,?,?,?,?,?,?,true) RETURNING id
                """).param(login).param(passwords.encode(password)).param(name).param(email.isEmpty()?null:email)
                .param(optionalText(body.path("school"),200)).param(optionalText(body.path("college"),200)).param(optionalText(body.path("team"),200))
                .query(UUID.class).single();
        addMember(inv, userId);
        finishInvite(inv, userId, login, "INVITE_REGISTERED");
        return Map.of("user_id", userId, "project_id", inv.get("project_id"));
    }

    @PostMapping("/invites/{token}/accept")
    @Transactional
    Map<String,Object> accept(@PathVariable String token, @AuthenticationPrincipal Accounts.Identity actor,
                             @RequestBody(required=false) JsonNode body) {
        if (body != null && body.has("expected_user_id") && !actor.id().equals(Inputs.id(body.get("expected_user_id")))) {
            throw new ProjectError(409,"INVITE_ACCOUNT_CHANGED","当前登录账号已切换，请刷新邀请页面后重试。");
        }
        var inv = lockValidInvite(token);
        boolean already = db.sql("SELECT EXISTS(SELECT FROM project_members WHERE project_id=? AND user_id=? AND active)")
                .param(inv.get("project_id")).param(actor.id()).query(Boolean.class).single();
        if (already) return Map.of("project_id", inv.get("project_id"), "already_member", true);
        addMember(inv, actor.id());
        finishInvite(inv, actor.id(), actor.login(), "INVITE_ACCEPTED");
        return Map.of("project_id", inv.get("project_id"), "already_member", false);
    }

    // 已登录用户不接受修改登录名；邮箱、单位等资料由个人/管理员维护。邀请注册要求先登录或使用新账号入口。
    private void requireFields(JsonNode body, String... names) {
        if (body == null || !body.isObject()) throw ProjectError.malformed();
        for (String name : names) if (body.get(name) == null || body.get(name).isNull() || body.get(name).isMissingNode()) throw ProjectError.malformed();
    }

    private String registerLogin(JsonNode node) {
        if (node == null || !node.isString()) throw ProjectError.malformed();
        String login = node.asString().strip().toLowerCase();
        if (!login.matches("[a-z][a-z0-9_.-]{2,63}")) throw ProjectError.invalid("登录名需为 3–64 位小写字母、数字、点、下划线或连字符，且以字母开头。");
        return login;
    }

    private String optionalText(JsonNode node, int max) {
        if (node == null || node.isNull() || node.isMissingNode()) return "";
        if (!node.isString()) throw ProjectError.malformed();
        String value = node.asString().strip();
        if (value.length() > max) throw ProjectError.invalid("内容过长。");
        return value;
    }

    private Map<String,Object> validInvite(String token, boolean allowDisabledSetting) {
        if (!allowDisabledSetting && !support.settings().invitation_enabled())
            throw new ProjectError(403,"INVITES_CLOSED","当前未开放邀请加入。");
        if (!support.settings().invitation_enabled()) throw new ProjectError(403,"INVITES_CLOSED","当前未开放邀请加入。");
        var row = db.sql("""
                SELECT i.id,i.project_id,p.name AS project_name,p.project_type,i.capabilities,i.expires_at,i.max_uses,i.used_count,
                       i.created_by,u.login AS inviter_login,
                       EXISTS(SELECT FROM project_members pm JOIN users pu ON pu.id=pm.user_id
                              WHERE pm.project_id=i.project_id AND pm.user_id=i.created_by AND pm.active AND pm.can_manage AND pu.enabled) AS inviter_ok,
                       p.status AS project_status
                FROM invites i JOIN projects p ON p.id=i.project_id JOIN users u ON u.id=i.created_by
                WHERE i.token_hash=sha256(convert_to(?, 'UTF8')) AND i.revoked_at IS NULL
                  AND i.expires_at>now() AND i.used_count<i.max_uses
                """).param(token).query((r,i) -> {
                    var m = new HashMap<String,Object>();
                    m.put("id", r.getObject("id", UUID.class)); m.put("project_id", r.getObject("project_id", UUID.class));
                    m.put("project_name", r.getString("project_name")); m.put("project_type", r.getString("project_type"));
                    m.put("capabilities", r.getString("capabilities")); m.put("expires_at", r.getObject("expires_at", java.time.OffsetDateTime.class));
                    m.put("max_uses", r.getInt("max_uses")); m.put("used_count", r.getInt("used_count"));
                    m.put("remaining", r.getInt("max_uses") - r.getInt("used_count")); m.put("created_by", r.getObject("created_by", UUID.class));
                    m.put("project_status", r.getString("project_status")); m.put("inviter_ok", r.getBoolean("inviter_ok")); return m;
                }).optional().orElseThrow(() -> new ProjectError(404,"INVITE_INVALID","邀请不存在、已过期或已用完。"));
        if (!row.get("inviter_ok").equals(true) || !Set.of("IN_PROGRESS","DRAFT","PAUSED").contains(row.get("project_status")))
            throw new ProjectError(409,"INVITE_INVALID","邀请已失效：项目状态或邀请人权限发生变化。");
        return row;
    }

    private Map<String,Object> lockValidInvite(String token) {
        // 先验证可读条件，再锁行并重新验证 used_count，防并发超用；本轮负载仅内部使用。
        validInvite(token, false);
        var row = db.sql("""
                SELECT i.*, p.name AS project_name, p.project_type, p.status AS project_status
                FROM invites i JOIN projects p ON p.id=i.project_id
                WHERE i.token_hash=sha256(convert_to(?, 'UTF8')) AND i.revoked_at IS NULL
                FOR UPDATE OF i
                """).param(token).query((r,i) -> {
                    var m = new HashMap<String,Object>();
                    m.put("id", r.getObject("id", UUID.class)); m.put("project_id", r.getObject("project_id", UUID.class));
                    m.put("capabilities", r.getString("capabilities")); m.put("expires_at", r.getObject("expires_at", java.time.OffsetDateTime.class));
                    m.put("max_uses", r.getInt("max_uses")); m.put("used_count", r.getInt("used_count"));
                    m.put("created_by", r.getObject("created_by", UUID.class)); m.put("project_status", r.getString("project_status"));
                    return m;
                }).optional().orElseThrow(() -> new ProjectError(404,"INVITE_INVALID","邀请不存在、已过期或已用完。"));
        if (((java.time.OffsetDateTime)row.get("expires_at")).isBefore(java.time.OffsetDateTime.now())
                || ((Integer)row.get("used_count")) >= ((Integer)row.get("max_uses"))
                || !Set.of("IN_PROGRESS","DRAFT","PAUSED").contains(row.get("project_status")))
            throw new ProjectError(409,"INVITE_INVALID","邀请已过期、已用完或项目状态不允许加入。");
        boolean inviterOk = db.sql("SELECT EXISTS(SELECT FROM project_members pm JOIN users pu ON pu.id=pm.user_id WHERE pm.project_id=? AND pm.user_id=? AND pm.active AND pm.can_manage AND pu.enabled)")
                .param(row.get("project_id")).param(row.get("created_by")).query(Boolean.class).single();
        if (!inviterOk) throw new ProjectError(409,"INVITE_INVALID","邀请已失效：邀请人权限已发生变化。");
        return row;
    }

    private void addMember(Map<String,Object> inv, UUID userId) {
        List<String> caps;
        try { caps = AdminSupport.stringList(json.readTree(inv.get("capabilities").toString())); }
        catch (Exception e) { throw new ProjectError(409,"INVITE_INVALID","邀请角色配置无效。"); }
        for (String c : caps) if (!ProjectRoles.NAMES.contains(c)) throw new ProjectError(409,"INVITE_INVALID","邀请角色配置无效。");
        String capSql = caps.isEmpty() ? "false" : String.join(" OR ", caps.stream().map(c -> "can_" + c.toLowerCase().replace("publish_examples","publish_examples") + "=true").toList());
        // 将角色名映射为既有列，不引入第二套角色表。
        db.sql("""
                INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples)
                VALUES (?,?,true,?,?,?,?,?,?)
                ON CONFLICT (project_id,user_id) DO UPDATE SET active=true,
                  can_manage=project_members.can_manage OR EXCLUDED.can_manage,
                  can_annotate=project_members.can_annotate OR EXCLUDED.can_annotate,
                  can_review=project_members.can_review OR EXCLUDED.can_review,
                  can_export=project_members.can_export OR EXCLUDED.can_export,
                  can_teach=project_members.can_teach OR EXCLUDED.can_teach,
                  can_publish_examples=project_members.can_publish_examples OR EXCLUDED.can_publish_examples
                """).param(inv.get("project_id")).param(userId).param(caps.contains("MANAGE_WORK")).param(caps.contains("ANNOTATE"))
                .param(caps.contains("LEAD_REVIEW")).param(caps.contains("EXPORT")).param(caps.contains("TEACH")).param(caps.contains("PUBLISH_EXAMPLES")).update();
    }

    private void finishInvite(Map<String,Object> inv, UUID userId, String login, String action) {
        db.sql("UPDATE invites SET used_count=used_count+1 WHERE id=?").param(inv.get("id")).update();
        support.notify(userId, "PROJECT_JOINED", "已加入研究项目", "你已加入「" + inv.get("project_name") + "」。", "/", action + ":" + inv.get("id") + ":" + userId);
        support.audit(new Accounts.Identity(userId, login, 0), action, "invite", inv.get("id"), (UUID)inv.get("project_id"), "SUCCESS", null,
                Map.of("user_id", userId, "used_count", ((Integer)inv.get("used_count")) + 1));
    }
}
