package org.legalannotation.project;

import java.util.ArrayList;
import java.util.List;

// 以发布的说理片段为原点，不向学生暴露全文起点。区间均是 UTF-16 左闭右开。
record PracticeMapping(List<Match> ranges, boolean manualOnly) {
    record Match(int start, int end, int original_start) {}

    static PracticeMapping derive(String original, String copy) {
        if (original.equals(copy)) return new PracticeMapping(List.of(new Match(0,copy.length(),0)),false);
        int head = prefix(original,copy);
        int tail = suffix(original,copy);
        // 重复字可能有多种对齐。只保留所有单段替换解释共同的两端，中部不猜测。
        int shorter = Math.min(original.length(),copy.length());
        int left = Math.min(head,shorter-tail);
        int right = Math.min(tail,shorter-head);
        var ranges = new ArrayList<Match>();
        if (left>0) ranges.add(new Match(0,left,0));
        if (right>0) ranges.add(new Match(copy.length()-right,copy.length(),original.length()-right));
        // 中部无法逐字对应或存在多种对齐时，禁止直接套用标准图。
        boolean manual = left+right<original.length() || head+tail>shorter;
        return new PracticeMapping(List.copyOf(ranges),manual);
    }

    private static int prefix(String a, String b) {
        int i=0, limit=Math.min(a.length(),b.length());
        while (i<limit && a.codePointAt(i)==b.codePointAt(i)) i+=Character.charCount(a.codePointAt(i));
        return i;
    }

    private static int suffix(String a, String b) {
        int n=0, limit=Math.min(a.length(),b.length());
        while (n<limit && a.codePointBefore(a.length()-n)==b.codePointBefore(b.length()-n)) {
            n+=Character.charCount(a.codePointBefore(a.length()-n));
        }
        return n;
    }

    boolean requiresManual(tools.jackson.databind.JsonNode spans) {
        if (manualOnly) return true;
        for (var span : spans) {
            int start=span.get("start").asInt(), end=span.get("end").asInt();
            if (ranges.stream().noneMatch(r -> r.start()<=start && end<=r.end())) return true;
        }
        return false;
    }
}
