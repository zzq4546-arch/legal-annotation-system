package org.legalannotation.project;

import java.io.IOException;
import org.springframework.web.multipart.MultipartFile;
import java.util.Map;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import java.time.OffsetDateTime;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/projects/{project}/guides")
class GuideController {
    record Guide(UUID guide_version_id, String version, String rules_sha256, JsonNode rules,
                 OffsetDateTime acknowledged_at) {}

    private final JdbcClient db;
    private final ProjectAccess access;
    private final ObjectMapper json;

    GuideController(JdbcClient db, ProjectAccess access, ObjectMapper json) {
        this.db = db;
        this.access = access;
        this.json = json;
    }

    @GetMapping
    Page<GuideSummary> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        access.member(project);
        var query = db.sql("""
                SELECT id, version, encode(rules_sha256,'hex') AS digest FROM guide_versions
                WHERE project_id=:project AND published_at<=now()
                ORDER BY published_at DESC, id LIMIT :size OFFSET :skip
                """).param("project", project);
        return page.fetch(query, (row, i) -> new GuideSummary(row.getObject("id", UUID.class),
                row.getString("version"), row.getString("digest")));
    }

    @GetMapping("/{id}")
    Guide detail(@PathVariable UUID project, @PathVariable UUID id) {
        return read(access.member(project), id);
    }

    private Guide read(ProjectAccess.Actor actor, UUID id) {
        return db.sql("""
                SELECT g.version, g.rules, encode(g.rules_sha256,'hex') AS digest, a.acknowledged_at
                FROM guide_versions g LEFT JOIN guide_acknowledgements a
                  ON g.id=a.guide_version_id AND a.user_id=?
                WHERE g.project_id=? AND g.id=? AND g.published_at<=now()
                """).param(actor.user()).param(actor.project()).param(id)
                .query((row, i) -> new Guide(id, row.getString("version"), row.getString("digest"),
                        json.readTree(row.getString("rules")), row.getObject("acknowledged_at", OffsetDateTime.class)))
                .optional().orElseThrow(ProjectError::missing);
    }

    @PostMapping("/from-file")
    @Transactional
    ResponseEntity<Guide> upload(@PathVariable UUID project, @RequestParam String version,
                                 @RequestParam MultipartFile file) throws IOException {
        access.member(project).requireManager();
        var source = TextFile.read(file,null);
        String content = Inputs.required(source.text(),100000);
        return save(access.manager(project), Inputs.required(version,80),content,source);
    }

    @PostMapping
    @Transactional
    ResponseEntity<Guide> publish(@PathVariable UUID project, @RequestBody JsonNode input) {
        var actor = access.manager(project);
        Inputs.fields(input, "version", "content");
        var version = Inputs.text(input.get("version"), 80);
        String content = Inputs.text(input.get("content"), 100000);
        return save(actor,version,content,null);
    }

    private ResponseEntity<Guide> save(ProjectAccess.Actor actor, String version, String content, TextFile source) {
        UUID project = actor.project();
        String format = source==null ? null : TextFile.extension(source.filename());
        byte[] bytes = source==null ? null : source.bytes();
        String rules = json.writeValueAsString(Map.of("content", content));
        var created = db.sql("""
                INSERT INTO guide_versions(project_id, version, rules, rules_sha256,source_format,source_bytes,source_sha256)
                VALUES (?, ?, ?::jsonb, sha256(convert_to(?::jsonb::text, 'UTF8')),?,?,sha256(?::bytea))
                ON CONFLICT (project_id,version) DO NOTHING RETURNING id
                """).param(project).param(version).param(rules).param(rules)
                .param(format).param(bytes).param(bytes).query(UUID.class).optional();
        if (created.isEmpty()) return ResponseEntity.ok(checkReplay(actor, version, content, source));
        var guide = read(actor, created.get());
        access.audit(actor, null, "GUIDE_PUBLISHED", Map.of("guide_version_id", guide.guide_version_id()));
        return ResponseEntity.status(201).body(guide);
    }

    private Guide checkReplay(ProjectAccess.Actor actor, String version, String content, TextFile source) {
        String digest = source==null ? null : source.digest();
        UUID id = db.sql("""
                SELECT id FROM guide_versions WHERE project_id=? AND version=?
                AND encode(source_sha256,'hex') IS NOT DISTINCT FROM ?::text
                """).param(actor.project()).param(version).param(digest).query(UUID.class).optional()
                .orElseThrow(() -> ProjectError.conflict("此版本的原件不同，请使用新版本号。"));
        var existing = read(actor, id);
        if (!content.equals(existing.rules().path("content").asString())) {
            throw ProjectError.conflict("此版本已发布，请使用新的版本号。");
        }
        return existing;
    }

    @PutMapping("/{id}/ack")
    @Transactional
    ResponseEntity<Void> acknowledge(@PathVariable UUID project, @PathVariable UUID id) {
        var actor = access.writer(project);
        read(actor, id);
        int inserted = db.sql("""
                INSERT INTO guide_acknowledgements(project_id, guide_version_id, user_id)
                VALUES (?,?,?) ON CONFLICT DO NOTHING
                """).param(project).param(id).param(actor.user()).update();
        if (inserted == 1) access.audit(actor, null, "GUIDE_READ", Map.of("guide_version_id", id));
        return ResponseEntity.noContent().build();
    }
}
