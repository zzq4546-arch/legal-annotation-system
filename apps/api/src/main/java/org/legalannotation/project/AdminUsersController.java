package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.*;
import org.legalannotation.auth.Accounts;
import org.legalannotation.auth.ProjectRoles;
import org.springframework.http.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/admin")
class AdminUsersController {
    private final JdbcClient db;
    private final AdminSupport support;
    private final ObjectMapper json;
    AdminUsersController(JdbcClient db, AdminSupport support, ObjectMapper json) { this.db=db; this.support=support; this.json=json; }

    @GetMapping("/users")
    Map<String,Object> users(@RequestParam(required=false) String q, @RequestParam(required=false) String role,
                             @RequestParam(required=false) String status, @RequestParam(defaultValue="0") int offset,
                             @RequestParam(defaultValue="50") int limit) {
        support.staff();
        limit = Math.max(1, Math.min(limit, 100)); offset = Math.max(0, offset);
        String query = q == null ? "" : q.strip().toLowerCase();
        String roleFilter = role == null ? "" : role.strip();
        String statusFilter = status == null ? "" : status.strip();
        String where = "WHERE (?='' OR lower(u.login) LIKE '%'||?||'%' OR lower(u.display_name) LIKE '%'||?||'%' OR lower(coalesce(u.email,'')) LIKE '%'||?||'%' OR lower(u.college) LIKE '%'||?||'%') "
                + "AND (?='' OR u.system_role=?) AND (?='' OR (CASE WHEN NOT u.enabled THEN 'DISABLED' WHEN u.password_hash='!' THEN 'PENDING' ELSE 'ACTIVE' END)=?)";
        Object[] args = {query,query,query,query,query,roleFilter,roleFilter,statusFilter,statusFilter};
        String base = "FROM users u " + where;
        long total = db.sql("SELECT count(*) " + base).params(args).query(Long.class).single();
        var items = db.sql("SELECT u.id,u.login,u.display_name,u.email,u.school,u.college,u.team,u.system_role,u.can_create_projects,u.enabled,u.created_at,u.last_login_at,"
                + "CASE WHEN NOT u.enabled THEN 'DISABLED' WHEN u.password_hash='!' THEN 'PENDING' ELSE 'ACTIVE' END AS account_status,"
                + "(SELECT count(*) FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=u.id AND m.active AND p.status<>'DELETED') AS project_count "
                + base + " ORDER BY u.created_at DESC,u.login LIMIT ? OFFSET ?").params(args).param(limit).param(offset)
                .query((r,i) -> mapUser(r)).list();
        return Map.of("items", items, "total", total, "offset", offset, "limit", limit);
    }

    @GetMapping("/users/{id}")
    Map<String,Object> detail(@PathVariable UUID id) {
        support.staff();
        var user = db.sql("SELECT u.*, CASE WHEN NOT u.enabled THEN 'DISABLED' WHEN u.password_hash='!' THEN 'PENDING' ELSE 'ACTIVE' END AS account_status,"
                + "(SELECT count(*) FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=u.id AND m.active AND p.status<>'DELETED') AS project_count "
                + "FROM users u WHERE u.id=?").param(id).query((r,i) -> mapUser(r)).optional().orElseThrow(ProjectError::missing);
        var projects = db.sql("""
                SELECT p.id,p.name,p.code,p.status,p.project_type,m.can_manage,m.can_annotate,m.can_review,m.can_export,m.can_teach,m.can_publish_examples
                FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=? AND m.active AND p.status<>'DELETED'
                ORDER BY p.name,p.id
                """).param(id).query((r,i) -> Map.of("project_id",r.getObject(1,UUID.class),"name",r.getString(2),"code",r.getString(3),
                        "status",r.getString(4),"project_type",r.getString(5),"capabilities", ProjectRoles.read(r))).list();
        var events = db.sql("SELECT action,result,reason,occurred_at FROM management_audit_events WHERE (object_type='user' AND object_id=?) OR (details->>'user_id')=? ORDER BY occurred_at DESC LIMIT 20")
                .param(id.toString()).param(id.toString()).query((r,i) -> Map.of("action",r.getString(1),"result",r.getString(2),
                        "reason",r.getString(3)==null?"":r.getString(3),"occurred_at",r.getObject(4,OffsetDateTime.class))).list();
        return Map.of("user", user, "projects", projects, "events", events);
    }

