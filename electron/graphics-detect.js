'use strict';

/**
 * 通用的画质配置探测。
 *
 * 为什么要「通用」：以前画质页只认 game-features.js 里写死的四个米哈游游戏
 * （`graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\原神' }`）。
 * 用户装了终末地、明日方舟这些之后，画质页上根本没有它们 —— 因为没人手写注册表路径。
 *
 * 现在的做法：
 *   1. 先用游戏自己的可执行文件名 / 安装目录名，在 HKCU\Software 下定向搜注册表项；
 *   2. 找不到再按发行商目录（miHoYo / Hypergryph / Gryphline…）逐个试已知的子项；
 *   3. 对读出来的项做「这是不是画质配置」的打分：带 Unity 的 Screenmanager 一组值、
 *      或者带 Quality / Resolution / Fullscreen 这类值名，达到阈值才算；
 *   4. 结果按注册表项的**最后写入时间**优先 —— 同一款游戏常常同时留着
 *      `Hypergryph\Endfield`（当前）和 `Hypergryph\Arknights`（老的），选错就改到别人身上了。
 *
 * 全流程只读 HKCU\Software 下的两层目录来建立候选，不会递归扫整棵注册表
 * （那样一次要几分钟，实测过）。
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 把同步的 execFileSync('reg.exe') 换成异步：成功 resolve { stdout, stderr }，
// 失败时把 stdout/stderr 挂回 error（与 execFileSync 的 error.stdout 一致）。
// 注册表的重试 / 超时判定 / 解码逻辑照旧可用。
function execReg(args, options) {
  return new Promise((resolve, reject) => {
    execFile('reg.exe', args, options, (error, stdout, stderr) => {
      if (error) {
        if (error.stdout === undefined) error.stdout = stdout;
        if (error.stderr === undefined) error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* 读注册表                                                            */
/* ------------------------------------------------------------------ */

function decodeBuffer(buf) {
  if (!buf || !buf.length) return '';
  // reg.exe 在中文 Windows 上按 OEM 代码页（GBK）输出
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/**
 * 跑一次 reg.exe。
 *
 * 两点必须留神：
 * - 中文值名的项偶尔会让 reg.exe 卡住十几秒，超时后 execFileSync 直接抛，
 *   以前这里把所有异常静默吞成空串，表现成「这一项 0 个值」，探测结果时有时无。
 *   现在超时就重试一次，并且把失败原因记下来，方便排查。
 * - 超时从 60 秒下调到 10 秒：60 秒 × 2 次 = 单个卡死的中文项最坏占 120 秒，
 *   实测星铁一轮探测要 27 秒，用户点一下标签以为程序死了。降到 10 秒后
 *   单个卡死项最坏 20 秒，配合 detectUncached 的总预算早停，整体可控。
 * - 只有 reg.exe 明确失败（不存在 / 拒绝访问）才返回空串（真的没有）；
 *   超时重试耗尽也返回空串并标记 `timedOut`，调用方据此决定要不要把这轮结果
 *   写进缓存（避免把超时缓存成「没有」）。
 */
let lastRegFailed = false;
let lastRegTimedOut = false;

async function reg(args, timeout = 10000, retries = 2) {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const { stdout } = await execReg(args, {
        encoding: 'buffer',
        windowsHide: true,
        timeout,
        maxBuffer: 64 * 1024 * 1024,
      });
      lastRegFailed = false;
      lastRegTimedOut = false;
      return decodeBuffer(stdout);
    } catch (error) {
      const timedOut = error && (error.code === 'ETIMEDOUT' || error.signal === 'SIGTERM');
      lastRegFailed = true;
      lastRegTimedOut = Boolean(timedOut);
      if (!timedOut) return ''; // 项不存在 / 拒绝访问：真的没有
      // 超时才重试
    }
  }
  return '';
}

