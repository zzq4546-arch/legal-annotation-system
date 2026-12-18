# M0-03 首条流程的数据库与事务设计

首条流程使用 PostgreSQL，范围为一份 TXT、两位独立标注员和一名主裁。表、字段类型、外键、约束和索引以 Flyway 迁移为准。此处说明 Java 服务怎样使用这些表。 [建表 SQL](../../apps/api/src/main/resources/db/migration/V1__annotation_core.sql) · [操作指南](../GUIDE.md)

## 表怎样连起来

```mermaid
erDiagram
  PROJECTS ||--o{ PROJECT_MEMBERS : authorizes
  USERS ||--o{ PROJECT_MEMBERS : joins
  PROJECTS ||--o{ DOCUMENTS : contains
  DOCUMENTS ||--|{ DOCUMENT_VERSIONS : freezes
  GUIDE_VERSIONS ||--o{ TASKS : defines
  TASKS ||--o{ WORK_ITEMS : schedules
  DOCUMENT_VERSIONS ||--o{ WORK_ITEMS : annotates
  WORK_ITEMS ||--o{ ASSIGNMENTS : assigns
  PROJECT_MEMBERS ||--o{ ASSIGNMENTS : receives
  ASSIGNMENTS ||--o{ PHASE_PROGRESS : attempts
  PHASE_PROGRESS ||--o| DRAFTS : edits
  PHASE_PROGRESS ||--o| SUBMISSIONS : snapshots
  WORK_ITEMS ||--o{ REVIEWS : reviews
  REVIEWS ||--|{ REVIEW_INPUTS : binds
  SUBMISSIONS ||--o{ REVIEW_INPUTS : supplies
  REVIEWS ||--o| SEGMENT_SETS : aligns
  SEGMENT_SETS ||--o{ PHASE_PROGRESS : anchors
  REVIEWS ||--o{ REVIEW_ISSUES : tracks
  REVIEW_ISSUES ||--o{ REVIEW_DECISIONS : resolves
  REVIEWS ||--o| FINAL_RESULTS : signs
  WORK_ITEMS ||--o| FINAL_RESULTS : publishes
  FINAL_RESULTS ||--o{ FINALIZE_REQUESTS : retries
```

| 表 | Java 在什么时候读写 | 数据库约束 |
| --- | --- | --- |
| `users`、`projects`、`project_members` | 登录后判断账号与项目权限 | 登录名唯一。项目成员以 `(project_id,user_id)` 定位，可同时拥有多个权限 |
| `documents`、`document_versions`、`guide_versions`、`guide_acknowledgements` | 冻结正文、范围、原件、提取稿与 SHA-256，绑定发布指南并记录阅读确认 | 文书版号、项目内指南版号唯一。正文和指南版本只追加，区间使用 UTF-16 |
| `tasks`、`work_items` | 创建任务，给每份文书开一轮，记录主裁、阶段和当前统一切分 | 同任务、正文版本、轮次唯一。复合外键约束同项目及任务绑定的指南 |
| `assignments`、`phase_progress` | 分派和退回。每人每阶段有自己的尝试记录 | 撤销后保留原分派。部分唯一索引限制两席位、同人一次有效分派和每阶段一条当前尝试。关系阶段的基础快照必须属于本人的要素阶段 |
| `drafts`、`submissions` | 自动保存写草稿，提交从对应修订复制快照 | `progress_id` 对草稿和提交各自唯一。草稿由行级安全过滤，提交后快照只追加 |
| `reviews`、`review_inputs`、`segment_sets`、`segmentation_metrics` | 收齐有效提交后审查，冻结输入，统一切分，记录 `metrics-v1` | 一个审查只接受同项目、同轮、同阶段的提交，每个分派一个输入。下游尝试引用本轮统一切分 |
| `review_issues`、`review_decisions` | 裁定时处理差异、记录理由、定位未决阻断项 | 分歧按审查和对象键唯一，决定随修订追加 |
| `final_results`、`finalize_requests`、`audit_events` | 签发时写定稿、重试记录和审计，导出只读定稿与冻结来源 | `UNIQUE(work_item_id)` 保证同一轮只有一个结果。外键绑定确切的审查版本、输入摘要及主裁。审计中每轮只有一条 `FINALIZED` |

