package org.legalannotation.project;

import java.time.OffsetDateTime;
import java.util.*;
import org.legalannotation.auth.Accounts;
import org.legalannotation.auth.ProjectRoles;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1")
class AdminProjectsController {
    static final String GUIDE_V12 = """
            中文裁判文书说理部分法律论证结构标注与图示指南 · v1.2 科研模板
            一、只处理已确认的裁判理由，按原文位置独立切分，不增补隐含前提，不改写原文。
            二、双人独立切分，不交流答案；一致性=完全相同区间数/较大区间数，严格超过80%后才由主裁统一切分，恰好80%不通过。
            三、命题类别 SF/GF/SM/SM-C/GM（GM-L/I/U/M/O）；争议焦点 IS、态度声明 AS、总结性陈述 SS、判决依据 JG、判决结果 JD、其他非论证成分 Non-O 不参与关系。
            四、关系支持 S、反对 A、组合 J、匹配 M、同一 I；禁止非命题进入关系、循环与悬空引用。
            五、由主裁主动完成分阶段裁定并签发；最终成果只读、保留来源。教学练习与正式研究隔离。
            """;
    private final JdbcClient db; private final AdminSupport support; private final ObjectMapper json;
    AdminProjectsController(JdbcClient db, AdminSupport support, ObjectMapper json) { this.db=db; this.support=support; this.json=json; }

    @PostMapping("/projects")
    @Transactional
    Map<String,Object> create(@RequestBody JsonNode body) {
        var me=support.me(); var staff=support.staffOptional().orElse(null);
        var creator=db.sql("SELECT can_create_projects,enabled,system_role FROM users WHERE id=?").param(me.id()).query((r,i) -> new Object[]{r.getBoolean(1),r.getBoolean(2),r.getString(3)}).single();
        String ownerLogin=body.path("owner_login").asString("").strip().toLowerCase();
        boolean admin=staff!=null;
        if (!admin && (!(Boolean)creator[0])) throw new ProjectError(403,"PROJECT_CREATOR_REQUIRED","需要先申请并取得项目创建权限。");
        String name=text(body.get("name"),120), type=body.path("project_type").asString("RESEARCH");
        if (!Set.of("RESEARCH","TEACHING").contains(type)) throw ProjectError.invalid("项目类型无效。");
        String code=body.path("code").asString("").strip().toUpperCase();
        if (code.isEmpty()) code="P"+java.time.LocalDate.now().format(java.time.format.DateTimeFormatter.BASIC_ISO_DATE)+"-"+AdminSupport.token().substring(0,6).toUpperCase();
        if (!code.matches("[A-Z0-9][A-Z0-9_-]{2,31}")) throw ProjectError.invalid("项目编号需为 3–32 位大写字母、数字、连字符或下划线。");
        String desc=optional(body.get("description"),2000), college=optional(body.get("college"),200), team=optional(body.get("team"),200);
        java.time.LocalDate expected=null; if (body.hasNonNull("expected_end") && !body.get("expected_end").asString("").isBlank()) { try { expected=java.time.LocalDate.parse(body.get("expected_end").asString()); } catch(Exception e) { throw ProjectError.invalid("预计完成日期格式应为 YYYY-MM-DD。"); } }
        String owner=ownerLogin.isEmpty()?me.login():ownerLogin;
        var ownerRow=support.userByLogin(owner).filter(u -> u.enabled()).orElseThrow(() -> ProjectError.invalid("项目负责人必须是已启用的有效账号。"));
        if (!admin && !ownerRow.id().equals(me.id())) throw new ProjectError(403,"FORBIDDEN","普通用户只能为自己创建项目。");
        if (db.sql("SELECT EXISTS(SELECT FROM projects WHERE upper(code)=?)").param(code).query(Boolean.class).single()) throw ProjectError.conflict("项目编号已存在，请更换编号。");
        UUID project=db.sql("""
                INSERT INTO projects(name,active,code,description,project_type,college,team,status,owner_id,created_by,expected_end,created_at)
                VALUES (?,true,?,?,?,?,?, 'DRAFT', ?, ?, ?, now()) RETURNING id
                """).param(name).param(code).param(desc).param(type).param(college).param(team).param(ownerRow.id()).param(me.id()).param(expected)
                .query(UUID.class).single();
        List<String> caps=type.equals("TEACHING")?List.of("MANAGE_WORK","TEACH","PUBLISH_EXAMPLES","ANNOTATE"):List.of("MANAGE_WORK","ANNOTATE","LEAD_REVIEW","EXPORT");
        insertMember(project, ownerRow.id(), caps);
        UUID guide=seedGuide(project, name, type);
        support.audit(me,"PROJECT_CREATED","project",project,project,"SUCCESS",null,Map.of("name",name,"type",type,"owner",owner));
        if (!ownerRow.id().equals(me.id())) support.notify(ownerRow.id(),"PROJECT_CREATED","已为你创建研究项目","项目「"+name+"」正在筹备中，请继续配置。","/", "project-created:"+project);
        return Map.of("project_id",project,"name",name,"code",code,"status","DRAFT","project_type",type,"guide_version_id",guide,"owner_id",ownerRow.id());
    }

