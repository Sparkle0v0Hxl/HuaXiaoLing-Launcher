$ErrorActionPreference = 'SilentlyContinue'
$here = 'H:\花筱灵启动器-源码\scripts\silver'
$py = 'h:\TRAE\temp_20261213_02\pynv\python.exe'
$script = Join-Path $here 'dump-launch-payload.py'
$click = Join-Path $here 'click-start-uia.ps1'
$wrapLog = Join-Path $here 'capture-wrapper-out.txt'
function W($s) { $line = (Get-Date -Format 'HH:mm:ss') + ' ' + $s; Add-Content -Path $wrapLog -Value $line -Encoding UTF8 }
Set-Content -Path $wrapLog -Value '' -Encoding UTF8
W ('elevated=' + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))

# 清掉旧启动器（同权限，能杀掉）
Get-Process -Name 'SilverPalaceLauncherCN','SilverPalaceMonitorCN','SilverPalaceClient*' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

W 'starting frida hook (it spawns launcher)'
$proc = Start-Process -FilePath $py -ArgumentList ('"' + $script + '"') -WorkingDirectory $here -PassThru -WindowStyle Minimized
W ('python pid=' + $proc.Id)

Start-Sleep -Seconds 22
W 'running click script in-process'
& $click
W ('click script finished, python alive=' + (-not $proc.HasExited))

# 等 python 自己结束（抓到后约 8 秒退出；最长 300 秒）
for ($i = 0; $i -lt 60; $i++) {
  if ($proc.HasExited) { break }
  Start-Sleep -Seconds 5
}
if (-not $proc.HasExited) {
  W 'python still running after wait, stopping it'
  Stop-Process -Id $proc.Id -Force
}
W ('python exitcode=' + $proc.ExitCode)
W 'WRAPPER DONE'
