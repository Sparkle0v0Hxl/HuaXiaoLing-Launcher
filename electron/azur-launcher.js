'use strict';

/**
 * 蓝色星原：官方启动器托管启动。
 *
 * ── 为什么必须走官方启动器 ──────────────────────────────────────────
 *
 * 实测（2026-11-26）：
 *   · 直接 spawn AzurPromilia.exe（即使带 manjuu_user_info 等环境变量）
 *     → 触发 ACE「安全组件发生异常」
 *   · 读运行中的游戏进程：父进程就是 launcher.exe，且 ACE 拒绝外部 OpenProcess
 *     （OPEN_FAILED:5）
 *
 * 结论：**蓝原和终末地一样，校验的是父进程必须是官方启动器。**
 * 伪造父进程有封号风险（用户明确否决过这条路），所以只能让官方启动器自己拉游戏。
 *
 * ── 这套怎么做 ──────────────────────────────────────────────────────
 *
 * 蓝原启动器是 Electron 应用，页面里直接挂着 window.ipcRenderer（实测确认），
 * 而它主进程监听 `r2m.gameEntry` 通道：
 *
 *   this.on("r2m.gameEntry", (e, t) => { ee.gameEntry(t) })   // ee.gameEntry 就是点「开始游戏」
 *
 * 所以我们：
 *   ① 用 elevate.exe 提权启动 launcher.exe（它的 PE 清单是 highestAvailable，
 *      非管理员 spawn 会 EACCES）
 *   ② 传 --remote-debugging-port=xxxx 打开 CDP（实测 T+5s 可用）
 *   ③ CDP 连页面，调 window.ipcRenderer.send('r2m.gameEntry', ...)
 *   ④ 启动器自己走完整启动链：校验 → 请求 launchEntry/launchParams → spawn 游戏
 *   ⑤ 我们检测到 AzurPromilia.exe 起来 → 关掉启动器
 *
 * **游戏进程的父进程始终是 launcher.exe，ACE 检测不到任何异常。**
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { powershellExe } = require('./ps-path');

const LAUNCHER_EXE = 'launcher.exe';
const GAME_PROCESS = 'AzurPromilia.exe';
const LAUNCHER_PROCESS = 'launcher';

/** 默认启动器安装位置（注册表 InstallLocation 的常见值）。 */
const LAUNCHER_ROOTS = [
  'H:\\AzurPromilia',
  'H:\\AzurPromilia bilibili',
  'H:\\AzurPromilia global',
  'C:\\Program Files\\AzurPromilia',
  'C:\\Program Files (x86)\\AzurPromilia',
  'C:\\Program Files\\AzurPromilia global',
  'D:\\AzurPromilia',
  'D:\\AzurPromilia global',
  'E:\\AzurPromilia',
  'E:\\AzurPromilia global',
];
/** 获取所有逻辑盘符（动态，不硬编码，避免漏 Y/Z 等盘）。 */
function listLogicalDrives() {
  try {
    const out = execFileSync(powershellExe(), [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object -ExpandProperty DeviceID",
    ], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map(s => s.trim()).filter(s => /^[A-Za-z]:$/.test(s));
  } catch {
    return [];
  }
}

/**
 * 从官方卸载注册表反推启动器安装位置。
 *
 * 为什么需要这一路：官方启动器安装时会写
 *   HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\AzurPromilia_35_C000
 *     DisplayIcon = <安装根>\<版本>\launcher.exe
 *     InstallLocation = <安装根>
 * 而盘符扫描只认 ['', 'Games', 'Program Files', 'Program Files (x86)'] ×
 * ['AzurPromilia', 'AzurPromilia bilibili', 'AzurPromilia global'] 这两层组合，
 * 用户装在「F:\我的游戏\AzurPromilia global」这种位置就扫不到（实测确认）。
 * 注册表里记的是用户真实装过的地方，比猜目录名可靠。
 *
 * 注意：国际服是绿色版，**不写卸载表**，所以这一路只能覆盖国服/B服；
 * 国际服仍要靠手填、标准目录名扫描、或 HKCU\SOFTWARE\Azurpromilia_TC\43_C500 的 Path。
 */
/** 清理注册表 DisplayIcon / UninstallString 里的引号和 ,0 后缀。 */
function cleanRegPath(value) {
  let clean = String(value || '').trim();
  if (!clean) return '';
  if (clean.startsWith('"')) {
    const end = clean.indexOf('"', 1);
    if (end > 1) clean = clean.slice(1, end);
  }
  clean = clean.replace(/^"|"$/g, '').replace(/,\s*-?\d+$/, '').trim();
  const exeIdx = clean.toLowerCase().indexOf('.exe');
  if (exeIdx > 0) clean = clean.slice(0, exeIdx + 4);
  return clean;
}

/** 解析 Windows 快捷方式（.lnk）的目标路径。 */
function resolveShortcutTarget(lnkPath) {
  const full = String(lnkPath || '').trim();
  if (!full || !/\.lnk$/i.test(full)) return '';
  try {
    const { shell } = require('electron');
    if (shell && typeof shell.readShortcutLink === 'function') {
      const info = shell.readShortcutLink(full);
      if (info && info.target) return String(info.target).trim();
    }
  } catch { /* pure node fallback */ }
  try {
    const escaped = full.replace(/'/g, "''");
    const out = execFileSync(powershellExe(), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=(New-Object -ComObject WScript.Shell).CreateShortcut('${escaped}'); if($s -and $s.TargetPath){Write-Output $s.TargetPath}`,
    ], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return String(out || '').trim();
  } catch {
    return '';
  }
}

/** 智能解析用户手动选中的蓝原启动器路径（支持 .lnk 快捷方式、目录、旧版本子目录自动升级到最新版）。 */
function resolveCustomLauncherExe(rawInput) {
  let raw = String(rawInput || '').replace(/^"|"$/g, '').trim();
  if (!raw) return '';
  if (/\.lnk$/i.test(raw)) {
    raw = resolveShortcutTarget(raw);
    if (!raw) return '';
  }
  if (!/^[A-Za-z]:[\\/]/.test(raw)) return '';
  const resolved = path.resolve(raw);
  let stat = null;
  try { stat = fs.statSync(resolved); } catch { /* 旧版本目录可能已被官方更新删掉 */ }

  const roots = [];
  const pushRoot = (dir) => {
    if (!dir) return;
    const norm = path.resolve(dir);
    if (/^[A-Za-z]:\\?$/.test(norm)) return;
    if (!roots.some((x) => x.toLowerCase() === norm.toLowerCase())) roots.push(norm);
  };
  if (stat && stat.isDirectory()) {
    pushRoot(resolved);
    pushRoot(path.dirname(resolved));
  } else {
    const dir = path.dirname(resolved);
    if (/^\d+(?:\.\d+)+$/.test(path.basename(dir))) pushRoot(path.dirname(dir));
    pushRoot(dir);
    pushRoot(path.dirname(dir));
  }

  for (const root of roots) {
    // 优先最新版本子目录，其次根直属 launcher.exe
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { entries = []; }
    const verDirs = entries
      .filter((x) => x.isDirectory() && /^\d+(?:\.\d+)+$/.test(x.name))
      .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
    for (const v of verDirs) {
      const cand = path.join(root, v.name, LAUNCHER_EXE);
      try { if (fs.statSync(cand).isFile()) return cand; } catch {}
    }
    const direct = path.join(root, LAUNCHER_EXE);
    try { if (fs.statSync(direct).isFile()) return direct; } catch {}
  }
  if (stat && stat.isFile() && path.basename(resolved).toLowerCase() === LAUNCHER_EXE) return resolved;
  return '';
}

/** 扫描桌面与开始菜单的蓝色星原快捷方式。 */
function shortcutLauncherDirs() {
  const out = [];
  const dirs = [
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : '',
    process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : '',
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
  ].filter(Boolean);
  const pat = /蓝色星原|藍色星原|azur\s*promilia/i;
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.lnk$/i.test(entry.name) || !pat.test(entry.name)) continue;
      const target = resolveShortcutTarget(path.join(dir, entry.name));
      if (target && /^[A-Za-z]:\\/.test(target)) out.push(/\.exe$/i.test(target) ? path.dirname(target) : target);
    }
  }
  return [...new Set(out)];
}

function launcherDirsFromUninstall() {
  const out = [];
  const pushCand = (c) => {
    const clean = cleanRegPath(c);
    if (!clean || !/^[A-Za-z]:\\/.test(clean)) return;
    const exe = /\.exe$/i.test(clean) ? clean : path.join(clean, LAUNCHER_EXE);
    try {
      if (fs.statSync(exe).isFile() && !out.some((x) => x.exe.toLowerCase() === exe.toLowerCase())) {
        out.push({ exe, dir: path.dirname(exe), fromRegistry: true });
      }
    } catch { /* 跳过不可访问的候选 */ }
  };
  /* 优先 UTF-8 PowerShell 读卸载表，避免中文安装路径被 reg.exe 的 GBK 输出弄乱码 */
  try {
    const script = [
      "$ErrorActionPreference='SilentlyContinue'",
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
      "$pat='AzurPromilia|蓝色星原|藍色星原'",
      "$roots=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall')",
      'foreach($r in $roots){Get-ChildItem -Path $r -ErrorAction SilentlyContinue | ForEach-Object {$i=Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue; if($i){$j="$($_.PSChildName)|$($i.DisplayName)|$($i.DisplayIcon)|$($i.InstallLocation)"; if($j -match $pat){if($i.DisplayIcon){Write-Output ([string]$i.DisplayIcon)}; if($i.InstallLocation){Write-Output ([string]$i.InstallLocation)}}}}}',
    ].join('; ');
    const text = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of String(text || '').split(/\r?\n/)) pushCand(line);
  } catch { /* 走 reg.exe 兜底 */ }
  if (out.length) return out;

  const roots = [
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  for (const root of roots) {
    let text = '';
    try {
      text = execFileSync('reg', ['query', root, '/s', '/f', 'AzurPromilia_', '/k'], {
        encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      continue;
    }
    const keys = String(text || '').split(/\r?\n/).filter((l) => /^HKEY_/.test(l.trim()));
    for (const keyLine of keys) {
      const keyPath = keyLine.trim();
      if (!/AzurPromilia_/i.test(keyPath)) continue;
      let vals = '';
      try {
        vals = execFileSync('reg', ['query', keyPath], {
          encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        continue;
      }
      const pick = (name) => {
        const line = String(vals || '').split(/\r?\n/).find((l) => new RegExp(`\\s${name}\\s+REG_`, 'i').test(l));
        return line ? line.trim().replace(/^.*\sREG_[A-Z_]+\s+/, '').trim() : '';
      };
      const icon = pick('DisplayIcon');
      const loc = pick('InstallLocation');
      if (icon && /launcher\.exe$/i.test(icon.replace(/^"|"$/g, ''))) pushCand(icon);
      if (loc) pushCand(loc);
    }
  }
  return out;
}

/** 按设置、注册表、快捷方式、同安装根的版本目录及各盘常见位置查找，不遍历整盘。 */
function* discoverLauncherDirs(manual = '') {
  const roots = new Set();
  if (manual) {
    // 先智能解析（支持 .lnk / 启动器目录 / 官方自更新后自动切同根最高版本）
    const upgraded = resolveCustomLauncherExe(manual);
    if (upgraded) yield { exe: upgraded, dir: path.dirname(upgraded), manual: true };
    if (!upgraded || upgraded.toLowerCase() !== path.resolve(manual).toLowerCase()) {
      yield { exe: manual, dir: path.dirname(manual), manual: true };
    }
    const old = path.dirname(upgraded || manual);
    if (/^\d+(?:\.\d+)+$/.test(path.basename(old))) roots.add(path.dirname(old));
  }
  /* 官方卸载表里记的真实安装位置，比猜目录名可靠（覆盖非标准父目录） */
  for (const item of launcherDirsFromUninstall()) {
    yield item;
    roots.add(path.dirname(item.dir));
  }
  for (const dir of shortcutLauncherDirs()) {
    roots.add(dir);
    if (/^\d+(?:\.\d+)+$/.test(path.basename(dir))) roots.add(path.dirname(dir));
  }
  for (const root of LAUNCHER_ROOTS) roots.add(root);
  function* installations(root) {
    let versions;
    try { versions = fs.readdirSync(root, {withFileTypes:true}); } catch { versions = []; }
    for (const v of versions.filter(x => x.isDirectory() && /^\d+(?:\.\d+)+$/.test(x.name)).sort((a,b) => b.name.localeCompare(a.name,'en',{numeric:true}))) yield path.join(root,v.name);
    yield root;
  }
  function* scan(root) {
    for (const dir of installations(root)) yield {dir, exe:path.join(dir, LAUNCHER_EXE)};
  }
  for (const root of roots) yield* scan(root);
  for (const drive of listLogicalDrives()) for (const parent of ['', 'Games', 'Program Files', 'Program Files (x86)']) {
    for (const name of ['AzurPromilia','AzurPromilia bilibili','AzurPromilia global']) {
      const root = path.join(drive+'\\',parent,name);
      if (!roots.has(root)) yield* scan(root);
    }
  }
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 找 launcher.exe：在候选根目录下按 <版本号>\launcher.exe 的布局搜。 */
function findLauncher(customPath) {
  const manual = String(customPath || '').trim();
  if (manual) {
    try {
      if (fs.statSync(manual).isFile() && /launcher\.exe$/i.test(manual)) {
        return { ok: true, exe: manual, manual: true, root: path.dirname(manual) };
      }
    } catch {
      /* 手填无效，继续自动找 */
    }
  }

  for (const root of LAUNCHER_ROOTS) {
    if (!fs.existsSync(root)) continue;
    /* 直接在这个目录 */
    const direct = path.join(root, LAUNCHER_EXE);
    if (fs.existsSync(direct)) return { ok: true, exe: direct, root };

    /* <root>\<版本>\launcher.exe —— 官方布局，版本号会变 */
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const cand = path.join(root, e.name, LAUNCHER_EXE);
      if (fs.existsSync(cand)) return { ok: true, exe: cand, root: path.join(root, e.name) };
    }
  }
  return { ok: false, error: '没找到蓝色星原官方启动器（launcher.exe）。请在设置里指定它的位置。' };
}

/**
 * 一次调用取多个进程名的 PID（按名字分组）。
 *
 * 为什么不循环调 pidsOf：每调一次 PowerShell 约 700 ms，等待循环里每轮查两次
 * 就是 1.4 秒；实测 90 轮跑完要 8 分钟，日志里「已等 15 秒」实际过了 82 秒。
 * 合并成一次查询能把每轮开销压到一半以下。
 */
function pidsOfMany(names) {
  const clean = [...new Set(names.map((n) => String(n || '').replace(/\.exe$/i, '')).filter(Boolean))];
  const out = {};
  for (const n of clean) out[n] = [];
  if (!clean.length) return out;
  try {
    const list = clean.map((n) => `'${n}'`).join(',');
    const text = execFileSync(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-Command',
        `Get-Process -Name ${list} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName) $($_.Id)" }`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    for (const line of String(text || '').split(/\r?\n/)) {
      const m = /^(\S+)\s+(\d+)$/.exec(line.trim());
      if (!m) continue;
      const key = m[1].replace(/\.exe$/i, '');
      if (!out[key]) out[key] = [];
      out[key].push(Number(m[2]));
    }
  } catch {
    /* 查询失败按「没有」处理 */
  }
  return out;
}

/** 取某进程名的所有 PID。 */
function pidsOf(name) {
  const key = String(name || '').replace(/\.exe$/i, '');
  return pidsOfMany([key])[key] || [];
}

/** 根据进程映像路径找到选中渠道的现有窗口，兼容管理员运行的启动器。 */
function findExistingLauncher(exe) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -Namespace Hxl -Name AzurProcess -MemberDefinition @"',
    '[System.Runtime.InteropServices.DllImport("kernel32")] public static extern System.IntPtr OpenProcess(int access, bool inherit, int pid);',
    '[System.Runtime.InteropServices.DllImport("kernel32", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern bool QueryFullProcessImageName(System.IntPtr handle, int flags, System.Text.StringBuilder path, ref int size);',
    '[System.Runtime.InteropServices.DllImport("kernel32")] public static extern bool CloseHandle(System.IntPtr handle);',
    '"@',
    'foreach ($proc in Get-Process -Name launcher -ErrorAction SilentlyContinue) {',
    '  if ($proc.MainWindowHandle -eq [IntPtr]::Zero) { continue }',
    '  $handle = [Hxl.AzurProcess]::OpenProcess(4096, $false, $proc.Id)',
    '  if ($handle -eq [IntPtr]::Zero) { continue }',
    '  try {',
    '    $buffer = [Text.StringBuilder]::new(32768)',
    '    $size = $buffer.Capacity',
    '    if ([Hxl.AzurProcess]::QueryFullProcessImageName($handle, 0, $buffer, [ref]$size) -and $buffer.ToString() -eq $env:HXL_SELECTED_LAUNCHER) {',
    '      $proc.Id',
    '      break',
    '    }',
    '  } finally { [void][Hxl.AzurProcess]::CloseHandle($handle) }',
    '}',
  ].join('\n');
  try {
    const output = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, HXL_SELECTED_LAUNCHER: path.resolve(exe) },
    }).trim();
    return /^\d+$/.test(output) ? Number(output) : null;
  } catch {
    return null;
  }
}

