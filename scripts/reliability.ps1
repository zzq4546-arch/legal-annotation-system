#Requires -Version 7.4
# M6-08 独立环境可靠性回归入口。需要已停止的 m5-regression 合成种子与 .local/m5-native/pgsql/bin。
param([switch]$LoadOnly, [switch]$IncludeRestore)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location "$PSScriptRoot/.."
if (!(Test-Path '.local/m5-regression/.local/postgres') -or !(Test-Path '.local/m5-native/pgsql/bin/pg_ctl.exe')) {
    throw '缺少 m5-regression 合成种子或 PostgreSQL 17 工具，无法运行独立可靠性演练。'
}
if (Test-Path '.local/m5-regression/.local/postgres/postmaster.pid') { throw 'm5-regression 种子数据库仍在运行；脚本只接受已停止的种子副本。' }
function Invoke-Check([string]$name, [string]$script) {
    Write-Host "===== $name ====="
    & node $script
    if ($LASTEXITCODE -ne 0) { throw "$name 失败（exit $LASTEXITCODE）" }
}
Push-Location apps/web
try {
    Invoke-Check '并发保存与数据一致性（首次创建/更新/冲突）' 'ops/reliability.mjs'
    if ($LoadOnly) { exit 0 }
    Invoke-Check '正常重启后的草稿与定稿持久化' 'ops/restart-check.mjs'
    Invoke-Check '双人一致率 14 类边界' 'ops/metric-boundaries.mjs'
    Invoke-Check '空白环境研究成果导出/导入往返' 'ops/roundtrip-check.mjs'
    Invoke-Check '运维 account.mjs 隔离验证' 'ops/account-cli-check.mjs'
    Invoke-Check '备份全量+WAL+锁+损坏拦截' 'ops/check-backup.mjs'
    if ($IncludeRestore) { Invoke-Check '隔离备份恢复与恢复后继续操作' 'ops/check-restore.mjs' }
} finally { Pop-Location }
Write-Host 'PASS M6-08 reliability suite'
