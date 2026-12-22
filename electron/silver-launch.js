'use strict';

/**
 * 白银之城 · 启动前把 ACE 反作弊服务拉起来
 *
 * ── 为什么需要这一步（2026-12-13 实测，全部只读取证）────────────────────
 *
 * 现象：直接 spawn `SilverPalaceClient-Win64-Shipping.exe`，游戏 11 秒后自己退出。
 *
 * 取证：
 *   1. `SilverPalace/Saved/Logs/netsilver_*.log` 里只有
 *      `StartupModule` → 11 秒 `ShutdownAllWorkers: exit flag set`，中间没有任何
 *      登录 / 联网动作 —— 不是崩溃，是主动退出；
 *   2. `C:\Program Files\AntiCheatExpert\ace-boot-*.log` 只在上一次开机的时间段里
 *      存在（12-12 00:24 / 10:18）；直接启动那次**没有产生任何新 boot 日志**，
 *      说明 ACE 压根没被拉起；
 *   3. `ACE-BASE` 内核驱动的 `WIN32_EXIT_CODE = 1077`（从未启动过）。
 *
 * 结论：秒退不是「缺启动参数」。官方下发的 4 个参数
 * （`--enable-metrics --log-level=info` 常驻、`--reset-cache --first-run` 一次性）
 * 只是行为开关，缺了不会秒退；真正缺的是 ACE。
 *
 * ── 为什么普通权限就能拉起来 ──────────────────────────────────────────
 *
 * `sc sdshow "AntiCheatExpert Service"` 的 DACL 里有 `(A;;RPWPSDRC;;;WD)`：
 *   RP = SERVICE_START，WP = SERVICE_STOP，WD = Everyone。
 * 这是 ACE 自己留的口子 —— 游戏本体是 asInvoker（不提权），它不可能靠提权去起服务。
 * 实测：非管理员 `Start-Service` 直接成功，`SGuard64 / SGuardSvc64` 起来、
 * `ACE-BOOT / ACE-GAME` 驱动随之加载。
 *
 * ── 为什么不用管关闭 ──────────────────────────────────────────────────
 *
 * 实测（只起服务、不启游戏、每 15 秒采样）：服务 + 两个 SGuard 进程在空闲
 * 45~60 秒后**自行回收**，不需要我们调用任何 Stop。用户 2026-12-13 明确要求
 * 「不干预，让它自然回收」，所以这里**故意不写停止逻辑**。
 *
 * 内核驱动那一层本来就不随游戏退出：`ACE-BOOT` 是 Start=1(System)、
 * `spaceport` 是 Start=0(Boot)，开机就在跑；`ACE-GAME` 被拉起后留到重启。
 * 官方启动器同样是这个行为（它连 OpenSCManager 都不导入，全程不碰服务控制）。
 *
 * ── 时序要求（很关键）───────────────────────────────────────────────
 *
 * 服务空闲 45~60 秒就退，所以必须「起服务 → 确认 Running → 立刻 spawn」，
 * 中间不能夹用户交互或长耗时操作。
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

let powershellExeFn = () => 'powershell.exe';
try {
  /*
   * ps-path 导出的是**函数**（每次现取、内部带缓存），不是字符串。
   * 直接当字符串传给 execFile 会 TypeError: The "file" argument must be of type
   * string. Received function —— 踩过一次，写清楚。
   */
  powershellExeFn = require('./ps-path').powershellExe;
} catch {
  /* 拿不到就走系统 powershell */
}

/** 服务名（`sc qc` 里的 SERVICE_NAME，DisplayName 也是这个）。 */
const ACE_SERVICE = 'AntiCheatExpert Service';

/** 起来之后最多等多久确认 Running。实测启动很快（<2s），给足余量。 */
const ACE_READY_TIMEOUT_MS = 20000;

/*
 * 一次 PowerShell 干完「探测 / 启动 / 轮询」三件事，输出只留 ASCII 标记，
 * 避免中文系统的本地化状态串（Get-Service.Status 的枚举名本身是英文，
 * 但异常消息是本地化的）把我们解析带偏。
 */
