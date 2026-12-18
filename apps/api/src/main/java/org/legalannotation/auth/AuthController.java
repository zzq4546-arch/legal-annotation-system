package org.legalannotation.auth;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.logout.CookieClearingLogoutHandler;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import static org.legalannotation.auth.SecurityConfig.Problem;

@RestController
@RequestMapping("/api/v1")
class AuthController {
    private static final int MAX_FAILURES = 10;
    private static final int MAX_LOGIN_LENGTH = 120;
    private static final int MAX_PASSWORD_LENGTH = 1024;

    private final Accounts accounts;
    private final HttpSessionSecurityContextRepository contexts;
    private final Cache<String, AtomicInteger> attempts = Caffeine.newBuilder()
            .maximumSize(10000).expireAfterWrite(Duration.ofMinutes(1)).build();

    AuthController(Accounts accounts, HttpSessionSecurityContextRepository contexts) {
        this.accounts = accounts;
        this.contexts = contexts;
    }

    @GetMapping("/auth/csrf")
    ResponseEntity<?> csrf(CsrfToken csrf) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of("token", csrf.getToken()));
    }

    @PostMapping(value="/auth/password", consumes="application/json")
    ResponseEntity<?> password(@RequestBody JsonNode input, HttpServletRequest request) {
        if (input.size()!=3 || !input.path("code").isString() || !input.path("login").isString()
                || !input.path("password").isString()) return invalid();
        String login = input.get("login").asString().strip();
        String password = input.get("password").asString();
        String code = input.get("code").asString();
        if (!validLength(login,MAX_LOGIN_LENGTH) || !code.matches("[0-9a-f]{64}")
                || password.strip().length()<12 || password.length()>MAX_PASSWORD_LENGTH) return invalid();
        var counter = attempts.get(request.getRemoteAddr(), key -> new AtomicInteger());
        if (counter.incrementAndGet()>MAX_FAILURES)
            return ResponseEntity.status(429).body(new Problem("RATE_LIMITED","尝试过多，请稍后再试。"));
        if (!accounts.redeem(login,code,password))
            return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST","账号或设置码无效。"));
        counter.decrementAndGet();
        return ResponseEntity.noContent().build();
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<?> invalid() {
        return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST", "请检查账号和密码格式。"));
    }

    // 严格按 LoginRequest 读取两个字符串，拒绝额外字段和数字等隐式转换。
    private static boolean hasCredentialFields(JsonNode input) {
        return input.size() == 2
                && input.path("login").isString()
                && input.path("password").isString();
    }

    private static boolean validLength(String value, int maximum) {
        return !value.isEmpty() && value.length() <= maximum;
    }

    private static UsernamePasswordAuthenticationToken readCredentials(JsonNode input) {
        if (!hasCredentialFields(input)) return null;
        // 只去掉账号两端的空白，密码按原样匹配。
        String login = input.get("login").asString().strip();
        String password = input.get("password").asString();
        if (!validLength(login, MAX_LOGIN_LENGTH) || !validLength(password, MAX_PASSWORD_LENGTH)) {
            return null;
        }
        return UsernamePasswordAuthenticationToken.unauthenticated(login, password);
    }

    @PostMapping(value = "/auth/login", consumes = "application/json")
    ResponseEntity<?> login(@RequestBody JsonNode input, HttpServletRequest request, HttpServletResponse response) {
        var credentials = readCredentials(input);
        if (credentials == null) return invalid();

        // 先限流再执行高成本的 Argon2，重复建立匿名会话不能绕过同一来源的限制。
        var counter = attempts.get(request.getRemoteAddr(), key -> new AtomicInteger());
        if (counter.incrementAndGet() > MAX_FAILURES) {
            return ResponseEntity.status(429).body(new Problem("RATE_LIMITED", "尝试过多，请稍后再试。"));
        }
        try {
            var authenticated = accounts.authenticate(credentials);
            accounts.touchLogin((Accounts.Identity) authenticated.getPrincipal());
            startSession(authenticated, request, response);
            // 先占用一次尝试，成功后归还。并发请求也要遵守同一个上限。
            counter.decrementAndGet();
            return ResponseEntity.noContent().build();
        } catch (BadCredentialsException rejected) {
            return ResponseEntity.status(401).body(new Problem("UNAUTHENTICATED", "账号或密码错误。"));
        }
    }

    private void startSession(Authentication authenticated, HttpServletRequest request,
                              HttpServletResponse response) {
        // 废弃匿名会话及其 CSRF 令牌，再将身份保存到新会话。
        request.getSession().invalidate();
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authenticated);
        SecurityContextHolder.setContext(context);
        contexts.saveContext(context, request, response);
    }

    @GetMapping("/me")
    Accounts.Me me(@AuthenticationPrincipal Accounts.Identity user) {
        return accounts.current(user);
    }

    @PostMapping("/auth/logout")
    ResponseEntity<?> logout(HttpServletRequest request, HttpServletResponse response) {
        SecurityContextHolder.clearContext();
        request.getSession().invalidate();
        String name = request.getServletContext().getSessionCookieConfig().getName();
        new CookieClearingLogoutHandler(name == null ? "JSESSIONID" : name).logout(request, response, null);
        return ResponseEntity.noContent().build();
    }
}
