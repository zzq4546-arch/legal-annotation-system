# Ubuntu 24.04 ECS 部署记录

## 当前结果（2026-12-19）

- 目标：`root@8.159.130.179:22`；已实测 Ubuntu 24.04.5、x86_64、2 vCPU、约 1.7 GiB 内存、40 GB 磁盘。
- Mac ARM64：使用项目专用 Node.js 24.24.0 和 Temurin JDK 25.0.5.1；官方清单校验 SHA-256 后解压，未改系统默认工具。
- 前端 `npm ci`、`npm run build` 成功，`npm test` 59 项全部通过。
- 后端 `sh mvnw -B -ntp -DskipTests package` 成功，编译生产代码及测试代码，未执行数据库测试。
- 用户安装公钥后，Mac SSH 免密码登录已复验成功，主机密钥与 known_hosts 一致。
- 已部署至 `/opt/las-releases/20261219-0d6127e`，`/opt/las-current` 指向该版本。旧 `/opt/legal-annotation-system` 保留。
- ECS 使用现有 JDK 25；新增 Linux Node.js 24.24.0、PostgreSQL 17.12、Chrome 159.0.8154.112、中文字体及 Linux npm 依赖。
- `annotation_prod` 已完成 V1–V25 迁移。`las.service` 以非 root 用户运行、开机自启，HTTPS 仅监听 127.0.0.1:8443，数据库仅监听 127.0.0.1:5432。
- Mac SSH 隧道已建立，仅监听 127.0.0.1:18443；带证书校验访问 `https://localhost:18443/health/ready` 返回 UP，实际首页与 Mac 构建文件一致。
- 已通过 HTTPS、静态资源、匿名权限、CSRF、Secure Cookie、账号激活与登录退出、合成文书保存回读、SVG/PNG/JPG 图示生成验收。
- 已通过物理备份清单和 WAL 校验，并在独立回环 55433 端口完成指定恢复点恢复，核对 V25、48 张业务表、管理员和合成文书。临时恢复实例已停机并删除。
- 验收 JSON 位于本机 `.local/ecs/las-deployment-smoke.json` 和 `.local/ecs/las-deployment-restore.json`。
- **公网入口已完成：https://8.159.130.179/**。可信 IP 证书、HTTP 跳转、反向代理与每 6 小时续期检查均已启用；模拟续期和 Mac 外网验收通过。见 [公网接入与维护](ECS-PUBLIC-ACCESS.md)。

## 技术栈和部署约束

| 部分 | 项目配置 / 部署要求 |
| --- | --- |
| 前端 | React 19.3.1、TypeScript 5.9.3、Vite 8.4.2；Node.js 24.x |
| 后端 | Java 25、Spring Boot 4.1.3；Maven Wrapper 3.9.11 |
| 数据库 | 文档验证基线 PostgreSQL 17；Flyway V1–V25 自动迁移；当前测试期望 48 张业务表 |
| 图示导出 | Node.js、完整前端源码与依赖、Playwright Core、Google Chrome；不可只上传 JAR 或只安装 production npm 依赖 |
| 生产入口 | `prod` profile，强制 TLS 和 Secure Cookie，不能直接关闭 TLS 改成 HTTP |
| 生产数据库 | 回环连接 `jdbc:postgresql://127.0.0.1:5432/annotation_prod`；独立 `annotation_owner` 与 `annotation_app`，不使用开发库 |
| 目录 | 从发布目录 `apps/api` 启动；相邻 `apps/web/dist/index.html` 必须存在 |
| 进程 | 计划以独立非 root 用户和 systemd 管理；单实例会话保存在内存，重启需重新登录 |
| 容量 | 此 ECS 仅完成上述单人验收；Java 堆上限 448 MiB，连接池 6 / 空闲 2，尚无并发容量结论 |