隔离用的键是 UUID，业务版本用 `integer` 或 `bigint`，时间用 `timestamptz`，摘要用 32 字节 `bytea`，图、布局和来源映射用 `jsonb`。多态的图对象及关系引用由 Java 领域校验处理。SQL 另设外键和唯一键保护快照、分派与定稿之间的关系。密码会话、教学和批量作业随相应应用阶段设计；首条验证使用测试账号及数据库核心表。

## 草稿怎样隔离

甲、乙可以打开同一正文版本，例如共用统一底稿中的 P5 区间。甲的编辑保存到甲的分派和当前尝试下，乙的编辑保存到乙的分派和当前尝试下。即使同一个区间 ID 在两张图里都出现，写入入口定位的是各自的 `progress_id`。

1. Spring Security 从服务端会话取当前用户。Java 用路径中的项目和分派查找成员、分派归属和当前阶段，验证分派有效后定位尝试。请求正文里的用户 ID 不参与授权。
2. 用同一数据库事务设置 `set_config('annotation.actor_id', :actorId, true)` 和 `set_config('annotation.project_id', :projectId, true)`。末尾的 `true` 令设置在提交或回滚后失效。读取与写入使用同一事务连接，连接池把连接借给下一位用户时会重新设置。
3. 数据库 `drafts_for_assignee` 策略沿着草稿、尝试、分派、成员表检查项目、本人、权限及撤销状态。就算查询漏写了本人条件，应用账号也查不到其他人的草稿。应用账号用非表拥有者、无 `BYPASSRLS` 的角色并授予必要列权限。主裁只通过相应审查记录读取绑定的提交快照。
4. 第一次保存由本人创建该尝试的草稿，后续保存携带 `If-Match`。甲开两个页面都在修订 7 时，先成功写入的页面得到修订 8，另一个凭修订 7 更新不到任何行，API 返回 412。乙的修订号独立递增。

```sql
UPDATE drafts
SET payload = CAST(:payload AS jsonb),
    layout = CAST(:layout AS jsonb),
    revision = revision + 1,
    updated_at = now()
WHERE progress_id = :authorizedProgressId AND revision = :expectedRevision
RETURNING revision;
```

建立草稿时用 `INSERT … ON CONFLICT (progress_id) DO NOTHING`，已存在时返回当前修订并提示重新加载。业务写事务先核验并共享锁定操作者账号与成员行，再按轮次、分派、尝试、审查的顺序加锁。保存对轮次和分派用 `FOR SHARE`，对本人尝试用 `FOR UPDATE`，因此甲乙的保存不必互相等待。阶段变更、撤销分派、提交、退回和签发先独占锁轮次，确保保存时核对的阶段在事务内稳定。禁止事务里等待另一个页面或外部服务。

提交在同一事务验证阶段、统一切分版本、个人草稿修订和领域规则，再复制进 `submissions`、更新尝试状态并创建审查输入。开启关系阶段前检查所引用的要素快照已获准，并绑定当前统一切分。终审只使用这两份不可改快照。需要退回时保留旧尝试及其快照，创建新的 `attempt`，同事务使旧审查失效。若替换统一切分，所有下游旧尝试和审查一并失效。

## 怎样避免重复签发

双击、浏览器重试或多个页面都走同一服务。用 PostgreSQL 的 `READ COMMITTED`，获取锁后再读数据库状态。

