package org.legalannotation.project;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ArchiveTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void masksUtf16IntervalsAndRewritesEveryReferenceWithoutChangingTheSource() {
        String a = UUID.randomUUID().toString(), b = UUID.randomUUID().toString();
        String group = UUID.randomUUID().toString(), edge = UUID.randomUUID().toString();
        var source = json.readTree("""
                {"schema_version":"2.0","offset_unit":"utf16","document_version_id":"%s","guide_version_id":"%s",
                "units":[{"id":"%s","name":"原单元"}],"spans":[
                {"id":"%s","kind":"proposition","label":"SF","unit_id":"%s","start":1,"end":4},
                {"id":"%s","kind":"proposition","label":"SM","unit_id":"%s","start":5,"end":6}],
                "relations":[{"id":"%s","unit_id":"%s","type":"S","args":["%s","%s"]}]}
                """.formatted(UUID.randomUUID(),UUID.randomUUID(),group,a,group,b,group,edge,group,a,b));
        String before = source.toString();
        var view = TrainingView.create(source,"外甲🙂 乙末",new TextFile.Span(1,6),UUID.randomUUID());
        assertThat(view.text()).isEqualTo("【片段】 【片段】");
        assertThat(view.offsets()).containsExactly(new TrainingView.Replacement(1,4,0,4),
                new TrainingView.Replacement(4,5,4,5),new TrainingView.Replacement(5,6,5,9));
        assertThat(view.graph().toString()).doesNotContain(group,a,b,edge,"原单元");
        var args = view.graph().get("relations").get(0).get("args");
        assertThat(args.get(1)).isEqualTo(view.graph().get("spans").get(1).get("id"));
        assertThat(source.toString()).isEqualTo(before);
        source.get("spans").get(0).asObject().put("end",3);
        assertThatThrownBy(() -> TrainingView.create(source,"外甲🙂 乙末",new TextFile.Span(1,6),UUID.randomUUID()))
                .isInstanceOf(ProjectError.class);
    }

    @Test
    void rejectsRevokedCreatorsAndHidesInternalFailures() {
        var jobs = mock(ArchiveJobs.class);
        var access = mock(ProjectAccess.class);
        var worker = new ArchiveWorker(jobs,access,null,json,null,null);
        var task = new ArchiveJobs.Task(UUID.randomUUID(),UUID.randomUUID(),UUID.randomUUID());
        when(access.exporter(task.project(),task.creator())).thenThrow(ProjectError.forbidden())
                .thenThrow(new IllegalStateException("不应显示的文书"));
        worker.process(task);
        worker.process(task);
        verify(jobs).fail(eq(task),contains("权限"));
        verify(jobs).fail(eq(task),eq("归档生成中断，请核对服务状态后重新生成。"));
        verify(jobs,never()).complete(any(),any());
    }

    @Test
    void validatesArchiveRequestAndKeepsTheInputOrder() {
        var ids = List.of(UUID.randomUUID(),UUID.randomUUID());
        var body = json.valueToTree(Map.of("prefix","../甲:乙","mode","RESEARCH","result_ids",ids));
        assertThat(ArchiveJobs.parse(body)).isEqualTo(new ArchiveJobs.Request("RESEARCH","甲-乙",ids));
        body.asObject().put("mode","OTHER");
        assertThatThrownBy(() -> ArchiveJobs.parse(body)).isInstanceOf(ProjectError.class);
        body.asObject().put("mode","TRAINING").putArray("result_ids");
        assertThatThrownBy(() -> ArchiveJobs.parse(body)).isInstanceOf(ProjectError.class);
    }
}