    @PostMapping("/users")
    @Transactional
    Map<String,Object> create(@RequestBody JsonNode body) {
        var staff = support.staff();
        String login = login(body.get("login"));
        String name = text(body.get("display_name"),120);
        String email = AdminSupport.validEmail(optional(body.get("email")));
        String school = optional(body.get("school")), college = optional(body.get("college")), team = optional(body.get("team"));
        String role = optional(body.get("system_role")); if (role.isEmpty()) role = "USER";
        if (!Set.of("USER","ADMIN").contains(role)) throw ProjectError.invalid("只能创建普通用户或系统管理员。");
        if (!"USER".equals(role) && !staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","只有超级管理员可以创建系统管理员。");
        boolean creator = body.path("can_create_projects").asBoolean(false);
        if (support.userByLogin(login).isPresent()) throw ProjectError.conflict("该登录名已存在，请更换登录名。");
        if (!email.isEmpty() && db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single())
            throw ProjectError.conflict("该邮箱已对应已有账号。");
        UUID id = db.sql("""
                INSERT INTO users(login,password_hash,display_name,email,school,college,team,enabled,system_role,can_create_projects)
                VALUES (?, '!', ?, ?, ?, ?, ?, true, ?, ?) RETURNING id
                """).param(login).param(name).param(email.isEmpty()?null:email).param(school).param(college).param(team).param(role).param(creator)
                .query(UUID.class).single();
        String token = support.activationCode(id, 24);
        support.auditReady(staff, "USER_CREATED", "user", id, null, "SUCCESS", optional(body.get("reason")), Map.of("login",login,"system_role",role,"can_create_projects",creator));
        return Map.of("id",id,"login",login,"activation_code",token,"activation_path","/#/activate?login="+login+"&code="+token);
    }

    @PutMapping("/users/{id}")
    @Transactional
    void update(@PathVariable UUID id, @RequestBody JsonNode body) {
        var staff=support.staff(); var before=support.userById(id);
        String name=text(body.get("display_name"),120), email=AdminSupport.validEmail(optional(body.get("email")));
        String school=optional(body.get("school")), college=optional(body.get("college")), team=optional(body.get("team"));
        if (!email.isEmpty() && db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=? AND id<>?)").param(email).param(id).query(Boolean.class).single())
            throw ProjectError.conflict("该邮箱已对应其他账号。");
        db.sql("UPDATE users SET display_name=?,email=?,school=?,college=?,team=? WHERE id=?")
                .param(name).param(email.isEmpty()?null:email).param(school).param(college).param(team).param(id).update();
        support.auditReady(staff,"USER_PROFILE_CHANGED","user",id,null,"SUCCESS",optional(body.get("reason")),Map.of("before",before.display_name(),"after",name));
    }

    @PostMapping("/users/{id}/disable")
    @Transactional
    void disable(@PathVariable UUID id, @RequestBody(required=false) JsonNode body) {
        var staff=support.staff(); var target=support.userById(id);
        if (target.id().equals(staff.id())) throw ProjectError.conflict("不能停用当前登录账号。");
        if ("SUPER_ADMIN".equals(target.system_role()) && !staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","系统管理员不能停用超级管理员。");
        if (support.lastSuperAdmin(id)) throw ProjectError.conflict("不能停用最后一位可用的超级管理员。");
        String blocked=support.blockedBySoleProjectManager(id);
        if (blocked!=null) throw ProjectError.conflict("该用户仍是项目「"+blocked+"」的唯一负责人，请先在项目中移交负责人。");
        // 递增 auth_version：即使以后重新启用，停用前的旧会话也不能复活。
        db.sql("UPDATE users SET enabled=false,auth_version=auth_version+1 WHERE id=?").param(id).update();
        support.auditReady(staff,"USER_DISABLED","user",id,null,"SUCCESS",reason(body),Map.of("login",target.login()));
    }

    @PostMapping("/users/{id}/enable")
    @Transactional
    Map<String,Object> enable(@PathVariable UUID id, @RequestBody(required=false) JsonNode body) {
        var staff=support.staff(); var target=support.userById(id);
        if ("SUPER_ADMIN".equals(target.system_role()) && !staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","只有超级管理员可以恢复超级管理员。");
        db.sql("UPDATE users SET enabled=true,password_hash='!',auth_version=auth_version+1 WHERE id=?").param(id).update();
        String token=support.activationCode(id,24);
        support.auditReady(staff,"USER_ENABLED","user",id,null,"SUCCESS",reason(body),Map.of("login",target.login()));
        return Map.of("id",id,"activation_code",token,"activation_path","/#/activate?login="+target.login()+"&code="+token);
    }

    @PostMapping("/users/{id}/reset-password")
    @Transactional
    Map<String,Object> reset(@PathVariable UUID id, @RequestBody(required=false) JsonNode body) {
        var staff=support.staff(); var target=support.userById(id);
        if ("SUPER_ADMIN".equals(target.system_role()) && !staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","只有超级管理员可以重置超级管理员密码。");
        // 重置密码必须让已有登录会话立即失效，避免旧 Cookie 在重置后仍然可用。
        db.sql("UPDATE users SET password_hash='!',auth_version=auth_version+1 WHERE id=?").param(id).update();
        String token=support.activationCode(id,24);
        support.auditReady(staff,"USER_PASSWORD_RESET","user",id,null,"SUCCESS",reason(body),Map.of("login",target.login()));
        return Map.of("id",id,"activation_code",token,"activation_path","/#/activate?login="+target.login()+"&code="+token);
    }

    @PostMapping("/users/{id}/revoke-sessions")
    @Transactional
    void revokeSessions(@PathVariable UUID id) {
        var staff=support.staff(); var target=support.userById(id);
        if ("SUPER_ADMIN".equals(target.system_role()) && !staff.superAdmin()) throw new ProjectError(403,"FORBIDDEN","权限不足。");
        db.sql("UPDATE users SET auth_version=auth_version+1 WHERE id=?").param(id).update();
        support.auditReady(staff,"USER_SESSIONS_REVOKED","user",id,null,"SUCCESS",null,Map.of("login",target.login()));
    }

    @PutMapping("/users/{id}/role")
    @Transactional
    void role(@PathVariable UUID id, @RequestBody JsonNode body) {
        var staff=support.requireSuper(); var target=support.userById(id);
        String role=text(body.get("system_role"),20);
        if (!Set.of("USER","ADMIN","SUPER_ADMIN").contains(role)) throw ProjectError.invalid("系统身份无效。");
        if (target.id().equals(staff.id()) && !"SUPER_ADMIN".equals(role)) throw ProjectError.conflict("不能降低自己的超级管理员身份。");
        if ("SUPER_ADMIN".equals(target.system_role()) && !"SUPER_ADMIN".equals(role) && support.lastSuperAdmin(id))
            throw ProjectError.conflict("必须保留至少一位可用的超级管理员。");
        db.sql("UPDATE users SET system_role=? WHERE id=?").param(role).param(id).update();
        support.auditReady(staff,"USER_ROLE_CHANGED","user",id,null,"SUCCESS",reason(body),Map.of("before",target.system_role(),"after",role,"login",target.login()));
        support.notify(id,"ROLE_CHANGED","系统身份已变更","你的系统身份已更新为 "+role+"。","/", "role:"+UUID.randomUUID());
    }

    @PutMapping("/users/{id}/project-creator")
    @Transactional
    void projectCreator(@PathVariable UUID id, @RequestBody JsonNode body) {
        var staff=support.staff(); var target=support.userById(id);
        if (!body.has("allowed") || !body.get("allowed").isBoolean()) throw ProjectError.malformed();
        boolean allowed=body.get("allowed").asBoolean();
        String why=text(body.get("reason"),500);
        db.sql("UPDATE users SET can_create_projects=? WHERE id=?").param(allowed).param(id).update();
        support.auditReady(staff, allowed?"PROJECT_CREATOR_GRANTED":"PROJECT_CREATOR_REVOKED","user",id,null,"SUCCESS",why,Map.of("login",target.login()));
        support.notify(id,"PROJECT_CREATOR_CHANGED", allowed?"项目创建权限已授予":"项目创建权限已收回", why, "/", "creator:"+UUID.randomUUID());
    }

    @GetMapping("/registrations")
    Map<String,Object> registrations(@RequestParam(required=false) String status,@RequestParam(defaultValue="0") int offset,@RequestParam(defaultValue="50") int limit) {
        support.staff(); limit=Math.max(1,Math.min(limit,100)); offset=Math.max(0,offset); String st=status==null?"":status.strip();
        long total=db.sql("SELECT count(*) FROM registration_requests WHERE (?='' OR status=?)").param(st).param(st).query(Long.class).single();
        var items=db.sql("""
                SELECT r.id,r.login,r.display_name,r.email,r.school,r.college,r.team,r.purpose,r.status,r.reason,r.created_at,r.reviewed_at,u.login AS reviewer
                FROM registration_requests r LEFT JOIN users u ON u.id=r.reviewed_by
                WHERE (?='' OR r.status=?) ORDER BY r.created_at DESC,r.id LIMIT ? OFFSET ?
                """).param(st).param(st).param(limit).param(offset).query((row,i) -> {
                    var m=new LinkedHashMap<String,Object>(); m.put("id",row.getObject("id",UUID.class)); m.put("login",row.getString("login")); m.put("display_name",row.getString("display_name"));
                    m.put("email",row.getString("email")); m.put("school",row.getString("school")); m.put("college",row.getString("college")); m.put("team",row.getString("team"));
                    m.put("purpose",row.getString("purpose")); m.put("status",row.getString("status")); m.put("reason",row.getString("reason"));
                    m.put("created_at",row.getObject("created_at",OffsetDateTime.class)); m.put("reviewed_at",row.getObject("reviewed_at",OffsetDateTime.class)); m.put("reviewer",row.getString("reviewer")); return m;
                }).list();
        return Map.of("items",items,"total",total);
    }

    record ReviewBody(String reason) {}
    @PostMapping("/registrations/{id}/approve")
    @Transactional
    Map<String,Object> approve(@PathVariable UUID id, @RequestBody(required=false) JsonNode body) {
        var staff=support.staff();
        var row=db.sql("SELECT * FROM registration_requests WHERE id=? FOR UPDATE").param(id).query((r,i) -> {
            var m=new HashMap<String,Object>(); m.put("login",r.getString("login")); m.put("display_name",r.getString("display_name")); m.put("email",r.getString("email"));
            m.put("school",r.getString("school")); m.put("college",r.getString("college")); m.put("team",r.getString("team")); m.put("status",r.getString("status")); return m;
        }).optional().orElseThrow(ProjectError::missing);
        if (!"PENDING".equals(row.get("status"))) throw ProjectError.conflict("该申请已处理，请刷新列表。");
        String login=(String)row.get("login"); String email=(String)row.get("email");
        if (support.userByLogin(login).isPresent()) throw ProjectError.conflict("该登录名已有账号。");
        if (db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single()) throw ProjectError.conflict("该邮箱已有账号。");
        UUID uid=db.sql("INSERT INTO users(login,password_hash,display_name,email,school,college,team,enabled) VALUES (?, '!', ?, ?, ?, ?, ?, true) RETURNING id")
                .param(login).param(row.get("display_name")).param(email).param(row.get("school")).param(row.get("college")).param(row.get("team")).query(UUID.class).single();
        db.sql("UPDATE registration_requests SET status='APPROVED',reviewed_by=?,reviewed_at=clock_timestamp(),reason=? WHERE id=?").param(staff.id()).param(optional(body==null?null:body.get("reason"))).param(id).update();
        String token=support.activationCode(uid,24);
        support.notify(uid,"REGISTRATION_APPROVED","注册申请已通过","请使用一次性激活链接设置密码后登录。","/", "registration:"+id);
        support.auditReady(staff,"REGISTRATION_APPROVED","registration",id,null,"SUCCESS",reason(body),Map.of("user_id",uid.toString(),"login",login));
        return Map.of("user_id",uid,"login",login,"activation_code",token,"activation_path","/#/activate?login="+login+"&code="+token);
    }

    @PostMapping("/registrations/{id}/reject")
    @Transactional
    void reject(@PathVariable UUID id, @RequestBody JsonNode body) {
        var staff=support.staff(); String why=text(body.get("reason"),500);
        int n=db.sql("UPDATE registration_requests SET status='REJECTED',reviewed_by=?,reviewed_at=clock_timestamp(),reason=? WHERE id=? AND status='PENDING'").param(staff.id()).param(why).param(id).update();
        if (n!=1) throw ProjectError.conflict("该申请已处理或不存在。");
        support.auditReady(staff,"REGISTRATION_REJECTED","registration",id,null,"SUCCESS",why,Map.of());
    }

    @GetMapping("/users/import-template")
    ResponseEntity<byte[]> template() {
        support.staff();
        // UTF-8 BOM 让 Windows 中文版 Excel 直接打开模板时正确显示中文，不出现乱码。
        byte[] csv=("\uFEFFdisplay_name,login,email,school,college,team\n张三,zhangsan03,zhangsan@example.edu.cn,南京大学,法学院,法律论证研究组\n").getBytes(StandardCharsets.UTF_8);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType("text/csv;charset=UTF-8")).header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=users-template.csv").body(csv);
    }

    @PostMapping("/users/imports/preflight")
    @Transactional
    Map<String,Object> preflight(@RequestParam MultipartFile file) throws Exception {
        var staff=support.staff();
        if (file.getSize()>2*1024*1024) throw new ProjectError(413,"UPLOAD_TOO_LARGE","批量导入文件不能超过 2 MiB。");
        String text=new String(file.getBytes(),StandardCharsets.UTF_8);
        if (text.startsWith("\uFEFF")) text=text.substring(1);
        var lines=parseCsv(text);
        if (lines.isEmpty() || !List.of("display_name","login","email","school","college","team").equals(lines.getFirst().stream().map(String::strip).toList()))
            throw ProjectError.invalid("表头必须为 display_name,login,email,school,college,team。请使用下载的模板。");
        if (lines.size()>501) throw ProjectError.invalid("一次最多导入 500 行。");
        Set<String> seenLogin=new HashSet<>(), seenEmail=new HashSet<>();
        List<Map<String,Object>> rows=new ArrayList<>();
        for (int i=1;i<lines.size();i++) {
            var cells=lines.get(i); while(cells.size()<6) cells.add(""); var errs=new ArrayList<String>();
            String name=cells.get(0).strip(), login=cells.get(1).strip().toLowerCase(), email=cells.get(2).strip().toLowerCase(), school=cells.get(3).strip(), college=cells.get(4).strip(), team=cells.get(5).strip();
            if (name.isEmpty()||name.length()>120) errs.add("姓名必填且不超过120字");
            if (!login.matches("[a-z][a-z0-9_.-]{2,63}")) errs.add("登录名格式无效");
            try { email=AdminSupport.validEmail(email); } catch (ProjectError e) { errs.add(e.getMessage()); }
            if (email.isEmpty()) errs.add("邮箱必填");
            if (school.length()>200||college.length()>200||team.length()>200) errs.add("单位/学院/课题组过长");
            if (!login.isEmpty() && !seenLogin.add(login)) errs.add("文件内登录名重复");
            if (!email.isEmpty() && !seenEmail.add(email)) errs.add("文件内邮箱重复");
            if (!login.isEmpty() && support.userByLogin(login).isPresent()) errs.add("账号已存在");
            if (!email.isEmpty() && db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single()) errs.add("邮箱已对应已有账号");
            var row=new LinkedHashMap<String,Object>(); row.put("line",i+1); row.put("display_name",name); row.put("login",login); row.put("email",email); row.put("school",school); row.put("college",college); row.put("team",team); row.put("errors",errs);
            rows.add(row);
        }
        UUID id=db.sql("INSERT INTO user_import_plans(created_by,rows) VALUES (?,?::jsonb) RETURNING id").param(staff.id()).param(json.writeValueAsString(rows)).query(UUID.class).single();
        support.auditReady(staff,"USER_IMPORT_PREFLIGHTED","user_import",id,null,"SUCCESS",null,Map.of("rows",rows.size(),"ready",rows.stream().filter(r->((List<?>)r.get("errors")).isEmpty()).count()));
        return Map.of("id",id,"rows",rows,"ready",rows.stream().filter(r->((List<?>)r.get("errors")).isEmpty()).count(),"errors",rows.stream().filter(r->!((List<?>)r.get("errors")).isEmpty()).count());
    }

    @PostMapping("/users/imports/{id}/commit")
    @Transactional
    Map<String,Object> commitImport(@PathVariable UUID id) throws Exception {
        var staff=support.staff();
        var plan=db.sql("SELECT rows,created_by,committed_at FROM user_import_plans WHERE id=? FOR UPDATE").param(id).query((r,i) -> new Object[]{r.getString(1),r.getObject(2,UUID.class),r.getObject(3,OffsetDateTime.class)}).optional().orElseThrow(ProjectError::missing);
        if (plan[2]!=null) throw ProjectError.conflict("此导入已处理，请勿重复提交。");
        if (!staff.id().equals(plan[1])) throw new ProjectError(403,"FORBIDDEN","只能提交本人创建的导入计划。");
        JsonNode rows=json.readTree((String)plan[0]); var created=new ArrayList<Map<String,Object>>(); var skipped=new ArrayList<Map<String,Object>>();
        for (var row:rows) {
            var errsNode=row.path("errors");
            if (errsNode.size()>0) { var errs=new ArrayList<String>(); errsNode.forEach(n -> errs.add(n.asString())); skipped.add(Map.of("line",row.get("line").asInt(),"login",row.path("login").asString(""),"errors",errs)); continue; }
            String login=row.path("login").asString(); String email=row.path("email").asString();
            if (support.userByLogin(login).isPresent() || db.sql("SELECT EXISTS(SELECT FROM users WHERE lower(email)=?)").param(email).query(Boolean.class).single()) {
                skipped.add(Map.of("line",row.get("line").asInt(),"login",login,"errors",List.of("提交时账号或邮箱已存在"))); continue;
            }
            UUID uid=db.sql("INSERT INTO users(login,password_hash,display_name,email,school,college,team,enabled) VALUES (?, '!', ?, ?, ?, ?, ?, true) RETURNING id")
                    .param(login).param(row.path("display_name").asString()).param(email).param(row.path("school").asString("")).param(row.path("college").asString("")).param(row.path("team").asString("")).query(UUID.class).single();
            String token=support.activationCode(uid,24);
            created.add(Map.of("user_id",uid,"login",login,"activation_code",token,"activation_path","/#/activate?login="+login+"&code="+token));
        }
        db.sql("UPDATE user_import_plans SET committed_at=now(),result=?::jsonb WHERE id=?").param(json.writeValueAsString(Map.of("created",created.stream().map(x->Map.of("user_id",x.get("user_id"),"login",x.get("login"))).toList(),"skipped",skipped))).param(id).update();
        support.auditReady(staff,"USER_IMPORT_COMMITTED","user_import",id,null,"SUCCESS",null,Map.of("created",created.size(),"skipped",skipped.size()));
        return Map.of("created",created,"skipped",skipped);
    }

    @GetMapping("/project-creator-requests")
    Map<String,Object> creatorRequests(@RequestParam(required=false) String status) {
        support.staff(); String st=status==null?"":status.strip();
        var items=db.sql("""
                SELECT r.id,r.user_id,u.login,u.display_name,u.college,r.reason,r.status,r.decision_reason,r.created_at,r.reviewed_at,rv.login AS reviewer
                FROM project_creator_requests r JOIN users u ON u.id=r.user_id LEFT JOIN users rv ON rv.id=r.reviewed_by
                WHERE (?='' OR r.status=?) ORDER BY r.created_at DESC LIMIT 100
                """).param(st).param(st).query((row,i) -> {
                    var m=new LinkedHashMap<String,Object>(); m.put("id",row.getObject("id",UUID.class)); m.put("user_id",row.getObject("user_id",UUID.class)); m.put("login",row.getString("login"));
                    m.put("display_name",row.getString("display_name")); m.put("college",row.getString("college")); m.put("reason",row.getString("reason")); m.put("status",row.getString("status"));
                    m.put("decision_reason",row.getString("decision_reason")); m.put("created_at",row.getObject("created_at",OffsetDateTime.class)); m.put("reviewed_at",row.getObject("reviewed_at",OffsetDateTime.class)); m.put("reviewer",row.getString("reviewer")); return m;
                }).list();
        return Map.of("items",items);
    }
    @PostMapping("/project-creator-requests/{id}/approve")
    @Transactional
    void approveCreator(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var staff=support.staff();
        var row=db.sql("SELECT user_id,status FROM project_creator_requests WHERE id=? FOR UPDATE").param(id).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getString(2)}).optional().orElseThrow(ProjectError::missing);
        if(!"PENDING".equals(row[1])) throw ProjectError.conflict("此申请已处理。");
        db.sql("UPDATE users SET can_create_projects=true WHERE id=?").param(row[0]).update();
        db.sql("UPDATE project_creator_requests SET status='APPROVED',reviewed_by=?,reviewed_at=now(),decision_reason=? WHERE id=?").param(staff.id()).param(reason(body)).param(id).update();
        support.notify((UUID)row[0],"PROJECT_CREATOR_GRANTED","项目创建权限已批准","你现在可以在个人工作空间创建研究项目。","/", "creator-approved:"+id);
        support.auditReady(staff,"PROJECT_CREATOR_REQUEST_APPROVED","project_creator_request",id,null,"SUCCESS",reason(body),Map.of("user_id",row[0].toString()));
    }
    @PostMapping("/project-creator-requests/{id}/reject")
    @Transactional
    void rejectCreator(@PathVariable UUID id,@RequestBody JsonNode body) {
        var staff=support.staff(); String why=text(body.get("reason"),500);
        var row=db.sql("SELECT user_id,status FROM project_creator_requests WHERE id=? FOR UPDATE").param(id).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getString(2)}).optional().orElseThrow(ProjectError::missing);
        if(!"PENDING".equals(row[1])) throw ProjectError.conflict("此申请已处理。");
        db.sql("UPDATE project_creator_requests SET status='REJECTED',reviewed_by=?,reviewed_at=now(),decision_reason=? WHERE id=?").param(staff.id()).param(why).param(id).update();
        support.notify((UUID)row[0],"PROJECT_CREATOR_REJECTED","项目创建权限申请未通过",why,"/", "creator-rejected:"+id);
        support.auditReady(staff,"PROJECT_CREATOR_REQUEST_REJECTED","project_creator_request",id,null,"SUCCESS",why,Map.of("user_id",row[0].toString()));
    }

    // 公共与后台复用的轻量 CSV 解析：支持 UTF-8、引号、转义引号与 CRLF；不执行公式或外部引用。
    static List<List<String>> parseCsv(String text) {
        List<List<String>> rows=new ArrayList<>(); List<String> row=new ArrayList<>(); StringBuilder cell=new StringBuilder(); boolean quoted=false;
        for (int i=0;i<text.length();i++) {
            char c=text.charAt(i);
            if (quoted) {
                if (c=='"') { if (i+1<text.length() && text.charAt(i+1)=='"') { cell.append('"'); i++; } else quoted=false; }
                else cell.append(c);
            } else if (c=='"') quoted=true;
            else if (c==',') { row.add(cell.toString()); cell.setLength(0); }
            else if (c=='\n'||c=='\r') { if (c=='\r' && i+1<text.length() && text.charAt(i+1)=='\n') i++; row.add(cell.toString()); cell.setLength(0); if (!row.stream().allMatch(String::isBlank)) rows.add(row); row=new ArrayList<>(); }
            else cell.append(c);
        }
        if (quoted) throw ProjectError.malformed();
        if (cell.length()>0 || !row.isEmpty()) { row.add(cell.toString()); if (!row.stream().allMatch(String::isBlank)) rows.add(row); }
        return rows;
    }

    private String login(JsonNode n) {
        if (n==null||!n.isString()) throw ProjectError.malformed(); String v=n.asString().strip().toLowerCase();
        if (!v.matches("[a-z][a-z0-9_.-]{2,63}")) throw ProjectError.invalid("登录名需为 3–64 位小写字母、数字、点、下划线或连字符，且以字母开头。"); return v;
    }
    private String text(JsonNode n,int max) { if (n==null||!n.isString()||n.asString().isBlank()||n.asString().strip().length()>max) throw ProjectError.malformed(); return n.asString().strip(); }
    private String optional(JsonNode n) { if (n==null||n.isNull()||n.isMissingNode()) return ""; if (!n.isString()) throw ProjectError.malformed(); String v=n.asString().strip(); if (v.length()>500) throw ProjectError.invalid("内容过长。"); return v; }
    private String reason(JsonNode body) { return body==null?null:optional(body.get("reason")); }
    private Map<String,Object> mapUser(java.sql.ResultSet r) throws java.sql.SQLException {
        var m=new LinkedHashMap<String,Object>(); m.put("id",r.getObject("id",UUID.class)); m.put("login",r.getString("login")); m.put("display_name",r.getString("display_name"));
        m.put("email",r.getString("email")); m.put("school",r.getString("school")); m.put("college",r.getString("college")); m.put("team",r.getString("team"));
        m.put("system_role",r.getString("system_role")); m.put("can_create_projects",r.getBoolean("can_create_projects")); m.put("enabled",r.getBoolean("enabled"));
        m.put("account_status",r.getString("account_status")); m.put("project_count",r.getInt("project_count")); m.put("last_login_at",r.getObject("last_login_at",OffsetDateTime.class)); m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); return m;
    }
}