源码中的 Windows 启动器和现有 Windows CI 不等同于 Ubuntu 运行验证。`mvnw` 当前 Git 模式为 100644，在 Unix 上可用 `sh mvnw` 调用；`release.mjs build` 直接执行 `./mvnw` 时需要先在发布副本设置执行权限。

## Mac 构建复现

以下均在 Mac 终端执行。先进入仓库并将专用工具加入当前终端环境，退出终端后不影响系统默认版本：

```sh
cd /Users/du/teamwork/legal-annotation-system
export JAVA_HOME="$PWD/.local/toolchains/jdk-25.0.5.1+2/Contents/Home"
export PATH="$PWD/.local/toolchains/node-v24.24.0-darwin-arm64/bin:$JAVA_HOME/bin:$PATH"
export MAVEN_USER_HOME="$PWD/.local/maven"
```

安装锁定依赖、生成前端静态文件、执行前端测试：

```sh
cd apps/web
npm ci --no-audit --no-fund --cache ../../.local/npm-cache
npm run build
npm test
```

进入后端目录并构建可执行 JAR；本命令跳过测试执行，不代表数据库或运行验收：

```sh
cd ../api
sh mvnw -B -ntp -Dmaven.repo.local=../../.local/maven/repository -DskipTests package
```

保留 `apps/web/dist/`、`apps/api/target/api-0.0.1-SNAPSHOT.jar` 和项目专用工具、依赖缓存。工具下载压缩包已在校验解压后删除；`.jar.original` 原始中间包不用于部署。

## SSH 登录配置记录（已完成）

在自己的 Mac 终端执行，将本机公钥追加安装到 ECS；按提示输入 ECS root 密码。私钥留在 Mac，不发往服务器或聊天：

```sh
ssh-copy-id -i ~/.ssh/id_ed25519.pub root@8.159.130.179
```

若当前密钥受口令保护，先在 Mac 将其加入 agent，按提示输入本机密钥口令：

```sh
ssh-add ~/.ssh/id_ed25519
```

在 Mac 执行以下命令验证无需服务器密码即可登录；远端只执行 `id` 和系统信息查询：

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@8.159.130.179 'id; cat /etc/os-release; uname -m'
```

## 本次部署方式

1. 只读核实服务器架构、资源、现有服务及端口，避免覆盖已有应用。
2. 准备 Linux 对应架构的 JDK 25、Node.js 24、PostgreSQL 17、Chrome 和中文字体；Mac 的 node_modules、JDK 和 Node 二进制不能直接传到 Linux 使用。
3. 上传专用发布目录，保留完整前端源码；在 Linux 按锁文件安装依赖。Mac 构建的 Java JAR 和前端 dist 可复用。
4. 创建仅监听回环的独立数据库和两个无超级用户权限的角色。迁移进程仅持有 LAS_JDBC、LAS_OWNER_PASSWORD，运行进程仅持有 LAS_JDBC、LAS_APP_PASSWORD、LAS_KEYSTORE、LAS_TLS_PASSWORD 等运行配置。
5. 先执行独立迁移，再用受限系统用户启动 prod 服务，绑定 127.0.0.1:8443。建立本次隧道验证专用证书，只信任本次证书，保留 TLS 校验；不得忽略浏览器证书错误。
6. 创建正式负责人账号并在用户自己的交互终端领取一次性设置码；不启用 local 演示账号。配置 systemd、自启和日志目录权限。
7. 用户已选择暂不使用域名，先从 Mac 建立 SSH 隧道；计划命令如下，需在服务部署并通过证书校验后执行：

```sh
ssh -N -o ExitOnForwardFailure=yes -L 18443:127.0.0.1:8443 root@8.159.130.179
```

此命令在 Mac 前台保持隧道，转发到 ECS 回环 8443；浏览器访问的地址需与届时签发证书的 SAN 一致。无需开放公网 5432、5173、8080 或 8443。

8. 核验 HTTPS 首页、静态资源、readiness、CSRF、正式账号登录、保存和导出；完成备份和隔离恢复检查后，再讨论公网域名入口。

上述部署、接口及隔离恢复步骤现已执行。服务器初始化细节见 `scripts/ecs-provision.py`；业务验收见 `scripts/ecs-smoke.mjs`；隔离恢复见 `scripts/ecs-restore-check.py`。初始化与业务验收脚本仅供首次部署，禁止在已有业务库重复初始化或重复开户。

恢复工具另有一项已同步到 ECS 的源码修复：`apps/web/ops/restore.mjs` 不再预建与 `cpSync(errorOnExist)` 冲突的目标目录，仍拒绝覆盖已有目录。隔离恢复脚本使用真实发布路径，并等待指定恢复点完成后再核对数据。当前发布基线为提交 0d6127e，加恢复工具修复及用户确认的三天备份保留模块。

## 现在打开系统

直接在浏览器打开 **https://8.159.130.179/**。其他人也可使用此链接，无需 SSH 隧道或导入本地自签证书。业务功能需要账号及项目权限。

首次设置管理员密码仍可在自己的 Mac 终端执行下方 `las-account reset ecs_admin` 命令，然后在公网登录页「密码帮助」中完成设密。

### 原 SSH 隧道方式（保留用于维护）

本次隧道已替你建立。系统入口：`https://localhost:18443/`。

