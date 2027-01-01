'use strict';

/**
 * 白银之城（Silver Palace）资源链 —— 自实现清单 + 下载 + 修复
 *
 * 逆向结论见 docs/逆向-白银之城Lys加密-20261213.md。这里只描述「为什么能这么做」：
 *
 *   1. 清单文件与 pak 实体都在 CDN 上，**完全免签**。
 *      官方接口 getGameDataV7 的响应里写着 `openCdnAuth:false`，cdnAuthMap 里八个节点
 *      全是 false；实测直接 GET 返回 200、Range 返回 206（支持断点续传）。
 *   2. 清单内容是 AES-256-CBC + PKCS#7 加密的 JSON，key/iv 硬编码在官方启动器里
 *      （launcher `AesManager` 构造时传入），已经实测解密成功：
 *        key = 'vs0U9Jo1Iz3TpEfnTORHm7Eh'（24 ASCII → AES-192）
 *        iv  = '1aORFg5tC2AT5MBM'        （16 ASCII）
 *      解出来是 {"version":"1.0.0.0","files":[{file_path,size,full_md5,url}...]}。
 *   3. 因此「修复」可以完全自主：拿清单 → 逐文件比 size / md5 → 不一致的按 url 从
 *      CDN 重下（多节点轮换 + Range 续传 + 下完再校验 md5）。
 *
 * 不能自主的部分（诚实登记，不要假装能做）：
 *   · 「最新版本号」来自加密接口 getGameDataV7（Lys 头 + ECDH 派生 AES-GCM），
 *     请求体加密目前没攻破，所以**发现新版本**只能依赖下面 KNOWN 快照 + CDN 探测，
 *     探测到清单目录 404 就说明版本变了，此时提示用户去官方启动器更新。
 *   · 也就是说：本模块保证「当前版本的修复 / 重下」可用；「跨版本预下载」需要新清单，
 *     而新清单的 URL 里带着构建批次 `<build>`，这个值只能从加密接口拿。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { httpFetch } = require('./http-fetch');

/* ── 常量 ──────────────────────────────────────────────────────────── */

const MANIFEST_KEY = 'vs0U9Jo1Iz3TpEfnTORHm7Eh'; // 24 字节 → AES-192
const MANIFEST_IV = '1aORFg5tC2AT5MBM';          // 16 字节 → CBC IV
const MANIFEST_ALG = 'aes-192-cbc';

/** 三个等价节点（官方接口 mainPackageCdnNodes 原文顺序）。 */
const CDN_NODES = [
  'https://sppkgprod.happyelement.com.cn/',
  'https://sppkgob.leyuansu.com/',
  'https://sppkgob.happyelement.cn/',
];

/** 国际服的三个等价节点（getGameDataV7 的 mainPackageCdnNodes 原文）。 */
const CDN_NODES_GLOBAL = [
  'https://sppkgprod.silverpalacegame.com/',
  'https://sppkgob.elementagames.com/',
  'https://sppkgob.silverpalacegame.com/',
];

/**
 * 渠道快照表（2026-12-13 用 refresh-snapshot.py 逐渠道实测抓取）。
 *
 * 每个渠道一份，**不能互相顶替**：
 *   · region     —— 官服 / B服 都是 cn_release（B服接口原文 launchPlatform=bilibili），
 *                   国际服是 glb_release；
 *   · build      —— 构建批次，写在清单 URL 里。官服 20261209、B服 20261128、国际服 20261212，
 *                   三个都不一样，拿官服的 build 去拼 B服 的清单地址必然 404；
 *   · index      —— 逐文件清单的序号。官服 44、B服 38、国际服 61；
 *                   全量包清单序号官服 43、B服 37、国际服 60。
 *   · version    —— 游戏包版本。官服 / B服 1.0.0.0，国际服 1.0.1.0。
 *
 * 这三份都是「接口下发的 fileListManifest」，也就是各渠道官方启动器自己认的那一份。
 * 以后官方发新版本时，用 scripts/silver/refresh-snapshot.py --channel X 重抓一份替换即可；
 * 官服的 KNOWN 仍然由那个脚本的 --write 维护，渠道快照只在这里手工更新（脚本会打印三要素）。
 */
