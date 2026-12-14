'use strict';

/**
 * 路径、注册表、封面 URL —— 从 main.js 拆出（P3 第 1 块）。
 *
 * 搬运原则：**逐字照搬，只改一处**。这批函数不读 main.js 的模块级可变状态，
 * 所以能整体搬走；唯一需要动的是两处 `app.getPath('userData')` ——
 * 本模块刻意不 require('electron')（这样能被纯 Node 脚本直接加载做单测），
 * 改为由 main.js 启动时注入一个访问器。
 *
 * 为什么强调「逐字」：我第一版凭记忆重写过这些函数，结果把语义改错了 ——
 *   · targetExists 原版只认**文件**（statSync().isFile()），我写成了文件/目录都算；
 *   · targetExistsCached 原版是 1.5 秒 TTL + {at,value} 结构 + 200 条上限，
 *     我写成了永久缓存；
 *   · checkPath 原版是 (candidate, def) 按 relative 列表逐个试，我写成 (target, kind)。
 * 三个都编译得过、跑起来也不报错，但行为已经变了。所以这一版是照着
 * _tools/dump-src.js 导出的原文逐字粘贴的。
 *
 * 未搬：serverExistsForView —— 它依赖 declaredChannelOf / wuwaExeAt，
 * 那两个牵扯别的状态，硬搬会把依赖链越拉越长。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const yostarPacks = require('./yostar-packs');

/* ------------------------------------------------------------------ */
/* userData 访问器                                                     */
/* ------------------------------------------------------------------ */

/*
 * 本模块不 require('electron')，userData 路径由 main.js 注入。
 * 没注入就抛错 —— 静默返回 '' 会让 coverUrl 拼出错误路径，比直接报错更难查。
 */
let userDataAccessor = null;

function setUserDataAccessor(fn) {
  userDataAccessor = typeof fn === 'function' ? fn : null;
}

function userDataDir() {
  if (!userDataAccessor) {
    throw new Error('path-probe 尚未注入 userData 访问器（main.js 启动时应调用 setUserDataAccessor）');
  }
  return userDataAccessor();
}

/* ------------------------------------------------------------------ */
/* 存在性判定                                                          */
/* ------------------------------------------------------------------ */

function targetExists(target) {
  if (!target) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return true;
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

// 展示派生字段专用：同一路径 1.5 秒内不重复 statSync，避免每次推状态
// 都对外接盘/网络盘做几十次同步 stat。实时校验（选路径、启动前）仍走
// targetExists()，不要替换那 34 处。
const targetExistsCache = new Map();

function targetExistsCached(target) {
  if (!target) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return true;
  const now = Date.now();
  const hit = targetExistsCache.get(target);
  if (hit && now - hit.at < 1500) return hit.value;
  const value = targetExists(target);
  targetExistsCache.set(target, { at: now, value });
  if (targetExistsCache.size > 200) targetExistsCache.clear();
  return value;
}

/*
 * 「这个路径还在不在」——文件或目录都算。
 *
 * targetExists() 只认文件（isFile），它服务的是「启动程序 exe 在不在」这个问题，
 * 那 30 多处调用都靠这个语义。但 server.root 是**目录**，拿 targetExists 去测它
 * 恒为 false，界面就会把「好好的独立客户端目录」说成「目录已不在（被删除或移动过）」，
 * 用户生成完 B服 一看就以为失败了。目录存活性必须单独有判据。
 */
function pathExists(target) {
  if (!target) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return true;
  try {
    fs.statSync(target);
    return true;
  } catch {
    return false;
  }
}

const pathExistsCache = new Map();

function pathExistsCached(target) {
  if (!target) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return true;
  const now = Date.now();
  const hit = pathExistsCache.get(target);
  if (hit && now - hit.at < 1500) return hit.value;
  const value = pathExists(target);
  pathExistsCache.set(target, { at: now, value });
  if (pathExistsCache.size > 200) pathExistsCache.clear();
  return value;
}

/* ------------------------------------------------------------------ */
/* 注册表                                                              */
/* ------------------------------------------------------------------ */

function expandEnv(value) {
  return String(value || '').replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
}

/**
 * 在「候选路径」上按 def 的规则找一个真实存在的启动程序。
 *
 * @param {string} candidate 用户/注册表给的路径（可能是 exe、可能是目录、可能带引号）
 * @param {{exe:string, relative:string[]}} def 游戏定义
 * @returns {string|null} 找到的 exe 绝对路径
 */
function checkPath(candidate, def) {
  if (!candidate) return null;
  let value = expandEnv(candidate).trim().replace(/^"(.*)"$/, '$1').replace(/\//g, '\\');
  if (!value) return null;
  try {
    const stat = fs.statSync(value);
    if (stat.isFile()) {
      if (path.basename(value).toLowerCase() === def.exe.toLowerCase()) return value;
      const dir = path.dirname(value);
      for (const rel of def.relative) {
        const next = path.join(dir, rel);
        if (targetExists(next)) return next;
      }
      return null;
    }
    if (stat.isDirectory()) {
      for (const rel of def.relative) {
        const next = path.join(value, rel);
        if (targetExists(next)) return next;
      }
    }
  } catch {
    /* not found */
  }
  return null;
}

function decodeWindowsOutput(buffer) {
  if (!buffer || !buffer.length) return '';
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer);
    } catch {
      return buffer.toString('latin1');
    }
  }
}