1. **先确认是谁。** 从会话取登录人，检查项目权限和未撤销的主裁资格。锁定轮次行 `FOR UPDATE`，检查当前账号就是本轮主裁。之后查本轮的定稿和当前账号的幂等记录，保证重试时仍按资源权限返回。
2. **识别重试。** 同一幂等键且请求摘要一致时返回原结果 ID。同一键带不同内容返回 409。不同幂等键请求同一个审查、修订和输入摘要时也返回该定稿 ID，并为新键记录结果。同一轮提交其他审查内容则返回 409。已有结果的读回发生在检查是否为 `FINAL_REVIEW` 之前，已签发状态因此可安全重试。
3. **检查待签发内容。** 锁定 RELATING 阶段的当前审查行，确认轮次为 `FINAL_REVIEW`、审查为 OPEN，版本与请求一致。检查审查恰好绑定两位有效标注员的当前快照、两份快照使用当前统一切分、主裁未参与提交、没有未处理的阻断项。图示确认的修订必须等于当前修订，最终图重跑 Java 校验。编辑候选稿或改变输入时增加审查修订、使旧图示确认与旧签发请求失效。
4. **一次提交。** 从已锁定审查复制图、布局和确切的提交 ID 至 `final_results` 的冻结快照及来源映射，更新审查和轮次，写幂等记录和一条 `FINALIZED` 事件。数据库用 `UNIQUE(work_item_id)` 做最后判定。任何一步失败就回滚整笔。发生唯一约束冲突时先回滚，再用新事务按权限读回已提交结果，避免继续使用失败的事务。

| 时间 | 第一次请求 A | 第二次请求 B |
| --- | --- | --- |
| 1 | 锁住轮次，查到尚无定稿 | 尝试锁同一行，等待 A |
| 2 | 写入定稿 R、审计并提交 | 获得锁，重新查到 R |
| 3 | 返回 R | 同一内容返回 R，内容已变则返回 409 |

