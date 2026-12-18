package org.legalannotation.auth;

import java.io.IOException;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

// 仅由 SecurityConfig 放到读取会话之后执行，避免作为普通 Servlet 过滤器重复注册。
final class SessionValidityFilter extends OncePerRequestFilter {
    private final Accounts accounts;

    SessionValidityFilter(Accounts accounts) {
        this.accounts = accounts;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        // 数据库故障期间，携带登录 Cookie 的浏览器也必须能区分存活与就绪。
        return switch (request.getServletPath()) {
            case "/health/live", "/health/ready", "/actuator/health", "/actuator/health/readiness",
                    "/actuator/health/liveness" -> true;
            default -> false;
        };
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        // 会话保存登录时的版本。即使账号已重新启用，旧版本也不能恢复。
        if (auth != null && auth.getPrincipal() instanceof Accounts.Identity user && !accounts.valid(user)) {
            SecurityContextHolder.clearContext();
            var session = request.getSession(false);
            if (session != null) session.invalidate();
        }
        chain.doFilter(request, response);
    }
}
