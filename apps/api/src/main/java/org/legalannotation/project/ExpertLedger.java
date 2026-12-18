package org.legalannotation.project;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ProjectAccess.Actor;
import org.legalannotation.project.Reviews.Review;

@Repository
class ExpertLedger {
    record Event(UUID case_id, String step, UUID author_id, String recorded_at, long revision, JsonNode details) {}
    private final JdbcClient db;
    private final ObjectMapper json;
    private final ProjectAccess access;

    ExpertLedger(JdbcClient db, ObjectMapper json, ProjectAccess access) {
        this.db = db;
        this.json = json;
        this.access = access;
    }

    List<Event> read(UUID review) {
        return db.sql("""
                SELECT case_id,step,author_id,recorded_at,revision,details FROM expert_events
                WHERE review_id=? ORDER BY revision
                """).param(review).query((r,i) -> new Event(r.getObject(1,UUID.class),r.getString(2),
                        r.getObject(3,UUID.class),r.getTimestamp(4).toInstant().toString(),r.getLong(5),
                        json.readTree(r.getString(6)))).list();
    }

    // 主裁代录。问题只引用本次双版对照中的对象，也允许针对全图提问。
    void append(Actor actor, Review review, JsonNode body) {
        ReviewActions.requireOpen(review,"RELATING");
        String step = Inputs.text(body.path("step"),12);
        UUID id = switch (step) {
            case "OPEN" -> open(review,body);
            case "OPINION" -> opinion(review,body);
            case "RESOLVE" -> resolve(review,body);
            default -> throw ProjectError.malformed();
        };
        advance(review,false);
        var details = body.deepCopy().asObject();
        details.remove(List.of("input_sha256","case_id","step"));
        db.sql("""
                INSERT INTO expert_events(project_id,work_item_id,review_id,revision,case_id,step,author_id,details)
                VALUES (?,?,?,?,?,?,?,?::jsonb)
                """).param(actor.project()).param(review.work_item_id()).param(review.review_id())
                .param(review.revision()+1).param(id).param(step).param(actor.user()).param(details.toString()).update();
        access.audit(actor,review.work_item_id(),"EXPERT_"+step,Map.of("review_id",review.review_id(),
                "case_id",id,"revision",review.revision()+1));
    }

    private UUID open(Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256","step","object_key","question","basis");
        String key = Inputs.text(body.get("object_key"),300);
        if (!key.equals(body.get("object_key").asString())) throw ProjectError.malformed();
        Inputs.text(body.get("question"),2000);
        Inputs.text(body.get("basis"),2000);
        if (!key.equals("GRAPH") && review.comparison().stream().noneMatch(r -> r.object_key().equals(key))) {
            throw ProjectError.invalid("疑难项须关联本次对照对象。");
        }
        return UUID.randomUUID();
    }

    private UUID opinion(Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256","step","case_id","participants","meeting_date","opinion");
        Inputs.text(body.get("participants"),500);
        Inputs.text(body.get("opinion"),2000);
        try {
            LocalDate.parse(Inputs.text(body.get("meeting_date"),10));
        } catch (DateTimeParseException e) {
            throw ProjectError.invalid("请填写有效的会商日期。");
        }
        return requireStep(review,body,"OPEN");
    }

    private UUID resolve(Review review, JsonNode body) {
        Inputs.fields(body,"input_sha256","step","case_id","adopted","reason");
        if (!body.get("adopted").isBoolean()) throw ProjectError.malformed();
        Inputs.text(body.get("reason"),2000);
        if (review.candidate()==null) throw ProjectError.invalid("请先保存裁定稿，再记录处理结论。");
        return requireStep(review,body,"OPINION");
    }

    private UUID requireStep(Review review, JsonNode body, String expected) {
        UUID id = Inputs.id(body.get("case_id"));
        var last = review.expert_events().stream().filter(e -> e.case_id().equals(id))
                .reduce((a,b) -> b).orElseThrow(ProjectError::missing);
        if (!last.step().equals(expected)) throw ProjectError.conflict("请按登记、会商、处理的顺序操作。");
        return id;
    }

    // 只有记录处理结论才解除阻断，单独收到专家意见不能替代主裁决定。
    static void requireResolved(List<Event> events) {
        var pending = new HashSet<UUID>();
        for (var event : events) {
            if (event.step().equals("RESOLVE")) pending.remove(event.case_id());
            else pending.add(event.case_id());
        }
        if (!pending.isEmpty()) throw ProjectError.invalid("仍有未处理的疑难项。");
    }

    void confirm(Actor actor, Review review, JsonNode body) {
        ReviewActions.requireOpen(review,"RELATING");
        Inputs.fields(body,"input_sha256");
        requireResolved(review.expert_events());
        if (review.hasBlockingIssues()) {
            throw ProjectError.invalid("请先处理全部分歧。");
        }
        var edit = review.candidate();
        if (edit==null) throw ProjectError.invalid("请先保存裁定稿。");
        RelationRules.validate(edit.graph(),review.baseline(),false);
        DiagramRules.check(edit.graph(),edit.layout(),true);
        advance(review,true);
        access.audit(actor,review.work_item_id(),"REVIEW_DIAGRAM_CONFIRMED",
                Map.of("review_id",review.review_id(),"revision",review.revision()+1));
    }

    // 新问题、会商或结论均使原确认失效。确认本身也生成新修订，旧页面不可重放。
    private void advance(Review review, boolean checked) {
        int count = db.sql("""
                UPDATE reviews r SET revision=revision+1,
                    diagram_checked_revision=CASE WHEN ? THEN revision+1 END
                FROM work_items w WHERE w.id=r.work_item_id AND w.stage='FINAL_REVIEW' AND r.id=? AND r.revision=?
                """).param(checked).param(review.review_id()).param(review.revision()).update();
        if (count!=1) throw ProjectError.conflict("终审已变更，请重新打开轮次。");
    }
}
