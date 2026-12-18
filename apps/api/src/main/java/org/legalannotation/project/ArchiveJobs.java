package org.legalannotation.project;

import java.time.Instant;
import java.util.*;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class ArchiveJobs {
    record Request(String mode, String prefix, List<UUID> result_ids) {}

    static Request parse(JsonNode input) {
        Inputs.fields(input,"mode","prefix","result_ids");
        String mode = Inputs.text(input.get("mode"),12);
        if (!Set.of("RESEARCH","TRAINING").contains(mode)) throw ProjectError.malformed();
        return new Request(mode,clean(input.get("prefix")),selection(input.get("result_ids")));
    }

    private static List<UUID> selection(JsonNode values) {
        if (!values.isArray() || values.isEmpty() || values.size()>20) throw ProjectError.invalid("请选择 1 至 20 份定稿。");
        var ids = values.valueStream().map(Inputs::id).toList();
        if (new HashSet<>(ids).size()!=ids.size()) throw ProjectError.invalid("不能重复选择同一定稿。");
        return ids;
    }

    private static String clean(JsonNode value) {
        if (!value.isString() || value.asString().length()>120) throw ProjectError.malformed();
        String safe = value.asString().replaceAll("[^a-zA-Z0-9一-鿿_-]+","-").replaceAll("^-+|-+$","");
        if (safe.isEmpty()) return "archive";
        return safe.substring(0,Math.min(48,safe.length()));
    }

    record Job(UUID id, UUID created_by, Instant created_at, Request request, String state, int progress,
               String failure, Instant finished_at, String sha256, Integer size_bytes, Instant expires_at) {
        String filename() { return request.prefix()+"-"+id+".zip"; }
    }

    private final JdbcClient db;
    private final ProjectAccess access;
    private final FinalResults results;
    private final Receipts receipts;
    private final ObjectMapper json;
    private final int downloadDays;

    ArchiveJobs(JdbcClient db, ProjectAccess access, FinalResults results, Receipts receipts, ObjectMapper json,
                @Value("${annotation.archives.download-days:0}") int downloadDays) {
        if (downloadDays<0) throw new IllegalArgumentException("归档下载有效期不可为负。");
        this.downloadDays = downloadDays;
        this.db = db;
        this.access = access;
        this.results = results;
        this.receipts = receipts;
        this.json = json;
    }

    Job create(Actor actor, String key, Request input) {
        actor.requireExport();
        var request = receipts.request(actor,"ARCHIVE",key,input);
        var previous = receipts.previous(request,UUID.class);
        if (previous.isPresent()) return get(actor,previous.get());
        for (var id : input.result_ids()) results.get(actor,id);
        UUID id = db.sql("""
                INSERT INTO archive_jobs(project_id,created_by,mode,prefix,result_ids)
                VALUES (?,?,?,?,?::jsonb) RETURNING id
                """).param(actor.project()).param(actor.user()).param(input.mode()).param(input.prefix())
                .param(json.writeValueAsString(input.result_ids())).query(UUID.class).single();
        receipts.save(request,id);
        return get(actor,id);
    }

    private static final String SELECT = """
            SELECT id,created_by,created_at,mode,prefix,result_ids,
                   CASE WHEN expires_at<=statement_timestamp() THEN 'EXPIRED' ELSE state END,
                   progress,failure,finished_at,encode(digest,'hex'),octet_length(content),expires_at FROM archive_jobs
            """;

    private Job row(java.sql.ResultSet r, int i) throws java.sql.SQLException {
        var ids = json.readTree(r.getString(6)).valueStream().map(Inputs::id).toList();
        var end = r.getTimestamp(10);
        var expires = r.getTimestamp(13);
        return new Job(r.getObject(1,UUID.class),r.getObject(2,UUID.class),r.getTimestamp(3).toInstant(),
                new Request(r.getString(4),r.getString(5),ids),r.getString(7),r.getInt(8),
                r.getString(9),end==null ? null : end.toInstant(),r.getString(11),r.getObject(12,Integer.class),
                expires==null ? null : expires.toInstant());
    }

    Page<Job> list(Actor actor, PageQuery page) {
        actor.requireExport();
        return page.fetch(db.sql(SELECT+" WHERE project_id=:project ORDER BY created_at DESC,id LIMIT :size OFFSET :skip")
                .param("project",actor.project()),this::row);
    }

    Job get(Actor actor, UUID id) {
        actor.requireExport();
        return db.sql(SELECT+" WHERE project_id=? AND id=?").param(actor.project()).param(id)
                .query(this::row).optional().orElseThrow(ProjectError::missing);
    }

    byte[] bytes(Actor actor, Job job) {
        actor.requireExport();
        return db.sql("""
                SELECT content FROM archive_jobs WHERE project_id=? AND id=? AND state='READY' AND digest=sha256(content)
                    AND (expires_at IS NULL OR expires_at>statement_timestamp())
                """).param(actor.project()).param(job.id()).query((r,i) -> r.getBytes(1)).optional()
                .orElseThrow(() -> ProjectError.conflict("归档未就绪或摘要异常，请重新生成。"));
    }

    record Task(UUID project, UUID id, UUID creator) {}

    // 被中断的作业终止，重试使用新编号。迟到的旧进程无权写入新作业。
    Task claim() {
        int expired = db.sql("""
                UPDATE archive_jobs SET state='FAILED',finished_at=clock_timestamp(),lease_until=NULL,
                    failure='后台任务已中断，请重新生成。'
                WHERE state='RUNNING' AND lease_until<=clock_timestamp()
                """).update();
        if (expired>0) org.slf4j.LoggerFactory.getLogger("operations")
                .warn("event=archive_timeout count={}",expired);
        return db.sql("""
                WITH next_job AS (SELECT id FROM archive_jobs WHERE state='QUEUED'
                    ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
                UPDATE archive_jobs j SET state='RUNNING',lease_until=clock_timestamp()+interval '3 minutes'
                FROM next_job n WHERE j.id=n.id RETURNING j.project_id,j.id,j.created_by
                """).query((r,i) -> new Task(r.getObject(1,UUID.class),r.getObject(2,UUID.class),
                r.getObject(3,UUID.class))).optional().orElse(null);
    }

    void advance(Task task, int count) {
        int updated = db.sql("""
                UPDATE archive_jobs SET progress=?,lease_until=clock_timestamp()+interval '3 minutes'
                WHERE id=? AND state='RUNNING' AND lease_until>clock_timestamp()
                """).param(count).param(task.id()).update();
        if (updated!=1) throw ProjectError.conflict("归档超时，请重新生成。");
    }

    void fail(Task task, String message) {
        int changed = db.sql("""
                UPDATE archive_jobs SET state='FAILED',lease_until=NULL,finished_at=clock_timestamp(),failure=?
                WHERE id=? AND state='RUNNING'
                """).param(message).param(task.id()).update();
        if (changed>0) org.slf4j.LoggerFactory.getLogger("operations")
                .warn("event=archive_error job_id={}",task.id());
    }

    // 发包前与撤权排队。只有正式包可以推动轮次，包、清单与所有轮次同一事务提交。
    @Transactional
    public void complete(Task task, ArchiveZip.Package output) {
        access.lock(task.project());
        var actor = access.exporter(task.project(),task.creator());
        var job = get(actor,task.id());
        int updated = db.sql("""
                UPDATE archive_jobs SET state='READY',lease_until=NULL,finished_at=clock_timestamp(),
                    expires_at=clock_timestamp()+nullif(?::integer,0)*interval '1 day',
                    manifest=?::jsonb,digest=?,content=? WHERE id=? AND state='RUNNING' AND lease_until>clock_timestamp()
                """).param(downloadDays).param(new String(output.manifest(),java.nio.charset.StandardCharsets.UTF_8))
                .param(Receipts.sha256(output.bytes())).param(output.bytes()).param(job.id()).update();
        if (updated!=1) throw ProjectError.conflict("归档超时，请重新生成。");
        if (job.request().mode().equals("RESEARCH")) {
            for (var id : job.request().result_ids()) archive(actor,id,job.id());
        }
    }

    private void archive(Actor actor, UUID result, UUID job) {
        UUID work = results.get(actor,result).work_item_id();
        int count = db.sql("""
                UPDATE work_items SET stage='ARCHIVED' WHERE project_id=? AND id=? AND stage='FINALIZED'
                """).param(actor.project()).param(work).update();
        if (count==1) access.audit(actor,work,"ARCHIVED",Map.of("archive_id",job,"result_id",result));
    }
}
