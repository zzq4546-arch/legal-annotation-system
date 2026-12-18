package org.legalannotation.project;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.Locale;
import org.springframework.web.multipart.MultipartFile;

// 原件摘要用于比对两次上传。文本摘要和全部区间统一基于去 BOM、换行归一后的正文。
record TextFile(String filename, byte[] bytes, String text, String digest, Extraction extraction) {
    record Span(int start, int end) {}
    record Preview(String text, String offset_unit, int utf16_length, String original_sha256,
                   Span suggested_reasoning_span, String extraction_sha256, String parser,
                   java.util.List<Extraction.Location> locations, Documents.Summary duplicate) {}

    static TextFile read(MultipartFile file, String pasted) throws IOException {
        if ((file == null) == (pasted == null)) throw ProjectError.malformed();
        String name = file == null ? "粘贴正文.txt" : Inputs.required(file.getOriginalFilename(),255);
        byte[] bytes = file == null ? pasted.getBytes(StandardCharsets.UTF_8) : file.getBytes();
        return parse(name,bytes);
    }

    static TextFile parse(String name, byte[] bytes) {
        var extraction = extract(name,bytes);
        return new TextFile(name,bytes,extraction.text(),HexFormat.of().formatHex(Receipts.sha256(bytes)),extraction);
    }

    private static Extraction extract(String name, byte[] bytes) {
        var format = extension(name);
        return switch (format) {
            case "txt" -> txt(bytes);
            case "pdf" -> parse(format,bytes,"%PDF-");
            case "docx" -> parse(format,bytes,"PK\003\004");
            case "doc" -> throw new ProjectError(415,"UNSUPPORTED_INPUT","请先将旧版 DOC 转换为 DOCX。");
            default -> throw unsupported();
        };
    }

    static String extension(String name) {
        if (!name.contains(".")) throw unsupported();
        return name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
    }

    private static Extraction parse(String format, byte[] bytes, String signature) {
        if (bytes.length>10*1024*1024) throw Extraction.tooLarge();
        if (!startsWith(bytes,signature)) throw unsupported();
        return ExtractionWorker.parse(format,bytes);
    }

    private static boolean startsWith(byte[] bytes, String prefix) {
        return bytes.length>=prefix.length() &&
                prefix.equals(new String(bytes,0,prefix.length(),StandardCharsets.US_ASCII));
    }

    private static Extraction txt(byte[] bytes) {
        if (bytes.length>Extraction.TEXT_LIMIT) throw Extraction.tooLarge();
        if (startsWith(bytes,"%PDF-") || startsWith(bytes,"PK\003\004")) throw unsupported();
        var text = decode(bytes);
        if (text.isBlank()) throw ProjectError.invalid("文件中没有可标注的正文。");
        return new Extraction("UTF-8 / 1",text,java.util.List.of());
    }

    private static String decode(byte[] bytes) {
        try {
            var text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            if (text.indexOf(0) >= 0) throw unsupported();
            if (text.startsWith("\uFEFF")) text = text.substring(1);
            return Extraction.normalize(text);
        } catch (CharacterCodingException ex) {
            throw unsupported();
        }
    }

    private static ProjectError unsupported() {
        return new ProjectError(415,"UNSUPPORTED_INPUT","请核对扩展名和文件内容，支持 UTF-8 TXT、PDF 和 DOCX。");
    }

    Preview preview() {
        return preview(null);
    }

    Preview preview(Documents.Summary duplicate) {
        var span = text.isBlank() ? null : new Span(0,text.length());
        return new Preview(text,"utf16",text.length(),digest,span,extraction.digest(),
                extraction.parser(),extraction.locations(),duplicate);
    }

    // 二进制原件的解析结果可能因解析器或字体变动而变化。旧 TXT 请求仍可仅核对原件。
    TextFile corrected(String expected, String correction) {
        checkExtraction(expected,correction);
        if (correction==null) return this;
        var body = Extraction.normalize(correction);
        if (body.isBlank()) throw ProjectError.invalid("请先录入可标注的正文。");
        return new TextFile(filename,bytes,body,digest,extraction);
    }

    private void checkExtraction(String expected, String correction) {
        if (expected==null && correction==null && extension(filename).equals("txt")) return;
        if (!extraction.digest().equals(expected)) throw changed();
    }

    private static ProjectError changed() {
        return new ProjectError(409,"DOCUMENT_PREVIEW_CHANGED","文件或提取稿与预览不一致，请重新预览。");
    }

    Span verify(String expected, int start, int end) {
        if (!digest.equals(expected)) {
            throw changed();
        }
        checkBounds(start, end);
        if (text.substring(start, end).isBlank()) throw ProjectError.invalid("请选中有正文的范围。");
        return new Span(start, end);
    }

    private void checkBounds(int start, int end) {
        if (start < 0 || start >= end || end > text.length()) {
            throw ProjectError.invalid("范围不能为空或超出正文。");
        }
        checkBoundary(text, start);
        checkBoundary(text, end);
    }

    static void checkBoundary(String text, int offset) {
        if (offset < text.length() && Character.isLowSurrogate(text.charAt(offset))) {
            throw ProjectError.invalid("起点或终点切断了一个字符，请重新选择。");
        }
    }
}
