package org.legalannotation.project;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class TextFileTest {
    private static MockMultipartFile upload(String value) {
        return new MockMultipartFile("file", "sample.txt", "text/plain", value.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void samePreviewCanHaveDifferentOriginalBytes() throws IOException {
        var file = TextFile.read(upload("\uFEFF甲\r\n乙\r丙"), null);
        var paste = TextFile.read(null, "甲\n乙\n丙");
        assertThat(file.text()).isEqualTo(paste.text());
        assertThat(file.digest()).isNotEqualTo(paste.digest());
        assertThatThrownBy(() -> file.verify(paste.digest(), 0, 1))
                .isInstanceOf(ProjectError.class).hasMessageContaining("预览不一致");
    }

    @Test
    void browserAndJavaAgreeOnHalfOpenRanges() throws IOException {
        var file = TextFile.read(null, "甲🙂𠮷乙");
        assertThat(file.preview().utf16_length()).isEqualTo(6);
        var span = file.verify(file.digest(), 1, 5);
        assertThat(file.text().substring(span.start(), span.end())).isEqualTo("🙂𠮷");
        assertThatThrownBy(() -> file.verify(file.digest(), 2, 5)).hasMessageContaining("切断");
        assertThatThrownBy(() -> file.verify(file.digest(), 0, 4)).hasMessageContaining("切断");
    }

    @Test
    void acceptsExactlyOneSourceAndNonBlankReasoning() throws IOException {
        assertThatThrownBy(() -> TextFile.read(null, null)).isInstanceOf(ProjectError.class);
        assertThatThrownBy(() -> TextFile.read(upload("甲"), "乙")).isInstanceOf(ProjectError.class);
        var file = TextFile.read(null, "甲\n 乙");
        assertThatThrownBy(() -> file.verify(file.digest(), 1, 3)).hasMessageContaining("正文");
    }
}
