#Requires -Version 7.4
param([switch]$Check, [switch]$Upgrade)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location "$PSScriptRoot/.."
$root = (Get-Location).Path
$port = 15807
$dbPort = 55807
$homeDir = Join-Path $root '.local/pilot'
New-Item -ItemType Directory -Force $homeDir | Out-Null
# 用独占文件句柄防止双击两次同时创建库。进程退出即释放。
try { $lock = [IO.File]::Open("$homeDir/run.lock",'OpenOrCreate','ReadWrite','None') }
catch [IO.IOException] { throw '试点正在运行或目录被占用。请回到已有启动窗口输入角色编号。' }
$server = $database = $null

# 只在持有 run.lock 时恢复。进程号会被复用，必须同时匹配启动时刻、可执行文件和试点参数。
function Get-PilotIdentity($process) {
    if ($process) {
        @{ id = $process.Id; started = $process.StartTime.ToFileTimeUtc(); path = $process.Path }
    }
}

function Save-PilotRuntime {
    $state = @{ java = Get-PilotIdentity $server; node = Get-PilotIdentity $database }
    [IO.File]::WriteAllText("$runtime.tmp", ($state | ConvertTo-Json))
    [IO.File]::Move("$runtime.tmp", $runtime, $true)
}

function Find-PilotProcess($saved, [string]$name, [string]$arguments) {
    if (!$saved) { return }
    $proc = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
    if (!$proc -or $proc.StartTime.ToFileTimeUtc() -ne $saved.started) { return }
    if ($proc.ProcessName -ne $name -or $proc.Path -ne $saved.path -or $proc.CommandLine -notlike $arguments) {
        throw "无法确认 $name 属于原试点，已保留进程。"
    }
    return $proc
}

function Stop-PilotServices($java, $node) {
    if ($java -and !$java.HasExited) {
        $java.Kill()
        if (!$java.WaitForExit(10000)) { throw '试点服务退出超时。' }
    }
    if (!$node) { return }
    if (Test-Path "$local/postgres/postmaster.pid") {
        & "$pgBin/pg_ctl.exe" -D "$local/postgres" stop -m fast -w
    } elseif (!$node.HasExited) {
        $node.Kill($true)
        $node.WaitForExit()
    }
    # pg_ctl 关闭数据库后，dev-db.mjs 仍可能等待子进程管道。
    if (!$node.HasExited) { $node.Kill(); $node.WaitForExit() }
}

function Restore-PilotPorts {
    if (!(Test-Path $runtime)) { return }
    $state = Get-Content $runtime -Raw | ConvertFrom-Json
    $java = Find-PilotProcess $state.java java "*-Dlas.pilot=true -jar target/api-0.0.1-SNAPSHOT.jar *--server.port=$port *--server.servlet.session.cookie.name=LASPILOT"
    $node = Find-PilotProcess $state.node node '* dev-db.mjs'
    if (!$java -and !$node) { return }
    if ($node -and (Test-Path "$local/postgres/postmaster.pid")) {
        # Windows PostgreSQL 用本机 ANSI 代码页写入数据目录，路径可能含中文。
        $info = Get-Content "$local/postgres/postmaster.pid" -Encoding ansi -First 4
        $pg = Get-Process -Id $info[0] -ErrorAction SilentlyContinue
        if (!$pg -or $pg.Parent.Id -ne $node.Id -or $pg.Path -ne [IO.Path]::GetFullPath("$pgBin/postgres.exe") -or
            $info[3] -ne "$dbPort" -or [IO.Path]::GetFullPath($info[1]) -ne [IO.Path]::GetFullPath("$local/postgres")) {
            throw '无法确认原试点数据库身份，已保留现场。'
        }
    }
    Write-Host '上次启动窗口已退出，正在回收原试点服务…'
    Stop-PilotServices $java $node
}

