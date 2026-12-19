# ECS 公网 IP HTTPS 接入

## 当前状态

- 用户希望其他人通过链接访问；暂无域名，选择先验证公网 IP 的可信 HTTPS。
- ECS：`8.159.130.179`，上海地域，现有应用和 PostgreSQL 仍仅监听回环。
- **可分享入口：https://8.159.130.179/**。已从 Mac 外网和浏览器验证登录页正常、证书受信任，无需 SSH 隧道或手工导入证书。
- 已启用 `/etc/nginx/sites-available/las-public`：80 提供 ACME 验证，其余请求跳转 HTTPS；443 提供网站，回环上游 TLS 校验开启。
- 用户已明确确认新增 TCP 80/443。80 规则由助手在控制台提交，443 由用户在控制台添加；两端口均已从 Mac 实测可用。控制台自动化在保存 80 后遇到持续空白，未继续提交其他规则。
- 安全组为 `sg-uf6ha6erc443pgrrwtn8`，未对数据库或回环应用端口新增公网放行。
- 新版 Certbot 已安装在独立 `/opt/las-acme` 虚拟环境，实测版本为 5.12.1，已确认支持 `--ip-address`；依赖版本记录于 `/opt/las-acme/requirements-installed.txt`。首次官方 PyPI 下载超时，改用阿里云 PyPI 镜像成功安装。系统 Python 不作为 Certbot 依赖安装目标。
- 正式证书签发、HTTPS 代理、自动续期及续期部署钩子均已完成。2026-12-19 22:26:58（北京时间）的 Mac 外网验收报告保存在 `.local/ecs/public-https-check.json`。
- 外网验收通过：系统 CA 验证 IP 证书、首页与两份静态资源、readiness UP、未登录业务接口 401、CSRF 令牌与 Secure/HttpOnly Cookie、无 CSRF 写请求 403、HTTP 跳转 HTTPS。浏览器已正常显示登录页。

## 方案依据

Let’s Encrypt 已开放公网 IPv4/IPv6 证书，IP 证书要求使用 shortlived profile，有效期 160 小时。Certbot 5.4 以上支持 webroot 模式申请 IP 证书。

来源：[IP 证书正式开放](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)、[Certbot IP 证书操作说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot.html)。

上海属于中国大陆地域，阿里云要求公开网站完成备案。可信 IP 证书解决 TLS 信任，不替代备案；IP 连通性或证书签发成功也不代表长期公开接入条件全部满足。[阿里云建站说明](https://www.alibabacloud.com/help/en/ecs/user-guide/build-a-website/)

## 本次新增并已生效的安全组规则

| 方向 | 来源 | 协议及端口 | 用途 |
| --- | --- | --- | --- |
| 入站允许 | 0.0.0.0/0 | TCP 80 | HTTP-01 证书验证，启用后其余路径跳转 HTTPS |
| 入站允许 | 0.0.0.0/0 | TCP 443 | 公网 HTTPS 网站入口 |

现有 SSH 等原规则保留；未新增 5432、5173、8080、8443 公网放行，也未更改数据库绑定。用户已在本会话确认本次公网权限变更。

## 本次执行记录

源码：`scripts/ecs-public-access.py`、`scripts/ecs-public-renew.py`。以下是已执行的历史命令，均由 Mac 通过 SSH 发起，引号内在 ECS 执行。root 下的阶段临时脚本已在验收后清理；不要直接复制这些历史命令重跑初始化，日常维护使用下文 systemd 命令。

1. 已执行 `prepare`，并用服务器本机 curl 核验验证路径。创建 Nginx 站点、日志格式、ACME 目录、公开连通性测试文件及续期钩子；仅移除了新装 Nginx 的默认欢迎页符号链接，原默认配置保留。
2. 用户确认后放行上述规则，Mac 公网验证成功。
3. 已通过 ACME 测试签发；没有将测试证书配置为网站证书：

```sh
ssh root@8.159.130.179 'python3 /root/ecs-public-access.py test-issuance'
```

4. 测试通过后已申请正式可信证书，使用独立 ACME 账号密钥，私钥仅保留 ECS：

```sh
ssh root@8.159.130.179 'python3 /root/ecs-public-access.py issue'
```

5. 已验证证书链和 IP SAN，启用 HTTPS，设置仅信任回环代理的转发头并重启应用；原会话需重新登录。Nginx 继续校验回环后端 TLS。已安装每 6 小时运行、带随机延迟的证书续期检查：

```sh
ssh root@8.159.130.179 'python3 /root/ecs-public-access.py activate'
```

6. 已从 Mac 使用系统 CA 验证公网功能；自动续期 dry-run 连同部署钩子返回 `all simulated renewals succeeded`。续期服务退出码为 0，定时器开机启用。

## 证书及日志文件

- 正式证书路径：`/etc/letsencrypt/live/las-public-ip/`，由 Certbot 管理；签发者 Let’s Encrypt YE2，SAN 为 `IP Address:8.159.130.179`。初次证书到期时间为 **2026-12-26 13:22:12（北京时间）**，此时间会随自动续期更新。
- 续期钩子：`/usr/local/sbin/las-public-renew`。公网证书更新后重新加载 Nginx；回环上游证书不足两周时，钩子续签一年、保留上一版本并重启应用。旧 Mac 隧道的证书信任届时需要更新；公网入口使用 CA 证书。
- 定时器：`las-cert-renew.timer`，每日 00/06/12/18 时检查，最多额外随机延迟 15 分钟；Certbot 本身也可能随机等待。服务超时已设为 15 分钟，覆盖内置等待。距证书到期不足两天时，后置校验将报错。
- Nginx 访问日志不记录查询字符串或请求体，保留方法、路径、来源、状态和字节数；日志由系统 Nginx logrotate 管理。
- 已删除 `/root/ecs-public-access.py`、`/root/ecs-public-renew.py` 和连通性测试文件；运行所需钩子、正式证书、ACME 账号、续期配置和 Certbot 环境保留。

## 日常检查

以下命令在 Mac 终端执行，通过 SSH 查询 ECS：

```sh
ssh root@8.159.130.179 'systemctl status las-cert-renew.timer --no-pager'
ssh root@8.159.130.179 'journalctl -u las-cert-renew.service -n 20 --no-pager'
```

第一条查看续期计划，第二条查看上次续期或到期校验结果。需要手动检查是否应续期时：

```sh
ssh root@8.159.130.179 'systemctl start las-cert-renew.service'
```

在 Mac 项目根目录执行完整公网功能复验，会更新不含密码、Cookie、令牌的 JSON 验收记录：

```sh
python3 scripts/ecs-public-check.py
```

公网链接只提供网站入口，业务功能仍需各自账号与项目权限。上海节点长期公开运营的备案事项仍须落实，技术连通验收不能替代备案。
