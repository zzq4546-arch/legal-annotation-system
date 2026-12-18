package org.legalannotation.project;

import java.time.OffsetDateTime;
import java.util.*;
import org.legalannotation.auth.Accounts;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/notifications")
class NotificationController {
    private final JdbcClient db;
    NotificationController(JdbcClient db) { this.db=db; }

    @GetMapping
    Map<String,Object> list(@AuthenticationPrincipal Accounts.Identity me,@RequestParam(required=false) String kind,
                            @RequestParam(required=false) Boolean unread,@RequestParam(defaultValue="0") int offset,@RequestParam(defaultValue="50") int limit) {
        limit=Math.max(1,Math.min(limit,100)); offset=Math.max(0,offset); String k=kind==null?"":kind.strip(); boolean only=Boolean.TRUE.equals(unread);
        String where="WHERE user_id=? AND (?='' OR kind=?) AND (?=false OR read_at IS NULL)"; Object[] args={me.id(),k,k,only};
        long total=db.sql("SELECT count(*) FROM notifications "+where).params(args).query(Long.class).single();
        long unreadCount=db.sql("SELECT count(*) FROM notifications WHERE user_id=? AND read_at IS NULL").param(me.id()).query(Long.class).single();
        var items=db.sql("SELECT id,kind,title,body,link,read_at,created_at FROM notifications "+where+" ORDER BY created_at DESC,id LIMIT ? OFFSET ?").params(args).param(limit).param(offset)
                .query((r,i) -> { var m=new LinkedHashMap<String,Object>(); m.put("id",r.getObject("id",UUID.class)); m.put("kind",r.getString("kind")); m.put("title",r.getString("title")); m.put("body",r.getString("body"));
                    m.put("link",r.getString("link")); m.put("read_at",r.getObject("read_at",OffsetDateTime.class)); m.put("created_at",r.getObject("created_at",OffsetDateTime.class)); return m; }).list();
        return Map.of("items",items,"total",total,"unread",unreadCount);
    }

    @GetMapping("/unread-count")
    Map<String,Object> unread(@AuthenticationPrincipal Accounts.Identity me) {
        return Map.of("unread",db.sql("SELECT count(*) FROM notifications WHERE user_id=? AND read_at IS NULL").param(me.id()).query(Long.class).single());
    }

    @PostMapping("/{id}/read")
    @Transactional
    void read(@AuthenticationPrincipal Accounts.Identity me,@PathVariable UUID id) {
        int n=db.sql("UPDATE notifications SET read_at=coalesce(read_at,clock_timestamp()) WHERE id=? AND user_id=?").param(id).param(me.id()).update();
        if(n==0) throw ProjectError.missing();
    }

    @PostMapping("/read-all")
    @Transactional
    Map<String,Object> readAll(@AuthenticationPrincipal Accounts.Identity me) {
        int n=db.sql("UPDATE notifications SET read_at=clock_timestamp() WHERE user_id=? AND read_at IS NULL").param(me.id()).update();
        return Map.of("updated",n);
    }
}
