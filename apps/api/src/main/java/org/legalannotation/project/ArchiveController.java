package org.legalannotation.project;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.legalannotation.project.ArchiveJobs.Job;
import org.springframework.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}")
class ArchiveController {
    private final ProjectAccess access;
    private final ArchiveJobs jobs;
    private final FileDownloads downloads;

    ArchiveController(ProjectAccess access, ArchiveJobs jobs, FileDownloads downloads) {
        this.access = access;
        this.jobs = jobs;
        this.downloads = downloads;
    }

    @PostMapping("/exports")
    @Transactional
    ResponseEntity<Job> create(@PathVariable UUID project, @RequestHeader("Idempotency-Key") String key,
                               @RequestBody JsonNode body) {
        var actor = access.writer(project);
        actor.requireExport();
        return ResponseEntity.accepted().body(jobs.create(actor,key,ArchiveJobs.parse(body)));
    }

    @GetMapping("/exports")
    Page<Job> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return jobs.list(access.member(project),page);
    }

    @GetMapping("/jobs/{id}")
    Job status(@PathVariable UUID project, @PathVariable UUID id) {
        return jobs.get(access.member(project),id);
    }

    @GetMapping("/exports/{id}/download")
    @Transactional
    ResponseEntity<byte[]> download(@PathVariable UUID project, @PathVariable UUID id, HttpServletRequest request) {
        var actor = access.writer(project);
        var job = jobs.get(actor,id);
        if (!job.state().equals("READY")) throw ProjectError.conflict("归档未就绪或已过期，请查看任务状态。");
        var name = ContentDisposition.attachment().filename(job.filename(),StandardCharsets.UTF_8).build();
        var response = ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.parseMediaType("application/zip"))
                .header(HttpHeaders.CONTENT_DISPOSITION,name.toString());
        if ("HEAD".equals(request.getMethod())) return response.build();
        var bytes = jobs.bytes(actor,job);
        downloads.record(project,id,null,job.filename(),bytes);
        return response.body(bytes);
    }
}
