package org.legalannotation.project;

import java.io.File;
import java.lang.management.ManagementFactory;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.legalannotation.auth.Accounts;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1")
class AdminSystemController {
    private final JdbcClient db; private final AdminSupport support; private final ObjectMapper json;
    private final String logDir; private final String marker;
    AdminSystemController(JdbcClient db, AdminSupport support, ObjectMapper json,
                          @Value("${LAS_LOG_DIR:../../.local/operations}") String logDir,
                          @Value("${LAS_BACKUP_MARKER:}") String marker) {
        this.db=db; this.support=support; this.json=json; this.logDir=logDir; this.marker=marker;
    }

    @GetMapping("/admin/overview")
    Map<String,Object> overview() {
        support.staff();
        var users = db.sql("""
                SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE enabled AND password_hash<>'!')::int AS active,
                  count(*) FILTER (WHERE enabled AND password_hash='!')::int AS pending,
                  count(*) FILTER (WHERE NOT enabled)::int AS disabled
                FROM users
                """).query((r,i) -> Map.of("total",r.getInt(1),"active",r.getInt(2),"pending",r.getInt(3),"disabled",r.getInt(4))).single();
        var projects = db.sql("SELECT status,count(*)::int AS count FROM projects WHERE status<>'DELETED' GROUP BY status").query((r,i) -> Map.of("status",r.getString(1),"count",r.getInt(2))).list();
        long docs=db.sql("SELECT count(*) FROM documents").query(Long.class).single();
        long finals=db.sql("SELECT count(*) FROM final_results").query(Long.class).single();
        long pendingReg=db.sql("SELECT count(*) FROM registration_requests WHERE status='PENDING'").query(Long.class).single();
        long pendingAccess=db.sql("SELECT count(*) FROM special_access_requests WHERE status='PENDING'").query(Long.class).single();
        long openTasks=db.sql("SELECT count(*) FROM work_items WHERE stage NOT IN ('FINALIZED','ARCHIVED','TRIAL_COMPLETED')").query(Long.class).single();
        var progress=db.sql("""
SELECT p.name,p.status,
                  (SELECT count(*) FROM work_items w WHERE w.project_id=p.id AND w.stage IN ('FINALIZED','ARCHIVED'))::int AS finalized,
                  (SELECT count(*) FROM work_items w WHERE w.project_id=p.id)::int AS total
                FROM projects p WHERE p.status<>'DELETED' ORDER BY p.created_at DESC LIMIT 6""").query((r,i) -> Map.of("name",r.getString(1),"status",r.getString(2),"finalized",r.getInt(3),"total",r.getInt(4))).list();
        var recent=db.sql("SELECT occurred_at,actor_login,action,object_type,result FROM management_audit_events ORDER BY occurred_at DESC LIMIT 8")
                .query((r,i) -> Map.of("occurred_at",r.getObject(1,OffsetDateTime.class),"actor",r.getString(2),"action",r.getString(3),"object_type",r.getString(4),"result",r.getString(5))).list();
        return Map.of("users",users,"projects",projects,"documents",docs,"final_results",finals,"pending_registrations",pendingReg,"pending_special_access",pendingAccess,
                "open_tasks",openTasks,"progress",progress,"recent_audit",recent,"generated_at",OffsetDateTime.now());
    }

