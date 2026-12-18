package org.legalannotation.project;

import java.time.Instant;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.FinalResults.Result;

@Service
class FileDownloads {
    record Entry(UUID archive_id, UUID result_id, UUID actor_id, Instant occurred_at, String filename,
                 int size_bytes, String sha256) {}
    private final JdbcClient db;
    private final ProjectAccess access;

    FileDownloads(JdbcClient db, ProjectAccess access) {
        this.db = db;
        this.access = access;
    }

    Page<Entry> list(Actor actor, PageQuery page) {
        actor.requireExport();
        return page.fetch(db.sql("""
                SELECT archive_id,result_id,actor_id,occurred_at,filename,size_bytes,encode(digest,'hex')
                FROM file_downloads WHERE project_id=:project
                ORDER BY occurred_at DESC,id LIMIT :size OFFSET :skip
                """).param("project",actor.project()),(r,i) -> new Entry(r.getObject(1,UUID.class),r.getObject(2,UUID.class),
                r.getObject(3,UUID.class),r.getTimestamp(4).toInstant(),r.getString(5),r.getInt(6),r.getString(7)));
    }

    // 图片在事务外渲染。发放时重新加锁核权，记录的是实际响应字节，不接收浏览器上报的摘要。
    @Transactional
    public void record(UUID project, UUID archive, Result result, String filename, byte[] bytes) {
        var actor = access.writer(project);
        actor.requireExport();
        db.sql("""
                INSERT INTO file_downloads(project_id,actor_id,archive_id,work_item_id,result_id,filename,size_bytes,digest)
                VALUES (?,?,?,?,?,?,?,?)
                """).param(project).param(actor.user()).param(archive)
                .param(result==null ? null : result.work_item_id()).param(result==null ? null : result.result_id())
                .param(filename).param(bytes.length).param(Receipts.sha256(bytes)).update();
    }
}
