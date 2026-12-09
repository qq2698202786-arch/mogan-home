# 莫干地球之家 · 一键发布（Windows 端）
#   .\scripts\deploy.ps1 -BuildOnly   # 只构建+冒烟，不动线上
#   .\scripts\deploy.ps1              # 发布当前 HEAD
#   .\scripts\deploy.ps1 -Sha <sha>   # 发布指定提交
param(
  [string]$Sha = "",
  [switch]$BuildOnly,
  [string]$Key = "$env:USERPROFILE\.ssh\mogan_deploy",
  [string]$Target = "root@47.107.61.86"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

if (-not $Sha) { $Sha = (& git -C $repo rev-parse HEAD).Trim() }
$dirty = & git -C $repo status --porcelain | Where-Object { $_ -notmatch '^\?\? \.dsh_' }
if ($dirty) { Write-Warning ("工作区有未提交改动，发布会用 HEAD 的已提交内容:" + [Environment]::NewLine + ($dirty -join [Environment]::NewLine)) }

$tgz = Join-Path $env:TEMP "mogan-$Sha.tgz"
& git -C $repo -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz -o $tgz $Sha app scripts deploy requirements.txt
if ($LASTEXITCODE -ne 0) { throw "git archive 失败" }

$sshOpts = @("-i", $Key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10")
Write-Host "==> 上传 release $Sha" -ForegroundColor Cyan
$remoteTgz = $Target + ":/tmp/mogan-$Sha.tgz"
& scp @sshOpts $tgz $remoteTgz
if ($LASTEXITCODE -ne 0) { throw "scp 失败" }
& scp @sshOpts (Join-Path $PSScriptRoot "remote-release.sh") ($Target + ":/tmp/remote-release.sh")
if ($LASTEXITCODE -ne 0) { throw "scp 脚本失败" }

$mode = "deploy"; if ($BuildOnly) { $mode = "build" }
Write-Host "==> 远端执行 ($mode)" -ForegroundColor Cyan
$cmd = "mkdir -p /opt/mogan-home/releases/$Sha && tar xzf /tmp/mogan-$Sha.tgz -C /opt/mogan-home/releases/$Sha && bash /tmp/remote-release.sh $Sha $mode"
& ssh @sshOpts $Target $cmd
if ($LASTEXITCODE -ne 0) { throw "远端发布失败 (exit $LASTEXITCODE)" }

if (-not $BuildOnly) {
  Write-Host "==> 公网验证" -ForegroundColor Cyan
  $h = (Invoke-WebRequest -UseBasicParsing "https://47.107.61.86/health" -TimeoutSec 15).Content
  $s = (Invoke-WebRequest -UseBasicParsing "https://47.107.61.86/api/stats" -TimeoutSec 15).Content
  Write-Host "health: $h"
  Write-Host "stats : $s"
}
Write-Host "done." -ForegroundColor Green
