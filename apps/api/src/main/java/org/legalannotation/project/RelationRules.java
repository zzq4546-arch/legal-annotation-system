package org.legalannotation.project;

import java.util.*;
import tools.jackson.databind.JsonNode;

// 先建索引，再检查全部引用和嵌套，最后判断关系类型。前向引用与后向引用同等处理。
final class RelationRules {
    record Link(UUID id, String type, List<UUID> args, int index) {
        ProjectError error(String detail) {
            return ProjectError.invalid("关系 R" + index + " · " + detail);
        }

        String key() {
            return key(type,args);
        }

        static <T extends Comparable<T>> String key(String type, List<T> args) {
            return type + (unordered(type) ? args.stream().sorted().toList() : args);
        }

        static boolean unordered(String type) {
            return type.equals("J") || type.equals("I");
        }
    }

    private final Map<UUID, String> labels = new LinkedHashMap<>();
    private final Map<UUID, Link> links = new LinkedHashMap<>();
    private final Map<UUID, Integer> order = new HashMap<>();
    private final Set<UUID> non = new HashSet<>();
    private final Set<UUID> hidden = new HashSet<>();

    static void validate(JsonNode graph, JsonNode source) {
        validate(graph,source,true);
    }

    // 裁定可修改标签。统一切分、类型、嵌套和引用校验与标注员共用。
    static void validate(JsonNode graph, JsonNode source, boolean freezeLabels) {
        var units = LabelRules.validate(graph,source,true);
        var rules = new RelationRules();
        rules.index(graph.get("spans"),freezeLabels ? source.get("spans") : null);
        rules.collect(graph.get("relations"),units);
        rules.references();
        Nesting.check(rules.links);
        rules.checkTypes();
    }

    private void index(JsonNode spans, JsonNode original) {
        for (int i=0; i<spans.size(); i++) {
            var s = spans.get(i);
            if (original!=null && !s.get("label").equals(original.get(i).get("label"))) {
                throw ProjectError.invalid("区间 " + (i+1) + " 不可修改获准的要素。");
            }
            UUID id = Inputs.id(s.get("id"));
            order.put(id,i+1);
            if ("non_proposition".equals(s.get("kind").asString())) non.add(id);
            else labels.put(id,s.get("label").asString());
        }
    }

    private void size(JsonNode rows, int min, int max, String message) {
        if (!rows.isArray() || rows.size()<min || rows.size()>max) throw ProjectError.invalid(message);
    }

    private void collect(JsonNode rows, Set<UUID> units) {
        size(rows,0,10000,"关系数量不合法。");
        var ids = new HashSet<>(units);
        ids.addAll(order.keySet());
        for (var row : rows) {
            Inputs.fields(row,"id","type","args","unit_id");
            var edge = parse(row);
            if (!ids.add(edge.id)) throw edge.error("编号重复。");
            if (!units.contains(Inputs.id(row.get("unit_id")))) throw edge.error("所属单元不存在。");
            links.put(edge.id,edge);
        }
    }

    private Link parse(JsonNode row) {
        var args = row.get("args");
        int index = links.size()+1;
        size(args,2,128,"关系 R" + index + " 需要 2 至 128 个参数。");
        var ids = new ArrayList<UUID>();
        for (var arg : args) ids.add(Inputs.id(arg));
        var edge = new Link(Inputs.id(row.get("id")),Inputs.text(row.get("type"),1),ids,index);
        if (new HashSet<>(ids).size()!=ids.size()) throw edge.error("参数不能重复。");
        return edge;
    }

    private void references() {
        var keys = new HashSet<String>();
        for (var edge : links.values()) {
            if (!keys.add(edge.key())) throw edge.error("关系重复。");
            for (var id : edge.args) checkReference(edge,id);
        }
    }

    private void checkReference(Link edge, UUID id) {
        if (non.contains(id)) throw edge.error("不能引用非命题区间 " + order.get(id) + "。");
        if (!known(id)) throw edge.error("引用对象不存在或已被删除 " + id);
    }

    private boolean known(UUID id) {
        return labels.containsKey(id) || links.containsKey(id);
    }

    private void checkTypes() {
        var grouped = new HashSet<UUID>();
        for (var edge : links.values()) {
            if ("I".equals(edge.type)) identity(edge,grouped);
            else if ("J".equals(edge.type)) combination(edge);
            else directed(edge);
        }
        for (var edge : links.values()) checkRepresentative(edge);
    }

    private void identity(Link edge, Set<UUID> grouped) {
        if (!labels.keySet().containsAll(edge.args)) throw edge.error("同一关系只能引用命题。");
        for (UUID id : edge.args) {
            if (!grouped.add(id)) throw edge.error("同一组有重复成员，请合并为一组。");
            hidden.add(id);
        }
        hidden.remove(Collections.max(edge.args,Comparator.comparingInt(order::get)));
    }

    private void checkRepresentative(Link edge) {
        if (!"I".equals(edge.type) && edge.args.stream().anyMatch(hidden::contains)) {
            throw edge.error("同一组请使用原文中序号最大的命题。");
        }
    }

    private void combination(Link edge) {
        for (UUID id : edge.args) {
            if (!labels.containsKey(id) && !kind(id,"M")) throw edge.error("组合只能引用命题或匹配。");
        }
    }

    private void directed(Link edge) {
        if (edge.args.size()!=2) throw edge.error("有向关系需要两个参数。");
        if (!valid(edge.type,edge.args.getFirst(),edge.args.getLast())) {
            throw edge.error(edge.type + " 的参数类型或方向不符合规则。");
        }
    }

    private boolean valid(String type, UUID from, UUID to) {
        return switch (type) {
            case "S" -> support(from,to);
            case "A" -> attack(from,to);
            case "M" -> match(from,to);
            default -> false;
        };
    }

    private boolean kind(UUID id, String type) {
        return links.containsKey(id) && type.equals(links.get(id).type);
    }

    private boolean support(UUID from, UUID to) {
        return (labels.containsKey(from) || kind(from,"M") || kind(from,"J")) && labels.containsKey(to);
    }

    private boolean attack(UUID from, UUID to) {
        return labels.containsKey(from) && (labels.containsKey(to) || kind(to,"S"));
    }

    private boolean individual(UUID id) {
        return labels.getOrDefault(id,"").startsWith("S");
    }

    private boolean match(UUID from, UUID to) {
        if (!labels.getOrDefault(to,"").startsWith("G")) return false;
        if (kind(from,"J")) return links.get(from).args.stream().allMatch(this::individual);
        return individual(from);
    }
}
