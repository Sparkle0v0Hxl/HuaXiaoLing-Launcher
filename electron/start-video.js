'use strict';

/**
 * 启动页视频缓存
 *
 * 启动页动态背景的视频嗅探、下载与落盘（按容器真实格式修正扩展名）
 *
 * 从 main.js 拆出（P3）。**实现逐字照搬，未改逻辑** ——
 * 这个项目有过「凭记忆重写导致语义悄悄变化」的教训（targetExists 只认文件
 * 被写成文件/目录都算，40 处调用受影响），所以搬运一律用源码切片。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

/*
 * 拆模块时漏搬的三样东西（2026-12-06 修）：
 *   BROWSER_UA / httpFetch / nodeRequest 原来都在 main.js 里，本模块直接用却没定义，
 *   结果每次预取动图都在 `headers: { 'user-agent': BROWSER_UA }` 这行抛 ReferenceError，
 *   被上层 catch 成「启动页动图缓存失败：BROWSER_UA is not defined」——
 *   星布谷地 / 绝区零 / 鸣潮 / 蓝原的启动页动态背景因此一直没落地。
 */
const { httpFetch, nodeRequest } = require('./http-fetch');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* userData 由 main.js 注入：本模块不 require('electron'），便于纯 Node 测试。 */
let userDataAccessor = null;
function setUserDataAccessor(fn) { userDataAccessor = typeof fn === 'function' ? fn : null; }
function userDataDir() {
  if (!userDataAccessor) throw new Error('start-video.js 尚未注入 userData 访问器');
  return userDataAccessor();
}


// 单平台最多缓存多少张歌单；封面 URL 超过这个长度（内联 base64）就不存了，卡片退回默认图标
const PLAYLIST_CACHE_MAX_ITEMS = 600;

const PLAYLIST_CACHE_MAX_COVER = 512;

/*
 * 鸣潮启动页动态背景：官网 MainMenu.json → pcTopPicture.backgroundVideo（mp4，
 * 实测 29.4MB / 200）。与卡片封面 coverImage 同源，但官网 og:image 不是它，
 * 必须单独取。走 ensureAnimatedStartBackgrounds → cacheStartVideo 落到 backgrounds/。
 */
/**
 * 蓝色星原启动页动态背景（2026-11-26 接入）。
 *
 * 官网是 SPA，视频地址写在 assets/index-*.js 里，文件名带构建 hash
 * （实测当前 kv-D8QVMDES.mp4，3840x2160 / 15 秒 / 30 MB）。
 * 每次发版 hash 会变，所以不能写死 URL。两步解析：
 *   ① 抓官网首页 → 找到主 JS 文件名
 *   ② 抓主 JS → 正则取 kv-*.mp4 的完整地址
 *
 * 拿不到返回空串，调用方退回静态图（startCover），不阻断任何流程。
 */
async function pickAzurStartVideo() {
  const SITE = 'https://azurpromilia.manjuu.com/';
  const ASSET_BASE = 'https://webstatic.manjuu.com/web/static/azurpromilia.manjuu.com/assets/';

  const grab = async (url, timeout) => {
    const res = await fetch(url, {
      headers: { 'user-agent': BROWSER_UA, accept: '*/*' },
      signal: AbortSignal.timeout(timeout || 20000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  };

  try {
    const html = await grab(SITE, 15000);
    const jsMatch = /assets\/(index-[A-Za-z0-9_-]+\.js)/.exec(html);
    const jsName = jsMatch ? jsMatch[1] : '';

    const candidates = [];
    if (jsName) {
      try {
        const js = await grab(ASSET_BASE + jsName, 25000);
        for (const m of js.matchAll(/assets\/(kv-[A-Za-z0-9_-]+\.mp4)/g)) candidates.push(m[1]);
        if (!candidates.length) {
          for (const m of js.matchAll(/assets\/([A-Za-z0-9_-]+\.mp4)/g)) candidates.push(m[1]);
        }
      } catch {
        /* 主 JS 拉不到就往下走 */
      }
    }

    if (!candidates.length) return '';
    const pick = candidates.find((c) => c.startsWith('kv-')) || candidates[0];
    return ASSET_BASE + pick;
  } catch {
    return '';
  }
}

function findFileByName(root, fileName, maxDepth = 4) {
  const target = String(fileName || '').toLowerCase();
  const queue = [{ dir: root, depth: 0 }];
  const found = [];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === target) {
        try {
          found.push({ file: full, size: fs.statSync(full).size });
        } catch {
          /* ignore unreadable files */
        }
      } else if (entry.isDirectory() && depth < maxDepth) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  found.sort((a, b) => b.size - a.size);
  return found[0]?.file || '';
}

function findNevernessStartVideo(game) {
  const candidates = [
    game.target,
    ...(game.servers || []).map((server) => server.path),
  ].filter(Boolean);
  for (const exe of candidates) {
    let dir = path.dirname(exe);
    for (let depth = 0; depth < 7; depth += 1) {
      const resRoot = path.join(dir, 'NTELauncher', 'ResFilesM');
      if (fs.existsSync(resRoot)) {
        const video = findFileByName(resRoot, 'bg.mp4', 3);
        if (video) return video;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return '';
}

function extractStartVideo(html, baseUrl) {
  const pick = (tag) => {
    const src = (tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (!src || !/\.(?:mp4|webm)(?:[?#]|$)/i.test(src)) return '';
    const cleaned = src.replace(/&amp;/gi, '&').replace(/\\\//g, '/');
    try {
      return new URL(cleaned, baseUrl).href;
    } catch {
      return '';
    }
  };
  for (const match of html.matchAll(/<video\b[^>]*>/gi)) {
    const url = pick(match[0]);
    if (url) return url;
  }
  for (const match of html.matchAll(/<source\b[^>]*>/gi)) {
    const url = pick(match[0]);
    if (url) return url;
  }
  return '';
}

async function fetchEndfieldStartVideo() {
  const sites = [
    'https://endfield.hypergryph.com/',
    'https://endfield.gryphline.com/',
  ];
  for (const site of sites) {
    try {
      const response = await fetch(site, {
        headers: {
          'user-agent': BROWSER_UA,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'zh-CN,zh;q=0.9',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) continue;
      const html = await response.text();
      const video = extractStartVideo(html, site);
      if (video) return video;
    } catch {
      /* try the other official site */
    }
  }
  return '';
}

function sniffVideoExtension(buffer) {
  if (!buffer || buffer.length < 12) return '';
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'webm';
  }
  if (buffer.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  return '';
}

async function cacheStartVideo(source, relativePath, local = false) {
  const destination = path.join(userDataDir(), relativePath);
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.part`;
  if (local) {
    await fsp.copyFile(source, temporary);
  } else {
    let videoReferer = '';
    try {
      videoReferer = `${new URL(source).origin}/`;
    } catch {
      videoReferer = '';
    }
    const videoHeaders = {
      'user-agent': BROWSER_UA,
      accept: 'video/mp4,video/webm,video/*;q=0.9,*/*;q=0.5',
      ...(videoReferer ? { referer: videoReferer } : {}),
    };
    /*
     * 动图都是一二十兆的大文件，先走 Node 的 https 栈（独立连接、不受 Chromium
     * 对同 host 的 6 socket 限制）。Chromium 栈在开了 Steam++ 这类中间人代理时
     * 偶尔会卡到超时，所以失败后仍用它兜底。
     */
    let response;
    try {
      response = await nodeRequest(source, {
        headers: videoHeaders,
        signal: AbortSignal.timeout(90000),
      });
    } catch {
      response = await httpFetch(source, {
        headers: videoHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(90000),
      });
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > 80 * 1024 * 1024) throw new Error('动图文件过大');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 80 * 1024 * 1024) throw new Error('动图文件大小异常');
    await fsp.writeFile(temporary, buffer);
  }
  const stat = await fsp.stat(temporary);
  if (!stat.size || stat.size > 80 * 1024 * 1024) {
    await fsp.rm(temporary, { force: true });
    throw new Error('动图文件为空或过大');
  }

  // 按真实容器修正扩展名（webm 不能叫 .mp4），并清掉同基础名的其它格式残留，
  // 免得 background 目录随「换格式 / 换来源」越堆越多。
  let finalRelative = relativePath;
  try {
    const head = Buffer.alloc(12);
    const handle = await fsp.open(temporary, 'r');
    try {
      await handle.read(head, 0, 12, 0);
    } finally {
      await handle.close();
    }
    const realExt = sniffVideoExtension(head);
    const wantExt = path.extname(relativePath).replace(/^\./, '').toLowerCase();
    if (realExt && realExt !== wantExt) {
      finalRelative = `${relativePath.replace(/\.[^./\\]+$/, '')}.${realExt}`;
    }
  } catch {
    /* 嗅探失败就按调用方给的扩展名 */
  }
  const finalDestination = path.join(userDataDir(), finalRelative);
  try {
    const dir = path.dirname(finalDestination);
    const keep = path.basename(finalDestination);
    const base = keep.replace(/\.[^./\\]+$/, '');
    const stale = new RegExp(`^${base}\\.(?:mp4|webm)(?:\\.part)?$`, 'i');
    /*
     * 这个临时文件是当前正在写的那一份，绝对不能删。
     * 上面的 stale 正则会匹配到「arknights.mp4.part」，早先没排除它，
     * 于是流程成了「下完 → 清理旧残留 → 顺手把刚下好的 .part 删了 → rename 报 ENOENT」，
     * 日志里就是「启动页动图缓存失败」，界面上表现为没有动态背景。
     */
    const temporaryName = path.basename(temporary);
    for (const old of await fsp.readdir(dir)) {
      if (old === keep || old === temporaryName || !stale.test(old)) continue;
      await fsp.rm(path.join(dir, old), { force: true }).catch(() => {});
    }
  } catch {
    /* 清不掉不影响主流程 */
  }

  await fsp.rm(finalDestination, { force: true });
  await fsp.rename(temporary, finalDestination);
  return finalRelative;
}

module.exports = {
  sniffVideoExtension,
  cacheStartVideo,
  extractStartVideo,
  fetchEndfieldStartVideo,
  findFileByName,
  findNevernessStartVideo,
  pickAzurStartVideo,
  PLAYLIST_CACHE_MAX_COVER,
  PLAYLIST_CACHE_MAX_ITEMS,
  setUserDataAccessor,
};
