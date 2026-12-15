'use strict';

/**
 * 白银之城 · 官方启动器托管启动（2026-12-14）
 *
 * 设计边界：
 *   · 不修改官方启动器文件、不注入、不开调试端口、不伪造父进程；
 *   · 由官方启动器自己创建共享内存 / 加密 payload 并拉起游戏；
 *   · 只替用户点「开始游戏」；一旦发现更新 / 下载 / 校验界面就停手，
 *     绝不触发更新，避免把几十 GB 运行时或渠道目录写坏；
 *   · 成功后**不关闭官方启动器**：用户实测关闭它游戏仍可继续，
 *     但保留它可以避免 IPC / 会话相关的未知边界，也方便用户处理更新。
 *
 * 为什么用提权 PowerShell + UIA/PostMessage：
 *   官方主程序 manifest 是 requireAdministrator。普通权限进程受 UIPI 限制，
 *   对高完整性窗口的 UIA Invoke / 鼠标消息可能无效；提权后的辅助脚本和它
 *   处于同一完整性级别，才能稳定操作。脚本只做查找窗口、读按钮文字、
 *   PostMessage 点击和等待进程，不读写游戏内存。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { powershellExe } = require('./ps-path');

const GAME_BOOT = 'SilverPalaceClient.exe';
const GAME_SHIPPING = 'SilverPalaceClient-Win64-Shipping.exe';

const CHANNELS = {
  official: {
    label: '官服',
    folder: 'SilverPalaceLauncherCN',
    exe: 'SilverPalaceLauncherCN.exe',
  },
  bilibili: {
    label: 'B服',
    folder: 'SilverPalaceLauncherBilibili',
    exe: 'SilverPalaceLauncherCN.exe',
  },
  global: {
    label: '国际服',
    folder: 'SilverPalaceLauncherGlobal',
    exe: 'SilverPalaceLauncherGlobal.exe',
  },
};

function channelConfig(channel) {
  const key = String(channel || 'official').toLowerCase();
  return CHANNELS[key] || CHANNELS.official;
}

function listPidsByName(name) {
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], {
      encoding: 'latin1',
      windowsHide: true,
      timeout: 8000,
    });
    const pids = [];
    for (const line of String(out).split(/\r?\n/)) {
      const cols = line.split('","').map((c) => c.replace(/^"|"$/g, ''));
      if (cols.length >= 2 && cols[0].toLowerCase() === name.toLowerCase()) {
        const pid = Number(cols[1]);
        if (Number.isFinite(pid) && pid > 0) pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function gamePids() {
  return {
    boot: listPidsByName(GAME_BOOT),
    shipping: listPidsByName(GAME_SHIPPING),
  };
}

function drives() {
  const result = [];
  for (let code = 65; code <= 90; code += 1) {
    const root = String.fromCharCode(code) + ':\\';
    try {
      if (fs.existsSync(root)) result.push(root);
    } catch {
      /* ignore */
    }
  }
  return result;
}

