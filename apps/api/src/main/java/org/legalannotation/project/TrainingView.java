package org.legalannotation.project;

import java.util.*;
import org.legalannotation.project.TextFile.Span;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

// 结构训练模式只输出白名单字段。整段替换，不依赖人名识别来保证原文不外泄。
record TrainingView(UUID document_version_id, String text, Span reasoning_span, String offset_unit,
                    List<Replacement> offsets, JsonNode graph) {
    record Replacement(int original_start, int original_end, int start, int end) {}

    static TrainingView create(JsonNode source, String body, Span bounds, UUID guide) {
        var original = new DraftEdit(source,null);
        original.checkRanges(body,bounds,false);
        original.requireCoverage(body,bounds);
        RelationRules.validate(source,source);
        var graph = source.asObject().deepCopy();
        var version = UUID.randomUUID();
        graph.put("document_version_id",version.toString()).put("guide_version_id",guide.toString());
        replaceIds(graph);
        var text = new StringBuilder();
        var changes = new ArrayList<Replacement>();
        int previous = bounds.start();
        for (var span : graph.get("spans")) {
            int from = span.get("start").asInt(), to = span.get("end").asInt();
            if (from>previous) append(text,changes,previous,from," ");
            var replacement = append(text,changes,from,to,"【片段】");
            span.asObject().put("start",replacement.start()).put("end",replacement.end());
            previous = to;
        }
        if (previous<bounds.end()) append(text,changes,previous,bounds.end()," ");
        var output = new TrainingView(version,text.toString(),new Span(0,text.length()),"utf16",changes,graph);
        output.validate(guide);
        return output;
    }

    private static Replacement append(StringBuilder text, List<Replacement> offsets, int from, int to, String token) {
        int start = text.length();
        text.append(token);
        var result = new Replacement(from,to,start,text.length());
        offsets.add(result);
        return result;
    }

    // 先分配全部别名，再处理前向或嵌套引用。去掉单元自定义名称及所有来自原项目的 ID。
    private static void replaceIds(ObjectNode graph) {
        var ids = new HashMap<String,String>();
        for (String field : List.of("units","spans","relations")) {
            for (var node : graph.get(field)) {
                String value = UUID.randomUUID().toString();
                ids.put(node.get("id").asString(),value);
                node.asObject().put("id",value);
            }
        }
        rename(graph,ids);
    }

    private static void rename(JsonNode graph, Map<String,String> ids) {
        int n = 0;
        for (var unit : graph.get("units")) unit.asObject().put("name","A"+ ++n);
        for (var span : graph.get("spans")) remapUnit(span,ids);
        for (var edge : graph.get("relations")) {
            remapUnit(edge,ids);
            var args = edge.get("args").valueStream().map(a -> ids.get(a.asString())).toList();
            var array = edge.asObject().putArray("args");
            args.forEach(array::add);
        }
    }

    private static void remapUnit(JsonNode node, Map<String,String> ids) {
        var unit = node.get("unit_id");
        if (!unit.isNull()) node.asObject().put("unit_id",ids.get(unit.asString()));
    }

    private void validate(UUID guide) {
        var edit = new DraftEdit(graph,null);
        edit.checkSource(document_version_id,guide);
        edit.checkRanges(text,reasoning_span,false);
        edit.requireCoverage(text,reasoning_span);
        RelationRules.validate(graph,graph);
    }
}
