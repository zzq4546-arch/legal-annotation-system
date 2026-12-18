package org.legalannotation.project;

import java.security.MessageDigest;
import java.time.Instant;
import java.util.concurrent.FutureTask;
import org.legalannotation.project.ImportQueue.Lease;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@EnableScheduling
@ConditionalOnProperty(name="annotation.imports.enabled",matchIfMissing=true)
class ImportWorker {
    private static final String REVOKED = "项目或提交人的管理权限已变更，请由当前负责人重试。";
    private final ImportQueue queue;
    private Lease current;
    private FutureTask<Void> running;
    private Instant nextHeartbeat = Instant.MIN;

    ImportWorker(ImportQueue queue) {
        this.queue = queue;
    }

    // 每个应用实例一次解析一份。调度线程只负责领取和续租，独立线程执行耗时的二进制解析。
    @Scheduled(fixedDelay=500)
    void tick() {
        if (running!=null && !running.isDone()) {
            heartbeat();
            return;
        }
        queue.expire();
        current = queue.claim();
        if (current==null) return;
        var lease = current;
        nextHeartbeat = Instant.now().plusSeconds(5);
        running = new FutureTask<>(() -> { process(lease); return null; });
        Thread.startVirtualThread(running);
    }

    private void heartbeat() {
        if (Instant.now().isBefore(nextHeartbeat)) return;
        queue.renew(current);
        nextHeartbeat = Instant.now().plusSeconds(5);
    }

    void process(Lease lease) {
        try {
            if (!queue.authorized(lease)) {
                queue.fail(lease,REVOKED,false);
                return;
            }
            var extraction = extract(lease);
            if (queue.complete(lease,extraction)==0) queue.fail(lease,REVOKED,false);
        } catch (ProjectError error) {
            queue.fail(lease,error.getMessage(),error.status==503);
        } catch (RuntimeException error) {
            // 不记录原文、文件名或数据库参数。若数据库也不可用，由过期租约恢复。
            queue.fail(lease,"后台处理暂时中断，请稍后重试。",true);
        }
    }

    private Extraction extract(Lease lease) {
        if (!MessageDigest.isEqual(lease.digest(),Receipts.sha256(lease.bytes()))) {
            throw ProjectError.invalid("原件摘要不符，请更换文件。");
        }
        return TextFile.parse(lease.filename(),lease.bytes()).extraction();
    }
}
