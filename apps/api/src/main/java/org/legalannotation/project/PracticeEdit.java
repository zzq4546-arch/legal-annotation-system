package org.legalannotation.project;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

record PracticeEdit(String text, JsonNode graph, JsonNode layout) {
    static PracticeEdit validate(JsonNode body, UUID example) {
        Inputs.fields(body,"text","graph","layout");
        var raw = body.get("text");
        if (!raw.isString() || !body.get("layout").isObject()) throw ProjectError.malformed();
        var edit = new PracticeEdit(raw.asString(),body.get("graph"),body.get("layout"));
        edit.checkText();
        edit.checkGraph(example,false);
        return edit;
    }

    private void checkText() {
        if (text.isBlank() || text.indexOf(0)>=0 || text.indexOf('\r')>=0) {
            throw ProjectError.invalid("练习正文不可为空，请使用正常文字和换行。");
        }
        if (text.getBytes(StandardCharsets.UTF_8).length>2*1024*1024) {
            throw ProjectError.invalid("个人副本不能超过 2 MiB。");
        }
    }

    void requireComplete(UUID example) {
        checkText();
        checkGraph(example,true);
    }

    private void checkGraph(UUID example, boolean complete) {
        var edit = new DraftEdit(graph,layout);
        // 两个版本引用在教学空间都指向同一个不可变样例快照，不能换用研究版本或其他样例。
        edit.checkSource(example,example);
        var links = graph.get("relations");
        if (!links.isArray()) throw ProjectError.malformed();
        var bounds = new TextFile.Span(0,text.length());
        edit.checkRanges(text,bounds,false);
        if (links.isEmpty() && !complete) {
            LabelRules.validate(graph,graph,false);
        } else {
            edit.requireCoverage(text,bounds);
            RelationRules.validate(graph,graph);
        }
        DiagramRules.check(graph,layout,complete);
    }
}
