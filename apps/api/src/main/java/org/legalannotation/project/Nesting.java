package org.legalannotation.project;

import java.util.*;
import org.legalannotation.project.RelationRules.Link;

// 关系引用环与命题间的互相支持分开检查。缓存深度及展开成本，避免共享子图指数展开。
final class Nesting {
    private record Size(int depth, int nodes) {}
    private final Map<UUID, Link> links;
    private final Map<UUID, Size> sizes = new HashMap<>();
    private final Set<UUID> path = new LinkedHashSet<>();

    private Nesting(Map<UUID, Link> links) {
        this.links = links;
    }

    static void check(Map<UUID, Link> links) {
        var tree = new Nesting(links);
        int total = 0;
        for (var edge : links.values()) {
            total += tree.visit(edge).nodes;
            if (total>100000) throw edge.error("展开总量超过 100000，请拆分。");
        }
    }

    private Size visit(Link edge) {
        var known = sizes.get(edge.id());
        if (known!=null) return known;
        if (!path.add(edge.id())) {
            // 只显示闭环，排除从其他关系进入环路前经过的前缀。
            var cycle = path.stream().dropWhile(id -> !id.equals(edge.id()))
                    .map(id -> "R" + links.get(id).index()).toList();
            throw edge.error("嵌套循环 " + String.join(" → ",cycle) + " → R" + edge.index());
        }
        if (path.size()>32) throw edge.error("嵌套超过 32 层。");
        var size = measure(edge);
        path.remove(edge.id());
        sizes.put(edge.id(),size);
        return size;
    }

    private Size measure(Link edge) {
        int depth = 1, nodes = 1;
        for (UUID id : edge.args()) {
            var inner = links.get(id);
            var size = inner==null ? new Size(0,1) : visit(inner);
            depth = Math.max(depth,1+size.depth);
            nodes += size.nodes;
            if (nodes>100000 || depth>32) throw edge.error("关系嵌套或展开过大。");
        }
        return new Size(depth,nodes);
    }
}
