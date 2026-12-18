package org.legalannotation.project;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.FutureTask;
import org.legalannotation.project.ArchiveJobs.Job;
import org.legalannotation.project.ArchiveJobs.Task;
import org.legalannotation.project.ResultExports.Export;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
@EnableScheduling
@ConditionalOnProperty(name="annotation.archives.enabled",matchIfMissing=true)
class ArchiveWorker {
    private final ArchiveJobs jobs;
    private final ProjectAccess access;
    private final ResultExports exports;
    private final ObjectMapper json;
    private final JdbcClient db;
    private final FigureRenderer figures;
    private FutureTask<Void> running;

    ArchiveWorker(ArchiveJobs jobs, ProjectAccess access, ResultExports exports, ObjectMapper json,
                  JdbcClient db, FigureRenderer figures) {
        this.jobs = jobs;
        this.access = access;
        this.exports = exports;
        this.json = json;
        this.db = db;
        this.figures = figures;
    }

    @Scheduled(fixedDelay=1000)
    void tick() {
        if (running!=null && !running.isDone()) return;
        var task = jobs.claim();
        if (task==null) return;
        running = new FutureTask<>(() -> { process(task); return null; });
        Thread.startVirtualThread(running);
    }

    void process(Task task) {
        try (var zip = new ArchiveZip(json)) {
            var actor = access.exporter(task.project(),task.creator());
            var job = jobs.get(actor,task.id());
            jobs.complete(task,build(task,job,zip));
        } catch (ProjectError error) {
            jobs.fail(task,error.status==403 ? "生成者导出权限已失效，请由有权限的成员重新生成。" : error.getMessage());
        } catch (IOException | RuntimeException failure) {
            // 禁止把内部异常、原文或 SQL 参数写进项目可见的失败原因。
            jobs.fail(task,"归档生成中断，请核对服务状态后重新生成。");
        }
    }

    private ArchiveZip.Package build(Task task, Job job, ArchiveZip zip) throws IOException {
        var header = new LinkedHashMap<String,Object>();
        boolean research = job.request().mode().equals("RESEARCH");
        header.put("format_version","1.0");
        header.put("software_version","M4-08");
        header.put("mode",job.request().mode());
        if (research) header.putAll(Map.of("archive_id",job.id(),"created_by",job.created_by(),"created_at",job.created_at()));
        else header.put("dataset_version",UUID.randomUUID());
        var items = new ArrayList<Object>();
        var guides = new LinkedHashMap<UUID,UUID>();
        for (var id : job.request().result_ids()) {
            var actor = access.exporter(task.project(),task.creator());
            var data = exports.snapshot(actor,id);
            var guide = data.guide().guide_version_id();
            if (research) {
                if (guides.putIfAbsent(guide,guide)==null) guide(zip,task.project(),data.guide());
                items.add(research(zip,data));
            } else {
                items.add(training(zip,data,guides.computeIfAbsent(guide,k -> UUID.randomUUID())));
            }
            jobs.advance(task,items.size());
        }
        header.put("items",items);
        return zip.finish(header);
    }

    private Object training(ArchiveZip zip, Export data, UUID guide) throws IOException {
        var doc = data.document();
        var view = TrainingView.create(data.graph(),doc.text(),doc.reasoning_span(),guide);
        var id = view.document_version_id();
        zip.json("items/"+id+"/training.json",view);
        return Map.of("document_version_id",id,"guide_version_id",guide,"mask_version","structure-1");
    }

    private Object research(ArchiveZip zip, Export data) throws IOException {
        var result = data.result();
        var id = result.result_id();
        String path = "items/"+id+"/";
        var edit = new DraftEdit(data.graph(),data.layout());
        edit.checkSource(data.document().document_version_id(),data.guide().guide_version_id());
        edit.checkRanges(data.document().text(),data.document().reasoning_span(),false);
        edit.requireCoverage(data.document().text(),data.document().reasoning_span());
        RelationRules.validate(data.graph(),data.graph());
        DiagramRules.check(data.graph(),data.layout(),true);
        zip.json(path+"document.json",data.document());
        zip.json(path+"graph.json",data.graph());
        zip.json(path+"layout.json",data.layout());
        zip.json(path+"result.json",summary(data));
        zip.put(path+"data.xlsx",ResultWorkbook.generate(data));
        figures.all(data,(name,bytes) -> zip.put(path+"figures/"+name,bytes));
        return Map.of("result_id",id,"document_version_id",data.document().document_version_id(),
                "guide",data.guide(),"diagram_version","1.0");
    }

    private Object summary(Export data) {
        var metric = db.sql("""
                SELECT m.metric_version,m.matched,m.denominator,m.passes FROM segmentation_metrics m
                JOIN segment_sets s ON s.review_id=m.review_id WHERE s.id=? AND s.work_item_id=?
                """).param(data.segment_set_id()).param(data.result().work_item_id()).query().singleRow();
        var counts = db.sql("""
                SELECT count(*) AS issue_count,count(*) FILTER (WHERE resolved) AS resolved_count
                FROM review_issues WHERE review_id=?
                """).param(data.result().review_id()).query().singleRow();
        var digests = db.sql("""
                SELECT s.id::text AS submission_id,encode(s.content_sha256,'hex') AS sha256 FROM submissions s
                JOIN review_inputs i ON i.submission_id=s.id JOIN assignments a ON a.id=i.assignment_id
                WHERE i.review_id=? ORDER BY a.slot
                """).param(data.result().review_id()).query().listOfRows();
        return Map.of("result",data.result(),"guide",data.guide(),"segment_set_id",data.segment_set_id(),
                "source_submission_ids",data.source_submission_ids(),"source_map",data.source_map(),
                "sources",digests,"segmentation_metric",metric,"review_summary",counts,"export_version",data.export_version());
    }

    // 直接使用发布时参与哈希计算的 PostgreSQL JSONB 文本，避免二次序列化改变空格和键序。
    private void guide(ArchiveZip zip, UUID project, GuideSummary guide) throws IOException {
        var source = db.sql("""
                SELECT convert_to(rules::text,'UTF8'),coalesce(source_format,'txt'),
                    coalesce(source_bytes,convert_to(rules->>'content','UTF8')) FROM guide_versions
                WHERE project_id=? AND id=? AND rules_sha256=sha256(convert_to(rules::text,'UTF8'))
                  AND (source_bytes IS NULL OR source_sha256=sha256(source_bytes))
                """).param(project).param(guide.guide_version_id())
                .query((r,i) -> new GuideFiles(r.getBytes(1),r.getString(2),r.getBytes(3)))
                .optional().orElseThrow(() -> ProjectError.conflict("指南或原件摘要不符。"));
        if (source.bytes()==null) throw ProjectError.conflict("指南缺少原件和发布正文。");
        String path = "guides/"+guide.guide_version_id()+"/";
        zip.put(path+"rules.json",source.rules());
        zip.put(path+"source."+source.format(),source.bytes());
    }

    private record GuideFiles(byte[] rules, String format, byte[] bytes) {}
}
