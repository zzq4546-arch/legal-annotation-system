package org.legalannotation.project;

import java.net.URI;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}")
@Transactional
class SubmissionController {
    record Receipt(UUID submission_id, UUID progress_id, long draft_revision, String state,
                   String stage_at_commit, boolean waiting_for_others_at_commit) {}

    private final ProjectAccess access;
    private final Assignments assignments;
    private final DraftStore drafts;
    private final Submissions submissions;
    private final Receipts receipts;
    private final ReviewInputs reviews;

    SubmissionController(ProjectAccess access, Assignments assignments, DraftStore drafts,
                         Submissions submissions, Receipts receipts, ReviewInputs reviews) {
        this.access = access;
        this.assignments = assignments;
        this.drafts = drafts;
        this.submissions = submissions;
        this.receipts = receipts;
        this.reviews = reviews;
    }

    @GetMapping("/submissions/{id}")
    Submissions.Snapshot get(@PathVariable UUID project, @PathVariable UUID id) {
        return submissions.get(access.member(project), id);
    }

    @PostMapping("/assignments/{assignment}/progress/{progress}/submit")
    ResponseEntity<?> submit(@PathVariable UUID project, @PathVariable UUID assignment, @PathVariable UUID progress,
                             @RequestHeader("Idempotency-Key") String key, @RequestBody JsonNode body,
                             HttpServletRequest request) {
        var actor = access.writer(project);
        submissions.requireOwner(actor, assignment);
        Inputs.fields(body,"diagram_confirmed");
        var confirmed = body.get("diagram_confirmed");
        if (!confirmed.isBoolean()) throw ProjectError.malformed();
        var tag = DraftTag.requireExisting(request);
        var operation = receipts.request(actor,"submit/" + assignment + "/" + progress,key,
                Map.of("tag",tag.header(),"diagram",confirmed.asBoolean()));
        var previous = receipts.previous(operation, Receipt.class);
        if (previous.isPresent()) return ResponseEntity.ok(previous.get());

        var task = assignments.forDraft(actor,assignment,progress);
        drafts.identify(actor);
        var draft = drafts.read(progress);
        if (!draft.tag().equals(tag.header())) return DraftController.conflict(draft,"DRAFT_VERSION_CONFLICT");
        validate(task,draft,confirmed.asBoolean());
        var result = save(actor,task,draft);
        receipts.save(operation,result);
        return ResponseEntity.created(URI.create("/api/v1/projects/" + project + "/submissions/"
                + result.submission_id())).body(result);
    }

    private void validate(Assignments.Assignment task, DraftStore.Draft draft, boolean confirmed) {
        if (confirmed != "RELATING".equals(task.my_progress().phase())) {
            throw ProjectError.invalid("仅关系阶段必须核对并确认当前图示。");
        }
        new DraftEdit(draft.graph(),draft.layout()).check(task,true);
    }

    private Receipt save(ProjectAccess.Actor actor, Assignments.Assignment task, DraftStore.Draft draft) {
        UUID submission = submissions.freeze(draft);
        String phase = task.my_progress().phase();
        String stage = reviews.advance(task.work_item_id(),phase);
        var result = new Receipt(submission,draft.progress_id(),draft.revision(),"SUBMITTED",stage,stage.equals(phase));
        access.audit(actor,task.work_item_id(),"PHASE_SUBMITTED",result);
        return result;
    }
}