const CHANNEL_SNAPSHOTS = {
  official: {
    channel: 'official',
    label: '官服',
    region: 'cn_release',
    version: '1.0.0.0',
    build: '20261209-101353-136',
    index: 44,
    fullPackageIndex: 43,
    /** 接口下发的 fileListManifest.manifestFileMd5。 */
    fileManifestMd5: '530d15e5a84c4a50b344c7e081bdfc35',
    cdnNodes: CDN_NODES,
    verifiedAt: '2026-12-13',
  },
  bilibili: {
    channel: 'bilibili',
    label: 'B服',
    region: 'cn_release',
    version: '1.0.0.0',
    build: '20261128-235708-494',
    index: 38,
    fullPackageIndex: 37,
    fileManifestMd5: '421c08a53aa5ded5eb79bf9e968595e6',
    cdnNodes: CDN_NODES,
    verifiedAt: '2026-12-13',
  },
  global: {
    channel: 'global',
    label: '国际服',
    region: 'glb_release',
    version: '1.0.1.0',
    build: '20261212-231229-972',
    index: 61,
    fullPackageIndex: 60,
    fileManifestMd5: 'b0b7a899ea3d508a587c33f5b178fb10',
    cdnNodes: CDN_NODES_GLOBAL,
    verifiedAt: '2026-12-13',
  },
};

/**
 * 官服快照（保持原来的名字，避免已接入的地方全改）。
 * 只代表官服，**不是**「默认渠道」——按渠道取快照一律走 snapshotOf(channel)。
 */
const KNOWN = {
  version: CHANNEL_SNAPSHOTS.official.version,
  build: CHANNEL_SNAPSHOTS.official.build,
  /** zip_manifest_44 的 md5，用来判断 CDN 上的清单是否被重新打包。 */
  fileManifestMd5: CHANNEL_SNAPSHOTS.official.fileManifestMd5,
};

/** 取某渠道的快照；不传或认不出的渠道回落到官服（和以前的行为一致）。 */
function snapshotOf(channel) {
  const key = String(channel || '').trim().toLowerCase();
  return CHANNEL_SNAPSHOTS[key] || CHANNEL_SNAPSHOTS.official;
}

/** 渠道中文名（错误文案用）。 */
function channelLabel(channel) {
  const snap = snapshotOf(channel);
  return snap.label || '官服';
}

/**
 * 不参与校验的路径前缀。
 * `SilverPalace/Saved/` 是存档、日志、下载缓存、patch 状态，运行时一直在变；
 * 拿发布清单去校验它只会得到一堆假阳性，而且「修复」覆盖它等于毁存档。
 */
const SKIP_PREFIXES = ['SilverPalace/Saved/', 'SilverPalace/Saved'];

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/* ── 工具 ──────────────────────────────────────────────────────────── */

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

async function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 清单文件在 CDN 上的相对路径。
 *
 * 第一段是渠道 region：官服 / B服 是 cn_release，国际服是 glb_release。
 * 以前这里把 `cn_release` 写死，国际服的 61 号清单一取就是 403/404 ——
 * 快照表里明明记着 region，拼路径时却没用上。
 */
function manifestRelPath(version, build, index, region = 'cn_release') {
  return `${region || 'cn_release'}/Win64/Release/${version}/${build}/files/zip_manifest_${index}_encrypt.json`;
}

