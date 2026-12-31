'use strict';
/**
 * 白银之城：让官方启动器「认到」花筱灵生成的硬链接运行时。
 *
 * ── 为什么需要这个模块 ────────────────────────────────────────────────
 * 官方启动器判断「这个渠道装没装」完全不看目录里有没有游戏，只看三份 conf：
 *
 *   ① %APPDATA%\<启动器目录名>\game_install_binding.conf.dat   ← 优先级最高
 *   ② <启动器根>\<版本号>\app.conf.dat                          ← 上次选的安装位置
 *   ③ <游戏根>\SDKGamedata\Version\game.conf.dat                ← 客户端自己写的
 *
 * 硬链接运行时是花筱灵自己铺出来的，这三份都没有它，于是官方启动器认为
 * 「未安装」，主按钮显示「获取」，点下去就从零下一份 1.9GB 的包。
 * （反编译字符串实证：`refuse download because silverPalacerPath is empty, return`、
 *   `Failed to locate the file SilverPalaceClient.exe. Please try one-try repair`）
 *
 * 这和蓝原 azur-launcher.js:593 ensureInstallRegistry 是同一个问题的两种形态：
 * 蓝原看注册表，白银看这三个文件。策略也照抄 —— **只补空的和已失效的**，
 * 已经有有效路径时一律不碰，绝不覆盖用户真实的安装位置。
 *
 * ── conf 文件格式（实测，三份一致）────────────────────────────────────
 *   JSON 正文 + '\n' + sha256(正文) 的十六进制，无尾换行。
 *   改任何一个字节都必须重算尾部哈希，否则启动器按「文件损坏」处理。
 *
 *   game.conf.dat 是 `[{"k":"v"},{"k":"v"}]` 每项一个键的数组形态；
 *   binding 是 `[{"SilverPalacerPath":"<win 反斜杠路径>","version":1}]`。
 *   注意正反斜杠的差别：binding 用反斜杠（JSON 里双写），game.conf 用正斜杠。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * Windows 常见盘符（从 C 起，A/B 传统软驱位如今不存在，不再列入）。
 * 用它把三个渠道的默认启动器根一次性铺开。
 */
const DRIVE_LETTERS = [
  'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N',
  'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
];

/**
 * 渠道 → 启动器默认安装根（找不到注册表时的兜底；只用于「顺带修一下」）。
 *
 * 铺满全部字母盘符：启动器不一定装在默认的 H/C/D，用户可能装在任意盘。
 * `launcherRootsFor` 会用 `fs.statSync(...).isDirectory()` 过滤掉不存在的目录，
 * 多列不会有副作用，但能覆盖用户装在 E/F/G/I/J 等非默认盘的情形 —— 少了就补不到最后
 * 两份 conf（app.conf / Game 目录 conf），需要靠 `launcherExe` 反推才能兜住。
 */
const CHANNEL_LAUNCHER_ROOTS = {
  official: DRIVE_LETTERS.map((drive) => `${drive}:\\SilverPalaceLauncherCN`),
  bilibili: DRIVE_LETTERS.map((drive) => `${drive}:\\SilverPalaceLauncherBilibili`),
  global: DRIVE_LETTERS.map((drive) => `${drive}:\\SilverPalaceLauncherGlobal`),
};

/** 渠道 → AppData 目录名（启动器自己创建，通常等于它的安装根目录名） */
const CHANNEL_APPDATA_NAMES = {
  official: ['SilverPalaceLauncherCN'],
  /*
   * 只认 B服 自己的目录。不要顺手写 SilverPalaceLauncherCN ——
   * B服的 exe 虽然也叫 SilverPalaceLauncherCN.exe，但它的 AppData 是
   * SilverPalaceLauncherBilibili（实测）。把 B服运行时写进官服的 binding
   * 会让**官服**启动器把 B服运行时当成自己的安装，反而弄坏官服。
   */
  bilibili: ['SilverPalaceLauncherBilibili'],
  global: ['SilverPalaceLauncherGlobal'],
};

const CHANNEL_PLATFORM = {
  official: { platform: 'official', region: 'cn_release' },
  bilibili: { platform: 'bilibili', region: 'cn_release' },
  global: { platform: 'global', region: 'glb_release' },
};

