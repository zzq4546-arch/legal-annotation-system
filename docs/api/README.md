# M0-04 首条流程接口说明

[课堂短练、学情与定向补练](teaching.md)

M5 的匿名探针使用根路径 `/health/live` 和 `/health/ready`，无 API 前缀。正常返回 200 和 UP，故障返回 503 和 DOWN。响应仅含 status 字段。应用生成 `X-Request-ID` 响应头，供用户向运维报告错误。已有错误体的 request_id 与该编号相同。终端发放一次性设置码后，用户通过带 CSRF 的 `POST /api/v1/auth/password` 设置密码，成功返回 204，随后正常登录。

接口覆盖单份 UTF-8 TXT、PDF、DOCX 或粘贴正文、两名独立标注员和一名主裁。可供前端和 Spring MVC 实现使用的路径、字段和响应，统一定义在 OpenAPI 3.1.1 文件中。以下示例为契约演练，所有 UUID 为合成值。 [OpenAPI 契约](openapi.yaml)

## 截至 M2-03 已实现的边界

在下表路径前加 `/api/v1/projects/{projectId}`。登录只证明账号身份，进入每个项目时均重新核对当前成员关系。管理任务能力在试点中同时允许成员管理、指南发布、文书导入和分派。主裁只查看自己获派的轮次。普通标注员不能列成员或通过文书管理接口绕过分派。

| 操作 | 传什么 | 核对什么 |
| --- | --- | --- |
| GET /members、PUT /members | PUT 传完整 login、页面读到的 previous 和目标 capabilities。首次授权用空 previous，撤权用空 capabilities | 能力为 MANAGE_WORK、ANNOTATE、LEAD_REVIEW、EXPORT、TEACH。已是目标状态时重试成功，其他过期修改返回 409。保留最后一位有效负责人 |
| GET /guides、GET /guides/{id}、POST /guides、PUT /guides/{id}/ack | 发布传 version 和 content，确认从会话取人 | 原版同内容重试返回 200，改内容返回 409。新版本不继承旧确认，重复确认保持第一次的时间 |
| POST /documents/preview、POST /documents | multipart 中 file 与 text 二选一。确认时重传来源、标题、摘要、范围。可带 case_number、case_type、document_id | 文件上限 2 MiB，首个 BOM 和换行按契约处理。选区按 UTF-16 左闭右开。已有 document_id 只追加版本，标题须一致 |
| GET /documents、GET /documents/{documentVersionId} | 列出冻结版本，按版本 ID 查看 | 仅负责人可用，返回正文及摘要，不返回原始字节 |
| POST /tasks、GET /work-items、GET /work-items/{id}、POST /work-items/{id}/start | 固定一个文书版本、指南版本、两人和主裁。由负责人启动 | 创建整个轮次和两个 READY 尝试。两人确认同一冻结版指南且资格有效后才可启动 |
| GET /work-items/{id}/slots、POST /work-items/{id}/slots/{assignmentId}/revoke | 仅负责人查看两席，撤销时提交 reason | 撤销后保留原有进度并暂停轮次，记录操作者、分派、原状态和原因。已提交输入受保护 |
| GET /assignments、POST /assignments/next、POST /assignments/{id}/claim、GET /assignments/{id} | 均取本人身份，列表不返回对方信息。next 优先返回在办项 | 首次领取从 READY 改为 IN_PROGRESS。重复领取复用原尝试。不属于本人或已撤销返回 404，暂停返回 409 |

冻结、创建分派和启动必须带 Idempotency-Key。连接中断时使用同一请求体和同一编号重试。前端只在当前页面内存中保留未确认的请求，刷新前请先核对结果。分页默认 30、最大 100，下一页用返回的 next_cursor。

M2-01 的领取、继续和分派详情共用同一授权检查。通过后返回 `may_edit=true`、`may_submit=false`，并提供包含当前文书和指南版本的 `initial_draft`。空图使用 2.0 与 utf16，spans、units 和 relations 均为空数组，layout 为空对象。领取只更新领取状态，读取详情不会创建或覆盖数据库草稿。

M2-02 实现了切分阶段的 GET、POST、PATCH 草稿接口，操作见下文「草稿怎么查、第一次怎么存」。首次进入只在 GET 明确返回 DRAFT_NOT_CREATED 时使用空图。已存草稿以 GET 返回的图和布局为准。M2-05 开放提交和受限快照读取。M2-06 增加获派主裁的 GET /reviews/{id}，提供冻结原文、输入快照 ID、审查 ETag 和切分指标。提交前须补齐非空白遗漏，收齐两人提交后创建一次审查。