const PROBE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$svc = Get-Service -Name '${ACE_SERVICE}'
if (-not $svc) { Write-Output 'MISSING'; exit 0 }
$started = $false
if ($svc.Status -ne 'Running') {
  try { Start-Service -Name '${ACE_SERVICE}' -ErrorAction Stop; $started = $true }
  catch { Write-Output 'STARTFAIL'; exit 0 }
}
$deadline = (Get-Date).AddMilliseconds(${ACE_READY_TIMEOUT_MS})
while ((Get-Service -Name '${ACE_SERVICE}').Status -ne 'Running' -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 200
}
$now = (Get-Service -Name '${ACE_SERVICE}').Status
if ($now -eq 'Running') { if ($started) { Write-Output 'RUNNING-NEW' } else { Write-Output 'RUNNING-ALREADY' } }
else { Write-Output ('NOTRUNNING:' + $now) }
`.trim();

function runPowershell(script, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      powershellExeFn(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 },
      (error, stdout) => {
        resolve({ error, stdout: String(stdout || '').trim() });
      }
    );
  });
}

/**
 * 读一次 ACE 服务状态（不启动）。给界面「启动环境自检」之类的只读场景用。
 * @returns {Promise<{installed:boolean, status:string, error:string}>}
 */
async function serviceStatus() {
  if (process.platform !== 'win32') return { installed: false, status: 'unsupported', error: '' };
  const { stdout } = await runPowershell(
    `$s = Get-Service -Name '${ACE_SERVICE}'; if ($s) { Write-Output $s.Status } else { Write-Output 'MISSING' }`,
    15000
  );
  if (!stdout || stdout === 'MISSING') return { installed: false, status: 'missing', error: '' };
  return { installed: true, status: stdout.split(/\r?\n/).pop(), error: '' };
}

/**
 * 确保 ACE 服务在跑；没跑就拉起来并等到 Running。
 *
 * 不抛错，一律用 { ok, ... } 表达，调用处可直接拿来决定要不要继续启动。
 *
 * @param {{ onLog?: Function }} [options]
 * @returns {Promise<{ok:boolean, installed:boolean, started:boolean, status:string, error:string}>}
 */
async function ensureAceReady(options = {}) {
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  if (process.platform !== 'win32') {
    return { ok: true, installed: false, started: false, status: 'unsupported', error: '' };
  }
  const { stdout, error } = await runPowershell(PROBE_SCRIPT, ACE_READY_TIMEOUT_MS + 15000);
  const line = (stdout.split(/\r?\n/).filter(Boolean).pop() || '').trim();

  if (line === 'MISSING') {
    onLog(`ace: 系统里没有 ${ACE_SERVICE}`);
    return {
      ok: false,
      installed: false,
      started: false,
      status: 'missing',
      error:
        '这台机器上没有装 ACE 反作弊服务（' +
        ACE_SERVICE +
        '）。请先运行一次官方启动器让它把反作弊装上，之后启动器就能自己拉起来了。',
    };
  }
  if (line === 'RUNNING-ALREADY') {
    onLog('ace: 服务已在运行，直接用');
    return { ok: true, installed: true, started: false, status: 'Running', error: '' };
  }
  if (line === 'RUNNING-NEW') {
    onLog('ace: 服务已拉起并确认 Running');
    return { ok: true, installed: true, started: true, status: 'Running', error: '' };
  }
  if (line === 'STARTFAIL') {
    onLog('ace: Start-Service 失败');
    return {
      ok: false,
      installed: true,
      started: false,
      status: 'stopped',
      error: '启动 ACE 反作弊服务失败。可以用管理员身份再试，或先用官方启动器启动一次游戏。',
    };
  }
  if (line.startsWith('NOTRUNNING:')) {
    const status = line.slice('NOTRUNNING:'.length);
    onLog(`ace: 等到超时仍未 Running（${status}）`);
    return {
      ok: false,
      installed: true,
      started: false,
      status,
      error: `ACE 反作弊服务没能进入运行状态（当前 ${status}），游戏会在几秒内自行退出。`,
    };
  }
  onLog(`ace: 状态未知 ${JSON.stringify(line)} ${error ? error.message : ''}`.trim());
  return {
    ok: false,
    installed: true,
    started: false,
    status: 'unknown',
    error: '读不到 ACE 反作弊服务的状态，游戏可能启动即退出。可以先用官方启动器开一次。',
  };
}

/**
 * 把「主程序路径」换成「引导器路径」。
 *
 * 为什么要换（2026-12-13 取证）：
 *
 *   游戏根下的 `SilverPalaceClient.exe` 不是游戏本体，而是 UE 的
 *   **BootstrapPackagedGame**（PE 里的自述字符串：
 *   `This program is used for packaged games and is not meant to be run directly.`）。
 *   它的职责是用 CreateProcessW 拉起真正的
 *   `SilverPalace\Binaries\Win64\SilverPalaceClient-Win64-Shipping.exe`，
 *   并把环境（GetEnvironmentStringsW）与命令行原样交接过去。
 *
 * 官方启动器里也是这么做的：`SilverPalaceLauncherCN.exe` 存的是
 * UTF-16 的 `SilverPalaceClient.exe`（快捷方式也指向它），而
 * `-Win64-Shipping.exe` 只出现在 GameRepaireDialog 的进程检测里。
 *
 * 我们之前直接 spawn Shipping.exe，跳过了引导器的初始化（工作目录、环境交接），
 * 结果就是 ACE 起来后仍会在几十秒内退出。
 *
 * 路径关系：
 *   <游戏根>\SilverPalaceClient.exe
 *   <游戏根>\SilverPalace\Binaries\Win64\SilverPalaceClient-Win64-Shipping.exe
 * 所以从 Shipping.exe 退三层就是游戏根。
 *
 * @param {string} target 现在记录的可执行文件路径（通常是 Shipping.exe）
 * @returns {{ok:boolean, target:string, reason:string}}
 */
function resolveBootstrapper(target) {
  const raw = String(target || '').trim();
  if (!raw) return { ok: false, target: raw, reason: '启动路径为空' };

  const base = path.basename(raw).toLowerCase();
  /* 已经是引导器（或别的非 Shipping 目标）：不动 */
  if (base === 'silverpalaceclient.exe') {
    return { ok: false, target: raw, reason: '启动目标已经是引导器' };
  }
  if (!/-win64-shipping\.exe$/i.test(base)) {
    return { ok: false, target: raw, reason: '不是 Shipping 主程序，保持原目标' };
  }

  /* <根>\SilverPalace\Binaries\Win64\xxx-Shipping.exe → 上三层 = <根> */
  const win64 = path.dirname(raw);
  const binaries = path.dirname(win64);
  const projectDir = path.dirname(binaries);
  const gameRoot = path.dirname(projectDir);

  const candidates = [
    path.join(gameRoot, 'SilverPalaceClient.exe'),
    /* 兜底：万一布局不是标准 UE 三层，就在根目录按名字找 */
    ...safeReaddir(gameRoot).filter((n) => n.toLowerCase() === 'silverpalaceclient.exe').map((n) => path.join(gameRoot, n)),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return { ok: true, target: candidate, reason: '改用 UE 引导器' };
      }
    } catch {
      /* 继续找下一个 */
    }
  }
  return { ok: false, target: raw, reason: `没找到引导器（应在 ${gameRoot}）` };
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * 以管理员（High 完整性）启动一个进程。
 *
 * ⚠️ **当前流程不调用**（2026-12-13 实测后撤掉）：
 *   提权后游戏仍在 22~25 秒退出，收益为零，却让每次启动多弹一次 UAC。
 *   保留实现仅供以后排查/备查；真正生效的启动链只有「ACE + 引导器」。
 *
 * 为什么当时做：官方启动器 manifest 是 requireAdministrator，整条链是 High：
 *     SilverPalaceLauncherCN.exe   High  ELEVATED
 *     SilverPalaceMonitorCN.exe    High  ELEVATED
 *   而花筱灵启动器是 asInvoker（Medium）。但实测证明完整性级别不是秒退的
 *   决定性因素，所以不再提权。
 *   · `Start-Process -Verb RunAs` 在 UAC 下拿不到可靠 PID（-PassThru 给的是
 *     提权代理），所以启动后按可执行文件名 + 启动时间反查真实 PID；
 *   · 用户点「否」时 PowerShell 会抛错，要把它转成明确提示。
 *
 * @param {string} target 可执行文件
 * @param {string[]} args 参数
 * @param {string} workDir 工作目录
 * @param {{nameHint?:string, timeoutMs?:number}} [options]
 * @returns {Promise<{ok:boolean, pid:number|null, cancelled?:boolean, error:string}>}
 */
async function startElevatedProcess(target, args, workDir, options = {}) {
  const nameHint = String(options.nameHint || path.basename(target || '')).toLowerCase();
  /* 记录启动前的同名进程，稍后排除，避免误认旧的 */
  const before = listPidsByName(nameHint);

  /*
   * 额外环境变量，例如白银之城要的 `HESDK_LAUNCHER_DIR`。
   * 在启动前写进 PowerShell 进程的 $env:，Start-Process 启动的子进程会继承；
   * 因为 runas 提权时 Windows 会过滤一部分环境，所以值要尽量简单（纯路径）。
   */
  const envPairs = options.env && typeof options.env === 'object' ? Object.entries(options.env) : [];
  const envScript = envPairs
    .filter(([, v]) => typeof v === 'string' && v)
    .map(([k, v]) => `$env:${k}=${psQuote(v)}`);

  const argList = args.length ? ` -ArgumentList @(${args.map(psQuote).join(',')})` : '';
  const workDirArg = workDir ? ` -WorkingDirectory ${psQuote(workDir)}` : '';
  const script = [
    "$ErrorActionPreference='Stop'",
    ...envScript,
    `Start-Process -FilePath ${psQuote(target)}${argList}${workDirArg} -Verb RunAs`,
    "[Console]::Out.Write('LAUNCHED')",
  ].join('; ');

  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const psResult = await new Promise((resolve) => {
    execFile(
      powershellExeFn(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 60000 },
      (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })
    );
  });

  if (psResult.error) {
    const raw = `${psResult.stderr} ${psResult.error.message}`.trim();
    /* 用户点了“否” */
    if (/canceled|cancelled|1223|操作已被用户取消|已取消/i.test(raw)) {
      return { ok: false, pid: null, cancelled: true, error: '已取消管理员授权，游戏没有启动' };
    }
    return { ok: false, pid: null, error: `提权启动失败：${raw.slice(0, 200)}` };
  }
  if (!/LAUNCHED/.test(psResult.stdout)) {
    return { ok: false, pid: null, error: `提权启动未见响应：${psResult.stdout.slice(0, 160)}` };
  }

  /* 轮询找新出现的进程（UAC 点确认有延迟） */
  const deadline = Date.now() + (options.timeoutMs || 20000);
  let pid = null;
  while (Date.now() < deadline) {
    const now = listPidsByName(nameHint);
    const fresh = now.find((p) => !before.includes(p));
    if (fresh) {
      pid = fresh;
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!pid) {
    return { ok: false, pid: null, error: '提权启动后 20 秒内没看到游戏进程，可能被 UAC 拦截了' };
  }
  return { ok: true, pid, error: '' };
}

/** 按进程名取 PID 列表（只读，不依赖 WMI 的命令行，避开 ACE 防护）。 */
function listPidsByName(name) {
  if (process.platform !== 'win32') return [];
  try {
    const out = require('node:child_process').execFileSync('tasklist', ['/FO', 'CSV', '/NH'], {
      encoding: 'latin1',
      windowsHide: true,
      timeout: 8000,
    });
    const pids = [];
    for (const line of String(out).split(/\r?\n/)) {
      const cols = line.split('","').map((c) => c.replace(/^"|"$/g, ''));
      if (cols.length < 2) continue;
      if (cols[0].toLowerCase() !== name) continue;
      const pid = Number(cols[1]);
      if (Number.isFinite(pid) && pid > 0) pids.push(pid);
    }
    return pids;
  } catch {
    return [];
  }
}

/** PowerShell 字符串字面量转义（单引号翻倍）。 */
function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 找官方启动器所在目录（含 SilverPalaceLauncherCN.exe 的那一层）。
 *
 * 官方启动器是 Qt 程序，会先把自己解包到 `<InstallLocation>\<版本>\`，
 * 所以目录里有一层版本号。从注册表拿 InstallLocation 再往下找一层。
 *
 * @returns {string} 目录路径；找不到返回空串
 */
function findLauncherDir() {
  if (process.platform !== 'win32') return '';
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$ProgressPreference='SilentlyContinue'",
    "$root = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' " +
      "| Where-Object { $_.DisplayName -like '*白银之城*' -or $_.DisplayName -like '*Silver Palace*' } " +
      "| Select-Object -First 1).InstallLocation",
    "if (-not $root) { $root = 'H:\\SilverPalaceLauncherCN' }",
    "if (Test-Path (Join-Path $root 'SilverPalaceLauncherCN.exe')) { [Console]::Out.Write($root); exit }",
    "$hit = Get-ChildItem -Path $root -Recurse -Depth 2 -Filter 'SilverPalaceLauncherCN.exe' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "if ($hit) { [Console]::Out.Write($hit.DirectoryName) } else { [Console]::Out.Write('') }",
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  try {
    const out = require('node:child_process').execFileSync(
      powershellExeFn(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-OutputFormat', 'Text', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 }
    );
    return String(out || '').trim();
  } catch {
    return '';
  }
}

/** 官方启动器进程名。 */
const LAUNCHER_PROCESS = 'SilverPalaceLauncherCN.exe';

module.exports = {
  ACE_SERVICE,
  ACE_READY_TIMEOUT_MS,
  LAUNCHER_PROCESS,
  ensureAceReady,
  serviceStatus,
  resolveBootstrapper,
  startElevatedProcess,
  findLauncherDir,
};