const CLIENT_EXE = 'SilverPalaceClient.exe';

/**
 * 渠道 → 启动器自己会给游戏目录起的名字（`<启动器根>\Game\<这个名字>`）。
 * 实测 B服 是「Silver Palace BiliBili」；官服/国际服按同样的命名习惯兜底，
 * 真名以启动器实际创建出来的为准 —— 只有在 Game 目录整个为空时才用到这里。
 */
const CHANNEL_GAME_DIR_NAMES = {
  official: 'Silver Palace',
  bilibili: 'Silver Palace BiliBili',
  global: 'Silver Palace Global',
};

const sha256 = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

/** 正文 + '\n' + sha256(正文)，和官方写出来的字节完全一致 */
function packConf(body) {
  return Buffer.from(`${body}\n${sha256(body)}`, 'utf8');
}

/** 读回正文（去掉尾部哈希行） */
function readConfBody(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const nl = raw.lastIndexOf('\n');
  return nl >= 0 ? raw.slice(0, nl) : raw;
}

/** 从 conf 正文里抠 SilverPalacerPath */
function pathOfConfBody(body) {
  const m = String(body || '').match(/"SilverPalacerPath"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!m) return '';
  try {
    /* 正文是 JSON 片段，路径里的 \\ 要按 JSON 规则还原成单反斜杠 */
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return m[1];
  }
}

/**
 * 把 `[{"k":"v"},{"k":"v"}]` 形态的正文解析成有序键值对。
 * 解析不了就返回空数组（调用方当作「没有旧值」）。
 */
function parseConfPairs(body) {
  const text = String(body || '').trim();
  if (!text) return [];
  try {
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      for (const key of Object.keys(item)) out.push([key, item[key]]);
    }
    return out;
  } catch {
    return [];
  }
}

/** 我们**有权改写**的字段；其余一律沿用旧值 */
const GAME_CONF_OWNED = new Set([
  'SilverPalacerPath',
  'gamePackagePlatform',
  'gamePackageRegion',
  'gamePackageVersion',
]);

/**
 * 生成 `SDKGamedata\Version\game.conf.dat` 的正文。
 *
 * ⚠️ **关键：`pakRV` / `mainPackageRV` 绝不能清空。**
 *
 * 2026-12-17 实测（`Logs\MainApp\Upload\*.logbackup` 明文日志）：启动器把
 * `baseVersion` 发给服务端，服务端回 `mainPackageRV:"0"` / `pakRV:"0"`，
 * 与本地不一致就判 `updateStrategy.type = FORCE_FULL`、
 * `reason = NEW_INSTALL`、`description = 首次安装，全量下载` —— 于是 1.9GB 全下。
 * 也就是说这两个 RV 是「要不要重下」的直接开关，把它们写成空串等于
 * 每次都主动触发全量下载，比不写这份文件更糟。
 *
 * 所以策略是：**只改我们负责的四个字段，其余（RV / 启动时间 / 安装时间 /
 * 环境）一律沿用旧文件里的值**；旧文件里没有的键才用默认值补上。
 *
 * @param {string} runtimeRoot
 * @param {string} channel
 * @param {string} version
 * @param {string} [previousBody] 旧正文，用来继承 RV 等字段
 */
function gameConfBody(runtimeRoot, channel, version, previousBody = '') {
  const info = CHANNEL_PLATFORM[channel] || CHANNEL_PLATFORM.official;
  const slash = String(runtimeRoot).replace(/\\/g, '/');
  const ver = String(version || '1.0.0.0');
  const today = new Date().toISOString().slice(0, 10);

  const owned = {
    gamePackageVersion: ver,
    gamePackageRegion: info.region,
    SilverPalacerPath: slash,
    gamePackagePlatform: info.platform,
  };

  const pairs = parseConfPairs(previousBody);
  const seen = new Set();
  const out = [];
  for (const [key, value] of pairs) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (GAME_CONF_OWNED.has(key)) {
      out.push([key, owned[key]]);
    } else {
      out.push([key, value]);
    }
  }
  /*
   * 旧文件缺的键按官方顺序补齐（版本 / 环境 / 区域 / pakRV / 启动时间 /
   * 主包 RV / 路径 / 安装时间 / 平台）。顺序不影响解析，但保持一致便于
   * 以后逐字节比对。
   */
  const order = [
    ['gamePackageVersion', () => ver],
    ['gamePackageEnv', () => 'Release'],
    ['gamePackageRegion', () => info.region],
    ['pakRV', () => ''],
    ['GameStartTime', () => ''],
    ['mainPackageRV', () => ''],
    ['SilverPalacerPath', () => slash],
    ['GameInstallTime', () => today],
    ['gamePackagePlatform', () => info.platform],
  ];
  if (!out.length) {
    for (const [key, make] of order) out.push([key, make()]);
  } else {
    for (const [key, make] of order) {
      if (!seen.has(key)) out.push([key, make()]);
    }
  }

  return `[${out.map(([k, v]) => `{${JSON.stringify(k)}:${JSON.stringify(v)}}`).join(',')}]`;
}

