package org.legalannotation.project;

import java.util.UUID;
import java.util.function.BiFunction;
import org.springframework.transaction.annotation.Isolation;
import jakarta.servlet.http.HttpServletRequest;
import tools.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/projects/{project}/reviews/{id}")
@Transactional
class ReviewController {
    private final ProjectAccess access;
    private final Reviews reviews;
    private final ReviewActions actions;
    private final ReviewDrafts drafts;

    private final ExpertLedger ledger;

    ReviewController(ProjectAccess access, Reviews reviews, ReviewActions actions, ReviewDrafts drafts, ExpertLedger ledger) {
        this.ledger = ledger;
        this.drafts = drafts;
        this.actions = actions;
        this.access = access;
        this.reviews = reviews;
    }

    @PostMapping("/complete-trial")
    ResponseEntity<?> completeTrial(@PathVariable UUID project, @PathVariable UUID id,
                                    HttpServletRequest request, @RequestBody JsonNode body) {
        return update(project,id,request,body,(actor,review) -> ResponseEntity.ok(actions.completeTrial(actor,review,body)));
    }

    @PostMapping("/{action:align|return|approve-labels}")
    ResponseEntity<?> decide(@PathVariable UUID project, @PathVariable UUID id,
                             @PathVariable String action, HttpServletRequest request, @RequestBody JsonNode body) {
        return update(project,id,request,body,(actor,review) -> {
            if (action.equals("approve-labels")) return ResponseEntity.ok(actions.approveLabels(actor,review,body));
            if (action.equals("return")) return ResponseEntity.ok(actions.reopen(actor,review,body));
            return ResponseEntity.ok(actions.align(actor,review,body));
        });
    }

    @PostMapping("/{operation:expert-events|confirm-diagram}")
    ResponseEntity<?> record(@PathVariable UUID project, @PathVariable UUID id, @PathVariable String operation,
                             HttpServletRequest request, @RequestBody JsonNode body) {
        return update(project,id,request,body,(actor,review) -> {
            requireFormal(review);
            if (operation.equals("expert-events")) ledger.append(actor,review,body);
            else ledger.confirm(actor,review,body);
            return response(reviews.read(actor,id));
        });
    }

    @PatchMapping("/draft")
    ResponseEntity<?> save(@PathVariable UUID project, @PathVariable UUID id,
                           HttpServletRequest request, @RequestBody JsonNode body) {
        return update(project,id,request,body,(actor,review) -> {
            requireFormal(review);
            drafts.save(actor,review,body);
            return response(reviews.read(actor,id));
        });
    }

    private ResponseEntity<?> update(UUID project, UUID id, HttpServletRequest request, JsonNode body,
            BiFunction<ProjectAccess.Actor, Reviews.Review, ResponseEntity<?>> operation) {
        var actor = access.writer(project);
        var review = reviews.read(actor,id);
        String tag = DraftTag.condition(request,"If-Match","If-None-Match");
        if (!review.tag().equals(tag)) {
            return ResponseEntity.status(412).body(new DraftController.Conflict("REVIEW_VERSION_CONFLICT",
                    "审查已变更，请刷新后重新核对。",org.legalannotation.ops.RequestLog.id(),review.tag(),review.revision()));
        }
        actions.requireCurrent(review,body);
        return operation.apply(actor,review);
    }

    private void requireFormal(Reviews.Review review) {
        if (review.trial_reason()!=null) throw ProjectError.conflict("单人试标只记录校准意见。");
    }

    @GetMapping
    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    ResponseEntity<Reviews.Review> get(@PathVariable UUID project, @PathVariable UUID id) {
        return response(reviews.read(access.member(project),id));
    }

    private ResponseEntity<Reviews.Review> response(Reviews.Review review) {
        return ResponseEntity.ok().eTag(review.tag()).body(review);
    }
}