M2-03 的自动保存与手动保存共用条件请求。写入结果未知或恢复联网时，先 GET 原项目、分派和尝试的草稿。此请求已经在服务端核对身份、任务资格及当前尝试。浏览器再核对响应中的 progress_id、revision 和强 ETag。

| 读回结果 | 页面动作 |
| --- | --- |
| ETag 未变，或首存前后均无草稿 | 按原条件保存仍有差异的本页内容。如果用户已经撤销到原样，无需写入 |
| 比原修订多 1，且完整 graph、layout 与失去回执的请求一致 | 认定该内容已保存，沿用读回的 ETag。若本页还有新编辑，继续下一次保存 |
| 其他版本变化、已存草稿消失，或写入明确返回 412 | 暂停写入，保留本页区间对照。不能自动换用别的窗口取得的版本号 |
| 旧尝试、权限失效、任务暂停 | 旧尝试只读，失去访问资格则关闭工作台。禁止跨尝试写入 |

## 从登录到下载

| 阶段 | 客户端操作 | 服务端落点 |
| --- | --- | --- |
| 登录和准备 | 取 `/auth/csrf`、登录、重新取令牌、用 `/me` 找到项目。负责人查询本项目成员、已发布指南 | 服务端会话、项目成员权限、冻结指南版本。首条流程使用已准备好的项目、账号和指南 |
| 文书与分派 | 预览文书，重传同一文件并按校正后正文的 UTF-16 偏移确认范围。创建任务和两个分派，标注员确认已阅读指南后开启切分 | 原始字节摘要要和预览一致。确认后写入冻结正文。任务和轮次绑定已发布指南 |
| 切分、要素、关系 | 标注员从自己的分派打开工作台，逐阶段查询、保存草稿并提交。主裁依次统一切分、复核要素 | 每个阶段绑定当前尝试和提交快照。正式轮次收齐两个快照后进入审查，单人试标只需一份 |
| 终审与签发 | 主裁读终审及来源快照，保存裁定稿和决定，确认图示，主动签发 | 所有动作核对审查修订及输入摘要。签发后冻结图、来源、审计和结果 ID |
| 下载 | 从 `/results/{resultId}/export` 下载一份 JSON | 从定稿与冻结来源生成，包含正文、指南、统一切分 ID、来源提交和定稿图 |