function bindingBody(runtimeRoot) {
  const win = String(runtimeRoot).replace(/\//g, '\\');
  return `[{"SilverPalacerPath":${JSON.stringify(win)},"version":1}]`;
}

/** 目录里真的有可执行客户端才算「这个路径有效」 */
function looksInstalled(dir) {
  if (!dir) return false;
  try {
    return fs.existsSync(path.join(dir, CLIENT_EXE));
  } catch {
    return false;
  }
}

/** 原目录被换成 junction 之后，原物改名成这个名字留着（和 endfield 一致） */
const GAME_DIR_BASE_SUFFIX = '.hxl-base';

/**
 * 目录里有没有**任何文件**（递归）。
 *
 * 不能只看 readdirSync 的条目数：官方启动器建出来的
 * `Game\Silver Palace BiliBili` 里面只有一个空的 `SDKGamedata\Version`
 * 目录树，一个文件都没有 —— 那是「壳」，等价于空目录，可以安全换成 junction。
 * 有任何一个文件就说明可能在下到一半，必须保守跳过。
 */
function hasAnyFile(dir, depth = 0) {
  if (depth > 4) return true; /* 太深了当有内容，保守 */
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      if (hasAnyFile(path.join(dir, entry.name), depth + 1)) return true;
    }
  }
  return false;
}

