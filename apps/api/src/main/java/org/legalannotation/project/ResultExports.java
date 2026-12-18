package org.legalannotation.project;

import java.time.Instant;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.FinalResults.Result;

@Service
class ResultExports {
    record Entry(UUID result_id, UUID work_item_id, String title, int version_no, Instant signed_at) {}
    record Export(String export_version, Result result, Documents.Document document, GuideSummary guide,
                  UUID segment_set_id, List<UUID> source_submission_ids, JsonNode graph, JsonNode layout, JsonNode source_map) {}
    private record Snapshot(JsonNode graph, JsonNode layout, JsonNode mapping, GuideSummary guide) {}
    private record Source(UUID submission, UUID segments) {}

    private final JdbcClient db;
    private final ObjectMapper json;
    private final Documents documents;
    private final ProjectAccess access;
    private final FinalResults results;

    ResultExports(JdbcClient db, ObjectMapper json, Documents documents, ProjectAccess access, FinalResults results) {
        this.db = db;
        this.json = json;
        this.documents = documents;
        this.access = access;
        this.results = results;
    }

    Page<Entry> list(Actor actor, PageQuery page) {
        actor.requireExport();
        return signed(actor,page);
    }

    Page<Entry> exampleSources(Actor actor, PageQuery page) {
        actor.requirePublisher();
        return signed(actor,page);
    }

    private Page<Entry> signed(Actor actor, PageQuery page) {
        var query = db.sql("""
                SELECT f.id,f.work_item_id,d.title,v.version_no,f.signed_at
                FROM final_results f
                JOIN document_versions v ON v.project_id=f.project_id AND v.id=(f.graph->>'document_version_id')::uuid
                JOIN documents d ON d.id=v.document_id
                WHERE f.project_id=:project ORDER BY f.signed_at DESC,f.id LIMIT :size OFFSET :skip
                """).param("project",actor.project());
        return page.fetch(query,(r,i) -> new Entry(r.getObject(1,UUID.class),r.getObject(2,UUID.class),
                r.getString(3),r.getInt(4),r.getTimestamp(5).toInstant()));
    }

    // 下载与撤权使用同一项目锁。先生成完整字节再记录发放，审计不含正文、意见或原始文件。
    byte[] download(Actor actor, Export data, boolean workbook) {
        actor.requireExport();
        var id = data.result().result_id();
        var result = data.result();
        byte[] bytes = workbook ? ResultWorkbook.generate(data) : json.writeValueAsBytes(data);
        access.audit(actor,result.work_item_id(),"RESULT_EXPORTED",Map.of("result_id",id,
                "export_version",workbook ? "xlsx-1.0" : data.export_version(),"size_bytes",bytes.length,
                "sha256",HexFormat.of().formatHex(Receipts.sha256(bytes))));
        return bytes;
    }

    Export snapshot(Actor actor, UUID result) {
        actor.requireExport();
        var data = assemble(actor.project(),results.get(actor,result));
        var body = data.document().text().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        if (!data.document().text_sha256().equals(HexFormat.of().formatHex(Receipts.sha256(body)))) throw incomplete();
        return data;
    }

    private Export assemble(UUID project, Result result) {
        var snapshot = snapshot(project,result.result_id());
        var sources = sources(result);
        var ids = sources.stream().map(Source::submission).toList();
        if (ids.size()!=2 || !sources.getFirst().segments().equals(sources.getLast().segments())) throw incomplete();
        var keys = Set.of(ids.getFirst().toString(),ids.getLast().toString());
        if (!keys.equals(new HashSet<>(snapshot.mapping().propertyNames()))) throw incomplete();
        UUID document = Inputs.id(snapshot.graph().get("document_version_id"));
        return new Export("1.0",result,documents.read(project,document),snapshot.guide(),sources.getFirst().segments(),
                ids,snapshot.graph(),snapshot.layout(),snapshot.mapping());
    }

    // 按签发图里的版本取指南和正文，不跟随文书后来发布的版本，也不读取裁定草稿。
    private Snapshot snapshot(UUID project, UUID id) {
        return db.sql("""
                SELECT f.graph,f.layout,f.source_map,g.id,g.version,encode(g.rules_sha256,'hex')
                FROM final_results f
                JOIN guide_versions g ON g.project_id=f.project_id AND g.id=(f.graph->>'guide_version_id')::uuid
                WHERE f.project_id=? AND f.id=?
                  AND f.content_sha256=sha256(convert_to(jsonb_build_array(f.graph,f.layout,f.source_map)::text,'UTF8'))
                """).param(project).param(id).query((r,i) -> new Snapshot(json.readTree(r.getString(1)),
                        json.readTree(r.getString(2)),json.readTree(r.getString(3)),
                        new GuideSummary(r.getObject(4,UUID.class),r.getString(5),r.getString(6))))
                .optional().orElseThrow(ResultExports::incomplete);
    }

    // 以签发审查绑定的两份提交为准。重交前失效的提交及当前轮次指针都不参与。
    private List<Source> sources(Result result) {
        return db.sql("""
                SELECT i.submission_id,s.id FROM review_inputs i
                JOIN submissions sub ON sub.id=i.submission_id
                JOIN phase_progress p ON p.id=sub.progress_id
                JOIN segment_sets s ON s.id=p.segment_set_id AND s.work_item_id=i.work_item_id
                JOIN assignments a ON a.id=i.assignment_id
                WHERE i.review_id=? AND i.work_item_id=? ORDER BY a.slot
                """).param(result.review_id()).param(result.work_item_id())
                .query((r,i) -> new Source(r.getObject(1,UUID.class),r.getObject(2,UUID.class))).list();
    }

    private static ProjectError incomplete() {
        return new ProjectError(409,"EXPORT_SOURCE_MISMATCH","定稿内容或来源校验失败，未生成文件。");
    }
}
