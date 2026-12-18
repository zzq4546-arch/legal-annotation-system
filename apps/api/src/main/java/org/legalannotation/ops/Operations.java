package org.legalannotation.ops;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@Profile("prod")
@EnableScheduling
class Operations {
    private static final Logger LOG = LoggerFactory.getLogger("operations");
    private final RequestLog requests;
    private final JdbcClient db;
    private final Path logs;
    private final Path marker;

    Operations(RequestLog requests, JdbcClient db,
               @Value("${LAS_LOG_DIR:../../.local/operations}") String logs,
               @Value("${LAS_BACKUP_MARKER:}") String marker) {
        this.requests = requests;
        this.db = db;
        this.logs = Path.of(logs);
        this.marker = marker.isBlank() ? null : Path.of(marker);
    }

    // 备份服务仅在成功校验后更新时间戳。未配置、文件缺失和时钟错误分开报告。
    static String backup(Path marker, Instant now) {
        if (marker==null) return "UNCONFIGURED";
        try {
            if (!Files.isRegularFile(marker)) return "MISSING";
            Duration age = Duration.between(Files.getLastModifiedTime(marker).toInstant(),now);
            if (age.isNegative()) return "CLOCK";
            return age.compareTo(Duration.ofMinutes(15))>0 ? "STALE" : "OK";
        } catch (IOException error) {
            return "UNREADABLE";
        }
    }

    record Queue(long pending, long delayed, long expired) {}

    private Queue jobs() {
        // 仅统计活跃作业。等待重试的导入按 next_run 计算，避免把计划中的重试算成超时。
        return db.sql("""
                WITH jobs AS (
                  SELECT state,next_run,lease_until FROM import_items WHERE state IN ('QUEUED','RUNNING')
                  UNION ALL
                  SELECT state,created_at,lease_until FROM archive_jobs WHERE state IN ('QUEUED','RUNNING')
                )
                SELECT count(*) FILTER (WHERE state='QUEUED'),
                    count(*) FILTER (WHERE state='QUEUED' AND next_run<now()-interval '5 minutes'),
                    count(*) FILTER (WHERE state='RUNNING' AND lease_until<now()) FROM jobs
                """).query((row,i)->new Queue(row.getLong(1),row.getLong(2),row.getLong(3))).single();
    }

    @Scheduled(fixedDelay=60000)
    void sample() {
        Queue queue;
        try {
            queue = jobs();
        } catch (DataAccessException unavailable) {
            queue = new Queue(-1,-1,-1);
        }
        long free = logs.toFile().getUsableSpace()/1048576;
        String backup = backup(marker, Instant.now());
        long failed = requests.saveFailures.sumThenReset();
        long denied = requests.denied.sumThenReset();
        long conflicts = requests.conflicts.sumThenReset();
        long faults = requests.faults.sumThenReset();
        boolean alarm = failed>0 || faults>0 || denied>=10 || conflicts>=5 || free<1024
                || queue.pending()<0 || queue.delayed()>0 || queue.expired()>0 || !backup.equals("OK");
        (alarm ? LOG.atWarn() : LOG.atInfo()).log(
                "event=monitor save_failed={} denied={} conflict={} server_error={} pending={} delayed={} expired={} free_mib={} backup={}",
                failed,denied,conflicts,faults,queue.pending(),queue.delayed(),queue.expired(),free,backup);
    }
}
