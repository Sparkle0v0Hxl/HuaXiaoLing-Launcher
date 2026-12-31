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

/*
 * 渠道的**硬指纹**：exe 版本资源里的 ProductName。
 *
 * 为什么需要它：官服和 B服的主程序**同名**（都是 SilverPalaceLauncherCN.exe），
 * 光看文件名分不出来；路径里也不一定带 bili 字样（用户可以装到任意目录）。
 * 一旦拿错，B服 的运行时会被官服启动器接管（或反过来），渠道 SDK 不同，
 * 轻则报错重下，重则把另一渠道的安装写坏。
 *
 * 实测（2026-12-18，三个 exe 逐字节扫）：
 *   official  1.2.8.2416 → "SilverPalace Launcher"          （CompanyName 乐元素）
 *   bilibili  1.2.8.2417 → "SilverPalaceBiliBili Launcher"  （CompanyName 乐元素）
 *   global    1.2.8.2345 → "SilverPalaceGlobal Launcher"    （CompanyName Elementa）
 * 三个串**互不为子串**，且每个 exe 里**只出现自己那一个**（另两个 indexOf = -1），
 * 所以拿它当渠道判据是充分且必要的。
 */
const CHANNEL_PRODUCT_NAMES = {
  official: 'SilverPalace Launcher',
  bilibili: 'SilverPalaceBiliBili Launcher',
  global: 'SilverPalaceGlobal Launcher',
};

function channelConfig(channel) {
  const key = String(channel || 'official').toLowerCase();
  return CHANNELS[key] || CHANNELS.official;
}

/** 版本资源通常落在文件尾部；扫全量 23MB 也不过几十毫秒，且有缓存 */
const fingerprintCache = new Map();

/**
 * 读 exe 的 ProductName，判定它到底是哪个渠道的启动器。
 * @returns {'official'|'bilibili'|'global'|''} 认不出来返回空串
 */
function channelOfExe(exe) {
  const key = String(exe || '').toLowerCase();
  if (!key) return '';
  try {
    const st = fs.statSync(exe);
    const hit = fingerprintCache.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.channel;
    let channel = '';
    try {
      const buf = fs.readFileSync(exe);
      for (const [name, product] of Object.entries(CHANNEL_PRODUCT_NAMES)) {
        if (buf.indexOf(Buffer.from(product, 'utf16le')) >= 0) {
          channel = name;
          break;
        }
      }
    } catch {
      channel = '';
    }
    fingerprintCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, channel });
    return channel;
  } catch {
    return '';
  }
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