/** 解一份 `{"encryptData":"..."}` 清单。 */
function decryptManifest(buf) {
  const outer = JSON.parse(buf.toString('utf8'));
  if (!outer || typeof outer.encryptData !== 'string') {
    throw new Error('清单格式不对：缺少 encryptData');
  }
  const raw = Buffer.from(outer.encryptData, 'base64');
  const decipher = crypto.createDecipheriv(MANIFEST_ALG, Buffer.from(MANIFEST_KEY), Buffer.from(MANIFEST_IV));
  const plain = Buffer.concat([decipher.update(raw), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

async function getWithFallback(relPath, { timeout = 30000, expectJson = false, nodes = CDN_NODES } = {}) {
  const errors = [];
  for (const node of nodes) {
    const url = node + relPath;
    try {
      const res = await httpFetch(url, {
        headers: { 'user-agent': UA, accept: '*/*' },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) {
        errors.push(`${node} HTTP ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      return { buf, node, url };
    } catch (err) {
      errors.push(`${node} ${err.message}`);
    }
  }
  const err = new Error(`所有节点都失败：${errors.join(' / ')}`);
  err.attempts = errors;
  throw err;
}

/* ── 本地状态 ──────────────────────────────────────────────────────── */

/**
 * 读本地版本。
 * @param {string} gameDir 游戏根目录（含 SilverPalace/ 与 Engine/）
 */
async function readLocalVersion(gameDir) {
  const out = { baseVersion: '', patch: null, gameConf: '' };
  const verFile = path.join(gameDir, 'SilverPalace', 'Saved', 'Version', 'Version.txt');
  const pakState = path.join(gameDir, 'SilverPalace', 'Saved', 'BasePakState', 'basepaks.txt');
  try {
    out.baseVersion = (await fsp.readFile(verFile, 'utf8')).trim();
  } catch (err) {
    /* 没装或没启动过 */
  }
  try {
    const text = await fsp.readFile(pakState, 'utf8');
    const m = /^Patch:\s*(\d+)/m.exec(text);
    if (m) out.patch = Number(m[1]);
    const v = /^BaseVersion:\s*(\S+)/m.exec(text);
    if (v) out.pakBaseVersion = v[1];
  } catch (err) {
    /* ignore */
  }
  try {
    const conf = path.join(gameDir, 'SDKGamedata', 'Version', 'game.conf.dat');
    out.gameConf = (await fsp.readFile(conf, 'utf8')).trim().split(/\r?\n/)[0] || '';
  } catch (err) {
    /* ignore */
  }
  return out;
}

/* ── 远端清单 ──────────────────────────────────────────────────────── */

/**
 * 拿文件清单（各渠道的 fileListManifest，官服 44 / B服 38 / 国际服 61）。
 * 注意：B服 的 38 是它接口下发的完整逐文件清单（234 条），不是「和官服的差异补丁」——
 * 它就是这个渠道自己的清单，拿官服 44 的内容去替它比对会得出完全错误的结论。
 * @param {string} channel official / bilibili / global
 */
async function fetchFileList(channel = 'official') {
  const snap = snapshotOf(channel);
  const version = snap.version;
  const build = snap.build;
  const rel = manifestRelPath(version, build, snap.index, snap.region);
  const { buf, node, url } = await getWithFallback(rel, { nodes: snap.cdnNodes });
  const data = decryptManifest(buf);
  if (!Array.isArray(data.files)) throw new Error('清单里没有 files 数组');
  return {
    channel: snap.channel,
    region: snap.region,
    version: data.version || version,
    build,
    index: snap.index,
    node,
    url,
    manifestMd5: md5(buf),
    /** 接口当时下发的 md5；和实测不一致说明 CDN 上的清单被重新打包过。 */
    expectedMd5: snap.fileManifestMd5,
    files: data.files,
  };
}

/** 拿全量包分卷清单（官服 43 / B服 37 / 国际服 60），首装/整包重下用。 */
async function fetchFullPackage(channel = 'official') {
  const snap = snapshotOf(channel);
  const rel = manifestRelPath(snap.version, snap.build, snap.fullPackageIndex, snap.region);
  const { buf } = await getWithFallback(rel, { nodes: snap.cdnNodes });
  return decryptManifest(buf);
}

/**
 * 远端「是否有新版本」的探测。
 *
 * 我们拿不到版本号，只能探目录：当前快照的清单还能取到 → 没换版本；
 * 取到 404 → CDN 上这个批次已经没了，说明官方发新包了。
 * 同时比对清单 md5：变了说明同版本被重新打包。
 */
async function probeRemote(channel = 'official') {
  const snap = snapshotOf(channel);
  const rel = manifestRelPath(snap.version, snap.build, snap.index, snap.region);
  const result = {
    channel: snap.channel,
    version: snap.version,
    build: snap.build,
    reachable: false,
    manifestChanged: false,
    manifestMd5: '',
    detail: '',
  };
  for (const node of snap.cdnNodes) {
    try {
      const res = await httpFetch(node + rel, {
        headers: { 'user-agent': UA },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 404) {
        result.detail = `清单目录已不存在（${node} 404）`;
        continue;
      }
      if (!res.ok) {
        result.detail = `${node} HTTP ${res.status}`;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      result.reachable = true;
      result.manifestMd5 = md5(buf);
      result.node = node;
      result.manifestChanged = result.manifestMd5 !== snap.fileManifestMd5;
      result.detail = result.manifestChanged ? '清单内容与内置快照不同（可能被重新打包）' : '与内置快照一致';
      return result;
    } catch (err) {
      result.detail = `${node} ${err.message}`;
    }
  }
  return result;
}

/* ── 差异 ──────────────────────────────────────────────────────────── */

/**
 * Saved/ 里这几份**是官方启动器写进去、清单里带 md5 的状态文件**，
 * 不能跟着整段 Saved 一起跳过：
 *   · Saved/Env/LaunchEnv.ini  —— 51 字节，`[Env] LaunchEnv=Release / LaunchRegion=cn_release`
 *   · Saved/Version/Version.txt —— 7 字节，`1.0.0.0`
 * 本机官服装完这两个文件是 0 字节（清单里明明有内容），
 * 游戏侧 HeSDK 要读 LaunchEnv 判断渠道环境，空文件会让直启进错环境。
 * 其余 Saved/ 内容（存档、日志、下载缓存、PersistentDownloadDir）继续跳过。
 */
const SAVED_ALLOWLIST = [
  'SilverPalace/Saved/Env/LaunchEnv.ini',
  'SilverPalace/Saved/Version/Version.txt',
];

function shouldSkip(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/');
  if (SAVED_ALLOWLIST.includes(p)) return false;
  return SKIP_PREFIXES.some((pre) => p.startsWith(pre));
}

/**
 * 比对本地与清单。
 * @param {string} gameDir
 * @param {Array} files 清单 files
 * @param {{deep?:boolean, onProgress?:Function}} opts deep=true 才算 md5（42GB 很慢）
 */
async function diffLocal(gameDir, files, opts = {}) {
  const deep = !!opts.deep;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const ok = [];
  const missing = [];
  const mismatch = [];
  const skipped = [];
  let done = 0;
  const total = files.length;

  for (const f of files) {
    const rel = String(f.file_path || '');
    if (!rel) continue;
    done += 1;
    if (onProgress && done % 25 === 1) onProgress({ done, total, path: rel });

    if (shouldSkip(rel)) {
      skipped.push(rel);
      continue;
    }
    const abs = path.join(gameDir, ...rel.split('/'));
    let st = null;
    try {
      st = await fsp.stat(abs);
    } catch (err) {
      missing.push({ path: rel, size: f.size, md5: f.full_md5, url: f.url });
      continue;
    }
    if (!st.isFile() || Number(f.size) !== st.size) {
      mismatch.push({ path: rel, size: f.size, md5: f.full_md5, url: f.url, localSize: st.size });
      continue;
    }
    if (deep) {
      const got = await md5File(abs);
      if (got !== String(f.full_md5).toLowerCase()) {
        mismatch.push({ path: rel, size: f.size, md5: f.full_md5, url: f.url, localMd5: got });
        continue;
      }
    }
    ok.push(rel);
  }

  return { ok, missing, mismatch, skipped, total };
}

/* ── 下载 ──────────────────────────────────────────────────────────── */

/**
 * 下载单个文件到 dest。
 * 特性：多节点轮换、Range 断点续传（先写 .part，成功后改名）、长度与 md5 双校验。
 */
async function downloadOne(file, dest, opts = {}) {
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const relPath = String(file.url || '');
  const expectSize = Number(file.size || 0);
  const expectMd5 = String(file.md5 || file.full_md5 || '').toLowerCase();
  const part = dest + '.part';

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  let have = 0;
  try {
    have = (await fsp.stat(part)).size;
  } catch (err) {
    have = 0;
  }
  if (expectSize && have > expectSize) {
    await fsp.rm(part, { force: true });
    have = 0;
  }

  const lastErr = [];
  /*
   * 节点表要跟着渠道走：官服 / B服 的路径在 cn_release 三节点上，
   * 国际服在 glb_release 三节点上，拿国内节点拼国际服的路径只会 404。
   * 没传就用国内节点（和以前行为一致）。
   */
  const nodes = Array.isArray(opts.nodes) && opts.nodes.length ? opts.nodes : CDN_NODES;
  /*
   * 支持外部取消信号（2026-12-17 审计 B5）：
   *   自动同步链路要能中断白银下载；此前只认固定超时（AbortSignal.timeout），
   *   用户/系统取消时下载仍会跑完。用 AbortSignal.any 把「固定超时」和「外部 signal」
   *   合二为一：任一触发都会中止 fetch，读流也会随之中断。
   */
  const abort = AbortSignal.any([
    AbortSignal.timeout(opts.timeout || 120000),
    opts.signal && typeof opts.signal.aborted === 'boolean' ? opts.signal : null,
  ].filter(Boolean));
  for (const node of nodes) {
    const url = node + relPath;
    try {
      if (opts.signal && typeof opts.signal.aborted === 'boolean' && opts.signal.aborted) {
        throw new Error('已取消');
      }
      const headers = { 'user-agent': UA, accept: '*/*' };
      if (have > 0) headers.range = `bytes=${have}-`;
      const res = await httpFetch(url, { headers, signal: abort });
      if (!res.ok && res.status !== 206) {
        lastErr.push(`${node} HTTP ${res.status}`);
        continue;
      }
      const chunks = [];
      let got = res.status === 206 ? have : 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        got += value.length;
        if (onProgress) onProgress({ path: relPath, got, total: expectSize });
      }
      const body = Buffer.concat(chunks);
      if (res.status === 206) {
        await fsp.appendFile(part, body);
      } else {
        await fsp.writeFile(part, body);
      }
      const size = (await fsp.stat(part)).size;
      if (expectSize && size !== expectSize) {
        lastErr.push(`${node} 长度 ${size} ≠ ${expectSize}`);
        continue;
      }
      if (expectMd5) {
        const got = await md5File(part);
        if (got !== expectMd5) {
          await fsp.rm(part, { force: true });
          lastErr.push(`${node} md5 ${got} ≠ ${expectMd5}`);
          continue;
        }
      }
      await fsp.rename(part, dest);
      return { ok: true, node, size };
    } catch (err) {
      lastErr.push(`${node} ${err.message}`);
      have = 0;
      await fsp.rm(part, { force: true }).catch(() => {});
    }
  }
  throw new Error(`下载失败：${lastErr.join(' / ')}`);
}

/**
 * 修复：把 missing / mismatch 里的文件重新拉下来。
 * 覆盖前先把旧文件改名备份到 `<gameDir>/_hxl_backup/<时间戳>/`，出问题能还原。
 */
async function repair(gameDir, plan, opts = {}) {
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const targets = [...(plan.missing || []), ...(plan.mismatch || [])];
  const result = { done: 0, failed: [], bytes: 0, backupDir: '' };

  if (!targets.length) return result;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDir = path.join(gameDir, '_hxl_backup', stamp);
  result.backupDir = backupDir;

  for (const f of targets) {
    const abs = path.join(gameDir, ...String(f.path).split('/'));
    try {
      try {
        await fsp.access(abs);
        const bak = path.join(backupDir, ...String(f.path).split('/'));
        await fsp.mkdir(path.dirname(bak), { recursive: true });
        await fsp.copyFile(abs, bak);
      } catch (err) {
        /* 文件本来就不存在，不用备份 */
      }
      const r = await downloadOne(f, abs, { onProgress, nodes: opts.nodes });
      result.done += 1;
      result.bytes += r.size || Number(f.size) || 0;
      if (onProgress) onProgress({ file: f.path, done: result.done, total: targets.length, phase: 'file-done' });
    } catch (err) {
      result.failed.push({ path: f.path, error: err.message });
    }
  }
  return result;
}

/** 用「内置快照」做一次完整检测（不下载）。 */
async function check(gameDir, opts = {}) {
  const local = await readLocalVersion(gameDir);
  const remote = await probeRemote();
  let list = null;
  let diff = null;
  let error = '';
  if (remote.reachable) {
    try {
      list = await fetchFileList();
      diff = await diffLocal(gameDir, list.files, { deep: !!opts.deep, onProgress: opts.onProgress });
    } catch (err) {
      error = err.message;
    }
  }
  return { local, remote, list, diff, error };
}

module.exports = {
  MANIFEST_KEY,
  MANIFEST_ALG,
  MANIFEST_IV,
  CDN_NODES,
  CDN_NODES_GLOBAL,
  KNOWN,
  /** 三渠道快照（official / bilibili / global）；按渠道取用 snapshotOf()。 */
  CHANNEL_SNAPSHOTS,
  snapshotOf,
  channelLabel,
  SKIP_PREFIXES,
  manifestRelPath,
  decryptManifest,
  readLocalVersion,
  fetchFileList,
  fetchFullPackage,
  probeRemote,
  diffLocal,
  downloadOne,
  repair,
  check,
  md5,
  md5File,
};

/* ── 与 predownload.js 对齐的对外接口 ──────────────────────────────── */

/**
 * 预下载/更新状态查询。
 *
 * 返回结构和 azur-predownload.checkUpstream 保持一致，这样 predownload.js 里只是多一个
 * 分支，界面上也不用为白银之城单写一套渲染逻辑。
 *
 * 需要说明的是 here 的语义：白银之城官方没有独立的「预下载分支」，接口里的
 * `diffManifest` 一直是 null，`updateStrategy.type` 是 NONE/FORCE 这类整体策略。
 * 所以我们能给的状态是：
 *   · 清单可达 + 文件齐全  → 已是最新且安装完好
 *   · 清单可达 + 有缺失/损坏 → 可以修复（state='ready'，按钮走 repair）
 *   · 清单 404              → 内置快照过期，官方发新版本了（state='stale'）
 */
async function checkUpstream({ channel, installRoot, deep = false, onProgress } = {}) {
  const snap = snapshotOf(channel);
  const base = {
    supported: true,
    kind: 'silver',
    scope: 'self',
    updatedAt: new Date().toISOString(),
    channel: snap.channel,
  };
  const root = installRoot || '';
  if (!root) {
    /*
     * 没装本体不能假装能校验：国际服本机只装了启动器就是这个状态。
     * 直接把「去哪装」写清楚，界面上原样展示这句 reason（不做假入口、不做空进度）。
     */
    const reason =
      snap.channel === 'global'
        ? '还没有安装国际服本体：请先用国际服官方启动器装好，装好后花筱灵会自动检测到'
        : `还没有找到${snap.label}的安装目录，请先在该渠道那一行指定客户端路径`;
    return { ...base, state: 'none', reason, installRoot: '' };
  }
  const local = await readLocalVersion(root);
  const probe = await probeRemote(snap.channel);
  const common = {
    ...base,
    installRoot: root,
    localVersion: local.baseVersion || '',
    patch: local.patch,
    knownVersion: snap.version,
    knownBuild: snap.build,
    manifestIndex: snap.index,
  };

  if (!probe.reachable) {
    return {
      ...common,
      state: 'stale',
      reason: `内置的${snap.label}版本快照（${snap.version} / ${snap.build}）在 CDN 上已不存在，官方应该发了新版本；请先用${snap.label}官方启动器完成更新`,
      remote: probe,
    };
  }

  let list;
  let diff;
  try {
    list = await fetchFileList(snap.channel);
    diff = await diffLocal(root, list.files, { deep, onProgress });
  } catch (err) {
    return { ...common, state: 'none', reason: `拉清单失败：${err.message}`, remote: probe };
  }

  const bad = diff.missing.length + diff.mismatch.length;
  const summary = {
    ...common,
    remote: probe,
    manifestVersion: list.version,
    manifestBuild: list.build,
    manifestMd5: list.manifestMd5,
    manifestChanged: probe.manifestChanged,
    counts: {
      total: diff.total,
      ok: diff.ok.length,
      missing: diff.missing.length,
      mismatch: diff.mismatch.length,
      skipped: diff.skipped.length,
    },
    missing: diff.missing.slice(0, 200),
    mismatch: diff.mismatch.slice(0, 200),
  };

  if (!bad) {
    /*
     * 跳过的那批也要说出来：SilverPalace/Saved/ 里除了存档日志，还有官方启动器
     * 预下载的运行时资源（国际服清单里 1856 条 / 约 43GB 全在那下面）。
     * 只写「160 个文件校验通过」会让人以为整份客户端都验过了 —— 实际是
     * 「清单里非 Saved 的部分全过」，这两件事必须分开讲。
     */
    const skipNote = diff.skipped.length
      ? `（另有 ${diff.skipped.length} 个 Saved 运行时文件不参与校验，游戏会自己维护）`
      : '';
    return {
      ...summary,
      state: 'none',
      reason: `${snap.label}已是最新版本 ${local.baseVersion || snap.version}，${diff.ok.length} 个文件校验通过${skipNote}`,
    };
  }
  return {
    ...summary,
    state: 'ready',
    reason: `${snap.label}发现 ${diff.missing.length} 个缺失、${diff.mismatch.length} 个内容/大小不符的文件，可以修复`,
  };
}

/** 按该渠道自己的快照清单修复（差异重算一遍，避免和界面上的旧状态不一致）。 */
async function repairUpstream({ channel, installRoot, signal, onProgress } = {}) {
  const snap = snapshotOf(channel);
  const root = installRoot || '';
  if (!root) {
    throw new Error(
      snap.channel === 'global'
        ? '还没有安装国际服本体：请先用国际服官方启动器装好，再回来点修复'
        : `还没有找到${snap.label}的安装目录，请先指定客户端路径再修复`
    );
  }
  const list = await fetchFileList(snap.channel);
  if (onProgress) onProgress({ phase: 'scan', done: 0, total: list.files.length });
  const diff = await diffLocal(root, list.files, { deep: true, onProgress });
  const targets = [...diff.missing, ...diff.mismatch];
  if (!targets.length) {
    return {
      ok: true,
      kind: 'silver',
      channel: snap.channel,
      repaired: 0,
      bytes: 0,
      detail: `${snap.label}所有文件都校验通过，不需要修复`,
    };
  }
  const result = await repair(root, diff, { onProgress, nodes: snap.cdnNodes });
  return {
    ok: result.failed.length === 0,
    kind: 'silver',
    channel: snap.channel,
    repaired: result.done,
    failed: result.failed,
    bytes: result.bytes,
    backupDir: result.backupDir,
    detail: `${snap.label}修复 ${result.done} 个文件，失败 ${result.failed.length} 个`,
    signalAborted: Boolean(signal && signal.aborted),
  };
}

/** 清理修复时留下的备份（不动游戏本体）。 */
async function clearUpstream({ installRoot } = {}) {
  const root = installRoot || '';
  const dir = path.join(root, '_hxl_backup');
  let removed = 0;
  try {
    const entries = await fsp.readdir(dir);
    removed = entries.length;
    await fsp.rm(dir, { recursive: true, force: true });
  } catch (err) {
    /* 没有备份目录 */
  }
  return { ok: true, installRoot: root, removed };
}

/** 白银之城没有独立的预下载缓存，修复也不产生「待应用」产物。 */
function hasCache() {
  return false;
}

module.exports.checkUpstream = checkUpstream;
module.exports.repairUpstream = repairUpstream;
module.exports.clearUpstream = clearUpstream;
module.exports.hasCache = hasCache;
