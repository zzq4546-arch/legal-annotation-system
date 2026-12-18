package org.legalannotation.project;

import java.net.URI;
import java.util.List;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}")
class WorkController {
    private final WorkItems work;
    private final Receipts receipts;
    private final ProjectAccess access;

    WorkController(WorkItems work, Receipts receipts, ProjectAccess access) {
        this.work = work;
        this.receipts = receipts;
        this.access = access;
    }

    @PostMapping("/{kind:tasks|trials}")
    @Transactional
    ResponseEntity<WorkItems.Work> create(@PathVariable UUID project, @PathVariable String kind, @RequestBody JsonNode body,
            @RequestHeader("Idempotency-Key") String key) {
        var manager = access.manager(project);
        boolean trial = kind.equals("trials");
        var task = trial ? WorkItems.Task.trial(body) : WorkItems.Task.parse(body);
        String reason = trial ? Inputs.text(body.get("reason"),500) : null;
        var request = trial ? receipts.request(manager,"trial",key,List.of(task,reason))
                : receipts.request(manager,"task",key,task);
        var previous = receipts.previous(request, WorkItems.Work.class);
        var result = previous.orElseGet(() -> {
            var created = work.create(manager, task,reason);
            receipts.save(request, created);
            return created;
        });
        var location = URI.create("/api/v1/projects/" + project + "/work-items/" + result.work_item_id());
        return ResponseEntity.status(previous.isPresent() ? 200 : 201).location(location).body(result);
    }

    @GetMapping("/work-items")
    Page<WorkItems.Work> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return work.list(access.member(project), page);
    }

    @GetMapping("/work-items/{id}")
    WorkItems.Work detail(@PathVariable UUID project, @PathVariable UUID id) {
        return work.get(access.member(project), id);
    }

    @PostMapping("/work-items/{id}/start")
    @Transactional
    WorkItems.Work start(@PathVariable UUID project, @PathVariable UUID id,
                         @RequestHeader("Idempotency-Key") String key) {
        var manager = access.manager(project);
        var request = receipts.request(manager, "start/" + id, key, id);
        return receipts.previous(request, WorkItems.Work.class).orElseGet(() -> {
            var started = work.start(manager, id);
            receipts.save(request, started);
            return started;
        });
    }

    @GetMapping("/work-items/{id}/slots")
    List<WorkItems.Slot> slots(@PathVariable UUID project, @PathVariable UUID id) {
        return work.slots(access.member(project), id);
    }

    @PostMapping("/work-items/{id}/slots/{assignment}/revoke")
    @Transactional
    ResponseEntity<Void> revoke(@PathVariable UUID project, @PathVariable UUID id,
            @PathVariable UUID assignment, @RequestBody JsonNode input) {
        var manager = access.manager(project);
        Inputs.fields(input,"reason");
        work.revoke(manager, id, assignment, Inputs.text(input.get("reason"), 500));
        return ResponseEntity.noContent().build();
    }
}