/** 挑一个空闲端口给 CDP。 */
async function pickPort(start = 9560) {
  for (let p = start; p < start + 40; p++) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(300) });
      /* 能连上说明被占用 */
      if (res) continue;
    } catch {
      return p;
    }
  }
  return start;
}

/** 等 CDP 出现。 */
async function waitCdp(port, maxMs = 60000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
      const list = await res.json();
      if (Array.isArray(list) && list.length) {
        return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
      }
    } catch {
      /* 还没起来 */
    }
    await delay(700);
  }
  return null;
}

/** 极简 CDP 客户端。 */
async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败')), { once: true });
    setTimeout(() => rej(new Error('CDP WebSocket 连接超时')), 10000);
  });

  let id = 0;
  const pend = new Map();
  ws.addEventListener('message', (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const call = (method, params = {}, timeout = 12000) => new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    try { ws.send(JSON.stringify({ id: i, method, params })); } catch { res({ error: 'send-failed' }); }
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); res({ error: 'timeout' }); } }, timeout);
  });

  await call('Runtime.enable');
  const evaluate = async (expr) => {
    const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.error) return { __err: r.error };
    if (r.result && r.result.exceptionDetails) {
      return { __err: String(r.result.exceptionDetails.text || 'eval-error').slice(0, 200) };
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  return { evaluate, close: () => { try { ws.close(); } catch {} } };
}

