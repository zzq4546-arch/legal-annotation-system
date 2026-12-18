package org.legalannotation.project;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.legalannotation.project.ResultExports.Export;

// 通过管道调用本机固定渲染入口。只传图和必要的布局字段，禁止客户端提供图片、程序或文件路径。
@Component
class FigureRenderer {
    interface Sink { void put(String name, byte[] bytes) throws IOException; }
    private final ObjectMapper json;
    private final File web;
    private final Semaphore slots = new Semaphore(2);

    FigureRenderer(ObjectMapper json, @Value("${annotation.figures.web:../web}") String web) {
        this.json = json;
        this.web = Path.of(web).toAbsolutePath().normalize().toFile();
    }

    byte[] single(Export data, String unit, String format) {
        if (!Set.of("png","svg","jpg").contains(format)) throw ProjectError.missing();
        if (!unit.equals("all") && !units(data).contains(unit)) throw ProjectError.missing();
        var bytes = new ByteArrayOutputStream();
        render(data,unit,format,(name,content) -> bytes.writeBytes(content));
        if (bytes.size()==0) throw ProjectError.missing();
        return bytes.toByteArray();
    }

    void all(Export data, Sink sink) {
        if (!data.graph().get("units").isEmpty()) render(data,"","",sink);
    }

    private List<String> units(Export data) {
        return data.graph().get("units").valueStream().map(u -> Inputs.id(u.get("id")).toString()).toList();
    }

    private void render(Export data, String unit, String format, Sink sink) {
        if (!slots.tryAcquire()) throw unavailable();
        try {
            var builder = new ProcessBuilder("node","render-figures.mjs").directory(web);
            builder.environment().keySet().removeIf(name -> !Set.of("SYSTEMROOT","WINDIR","TEMP","TMP","HOME",
                    "USERPROFILE","LOCALAPPDATA","APPDATA","PATH","PROGRAMFILES","PROGRAMFILES(X86)","LANG")
                    .contains(name.toUpperCase(Locale.ROOT)));
            var process = builder.redirectError(ProcessBuilder.Redirect.DISCARD).start();
            try {
                exchange(process,data,unit,format,sink);
            } finally {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
            }
        } catch (IOException failure) {
            throw unavailable();
        } finally {
            slots.release();
        }
    }

    private void exchange(Process process, Export data, String unit, String format, Sink sink) throws IOException {
        // 到时终止子进程，读写随之结束。只有调用线程接触 ZIP，避免超时后还有线程写入。
        var watchdog = watchdog(process);
        try {
            send(process,data,unit,format);
            read(process,unit.isEmpty() ? units(data) : List.of(unit),format,sink);
        } finally {
            watchdog.interrupt();
        }
    }

    private Thread watchdog(Process process) {
        return Thread.startVirtualThread(() -> {
            try {
                if (!process.waitFor(60,TimeUnit.SECONDS)) {
                    process.descendants().forEach(ProcessHandle::destroyForcibly);
                    process.destroyForcibly();
                }
            } catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
        });
    }

    private void send(Process process, Export data, String unit, String format) throws IOException {
        var layout = json.createObjectNode();
        for (var key : List.of("positions","order")) if (data.layout().has(key)) layout.set(key,data.layout().get(key));
        try (var out = process.getOutputStream()) {
            out.write(json.writeValueAsBytes(Map.of("graph",data.graph(),"layout",layout,"unit",unit,"format",format)));
        }
    }

    private void read(Process process, List<String> units, String format, Sink sink) throws IOException {
        try (var reader = process.inputReader(StandardCharsets.UTF_8)) {
            for (var id : units) {
                images(id,files(reader,id),format,sink);
            }
            if (reader.readLine()!=null || process.waitFor()!=0) throw unavailable();
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw unavailable();
        }
    }

    private JsonNode files(BufferedReader reader, String id) throws IOException {
        String line = reader.readLine();
        if (line==null) throw unavailable();
        var row = json.readTree(line);
        if (!id.equals(row.path("unit").asString(""))) throw unavailable();
        return row.get("files");
    }

    private void images(String id, JsonNode files, String format, Sink sink) throws IOException {
        if (files.isEmpty()) return;
        var types = format.isEmpty() ? List.of("svg","png","jpg") : List.of(format);
        for (String type : types) {
            var bytes = Base64.getDecoder().decode(files.get(type).asString());
            if (bytes.length==0) throw unavailable();
            sink.put(id+"."+type,bytes);
        }
    }

    private ProjectError unavailable() {
        return new ProjectError(503,"PARSER_UNAVAILABLE","图示生成失败，请检查本机 Node、Chrome 和前端依赖后重试。");
    }
}