function Get-PilotWebFolder([string]$web) {
    # 旧试点的账号、数据库、后端与原 dist 均保留。依赖变化时不能借用旧版依赖构建。
    if ((Get-FileHash apps/web/package-lock.json).Hash -ne (Get-FileHash "$web/package-lock.json").Hash) {
        throw '试点和源码的前端依赖版本不同，请先核对升级方案。'
    }
    # M6-09B：admin/ 与 public/ 也参与界面构建与产物，必须纳入内容摘要；否则 admin/ 变化会错误复用旧 ui-* 缓存。
    $files = @(Get-ChildItem apps/web/src,apps/web/admin,apps/web/public -File -Recurse) +
        @(Get-Item apps/web/index.html,apps/web/package.json,apps/web/tsconfig.json,apps/web/vite.config.ts)
    $manifest = ($files | Sort-Object FullName | ForEach-Object {
        $_.FullName.Substring($root.Length) + (Get-FileHash -LiteralPath $_.FullName).Hash
    }) -join "`n"
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($manifest)))
    $folder = 'ui-' + $digest.Substring(0,16)
    if (!(Test-Path "$web/$folder/dist/index.html")) {
        Write-Host '正在准备新版界面，原试点进度保留…'
        $stage = "$web/build-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory $stage | Out-Null
        Copy-Item -Recurse apps/web/src,apps/web/admin,apps/web/public,apps/web/index.html,apps/web/package.json,apps/web/tsconfig.json,apps/web/vite.config.ts $stage
        try {
            Push-Location $stage
            try {
                node ../node_modules/typescript/bin/tsc --noEmit | Out-Host
                node ../node_modules/vite/bin/vite.js build | Out-Host
                if (!(Test-Path dist/index.html)) { throw '界面构建不完整，未切换版本。' }
            } finally { Pop-Location }
            [IO.Directory]::Move($stage,"$web/$folder")
        } catch {
            # 构建失败时清掉本次暂存目录，避免残留 build-*；原 ui-* 与试点数据不受影响。
            if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue }
            throw
        }
    }
    return "$folder/dist"
}