    @GetMapping("/admin/projects")
    Map<String,Object> list(@RequestParam(required=false) String q,@RequestParam(required=false) String status,@RequestParam(required=false) String type,
                            @RequestParam(defaultValue="0") int offset,@RequestParam(defaultValue="50") int limit) {
        support.staff(); limit=Math.max(1,Math.min(limit,100)); offset=Math.max(0,offset);
        String query=q==null?"":q.strip().toLowerCase(); String st=status==null?"":status.strip(); String ty=type==null?"":type.strip();
        String where="WHERE p.status<>'DELETED' AND (?='' OR lower(p.name) LIKE '%'||?||'%' OR lower(p.code) LIKE '%'||?||'%' OR lower(coalesce(o.login,'')) LIKE '%'||?||'%') AND (?='' OR p.status=?) AND (?='' OR p.project_type=?)";
        Object[] args={query,query,query,query,st,st,ty,ty};
        String base="FROM projects p LEFT JOIN users o ON o.id=p.owner_id "+where;
        long total=db.sql("SELECT count(*) "+base).params(args).query(Long.class).single();
        var items=db.sql("""
                SELECT p.id,p.name,p.code,p.description,p.project_type,p.college,p.team,p.status,p.created_at,p.archived_at,p.paused_at,p.status_reason,
                       o.login AS owner_login,o.display_name AS owner_name,
                       (SELECT count(*) FROM project_members m WHERE m.project_id=p.id AND m.active) AS member_count,
                       (SELECT count(*) FROM documents d WHERE d.project_id=p.id) AS document_count,
                       (SELECT count(*) FROM final_results f WHERE f.project_id=p.id) AS final_count,
                       coalesce((SELECT max(occurred_at) FROM management_audit_events a WHERE a.project_id=p.id),p.created_at) AS last_activity
                """+base+" ORDER BY p.created_at DESC,p.id LIMIT ? OFFSET ?").params(args).param(limit).param(offset).query((r,i) -> projectMap(r)).list();
        return Map.of("items",items,"total",total);
    }

    @GetMapping("/admin/projects/{id}")
    Map<String,Object> detail(@PathVariable UUID id) {
        support.staff();
        var project=db.sql("""
                SELECT p.id,p.name,p.code,p.description,p.project_type,p.college,p.team,p.status,p.created_at,p.archived_at,p.paused_at,p.status_reason,
                       o.login AS owner_login,o.display_name AS owner_name,o.id AS owner_id,
                       (SELECT count(*) FROM project_members m WHERE m.project_id=p.id AND m.active) AS member_count,
                       (SELECT count(*) FROM documents d WHERE d.project_id=p.id) AS document_count,
                       (SELECT count(*) FROM final_results f WHERE f.project_id=p.id) AS final_count,
                       coalesce((SELECT max(occurred_at) FROM management_audit_events a WHERE a.project_id=p.id),p.created_at) AS last_activity
                FROM projects p LEFT JOIN users o ON o.id=p.owner_id WHERE p.id=? AND p.status<>'DELETED'
                """).param(id).query((r,i) -> projectMap(r)).optional().orElseThrow(ProjectError::missing);
        long openTasks=db.sql("SELECT count(*) FROM work_items WHERE project_id=? AND stage NOT IN ('FINALIZED','ARCHIVED','TRIAL_COMPLETED')").param(id).query(Long.class).single();
        long blocking=db.sql("SELECT count(*) FROM review_issues WHERE project_id=? AND blocking AND NOT resolved").param(id).query(Long.class).single();
        long drafts=db.sql("SELECT count(*) FROM drafts d JOIN phase_progress p ON p.id=d.progress_id WHERE p.project_id=?").param(id).query(Long.class).single();
        long submissions=db.sql("SELECT count(*) FROM submissions WHERE project_id=?").param(id).query(Long.class).single();
        var guide=db.sql("SELECT id,version FROM guide_versions WHERE project_id=? ORDER BY published_at DESC LIMIT 1").param(id).query((r,i) -> Map.of("guide_version_id",r.getObject(1,UUID.class),"version",r.getString(2))).optional().orElse(null);
        return Map.of("project",project,"members",members(id),"counts",Map.of("open_tasks",openTasks,"blocking_issues",blocking,"drafts",drafts,"submissions",submissions),
                "guide",guide==null?Map.of():guide);
    }

