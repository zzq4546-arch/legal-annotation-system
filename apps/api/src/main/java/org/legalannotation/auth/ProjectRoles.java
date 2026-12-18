package org.legalannotation.auth;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.ArrayList;

// 登录会话与成员管理共用同一组能力名称和展示顺序。角色彼此独立。
public final class ProjectRoles {
    private record Capability(String name, String column) {}

    private static final List<Capability> ROLES = List.of(
            new Capability("MANAGE_WORK", "can_manage"),
            new Capability("ANNOTATE", "can_annotate"),
            new Capability("LEAD_REVIEW", "can_review"),
            new Capability("EXPORT", "can_export"),
            new Capability("TEACH", "can_teach"),
            new Capability("PUBLISH_EXAMPLES", "can_publish_examples"));
    public static final List<String> NAMES = ROLES.stream().map(Capability::name).toList();

    private ProjectRoles() {}

    public static List<String> read(ResultSet row) throws SQLException {
        var roles = new ArrayList<String>();
        for (var role : ROLES) {
            if (row.getBoolean(role.column())) roles.add(role.name());
        }
        return List.copyOf(roles);
    }
}
