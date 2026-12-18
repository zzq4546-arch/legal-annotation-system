package org.legalannotation.project;

import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/projects/{project}")
class ResultController {
    private final ProjectAccess access;
    private final Finalization service;
    private final FinalResults results;
    private final ResultExports exports;
    private final FileDownloads downloads;
    private final FigureRenderer renderer;

    ResultController(ProjectAccess access, Finalization service, FinalResults results, ResultExports exports,
                     FileDownloads downloads, FigureRenderer renderer) {
        this.downloads = downloads;
        this.renderer = renderer;
        this.exports = exports;
        this.access = access;
        this.service = service;
        this.results = results;
    }

    @PostMapping("/reviews/{id}/finalize")
    ResponseEntity<?> sign(@PathVariable UUID project, @PathVariable UUID id, @RequestBody JsonNode body,
                           @RequestHeader("Idempotency-Key") String key, HttpServletRequest request) {
        String tag = DraftTag.condition(request,"If-Match","If-None-Match");
        try {
            return service.sign(project,id,key,tag,body);
        } catch (DuplicateKeyException race) {
            // 首次事务已经回滚。只重试一次，重新检查权限并在新事务内取回胜出的结果。
            return service.sign(project,id,key,tag,body);
        }
    }

    @GetMapping("/results")
    @Transactional(readOnly=true)
    Page<ResultExports.Entry> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return exports.list(access.member(project),page);
    }

    private static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    @GetMapping(value="/results/{id}/export.xlsx",produces=XLSX)
    @Transactional
    ResponseEntity<byte[]> workbook(@PathVariable UUID project, @PathVariable UUID id, HttpServletRequest request) {
        return file(project,id,request,true);
    }

    @GetMapping(value="/results/{id}/export",produces=MediaType.APPLICATION_JSON_VALUE)
    @Transactional
    ResponseEntity<byte[]> download(@PathVariable UUID project, @PathVariable UUID id, HttpServletRequest request) {
        return file(project,id,request,false);
    }

    private ResponseEntity<byte[]> file(UUID project, UUID id, HttpServletRequest request, boolean workbook) {
        var actor = access.writer(project);
        var name = ContentDisposition.attachment().filename("result-"+id+(workbook ? ".xlsx" : ".json")).build();
        var response = ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .contentType(workbook ? MediaType.parseMediaType(XLSX) : MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CONTENT_DISPOSITION,name.toString());
        // Spring 会将 HEAD 路由到 GET。只探测响应头时核权，不生成文件或记作下载。
        if ("HEAD".equals(request.getMethod())) {
            actor.requireExport();
            results.get(actor,id);
            return response.build();
        }
        var data = exports.snapshot(actor,id);
        byte[] bytes = exports.download(actor,data,workbook);
        downloads.record(project,null,data.result(),name.getFilename(),bytes);
        return response.body(bytes);
    }

    @GetMapping("/results/{id}/figures/{unit}/{format}")
    ResponseEntity<byte[]> figure(@PathVariable UUID project, @PathVariable UUID id, @PathVariable String unit,
                                  @PathVariable String format, HttpServletRequest request) {
        var data = exports.snapshot(access.member(project),id);
        var type = switch (format) {
            case "svg" -> "image/svg+xml";
            case "png" -> "image/png";
            case "jpg" -> "image/jpeg";
            default -> throw ProjectError.missing();
        };
        return picture(data,unit,format,type,project,request);
    }

    private ResponseEntity<byte[]> picture(ResultExports.Export data, String unit, String format, String type,
                                            UUID project, HttpServletRequest request) {
        var name = "result-"+data.result().result_id()+"-"+unit+"."+format;
        if (!unit.equals("all") && !unit.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) throw ProjectError.missing();
        var response = ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.parseMediaType(type))
                .header(HttpHeaders.CONTENT_DISPOSITION,ContentDisposition.attachment().filename(name).build().toString());
        if ("HEAD".equals(request.getMethod())) return response.build();
        byte[] bytes = renderer.single(data,unit,format);
        downloads.record(project,null,data.result(),name,bytes);
        return response.body(bytes);
    }

    @GetMapping("/downloads")
    Page<FileDownloads.Entry> downloads(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        return downloads.list(access.member(project),page);
    }

    @GetMapping("/results/{id}")
    @Transactional(readOnly=true)
    FinalResults.Result get(@PathVariable UUID project, @PathVariable UUID id) {
        return results.get(access.member(project),id);
    }
}
