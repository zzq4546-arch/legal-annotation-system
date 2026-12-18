package org.legalannotation.project;

import java.io.*;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import tools.jackson.databind.ObjectMapper;

// 整包校验通过前不发布。路径只由程序常量、UUID 和受限的扩展名组成。
final class ArchiveZip implements AutoCloseable {
    record FileInfo(String path, int size_bytes, String sha256) {}
    record Package(byte[] bytes, byte[] manifest) {}
    private final ObjectMapper json;
    private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
    private final ZipOutputStream zip = new ZipOutputStream(buffer);
    private final List<FileInfo> files = new ArrayList<>();
    private long total;

    ArchiveZip(ObjectMapper json) { this.json = json; }

    void json(String path, Object value) throws IOException {
        put(path,json.writeValueAsBytes(value));
    }

    void put(String path, byte[] bytes) throws IOException {
        entry(path,bytes);
        files.add(new FileInfo(path,bytes.length,HexFormat.of().formatHex(Receipts.sha256(bytes))));
    }

    private void entry(String path, byte[] bytes) throws IOException {
        total += bytes.length;
        if (total>100L*1024*1024 || files.size()>=10000) {
            throw ProjectError.invalid("归档未压缩内容超过 100 MiB 或 10000 个文件，请减少定稿数量。");
        }
        var entry = new ZipEntry(path);
        entry.setTimeLocal(java.time.LocalDateTime.of(2000,1,1,0,0));
        zip.putNextEntry(entry);
        zip.write(bytes);
        zip.closeEntry();
    }

    Package finish(Map<String,Object> header) throws IOException {
        header.put("files",files);
        var manifest = json.writeValueAsBytes(header);
        entry("manifest.json",manifest);
        zip.finish();
        return new Package(buffer.toByteArray(),manifest);
    }

    @Override public void close() throws IOException { zip.close(); }
}
