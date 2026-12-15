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
function launcherDirsFromUninstall() {
  const out = [];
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
    /* reg query /s /f 的输出里，键行以 HKEY_ 开头，值行是 4 空格 + 名称 + 类型 + 数据 */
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
      const cands = [];
      if (icon && /launcher\.exe$/i.test(icon.replace(/^"|"$/g, ''))) cands.push(icon.replace(/^"|"$/g, ''));
      if (loc) cands.push(path.join(loc.replace(/^"|"$/g, ''), LAUNCHER_EXE));
      for (const c of cands) {
        try {
          if (fs.existsSync(c)) out.push({ exe: c, dir: path.dirname(c), fromRegistry: true });
        } catch { /* 跳过不可访问的候选 */ }
      }
    }
  }
  return out;
}

/** 按设置、注册表、同安装根的版本目录及各盘常见位置查找，不遍历整盘。 */
function* discoverLauncherDirs(manual = '') {
  const roots = new Set();
  if (manual) {
    yield { exe: manual, dir: path.dirname(manual), manual: true };
    // 更新后旧版本子目录消失：优先检查同一安装根，不去另一套启动器碰运气。
    const old = path.dirname(manual);
    if (/^\d+(?:\.\d+)+$/.test(path.basename(old))) roots.add(path.dirname(old));
  }
  /* 官方卸载表里记的真实安装位置，比猜目录名可靠（覆盖非标准父目录） */
  for (const item of launcherDirsFromUninstall()) {
    yield item;
    roots.add(path.dirname(item.dir));
  }
  for (const root of LAUNCHER_ROOTS) roots.add(root);
  function* installations(root) {
    yield root;
    let versions;
    try { versions = fs.readdirSync(root, {withFileTypes:true}); } catch { return; }
    for (const v of versions.filter(x => x.isDirectory() && /^\d+(?:\.\d+)+$/.test(x.name)).sort((a,b) => b.name.localeCompare(a.name,'en',{numeric:true}))) yield path.join(root,v.name);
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

/** 兼容旧调用：统一走动态发现与手填优先的选择逻辑。 */
function findLauncher(customPath) {
  return findLauncherForChannel('', customPath);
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
  const out = { available: true };
  const keyByLower = new Map();
  for (const n of clean) {
    out[n] = [];
    keyByLower.set(n.toLowerCase(), n);
  }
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
      const processName = m[1].replace(/\.exe$/i, '');
      // Windows 进程名大小写不固定；不能拿原始大小写直接索引，否则会漏检游戏。
      const key = keyByLower.get(processName.toLowerCase()) || processName;
      if (!out[key]) out[key] = [];
      out[key].push(Number(m[2]));
    }
  } catch {
    // 查询失败不等于进程不存在。调用方必须据此避免误判「启动器已退出」。
    out.available = false;
  }
  return out;
}

