package org.legalannotation.project;

import java.io.IOException;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.legalannotation.auth.Accounts.Identity;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/personal/documents")
class PersonalController {
    record Document(UUID document_id, String title, long revision) {}
    record Snapshot(UUID document_id, long revision, String text, JsonNode graph, JsonNode layout) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    PersonalController(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    @GetMapping
    @Transactional(readOnly=true)
    Page<Document> list(@AuthenticationPrincipal Identity user, @ModelAttribute PageQuery page) {
        identify(user);
        return page.fetch(db.sql("""
                SELECT id,title,current_revision FROM personal_documents
                ORDER BY updated_at DESC,id LIMIT :size OFFSET :skip
                """), (r,i) -> new Document(r.getObject(1,UUID.class),r.getString(2),r.getLong(3)));
    }

    record Preview(String text) {}

    @PostMapping("/extract")
    Preview extract(@RequestParam("file") MultipartFile file) throws IOException {
        return new Preview(TextFile.parse(file.getOriginalFilename(),file.getBytes()).text());
    }

    @PostMapping
    @Transactional
    ResponseEntity<Document> create(@AuthenticationPrincipal Identity user, @RequestBody JsonNode body) {
        identify(user);
        Inputs.fields(body,"document_id","title","content");
        UUID id = Inputs.id(body.get("document_id"));
        String title = Inputs.text(body.get("title"),100);
        var edit = PracticeEdit.validate(body.get("content"),id);
        int inserted = db.sql("""
                INSERT INTO personal_documents(id,owner_id,title) VALUES (?,?,?) ON CONFLICT (id) DO NOTHING
                """).param(id).param(user.id()).param(title).update();
        if (inserted==1) {
            saveVersion(id,1,edit);
            return ResponseEntity.status(201).body(new Document(id,title,1));
        }
        var existing = document(id);
        var first = snapshot(id,1);
        if (!existing.title().equals(title) || !first.text().equals(edit.text()) ||
                !first.graph().equals(edit.graph()) || !first.layout().equals(edit.layout())) {
            throw ProjectError.conflict("该请求编号已保存了不同的个人文书。");
        }
        return ResponseEntity.ok(existing);
    }

    @GetMapping("/{id}")
    @Transactional(readOnly=true)
    ResponseEntity<Snapshot> read(@AuthenticationPrincipal Identity user, @PathVariable UUID id) {
        identify(user);
        return response(snapshot(id,document(id).revision()));
    }

    @GetMapping("/{id}/versions/{revision}")
    @Transactional(readOnly=true)
    Snapshot readVersion(@AuthenticationPrincipal Identity user, @PathVariable UUID id, @PathVariable long revision) {
        identify(user);
        return snapshot(id,revision);
    }

    @GetMapping(value="/{id}/versions/{revision}/export.xlsx",
            produces="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    @Transactional(readOnly=true)
    ResponseEntity<byte[]> workbook(@AuthenticationPrincipal Identity user, @PathVariable UUID id,
                                    @PathVariable long revision) {
        identify(user);
        var title = document(id).title();
        var file = ResultWorkbook.generatePersonal(title,snapshot(id,revision));
        var name = ContentDisposition.attachment().filename("annotation-"+id+"-r"+revision+".xlsx").build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION,name.toString())
                .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .body(file);
    }

    @PutMapping("/{id}")
    @Transactional
    ResponseEntity<Snapshot> save(@AuthenticationPrincipal Identity user, @PathVariable UUID id,
                                  @RequestBody JsonNode body, HttpServletRequest request) {
        identify(user);
        document(id);
        var tag = DraftTag.requireExisting(request);
        var edit = PracticeEdit.validate(body,id);
        if (!id.equals(tag.progress())) throw stale();
        var next = db.sql("""
                UPDATE personal_documents SET current_revision=current_revision+1,updated_at=clock_timestamp()
                WHERE id=? AND current_revision=? RETURNING current_revision
                """).param(id).param(tag.revision()).query(Long.class).optional().orElseThrow(PersonalController::stale);
        saveVersion(id,next,edit);
        return response(snapshot(id,next));
    }

    private void identify(Identity user) {
        db.sql("SELECT set_config('annotation.personal_owner',?,true)")
                .param(user.id().toString()).query(String.class).single();
    }

    private Document document(UUID id) {
        return db.sql("SELECT id,title,current_revision FROM personal_documents WHERE id=?")
                .param(id).query((r,i) -> new Document(id,r.getString(2),r.getLong(3)))
                .optional().orElseThrow(ProjectError::missing);
    }

    private Snapshot snapshot(UUID id, long revision) {
        return db.sql("""
                SELECT body,graph,layout FROM personal_document_versions WHERE document_id=? AND revision=?
                """).param(id).param(revision).query((r,i) ->
                new Snapshot(id,revision,r.getString(1),json.readTree(r.getString(2)),json.readTree(r.getString(3))))
                .optional().orElseThrow(ProjectError::missing);
    }

    private void saveVersion(UUID id, long revision, PracticeEdit edit) {
        db.sql("""
                INSERT INTO personal_document_versions(document_id,revision,body,graph,layout)
                VALUES (?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))
                """).param(id).param(revision).param(edit.text()).param(edit.graph().toString())
                .param(edit.layout().toString()).update();
    }

    private static ResponseEntity<Snapshot> response(Snapshot saved) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .eTag(new DraftTag(saved.document_id(),saved.revision()).header()).body(saved);
    }

    private static ProjectError stale() {
        return new ProjectError(412,"STALE_DRAFT","个人标注已在其他页面更新，请核对两份草稿。");
    }
}
