package org.legalannotation.project;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.http.ResponseEntity;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HexFormat;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class Documents {
    record Summary(UUID document_id, UUID document_version_id, int version_no, String title) {}
    record Document(UUID document_id, UUID document_version_id, int version_no, String title,
                    String original_sha256, String text_sha256, String text, TextFile.Span reasoning_span,
                    String offset_unit, JsonNode metadata) {}
    record Confirmation(UUID document, String title, String filename, String digest, TextFile.Span span,
                        String caseNumber, String caseType,
                        @JsonInclude(JsonInclude.Include.NON_NULL) String extractionSha256,
                        @JsonInclude(JsonInclude.Include.NON_NULL) String correctedSha256) {}
    record Original(String filename, byte[] bytes) {}

    private final ProjectAccess access;
    private final Receipts receipts;
    private final JdbcClient db;
    private final ObjectMapper json;

    Documents(JdbcClient db, ObjectMapper json, ProjectAccess access, Receipts receipts) {
        this.access = access;
        this.receipts = receipts;
        this.db = db;
        this.json = json;
    }

    Page<Summary> list(UUID project, PageQuery page) {
        var query = db.sql("""
                SELECT v.document_id,v.id,v.version_no,d.title FROM document_versions v
                JOIN documents d ON d.id=v.document_id
                WHERE v.project_id=:project ORDER BY v.confirmed_at DESC,v.id LIMIT :size OFFSET :skip
                """).param("project", project);
        return page.fetch(query, (row,i) -> new Summary(row.getObject("document_id",UUID.class),
                row.getObject("id",UUID.class),row.getInt("version_no"),row.getString("title")));
    }

    Summary duplicate(UUID project, byte[] bytes) {
        return db.sql("""
                SELECT v.document_id,v.id,v.version_no,d.title FROM document_versions v
                JOIN documents d ON d.id=v.document_id WHERE v.project_id=? AND v.original_sha256=?
                ORDER BY v.confirmed_at DESC,v.id LIMIT 1
                """).param(project).param(Receipts.sha256(bytes)).query((r,i) -> new Summary(r.getObject(1,UUID.class),
                r.getObject(2,UUID.class),r.getInt(3),r.getString(4))).optional().orElse(null);
    }

    Original original(UUID project, UUID id) {
        return db.sql("""
                SELECT original_filename,original_bytes,original_sha256 FROM document_versions WHERE project_id=? AND id=?
                """).param(project).param(id).query((r,i) -> {
                    var bytes = r.getBytes(2);
                    if (!MessageDigest.isEqual(Receipts.sha256(bytes),r.getBytes(3))) {
                        throw ProjectError.conflict("存储原件的摘要不一致，请联系管理员。");
                    }
                    return new Original(r.getString(1),bytes);
                }).optional().orElseThrow(ProjectError::missing);
    }

    Extraction extraction(UUID project, UUID id) {
        return db.sql("SELECT extraction,body FROM document_versions WHERE project_id=? AND id=?")
                .param(project).param(id).query((r,i) -> r.getString(1)==null
                        ? new Extraction("UTF-8 / 旧版",r.getString(2),java.util.List.of())
                        : json.readValue(r.getString(1),Extraction.class))
                .optional().orElseThrow(ProjectError::missing);
    }

    Document read(UUID project, UUID id) {
        return db.sql("""
                SELECT v.id,v.document_id,v.version_no,d.title,v.original_sha256,v.body_sha256,v.body,
                       v.reasoning_start,v.reasoning_end,v.metadata
                FROM document_versions v JOIN documents d ON d.id=v.document_id
                WHERE v.project_id=? AND v.id=?
                """).param(project).param(id).query(this::document).optional().orElseThrow(ProjectError::missing);
    }

    private Document document(ResultSet row, int index) throws SQLException {
        var span = new TextFile.Span(row.getInt("reasoning_start"), row.getInt("reasoning_end"));
        var hex = HexFormat.of();
        return new Document(row.getObject("document_id", UUID.class), row.getObject("id", UUID.class),
                row.getInt("version_no"), row.getString("title"),
                hex.formatHex(row.getBytes("original_sha256")), hex.formatHex(row.getBytes("body_sha256")),
                row.getString("body"), span, "utf16", json.readTree(row.getString("metadata")));
    }

    // 解析在事务外完成。写入前重新核权，避免等待解析期间的撤权失效。
    @Transactional
    ResponseEntity<Document> confirm(UUID project, TextFile source, Confirmation input, String key) {
        var actor = access.manager(project);
        var request = receipts.request(actor,"freeze",key,input);
        var existing = receipts.previous(request,UUID.class);
        if (existing.isPresent()) return ResponseEntity.ok(read(project,existing.get()));
        var version = freeze(actor,source,input);
        receipts.save(request,version);
        access.audit(actor,null,"DOCUMENT_FROZEN",Map.of("document_version_id",version));
        return ResponseEntity.status(201).body(read(project,version));
    }

    // 调用前已取得项目写锁。新版本只追加一行，任何旧轮次仍指向原来的 version_id。
    UUID freeze(ProjectAccess.Actor actor, TextFile file, Confirmation input) {
        var project = actor.project();
        UUID document = input.document();
        if (document == null) {
            document = db.sql("INSERT INTO documents(project_id,title) VALUES (?,?) RETURNING id")
                    .param(project).param(input.title()).query(UUID.class).single();
        } else {
            var title = db.sql("SELECT title FROM documents WHERE project_id=? AND id=?")
                    .param(project).param(document).query(String.class).optional().orElseThrow(ProjectError::missing);
            if (!title.equals(input.title())) throw ProjectError.invalid("追加版本时请保留原文书标题。");
        }

        var metadata = json.createObjectNode();
        if (input.caseNumber() != null) metadata.put("case_number", input.caseNumber());
        if (input.caseType() != null) metadata.put("case_type", input.caseType());
        return db.sql("""
                INSERT INTO document_versions(project_id,document_id,version_no,original_filename,
                    original_bytes,original_sha256,body,body_sha256,reasoning_start,reasoning_end,metadata,confirmed_by,extraction)
                SELECT ?,?,coalesce(max(version_no),0)+1,?,?,?,?,?,?,?,?::jsonb,?,?::jsonb
                FROM document_versions WHERE document_id=? RETURNING id
                """).param(project).param(document).param(input.filename()).param(file.bytes())
                .param(HexFormat.of().parseHex(input.digest())).param(file.text())
                .param(Receipts.sha256(file.text().getBytes(StandardCharsets.UTF_8)))
                .param(input.span().start()).param(input.span().end()).param(metadata.toString())
                .param(actor.user()).param(json.writeValueAsString(file.extraction())).param(document).query(UUID.class).single();
    }
}