/**
 * 判别一个启动器目录属于哪一套（启动器族）。
 *
 * 为什么必须判别：`res/app_config.dat` 只说明「这套启动器当前配置成哪个渠道」，
 * 不能说明它本身是不是国际服那一套。国服官服与 B服 共用一套 manjuu.com 启动器
 * （只靠 app_config.dat 区分 C000/C001），而国际服是另一套独立程序，asar 里内嵌的
 * 接口域名是 jimi-global，与国服的 manjuu.com 完全不同。
 *
 * 2026-12-04 用户实测：把 C500 的配置写进国服启动器再启动，官方界面直接报
 * 「初始化失败，请检查网络后重试」—— 因为它拿国际服配置去请求国服域名。
 * 所以选启动器必须先看族，再谈渠道配置。
 *
 * @returns {'global' | 'cn' | ''} 无法读取时返回空串
 */
const familyCache = new Map();
function launcherFamily(dir) {
  const root = path.resolve(String(dir || ''));
  if (!root) return '';
  if (familyCache.has(root)) return familyCache.get(root);
  let family = '';
  /*
   * 注意：路径里含 ".asar"，Electron 的 fs asar 补丁会把它当成归档去解析然后报
   * ENOENT（实测 family 恒为空）。这里临时置 process.noAsar 让它按普通文件读，
   * 读完立刻恢复 —— 包在 try/finally 里，不会把这个标志泄漏给其它模块。
   */
  const previousNoAsar = process.noAsar;
  try {
    process.noAsar = true;
    const asar = path.join(root, 'resources', 'app.asar');
    const size = fs.statSync(asar).size;
    /*
     * 特征串都落在 asar 尾部几 MB 内（实测 28.9MB 文件，偏移约 28.97MB），
     * 所以只读最后 4MB 就够；万一将来位置变了，再退回整文件读一次。
     */
    const tail = Math.min(4 * 1024 * 1024, size);
    const fd = fs.openSync(asar, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(tail);
      fs.readSync(fd, buf, 0, tail, size - tail);
      text = buf.toString('latin1');
    } finally {
      fs.closeSync(fd);
    }
    if (text.includes('jimi-global')) family = 'global';
    else if (text.includes('manjuu.com')) family = 'cn';
    if (!family) {
      const all = fs.readFileSync(asar).toString('latin1');
      if (all.includes('jimi-global')) family = 'global';
      else if (all.includes('manjuu.com')) family = 'cn';
    }
  } catch {
    family = '';
  } finally {
    process.noAsar = previousNoAsar;
  }
  familyCache.set(root, family);
  return family;
}

/**
 * 某个渠道号需要哪一套启动器。
 *
 * 2026-12-14 用户最新实测结论：**国际服也能用国服启动器**，和 B服一样，
 * 写入对应渠道的 res/app_config.dat 即可。因此 C500 不再要求 global 族。
 * 这里保留返回值仅用于日志/兼容性展示，不参与候选过滤。
 */
function familyForChannel(channelCode) {
  if (channelCode === 'C500') return 'any';
  if (channelCode === 'C000' || channelCode === 'C001') return 'any';
  return '';
}

/**
 * 按渠道挑 launcher.exe。
 *
 * 2026-12-14 起三渠道均可复用任意官方启动器：目标渠道由上层写入
 * res/app_config.dat 决定，因此这里优先返回“当前配置已匹配”的安装，
 * 其次返回用户手填或第一个可写的候选，不再因 asar 程序族不同而拒绝。
 *
 * @param {string} channelCode 目标渠道号（C000 / C001 / C500），空则退回第一个能找到的
 * @returns {{ok:boolean, exe?:string, dir?:string, channelCode?:string, error?:string}}
 */