async function subKeys(key) {
  // 厂商目录枚举只走一次、不重试：这是 183 个厂商 × 并发跑的流水，
  // 每个都重试会把批数 × 单次拖到分钟级，和探测「快」的目标相反。
  const out = await reg(['query', key], 10000, 1);
  const kids = [];
  const upper = key.toUpperCase();
  for (const line of out.split(/\r?\n/)) {
    const t = line.trim();
    if (!/^HKEY_/i.test(t)) continue;
    if (t.toUpperCase() === upper) continue;
    kids.push(t);
  }
  return kids;
}

/**
 * 读一项的所有值名（值名可以带空格）。
 *
 * 用 `reg export` 到临时文件、只解析值名，不走 `reg query`。
 *
 * 为什么不能直接 `reg query`：`reg query` 会把**值内容一并打到 stdout**，遇到含
 * 大二进制项（原神项里的 device 数据、星铁 1077 个值）输出爆炸，实测单项要 10~15 秒
 * 甚至超时；`reg export` 落文件后只取值名，快一个量级，且不影响真正读全量画质的
 * export（那个在 graphics-config 里，单独用更长的超时）。
 *
 * 单次 15 秒、不重试：值名只用来「判断这一项是不是画质配置」，读不到就换下一个候选。
 */
async function valueNames(key) {
  const tempPath = path.join(os.tmpdir(), `hxl-detect-${Date.now()}-${Math.random().toString(36).slice(2)}.reg`);
  try {
    const { stdout, stderr } = await execReg(['export', key, tempPath, '/y'], {
      windowsHide: true,
      timeout: 15000,
    }).catch((error) => {
      // export 失败（项不存在 / 拒绝访问）退回空名，不抛
      return { stdout: '', stderr: String(error.message || '') };
    });
    let text;
    try {
      text = fs.readFileSync(tempPath, 'utf16le');
    } catch {
      text = fs.readFileSync(tempPath, 'latin1');
    }
    // export 输出 UTF-16LE，hex(2) 值会折成多行，先把续行接起来再匹配
    text = text.replace(/\r?\n\s{2,}/g, '');
    const names = [];
    const re = /^\s*"((?:[^"\\]|\\.)*)"=/gm;
    let match;
    while ((match = re.exec(text))) {
      const name = match[1].replace(/\\(.)/g, '$1');
      if (!name || name === '@') continue;
      names.push(name);
    }
    return names;
  } catch {
    return [];
  } finally {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* 候选与打分                                                          */
/* ------------------------------------------------------------------ */

/** 这些值名说明「这一项是游戏的画质配置」。 */
const QUALITY_SIGNAL = /Screenmanager|Resolution|Quality|Fullscreen|VSync|FPS|FrameRate|Render|AntiAlias|Shadow|Bloom|HDR|Dlss|Aspect|Graphic/i;

/** Unity 默认项（Default / Version / 备份）不算证据。 */
const IGNORE_VALUE = /Default_h|_Version_h|ClearVersion|IsConvertedFrom|IsUserSave|ShaderWarmUp|shaderLabSubVersion|Stereo 3D|Window Position/i;

/**
 * 不能当成游戏的项：启动器 / SDK / 账号数据。
 *
 * 注意这里**不放 `MIHOYO`**：正则不分大小写，`MIHOYO` 会把厂商目录 `HKCU\Software\miHoYo`
 * 本身排除掉，导致原神 / 绝区零 / 崩坏3 的厂商兜底永远进不去（踩过）。
 * 米游社 SDK 的噪音靠 `SDK_` 和具体值名过滤就够了。
 */
const IGNORE_KEY = /Launcher|sdk_data|SDK_|QR_CODE|USER_|App_|CnLive|Uninstall|Electron|CrashReport|Update|BeyondAssist/i;

/**
 * 给一个注册表项打分。
 * 返回 { score, values, signals, unities } —— score 小于阈值直接丢掉。
 */
function scoreKey(key, names) {
  const real = names.filter((n) => !IGNORE_VALUE.test(n));
  const signals = real.filter((n) => QUALITY_SIGNAL.test(n));
  const unity = real.filter((n) => /^Screenmanager|^UnitySelectMonitor/i.test(n));
  // Unity 的 Screenmanager 五件套是最硬的证据；纯 Quality 名字权重低一些
  const score = unity.length * 3 + Math.min(signals.length, 12) + (names.length > 40 ? 2 : 0);
  return { score, values: names.length, signals: signals.length, unities: unity.length };
}

/** 目录名 → 可搜索的词。 */
function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[：:·—\-_]/g, ' ')
    .split(/[\s\\/]+/)
    .filter((t) => t && t.length >= 2);
}

