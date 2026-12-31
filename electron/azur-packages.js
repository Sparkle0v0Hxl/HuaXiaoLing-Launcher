'use strict';

/**
 * 蓝色星原（AzurPromilia / 蓝色星原：旅谣）版本与文件清单。
 *
 * ── 这套东西是怎么挖出来的（2026-12-12，REA） ──────────────────────────────
 *
 * 官方启动器 launcher.exe 是 Electron 应用，整条更新链分三段：
 *
 *   ① 版本配置（要签名）
 *        GET /pc-launcher/client/gameversion/{config,packageconfig}
 *        头里带 timestamp + sign，sign = md5(时间戳 + 查询串 + utoken)
 *        （extApi3 实测就是裸 md5；utoken 由启动器自己维护，我们复刻不了）
 *
 *   ② 清单（AES 加密，但密钥就在启动器 main.js 里）
 *        gamePackageList[i].downloadUrl → syncstation 上的 .txt
 *        内容是 base64(AES-192-CBC(明文))，key/iv 见下面 KEY / IV
 *
 *   ③ 文件（完全裸奔）
 *        https://syncstation.manjuu.com/<清单里给的相对路径>
 *        不需要任何签名 / token / Cookie
 *
 * 所以：**只有「最新版本是哪个」这一步绕不过官方启动器**，其余全部可以自己做。
 * 本模块负责 ② ③ 的读取与比对，① 走两条路：
 *   - 默认：读官方启动器自己的 Chromium 响应缓存（它每次启动都会拉一次版本配置，
 *     缓存就落在 <启动器>/AppData/Cache/Cache_Data/data_* 里）
 *   - 兜底：由调用方（azur-launcher.js 的 runLauncherTask）先拉起官方启动器刷新缓存
 *
 * ── 清单格式（解密后的纯文本，逐行逗号分隔） ──────────────────────────────
 *
 *   item 清单（packageType = 2）：id,size,md5,相对路径,CDN 相对路径
 *     目录行：size=0、md5 全 0、CDN 路径为空
 *   chunk 清单（packageType = 1，大文件分块）：id,start,size,md5,CDN 相对路径
 *     首行是汇总：条目数,总字节,整表 md5
 *
 * ── 本地版本 ─────────────────────────────────────────────────────────────
 *   HKCU\SOFTWARE\AzurPromilia\<gameId>_<channelCode>
 *     Path / Version / VersionName / preDownloadVersion
 *   以及 <安装目录>/_index/version（{version, versionName}）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

/** 清单 AES 参数（与官方 main.js 里的 c.HM / c.rs 完全一致）。 */
const KEY = Buffer.from('mJ9dH2bR7fT1zW4eQ6cY8a==', 'utf8'); // 24 字节 → aes-192-cbc
const IV = Buffer.from('aP3sD8fG0hJ6kL9z', 'utf8'); // 16 字节

const CDN_ROOT = 'https://syncstation.manjuu.com/';

/** 渠道号 → 注册表里的 gameId（C000/C001 是 35，国际服 C500 是 43）。 */
const GAME_ID = { C000: '35', C001: '35', C500: '43' };

/** 解密一份清单：内容是 base64 文本，AES-192-CBC。 */
function decryptManifest(buf) {
  const b64 = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
  const raw = Buffer.from(b64.trim(), 'base64');
  const decipher = crypto.createDecipheriv('aes-192-cbc', KEY, IV);
  return Buffer.concat([decipher.update(raw), decipher.final()]).toString('utf8');
}

/**
 * 解析 item 清单（逐文件）。返回 { entries, files, dirs, bytes }。
 * entries 里只保留有 CDN 路径的文件行；目录行单独计数。
 */
function parseItemManifest(text) {
  const entries = [];
  let dirs = 0;
  let bytes = 0;
  let skipped = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length < 5) {
      skipped += 1;
      continue;
    }
    const [id, size, md5, rel, remote] = parts;
    if (!remote) {
      dirs += 1;
      continue;
    }
    const n = Number(size);
    if (!Number.isFinite(n)) {
      skipped += 1;
      continue;
    }
    bytes += n;
    entries.push({ id: Number(id), size: n, md5: String(md5).toLowerCase(), rel: String(rel), remote: String(remote) });
  }
  return { entries, dirs, bytes, skipped };
}

