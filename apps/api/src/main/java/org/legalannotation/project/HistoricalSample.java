package org.legalannotation.project;

import java.util.*;
import tools.jackson.databind.JsonNode;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.legalannotation.project.ArchiveReader.*;

// 保留来源命名空间内的原始对象编号。正式签发、分派和教学均不读取此记录。
record HistoricalSample(String source_id, JsonNode document, JsonNode graph, JsonNode layout,
                        JsonNode guide, JsonNode rules, JsonNode provenance) {
    static HistoricalSample read(ArchiveReader zip, JsonNode item) {
        var id = Inputs.id(item.path("result_id"));
        require("1.0".equals(item.path("diagram_version").asString("")),"不支持的 diagram_version。");
        String dir = "items/"+id+"/";
        var guide = item.path("guide");
        var sample = new HistoricalSample(id.toString(),zip.json(dir+"document.json"),zip.json(dir+"graph.json"),
                zip.json(dir+"layout.json"),guide,zip.rules(guide),zip.json(dir+"result.json"));
        sample.validate(Inputs.id(item.path("document_version_id")),true);
        sample.checkResult();
        zip.file(dir+"data.xlsx");
        for (var unit : sample.graph.get("units")) {
            for (var ext : List.of(".svg",".png",".jpg")) zip.file(dir+"figures/"+unit.get("id").asString()+ext);
        }
        return sample;
    }

    void validate(UUID version, boolean signed) {
        Inputs.text(document.path("title"),300);
        require(document.path("metadata").isObject(),"缺少文书元数据。");
        require(document.path("text").isString(),"文书正文须为文本。");
        Inputs.text(guide.path("version"),80);
        require(version.equals(Inputs.id(document.path("document_version_id"))),"文书版本不符。");
        require("utf16".equals(document.path("offset_unit").asString("")),"仅接受 UTF-16 偏移。");
        String text = document.path("text").asString("");
        require(hash(text.getBytes(UTF_8)).equals(document.path("text_sha256").asString("")),"正文摘要不符。");
        var span = document.path("reasoning_span");
        var bounds = bounds(text,span.path("start"),span.path("end"));
        var edit = new DraftEdit(graph,layout);
        edit.checkSource(version,Inputs.id(guide.path("guide_version_id")));
        edit.checkRanges(text,bounds,false);
        if (signed) edit.requireCoverage(text,bounds);
        RelationRules.validate(graph,graph);
        DiagramRules.check(graph,layout,signed);
    }

    static TextFile.Span bounds(String text, JsonNode from, JsonNode to) {
        require(from.isIntegralNumber() && to.isIntegralNumber(),"区间必须为整数。");
        int start = from.asInt(-1), end = to.asInt(-1);
        require(start>=0 && end>start && end<=text.length(),"范围为空或越界。");
        TextFile.checkBoundary(text,start);
        TextFile.checkBoundary(text,end);
        return new TextFile.Span(start,end);
    }

    private void checkResult() {
        var result = provenance.path("result");
        require("1.0".equals(provenance.path("export_version").asString("")),"不支持的 export_version。");
        require(guide.equals(provenance.path("guide")),"指南与定稿不匹配。");
        require(source_id.equals(result.path("result_id").asString("")),"定稿编号不匹配。");
        require("FINALIZED".equals(result.path("stage").asString("")),"未签发定稿。");
        Inputs.id(document.path("document_id"));
        Inputs.id(provenance.path("segment_set_id"));
        for (var key : List.of("work_item_id","review_id","signed_by")) Inputs.id(result.path(key));
        checkSources();
    }

    private void checkSources() {
        var ids = provenance.path("source_submission_ids");
        var sources = provenance.path("sources");
        var map = provenance.path("source_map");
        require(ids.isArray() && ids.size()==2 && sources.size()==2,"须有两份来源提交。");
        var targets = new HashSet<UUID>();
        for (var key : List.of("spans","relations")) graph.get(key).forEach(n -> targets.add(Inputs.id(n.get("id"))));
        Inputs.fields(map,Inputs.id(ids.get(0)).toString(),Inputs.id(ids.get(1)).toString());
        for (int i=0;i<2;i++) {
            var source = sources.path(i);
            require(ids.get(i).equals(source.path("submission_id")),"提交编号与清单不一致。");
            require(source.path("sha256").asString("").matches("[0-9a-f]{64}"),"提交摘要格式错误。");
            checkMap(map.path(ids.get(i).asString()),targets);
        }
    }

    private void checkMap(JsonNode mapping, Set<UUID> targets) {
        require(mapping.isObject(),"缺少提交来源映射。");
        var seen = new HashSet<UUID>();
        for (String key : mapping.propertyNames()) {
            UUID id = Inputs.id(mapping.get(key));
            require(UUID.fromString(key).toString().equals(key),"来源对象编号无效。");
            require(targets.contains(id) && seen.add(id),"来源映射引用无效。");
        }
    }
}
