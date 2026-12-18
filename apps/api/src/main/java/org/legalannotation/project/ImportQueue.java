package org.legalannotation.project;

import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

@Repository
class ImportQueue {
    record Lease(UUID id, UUID token, int attempts, String filename, byte[] digest, byte[] bytes) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    ImportQueue(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    // 领取与换票是一条语句。只锁选中的一行，返回后立即释放行锁，解析不占事务。
    Lease claim() {
        return db.sql("""
                WITH candidate AS (
                    SELECT id FROM import_items
                    WHERE (state='QUEUED' AND next_run<=statement_timestamp())
                       OR (state='RUNNING' AND lease_until<=statement_timestamp() AND attempts<4)
                    ORDER BY next_run,id FOR UPDATE SKIP LOCKED LIMIT 1
                )
                UPDATE import_items i SET state='RUNNING',attempts=attempts+1,lease_token=gen_random_uuid(),
                       lease_until=clock_timestamp()+interval '30 seconds',failure=NULL
                FROM candidate c,import_objects o
                WHERE i.id=c.id AND o.project_id=i.project_id AND o.digest=i.object_digest
                RETURNING i.id,i.lease_token,i.attempts,i.filename,i.digest,o.content
                """).query((r,i) -> new Lease(r.getObject(1,UUID.class),r.getObject(2,UUID.class),
                r.getInt(3),r.getString(4),r.getBytes(5),r.getBytes(6))).optional().orElse(null);
    }

    void expire() {
        int expired = db.sql("""
                UPDATE import_items SET state='FAILED',lease_token=NULL,lease_until=NULL,
                    failure='后台解析多次中断，请核对文件后重试。'
                WHERE state='RUNNING' AND attempts=4 AND lease_until<=statement_timestamp()
                """).update();
        if (expired>0) org.slf4j.LoggerFactory.getLogger("operations")
                .warn("event=import_timeout count={}",expired);
    }

    void renew(Lease lease) {
        db.sql("""
                UPDATE import_items SET lease_until=clock_timestamp()+interval '30 seconds'
                WHERE id=? AND lease_token=? AND lease_until>statement_timestamp()
                """).param(lease.id()).param(lease.token()).update();
    }

    private static final String AUTHORIZED = """
            EXISTS (SELECT FROM project_members m JOIN projects p ON p.id=m.project_id
                JOIN users u ON u.id=m.user_id WHERE m.project_id=i.project_id AND m.user_id=i.requested_by
                AND m.active AND m.can_manage AND p.active AND u.enabled)
            """;

    boolean authorized(Lease lease) {
        return db.sql("SELECT " + AUTHORIZED + " FROM import_items i WHERE id=? AND lease_token=?")
                .param(lease.id()).param(lease.token()).query(Boolean.class).optional().orElse(false);
    }

    // 取消、过期或被另一进程接管后，迟到的结果不能再发布。权限变更时丢弃提取稿。
    int complete(Lease lease, Extraction result) {
        return db.sql("""
                UPDATE import_items i SET state='READY',extraction=?::jsonb,lease_token=NULL,lease_until=NULL
                WHERE id=? AND lease_token=? AND lease_until>statement_timestamp() AND
                """+AUTHORIZED).param(json.writeValueAsString(result)).param(lease.id()).param(lease.token()).update();
    }

    void fail(Lease lease, String reason, boolean transientFailure) {
        boolean retry = transientFailure && lease.attempts()<4;
        int changed = db.sql("""
                UPDATE import_items SET state=?,failure=?,lease_token=NULL,lease_until=NULL,
                    next_run=clock_timestamp()+interval '1 second' * power(2,attempts)
                WHERE id=? AND lease_token=? AND lease_until>statement_timestamp()
                """).param(retry ? "QUEUED" : "FAILED").param(reason)
                .param(lease.id()).param(lease.token()).update();
        if (changed>0) org.slf4j.LoggerFactory.getLogger("operations")
                .warn("event=import_error job_id={} retry={}",lease.id(),retry);
    }
}