function findLauncherForChannel(channelCode, customPath) {
  const channels = require('./azur-channel');
  const manual = String(customPath || '').trim();
  const candidates = discoverLauncherDirs(manual);
  // 空渠道只用于“找任意一个可用启动器”（例如旧调用方取目录），不要落进
  // “没有目标族、兜底候选也不收”的死角。
  const wantFamily = familyForChannel(channelCode) || 'any';
  /*
   * 两轮查找：
   *   ① 族对 + 当前配置已经是目标渠道 → 直接可用，最常见；
   *   ② 族对但配置不是目标渠道 → 也返回它，交给上层（applyChannelToLauncher）
   *      把配置写回来。否则会出现「国际服启动器只是配置被改成国服了」
   *      却被判成「没装国际服启动器」的假告警。
   * 第二轮只收族明确的候选：族读不出来的不能凭配置去猜，保持原行为。
   */
  let familyMatchOnly = null;
  for (const item of candidates) {
    try {
      if (path.basename(item.exe).toLowerCase() !== 'launcher.exe' || !fs.statSync(item.exe).isFile()) continue;
      /*
       * 先过族这一关：国际服和国服是不同的程序，配置写对也没用。
       * 族的判别失败（读不到）时放行，交给下面的配置比对兜底，不要凭空拒绝用户已装好的启动器。
       */
      const asarFamily = launcherFamily(item.dir);
      const config = fs.readFileSync(path.join(item.dir, 'res', 'app_config.dat'));
      /*
       * ★ 2026-12-12 修「硬链接完后切不回官服」：
       *
       * 原来族只认 launcherFamily()（读启动器 asar 尾部的特征串），而它读不到时返回 ''。
       * 一旦为 ''，下面第 443 行的「族不符才跳过」会放行，但第 453 行的
       * 「族必须明确相等才兜底」又不成立 —— 于是这个候选既不匹配、也不进兜底，
       * 函数最后返回 ok:false，servers:activate 直接抛「无法确认启动器的渠道」。
       * 用户看到的就是「切到 B服 之后点不回官服」。
       *
       * 实测 asar 读不到并不罕见：安全软件在扫描/锁定它、权限受限、
       * 或者刚做完几十 GB 硬链接时磁盘繁忙超时（launcherFamily 里的 statSync 会抛）。
       *
       * 所以这里改成**用配置本身认族**：app_config.dat 只有三份已知样本，
       * 谁能对上就是哪个渠道，进而推出族。这比读 29 MB 的 asar 既快又稳，
       * 而且在「asar 读不到」时正好补上缺的那一环。
       */
      let configCode = '';
      for (const code of ['C000', 'C001', 'C500']) {
        const sample = channels.bundledConfigPath(code);
        if (sample && config.equals(fs.readFileSync(sample))) {
          configCode = code;
          break;
        }
      }
      const configFamily = configCode === 'C500' ? 'global' : configCode ? 'cn' : '';
      /* asar 族优先；读不到就用配置推出来的族 */
      const family = asarFamily || configFamily;
      if (wantFamily && wantFamily !== 'any' && family && family !== wantFamily) continue;
      /* 目标渠道的配置已经是它 → 直接可用 */
      if (channelCode && configCode === channelCode) {
        return { ok: true, ...item, channelCode, family, manual: Boolean(item.manual) };
      }
      /*
       * 用户手填的 launcher.exe 拥有最高优先级：即使它当前是另一个渠道，
       * 也直接返回给上层写 config。不能继续扫描后被“另一个已装且恰好匹配”
       * 的启动器顶掉，否则用户会觉得自定义路径保存了却不生效。
       */
      if (item.manual && channelCode && configCode !== channelCode) {
        return { ok: true, ...item, channelCode: '', family, manual: true, needsConfig: true };
      }
      /*
       * 其它候选（配置不是目标渠道）：交给上层 applyChannelToLauncher 改写配置。
       * 2026-12-14 起三渠道都允许复用，wantFamily='any'，族只用于日志展示，
       * 不再作为兜底门槛；配置样本认不出来（例如启动器更新后字节变化）也允许，
       * 因为下一步会用随包的目标渠道配置整份替换。
       */
      if (!familyMatchOnly && wantFamily && (wantFamily === 'any' || family === wantFamily)) {
        familyMatchOnly = { ok: true, ...item, channelCode: '', family, manual: Boolean(item.manual), needsConfig: true };
      }
    } catch { /* 无法读取的候选继续检查下一项 */ }
  }
  if (familyMatchOnly) return familyMatchOnly;
  /*
   * 找不到时的提示。2026-12-14 已按用户实测改为三渠道可复用任意启动器；
   * 保留 C500 分支只是为了带上 channelCode / missingLauncher 等既有字段。
   */
  if (channelCode === 'C500') {
    return {
      ok: false,
      code: 'LAUNCHER_NOT_FOUND',
      missingLauncher: true,
      channelCode,
      error: '本机暂未检测到蓝色星原官方启动器。任意渠道的官方启动器均可复用，启动前会自动切换为国际服配置。',
    };
  }
  return {
    ok: false,
    code: 'LAUNCHER_NOT_FOUND',
    error: '本机暂未检测到蓝色星原官方启动器（任意渠道的官方启动器均可复用）。',
  };
}

/**
 * 主入口：用官方启动器拉起蓝色星原。
 *
 * @param {object} options
 * @param {string} [options.customLauncher] 手填的 launcher.exe 路径
 * @param {string} [options.channelCode] 目标渠道号（C000/C001），用于挑对启动器
 * @param {boolean} [options.elevated] 当前进程是否已是管理员
 * @param {(msg:string)=>void} [options.onProgress]
 * @param {(msg:string)=>void} [options.onLog]
 * @returns {Promise<{ok:boolean, pid?:number, via?:string, error?:string, reason?:string}>}
 */
/*
 * 官方启动器的「装了没有」完全看注册表：init() 里
 *   this.regPath = `SOFTWARE\\${c.b8}\\${gameId}_${channelCode}`
 *   this.rootPath = getRegedit(HKCU, this.regPath, 'Path')
 * Path 为空就认定未安装，直接跳到「选择安装目录 + 下载 82GB」。
 *
 * 花筱灵自己生成的硬链接运行时（G:\VelaRuntimes\...）官方并不知道，
 * 所以换台机器/换渠道后注册表里经常没有这条 Path，用户看到的就是
 * 「明明装好了，启动器却要我重新下」。这里只补「空或已失效」的情况，
 * 已经有有效路径时一律不碰（也就不会覆盖用户真实的安装位置）。
 */
const AZUR_REG_KEYS = {
  C000: ['SOFTWARE\\AzurPromilia\\35_C000'],
  C001: ['SOFTWARE\\AzurPromilia\\35_C001'],
  /*
   * C500 有两种合法宿主：独立国际服程序读 Azurpromilia_TC；
   * 2026-12-14 实测可复用的国服程序则按自己的 b8 读 AzurPromilia。
   * 两个键都补齐，启动器才不会把已经准备好的运行时误判成“未安装”。
   */
  C500: [
    'SOFTWARE\\Azurpromilia_TC\\43_C500',
    'SOFTWARE\\AzurPromilia\\43_C500',
  ],
};

