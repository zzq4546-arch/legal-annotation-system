package org.legalannotation.project;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import java.util.Set;
import java.util.HashSet;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1/projects/{project}/documents")
class DocumentController {
    private final ProjectAccess access;
    private final Documents documents;

    DocumentController(ProjectAccess access, Documents documents) {
        this.access = access;
        this.documents = documents;
    }

    @GetMapping
    Page<Documents.Summary> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        access.member(project).requireManager();
        return documents.list(project, page);
    }

    @GetMapping("/{version}")
    Documents.Document read(@PathVariable UUID project, @PathVariable UUID version) {
        access.member(project).requireManager();
        return documents.read(project, version);
    }

    @GetMapping("/{version}/extraction")
    Extraction extraction(@PathVariable UUID project, @PathVariable UUID version) {
        access.member(project).requireManager();
        return documents.extraction(project,version);
    }

    @GetMapping("/{version}/original")
    ResponseEntity<byte[]> original(@PathVariable UUID project, @PathVariable UUID version) {
        access.member(project).requireManager();
        return attachment(version,documents.original(project,version));
    }

    static ResponseEntity<byte[]> attachment(UUID version, Documents.Original source) {
        var extension = TextFile.extension(source.filename());
        var name = ContentDisposition.attachment().filename("original-"+version+"."+extension).build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(HttpHeaders.CONTENT_DISPOSITION,name.toString()).body(source.bytes());
    }

    // 避免同名参数或第二份文件被框架静默忽略。上传与粘贴必须二选一。
    static void checkParts(HttpServletRequest request, Set<String> allowed) throws IOException, ServletException {
        if (request.getQueryString()!=null) throw ProjectError.malformed();
        var seen = new HashSet<String>();
        for (var part : request.getParts()) {
            if (!allowed.contains(part.getName()) || !seen.add(part.getName())) throw ProjectError.malformed();
        }
    }

    @PostMapping(value="/preview", consumes="multipart/form-data")
    TextFile.Preview preview(@PathVariable UUID project, HttpServletRequest request,
            @RequestParam(required=false) MultipartFile file,
            @RequestParam(required=false) String text) throws IOException, ServletException {
        access.writer(project).requireManager();
        checkParts(request, Set.of("file","text"));
        var source = TextFile.read(file,text);
        access.writer(project).requireManager();
        return source.preview(documents.duplicate(project,source.bytes()));
    }

    record FreezeForm(MultipartFile file, String text, UUID document_id, String title,
                      String original_sha256, int reasoning_start, int reasoning_end,
                      String case_number, String case_type, String corrected_text, String extraction_sha256) {
        Documents.Confirmation confirm(TextFile source) {
            var range = source.verify(Inputs.required(original_sha256, 64), reasoning_start, reasoning_end);
            return new Documents.Confirmation(document_id, Inputs.required(title, 200), source.filename(),
                    source.digest(), range, optional(case_number), optional(case_type),
                    extractionDigest(source), correctionDigest(source));
        }

        // 同一二进制文件在解析器升级后可能有不同的初稿。旧 TXT 请求不增加指纹字段。
        private String extractionDigest(TextFile source) {
            return TextFile.extension(source.filename()).equals("txt") ? null : source.extraction().digest();
        }

        private String correctionDigest(TextFile source) {
            if (source.text().equals(source.extraction().text())) return null;
            return HexFormat.of().formatHex(Receipts.sha256(source.text().getBytes(StandardCharsets.UTF_8)));
        }

        private String optional(String value) {
            return value == null ? null : Inputs.required(value, 100);
        }
    }

    @PostMapping(consumes="multipart/form-data")
    ResponseEntity<Documents.Document> freeze(@PathVariable UUID project, @ModelAttribute FreezeForm form,
            @RequestHeader("Idempotency-Key") String key, HttpServletRequest http) throws IOException, ServletException {
        access.writer(project).requireManager();
        checkParts(http,Set.of("file","text","title","original_sha256","reasoning_start","reasoning_end",
                "document_id","case_number","case_type","corrected_text","extraction_sha256"));
        var source = TextFile.read(form.file(),form.text()).corrected(form.extraction_sha256(),form.corrected_text());
        return documents.confirm(project,source,form.confirm(source),key);
    }
}
