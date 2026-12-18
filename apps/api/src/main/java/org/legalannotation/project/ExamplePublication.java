package org.legalannotation.project;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import tools.jackson.databind.JsonNode;
import com.fasterxml.jackson.annotation.JsonInclude;

// 对默认不限重试的旧请求保持原序列化指纹，升级后同键仍能确认发布结果。
@JsonInclude(JsonInclude.Include.NON_NULL)
record ExamplePublication(UUID class_id, String title, List<UUID> result_ids, Instant opens_at,
                          Instant closes_at, String release_policy, Integer retry_limit) {
    static ExamplePublication parse(JsonNode body) {
        var fields = body.deepCopy();
        if (fields.isObject()) fields.asObject().remove("retry_limit");
        Inputs.fields(fields, "class_id", "title", "result_ids", "opens_at", "closes_at", "release_policy");
        var open = instant(body.get("opens_at"));
        var close = instant(body.get("closes_at"));
        var policy = Inputs.text(body.get("release_policy"), 32);
        if (!close.isAfter(open)) throw ProjectError.invalid("截止时间必须晚于开放时间。");
        if (!Set.of("AFTER_SUBMISSION", "AFTER_CLOSE").contains(policy)) throw ProjectError.malformed();
        return new ExamplePublication(Inputs.id(body.get("class_id")), Inputs.text(body.get("title"), 100),
                results(body.get("result_ids")), open, close, policy, retryLimit(body.get("retry_limit")));
    }

    private static Integer retryLimit(JsonNode value) {
        if (value==null || value.isNull()) return null;
        if (!value.isIntegralNumber() || !value.canConvertToInt()) throw ProjectError.malformed();
        return checkedLimit(value.asInt());
    }

    private static int checkedLimit(int limit) {
        if (limit<0 || limit==Integer.MAX_VALUE) throw ProjectError.invalid("重试次数应为非负整数，留空表示不限。");
        return limit;
    }

    private static Instant instant(JsonNode node) {
        try {
            var value = OffsetDateTime.parse(Inputs.text(node, 48));
            if (value.getYear()<1 || value.getYear()>9999) throw ProjectError.malformed();
            return value.toInstant().truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        } catch (DateTimeParseException error) {
            throw ProjectError.malformed();
        }
    }

    private static List<UUID> results(JsonNode input) {
        if (!input.isArray() || input.isEmpty() || input.size()>10) {
            throw ProjectError.invalid("每次请选择 1 至 10 份定稿。");
        }
        var ids = new LinkedHashSet<UUID>();
        input.forEach(value -> ids.add(Inputs.id(value)));
        if (ids.size()!=input.size()) throw ProjectError.invalid("同一批次不可重复选择定稿。");
        return List.copyOf(ids);
    }
}
