package org.legalannotation.project;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import static org.assertj.core.api.Assertions.*;

class QualityTest {
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Test
    void alignsUnifiedIdsAndSeparatesKindFromSubtype() {
        var item = JSON.readTree("""
                {"phase":"LABELING","review":null,"pair":[
                  {"spans":[{"id":"a","kind":"proposition","label":"GM-L"},
                            {"id":"b","kind":"proposition","label":"SF"}]},
                  {"spans":[{"id":"b","kind":"non_proposition","label":"IS"},
                            {"id":"a","kind":"proposition","label":"GM-I"}]}
                ]}
                """);
        var score = QualityController.score(item);
        assertThat(score.matched()).isZero();
        assertThat(score.basic()).isEqualTo(1);
        assertThat(score.differences()).containsEntry("LABEL",2).containsEntry("KIND",1);
    }

    @Test
    void noComparableRelationsWhenBothEmpty() {
        var item = JSON.readTree("""
                {"phase":"RELATING","review":null,"pair":[
                  {"units":[],"spans":[],"relations":[]},{"units":[],"spans":[],"relations":[]}
                ]}
                """);
        var score = QualityController.score(item);
        assertThat(score.denominator()).isZero();
        assertThat(score.differences()).isEmpty();
    }

    @Test
    void reverseDirectionCountsTwoDistinctKeys() {
        UUID a = UUID.randomUUID(), b = UUID.randomUUID(), unit = UUID.randomUUID();
        var graph = JSON.readTree("""
                {"units":[{"id":"%s","name":"A1"}],
                 "spans":[{"id":"%s","start":0,"end":1,"unit_id":"%s"},
                          {"id":"%s","start":1,"end":2,"unit_id":"%s"}],
                 "relations":[{"id":"%s","type":"S","unit_id":"%s","args":["%s","%s"]}]}
                """.formatted(unit,a,unit,b,unit,UUID.randomUUID(),unit,a,b));
        var other = graph.deepCopy();
        other.get("relations").get(0).asObject().putArray("args").add(b.toString()).add(a.toString());
        var item = JSON.createObjectNode().put("phase","RELATING").putNull("review");
        item.putArray("pair").add(graph).add(other);
        var score = QualityController.score(item);
        assertThat(score.matched()).isZero();
        assertThat(score.denominator()).isEqualTo(2);
        assertThat(score.differences()).containsEntry("DIRECTION",2);
    }
}
