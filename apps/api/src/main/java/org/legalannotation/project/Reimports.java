package org.legalannotation.project;

import java.io.IOException;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.*;
import static org.legalannotation.project.ArchiveReader.*;
import org.legalannotation.project.ProjectAccess.Actor;

@RestController
@RequestMapping("/api/v1/projects/{project}/reimports")
class Reimports {
    record Row(String source_id, String title, String status, String reason, int propositions, int relations, List<String> options) {
        Row(String id,String title,String status,String reason,int props,int links) {
            this(id,title,status,reason,props,links,List.of());
        }
    }
    record Report(UUID id, String source_sha256, String digest, List<Row> items) {}
    record Entry(UUID id, String source_id, String title, String source_sha256) {}
    private final JdbcClient db;
    private final ProjectAccess access;
    private final ObjectMapper json;

    Reimports(JdbcClient db, ProjectAccess access, ObjectMapper json) {
        this.db = db;
        this.access = access;
        this.json = json;
    }

    @PostMapping("/preflight")
    @Transactional
    Report preflight(@PathVariable UUID project, @RequestParam MultipartFile file,
                     @RequestParam(required=false) UUID guide, @RequestParam(defaultValue="{}") String choices) throws IOException {
        access.member(project).requireManager();
        var bytes = file.getBytes();
        var digest = hash(bytes);
        var rows = new ArrayList<Row>();
        var samples = new LinkedHashMap<String,HistoricalSample>();
        try {
            if ("json".equals(TextFile.extension(Inputs.required(file.getOriginalFilename(),255)))) {
                legacy(project,bytes,digest,parse(choices.getBytes(java.nio.charset.StandardCharsets.UTF_8)),guide,rows,samples);
            } else archive(project,bytes,digest,rows,samples);
        } catch (ProjectError problem) {
            rows.add(blocked("文件",problem.getMessage()));
        }
        if (samples.isEmpty() || rows.stream().anyMatch(row -> row.status().equals("BLOCKED"))) {
            return new Report(null,digest,null,rows);
        }
        return save(access.manager(project),bytes,digest,rows,samples);
    }

    private void legacy(UUID project, byte[] bytes, String digest, JsonNode choices, UUID guide,
                        List<Row> rows, Map<String,HistoricalSample> samples) {
        require(bytes.length<=10*1024*1024,"旧版 JSON 上限 10 MiB。");
        var legacy = new LegacySample(json,bytes,digest,choices);
        var graph = legacy.graph();
        String version = legacy.version();
        if (guide==null) rows.add(new Row("guide","","MAPPING","请核对并选择同版指南 "+version,0,0,List.of()));
        for (var choice : legacy.pending()) {
            rows.add(new Row(choice.key(),"","MAPPING",choice.reason(),0,0,choice.options()));
        }
        if (!rows.isEmpty()) return;
        var rules = db.sql("""
                SELECT rules,encode(rules_sha256,'hex') FROM guide_versions WHERE project_id=? AND id=? AND version=?
                    AND published_at<=now() AND rules_sha256=sha256(convert_to(rules::text,'UTF8'))
                """).param(project).param(guide).param(version)
                .query((r,i) -> legacy.finish(graph,json.valueToTree(new GuideSummary(guide,version,r.getString(2))),
                        json.readTree(r.getString(1)))).optional()
                .orElseThrow(() -> ProjectError.invalid("找不到同版已发布指南，或规则摘要不符。"));
        add(project,rules,rows,samples);
    }

    private void archive(UUID project, byte[] bytes, String digest, List<Row> rows, Map<String,HistoricalSample> samples) {
        var reader = new ArchiveReader();
        var manifest = reader.open(bytes);
        var seen = new HashSet<String>();
        for (var item : manifest.get("items")) {
            String id = item.path("result_id").asString("未知定稿");
            require(seen.add(id),"清单内定稿编号重复。");
            try {
                add(project,HistoricalSample.read(reader,item),rows,samples);
            } catch (ProjectError error) {
                rows.add(blocked(id,error.getMessage()));
            } catch (IllegalArgumentException | NullPointerException | tools.jackson.core.JacksonException error) {
                rows.add(blocked(id,"定稿字段、类型或引用无效。"));
            }
        }
        if (rows.stream().noneMatch(r -> r.status().equals("BLOCKED"))) reader.complete();
        // 对本项目签发的包再核对数据库保存的整包哈希，防止同步重写内容与清单。
        var original = db.sql("SELECT encode(digest,'hex') FROM archive_jobs WHERE project_id=? AND id=? AND state='READY'")
                .param(project).param(Inputs.id(manifest.get("archive_id"))).query(String.class).optional();
        require(original.orElse(digest).equals(digest),"与本项目发放的原包摘要不一致。");
    }

