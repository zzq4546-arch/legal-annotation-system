package org.legalannotation.project;

import java.io.IOException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.ObjectMapper;

@Repository
class ImportStore {
    record Batch(UUID batch_id, String name, Instant created_at) {}
    record Failure(UUID item_id, int position, String filename, int revision, int attempt,
                   String reason, Instant occurred_at) {}
    record Item(UUID item_id, int position, String filename, String state, int revision, int attempts,
                String failure, UUID document_version_id, String title, String case_type, UUID work_item_id) {}
    record Source(String name, byte[] bytes, byte[] digest) {
        static Source read(MultipartFile file) throws IOException {
            if (file.getSize()>10L*1024*1024) throw Extraction.tooLarge();
            String name = Inputs.required(file.getOriginalFilename(),255);
            var bytes = file.getBytes();
            return new Source(name,bytes,Receipts.sha256(bytes));
        }

        List<String> fingerprint() {
            return List.of(name,HexFormat.of().formatHex(digest));
        }
    }

    private final JdbcClient db;
    private final ObjectMapper json;

    ImportStore(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    Page<Batch> list(UUID project, PageQuery page) {
        var query = db.sql("""
                SELECT id,name,created_at FROM import_batches WHERE project_id=:project
                ORDER BY created_at DESC,id LIMIT :size OFFSET :skip
                """).param("project",project);
        return page.fetch(query,(r,i) -> new Batch(r.getObject(1,UUID.class),r.getString(2),r.getTimestamp(3).toInstant()));
    }

    Page<Failure> failures(UUID project, UUID batch, PageQuery page) {
        var query = db.sql("""
                SELECT i.id,i.position,f.filename,f.revision,f.attempt,f.reason,f.occurred_at
                FROM import_items i JOIN import_failures f ON f.item_id=i.id
                WHERE i.project_id=:project AND i.batch_id=:batch
                ORDER BY f.occurred_at,f.item_id,f.revision,f.attempt LIMIT :size OFFSET :skip
                """).param("project",project).param("batch",batch);
        return page.fetch(query,(r,i) -> new Failure(r.getObject(1,UUID.class),r.getInt(2),r.getString(3),
                r.getInt(4),r.getInt(5),r.getString(6),r.getTimestamp(7).toInstant()));
    }

    List<Item> items(UUID project, UUID batch) {
        // 进度轮询只读摘要。原件、提取稿与正文仅在打开单项后读取。
        var items = db.sql("""
                SELECT i.id,i.position,i.filename,i.state,i.revision,i.attempts,i.failure,
                    i.document_version_id,d.title,v.metadata->>'case_type',i.work_item_id
                FROM import_items i LEFT JOIN document_versions v ON v.id=i.document_version_id
                LEFT JOIN documents d ON d.id=v.document_id
                WHERE i.project_id=? AND i.batch_id=? ORDER BY i.position
                """).param(project).param(batch).query((r,i) -> new Item(r.getObject(1,UUID.class),r.getInt(2),
                r.getString(3),r.getString(4),r.getInt(5),r.getInt(6),r.getString(7),r.getObject(8,UUID.class),
                r.getString(9),r.getString(10),r.getObject(11,UUID.class))).list();
        if (items.isEmpty()) throw ProjectError.missing();
        return items;
    }

    UUID create(Actor actor, String name, List<Source> files) {
        var batch = db.sql("INSERT INTO import_batches(project_id,created_by,name) VALUES (?,?,?) RETURNING id")
                .param(actor.project()).param(actor.user()).param(name).query(UUID.class).single();
        int position = 0;
        for (var file : files) {
            put(actor.project(),file);
            db.sql("""
                    INSERT INTO import_items(project_id,batch_id,position,filename,digest,object_digest,requested_by)
                    VALUES (?,?,?,?,?,?,?)
                    """).param(actor.project()).param(batch).param(++position).param(file.name())
                    .param(file.digest()).param(file.digest()).param(actor.user()).update();
        }
        return batch;
    }

    private void put(UUID project, Source file) {
        db.sql("INSERT INTO import_objects(project_id,digest,content) VALUES (?,?,?) ON CONFLICT DO NOTHING")
                .param(project).param(file.digest()).param(file.bytes()).update();
    }

    // 与同一项目的入队、重试和冻结共用写锁，最后一个引用释放时才清除暂存原件。
    private void release(UUID project, byte[] digest) {
        db.sql("""
                DELETE FROM import_objects o WHERE project_id=? AND digest=? AND NOT EXISTS
                    (SELECT FROM import_items WHERE project_id=o.project_id AND object_digest=o.digest)
                """).param(project).param(digest).update();
    }

    TextFile ready(UUID project, UUID batch, UUID item, int revision) {
        return db.sql("""
                SELECT i.filename,i.digest,o.content,i.extraction FROM import_items i
                JOIN import_objects o ON o.project_id=i.project_id AND o.digest=i.object_digest
                WHERE i.project_id=? AND i.batch_id=? AND i.id=? AND i.revision=? AND i.state='READY'
                """).param(project).param(batch).param(item).param(revision).query((r,i) -> {
                    var bytes = r.getBytes(3);
                    var digest = r.getBytes(2);
                    if (!MessageDigest.isEqual(digest,Receipts.sha256(bytes))) throw changed();
                    var extraction = json.readValue(r.getString(4),Extraction.class);
                    return new TextFile(r.getString(1),bytes,extraction.text(),HexFormat.of().formatHex(digest),extraction);
                }).optional().orElseThrow(ProjectError::missing);
    }

    void retry(Actor actor, UUID batch, UUID item, int revision, Source file) {
        var old = db.sql("""
                SELECT digest FROM import_items WHERE project_id=? AND batch_id=? AND id=? AND revision=?
                AND state IN ('FAILED','CANCELLED') FOR UPDATE
                """).param(actor.project()).param(batch).param(item).param(revision)
                .query((r,i) -> r.getBytes(1)).optional().orElseThrow(ImportStore::changed);
        if (file!=null) replace(actor.project(),item,file);
        db.sql("""
                UPDATE import_items SET revision=revision+1,attempts=0,state='QUEUED',failure=NULL,
                    requested_by=?,next_run=clock_timestamp() WHERE project_id=? AND id=?
                """).param(actor.user()).param(actor.project()).param(item).update();
        release(actor.project(),old);
    }

    private void replace(UUID project, UUID item, Source file) {
        put(project,file);
        db.sql("UPDATE import_items SET filename=?,digest=?,object_digest=? WHERE project_id=? AND id=?")
                .param(file.name()).param(file.digest()).param(file.digest()).param(project).param(item).update();
    }

    void cancel(UUID project, UUID batch, UUID item, int revision) {
        int count = db.sql("""
                UPDATE import_items SET state='CANCELLED',extraction=NULL,lease_token=NULL,lease_until=NULL,failure=NULL
                WHERE project_id=? AND batch_id=? AND id=? AND revision=? AND state IN ('QUEUED','RUNNING','READY')
                """).param(project).param(batch).param(item).param(revision).update();
        if (count!=1) throw changed();
    }

    void confirm(UUID project, UUID item, UUID version, String digest) {
        int count = db.sql("""
                UPDATE import_items SET state='CONFIRMED',document_version_id=?,object_digest=NULL,extraction=NULL
                WHERE project_id=? AND id=? AND state='READY'
                """).param(version).param(project).param(item).update();
        if (count!=1) throw changed();
        release(project,HexFormat.of().parseHex(digest));
    }

    void assign(UUID project, UUID item, UUID work) {
        int count = db.sql("""
                UPDATE import_items SET state='ASSIGNED',work_item_id=?
                WHERE project_id=? AND id=? AND state='CONFIRMED'
                """).param(work).param(project).param(item).update();
        if (count!=1) throw changed();
    }

    static ProjectError changed() {
        return ProjectError.conflict("文件已变动或当前状态不允许此操作，请刷新批次。");
    }
}
