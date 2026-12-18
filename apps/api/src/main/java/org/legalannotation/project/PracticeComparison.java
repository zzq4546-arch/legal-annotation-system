package org.legalannotation.project;

import java.util.List;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

// 两侧统一到发布片段的 UTF-16 坐标，区间 ID 和嵌套引用保留在各自版本内。
final class PracticeComparison {
    private PracticeComparison() {}

    static JsonNode answer(UUID example, JsonNode source, int start) {
        var graph = source.deepCopy().asObject();
        graph.put("document_version_id",example.toString());
        graph.put("guide_version_id",example.toString());
        for (var span : graph.get("spans")) shift(span,-start);
        return graph;
    }

    static List<GraphComparison.Row> compare(JsonNode copy, JsonNode mapping, JsonNode answer) {
        var aligned = copy.deepCopy();
        for (var span : aligned.get("spans")) shift(span,offset(span,mapping));
        return new GraphComparison(aligned).compare(new GraphComparison(answer));
    }

    private static int offset(JsonNode span, JsonNode mapping) {
        for (var range : mapping) {
            int start = range.get("start").asInt();
            if (span.get("start").asInt()>=start && span.get("end").asInt()<=range.get("end").asInt()) {
                return range.get("original_start").asInt()-start;
            }
        }
        throw ProjectError.conflict("区间无法对应到发布原文，需人工复核。");
    }

    private static void shift(JsonNode span, int delta) {
        var node = span.asObject();
        node.put("start",node.get("start").asInt()+delta);
        node.put("end",node.get("end").asInt()+delta);
    }
}