function readRegString(keyPath, name) {
  try {
    const { decodeWindowsOutput } = require('./path-probe');
    const raw = execFileSync('reg', ['query', `HKCU\\${keyPath}`, '/v', name], {
      encoding: 'buffer',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const out = decodeWindowsOutput(raw);
    const line = String(out || '')
      .split(/\r?\n/)
      .find((item) => new RegExp(`\\s${name}\\s+REG_`, 'i').test(item));
    if (!line) return '';
    return line.trim().replace(/^.*\sREG_[A-Z_]+\s+/, '').trim();
  } catch {
    return '';
  }
}

function writeRegString(keyPath, name, value) {
  try {
    execFileSync('reg', ['add', `HKCU\\${keyPath}`, '/v', name, '/t', 'REG_SZ', '/d', String(value), '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function ensureInstallRegistry(channelCode, runtimeRoot, onLog = () => {}) {
  const code = String(channelCode || '').toUpperCase();
  const keyPaths = AZUR_REG_KEYS[code];
  if (!keyPaths || !runtimeRoot) return { touched: false };
  /* 目录不像完整安装就别写，否则官方反而会认为是坏的安装、触发修复下载 */
  const indexPath = path.join(runtimeRoot, '_index', 'version');
  let complete = false;
  try {
    complete = fs.existsSync(path.join(runtimeRoot, 'AzurPromilia.exe')) && fs.existsSync(indexPath);
  } catch {
    complete = false;
  }
  if (!complete) {
    onLog(`[azur] 注册表未补写：${runtimeRoot} 不像完整安装目录`);
    return { touched: false };
  }
  let info = {};
  try {
    info = JSON.parse(fs.readFileSync(indexPath, 'utf8')) || {};
  } catch {
    info = {};
  }

  let touched = false;
  for (const keyPath of keyPaths) {
    const current = readRegString(keyPath, 'Path');
    let currentOk = false;
    if (current) {
      try {
        currentOk = fs.existsSync(path.join(current, 'AzurPromilia.exe'));
      } catch {
        currentOk = false;
      }
    }
    if (currentOk) continue;
    const done = writeRegString(keyPath, 'Path', runtimeRoot);
    if (info.version) writeRegString(keyPath, 'Version', info.version);
    if (info.versionName) writeRegString(keyPath, 'VersionName', info.versionName);
    writeRegString(keyPath, 'Exe', 'AzurPromilia.exe');
    touched = touched || done;
    onLog(
      done
        ? `[azur] 已把 ${code} 的安装路径补写进注册表 ${keyPath}：${runtimeRoot}`
        : `[azur] 注册表补写失败（${code} / ${keyPath}），官方启动器可能仍认为未安装`
    );
  }
  return { touched };
}

async function launchViaAzurLauncher(options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};

  /* 三渠道可复用同一个启动器；若当前配置不是目标渠道，上层已先完成写入 */
  const found = findLauncherForChannel(options.channelCode, options.customLauncher);
  if (!found.ok) return { ok: false, code: found.code || 'LAUNCHER_NOT_FOUND', error: found.error };

  /* 让官方启动器认到花筱灵已经备好的运行时，避免「明明装了却要重下」 */
  if (options.runtimeRoot) {
    try {
      ensureInstallRegistry(options.channelCode, options.runtimeRoot, onLog);
    } catch (error) {
      onLog(`[azur] 注册表补写异常：${error.message}`);
    }
  }

  /* 已经有一套在跑就别重复拉 */
  if (pidsOf(GAME_PROCESS).length) {
    return { ok: false, error: '蓝色星原已经在运行了。' };
  }

  // 同渠道的现有窗口会接管后续启动请求，复用它并反馈真实状态。
  const existing = findExistingLauncher(found.exe);
  if (existing) {
    onLog(`[azur] 已有当前渠道启动器窗口 pid=${existing} path=${found.exe}`);
    return {
      ok: false,
      reason: 'manual-required',
      error: '当前渠道的蓝色星原启动器已打开，请在该窗口点击「启动游戏」。',
    };
  }

  const port = await pickPort();
  onProgress('正在启动蓝色星原官方启动器…');
  onLog(`[azur] 启动 ${found.exe} --remote-debugging-port=${port}`);

  /* 提权启动（launcher.exe 是 highestAvailable，非管理员直接 EACCES） */
  /*
   * 提权启动。launcher.exe 的 PE 清单是 highestAvailable，非管理员 spawn 直接 EACCES。
   *
   * elevate.exe 的几个候选位置（顺序很重要）：
   *   ① 打包后：process.resourcesPath/elevate.exe
   *   ② 源码运行时：electron/../resources/elevate.exe
   *   ③ 运行副本：H:\花筱灵启动器\resources\elevate.exe
   * 一个都找不到时**不要**退回裸 spawn —— 那必然 EACCES，
   * 不如直接告诉用户「需要管理员权限」，让他手动开启动器。
   */
  const elevateExe = findElevateExe();

  if (!elevateExe) {
    return {
      ok: false,
      reason: 'need-elevation',
      error: '权限辅助组件缺失，无法自动拉起蓝色星原官方启动器。请先手动打开官方启动器并点击「开始游戏」。',
    };
  }

  try {
    const args = [found.exe, `--remote-debugging-port=${port}`];
    const child = spawn(elevateExe, args, { detached: true, stdio: 'ignore', windowsHide: false, cwd: found.dir });
    child.unref();
  } catch (error) {
    return { ok: false, error: `启动官方启动器失败：${error.message}` };
  }

   /* 等 CDP */
   onProgress('正在连接官方启动器…');
   const target = await waitCdp(port, 60000);
   if (!target) {
     /* 区分「启动器还在但暂时连不上」与「启动器根本没起来」：
        前者常见于启动器正在更新/下载资源，此时 CDP 页面可能还没就绪。 */
     const launcherAlive = pidsOf(LAUNCHER_PROCESS).length > 0;
     if (launcherAlive) {
       onLog('[azur] 等待 CDP 超时，但启动器进程仍在运行（可能在更新/下载资源）');
       return {
         ok: false,
         reason: 'launcher-busy',
         error: '官方启动器正在初始化或更新资源，暂时无法自动接管。请稍候再试，或直接在官方启动器里点「开始游戏」。',
       };
     }
     return {
       ok: false,
       reason: 'need-elevation',
       error: '未能拉起蓝色星原官方启动器（可能取消了系统权限弹窗或被安全软件拦截）。请重试并在权限弹窗中选「是」，或手动打开官方启动器。',
     };
   }
  onLog(`[azur] CDP 已连接 ${target.url.slice(0, 80)}`);

  let cdp;
  try {
    cdp = await connectCdp(target.webSocketDebuggerUrl);
  } catch (error) {
    return { ok: false, error: `连接启动器页面失败：${error.message}` };
  }

  /*
   * 等页面就绪。判据必须同时满足「ipcRenderer 已挂」和「页面有实际文字」：
   * 蓝原启动器骨架先出来、业务数据后到，只查 ipcRenderer 会在空白页就判就绪，
   * 于是状态闸门（下面那个 /安装|下载中/）永远不命中，gameEntry 也白发。
   * 实测 2026-12-04 18:54 那次日志就是「页面就绪：」后面空字符串。
   */
  try {
    let ready = false;
    let ipcReady = false;
    let lastText = '';
    for (let i = 0; i < 60; i++) {
      const r = await cdp.evaluate(`(() => {
        const hasIpc = !!(window.ipcRenderer && typeof window.ipcRenderer.send === 'function');
        const text = document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0, 200) : '';
        return { hasIpc, text };
      })()`);
      if (r && r.hasIpc) ipcReady = true;
      if (r && r.hasIpc && String(r.text || '').trim().length >= 2) {
        ready = true;
        lastText = String(r.text).trim();
        onLog(`[azur] 页面就绪：${lastText.slice(0, 80)}`);
        break;
      }
      await delay(500);
    }

    if (!ready) {
      /* ipcRenderer 在、只是页面文字迟迟不出来 —— 可能是慢网络，继续尝试；完全不在这才判死 */
      if (!ipcReady) {
        return {
          ok: false,
          reason: 'manual-required',
          error: '官方启动器页面尚未就绪，自动点击未生效。请直接在已打开的官方窗口里点「开始游戏」。',
        };
      }
      onLog('[azur] 页面文字一直为空，按 ipcRenderer 就绪继续尝试');
    }

    /*
     * 当前是否已在运行 / 在更新 / 卡在选择安装目录 —— 先读页面文案，避免误触发。
     * 蓝原的按钮状态由主进程推给页面（m2r.syncGame），页面文字里能看到「运行中」之类。
     *
     * ★判据必须精确到「进行时」，不能只写「安装」两个字：
     *   启动器正常的按钮文案就是「检查版本 已安装？定位游戏」，
     *   宽松匹配 /安装/ 会把「已安装？」当成「正在安装」，正常状态直接被判死。
     *   （2026-12-05 实测踩到：官方启动器正常时页面就是「检查版本 已安装？定位游戏」）
     */
    const stateText = await cdp.evaluate(`(document.body ? document.body.innerText.replace(/\\s+/g,' ') : '')`);
    const st = String(stateText || '');

    const hardPattern = /磁碟空間不足|磁盘空间不足|空間不足|空间不足|選擇遊戲安裝目錄|选择游戏安装目录/;
    const busyPattern = /正在安裝|正在安装|正在下載|正在下载|正在更新|正在校驗|正在校验|下载中|下載中|更新中|校驗中|校验中/;
    if (hardPattern.test(st)) {
      return {
        ok: false,
        reason: 'not-startable',
        error: `官方启动器当前显示「${st.slice(0, 40)}」，现在不能开始游戏。请在启动器里等它完成。`,
      };
    }
    /*
     * 官方启动器自身在更新 / 校验时不要直接报错：先等它做完（最多 90 秒），
     * 再继续点「开始游戏」。启动器自更新可能重启进程，CDP 断开的那几轮直接跳过继续等。
     */
    if (busyPattern.test(st)) {
      onProgress('官方启动器正在更新 / 校验，等待它完成…');
      onLog(`[azur] 启动器忙碌：${st.slice(0, 60)}，开始等待`);
      const busyStart = Date.now();
      let cleared = false;
      let lastBusyText = st;
      while (Date.now() - busyStart < 90 * 1000) {
        await delay(1500);
        try {
          const t = await connectCdp(target.webSocketDebuggerUrl);
          let txt = '';
          try {
            txt = String(await t.evaluate(`(document.body ? document.body.innerText.replace(/\\s+/g,' ') : '')`) || '');
          } finally {
            try { t.close(); } catch {}
          }
          if (txt.trim()) lastBusyText = txt;
          if (hardPattern.test(txt)) {
            return {
              ok: false,
              reason: 'not-startable',
              error: `官方启动器要求先处理：「${txt.slice(0, 40)}」。请在启动器里处理后再试。`,
            };
          }
          if (txt.trim().length >= 2 && !busyPattern.test(txt)) {
            cleared = true;
            break;
          }
        } catch {
          /* 启动器自更新重启中，CDP 暂时连不上：继续等 */
        }
      }
      if (!cleared) {
        return {
          ok: false,
          reason: 'not-startable',
          error: `官方启动器更新 / 校验超过 90 秒仍未完成（当前显示「${lastBusyText.slice(0, 40)}」）。请在启动器里等它完成后重试。`,
        };
      }
      onProgress('官方启动器更新完成，继续启动游戏…');
      onLog('[azur] 启动器更新完成，继续拉起游戏');
    }

    /* 触发「开始游戏」：和用户点按钮走同一个 IPC 通道 */
    onProgress('正在让官方启动器拉起游戏…');
    const sent = await cdp.evaluate(`(() => {
      try {
        window.ipcRenderer.send('r2m.gameEntry', {});
        return 'sent';
      } catch (e) { return 'err:' + e.message; }
    })()`);
    onLog(`[azur] r2m.gameEntry → ${sent}`);

    if (sent !== 'sent') {
      return { ok: false, reason: 'manual-required', error: `无法触发启动：${sent}` };
    }
  } finally {
    /* 页面操作完就可以断开，不影响启动器继续跑 */
    try { cdp.close(); } catch {}
  }

  /* 等游戏进程出现（官方启动器自己走校验+下载+spawn，可能较慢） */
  onProgress('正在等游戏进程…');
  let gamePid = 0;
  let launcherGoneStreak = 0;
  let retrySent = 0;
  let lastRetryAt = -10000;
  /*
   * 三个必须一起看的信号：
   *   ① 游戏进程出现 → 成功
   *   ② 官方启动器没了 → 用户自己关了它，游戏不可能再出现，立刻收工（旧代码会白等满 240 秒）
   *   ③ 页面文字刚渲染出来 → 补发 gameEntry（首次发送时页面常常只有骨架）
   *
   * ★时间一律按真实经过时间算，不能拿轮次当秒：
   *   每轮要查进程（一次 PowerShell 约 700 ms）+ 每 5 秒重连 CDP 读页面，
   *   实测 90 轮跑完要 8 分钟，日志里「已等 15 秒」实际过了 82 秒。
   */
  const WAIT_MS = 90 * 1000;
  const startAt = Date.now();
  let lastPageCheck = 0;
  let lastReport = 0;
  while (Date.now() - startAt < WAIT_MS) {
    await delay(1000);
    const elapsed = Date.now() - startAt;

    /* 一次调用同时查游戏和启动器，省掉一次 PowerShell */
    const procs = pidsOfMany([GAME_PROCESS, LAUNCHER_PROCESS]);
    const gameList = procs[GAME_PROCESS.replace(/\.exe$/i, '')] || [];
    if (gameList.length) { gamePid = gameList[0]; break; }

    const launcherList = procs[LAUNCHER_PROCESS] || [];
    if (launcherList.length === 0) {
      launcherGoneStreak++;
      if (launcherGoneStreak >= 3) {
        onLog('[azur] 官方启动器已退出且游戏进程未出现，停止等待');
        return {
          ok: false,
          reason: 'launcher-closed',
          error: '官方启动器已关闭，游戏没有启动。请重试，或在启动器里手动点「开始游戏」。',
        };
      }
    } else {
      launcherGoneStreak = 0;
    }

    if (elapsed - lastReport >= 15000) {
      lastReport = elapsed;
      onProgress(`正在等游戏进程…（已等 ${Math.round(elapsed / 1000)} 秒）`);
    }

    /* 每 5 秒复查页面：卡在安装目录要立刻报错；页面刚渲染出来就补发 gameEntry */
    if (elapsed - lastPageCheck >= 5000) {
      lastPageCheck = elapsed;
      try {
        const t2 = await connectCdp(target.webSocketDebuggerUrl);
        try {
          const txt = String(await t2.evaluate(`(document.body ? document.body.innerText.replace(/\\s+/g,' ') : '')`) || '');
          if (/磁碟空間|磁盘空间|空間不足|空间不足|選擇遊戲安裝目錄|选择游戏安装目录/.test(txt)) {
            onLog(`[azur] 等待中页面提示：${txt.slice(0, 60)}`);
            return {
              ok: false,
              reason: 'not-startable',
              error: `官方启动器要求先处理安装目录：「${txt.slice(0, 40)}」。请在启动器里选好目录后再试。`,
            };
          }
          /*
           * 补发 gameEntry。
           * 首次发送时页面可能只有骨架（实测日志里「页面就绪：」是空字符串），
           * 那次 send 会被启动器丢掉 —— 这就是用户看到的「不会自动进去」。
           * 页面文字出来后补发，最多 3 次、间隔 10 秒，避免真的在下载时反复骚扰。
           */
          if (
            retrySent < 3 &&
            elapsed >= 10000 &&
            elapsed - lastRetryAt >= 10000 &&
            txt.trim().length >= 2 &&
            !/正在安装|正在下載|正在下载|正在更新|正在校驗|正在校验|下载中|下載中|更新中|校驗中|校验中|磁碟空間不足|磁盘空间不足|空間不足|空间不足/.test(txt)
          ) {
            const again = await t2.evaluate(`(() => {
              try { window.ipcRenderer.send('r2m.gameEntry', {}); return 'sent'; }
              catch (e) { return 'err:' + e.message; }
            })()`);
            retrySent++;
            lastRetryAt = elapsed;
            onLog(`[azur] 页面文字已出现，补发 r2m.gameEntry（第 ${retrySent} 次）→ ${again}｜${txt.slice(0, 50)}`);
          }
        } finally {
          try { t2.close(); } catch {}
        }
      } catch {
        /* 页面复查失败不影响主流程 */
      }
    }
  }

  if (!gamePid) {
    return {
      ok: false,
      reason: 'manual-required',
      error: '已打开官方启动器，但游戏进程没出现。请在启动器里点一次「开始游戏」。',
    };
  }

  onLog(`[azur] 游戏进程出现 pid=${gamePid}`);

  /*
   * 游戏起来后关掉启动器：游戏已经独立运行（父进程关系建立完成），
   * 启动器留在后台只是占内存 + 托盘图标。
   * 留 3 秒缓冲让游戏完成初始化。
   */
  await delay(3000);
  try {
    execFileSync(powershellExe(), ['-NoProfile', '-Command',
      "Get-Process -Name 'launcher' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:HXL_SELECTED_LAUNCHER } | ForEach-Object { try { $_.Kill() } catch {} }"],
      { stdio: 'ignore', timeout: 12000, env: { ...process.env, HXL_SELECTED_LAUNCHER: path.resolve(found.exe) } });
    onLog('[azur] 官方启动器已关闭');
  } catch {
    onLog('[azur] 官方启动器关闭失败（不影响游戏）');
  }

  return { ok: true, pid: gamePid, via: 'azur-launcher', port };
}

/* ══════════════════════════════════════════════════════════════════════════
 * 官方启动器驱动的「检查更新 / 预下载 / 更新」
 *
 * 为什么不能自己做：蓝原的版本配置与预下载清单全在
 *   /pc-launcher/client/gameversion/packageconfig
 *   /pc-launcher/client/gameversion/pre/check
 * 两个接口后面，请求头要 timestamp + sign，sign 是
 *   cutils.extApi3(timestamp + querystr + utoken)
 * —— 签名在官方启动器自带的原生模块里、还要用户登录态 utoken。
 * 我们自己重算签名等于重写半个官方客户端，而且登录态拿不到就必然 401。
 *
 * 所以这里走和「启动游戏」同一条路：拉起官方启动器 → CDP 连页面 →
 * 用官方自己的 IPC 通道触发，让它自己校验 / 下载 / 安装：
 *   check        r2m.checkGameUpgrade   官方自己请求 getGameInfo，比对版本后把 btnState
 *                                      设成 start（已最新）或 upgrade（有新版本）
 *   predownload  r2m.preDownload        官方拉预下载清单并落到自己的暂存目录
 *   update       r2m.checkGameUpgrade → btnState==='upgrade' 时再发 r2m.gameEntry，
 *                                       与用户点主按钮完全同一条链路
 *
 * 进度不在我们界面里复制一份：官方启动器窗口本来就有进度条，我们只负责
 * 「一键打开 + 自动点到对应按钮」，并把官方同步过来的状态回读给界面做提示。
 * 这比在两边各画一套进度更可信（也避免我们显示 30% 而官方显示 31% 的对不上）。
 * ────────────────────────────────────────────────────────────────────────── */

/** 读页面里官方同步过来的 game 状态（把 m2r.syncGame 挂一次，之后只读快照）。 */
const AZUR_HOOK_EXPR = [
  '(() => {',
  '  if (!window.__hxlAzur) {',
  '    window.__hxlAzur = { game: null, seq: 0, at: 0 };',
  '    try {',
  "      window.ipcRenderer.on('m2r.syncGame', (e, d) => {",
  '        window.__hxlAzur.game = d && typeof d === "object" ? d : {};',
  '        window.__hxlAzur.seq += 1;',
  '        window.__hxlAzur.at = Date.now();',
  '      });',
  '    } catch (err) {}',
  '  }',
  '  const g = window.__hxlAzur.game || {};',
  "  const raw = document.body ? document.body.innerText.replace(/\\s+/g, ' ') : '';",
  '  return { seq: window.__hxlAzur.seq, game: g, text: String(raw).slice(0, 400) };',
  '})()',
].join('\n');

/** 找提权工具（与 launchViaAzurLauncher 同一套候选顺序）。 */
function findElevateExe() {
  const candidates = [
    process.env.HXL_ELEVATE_EXE || '',
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    process.execPath ? path.join(path.dirname(process.execPath), 'resources', 'elevate.exe') : '',
  ].filter(Boolean);
  return candidates.find((p) => {
    try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
  }) || '';
}

/**
 * 需要我们自己拉起官方启动器时，走这里拿到一个可用的 CDP 连接。
 * 返回 { ok:true, cdp, target, port, exe } 或 { ok:false, reason, error }。
 */
async function openLauncherCdp(options = {}) {
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  const found = findLauncherForChannel(options.channelCode, options.customLauncher);
  if (!found.ok) return { ok: false, reason: 'no-launcher', error: found.error };

  const elevateExe = findElevateExe();
  if (!elevateExe) {
    return {
      ok: false,
      reason: 'need-elevation',
      error: '找不到提权工具 elevate.exe，无法自动打开蓝色星原官方启动器（它要求管理员权限）。请手动打开官方启动器操作。',
    };
  }

  const port = await pickPort();
  onLog(`[azur-task] 启动 ${found.exe} --remote-debugging-port=${port}`);
  try {
    const child = spawn(elevateExe, [found.exe, `--remote-debugging-port=${port}`], {
      detached: true, stdio: 'ignore', windowsHide: false, cwd: found.dir,
    });
    child.unref();
  } catch (error) {
    return { ok: false, reason: 'spawn-failed', error: `启动官方启动器失败：${error.message}` };
  }

  const target = await waitCdp(port, 60000);
  if (!target) {
    const alive = pidsOf(LAUNCHER_PROCESS).length > 0;
    return alive
      ? {
        ok: false,
        reason: 'launcher-busy',
        error: '官方启动器正在运行，但暂时连不上它的调试接口（可能正在更新或下载资源）。请稍候再试，或直接在官方窗口里操作。',
      }
      : {
        ok: false,
        reason: 'need-elevation',
        error: '官方启动器没能正常启动（可能 UAC 被拒绝）。请在弹 UAC 时点「是」，或手动打开官方启动器操作。',
      };
  }

  let cdp;
  try {
    cdp = await connectCdp(target.webSocketDebuggerUrl);
  } catch (error) {
    return { ok: false, reason: 'cdp-failed', error: `连接官方启动器页面失败：${error.message}` };
  }

  /* 等 ipcRenderer 挂上（页面骨架先出、bridge 后到，太早发 IPC 会被丢掉） */
  for (let i = 0; i < 60; i += 1) {
    const ok = await cdp.evaluate('!!(window.ipcRenderer && typeof window.ipcRenderer.send === "function")');
    if (ok === true) return { ok: true, cdp, target, port, exe: found.exe };
    await delay(500);
  }
  try { cdp.close(); } catch {}
  return {
    ok: false,
    reason: 'manual-required',
    error: '官方启动器页面没准备好（找不到 ipcRenderer）。请手动在启动器里操作。',
  };
}

/** 在页面里发一条 r2m.* IPC，返回 'sent' 或错误串。 */
async function sendLauncherIpc(cdp, channel, payload = {}) {
  const expr = `(() => { try { window.ipcRenderer.send(${JSON.stringify(channel)}, ${JSON.stringify(payload)}); return 'sent'; } catch (e) { return 'err:' + e.message; } })()`;
  return cdp.evaluate(expr);
}

/**
 * 驱动官方启动器完成一次性任务。
 *
 * @param {object} options
 *   channelCode   目标渠道（C000/C001/C500）
 *   customLauncher 用户手填的 launcher.exe（可空）
 *   task          'check' | 'predownload' | 'update'
 *   onLog / onProgress 回调用日志 / 进度文案
 */
async function runLauncherTask(options = {}) {
  const task = String(options.task || '');
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  if (!['check', 'predownload', 'update'].includes(task)) {
    return { ok: false, error: '未知的蓝色星原任务：' + task };
  }

  /* 更新/预下载都要求游戏没在跑：官方启动器会拒绝，我们提前说清楚 */
  if (pidsOf(GAME_PROCESS).length) {
    return { ok: false, reason: 'game-running', error: '蓝色星原正在运行，请先关闭游戏再操作更新 / 预下载。' };
  }

  /* 已经开着的启动器窗口没有调试端口，接管不了 —— 与其猜按钮位置，不如让用户点 */
  const found = findLauncherForChannel(options.channelCode, options.customLauncher);
  if (!found.ok) return { ok: false, reason: 'no-launcher', error: found.error };
  const existing = findExistingLauncher(found.exe);
  if (existing) {
    return {
      ok: false,
      reason: 'manual-required',
      error: '当前渠道的官方启动器已经开着，请直接在那个窗口里点「检查版本」/「预下载」。',
    };
  }

  onProgress('正在打开蓝色星原官方启动器…');
  const opened = await openLauncherCdp(options);
  if (!opened.ok) return opened;
  const { cdp } = opened;

  try {
    const before = await cdp.evaluate(AZUR_HOOK_EXPR);
    const startSeq = Number(before && before.seq) || 0;

    /** 轮询官方同步状态；match(state) 为真就提前返回。 */
    const poll = async (match, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      let last = before || {};
      while (Date.now() < deadline) {
        await delay(500);
        const state = await cdp.evaluate(AZUR_HOOK_EXPR);
        if (!state || state.__err) continue;
        last = state;
        if (match(state)) return state;
      }
      return last;
    };

    if (task === 'check' || task === 'update') {
      onProgress('正在让官方启动器检查版本…');
      const sent = await sendLauncherIpc(cdp, 'r2m.checkGameUpgrade');
      onLog(`[azur-task] r2m.checkGameUpgrade → ${sent}`);
      if (sent !== 'sent') return { ok: false, error: `无法触发检查更新：${sent}` };

      /* btnState: start（已最新）/ upgrade（有新版本），官方检查期间会先置 loading */
      const state = await poll((s) => {
        const b = String((s.game && s.game.btnState) || '');
        return b === 'upgrade' || b === 'start';
      }, 45000);

      const game = (state && state.game) || {};
      const btnState = String(game.btnState || '');
      /*
       * 没读到 btnState 说明官方没通过 m2r.syncGame 回推状态（未登录 / 页面还在加载 /
       * 检查被官方拦下）。这时不能当成「已是最新」—— 那是在替官方编结论。
       */
      if (btnState !== 'upgrade' && btnState !== 'start') {
        return {
          ok: false,
          reason: 'no-state',
          error:
            '没从官方启动器读到版本状态（可能还没登录，或页面还没加载完）。' +
            '请在官方窗口里看一眼，必要时手动点「检查版本」。',
          text: String((state && state.text) || '').slice(0, 120),
        };
      }
      const targetVersion = String(game.targetVersionName || game.svrVersionName || '');
      const result = {
        ok: true,
        task,
        port: opened.port,
        launcherExe: opened.exe,
        btnState,
        preDownloadState: String(game.preDownloadState || ''),
        targetVersion,
        text: String((state && state.text) || '').slice(0, 120),
        hasUpdate: btnState === 'upgrade',
      };

      if (task === 'check') return result;

      /* update：没有新版本就直接收工；有就点主按钮同一通道让官方自己更新 */
      if (!result.hasUpdate) {
        return { ...result, started: false, note: '官方启动器检查结果：已经是最新版本。' };
      }
      onProgress('正在让官方启动器开始更新…');
      const go = await sendLauncherIpc(cdp, 'r2m.gameEntry');
      onLog(`[azur-task] r2m.gameEntry → ${go}`);
      return { ...result, started: go === 'sent', sent: go };
    }

    /* predownload：ready / reDownload 才能开始；downloading 已经在跑 */
    onProgress('正在让官方启动器开始预下载…');
    const sent = await sendLauncherIpc(cdp, 'r2m.preDownload');
    onLog(`[azur-task] r2m.preDownload → ${sent}`);
    if (sent !== 'sent') return { ok: false, error: `无法触发预下载：${sent}` };

    const state = await poll((s) => {
      const p = String((s.game && s.game.preDownloadState) || '');
      return p === 'downloading' || p === 'pause' || p === 'error' || p === 'ready' || p === 'reDownload';
    }, 25000);
    const game = (state && state.game) || {};
    const pdState = String(game.preDownloadState || '');
    const noteMap = {
      downloading: '官方启动器已开始预下载，进度在它自己的窗口里看。',
      pause: '官方启动器的预下载已暂停，可以在它的窗口里继续。',
      error: '官方启动器预下载报错，请到官方窗口里看具体提示。',
      none: '官方当前没有放出可用的预下载包。',
      ready: '官方已开放预下载，但还没开始下载，请在官方窗口里点一下预下载。',
      reDownload: '官方要求重新下载预下载包，请在官方窗口里点一下预下载。',
    };
    return {
      ok: pdState !== '',
      task,
      port: opened.port,
      launcherExe: opened.exe,
      btnState: String(game.btnState || ''),
      preDownloadState: pdState,
      targetVersion: String(game.preDownloadVersionName || game.targetVersionName || ''),
      started: pdState === 'downloading',
      text: String((state && state.text) || '').slice(0, 120),
      note: noteMap[pdState] || '没读到预下载状态，请到官方启动器窗口里确认。',
      error: pdState === '' ? '没从官方启动器读到预下载状态，请到官方窗口里确认。' : '',
    };
  } finally {
    try { cdp.close(); } catch {}
  }
}

/** 检查当前按钮状态（给界面上显示用，不触发启动）。 */
async function probeAzurState(options = {}) {
  /* 三渠道可复用同一个启动器；若当前配置不是目标渠道，上层已先完成写入 */
  const found = findLauncherForChannel(options.channelCode, options.customLauncher);
  if (!found.ok) return { ok: false, error: found.error };
  return { ok: true, launcher: found.exe, root: found.root };
}

module.exports = {
  findLauncher,
  findLauncherForChannel,
  resolveCustomLauncherExe,
  findElevateExe,
  launchViaAzurLauncher,
  runLauncherTask,
  ensureInstallRegistry,
  probeAzurState,
  launcherDirsFromUninstall,
  LAUNCHER_ROOTS,
};
