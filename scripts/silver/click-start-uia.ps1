$ErrorActionPreference = 'SilentlyContinue'
$log = 'H:\花筱灵启动器-源码\scripts\silver\click-start-out.txt'
function Say($s) { $line = (Get-Date -Format 'HH:mm:ss') + ' ' + $s; Write-Output $line; Add-Content -Path $log -Value $line -Encoding UTF8 }
Set-Content -Path $log -Value '' -Encoding UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class Win32C {
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
}
'@

# 等启动器主窗口
$p = $null
for ($i = 0; $i -lt 40; $i++) {
  $p = Get-Process -Name 'SilverPalaceLauncherCN' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p -and $p.MainWindowHandle -ne 0) { break }
  Start-Sleep -Seconds 1
}
if (-not $p) { Say 'FAIL: launcher process/window not found'; exit 1 }
$hwnd = $p.MainWindowHandle
Say ("launcher pid=" + $p.Id + " hwnd=" + $hwnd + " title=" + $p.MainWindowTitle)
[void][Win32C]::ShowWindow($hwnd, 9)
[void][Win32C]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 800

# ---------- 路线 1：UIA 按名字找 ----------
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$nameCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '开始游戏')
$found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $nameCond)
Say ("UIA Name=开始游戏 命中 " + $found.Count + " 个")
$uiaClicked = $false
if ($found.Count -gt 0) {
  foreach ($el in $found) {
    Say ("  control=" + $el.Current.ControlType.ProgrammaticName + " name=[" + $el.Current.Name + "] enabled=" + $el.Current.IsEnabled)
    try {
      $inv = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      if ($inv) { $inv.Invoke(); Say '  UIA Invoke OK'; $uiaClicked = $true; break }
    } catch { Say ('  invoke fail: ' + $_.Exception.Message) }
    try {
      $pt = $el.GetClickablePoint()
      if ($pt.X -gt 0) {
        [Win32C]::SetCursorPos([int]$pt.X, [int]$pt.Y) | Out-Null
        Start-Sleep -Milliseconds 200
        [Win32C]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 100
        [Win32C]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Say ('  UIA clickable-point click at ' + $pt.X + ',' + $pt.Y)
        $uiaClicked = $true
        break
      }
    } catch { Say ('  clickable point fail: ' + $_.Exception.Message) }
  }
}

Start-Sleep -Seconds 4
$game = Get-Process -Name 'SilverPalaceClient*' -ErrorAction SilentlyContinue
Say ("after UIA: client procs=" + (@($game).Count))

# ---------- 路线 2：PostMessage 客户区坐标 ----------
if (-not $game) {
  $r = New-Object Win32C+RECT
  [void][Win32C]::GetClientRect($hwnd, [ref]$r)
  $cw = $r.Right - $r.Left; $ch = $r.Bottom - $r.Top
  Say ("client rect ${cw}x${ch}")
  # 按钮中心约在窗口客户区 (0.866, 0.803)
  $cx = [int]($cw * 0.866); $cy = [int]($ch * 0.803)
  $lp = [IntPtr](($cy -shl 16) -bor ($cx -band 0xFFFF))
  [void][Win32C]::PostMessageW($hwnd, 0x0201, [IntPtr]1, $lp)  # WM_LBUTTONDOWN MK_LBUTTON
  Start-Sleep -Milliseconds 120
  [void][Win32C]::PostMessageW($hwnd, 0x0202, [IntPtr]0, $lp)  # WM_LBUTTONUP
  Say ("PostMessage click client=($cx,$cy) lparam=0x" + $lp.ToInt64().ToString('X'))
  Start-Sleep -Seconds 5
  $game = Get-Process -Name 'SilverPalaceClient*' -ErrorAction SilentlyContinue
  Say ("after PostMessage: client procs=" + (@($game).Count))
}

# ---------- 路线 3：真实屏幕坐标 ----------
if (-not $game) {
  $r = New-Object Win32C+RECT
  [void][Win32C]::GetClientRect($hwnd, [ref]$r)
  $pt = New-Object Win32C+POINT
  $pt.X = [int](($r.Right - $r.Left) * 0.866)
  $pt.Y = [int](($r.Bottom - $r.Top) * 0.803)
  [void][Win32C]::ClientToScreen($hwnd, [ref]$pt)
  Say ("screen click at " + $pt.X + ',' + $pt.Y)
  [void][Win32C]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 400
  [void][Win32C]::SetCursorPos($pt.X, $pt.Y)
  Start-Sleep -Milliseconds 300
  [Win32C]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
  [Win32C]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Seconds 6
  $game = Get-Process -Name 'SilverPalaceClient*' -ErrorAction SilentlyContinue
  Say ("after screen click: client procs=" + (@($game).Count))
}

# 截图留证
Start-Sleep -Seconds 2
try {
  $r = New-Object Win32C+RECT
  [void][Win32C]::GetClientRect($hwnd, [ref]$r)
  $pt = New-Object Win32C+POINT
  [void][Win32C]::ClientToScreen($hwnd, [ref]$pt)
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  if ($w -gt 100 -and $h -gt 100) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($pt.X, $pt.Y, 0, 0, $bmp.Size)
    $g.Dispose()
    $out = 'H:\花筱灵启动器-源码\scripts\silver\records\after-click.png'
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Say ("screenshot -> " + $out)
  }
} catch { Say ('shot fail: ' + $_.Exception.Message) }

Say 'done'