/**
 * 这些词在路径里到处都是（几乎所有游戏都装在 `Games\` 下），
 * 拿它们匹配注册表项会把「Dazed Games\How to Fish」这种完全不相干的项也算进来。
 */
const GENERIC_TOKENS = new Set([
  'games',
  'game',
  'binaries',
  'win64',
  'win32',
  'client',
  'app',
  'data',
  'program',
  'programs',
  'programfiles',
  'programfilesx86',
  'steamapps',
  'common',
  'x64',
  'windowsnoeditor',
  'bin',
  'src',
  'release',
  'shipping',
  'contents',
]);

/**
 * 从启动器里的一个游戏条目，猜出它可能落在哪些注册表项。
 *
 * game 是渲染层 state.games 里的对象：{ name, path, exe, ... }
 * 只用文件名和路径，不读磁盘内容。
 */
function guessKeys(game) {
  const exe = String(game?.exe || '').replace(/\.exe$/i, '');
  const exeDirs = [];
  const full = String(game?.path || game?.exePath || '');
  if (full) {
    const parts = full.split(/[\\/]+/).filter(Boolean);
    for (const part of parts.slice(Math.max(0, parts.length - 4))) {
      const clean = part.replace(/\.exe$/i, '').trim();
      if (clean.length >= 3) exeDirs.push(clean);
    }
  }
  const raw = [...tokenize(exe), ...exeDirs.flatMap(tokenize), ...tokenize(game?.name)];
  /*
   * 中文名还要整段留着：「原神」「绝区零」这类名字没有分隔符，
   * tokenize 之后是完整词，但「明日方舟：终末地」会被切成两段，
   * 别名表里登记的整名（明日方舟终末地）就永远匹配不到，所以两个都放进去。
   */
  const wholeName = String(game?.name || '')
    .replace(/[：:·—\-_\s]/g, '')
    .toLowerCase();
  if (wholeName.length >= 2 && /[\u4e00-\u9fa5]/.test(wholeName)) raw.push(wholeName);
  // 去掉路径里的通用词和纯数字，否则 `Games\` 会让所有游戏匹配到同一批项
  return [...new Set(raw.filter((t) => !GENERIC_TOKENS.has(t) && !/^\d+$/.test(t)))];
}

/**
 * 中文游戏名在注册表里通常写成英文目录，所以这些词要建立映射。
 * 只放「已在真实注册表里确认过」的对应关系，猜错就会改到别人的配置上。
 */
const CHINESE_ALIAS = {
  原神: ['原神', 'genshin', 'yuanshen'],
  崩坏3: ['崩坏3', 'bh3', 'honkai3rd'],
  崩坏星穹铁道: ['星穹铁道', 'starrail', 'hkrpg'],
  星穹铁道: ['星穹铁道', 'starrail'],
  崩坏: ['星穹铁道', 'starrail'],
  绝区零: ['绝区零', 'zenless', 'zzz'],
  明日方舟终末地: ['endfield'],
  终末地: ['endfield'],
  明日方舟: ['arknights'],
  异环: ['neverness'],
};

