package org.legalannotation.auth;

import java.io.IOException;
import java.util.Set;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

// M6-09B：维护模式必须真实影响业务，而不只是一个设置标记。
// 规则：普通账号（含已登录）访问业务 API 返回 503 MAINTENANCE；仅保留登录/退出、安全令牌、/me 与公开配置，
// 使登录页能显示维护说明、管理员能登录后关闭维护。ADMIN / SUPER_ADMIN 仍可操作以完成维护与恢复。
final class MaintenanceFilter extends OncePerRequestFilter {
    private static final Set<String> EXEMPT = Set.of(
            "/api/v1/auth/login", "/api/v1/auth/csrf", "/api/v1/auth/password", "/api/v1/auth/logout",
            "/api/v1/me", "/api/v1/public/config");
    private final JdbcClient db;
    private final ObjectMapper mapper;

    MaintenanceFilter(JdbcClient db, ObjectMapper mapper) { this.db = db; this.mapper = mapper; }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        String path = request.getServletPath();
        if (!path.startsWith("/api/v1/") || EXEMPT.contains(path)) { chain.doFilter(request, response); return; }
        boolean maintenance;
        try {
            maintenance = db.sql("SELECT maintenance FROM system_settings WHERE id=1").query(Boolean.class).optional().orElse(false);
        } catch (DataAccessException unavailable) {
            // 数据库故障由既有错误处理返回，不能在这里伪装成“维护中”。
            chain.doFilter(request, response); return;
        }
        if (!maintenance || isStaff()) { chain.doFilter(request, response); return; }
        response.setStatus(503);
        response.setContentType("application/json;charset=UTF-8");
        mapper.writeValue(response.getOutputStream(), new SecurityConfig.Problem("MAINTENANCE", "系统维护中，普通账号暂时无法访问业务数据，请稍后再试。"));
    }

    private boolean isStaff() {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof Accounts.Identity id)) return false;
        return db.sql("SELECT EXISTS(SELECT FROM users WHERE id=? AND enabled AND auth_version=? AND system_role IN ('ADMIN','SUPER_ADMIN'))")
                .param(id.id()).param(id.version()).query(Boolean.class).single();
    }
}