/** 取某进程名的所有 PID；查询失败时仍返回空数组，关键启动决策请直接用 pidsOfMany。 */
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
  const targetCode = String(channelCode || '').toUpperCase();
  const candidates = discoverLauncherDirs(String(customPath || '').trim());
  let fallback = null;

  for (const item of candidates) {
    let isFile = false;
    try {
      isFile = path.basename(item.exe).toLowerCase() === 'launcher.exe' && fs.statSync(item.exe).isFile();
    } catch {
      continue;
    }
    if (!isFile) continue;

    let configCode = '';
    try {
      const config = fs.readFileSync(path.join(item.dir, 'res', 'app_config.dat'));
      for (const code of ['C000', 'C001', 'C500']) {
        const sample = channels.bundledConfigPath(code);
        if (sample && config.equals(fs.readFileSync(sample))) {
          configCode = code;
          break;
        }
      }
    } catch {
      /* 配置缺失/被占用时仍保留候选，启动前统一获取并补写。 */
    }

    // 手填路径是用户明确选择，不能被另一个“恰好匹配”的自动候选顶掉。
    if (item.manual) {
      return {
        ok: true, ...item, root: item.dir, channelCode: configCode, manual: true,
        needsConfig: targetCode ? configCode !== targetCode : false,
      };
    }

    // discoverLauncherDirs 的来源已经限定为蓝原卸载项/蓝原目录；
    // 配置或 asar 暂时读不出不能成为排除理由，启动前会补写目标配置。
    const accepted = {
      ok: true, ...item, root: item.dir, channelCode: configCode, manual: false,
      needsConfig: targetCode ? configCode !== targetCode : false,
    };
    if (targetCode && configCode === targetCode) return accepted;
    if (!fallback) fallback = accepted;
  }
  if (fallback) return fallback;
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
      error:
        '没有找到蓝色星原官方启动器（launcher.exe）。官服、B服、国际服的启动器任意一个都可以，' +
        '启动前会自动写入国际服的 app_config.dat。请在启动页点「定位官方启动器」，' +
        '或在「设置 → 行为」里手动指定完整启动器目录中的 launcher.exe。',
    };
  }
  return {
    ok: false,
    code: 'LAUNCHER_NOT_FOUND',
    error: '没有找到蓝色星原官方启动器（launcher.exe）。请在启动页点「定位官方启动器」手动指定；任意渠道的官方启动器都可以。',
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
    const out = execFileSync('reg', ['query', `HKCU\\${keyPath}`, '/v', name], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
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

/**
 * 启动 / 官方任务前确保指定目录使用目标渠道配置。
 * 配置获取沿用 azur-channel 的既有缓存、内置样本与本地提取链路；
 * 真正落盘由 applyChannelConfig 先 unlink，防止硬链接写穿。
 */
async function ensureLauncherChannel(options = {}) {
  const code = String(options.channelCode || '').toUpperCase();
  const launcherDir = String(options.launcherDir || '').trim();
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  const channels = require('./azur-channel');
  if (!channels.KNOWN_CHANNELS[code]) return { ok: false, error: `未知的蓝色星原渠道号：${code}` };
  if (!launcherDir) return { ok: false, error: '没有可写入渠道配置的官方启动器目录' };

  // 已是目标字节时无需获取配置，也兼容尚未传 userData 的旧调用方。
  const target = path.join(launcherDir, 'res', 'app_config.dat');
  const bundled = channels.bundledConfigPath(code);
  if (bundled) {
    try {
      if (fs.readFileSync(target).equals(fs.readFileSync(bundled))) {
        onLog(`[azur] 启动前确认 ${code} 配置无需改动：${launcherDir}`);
        return { ok: true, changed: false, path: target, channelCode: code, source: 'bundled' };
      }
    } catch {
      /* 目标缺失或不可读：继续走获取与写入，由下面给出明确错误。 */
    }
  }
  if (!options.userData) {
    return { ok: false, error: '缺少启动器用户数据目录，无法准备蓝色星原渠道配置' };
  }

  let acquired;
  try {
    acquired = await channels.acquireChannelConfig({
      userData: options.userData,
      channelCode: code,
      launcherRoots: [launcherDir],
    });
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
  onLog(`[azur] 渠道配置来源：${acquired.source}（${acquired.size} 字节）`);

  try {
    const applied = await channels.applyChannelConfig(options.userData, code, launcherDir);
    onLog(
      applied.changed
        ? `[azur] 启动前已写入 ${code} 配置：${launcherDir}（${applied.size} 字节）`
        : `[azur] 启动前确认 ${code} 配置无需改动：${launcherDir}`
    );
    return { ok: true, ...applied, channelCode: code, source: acquired.source };
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
}

async function launchViaAzurLauncher(options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};

  /* 三渠道可复用同一个启动器；真正写入在下方启动前统一兜底。 */
  const found = findLauncherForChannel(options.channelCode, options.customLauncher);
  if (!found.ok) return { ok: false, code: found.code || 'LAUNCHER_NOT_FOUND', error: found.error };

  /* 已经有一套在跑就别重复拉；进程状态未知时也不能安全替换渠道配置。 */
  const gameProcs = pidsOfMany([GAME_PROCESS]);
  if (!gameProcs.available) {
    return {
      ok: false,
      reason: 'process-unknown',
      error: '无法确认蓝色星原是否正在运行（进程查询失败）。请先手动退出游戏和官方启动器后重试。',
    };
  }
  if (gameProcs.AzurPromilia.length) {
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

  const ensured = await ensureLauncherChannel({
    userData: options.userData,
    channelCode: options.channelCode,
    launcherDir: found.dir,
    onLog,
  });
  if (!ensured.ok) {
    return { ok: false, reason: 'channel-config', error: `写入官方启动器渠道配置失败：${ensured.error}` };
  }

  /* 配置写完后再补注册表，避免用旧渠道的安装记录启动新渠道。 */
  if (options.runtimeRoot) {
    try {
      ensureInstallRegistry(options.channelCode, options.runtimeRoot, onLog);
    } catch (error) {
      onLog(`[azur] 注册表补写异常：${error.message}`);
    }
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
  const elevateCandidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    'H:\\花筱灵启动器\\resources\\elevate.exe',
  ].filter(Boolean);
  const elevateExe = elevateCandidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  }) || '';

  if (!elevateExe) {
    return {
      ok: false,
      reason: 'need-elevation',
      error:
        '找不到提权工具 elevate.exe，无法自动启动蓝色星原官方启动器（它要求管理员权限）。' +
        '请手动打开官方启动器，在里面点「开始游戏」。',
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
     const launcherProcs = pidsOfMany([LAUNCHER_PROCESS]);
     const launcherAlive = launcherProcs[LAUNCHER_PROCESS].length > 0;
     if (!launcherProcs.available || launcherAlive) {
       onLog('[azur] 等待 CDP 超时，启动器进程仍在运行或进程状态未知（可能在更新/下载资源）');
       return {
         ok: false,
         reason: 'launcher-busy',
         error:
           '官方启动器正在运行，但暂时连不上它的调试接口（可能正在更新或下载资源）。' +
           '请稍候片刻再试，或在启动器里手动点「开始游戏」。',
       };
     }
     return {
       ok: false,
       reason: 'need-elevation',
       error:
         '官方启动器没能正常启动（可能 UAC 被拒绝，或安全软件拦了）。' +
         '请在弹 UAC 时点「是」；如果反复失败，请手动打开蓝色星原官方启动器，在里面点「开始游戏」。',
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
          error: '官方启动器页面没准备好（找不到 ipcRenderer）。请手动在启动器里点「开始游戏」。',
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

    const busyPattern = /正在安装|正在下載|正在下载|正在更新|正在校驗|正在校验|下载中|下載中|更新中|校驗中|校验中|磁碟空間不足|磁盘空间不足|空間不足|空间不足|選擇遊戲安裝目錄|选择游戏安装目录/;
    if (busyPattern.test(st)) {
      return {
        ok: false,
        reason: 'not-startable',
        error: `官方启动器当前显示「${st.slice(0, 40)}」，现在不能开始游戏。请在启动器里等它完成。`,
      };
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
  let busySeen = 0;
  const busyPattern = /正在安装|正在下載|正在下载|正在更新|正在校驗|正在校验|下载中|下載中|更新中|校驗中|校验中/;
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
    if (!procs.available) {
      // PowerShell/WMI 暂时失败不能算“启动器已退出”，否则会误杀等待。
      launcherGoneStreak = 0;
    } else if (launcherList.length === 0) {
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
          if (busyPattern.test(txt)) {
            busySeen++;
            if (busySeen >= 2) {
              onLog(`[azur] 官方启动器仍在更新/下载/校验，停止重复触发：${txt.slice(0, 80)}`);
              return {
                ok: false,
                reason: 'launcher-busy',
                error: '官方启动器正在更新、下载或校验游戏。请在官方窗口等待完成后再启动；花筱灵不会重复点击开始。',
              };
            }
          } else {
            busySeen = 0;
          }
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
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    'H:\\花筱灵启动器\\resources\\elevate.exe',
  ].filter(Boolean);
  return candidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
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

  const ensured = await ensureLauncherChannel({
    userData: options.userData,
    channelCode: options.channelCode,
    launcherDir: found.dir,
    onLog,
  });
  if (!ensured.ok) return { ok: false, reason: 'channel-config', error: ensured.error };
  if (options.runtimeRoot) ensureInstallRegistry(options.channelCode, options.runtimeRoot, onLog);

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
    const procs = pidsOfMany([LAUNCHER_PROCESS]);
    const alive = procs[LAUNCHER_PROCESS].length > 0;
    return (!procs.available || alive)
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

  /* 更新/预下载都要求游戏没在跑；状态未知时同样不替换渠道配置。 */
  const gameProcs = pidsOfMany([GAME_PROCESS]);
  if (!gameProcs.available) {
    return { ok: false, reason: 'process-unknown', error: '无法确认游戏是否正在运行，请先手动退出游戏后重试。' };
  }
  if (gameProcs.AzurPromilia.length) {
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
  return { ok: true, launcher: found.exe, root: found.dir };
}

module.exports = {
  findLauncher,
  findLauncherForChannel,
  launchViaAzurLauncher,
  runLauncherTask,
  ensureLauncherChannel,
  ensureInstallRegistry,
  pidsOfMany,
  probeAzurState,
  launcherDirsFromUninstall,
  LAUNCHER_ROOTS,
};