如果 A 在提交前断开，写入和锁都会释放，B 获锁后可重新检查并完成签发。数据库仍用一轮一结果的唯一键兜底。角色及连接权限见 [PostgreSQL 行级安全](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)，锁和快照行为见 [显式锁](https://www.postgresql.org/docs/17/explicit-locking.html)和 [事务隔离](https://www.postgresql.org/docs/17/transaction-iso.html)。

## 手工复现数据库约束

在专用空库执行迁移和合成数据脚本。它们分别由迁移账号和有建角色权限的测试账号执行。下面以同一个测试管理员演示，两份脚本用作一次性测试。

```powershell
psql -d legal_m003_demo -v ON_ERROR_STOP=1 -f apps/api/src/main/resources/db/migration/V1__annotation_core.sql
psql -d legal_m003_demo -v ON_ERROR_STOP=1 -f docs/database/demo_seed.sql
```

用 `psql -d legal_m003_demo` 打开一个会话，模拟标注员甲。预期查询只显示“甲的草稿”，按乙的进度号更新返回 `UPDATE 0`。把 actor_id 的末尾改成 `002` 可验证乙只看见自己的草稿。

```sql
BEGIN;
SET LOCAL ROLE annotation_m003_demo;
SELECT set_config('annotation.project_id', '00000000-0000-4000-8000-000000000010', true);
SELECT set_config('annotation.actor_id', '00000000-0000-4000-8000-000000000001', true);
SELECT payload FROM drafts;
UPDATE drafts SET payload = '{}' WHERE progress_id = '00000000-0000-4000-8000-000000000042';
ROLLBACK;
```

再打开两个独立连接。先在 A、再在 B 执行下面的三行。B 会停在 `SELECT … FOR UPDATE`。A 执行后面的插入与提交后，B 的锁查询返回。此时在 B 查 `final_results` 只会看到同一个结果 ID。

```sql
BEGIN;
SELECT id FROM work_items WHERE id = '00000000-0000-4000-8000-000000000022' FOR UPDATE;
SELECT id FROM final_results WHERE work_item_id = '00000000-0000-4000-8000-000000000022';
```

只在 A 执行以下片段。它单独复现定稿唯一约束。完整业务事务还要执行上节的授权和输入校验、状态更新、幂等记录及审计。

```sql
INSERT INTO final_results (
    project_id, work_item_id, review_id, review_revision, input_sha256,
    graph, layout, source_map, content_sha256, signed_by
)
SELECT r.project_id, r.work_item_id, r.id, r.revision, r.input_sha256,
       r.candidate, r.layout, '{}', sha256(convert_to(r.candidate::text, 'UTF8')), w.lead_id
FROM reviews AS r
JOIN work_items AS w ON w.id = r.work_item_id
WHERE r.id = '00000000-0000-4000-8000-000000000063'
RETURNING id;
COMMIT;
```

在 B 用同样的 `INSERT` 可看到 PostgreSQL 报 `23505`。随后执行 `ROLLBACK` 并确认本轮结果数为 1。样例中的图和密码是合成占位值，验证的是数据库约束。 [合成数据脚本](demo_seed.sql)

### 本次验证结果

在临时 PostgreSQL 17.7 实例执行两份 SQL，共建 22 张表。使用受行级安全限制的角色，验证甲乙各自只读到本人草稿、串改返回零行、其他项目和主裁均读不到草稿、旧修订更新不到记录、事务结束后身份上下文清空。用两个真实连接验证 B 等待 A 的轮次锁，提交后读回同一结果 ID。数据库中有一份定稿、一条签发审计、一条重试记录。重复插入被唯一键拒绝，修改定稿和跨人引用要素快照也被拒绝。Spring 服务、权限接线和浏览器操作在相应实现阶段做集成验收。

## 迁移安排

M0-06 已将 V1 移到 `apps/api/src/main/resources/db/migration/`。本地启动由 Flyway 自动建表，使用独立的迁移和运行账号。上面的手工演练另建专用空库，步骤见 [工程入口](../GUIDE.md#本地启动)。应用角色只获所需的 SELECT、INSERT 以及可变表指定列的 UPDATE，快照表禁止修改、删除和 TRUNCATE。运行稿一旦应用到共享库，后续修改用新版本迁移。测试失败时重建隔离空库，正式环境按备份和前向迁移处理。首条 JSON 导出按唯一结果 ID 读冻结正文、指南、统一切分和确切来源，且仍验证项目/资源权限。

## V3 项目授权与真实分派

[迁移文件](../../apps/api/src/main/resources/db/migration/V3__project_workflow.sql) 新增 `operation_receipts`，V3 时共 23 张业务表。重复运行由 Flyway 记录版本。既有项目默认有效。项目级审计没有轮次，只有指定的成员、指南和文书操作可以留空轮次 ID；已有签发唯一约束和只追加触发器保留。

- 同一项目的管理、确认、领取和撤销事务使用同一个 PostgreSQL 事务级建议锁，释放锁后等待者再核对当前授权。这样并发创建不会多出第二组分派，两位负责人也不能同时移除彼此后留下零负责人。试点按项目串行写入，大规模运行前需压测锁等待。
- 降权和移出项目时触发器递增目标用户的 auth_version。旧会话下一次请求失效，其他项目的授权记录仍保留，重新登录后可继续访问。撤销单项分派只影响资源访问，不注销账号。
- `work_readiness` 视图从当前两席、主裁资格及本版确认计算就绪状态。人数不足时保留原阶段，对外返回 paused。撤销不删除进度，不自动补位。
- 回执唯一键为项目、账号、操作和请求键，校验请求摘要。文书回执只保存版本 ID，任务与启动回执保留当时响应。业务、审计和回执同事务提交。

## V10 疑难台账

[V10](../../apps/api/src/main/resources/db/migration/V10__expert_events.sql) 新增 expert_events，合计 24 张业务表。应用只可读和追加。一次审查每个修订至多一条台账记录，每个问题的三个步骤各限一次。旧审查无记录时返回空列表，不回填历史。审查修订、图示确认、台账与审计同事务更新。退回后按原审查 ID 查历史，不把旧结论带入新审查。

## V9 终审裁定稿

[V9](../../apps/api/src/main/resources/db/migration/V9__review_drafts.sql) 只增加列级写权限及分歧、决定的读写权限。沿用 V1 表和不可变决定触发器。GET 按审查和对象键生成稳定分歧 ID。第一次保存时登记全部分歧，后续仅更新状态有变化或决定有变化的项。撤回决定保留原始记录。裁定图保留最近一次保存，旧图不能按修订号回滚。区间和关系映射由两份冻结来源和当前图重建。

## V5 至 V8 提交与阶段推进

[V5](../../apps/api/src/main/resources/db/migration/V5__submit.sql) 增加追加快照、审查及输入的权限。[V6](../../apps/api/src/main/resources/db/migration/V6__segment_metric.sql) 按完整区间计算指标并给已有有效审查补算。[V7](../../apps/api/src/main/resources/db/migration/V7__review_actions.sql) 用同一分派和阶段的外键约束退回来源，理由写入新尝试和审计。[V8](../../apps/api/src/main/resources/db/migration/V8__diagram_check.sql) 在不可变提交中保存图示确认。历史行保持未知，新增关系阶段提交必须确认，其他阶段必须为 false。V1 的单独数据库演练仍只需加载 V1 与合成脚本。

## V4 本人切分草稿

[V4 迁移](../../apps/api/src/main/resources/db/migration/V4__draft_access.sql) 只增加运行角色所需的草稿读取、首存和列更新权限。V1 的 drafts 表、主键和强制行级策略继续生效。运行角色不能删除草稿或修改其 progress_id。已有 V1–V3 库按序升级，业务表数量仍为 23。

1. 在同一事务核对本人分派、尝试、轮次状态和指南确认。写请求沿用项目级事务锁，等待后复核权限。
2. 使用 set_config 把项目和用户 ID 限定在本事务内，避免连接池把身份传给下一次请求。两者只来自已核验的身份。
3. 首存由 progress_id 主键保证唯一。更新时还必须匹配 revision。两者都用 RETURNING 取回实际写入值。如果没有写入，读取当前版本生成冲突响应。草稿只有一行，修订号用于防止旧写入，不提供已覆盖草稿的历史恢复。
4. 领取和打开工作台均不创建草稿。保存时允许空区间列表，因此能保存删空后的状态。切分提交与历史快照由后续章节负责。

## V11 主裁签发

[V11](../../apps/api/src/main/resources/db/migration/V11__finalization.sql) 仅向应用角色授予 final_results 和 finalize_requests 查询、插入权限。V1 的防修改触发器与唯一约束保持生效。签发事务沿用项目写锁，依次锁轮次、审查。签发后状态变为 SIGNED，修订保持不变，与定稿外键一致。

source_map 的首层键是两份提交 ID，值为来源对象到裁定对象的对应表。content_sha256 由 PostgreSQL 将图、布局和来源映射按此顺序组成 jsonb 数组，对其文本的 UTF-8 字节计算 SHA-256。分歧决定与会商记录通过 review_id 回查。重试可增加新键回执，不重复写入定稿和签发审计。

## V12 导出授权与发放记录

[V12](../../apps/api/src/main/resources/db/migration/V12__result_export.sql) 新增 project_members.can_export，默认 false。降权触发器包含该列，一次移除多项能力只递增一次会话版本。GET 下载在项目写锁内复核权限，读取 final_results、冻结文书与指南、签发审查的两个输入及对应底稿。提交所属尝试的 segment_set_id 不允许应用改写。

发放前写入 audit_events，动作 RESULT_EXPORTED。保留项目、轮次、账号、时刻、结果编号、格式版本、实际字节数及文件 SHA-256。此摘要针对整个文件，区别于 final_results 的图、布局和映射摘要。审计记录表示服务端已生成并准予发放，无法证明客户端最终落盘。列表、HEAD 和拒绝请求不记作发放。

## V13 单人试标

[V13](../../apps/api/src/main/resources/db/migration/V13__single_trials.sql) 给 work_items 增加 trial_reason，既有行保持 NULL，正式轮次的策略和输入摘要不变。应用不能更新试标原因。round_readiness 对正式轮次要求两名有效标注员，对有试标原因的轮次要求一名。主裁必须是独立账号。不能从剩余分派数推断模式。

试标复用提交和审查快照，摘要包含 trial-v1、指南摘要、文书版本和唯一的提交 ID。主裁完成时，同一事务内将关系审查改为 APPROVED、记录校准意见并将轮次推进到 TRIAL_COMPLETED。试标无法进入 FINALIZED，正式轮次无法进入 TRIAL_COMPLETED。数据库触发器阻止把试标写入 segmentation_metrics 或 final_results。基于底层提交表另做正式研究统计时，须关联轮次并限定 trial_reason IS NULL。

## V14 班级与名单

[V14](../../apps/api/src/main/resources/db/migration/V14__teaching_classes.sql) 添加默认关闭的 can_teach 和对应降权触发条件。classes 通过项目与教师联合外键绑定项目成员。enrollments 按班级与学生唯一，学生直接引用 users。退出班级时将 active 改为 false，重新加入复用同一行，不修改研究权限。

建班沿用 operation_receipts。名单变更在项目写锁内检查班级归属与 revision，每次有效变动更换 UUID，并在同一事务写入 STUDENT_ENROLLED 或 STUDENT_REMOVED。建班记 CLASS_CREATED。应用只可更新班级版本和名单有效状态，不能删除两表中的记录。

## V15 样例发布

[V15](../../apps/api/src/main/resources/db/migration/V15__teaching_examples.sql) 新增默认关闭的 can_publish_examples，单独撤权也会使会话失效。examples 存班级、批次、时间、反馈策略、截取的说理正文及指南。example_answers 保存原起点、定稿来源、摘要、图和布局，运行账号仅可插入。两表使用防改写触发器。发布和审计同事务，重试按批次回执返回同一组 ID。

student_examples 视图排除停用班级所属项目、退班、账号停用和教师缺少任一必需权限的记录。接口再按会话学生过滤。开放判断使用数据库语句时间，包含起点，不包含截止时刻。

## V16 学生尝试

[V16](../../apps/api/src/main/resources/db/migration/V16__practice_attempts.sql) 新建 practice_attempts，按样例、学生和尝试次数唯一。会话中的用户 ID 用 set_config 绑定到当前事务，行级权限阻止读写其他账号的记录。未识别身份的应用连接看不到任何尝试。写入与班级变更共用项目锁，取得锁后复查学生、教师、项目和开放期，更新在 SQL 中核对修订号。

副本与正式 drafts、submissions 和样例答案分开存储。mapping 始终与发布片段比较，原文不动时全段一一对应。改文时按 Unicode 码点寻找确定相同的首尾，保留 UTF-16 映射，重复字形成的歧义区域排除。删除、替换、歧义或区间跨过无法映射的新增内容时 manual_only 为真。原文全文起点在独立答案表中，学生读不到。

## V17 交卷与反馈

[V17](../../apps/api/src/main/resources/db/migration/V17__practice_feedback.sql) 为 examples 增加可空的 retry_limit。旧记录及未指定次数的新发布均为 NULL，表示不限。按每人每题计算首次以外的次数。practice_attempts 新增 submitted_at，既有草稿保持未交卷。部分唯一索引限制每人每题至多一份草稿。交卷沿用最后一次保存的正文、映射、图和布局，触发器只允许写交卷时间并推进一个修订，此后拒绝修改。

practice_reviews 是带安全屏障的只读视图。事务内按学生身份或教师与项目身份读取，沿用 student_examples 对在班和教师双授权的过滤。教师只能看本班已交卷尝试，学生还须满足反馈时间。应用账号仍无 example_answers 的直接读取权限。应用按原快照计算对照，不修改定稿或原始答案。教学身份参数由服务端从已认证会话设置，事务结束即失效。

practice_messages 仅追加。行级策略通过 practice_reviews 限制读写范围并复核作者和消息类型。主键为尝试、作者、请求键，重发不会重复写入。消息按创建时间和请求键排序，教师写下的评语与标准答案同时对学生开放。

## V18 文书提取稿

[V18](../../apps/api/src/main/resources/db/migration/V18__document_extraction.sql) 为 document_versions 增加可空的 extraction。新记录在同一事务写入原件字节、提取稿、最终正文和范围。原先的冻结触发器继续保护整行。旧 TXT 不回写，读取其提取稿时使用冻结正文，标为旧版。

- original_bytes、original_sha256 和 original_filename 保留原件。项目、原件摘要、确认时间索引仅用于本项目重复提示，允许相同文件对应多份版本。
- extraction 保存解析器版本、初始文字及页或段落定位。每个位置只对初始文字有效。校正后不迁移或猜算其坐标。
- body、body_sha256、reasoning_start 和 reasoning_end 对应最终确认稿。正式标注、主裁审查和定稿导出仍按该全文版本定位。
- 二进制解析在项目锁和写事务之外执行。事务开始后重新核对项目权限，核对幂等键并原子保存版本、回执和审计。二进制提取摘要与人工校正摘要进入请求指纹。未改动的旧 TXT 请求不增加指纹字段。

## V19 批量导入

[V19](../../apps/api/src/main/resources/db/migration/V19__batch_imports.sql) 增加四张表，索引覆盖项目批次、排队时间和租约截止时间。作业按文件保存，刷新进度不读取正文。

- import_batches 记录项目、建批人、名称和建立时间。import_objects 按项目和 SHA-256 存储原件字节，相同内容可共享暂存对象。不同项目不能互相引用。
- import_items 对批次与序号设唯一约束。每次人工重试递增 revision，后台每次领取递增 attempts 并签发新的 lease_token。READY 持有提取稿，CONFIRMED 绑定冻结版本，ASSIGNED 另绑定唯一轮次。插入分派及更新状态在同一事务内完成。
- import_failures 由状态变更触发器写入。文件项、修订、领取次数组成主键，保留失败时的文件名、业务提示和时间。换件不会重写历史，报告不含原件正文。
- 同项目的换件、确认和分派使用项目事务锁。换件及确认解除原引用，最后一个引用消失时在同一事务清除暂存对象。失败或已取消但仍可重试的文件继续保留。冻结原件与初始稿按 V18 保存，复用已有版本时仅保存关联。
- 领取用 FOR UPDATE SKIP LOCKED，解析时不持有数据库锁。续租和结果写入同时校验 ID、票据和有效期。首次加三次自动重试耗尽后转为 FAILED。取消会作废现有票据，迟到回写不生效。调度器可由 annotation.imports.enabled=false 显式停用，测试上下文默认关闭，隔离库联调启动。

## V20 定稿归档

[V20](../../apps/api/src/main/resources/db/migration/V20__result_archives.sql) 增加两张表。guide_versions 增加可空原件、格式和 SHA-256，延用发布后只读约束，不补写旧指南。work_items 增加仅正式轮次可用的 ARCHIVED 终态，禁止回退。

- archive_jobs 固定项目、创建者、模式和定稿顺序，复用 operation_receipts 去重。调度器用 FOR UPDATE SKIP LOCKED 领取一个 QUEUED 作业。每完成一份将三分钟租期延后。超时转 FAILED，旧进程不能再次发布。可用 annotation.archives.enabled=false 停用调度。
- 生成在项目锁外进行。最终事务再次锁项目、核验生成者权限，保存 ZIP、清单和 SHA-256，再把首次成功正式归档的轮次转为 ARCHIVED 并审计。任一步失败则整笔回滚。终态禁止改写，过期按 expires_at 投影为 EXPIRED。重新生成使用独立编号。试点沿用 PostgreSQL，未设置自动删除。
- file_downloads 只允许追加和查询，保留实际发放的文件及下载者信息。一次发放只能关联同项目的一份定稿或一个归档，生成者从 archive_jobs 查询。

## V21 只读历史库

[V21](../../apps/api/src/main/resources/db/migration/V21__historical_samples.sql) 增加 import_plans 和 historical_samples，应用仅有查询和插入权限。前者保存可确认计划、创建人、原包字节、文件哈希、预检摘要及新增样本。后者以项目与来源编号去重，分配独立历史 UUID。确认时在项目锁内重查权限、摘要和冲突，写入全部新索引及 HISTORY_IMPORTED 审计，任一失败即回滚。预检未确认时历史列表不可见，计划保留期尚未设置。

研究包来源编号为原定稿 UUID。旧版来源编号使用原始文件 SHA-256，同一字节流的不同映射会报告冲突。历史样本不写入 work_items、submissions 或 final_results。质量看板读取 round_readiness 和有效 reviews，通过 review_inputs 取得快照，在服务端计算统计，不读取历史库或练习数据。
