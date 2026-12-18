package org.legalannotation.project;

import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.legalannotation.project.ArchiveReader.*;

// 只读旧版导出。按文件摘要、对象种类和旧编号派生稳定 UUID，重试不会改变映射。
final class LegacySample {
    private static final List<String> NON = List.of("IS","AS","SS","JG","JD","Non-O");
    private final Map<String,UUID> ids = new LinkedHashMap<>();
    private final Map<String,UUID> units = new LinkedHashMap<>();
    private final List<String> gaps = new ArrayList<>();
    private final JsonNode input;
    private final String digest;
    private final String text;
    private final TextFile.Span range;
    private final ObjectMapper json;
    private final JsonNode choices;
    private final Set<String> requested = new HashSet<>();
    private final List<Decision> pending = new ArrayList<>();
    record Decision(String key, String reason, List<String> options) {}

    LegacySample(ObjectMapper json, byte[] bytes, String digest, JsonNode choices) {
        this.json = json;
        this.digest = digest;
        this.choices = choices;
        input = parse(bytes);
        require("1.0".equals(input.path("schema_version").asString("")),"不支持的 schema_version，旧版须为 1.0。");
        var doc = input.path("document");
        text = doc.path("reasoning_text").asString("");
        require(!text.isBlank() && text.length()<=Extraction.TEXT_LIMIT,"请核对旧版正文。");
        range = span(doc.path("reasoning_span"));
        index("elements");
        index("relations");
    }

    String version() {
        String name = Inputs.text(input.path("guide_version"),80);
        var exported = input.path("export").path("guide_version");
        require(exported.isMissingNode() || name.equals(exported.asString("")),"旧版记录中的指南版本冲突。");
        return name;
    }

    private TextFile.Span span(JsonNode value) {
        return HistoricalSample.bounds(text,position(value,"start","s"),position(value,"end","e"));
    }

    private JsonNode position(JsonNode node,String key,String alias) {
        if (!node.has(key)) return node.path(alias);
        require(!node.has(alias) || node.get(key).equals(node.get(alias)),"两种偏移写法不一致。");
        return node.get(key);
    }

    private UUID uuid(String name) {
        return UUID.nameUUIDFromBytes((digest+":"+name).getBytes(UTF_8));
    }

    private void index(String key) {
        var nodes = input.path(key);
        require(nodes.isArray() && nodes.size()<=10000,"请核对旧版 "+key+" 数组。");
        for (var node : nodes) {
            String name = Inputs.text(node.path("id"),100);
            require(!ids.containsKey(name),"旧编号重复 "+name);
            ids.put(name,uuid("object:"+name));
        }
    }

    private UUID resolve(JsonNode node) {
        String key = Inputs.text(node,100);
        require(ids.containsKey(key),"未知引用 "+key);
        return ids.get(key);
    }

    private String decision(String key,String reason,List<String> options) {
        requested.add(key);
        String answer = choices.path(key).asString("");
        if (options.contains(answer)) return answer;
        pending.add(new Decision(key,reason,options));
        return options.getFirst();
    }

    private UUID unit(JsonNode row) {
        String name = Inputs.text(row.has("argument_id") ? row.get("argument_id") : row.path("arg"),80);
        if (row.has("arg") && !name.equals(Inputs.text(row.get("arg"),80))) {
            String id = row.get("id").asString();
            name = decision("unit:"+id,id+" 的 argument_id 与 arg 不一致",List.of(name,Inputs.text(row.get("arg"),80)));
        }
        return units.computeIfAbsent(name,k -> uuid("unit:"+k));
    }

    private String label(JsonNode row,String id) {
        String type = Inputs.text(row.path("type"),20);
        return switch (type) {
            case "GM-C" -> decision("label:"+id,id+" 旧 GM-C，请核对合同标签",List.of("SM-C"));
            case "Non" -> decision("label:"+id,id+" 旧 Non，请细分非命题",NON);
            case "GM" -> decision("label:"+id,id+" 请细分 GM",List.of("GM-L","GM-I","GM-U","GM-M","GM-O"));
            default -> type;
        };
    }

    private void gap(int start,int end) {
        if (start<end) gaps.add("["+start+", "+end+")");
    }

    private void elements(ObjectNode graph) {
        int last = range.start();
        var spans = graph.putArray("spans");
        for (var row : input.get("elements")) {
            String id = row.get("id").asString();
            var bounds = span(row.path("char_span"));
            require(bounds.start()>=last && bounds.end()<=range.end(),id+" 越界、乱序或重叠。");
            String slice = text.substring(bounds.start(),bounds.end());
            require(row.path("text").isString() && slice.equals(row.get("text").asString()),id+" 的偏移与原文切片不符。");
            gap(last,bounds.start());
            last = bounds.end();
            String code = label(row,id);
            var node = spans.addObject().put("id",resolve(row.get("id")).toString())
                    .put("start",bounds.start()).put("end",bounds.end()).put("label",code);
            if (NON.contains(code)) node.put("kind","non_proposition").putNull("unit_id");
            else node.put("kind","proposition").put("unit_id",unit(row).toString());
        }
        require(!spans.isEmpty(),"没有可迁移的区间。");
        gap(last,range.end());
    }

    // 先完成全部对象的编号分配，参数可前向引用。RelationRules 再核对依赖、环和类型。
    private void relations(ObjectNode graph) {
        var links = graph.putArray("relations");
        for (var row : input.get("relations")) {
            var args = row.path("args");
            require(args.isArray(),"关系参数应为数组。");
            var target = links.addObject().put("id",resolve(row.get("id")).toString())
                    .put("type",Inputs.text(row.path("type"),1)).put("unit_id",unit(row).toString()).putArray("args");
            for (var arg : args) target.add(resolve(arg).toString());
        }
        var target = graph.putArray("units");
        units.forEach((name,id) -> target.addObject().put("name",name).put("id",id.toString()));
    }

    ObjectNode graph() {
        var graph = json.createObjectNode().put("schema_version","2.0").put("offset_unit","utf16")
                .put("document_version_id",uuid("version").toString());
        elements(graph);
        relations(graph);
        require(requested.containsAll(choices.propertyNames()),"含当前文件不需要的映射。");
        return graph;
    }

    List<Decision> pending() { return pending; }

    String warning() {
        String msg = "用户归属、其他提交、教学与审批历史未知。";
        if (gaps.isEmpty()) return msg;
        return msg+" 旧范围内有 "+gaps.size()+" 处未覆盖，原样保留 "+String.join("、",gaps.stream().limit(5).toList());
    }

    HistoricalSample finish(ObjectNode graph, JsonNode guide, JsonNode rules) {
        var old = input.get("document");
        var metadata = old.asObject().deepCopy();
        metadata.remove("reasoning_text");
        var document = json.createObjectNode().put("title",old.path("case_no").asString("旧版样本"))
                .put("document_id",uuid("document").toString()).put("document_version_id",uuid("version").toString())
                .put("text",text).put("text_sha256",hash(text.getBytes(UTF_8))).put("offset_unit","utf16");
        document.set("metadata",metadata);
        document.set("reasoning_span",json.valueToTree(range));
        graph.put("guide_version_id",guide.path("guide_version_id").asString());
        var provenance = Map.of("format","原型 1.0","source_sha256",digest,"id_map",ids,"unit_map",units,
                "choices",choices,"uncovered",gaps,"warning",warning(),"original",input);
        var result = new HistoricalSample("legacy-"+digest,document,graph,json.createObjectNode(),
                guide,rules,json.valueToTree(provenance));
        result.validate(uuid("version"),false);
        return result;
    }
}