    @GetMapping("/admin/audit")
    Map<String,Object> audit(@RequestParam(required=false) String q,@RequestParam(required=false) String action,
                             @RequestParam(defaultValue="0") int offset,@RequestParam(defaultValue="50") int limit) {
        support.staff(); limit=Math.max(1,Math.min(limit,100)); offset=Math.max(0,offset);
        String query=q==null?"":q.strip().toLowerCase(), act=action==null?"":action.strip();
        String where="WHERE (?='' OR lower(actor_login) LIKE '%'||?||'%' OR lower(action) LIKE '%'||?||'%' OR lower(coalesce(object_id,'')) LIKE '%'||?||'%' OR lower(coalesce(reason,'')) LIKE '%'||?||'%') AND (?='' OR lower(action) LIKE '%'||lower(?)||'%')";
        Object[] args={query,query,query,query,query,act,act};
        long total=db.sql("SELECT count(*) FROM management_audit_events "+where).params(args).query(Long.class).single();
        var items=db.sql("SELECT id,occurred_at,actor_id,actor_login,action,object_type,object_id,project_id,result,reason,details,request_id FROM management_audit_events "+where+" ORDER BY occurred_at DESC,id LIMIT ? OFFSET ?")
                .params(args).param(limit).param(offset).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>(); m.put("id",r.getObject("id",UUID.class)); m.put("occurred_at",r.getObject("occurred_at",OffsetDateTime.class)); m.put("actor_login",r.getString("actor_login"));
                    m.put("action",r.getString("action")); m.put("object_type",r.getString("object_type")); m.put("object_id",r.getString("object_id")); m.put("project_id",r.getObject("project_id",UUID.class));
                    m.put("result",r.getString("result")); m.put("reason",r.getString("reason")); m.put("details",json.readTree(r.getString("details"))); m.put("request_id",r.getObject("request_id",UUID.class)); return m;
                }).list();
        return Map.of("items",items,"total",total);
    }

    @GetMapping("/admin/settings")
    AdminSupport.Settings settings() { support.staff(); return support.settings(); }

    @PutMapping("/admin/settings")
    @Transactional
    AdminSupport.Settings updateSettings(@RequestBody JsonNode body) {
        var staff=support.requireSuper();
        var current=support.settings();
        String name=textOr(body.get("system_name"),current.system_name(),120), institution=textOr(body.get("institution"),current.institution(),120);
        String notice=optional(body.get("login_notice"),500); if(body.get("login_notice")==null) notice=current.login_notice();
        boolean registration=body.has("registration_enabled")?body.get("registration_enabled").asBoolean():current.registration_enabled();
        boolean invites=body.has("invitation_enabled")?body.get("invitation_enabled").asBoolean():current.invitation_enabled();
        int hours=body.has("default_invite_hours")?body.get("default_invite_hours").asInt():current.default_invite_hours();
        if (hours<1||hours>720) throw ProjectError.invalid("默认邀请有效期须在 1–720 小时之间。");
        boolean maintenance=body.has("maintenance")?body.get("maintenance").asBoolean():current.maintenance();
        db.sql("UPDATE system_settings SET system_name=?,institution=?,login_notice=?,registration_enabled=?,invitation_enabled=?,default_invite_hours=?,maintenance=?,updated_by=?,updated_at=clock_timestamp() WHERE id=1")
                .param(name).param(institution).param(notice).param(registration).param(invites).param(hours).param(maintenance).param(staff.id()).update();
        support.auditReady(staff,"SETTINGS_CHANGED","settings","1",null,"SUCCESS",null,Map.of("registration_enabled",registration,"invitation_enabled",invites,"maintenance",maintenance));
        return support.settings();
    }

    @PostMapping("/admin/special-access")
    @Transactional
    Map<String,Object> requestAccess(@RequestBody JsonNode body) {
        var staff=support.staff(); UUID project=Inputs.id(body.get("project_id")); String reason=text(body.get("reason"),1000);
        List<String> scopes=AdminSupport.stringList(body.get("scopes")); if(scopes.isEmpty()) throw ProjectError.invalid("请选择需要查看的资源范围。");
        for(String sc:scopes) if(!Set.of("TEXT","FINAL_RESULTS").contains(sc)) throw ProjectError.invalid("特殊访问仅支持原文（TEXT）与已定稿成果（FINAL_RESULTS），不能读取草稿、提交或盲标意见。");
        int hours=body.has("hours")?body.get("hours").asInt():2; if(hours<1||hours>24) throw ProjectError.invalid("特殊访问期限必须在 1–24 小时内，到期自动失效。");
        var p=db.sql("SELECT name,owner_id,status FROM projects WHERE id=? AND status<>'DELETED'").param(project).query((r,i) -> new Object[]{r.getString(1),r.getObject(2,UUID.class),r.getString(3)}).optional().orElseThrow(ProjectError::missing);
        UUID owner=(UUID)p[1];
        // 默认最小授权（M6-09B 纠偏）：只由独立项目负责人审批。缺少合格审批人时拒绝申请，
        // 不再转交其他超级管理员代替审批，也不允许管理员之间相互授权读取研究内容。
        if (owner==null) throw new ProjectError(409,"NO_ELIGIBLE_APPROVER","项目没有可用的负责人，缺少独立审批人，当前不能发起特殊访问申请。");
        if (owner.equals(staff.id())) throw new ProjectError(409,"SELF_APPROVAL_FORBIDDEN","项目负责人同时为申请人，不能自行审批；请联系其他有权审批的独立项目负责人。");
        boolean ownerAvailable=db.sql("""
                SELECT EXISTS(SELECT FROM users u JOIN project_members m ON m.user_id=u.id
                  WHERE u.id=? AND u.enabled AND u.password_hash<>'!' AND m.project_id=? AND m.active AND m.can_manage)
                """).param(owner).param(project).query(Boolean.class).single();
        if (!ownerAvailable) throw new ProjectError(409,"NO_ELIGIBLE_APPROVER","项目负责人当前不满足独立审批条件，缺少合格审批人，当前不能发起特殊访问申请。");
        UUID id=db.sql("INSERT INTO special_access_requests(project_id,requester_id,approver_id,scopes,reason,hours) VALUES (?,?,?,?::jsonb,?,?) RETURNING id")
                .param(project).param(staff.id()).param(owner).param(json.writeValueAsString(scopes)).param(reason).param(hours).query(UUID.class).single();
        support.notify(owner,"ACCESS_REQUESTED","收到特殊访问审批申请","管理员申请查看项目「"+p[0]+"」的限定只读资源，请独立审核。","/", "access-req:"+id);
        support.auditReady(staff,"SPECIAL_ACCESS_REQUESTED","special_access",id,project,"SUCCESS",reason,Map.of("scopes",scopes,"hours",hours,"approver_role","PROJECT_OWNER"));
        return Map.of("id",id,"status","PENDING","approver_id",owner);
    }

    @GetMapping("/admin/special-access")
    Map<String,Object> accessList() {
        support.staff();
        var items=db.sql("""
SELECT a.id,a.project_id,p.name AS project_name,a.scopes,a.reason,a.status,a.block_reason,a.created_at,a.starts_at,a.expires_at,a.decided_at,a.revoked_at,
                  r.login AS requester,u.login AS approver
                FROM special_access_requests a JOIN projects p ON p.id=a.project_id JOIN users r ON r.id=a.requester_id LEFT JOIN users u ON u.id=a.approver_id
                ORDER BY a.created_at DESC LIMIT 100""").query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>(); m.put("id",r.getObject("id",UUID.class)); m.put("project_id",r.getObject("project_id",UUID.class)); m.put("project_name",r.getString("project_name"));
                    m.put("scopes",json.readTree(r.getString("scopes"))); m.put("reason",r.getString("reason")); m.put("status",r.getString("status")); m.put("block_reason",r.getString("block_reason"));
                    m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); m.put("starts_at",r.getObject("starts_at",OffsetDateTime.class)); m.put("expires_at",r.getObject("expires_at",OffsetDateTime.class));
                    m.put("decided_at",r.getObject("decided_at",OffsetDateTime.class)); m.put("revoked_at",r.getObject("revoked_at",OffsetDateTime.class)); m.put("requester",r.getString("requester")); m.put("approver",r.getString("approver")); return m;
                }).list();
        return Map.of("items",items);
    }

    @GetMapping("/access-approvals")
    Map<String,Object> approvals() {
        var me=support.me();
        List<Map<String,Object>> items=db.sql("""
SELECT a.id,a.project_id,p.name AS project_name,a.scopes,a.reason,a.status,a.block_reason,a.created_at,a.starts_at,a.expires_at,r.login AS requester
                FROM special_access_requests a JOIN projects p ON p.id=a.project_id JOIN users r ON r.id=a.requester_id
                WHERE a.status='PENDING' AND p.owner_id=? AND a.requester_id<>? ORDER BY a.created_at DESC""").param(me.id()).param(me.id())
                .query((r,i) -> { Map<String,Object> m=new LinkedHashMap<>(); m.put("id",r.getObject("id",UUID.class)); m.put("project_id",r.getObject("project_id",UUID.class)); m.put("project_name",r.getString("project_name"));
                    m.put("scopes",json.readTree(r.getString("scopes"))); m.put("reason",r.getString("reason")); m.put("status",r.getString("status")); m.put("block_reason",r.getString("block_reason"));
                    m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); m.put("requester",r.getString("requester")); return m; }).list();
        // 审批待办只呈现给项目当前负责人；不再向其他超级管理员展示“可代为审批”的待办。
        return Map.of("items",items);
    }

    @PostMapping({"/admin/special-access/{id}/approve","/access-approvals/{id}/approve"})
    @Transactional
    Map<String,Object> approveAccess(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var me=support.me(); return decide(me,id,true,body==null?null:optional(body.get("reason"),500));
    }
    @PostMapping({"/admin/special-access/{id}/reject","/access-approvals/{id}/reject"})
    @Transactional
    Map<String,Object> rejectAccess(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var me=support.me(); return decide(me,id,false,body==null?"":optional(body.get("reason"),500));
    }
    private Map<String,Object> decide(Accounts.Identity me,UUID id,boolean approve,String reason) {
        var row=db.sql("""
SELECT a.*,p.owner_id FROM special_access_requests a JOIN projects p ON p.id=a.project_id WHERE a.id=? FOR UPDATE OF a""").param(id)
                .query((r,i) -> { var m=new HashMap<String,Object>(); m.put("requester",r.getObject("requester_id",UUID.class)); m.put("owner",r.getObject("owner_id",UUID.class)); m.put("status",r.getString("status")); m.put("project_id",r.getObject("project_id",UUID.class)); m.put("block",r.getString("block_reason")); return m; }).optional().orElseThrow(ProjectError::missing);
        if (!"PENDING".equals(row.get("status"))) throw ProjectError.conflict("此申请已处理。");
        if (me.id().equals(row.get("requester"))) throw new ProjectError(403,"FORBIDDEN","申请人不能审批自己的特殊访问申请。");
        boolean isOwner=me.id().equals(row.get("owner"));
        if (!isOwner) throw new ProjectError(403,"FORBIDDEN","只有项目当前负责人可以独立审批特殊访问申请；管理员之间不能相互授权读取研究内容。");
        if (approve) {
            db.sql("UPDATE special_access_requests SET status='APPROVED',approver_id=?,decided_at=now(),starts_at=now(),expires_at=now()+make_interval(hours=>hours),decision_reason=? WHERE id=?")
                    .param(me.id()).param(reason).param(id).update();
            support.notify((UUID)row.get("requester"),"ACCESS_APPROVED","特殊访问已批准","限时只读访问已生效，到期后自动失效。","/", "access-approved:"+id);
            support.audit(me,"SPECIAL_ACCESS_APPROVED","special_access",id,(UUID)row.get("project_id"),"SUCCESS",reason,Map.of());
        } else {
            db.sql("UPDATE special_access_requests SET status='REJECTED',approver_id=?,decided_at=now(),decision_reason=? WHERE id=?").param(me.id()).param(reason).param(id).update();
            support.notify((UUID)row.get("requester"),"ACCESS_REJECTED","特殊访问未获批准",reason.isBlank()?"申请未获批准。":reason,"/", "access-rejected:"+id);
            support.audit(me,"SPECIAL_ACCESS_REJECTED","special_access",id,(UUID)row.get("project_id"),"SUCCESS",reason,Map.of());
        }
        return Map.of("id",id,"status",approve?"APPROVED":"REJECTED");
    }

    @PostMapping("/admin/special-access/{id}/revoke")
    @Transactional
    Map<String,Object> revokeAccess(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var me=support.me(); var staff=support.staffOptional();
        var row=db.sql("""
                SELECT a.requester_id,a.project_id,a.status,a.approver_id,p.owner_id FROM special_access_requests a
                JOIN projects p ON p.id=a.project_id WHERE a.id=? FOR UPDATE OF a
                """).param(id).query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getString(3),r.getObject(4,UUID.class),r.getObject(5,UUID.class)}).optional().orElseThrow(ProjectError::missing);
        boolean allowed=me.id().equals(row[0]) || me.id().equals(row[3]) || me.id().equals(row[4]) || staff.map(AdminSupport.Staff::superAdmin).orElse(false);
        if (!allowed) throw new ProjectError(403,"FORBIDDEN","只有申请人、项目负责人（原审批人）或超级管理员可以撤销特殊访问。");
        String reason=body==null?null:optional(body.get("reason"),500);
        int changed=db.sql("UPDATE special_access_requests SET status='REVOKED',revoked_at=now(),decision_reason=? WHERE id=? AND status IN ('PENDING','APPROVED')").param(reason).param(id).update();
        if (changed==0) throw ProjectError.conflict("此申请已失效、已撤销或已到期，无需再次撤销。");
        // 撤销者可能是普通项目负责人（非员工），因此按当前身份记录审计。
        support.audit(me,"SPECIAL_ACCESS_REVOKED","special_access",id,(UUID)row[1],"SUCCESS",reason,Map.of());
        return Map.of("id",id,"status","REVOKED");
    }

    @GetMapping("/admin/special-access/{id}/content")
    // 过期时先把状态落为 EXPIRED 再返回 403；若不回滚该异常，事务会把状态更新一起回滚。
    @Transactional(noRollbackFor = ProjectError.class)
    Map<String,Object> accessContent(@PathVariable UUID id) {
        var staff=support.staff();
        var row=db.sql("SELECT project_id,requester_id,scopes,status,starts_at,expires_at FROM special_access_requests WHERE id=? FOR UPDATE").param(id)
                .query((r,i) -> new Object[]{r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getString(3),r.getString(4),r.getObject(5,OffsetDateTime.class),r.getObject(6,OffsetDateTime.class)}).optional().orElseThrow(ProjectError::missing);
        if (!staff.id().equals(row[1])) throw new ProjectError(403,"FORBIDDEN","只有申请人本人可以查看已批准的受限内容。");
        if (!"APPROVED".equals(row[3]) || row[4]==null || row[5]==null || OffsetDateTime.now().isAfter((OffsetDateTime)row[5])) {
            if ("APPROVED".equals(row[3])) db.sql("UPDATE special_access_requests SET status='EXPIRED' WHERE id=?").param(id).update();
            throw new ProjectError(403,"ACCESS_EXPIRED","特殊访问已失效或被撤销。");
        }
        List<String> scopes=json.readTree(row[2].toString()).valueStream().map(JsonNode::asString).toList();
        Map<String,Object> out=new LinkedHashMap<>(); out.put("request_id",id); out.put("expires_at",row[5]); out.put("read_only",true); out.put("scopes",scopes);
        if (scopes.contains("TEXT")) {
            out.put("documents",db.sql("""
SELECT DISTINCT ON (d.id) d.title,v.id AS document_version_id,v.version_no,v.body
                    FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE v.project_id=? ORDER BY d.id,v.version_no DESC""")
                    .param(row[0]).query((r,i) -> Map.of("title",r.getString(1),"document_version_id",r.getObject(2,UUID.class),"version_no",r.getInt(3),"text",r.getString(4))).list());
        }
        if (scopes.contains("FINAL_RESULTS")) {
            out.put("final_results",db.sql("SELECT id,signed_at,graph,layout FROM final_results WHERE project_id=? ORDER BY signed_at DESC")
                    .param(row[0]).query((r,i) -> { var m=new LinkedHashMap<String,Object>(); m.put("result_id",r.getObject(1,UUID.class)); m.put("signed_at",r.getObject(2,OffsetDateTime.class)); m.put("graph",json.readTree(r.getString(3))); m.put("layout",json.readTree(r.getString(4))); return m; }).list());
        }
        support.auditReady(staff,"SPECIAL_ACCESS_VIEWED","special_access",id,(UUID)row[0],"SUCCESS",null,Map.of("scopes",scopes));
        return out;
    }

    @GetMapping("/admin/runtime")
    Map<String,Object> runtime() {
        support.staff();
        boolean dbOk; try { dbOk="1".equals(db.sql("SELECT '1'").query(String.class).single()); } catch(Exception e) { dbOk=false; }
        var rt=Runtime.getRuntime(); var mx=ManagementFactory.getRuntimeMXBean();
        File dir=new File(logDir); long free=dir.exists()?dir.getUsableSpace():0, total=dir.exists()?dir.getTotalSpace():0;
        Map<String,Object> backup=backupMarker();
        return Map.of("status",dbOk?"UP":"DEGRADED","database",dbOk,"version","M6-09","started_at",Instant.ofEpochMilli(mx.getStartTime()).toString(),
                "memory",Map.of("used_mb",(rt.totalMemory()-rt.freeMemory())/1048576,"total_mb",rt.totalMemory()/1048576,"max_mb",rt.maxMemory()/1048576),
                "disk",Map.of("free_mb",free/1048576,"total_mb",total/1048576,"configured",dir.exists()),"backup",backup,"maintenance",support.settings().maintenance());
    }

    @GetMapping("/admin/backups")
    Map<String,Object> backups() {
        support.staff();
        var latest=backupMarker();
        var out=new LinkedHashMap<String,Object>();
        out.put("latest",latest);
        out.put("integrity","VERIFIED".equals(latest.get("status"))?"已通过备份脚本校验（全量清单校验 + WAL 哈希）":"尚无已通过校验的备份");
        out.put("restore_drill",null);
        out.put("restore_drill_note","本运行库尚未接入自动恢复演练标记；恢复演练在隔离环境由 ops/check-restore.mjs 或 scripts/reliability.ps1 -IncludeRestore 执行并另行记录结果。管理界面不展示未经核验的演练结论。");
        out.put("note","仅读取已校验的备份标记；备份创建与恢复仍由受控运维脚本在隔离环境执行，管理界面不提供任意命令、路径参数或一键覆盖生产库。");
        return out;
    }

    // M6-09B：读取受控备份脚本发布的 verified.json，只暴露已验证元数据（不返回任意服务器路径）。
    private Map<String,Object> backupMarker() {
        Map<String,Object> backup=new LinkedHashMap<>();
        if (marker==null || marker.isBlank()) { backup.put("status","UNCONFIGURED"); return backup; }
        Path p=Path.of(marker);
        if (!Files.isRegularFile(p)) { backup.put("status","MISSING"); return backup; }
        try {
            var t=json.readTree(Files.readString(p));
            long at=t.path("at").asLong(0), created=t.path("created").asLong(0);
            backup.put("status","VERIFIED");
            backup.put("verified_at",at==0?null:Instant.ofEpochMilli(at).toString());
            backup.put("backup_time",created==0?null:Instant.ofEpochMilli(created).toString());
            backup.put("age_minutes",at==0?null:(System.currentTimeMillis()-at)/60000);
            backup.put("restore_point",t.path("name").asString(""));
            backup.put("wal_segments",t.path("wal").isObject()?t.path("wal").size():0);
            backup.put("manifest_sha256",t.path("manifest").asString(""));
            Path vault=p.getParent();
            String baseName=t.path("base").asString("");
            long baseBytes=(vault!=null && baseName.matches("[A-Za-z0-9._-]+"))?treeSize(vault.resolve(baseName)):0;
            long walBytes=vault==null?0:treeSize(vault.resolve("wal"));
            backup.put("base_bytes",baseBytes);
            backup.put("wal_bytes",walBytes);
            backup.put("size_bytes",baseBytes+walBytes);
            backup.put("size_note","base_bytes 为全量备份目录实际字节数；wal_bytes 为归档日志目录当前实际字节数");
        } catch(Exception e) { backup.put("status","UNREADABLE"); }
        return backup;
    }

    private static long treeSize(Path root) {
        if (!Files.isDirectory(root)) return 0;
        try (var stream=Files.walk(root,8)) {
            return stream.filter(Files::isRegularFile).mapToLong(path -> {
                try { return Files.size(path); } catch(Exception e) { return 0; }
            }).sum();
        } catch(Exception e) { return 0; }
    }
    private String text(JsonNode n,int max){ if(n==null||!n.isString()||n.asString().isBlank()||n.asString().strip().length()>max) throw ProjectError.malformed(); return n.asString().strip(); }
    private String optional(JsonNode n,int max){ if(n==null||n.isNull()||n.isMissingNode()) return ""; if(!n.isString()||n.asString().strip().length()>max) throw ProjectError.malformed(); return n.asString().strip(); }
    private String textOr(JsonNode n,String current,int max){ if(n==null||n.isNull()||n.isMissingNode()) return current; return text(n,max); }
}
