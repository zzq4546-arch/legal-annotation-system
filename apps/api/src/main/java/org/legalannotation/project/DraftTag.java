package org.legalannotation.project;

import java.util.Collections;
import java.util.UUID;
import java.util.regex.Pattern;
import jakarta.servlet.http.HttpServletRequest;

// 完整版本号由尝试和修订共同决定。即使两份草稿同为第 1 版，也不能互用。
record DraftTag(UUID progress, long revision) {
    private static final Pattern FORMAT = Pattern.compile(
            "\"draft-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})-r([1-9][0-9]*)\"");

    String header() {
        return "\"draft-" + progress + "-r" + revision + "\"";
    }

    static void requireNew(HttpServletRequest request) {
        if (!"*".equals(condition(request, "If-None-Match", "If-Match"))) throw invalid();
    }

    static DraftTag requireExisting(HttpServletRequest request) {
        var match = FORMAT.matcher(condition(request, "If-Match", "If-None-Match"));
        if (!match.matches()) throw invalid();
        try {
            return new DraftTag(UUID.fromString(match.group(1)), Long.parseLong(match.group(2)));
        } catch (NumberFormatException error) {
            throw invalid();
        }
    }

    static String condition(HttpServletRequest request, String required, String forbidden) {
        if (request.getHeader(forbidden) != null) throw invalid();
        var values = Collections.list(request.getHeaders(required));
        if (values.isEmpty()) throw new ProjectError(428, "PRECONDITION_REQUIRED", "保存前请先读取草稿版本。");
        if (values.size() != 1) throw invalid();
        return values.getFirst();
    }

    private static ProjectError invalid() {
        return new ProjectError(400, "INVALID_PRECONDITION", "请只发送本次保存要求的一个完整版本条件。");
    }
}