/** 解析 chunk 清单（大文件分块）。首行是汇总行，单独返回。 */
function parseChunkManifest(text) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  const summary = null;
  const chunks = [];
  let first = true;
  for (const line of lines) {
    const parts = line.split(',');
    if (first && parts.length === 3) {
      first = false;
      continue; // 汇总行：count,totalBytes,md5
    }
    first = false;
    if (parts.length < 5) continue;
    const [id, start, size, md5, remote] = parts;
    chunks.push({ id: Number(id), start: Number(start), size: Number(size), md5: String(md5), remote: String(remote) });
  }
  return { summary, chunks };
}

/** 从注册表读本地安装信息（只读，不改任何东西）。 */
function readLocalVersion(channelCode) {
  const gameId = GAME_ID[String(channelCode || '').toUpperCase()] || '35';
  const key = `HKCU\\SOFTWARE\\AzurPromilia\\${gameId}_${channelCode}`;
  try {
    const { decodeWindowsOutput } = require('./path-probe');
    const raw = execFileSync('reg', ['query', key], { encoding: 'buffer', timeout: 8000, windowsHide: true });
    const out = decodeWindowsOutput(raw);
    const pick = (name) => {
      const re = new RegExp('^\\s*' + name + '\\s+REG_\\w+\\s+(.*)$', 'im');
      const m = out.match(re);
      return m ? m[1].trim() : '';
    };
    return {
      ok: true,
      key,
      root: pick('Path'),
      version: pick('Version'),
      versionName: pick('VersionName'),
      preDownloadVersion: pick('preDownloadVersion'),
    };
  } catch (error) {
    return { ok: false, key, error: error.message, root: '', version: '', versionName: '', preDownloadVersion: '' };
  }
}

/**
 * 找官方启动器的 Chromium 缓存目录。
 *
 * launcher.exe 实际装在 <根>\<版本>\launcher.exe（例如 H:\AzurPromilia\1.0.1.1），
 * 而 userData 在 <根>\AppData（H:\AzurPromilia\AppData）—— 差一层。
 * 所以从 launcher.exe 所在目录逐级往上找 AppData\Cache\Cache_Data。
 */
