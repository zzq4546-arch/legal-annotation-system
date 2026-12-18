package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;

// 定位永远指向初次提取稿，人工校正不能把旧坐标套到一份新正文上。
record Extraction(String parser, String text, List<Location> locations) {
    record Location(String label, int start, int end) {}
    static final int TEXT_LIMIT = 2 * 1024 * 1024;

    String digest() {
        return HexFormat.of().formatHex(Receipts.sha256(text.getBytes(StandardCharsets.UTF_8)));
    }

    static String normalize(String text) {
        if (text.indexOf(0)>=0 || !StandardCharsets.UTF_8.newEncoder().canEncode(text)) {
            throw ProjectError.invalid("提取稿含无效字符，请核对原件。");
        }
        var normalized = text.replace("\r\n","\n").replace('\r','\n');
        if (normalized.getBytes(StandardCharsets.UTF_8).length>TEXT_LIMIT) throw tooLarge();
        return normalized;
    }

    static ProjectError tooLarge() {
        return new ProjectError(413,"UPLOAD_TOO_LARGE","原件、解压内容或正文超过限制，请拆分后重试。");
    }

    static final class Builder {
        private final StringBuilder text = new StringBuilder();
        private final List<Location> locations = new ArrayList<>();

        void add(String label, String part) {
            if (locations.size()>=20000 || text.length()+part.length()>TEXT_LIMIT) throw tooLarge();
            if (!locations.isEmpty()) text.append('\n');
            int start = text.length();
            text.append(normalize(part));
            locations.add(new Location(label,start,text.length()));
        }

        Extraction finish(String parser) {
            return new Extraction(parser,normalize(text.toString()),List.copyOf(locations));
        }
    }
}
