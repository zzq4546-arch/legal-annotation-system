package org.legalannotation.project;

import java.io.*;
import java.util.*;
import java.util.zip.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import static org.assertj.core.api.Assertions.*;

class ArchiveReaderTest {
    private byte[] pack(String path,String mode,String version,String hash) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(bytes)) {
            zip.putNextEntry(new ZipEntry(path));
            zip.write(1);
            zip.putNextEntry(new ZipEntry("manifest.json"));
            var entry = new ArchiveZip.FileInfo(path,1,hash);
            zip.write(JsonMapper.builder().build().writeValueAsBytes(Map.of("files",List.of(entry),
                    "archive_id",UUID.randomUUID(),"items",List.of(1),"format_version",version,"mode",mode)));
        }
        return bytes.toByteArray();
    }

    @Test
    void rejectsUnsafeOrUnsupportedPackages() {
        assertThatThrownBy(() -> new ArchiveReader().open(pack("../path.txt","RESEARCH","1.0","")))
                .isInstanceOf(ProjectError.class).hasMessageContaining("路径");
        assertThatThrownBy(() -> new ArchiveReader().open(pack("x.txt","TRAINING","1.0","")))
                .hasMessageContaining("训练");
        assertThatThrownBy(() -> new ArchiveReader().open(pack("x.txt","RESEARCH","1.1","")))
                .hasMessageContaining("format_version");
        assertThatThrownBy(() -> new ArchiveReader().open(pack("x.txt","RESEARCH","1.0","wrong")))
                .hasMessageContaining("摘要不符");
    }

    @Test
    void rejectsTruncatedArchiveAndAmbiguousJson() throws IOException {
        var bytes = pack("x.txt","RESEARCH","1.0",ArchiveReader.hash(new byte[]{1}));
        var reader = new ArchiveReader();
        reader.open(bytes);
        assertThatThrownBy(reader::complete).hasMessageContaining("未引用");
        assertThatThrownBy(() -> new ArchiveReader().open(Arrays.copyOf(bytes,bytes.length-1)))
                .isInstanceOf(ProjectError.class);
        assertThatThrownBy(() -> ArchiveReader.parse("{\"a\":1,\"a\":2}".getBytes()))
                .isInstanceOf(ProjectError.class);
    }
}