try {
    # 只沿用完成初始化的库，失败副本留给排查。已有库缺文件时拒绝覆盖。
    $pointer = "$homeDir/current.txt"
    $fresh = !(Test-Path $pointer)
    $id = if ($fresh) { [guid]::NewGuid().ToString('N') } else { (Get-Content $pointer -Raw).Trim() }
    if ($id -cnotmatch '^[a-f0-9]{32}$') { throw '试点目录编号无效' }
    if ($Upgrade -and $fresh) { throw '没有可升级的试点。' }
    # 在同一把启动锁下先恢复旧服务，再切换到全新目录。
    $previous = $id
    $setPaths = {
        $run = "$homeDir/$id"
        $local = "$run/.local"
        $web = "$run/apps/web"
        $api = "$run/apps/api"
        $pgBin = "$web/node_modules/@embedded-postgres/windows-x64/native/bin"
        $runtime = "$local/pilot-runtime.json"
    }
    . $setPaths
    if (!$fresh) { Restore-PilotPorts }
    if ($Upgrade) {
        $id = [guid]::NewGuid().ToString('N')
        . $setPaths
    }
    foreach ($p in $port,$dbPort) {
        $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$p)
        try { $probe.Start() } catch [Net.Sockets.SocketException] {
            throw "无法监听本机端口 $p，已保留未识别的进程。$($_.Exception.Message)"
        } finally { $probe.Stop() }
    }
    $old = "$homeDir/$previous/.local"
    if (!$fresh) {
        foreach ($item in 'accounts.properties','credentials.json','postgres/PG_VERSION','pilot.json') {
            if (!(Test-Path "$old/$item")) { throw "原试点缺少 $item，已停止，保留现有数据。" }
        }
    }
    if ($fresh -or $Upgrade) {
        Write-Host '正在独立目录构建应用…'
        New-Item -ItemType Directory $web,$api,$local,"$run/docs" | Out-Null
        Copy-Item -Recurse docs/contracts "$run/docs"
        Copy-Item -Recurse apps/api/src,apps/api/.mvn,apps/api/mvnw.cmd,apps/api/pom.xml $api
        Copy-Item -Recurse apps/web/src,apps/web/admin,apps/web/public,apps/web/ops,apps/web/*.mjs,apps/web/*.json,apps/web/*.ts,apps/web/index.html $web
        Push-Location $web
        try {
            npm.cmd ci --prefer-offline --no-audit
        } finally { Pop-Location }
        Push-Location $api
        try { .\mvnw.cmd -B -ntp -DskipTests package } finally { Pop-Location }
        if ($Upgrade) {
            if (Test-Path "$old/postgres/postmaster.pid") { throw '原库运行中，不能复制。' }
            Copy-Item -Recurse "$old/accounts.properties","$old/credentials.json","$old/pilot.json","$old/postgres" $local
            [IO.File]::WriteAllText("$run/previous.txt",$previous)
        }
    }
    $frontend = Get-PilotWebFolder $web
    Copy-Item -LiteralPath apps/web/pilot.mjs -Destination "$web/pilot.mjs"
    Write-Host '正在启动本机试点，请等候 Chrome 窗口…'
    # 隔离本地开发和正式部署配置。端口、配置文件和运行目录只指向本次试点。
    $env:LOCAL_DB_PORT = "$dbPort"
    $env:SPRING_APPLICATION_JSON = $null
    Get-ChildItem Env: | Where-Object Name -Match '^(SPRING_|SERVER_|JAVA_TOOL_OPTIONS$|JDK_JAVA_OPTIONS$|_JAVA_OPTIONS$)' |
        ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name,$null,'Process') }
    $log = "$local/$(Get-Date -Format yyyyMMdd-HHmmss)"
    $database = Start-Process node -WorkingDirectory $web -ArgumentList 'dev-db.mjs' -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log-db.log" -RedirectStandardError "$log-db.err"
    Save-PilotRuntime
    for ($i=0; $i -lt 90; $i++) {
        if ($database.HasExited) { throw "数据库启动失败，查看 $log-db.err" }
        if (Select-String -Quiet -Path "$log-db.log" -SimpleMatch "127.0.0.1:$dbPort/annotation") { break }
        Start-Sleep 1
    }
    if ($i -eq 90) { throw '数据库启动超时' }
    $server = Start-Process java -WorkingDirectory $api -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log-api.log" -RedirectStandardError "$log-api.err" -ArgumentList "-Dlas.pilot=true -jar target/api-0.0.1-SNAPSHOT.jar --spring.profiles.active=local --server.address=127.0.0.1 --server.port=$port --spring.web.resources.static-locations=file:../web/$frontend/ --server.servlet.session.cookie.name=LASPILOT"
    Save-PilotRuntime
    for ($i=0; $i -lt 90; $i++) {
        if ($server.HasExited) { throw "应用启动失败，查看 $log-api.log" }
        try {
            if ((Invoke-RestMethod "http://127.0.0.1:$port/actuator/health/readiness" -TimeoutSec 2).status -eq 'UP') { break }
        } catch { }
        Start-Sleep 1
    }
    if ($i -eq 90) { throw '应用启动超时' }
    Push-Location $web
    try {
        if ($fresh) {
            node pilot.mjs seed
            [IO.File]::WriteAllText("$run/ready.txt",$id)
            [IO.File]::Move("$run/ready.txt",$pointer)
        }
        if ($Upgrade) {
            $config = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/public/config" -TimeoutSec 5
            if ($config.invitation_enabled -isnot [bool]) { throw '新版邀请配置验证失败，未切换。' }
            node pilot.mjs verify-upgrade
            [IO.File]::WriteAllText("$run/ready.txt",$id)
            [IO.File]::Move("$run/ready.txt",$pointer,$true)
            Write-Host '副本验证完成，已切换。'
        } elseif ($Check) { node pilot.mjs check }
        if (!$Check) { node pilot.mjs open }
    } finally { Pop-Location }
} finally {
    try {
        Stop-PilotServices $server $database
    } finally { $lock.Dispose() }
}