    @PutMapping("/projects/{id}")
    @Transactional
    Map<String,Object> update(@PathVariable UUID id,@RequestBody JsonNode body) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        String status=(String)p.get("status");
        if (!Set.of("DRAFT","IN_PROGRESS").contains(status)) throw ProjectError.conflict("当前状态下只能查看项目基本信息，不能修改。");
        String name=text(body.get("name"),120), desc=optional(body.get("description"),2000), college=optional(body.get("college"),200), team=optional(body.get("team"),200);
        java.time.LocalDate expected=(java.time.LocalDate)p.get("expected_end");
        if (body.has("expected_end")) {
            var node=body.get("expected_end");
            expected=null;
            if (!node.isNull() && !node.asString("").isBlank()) {
                try { expected=java.time.LocalDate.parse(node.asString()); }
                catch(Exception e) { throw ProjectError.invalid("预计完成日期格式应为 YYYY-MM-DD。"); }
            }
        }
        db.sql("UPDATE projects SET name=?,description=?,college=?,team=?,expected_end=? WHERE id=?").param(name).param(desc).param(college).param(team).param(expected).param(id).update();
        support.audit(me,"PROJECT_UPDATED","project",id,id,"SUCCESS",null,Map.of("name",name));
        return Map.of("project_id",id,"name",name);
    }

    @PostMapping("/projects/{id}/start")
    @Transactional
    Map<String,Object> start(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        String current=(String)p.get("status");
        // 启动幂等：重复点击或网络重试返回同一结果，不重复通知/审计。
        if ("IN_PROGRESS".equals(current)) return Map.of("project_id",id,"status","IN_PROGRESS");
        if (!"DRAFT".equals(current)) throw ProjectError.conflict("只有筹备中的项目可以启动。");
        List<String> blockers=startBlockers(id);
        if (!blockers.isEmpty()) throw new ProjectError(409,"START_CONDITIONS","项目尚未满足启动条件："+String.join("；",blockers)+"。");
        db.sql("UPDATE projects SET status='IN_PROGRESS',status_reason=null WHERE id=?").param(id).update();
        lifecycleNotify(id,"PROJECT_STARTED","项目已启动","项目「"+p.get("name")+"」已进入进行中状态。");
        support.audit(me,"PROJECT_STARTED","project",id,id,"SUCCESS",null,Map.of());
        return Map.of("project_id",id,"status","IN_PROGRESS");
    }

    @PostMapping("/projects/{id}/pause")
    @Transactional
    Map<String,Object> pause(@PathVariable UUID id,@RequestBody JsonNode body) {
        var me=support.me(); assertManager(id,me,true); String why=text(body.get("reason"),500); var p=lockProject(id);
        if (!"IN_PROGRESS".equals(p.get("status"))) throw ProjectError.conflict("只有进行中的项目可以暂停。");
        db.sql("UPDATE projects SET status='PAUSED',paused_at=clock_timestamp(),status_reason=? WHERE id=?").param(why).param(id).update();
        lifecycleNotify(id,"PROJECT_PAUSED","项目已暂停","项目「"+p.get("name")+"」已暂停："+why+"。已保存内容保留，恢复后可继续。");
        support.audit(me,"PROJECT_PAUSED","project",id,id,"SUCCESS",why,Map.of());
        return Map.of("project_id",id,"status","PAUSED");
    }

    @PostMapping("/projects/{id}/resume")
    @Transactional
    Map<String,Object> resume(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        if (!"PAUSED".equals(p.get("status"))) throw ProjectError.conflict("只有已暂停的项目可以恢复。");
        db.sql("UPDATE projects SET status='IN_PROGRESS',paused_at=null,status_reason=NULL WHERE id=?").param(id).update();
        lifecycleNotify(id,"PROJECT_RESUMED","项目已恢复","项目「"+p.get("name")+"」已恢复，可继续原有工作。");
        support.audit(me,"PROJECT_RESUMED","project",id,id,"SUCCESS",body==null?null:optional(body.get("reason"),500),Map.of());
        return Map.of("project_id",id,"status","IN_PROGRESS");
    }

    @PostMapping("/projects/{id}/complete")
    @Transactional
    Map<String,Object> complete(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        if (!Set.of("IN_PROGRESS","PAUSED").contains(p.get("status"))) throw ProjectError.conflict("当前状态不能标记完成。");
        long open=db.sql("SELECT count(*) FROM work_items WHERE project_id=? AND stage NOT IN ('FINALIZED','ARCHIVED','TRIAL_COMPLETED')").param(id).query(Long.class).single();
        long blocking=db.sql("SELECT count(*) FROM review_issues WHERE project_id=? AND blocking AND NOT resolved").param(id).query(Long.class).single();
        if (open>0) throw ProjectError.conflict("仍有 "+open+" 个未完成任务，不能标记完成。");
        if (blocking>0) throw ProjectError.conflict("仍有 "+blocking+" 项未解决裁定事项，不能标记完成。");
        db.sql("UPDATE projects SET status='COMPLETED',status_reason=NULL WHERE id=?").param(id).update();
        lifecycleNotify(id,"PROJECT_COMPLETED","研究项目已完成","项目「"+p.get("name")+"」已标记完成，可进行归档。");
        support.audit(me,"PROJECT_COMPLETED","project",id,id,"SUCCESS",null,Map.of());
        return Map.of("project_id",id,"status","COMPLETED");
    }

    @PostMapping("/projects/{id}/archive")
    @Transactional
    Map<String,Object> archive(@PathVariable UUID id,@RequestBody(required=false) JsonNode body) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        if (!Set.of("COMPLETED","PAUSED").contains(p.get("status"))) throw ProjectError.conflict("请先完成项目或暂停后再归档。");
        db.sql("UPDATE projects SET status='ARCHIVED',archived_at=clock_timestamp(),status_reason=? WHERE id=?").param(body==null?null:optional(body.get("reason"),500)).param(id).update();
        lifecycleNotify(id,"PROJECT_ARCHIVED","项目已归档","项目「"+p.get("name")+"」已归档为只读，历史成果与来源保留。");
        support.audit(me,"PROJECT_ARCHIVED","project",id,id,"SUCCESS",body==null?null:optional(body.get("reason"),500),Map.of());
        return Map.of("project_id",id,"status","ARCHIVED");
    }

    @PostMapping("/projects/{id}/restore")
    @Transactional
    Map<String,Object> restore(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        if (!"ARCHIVED".equals(p.get("status"))) throw ProjectError.conflict("只有已归档项目可以恢复。");
        db.sql("UPDATE projects SET status='IN_PROGRESS',archived_at=null,status_reason=NULL WHERE id=?").param(id).update();
        lifecycleNotify(id,"PROJECT_RESTORED","项目已恢复","项目「"+p.get("name")+"」已恢复到进行中，原定稿和历史来源保持不变。");
        support.audit(me,"PROJECT_RESTORED","project",id,id,"SUCCESS",null,Map.of());
        return Map.of("project_id",id,"status","IN_PROGRESS");
    }

    @PostMapping("/projects/{id}/delete")
    @Transactional
    Map<String,Object> delete(@PathVariable UUID id,@RequestBody JsonNode body) {
        var me=support.me(); assertManager(id,me,true); var p=lockProject(id);
        if (!Objects.equals(text(body.get("confirm_name"),120),p.get("name"))) throw ProjectError.invalid("请输入完整项目名称以确认删除。");
        var counts=deleteCounts(id);
        boolean nonEmpty=counts.values().stream().anyMatch(v -> ((Long)v)>0);
        if (nonEmpty) throw new ProjectError(409,"PROJECT_NOT_EMPTY","项目已有文书、任务或研究成果，不能永久删除，请使用归档。");
        db.sql("UPDATE projects SET status='DELETED',active=false,status_reason='空项目删除' WHERE id=?").param(id).update();
        db.sql("UPDATE project_members SET active=false WHERE project_id=?").param(id).update();
        db.sql("UPDATE invites SET revoked_at=clock_timestamp() WHERE project_id=? AND revoked_at IS NULL").param(id).update();
        support.audit(me,"PROJECT_DELETED","project",id,id,"SUCCESS",optional(body.get("reason"),500),Map.of("mode","empty-soft-delete"));
        return Map.of("project_id",id,"status","DELETED");
    }

    @PostMapping("/projects/{id}/transfer")
    @Transactional
    Map<String,Object> transfer(@PathVariable UUID id,@RequestBody JsonNode body) {
        // 移交负责人不能让非项目成员的员工借“管理员身份”接任，否则等于绕过项目授权读取研究内容。
        var me=support.me(); assertManager(id,me,false); var p=lockProject(id); String targetLogin=text(body.get("new_owner_login"),120).toLowerCase();
        var target=support.userByLogin(targetLogin).filter(u -> u.enabled()).orElseThrow(() -> ProjectError.invalid("接任者必须是已启用的有效账号。"));
        UUID old=(UUID)p.get("owner_id"); if (target.id().equals(old)) throw ProjectError.conflict("该用户已是项目负责人。");
        boolean keep=body.path("keep_old_as_member").asBoolean(true); String why=text(body.get("reason"),500);
        if (!Set.of("DRAFT","IN_PROGRESS","PAUSED").contains(p.get("status"))) throw ProjectError.conflict("归档或已删除项目不能移交。");
        var current=members(id); var targetMember=current.stream().filter(m -> target.id().equals(m.get("user_id"))).findFirst();
        List<String> caps=new ArrayList<>(targetMember.map(m -> (List<String>)m.get("capabilities")).orElse(List.of())); if (!caps.contains("MANAGE_WORK")) caps.add("MANAGE_WORK");
        insertMember(id,target.id(),caps);
        if (old!=null) db.sql("UPDATE project_members SET " + (keep?"can_manage=false":"active=false") + " WHERE project_id=? AND user_id=?").param(id).param(old).update();
        db.sql("UPDATE projects SET owner_id=? WHERE id=?").param(target.id()).param(id).update();
        support.notify(target.id(),"OWNER_CHANGED","你已成为项目负责人","项目「"+p.get("name")+"」已移交给你。","/", "transfer:"+id+":"+UUID.randomUUID());
        if (old!=null) support.notify(old,"OWNER_CHANGED","项目负责人已移交","项目「"+p.get("name")+"」已移交给 "+target.display_name()+"。","/", "transfer-old:"+id+":"+UUID.randomUUID());
        support.audit(me,"OWNER_TRANSFERRED","project",id,id,"SUCCESS",why,Map.of("old_owner",old==null?"":old.toString(),"new_owner",target.id().toString(),"keep_old_as_member",keep));
        return Map.of("project_id",id,"owner_id",target.id(),"owner_login",target.login());
    }

    @PutMapping("/admin/projects/{id}/members")
    @Transactional
    Map<String,Object> adminMember(@PathVariable UUID id,@RequestBody JsonNode body) {
        // 管理员的系统身份不自动等于项目内容权限：成员调整只允许该项目实际具备负责人角色的成员执行。
        var me=support.me(); assertManager(id,me,false); lockProject(id);
        List<String> caps=AdminSupport.stringList(body.get("capabilities")); for(String c:caps) if(!ProjectRoles.NAMES.contains(c)) throw ProjectError.invalid("项目角色无效。");
        var target=support.userByLogin(text(body.get("login"),120)).filter(u -> u.enabled()).orElseThrow(() -> ProjectError.invalid("请选择有效账号。"));
        boolean currentManager=db.sql("SELECT EXISTS(SELECT FROM project_members WHERE project_id=? AND user_id=? AND active AND can_manage)").param(id).param(target.id()).query(Boolean.class).single();
        if (currentManager && !caps.contains("MANAGE_WORK")) {
            long others=db.sql("SELECT count(*) FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? AND m.user_id<>? AND m.active AND m.can_manage AND u.enabled AND u.password_hash<>'!'").param(id).param(target.id()).query(Long.class).single();
            if (others==0) throw ProjectError.conflict("项目必须保留至少一位可用的负责人。");
        }
        insertMember(id,target.id(),caps); support.audit(me,"PROJECT_MEMBER_CHANGED","project",id,id,"SUCCESS",null,Map.of("user_id",target.id().toString(),"capabilities",caps));
        return Map.of("user_id",target.id(),"capabilities",caps);
    }

    @GetMapping("/projects/{id}/invites")
    Map<String,Object> invites(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,false);
        var items=db.sql("""
                SELECT i.id,i.capabilities,i.expires_at,i.max_uses,i.used_count,i.revoked_at,i.created_at,u.login AS creator,
                  CASE WHEN i.revoked_at IS NOT NULL THEN 'REVOKED' WHEN i.expires_at<=now() THEN 'EXPIRED' WHEN i.used_count>=i.max_uses THEN 'EXHAUSTED' ELSE 'ACTIVE' END AS status
                FROM invites i JOIN users u ON u.id=i.created_by WHERE i.project_id=? ORDER BY i.created_at DESC
                """).param(id).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>(); m.put("id",r.getObject("id",UUID.class)); m.put("capabilities",json.readTree(r.getString("capabilities")));
                    m.put("expires_at",r.getObject("expires_at",OffsetDateTime.class)); m.put("max_uses",r.getInt("max_uses")); m.put("used_count",r.getInt("used_count"));
                    m.put("revoked_at",r.getObject("revoked_at",OffsetDateTime.class)); m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); m.put("creator",r.getString("creator")); m.put("status",r.getString("status")); return m;
                }).list();
        return Map.of("items",items);
    }

    @PostMapping("/projects/{id}/invites")
    @Transactional
    Map<String,Object> createInvite(@PathVariable UUID id,@RequestBody JsonNode body) {
        var me=support.me(); assertManager(id,me,false); var p=lockProject(id);
        if (!Set.of("DRAFT","IN_PROGRESS","PAUSED").contains(p.get("status"))) throw ProjectError.conflict("归档或已删除项目不能生成邀请。");
        List<String> caps=AdminSupport.stringList(body.get("capabilities")); if (caps.isEmpty()) throw ProjectError.invalid("请至少选择一个项目角色。");
        for(String c:caps) if(!ProjectRoles.NAMES.contains(c)) throw ProjectError.invalid("项目角色无效。");
        var mine=db.sql("SELECT can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples FROM project_members WHERE project_id=? AND user_id=? AND active").param(id).param(me.id()).query((r,i) -> new Object[]{r.getBoolean(1),r.getBoolean(2),r.getBoolean(3),r.getBoolean(4),r.getBoolean(5),r.getBoolean(6)}).optional().orElseThrow(ProjectError::forbidden);
        Map<String,Boolean> myCaps=Map.of("MANAGE_WORK",(Boolean)mine[0],"ANNOTATE",(Boolean)mine[1],"LEAD_REVIEW",(Boolean)mine[2],"EXPORT",(Boolean)mine[3],"TEACH",(Boolean)mine[4],"PUBLISH_EXAMPLES",(Boolean)mine[5]);
        for(String c:caps) if(!myCaps.get(c)) throw new ProjectError(403,"FORBIDDEN","不能授予超出自身权限的项目角色："+c);
        int hours=body.has("expires_hours")?body.get("expires_hours").asInt(0):support.settings().default_invite_hours();
        if (hours<1 || hours>720) throw ProjectError.invalid("邀请有效期必须在 1–720 小时之间。");
        int maxUses=body.has("max_uses")?body.get("max_uses").asInt(0):1; if (maxUses<1||maxUses>1000) throw ProjectError.invalid("邀请可用次数必须在 1–1000 之间。");
        String token=AdminSupport.token();
        UUID inviteId=db.sql("INSERT INTO invites(project_id,token_hash,capabilities,created_by,expires_at,max_uses) VALUES (?,sha256(convert_to(?, 'UTF8')),?::jsonb,?,now()+make_interval(hours=>?),?) RETURNING id")
                .param(id).param(token).param(json.writeValueAsString(caps)).param(me.id()).param(hours).param(maxUses).query(UUID.class).single();
        support.audit(me,"INVITE_CREATED","invite",inviteId,id,"SUCCESS",null,Map.of("capabilities",caps,"hours",hours,"max_uses",maxUses));
        return Map.of("id",inviteId,"token",token,"invite_path","/#/invite/"+token,"capabilities",caps,"expires_hours",hours,"max_uses",maxUses);
    }

    @DeleteMapping("/projects/{id}/invites/{inviteId}")
    @Transactional
    void revokeInvite(@PathVariable UUID id,@PathVariable UUID inviteId) {
        var me=support.me(); assertManager(id,me,false); lockProject(id);
        int n=db.sql("UPDATE invites SET revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE id=? AND project_id=?").param(inviteId).param(id).update();
        if (n==0) throw ProjectError.missing(); support.audit(me,"INVITE_REVOKED","invite",inviteId,id,"SUCCESS",null,Map.of());
    }

    // 五步向导恢复：只列出当前账号仍以负责人角色参与的筹备中项目。
    @GetMapping("/projects/drafts")
    Map<String,Object> myDrafts() {
        var me=support.me();
        var items=db.sql("""
                SELECT p.id,p.name,p.code,p.project_type,p.created_at
                FROM projects p
                JOIN project_members m ON m.project_id=p.id AND m.user_id=? AND m.active AND m.can_manage
                JOIN users u ON u.id=m.user_id AND u.enabled AND u.auth_version=?
                WHERE p.status='DRAFT' AND p.active
                ORDER BY p.created_at DESC,p.id LIMIT 20
                """).param(me.id()).param(me.version()).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>();
                    m.put("project_id",r.getObject(1,UUID.class)); m.put("name",r.getString(2)); m.put("code",r.getString(3));
                    m.put("project_type",r.getString(4)); m.put("created_at",r.getObject(5,OffsetDateTime.class)); return m;
                }).list();
        return Map.of("items",items);
    }

    // 五步向导与项目内生命周期面板共用的筹备详情：仅项目负责人可读，不返回研究正文。
    @GetMapping("/projects/{id}/setup")
    Map<String,Object> setup(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,false);
        var project=setupProject(id);
        var guide=db.sql("SELECT id,version,rules,rules_sha256,published_at FROM guide_versions WHERE project_id=? ORDER BY published_at DESC,id DESC LIMIT 1")
                .param(id).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>();
                    m.put("guide_version_id",r.getObject(1,UUID.class)); m.put("version",r.getString(2));
                    m.put("rules",json.readTree(r.getString(3))); m.put("rules_sha256",HexFormat.of().formatHex(r.getBytes(4)));
                    m.put("published_at",r.getObject(5,OffsetDateTime.class)); return m;
                }).optional().orElse(null);
        var documents=db.sql("""
                SELECT DISTINCT ON (d.id) d.id,d.title,v.id AS document_version_id,v.version_no
                FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE v.project_id=? ORDER BY d.id,v.version_no DESC
                """).param(id).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>();
                    m.put("document_id",r.getObject(1,UUID.class)); m.put("title",r.getString(2));
                    m.put("document_version_id",r.getObject(3,UUID.class)); m.put("version_no",r.getInt(4)); return m;
                }).list();
        var out=new LinkedHashMap<String,Object>();
        out.put("project",project); out.put("members",members(id)); out.put("guide",guide==null?Map.of():guide);
        out.put("documents",documents); out.put("blockers",startBlockers(id)); out.put("counts",deleteCounts(id));
        return out;
    }

    // 向导成员搜索：调用者必须是该项目负责人；只返回最小身份信息，不暴露邮箱等账号资料。
    @GetMapping("/projects/{id}/member-candidates")
    Map<String,Object> memberCandidates(@PathVariable UUID id,@RequestParam(defaultValue="") String q) {
        var me=support.me(); assertManager(id,me,false);
        String query=q==null?"":q.strip().toLowerCase();
        if (query.isEmpty()) return Map.of("items",List.of());
        var items=db.sql("""
                SELECT u.id,u.login,u.display_name,u.college FROM users u
                WHERE u.enabled AND u.password_hash<>'!' AND (strpos(lower(u.login),?)>0 OR strpos(lower(u.display_name),?)>0)
                ORDER BY u.login,u.id LIMIT 8
                """).param(query).param(query).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>();
                    m.put("user_id",r.getObject(1,UUID.class)); m.put("login",r.getString(2)); m.put("display_name",r.getString(3)); m.put("college",r.getString(4)); return m;
                }).list();
        return Map.of("items",items);
    }

    // 删除前展示真实影响；最终是否为空仍由 delete() 在同一事务锁内重新判断。
    @GetMapping("/projects/{id}/delete-impact")
    Map<String,Object> deleteImpact(@PathVariable UUID id) {
        var me=support.me(); assertManager(id,me,false);
        var project=db.sql("SELECT name,status FROM projects WHERE id=? AND status<>'DELETED'").param(id)
                .query((r,i) -> Map.of("name",r.getString(1),"status",r.getString(2))).optional().orElseThrow(ProjectError::missing);
        var counts=deleteCounts(id);
        boolean empty=counts.values().stream().allMatch(v -> ((Long)v)==0L);
        var out=new LinkedHashMap<String,Object>();
        out.put("project",project); out.put("counts",counts); out.put("empty",empty); return out;
    }

    // helpers
    private List<String> startBlockers(UUID id) {
        var blockers=new ArrayList<String>();
        boolean ownerOk=db.sql("""
                SELECT EXISTS(SELECT FROM projects p JOIN project_members m ON m.project_id=p.id AND m.user_id=p.owner_id
                  JOIN users u ON u.id=p.owner_id AND u.enabled AND u.password_hash<>'!'
                  WHERE p.id=? AND m.active AND m.can_manage)
                """).param(id).query(Boolean.class).single();
        if (!ownerOk) blockers.add("需要一名已激活且具备项目负责人角色的可用负责人");
        boolean guideOk=db.sql("SELECT EXISTS(SELECT FROM guide_versions WHERE project_id=?)").param(id).query(Boolean.class).single();
        if (!guideOk) blockers.add("需要先发布研究指南版本");
        return blockers;
    }

    private Map<String,Object> setupProject(UUID id) {
        return db.sql("""
                SELECT p.id,p.name,p.code,p.description,p.project_type,p.college,p.team,p.expected_end,p.status,p.created_at,p.owner_id,
                       o.login AS owner_login,o.display_name AS owner_name
                FROM projects p LEFT JOIN users o ON o.id=p.owner_id WHERE p.id=? AND p.status<>'DELETED'
                """).param(id).query((r,i) -> {
                    var m=new LinkedHashMap<String,Object>();
                    m.put("project_id",r.getObject(1,UUID.class)); m.put("name",r.getString(2)); m.put("code",r.getString(3));
                    m.put("description",r.getString(4)); m.put("project_type",r.getString(5)); m.put("college",r.getString(6)); m.put("team",r.getString(7));
                    var end=r.getObject(8,java.time.LocalDate.class); m.put("expected_end",end==null?"":end.toString());
                    m.put("status",r.getString(9)); m.put("created_at",r.getObject(10,OffsetDateTime.class)); m.put("owner_id",r.getObject(11,UUID.class));
                    m.put("owner_login",r.getString(12)); m.put("owner_name",r.getString(13)); return m;
                }).optional().orElseThrow(ProjectError::missing);
    }

    // “空项目”口径覆盖全部正式研究、教学与导入导出业务数据；审计、邀请与特殊访问管理记录不在此列（软删除后仍保留）。
    private LinkedHashMap<String,Object> deleteCounts(UUID id) {
        var counts=new LinkedHashMap<String,Object>();
        counts.put("documents",count("SELECT count(*) FROM documents WHERE project_id=?",id));
        counts.put("work_items",count("SELECT count(*) FROM work_items WHERE project_id=?",id));
        counts.put("tasks",count("SELECT count(*) FROM tasks WHERE project_id=?",id));
        counts.put("assignments",count("SELECT count(*) FROM assignments WHERE project_id=?",id));
        counts.put("drafts",count("SELECT count(*) FROM drafts d JOIN phase_progress p ON p.id=d.progress_id WHERE p.project_id=?",id));
        counts.put("submissions",count("SELECT count(*) FROM submissions WHERE project_id=?",id));
        counts.put("reviews",count("SELECT count(*) FROM reviews WHERE project_id=?",id));
        counts.put("review_decisions",count("SELECT count(*) FROM review_decisions WHERE project_id=?",id));
        counts.put("review_inputs",count("SELECT count(*) FROM review_inputs WHERE project_id=?",id));
        counts.put("review_issues",count("SELECT count(*) FROM review_issues WHERE project_id=?",id));
        counts.put("expert_events",count("SELECT count(*) FROM expert_events WHERE project_id=?",id));
        counts.put("segment_sets",count("SELECT count(*) FROM segment_sets WHERE project_id=?",id));
        counts.put("segmentation_metrics",count("SELECT count(*) FROM segmentation_metrics WHERE project_id=?",id));
        counts.put("final_results",count("SELECT count(*) FROM final_results WHERE project_id=?",id));
        counts.put("finalize_requests",count("SELECT count(*) FROM finalize_requests WHERE project_id=?",id));
        counts.put("guide_acknowledgements",count("SELECT count(*) FROM guide_acknowledgements WHERE project_id=?",id));
        counts.put("classes",count("SELECT count(*) FROM classes WHERE project_id=?",id));
        counts.put("examples",count("SELECT count(*) FROM examples WHERE project_id=?",id));
        counts.put("practice_attempts",count("SELECT count(*) FROM practice_attempts a JOIN examples e ON e.id=a.example_id WHERE e.project_id=?",id));
        counts.put("import_batches",count("SELECT count(*) FROM import_batches WHERE project_id=?",id));
        counts.put("archive_jobs",count("SELECT count(*) FROM archive_jobs WHERE project_id=?",id));
        counts.put("file_downloads",count("SELECT count(*) FROM file_downloads WHERE project_id=?",id));
        counts.put("historical_samples",count("SELECT count(*) FROM historical_samples WHERE project_id=?",id));
        return counts;
    }

    private UUID seedGuide(UUID project,String name,String type) {
        String content=GUIDE_V12;
        return db.sql("INSERT INTO guide_versions(project_id,version,rules,rules_sha256) VALUES (?, 'v1.2', jsonb_build_object('content',?), sha256(convert_to(jsonb_build_object('content',?)::text,'UTF8'))) RETURNING id")
                .param(project).param(content).param(content).query(UUID.class).single();
    }
    private void insertMember(UUID project,UUID user,List<String> caps) {
        db.sql("""
                INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples)
                VALUES (?,?,true,?,?,?,?,?,?) ON CONFLICT (project_id,user_id) DO UPDATE SET active=true,can_manage=EXCLUDED.can_manage,
                  can_annotate=EXCLUDED.can_annotate,can_review=EXCLUDED.can_review,can_export=EXCLUDED.can_export,can_teach=EXCLUDED.can_teach,can_publish_examples=EXCLUDED.can_publish_examples
                """).param(project).param(user).param(caps.contains("MANAGE_WORK")).param(caps.contains("ANNOTATE")).param(caps.contains("LEAD_REVIEW")).param(caps.contains("EXPORT")).param(caps.contains("TEACH")).param(caps.contains("PUBLISH_EXAMPLES")).update();
    }
    private Map<String,Object> lockProject(UUID id) {
        // 与 ProjectAccess 写路径使用同一事务级咨询锁，避免删除/归档/启动与并发新增文书、任务或提交交错。
        db.sql("SELECT pg_advisory_xact_lock(hashtextextended(?::text,0))").param(id).query((r,i) -> true).single();
        return db.sql("SELECT id,name,status,owner_id,expected_end FROM projects WHERE id=? AND status<>'DELETED' FOR UPDATE").param(id).query((r,i) -> {
            var m=new HashMap<String,Object>(); m.put("id",r.getObject(1,UUID.class)); m.put("name",r.getString(2)); m.put("status",r.getString(3)); m.put("owner_id",r.getObject(4,UUID.class));
            m.put("expected_end",r.getObject(5,java.time.LocalDate.class)); return m;
        }).optional().orElseThrow(ProjectError::missing);
    }
    private void assertManager(UUID project, Accounts.Identity me, boolean allowStaff) {
        boolean member=db.sql("SELECT EXISTS(SELECT FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? AND m.user_id=? AND m.active AND m.can_manage AND u.enabled AND u.auth_version=?)")
                .param(project).param(me.id()).param(me.version()).query(Boolean.class).single();
        boolean owner=db.sql("SELECT EXISTS(SELECT FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.id=? AND p.owner_id=? AND u.enabled AND u.auth_version=?)")
                .param(project).param(me.id()).param(me.version()).query(Boolean.class).single();
        boolean staff=allowStaff && support.staffOptional().isPresent();
        if (!member && !owner && !staff) throw ProjectError.forbidden();
    }
    private long count(String sql,UUID id) { return db.sql(sql).param(id).query(Long.class).single(); }
    private void lifecycleNotify(UUID project,String kind,String title,String body) {
        db.sql("SELECT user_id FROM project_members WHERE project_id=? AND active").param(project).query(UUID.class).list().forEach(uid -> support.notify(uid,kind,title,body,"/",kind+":"+project+":"+UUID.randomUUID()));
    }
    private List<Map<String,Object>> members(UUID project) {
        return db.sql("""
SELECT u.id,u.login,u.display_name,u.college,m.can_manage,m.can_annotate,m.can_review,m.can_export,m.can_teach,m.can_publish_examples
                FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? AND m.active ORDER BY u.login""").param(project)
                .query((r,i) -> { Map<String,Object> m=new LinkedHashMap<>(); m.put("user_id",r.getObject("id",UUID.class)); m.put("login",r.getString("login")); m.put("display_name",r.getString("display_name")); m.put("college",r.getString("college")); m.put("capabilities",ProjectRoles.read(r)); return m; }).list();
    }
    private Map<String,Object> projectMap(java.sql.ResultSet r) throws java.sql.SQLException {
        var m=new LinkedHashMap<String,Object>(); m.put("project_id",r.getObject("id",UUID.class)); m.put("name",r.getString("name")); m.put("code",r.getString("code")); m.put("description",r.getString("description"));
        m.put("project_type",r.getString("project_type")); m.put("college",r.getString("college")); m.put("team",r.getString("team")); m.put("status",r.getString("status"));
        m.put("owner_login",r.getString("owner_login")); m.put("owner_name",r.getString("owner_name")); m.put("member_count",r.getInt("member_count")); m.put("document_count",r.getInt("document_count"));
        m.put("final_count",r.getInt("final_count")); m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); m.put("archived_at",r.getObject("archived_at",OffsetDateTime.class));
        m.put("paused_at",r.getObject("paused_at",OffsetDateTime.class)); m.put("status_reason",r.getString("status_reason")); m.put("last_activity",r.getObject("last_activity",OffsetDateTime.class));
        try { m.put("owner_id",r.getObject("owner_id",UUID.class)); } catch(Exception ignored) {} return m;
    }
    private String text(JsonNode n,int max){ if(n==null||!n.isString()||n.asString().isBlank()||n.asString().strip().length()>max) throw ProjectError.malformed(); return n.asString().strip(); }
    private String optional(JsonNode n,int max){ if(n==null||n.isNull()||n.isMissingNode()) return ""; if(!n.isString()||n.asString().strip().length()>max) throw ProjectError.malformed(); return n.asString().strip(); }
}