    private Row blocked(String id, String message) {
        return new Row(id,"","BLOCKED",message,0,0);
    }

    private void add(UUID project, HistoricalSample sample, List<Row> rows, Map<String,HistoricalSample> samples) {
        String id = sample.source_id();
        var old = db.sql("""
                SELECT p.samples -> h.source_id FROM historical_samples h JOIN import_plans p ON p.id=h.plan_id
                WHERE h.project_id=? AND h.source_id=?
                """).param(project).param(id).query(String.class).optional();
        if (old.isPresent()) {
            require(json.readTree(old.get()).equals(json.valueToTree(sample)),"来源编号相同但内容冲突，已阻断。");
        } else samples.put(id,sample);
        var graph = sample.graph();
        int count = (int)graph.get("spans").valueStream().filter(s -> "proposition".equals(s.get("kind").asString())).count();
        rows.add(new Row(id,sample.document().get("title").asString(),old.isPresent()?"DUPLICATE":"NEW",
                old.isPresent()?"已存在，将跳过。":description(sample),count,graph.get("relations").size()));
    }

    private String description(HistoricalSample sample) {
        return sample.guide().get("version").asString()+" "+sample.provenance().path("warning").asString("");
    }

    private Report save(Actor actor, byte[] bytes, String source, List<Row> rows, Map<String,HistoricalSample> samples) {
        var id = UUID.randomUUID();
        var digest = hash(json.writeValueAsBytes(List.of(id,source,rows,samples)));
        db.sql("""
                INSERT INTO import_plans(id,project_id,created_by,digest,source_hash,source_bytes,samples)
                VALUES (?,?,?,?,?,?,?::jsonb)
                """).param(id).param(actor.project()).param(actor.user()).param(digest).param(source)
                .param(bytes).param(json.writeValueAsString(samples)).update();
        return new Report(id,source,digest,rows);
    }

    @PostMapping("/{id}/commit")
    @Transactional
    List<UUID> commit(@PathVariable UUID project, @PathVariable UUID id, @RequestBody JsonNode body) {
        var actor = access.manager(project);
        Inputs.fields(body,"digest");
        var digest = db.sql("SELECT digest FROM import_plans WHERE project_id=? AND created_by=? AND id=?")
                .param(project).param(actor.user()).param(id).query(String.class).optional().orElseThrow(ProjectError::missing);
        if (!digest.equals(body.path("digest").asString(""))) throw ProjectError.conflict("预检摘要不符，请重新预检。");
        var existing = imported(id);
        if (!existing.isEmpty()) return existing;
        // 项目锁内先重查全部来源，再一次写入；过期计划不可静默跳过或覆盖并发导入。
        boolean stale = db.sql("""
                SELECT EXISTS(SELECT FROM import_plans p JOIN historical_samples h
                  ON h.project_id=p.project_id AND jsonb_exists(p.samples,h.source_id) WHERE p.id=?)
                """).param(id).query(Boolean.class).single();
        if (stale) throw ProjectError.conflict("历史库已有相同来源，请重新预检。");
        int count = db.sql("""
                INSERT INTO historical_samples(id,project_id,plan_id,source_id)
                SELECT gen_random_uuid(),project_id,id,jsonb_object_keys(samples) FROM import_plans WHERE id=?
                """).param(id).update();
        access.audit(actor,null,"HISTORY_IMPORTED",Map.of("plan_id",id,"count",count,"digest",digest));
        return imported(id);
    }

    private List<UUID> imported(UUID id) {
        return db.sql("SELECT id FROM historical_samples WHERE plan_id=? ORDER BY id").param(id).query(UUID.class).list();
    }

    @GetMapping
    Page<Entry> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        access.member(project).requireManager();
        var query = db.sql("""
                SELECT h.id,h.source_id,p.samples->h.source_id->'document'->>'title',p.source_hash
                FROM historical_samples h JOIN import_plans p ON p.id=h.plan_id
                WHERE h.project_id=:project ORDER BY h.imported_at DESC,h.id LIMIT :size OFFSET :skip
                """).param("project",project);
        return page.fetch(query,(r,i) -> new Entry(r.getObject(1,UUID.class),r.getString(2),r.getString(3),r.getString(4)));
    }

    @GetMapping("/{id}")
    JsonNode detail(@PathVariable UUID project, @PathVariable UUID id) {
        access.member(project).requireManager();
        return db.sql("""
                SELECT p.samples->h.source_id FROM historical_samples h JOIN import_plans p ON p.id=h.plan_id
                WHERE h.project_id=? AND h.id=?
                """).param(project).param(id).query((r,i) -> json.readTree(r.getString(1)))
                .optional().orElseThrow(ProjectError::missing);
    }
}
