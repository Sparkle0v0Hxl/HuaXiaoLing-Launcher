'use strict';

/*
 * 文件管理：把 userData 里「能安全清理」与「可按需清理」的缓存细分统计出来，
 * 交给用户清晰决策；同时提供启动自动清理安全临时文件与过期游戏下载缓存的能力。
 *
 * 三条硬规则：
 *  1) 只碰下面 GROUPS / cleanStartupTemp 里明确列出的目录与白名单文件，绝不触及游戏本体、存档、账号登录态与设置；
 *  2) 自定义封面（custom-*）、随包内置封面、当前在用封面、活跃更新回滚备份（last-update.json）一律受保护；
 *  3) 删不掉的（被占用 / 无权限）只计数，不中断、不报错给用户看；统计全程异步，不阻塞主进程事件循环。
 */

let fsp = require('node:fs/promises');
try {
  // Electron 主进程默认 fs 会把 *.asar 劫持成只读虚拟目录，导致无法正确统计或删除
  // data/tmp/vela-update-* / backup-* 里的 app.asar；优先用 original-fs 绕开虚拟层。
  const origFs = require('original-fs');
  if (origFs && origFs.promises) fsp = origFs.promises;
} catch {
  /* 非 Electron 环境回退 node:fs/promises */
}
const os = require('node:os');
const path = require('node:path');

const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;
const AUDIO_EXT = /\.(mp3|flac|ogg|wav|m4a|aac|wma|ape|opus|webm)$/i;

/* 单次遍历上限：防极端异常目录把内存撑爆 */
const WALK_LIMIT = 80000;
const WALK_CONCURRENCY = 16;
const YIELD_EVERY = 128;

const WEB_CACHE_NAMES = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUPersistentCache',
];

const CODEX_CACHE_FILE_PATTERNS = [
  /^roster-cache\.json$/i,
  /^game-events-cache\.json$/i,
  /^achievements-.*-cache\.json$/i,
  /^gacha-meta.*\.json$/i,
  /^.*-icons\.json$/i,
  /^news-cache\.json$/i,
];

const SACRED_ROOT_FILES = new Set([
  'launcher-data.json',
  'sessions.enc.json',
  'sessions.enc.json.bak',
  'gacha-imports.json',
  'gamefile.db',
  'last-update.json',
  'prepared-update.json',
  'mini-browser.json',
]);

const MINI_BROWSER_CACHE_EXTRA = [
  'Media Cache',
  'Shared Dictionary',
  'VideoDecodeStats',
  'blob_storage',
  'shared_proto_db',
  'DIPS',
  'DIPS-wal',
  'declarative_performance_observer.db',
  'declarative_performance_observer.db-journal',
];

const MINI_BROWSER_SITE_DATA_NAMES = [
  'IndexedDB',
  'File System',
  'WebStorage',
  'databases',
  'Platform Notifications',
  'BudgetDatabase',
];

const SOPHON_GROUPS = new Set(['sophon_manifests', 'sophon_chunks', 'sophon_sdk']);

function normKey(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

function yieldEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function lstatSafe(target) {
  try {
    return await fsp.lstat(target);
  } catch {
    return null;
  }
}

async function existsSafe(target) {
  return Boolean(await lstatSafe(target));
}

async function readJsonSafe(file) {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 异步统计单个文件或目录的体积与文件数（符号链接不跟随，定期让出事件循环）。 */
async function measureAsync(target) {
  const st = await lstatSafe(target);
  if (!st || st.isSymbolicLink()) return { bytes: 0, files: 0 };
  if (st.isFile()) return { bytes: st.size || 0, files: 1 };
  if (!st.isDirectory()) return { bytes: 0, files: 0 };

  let bytes = 0;
  let files = 0;
  let ops = 0;
  const stack = [target];
  while (stack.length && files < WALK_LIMIT) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const fileBatch = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        fileBatch.push(full);
      }
    }
    for (let i = 0; i < fileBatch.length && files < WALK_LIMIT; i += WALK_CONCURRENCY) {
      const slice = fileBatch.slice(i, i + WALK_CONCURRENCY);
      const stats = await Promise.all(slice.map((f) => lstatSafe(f)));
      for (const s of stats) {
        if (s && s.isFile()) {
          bytes += s.size || 0;
          files += 1;
        }
      }
      ops += slice.length;
      if (ops >= YIELD_EVERY) {
        ops = 0;
        await yieldEventLoop();
      }
    }
  }
  return { bytes, files };
}

/**
 * 单次异步遍历整棵 userData 目录树：
 * 记录每个目录和文件的累计 { bytes, files } 到 sizes Map，
 * 避免「先扫各分组 + 再扫整棵 userData」的双倍 IO，同时保持主进程事件循环流畅。
 */
