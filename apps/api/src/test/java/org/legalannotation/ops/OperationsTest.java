package org.legalannotation.ops;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.assertj.core.api.Assertions.assertThat;

class OperationsTest {
    @Test
    void classifiesWrappedFailuresWithoutExposingMessages() {
        var busy = new java.sql.SQLTransientConnectionException("private connection details");
        assertThat(RequestLog.category(new jakarta.servlet.ServletException(
                new org.springframework.transaction.CannotCreateTransactionException("private", busy))))
                .isEqualTo("DB_CONNECTION_BUSY");
        assertThat(RequestLog.category(new java.sql.SQLTimeoutException())).isEqualTo("DB_TIMEOUT");
        assertThat(RequestLog.category(new java.sql.SQLException())).isEqualTo("DATABASE");
        assertThat(RequestLog.category(new IOException("private file"))).isEqualTo("IO");
        assertThat(RequestLog.category(new IllegalStateException("private data"))).isEqualTo("OTHER");
    }

    @Test
    void checksMarkerWithoutReadingData(@TempDir Path dir) throws IOException {
        var marker = dir.resolve("verified");
        var now = Instant.parse("2026-12-14T12:00:00Z");
        assertThat(Operations.backup(null, now)).isEqualTo("UNCONFIGURED");
        assertThat(Operations.backup(marker, now)).isEqualTo("MISSING");
        Files.createFile(marker);
        Files.setLastModifiedTime(marker,FileTime.from(now));
        assertThat(Operations.backup(marker,now.plusSeconds(900))).isEqualTo("OK");
        assertThat(Operations.backup(marker,now.plusSeconds(901))).isEqualTo("STALE");
        assertThat(Operations.backup(marker,now.minusSeconds(1))).isEqualTo("CLOCK");
    }

    @Test
    void countsFailuresWithoutCountingAnonymousSessionChecks() {
        var logs = new RequestLog();
        logs.record("API",401);
        logs.record("AUTH",401);
        logs.record("SAVE",412);
        logs.record("SAVE",503);
        logs.record("API",403);
        logs.record("SAVE",200);
        assertThat(logs.saveFailures.sum()).isEqualTo(2);
        assertThat(logs.faults.sum()).isEqualTo(1);
        assertThat(logs.denied.sum()).isEqualTo(2);
        assertThat(logs.conflicts.sum()).isEqualTo(1);
    }
}
