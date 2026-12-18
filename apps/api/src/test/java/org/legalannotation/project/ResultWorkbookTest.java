package org.legalannotation.project;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Element;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.assertj.core.api.Assertions.assertThat;

class ResultWorkbookTest {
    private final ObjectMapper json = new ObjectMapper();
    private final UUID id = UUID.randomUUID();

    private ResultExports.Export example(String text, JsonNode graph, String layout) {
        var result = new FinalResults.Result(id,id,id,1,"hash",id,"2026-12-14","FINALIZED");
        var document = new Documents.Document(id,id,1,"=1+2","hash","hash",text,
                new TextFile.Span(0,text.length()),"utf16",json.createObjectNode());
        return new ResultExports.Export("1.0",result,document,new GuideSummary(id,"v1.2","hash"),
                id,List.of(id,id),graph,json.readTree(layout),json.createObjectNode());
    }

    private Map<String,String> parts(byte[] bytes) throws IOException {
        var parts = new HashMap<String,String>();
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            for (var entry=zip.getNextEntry(); entry!=null; entry=zip.getNextEntry()) {
                parts.put(entry.getName(),new String(zip.readAllBytes(),StandardCharsets.UTF_8));
            }
        }
        return parts;
    }

    // 重新解析成品的单元格引用，避免仅比对生成前的中间数据。
    private Map<String,String> cells(Map<String,String> parts, int sheet) throws Exception {
        String xml = parts.get("xl/worksheets/sheet"+sheet+".xml");
        var parser = DocumentBuilderFactory.newInstance().newDocumentBuilder();
        var doc = parser.parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));
        assertThat(doc.getElementsByTagName("f").getLength()).isZero();
        var cells = new LinkedHashMap<String,String>();
        var nodes = doc.getElementsByTagName("c");
        for (int i=0; i<nodes.getLength(); i++) {
            var cell = (Element)nodes.item(i);
            cells.put(cell.getAttribute("r"),cell.getTextContent());
        }
        return cells;
    }

    @Test
    void keepsForwardReferencesRolesAndDisplayNumbersSeparateFromOriginalNumbers() throws Exception {
        var graph = json.readTree("""
                {"units":[{"id":"u","name":"@外部<&>"}],"spans":[
                  {"id":"a","label":"SM-C","kind":"proposition","unit_id":"u","start":0,"end":2},
                  {"id":"b","label":"SF","kind":"proposition","unit_id":"u","start":2,"end":3},
                  {"id":"c","label":"GM-L","kind":"proposition","unit_id":"u","start":3,"end":4},
                  {"id":"d","label":"SF","kind":"proposition","unit_id":"u","start":4,"end":5},
                  {"id":"n","label":"Non-O","kind":"non_proposition","unit_id":null,"start":5,"end":6}],
                 "relations":[
                  {"id":"r1","type":"A","args":["d","r2"],"unit_id":"u"},
                  {"id":"r2","type":"S","args":["r3","d"],"unit_id":"u"},
                  {"id":"r3","type":"M","args":["r4","c"],"unit_id":"u"},
                  {"id":"r4","type":"J","args":["b","a"],"unit_id":"u"}]}
                """);
        var data = example("🙂甲乙丙丁",graph,"{\"order\":[\"d\",\"b\",\"c\",\"a\"]}");
        byte[] bytes = ResultWorkbook.generate(data);
        assertThat(ResultWorkbook.generate(data)).isEqualTo(bytes);
        var parts = parts(bytes);
        assertThat(cells(parts,1)).containsEntry("B2","=1+2");
        assertThat(cells(parts,2)).containsEntry("B2","@外部<&>");
        assertThat(cells(parts,4)).containsEntry("A2","P1").containsEntry("B2","P4").containsEntry("K2","🙂")
                .containsEntry("D2","命题 / SM / SM-C").containsEntry("D4","命题 / GM / GM-L")
                .containsEntry("A6","N1").containsEntry("D6","非命题 / Non-O").doesNotContainKey("B6");
        assertThat(cells(parts,5)).containsEntry("H3","r2").containsEntry("F3","R2").containsEntry("E3","目标")
                .containsEntry("H8","b").containsEntry("H9","a").containsEntry("D9","2");
        assertThat(cells(parts,6)).containsEntry("F2","A 来源 →").containsEntry("G6","A → 目标")
                .containsEntry("G8","S 来源 →").containsEntry("D8","M → 目标")
                .containsEntry("C9","J 成员 1 无向").containsEntry("I3","J 成员 1 无向").doesNotContainValue("N1");
    }

    @Test
    void preservesLongTextEmojisLineBreaksAndLiteralFormulaPrefixesWithoutAnyNodes() throws Exception {
        String text = "=<&> ".repeat(83)+"甲乙丙丁🙂"+"\n".repeat(25)+" 末尾 ";
        var graph = json.readTree("""
                {"units":[],"spans":[{"id":"n","label":"JD","kind":"non_proposition","unit_id":null,
                "start":0,"end":%d}],"relations":[]}
                """.formatted(text.length()));
        var parts = parts(ResultWorkbook.generate(example(text,graph,"{}")));
        assertThat(cells(parts,3).get("D2")).hasSize(419);
        for (int sheet : List.of(3,4)) {
            var values = cells(parts,sheet);
            var pieces = values.entrySet().stream().filter(e -> e.getKey().startsWith(sheet==3 ? "D" : "K"))
                    .skip(1).map(Map.Entry::getValue).toList();
            assertThat(String.join("",pieces)).isEqualTo(text);
        }
        assertThat(cells(parts,6)).containsOnlyKeys("A1");
    }

    @Test
    void splitsWideSparseMatrixAtExcelColumnLimitAndKeepsLastEdge() throws Exception {
        var graph = json.readTree("{\"units\":[],\"spans\":[],\"relations\":[]}");
        for (int i=0; i<10000; i++) {
            graph.get("spans").asArray().addObject().put("id","p"+i).put("kind","proposition")
                    .put("unit_id","u").put("label","SF").put("start",i).put("end",i+1);
        }
        for (int i=1; i<=6384; i++) {
            graph.get("relations").asArray().addObject().put("id","r"+i).put("type","S")
                    .put("unit_id","u").putArray("args").add("p0").add("p"+i);
        }
        var parts = parts(ResultWorkbook.generate(example("甲".repeat(10000),graph,"{}")));
        assertThat(parts.get("xl/worksheets/sheet6.xml")).contains("r=\"XFD1\"").doesNotContain("r=\"XFE1\"");
        assertThat(cells(parts,7)).containsEntry("B1","R6384").containsEntry("B2","S 来源 →")
                .containsEntry("A16385","R6384");
    }
}
