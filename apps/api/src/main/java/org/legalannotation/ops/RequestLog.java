package org.legalannotation.ops;

import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.atomic.LongAdder;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 5)
public class RequestLog extends OncePerRequestFilter {
    final LongAdder denied = new LongAdder();
    final LongAdder conflicts = new LongAdder();
    final LongAdder saveFailures = new LongAdder();
    final LongAdder faults = new LongAdder();

    public static UUID id() {
        String id = MDC.get("request_id");
        return id == null ? UUID.randomUUID() : UUID.fromString(id);
    }

    // 不信任请求头或原始路径。仅写入固定分类、服务端编号、状态与耗时。
    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        String number = UUID.randomUUID().toString();
        res.setHeader("X-Request-ID", number);
        long start = System.nanoTime();
        int status = 500;
        try (var scope = MDC.putCloseable("request_id", number)) {
            chain.doFilter(req,res);
            status = res.getStatus();
        } catch (IOException | ServletException | RuntimeException failure) {
            // 仅记录预定义类别，绝不透传 JDBC、解析器或用户输入中的异常内容。
            LoggerFactory.getLogger("operations").warn("event=request_failure request_id={} cause={}",
                    number, category(failure));
            throw failure;
        } finally {
            String path = req.getRequestURI();
            if (path.startsWith("/api/") || status >= 400) {
                boolean save = ("PATCH".equals(req.getMethod()) || "POST".equals(req.getMethod())) && path.endsWith("/draft")
                        || "PUT".equals(req.getMethod()) && path.contains("/practice/attempts/");
                String kind = save ? "SAVE" : path.startsWith("/api/v1/auth/") ? "AUTH" : "API";
                record(kind,status);
                LoggerFactory.getLogger("operations").info("event=http request_id={} kind={} status={} ms={}",
                        number, kind, status, (System.nanoTime()-start)/1_000_000);
            }
        }
    }

    static String category(Throwable failure) {
        String result = "OTHER";
        // 过滤器和事务管理器可能多次包装同一异常。限制深度以免循环引用。
        for (int depth = 0; failure != null && depth < 16; depth++, failure = failure.getCause()) {
            if (failure instanceof java.sql.SQLTransientConnectionException) return "DB_CONNECTION_BUSY";
            if (failure instanceof java.sql.SQLTimeoutException) return "DB_TIMEOUT";
            if (failure instanceof java.sql.SQLException || failure instanceof org.springframework.dao.DataAccessException
                    || failure instanceof org.springframework.transaction.CannotCreateTransactionException) result = "DATABASE";
            if (failure instanceof IOException && result.equals("OTHER")) result = "IO";
        }
        return result;
    }

    void record(String kind, int status) {
        if (status==403 || status==429 || status==401 && kind.equals("AUTH")) denied.increment();
        if (status==409 || status==412) conflicts.increment();
        if ("SAVE".equals(kind) && status>=400) saveFailures.increment();
        if (status>=500) faults.increment();
    }
}
