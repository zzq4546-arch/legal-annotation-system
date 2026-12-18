package org.legalannotation.project;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts.FontName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ExtractionTest {
    // verify 中的 Chrome 测试复用这里真实生成的合成原件。二进制文件只写到构建目录。
    private static final Path FIXTURES = Path.of("target","test-documents");

    @Test
    void preservesPageOrderAndEmptyPages() throws Exception {
        var bytes = pdf(true);
        var source = PdfText.read(bytes);
        assertThat(source.text()).isEqualTo("First page\n\nThird page");
        assertThat(source.locations()).containsExactly(new Extraction.Location("第 1 页",0,10),
                new Extraction.Location("第 2 页",11,11),new Extraction.Location("第 3 页",12,22));
        Files.createDirectories(FIXTURES);
        Files.write(FIXTURES.resolve("pages.pdf"),bytes);
        var blank = pdf(false);
        assertThat(PdfText.read(blank).text()).isBlank();
        Files.write(FIXTURES.resolve("blank.pdf"),blank);
    }

    @Test
    void keepsRunsTablesAndSupplementaryCharactersInOrder() throws Exception {
        var bytes = docx("""
                <w:p><w:r><w:t>案首🙂</w:t></w:r></w:p>
                <w:p><w:r><w:t>本院</w:t></w:r><w:del><w:r><w:delText>旧字</w:delText></w:r></w:del>
                  <w:r><w:t>认为，</w:t><w:tab/><w:t xml:space="preserve"> 文本甲。</w:t></w:r></w:p>
                <w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格乙。</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
                <w:p><w:r><w:t>判决如下：</w:t><w:br/><w:t>尾部</w:t></w:r></w:p>
                """,false);
        var source = DocxText.read(bytes);
        assertThat(source.text()).isEqualTo("案首🙂\n本院认为，\t 文本甲。\n表格乙。\n判决如下：\n尾部");
        assertThat(source.locations()).hasSize(4);
        assertThat(source.locations().get(1).start()).isEqualTo(5);
        var cell = source.locations().get(2);
        assertThat(cell.label()).isEqualTo("表 1 · 段落 3");
        assertThat(source.text().substring(cell.start(),cell.end())).isEqualTo("表格乙。");
        Files.createDirectories(FIXTURES);
        Files.write(FIXTURES.resolve("paragraphs.docx"),bytes);
    }

    @Test
    void refusesWrongSignaturesAndCountsIgnoredZipParts() throws Exception {
        var fake = new MockMultipartFile("file","fake.pdf","application/pdf",new byte[]{1,2,3});
        assertThatThrownBy(() -> TextFile.read(fake,null)).isInstanceOf(ProjectError.class);
        var big = docx("<w:p/>",true);
        assertThatThrownBy(() -> DocxText.read(big)).isInstanceOf(ProjectError.class).hasMessageContaining("超过");
    }

    @Test
    void rejectsArchiveWithCompleteLocalEntriesButNoCentralDirectory() throws IOException {
        var complete = docx("<w:p/>",false);
        var truncated = java.util.Arrays.copyOf(complete,complete.length-22);
        assertThatThrownBy(() -> DocxText.read(truncated)).isInstanceOf(IOException.class);
    }

    @Test
    void bindsCorrectionsToThePreviewAndValidatesTheCorrectedRange() throws Exception {
        var original = TextFile.read(null,"甲🙂乙");
        assertThatThrownBy(() -> original.corrected("bad","变动")).hasMessageContaining("预览不一致");
        var corrected = original.corrected(original.preview().extraction_sha256(),"甲\r\n🙂");
        assertThat(corrected.extraction().text()).isEqualTo(original.text());
        assertThat(corrected.text()).isEqualTo("甲\n🙂");
        assertThatThrownBy(() -> corrected.verify(original.digest(),0,3)).hasMessageContaining("切断");
        assertThat(corrected.verify(original.digest(),2,4).start()).isEqualTo(2);
    }

    private static byte[] pdf(boolean text) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var pdf = new PDDocument()) {
            if (text) page(pdf,"First page");
            pdf.addPage(new PDPage());
            if (text) page(pdf,"Third page");
            pdf.save(bytes);
        }
        return bytes.toByteArray();
    }

    private static void page(PDDocument doc, String text) throws IOException {
        var page = new PDPage();
        doc.addPage(page);
        try (var out = new PDPageContentStream(doc,page)) {
            out.beginText();
            out.setFont(new PDType1Font(FontName.HELVETICA),12);
            out.newLineAtOffset(40,740);
            out.showText(text);
            out.endText();
        }
    }

    private static byte[] docx(String body, boolean extra) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(bytes)) {
            entry(zip,"[Content_Types].xml","""
                    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                      <Override PartName="/word/document.xml"
                        ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
                    </Types>""");
            entry(zip,"_rels/.rels","""
                    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                      <Relationship Id="rId1" Target="word/document.xml"
                        Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/>
                    </Relationships>""");
            entry(zip,"word/document.xml","""
                    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                      <w:body>%s</w:body>
                    </w:document>""".formatted(body));
            if (extra) {
                zip.putNextEntry(new ZipEntry("word/media/unused"));
                var block = new byte[1024*1024];
                for (int i=0;i<32;i++) zip.write(block);
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }

    private static void entry(ZipOutputStream zip, String name, String value) throws IOException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(value.getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
    }
}