首次使用浏览器时，在 Mac 终端执行下列命令，把本次公开证书加入当前用户钥匙串，信任范围限定为 localhost 的 SSL；macOS 可能要求钥匙串确认。不是公网域名证书，私钥始终仅在 ECS：

```sh
security add-trusted-cert -r trustRoot -p ssl -s localhost -k "$HOME/Library/Keychains/login.keychain-db" /Users/du/teamwork/legal-annotation-system/.local/ecs/localhost.crt
```

在自己的 Mac 交互终端执行以下命令。SSH 在 ECS 调用 root 专用账号管理入口，只显示一次性设置码，不传输密码；设置码 15 分钟有效：

```sh
ssh -t root@8.159.130.179 '/usr/local/sbin/las-account reset ecs_admin'
```

打开上述入口，在登录页「密码帮助」输入账号 `ecs_admin`、该设置码和自己选择的至少 12 字符密码，再登录。此账号已是超级管理员。验收随机密码未保存，必须由使用者重设；代码、设置码和密码不需发到聊天。

保留了一个「部署验收（合成数据）」项目和一份明确标注的合成文书，作为保存和恢复证据。正式业务可在管理中心另建项目。

## 常用操作及执行位置

以下命令均从 Mac 终端发起；引号内命令在 ECS 执行：

| 命令 | 作用 |
| --- | --- |
| `ssh root@8.159.130.179 'systemctl status las --no-pager'` | 查看应用服务状态 |
| `ssh root@8.159.130.179 'systemctl restart las'` | 重启应用；已有会话需重新登录 |
| `ssh root@8.159.130.179 'tail -n 30 /var/log/las/service.log'` | 查看受限的应用运行日志 |
| `ssh root@8.159.130.179 'systemctl status las-backup.timer --no-pager'` | 查看备份调度 |
| `ssh root@8.159.130.179 'systemctl start las-backup.service'` | 手动生成并校验恢复点 |
| `curl --cacert /Users/du/teamwork/legal-annotation-system/.local/ecs/localhost.crt https://localhost:18443/health/ready` | 从 Mac 经隧道校验证书及就绪状态 |

查看本次后台隧道是否仍在运行，在 Mac 执行：

```sh
ssh -S /Users/du/teamwork/legal-annotation-system/.local/ecs/tunnel.sock -O check root@8.159.130.179
```

若要停止本次隧道，在 Mac 执行以下命令，仅关闭本机转发，不停止 ECS 服务：

