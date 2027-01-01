'use strict';

/**
 * 蓝色星原（AzurPromilia）预下载 / 更新 —— 自实现，不借官方启动器的手。
 *
 * 依据见 docs/逆向-蓝原更新链-20261212.md：
 *   ① 官方启动器把版本配置（versionCode + 两份清单地址）写在它自己的 Chromium 缓存里，
 *      我们只读那份缓存 → 拿到「最新是谁」；
 *   ② 清单是 AES-192-CBC（key/iv 在 azur-packages.js），解密后逐文件给 size/md5/CDN 路径；
 *   ③ 文件直接从 syncstation 裸下，不需要签名。
 *
 * 三个阶段：
 *   checkUpstream()  版本对比 + 清单差异（只 stat，秒级）
 *   downloadUpstream() 按差异下载到 <游戏目录>\_hxl_predownload\<版本>\，断点续传 + md5 校验
 *   applyUpstream()    把暂存内容落到游戏目录，写注册表与 _index/version
 *
 * 明确不做的事：
 *   - 不登录、不碰官方启动器的账号与配置
 *   - 不在官方启动器开着的时候改游戏目录（会锁文件）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const azur = require('./azur-packages');
const azurSwitch = require('./azur-switch');
const azurLauncher = require('./azur-launcher');
const { httpFetch } = require('./http-fetch');

/** 暂存目录：<游戏目录>\_hxl_predownload\<目标版本>\ */
const STAGING_DIR = '_hxl_predownload';
/** 我们自己的一点缓存（版本配置副本、清单），不进游戏本体目录结构 */
const CACHE_DIR = '_hxl_cache';

/** 版本号按点分段做数值比较，非数字段回退字符串比较。 */
function compareVersion(a, b) {
  const pa = String(a || '').split('.');
  const pb = String(b || '').split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = Number(pa[i] || 0);
    const vb = Number(pb[i] || 0);
    if (Number.isFinite(va) && Number.isFinite(vb)) {
      if (va !== vb) return va > vb ? 1 : -1;
    } else {
      const sa = String(pa[i] || '');
      const sb = String(pb[i] || '');
      if (sa !== sb) return sa > sb ? 1 : -1;
    }
  }
  return 0;
}