/** 从卸载注册表的 InstallLocation / DisplayIcon 里找自定义安装位置。 */
function registryLauncherHints() {
  const roots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const hints = [];
  for (const root of roots) {
    try {
      const out = execFileSync('reg.exe', ['query', root, '/s'], {
        encoding: 'latin1',
        windowsHide: true,
        timeout: 12000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const matches = String(out).match(/[A-Za-z]:\\[^\r\n]*?SilverPalaceLauncher[^\r\n]*/gi) || [];
      for (const match of matches) {
        const clean = match.replace(/^"|"$/g, '').trim();
        if (clean) hints.push(clean);
      }
    } catch {
      /* 某个根查不到就跳过 */
    }
  }
  return hints;
}

function versionScore(name) {
  const m = String(name).match(/^(\d+(?:\.\d+)+)$/);
  if (!m) return null;
  return m[1].split('.').map((n) => Number(n) || 0);
}

function compareVersion(a, b) {
  const aa = versionScore(a);
  const bb = versionScore(b);
  if (!aa && !bb) return 0;
  if (!aa) return -1;
  if (!bb) return 1;
  const len = Math.max(aa.length, bb.length);
  for (let i = 0; i < len; i += 1) {
    const d = (aa[i] || 0) - (bb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * 在启动器根目录下找最高版本的主程序。
 * 官方布局：<root>\<1.2.8.xxxx>\SilverPalaceLauncher*.exe。
 */
function findLatestExe(root, exeName) {
  const candidates = [];
  const direct = path.join(root, exeName);
  try {
    if (fs.statSync(direct).isFile()) candidates.push({ exe: direct, version: '' });
  } catch {
    /* ignore */
  }

  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const exe = path.join(root, entry.name, exeName);
    try {
      if (fs.statSync(exe).isFile()) candidates.push({ exe, version: entry.name });
    } catch {
      /* ignore */
    }
  }
  candidates.sort((a, b) => compareVersion(a.version, b.version));
  return candidates.length ? candidates[candidates.length - 1].exe : '';
}

function looksLikeChannel(fullPath, channel) {
  const p = String(fullPath).toLowerCase();
  const cfg = channelConfig(channel);
  const expectedFolder = String(cfg.folder || '').toLowerCase();
  const hasBili = p.includes('bilibili') || p.includes('bili');
  const hasGlobal = p.includes('global') || p.includes('oversea');
  if (channel === 'bilibili') {
    // 官服和 B服主程序都叫 SilverPalaceLauncherCN.exe，不能只凭文件名兜底。
    return hasBili || (expectedFolder && p.includes(expectedFolder));
  }
  if (channel === 'global') {
    return hasGlobal || (expectedFolder && p.includes(expectedFolder));
  }
  return !hasBili && !hasGlobal;
}

/**
 * 定位某渠道官方启动器主程序。
 * @param {string} channel official / bilibili / global
 * @param {string} [customExe] 用户手填的主程序路径（必须是对应 exe 名）
 */
function findLauncherUncached(channel, customExe) {
  const cfg = channelConfig(channel);
  if (customExe) {
    const resolved = path.resolve(String(customExe).trim());
    try {
      if (path.basename(resolved).toLowerCase() === cfg.exe.toLowerCase() && fs.statSync(resolved).isFile()) {
        return { ok: true, exe: resolved, root: path.dirname(resolved), manual: true };
      }
    } catch {
      /* 手填无效，继续自动发现 */
    }
  }

  const roots = [];
  const addRoot = (value) => {
    if (!value) return;
    let text = String(value).replace(/^"|"$/g, '').trim();
    if (!/^[A-Za-z]:\\/.test(text)) return;
    // 注册表可能直接给到 exe；统一提升到“包含版本目录的根”候选
    if (/\.exe$/i.test(text)) text = path.dirname(text);
    roots.push(text);
  };

  for (const drive of drives()) {
    addRoot(path.join(drive, cfg.folder));
    addRoot(path.join(drive, 'Program Files', cfg.folder));
    addRoot(path.join(drive, 'Program Files (x86)', cfg.folder));
    addRoot(path.join(drive, 'Games', cfg.folder));
  }
  for (const hint of registryLauncherHints()) {
    addRoot(hint);
    // DisplayIcon 常见为 <root>\<version>\launcher.exe，再向上一级加入根
    addRoot(path.dirname(path.dirname(hint)));
  }

  const seen = new Set();
  const found = [];
  for (const root of roots) {
    const norm = path.resolve(root).toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const exe = findLatestExe(root, cfg.exe);
    if (exe) found.push({ exe, root, channelMatch: looksLikeChannel(exe, channel) });
  }
  /*
   * B服 / 国际服绝不能“找不到匹配就拿第一个其它渠道顶上”。
   * 两个 CN 启动器文件名相同，拿官服启动 B服会直接串渠道；
   * 宁可返回 LAUNCHER_NOT_FOUND，让主按钮变成「定位官方启动器」。
   * 官服允许接受未知目录里的 CN.exe（有些自定义安装目录不带 CN 字样），
   * 但仍优先选择路径明确不含 bili/global 的候选。
   */
  const preferred = found.find((item) => item.channelMatch)
    || (channel === 'official' ? found[0] : null);
  if (preferred) return { ok: true, ...preferred };
  return {
    ok: false,
    code: 'LAUNCHER_NOT_FOUND',
    error:
      `没有找到${cfg.label}的官方启动器（${cfg.exe}）。` +
      '请先安装并至少打开一次对应渠道的官方启动器，或在设置里手动指定它的位置。' +
      (channel === 'official' ? '' : '不能用其它渠道的启动器代替。'),
  };
}

const launcherCache = new Map();
const LAUNCHER_CACHE_MS = 15000;

/** 界面状态轮询会频繁调用；15 秒缓存，避免每次都查注册表和扫盘。 */
function findLauncher(channel, customExe) {
  const key = String(channel || 'official').toLowerCase() + '|' + String(customExe || '');
  const hit = launcherCache.get(key);
  if (hit && Date.now() - hit.at < LAUNCHER_CACHE_MS) return hit.value;
  const value = findLauncherUncached(channel, customExe);
  launcherCache.set(key, { at: Date.now(), value });
  return value;
}

function clearLauncherCache() {
  launcherCache.clear();
}

function findElevateExe() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    'H:\\花筱灵启动器\\resources\\elevate.exe',
  ].filter(Boolean);
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  }) || '';
}

