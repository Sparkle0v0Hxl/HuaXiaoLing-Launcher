# 注册「白银之城补丁链监视」计划任务（默认每天 20:00）。
#
# 只做一件事：按当前用户身份跑一次 scripts/silver/watch-diff.py，
# 把 stdout 追加到 scripts/silver/records/watch-task.log。
# 不会安装任何东西、不写 C 盘、不改启动器安装目录。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\silver\register-watch-task.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\silver\register-watch-task.ps1 -Time 12:30
#   powershell -ExecutionPolicy Bypass -File scripts\silver\register-watch-task.ps1 -Python "D:\py\python.exe"
# 卸载：
#   Unregister-ScheduledTask -TaskName SilverPalaceWatchDiff -Confirm:$false

param(
    [string]$Time = '20:00',
    [string]$Python = 'h:\TRAE\temp_20261213_02\pynv\python.exe',
    [string]$TaskName = 'SilverPalaceWatchDiff'
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $scriptDir)
$watch = Join-Path $scriptDir 'watch-diff.py'
$records = Join-Path $scriptDir 'records'
$log = Join-Path $records 'watch-task.log'

if (-not (Test-Path $Python)) { throw "找不到 Python：$Python（用 -Python 指定）" }
if (-not (Test-Path $watch)) { throw "找不到 watch-diff.py：$watch" }
New-Item -ItemType Directory -Force -Path $records | Out-Null

$argLine = '"{0}" "{1}" >> "{2}" 2>&1' -f $Python, $watch, $log
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/c ' + $argLine) -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State
Write-Host ("已注册：{0}，每天 {1}，日志 {2}" -f $TaskName, $Time, $log)