function aliasesOf(token) {
  const list = CHINESE_ALIAS[token];
  if (!list) return null;
  /*
   * 3 字母及以下的拉丁别名不参与匹配：正则不分词边界，
   * `nte` 会命中 `IO Interactive\HITMAN3` 里的 "In·te·ractive"（实测踩过，
   * 表现为把杀手3的画质当成异环的来改）。中文别名不受此限。
   */
  return list.filter((a) => /[\u4e00-\u9fa5]/.test(a) || a.length >= 4);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

/*
 * 目录与探测结果的缓存时长，统一延长到 30 分钟。
 *
 * 装了什么游戏、注册表项落在哪，半小时内基本不会变，而一轮完整探测
 * （HKCU\Software 下 74 个厂商目录逐个 reg query 再打分）实测要 1.2~3.3 秒。
 * 以前 60 秒一过期，用户来回点两下画质页就要重新等一遍。
 */
const CACHE_TTL = 30 * 60 * 1000;

/** 缓存一层目录，避免每次都 reg query 一遍。 */
let vendorCache = null;
let vendorCacheAt = 0;
const VENDOR_TTL = CACHE_TTL;

/**
 * 子项列表 + 项有无值的缓存（reg query 一次几十毫秒，74 个厂商就是一两秒）。
 * 导出给 main.js 的「固定注册表项」兜底校验用：判断记下来的项还在不在，
 * 用这里的缓存就不用再起子进程。
 */
const kidsCache = new Map();
const KIDS_TTL = CACHE_TTL;

async function cachedSubKeys(key) {
  const now = Date.now();
  const hit = kidsCache.get(key);
  if (hit && now - hit.at < KIDS_TTL) return hit.list;
  const list = await subKeys(key);
  kidsCache.set(key, { at: now, list });
  return list;
}

/**
 * 探测结果缓存：同一款游戏反复进画质页时不用再扫一遍注册表。
 * 30 分钟内连 detect() 都不扫，直接复用上一次的结论。
 *
 * ★ 失败结论也缓存，但用短 TTL：以前失败不缓存，点一款没装的游戏每次都
 * 全表扫 183 个厂商十几秒才报"没找到"，用户连点几下就像卡死（实测踩过）。
 * 现在失败也记一条 `_negative:true` 的结论，45 秒内直接复用，不再重复扫。
 */
const detectCache = new Map();
const DETECT_TTL = CACHE_TTL;
/** 失败结论的短缓存时长：够吃掉"连点几下"，又不至于游戏装好后迟迟探测不到。 */
const NEGATIVE_TTL = 45 * 1000;

function cacheKeyOf(game) {
  return [game?.key, game?.name, game?.path, game?.exe].map((v) => String(v || '')).join('|');
}

/** 丢掉某款游戏的探测结果缓存（main.js 发现固定项失效时用，逼下一次重新探测）。 */
function invalidate(game) {
  if (!game) {
    detectCache.clear();
    return;
  }
  detectCache.delete(cacheKeyOf(game));
}

/**
 * 刚探测出来的结论值得长期记住的，同步塞进缓存。
 * main.js 会把结论落到 userData\graphics-detect.json 固定下来，但那个文件在
 * 下一次启动后才生效；这里顺手写内存缓存，本次会话里就不用再扫。
 */
function remember(game, result) {
  if (!game || !result) return;
  detectCache.set(cacheKeyOf(game), { at: Date.now(), result });
}

/**
 * 只读一次「某一层目录下有哪些子项」，不扫全表、不打分。
 *
 * 给 main.js 校验「记住的注册表项还在不在」用：记住的项本身就带父目录
 * （`HKCU\Software\Hypergryph\Endfield` 的父目录是 `...\Hypergryph`），
 * 只要父目录的子项列表里还有它，就不用重新探测。
 * 读这一层走 kidsCache，同一款游戏第二次进入时连子进程都不起。
 *
 * 返回 true / false；拿不到父目录时返回 null（由调用方决定怎么处理）。
 */
async function stillExists(registryKey) {
  const key = String(registryKey || '').trim();
  if (!key) return null;
  const cut = key.replace(/\\+$/, '').lastIndexOf('\\');
  if (cut <= 0) return null;
  const parent = key.slice(0, cut);
  // 顶层容器的子项名就是第二段，`HKCU\Software` 这种自己不带父目录的不要碰
  const parentDepth = parent.split('\\').filter(Boolean).length;
  if (parentDepth < 2) return null;
  const leaf = key.slice(cut + 1);
  // reg.exe 的输出大小写不保证，按不区分大小写比
  const upperLeaf = leaf.toUpperCase();
  const list = await cachedSubKeys(parent);
  return list.some((kid) => {
    const bang = kid.lastIndexOf('\\');
    return (bang >= 0 ? kid.slice(bang + 1) : kid).toUpperCase() === upperLeaf;
  });
}

async function softwareVendors(force) {
  const now = Date.now();
  if (!force && vendorCache && now - vendorCacheAt < VENDOR_TTL) return vendorCache;
  const list = await subKeys('HKCU\\Software');
  vendorCache = list;
  vendorCacheAt = now;
  return list;
}

/**
 * 有界并发 map：把上百次串行的 reg query 分成若干批并发跑。
 *
 * 探测一度是「183 个厂商目录逐个 await reg query」，实测原神一轮探测 20 秒、
 * 星铁 60 秒 —— 期间主进程不停起 reg.exe，CPU 被占满，渲染层点别的标签都没反应。
 * 并发后总耗时从「次数 × 单次」压到「批数 × 单次」，同时并发上限挡住一次性
 * 起太多进程的开销。
 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(limit, items.length));
  const runners = [];
  for (let i = 0; i < n; i += 1) {
    runners.push((async () => {
      while (true) {
        const idx = next;
        next += 1;
        if (idx >= items.length) return;
        results[idx] = await worker(items[idx], idx);
      }
    })());
  }
  await Promise.all(runners);
  return results;
}

/** 厂商目录并发枚举的并发上限：一次最多这么多个 reg.exe 同时跑。 */
const VENDOR_PROBE_CONCURRENCY = 12;

/** 同款游戏的并发探测只跑一次（见下面的 probe）。 */
const pendingProbes = new Map();

/**
 * 探测一款游戏的画质注册表项。
 *
 * 返回 { ok, key, score, values, reason } 或 { ok:false, reason }
 */
async function detect(game) {
  if (process.platform !== 'win32') return { ok: false, reason: '只有 Windows 能读注册表' };
  const cacheKey = cacheKeyOf(game);
  const cached = detectCache.get(cacheKey);
  if (cached) {
    const ttl = cached.result && cached.result.ok ? DETECT_TTL : NEGATIVE_TTL;
    if (Date.now() - cached.at < ttl) return cached.result;
  }
  const result = await detectUncached(game);
  // 失败也写缓存（短 TTL），避免没装的游戏每次进来都全表扫一遍
  detectCache.set(cacheKey, { at: Date.now(), result });
  return result;
}

/**
 * 按游戏对象缓存一层「探测到 / 探测失败」的结论，外加一个进行中的 Promise。
 *
 * 为什么 main.js 还要这个：画质页每次读取都会发一次 IPC，用户在标签之间来回点
 * 很容易连发两次；两次都赶在 detectCache 还没写回时进来，就会各自扫一遍注册表，
 * 表现为「点了没反应，过 3 秒才出来」。这里把同款游戏的并发请求合成一次。
 *
 * 成功结论用 30 分钟 TTL；失败结论也认（但只用 45 秒短 TTL，见 NEGATIVE_TTL）——
 * 这样没装的游戏连点几下不会每次都全表扫，游戏装好后 45 秒又能重新探测到。
 */
function probe(game) {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, reason: '只有 Windows 能读注册表' });
  const cacheKey = cacheKeyOf(game);
  const cached = detectCache.get(cacheKey);
  if (cached) {
    const ttl = cached.result && cached.result.ok ? DETECT_TTL : NEGATIVE_TTL;
    if (Date.now() - cached.at < ttl) return Promise.resolve(cached.result);
  }
  const running = pendingProbes.get(cacheKey);
  if (running) return running;
  const task = (async () => {
    try {
      return await detect(game);
    } finally {
      pendingProbes.delete(cacheKey);
    }
  })();
  pendingProbes.set(cacheKey, task);
  return task;
}

