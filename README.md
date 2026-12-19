# 法律论证标注系统

面向法律研究与教学的多人标注工具。两名标注员独立切分裁判文书的说理部分，主裁核对分歧并统一切分。团队随后标注命题和论证关系，生成可追溯到原文的论证图。

## 在线使用

系统已部署至服务器，普通用户无需下载或安装本项目，也无需在本地配置 Java、Node.js 或数据库。

1. 联系项目负责人获取服务器访问链接或项目邀请链接。
2. 使用浏览器打开链接，按邀请指引注册或使用已有账号登录。
3. 进入已授权的项目，按角色开展标注、裁定、管理或教学练习。

建议使用 Chrome 或 Edge 浏览器。编辑过程中请留意保存状态，离开页面前确认修改已保存。如遇连接或权限问题，请联系项目负责人。

**当前为受控试点阶段。** 请仅在获准范围内使用系统，不要上传未经授权的真实法律材料。正式采集前仍需完成目标环境验收。

## 功能

- **文书和项目**　导入 TXT、DOCX 或 PDF，校正原文，确定说理范围并分派任务。
- **双人盲标**　独立保存草稿，按起止位置完全相同的区间计算一致率。严格超过 80% 后，由主裁确认统一切分。
- **论证图与裁定**　标注要素、关系方向和嵌套结构，核对分歧并签发只读定稿。
- **教学与导出**　组织班级练习和复核，导出 JSON、Excel、图示及 ZIP 归档包。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [apps/web](apps/web/) | React、TypeScript、Vite 前端与浏览器测试 |
| [apps/api](apps/api/) | Java、Spring Boot 服务及 Flyway 数据库迁移 |
| [docs/contracts](docs/contracts/) | 标注图 JSON Schema 和合成样例 |
| [scripts](scripts/) | 启动、契约检查、自动化验收与打包 |

## 开发与验证（仅供开发者）

本仓库用于源码维护和技术研究。开发者如需搭建开发环境、运行测试或复现验收，请参阅[开发指南](docs/GUIDE.md)。

[试点手册](docs/PILOT.md) · [API 契约](docs/api/openapi.yaml) · [数据库说明](docs/database/README.md) · [局域网演练](docs/M6-10-LAN.md) · [发布检查](docs/RELEASE.md)

## 协作提交与自动部署

推荐流程：**创建工作分支 → 提交代码 → 发起 Pull Request（PR）→ 检查与审查通过 → 合并 main → 自动更新网站**。

协作者需要获得本仓库的写入权限，并在自己的电脑上安装 Git、配置 GitHub 身份认证。开发环境和本地验证方法见[开发指南](docs/GUIDE.md)。以下命令在协作者自己的电脑终端执行，无需登录 ECS。

### 1. 首次获取项目

已有本地项目的协作者跳过本步。首次使用时，在准备存放项目的父目录执行：

```bash
# 下载源码，生成 legal-annotation-system 项目目录。
git clone https://github.com/zzq4546-arch/legal-annotation-system.git

# 进入项目目录；后续所有 Git 命令均在这里执行。
cd legal-annotation-system
```

### 2. 从最新 main 创建工作分支

先确认没有未提交的修改；如有，先保存到原工作分支，再开始新任务。将下面的 `feature/your-change` 换成能说明本次任务的分支名，后续推送时使用同一个名称。

```bash
# 查看当前分支和未提交的文件。
git status

# 切换到本地 main。
git switch main

# 仅以快进方式同步远端 main；若提示分歧，先处理分歧，不要强制覆盖。
git pull --ff-only origin main

# 创建并切换到本次任务的工作分支。
git switch -c feature/your-change
```

### 3. 修改、验证并推送工作分支

完成修改后，按开发指南运行与改动相关的本地检查，再在项目目录执行：

```bash
# 查看本次修改和新增的文件。
git status

# 将本次改动加入暂存区。
git add .

# 核对将要提交的文件清单，避免混入无关文件。
git diff --cached --stat

# 创建提交；把说明改为本次实际完成的内容。
git commit -m "说明本次修改的功能"

# 推送工作分支，并建立本地与远端分支的跟踪关系。
git push -u origin feature/your-change
```

提交前确认不含密码、私钥、本地数据库、业务数据或 `.local/` 中的运行文件。Git 命令不会生成需要清理的构建临时文件；开发和测试产物的处理方法见开发指南。

### 4. 在 GitHub 发起 PR 并合并

1. 打开[仓库的 Pull requests 页面](https://github.com/zzq4546-arch/legal-annotation-system/pulls)，点击 **New pull request**。
2. `base` 选择 **main**，`compare` 选择自己的工作分支，填写修改内容及验证结果。
3. 等待 **Engineering checks** 通过，并由项目负责人审查。若检查失败或需要修改，在同一工作分支继续提交并推送，PR 会自动更新。
4. 若 GitHub 提示合并冲突，先在工作分支解决冲突并重新通过检查，再合并。
5. 审查通过后，由有合并权限的负责人点击 **Merge pull request** 并确认。合并后可在 GitHub 删除已完成任务的远端工作分支，保留 main 和仍在使用的分支。

### 5. 确认公网网站更新成功

**只推送工作分支或创建 PR 不会更新公网网站；main 更新（通常通过合并 PR）后才会触发自动部署。** main 会重新执行完整检查，只有测试成功才继续发布。

自动流程为：

1. **Engineering checks**：在独立测试库中运行契约检查、前端测试、Java/数据库迁移测试和 Chrome 浏览器流程验收。
2. **Deploy main to ECS**：构建通过测试的同一提交，发布 Linux 成品；ECS 定时检查、校验并下载，完成备份后执行迁移、切换版本并重启网站。
3. **Verify public deployment**：从服务器外核对 HTTPS、首页、公开接口、健康状态及实际部署的提交号。

打开 [GitHub Actions](https://github.com/zzq4546-arch/legal-annotation-system/actions)，找到对应提交的 **Deploy main to ECS**，确认 **Build tested main**、**Publish tested main**、**Verify public deployment** 三个任务全部成功，再刷新[公网网站](https://8.159.130.179/)。也可查看[只读部署状态](https://8.159.130.179/__deploy/status)：`state` 应为 `ready`，`current` 应与本次 main 的完整提交号一致。若后续又有新的 main 提交，较早的发布任务可能被标记为 superseded，应查看最新提交的部署结果。

测试失败不会更新网站；部署阶段失败则查看 Actions 和服务器日志并联系管理员。更新时可能短暂不可用，请等待验收完成，避免多人同时手工操作 ECS。

备份、回退、定时器和故障处理详见[自动部署维护说明](AUTO-DEPLOYMENT.md)。本流程自动更新应用；修改 ECS 部署代理或 systemd 配置仍需管理员按维护说明重新安装。
