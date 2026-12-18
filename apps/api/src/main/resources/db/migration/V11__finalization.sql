-- V1 已定义冻结触发器与单轮唯一约束，只补签发、回执和来源回查所需权限。
GRANT SELECT, INSERT ON final_results, finalize_requests TO "${appRole}";
