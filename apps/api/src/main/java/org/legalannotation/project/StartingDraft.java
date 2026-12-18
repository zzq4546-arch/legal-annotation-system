package org.legalannotation.project;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

// 只在已确认归属的分派上按尝试取起稿。退回可从本人的旧快照继续，旧稿始终只读。
@Repository
class StartingDraft {
    private final JdbcClient db;
    private final ObjectMapper json;

    StartingDraft(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    DraftEdit read(Assignments.Progress progress, UUID document, UUID guide) {
        var prior = db.sql("""
                SELECT s.payload,s.layout FROM phase_progress p JOIN submissions s
                  ON s.id=coalesce(p.source_submission_id,p.base_label_submission_id)
                 AND s.assignment_id=p.assignment_id WHERE p.id=?
                """).param(progress.progress_id()).query((r,i) -> new DraftEdit(
                        json.readTree(r.getString(1)),json.readTree(r.getString(2)))).optional();
        if (prior.isPresent()) return prior.get();
        JsonNode spans = progress.segment_set_id() == null ? json.createArrayNode() :
                db.sql("SELECT segments FROM segment_sets WHERE id=?").param(progress.segment_set_id())
                        .query((r,i) -> json.readTree(r.getString(1))).single();
        return new DraftEdit(json.valueToTree(Map.of("schema_version","2.0","offset_unit","utf16",
                "document_version_id",document,"guide_version_id",guide,"spans",spans,
                "units",List.of(),"relations",List.of())),json.createObjectNode());
    }
}