/** 把注册表里的 DisplayIcon / UninstallString 还原成干净路径（去掉引号、,0 图标索引和尾部参数）。 */
function cleanRegistryPath(value) {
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

/** 解析 Windows 快捷方式（.lnk）的目标路径：优先用 Electron 原生 shell.readShortcutLink，纯 Node 再退回 WScript.Shell。 */
function resolveShortcutTarget(lnkPath) {
  const full = String(lnkPath || '').trim();
  if (!full || !/\.lnk$/i.test(full)) return '';
  try {
    const { shell } = require('electron');
    if (shell && typeof shell.readShortcutLink === 'function') {
      const info = shell.readShortcutLink(full);
      if (info && info.target) return String(info.target).trim();
    }
  } catch {
    /* pure node 或快捷方式损坏 */
  }
  try {
    const escaped = full.replace(/'/g, "''");
    const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=(New-Object -ComObject WScript.Shell).CreateShortcut('${escaped}'); if($s -and $s.TargetPath){Write-Output $s.TargetPath}`;
    const out = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    return String(out || '').trim();
  } catch {
    return '';
  }
}

/** 扫描桌面与开始菜单里的白银之城快捷方式，覆盖安装到自定义中文/非默认目录的情况。 */
function shortcutLauncherHints() {
  const hints = [];
  const dirs = [
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : '',
    process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : '',
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
  ].filter(Boolean);
  const pattern = /白银之城|白銀之城|silver\s*palace/i;
  const scanDir = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.lnk$/i.test(entry.name) && pattern.test(entry.name)) {
        const target = resolveShortcutTarget(full);
        if (target && /^[A-Za-z]:\\/.test(target)) hints.push(target);
      } else if (depth < 1 && entry.isDirectory() && pattern.test(entry.name)) {
        scanDir(full, depth + 1);
      }
    }
  };
  for (const dir of dirs) scanDir(dir, 0);
  return [...new Set(hints)];
}

/** 从卸载注册表的 InstallLocation / DisplayIcon / UninstallString 里找自定义安装位置。 */
function registryLauncherHints() {
  const hints = [];
  const accept = (value, requireKeyword = false) => {
    const clean = cleanRegistryPath(value);
    if (!/^[A-Za-z]:\\/.test(clean)) return;
    if (requireKeyword && !/SilverPalaceLauncher/i.test(clean)) return;
    hints.push(clean);
  };
  /*
   * ① 首选 PowerShell 读注册表：.NET 读的是 Unicode 字符串，中文用户名 / 中文安装目录不会乱码。
   *    除三个已知子键名外，也按 DisplayName / DisplayIcon / InstallLocation 扫白银之城条目，
   *    避免不同渠道安装器用 GUID 或自定义目录名导致漏扫。
   */
  let psSucceeded = false;
  try {
    const script = [
      "$ErrorActionPreference='SilentlyContinue'",
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
      "$pat='SilverPalaceLauncher|Silver\s*Palace|白银之城|白銀之城'",
      "$roots=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall')",
      'foreach($r in $roots){Get-ChildItem -Path $r -ErrorAction SilentlyContinue | ForEach-Object {$i=Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue; if($i){$joined="$($_.PSChildName)|$($i.DisplayName)|$($i.DisplayIcon)|$($i.InstallLocation)"; if($joined -match $pat){if($i.InstallLocation){Write-Output ([string]$i.InstallLocation)}; if($i.DisplayIcon){Write-Output ([string]$i.DisplayIcon)}; if($i.UninstallString){Write-Output ([string]$i.UninstallString)}}}}}',
    ].join('; ');
    const out = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 8 * 1024 * 1024,
    });
    psSucceeded = true;
    for (const line of String(out).split(/\r?\n/)) accept(line, false);
  } catch {
    /* PowerShell 不可用时才走下面的 reg.exe 兜底；正常跑完但 0 条结果说明确实没装 */
  }
  if (!psSucceeded && !hints.length) {
    const roots = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    ];
    for (const root of roots) {
      try {
        const out = execFileSync('reg.exe', ['query', root, '/s'], {
          encoding: 'latin1',
          windowsHide: true,
          timeout: 12000,
          maxBuffer: 8 * 1024 * 1024,
        });
        const matches = String(out).match(/[A-Za-z]:\\[^\r\n]*?SilverPalaceLauncher[^\r\n]*/gi) || [];
        for (const match of matches) accept(match, true);
      } catch {
        /* 某个根查不到就跳过 */
      }
    }
  }
  return [...new Set(hints)];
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
  const want = String(channel || 'official').toLowerCase();
  /*
   * ① 先用 exe 自己的 ProductName 判 —— 这是唯一**不受安装目录影响**的证据。
   *    官服/B服 同名 exe，只有这一步能真正分清。认出别的渠道就直接否掉，
   *    绝不因为路径里恰好有 bili 字样就放行。
   */
  const actual = channelOfExe(fullPath);
  if (actual) return actual === want;

  /* ② 读不出 ProductName（被改过 / 读不了）才退回路径启发式 */
  const p = String(fullPath).toLowerCase();
  const cfg = channelConfig(want);
  const expectedFolder = String(cfg.folder || '').toLowerCase();
  const hasBili = p.includes('bilibili') || p.includes('bili');
  const hasGlobal = p.includes('global') || p.includes('oversea');
  if (want === 'bilibili') {
    return hasBili || Boolean(expectedFolder && p.includes(expectedFolder));
  }
  if (want === 'global') {
    return hasGlobal || Boolean(expectedFolder && p.includes(expectedFolder));
  }
  return !hasBili && !hasGlobal;
}

/** 从启动器 exe 路径反推启动器根目录（若在版本号子目录里则再往上一层）。 */
function launcherRootOfExe(exePath) {
  const dir = path.dirname(String(exePath || ''));
  if (!dir) return '';
  return versionScore(path.basename(dir)) ? path.dirname(dir) : dir;
}

/**
 * 智能解析用户手动选择的白银之城官方启动器路径。
 *
 * 解决普通用户最常踩的三个坑：
 *   1. 选了桌面快捷方式（.lnk）→ 自动解出真实目标；
 *   2. 选了启动器根目录下的其它 exe / 目录本身 / Game 目录 → 自动在同根找最新版本子目录里的 SilverPalaceLauncher*.exe；
 *   3. 之前存的旧版本子目录（如 1.2.8.2416）被官方自更新删掉或覆盖 → 自动切到同根里最高版本的新 exe。
 */
function resolveCustomLauncherPath(channel, rawInput) {
  const want = String(channel || 'official').toLowerCase();
  const cfg = channelConfig(want);
  let raw = String(rawInput || '').replace(/^"|"$/g, '').trim();
  if (!raw) return { ok: false, code: 'EMPTY', error: '没有选择文件' };

  let fromShortcut = false;
  if (/\.lnk$/i.test(raw)) {
    const target = resolveShortcutTarget(raw);
    if (!target) {
      return { ok: false, code: 'SHORTCUT_UNRESOLVED', error: '无法解析这个快捷方式，请直接选择白银之城官方启动器目录里的 .exe 文件。' };
    }
    raw = target;
    fromShortcut = true;
  }

  if (!/^[A-Za-z]:[\\/]/.test(raw)) {
    return { ok: false, code: 'INVALID_PATH', error: `请选择有效的本地路径（${cfg.exe}）` };
  }

  const resolved = path.resolve(raw);
  let stat = null;
  try { stat = fs.statSync(resolved); } catch { /* 旧版本目录可能已被官方自更新删掉，继续按上层根找新版 */ }

  const candidateRoots = [];
  const pushRoot = (dir) => {
    if (!dir) return;
    const norm = path.resolve(dir);
    // 不把整块盘根（如 C:\）当启动器根，避免误扫
    if (/^[A-Za-z]:\\?$/.test(norm)) return;
    if (!candidateRoots.some((x) => x.toLowerCase() === norm.toLowerCase())) candidateRoots.push(norm);
  };

  if (stat && stat.isDirectory()) {
    pushRoot(resolved);
    pushRoot(path.dirname(resolved));
    pushRoot(path.dirname(path.dirname(resolved)));
  } else {
    const dir = path.dirname(resolved);
    pushRoot(launcherRootOfExe(resolved));
    pushRoot(dir);
    pushRoot(path.dirname(dir));
    // 若用户误选了 <launcherRoot>\Game\<GameDir>\SilverPalaceClient.exe，往上两层就是 launcherRoot
    pushRoot(path.dirname(path.dirname(dir)));
  }

  let mismatch = null;
  for (const root of candidateRoots) {
    const latest = findLatestExe(root, cfg.exe);
    if (!latest) continue;
    const actual = channelOfExe(latest);
    if (!actual || actual === want) {
      return {
        ok: true,
        exe: latest,
        root: launcherRootOfExe(latest),
        actual: actual || want,
        upgraded: latest.toLowerCase() !== resolved.toLowerCase(),
        fromShortcut,
      };
    }
    if (!mismatch) mismatch = { exe: latest, actual, want };
  }

  // 兜底：若用户直接指了一个合法但不在上述扫描规则里的目标 exe
  if (stat && stat.isFile() && path.basename(resolved).toLowerCase() === cfg.exe.toLowerCase()) {
    const actual = channelOfExe(resolved);
    if (!actual || actual === want) {
      return {
        ok: true,
        exe: resolved,
        root: launcherRootOfExe(resolved),
        actual: actual || want,
        upgraded: false,
        fromShortcut,
      };
    }
    if (!mismatch) mismatch = { exe: resolved, actual, want };
  }

  if (mismatch) {
    const actualCfg = channelConfig(mismatch.actual);
    return {
      ok: false,
      code: 'LAUNCHER_CHANNEL_MISMATCH',
      actual: mismatch.actual,
      exe: mismatch.exe,
      error:
        `这个启动器是${actualCfg.label}的，不是${cfg.label}。` +
        '两个渠道的主程序同名，不能用错渠道的启动器代替。',
    };
  }

  const baseLower = path.basename(resolved).toLowerCase();
  if (baseLower === GAME_BOOT.toLowerCase() || baseLower === GAME_SHIPPING.toLowerCase()) {
    return {
      ok: false,
      code: 'LAUNCHER_NOT_FOUND',
      error: `你选的是游戏客户端（${path.basename(resolved)}），不是官方启动器。请选择白银之城${cfg.label}官方启动器目录或桌面快捷方式（${cfg.exe}）。`,
    };
  }

  return {
    ok: false,
    code: 'LAUNCHER_NOT_FOUND',
    error: `在这个位置找不到 ${cfg.exe}（白银之城${cfg.label}官方启动器）。请选择官方启动器桌面快捷方式，或安装目录里的 ${cfg.exe}。`,
  };
}

/**
 * 定位某渠道官方启动器主程序。
 * @param {string} channel official / bilibili / global
 * @param {string} [customExe] 用户手填的主程序路径（支持 .exe / .lnk / 启动器目录，且自动升级到最新版本子目录）
 * @param {object} [options]
 * @param {string} [options.gameRoot] 当前渠道游戏根目录（可用于反推 <launcherRoot>\Game\<GameDir>）
 */
function findLauncherUncached(channel, customExe, options = {}) {
  const want = String(channel || 'official').toLowerCase();
  const cfg = channelConfig(want);
  /** 记录本次「文件名对上了、但渠道不对」的手填路径，用于给出准确报错 */
  let lastChannelMismatch = null;
  if (customExe) {
    const resolved = resolveCustomLauncherPath(want, customExe);
    if (resolved.ok) {
      return { ok: true, exe: resolved.exe, root: resolved.root, manual: true, upgraded: resolved.upgraded };
    }
    if (resolved.code === 'LAUNCHER_CHANNEL_MISMATCH') {
      lastChannelMismatch = {
        exe: resolved.exe,
        actual: resolved.actual,
        want,
      };
    }
  }

  const roots = [];
  const addRoot = (value) => {
    if (!value) return;
    let text = String(value).replace(/^"|"$/g, '').trim();
    if (!/^[A-Za-z]:\\/.test(text)) return;
    // 注册表/快捷方式可能直接给到 exe；统一提升到“包含版本目录的根”候选
    if (/\.exe$/i.test(text)) text = path.dirname(text);
    if (/^[A-Za-z]:\\?$/.test(path.resolve(text))) return;
    roots.push(text);
  };

  // 如果已有游戏目录，先检查它的上两级（官方默认布局：<launcherRoot>\Game\<GameDir>）
  if (options && options.gameRoot) {
    const gr = String(options.gameRoot).trim();
    if (/^[A-Za-z]:[\\/]/.test(gr)) {
      addRoot(path.dirname(path.dirname(gr)));
      addRoot(path.dirname(gr));
    }
  }

  for (const drive of drives()) {
    addRoot(path.join(drive, cfg.folder));
    addRoot(path.join(drive, 'Program Files', cfg.folder));
    addRoot(path.join(drive, 'Program Files (x86)', cfg.folder));
    addRoot(path.join(drive, 'Games', cfg.folder));
  }
  if (process.env.LOCALAPPDATA) addRoot(path.join(process.env.LOCALAPPDATA, cfg.folder));
  if (process.env.PROGRAMDATA) addRoot(path.join(process.env.PROGRAMDATA, cfg.folder));

  for (const hint of registryLauncherHints()) {
    addRoot(hint);
    // DisplayIcon 常见为 <root>\<version>\launcher.exe，再向上一级加入根
    addRoot(path.dirname(path.dirname(hint)));
  }
  for (const hint of shortcutLauncherHints()) {
    addRoot(hint);
    addRoot(path.dirname(path.dirname(hint)));
  }

  const seen = new Set();
  const found = [];
  for (const root of roots) {
    const norm = path.resolve(root).toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const exe = findLatestExe(root, cfg.exe);
    if (exe) found.push({ exe, root: launcherRootOfExe(exe), channelMatch: looksLikeChannel(exe, want) });
  }
  /*
   * 只认**渠道校验通过**的候选。
   * 早先官服允许「认不出来就取第一个 CN.exe」兜底（照顾自定义目录），
   * 但官服/B服 同名，那个兜底恰好是串渠道的唯一入口 —— 一旦用户先装了 B服，
   * 官服那一栏就会静默指向 B服 的 exe。现在有 ProductName 硬指纹，
   * 官服也能可靠认出自己，兜底就没必要了：认不出来就报 NOT_FOUND，
   * 让用户去点「定位官方启动器」，而不是悄悄用错渠道。
   */
  const preferred = found.find((item) => item.channelMatch);
  if (preferred) return { ok: true, ...preferred };

  // 找到了同名的 exe，但渠道不对 —— 把这件事说清楚，别只说「没找到」
  const mismatch = lastChannelMismatch
    || (found[0] ? { exe: found[0].exe, actual: channelOfExe(found[0].exe), want } : null);
  if (mismatch && mismatch.actual && mismatch.actual !== want) {
    const actualCfg = channelConfig(mismatch.actual);
    return {
      ok: false,
      code: 'LAUNCHER_CHANNEL_MISMATCH',
      error:
        `检测到的官方启动器属于${actualCfg.label}，不是${cfg.label}，无法互相代替。` +
        `请安装白银之城${cfg.label}官方启动器，或重新指定正确渠道的启动器。`,
    };
  }
  return {
    ok: false,
    code: 'LAUNCHER_NOT_FOUND',
    error:
      `本机暂未检测到白银之城${cfg.label}官方启动器。` +
      (want === 'official' ? '' : '该渠道需要独立启动器，不能用其它渠道代替。'),
  };
}

const launcherCache = new Map();
const LAUNCHER_CACHE_MS = 15000;
const LAUNCHER_MISS_CACHE_MS = 60000;

/**
 * 界面状态轮询会频繁调用；命中缓存 15 秒，未找到（未装官方启动器）缓存 60 秒，
 * 避免没装官方启动器时每次 pushState 都同步扫注册表卡主进程。
 * 主动点「开始游戏」传 options.bypassCache=true，保存路径设置会调 clearLauncherCache()。
 */
function findLauncher(channel, customExe, options = {}) {
  const gameRoot = options && options.gameRoot ? String(options.gameRoot) : '';
  const bypassCache = Boolean(options && options.bypassCache);
  const key = `${String(channel || 'official').toLowerCase()}|${String(customExe || '')}|${gameRoot.toLowerCase()}`;
  if (!bypassCache) {
    const hit = launcherCache.get(key);
    const ttl = hit && hit.value && hit.value.ok === false ? LAUNCHER_MISS_CACHE_MS : LAUNCHER_CACHE_MS;
    if (hit && Date.now() - hit.at < ttl) return hit.value;
  }
  const value = findLauncherUncached(channel, customExe, options);
  launcherCache.set(key, { at: Date.now(), value });
  return value;
}

function clearLauncherCache() {
  launcherCache.clear();
}

function findElevateExe() {
  /*
   * 以前这里有第三个候选写死了开发机路径 'H:\\花筱灵启动器\\resources\\elevate.exe' ——
   * 别的用户机器上根本没有 H: 盘，这个兜底等于没有；现在只认安装包实际带在 resources 里的文件。
   * 安装的 exe 在 <install>\\花筱灵启动器.exe → resources 在 <install>\\resources。
   */
  const candidates = [
    process.env.HXL_ELEVATE_EXE || '',
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    process.execPath ? path.join(path.dirname(process.execPath), 'resources', 'elevate.exe') : '',
  ].filter(Boolean);
  return candidates.find((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).isFile();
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
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static IntPtr FindLargest(uint targetPid) {
    IntPtr best = IntPtr.Zero; int bestArea = 0; IntPtr iconic = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != targetPid || !IsWindowVisible(h)) return true;
      if (IsIconic(h)) { if (iconic == IntPtr.Zero) iconic = h; return true; }
      RECT r; GetClientRect(h, out r);
      int area = (r.Right - r.Left) * (r.Bottom - r.Top);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    return best != IntPtr.Zero ? best : iconic;
  }
  public static void Restore(IntPtr h) { try { if (IsIconic(h)) ShowWindow(h, 9); } catch { } }
  public static void BringFront(IntPtr h) { try { if (IsIconic(h)) ShowWindow(h, 9); SetForegroundWindow(h); } catch { } }
  public static void ClickStart(IntPtr h) {
    RECT r; GetClientRect(h, out r);
    int w = r.Right - r.Left; int ht = r.Bottom - r.Top;
    int x = (int)(w * 0.866); int y = (int)(ht * 0.803);
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    PostMessageW(h, 0x0201, (IntPtr)1, lp);
    System.Threading.Thread.Sleep(120);
    PostMessageW(h, 0x0202, IntPtr.Zero, lp);
  }
  /* 按 UIA 给出的按钮矩形中心点点击：写死比例只作拿不到矩形时的兜底 */
  public static bool ClickAtScreen(IntPtr h, int sx, int sy) {
    POINT p; p.X = sx; p.Y = sy;
    if (!ScreenToClient(h, ref p)) return false;
    RECT r; GetClientRect(h, out r);
    if (p.X < 0 || p.Y < 0 || p.X >= (r.Right - r.Left) || p.Y >= (r.Bottom - r.Top)) return false;
    IntPtr lp = (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
    PostMessageW(h, 0x0201, (IntPtr)1, lp);
    System.Threading.Thread.Sleep(120);
    PostMessageW(h, 0x0202, IntPtr.Zero, lp);
    return true;
  }
}
'@

$exeName = [System.IO.Path]::GetFileNameWithoutExtension($Exe)
$expectedExe = [System.IO.Path]::GetFullPath($Exe)
$exeDir = [System.IO.Path]::GetDirectoryName($expectedExe)
$parentName = [System.IO.Path]::GetFileName($exeDir)
if ($parentName -match '^\d+(\.\d+)+$') { $launcherRoot = [System.IO.Path]::GetDirectoryName($exeDir) } else { $launcherRoot = $exeDir }
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$started = $false
$retriggered = $false
$noWindowSince = $null
$launchPid = 0
$clickCount = 0
$lastClick = [DateTime]::MinValue
$clickedOnce = $false
$busyStarted = $null
$installSince = $null
$loginSince = $null

# 官服 / B服主程序同名（SilverPalaceLauncherCN.exe）。只按进程名找窗口会
# 点到另一个渠道已经开着的启动器；必须核对完整 Exe 路径，或本次启动的 PID。
function Get-TargetLauncherProcesses {
  $all = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue)
  $matched = @()
  foreach ($p in $all) {
    if ($launchPid -gt 0 -and $p.Id -eq $launchPid) { $matched += $p; continue }
    try {
      if (-not $p.Path) { continue }
      $full = [System.IO.Path]::GetFullPath($p.Path)
      if ([string]::Equals($full, $expectedExe, [System.StringComparison]::OrdinalIgnoreCase)) { $matched += $p; continue }
      # 单实例：启动器若已是别的版本目录在跑（自动更新后），同安装根同 exe 名也认
      if ($full.StartsWith($launcherRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase) -and
          ([System.IO.Path]::GetFileName($full)).ToLower() -eq ([System.IO.Path]::GetFileName($expectedExe)).ToLower()) {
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
  if ($hwnd -eq [IntPtr]::Zero) {
    # 启动器常驻系统托盘（无可见窗口）时，再次拉起同一 exe 会触发单实例把它呼回前台
    if ($procs.Count -gt 0) {
      if ($null -eq $noWindowSince) { $noWindowSince = Get-Date }
      if (-not $retriggered -and ((Get-Date) - $noWindowSince).TotalSeconds -ge 5) {
        $retriggered = $true
        Say 'WAKE_TRAY relaunching single-instance launcher'
        try { Start-Process -FilePath $Exe -WorkingDirectory ([System.IO.Path]::GetDirectoryName($Exe)) -ErrorAction SilentlyContinue | Out-Null } catch { }
        Start-Sleep -Seconds 3
        continue
      }
    }
    Start-Sleep -Milliseconds 800
    continue
  }
  $noWindowSince = $null
  # 启动器被最小化时 UIA 仍能读，但先还原窗口用户也能看到（隐藏启动时曾被最小化）
  try { [HxlSilverWin]::Restore($hwnd); Start-Sleep -Milliseconds 250 } catch { }

  # 读 UIA 文本：正在更新/下载/校验时等待它完成（不点开始）；要求手动更新/空间不足才停手
  $blocked = ''
  $busy = ''
  $installPrompt = ''
  $loginPrompt = ''
  $hasStart = $false
  $startRect = $null
  $startEl = $null
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $allCond = [System.Windows.Automation.Condition]::TrueCondition
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $allCond)
    $limit = [Math]::Min($all.Count, 400)
    for ($i = 0; $i -lt $limit; $i++) {
      $el = $all.Item($i)
      $name = [string]$el.Current.Name
      if (-not $name) { continue }
      if ($name -eq '开始游戏' -or $name -eq '開始遊戲' -or $name -match '^(Start Game|Start game|StartGame)$') {
        $hasStart = $true
        $startEl = $el
        try { $rr = $el.Current.BoundingRectangle; if ($rr -and $rr.Width -gt 0 -and $rr.Height -gt 0) { $startRect = $rr } } catch { }
      }
      if ($name -match '需更新后方可使用|启动器最新版本|立即更新|磁盘空间不足|磁碟空間不足|空间不足|空間不足|Update Required|update required|Insufficient disk space|Not enough disk space') {
        $blocked = $name
        break
      }
      if ($name -match '正在下载|正在下載|正在更新|正在校验|正在校驗|下载中|下載中|更新中|校验中|校驗中|Downloading|Updating|Verifying') {
        if (-not $busy) { $busy = $name }
      }
      if (-not $installPrompt -and $name -match '^(获取游戏|獲取遊戲|下载游戏|下載遊戲|安装游戏|安裝遊戲|获取|獲取|Get Game|Download Game|Install Game)$') {
        $installPrompt = $name
      }
      if (-not $loginPrompt -and $name -match '^(扫码登录|掃碼登錄|账号登录|帳號登錄|手机登录|手機登錄|请登录|請登錄|立即登录|立即登錄|Sign In|Log In)$') {
        $loginPrompt = $name
      }
    }
  } catch { }

  if ($blocked) {
    Say ('BLOCKED ' + $blocked)
    Say 'UPDATE_REQUIRED'
    exit 3
  }
  if ($busy) {
    $installSince = $null
    $loginSince = $null
    if (-not $script:busyLogged) {
      $script:busyLogged = $true
      Say ('BUSY ' + $busy)
      Say 'WAITING_UPDATE'
    }
    # 官方启动器正在更新/下载/校验：不让 180 秒总超时把它打断，
    # 每轮顺延 60 秒，最多续到 30 分钟；更新完按钮变回「开始游戏」就会继续点。
    if ($null -eq $busyStarted) { $busyStarted = Get-Date }
    if (((Get-Date) - $busyStarted).TotalMinutes -lt 30) { $deadline = (Get-Date).AddSeconds(60) }
    Start-Sleep -Milliseconds 1200
    continue
  }

  if (-not $hasStart -and $installPrompt) {
    if ($null -eq $installSince) { $installSince = Get-Date }
    if (((Get-Date) - $installSince).TotalSeconds -ge 12) {
      Say ('INSTALL_NEEDED ' + $installPrompt)
      exit 6
    }
  } else {
    $installSince = $null
  }

  if (-not $hasStart -and -not $installPrompt -and $loginPrompt) {
    if ($null -eq $loginSince) { $loginSince = Get-Date }
    if (((Get-Date) - $loginSince).TotalSeconds -ge 15) {
      Say ('LOGIN_REQUIRED ' + $loginPrompt)
      exit 7
    }
  } else {
    $loginSince = $null
  }

  $canRetry = (-not $clickedOnce) -or (((Get-Date) - $lastClick).TotalSeconds -ge 20 -and $clickCount -lt 3)
  if ($hasStart -and $canRetry) {
    $clickCount++
    $clickedOnce = $true
    $lastClick = Get-Date
    $clicked = $false
    $via = 'ratio'
    if ($clickCount -ge 2) {
      try { [HxlSilverWin]::BringFront($hwnd); Start-Sleep -Milliseconds 200 } catch { }
    }
    # 第 2 次尝试优先用 UIA InvokePattern（规避高 DPI / 子渲染窗口对 PostMessage 坐标的偏差）
    if ($clickCount -eq 2 -and $null -ne $startEl) {
      try {
        $patObj = $null
        if ($startEl.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$patObj) -and $null -ne $patObj) {
          $patObj.Invoke()
          $clicked = $true
          $via = 'uia-invoke'
        }
      } catch { }
    }
    if (-not $clicked -and $null -ne $startRect) {
      $sx = [int](($startRect.Left + $startRect.Right) / 2)
      $sy = [int](($startRect.Top + $startRect.Bottom) / 2)
      if ($sx -gt 0 -and $sy -gt 0) {
        $clicked = [HxlSilverWin]::ClickAtScreen($hwnd, $sx, $sy)
        if ($clicked) { $via = 'uia-rect' }
      }
    }
    if (-not $clicked) { [HxlSilverWin]::ClickStart($hwnd); $via = 'ratio' }
    Say ('CLICK start #' + $clickCount + ' pid=' + $procId + ' via=' + $via)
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
  const found = findLauncher(options.channel, options.customExe, { gameRoot: options.gameRoot || '' });
  /*
   * 保留 found.code：LAUNCHER_CHANNEL_MISMATCH 和 LAUNCHER_NOT_FOUND 是两回事，
   * 前者说明「装了、但装的是别的渠道」，界面要能据此提示用户换渠道，
   * 不能一律压成「没找到」。
   */
  if (!found.ok) return { ok: false, code: found.code || 'LAUNCHER_NOT_FOUND', error: found.error };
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
        code: 'ELEVATE_MISSING',
        manual: true,
        error: '权限辅助组件缺失（可能被安全软件隔离）。请将花筱灵加入白名单或重装后重试，也可以先手动打开官方启动器点「开始游戏」。',
      };
    }
    child = spawn(elevateExe, [powershellExe(), ...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
  }
  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
    onLog(`[silver-host] helper spawn error: ${error.message}`);
  });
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
  let lastBusyReport = false;
  let deadlineAt = startedAt + waitMs;
  let busySince = 0;
  let sawHelperText = false;

  try {
    while (Date.now() < deadlineAt) {
      await delay(1000);

      if (spawnError) {
        return {
          ok: false,
          code: 'HOST_SPAWN_FAILED',
          manual: true,
          error: '未能启动权限辅助组件，可能被安全软件拦截。请放行后重试，或手动打开官方启动器点「开始游戏」。',
        };
      }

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
      if (text) sawHelperText = true;
      if (text && text !== lastStatus) {
        const newLines = text.slice(lastStatus.length).split(/\r?\n/).filter(Boolean);
        for (const line of newLines) onLog(`[silver-host] ${line}`);
        lastStatus = text;
      }

      if (/LAUNCH_FAIL/.test(text)) {
        return {
          ok: false,
          manual: true,
          error: '官方启动器启动失败。请手动打开官方启动器一次（让它完成初始化/修复），再回来从花筱灵启动。',
        };
      }

      const helperDone = /(?:^|\n)\d\d:\d\d:\d\d (?:GAME |LAUNCH_FAIL |UPDATE_REQUIRED|MANUAL_REQUIRED|INSTALL_NEEDED|LOGIN_REQUIRED|TIMEOUT\b)/.test(text);

      /*
       * 更新 / 下载 / 校验时不再被 180 秒硬截止：每轮把截止时间顺延 60 秒，
       * 总时长封顶 30 分钟（期间每 20 秒有进度提示）。
       * 注意：非提权状态下 elevate.exe 拉起提权 PowerShell 后立刻返回 0，
       * 所以不能用 helperExitCode == null 判脚本是否活着，必须以状态日志是否落终态为准。
       */
      if (/WAITING_UPDATE/.test(text) && !helperDone) {
        if (!busySince) busySince = Date.now();
        if (Date.now() - busySince < 30 * 60 * 1000) {
          deadlineAt = Math.max(deadlineAt, Date.now() + 60000);
        }
      }

      if (/UPDATE_REQUIRED/.test(text)) {
        return {
          ok: false,
          error: '官方启动器要求先更新（或空间不足）。请在官方启动器里完成更新后再从花筱灵启动；我没有替你点更新。',
        };
      }
      if (/INSTALL_NEEDED/.test(text)) {
        return {
          ok: false,
          manual: true,
          code: 'INSTALL_NEEDED',
          error: '官方启动器当前显示「获取 / 下载游戏」，尚未识别到游戏目录。请先在官方启动器里点「定位已有游戏」指向白银之城客户端目录，或确认所选启动器渠道与当前服务器一致。',
        };
      }
      if (/LOGIN_REQUIRED/.test(text)) {
        return {
          ok: false,
          manual: true,
          code: 'LOGIN_REQUIRED',
          error: '官方启动器尚未登录账号。请先在弹出的官方启动器窗口里完成一次登录，之后再从花筱灵启动即可自动开始游戏。',
        };
      }
      /* helper 已经写下 TIMEOUT / MANUAL_REQUIRED：不用再傻等剩余时间，马上出结果 */
      if (/(TIMEOUT|MANUAL_REQUIRED)/.test(text)) break;
      if (/WAITING_UPDATE/.test(text) && !lastBusyReport) {
        lastBusyReport = true;
        onProgress('官方启动器正在更新 / 校验，等待它完成后自动进入游戏…');
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed - lastReport > 20000) {
        lastReport = elapsed;
        onProgress(`正在等待官方启动器拉起游戏…（${Math.round(elapsed / 1000)} 秒）`);
      }
      // UAC 被取消 / 提权包装没有跑起来：早点给可操作提示
      if (!text && helperExitCode != null && helperExitCode !== 0 && elapsed > 2500) {
        const launcherPids = listPidsByName(path.basename(found.exe));
        if (!launcherPids.length) {
          return {
            ok: false,
            manual: true,
            code: 'ELEVATION_CANCELLED',
            error:
              helperExitCode === 1223
                ? '已取消管理员授权。请重新点启动并在系统权限弹窗中选「是」，或手动打开官方启动器。'
                : '管理员授权未完成（可能被取消或安全软件拦截）。请重试并在权限弹窗中选「是」，或手动打开官方启动器。',
          };
        }
      }
      if (elapsed > 30000 && !text && !sawHelperText) {
        const launcherPids = listPidsByName(path.basename(found.exe));
        if (!launcherPids.length) {
          return {
            ok: false,
            manual: true,
            code: 'LAUNCHER_NOT_STARTED',
            error: '官方启动器未能拉起（可能取消了系统权限弹窗或被安全软件拦截）。请重试或手动打开官方启动器点「开始游戏」。',
          };
        }
      }
    }

    const text = readStatus(status);
    if (/WAITING_UPDATE/.test(text) && !/GAME/.test(text)) {
      return {
        ok: false,
        manual: true,
        code: 'UPDATE_TIMEOUT',
        error: '官方启动器更新 / 校验耗时较长，请切到官方窗口查看进度，完成后手动点「开始游戏」。',
      };
    }
    if (/MANUAL_REQUIRED|TIMEOUT/.test(text)) {
      return {
        ok: false,
        manual: true,
        code: 'CLICK_NOT_WORK',
        error: '官方启动器已打开，但自动点击未生效（可能被登录或更新弹窗挡住）。请直接在官方窗口里点一次「开始游戏」。',
      };
    }
    return {
      ok: false,
      manual: true,
      code: 'HOST_TIMEOUT',
      error: '等待游戏拉起超时，请直接在官方启动器窗口中点击「开始游戏」。',
    };
  } finally {
    // 脚本自身最多再活一小段时间；状态文件保留用于排查，主脚本和包装脚本一并延迟清理
    setTimeout(() => {
      try { fs.rmSync(script, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(runner, { force: true }); } catch { /* ignore */ }
    }, 10 * 60 * 1000).unref?.();
  }
}

module.exports = {
  CHANNELS,
  GAME_BOOT,
  GAME_SHIPPING,
  CHANNEL_PRODUCT_NAMES,
  channelOfExe,
  resolveCustomLauncherPath,
  resolveShortcutTarget,
  registryLauncherHints,
  launcherRootOfExe,
  findLauncher,
  clearLauncherCache,
  findLatestExe,
  findElevateExe,
  launch,
  listPidsByName,
};
