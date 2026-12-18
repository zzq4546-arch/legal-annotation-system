package org.legalannotation.project;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.legalannotation.project.ProjectAccess.Actor;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
class ImportReview {
    private final ImportStore imports;
    private final Documents documents;
    private final WorkItems work;
    private final ProjectAccess access;

    ImportReview(ImportStore imports, Documents documents, WorkItems work, ProjectAccess access) {
        this.imports = imports;
        this.documents = documents;
        this.work = work;
        this.access = access;
    }

    TextFile.Preview preview(UUID project, UUID batch, UUID item, int revision) {
        var file = imports.ready(project,batch,item,revision);
        return file.preview(documents.duplicate(project,file.bytes()));
    }

    void confirm(Actor actor, UUID batch, UUID item, JsonNode input) {
        var file = imports.ready(actor.project(),batch,item,revision(input));
        var version = input.has("reuse_version_id") ? reuse(actor,file,input) : freeze(actor,file,input);
        imports.confirm(actor.project(),item,version,file.digest());
        access.audit(actor,null,"IMPORT_CONFIRMED",Map.of("item_id",item,"document_version_id",version));
    }

    private UUID reuse(Actor actor, TextFile file, JsonNode input) {
        Inputs.fields(input,"revision","reuse_version_id");
        var version = Inputs.id(input.get("reuse_version_id"));
        var existing = documents.read(actor.project(),version);
        if (!existing.original_sha256().equals(file.digest())) throw ProjectError.invalid("只能复用原件相同的版本。");
        return version;
    }

    private UUID freeze(Actor actor, TextFile file, JsonNode input) {
        Inputs.fields(input,"revision","original_sha256","extraction_sha256","title","case_type","case_number",
                "corrected_text","reasoning_start","reasoning_end");
        var source = file.corrected(Inputs.text(input.get("extraction_sha256"),64),correction(input.get("corrected_text")));
        var span = source.verify(Inputs.text(input.get("original_sha256"),64),
                integer(input.get("reasoning_start")),integer(input.get("reasoning_end")));
        var data = new Documents.Confirmation(null,Inputs.text(input.get("title"),200),source.filename(),
                source.digest(),span,optional(input.get("case_number")),optional(input.get("case_type")),
                source.extraction().digest(),null);
        var version = documents.freeze(actor,source,data);
        access.audit(actor,null,"DOCUMENT_FROZEN",Map.of("document_version_id",version));
        return version;
    }

    private String correction(JsonNode value) {
        if (value.isNull()) return null;
        if (!value.isString()) throw ProjectError.malformed();
        return value.asString();
    }

    private String optional(JsonNode value) {
        return value.isNull() ? null : Inputs.text(value,100);
    }

    static int revision(JsonNode input) {
        int value = integer(input.path("revision"));
        if (value<=0) throw ProjectError.malformed();
        return value;
    }

    private static int integer(JsonNode node) {
        if (!node.isIntegralNumber() || !node.canConvertToInt()) throw ProjectError.malformed();
        return node.asInt();
    }

    // 全部所选项在同一个项目写事务内创建正式任务。每项只允许从已确认状态分派一次。
    List<UUID> dispatch(Actor actor, UUID batch, JsonNode input) {
        Inputs.fields(input,"item_ids","title","guide_version_id","annotator_ids","lead_user_id");
        var ids = input.get("item_ids");
        if (!ids.isArray() || ids.isEmpty() || ids.size()>20) throw ProjectError.invalid("请勾选 1 至 20 份已确认文书。");
        var title = Inputs.text(input.get("title"),160);
        var rows = imports.items(actor.project(),batch);
        var selected = ids.valueStream().map(Inputs::id).distinct().toList();
        if (selected.size()!=ids.size()) throw ProjectError.invalid("同一项不可重复分派。");
        return selected.stream().map(id -> assign(actor,rows,id,title,input)).toList();
    }

    private UUID assign(Actor actor, List<ImportStore.Item> rows, UUID id, String title, JsonNode input) {
        var item = rows.stream().filter(row -> row.item_id().equals(id)).findFirst().orElseThrow(ProjectError::missing);
        if (!"CONFIRMED".equals(item.state())) throw ImportStore.changed();
        var task = WorkItems.Task.formal(input,item.document_version_id(),title+" · "+item.position());
        var created = work.create(actor,task,null);
        imports.assign(actor.project(),id,created.work_item_id());
        return created.work_item_id();
    }
}
