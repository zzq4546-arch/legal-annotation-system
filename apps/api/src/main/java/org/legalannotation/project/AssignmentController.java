package org.legalannotation.project;

import java.util.UUID;
import org.legalannotation.project.Assignments.Assignment;
import org.legalannotation.project.Assignments.Summary;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/projects/{project}/assignments")
class AssignmentController {
    private final ProjectAccess access;
    private final Assignments assignments;

    AssignmentController(ProjectAccess access, Assignments assignments) {
        this.access = access;
        this.assignments = assignments;
    }

    @GetMapping
    Page<Summary> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return assignments.list(access.member(project), page);
    }

    @GetMapping("/{id}")
    Assignment detail(@PathVariable UUID project, @PathVariable UUID id) {
        return assignments.open(access.member(project), id, false);
    }

    @PostMapping("/{id}/claim")
    @Transactional
    Assignment claim(@PathVariable UUID project, @PathVariable UUID id) {
        return assignments.open(access.writer(project), id, true);
    }

    @PostMapping("/next")
    @Transactional
    Assignment next(@PathVariable UUID project) {
        return assignments.next(access.writer(project));
    }
}