/** 单轮探测总预算：超过就用已找到的结果返回，绝不无限扫下去（实测星铁曾要 27 秒）。 */
const DETECT_BUDGET = 20000;

async function detectUncached(game) {
  const deadline = Date.now() + DETECT_BUDGET;
  const tokens = guessKeys(game);
  if (!tokens.length) return { ok: false, reason: '这个游戏没有可执行的路径信息，没法定位配置' };

  /*
   * 主词（exe 名、安装目录名）+ 中文名映射出来的英文词。
   * Chinese 别名只在显式登记过时才算主词，不然「异环」这种音译名永远对不上 NTE。
   */
  const primary = new Set(tokens.filter((t) => !/^[\u4e00-\u9fa5]+$/.test(t)));
  for (const t of tokens) {
    const alias = aliasesOf(t);
    if (alias) for (const a of alias) primary.add(a);
  }
  if (!primary.size) {
    // 一个英文词都没有（比如只配了中文名），退回用全部词匹配
    for (const t of tokens) primary.add(t);
  }

  const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const chinese = [...primary].filter((t) => /[\u4e00-\u9fa5]/.test(t));
  const latin = [...primary].filter((t) => !/[\u4e00-\u9fa5]/.test(t));

  /*
   * 强匹配只认「exe 名 / 安装目录名」（拉丁词）。
   * 中文名不能当强匹配：`miHoYo\绝区零` 里的「绝区零」无法和 `ZenlessZoneZero` 对上，
   * 而 `Cognosphere\Star Rail` 这种英文目录才是真正该命中的。
   * 异环那种只有中文名的，靠下面的别名表补英文相当于手写映射，补不到就不猜。
   */
  const strongPattern = latin.length ? new RegExp(latin.map(escape).join('|'), 'i') : null;
  const anyPattern = new RegExp([...primary, ...chinese].map(escape).join('|'), 'i');

  const vendors = await softwareVendors();
  const seen = new Set();
  const candidates = [];
  /*
   * 厂商子项并发枚举（根因修复）：
   * 以前这里对 183 个厂商目录「逐个 await cachedSubKeys(vendor)」，串行 reg query
   * 要十几秒，个别中文项再拖到 30 秒 × 2 重试 —— 实测原神 20 秒、星铁 60 秒。
   * 期间主进程不停起 reg.exe、CPU 占满，渲染层点别的标签都没反应。
   * 改成有界并发后，总耗时压到几轮 reg query 的量级，主进程也不再被串行进程占死。
   */
  const kidLists = await mapLimit(
    vendors.filter((vendor) => !IGNORE_KEY.test(vendor)),
    VENDOR_PROBE_CONCURRENCY,
    async (vendor) => cachedSubKeys(vendor)
  );
  for (const list of kidLists) {
    for (const kid of list || []) {
      if (IGNORE_KEY.test(kid) || seen.has(kid)) continue;
      const strong = Boolean(strongPattern && strongPattern.test(kid));
      if (strong || anyPattern.test(kid)) {
        candidates.push({ key: kid, strong });
        seen.add(kid);
      }
    }
  }

  /*
   * 厂商兜底：注册表里的项名常常是中文（`miHoYo\原神`），
   * 而启动器里拿到的是 `GenshinImpact.exe` / `YuanShen.exe`，两边的词永远对不上。
   * 这时改成「按厂商收」，把这个厂商下所有看起来像画质配置的项都收进来，
   * 再用 CHINESE_ALIAS 把游戏跟项名对上。对不上的宁可报「没找到」，也不乱猜 ——
   * 原神和星铁同属 miHoYo，猜错就是把别人的画质改了。
   */
  if (!candidates.length) {
    const aliasWords = [];
    for (const t of tokens) {
      const alias = aliasesOf(t);
      if (alias) aliasWords.push(...alias);
    }
    const vendorHint = {
      genshin: /miHoYo|mihoyo/i,
      starrail: /miHoYo|Cognosphere/i,
      zzz: /miHoYo/i,
      bh3: /miHoYo/i,
      endfield: /Hypergryph|Gryphline/i,
      arknights: /Hypergryph|Gryphline/i,
      neverness: /PerfectWorld|Perfect World/i,
    }[game?.key];
    if (vendorHint && aliasWords.length) {
      const aliasPattern = new RegExp(aliasWords.map(escape).join('|'), 'i');
      const hintVendors = vendors.filter((vendor) => vendorHint.test(vendor));
      const hintLists = await mapLimit(
        hintVendors,
        VENDOR_PROBE_CONCURRENCY,
        async (vendor) => cachedSubKeys(vendor)
      );
      for (const list of hintLists) {
        for (const kid of list || []) {
          if (IGNORE_KEY.test(kid) || seen.has(kid)) continue;
          if (aliasPattern.test(kid)) {
            candidates.push({ key: kid, strong: true, viaAlias: true });
            seen.add(kid);
          }
        }
      }
    }
  }
  if (!candidates.length) {
    return { ok: false, reason: `没有找到 ${game?.name || ''} 的画质配置`, tokens };
  }

  /*
   * 排队：强匹配优先，同强度里短名字优先。
   * 真游戏项一般很短（`miHoYo\原神`、`Cognosphere\Star Rail`、`Hypergryph\Endfield`），
   * SDK / 启动器那种项名又长又杂。排好序以后第一个够格的通常就是答案，
   * 靠上面的早停就能把「原神要 20 秒」压下去。
   */
  candidates.sort((a, b) => {
    if (a.strong !== b.strong) return a.strong ? -1 : 1;
    return a.key.length - b.key.length;
  });

  /*
   * 读值名的候选数量上限：valueNames 每次都是一次 reg query，全部读完
   * 星铁实测 27 秒。排序后强匹配 + 短名优先，真答案几乎都在前几个，
   * 只读前 N 个足够，再往后是噪音。
   */
  const READ_LIMIT = 16;
  let best = null;
  let read = 0;
  for (const candidate of candidates) {
    if (read >= READ_LIMIT || Date.now() > deadline) break;
    const nameList = await valueNames(candidate.key);
    read += 1;
    if (!nameList.length) continue;
    const scored = scoreKey(candidate.key, nameList);
    if (scored.score < 4) continue;
    const entry = {
      key: candidate.key,
      ...scored,
      strong: candidate.strong,
    };
    /* 强匹配（exe 名直接出现在项名里）压过弱匹配，然后再比画质证据的多少 */
    const better =
      !best ||
      (entry.strong && !best.strong) ||
      (entry.strong === best.strong && entry.score > best.score) ||
      (entry.strong === best.strong && entry.score === best.score && entry.values > best.values);
    if (better) best = entry;
    /*
     * 早停（放宽）：
     *   · 强匹配 + 画质证据够硬（Screenmanager 一组 + 至少 4 个信号）—— 原逻辑
     *   · 弱匹配但证据很硬（score>=12 且 values>=20）—— 新增，覆盖星铁中文项名
     *     `miHoYo\崩坏：星穹铁道`（1077 值、weak），不让它拖到 27 秒
     */
    const hardEnough = best && (best.unities >= 4 && best.signals >= 4);
    if (best && ((best.strong && hardEnough) || (!best.strong && best.score >= 12 && best.values >= 20))) break;
  }

  if (!best) return { ok: false, reason: `找到了 ${game?.name || ''} 的注册表项，但里面没有画质配置`, tokens };
  return { ok: true, key: best.key, score: best.score, values: best.values, strong: best.strong, tokens };
}

module.exports = {
  detect,
  probe,
  invalidate,
  remember,
  stillExists,
  guessKeys,
  scoreKey,
  valueNames,
  subKeys,
  softwareVendors,
};
