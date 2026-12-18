package org.legalannotation.project;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.file.Path;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import tools.jackson.databind.ObjectMapper;

// 单份预览、冻结共用短生命周期解析进程。标准输入只传原件，标准输出只传提取稿。
// 进程不加载 Spring 容器或数据库配置。先限并发，再启动，超时直接终止子进程。
public final class ExtractionWorker {
    private static final Semaphore SLOTS = new Semaphore(2);
    private static final int OUTPUT_LIMIT = 18 * 1024 * 1024;
    private static final int TOO_LARGE = 3;
    private static final int UNREADABLE = 4;

    private ExtractionWorker() {}

    static Extraction parse(String format, byte[] bytes) {
        if (!SLOTS.tryAcquire()) throw unavailable();
        try {
            var process = command(format).start();
            try {
                return await(process,bytes);
            } finally {
                process.destroyForcibly();
            }
        } catch (IOException e) {
            throw unavailable();
        } finally {
            SLOTS.release();
        }
    }

    private static ProcessBuilder command(String format) {
        var main = ExtractionWorker.class.getName();
        var classPath = System.getProperty("java.class.path");
        // 可执行 Spring Boot JAR 内的依赖由同包的启动器加载。测试和 IDE 直接走普通类路径。
        var entry = classPath.endsWith(".jar") && ExtractionWorker.class.getClassLoader().getClass().getName()
                .startsWith("org.springframework.boot.loader.") ? "org.springframework.boot.loader.launch.PropertiesLauncher" : main;
        var builder = new ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),
                "-Xmx192m","-XX:MaxDirectMemorySize=32m","-XX:ActiveProcessorCount=1","-Djava.awt.headless=true",
                "-Dloader.main="+main,"-cp",classPath,entry,format);
        builder.environment().keySet().removeIf(name -> !java.util.Set.of("SystemRoot","WINDIR","TEMP","TMP",
                "HOME","USERPROFILE","LOCALAPPDATA","APPDATA","LANG").contains(name));
        return builder.redirectError(ProcessBuilder.Redirect.DISCARD);
    }

    private static Extraction await(Process process, byte[] bytes) {
        var task = new FutureTask<>(() -> exchange(process,bytes));
        Thread.startVirtualThread(task);
        try {
            return task.get(20,TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            if (e.getCause() instanceof ProjectError error) throw error;
            throw unavailable();
        } catch (TimeoutException e) {
            throw ProjectError.invalid("解析超时，请拆分文书后重试。");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable();
        }
    }

    private static Extraction exchange(Process process, byte[] bytes) throws IOException, InterruptedException {
        try (var output = process.getOutputStream()) {
            output.write(bytes);
        }
        byte[] result;
        try (var input = process.getInputStream()) {
            result = input.readNBytes(OUTPUT_LIMIT+1);
            if (result.length>OUTPUT_LIMIT) throw Extraction.tooLarge();
        }
        return switch (process.waitFor()) {
            case 0 -> new ObjectMapper().readValue(result,Extraction.class);
            case TOO_LARGE -> throw Extraction.tooLarge();
            case UNREADABLE -> throw new ProjectError(415,"UNSUPPORTED_INPUT","无法解析原件，请核对文件格式、完整性和加密状态。");
            default -> throw unavailable();
        };
    }

    private static ProjectError unavailable() {
        return new ProjectError(503,"PARSER_UNAVAILABLE","解析服务暂不可用，请稍后重试。");
    }

    public static void main(String[] args) {
        var response = System.out;
        System.setOut(new PrintStream(OutputStream.nullOutputStream()));
        try {
            var bytes = System.in.readAllBytes();
            var result = "pdf".equals(args[0]) ? PdfText.read(bytes) : DocxText.read(bytes);
            new ObjectMapper().writeValue(response,result);
        } catch (ProjectError e) {
            System.exit(e.status==413 ? TOO_LARGE : UNREADABLE);
        } catch (Exception e) {
            System.exit(UNREADABLE);
        }
    }
}
