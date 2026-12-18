package org.legalannotation.project;

import java.io.IOException;
import java.io.StringWriter;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.text.PDFTextStripper;

// 只读取文字层。一次遍历整个文档，缺失内容流的空页也要保留实际页码。
final class PdfText extends PDFTextStripper {
    private final StringWriter pageText = new StringWriter();
    private final Extraction.Builder result = new Extraction.Builder();
    private int written;

    private PdfText() throws IOException {
        setSortByPosition(true);
        setLineSeparator("\n");
        setPageEnd("");
    }

    static Extraction read(byte[] bytes) throws IOException {
        try (var document = Loader.loadPDF(bytes)) {
            if (document.isEncrypted()) throw new IOException("encrypted PDF");
            int pages = document.getNumberOfPages();
            if (pages<=0 || pages>500) throw Extraction.tooLarge();
            var parser = new PdfText();
            parser.writeText(document,parser.pageText);
            parser.fillUntil(pages);
            return parser.result.finish("PDFBox " + org.apache.pdfbox.util.Version.getVersion() + " / 1");
        }
    }

    @Override
    protected void endPage(PDPage page) throws IOException {
        super.endPage(page);
        fillUntil(getCurrentPageNo()-1);
        add(pageText.toString());
        pageText.getBuffer().setLength(0);
    }

    private void fillUntil(int number) {
        while (written<number) add("");
    }

    private void add(String text) {
        result.add("第 " + (++written) + " 页",text);
    }
}
