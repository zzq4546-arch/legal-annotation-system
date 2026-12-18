package org.legalannotation.project;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PracticeComparisonTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void alignsNestedArgumentsAcrossDifferentIdsAndUtf16OriginsWithoutMutatingEitherGraph() {
        var example = UUID.randomUUID();
        var source = graph(8,0);
        var copy = graph(0,1);
        var originalSource = source.toString();
        var originalCopy = copy.toString();
        var mapping = PracticeMapping.derive("甲🙂乙丙","甲🙂 乙丙");
        assertThat(mapping.manualOnly()).isFalse();
        var answer = PracticeComparison.answer(example,source,8);
        assertThat(answer.get("document_version_id").asString()).isEqualTo(example.toString());
        var ranges = json.readTree(json.writeValueAsString(mapping.ranges()));
        var rows = PracticeComparison.compare(copy,ranges,answer);
        assertThat(rows).hasSize(5).allSatisfy(row -> assertThat(row.differences()).isEmpty());
        assertThat(rows.get(1).object_key()).isEqualTo("span:3:4");
        assertThat(source.toString()).isEqualTo(originalSource);
        assertThat(copy.toString()).isEqualTo(originalCopy);
        copy.get("spans").get(1).asObject().put("label","GF");
        assertThat(PracticeComparison.compare(copy,ranges,answer).get(1).differences()).containsExactly("LABEL");
    }

    @Test
    void rejectsPartialMappingsInsteadOfGuessing() {
        var ranges = json.readTree("[{\"start\":0,\"end\":2,\"original_start\":0}]");
        assertThatThrownBy(() -> PracticeComparison.compare(graph(0,0),ranges,graph(0,0)))
                .isInstanceOf(ProjectError.class);
    }

    private JsonNode graph(int start, int gap) {
        var graph = json.createObjectNode();
        var unit = UUID.randomUUID().toString();
        graph.putArray("units").addObject().put("id",unit).put("name","A1");
        var spans = graph.putArray("spans");
        int second = start+3+gap;
        for (int[] range : new int[][]{{start,start+3},{second,second+1},{second+1,second+2}}) {
            spans.addObject().put("id",UUID.randomUUID().toString()).put("unit_id",unit)
                    .put("start",range[0]).put("end",range[1]).put("label","SF");
        }
        var links = graph.putArray("relations");
        var inner = UUID.randomUUID().toString();
        links.addObject().put("id",inner).put("unit_id",unit).put("type","S").putArray("args")
                .add(spans.get(0).get("id")).add(spans.get(1).get("id"));
        links.addObject().put("id",UUID.randomUUID().toString()).put("unit_id",unit).put("type","A")
                .putArray("args").add(spans.get(2).get("id")).add(inner);
        return graph;
    }
}
