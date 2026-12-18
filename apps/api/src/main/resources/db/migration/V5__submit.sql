-- 运行角色只能追加快照和输入。V1 的唯一键和不可变触发器同样适用于旧库升级。
GRANT SELECT, INSERT ON submissions, reviews, review_inputs TO "${appRole}";
