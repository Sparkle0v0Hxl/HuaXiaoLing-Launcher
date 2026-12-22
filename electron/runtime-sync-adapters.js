'use strict';

/**
 * 各游戏「更新后运行时自动同步」适配层。
 *
 * 把各渠道官方清单 + 官方下载回调映射到 runtimeSync.syncRuntimeTree 的统一口径：
 *   · 鸣潮（kuro）：官方 bundle 清单（md5）+ CDN 下载；
 *   · 明日方舟 Yostar 三区：官方 CRC64 清单 + Yostar CDN 下载；
 *   · 明日方舟国服 / B服 / 台服：鹰角 / Gryphline 加密清单（md5）+ 分卷下载；
 *   · 蓝色星原三渠道：优先官方 AES 加密清单（md5），拿不到时退回渠道件 + 同内容重连；
 *   · 白银之城的调用点在 main.js（silver-packages.fetchFileList / downloadOne）。
 *
 * 纯 node 模块，不 require Electron；所有外部依赖都可注入，便于单测。
 */

const runtimeSync = require('./runtime-sync');

function cleanRel(rel) {
  return String(rel || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

/** 鸣潮官方清单 → syncRuntimeTree 清单项。 */
function kuroSyncManifest(remote, { buildDownloadUrl } = {}) {
  const index = remote && remote.index ? remote.index : {};
  const files = remote && remote.manifest && Array.isArray(remote.manifest.files) ? remote.manifest.files : [];
  const list = [];
  for (const file of files) {
    const rel = cleanRel(file && file.path);
    if (!rel) continue;
    list.push({
      rel,
      size: Number(file.size) || 0,
      md5: String(file.hash || '').toLowerCase(),
      url: buildDownloadUrl(index.cdnUrl, file.baseUrl || index.baseUrl, rel),
    });
  }
  return list;
}

/** Yostar 官方清单 → syncRuntimeTree 清单项（CRC64 走 verifyFile 注入）。 */
function yostarSyncManifest(remote, { buildDownloadUri } = {}) {
  const manifest = remote && remote.manifest ? remote.manifest : {};
  const cdn = remote && remote.cdn ? remote.cdn : {};
  const domain = cdn.primaryCdn || cdn.backUpCdn || '';
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  const list = [];
  for (const file of files) {
    const rel = cleanRel(file && file.path);
    if (!rel) continue;
    list.push({
      rel,
      size: Number(file.size) || 0,
      crc64: String(file.hash == null ? '' : file.hash).trim(),
      url: buildDownloadUri(domain, manifest.source, rel),
    });
  }
  return list;
}

/** 更新后同步鸣潮运行时（官服 / B服；国际服不支持互切）。 */
async function syncKuroRuntime({
  runtimeRoot,
  sourceRoot,
  channel,
  bundle,
  signal,
  onProgress = () => {},
  log = () => {},
  deps = {},
} = {}) {
  const kuro = deps.kuroPacks || require('./kuro-packs');
  const profile = kuro.profileFor(channel);
  if (!profile) throw new Error(`没有对应的鸣潮渠道（${channel || '(空)'}）`);
  if (profile.channel === 'global') {
    throw new Error('鸣潮国际服与国服内容几乎不同，不支持硬链接互切');
  }
  const wantBundle = kuro.normalizeBundleName(bundle) || (await kuro.readLocalBundle(runtimeRoot));
  const remote = await kuro.loadRemoteTargetPackage(profile, wantBundle);
  const manifest = kuroSyncManifest(remote, { buildDownloadUrl: kuro.buildDownloadUrl });
  const result = await runtimeSync.syncRuntimeTree({
    runtimeRoot,
    manifest,
    sourceRoots: sourceRoot ? [sourceRoot] : [],
    isProtected: (rel) =>
      runtimeSync.isProtectedPath(rel) ||
      (typeof kuro.mustCopyForCrossRuntime === 'function'
        ? kuro.mustCopyForCrossRuntime(rel)
        : false),
    downloadFile: (entry, tempPath, ctx = {}) =>
      kuro.downloadOne({
        url: entry.url,
        dest: tempPath,
        expectedSize: entry.size,
        expectedHash: entry.md5,
        signal: signal || ctx.signal,
      }),
    onProgress,
    signal,
  });
  if (result.ok) {
    const version = remote.index.version;
    await kuro.writeMetadata(runtimeRoot, {
      config: {
        channel: profile.channel,
        name: profile.name,
        version,
        exe: profile.defaultExe,
      },
      manifest: {
        channel: profile.channel,
        version,
        files: remote.manifest.files,
      },
    });
    if (typeof kuro.writeLauncherConfig === 'function') {
      await kuro
        .writeLauncherConfig({
          installRoot: runtimeRoot,
          channel: profile.channel,
          version,
          bundle: remote.index.bundle,
          packs: remote.index.packNames,
        })
        .catch((error) => log(`[kuro] 写官方记账失败：${error.message}`));
    }
  }
  return result;
}

/** 更新后同步 Yostar 三区运行时（CRC64 清单校验）。 */
async function syncYostarRuntime({
  runtimeRoot,
  sourceRoot,
  channel,
  signal,
  onProgress = () => {},
  deps = {},
} = {}) {
  const yostar = deps.yostarPacks || require('./yostar-packs');
  const profile = yostar.profileFor(channel);
  if (!profile) throw new Error(`没有对应的 Yostar 渠道（${channel || '(空)'}）`);
  const remote = await yostar.loadRemoteTargetPackage(profile);
  const manifest = yostarSyncManifest(remote, { buildDownloadUri: yostar.buildDownloadUri });
  const result = await runtimeSync.syncRuntimeTree({
    runtimeRoot,
    manifest,
    sourceRoots: sourceRoot ? [sourceRoot] : [],
    verifyFile: async (file, entry) => {
      if (!entry.crc64 || typeof yostar.crc64File !== 'function') return false;
      return (await yostar.crc64File(file, { signal })) === String(entry.crc64).trim();
    },
    downloadFile: (entry, tempPath, ctx = {}) =>
      yostar.downloadOne({
        url: entry.url,
        dest: tempPath,
        expectedSize: entry.size,
        expectedHash: entry.crc64,
        signal: signal || ctx.signal,
      }),
    onProgress,
    signal,
  });
  if (result.ok) {
    await yostar.writeMetadata(runtimeRoot, {
      config: yostar.metadataConfigFor(remote.config, profile),
      manifest: {
        name: profile.tag,
        version: remote.config.version,
        basis: remote.config.basis,
        files: remote.manifest.files,
      },
    });
  }
  return result;
}

/** 更新后同步明日方舟国服 / B服 / 台服运行时（鹰角 / Gryphline md5 清单）。 */
async function syncArknightsCnRuntime({
  runtimeRoot,
  sourceRoot,
  channel,
  signal,
  onProgress = () => {},
  deps = {},
} = {}) {
  const packs = deps.endfieldPacks || require('./endfield-packs');
  const profile =
    channel === 'taiwan'
      ? packs.ARKNIGHTS_TW_PROFILE
      : channel === 'bilibili'
        ? packs.ARKNIGHTS_BILIBILI_PROFILE
        : packs.ARKNIGHTS_OFFICIAL_PROFILE;
  const remote = await packs.loadRemoteManifest(profile, true);
  const base = String(remote.base || '').replace(/\/+$/, '');
  const manifest = [];
  for (const file of remote.files || []) {
    const rel = cleanRel(file.path || file.urlPath);
    if (!rel) continue;
    manifest.push({
      rel,
      size: Number(file.size) || 0,
      md5: String(file.md5 || '').toLowerCase(),
      url: `${base}/${cleanRel(file.urlPath || file.path)}`,
    });
  }
  const synced = await runtimeSync.syncRuntimeTree({
    runtimeRoot,
    manifest,
    sourceRoots: sourceRoot ? [sourceRoot] : [],
    downloadFile: (entry, tempPath, ctx = {}) =>
      packs.downloadPackFile(entry.url, tempPath, { size: entry.size, signal: signal || ctx.signal }),
    onProgress,
    signal,
  });
  /*
   * 审计 B1：自动同步走的是 syncRuntimeTree，不会像 updateEndfieldGame 那样
   * 写 .vela-game-state.json。同步成功后把状态补齐，避免启动时
   * checkEndfieldUpdateNotice 因状态版本落后而弹一次「发现新版本」的误提示
   * （它最终会做字节复核自纠，但那一次提示是用户能感知的抖动）。
   * 失败不阻断同步结果，只记进日志字段。
   */
  let stateWritten = null;
  try {
    if (synced && synced.ok !== false) {
      stateWritten = await packs.writeEndfieldState({ root: runtimeRoot, remote });
    }
  } catch (error) {
    stateWritten = { ok: false, error: error && error.message };
  }
  return synced && Object.keys(synced).length ? { ...synced, stateWritten } : { ok: true, stateWritten };
}

/**
 * 校验官方清单确实属于目标渠道。
 * 三渠道共用同一个 syncstation 清单协议，但版本配置来自官方启动器缓存 ——
 * 用户切换过启动器渠道后缓存可能还是别的渠道那份，直接拿来同步会串渠道。
 * 判据：B服用内置渠道件、国际服用内置 C500 差异清单抽样比对 size + md5；
 * 官服不设限（官服清单对另外两渠道只会在同步时触发大量下载，不会串身份）。
 */
function manifestMatchesAzurChannel(channel, entries, channelFiles) {
  if (!channelFiles) return true;
  const code = typeof channelFiles.channelCodeOf === 'function' ? channelFiles.channelCodeOf(channel) : '';
  /*
   * 官服（C000）不设限：官服清单对另外两渠道只会在同步时触发大量下载，
   * 不会串渠道身份（渠道差异文件是 C001/C500 才有），保持原有行为。
   */
  if (!code || code === 'C000') return true;
  const byRel = new Map();
  for (const entry of entries || []) {
    const rel = cleanRel(entry.rel || entry.path).toLowerCase();
    if (rel) byRel.set(rel, entry);
  }
  /*
   * 样本量取到该渠道的全部可取条目（至少 16 条，够覆盖差异文件的主体），
   * 判据从「任一条命中」收紧为「每一条都必须命中」。
   *
   * 为什么必须 every（2026-12-17 审计 A1）：
   *   旧判据用 .some()，前 8 条里只要有一条 size+md5 与目标渠道吻合就放行。
   *   官方启动器缓存里的版本配置若串到别的渠道，只要这 8 条里恰好有一条
   *   （或多条）与目标渠道同内容，就会把串渠道清单当成目标渠道清单，
   *   按它对齐运行时 → 不中文件走下载，把目标渠道运行时写上错误内容。
   *   串一次就是整树污染且无报错。宁可拒绝后回落到渠道件自愈（fallback 已覆盖），
   *   也不可放过。
   */
  let samples = [];
  if (code === 'C001') {
    samples = (channelFiles.CHANNEL_FILES || []).filter((item) => item && !item.dir && String(item.rel || ''));
  } else if (code === 'C500') {
    const plan = typeof channelFiles.loadC500Plan === 'function' ? channelFiles.loadC500Plan() : null;
    samples = plan && Array.isArray(plan.need) ? plan.need : [];
  }
  if (!samples.length) return true;
  return samples.every((sample) => {
    const hit = byRel.get(String(sample.rel || '').toLowerCase());
    if (!hit) return false;
    return (
      Number(hit.size) === Number(sample.size) &&
      String(hit.md5 || '').toLowerCase() === String(sample.md5 || '').toLowerCase()
    );
  });
}

async function buildAzurSyncManifest({ predownload, azur, channel, sourceRoot, runtimeRoot, channelFiles }) {
  const ctx = predownload.resolveChannel(channel);
  if (!ctx || !ctx.ok) throw new Error((ctx && ctx.error) || '没有找到对应渠道的启动器配置');
  const cfg = predownload.readVersionConfig({ root: sourceRoot || runtimeRoot, launcherDir: ctx.launcherDir });
  if (!cfg || !cfg.ok) throw new Error((cfg && cfg.error) || '还没有拿到官方最新版本配置');
  const info = azur.summarizeConfig(cfg.config);
  if (!info.itemPackage) throw new Error('版本配置里没有 item 清单');
  const loaded = await predownload.loadItemManifest(info.itemPackage, sourceRoot || runtimeRoot);
  const parsed = azur.parseItemManifest(loaded.text);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  if (!manifestMatchesAzurChannel(channel, entries, channelFiles)) {
    throw new Error(`${channel} 的版本配置清单与目标渠道不匹配（可能是官方启动器缓存里的其它渠道配置）`);
  }
  return entries
    .map((entry) => ({
      rel: cleanRel(entry.rel),
      size: Number(entry.size) || 0,
      md5: String(entry.md5 || '').toLowerCase(),
      remote: String(entry.remote || ''),
      url: azur.CDN_ROOT + String(entry.remote || '').replace(/^\/+/, ''),
    }))
    .filter((item) => item.rel);
}

/**
 * 更新后同步蓝色星原三渠道运行时：
 *   · 有官方逐文件清单（含 md5 / CDN 路径）→ 按清单逐文件对齐（同内容链接、差异下载、清单外移入备份）；
 *   · 拿不到版本配置 / 清单（官方启动器从没跑过等）→ 退回渠道件自愈 + 同内容重连。
 */
async function syncAzurRuntime({
  runtimeRoot,
  sourceRoot,
  channel,
  signal,
  onProgress = () => {},
  log = () => {},
  deps = {},
} = {}) {
  const predownload = deps.azurPredownload || require('./azur-predownload');
  const azur = deps.azurPackages || require('./azur-packages');
  const azurChannelFiles = deps.azurChannelFiles || require('./azur-channel-files');
  let manifest = null;
  try {
    manifest = await buildAzurSyncManifest({
      predownload,
      azur,
      channel,
      sourceRoot,
      runtimeRoot,
      channelFiles: azurChannelFiles,
    });
  } catch (error) {
    log(`[azur] 读取官方逐文件清单失败（${error.message}），退回渠道件自愈 + 同内容重连`);
  }
  if (manifest && manifest.length) {
    return runtimeSync.syncRuntimeTree({
      runtimeRoot,
      manifest,
      sourceRoots: sourceRoot ? [sourceRoot] : [],
      downloadFile: (entry, tempPath, ctx = {}) =>
        predownload._downloadOne(entry, tempPath, signal || ctx.signal),
      onProgress,
      signal,
    });
  }
  const runtime = deps.runtime || require('./runtime');
  const channelFiles = await azurChannelFiles.ensureChannelRuntime({
    root: runtimeRoot,
    channel,
    onLog: log,
    onProgress,
    signal,
  });
  let repaired = { relinked: 0, failed: 0, errors: [] };
  if (typeof runtime.repairRuntimeLinks === 'function') {
    repaired = await runtime.repairRuntimeLinks({
      runtimeRoot,
      sourceRoots: sourceRoot ? [sourceRoot] : [],
      signal,
    });
  }
  /*
   * 补齐主链路用的统计字段（2026-12-17 审计 B2）：
   *   主日志读 linked/downloaded/deleted/failed（electron/main.js），
   *   旧返回缺这四个字段，日志恒显示 0，实际回退路径修了/下了多少看不出来。
   *   linked = 同内容重连数；downloaded = 渠道件下载数；
   *   deleted = 被替换的旧渠道件数（替换即「删掉旧渠道身份文件」）；
   *   failed = 两边错误合计。
   */
  const channelErrors = Array.isArray(channelFiles?.errors) ? channelFiles.errors : [];
  const failed = (repaired.failed || 0) + channelErrors.length;
  return {
    ok: channelFiles ? channelFiles.ok !== false : true,
    fallback: true,
    linked: repaired.relinked || 0,
    downloaded: channelFiles?.downloaded || 0,
    deleted: channelFiles?.replaced || 0,
    failed,
    channelFiles,
    repaired,
  };
}

module.exports = {
  cleanRel,
  kuroSyncManifest,
  yostarSyncManifest,
  syncKuroRuntime,
  syncYostarRuntime,
  syncArknightsCnRuntime,
  manifestMatchesAzurChannel,
  syncAzurRuntime,
};
