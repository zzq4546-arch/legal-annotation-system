# 教学与研究工作区

## 课堂使用

学生登录后打开学习首页。没有班级也能点击「入门试做」，在两句话中先找理由，再找结论。试做在浏览器内完成，不写入成绩。知识点页解释支持关系、反驳关系和命题识别。已加入班级的学生可在「我的练习」进入短练或原来的班级文书练习。两类结果分开显示。

教师在项目卡片点击「进入教学」。首次使用先打开「管理班级与名单」，建班并添加已有账号。在班级内点击「查看本班学情与短练」，选择知识点，点击「发布课堂短练」，确认名单并预览题目。学生在学习首页刷新练习，交卷后可查看解析。教师刷新学情，展开学生记录核对首次和最近一次答案，点击「选择补练学生」。系统预选原题首次答错且尚未收到补练的人，已改正者单独标明。教师可调整名单，确认发布后再查看补练结果。

短练提供三组固定的原题与新材料补练，立即开放、提交后反馈、无截止时间、可重练。每班每人每题只分派一次，每次最多选 500 人。统计只包括当前在班的已分派学生，未交不计入错误。撤出班级时历史不删除，再次入班可恢复。完整文书的开放时间、截止、重试、公布策略、人工复核和教师反馈仍在发布样例练习与班级练习中使用。短练不对学生的正式论证图自动打分。

## 数据和权限

应用与数据库需配套升级至 V26。发布前先按部署流程备份、验证恢复，在隔离环境执行迁移并验证就绪状态。迁移仅添加课堂短练题库、分派、作答表与合成题目，不改变既有文书与班级记录。V25 的应用会拒绝 V26 的就绪检查，回退需使用配套版本。

| 操作 | 服务端校验 |
| --- | --- |
| 查看班级学情 | 当前项目有效教学权限、班级由本人创建 |
| 定向发布 | 另需发布权限、可写项目、有效学生名单，名单变动使整笔回滚 |
| 学生读取 | 按会话身份、项目状态、教师、在班状态和分派过滤，交卷前不返回答案或讲解 |
| 学生交卷 | 事务内按项目锁定后重新核权，同次同答案可重放，不同答案冲突时返回 409 |

接口见 [OpenAPI](openapi.yaml) 的 drill 路径。数据库关系如下。

```mermaid
erDiagram
  CLASSES ||--o{ ENROLLMENTS : includes
  USERS ||--o{ ENROLLMENTS : joins
  ENROLLMENTS ||--o{ DRILL_ASSIGNMENTS : receives
  DRILL_QUESTIONS ||--o{ DRILL_ASSIGNMENTS : assigns
  DRILL_ASSIGNMENTS ||--o{ DRILL_ANSWERS : records
  DRILL_QUESTIONS {
    text id PK
    text topic
    text follow_up FK
  }
  DRILL_ASSIGNMENTS {
    uuid id PK
    uuid class_id FK
    uuid student_id FK
    text question_id FK
    timestamptz assigned_at
  }
  DRILL_ANSWERS {
    uuid assignment_id PK,FK
    integer attempt_no PK
    smallint choice
    timestamptz submitted_at
  }
```

每道短练只考一个知识点。题目和标准答案对运行账号只读，内容修订应增加新题号，避免改变历史作答的含义。选择序号 0 对应 A，1 对应 B。分派使用班级、学生、题号联合唯一约束。首次作答按次数 1 读取，重练追加，不覆盖历史。

## 维护与验证

- 学习入口由 `apps/web/src/Learning.tsx` 组织。入门交互在 `FirstLesson.tsx`，插图在 `LessonArt.tsx`，响应式与主题样式在 `learning.css`。
- 教师页 `Teaching.tsx` 和学生页共用 `drills.ts`。请求经 `DrillController.java` 写入 `V26__teaching_drills.sql` 定义的独立表。
- 在一次性空数据库运行工程检查。`example-browser.mjs` 会调用 `drill-browser.mjs`，验证名单回滚、跨账号拒绝、交卷反馈、重试冲突、首次成绩和定向补练。不得在真实班级运行测试。