function scriptDir() {
  if (process.env.HXL_SILVER_HOST_SCRIPT_DIR) {
    fs.mkdirSync(process.env.HXL_SILVER_HOST_SCRIPT_DIR, { recursive: true });
    return process.env.HXL_SILVER_HOST_SCRIPT_DIR;
  }
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      const dir = path.join(app.getPath('userData'), 'run');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }
  } catch {
    /* pure node */
  }
  const fallback = path.join(os.tmpdir(), 'hxl-silver-host');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

/**
 * 辅助 PowerShell：在高完整性上下文里启动/复用官方启动器并点击「开始游戏」。
 * 状态逐行写入 status 文件，Node 侧只关心 GAME / UPDATE_REQUIRED / TIMEOUT。
 */
const HELPER_BODY = String.raw`
param(
  [Parameter(Mandatory=$true)][string]$Exe,
  [Parameter(Mandatory=$true)][string]$Status,
  [int]$TimeoutSec = 180
)
$ErrorActionPreference = 'SilentlyContinue'
function Say($s) {
  $line = (Get-Date -Format 'HH:mm:ss') + ' ' + [string]$s
  Add-Content -Path $Status -Value $line -Encoding UTF8
}
Set-Content -Path $Status -Value ((Get-Date -Format 'HH:mm:ss') + ' START') -Encoding UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class HxlSilverWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr FindLargest(uint targetPid) {
    IntPtr best = IntPtr.Zero; int bestArea = 0;
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != targetPid || !IsWindowVisible(h)) return true;
      RECT r; GetClientRect(h, out r);
      int area = (r.Right - r.Left) * (r.Bottom - r.Top);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static void ClickStart(IntPtr h) {
    RECT r; GetClientRect(h, out r);
    int w = r.Right - r.Left; int ht = r.Bottom - r.Top;
    int x = (int)(w * 0.866); int y = (int)(ht * 0.803);
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    PostMessageW(h, 0x0201, (IntPtr)1, lp);
    System.Threading.Thread.Sleep(120);
    PostMessageW(h, 0x0202, IntPtr.Zero, lp);
  }
}
'@

$exeName = [System.IO.Path]::GetFileNameWithoutExtension($Exe)
$expectedExe = [System.IO.Path]::GetFullPath($Exe)
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$started = $false
$launchPid = 0
$clickCount = 0
$lastClick = [DateTime]::MinValue
$clickedOnce = $false

# 官服 / B服主程序同名（SilverPalaceLauncherCN.exe）。只按进程名找窗口会
# 点到另一个渠道已经开着的启动器；必须核对完整 Exe 路径，或本次启动的 PID。
function Get-TargetLauncherProcesses {
  $all = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue)
  $matched = @()
  foreach ($p in $all) {
    if ($launchPid -gt 0 -and $p.Id -eq $launchPid) { $matched += $p; continue }
    try {
      if ($p.Path -and [string]::Equals([System.IO.Path]::GetFullPath($p.Path), $expectedExe, [System.StringComparison]::OrdinalIgnoreCase)) {
        $matched += $p
      }
    } catch { }
  }
  return $matched
}

while ((Get-Date) -lt $deadline) {
  $boot = @(Get-Process -Name 'SilverPalaceClient' -ErrorAction SilentlyContinue)
  $ship = @(Get-Process -Name 'SilverPalaceClient-Win64-Shipping' -ErrorAction SilentlyContinue)
  if ($ship.Count -gt 0) {
    Say ('GAME shipping pid=' + ($ship[0].Id))
    exit 0
  }
  if ($boot.Count -gt 0) {
    Say ('GAME boot pid=' + ($boot[0].Id))
    Start-Sleep -Seconds 2
    $ship2 = @(Get-Process -Name 'SilverPalaceClient-Win64-Shipping' -ErrorAction SilentlyContinue)
    if ($ship2.Count -gt 0) { Say ('GAME shipping pid=' + ($ship2[0].Id)); exit 0 }
  }

  $procs = @(Get-TargetLauncherProcesses)
  if ($procs.Count -eq 0 -and -not $started) {
    Say ('LAUNCH ' + $Exe)
    try {
      $launch = Start-Process -FilePath $Exe -WorkingDirectory ([System.IO.Path]::GetDirectoryName($Exe)) -PassThru -ErrorAction Stop
      $script:launchPid = [int]$launch.Id
      $started = $true
    } catch {
      Say ('LAUNCH_FAIL ' + $_.Exception.Message)
      exit 2
    }
    Start-Sleep -Seconds 6
    continue
  }

  # 找任一有可见窗口的启动器进程（同渠道通常只有一个）
  $hwnd = [IntPtr]::Zero
  $procId = 0
  foreach ($p in $procs) {
    $h = [HxlSilverWin]::FindLargest([uint32]$p.Id)
    if ($h -ne [IntPtr]::Zero) { $hwnd = $h; $procId = $p.Id; break }
  }
  if ($hwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 800; continue }

  # 读 UIA 文本：更新/下载界面绝不点
  $blocked = ''
  $hasStart = $false
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $allCond = [System.Windows.Automation.Condition]::TrueCondition
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $allCond)
    $limit = [Math]::Min($all.Count, 400)
    for ($i = 0; $i -lt $limit; $i++) {
      $name = [string]$all.Item($i).Current.Name
      if (-not $name) { continue }
      if ($name -eq '开始游戏') { $hasStart = $true }
      if ($name -match '需更新后方可使用|启动器最新版本|立即更新|正在下载|正在下載|正在更新|正在校验|正在校驗|下载中|更新中|校验中|校驗中|磁盘空间不足|磁碟空間不足|空间不足|空間不足') {
        $blocked = $name
        break
      }
    }
  } catch { }

  if ($blocked) {
    Say ('BLOCKED ' + $blocked)
    Say 'UPDATE_REQUIRED'
    exit 3
  }

  $canRetry = (-not $clickedOnce) -or (((Get-Date) - $lastClick).TotalSeconds -ge 20 -and $clickCount -lt 3)
  if ($hasStart -and $canRetry) {
    $clickCount++
    $clickedOnce = $true
    $lastClick = Get-Date
    Say ('CLICK start #' + $clickCount + ' pid=' + $procId)
    [HxlSilverWin]::ClickStart($hwnd)
  } elseif ($clickedOnce -and ((Get-Date) - $lastClick).TotalSeconds -ge 20 -and $clickCount -ge 3) {
    Say 'MANUAL_REQUIRED clicked but game did not start'
    exit 4
  }
  Start-Sleep -Milliseconds 1200
}
Say 'TIMEOUT waiting for game'
exit 5
`.trim();