async function buildTreeIndex(rootDir) {
  const sizes = new Map();
  let totalFiles = 0;
  let ops = 0;

  async function walk(dir) {
    if (totalFiles >= WALK_LIMIT) return { bytes: 0, files: 0 };
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return { bytes: 0, files: 0 };
    }
    let dirBytes = 0;
    let dirFiles = 0;
    const subDirs = [];
    const filePaths = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        subDirs.push(full);
      } else if (entry.isFile()) {
        filePaths.push(full);
      }
    }

    for (let i = 0; i < filePaths.length && totalFiles < WALK_LIMIT; i += WALK_CONCURRENCY) {
      const slice = filePaths.slice(i, i + WALK_CONCURRENCY);
      const stats = await Promise.all(slice.map((f) => lstatSafe(f)));
      for (let j = 0; j < slice.length; j += 1) {
        const s = stats[j];
        if (!s || !s.isFile()) continue;
        const size = s.size || 0;
        sizes.set(normKey(slice[j]), { bytes: size, files: 1 });
        dirBytes += size;
        dirFiles += 1;
        totalFiles += 1;
      }
      ops += slice.length;
      if (ops >= YIELD_EVERY) {
        ops = 0;
        await yieldEventLoop();
      }
    }

    for (let i = 0; i < subDirs.length && totalFiles < WALK_LIMIT; i += 4) {
      const batch = subDirs.slice(i, i + 4);
      const subResults = await Promise.all(batch.map((sub) => walk(sub)));
      for (const r of subResults) {
        dirBytes += r.bytes;
        dirFiles += r.files;
      }
      ops += batch.length;
      if (ops >= YIELD_EVERY) {
        ops = 0;
        await yieldEventLoop();
      }
    }

    const res = { bytes: dirBytes, files: dirFiles };
    sizes.set(normKey(dir), res);
    return res;
  }

  const total = await walk(rootDir);
  return { total, sizes };
}

/** 异步列出目录直接子项（跳过符号链接）。 */
async function childrenAsync(dir) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => !entry.isSymbolicLink())
      .map((entry) => ({
        name: entry.name,
        full: path.join(dir, entry.name),
        isDir: entry.isDirectory(),
        isFile: entry.isFile(),
      }));
  } catch {
    return [];
  }
}

/**
 * 读取受保护的 tmp 子路径：
 *  - last-update.json 指向的活跃回滚备份目录
 *  - prepared-update.json 指向的待安装更新临时目录
 */
async function readProtectedTempPaths(userData) {
  const protectedKeys = new Set();
  const tmpDir = path.join(userData, 'tmp');
  const candidates = [
    path.join(tmpDir, 'last-update.json'),
    path.join(userData, 'last-update.json'),
  ];
  for (const file of candidates) {
    const marker = await readJsonSafe(file);
    if (marker && marker.backupRoot) {
      protectedKeys.add(normKey(marker.backupRoot));
    }
  }
  const prepared = await readJsonSafe(path.join(tmpDir, 'prepared-update.json'));
  if (prepared) {
    if (prepared.tempRoot) protectedKeys.add(normKey(prepared.tempRoot));
    if (prepared.source) protectedKeys.add(normKey(prepared.source));
  }
  return protectedKeys;
}

/** 判断 tmp/ 下的某个目录是不是有效的版本回滚备份（含 meta.json 或被 last-update.json 引用）。 */
async function isValidRollbackBackup(entry, protectedKeys) {
  if (!entry.isDir || !entry.name.startsWith('backup-')) return false;
  if (protectedKeys.has(normKey(entry.full))) return true;
  if (entry.name === 'backup-unknown') {
    return existsSafe(path.join(entry.full, 'meta.json'));
  }
  return existsSafe(path.join(entry.full, 'meta.json'));
}

/** 收集某个分区目录下的网页/GPU/ServiceWorker 缓存子目录（绝不碰 Cookies / Local Storage / Network）。 */
async function collectWebCacheDirs(baseDir) {
  const found = [];
  for (const name of WEB_CACHE_NAMES) {
    const full = path.join(baseDir, name);
    if (await existsSafe(full)) found.push(full);
  }
  const swCache = path.join(baseDir, 'Service Worker', 'CacheStorage');
  if (await existsSafe(swCache)) found.push(swCache);
  return found;
}

/*
 * 封面归类：只有「已经被同款游戏的新图替代」的官方残留才算可清理。
 * 用户自定义封面、随包内置封面、正在引用的封面都不会出现在结果里。
 */