const registryCache = new Map();

/*
 * 注册表查询的进程内缓存。
 *
 * 背景（2026-11-19 实测）：这台机器上 HKCU\Software\miHoYo\原神 与
 * HKCU\Software\miHoYo\Genshin Impact 两条键「打开本身」就要 3.9~25.9 秒
 * （去掉 /s 也一样，慢的不是递归展开，是键本身），而启动链里 detectBuiltins
 * 会对 8 个游戏跑 35 个键。原来的写法 timeout 2500 让每条慢键都必然
 * ETIMEDOUT 白等 2.5 秒，用户看到的就是「双击图标后两三秒才出窗口」。
 *
 * 所以这里做三件事，目标是把启动路径上的白等压到几乎为 0：
 *   1. timeout 2500 → 600 ms：实测（_bench-timeout.js）600 ms 与 2500 ms
 *      录到的结果**完全一样**（都是 8/35 条有值），但全部键并发总耗时
 *      从 2686 ms 降到 720 ms；压到 300 ms 才开始丢结果，所以 600 留了余量。
 *   2. 负缓存：同一条键在一次进程生命周期里只查一次，失败的也记住，
 *      避免 detectBuiltins / detectServerExecutable 反复踩同一个坑。
 *   3. 常量只读一次：查询本身是异步 execFile，不再额外阻塞事件循环。
 *
 * 注意：缓存只存本进程结果，不落盘 —— 用户新装了游戏后重启启动器即可扫到；
 * 手动「重新检测」会先清缓存（见 clearRegistryCache 的调用点）。
 */
const REGISTRY_QUERY_TIMEOUT = 600;

function registryValues(key) {
  const cached = registryCache.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    let settled = false;
    const done = (values) => {
      if (settled) return;
      settled = true;
      registryCache.set(key, values);
      resolve(values);
    };
    let child;
    try {
      child = execFile(
        'reg.exe',
        ['query', key, '/s'],
        { encoding: 'buffer', windowsHide: true, timeout: REGISTRY_QUERY_TIMEOUT, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => {
          if (error || !stdout) {
            done([]);
            return;
          }
          const output = decodeWindowsOutput(stdout);
          const values = [];
          for (const line of output.split(/\r?\n/)) {
            const match = line.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i);
            if (match) values.push(match[1]);
          }
          done(values);
        }
      );
    } catch {
      // 在受限环境里 spawn 可能直接抛出 EPERM；检测失败不应该让整个启动流程崩掉。
      done([]);
      return;
    }
    if (child && typeof child.on === 'function') {
      child.on('error', () => done([]));
    }
  });
}

/** 用户主动重新检测游戏时清掉，否则新装的游戏会被上一次的负结果挡住。 */
function clearRegistryCache() {
  registryCache.clear();
}

/* ------------------------------------------------------------------ */
/* 路径工具                                                            */
/* ------------------------------------------------------------------ */