function readStatus(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 启动官方托管。
 * @param {object} options
 * @param {string} options.channel official/bilibili/global
 * @param {string} [options.customExe]
 * @param {boolean|null} [options.elevated] 花筱灵自身是否已提权
 * @param {(line:string)=>void} [options.onLog]
 * @param {(message:string)=>void} [options.onProgress]
 * @returns {Promise<{ok:boolean, pid?:number, processName?:string, manual?:boolean, error?:string}>}
 */
async function launch(options = {}) {
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const found = findLauncher(options.channel, options.customExe);
  if (!found.ok) return { ok: false, code: 'LAUNCHER_NOT_FOUND', error: found.error };
  onLog(`[silver-host] launcher=${found.exe}`);

  const before = gamePids();
  if (before.shipping.length || before.boot.length) {
    const pid = before.shipping[0] || before.boot[0];
    return { ok: true, pid, processName: before.shipping.length ? GAME_SHIPPING : GAME_BOOT, alreadyRunning: true };
  }

  const dir = scriptDir();
  const stamp = Date.now();
  const script = path.join(dir, `SilverPalace-Host-${stamp}.ps1`);
  const status = path.join(dir, `SilverPalace-Host-${stamp}.log`);
  fs.writeFileSync(script, '\uFEFF' + HELPER_BODY, 'utf8');

  const timeoutSec = 180;
  /*
   * elevate.exe（Johannes Passing Elevate）对命令行长度有上限，直接把
   * -File helper.ps1 -Exe <长中文路径> -Status <长路径> ... 传给它会报
   * "Command Line too long"（2026-12-14 实测）。所以再包一层 runner：
   * 所有参数写进 runner.ps1，提权命令行只剩 -File runner.ps1。
   */
  const runner = path.join(dir, `SilverPalace-Run-${stamp}.ps1`);
  const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const runnerBody = [
    '$ErrorActionPreference = \'SilentlyContinue\'',
    `& ${psQuote(powershellExe())} -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ${psQuote(script)} -Exe ${psQuote(found.exe)} -Status ${psQuote(status)} -TimeoutSec ${timeoutSec}`,
    'exit $LASTEXITCODE',
    '',
  ].join('\r\n');
  fs.writeFileSync(runner, '\uFEFF' + runnerBody, 'utf8');

  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden', '-File', runner,
  ];

  const elevated = options.elevated === true;
  let child;
  if (elevated) {
    child = spawn(powershellExe(), args, { detached: true, stdio: 'ignore', windowsHide: true });
  } else {
    const elevateExe = findElevateExe();
    if (!elevateExe) {
      return {
        ok: false,
        error: '找不到提权工具 elevate.exe，无法自动操作官方启动器。请手动打开官方启动器并点击「开始游戏」。',
      };
    }
    child = spawn(elevateExe, [powershellExe(), ...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
  }
  child.on('error', (error) => onLog(`[silver-host] helper spawn error: ${error.message}`));
  let helperExitCode = null;
  child.on('exit', (code) => {
    helperExitCode = code;
    onLog(`[silver-host] elevation helper exit code=${code}`);
  });
  child.unref();

  onProgress('正在打开白银之城官方启动器…');
  const startedAt = Date.now();
  const waitMs = (timeoutSec + 45) * 1000;
  let lastStatus = '';
  let lastReport = 0;

  try {
    while (Date.now() - startedAt < waitMs) {
      await delay(1000);

      const pids = gamePids();
      const freshShipping = pids.shipping.find((pid) => !before.shipping.includes(pid));
      const freshBoot = pids.boot.find((pid) => !before.boot.includes(pid));
      if (freshShipping || freshBoot) {
        const pid = freshShipping || freshBoot;
        const processName = freshShipping ? GAME_SHIPPING : GAME_BOOT;
        onLog(`[silver-host] game started pid=${pid} exe=${processName}`);
        return { ok: true, pid, processName };
      }

      const text = readStatus(status);
      if (text && text !== lastStatus) {
        const newLines = text.slice(lastStatus.length).split(/\r?\n/).filter(Boolean);
        for (const line of newLines) onLog(`[silver-host] ${line}`);
        lastStatus = text;
      }

      if (/UPDATE_REQUIRED/.test(text)) {
        return {
          ok: false,
          error: '官方启动器要求先更新（或正在下载/校验）。请在官方启动器里完成更新后再从花筱灵启动；我没有替你点更新。',
        };
      }
      if (/LAUNCH_FAIL/.test(text)) {
        return { ok: false, error: '官方启动器启动失败，请手动打开它一次后重试。' };
      }

      const elapsed = Date.now() - startedAt;
      if (elapsed - lastReport > 20000) {
        lastReport = elapsed;
        onProgress(`正在等待官方启动器拉起游戏…（${Math.round(elapsed / 1000)} 秒）`);
      }
      // UAC 被取消 / 提权包装没有跑起来：早点给可操作提示
      if (elapsed > 30000 && !text) {
        const launcherPids = listPidsByName(path.basename(found.exe));
        if (!launcherPids.length) {
          return {
            ok: false,
            manual: true,
            error:
              helperExitCode != null && helperExitCode !== 0
                ? `管理员授权没有完成（提权工具退出码 ${helperExitCode}，通常是 UAC 被取消）。请重新点启动并在 UAC 里选「是」，或手动打开官方启动器。`
                : '官方启动器没有被拉起（可能取消了 UAC，或被安全软件拦截）。请手动打开官方启动器并点击「开始游戏」。',
          };
        }
      }
    }

    const text = readStatus(status);
    if (/MANUAL_REQUIRED|TIMEOUT/.test(text)) {
      return {
        ok: false,
        manual: true,
        error: '官方启动器已打开，但没能自动触发「开始游戏」。请在官方窗口里手动点一次「开始游戏」。',
      };
    }
    return {
      ok: false,
      manual: true,
      error: '等待游戏启动超时。请在官方启动器里手动点「开始游戏」，或查看启动日志。',
    };
  } finally {
    // 脚本自身最多再活一小段时间；状态文件保留用于排查，脚本延迟删除
    setTimeout(() => {
      try { fs.rmSync(script, { force: true }); } catch { /* ignore */ }
    }, 10 * 60 * 1000).unref?.();
  }
}

module.exports = {
  CHANNELS,
  GAME_BOOT,
  GAME_SHIPPING,
  findLauncher,
  clearLauncherCache,
  findLatestExe,
  launch,
  listPidsByName,
};
