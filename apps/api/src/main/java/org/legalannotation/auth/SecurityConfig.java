package org.legalannotation.auth;

import java.io.IOException;
import java.util.UUID;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.security.web.csrf.CsrfException;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import tools.jackson.databind.ObjectMapper;

@Configuration
class SecurityConfig {
    record Problem(String code, String message, UUID request_id) {
        Problem(String code, String message) {
            this(code, message, org.legalannotation.ops.RequestLog.id());
        }
    }

    @Bean
    PasswordEncoder passwords() {
        return new Argon2PasswordEncoder(16, 32, 1, 19456, 2);
    }

    @Bean
    HttpSessionSecurityContextRepository contexts() {
        return new HttpSessionSecurityContextRepository();
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http, Accounts accounts, ObjectMapper mapper,
                                 HttpSessionSecurityContextRepository contexts, JdbcClient db) throws Exception {
        var csrf = new HttpSessionCsrfTokenRepository();
        csrf.setHeaderName("X-CSRF-Token");
        return http
                .headers(h -> h.contentSecurityPolicy(c -> c.policyDirectives(
                        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                        + "img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")))
                .securityContext(c -> c.securityContextRepository(contexts))
                .requestCache(c -> c.disable())
                .logout(c -> c.disable())
                .csrf(c -> c.csrfTokenRepository(csrf))
                .authorizeHttpRequests(a -> a
                        .requestMatchers(org.springframework.http.HttpMethod.GET, "/", "/index.html", "/assets/**").permitAll()
                        .requestMatchers("/api/v1/auth/login", "/api/v1/auth/csrf",
                                "/api/v1/auth/password", "/api/v1/public/**",
                                "/health/live", "/health/ready", "/actuator/health",
                                "/actuator/health/liveness", "/actuator/health/readiness").permitAll()
                        .anyRequest().authenticated())
                .exceptionHandling(e -> e
                        .authenticationEntryPoint((req, res, ex) -> error(mapper, res, 401,
                                new Problem("UNAUTHENTICATED", "请登录后继续。")))
                        .accessDeniedHandler((req, res, ex) -> error(mapper, res, 403,
                                ex instanceof CsrfException
                                        ? new Problem("CSRF_INVALID", "请刷新安全令牌。")
                                        : new Problem("FORBIDDEN", "当前账号没有此权限。"))))
                .addFilterAfter(new SessionValidityFilter(accounts), SecurityContextHolderFilter.class)
                .addFilterAfter(new MaintenanceFilter(db, mapper), SessionValidityFilter.class)
                .build();
    }

    private static void error(ObjectMapper mapper, HttpServletResponse response,
                              int status, Problem problem) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        mapper.writeValue(response.getOutputStream(), problem);
    }
}