```sh
ssh -S /Users/du/teamwork/legal-annotation-system/.local/ecs/tunnel.sock -O exit root@8.159.130.179
```

Mac 重启或隧道停止后，重新开终端执行以下命令并保持窗口开启，恢复本机访问：

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18443:127.0.0.1:8443 root@8.159.130.179
```

## 凭据、证书与备份边界

- `/etc/las/runtime.env`、`migrate.env`、`backup.env` 均 root 限读。运行进程不持有迁移或备份密码；数据库运行角色无超级用户、建库、建角色、绕过行级权限能力。
- `/etc/las/tls/localhost.key`、`localhost.p12` 仅在 ECS；本机只有公开证书。证书有效至 **2027-01-18 21:36:50（北京时间）**，到期前需重新签发、更新 PKCS12、重启服务并在 Mac 更新信任。
- `/var/backups/las` 是本机物理备份与 WAL，`las-backup.timer` 每轮完成后约 5 分钟运行下一轮；每日自动新全量。代码、TLS 私钥和配置需另外受控备份。
- 已按用户选择启用最近 **3 天（72 小时）**恢复点保留。每次新恢复点成功后，在同一数据库备份锁内清理过期索引及无引用旧全量、WAL；始终保留最新恢复点、近期归档和所有保留链依赖。仍被引用的全量备份可能早于三天，不能仅按文件年龄删除。
- 清单损坏、引用缺失、文件类型异常或恢复点与最新标记不一致时，整轮拒绝清理；未知文件与 `.partial` 不自动删除。清理失败不会撤销已经成功生成的备份，但任务会报错，需查看日志。
- 目前备份与业务库同在 ECS 磁盘，不能抵御整机丢失。异机副本和容量监控仍需另外落实。
- 每 5 分钟切换一段 16 MiB WAL，连续运行约产生 4.5 GiB/天，加上全量备份。40 GB 磁盘不适合无限保留；不能单独删除仍被恢复点引用的 WAL。
- 公网接入已完成：Nginx 在 80 提供 ACME 验证及 HTTPS 跳转，在 443 提供可信 HTTPS；应用 8443 和数据库 5432 仍在回环。具体配置、验证和备案边界见 [公网接入记录](ECS-PUBLIC-ACCESS.md)。

### 三天保留策略检查

从 Mac 执行以下命令，在 ECS **只预览**清理计划，不删除文件：

```sh
ssh root@8.159.130.179 '/opt/las-runtime/node-v24.24.0-linux-x64/bin/node /opt/las-current/apps/web/ops/retention.mjs /var/backups/las 3'
```

从 Mac 查看最近备份与清理结果，命令在 ECS 读取 systemd 日志：

```sh
ssh root@8.159.130.179 'journalctl -u las-backup.service -n 15 --no-pager'
```

`/etc/las/backup.env` 中的 `LAS_BACKUP_RETENTION_DAYS=3` 启用该策略。`retention.mjs` 命令行入口仅支持预览；实际删除仅由 `backup.mjs` 在持有备份锁时调用。修改策略的部署过程保留在 `scripts/ecs-install-retention.py`。

Mac 验证命令（在项目根目录执行）：

```sh
.local/toolchains/node-v24.24.0-darwin-arm64/bin/node --test apps/web/ops/retention.test.mjs
```

该测试在临时目录验证删除与保留边界，结束后自动清理样例。Mac 与 ECS 上的 8 项测试均通过。2026-12-19 21:50（北京时间）真实执行结果为保留 10 个恢复点，删除过期点、全量、WAL 均为 0；备份服务成功，应用和定时器正常。启用时真实备份均不足三天，因此没有过期备份需要删除。本机 `.local/ecs/las-retention-preview.json` 留存了只读清理预览。

官方安装参考：[PostgreSQL Ubuntu](https://www.postgresql.org/download/linux/ubuntu/)、[Chrome Linux 安装](https://support.google.com/chrome/answer/95346)。
