<#
.SYNOPSIS
    启动「鸥赞智能体」独立客户端。

.DESCRIPTION
    用独立的 DSH_HOME（默认 %USERPROFILE%\.dsh-ouzan）和独立 profile `ouzan`
    启动一个 Web 客户端，与全局 DeepSeek Harness 完全隔离：独立的历史、配置、
    插件和进程。

    必须在 DSH 的运行环境里执行（需要 DSH_NODE_EXECUTABLE / DSH_INSTALL_DIR）；
    也可以手动传 -HarnessExe / -InstallDir。

.PARAMETER ClientHome
    客户端数据目录，默认 %USERPROFILE%\.dsh-ouzan。

.PARAMETER Port
    监听端口，默认 59777。

.PARAMETER NoOpen
    不自动打开浏览器。

.PARAMETER Restart
    先停掉占用该端口的旧实例再启动。

.EXAMPLE
    ./start-ouzan.ps1
    启动并在浏览器打开。
#>
[CmdletBinding()]
param(
    [string]$ClientHome = (Join-Path $env:USERPROFILE '.dsh-ouzan'),
    [int]$Port = 59777,
    [switch]$NoOpen,
    [switch]$Restart,
    [string]$HarnessExe = $env:DSH_NODE_EXECUTABLE,
    [string]$InstallDir = $env:DSH_INSTALL_DIR
)

$ErrorActionPreference = 'Stop'

if (-not $HarnessExe -or -not (Test-Path -LiteralPath $HarnessExe)) {
    throw '找不到 DeepSeek Harness 可执行文件：请在 DSH 环境中运行，或传 -HarnessExe。'
}
if (-not $InstallDir) { throw '缺少 DSH_INSTALL_DIR：请传 -InstallDir。' }
$bin = Join-Path $InstallDir 'lib\bin.js'

$profileJson = Join-Path $ClientHome 'profiles\ouzan\package.json'
if (-not (Test-Path -LiteralPath $profileJson)) {
    throw "客户端 profile 未初始化：$profileJson 不存在。先按 agent/client/README.md 初始化。"
}

$log = Join-Path $ClientHome 'client.log'
$errLog = Join-Path $ClientHome 'client.err.log'

function Get-ListeningPid([int]$LocalPort) {
    $conn = Get-NetTCPConnection -LocalPort $LocalPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return $conn.OwningProcess }
    return $null
}

function Get-StartedUrl {
    if (-not (Test-Path -LiteralPath $log)) { return $null }
    $match = Select-String -LiteralPath $log -Pattern 'dsh web: (\S+)' | Select-Object -First 1
    if ($match) { return $match.Matches[0].Groups[1].Value }
    return $null
}

if ($Restart) {
    $old = Get-ListeningPid $Port
    if ($old) {
        Write-Host "停止旧实例 PID=$old"
        Stop-Process -Id $old -Force
        Start-Sleep -Seconds 2
    }
}

$running = Get-ListeningPid $Port
if ($running) {
    $existingUrl = Get-StartedUrl
    if ($existingUrl) {
        Write-Host "客户端已在运行：$existingUrl"
        if (-not $NoOpen) { Start-Process $existingUrl }
        exit 0
    }
    Write-Host "端口 $Port 已被 PID=$running 占用，但日志里没有 URL；用 -Restart 或换 -Port。" -ForegroundColor Yellow
    exit 1
}

Remove-Item -LiteralPath $log, $errLog -Force -ErrorAction SilentlyContinue
$env:DSH_HOME = $ClientHome
$env:ELECTRON_RUN_AS_NODE = '1'

$argLine = "`"$bin`" --profile ouzan --no-open --port $Port"
$proc = Start-Process -FilePath $HarnessExe -ArgumentList $argLine -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError $errLog -PassThru

$url = $null
for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 500
    $url = Get-StartedUrl
    if ($url) { break }
    if ($proc.HasExited) { break }
}

if (-not $url) {
    $errText = if (Test-Path -LiteralPath $errLog) { Get-Content -LiteralPath $errLog -Tail 20 | Out-String } else { '' }
    Write-Error "客户端没有启动。`n$errText"
    exit 1
}

Write-Host "客户端已启动：$url"
Write-Host "数据目录：$ClientHome"
Write-Host "日志：$log"
if (-not $NoOpen) { Start-Process $url }
