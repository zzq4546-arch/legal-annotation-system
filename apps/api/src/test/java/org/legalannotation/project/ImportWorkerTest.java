package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.legalannotation.project.ImportQueue.Lease;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class ImportWorkerTest {
    private final ImportQueue queue = mock(ImportQueue.class);
    private final ImportWorker worker = new ImportWorker(queue);

    private static Lease lease(String name, byte[] digest) {
        return new Lease(UUID.randomUUID(),UUID.randomUUID(),1,name,digest,bytes());
    }

    private static byte[] bytes() {
        return "案首🙂\r\n本院认为".getBytes(StandardCharsets.UTF_8);
    }

    @Test
    void refusesRevokedManagerBeforeParsing() {
        var lease = lease("test.txt",Receipts.sha256(bytes()));
        worker.process(lease);
        verify(queue).fail(eq(lease),contains("权限"),eq(false));
        verify(queue,never()).complete(any(),any());
    }

    @Test
    void rejectsDigestMismatchAndUnsupportedFormatWithoutAutoRetry() {
        var altered = lease("test.txt",new byte[32]);
        var invalid = lease("test.doc",Receipts.sha256(bytes()));
        when(queue.authorized(any())).thenReturn(true);
        worker.process(altered);
        worker.process(invalid);
        verify(queue).fail(eq(altered),contains("摘要"),eq(false));
        verify(queue).fail(eq(invalid),contains("DOCX"),eq(false));
        verify(queue,never()).complete(any(),any());
    }

    @Test
    void requestsRetryOnTemporaryFailureWithoutExposingInput() {
        var lease = lease("test.txt",Receipts.sha256(bytes()));
        when(queue.authorized(lease)).thenReturn(true);
        when(queue.complete(eq(lease),any())).thenThrow(new IllegalStateException("不可出现在错误提示的原文"));
        worker.process(lease);
        verify(queue).fail(eq(lease),eq("后台处理暂时中断，请稍后重试。"),eq(true));
    }
}
