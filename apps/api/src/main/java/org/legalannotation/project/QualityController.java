package org.legalannotation.project;

import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/projects/{project}/quality")
class QualityController {
    record Score(String phase, UUID review_id, String metric_version, int matched, int denominator,
                 Integer basic, Map<String,Integer> differences) {}
    record Round(UUID task_id, UUID work_item_id, String title, UUID guide_version_id, String version,
                 String stage, boolean paused, boolean trial, boolean calibrated, String feedback,
                 List<Score> scores) {}

    private final ProjectAccess access;
    private final JdbcClient db;
    private final ObjectMapper json;

    QualityController(ProjectAccess access, JdbcClient db, ObjectMapper json) {
        this.access = access;
        this.db = db;
        this.json = json;
    }

    // 已失效审查不参与计算。只在服务端取已收齐的快照，不将成员身份、正文或未提交的草稿返回看板。
    private static final String QUERY = """
            WITH visible AS (
                SELECT w.*,g.version,w.lead_valid AND w.valid_count=w.required_count AS ready,
                       w.lead_id=:viewer AND :reviewer AS assigned
                FROM round_readiness w JOIN guide_versions g ON g.id=w.guide_version_id
                WHERE w.project_id=:project AND (:manager OR w.lead_id=:viewer)
                ORDER BY w.title,w.id LIMIT :size OFFSET :skip
            )
            SELECT w.task_id,w.id,w.title,w.guide_version_id,w.version,w.stage,w.ready,
                   w.trial_reason IS NOT NULL AS trial,w.trial_feedback IS NOT NULL AS calibrated,
                   CASE WHEN w.assigned AND w.ready THEN w.trial_feedback END AS feedback,
                   (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'phase',r.phase,'review',CASE WHEN w.assigned THEN r.id END,
                        'version',m.metric_version,'matched',m.matched,'denominator',m.denominator,
                        'pair',CASE WHEN r.phase<>'SEGMENTING' THEN (
                           SELECT jsonb_agg(s.payload ORDER BY i.assignment_id)
                           FROM review_inputs i JOIN submissions s ON s.id=i.submission_id
                           WHERE i.review_id=r.id) END)), '[]'::jsonb)
                    FROM reviews r LEFT JOIN segmentation_metrics m ON m.review_id=r.id
                    WHERE r.work_item_id=w.id AND r.status<>'SUPERSEDED' AND w.ready
                      AND w.trial_reason IS NULL) AS samples
            FROM visible w ORDER BY w.title,w.id
            """;

    @GetMapping
    Page<Round> list(@PathVariable UUID project, @ModelAttribute PageQuery page) {
        var actor = access.member(project);
        if (!actor.manager() && !actor.reviewer()) throw ProjectError.forbidden();
        var query = db.sql(QUERY).param("project",project).param("viewer",actor.user())
                .param("manager",actor.manager()).param("reviewer",actor.reviewer());
        return page.fetch(query,(r,i) -> new Round(r.getObject("task_id",UUID.class),r.getObject("id",UUID.class),
                r.getString("title"),r.getObject("guide_version_id",UUID.class),r.getString("version"),
                r.getString("stage"),!r.getBoolean("ready"),r.getBoolean("trial"),r.getBoolean("calibrated"),
                r.getString("feedback"),json.readTree(r.getString("samples")).valueStream()
                        .map(QualityController::score).toList()));
    }

    static Score score(JsonNode item) {
        String phase = item.get("phase").asString();
        UUID review = item.get("review").isNull() ? null : Inputs.id(item.get("review"));
        if (phase.equals("SEGMENTING")) {
            int hits = item.get("matched").asInt(), total = item.get("denominator").asInt();
            return new Score(phase,review,item.get("version").asString(),hits,total,null,Map.of("BOUNDARY",total-hits));
        }
        var pair = item.get("pair");
        if (pair.size()!=2) throw ProjectError.conflict("审查输入不完整。");
        return phase.equals("LABELING") ? labels(review,pair.get(0),pair.get(1)) : relations(review,pair.get(0),pair.get(1));
    }

    // 要素按统一切分的稳定 ID 对齐。基础类型、具体标签和命题性质分别统计，允许同一处产生多项提示。
    private static Score labels(UUID review, JsonNode a, JsonNode b) {
        var right = new HashMap<String,JsonNode>();
        b.get("spans").forEach(s -> right.put(s.get("id").asString(),s));
        int exact=0, basic=0, kind=0;
        for (var left : a.get("spans")) {
            var other = right.get(left.get("id").asString());
            if (left.get("label").equals(other.get("label"))) exact++;
            if (base(left).equals(base(other))) basic++;
            if (!left.get("kind").equals(other.get("kind"))) kind++;
        }
        int size = a.get("spans").size();
        return new Score("LABELING",review,"label-v1",exact,size,basic,Map.of("LABEL",size-exact,"KIND",kind));
    }

    private static String base(JsonNode span) {
        return span.get("label").asString().split("-",2)[0];
    }

    // 复用终审的递归参数键。双空保留 0/0，展示端单列无可比关系，不能计作完全一致。
    private static Score relations(UUID review, JsonNode a, JsonNode b) {
        var rows = new GraphComparison(a).compare(new GraphComparison(b));
        int hits=0, union=0;
        var counts = new TreeMap<String,Integer>();
        for (var row : rows) {
            if (!row.object_key().startsWith("relation:")) continue;
            union++;
            if (row.left()!=null && row.right()!=null) hits++;
            row.differences().forEach(key -> counts.merge(key,1,Integer::sum));
        }
        return new Score("RELATING",review,"relation-v1",hits,union,null,counts);
    }
}
