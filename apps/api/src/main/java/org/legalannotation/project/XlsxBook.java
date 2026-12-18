package org.legalannotation.project;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.*;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

// 只写本项目需要的 SpreadsheetML 子集。逐行压缩，不在临时目录落地正文，也不为矩阵空格分配单元格。
final class XlsxBook implements AutoCloseable {
    private static final String MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    private static final String OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    private static final String RELS = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">";
    private static final String TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
    private static final Pattern SPECIAL = Pattern.compile("_(?=x[0-9a-fA-F]{4}_)|[\\x00-\\x08\\x0b-\\x1f\\ufffe\\uffff]");
    private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    private final ZipOutputStream zip = new ZipOutputStream(bytes);
    private final Writer out = new BufferedWriter(new OutputStreamWriter(zip,StandardCharsets.UTF_8));
    private final List<String> names = new ArrayList<>();
    private int row;

    // 工作表名来自程序固定标题。所有业务数据只能通过 cells 写入。
    void sheet(String name, int[] widths, String... header) throws IOException {
        finishSheet();
        names.add(name);
        entry("xl/worksheets/sheet"+names.size()+".xml");
        out.write("<worksheet xmlns=\""+MAIN+"\"><sheetViews><sheetView workbookViewId=\"0\">"
                +"<pane xSplit=\"1\" ySplit=\"1\" topLeftCell=\"B2\" activePane=\"bottomRight\" state=\"frozen\"/>"
                +"</sheetView></sheetViews><cols>");
        for (int i=0; i<Math.min(widths.length,header.length); i++) {
            int last = i==widths.length-1 ? header.length : i+1;
            out.write("<col min=\""+(i+1)+"\" max=\""+last+"\" width=\""+widths[i]+"\" customWidth=\"1\"/>");
        }
        out.write("</cols><sheetData>");
        row = 0;
        cells((Object[])header);
    }

    void cells(Object... values) throws IOException {
        writeRow(row==0 ? 28 : 42,values);
    }

    void prose(String text, Object... prefix) throws IOException {
        Object[] values = Arrays.copyOf(prefix,prefix.length+1);
        values[prefix.length] = text;
        int lines = 1 + text.length()/28 + (int)text.chars().filter(c -> c=='\n').count();
        writeRow(Math.max(42,lines*16),values);
    }

    private void writeRow(int height, Object[] values) throws IOException {
        startRow(height);
        for (int i=0; i<values.length; i++) cell(i,values[i]);
        out.write("</row>");
    }

    void sparse(String label, SortedMap<Integer,String> values) throws IOException {
        startRow(28);
        cell(0,label);
        for (var item : values.entrySet()) cell(item.getKey(),item.getValue());
        out.write("</row>");
    }

    private void startRow(int height) throws IOException {
        row++;
        out.write("<row r=\""+row+"\" ht=\""+height+"\" customHeight=\"1\">");
    }

    static String column(int index) {
        var letters = new StringBuilder();
        for (int n=index+1; n>0; n=(n-1)/26) letters.append((char)('A'+(n-1)%26));
        return letters.reverse().toString();
    }

    private void cell(int index, Object value) throws IOException {
        if (value==null) return;
        out.write("<c r=\""+column(index)+row+"\" s=\""+(row==1 ? 1 : 0)+"\"");
        if (value instanceof Integer) out.write("><v>"+value+"</v></c>");
        else out.write(" t=\"inlineStr\"><is><t xml:space=\"preserve\">"+text(value.toString())+"</t></is></c>");
    }

    // 双层转义。先保护字面量 _xHHHH_ 和 XML 禁用字符，再转义 XML 文本。包括 = 开头的值一律无公式。
    private static String text(String value) {
        return SPECIAL.matcher(value).replaceAll(m -> "_x%04X_".formatted((int)m.group().charAt(0)))
                .replace("&","&amp;").replace("<","&lt;").replace(">","&gt;");
    }

    private void finishSheet() throws IOException {
        if (row>0) out.write("</sheetData></worksheet>");
    }

    private void entry(String path) throws IOException {
        out.flush();
        var part = new ZipEntry(path);
        part.setTimeLocal(LocalDateTime.of(2000,1,1,0,0));
        zip.putNextEntry(part);
    }

    private void part(String path, String content) throws IOException {
        entry(path);
        out.write(content);
    }

    private String relation(int id, String type, String path) {
        return "<Relationship Id=\"rId"+id+"\" Type=\""+OFFICE+"/"+type+"\" Target=\""+path+"\"/>";
    }

    private String override(String file, String type) {
        return "<Override PartName=\"/xl/"+file+".xml\" ContentType=\""+TYPE+type+"+xml\"/>";
    }

    byte[] finish() throws IOException {
        finishSheet();
        var book = new StringBuilder("<workbook xmlns=\""+MAIN+"\" xmlns:r=\""+OFFICE+"\"><sheets>");
        var refs = new StringBuilder(RELS).append(relation(1,"styles","styles.xml"));
        var types = new StringBuilder("""
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                """).append(override("workbook","sheet.main")).append(override("styles","styles"));
        for (int i=1; i<=names.size(); i++) {
            String path = "worksheets/sheet"+i;
            book.append("<sheet name=\""+names.get(i-1)+"\" sheetId=\""+i+"\" r:id=\"rId"+(i+1)+"\"/>");
            refs.append(relation(i+1,"worksheet",path+".xml"));
            types.append(override(path,"worksheet"));
        }
        part("xl/workbook.xml",book+"</sheets></workbook>");
        part("xl/_rels/workbook.xml.rels",refs+"</Relationships>");
        part("_rels/.rels",RELS+relation(1,"officeDocument","xl/workbook.xml")+"</Relationships>");
        part("[Content_Types].xml",types+"</Types>");
        part("xl/styles.xml",STYLES);
        out.flush();
        zip.finish();
        return bytes.toByteArray();
    }

    @Override public void close() throws IOException { out.close(); }

    private static final String STYLES = """
            <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
              <fonts count="2">
                <font><sz val="10"/><name val="Microsoft YaHei"/></font>
                <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
              </fonts>
              <fills count="3">
                <fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
                <fill><patternFill patternType="solid"><fgColor rgb="FF274B64"/></patternFill></fill>
              </fills>
              <borders count="1"><border/></borders>
              <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
              <cellXfs count="2">
                <xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1">
                  <alignment vertical="center" wrapText="1"/></xf>
                <xf xfId="0" numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1" applyAlignment="1">
                  <alignment horizontal="center" vertical="center" wrapText="1"/></xf>
              </cellXfs>
              <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
            </styleSheet>
            """;
}