async function staleCoverFilesAsync(userData, games, bundleCovers) {
  const coversDir = path.join(userData, 'covers');
  const keep = new Set();
  if (bundleCovers) {
    try {
      for (const name of await fsp.readdir(bundleCovers)) keep.add(name);
    } catch {
      /* 没有内置目录就只按引用判断 */
    }
  }
  const referencedBy = new Map();
  for (const game of Array.isArray(games) ? games : []) {
    for (const ref of [game.cover, game.startCover]) {
      if (typeof ref !== 'string') continue;
      const match = /^covers\/([^/\\]+)$/.exec(ref);
      if (!match) continue;
      keep.add(match[1]);
      const keyMatch = /^official-([a-z0-9]+)/i.exec(match[1]);
      if (!keyMatch) continue;
      if (!referencedBy.has(keyMatch[1])) referencedBy.set(keyMatch[1], new Set());
      referencedBy.get(keyMatch[1]).add(match[1]);
    }
  }
  const entries = await childrenAsync(coversDir);
  const stale = [];
  for (const entry of entries) {
    if (!entry.isFile) continue;
    const name = entry.name;
    if (!/^official-.*\.(png|jpe?g|webp|gif|avif)$/i.test(name)) continue;
    if (keep.has(name)) continue;
    const keyMatch = /^official-([a-z0-9]+)/i.exec(name);
    if (!keyMatch) continue;
    const refs = referencedBy.get(keyMatch[1]);
    if (!refs || !refs.size) continue;
    stale.push(entry.full);
  }
  return stale;
}

/** 路径列表去重并去除被父目录包含的子路径，防止重复计数。 */
function dedupeTargets(targets) {
  const unique = [];
  const seen = new Set();
  for (const t of targets || []) {
    if (!t) continue;
    const resolved = path.resolve(t);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ raw: resolved, key });
  }
  unique.sort((a, b) => a.key.length - b.key.length);
  const kept = [];
  for (const item of unique) {
    const covered = kept.some((parent) => item.key.startsWith(parent.key + path.sep));
    if (!covered) kept.push(item);
  }
  return kept.map((item) => item.raw);
}

