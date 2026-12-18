package org.legalannotation.project;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.ObjectMapper;
import static org.assertj.core.api.Assertions.*;

class DraftTest {
    private final ObjectMapper json = new ObjectMapper();
    private final String text = "引言\n甲🙂𠮷\n乙　末";
    private final TextFile.Span range = new TextFile.Span(3, 11);

    private String span(int start, int end) {
        return """
            {"id":"%s","kind":"pending","start":%d,"end":%d,"unit_id":null,"label":null}
            """.formatted(UUID.randomUUID(), start, end);
    }

    private void check(String... spans) {
        var graph = json.readTree("{\"spans\":[" + String.join(",", spans) + "]}");
        new DraftEdit(graph, json.createObjectNode()).checkSegments(text, range);
    }

    @Test
    void permitsAdjacentPartialAndClearedDrafts() {
        check();
        check(span(3, 4), span(4, 6), span(6, 8), span(9, 10));
        check(span(3, 11));
    }

    @Test
    void validatesAbsoluteUtf16Coordinates() {
        for (var bad : new String[]{span(2, 4), span(10, 12), span(4, 4), span(4, 5),
                span(7, 8), span(8, 9), span(10, 11), span(3, 4).replace("\"start\":3", "\"start\":3.5")}) {
            assertThatThrownBy(() -> check(bad)).isInstanceOf(ProjectError.class);
        }
        assertThatThrownBy(() -> check(span(4, 8), span(6, 9))).hasMessageContaining("重叠");
        assertThatThrownBy(() -> check(span(9, 10), span(3, 4))).isInstanceOf(ProjectError.class);
    }

    // 浏览器初切和 Java 使用同一份人工核对的原文、绝对坐标与预期文字。
    @Test
    void readsSameFrozenSlicesAsBrowser() throws Exception {
        try (var input = DraftTest.class.getResourceAsStream("/segmentation-t03.json")) {
            var sample = json.readTree(input);
            var source = sample.get("text").asString();
            var bounds = sample.get("reasoning_span");
            var reasoning = new TextFile.Span(bounds.get("start").asInt(), bounds.get("end").asInt());
            var graph = json.createObjectNode();
            var spans = graph.putArray("spans");
            for (var expected : sample.get("spans")) {
                int start = expected.get("start").asInt();
                int end = expected.get("end").asInt();
                spans.add(json.readTree(span(start, end)));
                assertThat(source.substring(start, end)).isEqualTo(expected.get("text").asString());
            }
            new DraftEdit(graph, json.createObjectNode()).checkSegments(source, reasoning);
            assertThatThrownBy(() -> TextFile.checkBoundary(source, source.indexOf("𠮷") + 1))
                    .isInstanceOf(ProjectError.class).hasMessageContaining("切断");
        }
    }

    @Test
    void validatesIdentityAndStage() {
        var item = span(3, 4);
        assertThatThrownBy(() -> check(item, item)).hasMessageContaining("ID");
        assertThatThrownBy(() -> check(item.replace("pending", "proposition"))).isInstanceOf(ProjectError.class);
        assertThatThrownBy(() -> check(item.replace("null", "\"SF\""))).isInstanceOf(ProjectError.class);
    }

    @Test
    void onlyOneCompleteStrongTagIsAllowed() {
        var expected = new DraftTag(UUID.randomUUID(), 12);
        var request = new MockHttpServletRequest();
        request.addHeader("If-Match", expected.header());
        assertThat(DraftTag.requireExisting(request)).isEqualTo(expected);
        request.addHeader("If-Match", expected.header());
        assertThatThrownBy(() -> DraftTag.requireExisting(request)).isInstanceOf(ProjectError.class);
        for (String value : new String[]{"*", "W/" + expected.header(), expected.header() + ", " + expected.header(),
                expected.header().replace("-r12", "-r0"), expected.header().replace("-r12", "-r99999999999999999999")}) {
            request.removeHeader("If-Match");
            request.addHeader("If-Match", value);
            assertThatThrownBy(() -> DraftTag.requireExisting(request)).isInstanceOf(ProjectError.class);
        }
    }
}
