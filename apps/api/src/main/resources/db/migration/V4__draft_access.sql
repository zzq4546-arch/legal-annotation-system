-- V1 已按当前事务的项目与本人身份限制可见行。开放首存和条件更新，保留现有数据及行级策略。
GRANT SELECT, INSERT (progress_id, payload, layout),
      UPDATE (revision, payload, layout, updated_at)
      ON drafts TO "${appRole}";
