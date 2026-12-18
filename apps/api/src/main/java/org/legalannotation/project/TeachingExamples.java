package org.legalannotation.project;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
class TeachingExamples {
    record Batch(UUID batch_id, List<UUID> example_ids) {}
    record Preview(String text, String guide_version, String guide_content) {}
    private record Source(UUID work, int start, Preview preview) {}

    private final JdbcClient db;
    private final ProjectAccess access;

    TeachingExamples(JdbcClient db, ProjectAccess access) {
        this.db = db;
        this.access = access;
    }

    Preview preview(Actor actor, UUID result) {
        actor.requirePublisher();
        return source(actor.project(), result).preview();
    }

    // 只能从本项目签发图绑定的版本制作样例。Java 的 substring 与图坐标都按 UTF-16 计数。
    private Source source(UUID project, UUID result) {
        return db.sql("""
                SELECT f.work_item_id, v.body, v.reasoning_start, v.reasoning_end,
                       g.version, coalesce(g.rules->>'content','')
                FROM final_results f
                JOIN document_versions v ON v.project_id=f.project_id AND v.id=(f.graph->>'document_version_id')::uuid
                JOIN guide_versions g ON g.project_id=f.project_id AND g.id=(f.graph->>'guide_version_id')::uuid
                WHERE f.project_id=? AND f.id=?
                  AND f.content_sha256=sha256(convert_to(jsonb_build_array(f.graph,f.layout,f.source_map)::text,'UTF8'))
                """).param(project).param(result).query((row,i) -> {
                    int start = row.getInt(3);
                    String text = row.getString(2).substring(start, row.getInt(4));
                    return new Source(row.getObject(1,UUID.class), start, new Preview(text,row.getString(5),row.getString(6)));
                }).optional().orElseThrow(ProjectError::missing);
    }

    // 一批只写一次回执。任一份材料失效时，整个事务含审计一起回滚。
    Batch publish(Actor teacher, ExamplePublication form) {
        teacher.requirePublisher();
        db.sql("SELECT id FROM classes WHERE project_id=? AND teacher_id=? AND id=?")
                .param(teacher.project()).param(teacher.user()).param(form.class_id())
                .query(UUID.class).optional().orElseThrow(ProjectError::missing);
        if (!form.closes_at().isAfter(Instant.now())) throw ProjectError.invalid("截止时间已过，请重新选择。");
        var batch = UUID.randomUUID();
        var ids = new ArrayList<UUID>();
        for (UUID result : form.result_ids()) {
            var source = source(teacher.project(),result);
            UUID id = save(teacher,form,batch,ids.size()+1,source.preview());
            freezeAnswer(teacher,id,result,source);
            access.audit(teacher,source.work(),"EXAMPLE_PUBLISHED",Map.of("class_id",form.class_id(),
                    "batch_id",batch,"example_id",id,"result_id",result));
            ids.add(id);
        }
        return new Batch(batch,List.copyOf(ids));
    }

    private UUID save(Actor actor, ExamplePublication form, UUID batch, int position, Preview preview) {
        var title = form.result_ids().size()==1 ? form.title() : form.title()+" · "+position;
        return db.sql("""
                INSERT INTO examples(project_id,class_id,batch_id,position,title,opens_at,closes_at,
                    release_policy,body,guide_version,guide_content,retry_limit)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id
                """).param(actor.project()).param(form.class_id()).param(batch).param(position).param(title)
                .param(Timestamp.from(form.opens_at())).param(Timestamp.from(form.closes_at())).param(form.release_policy())
                .param(preview.text()).param(preview.guide_version()).param(preview.guide_content()).param(form.retry_limit())
                .query(UUID.class).single();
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
