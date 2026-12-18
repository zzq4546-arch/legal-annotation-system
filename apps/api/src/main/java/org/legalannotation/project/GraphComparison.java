package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.*;
import tools.jackson.databind.JsonNode;
import com.fasterxml.jackson.annotation.JsonIgnore;
import org.legalannotation.project.RelationRules.Link;

// 只索引已校验过的同版图。先登记全部关系以接受前向引用，再缓存每个子图的语义键。
final class GraphComparison {
    record Variant(UUID id, String label, String unit, @JsonIgnore String reverse, @JsonIgnore boolean ambiguous) {
        boolean sameUnit(Variant other) {
            return !ambiguous && !other.ambiguous && Objects.equals(unit,other.unit);
        }
    }
    record Row(String object_key, Variant left, Variant right, List<String> differences) {}

    private final Map<UUID,JsonNode> links = new LinkedHashMap<>();
    private final Map<UUID,String> keys = new HashMap<>();
    private final Map<UUID,String> units = new HashMap<>();
    private final Set<String> ambiguous = new HashSet<>();
    private final Map<String,Variant> objects = new LinkedHashMap<>();

    GraphComparison(JsonNode graph) {
        var names = new HashSet<String>();
        for (var unit : graph.get("units")) {
            var name = unit.get("name").asString();
            if (!names.add(name)) ambiguous.add(name);
            units.put(Inputs.id(unit.get("id")),name);
        }
        for (var span : graph.get("spans")) {
            String key = "span:" + span.get("start") + ":" + span.get("end");
            register(span,key,null);
        }
        for (var link : graph.get("relations")) links.put(Inputs.id(link.get("id")),link);
        links.keySet().forEach(this::key);
    }

    private void register(JsonNode node, String key, String reverse) {
        UUID id = Inputs.id(node.get("id"));
        var unit = node.get("unit_id");
        var name = unit.isNull() ? null : units.get(Inputs.id(unit));
        var variant = new Variant(id,node.path("label").asString(null),name,reverse,ambiguous.contains(name));
        if (objects.putIfAbsent(key,variant)!=null) throw ProjectError.invalid("同一对象存在多个映射。");
        keys.put(id,key);
    }

    private String key(UUID id) {
        var known = keys.get(id);
        if (known!=null) return known;
        var link = links.get(id);
        if (link==null) throw ProjectError.invalid("找不到关系参数 " + id);
        var args = new ArrayList<String>();
        for (var arg : link.get("args")) args.add(key(Inputs.id(arg)));
        String type = link.get("type").asString();
        var result = digest(type,args);
        register(link,result,Link.unordered(type) ? null : digest(type,args.reversed()));
        return result;
    }

    private String digest(String type, List<String> args) {
        var bytes = Link.key(type,args).getBytes(StandardCharsets.UTF_8);
        return "relation:" + HexFormat.of().formatHex(Receipts.sha256(bytes));
    }

    // 同一键在每份图中最多对应一个对象。按快照分组，跨版同名 ID 不会互相覆盖。
    Map<UUID,Map<UUID,UUID>> mapping(List<ReviewInputs.Input> inputs, List<Row> rows) {
        var left = new LinkedHashMap<UUID,UUID>();
        var right = new LinkedHashMap<UUID,UUID>();
        for (var row : rows) {
            var target = find(row.object_key());
            if (target==null) continue;
            if (row.left()!=null) left.put(row.left().id(),target.id());
            if (row.right()!=null) right.put(row.right().id(),target.id());
        }
        return Map.of(inputs.getFirst().submission_id(),left,inputs.getLast().submission_id(),right);
    }

    Variant find(String key) {
        return objects.get(key);
    }

    List<Row> compare(GraphComparison other) {
        var all = new LinkedHashSet<>(objects.keySet());
        all.addAll(other.objects.keySet());
        return all.stream().map(key -> {
            var left = objects.get(key);
            var right = other.objects.get(key);
            return new Row(key,left,right,differences(left,right,other));
        }).toList();
    }

    // 反向关系仍算两条不同的关系。未匹配的参数组合分行列出，不猜测替换对象。
    private List<String> differences(Variant left, Variant right, GraphComparison other) {
        if (left==null) return missing(right,objects);
        if (right==null) return missing(left,other.objects);
        var kinds = new ArrayList<String>();
        if (!Objects.equals(left.label,right.label)) kinds.add("LABEL");
        if (!left.sameUnit(right)) kinds.add("UNIT");
        return kinds;
    }

    private List<String> missing(Variant value, Map<String,Variant> opposite) {
        return List.of(opposite.containsKey(value.reverse) ? "DIRECTION" : "MISSING");
    }
}
