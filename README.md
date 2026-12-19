# 法律论证标注系统

面向法律研究与教学的多人标注工具。两名标注员独立切分裁判文书的说理部分，主裁核对分歧并统一切分。团队随后标注命题和论证关系，生成可追溯到原文的论证图。

**当前适用于本地演示与合成数据演练。** 真实法律材料和账号凭据请保留在受控环境中。50 个会话同时更新已有草稿的延迟仍需优化。

## 快速体验

准备 Windows x64、PowerShell 7.4+、JDK 25、Node.js 24 和 Google Chrome。首次启动需要联网下载依赖。

```powershell
git clone https://github.com/zzq4546-arch/legal-annotation-system.git
cd legal-annotation-system
.\start-pilot.cmd
```

启动器会准备本地 PostgreSQL、构建前后端并打开负责人页面。在启动窗口输入角色编号，可以分别体验标注员、主裁、教师和学生的操作。保存工作后输入 `0` 退出。本机入口为 `http://127.0.0.1:15807`，数据保存在被 Git 忽略的 `.local/` 下。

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

## 开发与验证

### Ubuntu 24.04 ECS 部署

单机 ECS 部署需要 JDK 25、Node.js 24、PostgreSQL 17 和 Chrome。部署脚本、HTTPS 入口、证书自动续期、备份保留及隔离恢复流程见：

- [ECS 部署与运维记录](docs/ECS-DEPLOYMENT.md)
- [公网 HTTPS 与自动续期](docs/ECS-PUBLIC-ACCESS.md)

`scripts/ecs-*.py` 与 `scripts/ecs-smoke.mjs` 记录本次部署和验收步骤，包含目标 ECS 的固定路径；初始化和开户脚本仅用于首次部署。凭据、证书私钥、数据库及本机运行文件不提交到仓库。

备份保留回归可在 `apps/web` 目录使用 Node.js 24 执行 `node --test ops/retention.test.mjs`。该测试使用临时样例，结束后自动清理。部署验证范围和公网接入条件以两份记录为准。

### 本地开发

分别启动前后端请参阅[开发指南](docs/GUIDE.md)。在独立的干净副本中，可用 PowerShell 7 执行以下检查。契约检查需要 Python 3.10+，建议使用虚拟环境。

```powershell
python -m pip install -r requirements-dev.txt
python -X utf8 scripts/check_sample.py
python -X utf8 scripts/check_openapi.py
python -X utf8 -m unittest discover -s tests
pwsh -NoProfile -File scripts/verify.ps1
```

[试点手册](docs/PILOT.md) · [API 契约](docs/api/openapi.yaml) · [数据库说明](docs/database/README.md) · [局域网演练](docs/M6-10-LAN.md) · [发布检查](docs/RELEASE.md)
