package org.legalannotation.project;

import java.net.URI;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}/assignments/{assignment}/progress/{progress}/draft")
@Transactional
class DraftController {
    private static final org.slf4j.Logger SAVE_LOG = LoggerFactory.getLogger("operations");
    private final ProjectAccess access;
    private final Assignments assignments;
    private final DraftStore drafts;

    DraftController(ProjectAccess access, Assignments assignments, DraftStore drafts) {
        this.access = access;
        this.assignments = assignments;
        this.drafts = drafts;
    }

    @GetMapping
    ResponseEntity<DraftStore.Draft> get(@PathVariable UUID project, @PathVariable UUID assignment,
                                         @PathVariable UUID progress) {
        authorize(access.member(project), assignment, progress);
        var current = drafts.read(progress);
        return ResponseEntity.ok().eTag(current.tag()).body(current);
    }

    @PostMapping
    ResponseEntity<?> create(@PathVariable UUID project, @PathVariable UUID assignment,
                             @PathVariable UUID progress, @RequestBody JsonNode body, HttpServletRequest request) {
        long started = System.nanoTime();
        var task = authorize(access.draftWriter(project), assignment, progress);
        DraftTag.requireNew(request);
        var saved = drafts.create(progress, DraftEdit.validate(body, task));
        if (saved.isEmpty()) {
            var latest = drafts.read(progress);
            logSave("create", "conflict", task, progress, latest.revision(), started);
            return conflict(latest, "DRAFT_ALREADY_EXISTS");
        }
        var created = saved.get();
        logSave("create", "created", task, progress, created.revision(), started);
        return ResponseEntity.created(URI.create(request.getRequestURI())).eTag(created.tag()).body(created);
    }

    @PatchMapping
    ResponseEntity<?> update(@PathVariable UUID project, @PathVariable UUID assignment,
                             @PathVariable UUID progress, @RequestBody JsonNode body, HttpServletRequest request) {
        long started = System.nanoTime();
        var task = authorize(access.draftWriter(project), assignment, progress);
        var expected = DraftTag.requireExisting(request);
        var saved = drafts.update(progress, expected, DraftEdit.validate(body, task));
        if (saved.isEmpty()) {
            var latest = drafts.read(progress);
            logSave("update", "conflict", task, progress, latest.revision(), started);
            return conflict(latest, "DRAFT_VERSION_CONFLICT");
        }
        var updated = saved.get();
        logSave("update", "updated", task, progress, updated.revision(), started);
        return ResponseEntity.ok().eTag(updated.tag()).body(updated);
    }

    // 仅记录固定标识、动作、结果与修订号，便于按 request_id 关联请求日志；不记录正文或标签内容。
    private void logSave(String action, String outcome, Assignments.Assignment task, UUID progress, long revision, long started) {
        SAVE_LOG.info("event=draft_save request_id={} action={} outcome={} phase={} assignment={} progress={} revision={} inside_ms={}",
                org.legalannotation.ops.RequestLog.id(), action, outcome, task.my_progress().phase(),
                task.assignment_id(), progress, revision, (System.nanoTime() - started) / 1_000_000);
    }

    // 先检查本人分派及当前尝试，再允许查询草稿是否存在，避免泄露其他人的进度。
    private Assignments.Assignment authorize(ProjectAccess.Actor actor, UUID assignment, UUID progress) {
        var task = assignments.forDraft(actor, assignment, progress);
        drafts.identify(actor);
        return task;
    }

    record Conflict(String code, String message, UUID request_id, String latest_etag, long current_revision) {}

    static ResponseEntity<Conflict> conflict(DraftStore.Draft current, String code) {
        var problem = new Conflict(code, "草稿已在别处更新。", org.legalannotation.ops.RequestLog.id(),
                current.tag(), current.revision());
        return ResponseEntity.status(412).body(problem);
    }
}
