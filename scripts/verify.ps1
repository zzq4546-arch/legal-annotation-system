# 在干净的 Windows 工作副本中运行，避免使用开发中的数据库。
#Requires -Version 7.4
param(
    [ValidateRange(1024,65535)][int]$DbPort = 55432,
    [ValidateRange(1024,65535)][int]$ApiPort = 8080,
    [ValidateRange(1024,65535)][int]$WebPort = 5173
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location "$PSScriptRoot/.."
if (Test-Path .local/postgres) { throw '请在没有本地数据库的干净副本中运行' }
foreach ($port in $DbPort, $ApiPort, $WebPort) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "端口 $port 已被占用"
    }
}
npm.cmd --prefix apps/web ci
npm.cmd --prefix apps/web test
npm.cmd --prefix apps/web run build
New-Item -ItemType Directory -Force .local | Out-Null

function Start-ServiceProcess($name, $dir, $exe, $arguments) {
    Start-Process $exe -ArgumentList $arguments -WorkingDirectory $dir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput ".local/$name.log" -RedirectStandardError ".local/$name.err"
}

$previous = @($env:LOCAL_DB_PORT, $env:LOCAL_API_URL, $env:LOCAL_WEB_URL)
try {
    $env:LOCAL_DB_PORT = "$DbPort"
    $env:LOCAL_API_URL = "http://127.0.0.1:$ApiPort"
    $env:LOCAL_WEB_URL = "http://127.0.0.1:$WebPort"
    $db = Start-ServiceProcess db apps/web node dev-db.mjs
    for ($i = 0; $i -lt 90; $i++) {
        if ($db.HasExited) { throw '数据库进程退出' }
        if (Test-Path .local/db.properties) { break }
        Start-Sleep 1
    }
    if (!(Test-Path .local/db.properties)) { throw '数据库初始化超时' }

    Push-Location apps/api
    try { .\mvnw.cmd -B -ntp verify } finally { Pop-Location }
    $api = Start-ServiceProcess api apps/api java "-jar target/api-0.0.1-SNAPSHOT.jar --spring.profiles.active=local --server.port=$ApiPort"
    $web = Start-ServiceProcess web apps/web node "node_modules/vite/bin/vite.js --port $WebPort"
    for ($i = 0; $i -lt 60; $i++) {
        if ($api.HasExited -or $web.HasExited) { throw '前端或后端进程退出' }
        try {
            $health = Invoke-RestMethod "$env:LOCAL_WEB_URL/actuator/health/readiness" -TimeoutSec 5
            if ($health.status -eq 'UP') { break }
        } catch { } # 服务启动期间可能暂时拒绝连接。
        Start-Sleep 1
    }
    if ($health.status -ne 'UP') { throw '健康检查超时' }
    npm.cmd --prefix apps/web run smoke
    # 仅本脚本创建的空库可执行写入式演练。
    Push-Location apps/web
    $oldTestFlag = $env:M1_TEST_DB
    try {
        $env:M1_TEST_DB = 'isolated'
        node workflow.mjs
    } finally {
        $env:M1_TEST_DB = $oldTestFlag
        Pop-Location
    }
} catch {
    Get-Content .local/*.log, .local/*.err -Tail 40 -ErrorAction SilentlyContinue
    throw
} finally {
    $env:LOCAL_DB_PORT, $env:LOCAL_API_URL, $env:LOCAL_WEB_URL = $previous
    foreach ($service in $web, $api) {
        if ($service -and !$service.HasExited) { $service.Kill($true) }
    }
    if ($db -and !$db.HasExited) {
        if (Test-Path .local/postgres/postmaster.pid) {
            & ./apps/web/node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe -D .local/postgres stop -m fast
        } else {
            $db.Kill($true)
        }
    }
}
