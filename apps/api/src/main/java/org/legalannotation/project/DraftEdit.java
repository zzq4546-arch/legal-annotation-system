package org.legalannotation.project;

import java.util.HashSet;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

// 草稿允许还没划完，也允许删空。只接受切分阶段的坐标，不接收客户端提供的正文或标签。
record DraftEdit(JsonNode graph, JsonNode layout) {
    static DraftEdit validate(JsonNode body, Assignments.Assignment task) {
        Inputs.fields(body, "graph", "layout");
        var edit = new DraftEdit(body.get("graph"), body.get("layout"));
        if (!edit.layout.isObject()) throw ProjectError.malformed();
        edit.check(task,false);
        return edit;
    }

    void check(Assignments.Assignment task, boolean complete) {
        checkSource(task.document().document_version_id(),task.guide().guide_version_id());
        String phase = task.my_progress().phase();
        if ("RELATING".equals(phase)) {
            RelationRules.validate(graph,task.initial_draft().graph());
            DiagramRules.check(graph,layout,complete);
            return;
        }
        empty("relations");
        if ("LABELING".equals(phase)) {
            LabelRules.validate(graph,task.initial_draft().graph(),complete);
            return;
        }
        empty("units");
        var doc = task.document();
        checkSegments(doc.text(),doc.reasoning_span());
        if (complete) requireCoverage(doc.text(),doc.reasoning_span());
    }

    private void empty(String key) {
        var items = graph.get(key);
        if (!items.isArray() || !items.isEmpty()) throw ProjectError.invalid("本阶段不允许添加 " + key + "。");
    }

    void checkSource(UUID document, UUID guide) {
        Inputs.fields(graph, "schema_version", "document_version_id", "guide_version_id",
                "offset_unit", "units", "spans", "relations");
        requireValue(graph, "schema_version", "2.0");
        requireValue(graph, "offset_unit", "utf16");
        requireValue(graph, "document_version_id", document.toString());
        requireValue(graph, "guide_version_id", guide.toString());
    }

    private static void requireValue(JsonNode node, String key, String expected) {
        var value = node.get(key);
        if (!value.isString() || !expected.equals(value.asString())) {
            throw ProjectError.invalid("草稿字段 " + key + " 与当前任务不匹配。");
        }
    }

    void checkSegments(String text, TextFile.Span bounds) {
        checkRanges(text, bounds, true);
    }

    // 练习可在一份草稿中同时含切分和标签，身份及标签交给 LabelRules 校验。
    void checkRanges(String text, TextFile.Span bounds, boolean pendingOnly) {
        var spans = graph.get("spans");
        if (!spans.isArray() || spans.size() > 10000) throw ProjectError.invalid("区间应为数组且不能超过 10000 个。");
        var seen = new HashSet<UUID>();
        int previousEnd = bounds.start();
        for (var span : spans) {
            Inputs.fields(span, "id", "start", "end", "kind", "label", "unit_id");
            if (pendingOnly) checkPending(span,seen);
            previousEnd = checkRange(text, span, previousEnd, bounds.end());
        }
    }

    private static void checkPending(JsonNode span, HashSet<UUID> seen) {
        requireValue(span, "kind", "pending");
        if (!span.get("label").isNull() || !span.get("unit_id").isNull()) {
            throw ProjectError.invalid("切分阶段不能指定标签或所属单元。");
        }
        if (!seen.add(Inputs.id(span.get("id")))) throw ProjectError.invalid("同一份草稿不能重复使用区间 ID。");
    }

    // 有序区间只需与上一段的终点比较。相邻或留白允许，实质遗漏到提交阶段再处理。
    private static int checkRange(String text, JsonNode span, int previousEnd, int limit) {
        int start = position(span.get("start"));
        int end = position(span.get("end"));
        if (start < previousEnd || end > limit || start >= end) {
            throw ProjectError.invalid("请在说理范围内按顺序划框，区间不能重叠或为空。");
        }
        TextFile.checkBoundary(text, start);
        TextFile.checkBoundary(text, end);
        if (text.substring(start, end).codePoints().allMatch(DraftEdit::blank)) {
            throw ProjectError.invalid("区间不能只有空白。");
        }
        return end;
    }

    void requireCoverage(String text, TextFile.Span bounds) {
        if (graph.get("spans").isEmpty()) throw ProjectError.invalid("请先划出区间。");
        int start = bounds.start();
        for (var span : graph.get("spans")) {
            checkGap(text,start,span.get("start").asInt());
            start = span.get("end").asInt();
        }
        checkGap(text,start,bounds.end());
    }

    private static void checkGap(String text, int start, int end) {
        if (!text.substring(start,end).codePoints().allMatch(DraftEdit::blank)) {
            throw ProjectError.invalid("请补齐未划框的文字 [" + start + ", " + end + ")。");
        }
    }

    private static boolean blank(int cp) {
        return Character.isWhitespace(cp) || Character.isSpaceChar(cp) || cp == 0xfeff;
    }

    private static int position(JsonNode value) {
        if (!value.isIntegralNumber() || !value.canConvertToInt()) throw ProjectError.invalid("区间位置必须是整数。");
        return value.asInt();
    }
}