/** 把路径归一成「真实路径 + 小写」用于比较；不存在的路径返回归一后的字面量 */
function realKey(dir) {
  const raw = String(dir || '').trim();
  if (!raw) return '';
  let p = raw;
  try {
    p = fs.realpathSync.native(raw);
  } catch {
    /* 不存在就用字面量 */
  }
  return p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

/**
 * 让 `<启动器根>\Game\<游戏目录>` 这个**目录本身**指到 runtimeRoot。
 *
 * ── 为什么光写 conf 不够（2026-12-17 实测）────────────────────────────
 *
 * 把 AppData 的 game_install_binding.conf.dat 写成 J: 运行时之后，官方启动器
 * 确实认了「已安装」（主按钮从「获取」变成「开始游戏」），但点下去弹：
 *   「未能查找到 SilverPalaceClient.exe 文件，请尝试一键修复」
 *
 * 原因是启动器**不用 binding 里那个路径去找 exe**：它把
 * `<启动器根>\Game\<游戏目录>` 当作安装目录（app.conf.dat / game.conf.dat 里
 * 写的也是这个 H: 路径），只在那儿找 SilverPalaceClient.exe。binding 只影响
 * 「装没装」这个判断，不影响「从哪起」。
 *
 * 而实测这个目录**可以整个是 junction**：把空的 `Silver Palace BiliBili`
 * 改名成 `.hxl-base`，再 mklink /J 指到 J: 运行时，启动器照常识别、
 * 点「开始游戏」直接起客户端并进到登录界面（已验证）。这和
 * endfield-official.js:57 那套「安装目录是 junction，官方全盘接受」是同一个结论。
 *
 * ── 安全边界 ──────────────────────────────────────────────────────
 *
 *   · 目录里**已经有** SilverPalaceClient.exe → 一律不碰（那是用户真装的，
 *     官服 42GB 那份就在这种目录里）。
 *   · 已经是指向 runtimeRoot 的 junction → 什么都不做。
 *   · 目录非空但没客户端 → 也不碰（可能是下到一半，动它会毁掉进度）。
 *   · 只有「不存在」或「空目录」才换成 junction。
 *
 * @param {string} launcherRoot 启动器根（含 Game 子目录的那层）
 * @param {string} runtimeRoot  硬链接运行时根
 * @param {(line: string) => void} [onLog]
 * @param {string} [channel]    渠道；调用方已知就传，比从路径名猜可靠
 * @returns {{ok:boolean, action:string, path:string, reason?:string}}
 */
function ensureGameDirLink(launcherRoot, runtimeRoot, onLog = () => {}, channel = '') {
  const root = String(launcherRoot || '').trim();
  const runtime = String(runtimeRoot || '').trim();
  if (!root || !runtime) return { ok: false, action: 'skip', path: '', reason: '参数为空' };
  if (process.platform !== 'win32') return { ok: false, action: 'skip', path: '', reason: '非 Windows' };

  const gameRoot = path.join(root, 'Game');
  let names = [];
  try {
    names = fs.readdirSync(gameRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      /* 我们自己改名出来的 `.hxl-base` 备份不算候选，别把它当安装目录 */
      .filter((d) => !d.name.toLowerCase().endsWith(GAME_DIR_BASE_SUFFIX))
      .map((d) => d.name);
  } catch {
    return { ok: false, action: 'skip', path: '', reason: '没有 Game 目录' };
  }

  /* 优先挑「已经指向我们运行时」或「空的/不存在的」那个；有真实安装就整体放弃 */
  const runtimeKey = realKey(runtime);
  let targetName = '';
  let targetKind = '';
  for (const name of names) {
    const dir = path.join(gameRoot, name);
    if (realKey(dir) === runtimeKey) {
      targetName = name;
      targetKind = 'already';
      break;
    }
    if (looksInstalled(dir)) {
      /* 真安装，绝不碰 */
      return { ok: false, action: 'skip', path: dir, reason: '该目录已有真实客户端' };
    }
    if (!targetName) {
      targetName = name;
      targetKind = hasAnyFile(dir) ? 'nonempty' : 'empty';
    }
  }

  if (!targetName) {
    /*
     * Game 目录整个是空的：启动器从没在这台机器上装过这个渠道。
     * 这时候按渠道默认名造一个 —— 名字必须和启动器自己会用的那个一致，
     * 否则它还是找不到。
     *
     * 渠道优先用调用方传进来的；只有没传时才从路径名猜（路径名不一定
     * 含 "bilibili" 之类关键字，猜错就白建一个名字不对的目录）。
     */
    const ch = String(channel || '').trim().toLowerCase() || channelOfRoot(root);
    const fallback = CHANNEL_GAME_DIR_NAMES[ch] || '';
    if (!fallback) return { ok: false, action: 'skip', path: '', reason: 'Game 目录为空且无默认名' };
    targetName = fallback;
    targetKind = 'missing';
  }

  const dir = path.join(gameRoot, targetName);

  if (targetKind === 'already') {
    return { ok: true, action: 'already', path: dir };
  }
  if (targetKind === 'nonempty') {
    /* 非空但没有客户端：可能在下到一半，别动 */
    return { ok: false, action: 'skip', path: dir, reason: '目录非空但没有客户端，保守跳过' };
  }

  try {
    if (targetKind === 'empty') {
      /* 空目录：先改名留底（里面可能就一个空 SDKGamedata），再建 junction */
      const bak = `${dir}${GAME_DIR_BASE_SUFFIX}`;
      try {
        fs.rmSync(bak, { recursive: true, force: true });
      } catch {
        /* 清不掉就算了，下面 rename 会报错 */
      }
      fs.renameSync(dir, bak);
      onLog(`[silver] 已把空目录改名为 ${path.basename(bak)}`);
    }
    fs.symlinkSync(runtime, dir, 'junction');
    onLog(`[silver] 已建 junction ${dir} → ${runtime}`);
    return { ok: true, action: 'linked', path: dir };
  } catch (error) {
    onLog(`[silver] 建 junction ${dir} 失败：${error.message}`);
    return { ok: false, action: 'error', path: dir, reason: error.message };
  }
}

/** 从启动器根路径反推渠道（用于 Game 目录为空时的兜底命名） */
function channelOfRoot(root) {
  const low = String(root || '').toLowerCase();
  for (const [channel, roots] of Object.entries(CHANNEL_LAUNCHER_ROOTS)) {
    if (roots.some((r) => r.toLowerCase() === low)) return channel;
  }
  if (low.includes('bilibili')) return 'bilibili';
  if (low.includes('global')) return 'global';
  return 'official';
}

/**
 * 读盘上真实的游戏版本（不联网、不看清单）。
 *
 * 优先级照抄 silver-packages.readLocalVersion 的思路，但那个函数是给
 * 「已知游戏目录」用的，这里只需要版本串，所以单独写一份轻量的：
 *   Saved\Version\Version.txt  →  Saved\BasePakState\basepaks.txt 的 BaseVersion
 * 两处都没有就返回 ''（调用方退回清单快照）。
 */
function readLocalVersion(root) {
  const base = path.join(String(root || ''), 'SilverPalace', 'Saved');
  try {
    const v = fs.readFileSync(path.join(base, 'Version', 'Version.txt'), 'utf8').trim();
    if (v) return v;
  } catch {
    /* 没有就往下 */
  }
  try {
    const paks = fs.readFileSync(path.join(base, 'BasePakState', 'basepaks.txt'), 'utf8');
    const m = paks.match(/^BaseVersion:\s*(\S+)/m);
    if (m && m[1]) return m[1].trim();
  } catch {
    /* 没有就往下 */
  }
  return '';
}

/** 写入（内容相同则跳过）；返回是否真的改了盘 */
function writeConf(file, body) {
  const buf = packConf(body);
  try {
    if (fs.readFileSync(file).equals(buf)) return false;
  } catch {
    /* 不存在或读不了，直接写 */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return true;
}

function appDataRoots() {
  const roaming = process.env.APPDATA || '';
  const local = process.env.LOCALAPPDATA || '';
  return [roaming, local].filter(Boolean);
}

/** 找该渠道启动器根：优先用调用方给的 exe 反推，再退回常见盘符 */
function launcherRootsFor(channel, launcherExe) {
  const roots = [];
  const push = (dir) => {
    const v = String(dir || '').trim();
    if (!v) return;
    if (!roots.some((x) => x.toLowerCase() === v.toLowerCase())) roots.push(v);
  };
  if (launcherExe) {
    /* <根>\<版本号>\SilverPalaceLauncher*.exe → 往上两层；若 exe 直接在根下则往上一层 */
    const exeDir = path.dirname(String(launcherExe));
    const rootDir = /^\d+(?:\.\d+)+$/.test(path.basename(exeDir)) ? path.dirname(exeDir) : exeDir;
    push(rootDir);
  }
  for (const dir of CHANNEL_LAUNCHER_ROOTS[channel] || []) push(dir);
  return roots.filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

/** <启动器根>\<版本号>\ 下所有 app.conf.dat */
function appConfsUnder(root) {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+(?:\.\d+)+$/.test(name)) continue;
    const file = path.join(root, name, 'app.conf.dat');
    try {
      if (fs.statSync(file).isFile()) out.push(file);
    } catch {
      /* 没有这份 */
    }
  }
  return out;
}

/** <启动器根>\Game\<游戏目录>\SDKGamedata\Version\game.conf.dat */
function launcherGameConfs(root) {
  const out = [];
  const gameRoot = path.join(root, 'Game');
  let names = [];
  try {
    names = fs.readdirSync(gameRoot);
  } catch {
    return out;
  }
  for (const name of names) {
    /*
     * 跳过我们自己改名出来的备份目录（`<原名>.hxl-base`）。
     * 那是 ensureGameDirLink 留的底，不属于启动器的安装位置；
     * 往里写 conf 既没意义，还可能把用户想保留的原件改掉。
     */
    if (name.toLowerCase().endsWith(GAME_DIR_BASE_SUFFIX)) continue;
    const file = path.join(gameRoot, name, 'SDKGamedata', 'Version', 'game.conf.dat');
    try {
      if (fs.statSync(file).isFile()) out.push(file);
    } catch {
      /* 没有这份 */
    }
  }
  return out;
}

/**
 * 把三份 conf 全部指向 runtimeRoot。
 *
 * 只补「空 / 指向不存在的客户端」的，已有有效路径一律跳过 —— 和蓝原
 * ensureInstallRegistry 的策略一致，避免把用户真正的安装位置改坏。
 *
 * @param {string} channel      official / bilibili / global
 * @param {string} runtimeRoot  硬链接运行时根（必须已有 SilverPalaceClient.exe）
 * @param {object} [options]
 * @param {string} [options.launcherExe] 已知的启动器 exe，用来反推启动器根
 * @param {string} [options.version]     gamePackageVersion，默认读清单快照
 * @param {(line: string) => void} [options.onLog]
 * @returns {{ touched: boolean, written: string[], skipped: string[], reason?: string }}
 */
function ensureSilverInstallBinding(channel, runtimeRoot, options = {}) {
  const ch = String(channel || 'official').toLowerCase();
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
  const root = String(runtimeRoot || '').trim();
  const written = [];
  const skipped = [];

  if (!root) return { touched: false, written, skipped, reason: '没有运行时目录' };
  if (!looksInstalled(root)) {
    /*
     * 目录里没有客户端时千万别写：官方启动器会认为「装了个坏的」，
     * 直接进修复/重下流程，比不写更糟（蓝原那边踩过同样的坑）。
     */
    onLog(`[silver] 未补写安装绑定：${root} 里没有 ${CLIENT_EXE}`);
    return { touched: false, written, skipped, reason: '运行时不完整' };
  }

  let version = String(options.version || '').trim();
  if (!version) {
    /*
     * 版本号一定要读**盘上真实的**，不能用清单快照 —— 实测清单里写的是
     * 1.0.0.0，而真机装的是 1.0.0.28。写成 1.0.0.0 会让启动器以为
     * 「落后 28 个补丁」，直接进更新流程，比不写更糟。
     */
    version = readLocalVersion(root);
  }
  if (!version) {
    try {
      version = String(require('./silver-packages').snapshotOf(ch).version || '1.0.0.0');
    } catch {
      version = '1.0.0.0';
    }
  }

  /*
   * ① 运行时自己的 game.conf.dat
   *
   * **只在文件已存在时更新，绝不新建。** 实测官服那份 42GB 的真实安装里
   * 根本没有 SDKGamedata\Version\game.conf.dat（整个 SDKGamedata 只有
   * Version 空目录）—— 说明官方渠道不靠这份文件判安装，凭空造一份反而可能
   * 让客户端认为「这是启动器装的、该走修复流程」。B服 的这份是 B服启动器
   * 自己写的，存在就说明它认这条路，此时把路径纠正过来才有意义。
   */
  const runtimeConf = path.join(root, 'SDKGamedata', 'Version', 'game.conf.dat');
  try {
    if (fs.existsSync(runtimeConf)) {
      const prevBody = readConfBody(runtimeConf);
      const prevPath = pathOfConfBody(prevBody);
      /*
       * 已经指向同一份真实目录就别动。
       *
       * Game 目录变成 junction 之后，启动器会把这里写成
       * `H:\...\Game\Silver Palace BiliBili`（它眼里的安装位置），而它的
       * realpath 正是 root。此时若按字面量改写回 `J:\...`，下一次启动器
       * 又改回去 —— 两份文件来回翻烧饼，每次都重算哈希、都算「改动」。
       * 按 realpath 判等才是「指向同一处」的正确判断。
       */
      if (prevPath && realKey(prevPath) === realKey(root)) {
        skipped.push(runtimeConf);
      } else {
        const changed = writeConf(runtimeConf, gameConfBody(root, ch, version, prevBody));
        (changed ? written : skipped).push(runtimeConf);
        if (changed) onLog(`[silver] 已写 ${runtimeConf}（原值「${prevPath}」→ ${root}）`);
      }
    } else {
      skipped.push(runtimeConf);
    }
  } catch (error) {
    onLog(`[silver] 写 ${runtimeConf} 失败：${error.message}`);
  }

  /* ② AppData 里的安装绑定 —— 最高优先级，「空了就拒绝下载」就是它 */
  for (const base of appDataRoots()) {
    for (const name of CHANNEL_APPDATA_NAMES[ch] || []) {
      const dir = path.join(base, name);
      let exists = false;
      try {
        exists = fs.statSync(dir).isDirectory();
      } catch {
        exists = false;
      }
      /* 目录不存在说明该渠道启动器从没在这台机器上跑过，不必凭空造 */
      if (!exists) continue;
      const file = path.join(dir, 'game_install_binding.conf.dat');
      let current = '';
      try {
        current = pathOfConfBody(readConfBody(file));
      } catch {
        current = '';
      }
      if (looksInstalled(current)) {
        skipped.push(file);
        continue;
      }
      try {
        const changed = writeConf(file, bindingBody(root));
        (changed ? written : skipped).push(file);
        if (changed) onLog(`[silver] 已写安装绑定 ${file}（原值「${current}」→ ${root}）`);
      } catch (error) {
        onLog(`[silver] 写 ${file} 失败：${error.message}`);
      }
    }
  }

  /* ③ 启动器根下的 app.conf.dat 与 Game 目录 conf */
  const links = [];
  for (const launcherRoot of launcherRootsFor(ch, options.launcherExe)) {
    /*
     * ③-0 先把 `<根>\Game\<游戏目录>` 指到运行时（junction）。
     *
     * 这一步才是让「开始游戏」真能起客户端的**关键**：conf 只决定启动器
     * 「认为装没装」，启动器真正去找 SilverPalaceClient.exe 的地方是
     * 这个目录。不做这步，按钮会变成「开始游戏」但点下去弹
     * 「未能查找到 SilverPalaceClient.exe」（2026-12-17 实测）。
     */
    const link = ensureGameDirLink(launcherRoot, root, onLog, ch);
    links.push(link);

    for (const file of appConfsUnder(launcherRoot)) {
      let current = '';
      try {
        current = pathOfConfBody(readConfBody(file));
      } catch {
        current = '';
      }
      if (looksInstalled(current)) {
        skipped.push(file);
        continue;
      }
      try {
        /*
         * app.conf.dat 还有 lang / ResourceDirName 等字段，不能整份重写。
         * 只替换路径字段，其余原样保留（含尾部哈希重算）。
         */
        const body = readConfBody(file);
        const next = /"SilverPalacerPath"\s*:\s*"(?:[^"\\]|\\.)*"/.test(body)
          ? body.replace(
              /"SilverPalacerPath"\s*:\s*"(?:[^"\\]|\\.)*"/,
              `"SilverPalacerPath":${JSON.stringify(String(root).replace(/\\/g, '/'))}`
            )
          : body;
        const changed = writeConf(file, next);
        (changed ? written : skipped).push(file);
        if (changed) onLog(`[silver] 已写 ${file}（原值「${current}」→ ${root}）`);
      } catch (error) {
        onLog(`[silver] 写 ${file} 失败：${error.message}`);
      }
    }
    for (const file of launcherGameConfs(launcherRoot)) {
      let current = '';
      let prevBody = '';
      try {
        prevBody = readConfBody(file);
        current = pathOfConfBody(prevBody);
      } catch {
        current = '';
      }
      if (looksInstalled(current)) {
        skipped.push(file);
        continue;
      }
      /*
       * Game 目录已经是指向运行时的 junction 时，这里扫到的其实就是
       * 上面 ① 那份文件的另一个路径（同一个 inode）。realpath 去重，
       * 免得同一个文件被写两遍、日志里出现两条。
       */
      const key = realKey(file);
      if (key && realKey(path.join(root, 'SDKGamedata', 'Version', 'game.conf.dat')) === key) {
        skipped.push(file);
        continue;
      }
      try {
        const changed = writeConf(file, gameConfBody(root, ch, version, prevBody));
        (changed ? written : skipped).push(file);
        if (changed) onLog(`[silver] 已写 ${file}`);
      } catch (error) {
        onLog(`[silver] 写 ${file} 失败：${error.message}`);
      }
    }
  }

  return { touched: written.length > 0, written, skipped, links };
}

module.exports = {
  ensureSilverInstallBinding,
  /* 下面几个导出给单测和排障脚本用 */
  packConf,
  readConfBody,
  pathOfConfBody,
  gameConfBody,
  bindingBody,
  looksInstalled,
  launcherRootsFor,
  readLocalVersion,
  ensureGameDirLink,
  CHANNEL_GAME_DIR_NAMES,
};
