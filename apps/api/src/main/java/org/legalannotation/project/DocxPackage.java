package org.legalannotation.project;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipInputStream;
import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamConstants;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;

// 只接受标准 DOCX 主文档。逐项核算实际解压字节，不把压缩包内路径写入文件系统。
final class DocxPackage {
    private DocxPackage() {}

    private static final String TYPES = "[Content_Types].xml";
    private static final String MAIN = "word/document.xml";
    private static final String CONTENT = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
    private static final String RELS = "_rels/.rels";
    private static final Set<String> KEPT = Set.of(TYPES,MAIN,RELS);
    private static final int EXPANDED_LIMIT = 32 * 1024 * 1024;
    private static final Set<String> DOCUMENT_LINKS = Set.of(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
            "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument");

    static XMLStreamReader open(byte[] bytes) throws IOException, XMLStreamException {
        var parts = unpack(bytes);
        if (!parts.keySet().containsAll(KEPT)) throw new IOException();
        if (!hasMainType(xml(parts.get(TYPES))) || !hasDocumentLink(xml(parts.get(RELS)))) throw new IOException();
        return xml(parts.get(MAIN));
    }

    private static Map<String,byte[]> unpack(byte[] bytes) throws IOException {
        var parts = new HashMap<String,byte[]>();
        var seen = new HashSet<String>();
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            int remaining = EXPANDED_LIMIT;
            for (var entry=zip.getNextEntry(); entry!=null; entry=zip.getNextEntry()) {
                String name = entry.getName();
                checkEntry(seen,name);
                var buffer = KEPT.contains(name) ? new ByteArrayOutputStream() : null;
                remaining = drain(zip,buffer,remaining);
                if (buffer!=null) parts.put(name,buffer.toByteArray());
            }
        }
        requireDirectory(bytes,seen.size());
        return parts;
    }

    // ZipInputStream 在最后一个本地条目结束后即可返回。再检查 ZIP 目录尾记录，
    // 否则下载中断、整段中央目录丢失的文件也会被当成完整原件冻结。
    private static void requireDirectory(byte[] bytes, int count) throws IOException {
        var buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int last = bytes.length-ZipInputStream.ENDHDR;
        int first = Math.max(0,last-65535);
        for (int pos=last;pos>=first;pos--) {
            if (buffer.getInt(pos)!=ZipInputStream.ENDSIG) continue;
            if (Short.toUnsignedInt(buffer.getShort(pos+ZipInputStream.ENDCOM))!=last-pos) continue;
            if (validDirectory(buffer,pos,count)) return;
        }
        throw new IOException();
    }

    private static boolean validDirectory(ByteBuffer zip, int end, int count) {
        long start = Integer.toUnsignedLong(zip.getInt(end+ZipInputStream.ENDOFF));
        long size = Integer.toUnsignedLong(zip.getInt(end+ZipInputStream.ENDSIZ));
        return start+size==end && size>=ZipInputStream.CENHDR &&
                zip.getInt((int)start)==ZipInputStream.CENSIG &&
                Short.toUnsignedInt(zip.getShort(end+ZipInputStream.ENDTOT))==count;
    }

    private static void checkEntry(Set<String> seen, String name) throws IOException {
        if (!seen.add(name) || name.equalsIgnoreCase("word/vbaProject.bin")) throw new IOException();
        if (seen.size()>2048) throw Extraction.tooLarge();
    }

    private static int drain(ZipInputStream zip, ByteArrayOutputStream output, int remaining) throws IOException {
        byte[] buffer = new byte[8192];
        for (int n=zip.read(buffer); n!=-1; n=zip.read(buffer)) {
            remaining-=n;
            if (remaining<0) throw Extraction.tooLarge();
            if (output!=null) output.write(buffer,0,n);
        }
        return remaining;
    }

    private static XMLStreamReader xml(byte[] bytes) throws XMLStreamException {
        var factory = XMLInputFactory.newDefaultFactory();
        factory.setProperty(XMLInputFactory.SUPPORT_DTD,false);
        factory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES,false);
        factory.setXMLResolver((a,b,c,d) -> { throw new XMLStreamException(); });
        return factory.createXMLStreamReader(new ByteArrayInputStream(bytes));
    }

    private static boolean hasDocumentLink(XMLStreamReader reader) throws XMLStreamException {
        while (reader.hasNext()) {
            if (reader.next()!=XMLStreamConstants.START_ELEMENT) continue;
            if (!"Relationship".equals(reader.getLocalName())) continue;
            var type = reader.getAttributeValue(null,"Type");
            if (DOCUMENT_LINKS.contains(String.valueOf(type))) return internalMain(reader);
        }
        return false;
    }

    private static boolean internalMain(XMLStreamReader reader) {
        var target = reader.getAttributeValue(null,"Target");
        return !"External".equals(reader.getAttributeValue(null,"TargetMode")) &&
                (MAIN.equals(target) || ("/"+MAIN).equals(target));
    }

    private static boolean hasMainType(XMLStreamReader reader) throws XMLStreamException {
        while (reader.hasNext()) {
            if (reader.next()!=XMLStreamConstants.START_ELEMENT) continue;
            if ("Override".equals(reader.getLocalName()) && ("/"+MAIN).equals(reader.getAttributeValue(null,"PartName"))) {
                return CONTENT.equals(reader.getAttributeValue(null,"ContentType"));
            }
        }
        return false;
    }
}
