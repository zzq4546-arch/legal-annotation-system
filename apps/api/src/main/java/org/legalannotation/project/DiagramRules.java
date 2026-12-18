package org.legalannotation.project;

import java.util.HashSet;
import java.util.Set;
import tools.jackson.databind.JsonNode;

// 仅校验本阶段识别的布局字段，旧布局的其他键原样保留。图示确认只绑定当前已保存修订。
final class DiagramRules {
    private DiagramRules() {}

    static void check(JsonNode graph, JsonNode layout, boolean complete) {
        var props = new HashSet<String>();
        for (var item : graph.get("spans")) {
            if ("proposition".equals(item.get("kind").asString())) props.add(item.get("id").asString());
        }
        checkOrder(layout.get("order"),props);
        var ids = new HashSet<>(props);
        for (var r : graph.get("relations")) ids.add(r.get("id").asString());
        positions(layout.get("positions"),ids);
        if (complete) requireNote(graph,layout,props);
    }

    private static boolean correctSize(JsonNode order, int size) {
        return order.isArray() && order.size()==size;
    }

    private static void checkOrder(JsonNode order, Set<String> props) {
        if (order==null) return;
        if (!correctSize(order,props.size())) throw ProjectError.invalid("显示编号数量不符。");
        var remaining = new HashSet<>(props);
        for (var id : order) {
            if (!remaining.remove(id.asString(""))) throw ProjectError.invalid("显示编号不能重复或引用不存在的命题。");
        }
    }

    private static void positions(JsonNode points, Set<String> ids) {
        if (points==null) return;
        if (!points.isObject()) throw ProjectError.invalid("请核对图示坐标。");
        for (String id : points.propertyNames()) {
            if (!ids.contains(id)) throw ProjectError.invalid("图示中的对象已失效 " + id);
            var point = points.get(id);
            Inputs.fields(point,"x","y");
            coordinate(point.get("x"));
            coordinate(point.get("y"));
        }
    }

    private static void coordinate(JsonNode value) {
        if (!value.isNumber() || value.asDouble()<0 || value.asDouble()>2000000) {
            throw ProjectError.invalid("图示坐标超出范围。");
        }
    }

    private static boolean hasExplanation(JsonNode layout) {
        var value = layout.path("review_note");
        return value.isString() && !value.asString().isBlank() && value.asString().length()<=2000;
    }

    private static void requireNote(JsonNode graph, JsonNode layout, Set<String> props) {
        for (var r : graph.get("relations")) {
            for (var arg : r.get("args")) props.remove(arg.asString());
        }
        if (!props.isEmpty() || graph.get("relations").isEmpty()) explain(layout);
    }

    private static void explain(JsonNode layout) {
        if (!hasExplanation(layout)) throw ProjectError.invalid("无关系或存在孤立命题，请填写图示复核说明。");
    }
}