路径统一以 `/api/v1` 为前缀，项目资源再加 `/projects/{projectId}`。浏览器通过 `JSESSIONID` Cookie 认证，写请求带同会话的 `X-CSRF-Token`。未登录返回 401，已认证但缺少已知资源的动作权限或 CSRF 校验失败返回 403，越出资源可见范围返回 404。甲读乙的草稿时只收到 `NOT_FOUND`。错误体统一含 `code`、`message`、`request_id`。领域错误可附 JSON Pointer 定位。 [数据库草稿隔离设计](../database/README.md#草稿怎样隔离)

## 草稿怎么查、第一次怎么存

先 `GET /assignments/{assignmentId}`。工作台返回轮次阶段、本人当前的 `my_progress.progress_id`、尝试号、退回理由和操作权限。退回时由审计事件关联新尝试，只有本人读取到针对该尝试的理由。在下面的路径中使用这个尝试 ID。

```text
/api/v1/projects/{projectId}/assignments/{assignmentId}/progress/{progressId}/draft
```

| 操作 | 发什么 | 得到什么 |
| --- | --- | --- |
| GET 查询 | 当前分派和尝试的路径 | 已保存时返回 `200`、完整草稿和强 ETag。本人当前尝试尚无草稿时返回 `404 DRAFT_NOT_CREATED`，编辑器用工作台返回的 `initial_draft` 开始编辑 |
| POST 首次保存 | `If-None-Match: *`，请求体为 `graph` 和 `layout` | `201`、修订 1 和该草稿的 ETag。两个页面同时首次保存时，后者收到 `412 DRAFT_ALREADY_EXISTS` |
| PATCH 后续保存 | `If-Match` 传上次读到的完整 ETag，请求体传本次完整 `graph` 和 `layout` | `200`、新草稿和新 ETag。先检查身份、分派和尝试，再按尝试 ID 与修订更新同一行 |

ETag 会带上尝试 ID。例如甲在尝试 `…0041` 的修订 7 打开两个页面。第一个页面用 `"draft-00000000-0000-4000-8000-000000000041-r7"` 保存成功，返回修订 8。第二个页面再用原令牌保存时，响应如下。

```json
{
  "code": "DRAFT_VERSION_CONFLICT",
  "message": "草稿已在别处更新。",
  "request_id": "req-m004",
  "latest_etag": "\"draft-00000000-0000-4000-8000-000000000041-r8\"",
  "current_revision": 8
}
```

此时客户端保留本地编辑，再 GET 最新草稿供用户核对。退回重做会换一个尝试 ID，旧尝试的写请求返回 `409 PROGRESS_STALE`，应重新打开工作台。草稿允许阶段内的待标内容，提交时才做该阶段的完整性检查。 [草稿路径与 JSON 示例](openapi.yaml)

**切分草稿的校验范围。** graph 必须是 2.0，绑定当前文书和指南版本，偏移单位为 utf16。units 与 relations 为空数组。spans 可为空或留有间隔，最多 10000 个，按起点排列，每个区间 ID 唯一、kind 为 pending、label 与 unit_id 为 null。服务端从冻结正文校验非空、范围、顺序、重叠和代理对边界。layout 是单独的 JSON 对象。详细设计中的关系示例留给相应阶段。

未传条件头返回 428。首次保存只接受 `If-None-Match: *`，更新只接受一个完整的强 ETag。两个条件头同时发送、弱 ETag、通配符更新或多个 ETag 均返回 `400 INVALID_PRECONDITION`。

## 审查和图示的实现范围

分派详情的 `history` 只列出本人在该分派下的提交 ID、阶段与尝试次数。轮次的 `review_history` 向主裁提供已批准或已失效的审查索引。索引不替代授权，打开内容时仍逐项核验身份、项目、轮次与分派。

M2-07 至 M2-10 已开放 align、return、approve-labels。主裁使用 GET 审查得到的 If-Match 与 input_sha256，退回已批准切分另须提交预览获得的 impact_sha256。旧标签返回 412，过期输入或影响摘要返回 409。工作台按当前阶段和尝试恢复，关系草稿以本人获准的标签为基础。图示布局的 `positions` 按对象 UUID 保存坐标，`order` 保存命题 UUID 的显示顺序，`review_note` 存储图示复核说明。图示确认与本次快照、布局和修订同时冻结。

## 提交把哪一版草稿冻结

先等当前页面的保存请求完成，拿到最新版 ETag，再调用同一尝试下的 `POST /submit`。请求体有 `diagram_confirmed`，关系阶段交图时填 `true`，切分和要素阶段填 `false`。提交请求本身只引用已保存草稿。

```http
POST /api/v1/projects/00000000-0000-4000-8000-000000000010/assignments/00000000-0000-4000-8000-000000000031/progress/00000000-0000-4000-8000-000000000041/submit
If-Match: "draft-00000000-0000-4000-8000-000000000041-r8"
Idempotency-Key: 5394cb4d-f333-4ffb-b339-7ac10620d349
X-CSRF-Token: <当前会话令牌>
Content-Type: application/json

{"diagram_confirmed":true}
```

首次成功返回 `201`、快照的 `Location` 及下面的回执。两个分派的有效快照都到齐时，服务端在提交事务中推进到对应的审查。

```json
{
  "submission_id": "00000000-0000-4000-8000-000000000051",
  "progress_id": "00000000-0000-4000-8000-000000000041",
  "draft_revision": 8,
  "state": "SUBMITTED",
  "stage_at_commit": "RELATING",
  "waiting_for_others_at_commit": true
}
```

网络超时后重发原请求，带原幂等键和原 ETag。服务器先确认当前资源权限，再查已提交的回执。若第一次已成功，重试返回 `200` 和同一个 `submission_id`。新键指向同一尝试、同一修订和等价确认内容时也返回原快照。回执中的阶段是首次提交时的状态，当前进度重新 GET 工作台。每次尝试只能产生一份快照。尝试已冻结到其他修订时返回 `409 SUBMISSION_ALREADY_EXISTS`。 [提交事务及快照](../database/README.md#草稿怎样隔离)

## 签发怎样处理重复请求

1. 主裁 GET 审查，获得审核输入摘要、候选稿和审查 ETag。保存裁定稿使用该审查的 If-Match，并记录本次处理的分歧。
2. 主裁确认图示后收到新的审查 ETag。再次编辑候选稿会清除确认，须重新核对。
3. 用确认后的 ETag 与当前输入摘要发起签发。Java 在同一轮次锁内完成授权、重试判断、版本与图校验，写入定稿和审计。 [数据库签发事务](../database/README.md#怎样避免重复签发)

```http
POST /api/v1/projects/00000000-0000-4000-8000-000000000010/reviews/00000000-0000-4000-8000-000000000061/finalize
If-Match: "review-00000000-0000-4000-8000-000000000061-OPEN-r5"
Idempotency-Key: 59089c19-d0a9-44bc-9b8c-34880d9b6610
X-CSRF-Token: <当前会话令牌>
Content-Type: application/json

{"input_sha256":"4444444444444444444444444444444444444444444444444444444444444444"}
```

| 情况 | HTTP 与代码 | 客户端如何处理 |
| --- | --- | --- |
| 首次签发有效 | `201`，定稿元信息和 `Location` | 使用结果 ID 查看或下载 |
| 原签发因超时重发 | `200`，同一个 `result_id`、签发时刻和 `Location` | 当作成功，沿用已有结果 |
| 两次点击用了不同键，但审查、签发修订和输入摘要相同 | `200`，返回已存在的同一定稿 | 无需重新签发，只有第一次创建结果 |
| 原键带了不同 ETag 或不同内容 | `409 IDEMPOTENCY_KEY_REUSED` | 查询当前状态。确有新动作才使用新键 |
| 本轮已由不同审查内容签发 | `409 ALREADY_FINALIZED` | 只读查看本轮结果 |
| 审查仍 OPEN，但 If-Match 对应旧裁定稿 | `412 REVIEW_VERSION_CONFLICT`，附最新审查令牌和修订 | 重新读取审查并核对候选稿 |
| 收到新提交导致审查输入变动 | `409 REVIEW_INPUT_CHANGED` | 从轮次入口打开当前审查 |
| 当前图示未确认或有阻断分歧 | `409 SIGNATURE_BLOCKED` | 处理分歧并确认要签发的当前稿 |
| 缺少条件头 | `428 PRECONDITION_REQUIRED` | 先读取版本。格式无效的条件头返回 400 |
| 业务数据不合法 | `422 GRAPH_INVALID` 或 `INVALID_BUSINESS_DATA` | 按 `issues` 定位并修正数据 |

幂等键按账号、操作及目标资源归属。摘要纳入参与条件比较的头和相同操作的语义输入，排除 Cookie、CSRF、请求跟踪 ID 与 multipart 编码边界。认证、CSRF、资源授权及头部基本格式先验证。对已成功的写操作，随后在锁内识别重放，再检查阶段或当前修订。这样签发后的状态变更不会让原请求失去重试能力。签发回执使用 M0-03 的 `finalize_requests`，创建文件、分派和提交所需的回执随应用实现加迁移。业务唯一约束持续保护提交快照和定稿。 [HTTP 条件请求](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match) · [428 定义](https://www.rfc-editor.org/rfc/rfc6585.html#section-3)

## M3 终审

获派主裁读取 GET /reviews/{id}，终审的 comparison 按席位返回 left、right 和 differences，其他阶段为空数组。区间键在同版原文内按起止位置对齐。关系键对类型和递归参数键取 SHA-256，J/I 成员先排序。单元名称和标签单独比较，均不改变关系交并比。只在一侧出现的参数组合逐条保留，有反向对应项时标为方向差异。两个空集没有比例。

PATCH /reviews/{id}/draft 使用当前 If-Match 和 input_sha256，提交完整图、布局及当前有效 decisions 全集。省略的旧决定恢复待处理。ADOPT 传输入快照和对象 ID，EDIT 保留对应对象，DISMISS 要求对应关系已移除。三类决定都要填写理由。统一切分不可增删、换号或移动，关系编号独立。响应带新 ETag，issues 返回各项现行决定。source_map 按来源快照和对象 ID 两层索引当前图，表示结构对应关系，具体采纳依据看决定。旧版本返回 412，先读回再处理。输入摘要错误返回 409。未获派返回 404。

## 在项目目录验证

已有开发依赖时直接运行第二条命令。检查会解析 OpenAPI、校验请求和响应的内联示例，并确认提交、签发及其重试的示例返回同一个资源。 [开发依赖](../../requirements-dev.txt) · [检查脚本](../../scripts/check_openapi.py)

```powershell
python -m pip install -r requirements-dev.txt
python -X utf8 -B scripts/check_openapi.py
```

实际操作数量以脚本输出为准。共用的错误示例会按引用位置重复校验。签发并发与权限由集成测试覆盖。

## M3-03 疑难台账与图示确认

获派主裁调用 `POST /projects/{projectId}/reviews/{reviewId}/expert-events`，携带 CSRF、审查 If-Match 与 input_sha256。OPEN 传 GRAPH 或当前对照键、问题与依据。按返回的 case_id 追加 OPINION 和 RESOLVE。三步各返回 200、新 ETag 及含 expert_events 的审查。写入超时先回读核对，旧版本返回 412，跳步或重复处理返回 409。

同一审查下 POST confirm-diagram 复查未决项与已保存图示，未满足条件返回 422。成功后 diagram_checked_revision 等于新修订号，台账或裁定稿变更将其清空。签发要求此确认仍然有效。

## M3-04 签发与结果回查

主裁调用 `POST /projects/{projectId}/reviews/{reviewId}/finalize`，请求体只传 input_sha256，携带 CSRF、If-Match 和 Idempotency-Key。使用图示确认返回的 OPEN 版本。签发后审查状态变为 SIGNED，原修订号保留。重试沿用签发时的原版本条件，状态码见上表。

成功响应的 Location 指向 `GET /projects/{projectId}/results/{resultId}`。项目负责人、仍具主裁权限的签发人或有导出权限的成员可查定稿编号、轮次、审查修订、输入摘要、签发人和签发时间。轮次的 result_id 指向定稿，current_review_id 保留已签发审查，供主裁只读复查。下载授权见下一节。

## M3-05 定稿 JSON 下载

`EXPORT` 独立控制整个项目的定稿下载。GET /results 按签发时间倒序分页，使用 limit 和 cursor。列表提供标题、文书版本序号、轮次和定稿编号、签发时间，不返回正文。GET /results/{resultId}/export 返回 ResultExport 1.0，使用 application/json、attachment 和 no-store。

服务端核对定稿摘要及两份提交与映射的对应关系。source_submission_ids 按席位排列，source_map 以提交 ID 和来源对象 ID 两层索引定稿对象 ID。导出保留 UTF-16 区间、图内稳定 ID 和有序嵌套引用，不包含内部讨论或个人会话。文件中的 guide 是指南版本摘要，segment_set_id 指向统一底稿，区间保存在 graph.spans。

无导出权限返回 403，当前项目外或不存在的结果返回 404。来源不一致返回 409 EXPORT_SOURCE_MISMATCH。撤权使原会话失效。重复 GET 可再次发放同一文件，每次独立留痕。

## M3-06 单人试标

正式分派仍调用 POST /tasks，必须传两个不同的 annotator_ids。单人试标调用 POST /trials，传 title、document_version_id、guide_version_id、annotator_id、lead_user_id、reason。负责人凭 CSRF 和 Idempotency-Key 创建，首次 201，等价重试 200。原因必填，最多 500 个 UTF-16 单元。

轮次、分派和审查的 trial_reason 非空时，表示单人试标。指南确认、启动、领取、尝试草稿与提交沿用原接口。每阶段只绑定一份真实快照。切分复核走 align，试标不生成 segmentation_metric。要素审批走 approve-labels。试标各阶段支持 return。

试标关系审查由获派主裁 POST /reviews/{reviewId}/complete-trial，携带 CSRF、If-Match 和请求体 input_sha256、feedback。反馈必填，最多 2000 个 UTF-16 单元。成功返回 200 和已完成轮次，过期版本返回 412。主裁可回看审查 reason，试标员可从本人分派读取 trial_feedback。试标不开放正式裁定稿、专家台账、终审确认与签发，正式轮次不能调用试标完成接口。

## M4-01 班级与成员管理

教师入口以 /api/v1/projects/{projectId} 为前缀。项目成员缺少 TEACH 返回 403，跨项目、其他教师的班级或未知班级返回 404。写入均使用 CSRF 令牌。

- GET /classes 分页返回本人创建的班级。POST /classes 传 name 和 Idempotency-Key。去掉首尾空白，原始输入最多 100 个 UTF-16 单元。首次 201，原键同内容重试 200，键复用或同一项目同一教师重名 409。
- GET /classes/{classId}/members 返回 revision 和完整学生账号数组 students。PUT 同路径传 login、enrolled 和 revision。true 表示添加，false 表示移出。已达目标则直接返回最新名单，否则旧版本返回 409。无效账号或添加本人返回 422。
- GET /api/v1/me 新增 classes，只有当前学生有效班级的 class_id、name、teacher。班级列表不包含同学、研究项目资料或答案。学生无须成为项目成员。退班或教师撤权后下次读取即生效。

## M4-02 样例发布与开放窗口

教师项目路径下 GET /example-sources 和 GET /example-sources/{resultId} 分别列出定稿和预览练习材料。需同时拥有 TEACH 和 PUBLISH_EXAMPLES，无须 EXPORT。POST /examples 携带 CSRF 和 Idempotency-Key，按班级、练习名称、1 至 10 个不同定稿 ID、含时区起止时间及反馈策略整批发布。首次 201，等价重试 200，复用键改内容 409。GET /classes/{classId}/examples 查看本班发布记录。

学生独立入口 GET /api/v1/practice/classes/{classId}/examples 仅返回本人所在班级的摘要。未开放和截止仍可见标题与时间。GET /api/v1/practice/examples/{exampleId} 仅在开放期返回 text、guide_version、guide_content，其他班级、退班、教师撤权或不在开放期返回 404。release_policy 规定反馈开放时间，retry_limit 为每人每题的重试上限，省略或 null 表示不限，0 表示仅首次作答。

## M4-03 本人练习副本

路径前缀为 /api/v1/practice，学生身份取自会话。写操作携带 CSRF 令牌。POST /examples/{exampleId}/attempts 首次创建本人第 1 次尝试返回 201，存在草稿时返回 200 和同一 attempt_id。最近一次已交卷则返回 409。开始练习不会提交任何成果。

GET /attempts/{attemptId} 返回本人副本、修订号、映射和强 ETag。PUT 同路径携带 If-Match，正文仅含 text、graph 和 layout，整体保存后返回新版本。缺少条件头 428，版本过期或使用其他尝试的 ETag 返回 412。越权、退班、撤销发布权、尚未开放或已截止时无法写入，返回 404。已交卷答卷允许本人在截止后继续读取。

教学图的 document_version_id 和 guide_version_id 均使用样例 ID，代表同一份冻结的教学正文与指南。text 是可编辑副本，上限 2 MiB。图内坐标相对于副本。mapping 按 UTF-16 记录可确定的 [start, end) 与发布片段的 original_start，manual_only 为真时只适合人工反馈。两个字段均由服务端计算，写入时不得传递。

## M4-04 交卷、反馈和重试

学生继续使用 /api/v1/practice。会话决定学生身份，写入还需 CSRF。历史和交卷列表支持 limit 与 cursor。

- POST /attempts/{attemptId}/submit 要带最后一次保存返回的 If-Match 和 `{"diagram_confirmed":true}`。服务端复查覆盖、标签、关系与图示，首次 201，已交卷时使用原修订重发返回 200 和同一回执，截止后仍可确认。缺少 If-Match 返回 428，版本不符 412，未确认图示或内容未完成 422。已交卷再保存返回 409，窗口关闭后写草稿返回 404。
- GET /examples/{exampleId}/history 倒序列出本人已交卷尝试与开放期内的当前草稿。submitted_at 为空表示草稿。released 只表示该次反馈对学生开放，不代表教师已回复。
- POST /attempts/{attemptId}/retry 无请求体。以本人的已交卷尝试定位下一次，201 创建，200 取回同一编号。尚未提交或已用尽重试次数返回 409，已截止返回 404。重发旧请求不会跨过下一次再建一份。
- GET /attempts/{attemptId}/feedback 要求本人已交卷，且满足 AFTER_SUBMISSION 或已到 AFTER_CLOSE 的截止时刻。其他人、未到时机或已失去资格均返回 404。标准图版本号替换为样例 ID，坐标以发布片段为准。comparison 左为学生、右为答案。manual_only 为真时学生的 standard 为 null，双方 comparison 为空。
- POST /attempts/{attemptId}/review-requests 仅本人在反馈开放后可用。教师端按 /api/v1/projects/{projectId} 寻址，GET /examples/{exampleId}/submissions 和 GET /practice-submissions/{attemptId} 限有教学和发布授权的建班教师。教师可提前 POST /practice-submissions/{attemptId}/notes。最后一条留言为复核申请时 needs_reply 为真。
- 复核申请与评语均传 `{"text":"请核对第一条关系"}`，非空，最多 2000 个 UTF-16 单元。请求头 Idempotency-Key 为 UUID，首次和同键同内容返回 204，同一人对同次作答复用键改内容返回 409。

## M4-05 单份文书预览与校正

下列路径以 /api/v1/projects/{projectId}/documents 为前缀。当前项目负责人可用，POST 使用 multipart/form-data 和 CSRF。文件与粘贴正文必须二选一，不接受同名重复字段或查询参数。

1. POST /preview 传 file 或 text。支持 UTF-8 TXT、PDF、DOCX。text 为初始提取稿，original_sha256 对应上传字节，extraction_sha256 对应提取稿 UTF-8 字节。parser 记录提取方式与版本，locations 按顺序给出 label 和原始提取稿的 UTF-16 半开区间，空页允许起止相同。duplicate 是本项目最近的相同原件版本摘要或 null。suggested_reasoning_span 默认全文，无可用文字时为 null。浏览器在当前可编辑正文上另行生成候选。
2. POST 根路径重传同一来源、title、original_sha256、reasoning_start、reasoning_end 和 Idempotency-Key。PDF、DOCX 或任何人工校正须带 extraction_sha256。校正时另传 corrected_text 全文，保留原始 file 或 text。统一换行后按最终正文校验区间。可选 document_id 用于同标题文书的追加版本。成功 201，等价重发 200。已冻结文书的返回结构保持不变。
3. GET /{documentVersionId}/extraction 返回冻结时的 parser、text、locations。GET /{documentVersionId}/original 返回 application/octet-stream 附件，禁止缓存，下载前在服务器和浏览器分别校验原件 SHA-256。普通标注与审查接口不返回原件或提取稿。

超限 413，格式不支持、加密或无法解析 415，空白正文、错误选区或解析超时 422。原件、提取稿摘要不符或同键改内容 409。解析进程暂不可用返回 503，错误码为 PARSER_UNAVAILABLE。无文字层的有效 PDF 仍可预览和人工录入。文件和资源上限见 [操作说明](../GUIDE.md#17-文书提取与校正)。

## M4-06 批量导入与任务分派

以下路径前缀为 /api/v1/projects/{projectId}/imports，仅当前项目的任务负责人可用。写操作都要带 CSRF 和 Idempotency-Key。首次入队 202、首次确认与分派 201、取消 200。同一账号在同项目同操作下重发相同内容返回 200 和已有回执，同键不同内容返回 409。回执包含 batch_id 及 work_item_ids，仅分派操作填入轮次编号。服务端根据登录会话决定操作者。

| 方法与路径 | 输入与结果 |
| --- | --- |
| POST 根路径 | multipart 表单提交 name 和重复的 files 字段。按上传顺序建立 1 至 20 项，合计最多 50 MiB，单份上传最多 10 MiB。接收成功仅代表入队，格式检查与文字提取在后台进行 |
| GET 根路径 | 分页列出批次名称、编号及建立时间 |
| GET /{batchId} | 按序号列出每份文件的状态、用户修订、解析次数、当前错误及已绑定的版本和轮次。轮询不返回原件与正文 |
| GET /{batchId}/failures | 分页返回历次错误，含文件名、序号、修订、尝试次数、时间与业务提示。前端可下载 JSON |
| GET /{batchId}/items/{itemId} | 必填查询参数 revision，仅允许待校正的当前修订，返回与单份预览相同的提取稿、定位和摘要 |
| GET /{batchId}/items/{itemId}/original | 同样校验 revision，返回下载附件。已确认后通过冻结文书版本获取原件 |
| POST /{batchId}/items/{itemId}/cancel | JSON 传 revision，取消排队、解析中或待校正项，拒绝迟到结果 |
| POST /{batchId}/retry | multipart 提交 item_id、revision，可另传 file。仅失败、取消项可操作，修订递增并重置自动尝试次数 |
| POST /{batchId}/items/{itemId}/confirm | JSON 传 revision 和 reuse_version_id 复用同项目同原件的版本。新建版本须传 revision、title、original_sha256、extraction_sha256、reasoning_start、reasoning_end、case_type、case_number、corrected_text，最后三项无内容时传 null |
| POST /{batchId}/dispatch | JSON 传 item_ids、title、guide_version_id、annotator_ids 和 lead_user_id。title 为任务名称前缀。逐项核对批次、状态和正式分派资格，整个选择集同事务提交 |

文件 revision 只在人工重试时增加。后台接管不改变 revision。就绪项被其他窗口确认或更换后，旧修订无法打开，应返回批次刷新。已分派项不得重复分派。任务进入 PREPARING，指南阅读和启动规则沿用正式双人流程。

## M4-07 定稿 Excel 与图示

GET /projects/{projectId}/results/{resultId}/export.xlsx 返回 result-{resultId}.xlsx，使用 Excel 工作簿媒体类型、attachment 和 no-store。复用 [JSON 下载](#m3-05-定稿-json-下载)的 EXPORT 核权、项目锁、冻结来源、错误码和发放审计。工作簿标记为 xlsx-1.0，记录字节数和 SHA-256。JSON 的版本和结构保持不变。两种附件的 HEAD 只核权并定位定稿，不生成文件，不计发放。

工作簿使用说明、单元、全文、要素、关系明细、矩阵六类表。外部字符串均写为文本，序号与偏移写为整数。全文分片记录片段起止，要素分片重复原始起止，均按片号拼接。矩阵按图中号同时列出命题和关系，每张最多 16383 个节点列，超宽时分成矩阵1、矩阵2，保留所有行。只列直接关联，参数顺序与嵌套以关系明细为准。

预览会发放一次定稿 JSON，浏览器保留图和布局。M4-08 起，单张图示改由服务端生成并登记发放。

## M4-08 归档与下载

以下路径均相对于 /projects/{projectId}。指南发布要求项目管理权限，作业、定稿文件和下载记录要求该项目的 EXPORT 权限。完整字段见 [OpenAPI](openapi.yaml)。

| 请求 | 行为 |
| --- | --- |
| POST /guides/from-file | multipart 传 version 和 file。保存原件、原件摘要和提取文本。相同版本、内容和文件重放为 200，更换原件返回 409。原 JSON 发布方式保持可用 |
| POST /exports | 提交 mode、prefix 和有序的 result_ids，附 CSRF 和 Idempotency-Key。返回 202 及任务。相同键和规范化输入返回原任务，换内容返回 409 |
| GET /exports、GET /jobs/{archiveId} | 分页列表和单项状态。包含顺序、生成者、时间、进度、错误及成品摘要，均不返回包体 |
| GET /exports/{archiveId}/download | 仅 READY 可下载。先复核数据库中的整包 SHA-256，发放同一份 ZIP。过期、未完成或校验失败返回 409 |
| GET /results/{resultId}/figures/{unit}/{format} | unit 取单元 UUID 或 all。format 取 svg、png、jpg。后台使用与预览相同的组件，发放前重新核权 |
| GET /downloads | 项目文件发放历史，按时间倒序分页。含归档或定稿 ID、下载者、文件名、字节数和 SHA-256 |

**归档格式 1.0。** manifest.json 的 mode 区分 RESEARCH 和 TRAINING。items 按请求顺序排列，files 按写入顺序列出 path、size_bytes、sha256。清单本身除外。包内路径来自固定名称和 UUID，前缀只参与外部文件名。

- RESEARCH 的 guides/{指南 ID} 目录保存参与摘要计算的 rules.json 和 source.txt、source.pdf 或 source.docx。纯文本版本按已发布内容生成 TXT。items/{定稿 ID} 中的 document.json、graph.json、layout.json 保留签发版本和原始布局。result.json 包含签发记录、来源提交及摘要、来源映射、统一切分指标和终审问题统计。另有 data.xlsx 及 figures/{单元 ID}.{格式}，没有可见图元的单元不生成图片。签发记录中的 FINALIZED 表示签发时的阶段，轮次当前阶段另查 work_item。
- TRAINING 每次生成新 dataset_version。每项仅含 items/{新文书版本 ID}/training.json，文书、指南、单元、要素和关系全部换号，单元按顺序重命名。图重新校验引用、标签、区间和覆盖。offsets 的 original_start、original_end 指向原文，start、end 指向替换文本，均为 UTF-16 左闭右开。包内不携带可还原原文的替换表、源 ID、操作人、标题、自由文本或教学数据。原长度、顺序和图结构仍可用于关联分析，分发前需核对用途。

下载事件代表服务端完成校验并准备返回文件，无法保证客户端已经保存。HEAD、被拒请求和单纯生成归档均不计下载。历史接口从 V20 起登记，之前的 JSON、Excel 审计仍保留。

## M4-09 至 M4-11 归档读回、旧版迁移和质量看板

以下路径相对于 `/api/v1/projects/{projectId}`。写操作须携带 CSRF 令牌。

| 请求 | 谁可以操作 | 返回和重试 |
| --- | --- | --- |
| POST /reimports/preflight | 负责人 | multipart 的 file 为研究 ZIP 或原型 1.0 JSON。JSON 还可传 guide（同版指南 UUID）、choices（JSON 字符串，以 label:P1 或 unit:R1 等键指定人工选择）。逐项报告 NEW、DUPLICATE、BLOCKED、MAPPING。id 为空时不可确认 |
| POST /reimports/{id}/commit | 原预检者且仍有管理权 | 传预检响应的 digest。成功返回历史 UUID 数组，重放结果相同。摘要不符或其他计划已导入同一来源时返回 409，需再预检 |
| GET /reimports 与 GET /reimports/{id} | 负责人 | 分页列出已确认记录，按历史 UUID 查询文书、图、规则与来源 |
| GET /quality | 负责人、主裁 | 按轮次分页，负责人可看全项目统计，主裁仅看本人轮次。仅当前获派且有效的主裁收到审查 ID 和校准正文。前端在全部授权页中筛选 |

试标和暂停轮次的 scores 为空。切分沿用 metrics-v1，要素 label-v1 和关系 relation-v1 供反馈使用。关系分母为零时没有可比项。修改统计定义时同步修改指标版本和测试。
