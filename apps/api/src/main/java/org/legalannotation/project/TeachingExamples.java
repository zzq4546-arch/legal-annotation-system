package org.legalannotation.project;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class TeachingExamples {
    record Batch(UUID batch_id, List<UUID> example_ids) {}
    record Preview(String text, String guide_version, String guide_content) {}
    private record Source(UUID work, int start, Preview preview, JsonNode graph) {}
    private record PersonalMaterial(Source source, JsonNode layout) {}

    private final JdbcClient db;
    private final ProjectAccess access;
    private final LearningAnalytics learning;
    private final ObjectMapper json;
    private record Recipient(UUID id, String login) {}

    TeachingExamples(JdbcClient db, ProjectAccess access, LearningAnalytics learning, ObjectMapper json) {
        this.db = db;
        this.access = access;
        this.learning = learning;
        this.json = json;
    }

    Preview preview(Actor actor, UUID result) {
        actor.requirePublisher();
        return source(actor.project(), result).preview();
    }

    // 只能从本项目签发图绑定的版本制作样例。Java 的 substring 与图坐标都按 UTF-16 计数。
    private Source source(UUID project, UUID result) {
        return db.sql("""
                SELECT f.work_item_id, v.body, v.reasoning_start, v.reasoning_end,
                       g.version, coalesce(g.rules->>'content',''), f.graph
                FROM final_results f
                JOIN document_versions v ON v.project_id=f.project_id AND v.id=(f.graph->>'document_version_id')::uuid
                JOIN guide_versions g ON g.project_id=f.project_id AND g.id=(f.graph->>'guide_version_id')::uuid
                WHERE f.project_id=? AND f.id=?
                  AND f.content_sha256=sha256(convert_to(jsonb_build_array(f.graph,f.layout,f.source_map)::text,'UTF8'))
                """).param(project).param(result).query((row,i) -> {
                    int start = row.getInt(3);
                    String text = row.getString(2).substring(start, row.getInt(4));
                    return new Source(row.getObject(1,UUID.class), start, new Preview(text,row.getString(5),row.getString(6)),json.readTree(row.getString(7)));
                }).optional().orElseThrow(ProjectError::missing);
    }

    // 一批只写一次回执。任一份材料失效时，整个事务含审计一起回滚。
    Batch publish(Actor teacher, ExamplePublication form) {
        teacher.requirePublisher();
        var revision = db.sql("SELECT revision FROM classes WHERE project_id=? AND teacher_id=? AND id=? FOR UPDATE")
                .param(teacher.project()).param(teacher.user()).param(form.class_id())
                .query(UUID.class).optional().orElseThrow(ProjectError::missing);
        var recipients = recipients(form,revision);
        var previous = form.followup_of()==null ? null : learning.progress(teacher,form.followup_of());
        var sources = followupSources(teacher,form,previous,recipients);
        if (!form.closes_at().isAfter(Instant.now())) throw ProjectError.invalid("截止时间已过，请重新选择。");
        var batch = UUID.randomUUID();
        var ids = new ArrayList<UUID>();
        for (UUID result : form.result_ids()) {
            var source = source(teacher.project(),result);
            UUID id = publishMaterial(teacher,form,batch,ids.size()+1,source,previous,recipients,sources);
            freezeAnswer(teacher,id,result,source);
            access.audit(teacher,source.work(),"EXAMPLE_PUBLISHED",Map.of("class_id",form.class_id(),
                    "batch_id",batch,"example_id",id,"result_id",result));
            ids.add(id);
        }
        if (form.personal_sources()!=null) {
            identifyPersonal(teacher);
            for (var ref : form.personal_sources()) {
                var material = personalMaterial(ref);
                UUID id = publishMaterial(teacher,form,batch,ids.size()+1,material.source(),previous,recipients,sources);
                freezePersonal(teacher,id,ref,material);
                access.audit(teacher,null,"PERSONAL_EXAMPLE_PUBLISHED",Map.of("class_id",form.class_id(),
                        "batch_id",batch,"example_id",id,"document_id",ref.document_id(),"revision",ref.revision()));
                ids.add(id);
            }
        }
        return new Batch(batch,List.copyOf(ids));
    }

    private UUID publishMaterial(Actor teacher, ExamplePublication form, UUID batch, int position, Source source,
                                 LearningAnalytics.Progress previous, List<Recipient> recipients, Map<UUID,UUID> sources) {
        if (previous!=null && db.sql("SELECT body=? FROM examples WHERE id=?")
                .param(source.preview().text()).param(previous.example_id()).query(Boolean.class).single()) {
            throw ProjectError.invalid("补练请选择与原题不同的文本。");
        }
        var id = UUID.randomUUID();
        var starter = Boolean.TRUE.equals(form.short_practice()) ? starter(form,source,id) : null;
        save(id,teacher,form,batch,position,source.preview(),starter);
        if (recipients!=null) {
            for (var recipient : recipients) {
                db.sql("INSERT INTO example_recipients(example_id,student_id,source_attempt_id) VALUES (?,?,?)")
                        .param(id).param(recipient.id()).param(previous==null ? null : sources.get(recipient.id())).update();
            }
        }
        return id;
    }

    private JsonNode starter(ExamplePublication form, Source source, UUID id) {
        if (!form.assessedTopics().equals(List.of(LearningAnalytics.Topic.DIRECTION))) {
            throw ProjectError.invalid("支持方向短练只考查支持方向。");
        }
        var template = PracticeComparison.answer(id,source.graph(),source.start()).asObject();
        var relations = template.get("relations");
        long propositions = template.get("spans").valueStream()
                .filter(span -> "proposition".equals(span.get("kind").asString())).count();
        if (propositions!=2 || relations.size()!=1 || !"S".equals(relations.get(0).get("type").asString())) {
            throw ProjectError.invalid("短练的标准图须包含两个命题和一条支持关系。");
        }
        template.putArray("relations");
        return template;
    }

    private void identifyPersonal(Actor actor) {
        db.sql("SELECT set_config('annotation.personal_owner',?,true)")
                .param(actor.user().toString()).query(String.class).single();
    }

    private PersonalMaterial personalMaterial(ExamplePublication.PersonalSource ref) {
        var material = db.sql("""
                SELECT body,graph,layout FROM personal_document_versions WHERE document_id=? AND revision=?
                """).param(ref.document_id()).param(ref.revision()).query((r,i) -> new PersonalMaterial(
                new Source(null,0,new Preview(r.getString(1),"v1.2 个人标注",""),json.readTree(r.getString(2))),
                json.readTree(r.getString(3)))).optional().orElseThrow(ProjectError::missing);
        new PracticeEdit(material.source().preview().text(),material.source().graph(),material.layout())
                .requireComplete(ref.document_id());
        return material;
    }

    private void freezePersonal(Actor teacher, UUID example, ExamplePublication.PersonalSource ref, PersonalMaterial material) {
        db.sql("""
                INSERT INTO example_answers(example_id,project_id,original_start,source_sha256,graph,layout,
                                            personal_document_id,personal_revision)
                VALUES (?,?,0,sha256(convert_to(jsonb_build_array(?::text,?::jsonb,?::jsonb)::text,'UTF8')),
                        ?::jsonb,?::jsonb,?,?)
                """).param(example).param(teacher.project()).param(material.source().preview().text())
                .param(material.source().graph().toString()).param(material.layout().toString())
                .param(material.source().graph().toString()).param(material.layout().toString())
                .param(ref.document_id()).param(ref.revision()).update();
    }

    private List<Recipient> recipients(ExamplePublication form, UUID revision) {
        if (form.roster_revision()==null && form.recipients()==null && form.followup_of()==null) {
            return null; // 兼容旧客户端的全班动态发布；网页的新发布均绑定版本。
        }
        if (!revision.equals(form.roster_revision())) throw rosterChanged();
        var active = db.sql("""
                SELECT u.id,u.login FROM enrollments e JOIN users u ON u.id=e.student_id
                WHERE e.class_id=? AND e.active AND u.enabled ORDER BY u.login
                """).param(form.class_id()).query((r,i) -> new Recipient(r.getObject(1,UUID.class),r.getString(2))).list();
        var names = form.recipients()==null ? Set.<String>of() : Set.copyOf(form.recipients());
        var selected = names.isEmpty() ? active : active.stream().filter(r -> names.contains(r.login())).toList();
        if (selected.isEmpty() || (!names.isEmpty() && names.size()!=selected.size())) throw rosterChanged();
        return selected;
    }

    private Map<UUID,UUID> followupSources(Actor actor, ExamplePublication form, LearningAnalytics.Progress previous,
                                           List<Recipient> recipients) {
        if (previous==null) return Map.of();
        if (form.recipients()==null || form.assessedTopics().size()!=1 ||
                !previous.topics().containsAll(form.assessedTopics()) ||
                !form.class_id().equals(learning.followupClass(actor,previous.example_id()))) {
            throw ProjectError.invalid("请在原班级选择一个原题考点和补练名单。");
        }
        var topic = form.assessedTopics().getFirst();
        var sourceByStudent = new HashMap<UUID,UUID>();
        for (var student : previous.learners()) {
            if (student.eligible() && student.first_outcomes().get(topic)==LearningAnalytics.Outcome.INCORRECT) {
                sourceByStudent.put(student.student_id(),student.first().attempt_id());
            }
        }
        for (var recipient : recipients) {
            if (!sourceByStudent.containsKey(recipient.id())) throw rosterChanged();
        }
        return sourceByStudent;
    }

    private static ProjectError rosterChanged() {
        return new ProjectError(409,"ROSTER_CHANGED","班级名单或考点评价已变化，请刷新后重新确认接收名单。");
    }

    private void save(UUID id, Actor actor, ExamplePublication form, UUID batch, int position, Preview preview, JsonNode starter) {
        var title = form.size()==1 ? form.title() : form.title()+" · "+position;
        db.sql("""
                INSERT INTO examples(id,project_id,class_id,batch_id,position,title,opens_at,closes_at,
                    release_policy,body,guide_version,guide_content,retry_limit,frozen_roster,topics,followup_of,starter_graph)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,string_to_array(?,','),?,?::jsonb)
                """).param(id).param(actor.project()).param(form.class_id()).param(batch).param(position).param(title)
                .param(Timestamp.from(form.opens_at())).param(Timestamp.from(form.closes_at())).param(form.release_policy())
                .param(preview.text()).param(preview.guide_version()).param(preview.guide_content()).param(form.retry_limit())
                .param(form.roster_revision()!=null)
                .param(String.join(",",form.assessedTopics().stream().map(Enum::name).toList())).param(form.followup_of())
                .param(starter==null ? null : starter.toString()).update();
    }

    private void freezeAnswer(Actor actor, UUID example, UUID result, Source source) {
        int count = db.sql("""
                INSERT INTO example_answers(example_id,project_id,work_item_id,result_id,original_start,
                                            source_sha256,graph,layout)
                SELECT ?,project_id,work_item_id,id,?,content_sha256,graph,layout FROM final_results
                WHERE project_id=? AND id=?
                """).param(example).param(source.start()).param(actor.project()).param(result).update();
        if (count!=1) throw ProjectError.missing();
    }
}