/** 带只读属性兜底的异步删除（Windows 下杀软/只读标记导致 EPERM 时先 chmod 再删）。 */
async function rmSafe(target) {
  try {
    await fsp.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    return true;
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      try {
        await clearReadOnlyRecursive(target);
        await fsp.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

async function clearReadOnlyRecursive(target) {
  const st = await lstatSafe(target);
  if (!st || st.isSymbolicLink()) return;
  if (st.isFile()) {
    await fsp.chmod(target, 0o666).catch(() => {});
    return;
  }
  if (!st.isDirectory()) return;
  await fsp.chmod(target, 0o777).catch(() => {});
  const entries = await childrenAsync(target);
  for (const entry of entries) {
    await clearReadOnlyRecursive(entry.full);
  }
}

/*
 * 14 个细分分组定义：
 *  - section: 'safe'（日常缓存与临时文件） | 'download'（游戏下载与更新缓存） | 'media'（媒体资源与版本备份）
 *  - risk: 'safe'（一键清理安全项范围） | 'caution'（按需单独清理）
 *  - autoCleanOnStart: 界面展示「启动自动清」角标
 *  - collect(ctx): 异步返回该分类命中的绝对路径列表；统计和清理走同一份逻辑
 */
const GROUPS = [
  /* -------------------- 日常缓存与临时文件 -------------------- */
  {
    id: 'tmp',
    section: 'safe',
    label: '临时文件与残留',
    note: '更新解压临时目录、原子保存残留（.tmp/.part）与旧背景备份。启动器每次启动都会自动清理，平时也可随时手动清空。',
    risk: 'safe',
    autoCleanOnStart: true,
    collect: async (ctx) => {
      const out = [];
      const protectedKeys = ctx.protectedTempKeys || new Set();
      const now = Date.now();
      const recentCutoff = now - 5 * 60 * 1000;

      // 1) data/tmp 下除有效回滚备份、活跃待装更新、状态 json 外的临时文件/目录
      const tmpDir = path.join(ctx.userData, 'tmp');
      for (const entry of await childrenAsync(tmpDir)) {
        const key = normKey(entry.full);
        if (protectedKeys.has(key)) continue;
        const lower = entry.name.toLowerCase();
        if (lower === 'last-update.json' || lower === 'prepared-update.json' || lower === 'backup-meta.json') {
          continue;
        }
        if (await isValidRollbackBackup(entry, protectedKeys)) continue;
        out.push(entry.full);
      }

      // 2) data 根目录遗留的 *.tmp / *.part（如 launcher-data.json.<pid>.<hex>.tmp）
      for (const entry of await childrenAsync(ctx.userData)) {
        if (!entry.isFile) continue;
        const lower = entry.name.toLowerCase();
        if (SACRED_ROOT_FILES.has(lower)) continue;
        if (!lower.endsWith('.tmp') && !lower.endsWith('.part')) continue;
        const st = await lstatSafe(entry.full);
        if (st && st.mtimeMs < recentCutoff) out.push(entry.full);
      }

      // 3) backgrounds 下残留的 *.bak-* / *.tmp / *.part
      for (const entry of await childrenAsync(path.join(ctx.userData, 'backgrounds'))) {
        if (!entry.isFile) continue;
        const lower = entry.name.toLowerCase();
        if (!/\.bak-[^/\\]+$/i.test(lower) && !lower.endsWith('.tmp') && !lower.endsWith('.part')) continue;
        const st = await lstatSafe(entry.full);
        if (st && st.mtimeMs < recentCutoff) out.push(entry.full);
      }

      // 4) music-cache 下半截 *.part
      for (const entry of await childrenAsync(path.join(ctx.userData, 'music-cache'))) {
        if (!entry.isFile || !entry.name.toLowerCase().endsWith('.part')) continue;
        const st = await lstatSafe(entry.full);
        if (st && st.mtimeMs < recentCutoff) out.push(entry.full);
      }
      return out;
    },
  },
  {
    id: 'webcache',
    section: 'safe',
    label: '主界面网页与 GPU 缓存',
    note: '启动器界面加载图片、脚本与着色器产生的缓存。清掉后会自动重建，不影响账号、设置和抽卡记录。',
    risk: 'safe',
    collect: async (ctx) => collectWebCacheDirs(ctx.userData),
  },
  {
    id: 'mini_browser_cache',
    section: 'safe',
    label: '悬浮小窗 · 网页与媒体缓存',
    note: '小窗看视频、刷攻略积累的网页、图片与着色器缓存（容易变大）。清理时完全保留小窗账号登录态、收藏书签与浏览历史。',
    risk: 'safe',
    collect: async (ctx) => {
      const base = path.join(ctx.userData, 'Partitions', 'mini-browser');
      const out = await collectWebCacheDirs(base);
      const swScript = path.join(base, 'Service Worker', 'ScriptCache');
      if (await existsSafe(swScript)) out.push(swScript);
      for (const name of MINI_BROWSER_CACHE_EXTRA) {
        const full = path.join(base, name);
        if (await existsSafe(full)) out.push(full);
      }
      return out;
    },
  },
  {
    id: 'mini_browser_site_data',
    section: 'safe',
    label: '悬浮小窗 · 站点离线数据',
    note: '攻略站、大地图或视频站写入的离线数据库（如 IndexedDB / WebStorage）。清理仍保留账号登录态、收藏书签与浏览历史，但部分站点本地设置可能需要重选。',
    risk: 'caution',
    collect: async (ctx) => {
      const base = path.join(ctx.userData, 'Partitions', 'mini-browser');
      const out = [];
      for (const name of MINI_BROWSER_SITE_DATA_NAMES) {
        const full = path.join(base, name);
        if (await existsSafe(full)) out.push(full);
      }
      return out;
    },
  },
  {
    id: 'partition',
    section: 'safe',
    label: '账号登录分区缓存',
    note: '米游社、库街区、森空岛、音乐与扫码等隔离分区的网页缓存。只清缓存，Cookies 和登录态原样保留，无需重新登录。',
    risk: 'safe',
    collect: async (ctx) => {
      const partRoot = path.join(ctx.userData, 'Partitions');
      const dirs = await childrenAsync(partRoot);
      const out = [];
      for (const entry of dirs) {
        if (!entry.isDir) continue;
        if (entry.name.toLowerCase() === 'mini-browser') continue;
        const caches = await collectWebCacheDirs(entry.full);
        out.push(...caches);
      }
      return out;
    },
  },
  {
    id: 'codex_cache',
    section: 'safe',
    label: '图鉴、名册与资讯缓存',
    note: '角色图鉴、名册、活动与成就等离线资料缓存。清掉后打开对应页面会按需重新拉取，不动个人抽卡与成就勾选记录。',
    risk: 'safe',
    collect: async (ctx) => {
      const out = [];
      const codexDir = path.join(ctx.userData, 'codex');
      if (await existsSafe(codexDir)) out.push(codexDir);
      for (const entry of await childrenAsync(ctx.userData)) {
        if (!entry.isFile) continue;
        const lower = entry.name.toLowerCase();
        if (SACRED_ROOT_FILES.has(lower)) continue;
        if (CODEX_CACHE_FILE_PATTERNS.some((re) => re.test(entry.name))) {
          out.push(entry.full);
        }
      }
      return out;
    },
  },
  {
    id: 'covers',
    section: 'safe',
    label: '过期封面残留',
    note: '同一款游戏官方版本图换代后留下的旧图。启动器每次启动都会自动清理，只删已被新图替代的官方残留，你自定义的封面、随包内置图和当前在用图一张不动。',
    risk: 'safe',
    autoCleanOnStart: true,
    collect: async (ctx) => staleCoverFilesAsync(ctx.userData, ctx.games, ctx.bundleCovers),
  },
  {
    id: 'logs',
    section: 'safe',
    label: '日志与崩溃记录',
    note: '启动日志（含历史轮转 .log.old）、崩溃栈与更新日志。仅排查问题时用得上，平时清理不影响任何功能。',
    risk: 'safe',
    collect: async (ctx) => {
      const out = [];
      for (const entry of await childrenAsync(ctx.userData)) {
        if (!entry.isFile) continue;
        const lower = entry.name.toLowerCase();
        if (SACRED_ROOT_FILES.has(lower)) continue;
        if (
          lower === 'crash.log' ||
          lower === 'launch.log' ||
          lower === 'stoken-scan.log' ||
          lower === 'update-apply.log' ||
          lower.endsWith('.log') ||
          lower.endsWith('.log.old') ||
          /\.log\.\d+$/i.test(lower)
        ) {
          out.push(entry.full);
        }
      }
      return out;
    },
  },

  /* -------------------- 游戏下载与更新缓存 -------------------- */
  {
    id: 'sophon_manifests',
    section: 'download',
    label: '游戏更新清单缓存',
    note: '检查更新、预下载或校验游戏文件时缓存的官方清单。每次启动会自动淘汰旧版本清单，清掉后下次更新会按需重拉。',
    risk: 'safe',
    autoCleanOnStart: true,
    collect: async (ctx) => {
      const out = [];
      for (const entry of await childrenAsync(path.join(ctx.userData, 'sophon-cache'))) {
        if (entry.isFile && entry.name.startsWith('manifest_')) out.push(entry.full);
      }
      return out;
    },
  },
  {
    id: 'sophon_chunks',
    section: 'download',
    label: '游戏下载分块缓存',
    note: '下载、修复或预下载米哈游系游戏时的断点分块与半截临时文件。没有正在进行的下载时可放心清，否则会让当前任务重下。',
    risk: 'caution',
    collect: async (ctx) => {
      const out = [];
      const dir = path.join(ctx.userData, 'sophon-cache');
      const chunksDir = path.join(dir, 'chunks');
      if (await existsSafe(chunksDir)) out.push(chunksDir);
      for (const entry of await childrenAsync(dir)) {
        if (!entry.isFile) continue;
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.part') || lower.endsWith('.tmp')) {
          out.push(entry.full);
          continue;
        }
        const st = await lstatSafe(entry.full);
        if (st && st.size === 0) out.push(entry.full);
      }
      return out;
    },
  },
  {
    id: 'sophon_sdk',
    section: 'download',
    label: '渠道 SDK 安装包缓存',
    note: 'B服渠道转换时缓存的官方 SDK 压缩包（单份约 81 MB）。仅重装同版本 B服时复用，平时清掉不影响已装游戏；启动自动只留最新 1 份。',
    risk: 'caution',
    autoCleanOnStart: true,
    collect: async (ctx) => {
      const out = [];
      for (const entry of await childrenAsync(path.join(ctx.userData, 'sophon-cache'))) {
        if (entry.isFile && /\.zip$/i.test(entry.name)) out.push(entry.full);
      }
      return out;
    },
  },

  /* -------------------- 媒体资源与版本备份 -------------------- */
  {
    id: 'music',
    section: 'media',
    label: '音乐音频缓存',
    note: '听歌时本地缓存的音频，默认不设上限。可点「管理曲目」按歌名与体积单独删掉不需要的歌，或直接打开缓存目录查看。',
    risk: 'caution',
    settingsTab: 'music',
    collect: async (ctx) => {
      const out = [];
      for (const entry of await childrenAsync(path.join(ctx.userData, 'music-cache'))) {
        const lower = entry.name.toLowerCase();
        if (lower === 'config.json' || lower.endsWith('.part')) continue;
        out.push(entry.full);
      }
      return out;
    },
  },
  {
    id: 'bg_videos',
    section: 'media',
    label: '启动页动态视频',
    note: '从官网缓存的启动页动态背景视频。删掉后先用静态版本图顶着，下次切到对应游戏会按需重下；自己导入的背景不受影响。',
    risk: 'caution',
    collect: async (ctx) => {
      const out = [];
      for (const entry of await childrenAsync(path.join(ctx.userData, 'backgrounds'))) {
        if (!entry.isFile) continue;
        if (/^custom-/i.test(entry.name)) continue;
        if (VIDEO_EXT.test(entry.name)) out.push(entry.full);
      }
      return out;
    },
  },
  {
    id: 'bg_official',
    section: 'media',
    label: '官方静态壁纸缓存',
    note: '壁纸库里缓存的官方静态版本图。清掉后在壁纸选择页重新浏览时会按需拉取，不动你自定义的背景图。',
    risk: 'caution',
    collect: async (ctx) => {
      const entries = await childrenAsync(path.join(ctx.userData, 'backgrounds', 'official'));
      return entries.map((e) => e.full);
    },
  },
  {
    id: 'update_backups',
    section: 'media',
    label: '旧版本回滚备份',
    note: '启动器升级前自动备份的上一版本程序文件。确认当前版本运行正常后可随时清理，清掉后将无法一键回滚到旧版。',
    risk: 'caution',
    collect: async (ctx) => {
      const out = [];
      const protectedKeys = ctx.protectedTempKeys || new Set();
      const tmpDir = path.join(ctx.userData, 'tmp');
      for (const entry of await childrenAsync(tmpDir)) {
        if (await isValidRollbackBackup(entry, protectedKeys)) {
          out.push(entry.full);
        }
      }
      return out;
    },
  },
];

const GROUP_INDEX = new Map(GROUPS.map((group) => [group.id, group]));

function isGroupOversize(group, bytes, items) {
  const MB = 1024 * 1024;
  if (group.id === 'music') return false;
  if (group.id === 'sophon_sdk') return items > 1 || bytes >= 100 * MB;
  if (group.id === 'sophon_manifests') return bytes >= 40 * MB;
  if (group.id === 'mini_browser_site_data') return bytes >= 50 * MB;
  return bytes >= 150 * MB;
}

async function contextOf(userData, games, options = {}) {
  const protectedTempKeys = await readProtectedTempPaths(userData);
  return {
    userData,
    games: Array.isArray(games) ? games : [],
    bundleCovers: options.bundleCovers || '',
    protectedTempKeys,
  };
}

/** 异步统计：单次遍历整棵 userData，一次算出 14 个细分分类占用与受保护数据占用。 */
async function describeStorage(userData, games, options = {}) {
  const [ctx, tree] = await Promise.all([
    contextOf(userData, games, options),
    buildTreeIndex(userData),
  ]);

  const groups = await Promise.all(
    GROUPS.map(async (group) => {
      let targets = [];
      try {
        targets = dedupeTargets(await group.collect(ctx));
      } catch {
        targets = [];
      }
      let bytes = 0;
      let files = 0;
      for (const target of targets) {
        const hit = tree.sizes.get(normKey(target));
        const part = hit || (await measureAsync(target));
        bytes += part.bytes;
        files += part.files;
      }
      return {
        id: group.id,
        section: group.section,
        label: group.label,
        note: group.note,
        risk: group.risk,
        autoCleanOnStart: Boolean(group.autoCleanOnStart),
        settingsTab: group.settingsTab || '',
        oversize: isGroupOversize(group, bytes, targets.length),
        bytes,
        files,
        items: targets.length,
      };
    })
  );

  const safeGroups = groups.filter((g) => g.risk === 'safe');
  const cleanableBytes = groups.reduce((sum, g) => sum + g.bytes, 0);
  const cleanableFiles = groups.reduce((sum, g) => sum + g.files, 0);
  const safeBytes = safeGroups.reduce((sum, g) => sum + g.bytes, 0);
  const safeFiles = safeGroups.reduce((sum, g) => sum + g.files, 0);
  const sectionTotals = {
    safe: groups.filter((g) => g.section === 'safe').reduce((s, g) => s + g.bytes, 0),
    download: groups.filter((g) => g.section === 'download').reduce((s, g) => s + g.bytes, 0),
    media: groups.filter((g) => g.section === 'media').reduce((s, g) => s + g.bytes, 0),
  };
  const protectedBytes = Math.max(0, tree.total.bytes - cleanableBytes);

  return {
    totalBytes: tree.total.bytes,
    totalFiles: tree.total.files,
    cleanableBytes,
    cleanableFiles,
    safeBytes,
    safeFiles,
    protectedBytes,
    sectionTotals,
    musicLimitMB: options.musicLimitMB != null ? Number(options.musicLimitMB) : null,
    scannedAt: Date.now(),
    groups,
  };
}

/** 清理单个分组，返回真实释放的字节数（被占用删不掉的会如实扣掉）。 */
async function cleanGroup(userData, games, id, options = {}) {
  // 兼容老前端可能传来的旧分组 id 'backgrounds' / 'sophon' / 'mini_browser'
  if (id === 'backgrounds') id = 'bg_videos';
  if (id === 'sophon') id = 'sophon_chunks';
  if (id === 'mini_browser') id = 'mini_browser_cache';

  const group = GROUP_INDEX.get(id);
  if (!group) return { id, ok: false, error: '未知的分类', freed: 0, removed: 0, failed: 0 };

  if (SOPHON_GROUPS.has(id) && typeof options.isBusy === 'function' && options.isBusy()) {
    return {
      id,
      ok: false,
      busy: true,
      error: '当前有游戏下载或预下载任务正在进行，请等待完成后再清理',
      freed: 0,
      removed: 0,
      failed: 0,
    };
  }

  const ctx = await contextOf(userData, games, options);
  let targets = [];
  try {
    targets = dedupeTargets(await group.collect(ctx));
  } catch (error) {
    return { id, ok: false, error: error.message, freed: 0, removed: 0, failed: 0 };
  }

  let freed = 0;
  let removed = 0;
  let failed = 0;
  for (const target of targets) {
    const before = await measureAsync(target);
    const ok = await rmSafe(target);
    const after = await measureAsync(target);
    freed += Math.max(0, before.bytes - after.bytes);
    if (ok && after.bytes === 0) {
      removed += 1;
    } else if (after.bytes < before.bytes) {
      removed += 1;
      failed += 1;
    } else {
      failed += 1;
    }
  }
  return { id, ok: true, freed, removed, failed };
}

/** 清理全部安全项（跳过标了 caution 的，有下载任务时自动跳过游戏清单缓存）。 */
async function cleanSafe(userData, games, options = {}) {
  const busy = typeof options.isBusy === 'function' && options.isBusy();
  const results = [];
  for (const group of GROUPS) {
    if (group.risk !== 'safe') continue;
    if (busy && SOPHON_GROUPS.has(group.id)) continue;
    results.push(await cleanGroup(userData, games, group.id, options));
  }
  return {
    ok: true,
    freed: results.reduce((sum, item) => sum + (item.freed || 0), 0),
    removed: results.reduce((sum, item) => sum + (item.removed || 0), 0),
    failed: results.reduce((sum, item) => sum + (item.failed || 0), 0),
    results,
  };
}

/**
 * 每次启动自动清理完全不影响功能的临时文件与过期游戏下载缓存。
 * 全程异步、不阻塞首帧；遇到活跃回滚备份或正在进行的更新/下载一律跳过。
 */
async function cleanStartupTemp(userData, { isBusy, log, games, bundleCovers } = {}) {
  const details = { tmp: 0, rootTmp: 0, bgBak: 0, musicPart: 0, sophon: 0, osManifest: 0, staleCovers: 0 };
  let freed = 0;
  let removed = 0;

  async function sweepTarget(target, bucket) {
    const before = await measureAsync(target);
    const ok = await rmSafe(target);
    const after = await measureAsync(target);
    const delta = Math.max(0, before.bytes - after.bytes);
    freed += delta;
    if (ok || delta > 0) {
      removed += 1;
      if (bucket && Object.prototype.hasOwnProperty.call(details, bucket)) {
        details[bucket] += 1;
      }
    }
  }

  try {
    const now = Date.now();
    const tenMinAgo = now - 10 * 60 * 1000;
    const oneHourAgo = now - 60 * 60 * 1000;
    const twoHoursAgo = now - 2 * 60 * 60 * 1000;
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    const busy = typeof isBusy === 'function' && Boolean(isBusy());
    const protectedKeys = await readProtectedTempPaths(userData);

    // 1) data/tmp 下的临时目录/坏备份/过期调试文件
    const tmpDir = path.join(userData, 'tmp');
    for (const entry of await childrenAsync(tmpDir)) {
      const key = normKey(entry.full);
      if (protectedKeys.has(key)) continue;
      const lower = entry.name.toLowerCase();
      if (lower === 'last-update.json' || lower === 'prepared-update.json' || lower === 'backup-meta.json') {
        continue;
      }
      if (await isValidRollbackBackup(entry, protectedKeys)) continue;

      const st = await lstatSafe(entry.full);
      const mtime = st ? st.mtimeMs : 0;

      if (entry.isDir && (lower.startsWith('vela-update-') || lower.startsWith('vela-delta-'))) {
        if (lower.includes('staging') && mtime >= twoHoursAgo) continue;
        if (busy && mtime >= tenMinAgo) continue;
        await sweepTarget(entry.full, 'tmp');
      } else if (entry.isDir && lower === 'backup-unknown') {
        // 无 meta.json 且非活跃 backupRoot 的坏备份目录
        await sweepTarget(entry.full, 'tmp');
      } else if (entry.isDir && (lower === 'download' || lower === 'rollback-staging')) {
        if (!busy && mtime < oneHourAgo) await sweepTarget(entry.full, 'tmp');
      } else if (entry.isDir && lower.startsWith('legacy-app-')) {
        if (mtime < oneDayAgo) await sweepTarget(entry.full, 'tmp');
      } else if (entry.isFile && (lower === 'stage-debug.json' || lower.endsWith('.tmp') || lower.endsWith('.part'))) {
        if (mtime < oneDayAgo || ((lower.endsWith('.tmp') || lower.endsWith('.part')) && mtime < tenMinAgo)) {
          await sweepTarget(entry.full, 'tmp');
        }
      }
    }

    // 2) data 根目录超过 10 分钟的 *.tmp / *.part（例如残留 launcher-data.json.<pid>.<hex>.tmp）
    for (const entry of await childrenAsync(userData)) {
      if (!entry.isFile) continue;
      const lower = entry.name.toLowerCase();
      if (SACRED_ROOT_FILES.has(lower)) continue;
      if (!lower.endsWith('.tmp') && !lower.endsWith('.part')) continue;
      const st = await lstatSafe(entry.full);
      if (st && st.mtimeMs < tenMinAgo) {
        await sweepTarget(entry.full, 'rootTmp');
      }
    }

    // 3) backgrounds 下超过 10 分钟的 *.bak-* / *.tmp / *.part
    for (const entry of await childrenAsync(path.join(userData, 'backgrounds'))) {
      if (!entry.isFile) continue;
      const lower = entry.name.toLowerCase();
      if (!/\.bak-[^/\\]+$/i.test(lower) && !lower.endsWith('.tmp') && !lower.endsWith('.part')) continue;
      const st = await lstatSafe(entry.full);
      if (st && st.mtimeMs < tenMinAgo) {
        await sweepTarget(entry.full, 'bgBak');
      }
    }

    // 4) music-cache 下超过 10 分钟的 *.part 与超过 1 小时无对应 sidecar 的孤立音频
    const musicDir = path.join(userData, 'music-cache');
    const musicEntries = await childrenAsync(musicDir);
    const sidecarKeys = new Set(
      musicEntries
        .filter((e) => e.isFile && e.name.toLowerCase().endsWith('.json') && e.name.toLowerCase() !== 'config.json')
        .map((e) => e.name.slice(0, -5).toLowerCase())
    );
    for (const entry of musicEntries) {
      if (!entry.isFile) continue;
      const lower = entry.name.toLowerCase();
      const st = await lstatSafe(entry.full);
      if (!st) continue;
      if (lower.endsWith('.part') && st.mtimeMs < tenMinAgo) {
        await sweepTarget(entry.full, 'musicPart');
      } else if (AUDIO_EXT.test(lower) && st.mtimeMs < oneHourAgo) {
        const stem = path.basename(lower, path.extname(lower));
        if (!sidecarKeys.has(stem)) {
          await sweepTarget(entry.full, 'musicPart');
        }
      }
    }

    // 5) sophon-cache 老化清理（仅在无游戏下载/预下载/更新任务时运行）
    if (!busy) {
      const sophonDir = path.join(userData, 'sophon-cache');
      if (await existsSafe(sophonDir)) {
        let sophon = null;
        try {
          sophon = require('./sophon');
        } catch {
          sophon = null;
        }
        if (sophon && typeof sophon.pruneManifestCache === 'function') {
          const r1 = await sophon
            .pruneManifestCache(sophonDir, {
              maxFiles: 6,
              maxAgeDays: 14,
              maxBytes: 40 * 1024 * 1024,
            })
            .catch(() => ({ removed: 0, freed: 0 }));
          removed += r1.removed || 0;
          freed += r1.freed || 0;
          details.sophon += r1.removed || 0;
        }
        if (sophon && typeof sophon.pruneChannelSdkCache === 'function') {
          const r2 = await sophon
            .pruneChannelSdkCache(sophonDir, { keep: 1, maxAgeDays: 14 })
            .catch(() => ({ removed: 0, freed: 0 }));
          removed += r2.removed || 0;
          freed += r2.freed || 0;
          details.sophon += r2.removed || 0;
        }
        // 过期分块（>24 小时且当前无下载任务）
        const chunksDir = path.join(sophonDir, 'chunks');
        const chunkEntries = await childrenAsync(chunksDir);
        let remainingChunks = 0;
        for (const entry of chunkEntries) {
          const st = await lstatSafe(entry.full);
          if (st && st.mtimeMs < oneDayAgo) {
            await sweepTarget(entry.full, 'sophon');
          } else {
            remainingChunks += 1;
          }
        }
        if (chunkEntries.length > 0 && remainingChunks === 0) {
          await fsp.rmdir(chunksDir).catch(() => {});
        }
      }
    }

    // 6) 系统临时目录里的终末地清单缓存（超过 7 天）
    const osManifestDir = path.join(os.tmpdir(), 'hxl-manifest-cache');
    for (const entry of await childrenAsync(osManifestDir)) {
      if (!entry.isFile) continue;
      const st = await lstatSafe(entry.full);
      if (st && st.mtimeMs < sevenDaysAgo) {
        await sweepTarget(entry.full, 'osManifest');
      }
    }

    // 7) 过期官方封面残留（仅当 games 列表已就绪，且文件超过 10 分钟未改，避开启动 2.5s 去字修补）
    if (Array.isArray(games) && games.length > 0) {
      const staleCovers = await staleCoverFilesAsync(userData, games, bundleCovers || '');
      for (const file of staleCovers) {
        const st = await lstatSafe(file);
        if (st && st.mtimeMs < tenMinAgo) {
          await sweepTarget(file, 'staleCovers');
        }
      }
    }

    if (removed > 0 && typeof log === 'function') {
      log(
        `[startup-clean] 自动清理临时与过期缓存：移除 ${removed} 项，释放 ${(freed / 1048576).toFixed(1)} MB`
      );
    }
  } catch (error) {
    if (typeof log === 'function') {
      log(`[startup-clean] 清理异常（已跳过）：${error?.message || error}`);
    }
  }

  return { ok: true, freed, removed, details };
}

module.exports = { describeStorage, cleanGroup, cleanSafe, cleanStartupTemp, GROUPS };