function findAppDataDir(launcherDir) {
  let dir = String(launcherDir || '');
  for (let i = 0; i < 4 && dir; i += 1) {
    const cache = path.join(dir, 'AppData', 'Cache', 'Cache_Data');
    try {
      if (fs.statSync(cache).isDirectory()) return { ok: true, dir: path.join(dir, 'AppData'), cacheDir: cache };
    } catch {
      /* 继续往上 */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { ok: false, error: `在 ${launcherDir} 附近没有找到官方启动器的 AppData 缓存目录` };
}

/**
 * 从官方启动器的 Chromium 响应缓存里找版本配置。
 *
 * 启动器每次启动都会请求一次 /pc-launcher/client/gameversion/config，
 * Chromium 把响应体落在 AppData/Cache/Cache_Data/data_N 里。
 * 这里只读文件，不碰官方启动器的任何状态。
 *
 * @param {string} launcherDir 官方启动器目录（launcher.exe 所在目录或其上层）
 */
function readCachedVersionConfig(launcherDir) {
  if (!launcherDir) return { ok: false, error: '没有给启动器目录' };
  const found = findAppDataDir(launcherDir);
  if (!found.ok) return { ok: false, error: found.error };
  const cacheDir = found.cacheDir;
  let names = [];
  try {
    names = fs.readdirSync(cacheDir).filter((n) => n.startsWith('data_'));
  } catch (error) {
    return { ok: false, error: `读不到缓存目录：${error.message}` };
  }
  let best = null;
  for (const name of names) {
    const file = path.join(cacheDir, name);
    let buf;
    try { buf = fs.readFileSync(file); } catch { continue; }
    const text = buf.toString('utf8');
    const anchor = text.indexOf('"downloadMode"');
    if (anchor < 0) continue;
    /* 从 anchor 往回找这次响应的起点 {"code":0 */
    let start = text.lastIndexOf('{"code":0', anchor);
    if (start < 0) start = text.lastIndexOf('{"code":', anchor);
    if (start < 0) continue;
    /* 括号配平找结尾 */
    let depth = 0;
    let end = -1;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end < 0) continue;
    let obj;
    try { obj = JSON.parse(text.slice(start, end)); } catch { continue; }
    if (!obj || obj.code !== 0 || !obj.data || !obj.data.released) continue;
    let mtime = 0;
    try { mtime = fs.statSync(file).mtimeMs; } catch { /* 忽略 */ }
    if (!best || mtime > best.mtime) best = { obj, file, mtime };
  }
  if (!best) return { ok: false, error: '缓存里没有版本配置（官方启动器可能还没跑过）' };
  return { ok: true, config: best.obj.data, file: best.file, at: best.mtime };
}

/** 从一份版本配置里取出清单引用与 CDN 域名列表。 */
function summarizeConfig(config) {
  const data = config || {};
  const released = data.released || {};
  const list = Array.isArray(released.gamePackageList) ? released.gamePackageList : [];
  const pick = (type) => list.find((item) => Number(item.packageType) === type) || null;
  return {
    versionCode: String(released.versionCode || ''),
    versionName: String(released.versionName || ''),
    packageSize: Number(released.packageSize) || 0,
    downloadMode: Number(data.downloadMode) || 0,
    domains: Array.isArray(released.domainList) ? released.domainList.slice() : [],
    itemPackage: pick(2),
    chunkPackage: pick(1),
    hasPreload: Boolean(data.preload && (data.preload.available || data.preload.downloadUrl || data.preload.versionCode)),
    /* clearList：官方 schema 里有、当前恒为空；照抄过来，将来真下发内容时能用上 */
    clearList: Array.isArray(released.clearList) ? released.clearList.slice() : [],
    preload: data.preload || null,
  };
}

/** 下载并解密一份清单（只读网络，不写磁盘）。 */
async function fetchManifest(pkg, { timeoutMs = 180000 } = {}) {
  if (!pkg || !pkg.downloadUrl) throw new Error('清单引用不完整（没有 downloadUrl）');
  const url = CDN_ROOT + String(pkg.downloadUrl).replace(/^\/+/, '');
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`拉清单失败 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  if (pkg.fileMd5 && String(pkg.fileMd5).toLowerCase() !== md5) {
    throw new Error(`清单 md5 不符（期望 ${pkg.fileMd5}，实际 ${md5}）`);
  }
  return { url, bytes: buf.length, md5, text: decryptManifest(buf) };
}

/**
 * 本地目录与清单的差异：只做 stat（size + 是否存在），不算 md5 —— 4 万个文件
 * 全量算 md5 要几分钟，交互式检查不能这么干。需要严格校验时用 verifyFiles()。
 */
function diffByStat(root, entries) {
  const missing = [];
  const changed = [];
  let bytesMissing = 0;
  let bytesChanged = 0;
  for (const e of entries) {
    const abs = path.join(root, e.rel);
    let st = null;
    try { st = fs.statSync(abs); } catch { /* 不存在 */ }
    if (!st) {
      missing.push(e.rel);
      bytesMissing += e.size;
      continue;
    }
    if (st.size !== e.size) {
      changed.push(e.rel);
      bytesChanged += e.size;
    }
  }
  return {
    total: entries.length,
    missing: missing.length,
    changed: changed.length,
    bytesMissing,
    bytesChanged,
    samples: missing.slice(0, 5).concat(changed.slice(0, 5)),
  };
}

/** 逐个文件 md5 校验（慢，用于「修复」或抽查）。limit 只校验前 N 个。 */
function verifyFiles(root, entries, { limit = 0 } = {}) {
  const list = limit > 0 ? entries.slice(0, limit) : entries;
  let ok = 0;
  const bad = [];
  for (const e of list) {
    const abs = path.join(root, e.rel);
    let buf;
    try { buf = fs.readFileSync(abs); } catch {
      bad.push({ rel: e.rel, reason: 'missing' });
      continue;
    }
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    if (md5 === e.md5) ok += 1;
    else bad.push({ rel: e.rel, reason: 'md5', expect: e.md5, actual: md5 });
  }
  return { checked: list.length, ok, bad: bad.slice(0, 20), badCount: bad.length };
}

module.exports = {
  KEY,
  IV,
  CDN_ROOT,
  GAME_ID,
  decryptManifest,
  parseItemManifest,
  parseChunkManifest,
  readLocalVersion,
  readCachedVersionConfig,
  summarizeConfig,
  fetchManifest,
  diffByStat,
  verifyFiles,
};
