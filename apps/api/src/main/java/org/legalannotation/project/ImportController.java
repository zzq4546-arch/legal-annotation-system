package org.legalannotation.project;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import org.legalannotation.project.ImportStore.Source;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}/imports")
class ImportController {
    record Result(UUID batch_id, List<UUID> work_item_ids) {
        Result(UUID batch) { this(batch,List.of()); }
    }

    private final ProjectAccess access;
    private final ImportStore imports;
    private final ImportReview review;
    private final Receipts receipts;

    ImportController(ProjectAccess access, ImportStore imports, ImportReview review, Receipts receipts) {
        this.access = access;
        this.imports = imports;
        this.review = review;
        this.receipts = receipts;
    }

    @GetMapping
    Page<ImportStore.Batch> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        access.member(project).requireManager();
        return imports.list(project,page);
    }

    @GetMapping("/{batch}")
    List<ImportStore.Item> progress(@PathVariable UUID project, @PathVariable UUID batch) {
        access.member(project).requireManager();
        return imports.items(project,batch);
    }

    @GetMapping("/{batch}/failures")
    Page<ImportStore.Failure> failures(@PathVariable UUID project, @PathVariable UUID batch,
                                       @ModelAttribute PageQuery page) {
        access.member(project).requireManager();
        return imports.failures(project,batch,page);
    }

    @GetMapping("/{batch}/items/{item}")
    TextFile.Preview preview(@PathVariable UUID project, @PathVariable UUID batch, @PathVariable UUID item,
                             @RequestParam int revision) {
        access.member(project).requireManager();
        return review.preview(project,batch,item,revision);
    }

    @GetMapping("/{batch}/items/{item}/original")
    ResponseEntity<byte[]> original(@PathVariable UUID project, @PathVariable UUID batch, @PathVariable UUID item,
                                    @RequestParam int revision) {
        access.member(project).requireManager();
        var file = imports.ready(project,batch,item,revision);
        return DocumentController.attachment(item,new Documents.Original(file.filename(),file.bytes()));
    }

    @PostMapping(consumes="multipart/form-data")
    @Transactional
    ResponseEntity<Result> create(@PathVariable UUID project, @RequestParam String name,
            @RequestParam List<MultipartFile> files, @RequestHeader("Idempotency-Key") String key,
            HttpServletRequest request) throws IOException, ServletException {
        var actor = access.manager(project);
        var title = Inputs.required(name,100);
        var sources = uploads(files,request);
        var digest = List.of(title,sources.stream().map(Source::fingerprint).toList());
        return once(actor,"IMPORT_CREATED",key,digest,202,() -> new Result(imports.create(actor,title,sources)));
    }

    private List<Source> uploads(List<MultipartFile> files, HttpServletRequest request)
            throws IOException, ServletException {
        checkBatch(files,request);
        var sources = new ArrayList<Source>();
        long total = 0;
        for (var file : files) {
            total+=file.getSize();
            if (total>50L*1024*1024) throw Extraction.tooLarge();
            sources.add(Source.read(file));
        }
        return sources;
    }

    private void checkBatch(List<MultipartFile> files, HttpServletRequest request) throws IOException, ServletException {
        if (files.isEmpty() || files.size()>20) throw ProjectError.invalid("每批请选择 1 至 20 份文书。");
        if (request.getQueryString()!=null || request.getParts().size()!=files.size()+1) throw ProjectError.malformed();
    }

    @PostMapping(value="/{batch}/retry",consumes="multipart/form-data")
    @Transactional
    ResponseEntity<Result> retry(@PathVariable UUID project, @PathVariable UUID batch,
            @RequestParam UUID item_id, @RequestParam int revision, @RequestParam(required=false) MultipartFile file,
            @RequestHeader("Idempotency-Key") String key, HttpServletRequest request) throws IOException, ServletException {
        var actor = access.manager(project);
        DocumentController.checkParts(request,java.util.Set.of("item_id","revision","file"));
        Source replacement = file==null ? null : Source.read(file);
        var digest = List.of(batch,item_id,revision,replacement==null ? List.of() : replacement.fingerprint());
        return once(actor,"IMPORT_RETRIED",key,digest,202,() -> {
            imports.retry(actor,batch,item_id,revision,replacement);
            return new Result(batch);
        });
    }

    @PostMapping("/{batch}/items/{item}/cancel")
    @Transactional
    ResponseEntity<Result> cancel(@PathVariable UUID project, @PathVariable UUID batch, @PathVariable UUID item,
            @RequestBody JsonNode body, @RequestHeader("Idempotency-Key") String key) {
        var actor = access.manager(project);
        Inputs.fields(body,"revision");
        return once(actor,"IMPORT_CANCELLED",key,List.of(batch,item,body),200,() -> {
            imports.cancel(project,batch,item,ImportReview.revision(body));
            return new Result(batch);
        });
    }

    @PostMapping("/{batch}/items/{item}/confirm")
    @Transactional
    ResponseEntity<Result> confirm(@PathVariable UUID project, @PathVariable UUID batch, @PathVariable UUID item,
            @RequestBody JsonNode body, @RequestHeader("Idempotency-Key") String key) {
        var actor = access.manager(project);
        return once(actor,"IMPORT_CONFIRMED",key,List.of(batch,item,body),201,() -> {
            review.confirm(actor,batch,item,body);
            return new Result(batch);
        });
    }

    @PostMapping("/{batch}/dispatch")
    @Transactional
    ResponseEntity<Result> dispatch(@PathVariable UUID project, @PathVariable UUID batch, @RequestBody JsonNode body,
            @RequestHeader("Idempotency-Key") String key) {
        var actor = access.manager(project);
        return once(actor,"IMPORT_ASSIGNED",key,List.of(batch,body),201,
                () -> new Result(batch,review.dispatch(actor,batch,body)));
    }

    private ResponseEntity<Result> once(Actor actor, String action, String key, Object digest,
                                        int status, Supplier<Result> run) {
        var request = receipts.request(actor,action,key,digest);
        var previous = receipts.previous(request,Result.class);
        if (previous.isPresent()) return ResponseEntity.ok(previous.get());
        var result = run.get();
        receipts.save(request,result);
        if (!"IMPORT_CONFIRMED".equals(action)) access.audit(actor,null,action,Map.of("batch_id",result.batch_id()));
        return ResponseEntity.status(status).body(result);
    }
}
