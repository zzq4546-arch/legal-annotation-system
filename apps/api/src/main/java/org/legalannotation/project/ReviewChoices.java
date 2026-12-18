package org.legalannotation.project;

import java.util.*;
import tools.jackson.databind.JsonNode;
import org.legalannotation.project.GraphComparison.Row;
import org.legalannotation.project.GraphComparison.Variant;
import org.legalannotation.project.Reviews.Review;

// 来源对象 ID 只在该份快照内有效。服务端用裁定图递归重算键，不能只相信浏览器选中的来源。
final class ReviewChoices {
    private final Review review;
    private final GraphComparison candidate;
    private final Map<UUID,Row> issues = new HashMap<>();

    ReviewChoices(Review review, DraftEdit edit) {
        this.review = review;
        if (!edit.layout().isObject()) throw ProjectError.malformed();
        edit.checkSource(review.document().document_version_id(),Inputs.id(review.baseline().get("guide_version_id")));
        RelationRules.validate(edit.graph(),review.baseline(),false);
        DiagramRules.check(edit.graph(),edit.layout(),false);
        candidate = new GraphComparison(edit.graph());
        index(edit.graph());
    }

    private void index(JsonNode graph) {
        var byKey = new HashMap<String,Row>();
        var foreign = new HashSet<UUID>();
        for (var row : review.comparison()) {
            byKey.put(row.object_key(),row);
            if (row.left()!=null) foreign.add(row.left().id());
            if (row.right()!=null) foreign.add(row.right().id());
        }
        for (var issue : review.issues()) issues.put(issue.issue_id(),byKey.get(issue.object_key()));
        rejectCopiedIds(graph,foreign);
    }

    private void rejectCopiedIds(JsonNode graph, Set<UUID> foreign) {
        for (var edge : graph.get("relations")) {
            if (foreign.contains(Inputs.id(edge.get("id")))) throw ProjectError.invalid("请重建裁定稿关系编号，不能直接复制来源 ID。");
        }
    }

    Map<UUID,JsonNode> validate(JsonNode decisions) {
        if (!decisions.isArray()) throw ProjectError.malformed();
        var result = new HashMap<UUID,JsonNode>();
        for (var item : decisions) {
            var id = Inputs.id(item.path("issue_id"));
            if (!issues.containsKey(id) || result.put(id,item)!=null) throw ProjectError.invalid("分歧不存在或重复。");
            check(issues.get(id),item);
        }
        return result;
    }

    private void check(Row row, JsonNode item) {
        Inputs.text(item.path("reason"),2000);
        var target = candidate.find(row.object_key());
        if (item.path("action").asString("").equals("ADOPT")) {
            Inputs.fields(item,"issue_id","action","reason","source_submission_id","source_object_id");
            var source = source(row,Inputs.id(item.get("source_submission_id")));
            if (source==null || !source.id().equals(Inputs.id(item.get("source_object_id")))) {
                throw ProjectError.invalid("采纳对象与本次分歧的来源不符。");
            }
            requireMatch(source,target);
            return;
        }
        Inputs.fields(item,"issue_id","action","reason");
        manual(item.get("action").asString(""),target);
    }

    private Variant source(Row row, UUID submission) {
        var inputs = review.inputs();
        if (inputs.getFirst().submission_id().equals(submission)) return row.left();
        if (inputs.getLast().submission_id().equals(submission)) return row.right();
        throw ProjectError.invalid("快照不属于本次审查。");
    }

    private void requireMatch(Variant source, Variant target) {
        if (target==null || !Objects.equals(source.label(),target.label()) || !source.sameUnit(target)) {
            throw ProjectError.invalid("采纳结果与来源不符，请核对标签、单元及嵌套关系映射。");
        }
    }

    private void manual(String action, Variant target) {
        if (action.equals("EDIT") && target!=null) return;
        if (action.equals("DISMISS") && target==null) return;
        throw ProjectError.invalid("重标须保留对应对象，舍弃前请先移除对应关系。");
    }
}
