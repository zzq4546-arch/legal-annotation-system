package org.legalannotation.project;

import java.time.Instant;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.legalannotation.auth.Accounts.Identity;
import org.legalannotation.project.PracticeAttempts.Attempt;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/practice")
class PracticeController {
    record AttemptId(UUID attempt_id) {}
    record Receipt(UUID attempt_id, int attempt_no, Instant submitted_at) {}

    private final PracticeAttempts attempts;

    PracticeController(PracticeAttempts attempts) {
        this.attempts = attempts;
    }

    @PostMapping("/examples/{example}/attempts")
    @Transactional
    ResponseEntity<AttemptId> start(@AuthenticationPrincipal Identity user, @PathVariable UUID example) {
        attempts.identify(user);
        return started(attempts.start(user,attempts.lockSource(user,example)));
    }

    @PostMapping("/attempts/{id}/retry")
    @Transactional
    ResponseEntity<AttemptId> retry(@AuthenticationPrincipal Identity user, @PathVariable UUID id) {
        attempts.identify(user);
        return started(attempts.retry(user,id,attempts.lockAttempt(user,id)));
    }

    private ResponseEntity<AttemptId> started(PracticeAttempts.Started value) {
        return ResponseEntity.status(value.created() ? 201 : 200).body(new AttemptId(value.attempt_id()));
    }

    @GetMapping("/attempts/{id}")
    @Transactional(readOnly=true)
    ResponseEntity<Attempt> read(@AuthenticationPrincipal Identity user, @PathVariable UUID id) {
        attempts.identify(user);
        return response(attempts.load(user,id));
    }

    @PutMapping("/attempts/{id}")
    @Transactional
    ResponseEntity<Attempt> save(@AuthenticationPrincipal Identity user, @PathVariable UUID id,
                                 @RequestBody JsonNode body, HttpServletRequest request) {
        attempts.identify(user);
        var source = attempts.lockAttempt(user,id);
        source.requireOpen();
        var tag = DraftTag.requireExisting(request);
        if (!id.equals(tag.progress())) throw PracticeAttempts.conflict();
        var edit = PracticeEdit.validate(body,source.example());
        source.checkGivenPropositions(edit);
        var mapping = PracticeMapping.derive(source.text(),edit.text());
        return response(attempts.update(user,tag,edit,mapping));
    }

    @PostMapping("/attempts/{id}/submit")
    @Transactional
    ResponseEntity<Receipt> submit(@AuthenticationPrincipal Identity user, @PathVariable UUID id,
                                   @RequestBody JsonNode body, HttpServletRequest request) {
        attempts.identify(user);
        var source = attempts.lockAttempt(user,id);
        var saved = attempts.load(user,id);
        saved.verify(DraftTag.requireExisting(request));
        Inputs.fields(body,"diagram_confirmed");
        if (!body.get("diagram_confirmed").isBoolean() || !body.get("diagram_confirmed").asBoolean()) {
            throw ProjectError.invalid("请先核对本次练习图示。");
        }
        boolean replay = saved.submitted_at()!=null;
        var result = replay ? saved : attempts.submit(user,saved,source);
        return ResponseEntity.status(replay ? 200 : 201)
                .body(new Receipt(id,result.attempt_no(),result.submitted_at()));
    }

    private ResponseEntity<Attempt> response(Attempt attempt) {
        return ResponseEntity.ok().eTag(attempt.tag()).body(attempt);
    }
}
