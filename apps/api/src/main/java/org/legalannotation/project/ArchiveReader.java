package org.legalannotation.project;

import java.io.*;
import java.nio.*;
import java.util.*;
import java.util.zip.*;
import tools.jackson.databind.*;
import tools.jackson.databind.json.JsonMapper;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.zip.ZipEntry.*;

// 只读内存中的已登记条目。中央目录和本地文件名必须一致，永不按上传路径落盘。
final class ArchiveReader {
    private static final ObjectMapper JSON = JsonMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY,DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private final Map<String,byte[]> files = new LinkedHashMap<>();
    private final Set<String> used = new HashSet<>();

    static String hash(byte[] bytes) {
        return HexFormat.of().formatHex(Receipts.sha256(bytes));
    }

    static void require(boolean ok, String reason) {
        if (!ok) throw ProjectError.invalid(reason);
    }

    static JsonNode parse(byte[] bytes) {
        try {
            var node = JSON.readTree(bytes);
            require(node.isObject(),"JSON 须为对象。");
            return node;
        } catch (tools.jackson.core.JacksonException error) {
            throw ProjectError.invalid("JSON 格式有误或字段重复。");
        }
    }

    JsonNode open(byte[] bytes) {
        try {
            unpack(bytes);
            directory(ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN));
        } catch (IOException | IllegalArgumentException | IndexOutOfBoundsException error) {
            throw ProjectError.invalid("ZIP 不完整或目录损坏。");
        }
        var manifest = json("manifest.json");
        require("1.0".equals(manifest.path("format_version").asString("")),"不支持的 format_version，仅接受 1.0。");
        require("RESEARCH".equals(manifest.path("mode").asString("")),"只接受正式研究包，训练视图无法还原。");
        Inputs.id(manifest.path("archive_id"));
        verify(manifest.path("files"));
        var items = manifest.path("items");
        require(items.isArray() && items.size()>0 && items.size()<=20,"定稿清单须有 1 至 20 项。");
        return manifest;
    }

    private void unpack(byte[] bytes) throws IOException {
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            int remaining = 100*1024*1024;
            for (var entry=zip.getNextEntry(); entry!=null; entry=zip.getNextEntry()) {
                String path = entry.getName();
                require(files.size()<10000,"文件超过 10000 个。");
                require(path.matches("[a-zA-Z0-9_/-]{1,180}[.][a-z0-9]{2,5}") && !path.startsWith("/"),"ZIP 路径不安全。");
                byte[] data = zip.readNBytes(remaining+1);
                remaining -= data.length;
                require(remaining>=0,"解压后超过 100 MiB。");
                require(files.putIfAbsent(path,data)==null,"ZIP 路径重复。");
            }
        }
    }

    private void directory(ByteBuffer data) {
        int end = data.limit()-ENDHDR;
        require(data.getInt(end)==ENDSIG && data.getShort(end+ENDTOT)==files.size(),"ZIP 目录缺失。");
        int pos = data.getInt(end+ENDOFF);
        for (String path : files.keySet()) {
            require(data.getInt(pos)==CENSIG,"ZIP 目录损坏。");
            int size = Short.toUnsignedInt(data.getShort(pos+CENNAM));
            String name = new String(data.array(),pos+CENHDR,size,UTF_8);
            require(name.equals(path),"ZIP 目录路径不一致。");
            pos += CENHDR+size+Short.toUnsignedInt(data.getShort(pos+CENEXT))+Short.toUnsignedInt(data.getShort(pos+CENCOM));
        }
        require(pos==end,"ZIP 目录长度异常。");
    }

    private void verify(JsonNode entries) {
        require(entries.isArray(),"缺少 files 清单。");
        var seen = new HashSet<>(Set.of("manifest.json"));
        for (var entry : entries) {
            String path = Inputs.text(entry.path("path"),200);
            require(seen.add(path) && files.containsKey(path),"重复或缺失文件 "+path);
            byte[] data = files.get(path);
            require(entry.path("size_bytes").asInt(-1)==data.length,"长度不符 "+path);
            require(hash(data).equals(entry.path("sha256").asString("")),"摘要不符 "+path);
        }
        require(seen.equals(files.keySet()),"ZIP 存在未登记文件。");
    }

    void complete() {
        require(used.equals(files.keySet()),"ZIP 内含未引用文件。");
    }

    byte[] file(String path) {
        used.add(path);
        byte[] data = files.get(path);
        require(data!=null && data.length>0,"缺失或空文件 "+path);
        return data;
    }

    JsonNode json(String path) {
        return parse(file(path));
    }

    JsonNode rules(JsonNode guide) {
        String dir = "guides/"+Inputs.id(guide.path("guide_version_id"))+"/";
        byte[] rules = file(dir+"rules.json");
        require(hash(rules).equals(guide.path("rules_sha256").asString("")),"指南规则摘要不符。");
        String source = files.keySet().stream().filter(p -> p.startsWith(dir+"source."))
                .findFirst().orElseThrow(() -> ProjectError.invalid("缺少指南原件。"));
        require(Set.of("txt","docx","pdf").contains(TextFile.extension(source)),"未知指南格式。");
        file(source);
        var result = parse(rules);
        Inputs.text(result.path("content"),100000);
        return result;
    }
}
