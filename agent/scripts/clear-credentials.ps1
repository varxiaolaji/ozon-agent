<#
.SYNOPSIS
    打包「鸥赞智能体」客户端前，清空本机 DSH 凭据。

.DESCRIPTION
    只处理 DSH_HOME 下的固定凭据文件：.env 与 .credentials.yaml。
    默认只预览；加 -Confirm 才会把文件内容清空（保留文件本身，避免破坏目录结构）。
    另外会扫描各 profile 的 cordis.patch.yml，发现疑似 sk- 开头的 key 时给出警告，但不会改动。

.EXAMPLE
    ./clear-credentials.ps1
    预览将清空的文件。

.EXAMPLE
    ./clear-credentials.ps1 -Confirm
    实际清空凭据。
#>
[CmdletBinding()]
param(
    [switch]$Confirm
)

$ErrorActionPreference = 'Stop'

$dshHome = $env:DSH_HOME
if ([string]::IsNullOrWhiteSpace($dshHome) -or -not (Test-Path -LiteralPath $dshHome)) {
    throw 'DSH_HOME 未设置或不存在，无法定位凭据文件。请先在本机 DSH 环境中运行。'
}
$dshHome = [System.IO.Path]::GetFullPath($dshHome)

$targets = @()
foreach ($name in @('.env', '.credentials.yaml')) {
    $candidate = Join-Path $dshHome $name
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $targets += Get-Item -LiteralPath $candidate
    }
}

Write-Host "DSH_HOME: $dshHome"
if ($targets.Count -eq 0) {
    Write-Host '未发现 .env 或 .credentials.yaml，无需清理。'
}
else {
    foreach ($file in $targets) {
        Write-Host ('将清空 {0}（{1} bytes）' -f $file.FullName, $file.Length)
        if ($Confirm) {
            [System.IO.File]::WriteAllText($file.FullName, '')
            Write-Host ('已清空 {0}' -f $file.FullName)
        }
    }
}

$profiles = Join-Path $dshHome 'profiles'
if (Test-Path -LiteralPath $profiles) {
    Get-ChildItem -LiteralPath $profiles -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $patch = Join-Path $_.FullName 'cordis.patch.yml'
        if (Test-Path -LiteralPath $patch -PathType Leaf) {
            $hits = Select-String -LiteralPath $patch -Pattern 'sk-[A-Za-z0-9]{16,}' -AllMatches -ErrorAction SilentlyContinue
            if ($hits) {
                Write-Warning ('{0} 里仍有疑似 API key，请手工移除后再打包。' -f $patch)
            }
        }
    }
}

if (-not $Confirm) {
    Write-Host '以上为预览；确认后执行：./clear-credentials.ps1 -Confirm'
}
