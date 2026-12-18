package org.legalannotation.project;

import java.util.UUID;
import org.legalannotation.auth.Accounts.Identity;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1")
class PracticeFeedbackController {
    private final PracticeAttempts attempts;
    private final PracticeFeedback feedback;
    private final ProjectAccess access;

    PracticeFeedbackController(PracticeAttempts attempts, PracticeFeedback feedback, ProjectAccess access) {
        this.attempts = attempts;
        this.feedback = feedback;
        this.access = access;
    }

    @GetMapping("/practice/examples/{example}/history")
    @Transactional(readOnly=true)
    Page<PracticeFeedback.Entry> history(@AuthenticationPrincipal Identity user, @PathVariable UUID example,
                                         @ModelAttribute PageQuery page) {
        attempts.identify(user);
        return feedback.history(user,example,page);
    }

    @GetMapping("/practice/attempts/{id}/feedback")
    @Transactional(readOnly=true)
    PracticeFeedback.Feedback read(@AuthenticationPrincipal Identity user, @PathVariable UUID id) {
        attempts.identify(user);
        return feedback.detail(id,false);
    }

    @PostMapping("/practice/attempts/{id}/review-requests")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    void request(@AuthenticationPrincipal Identity user, @PathVariable UUID id, @RequestBody JsonNode body,
                 @RequestHeader("Idempotency-Key") UUID key) {
        attempts.identify(user);
        attempts.lockAttempt(user,id);
        feedback.addMessage(id,user.id(),key,"REVIEW_REQUEST",body);
    }

    @GetMapping("/projects/{project}/examples/{example}/submissions")
    @Transactional(readOnly=true)
    Page<PracticeFeedback.Student> list(@PathVariable UUID project, @PathVariable UUID example,
                                        @ModelAttribute PageQuery page) {
        feedback.identifyTeacher(access.member(project));
        return feedback.submissions(example,page);
    }

    @GetMapping("/projects/{project}/practice-submissions/{id}")
    @Transactional(readOnly=true)
    PracticeFeedback.Feedback review(@PathVariable UUID project, @PathVariable UUID id) {
        feedback.identifyTeacher(access.member(project));
        return feedback.detail(id,true);
    }

    @PostMapping("/projects/{project}/practice-submissions/{id}/notes")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    void note(@PathVariable UUID project, @PathVariable UUID id, @RequestBody JsonNode body,
              @RequestHeader("Idempotency-Key") UUID key) {
        var actor = access.writer(project);
        feedback.identifyTeacher(actor);
        feedback.addMessage(id,actor.user(),key,"TEACHER_NOTE",body);
    }
}