/** 从游戏目录的 _index/version 读本地真实版本号（硬链接刚生成、注册表还没写时以它为准）。 */
function readDirVersion(root) {
  if (!root) return { version: '', versionName: '' };
  try {
    const raw = fs.readFileSync(path.join(root, '_index', 'version'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: String((parsed && parsed.version) || '').trim(),
      versionName: String((parsed && parsed.versionName) || '').trim(),
    };
  } catch {
    return { version: '', versionName: '' };
  }
}

/**
 * 校验清单 downloadUrl 是否与目标渠道匹配（避免三渠道共用 launcher.exe 缓存时拿 C000 清单去比对/覆写 C001/C500）。
 * 返回 null 表示匹配或无法识别（放行），返回字符串表示检测到的其他渠道号。
 */
function detectManifestChannelMismatch(pkg, targetCode) {
  const url = String((pkg && pkg.downloadUrl) || '').toLowerCase();
  const code = String(targetCode || '').toUpperCase();
  if (!url || !code) return null;
  let manifestCode = '';
  if (/\/c000\//.test(url)) manifestCode = 'C000';
  else if (/\/(?:c001|sc010)\//.test(url)) manifestCode = 'C001';
  else if (/\/(?:c500|sc500)\//.test(url)) manifestCode = 'C500';
  if (manifestCode && manifestCode !== code) return manifestCode;
  return null;
}

/** 渠道 → 官方渠道号 / 启动器目录 / 注册表信息。 */
function resolveChannel(channel) {
  const code = azurSwitch.channelToCode(channel);
  if (!code) return { ok: false, error: `蓝色星原没有「${channel}」这个渠道` };
  const found = azurLauncher.findLauncherForChannel(code);
  return {
    ok: true,
    code,
    launcherDir: found.ok ? found.dir : '',
    launcherError: found.ok ? '' : found.error,
    local: azur.readLocalVersion(code),
  };
}

function cacheDirOf(root) {
  return path.join(root, CACHE_DIR);
}

/** 版本配置：优先读官方启动器缓存，读不到则用我们自己上次存下的副本。 */
function readVersionConfig({ root, launcherDir }) {
  if (launcherDir) {
    const cached = azur.readCachedVersionConfig(launcherDir);
    if (cached.ok) {
      /* 顺手存一份，官方启动器被卸载/换目录时还能继续用 */
      try {
        const dir = cacheDirOf(root);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'version-config.json'),
          JSON.stringify({ at: cached.at, data: cached.config }),
          'utf8'
        );
      } catch {
        /* 缓存写失败不影响主流程 */
      }
      return { ok: true, config: cached.config, at: cached.at, source: 'launcher-cache' };
    }
  }
  try {
    const file = path.join(cacheDirOf(root), 'version-config.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.data && saved.data.released) {
      return { ok: true, config: saved.data, at: Number(saved.at) || 0, source: 'local-copy' };
    }
  } catch {
    /* 没有副本 */
  }
  return {
    ok: false,
    error: '还没有拿到蓝色星原的最新版本信息：先打开一次蓝色星原官方启动器（它会自己检查一次版本）',
  };
}

/** 清单缓存：按 downloadUrl + fileMd5 存在 <root>\_hxl_cache\manifests\ 下。 */
async function loadItemManifest(pkg, root, { onProgress } = {}) {
  if (!pkg || !pkg.downloadUrl) throw new Error('版本配置里没有 item 清单');
  const dir = path.join(cacheDirOf(root), 'manifests');
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.createHash('md5').update(String(pkg.downloadUrl)).digest('hex');
  const file = path.join(dir, `${key}.txt`);
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    const md5 = crypto.createHash('md5').update(Buffer.from(text, 'utf8')).digest('hex');
    /* 缓存的是解密后的明文，md5 只用于判断文件在不在；真正的清单 md5 由 fetchManifest 校验 */
    if (text.length > 1000) return { text, cached: true, md5 };
  }
  if (onProgress) onProgress({ phase: 'check', current: '正在下载官方文件清单…' });
  const fetched = await azur.fetchManifest(pkg);
  fs.writeFileSync(file, fetched.text, 'utf8');
  return { text: fetched.text, cached: false, md5: fetched.md5 };
}

/** 目标版本 + 清单引用：预下载槽优先（它比正式版早）。 */
function resolveTarget(info, localVersion) {
  const pre = info.preload || null;
  const preVersion = String((pre && (pre.versionCode || pre.targetVersion)) || '');
  const prePackages = Array.isArray(pre && pre.gamePackageList) ? pre.gamePackageList : null;
  if (preVersion && compareVersion(preVersion, localVersion) > 0) {
    const item = (prePackages || []).find((p) => Number(p.packageType) === 2) || null;
    if (item) {
      return {
        mode: 'predownload',
        version: preVersion,
        versionName: String((pre && pre.versionName) || preVersion),
        itemPackage: item,
        size: Number(pre.packageSize) || 0,
      };
    }
  }
  if (info.versionCode && compareVersion(info.versionCode, localVersion) > 0) {
    return {
      mode: 'update',
      version: info.versionCode,
      versionName: info.versionName,
      itemPackage: info.itemPackage,
      size: info.packageSize,
    };
  }
  return null;
}

/**
 * 检查版本与差异（界面「预下载面板」和「检查更新」都走这里）。
 * 返回结构与 electron/predownload.js 里其它 kind 对齐。
 */
async function checkUpstream({ channel, installRoot, onProgress } = {}) {
  const base = { supported: true, kind: 'azur', scope: 'self', updatedAt: new Date().toISOString() };
  const ctx = resolveChannel(channel);
  if (!ctx.ok) return { ...base, state: 'none', reason: ctx.error, installRoot };
  const root = installRoot || ctx.local.root;
  if (!root) {
    return { ...base, state: 'none', reason: '还没找到蓝色星原的安装目录', installRoot: '' };
  }

  const cfg = readVersionConfig({ root, launcherDir: ctx.launcherDir });
  if (!cfg.ok) {
    return {
      ...base,
      state: 'none',
      reason: cfg.error,
      installRoot: root,
      localVersion: ctx.local.version,
      launcherDir: ctx.launcherDir,
    };
  }
  const info = azur.summarizeConfig(cfg.config);
  const dirVer = readDirVersion(root);
  const localVersion = String(dirVer.version || ctx.local.version || '');
  if (dirVer.version && !ctx.local.version) {
    try { azurLauncher.ensureInstallRegistry(ctx.code, root); } catch { /* 静默补齐注册表 */ }
  }
  const target = resolveTarget(info, localVersion);

  if (!target) {
    return {
      ...base,
      state: 'none',
      reason: `已经是最新版本 ${localVersion || info.versionCode}`,
      installRoot: root,
      localVersion,
      latestVersion: info.versionCode,
      checkedAt: cfg.at,
      versionSource: cfg.source,
    };
  }

  const mismatch = detectManifestChannelMismatch(target.itemPackage, ctx.code);
  if (mismatch) {
    return {
      ...base,
      state: 'none',
      reason: `官方启动器缓存当前为 ${mismatch} 渠道清单，与目标渠道 ${ctx.code} 不一致；请先切到当前渠道并打开一次官方启动器再检查更新`,
      installRoot: root,
      localVersion,
      latestVersion: info.versionCode,
      checkedAt: cfg.at,
      versionSource: cfg.source,
    };
  }

  let diff = null;
  try {
    const manifest = await loadItemManifest(target.itemPackage, root, { onProgress });
    const parsed = azur.parseItemManifest(manifest.text);
    diff = azur.diffByStat(root, parsed.entries);
    /* 暂存里已经下好的部分也算「已就位」，让按钮能说「继续预下载」 */
    const staged = stagedStats(root, target.version, parsed.entries);
    const remaining = Math.max(0, (diff.bytesMissing + diff.bytesChanged) - staged.bytes);
    return {
      ...base,
      state: target.mode === 'predownload' ? 'available' : 'update',
      installRoot: root,
      localVersion,
      latestVersion: info.versionCode,
      targetVersion: target.version,
      targetVersionName: target.versionName,
      bytesTotal: diff.bytesMissing + diff.bytesChanged,
      bytesGame: diff.bytesMissing + diff.bytesChanged,
      bytesRemaining: remaining,
      storedBytes: staged.bytes,
      storedFiles: staged.files,
      totalFiles: parsed.entries.length,
      changedFiles: diff.missing + diff.changed,
      checkedAt: cfg.at,
      versionSource: cfg.source,
      reason:
        diff.missing + diff.changed === 0
          ? `文件已经全部就位，可以直接应用 ${target.version}`
          : `${diff.missing + diff.changed} 个文件需要下载`,
    };
  } catch (error) {
    return {
      ...base,
      state: 'none',
      reason: `读官方清单失败：${error.message}`,
      installRoot: root,
      localVersion,
      latestVersion: info.versionCode,
      targetVersion: target.version,
      checkedAt: cfg.at,
      versionSource: cfg.source,
    };
  }
}

/** 暂存目录里已下好的文件量与字节数（按清单逐项核对，命中才算）。 */
function stagedStats(root, version, entries) {
  const dir = path.join(root, STAGING_DIR, version);
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  for (const e of entries) {
    const abs = path.join(dir, e.rel);
    try {
      const st = fs.statSync(abs);
      if (st.size === e.size) {
        files += 1;
        bytes += e.size;
      }
    } catch {
      /* 没下到 */
    }
  }
  return { files, bytes };
}

/** 需要下载的条目：本地不一致 且 暂存里还没有正确副本。 */
function planEntries(root, version, entries) {
  const dir = path.join(root, STAGING_DIR, version);
  const list = [];
  for (const e of entries) {
    const localAbs = path.join(root, e.rel);
    let localOk = false;
    try {
      localOk = fs.statSync(localAbs).size === e.size;
    } catch {
      localOk = false;
    }
    if (localOk) continue;
    const stagedAbs = path.join(dir, e.rel);
    try {
      if (fs.statSync(stagedAbs).size === e.size) continue; // 已下好，应用时直接用
    } catch {
      /* 没下到 */
    }
    list.push(e);
  }
  return list;
}

/** 单文件下载：先落 .part，校验 md5 再改名，避免半截文件被当成完成。 */
async function downloadOne(entry, destAbs, signal) {
  const url = azur.CDN_ROOT + String(entry.remote).replace(/^\/+/, '');
  const tmp = destAbs + '.part';
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (signal && (signal.cancelled || signal.aborted)) throw new Error('已取消');
      const reqSignals = [AbortSignal.timeout(60000)];
      if (signal && typeof signal.aborted === 'boolean' && typeof signal.addEventListener === 'function') {
        reqSignals.push(signal);
      }
      const reqSignal = reqSignals.length > 1 && typeof AbortSignal.any === 'function'
        ? AbortSignal.any(reqSignals)
        : reqSignals[0];
      const res = await httpFetch(url, { signal: reqSignal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const md5 = crypto.createHash('md5').update(buf).digest('hex');
      if (entry.md5 && md5 !== entry.md5) throw new Error(`md5 不符（期望 ${entry.md5}，实际 ${md5}）`);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, destAbs);
      return buf.length;
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
      if (attempt === 2) throw new Error(`${entry.rel}: ${error.message}`);
    }
  }
  return 0;
}

