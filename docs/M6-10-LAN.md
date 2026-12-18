# M6-10 局域网演练

适用于两台获准接入同一受控网络的设备，仅用合成材料。原试点 15807 继续只在本机运行。新入口使用独立发布目录、独立演练库、具体网卡地址和 HTTPS。当前工具只支持固定私网 IPv4。IP 变化后重新核验证书和邀请链接。

## 主机准备

在项目根目录执行 `node apps/web/ops/lan.mjs plan` 只列本机候选地址。VPN、虚拟网卡或校园网地址都可能出现在列表中，需确认两台设备之间允许直接连接。没有受控访问范围时停在预检。

1. 按 [操作指南](GUIDE.md) 在独立目录执行 `node apps/web/release.mjs build`。准备仅监听回环的 PostgreSQL，新库名固定为 `annotation_rehearsal`。使用独立迁移账号和运行账号。仅向迁移进程提供 LAS_JDBC 和 LAS_OWNER_PASSWORD，执行 `node apps/web/release.mjs migrate`。按指南第 25 节初始化演练负责人。不要复制个人试点的口令、文书或数据库。
2. 在运行终端只注入 LAS_JDBC（形如 `jdbc:postgresql://127.0.0.1:5432/annotation_rehearsal`）、LAS_APP_PASSWORD、LAS_KEYSTORE（PKCS12 绝对路径）、LAS_TLS_PASSWORD。证书的 IP SAN 必须包含选定地址，两端浏览器均须信任签发机构。Node 如需单独的 CA，将 LAS_CA 设为可信公开 PEM 路径。私钥仅留主机，禁止跳过证书告警。
3. 在主机 PowerShell 运行以下预检。仅在回环临时端口校验证书和私钥，不连业务库，也不对局域网开放监听。

```powershell
$lanIP = Read-Host '输入 plan 中选定的私网 IPv4'
node apps/web/ops/lan.mjs check $lanIP 8443
```

## 获准后启动和验收

先核实主机防火墙只允许指定测试设备访问选定 IP 的 TCP 8443，检查是否已有宽泛放行规则。工具不会修改防火墙或限制来源地址。不要开放数据库、Vite、15807 或公网转发。经授权后在主机前台运行 `node apps/web/ops/lan.mjs serve $lanIP 8443`，等应用完成启动。

客户端第二台设备使用不含凭据的源码副本和 Node 24，设置相同的主机 IP 变量，按需设置 LAS_CA，运行 `node apps/web/ops/lan.mjs probe $lanIP 8443`。无需数据库或私钥。它会检查证书、就绪、公开配置、CSRF 及首页 JS/CSS。也应在两端浏览器访问同一个 `https://主机IP:8443/`，核对浏览器证书无警告。只从此入口生成邀请。localhost 或 127.0.0.1 链接在另一台电脑上指向它自己。

| 实机验收 | 记录内容 |
|---|---|
| 两端连通及范围 | 两台设备代号、时间、浏览器、证书、获准设备可访问，范围外设备无法访问 |
| 分派及盲标 | 负责人建项目并分派，两端分别登录不同标注员，同文书独立切分，互不可见 |
| 异常恢复 | 一端断网恢复并读回草稿，另一端不受影响。同账号旧版冲突应提示，不能覆盖 |
| 签发与回读 | 主裁统一、要素、关系、终审签发，负责人下载核对，另一端确认只读 |
| 收尾 | 保存退出，主机 Ctrl+C 停止，确认端口关闭，撤销临时网络放行。保留经批准的演练记录 |

连接超时先核对网络隔离和放行范围。证书失败核对 IP SAN、有效期及信任链。就绪失败查看服务日志、迁移版本和运行库权限。恢复旧应用仅用与数据库兼容的发布目录，不降级数据库。

## 自动复验

- `node --test apps/web/ops/lan.test.mjs` 验证地址限制和证书正反例。设置 LAS_CHECK_BUILD=1 且有候选网卡时，用临时证书额外核对本机构建预检。
- 在现有 Windows 合成测试环境执行 `node apps/web/ops/lan-check.mjs`。依赖已构建的应用、Chrome、停止的 m5-regression 种子和 PG17 工具。与管理专项、可靠性套件串行运行。使用独立演练库、回环 HTTPS、两个 Chrome 进程和本次临时证书公钥，验证登录、Cookie、退出及另一会话刷新。该结果不证明跨设备网络连通。
