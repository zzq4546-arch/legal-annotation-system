package org.legalannotation.project;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

// v1.2 试点词表。坐标和 ID 从统一底稿逐项核对，标签只接受本阶段允许的类型。
final class LabelRules {
    private static final Set<String> NON = Set.of("IS","AS","SS","JG","JD","Non-O");
    private static final Set<String> PROP = Set.of("SF","GF","SM","SM-C","GM","GM-L","GM-I","GM-U","GM-M","GM-O");

    private LabelRules() {}

    static Set<UUID> validate(JsonNode graph, JsonNode source, boolean complete) {
        var ids = new HashSet<UUID>();
        var units = units(graph.get("units"),ids);
        var spans = graph.get("spans");
        var original = source.get("spans");
        if (!spans.isArray() || spans.size()!=original.size()) throw ProjectError.invalid("不能增删统一底稿的区间。");
        for (int i=0; i<spans.size(); i++) {
            var span = spans.get(i);
            verify(span,original.get(i),ids);
            String problem = error(span,units,complete);
            if (problem!=null) throw ProjectError.invalid("区间 " + (i+1) + " · " + problem);
        }
        return units;
    }

    private static Set<UUID> units(JsonNode rows, Set<UUID> ids) {
        if (!rows.isArray() || rows.size()>1000) throw ProjectError.invalid("请核对论证单元数量。");
        for (var row : rows) {
            Inputs.fields(row,"id","name");
            Inputs.text(row.get("name"),80);
            if (!ids.add(Inputs.id(row.get("id")))) throw ProjectError.invalid("单元编号重复。");
        }
        return Set.copyOf(ids);
    }

    private static void verify(JsonNode span, JsonNode expected, Set<UUID> ids) {
        Inputs.fields(span,"id","kind","start","end","label","unit_id");
        for (String key : new String[]{"id","start","end"}) {
            if (!span.get(key).equals(expected.get(key))) throw ProjectError.invalid("不可更换或移动统一切分区间。");
        }
        if (!ids.add(Inputs.id(span.get("id")))) throw ProjectError.invalid("编号重复。");
    }

    private static String error(JsonNode span, Set<UUID> units, boolean complete) {
        var label = span.get("label");
        var unit = span.get("unit_id");
        return switch (span.get("kind").asString("")) {
            case "pending" -> pending(label,unit,complete);
            case "proposition" -> proposition(label,unit,units,complete);
            case "non_proposition" -> nonProposition(label,unit);
            default -> "未知要素类型。";
        };
    }

    private static String nonProposition(JsonNode label, JsonNode unit) {
        if (!unit.isNull() || !NON.contains(label.asString(""))) return "请为非命题选择正确类别，且不分配单元。";
        return null;
    }

    private static String pending(JsonNode label, JsonNode unit, boolean complete) {
        if (!label.isNull() || !unit.isNull()) return "待标区间不能带有标签或单元。";
        return complete ? "尚未标注。" : null;
    }

    private static String detail(JsonNode label) {
        return "GM".equals(label.asString()) ? "请细分一般规范。" : null;
    }

    private static String proposition(JsonNode label, JsonNode unit, Set<UUID> units, boolean complete) {
        if (!PROP.contains(label.asString(""))) return "命题标签无效。";
        if (unit.isNull() || !units.contains(Inputs.id(unit))) return "请选择有效论证单元。";
        if (complete) return detail(label);
        return null;
    }
}