/**
 * 下载（预下载 / 正式更新共用）：只下差异文件，写进 <root>\_hxl_predownload\<版本>\。
 */
async function downloadUpstream({ channel, installRoot, signal, onProgress } = {}) {
  const report = await checkUpstream({ channel, installRoot, onProgress });
  if (!report.supported || report.state === 'none' || !report.targetVersion) {
    return { ok: true, downloaded: 0, reused: 0, bytes: 0, note: report.reason || '没有可下载的内容' };
  }
  if (report.changedFiles === 0 && Number(report.storedFiles) > 0) {
    return { ok: true, downloaded: 0, reused: report.storedFiles, bytes: report.storedBytes, targetVersion: report.targetVersion };
  }

  const ctx = resolveChannel(channel);
  const root = report.installRoot || installRoot;
  const cfg = readVersionConfig({ root, launcherDir: ctx.launcherDir });
  if (!cfg.ok) throw new Error(cfg.error);
  const info = azur.summarizeConfig(cfg.config);
  const target = resolveTarget(info, String(report.localVersion || ''));
  if (!target) throw new Error('线上没有比本地更新的版本');

  const manifest = await loadItemManifest(target.itemPackage, root);
  const parsed = azur.parseItemManifest(manifest.text);
  const todo = planEntries(root, target.version, parsed.entries);
  const totalFiles = todo.length;
  const totalBytes = todo.reduce((s, e) => s + e.size, 0);
  if (!totalFiles) {
    return {
      ok: true,
      downloaded: 0,
      reused: parsed.entries.length,
      bytes: 0,
      targetVersion: target.version,
      note: '所有文件都已就位，可以直接应用',
    };
  }

  const dir = path.join(root, STAGING_DIR, target.version);
  fs.mkdirSync(dir, { recursive: true });
  writeState(root, { version: target.version, versionName: target.versionName, mode: target.mode, totalFiles, totalBytes, startedAt: Date.now() });

  let doneFiles = 0;
  let doneBytes = 0;
  const concurrency = 4;
  let cursor = 0;
  const emit = () => {
    if (!onProgress) return;
    onProgress({
      phase: 'download',
      current: `${doneFiles} / ${totalFiles} 个文件`,
      bytesDone: doneBytes,
      totalBytes,
      netBytes: doneBytes,
      total: totalFiles,
    });
  };

  const worker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= todo.length) return;
      const entry = todo[idx];
      if (signal && (signal.cancelled || signal.aborted)) throw new Error('已取消');
      await downloadOne(entry, path.join(dir, entry.rel), signal);
      doneFiles += 1;
      doneBytes += entry.size;
      emit();
    }
  };

  emit();
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, totalFiles) }, () => worker()));
  } finally {
    writeState(root, { version: target.version, versionName: target.versionName, mode: target.mode, totalFiles, totalBytes, doneFiles, doneBytes, updatedAt: Date.now() });
  }
  return { ok: true, downloaded: doneFiles, reused: parsed.entries.length - totalFiles, bytes: doneBytes, targetVersion: target.version };
}

