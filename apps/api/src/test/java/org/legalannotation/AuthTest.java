package org.legalannotation;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties="annotation.imports.enabled=false", webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class AuthTest {
    @Value("${local.server.port}") int port;
    @Autowired ObjectMapper mapper;
    @Autowired Flyway flyway;
    @Autowired PasswordEncoder passwords;
    private final HttpClient client = HttpClient.newHttpClient();

    private HttpResponse<String> call(String path, String cookie, String token, String body, int status)
            throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1/" + path));
        if (cookie != null) request.header("Cookie", cookie);
        if (token != null) request.header("X-CSRF-Token", token);
        if (body != null) request.header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body));
        var response = client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as(path).isEqualTo(status);
        if (status >= 400) {
            var error = mapper.readTree(response.body());
            assertThat(error.path("request_id").asString()).isNotBlank();
            assertThat(error.path("message").asString()).isNotBlank();
        }
        return response;
    }

    private String cookie(HttpResponse<String> response) {
        String header = response.headers().firstValue("Set-Cookie").orElseThrow();
        assertThat(header).startsWith("JSESSIONID=").contains("HttpOnly", "SameSite=Lax");
        return header.split(";")[0];
    }

    private String token(HttpResponse<String> response) {
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
        return mapper.readTree(response.body()).get("token").asString();
    }

    @Test
    void invalidLoginFieldsAreRejectedBeforeAuthentication() throws Exception {
        var anonymous = call("auth/csrf", null, null, null, 200);
        String cookie = cookie(anonymous);
        String csrf = token(anonymous);
        var invalidRequests = List.of(
                Map.of(),
                Map.of("login", "alice"),
                Map.of("login", "alice", "password", "test", "role", "manager"),
                Map.of("login", 123, "password", "test"),
                Map.of("login", "alice", "password", 123),
                Map.of("login", "   ", "password", "test"),
                Map.of("login", "alice", "password", ""),
                Map.of("login", "a".repeat(121), "password", "test"),
                Map.of("login", "alice", "password", "a".repeat(1025)));
        for (var input : invalidRequests) {
            var body = mapper.writeValueAsString(input);
            assertThat(call("auth/login", cookie, csrf, body, 400).body()).contains("INVALID_REQUEST");
        }
    }

    @Test
    void sessionLifecycleAndAbuseLimits() throws Exception {
        var owner = JdbcClient.create(flyway.getConfiguration().getDataSource());
        var id = UUID.randomUUID();
        var password = UUID.randomUUID().toString();
        var hash = passwords.encode(password);
        assertThat(hash).startsWith("$argon2id$");
        owner.sql("INSERT INTO users(id,login,password_hash) VALUES (?,?,?)")
                .param(id).param(id.toString()).param(hash).update();
        try {
            String body = """
                    {"login":"%s","password":"%s"}
                    """.formatted(id, password);
            verifyLoginAndLogout(body, id, password, hash);
            verifyRevocationAndRateLimit(owner, id, body, password);
        } finally {
            owner.sql("DELETE FROM users WHERE id=?").param(id).update();
        }
    }

    private void verifyLoginAndLogout(String body, UUID id, String password, String hash) throws Exception {
        call("me", null, null, null, 401);
        var anonymous = call("auth/csrf", null, null, null, 200);
        String old = cookie(anonymous);
        String csrf = token(anonymous);
        assertThat(call("auth/login", old, null, body, 403).body()).contains("CSRF_INVALID");
        call("auth/login", old, csrf, body.replace(password, "wrong"), 401);
        String active = cookie(call("auth/login", old, csrf, body, 204));
        assertThat(active).isNotEqualTo(old);
        call("me", old, null, null, 401);
        assertThat(call("me", active, null, null, 200).body())
                .contains(id.toString()).doesNotContain("password", hash);
        call("auth/logout", active, csrf, "", 403);
        String fresh = token(call("auth/csrf", active, null, null, 200));
        var logout = call("auth/logout", active, fresh, "", 204);
        var cleared = logout.headers().firstValue("Set-Cookie").orElseThrow();
        assertThat(cleared).startsWith("JSESSIONID=;").contains("Path=/");
        assertThat(cleared.contains("Max-Age=0") || cleared.contains("01 Jan 1970")).isTrue();
        call("me", active, null, null, 401);
    }

    private void verifyRevocationAndRateLimit(JdbcClient owner, UUID id, String body, String password)
            throws Exception {
        var next = call("auth/csrf", null, null, null, 200);
        var session = cookie(call("auth/login", cookie(next), token(next), body, 204));
        owner.sql("UPDATE users SET enabled=false WHERE id=?").param(id).update();
        var retry = call("auth/csrf", null, null, null, 200);
        String retryCookie = cookie(retry);
        String retryToken = token(retry);
        call("auth/login", retryCookie, retryToken, body, 401);
        owner.sql("UPDATE users SET enabled=true WHERE id=?").param(id).update();
        // 停用期间没有访问过的会话，在重新启用后也必须失效。
        call("me", session, null, null, 401);
        for (int i = 0; i < 8; i++) {
            call("auth/login", retryCookie, retryToken, body.replace(password, "wrong"), 401);
        }
        assertThat(call("auth/login", retryCookie, retryToken, body, 429).body()).contains("RATE_LIMITED");
    }
}