/** 两个路径是不是「同一个目录」或「互相包含」。运行时目录嵌进基础客户端里会把官服本体原地改写，反过来重建时也会连带删掉官服。 */
function pathsOverlap(left, right) {
  const norm = (value) =>
    path
      .resolve(String(value || ''))
      .toLowerCase()
      .replace(/[\\/]+$/, '');
  const a = norm(left);
  const b = norm(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

/* ------------------------------------------------------------------ */
/* 封面 URL                                                            */
/* ------------------------------------------------------------------ */

/*
 * userData 下的文件 → 前端可加载的 URL。
 *
 * 页面在 hxl-app:// 下时，file:// 资源会被 Chromium 拒绝，所以改用
 * hxl-data:// 协议（注册见 main.js 的 registerSchemesAsPrivileged）。
 * 保留 file:// 分支是为了 HXL_LEGACY_SCRIPTS=1 回退时的兼容 —— 那时页面仍在
 * file:// 上，而 file:// → file:// 不受限制。
 */
function userDataUrlFor(cover) {
  const absolute = path.isAbsolute(cover) ? cover : path.join(userDataDir(), cover);
  if (process.env.HXL_LEGACY_SCRIPTS === '1') return pathToFileURL(absolute).href;
  /* hxl-data://local/<相对路径>：hostname 用 local，路径相对 userData 根 */
  const rel = path.relative(userDataDir(), absolute).replace(/\\/g, '/');
  return `hxl-data://local/${encodeURI(rel)}`;
}

function coverUrl(cover) {
  if (!cover) return null;
  if (/^(data:|https?:|file:|hxl-data:)/i.test(cover)) return cover;
  try {
    return userDataUrlFor(cover);
  } catch {
    return null;
  }
}

/* 启动页背景专用 URL：带上文件 mtime 做版本号。
   去字图（-clean3）是后台异步生成的，文件名固定不变；如果前端在文件生成前
   就已经把同一个 URL 加载失败过，Chromium 会一直沿用那次失败状态，
   即使文件后来写好了也不会重试 —— 表现就是启动页背景全黑。
   拼上 mtime 后文件一更新 URL 就变，前端自然会重新拉取。 */
function startCoverUrlOf(cover) {
  const base = coverUrl(cover);
  if (!base) return base;
  if (/^(data:|https?:|hxl-data:)/i.test(cover)) return base;
  try {
    const absolute = path.isAbsolute(cover) ? cover : path.join(userDataDir(), cover);
    const stat = fs.statSync(absolute);
    return `${base}?v=${Math.round(stat.mtimeMs)}`;
  } catch {
    return base;
  }
}

/* ------------------------------------------------------------------ */
/* 跨渠道硬链接源                                                      */
/* ------------------------------------------------------------------ */

/**
 * 同一台机器上别的渠道 / 别的目录的同一款游戏客户端 —— 可以当硬链接的源。
 *
 * 为什么需要：官方同一个构建产物的资源包是逐字节相同的。官服原神已经更到 7.2、
 * 国际服还停在 7.1 时，更新国际服要用的新文件其实已经躺在官服目录里了，直接
 * 硬链接过来就等于 0 下载，不必再为同一份内容走一遍网络。
 *
 * 只收「目录里确实有 exe」的行：路径被删掉 / 移动过的残留行不能当源，
 * 否则每次更新都要白白 stat 几千个不存在的路径。
 */
function externalLinkSources(game, server, targetRoot) {
  const target = targetRoot ? path.resolve(targetRoot).toLowerCase() : '';
  const out = [];
  const seen = new Set();
  /*
   * 明日方舟的 Yostar 三区（EN / JP / KR）和国服是**两套完全独立的客户端**：
   * 不仅 arknights.exe 不同，连 streamingassets 下同名 .ab 的内容都不一样
   * （实测 EN↔JP 有 421 个同路径不同哈希的文件）。把它们当硬链接源会做出
   * 「壳是国服、资源是日服」的混合体，所以这两个方向都要切断：
   *   · 目标是 Yostar 区 → 不拿国服 / B服 / 其它区当源
   *   · 目标是国服 / B服 → 不拿 Yostar 区当源
   * 同区之间（EN↔JP↔KR）也不当源：真要省空间得按 CRC64 逐文件比对，
   * 那是另一套镜像方案，不在当前「先跑通三区接入」的范围内。
   */
  const targetIsYostar = game.builtinKey === 'arknights' && yostarPacks.isYostarChannel(server.channel);
  for (const item of game.servers || []) {
    if (!item) continue;
    if (game.builtinKey === 'arknights') {
      const itemIsYostar = yostarPacks.isYostarChannel(item.channel);
      if (targetIsYostar || itemIsYostar) continue;
    }
    /*
     * 生成成功后 item.root 是运行时，真实安装目录只留在 originalRoot/rootDir。
     * 本行的记忆源也要允许使用：更新这个运行时时，它正是最可靠的同版本/近版本
     * 复用来源。是否采用每个文件仍由清单哈希判定，不因目录可信就直接替换。
     */
    const roots = [item.originalRoot, item.rootDir, item.root];
    for (const rawRoot of roots) {
      if (!rawRoot) continue;
      const root = path.resolve(rawRoot);
      const key = root.toLowerCase();
      if (!key || key === target || seen.has(key)) continue;
      try {
        if (!fs.statSync(root).isDirectory()) continue;
      } catch {
        continue;
      }
      // 官服 / B服 共用同一个目录是正常玩法，同一根目录只当一次源。
      seen.add(key);
      out.push(root);
    }
  }
  return out;
}

module.exports = {
  setUserDataAccessor,

  targetExists,
  targetExistsCache,
  targetExistsCached,
  pathExists,
  pathExistsCache,
  pathExistsCached,

  expandEnv,
  checkPath,
  decodeWindowsOutput,
  registryCache,
  REGISTRY_QUERY_TIMEOUT,
  registryValues,
  clearRegistryCache,

  pathsOverlap,
  coverUrl,
  startCoverUrlOf,
  externalLinkSources,
};
