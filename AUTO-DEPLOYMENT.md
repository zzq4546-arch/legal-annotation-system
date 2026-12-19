# main 自动部署

网站：https://8.159.130.179/ 。GitHub Actions 的 **Engineering checks** 在 Ubuntu 24.04 的独立 PostgreSQL 17 上执行契约、前端、完整 Java/迁移和 Chrome 流程测试。

仅本仓库 `main` 的 push 测试成功才触发 **Deploy main to ECS**。它检出通过测试的精确提交，构建 Linux x64 成品，创建带提交号、测试运行号和校验和的 GitHub 预发布 Release。工作分支和 PR 不部署。发布包只包含已跟踪的应用源码、Linux 依赖、JAR、前端构建和版本标记；不包含本地数据库、密码、私钥或生产配置。仓库为公开仓库，发布内容也公开。

ECS 的 `las-autodeploy.timer` 每两分钟检查通过测试的最新 main 发布，核验 Actions 来源、成功测试、发布任务和 SHA256，使用 Ubuntu 官方 aria2 工具并发分段下载并重试，再将成品放到 `/opt/las-releases/auto-<SHA>`。不在 2 GB ECS 上编译，也不向 GitHub 提供服务器 SSH 私钥。

切换前暂停备份定时器并完成恢复点；短暂停止应用，用 `las` 用户执行迁移，原子切换 `/opt/las-current`，重启并核对公网健康和 `/assets/deployment.json` 的提交号。账号、项目、文书和环境文件沿用 ECS 原数据。更新期间可能短暂不可用。若失败且数据库版本未变化，回退程序；若迁移已经升级数据库，则停止并等待管理员处理，避免不安全的数据库降级。失败提交不会反复重启服务。保留最近五个自动代码版本及当前/上一个版本，原手工部署版本保留。数据库备份继续按既定三天策略管理。

GitHub 的 **Verify public deployment** 从服务器外轮询最多 25 分钟，验证可信 HTTPS、首页、公开配置、readiness 与精确 SHA。公网只读状态： https://8.159.130.179/__deploy/status 。只有核验通过才报告成功；main 在等待中变化的旧任务标记 superseded。

## 管理命令（在 Mac 终端执行，通过 SSH 操作 ECS）

查看自动部署计时器与日志，无文件生成：

```sh
ssh root@8.159.130.179 'systemctl status las-autodeploy.timer --no-pager; journalctl -u las-autodeploy.service -n 80 --no-pager'
```

暂停自动部署（不停止当前网站）：

```sh
ssh root@8.159.130.179 'systemctl disable --now las-autodeploy.timer'
```

恢复自动部署：

```sh
ssh root@8.159.130.179 'systemctl enable --now las-autodeploy.timer'
```

常规手动检查一次，不跳过测试或来源校验：

```sh
ssh root@8.159.130.179 'systemctl start las-autodeploy.service'
```

部署失败后先检查日志、当前软链接和数据库迁移版本；修复后优先提交新的 main。不要删除业务数据库或恢复点来重试。自动部署代理固定安装于 `/usr/local/lib/las-autodeploy/agent.py`，不会从发布包自动更新自身；修改代理或 systemd 配置需管理员重新安装 `scripts/deploy/install.sh`。安装器仅追加 Nginx 状态入口，保留首次配置备份 `/etc/nginx/sites-available/las-public.before-autodeploy`。

## 初始化安装（管理员在 ECS 执行）

在管理员审核过的源码 `scripts/deploy` 目录运行 `sh install.sh`。它从 Ubuntu 官方仓库安装缺失的 aria2，然后安装 root 管理的代理、systemd 单元和只读状态路径，测试 Nginx 后重载，不修改 TLS、应用环境凭据或业务库。

## 权限边界

能合并 main 的协作者可以改变生产程序，应限制 main 写权限并使用 PR 审查。流水线不自动创建 GitHub 分支保护规则；仓库管理员可在 Settings → Rules 配置 main 必须通过 Engineering checks。其他人仅 push 自己的分支不会改变公网网站。
