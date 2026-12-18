package org.legalannotation.project;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.assertj.core.api.Assertions.*;

class RelationRulesTest {
    private final ObjectMapper json = new ObjectMapper();
    private final UUID unit = UUID.randomUUID();
    private final List<UUID> ids = new ArrayList<>();
    private final List<Object> spans = new ArrayList<>();

    RelationRulesTest() {
        for (var code : List.of("SF","SM-C","GM-L","IS","AS","SS","JG","JD","Non-O")) {
            int n = ids.size();
            ids.add(UUID.randomUUID());
            var s = json.createObjectNode();
            s.put("id",ids.get(n).toString()).put("start",n).put("end",n+1).put("label",code);
            if (n<3) s.put("kind","proposition").put("unit_id",unit.toString());
            else s.put("kind","non_proposition").putNull("unit_id");
            spans.add(s);
        }
        for (int n=0; n<6; n++) ids.add(UUID.randomUUID());
    }

    private Object link(int n, String type, int... args) {
        return Map.of("id",ids.get(9+n),"type",type,"unit_id",unit,
                "args",Arrays.stream(args).mapToObj(ids::get).toList());
    }

    private JsonNode graph(Object... links) {
        return json.valueToTree(Map.of("spans",spans,"relations",links,
                "units",List.of(Map.of("id",unit,"name","A1"))));
    }

    private void validate(Object... links) {
        var graph = graph(links);
        RelationRules.validate(graph,graph);
    }

    @Test
    void comparesNestedGraphsByIntervalEvenWithDifferentIdsAndForwardReferences() {
        var other = new RelationRulesTest();
        var a = new GraphComparison(graph(link(0,"J",0,1),link(1,"M",9,2),link(2,"S",10,1)));
        var b = new GraphComparison(other.graph(other.link(2,"S",10,1),other.link(1,"M",9,2),other.link(0,"J",1,0)));
        assertThat(a.compare(b)).hasSize(12).allSatisfy(row -> {
            assertThat(row.left().id()).isNotEqualTo(row.right().id());
            assertThat(row.differences()).isEmpty();
        });
    }

    @Test
    void separatesReversedChangedAndAbsentRelations() {
        var a = new GraphComparison(graph(link(0,"I",0,1),link(1,"S",1,2),link(2,"A",1,2)));
        var b = new GraphComparison(graph(link(0,"I",1,0),link(1,"S",2,1)));
        var rows = a.compare(b);
        assertThat(rows.get(9).differences()).isEmpty();
        assertThat(rows.subList(10,13)).extracting(GraphComparison.Row::differences)
                .containsExactly(List.of("DIRECTION"),List.of("MISSING"),List.of("DIRECTION"));
        var empty = new GraphComparison(graph());
        assertThat(empty.compare(empty)).hasSize(9);
        assertThat(a.compare(empty)).filteredOn(r -> r.right()==null).hasSize(3);
    }

    @Test
    void separatesAmbiguousUnitNamesFromUniqueMappings() {
        var original = graph();
        var ambiguous = original.deepCopy();
        ((tools.jackson.databind.node.ArrayNode)ambiguous.get("units")).addObject()
                .put("id",UUID.randomUUID().toString()).put("name","A1");
        var rows = new GraphComparison(original).compare(new GraphComparison(ambiguous));
        assertThat(rows.getFirst().differences()).containsExactly("UNIT");
        assertThat(rows.getLast().differences()).isEmpty();
    }

    @Test
    void rejectsAllSixNonPropositionsAndDanglingInputs() {
        validate();
        for (int i=3; i<9; i++) {
            var bad = link(0,"S",i,0);
            assertThatThrownBy(() -> validate(bad)).hasMessageContaining("R1").hasMessageContaining("非命题");
        }
        assertThatThrownBy(() -> validate(link(1,"S",9,1))).hasMessageContaining("不存在");
    }

    @Test
    void checksTypesIdentityAndDirection() {
        validate(link(0,"J",0,1),link(1,"M",9,2),link(2,"S",10,1),link(3,"A",0,11));
        validate(link(0,"I",0,1),link(1,"S",1,2));
        validate(link(0,"S",0,1),link(1,"S",1,0));
        assertThatThrownBy(() -> validate(link(0,"I",0,1),link(1,"S",0,2))).hasMessageContaining("序号最大");
        assertThatThrownBy(() -> validate(link(0,"M",2,0))).hasMessageContaining("方向");
        assertThatThrownBy(() -> validate(link(0,"J",0,1),link(1,"J",1,0))).hasMessageContaining("重复");
        assertThatThrownBy(() -> validate(link(0,"A",0,1),link(1,"A",2,9))).hasMessageContaining("参数");
        assertThatThrownBy(() -> validate(link(0,"J",10,1),link(1,"M",9,2))).hasMessageContaining("R1 → R2 → R1");
    }
}
