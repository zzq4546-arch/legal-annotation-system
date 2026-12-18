package org.legalannotation.project;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.legalannotation.project.PracticeMapping.Match;

class PracticeMappingTest {
    @Test
    void matchesUnchangedEdgesWithoutSplittingEmoji() {
        var map = PracticeMapping.derive("甲🙂乙","甲🙃增加乙");
        assertThat(map.ranges()).containsExactly(new Match(0,1,0), new Match(5,6,3));
        assertThat(map.manualOnly()).isTrue();
        var original = PracticeMapping.derive("甲🙂乙","甲🙂乙");
        assertThat(original.ranges()).containsExactly(new Match(0,4,0));
        assertThat(original.manualOnly()).isFalse();
    }

    @Test
    void excludesAmbiguousRepeatedTextAndInsertedIntervals() {
        var repeated = PracticeMapping.derive("甲乙乙丙","甲乙丙");
        assertThat(repeated.ranges()).containsExactly(new Match(0,1,0), new Match(2,3,3));
        assertThat(repeated.manualOnly()).isTrue();
        var inserted = PracticeMapping.derive("甲乙","甲 乙");
        var json = new ObjectMapper();
        assertThat(inserted.requiresManual(json.readTree("[{\"start\":2,\"end\":3}]"))).isFalse();
        assertThat(inserted.requiresManual(json.readTree("[{\"start\":0,\"end\":3}]"))).isTrue();
    }
}