function stateFile(root) {
  return path.join(cacheDirOf(root), 'predownload-state.json');
}

function writeState(root, state) {
  try {
    const dir = cacheDirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stateFile(root), JSON.stringify(state, null, 1), 'utf8');
  } catch {
    /* 状态写失败不影响下载 */
  }
}

/** 把暂存内容落到游戏目录，并更新注册表 / _index/version。 */
async function applyUpstream({ channel, installRoot, signal, onProgress } = {}) {
  const ctx = resolveChannel(channel);
  const root = installRoot || (ctx.local && ctx.local.root);
  if (!root) throw new Error('还没找到蓝色星原的安装目录');
  const cfg = readVersionConfig({ root, launcherDir: ctx.launcherDir });
  if (!cfg.ok) throw new Error(cfg.error);
  const info = azur.summarizeConfig(cfg.config);
  const dirVer = readDirVersion(root);
  const localVersion = String(dirVer.version || (ctx.local && ctx.local.version) || '');
  const target = resolveTarget(info, localVersion);
  if (!target) throw new Error('没有可应用的版本（本地已经是最新）');
  const mismatch = detectManifestChannelMismatch(target.itemPackage, ctx.code);
  if (mismatch) {
    throw new Error(`官方启动器缓存当前为 ${mismatch} 渠道清单，禁止直接应用到 ${ctx.code}，请先切到当前渠道并打开一次官方启动器`);
  }

  const manifest = await loadItemManifest(target.itemPackage, root);
  const parsed = azur.parseItemManifest(manifest.text);
  const dir = path.join(root, STAGING_DIR, target.version);
  const missingEntries = planEntries(root, target.version, parsed.entries);
  if (missingEntries.length > 0) {
    // 直接点「更新游戏」但此前没跑过预下载时，自动按需补齐差异文件，不再误抛「没有找到预下载内容」
    await downloadUpstream({ channel, installRoot: root, signal, onProgress });
  }

  let done = 0;
  const list = parsed.entries;
  const total = list.length;
  const emit = () => {
    if (!onProgress) return;
    onProgress({
      phase: 'install',
      current: `${done} / ${total} 个文件`,
      bytesDone: done,
      totalBytes: total,
      total,
    });
  };
  emit();

  for (const e of list) {
    if (signal && (signal.cancelled || signal.aborted)) throw new Error('已取消');
    const localAbs = path.join(root, e.rel);
    /* 本地已经一致就跳过（更新是增量的，多数文件不用动） */
    let localOk = false;
    try {
      localOk = fs.statSync(localAbs).size === e.size;
    } catch {
      localOk = false;
    }
    if (!localOk) {
      const stagedAbs = path.join(dir, e.rel);
      if (!fs.existsSync(stagedAbs)) {
        throw new Error(`暂存里缺少文件：${e.rel}（请重新预下载）`);
      }
      fs.mkdirSync(path.dirname(localAbs), { recursive: true });
      fs.copyFileSync(stagedAbs, localAbs);
    }
    done += 1;
    if (done % 200 === 0) emit();
  }
  emit();

  /* ── 清理旧版本残留（官方 cleanLastVersionFiles 的同构做法）──────────
   * 官方是拿「上一版清单」和「新版清单」对差，把只存在于旧版清单里的文件删掉。
   * 我们同样做：上一版清单存 <root>\_hxl_cache\applied-manifest.json，
   * 新版清单里没有的条目就是残留。
   * 另外把版本配置里的 clearList（当前为空）也并进来 —— 它是个兼容位，
   * 官方目前不读它，但凡它以后真的下发内容，我们照删。
   */
  const cleanup = cleanupStale({ root, entries: list, clearList: info.clearList, version: target.version });

  /* 升级前先备份版本标记：注册表四项 + _index\version 原文，出问题能原地还原 */
  const backupFile = backupVersionMarks({ code: ctx.code, root });

  /* 版本标记：注册表 + _index/version（官方启动器读的就这两处） */
  writeVersionMarks({
    code: ctx.code,
    root,
    version: target.version,
    versionName: target.versionName,
    mode: target.mode,
  });
  /* 应用完清掉暂存，避免下次又判成「已下好」 */
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  return {
    ok: true,
    tag: target.version,
    version: target.version,
    applied: done,
    backup: backupFile,
    removed: cleanup.removed,
    prunedDirs: cleanup.prunedDirs,
    kind: 'azur',
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 旧版本残留清理
 * ────────────────────────────────────────────────────────────────────────── */

const APPLIED_MANIFEST = path.join(CACHE_DIR, 'applied-manifest.json');

function readAppliedManifest(root) {
  try {
    const obj = JSON.parse(fs.readFileSync(path.join(root, APPLIED_MANIFEST), 'utf8'));
    return obj && Array.isArray(obj.files) ? obj : null;
  } catch {
    return null;
  }
}

function writeAppliedManifest(root, version, entries) {
  try {
    const dir = cacheDirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(root, APPLIED_MANIFEST),
      JSON.stringify({ version, at: Date.now(), files: entries.map((e) => e.rel) }),
      'utf8'
    );
  } catch {
    /* 记录失败最多导致下次少删几个残留文件，不影响升级本身 */
  }
}

/** 把相对路径安全地解析到游戏目录里：越界（..）或落到根目录本身一律拒绝。 */
function safeInside(root, rel) {
  const text = String(rel || '').trim();
  if (!text) return '';
  const abs = path.resolve(root, text);
  const relative = path.relative(root, abs);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return '';
  return abs;
}

/** 删完文件后，把因此变空的父目录逐级收掉（只收到游戏根目录为止）。 */
function pruneEmptyDirs(absFile, root) {
  let dir = path.dirname(absFile);
  let removed = 0;
  const rootAbs = path.resolve(root);
  while (dir && path.resolve(dir) !== rootAbs) {
    let names = null;
    try { names = fs.readdirSync(dir); } catch { break; }
    if (names.length) break;
    try { fs.rmdirSync(dir); } catch { break; }
    removed += 1;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return removed;
}

/**
 * 删掉「上一版有、这一版没有」的文件。
 *
 * 安全边界：
 *   · 只删清单里出现过的相对路径，不扫目录、不按通配删；
 *   · 路径解析后必须仍在游戏目录内；
 *   · `_index`、`_hxl_cache`、`_hxl_predownload` 一律跳过（那是我们和官方的账本）。
 */
function cleanupStale({ root, entries, clearList, version = '' }) {
  const prev = readAppliedManifest(root);
  const keep = new Set(entries.map((e) => String(e.rel).toLowerCase()));
  const stale = [];
  if (prev) {
    for (const rel of prev.files) {
      if (!keep.has(String(rel).toLowerCase())) stale.push(rel);
    }
  }
  if (Array.isArray(clearList)) {
    for (const item of clearList) {
      const rel = typeof item === 'string' ? item : String((item && (item.filePath || item.path)) || '');
      if (rel) stale.push(rel);
    }
  }

  let removed = 0;
  let prunedDirs = 0;
  for (const rel of stale) {
    const first = String(rel).split(/[\\/]/)[0];
    if (['_index', CACHE_DIR, STAGING_DIR].includes(first)) continue;
    const abs = safeInside(root, rel);
    if (!abs) continue;
    let st = null;
    try { st = fs.statSync(abs); } catch { continue; }
    if (st.isDirectory()) {
      try { fs.rmSync(abs, { recursive: true, force: true }); removed += 1; } catch { /* 忽略 */ }
      continue;
    }
    try {
      fs.unlinkSync(abs);
      removed += 1;
      prunedDirs += pruneEmptyDirs(abs, root);
    } catch {
      /* 文件被占用 / 已不存在都跳过，不影响升级结果 */
    }
  }
  writeAppliedManifest(root, String(version || ''), entries);
  return { removed, prunedDirs, stale: stale.length };
}

/**
 * 升级前把版本标记备份一份（用户 2026-12-12 要求）。
 *
 * 备份内容就三样，出问题时能原地还原：
 *   · 注册表 Path / Version / VersionName / preDownloadVersion
 *   · <root>\_index\version 的原文
 * 文件落在 <root>\_hxl_cache\version-backup-<时间戳>.json，只保留最近 3 份。
 */
function backupVersionMarks({ code, root }) {
  try {
    const dir = cacheDirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    const local = azur.readLocalVersion(code);
    let indexVersion = '';
    try {
      indexVersion = fs.readFileSync(path.join(root, '_index', 'version'), 'utf8');
    } catch {
      indexVersion = '';
    }
    const stamp = new Date()
      .toISOString()
      .replace(/[-:T.]/g, '')
      .slice(0, 14);
    const file = path.join(dir, `version-backup-${stamp}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify({ at: Date.now(), code, root, registry: local, indexVersion }, null, 1),
      'utf8'
    );
    /* 只留最近 3 份，避免一路攒成垃圾 */
    const backups = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith('version-backup-'))
      .sort();
    while (backups.length > 3) {
      try { fs.unlinkSync(path.join(dir, backups.shift())); } catch { /* 忽略 */ }
    }
    return file;
  } catch {
    return '';
  }
}

/** 写注册表与 _index/version；不动 Path（那是安装位置，改它会让官方启动器找不到游戏）。 */
function writeVersionMarks({ code, root, version, versionName, mode }) {
  const gameId = azur.GAME_ID[code] || '35';
  const key = `HKCU\\SOFTWARE\\AzurPromilia\\${gameId}_${code}`;
  const reg = (name, value) => {
    try {
      execFileSync('reg', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', String(value), '/f'], {
        timeout: 8000,
        windowsHide: true,
      });
    } catch {
      /* 注册表写失败时至少 _index/version 是对的，界面会读它 */
    }
  };
  reg('Version', version);
  reg('VersionName', versionName);
  if (mode === 'predownload') reg('preDownloadVersion', version);
  try {
    const dir = path.join(root, '_index');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'version'), JSON.stringify({ version, versionName }), 'utf8');
  } catch {
    /* 忽略 */
  }
}

/** 有没有可复用的暂存（界面「继续预下载」用）。 */
function hasCache({ channel, installRoot } = {}) {
  const ctx = resolveChannel(channel);
  const root = installRoot || (ctx.local && ctx.local.root);
  if (!root) return false;
  const base = path.join(root, STAGING_DIR);
  try {
    return fs.readdirSync(base).some((name) => {
      const dir = path.join(base, name);
      try { return fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length > 0; } catch { return false; }
    });
  } catch {
    return false;
  }
}

/** 清掉暂存。 */
async function clearUpstream({ installRoot, channel } = {}) {
  const ctx = resolveChannel(channel);
  const root = installRoot || (ctx.local && ctx.local.root);
  if (!root) return { ok: true };
  try { fs.rmSync(path.join(root, STAGING_DIR), { recursive: true, force: true }); } catch { /* 忽略 */ }
  return { ok: true };
}

/** 流式算 md5（79 GiB 全量校验不能一次性读进内存）。 */
function md5File(abs) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("md5");
    const stream = fs.createReadStream(abs);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * 扫一遍「哪些文件坏了」：缺失 / 大小不符直接算坏，大小相同的再算 md5。
 * limit > 0 时只扫前 N 个（自检用）。
 */
async function scanBroken({ root, entries, signal, onProgress, limit = 0 }) {
  const list = limit > 0 ? entries.slice(0, limit) : entries;
  const totalBytes = list.reduce((sum, e) => sum + e.size, 0);
  const total = list.length;
  const broken = [];
  let done = 0;
  let bytes = 0;
  let cursor = 0;
  const emit = () => {
    if (!onProgress) return;
    onProgress({
      phase: "verify",
      current: `${done} / ${total} 个文件` ,
      bytesDone: bytes,
      verifiedBytes: bytes,
      totalBytes,
      total,
    });
  };
  const worker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= list.length) return;
      const e = list[idx];
      if (signal && (signal.cancelled || signal.aborted)) throw new Error("已取消");
      const abs = path.join(root, e.rel);
      let st = null;
      try { st = fs.statSync(abs); } catch { st = null; }
      let bad = false;
      if (!st || st.size !== e.size) bad = true;
      else {
        try {
          const md5 = await md5File(abs);
          if (md5 !== e.md5) bad = true;
        } catch {
          bad = true;
        }
      }
      if (bad) broken.push(e);
      done += 1;
      bytes += e.size;
      if (done % 200 === 0) emit();
    }
  };
  emit();
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  emit();
  return { broken, checked: total, totalBytes };
}

/** 把坏文件从 CDN 直接重下到原位（先 .part，md5 通过才改名）。 */
async function repairEntries({ root, entries, signal, onProgress }) {
  const total = entries.length;
  const totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
  let done = 0;
  let bytes = 0;
  let cursor = 0;
  const emit = () => {
    if (!onProgress) return;
    onProgress({
      phase: "download",
      current: `修补 ${done} / ${total} 个文件`,
      bytesDone: bytes,
      netBytes: bytes,
      totalBytes,
      total,
    });
  };
  const worker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= entries.length) return;
      const e = entries[idx];
      if (signal && (signal.cancelled || signal.aborted)) throw new Error("已取消");
      await downloadOne(e, path.join(root, e.rel), signal);
      done += 1;
      bytes += e.size;
      if (done % 50 === 0) emit();
    }
  };
  emit();
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  emit();
  return { repaired: done, bytes };
}

/**
 * 修复：按当前线上清单逐文件校验（md5），坏的全部重下。
 * 与「更新」的区别是不改版本号、不动暂存，直奔原位补齐。
 */
async function repairUpstream({ channel, installRoot, signal, onProgress } = {}) {
  const ctx = resolveChannel(channel);
  const root = installRoot || (ctx.local && ctx.local.root);
  if (!root) throw new Error("还没找到蓝色星原的安装目录");
  const cfg = readVersionConfig({ root, launcherDir: ctx.launcherDir });
  if (!cfg.ok) throw new Error(cfg.error);
  const info = azur.summarizeConfig(cfg.config);
  if (!info.itemPackage) throw new Error("版本配置里没有文件清单，无法修复");
  const manifest = await loadItemManifest(info.itemPackage, root, { onProgress });
  const parsed = azur.parseItemManifest(manifest.text);
  if (onProgress) onProgress({ phase: "verify", current: "正在逐个校验文件（4 万文件 / 79 GiB，需要几分钟）…" });
  const scan = await scanBroken({ root, entries: parsed.entries, signal, onProgress });
  let repaired = 0;
  let bytes = 0;
  if (scan.broken.length) {
    const result = await repairEntries({ root, entries: scan.broken, signal, onProgress });
    repaired = result.repaired;
    bytes = result.bytes;
  }
  return {
    ok: true,
    kind: "azur",
    version: info.versionCode,
    checked: scan.checked,
    broken: scan.broken.length,
    repaired,
    bytes,
  };
}
module.exports = {
  compareVersion,
  checkUpstream,
  downloadUpstream,
  applyUpstream,
  hasCache,
  clearUpstream,
  resolveTarget,
  resolveChannel,
  readDirVersion,
  detectManifestChannelMismatch,
  readVersionConfig,
  loadItemManifest,
  _downloadOne: downloadOne,
  repairUpstream,
  backupVersionMarks,
  _scanBroken: scanBroken,
  _repairEntries: repairEntries,
  _cleanupStale: cleanupStale,
};
