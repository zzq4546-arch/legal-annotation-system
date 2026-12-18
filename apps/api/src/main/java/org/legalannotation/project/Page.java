package org.legalannotation.project;

import java.util.List;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

record Page<T>(List<T> items, String next_cursor) {}

// 每次多读一行判断是否还有下一页，不另做全表计数。
record PageQuery(Integer limit, String cursor) {
    <R> Page<R> fetch(JdbcClient.StatementSpec statement, RowMapper<R> mapper) {
        int size = pageSize();
        int offset = offset();
        var rows = statement.param("size", size + 1).param("skip", offset).query(mapper).list();
        if (rows.size() <= size) return new Page<>(rows, null);
        return new Page<>(rows.subList(0, size), "p" + (offset + size));
    }

    private int pageSize() {
        if (limit == null) return 30;
        if (limit < 1 || limit > 100) throw ProjectError.malformed();
        return limit;
    }

    private int offset() {
        if (cursor == null) return 0;
        if (!cursor.matches("p[0-9]{1,9}")) throw ProjectError.malformed();
        return Integer.parseInt(cursor.substring(1));
    }
}
