package org.legalannotation.project;

import java.io.IOException;
import java.util.Set;
import javax.xml.stream.XMLStreamConstants;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;

// 仅按主文档的 XML 次序收集实际正文，段落跨多个文字片段时不插入分隔符。
final class DocxText {
    private static final Set<String> OMIT = Set.of("del","moveFrom","txbxContent");
    private static final Set<String> WORD = Set.of("http://schemas.openxmlformats.org/wordprocessingml/2006/main",
            "http://purl.oclc.org/ooxml/wordprocessingml/main");
    private final Extraction.Builder result = new Extraction.Builder();
    private final StringBuilder paragraph = new StringBuilder();
    private int paragraphs;
    private int table;
    private int tableDepth;
    private boolean inParagraph;

    static Extraction read(byte[] bytes) throws IOException, XMLStreamException {
        return new DocxText().extract(DocxPackage.open(bytes));
    }

    private Extraction extract(XMLStreamReader reader) throws XMLStreamException {
        requireRoot(reader);
        boolean body = false;
        while (reader.hasNext()) {
            var event = reader.next();
            if (event==XMLStreamConstants.START_ELEMENT) body |= start(reader);
            if (event==XMLStreamConstants.END_ELEMENT) end(reader);
        }
        if (!body) throw new XMLStreamException();
        return result.finish("DOCX / 1");
    }

    private static void requireRoot(XMLStreamReader reader) throws XMLStreamException {
        reader.nextTag();
        if (!word(reader) || !"document".equals(reader.getLocalName())) throw new XMLStreamException();
    }

    private static boolean word(XMLStreamReader reader) {
        return reader.getNamespaceURI()!=null && WORD.contains(reader.getNamespaceURI());
    }

    private boolean start(XMLStreamReader reader) throws XMLStreamException {
        if (!word(reader)) return false;
        var tag = reader.getLocalName();
        if (OMIT.contains(tag)) skip(reader);
        else if ("tbl".equals(tag)) enterTable();
        else if ("p".equals(tag)) inParagraph=true;
        else append(reader,tag);
        return "body".equals(tag);
    }

    private void enterTable() {
        if (tableDepth++==0) table++;
    }

    private void append(XMLStreamReader reader, String tag) throws XMLStreamException {
        if (!inParagraph) return;
        switch (tag) {
            case "t" -> paragraph.append(reader.getElementText());
            case "tab" -> paragraph.append('\t');
            case "br", "cr" -> paragraph.append('\n');
            default -> { }
        }
    }

    private void end(XMLStreamReader reader) {
        if (!word(reader)) return;
        if ("tbl".equals(reader.getLocalName())) tableDepth--;
        if (!"p".equals(reader.getLocalName())) return;
        var label = tableDepth==0 ? "" : "表 " + table + " · ";
        result.add(label + "段落 " + (++paragraphs),paragraph.toString());
        paragraph.setLength(0);
        inParagraph=false;
    }

    private static void skip(XMLStreamReader reader) throws XMLStreamException {
        int depth = 1;
        while (depth>0) {
            int event = reader.next();
            if (event==XMLStreamConstants.START_ELEMENT) depth++;
            if (event==XMLStreamConstants.END_ELEMENT) depth--;
        }
    }
}
