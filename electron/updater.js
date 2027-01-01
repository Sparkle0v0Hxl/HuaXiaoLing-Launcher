'use strict';

/**
 * 启动器自更新。
 *
 * 设计目标：别的电脑上跑着旧版本时，也能自己发现新版本并一键升级，不需要人工发 ZIP。
 *
 * 版本信息来源是一个 JSON（下面叫 manifest），可以放在任意静态位置：
 *   - https://example.com/vela/latest.json
 *   - \\NAS\share\vela\latest.json   （局域网共享，不需要服务器）
 *   - D:\update\latest.json          （本地/移动硬盘）
 *
 * manifest 格式（`scripts/publish-portable.ps1` 会顺手生成一份，默认文件名 latest.json）：
 *   {
 *     "version": "2.0.1",
 *     "notes": "这一版改了什么",
 *     "url": "HuaXiaoLing-2.0.1-Portable.zip",   // 可写相对路径，相对 manifest 所在目录
 *     "sha256": "…",
 *     "size": 318437514,
 *     "mandatory": false
 *   }
 *
 * 完整流程：
 *   下载（带进度、断线重试）→ 校验 sha256 → 解压到临时目录
 *   → 校验包结构 → 备份被覆盖的文件 → 写覆盖脚本 → 退出
 *   → 脚本等进程退出、逐项备份并覆盖、重新拉起
 *   → 升级后 45 秒内连续起不来就自动还原备份和旧版自检脚本
 *
 * 覆盖范围刻意写死成白名单：程序本体（exe、dll、pak、locales…）、resources/app
 * 和随程序发布的内置服务 resources/netease-api。
 * data / downloads / endfield-packs 一律不碰——那是账号、抽卡、歌单、游戏和渠道包，
 * 覆盖了就是数据事故。白名单比对用的是「ZIP 里有什么」，
 * 而不是相信 robocopy 的镜像语义，所以旧版本残留的 .bak / 临时文件也不会被误删。
 *
 * netease-api 从「受保护」里移出（2.12.8）：它是纯代码的内置服务，用户账号态在
 * userData/Partitions 而非这个目录。2.12.7 曾把它当「用户数据」保护，结果老用户
 * 自更新时新包里补全的 node_modules 被跳过、二维码服务起不来。它必须随更新覆盖。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawn, execFile } = require('node:child_process');
const { powershellExe } = require('./ps-path');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { multiDownload } = require('./multi-download');
const netThrottle = require('./net-throttle');

/*
 * 网络请求统一走 electron/http-fetch.js：那边优先用 Chromium 网络栈（net.fetch），
 * 证书走系统库、代理走系统设置，Steam++ 之类的加速器才生效；非 Electron 环境
 * （自测脚本）自动降级回 Node fetch。
 */
const { httpFetch, nodeRequest, segmentFetch } = require('./http-fetch');
/*
 * 清单签名校验。sha256 只能证明「文件没传坏」，证明不了「清单没被换」——
 * 两者走同一条通道，能改清单的人顺手就能把 sha256 一起改掉。签名用的是只有
 * 发包机才有的私钥，改任何受保护字段都会在这里被挡下。
 */
const minisign = require('./minisign');

const EXE_NAME = '花筱灵启动器.exe';
const DEFAULT_TIMEOUT = 15000;
/**
 * 读清单的超时要短得多。
 *
 * 清单只有几百字节，读不下来一定是这条源不通（raw.githubusercontent.com 在国内
 * 直接黑洞），没必要陪它耗 15 秒。以前是「一个源一个源挨着读」，第一条源死了就
 * 卡满超时，用户在「正在连接下载服务器…」上干等十几秒。
 */
const MANIFEST_TIMEOUT = 6000;
/** 已经拿到一份可用远端清单后，最多再等别的源这么久（等更高版本的那份）。 */
const MANIFEST_GRACE = 3000;
/** 下载断线时最多重试几次（不含第一次）。 */
const DOWNLOAD_RETRIES = 2;

/**
 * 单连接下载时「建连 + 拿到第一个字节」的上限。
 *
 * 这段计时只覆盖到响应头，一拿到响应就 clearTimeout，不影响后面读 body。
 * 原来是 60 秒：正常线路首包都在 1~3 秒内，60 秒拿到不首字节基本等于这条线不通了，
 * 用户在「正在下载」上白等一分钟才看到报错（而且报的是 ABORTED）。
 * 收到 20 秒，并且超时后立刻换线路，不在这条死路上原地重试。
 * 自测和排障可以设 HXL_UPDATE_CONNECT_TIMEOUT（毫秒，最低 1000）。
 */
const CONNECT_TIMEOUT = Math.max(1000, Number(process.env.HXL_UPDATE_CONNECT_TIMEOUT) || 20000);

/**
 * 分段下载的连接数。
 *
 * 直连 GitHub Release 时单条连接常被限到几十 KB/s（实测 53 KB/s），
 * 但总带宽并没有被限——开 16 条连接能到 10 MB/s 以上。所以并发是这里唯一
 * 有效的提速手段。GitHub 的 CDN 是 HTTP/2，多路复用不受浏览器「同域 6 连接」
 * 的限制。
 *
 * 2026-11 起不再走任何第三方加速镜像：免费镜像要么整片超时，要么实测只有
 * 一两百 KB/s，比限速后的直连还慢，还要先花几秒测速、赌一条随时会挂的线路。
 * 直连 + 多连接已经能到 6~10 MB/s，镜像这一层纯属负担，直接删掉。
 */
const DOWNLOAD_CONNECTIONS = 16;

/**
 * 平均速度低于这个值就重来一次（观察 15 秒后判定）。
 * 已经没有别的线路可换了，所以这不是「换线」，只是防止卡在一条极慢的连接上
 * 一路耗到超时——重开会重新挑连接，通常能躲开被限速的那几条。
 */
const MIN_DOWNLOAD_SPEED = 120 * 1024;

/** 覆盖时永远不碰的东西：用户数据、内置服务、游戏渠道包。 */
const PROTECTED_ROOT = new Set(['data', 'downloads']);
const PROTECTED_CHILD = new Set([
  // netease-api 已于 2.12.8 移出：随程序发布的内置服务，必须随更新覆盖，
  // 否则老用户更新后依旧缺 node_modules、二维码出不来（见 updater.js 顶部注释）。
  'resources/endfield-packs',
  'resources/app/node_modules',
]);

/* ---------------------------------------------------------------- */
/* 版本号                                                             */
/* ---------------------------------------------------------------- */

function parseVersion(value) {
  const text = String(value || '').trim().replace(/^v/i, '');
  const core = text.split(/[-+]/)[0];
  const parts = core.split('.').map((piece) => {
    const num = Number.parseInt(piece.replace(/[^\d]/g, ''), 10);
    return Number.isFinite(num) ? num : 0;
  });
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1;
    if (left[i] < right[i]) return -1;
  }
  return 0;
}

/* ---------------------------------------------------------------- */
/* 位置解析                                                           */
/* ---------------------------------------------------------------- */

function isHttpLocation(target) {
  return /^https?:\/\//i.test(String(target || ''));
}

function isFileUrl(target) {
  return /^file:\/\//i.test(String(target || ''));
}

function fileUrlToPath(target) {
  try {
    return decodeURIComponent(new URL(target).pathname.replace(/^\//, ''));
  } catch {
    return String(target).replace(/^file:\/{2,}/i, '');
  }
}

function toLocalPath(target) {
  return isFileUrl(target) ? fileUrlToPath(target) : String(target);
}

/** manifest 里可以写相对路径，按 manifest 自身位置补全。 */
function resolveAgainst(base, relative) {
  const rel = String(relative || '').trim();
  if (!rel) return '';
  if (isHttpLocation(rel) || isFileUrl(rel) || path.isAbsolute(rel)) return rel;
  if (isHttpLocation(base)) {
    try {
      return new URL(rel, base).href;
    } catch {
      return rel;
    }
  }
  const basePath = toLocalPath(base);
  return path.join(path.dirname(basePath), rel);
}

/* ---------------------------------------------------------------- */
/* manifest                                                           */
/* ---------------------------------------------------------------- */

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchText(location, timeout = DEFAULT_TIMEOUT) {
  if (isHttpLocation(location)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await httpFetch(location, {
        // T5：清单获取强制校验证书，不允许降级到不校验的通道
        insecure: false,
        signal: controller.signal,
        // 有的静态站点（对象存储、CDN）不认 Electron 的 UA，直接 403
        headers: {
          'cache-control': 'no-cache',
          pragma: 'no-cache',
          'user-agent': BROWSER_UA,
          accept: 'application/json,text/plain,*/*',
        },
      });
      if (!response.ok) throw new Error(`更新源返回 ${response.status}`);
      return await response.text();
    } finally {
      clearTimeout(timer);
    }
  }
  const file = toLocalPath(location);
  if (!fs.existsSync(file)) throw new Error('找不到更新源文件');
  return await fsp.readFile(file, 'utf8');
}

/**
 * 把清单里的 deltas 数组解析成统一的 {from,to,url,sha256,size}，url 按清单位置补全。
 * deltas 是可选的：老清单没有这个字段时返回空数组，行为与过去完全一致。
 */
function parseDeltas(data, base) {
  const list = Array.isArray(data && data.deltas) ? data.deltas : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const from = String(item.from || '').trim().replace(/^v/i, '');
    const to = String(item.to || '').trim().replace(/^v/i, '');
    const url = resolveAgainst(base, item.url);
    if (!from || !to || !url) continue;
    out.push({
      from,
      to,
      url,
      sha256: String(item.sha256 || '').trim().toLowerCase(),
      size: Number(item.size) || 0,
    });
  }
  return out;
}

/**
 * 把清单里的 notes 规范化成「一行一条」的字符串。
 *
 * 清单格式几经变化：老版本 notes 是一整段字符串（自己按 \n 分行），
 * 2.12.x 起改成数组。渲染层 splitNotes() 只认 \n 分行的字符串。
 * 这里千万别用 String(array) —— JS 会把数组用逗号拼成一行（甲乙丙→甲,乙,丙），
 * 渲染层再按 \n 拆就只剩一条，用户看到的就是「更新文案全堆在一起」。
 * 数组必须用 \n 连起来，才能还原成一行一条。
 */
function normalizeManifestNotes(notes) {
  if (Array.isArray(notes)) {
    return notes.map((line) => String(line).trim()).filter(Boolean).join('\n');
  }
  return String(notes || '').trim();
}

/**
 * 读取并校验 manifest。
 *
 * 随包分发的那份 latest.json 只写「真正的清单在哪」（manifest 指针），
 * 因为打进包里的时候还没算出这个包自己的 sha256——自己算自己的哈希是不可能的。
 * 遇到这种清单就顺着指针再取一次真正的清单：下载地址和 sha256 都在那一份里。
 *
 * @returns {Promise<{version:string,notes:string,url:string,sha256:string,size:number,mandatory:boolean,source:string,title:string,date:string}>}
 */
async function readManifest(location, timeout = MANIFEST_TIMEOUT) {
  const raw = String(location || '').trim();
  if (!raw) throw new Error('还没有设置更新源');
  const text = await fetchText(raw, timeout);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('更新源不是有效的 JSON');
  }
  if (!data || typeof data !== 'object') throw new Error('更新源内容无效');

  // 指针式清单：自己没有下载地址，就去它指的地方拿真正的那份
  const pointer = String(data.manifest || data.redirect || '').trim();
  if (pointer && !data.url) {
    const real = await readManifest(resolveAgainst(raw, pointer), timeout);
    return { ...real, source: raw };
  }

  const version = String(data.version || '').trim().replace(/^v/i, '');
  if (!version) throw new Error('更新源里没有版本号');
  // 有签名就必须验过；没签名（过渡期的老清单）交给上层按「已验签过的版本」决定放不放行
  const sigCheck = minisign.verifyManifest(data);
  if (sigCheck.state === 'invalid') {
    const error = new Error(`更新清单签名校验失败：${sigCheck.reason}`);
    error.code = 'SIGNATURE_INVALID';
    throw error;
  }
  return {
    version,
    title: String(data.title || '').trim(),
    date: String(data.date || '').trim(),
    notes: normalizeManifestNotes(data.notes),
    url: resolveAgainst(raw, data.url),
    sha256: String(data.sha256 || '').trim().toLowerCase(),
    size: Number(data.size) || 0,
    mandatory: Boolean(data.mandatory),
    deltas: parseDeltas(data, raw),
    sigState: sigCheck.state,
    sigReason: sigCheck.reason,
    source: raw,
  };
}

/**
 * 把若干候选地址挨个读一遍，挑版本最高的那份算数。
 *
 * 为什么不是「第一个读得通就用」：启动器目录里那份 latest.json 可能是上个版本留下的、
 * 版本号和当前一样，第一个就用它的话，永远只会得到「已是最新」，官网上更新的版本就再也
 * 看不见了。所以这里全部读一遍，谁能给出更高的版本号就用谁；都不比当前新时，返回版本
 * 最高的那份，让调用方照常判断「已是最新」。
 *
 * @returns {Promise<{ok:boolean,manifest?:object,source?:string,error?:string}>}
 */
async function resolveManifest(candidates) {
  const list = (Array.isArray(candidates) ? candidates : [candidates]).filter(Boolean);
  if (!list.length) return { ok: false, error: '读不到更新源' };
  /*
   * 并发读，不是挨着读。
   *
   * 候选里既有本机文件、又有国内 CDN、还有国内根本不通的 raw.githubusercontent.com。
   * 串行的时候，排在前面的一条死了就白白占满一个超时；用户看到的就是「正在连接下载
   * 服务器…」停十几秒才动。现在同时发出去，整体耗时等于最快那条。
   */
  let best = null;
  let lastError = null;
  let sigError = null;
  let remaining = list.length;
  let settle = () => {};
  let graceTimer = null;
  const finished = new Promise((resolve) => {
    settle = resolve;
  });

  let index = 0;
  for (const candidate of list) {
    const order = index;
    const isRemote = isHttpLocation(candidate);
    index += 1;
    readManifest(candidate)
      .then(
        (manifest) => {
          /*
           * 版本相同的时候不能「谁先返回用谁」。
           *
           * 各源清单里的下载地址并不一样：GitHub / jsDelivr 上那份写的是
           * github.com 直连，Gitee 镜像那份写的是带加速前缀的地址。同一时间
           * 全部返回 2.8.2，先到的那条就决定了用户走哪条线路——国内机器上
           * 这条恰好直连，188 MB 就下成了几十 KB/s，而且每次表现还不一样。
           * 所以版本持平时改用调用方给定的顺序，谁优先级高用谁。
           */
          if (!best) {
            best = { manifest, source: manifest.source, order };
          } else {
            const diff = compareVersions(manifest.version, best.manifest.version);
            if (diff > 0 || (diff === 0 && order < best.order)) {
              best = { manifest, source: manifest.source, order };
            }
          }
          /*
           * 只有「远端清单」返回成功时才启动宽限计时：本地 latest.json 往往 1ms 就读完，
           * 如果让本地文件启动 1.8s~3s 倒计时，国内网络稍慢时远端新版还没返回就会被提前掐断，
           * 用户永远看到「已是最新」。
           */
          if (isRemote && !graceTimer) {
            graceTimer = setTimeout(() => {
              if (best) settle();
            }, MANIFEST_GRACE);
          }
        },
        (error) => {
          lastError = error;
          // 签名不对比「连不上」严重得多：混在普通网络错误里会被用户当成网络问题忽略掉
          if (error && error.code === 'SIGNATURE_INVALID') sigError = error;
        }
      )
      .finally(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (graceTimer) clearTimeout(graceTimer);
          settle();
        }
      });
  }

  await finished;
  if (best) return { ok: true, manifest: best.manifest, source: best.source };
  if (sigError) return { ok: false, code: 'SIGNATURE_INVALID', error: sigError.message };
  return {
    ok: false,
    error: lastError && lastError.message ? lastError.message : String(lastError || '读不到更新源'),
  };
}

/**
 * 比较本地版本与更新源。
 * 传入的 location 可以是数组（多个候选地址）：全部读一遍，取版本最高的那份。
 * @returns {Promise<{ok:boolean, hasUpdate:boolean, current:string, latest:string|null, notes:string, url:string, sha256:string, size:number, mandatory:boolean, source?:string, error?:string}>}
 */
async function checkForUpdate({ location, currentVersion }) {
  const current = String(currentVersion || '0.0.0');
  const candidates = (Array.isArray(location) ? location : [location]).filter(Boolean);
  if (!candidates.length) {
    return {
      ok: false,
      hasUpdate: false,
      current,
      latest: null,
      notes: '',
      url: '',
      sha256: '',
      size: 0,
      mandatory: false,
      error: '还没有设置更新源',
    };
  }
  const resolved = await resolveManifest(candidates);
  if (!resolved.ok) {
    return {
      ok: false,
      hasUpdate: false,
      current,
      latest: null,
      notes: '',
      url: '',
      sha256: '',
      size: 0,
      mandatory: false,
      code: resolved.code || '',
      error: resolved.error || '读不到更新源',
    };
  }
  const manifest = resolved.manifest;
  return {
    ok: true,
    hasUpdate: compareVersions(manifest.version, current) > 0,
    current,
    latest: manifest.version,
    title: manifest.title,
    date: manifest.date,
    notes: manifest.notes,
    url: manifest.url,
    sha256: manifest.sha256,
    size: manifest.size,
    mandatory: manifest.mandatory,
    deltas: manifest.deltas || [],
    sigState: manifest.sigState || 'none',
    sigReason: manifest.sigReason || '',
    // 匹配「当前版本 -> 目标版本」的增量；界面上据此提示「本次走增量」
    delta:
      (manifest.deltas || []).find(
        (d) =>
          d.from === String(current).replace(/^v/i, '') &&
          d.to === String(manifest.version).replace(/^v/i, '')
      ) || null,
    source: resolved.source,
  };
}
/* ---------------------------------------------------------------- */
/* 下载                                                               */
/* ---------------------------------------------------------------- */

/**
 * 下载一个候选地址:内部按 DOWNLOAD_RETRIES 重试(瞬时错误),
 * 4xx 这类「地址本身有问题」的错误不重试、直接换下一个候选。
 */
async function downloadSingle({ url, dest, expectedSize, report }) {
  let lastError = null;
  for (let attempt = 0; attempt <= DOWNLOAD_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT);
    try {
      const response = await httpFetch(url, {
        // T5：更新包下载强制校验证书，不允许降级
        insecure: false,
        signal: controller.signal,
        headers: { 'user-agent': BROWSER_UA, accept: '*/*' },
      });
      clearTimeout(timer);
      if (!response.ok) {
        const error = new Error(`下载失败（${response.status}）`);
        // 4xx 是地址本身有问题，重试没有意义
        error.retryable = response.status >= 500 || response.status === 408 || response.status === 429;
        throw error;
      }
      const total = Number(response.headers.get('content-length')) || expectedSize || 0;
      const handle = await fsp.open(dest, 'w');
      let received = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          /*
           * 单连接也要有「读不动」的保护。原来只给建连设了 60 秒超时，
           * 一旦连接建好但对方不再吐数据（国内直连 GitHub 常见），
           * reader.read() 会永久挂着，进度条就定格不动了。
           */
          let idleTimer = null;
          const stalled = new Promise((_, reject) => {
            idleTimer = setTimeout(() => reject(new Error('连接长时间没有数据')), 30000);
          });
          let chunk;
          try {
            chunk = await Promise.race([reader.read(), stalled]);
          } finally {
            if (idleTimer) clearTimeout(idleTimer);
          }
          const { done, value } = chunk;
          if (done) break;
          await handle.write(value);
          /*
           * 单连接这条腿也要限速：分段失败退到这里时，一条连接照样能跑几十 MB/s
           * （实测启动器自更新约 12.8 MB/s，镜像好的时候更高）。
           */
          if (netThrottle.getLimit() > 0) await netThrottle.consume(value.length);
          received += value.length;
          report(total ? (received / total) * 100 : 0, received, total);
        }
      } catch (error) {
        try {
          await response.body?.cancel();
        } catch {
          /* 已经关闭 */
        }
        throw error;
      } finally {
        await handle.close();
      }
      report(100, received, total || received);
      return dest;
    } catch (error) {
      clearTimeout(timer);
      /*
       * 超时是这条链路上最常见的失败，但它原来以 AbortError / message='ABORTED'
       * 的形式直接冒到界面上，用户只看到「更新失败：ABORTED」，无从下手。
       * 这里翻译成人话，并打上 timeout 标记：同一地址不再原地重试（三次 20 秒
       * 白等一分钟），而是立刻交给上层换线路——镜像、直连、Chromium 栈各算一条。
       */
      let failure = error;
      if (controller.signal.aborted) {
        failure = new Error(`连接更新源超时（${CONNECT_TIMEOUT / 1000} 秒没有响应）`);
        failure.code = 'ABORTED';
        failure.timeout = true;
        failure.cause = error;
      }
      lastError = failure;
      if (failure.timeout || failure.retryable === false || attempt >= DOWNLOAD_RETRIES) break;
    }
  }
  throw lastError || new Error('下载失败');
}

/**
 * 下载一个更新包：先试多连接分段，不满足条件再退回单连接。
 *
 * 分段的意义在带宽之外——单连接被限速时，多连接能吃到被「每条连接」限掉的
 * 那部分余量。分段不可用（服务器不认 Range、包太小、本地写盘出错）时一律
 * 退回单连接，所以「快不了」不会变成「下不下来」。
 *
 * @param {object} options
 * @param {boolean} [options.minSpeed] 传入后启用慢速判定：平均速度低于阈值就
 *   抛 slow 错误，让上层重开一遍；退到单连接时不再判定（慢总比没有强）。
 */
async function downloadOne({ url, dest, expectedSize, report, minSpeed = 0 }) {
  const headers = { 'user-agent': BROWSER_UA, accept: '*/*' };
  /*
   * 分段必须走 node:https —— 每段一条独立 TCP。
   *
   * 用 Chromium 的 net.fetch 做分段等于白做：它对同一个 host 最多开 6 条 socket，
   * 而 GitHub 的下载资源还支持 HTTP/2，16 个 Range 请求会被并进一两条连接里，
   * 共享同一个拥塞窗口。表现就是「多线程加了，速度一点没变」。NDM 那种能跑满
   * 带宽的下载器，靠的正是每段各自一条连接、各走各的窗口。
   *
   * nodeRequest 连不上时（用户是靠系统代理才出得去网，Node 不读系统代理）
   * 再退回 Chromium 栈：那时只有 6 条并发，但也比一条强。
   */
  const plans = [
    { name: 'node', impl: segmentFetch },
    { name: 'chromium', impl: httpFetch },
  ];
  let lastError = null;
  for (const plan of plans) {
    try {
      return await multiDownload({
        url,
        dest,
        expectedSize,
        report,
        fetchImpl: plan.impl,
        headers,
        connections: DOWNLOAD_CONNECTIONS,
        minSpeed,
        /*
         * 两条栈的「CDN 认不认 Range」必须分开记。
         * node:https 读不到系统代理，靠代理出网的机器上它必然探测失败；
         * 要是把它记成「这台 CDN 不支持分段」，换到 Chromium 栈时缓存直接命中
         * false，连探测都不做就退回单连接——16 连接变 1 连接，速度掉几十倍。
         */
        stackName: plan.name,
      });
    } catch (error) {
      // 慢速判定要交给上层重开，不能在这里吞掉
      if (error && error.slow) throw error;
      lastError = error;
      console.warn(`[update] 分段下载（${plan.name}）不可用：`, error && error.message);
    }
  }
  if (lastError) {
    console.warn('[update] 退回单连接下载：', lastError.message);
  }
  return await downloadSingle({ url, dest, expectedSize, report });
}

/* ---------------------------------------------------------------- */
/* 下载地址：先挑一条快的，再开始下                                   */
/* ---------------------------------------------------------------- */

/**
 * 转发型加速前缀（拼在原始 https 地址前面即可用）。
 *
 * 为什么又加回来：2026-11 那次把镜像整层删掉，理由是「本机直连 16 连接能到
 * 6~10 MB/s」——那是国际出口通畅时的实测。国内大部分机器直连 GitHub Release
 * 是几十 KB/s 甚至直接超时，而转发型镜像在那类网络里反而快得多，两类用户
 * 的结论完全相反，所以「只留一个」注定要牺牲一半人。
 *
 * 现在的做法不再是二选一：开下载前先并发向每条线路各要一小段，谁先给、
 * 给得快就用谁。直连快就走直连（少一层转发，也少一个能改包的中间人），
 * 直连慢才落到镜像；镜像全挂也只是回到直连，不会比现在更差。
 *
 * sha256 仍由清单把关，中间人改不了包的内容。
 */
const ACCEL_PREFIXES = [
  'https://ghproxy.net/',
  'https://gh.nxnow.top/',
  'https://cdn.gh-proxy.com/',
  'https://gh-proxy.org/',
];

/** 探测时每条线路要多少字节。太小测不出速度，太大白等。 */
const PROBE_BYTES = 192 * 1024;
/** 单条线路的探测上限。探测是并发的，整体耗时约等于最慢那条。 */
const PROBE_TIMEOUT = 6000;
/** 小于这个体积的包不值得先探测（增量包往往只有几十 KB，探测反而更慢）。 */
const PROBE_MIN_SIZE = 2 * 1024 * 1024;
/** 直连比最快的镜像慢不超过这个比例时，仍然优先直连。 */
const DIRECT_PREFERENCE = 0.8;

const GITHUB_URL_RE = /^https:\/\/(www\.)?(github\.com|(raw\.|objects\.)?githubusercontent\.com)\//i;
const WRAPPED_GITHUB_RE = /^https?:\/\/[^/]+\/(https:\/\/(?:www\.)?(?:github\.com|(?:raw\.|objects\.)?githubusercontent\.com)\/.+)$/i;

/**
 * 如果下载地址已经被套了一层转发镜像前缀（例如 Gitee/GitCode 清单里写的
 * `https://ghfast.top/https://github.com/...`），先把内层的 GitHub 原始地址剥出来。
 * 这样即便那条默认镜像挂了，客户端也能正常展开其他可用镜像 + 官方直连，不再锁死在单一死链上。
 */
function unwrapGithubUrl(url) {
  let cur = String(url || '').trim();
  for (let i = 0; i < 3; i += 1) {
    if (GITHUB_URL_RE.test(cur)) return cur;
    const m = WRAPPED_GITHUB_RE.exec(cur);
    if (!m) break;
    cur = m[1];
  }
  return GITHUB_URL_RE.test(cur) ? cur : '';
}

/** 由官方地址（或已被镜像包装的地址）派生出完整候选线路：官方直连 + 全部可用加速前缀。 */
function accelerateCandidates(url) {
  const raw = String(url || '').trim();
  if (!raw) return [];
  const canonical = unwrapGithubUrl(raw);
  if (!canonical) return [raw];
  const list = [canonical];
  for (const prefix of ACCEL_PREFIXES) {
    const candidate = prefix + canonical;
    if (!list.includes(candidate)) list.push(candidate);
  }
  if (raw !== canonical && !list.includes(raw)) {
    list.push(raw);
  }
  return list;
}

/**
 * 向一条线路要最前面一小段，测它能不能通、有多快。
 * 只看首段的瞬时速度——完整包动辄上百 MB，等下完再判断就太晚了。
 */
async function probeSource(url, timeoutMs) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await httpFetch(url, {
      // T5：探测同样强制校验证书，避免「探测通了、下载却不校验」的错配
      insecure: false,
      signal: controller.signal,
      headers: { 'user-agent': BROWSER_UA, accept: '*/*', range: `bytes=0-${PROBE_BYTES - 1}` },
    });
    // 206 = 认 Range；200 = 无视 Range 从开头整包给，也算通
    if (!response.ok && response.status !== 206) return { url, ok: false };
    const buffer = await response.arrayBuffer();
    const ms = Math.max(1, Date.now() - started);
    return { url, ok: true, bytes: buffer.byteLength, ms, speed: (buffer.byteLength / ms) * 1000 };
  } catch {
    return { url, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** 拿到第一条可用线路后，最多再等这么久，给别的线路一个反超的机会。 */
const PROBE_GRACE = 1200;

/** 从第 startIndex 条线路开始（换线路重试用）；下标越界就只留最后一条兜底。 */
function applyStartIndex(list, startIndex) {
  const n = Math.max(0, Math.floor(Number(startIndex) || 0));
  const k = Math.min(n, list.length - 1);
  return list.slice(k);
}

/**
 * 小包（增量包）不值得先探测：PROBE_BYTES 的探测字节接近甚至超过整包，
 * 而「裸直连永远排第一」会让国内用户每次先卡满一次超时才轮到镜像。
 * 这里只重排顺序：镜像在前，官方直连放末尾兜底，零新增请求。
 */
function orderSmallSources(list, official, directFirst) {
  if (directFirst) return list.slice();
  const mirrors = list.filter((item) => item !== official);
  return [...mirrors, official];
}

/**
 * 给候选线路排个序：快的在前。
 *
 * 探测失败（超时、被墙、镜像挂了）的线路直接出局，所以「免费镜像随时会挂」
 * 不再是需要提前担心的事——挂了这条就不会被选中。
 *
 * 不等所有线路都回来：拿到第一条能用的之后只再宽限 1.2 秒。否则一条死链
 * 就能把探测拖满 6 秒超时，用户还没开始下载就先干等着。
 *
 * options.startIndex：上次失败的线路下标，换线路重试用（跳到下一批候选）。
 * options.directFirst：一键恢复旧顺序（保险丝），排障时用。
 */
async function rankSources(url, expectedSize = 0, options = {}) {
  const list = accelerateCandidates(url);
  if (list.length <= 1) return list;
  if (expectedSize && expectedSize < PROBE_MIN_SIZE) {
    return applyStartIndex(orderSmallSources(list, url, options.directFirst === true), options.startIndex);
  }

  const usable = [];
  let remaining = list.length;
  let settle = () => {};
  let graceTimer = null;
  const done = new Promise((resolve) => {
    settle = resolve;
  });

  for (const item of list) {
    probeSource(item, PROBE_TIMEOUT)
      .then((result) => {
        if (result.ok && result.bytes > 0) {
          usable.push(result);
          if (!graceTimer) {
            graceTimer = setTimeout(settle, PROBE_GRACE);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (graceTimer) clearTimeout(graceTimer);
          settle();
        }
      });
  }

  await done;
  if (!usable.length) return applyStartIndex(list, options.startIndex);

  usable.sort((a, b) => b.speed - a.speed);
  const canonical = unwrapGithubUrl(url) || url;
  const fastest = usable[0];
  const direct = usable.find((item) => item.url === canonical);

  // 直连能用，且没比最快的镜像慢太多，就还是走直连
  if (direct && direct.speed >= fastest.speed * DIRECT_PREFERENCE) {
    return applyStartIndex(
      [canonical, ...usable.filter((item) => item.url !== canonical).map((item) => item.url)],
      options.startIndex
    );
  }
  const ordered = usable.map((item) => item.url);
  // 没测通的官方地址留在最后兜底：万一最快的那条中途断了还有原路可退
  if (!ordered.includes(canonical)) ordered.push(canonical);
  return applyStartIndex(ordered, options.startIndex);
}

/**
 * 下载更新包：先挑一条快的线路，中途断了就换下一条。
 *
 * 这里不再做「平均速度低就重开一遍」：那种重来会把已经下好的进度清零，用户看到
 * 的就是进度条归零、又从 0 慢慢爬。真正该处理的「卡住」交给 multiDownload 的
 * 停滞看门狗（45 秒没进展就换网络栈/退单连接），有进展就一直往下走。
 */
async function downloadHttp({ url, dest, expectedSize, report, sourceStartIndex = 0, directFirst = false }) {
  const official = String(url || '').trim();
  if (!official) throw new Error('没有可用的下载地址');
  const canonical = unwrapGithubUrl(official) || official;
  const sources = await rankSources(official, expectedSize, { startIndex: sourceStartIndex, directFirst });
  let lastError = null;
  for (const source of sources) {
    try {
      return await downloadOne({ url: source, dest, expectedSize, report });
    } catch (error) {
      // 只有官方直连地址返回 4xx 才说明发布物本身不存在；免费代理镜像经常 403/404，必须继续尝试下一条线路
      if (error && error.retryable === false && source === canonical) throw error;
      lastError = error;
      console.warn(`[update] 这条线路下载失败，换下一条：${source} — ${error && error.message}`);
    }
  }
  /*
   * 所有线路（直连 + 各镜像）都没起来时，别把最后一条的内部错误原样丢给用户。
   * 「连接更新源超时」这类话要说清是「全都连不上」，并且给出下一步动作，
   * 否则用户只知道自己更新失败，不知道该怎么办。
   */
  if (lastError && lastError.timeout) {
    const mirrors = Math.max(0, sources.length - 1);
    const error = new Error(
      mirrors > 0
        ? `连不上更新源（直连和 ${mirrors} 条镜像线路都没有响应），请检查网络后重试；国内网络直连 GitHub 常常需要开加速器`
        : '连不上更新源（多次请求都没有响应），请检查网络后重试；国内网络直连 GitHub 常常需要开加速器'
    );
    error.retryable = true;
    error.timeout = true;
    error.cause = lastError;
    throw error;
  }
  throw lastError || new Error('下载失败');
}

async function downloadToFile({ url, dest, expectedSize = 0, onProgress, sourceStartIndex = 0, directFirst = false }) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  /*
   * 速度也一起算出来给界面用。以前只给百分比，用户看到的是「0%」和一个不动的条，
   * 分不清是在慢慢下还是彻底卡住——把 MB/s 摆出来，卡没卡一眼就知道。
   */
  let lastAt = 0;
  let lastReceived = 0;
  let speed = 0;
  const report = (percent, received, total) => {
    if (typeof onProgress !== 'function') return;
    const now = Date.now();
    if (lastAt && now > lastAt && received >= lastReceived) {
      const instant = ((received - lastReceived) / (now - lastAt)) * 1000;
      // 指数平滑：单次采样的抖动太大，直接显示会一直跳
      speed = speed > 0 ? speed * 0.7 + instant * 0.3 : instant;
    }
    lastAt = now;
    lastReceived = received;
    try {
      onProgress({
        percent: Math.max(0, Math.min(100, percent)),
        received,
        total,
        speed: Number.isFinite(speed) ? Math.max(0, speed) : 0,
      });
    } catch {
      /* 进度回调出错不影响下载 */
    }
  };

  if (isHttpLocation(url)) {
    return await downloadHttp({ url, dest, expectedSize, report, sourceStartIndex, directFirst });
  }

  const source = toLocalPath(url);
  if (!fs.existsSync(source)) throw new Error('更新包文件不存在');
  const stat = await fsp.stat(source);
  if (expectedSize && stat.size !== expectedSize) {
    throw new Error(`更新包大小不对（清单写 ${expectedSize}，实际 ${stat.size}）`);
  }
  await fsp.copyFile(source, dest);
  report(100, stat.size, stat.size);
  return dest;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/* ---------------------------------------------------------------- */
/* 解压                                                               */
/* ---------------------------------------------------------------- */

function runPowerShell(script, timeoutMs = 10 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: 'ignore' }
    );
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('解压超时'));
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`解压失败（${code}）`));
    });
  });
}

/*
 * 只读 ZIP 尾部的 EOCD + 中央目录，数出「非目录文件条目」数。
 * 完整包里既有文件也有显式目录条目（名字以 / 结尾），直接拿 totalEntries 比
 * 解出的文件数会 100% 误报，所以必须逐条过滤目录项。
 * 只用到 node:fs/promises，不引第三方 ZIP 库，也不把 200MB 整包读进内存。
 */
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOC_SIG = 0x07064b50;
const EOCD_MIN = 22;
const CD_MIN = 46;
const MAX_COMMENT = 0xffff;

async function readZipFileEntryCount(zipPath) {
  const size = (await fsp.stat(zipPath)).size;
  if (size < EOCD_MIN) throw new Error('更新包太小，不像有效的 ZIP');
  const tailLen = Math.min(size, EOCD_MIN + MAX_COMMENT);
  const tail = Buffer.alloc(tailLen);
  const fh = await fsp.open(zipPath, 'r');
  try {
    await fh.read(tail, 0, tailLen, size - tailLen);
  } finally {
    await fh.close();
  }
  let eocd = -1;
  for (let i = tailLen - EOCD_MIN; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = tail.readUInt16LE(i + 20);
    if (i + EOCD_MIN + commentLen === tailLen) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('更新包里找不到 ZIP 结束标记（EOCD）');

  const diskNo = tail.readUInt16LE(eocd + 4);
  const cdDisk = tail.readUInt16LE(eocd + 6);
  const entriesOnDisk = tail.readUInt16LE(eocd + 8);
  let totalEntries = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  if (diskNo !== 0 || cdDisk !== 0 || (totalEntries !== 0xffff && entriesOnDisk !== totalEntries)) {
    throw new Error('更新包是多卷 ZIP，暂时不支持');
  }

  // ZIP64 哨兵：普通大包用不到，纯防御，避免解析错乱到随便一个数字
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== ZIP64_LOC_SIG) {
      throw new Error('更新包的 ZIP64 定位信息损坏');
    }
    const absOff = Number(tail.readBigUInt64LE(loc + 8));
    const z64 = absOff - (size - tailLen);
    if (z64 < 0 || z64 + 56 > tailLen || tail.readUInt32LE(z64) !== ZIP64_EOCD_SIG) {
      throw new Error('更新包的 ZIP64 结束标记损坏');
    }
    totalEntries = Number(tail.readBigUInt64LE(z64 + 32));
    cdSize = Number(tail.readBigUInt64LE(z64 + 40));
    cdOffset = Number(tail.readBigUInt64LE(z64 + 48));
  }
  if (cdOffset + cdSize > size) throw new Error('更新包的中央目录越界');

  const cd = Buffer.alloc(cdSize);
  const ch = await fsp.open(zipPath, 'r');
  try {
    await ch.read(cd, 0, cdSize, cdOffset);
  } finally {
    await ch.close();
  }
  let p = 0;
  let fileCount = 0;
  for (let k = 0; k < totalEntries; k += 1) {
    if (p + CD_MIN > cdSize || cd.readUInt32LE(p) !== CD_SIG) {
      throw new Error(`更新包中央目录损坏（第 ${k + 1}/${totalEntries} 条）`);
    }
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const nameEnd = p + CD_MIN + nameLen;
    const next = nameEnd + extraLen + commentLen;
    if (next > cdSize) {
      throw new Error(`更新包中央目录条目越界（第 ${k + 1}/${totalEntries} 条）`);
    }
    const name = cd.toString('utf8', p + CD_MIN, nameEnd);
    // 目录条目两种写法都排除：标准 ZIP 用 /，老 Compress-Archive 用 \。
    if (!name.endsWith('/') && !name.endsWith('\\')) fileCount += 1;
    p = next;
  }
  return fileCount;
}

/* ---------------------------------------------------------------- */
/* 纯 Node 解压                                                        */
/* ---------------------------------------------------------------- */

/*
 * 为什么要有这一套：2026-11-11 有用户报「ZIP 里有 79 个文件，实际只解出 0 个」。
 * 现场环境里 PowerShell 解压整条链路都不干活 —— .NET 的 ExtractToDirectory 和
 * Expand-Archive 都返回退出码 0，但一个文件都没写出来（安全软件/组策略把
 * powershell.exe 拦成空壳时就是这个表现）。退出码 0 让上层完全看不出异常，
 * 直到「解出 0 个」才炸，用户已经白等一轮下载。
 *
 * 所以解压不再依赖外部进程：用 node:zlib 自己读 ZIP 中央目录、逐条 inflateRaw。
 * 好处是它跟启动器同权限、同进程，安全软件不会单独拦；坏处是得自己防路径穿越
 * （见 safeRelative），以及要覆盖 ZIP64 —— 便携版以后可能超过 4 GB。
 * PowerShell 那条路留作兜底，不再当主路径。
 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_LOCAL_MIN = 30;
const ZIP_MAX_ENTRIES = 200000;
const ZIP_MAX_ENTRY_BYTES = 1024 * 1024 * 1024;

/**
 * 把 ZIP 条目的名字转成安全的相对路径；不安全就抛错。
 * 更新包是自己签发的，但解压器不能假设输入可信 —— 一个 `..\..\Windows\` 就能毁机器。
 */
function safeRelative(name) {
  const raw = String(name || '').replace(/\\/g, '/');
  if (!raw) throw new Error('ZIP 里有空文件名');
  if (raw.startsWith('/')) throw new Error(`ZIP 里有绝对路径：${raw}`);
  if (/^[A-Za-z]:/.test(raw)) throw new Error(`ZIP 里有盘符路径：${raw}`);
  if (raw.startsWith('//')) throw new Error(`ZIP 里有 UNC 路径：${raw}`);
  const parts = raw.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) throw new Error(`ZIP 里有向上穿越的路径：${raw}`);
  if (!parts.length) throw new Error(`ZIP 里有无效文件名：${raw}`);
  return parts.join('/');
}

/** 读 ZIP64 扩展字段里的 8 字节值（顺序：未压缩、压缩、本地头偏移、磁盘号）。 */
function zip64Values(extra, needSizes, needOffset) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = extra.readUInt16LE(p);
    const len = extra.readUInt16LE(p + 2);
    if (p + 4 + len > extra.length) break;
    if (id === 0x0001) {
      const out = {};
      let q = p + 4;
      const end = p + 4 + len;
      if (needSizes) {
        if (q + 8 <= end) { out.uncompressedSize = Number(extra.readBigUInt64LE(q)); q += 8; } else break;
        if (q + 8 <= end) { out.compressedSize = Number(extra.readBigUInt64LE(q)); q += 8; } else break;
      }
      if (needOffset && q + 8 <= end) out.localOffset = Number(extra.readBigUInt64LE(q));
      return out;
    }
    p += 4 + len;
  }
  return {};
}

/**
 * 解析 ZIP 中央目录，返回每个文件条目需要的全部信息。
 * 只读文件末尾的一小段和中央目录本身，不把整个包读进内存。
 */
async function readZipEntries(zipPath) {
  const size = (await fsp.stat(zipPath)).size;
  if (size < EOCD_MIN) throw new Error('更新包太小，不像有效的 ZIP');
  const tailLen = Math.min(size, EOCD_MIN + MAX_COMMENT);
  const tail = Buffer.alloc(tailLen);
  const fh = await fsp.open(zipPath, 'r');
  try {
    await fh.read(tail, 0, tailLen, size - tailLen);
  } finally {
    await fh.close();
  }
  let eocd = -1;
  for (let i = tailLen - EOCD_MIN; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
    if (i + EOCD_MIN + tail.readUInt16LE(i + 20) === tailLen) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('更新包里找不到 ZIP 结束标记（EOCD）');
  let totalEntries = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== ZIP64_LOC_SIG) throw new Error('更新包的 ZIP64 定位信息损坏');
    const z64 = Number(tail.readBigUInt64LE(loc + 8)) - (size - tailLen);
    if (z64 < 0 || z64 + 56 > tailLen || tail.readUInt32LE(z64) !== ZIP64_EOCD_SIG) {
      throw new Error('更新包的 ZIP64 结束标记损坏');
    }
    totalEntries = Number(tail.readBigUInt64LE(z64 + 32));
    cdSize = Number(tail.readBigUInt64LE(z64 + 40));
    cdOffset = Number(tail.readBigUInt64LE(z64 + 48));
  }
  if (totalEntries > ZIP_MAX_ENTRIES) throw new Error(`更新包条目过多（${totalEntries} 条）`);
  if (cdOffset + cdSize > size) throw new Error('更新包的中央目录越界');

  const cd = Buffer.alloc(cdSize);
  const ch = await fsp.open(zipPath, 'r');
  try {
    await ch.read(cd, 0, cdSize, cdOffset);
  } finally {
    await ch.close();
  }

  const entries = [];
  let p = 0;
  for (let k = 0; k < totalEntries; k += 1) {
    if (p + CD_MIN > cdSize || cd.readUInt32LE(p) !== CD_SIG) {
      throw new Error(`更新包中央目录损坏（第 ${k + 1}/${totalEntries} 条）`);
    }
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compressedSize = cd.readUInt32LE(p + 20);
    let uncompressedSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let localOffset = cd.readUInt32LE(p + 42);
    const nameEnd = p + CD_MIN + nameLen;
    const next = nameEnd + extraLen + commentLen;
    if (next > cdSize) throw new Error(`更新包中央目录条目越界（第 ${k + 1}/${totalEntries} 条）`);
    const name = cd.toString('utf8', p + CD_MIN, nameEnd);
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const z = zip64Values(cd.subarray(nameEnd, nameEnd + extraLen), uncompressedSize === 0xffffffff, localOffset === 0xffffffff);
      if (z.uncompressedSize != null) uncompressedSize = z.uncompressedSize;
      if (z.compressedSize != null) compressedSize = z.compressedSize;
      if (z.localOffset != null) localOffset = z.localOffset;
    }
    if (flags & 0x1) throw new Error('更新包里有加密条目，暂时不支持');
    if (uncompressedSize > ZIP_MAX_ENTRY_BYTES) {
      throw new Error(`更新包里 ${name} 超过单文件上限，已中止`);
    }
    entries.push({ name, method, crc, compressedSize, uncompressedSize, localOffset });
    p = next;
  }
  return entries;
}

/**
 * 用 node:zlib 解压整个 ZIP。逐条校验 CRC32，任何一条不对就整体失败。
 *
 * 2026-11-19（解压更快）改造：原来是「一个 for 循环串行 await 每个条目」，
 * 而且用 zlib.inflateRawSync —— 同步 inflate 会把事件循环整个卡住。
 * 换成：
 *   ① N 个 worker 并发（ZIP_EXTRACT_CONCURRENCY）—— 解压是 CPU 活，
 *      小文件多的时候并发能把磁盘等待和解压重叠起来；
 *   ② zlib.inflateRaw 异步版 —— 不再阻塞事件循环，进度条和取消都有响应；
 *   ③ 每条仍然单独校验「大小 + CRC32 + 路径穿越」，任何一条不对就整体失败
 *      （语义完全不变，只是从串行执行变成并发执行）。
 *
 * 并发度取 4：实测（_bench-extract.js，204.42 MB / 600 文件的 Portable 包，
 * 解压后 422.0 MB）串行 9.90 s → 4 并发 6.35 s（1.56×）；
 * 6 并发 6.55 s、8 并发 6.61 s 反而更慢 —— 磁盘 IO 已经是瓶颈，
 * 再往上加只会跟安全软件抢句柄，所以固定 4。
 * @param {(info:{processed:number,total:number,current:string})=>void} [onProgress]
 */
const ZIP_EXTRACT_CONCURRENCY = 4;

async function extractZipNode(zipPath, extractRoot, onProgress) {
  const entries = await readZipEntries(zipPath);
  const files = entries.filter((entry) => !/[/\\]$/.test(entry.name));
  const dirs = entries.filter((entry) => /[/\\]$/.test(entry.name));
  const total = files.length;

  /*
   * 先验名、后解压。路径穿越必须在写盘和 inflate 之前就挡掉 ——
   * 放在 CRC 之后的话，恶意条目会先被读进内存、被 inflate 一遍，
   * 万一哪天 CRC 那段被改动放过，穿越就直接落到写盘上了。
   */
  for (const entry of [...dirs, ...files]) safeRelative(entry.name);

  await fsp.mkdir(extractRoot, { recursive: true });
  for (const dir of dirs) {
    const rel = safeRelative(dir.name);
    await fsp.mkdir(path.join(extractRoot, ...rel.split('/')), { recursive: true });
  }

  /*
   * 每个 worker 自己开一个文件句柄。
   * 共用一个句柄 + 并发 read 在 Node 里虽然按 position 定位是安全的，
   * 但一旦某条出错需要 close，就会把别的 worker 正在用的句柄关掉 ——
   * 各开各的，出错互不影响，代价只是几个 fd。
   */
  let processed = 0;
  let failure = null;
  const workerCount = Math.max(1, Math.min(ZIP_EXTRACT_CONCURRENCY, files.length));
  let cursor = 0;

  const worker = async () => {
    const fh = await fsp.open(zipPath, 'r');
    const header = Buffer.alloc(ZIP_LOCAL_MIN);
    try {
      for (;;) {
        if (failure) return;
        const index = cursor;
        cursor += 1;
        if (index >= files.length) return;
        const entry = files[index];
        await fh.read(header, 0, ZIP_LOCAL_MIN, entry.localOffset);
        if (header.readUInt32LE(0) !== ZIP_LOCAL_SIG) {
          throw new Error(`更新包里 ${entry.name} 的本地头损坏`);
        }
        const dataStart = entry.localOffset + ZIP_LOCAL_MIN + header.readUInt16LE(26) + header.readUInt16LE(28);
        const raw = Buffer.alloc(entry.compressedSize);
        if (entry.compressedSize > 0) {
          await fh.read(raw, 0, entry.compressedSize, dataStart);
        }
        let data;
        if (entry.method === 0) data = raw;
        else if (entry.method === 8) data = await inflateRawAsync(raw);
        else throw new Error(`更新包里 ${entry.name} 用了不支持的压缩方式（${entry.method}）`);
        if (data.length !== entry.uncompressedSize) {
          throw new Error(`更新包里 ${entry.name} 解压后大小不符（${data.length} / ${entry.uncompressedSize}）`);
        }
        if (crc32(data) !== entry.crc) {
          throw new Error(`更新包里 ${entry.name} 校验不通过（CRC32 不符）`);
        }
        const rel = safeRelative(entry.name);
        const target = path.join(extractRoot, ...rel.split('/'));
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, data);
        processed += 1;
        // 进度回调在并发下是乱序的，但 processed/total 单调递增，UI 只用这两个数
        if (onProgress) onProgress({ processed, total, current: rel });
      }
    } finally {
      await fh.close();
    }
  };

  const runners = [];
  for (let i = 0; i < workerCount; i += 1) {
    runners.push(
      worker().catch((error) => {
        // 第一个错误说了算；其余 worker 看到 failure 就收工，不再往盘上写
        if (!failure) failure = error;
      })
    );
  }
  await Promise.all(runners);
  if (failure) throw failure;
  return { files: processed, total };
}

/** zlib.inflateRaw 的 Promise 包装（异步，不阻塞事件循环）。 */
function inflateRawAsync(buffer) {
  return new Promise((resolve, reject) => {
    zlib.inflateRaw(buffer, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

async function extractZip(zipPath, extractRoot, label = '更新包', onProgress = null) {
  await fsp.mkdir(extractRoot, { recursive: true });
  // 先从 ZIP 本身读出「应该解出多少个文件」。ZIP 已经过清单 sha256 校验，
  // 这个期望值可信；解完拿它和真实落盘文件数比对，半截解压就瞒不过去了。
  // 读不出来（罕见格式）就退回旧行为：只解压、不阻断，绝不让新校验把更新搞挂。
  let expectedFiles = 0;
  let entryCountReadable = true;
  try {
    expectedFiles = await readZipFileEntryCount(zipPath);
  } catch (error) {
    entryCountReadable = false;
    console.warn(`[update] 读不出 ZIP 条目数，跳过解压复核：${error && error.message}`);
  }
  // 优先用自带的 node:zlib 解压（extractZipNode）。这条路不经过任何外部进程，
  // 安全软件不会把它当脚本拦掉，也不吃 PowerShell 的组策略；解不出来会明确抛错，
  // 不会像以前那样「退出码 0 但 0 个文件」。PowerShell 只留作兜底，反过来用。
  const expected = await readZipFileEntryCount(zipPath).catch(() => 0);
  let usedNode = false;
  let nodeError = null;
  try {
    await extractZipNode(zipPath, extractRoot, onProgress);
    usedNode = true;
  } catch (error) {
    nodeError = error;
    // 自带的也会失败（极罕见的压缩方式/加密包），退回老路
    await fsp.rm(extractRoot, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(extractRoot, { recursive: true });
    const dotNet = `[System.IO.Compression.ZipFile]::ExtractToDirectory(${JSON.stringify(zipPath)}, ${JSON.stringify(extractRoot)})`;
    try {
      await runPowerShell(`Add-Type -AssemblyName System.IO.Compression.FileSystem; ${dotNet}`);
    } catch (err) {
      await fsp.rm(extractRoot, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(extractRoot, { recursive: true });
      try {
        await runPowerShell(
          `Expand-Archive -LiteralPath ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(extractRoot)} -Force`
        );
      } catch (err2) {
        throw new Error(
          `解压${label}失败：内置解压报「${nodeError && nodeError.message ? nodeError.message : nodeError}」，` +
            `PowerShell 那条也没成（${err2 && err2.message ? err2.message : err2}）。` +
            `可以把安装目录加进杀毒软件排除项后重试，或删掉 data/tmp 下 vela-update-* 再来一次。`
        );
      }
    }
  }

  // 统一复核：解出的文件数必须等于 ZIP 里声明的文件数。
  // 这是「退出码 0 但什么都没写出来」唯一能兜住的检查，两种解压路径都要过。
  if (expected > 0) {
    const actualFiles = (await listFiles(extractRoot)).length;
    if (actualFiles !== expected) {
      throw new Error(
        `解压${label}不完整：ZIP 里有 ${expected} 个文件，实际只解出 ${actualFiles} 个（差 ${expected - actualFiles} 个）。` +
          `目录 ${extractRoot}。` +
          (usedNode
            ? '内置解压器已经跑完但落盘数量对不上，多半是安全软件在写入时拦截了文件：' +
              '请把启动器目录和 data/tmp 加进杀毒软件排除项后重试。'
            : '内置解压没成功、退回 PowerShell 也没解全，多半是安全软件拦了 powershell.exe 写文件：' +
              '请把启动器目录和 data/tmp 加进排除项，或删掉 data/tmp 下 vela-update-* 后重试。')
      );
    }
  }
}

function findPackageRoot(extractRoot) {
  const candidates = [path.join(extractRoot, '花筱灵启动器'), extractRoot];
  // 两种打包形态都认：asar 包（resources/app.asar）和展开目录（resources/app/package.json）。
  // electron-builder 默认打 asar，老的安装是展开目录，两边互相更新都要能装。
  const looksLikePackage = (dir) =>
    fs.existsSync(path.join(dir, EXE_NAME)) &&
    (fs.existsSync(path.join(dir, 'resources', 'app', 'package.json')) ||
      fs.existsSync(path.join(dir, 'resources', 'app.asar')));
  return candidates.find(looksLikePackage) || '';
}

/* ---------------------------------------------------------------- */
/* 解压结构诊断（只在失败时跑，成功路径不做这些额外扫描）              */
/* ---------------------------------------------------------------- */

const TOP_ENTRIES_LIMIT = 40;
const HALF_EXTRACT_MIN_FILES = 30;

function listTopEntries(dir, limit) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .slice(0, limit)
      .map((entry) => `${entry.isDirectory() ? '[目录] ' : ''}${entry.name}`);
  } catch {
    return [];
  }
}

function countFiles(root) {
  let total = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) total += 1;
    }
  };
  walk(root);
  return total;
}

function inspectCandidate(dir) {
  const hasExe = fs.existsSync(path.join(dir, EXE_NAME));
  const hasAppAsar = fs.existsSync(path.join(dir, 'resources', 'app.asar'));
  const hasAppPackageJson = fs.existsSync(path.join(dir, 'resources', 'app', 'package.json'));
  const hasAppMainJs = fs.existsSync(path.join(dir, 'resources', 'app', 'electron', 'main.js'));
  const hasResourcesDir = fs.existsSync(path.join(dir, 'resources'));
  const missing = [];
  if (!hasExe) missing.push(EXE_NAME);
  if (!hasAppPackageJson && !hasAppAsar) missing.push('resources/app.asar 或 resources/app/package.json');
  return {
    dir,
    hasExe,
    hasAppAsar,
    hasAppPackageJson,
    hasAppMainJs,
    hasResourcesDir,
    topEntries: listTopEntries(dir, TOP_ENTRIES_LIMIT),
    resourcesEntries: hasResourcesDir ? listTopEntries(path.join(dir, 'resources'), TOP_ENTRIES_LIMIT) : [],
    looksLikePackage: hasExe && (hasAppPackageJson || hasAppAsar),
    missing,
  };
}

/**
 * 解压失败时给一份「看得出到底缺了什么 / 是不是抽半截」的诊断。
 * findPackageRoot 保持返回 string 不动，成功路径不跑这些递归扫描。
 */
function inspectPackageRoot(extractRoot) {
  const candidates = [path.join(extractRoot, '花筱灵启动器'), extractRoot].map(inspectCandidate);
  const found = candidates.find((item) => item.looksLikePackage);
  const source = found ? found.dir : '';
  const topLevelEntries = listTopEntries(extractRoot, TOP_ENTRIES_LIMIT);
  const totalFileCount = countFiles(extractRoot);

  const missing = [];
  if (!found) {
    const missExe = candidates.every((item) => !item.hasExe);
    const missApp = candidates.every((item) => !item.hasAppAsar && !item.hasAppPackageJson);
    if (missExe) missing.push(EXE_NAME);
    if (missApp) missing.push('resources/app.asar 或 resources/app/package.json');
  }
  const hasPartialResources = candidates.some(
    (item) => item.hasResourcesDir || item.resourcesEntries.length > 0
  );
  const halfExtracted =
    !source && (hasPartialResources || totalFileCount < HALF_EXTRACT_MIN_FILES || topLevelEntries.length < 3);
  let reason = '';
  if (halfExtracted) {
    reason =
      `疑似解压出半截：共解出 ${totalFileCount} 个文件、顶层 ${topLevelEntries.length} 项，` +
      `凑不齐完整便携版${missing.length ? `（缺 ${missing.join('、缺 ')}）` : ''}。` +
      `常见原因是安全软件隔离了最后写出的 ${EXE_NAME}，或旧版 Expand-Archive 在大包上静默中断。`;
  }
  return {
    source,
    exeName: EXE_NAME,
    candidates,
    topLevelEntries,
    totalFileCount,
    missing,
    halfExtracted,
    reason,
  };
}

/** 递归列出目录下的所有文件（相对路径统一用 / 分隔）。 */
async function listFiles(root) {
  const out = [];
  const walk = async (dir, prefix) => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  await walk(root, '');
  return out;
}

/** 这个相对路径是不是「用户数据」或者「不该被更新动」的东西。 */
function isProtected(rel) {
  const norm = String(rel || '').replace(/\\/g, '/');
  const top = norm.split('/')[0];
  if (PROTECTED_ROOT.has(top)) return true;
  for (const guarded of PROTECTED_CHILD) {
    if (norm === guarded || norm.startsWith(`${guarded}/`)) return true;
  }
  // 网易云服务的 deviceid.txt 是遗留的「设备 ID 池」数据文件，服务并不读取它；
  // 精确保护它只是避免误删/误覆盖，绝不整目录保护——netease-api 其余文件，
  // 尤其 node_modules，必须随更新覆盖。
  if (norm === 'resources/netease-api/data/deviceid.txt') return true;
  // 用户自己留的备份、临时文件、编辑器存档
  if (/\.bak(-\S+)?$/i.test(norm)) return true;
  if (/\.(tmp|temp|part|download|crdownload)$/i.test(norm)) return true;
  if (/(^|\/)\.DS_Store$/i.test(norm)) return true;
  return false;
}

/**
 * 解压 + 校验 + 规划覆盖范围。
 * 这一步不碰程序目录，任何问题都在这里报出来，用户还能继续用旧版本。
 * @returns {Promise<{tempRoot:string, source:string, target:string, version:string, files:string[], removed:string[], locks:string[], installerSource:string, selfHealSource:string}>}
 */
/**
 * 解压 + 校验 + 规划覆盖范围。
 * 这一步不碰程序目录，任何问题都在这里报出来，用户还能继续用旧版本。
 *
 * 版本号来源有两个，优先用清单里的：清单是发布脚本写的，改起来不需要重新打 ZIP；
 * 包里 package.json 的版本号只作为兜底和一致性参考。
 *
 * @param {object} options
 * @param {string} options.zipPath    已下载的更新包
 * @param {string} options.tempBase   临时目录根（一般是 <程序目录>/data/tmp）
 * @param {string} [options.version]  manifest 里声明的版本号
 * @returns {Promise<{tempRoot:string, source:string, target:string, version:string, files:string[], removed:string[], locks:string[], installerSource:string, selfHealSource:string}>}
 */
async function stage({ zipPath, tempBase, version: declaredVersion = '' }) {
  await fsp.mkdir(tempBase, { recursive: true });
  const tempRoot = await fsp.mkdtemp(path.join(tempBase, 'vela-update-'));
  const extractRoot = path.join(tempRoot, 'extract');
  await extractZip(zipPath, extractRoot, '完整包');
  const diag = inspectPackageRoot(extractRoot);
  const source = diag.source;
  if (!source) {
    // 解压成功却找不到启动器主程序，多半是 ZIP 结构不对 / 抽出半截。把解压清单和逐候选诊断留下来方便排障。
    const stageDebugPath = path.resolve(tempRoot, 'stage-debug.json');
    // cleanTemp 下次启动会删掉 vela-update-* 目录，所以再往 tempBase 根写一份作兜底
    const stageDebugFallback = path.resolve(tempBase, 'stage-debug.json');
    let debugWritten = false;
    try {
      const dumped = (await listFiles(extractRoot)).slice(0, 300);
      const payload = JSON.stringify(
        {
          // 保留旧字段，老排障脚本还能读
          extractRoot,
          tempRoot,
          fileCount: dumped.length,
          files: dumped,
          // 新增：到底缺什么、是不是半截、写到哪了
          stageDebugPath,
          exeName: diag.exeName,
          at: new Date().toISOString(),
          missing: diag.missing,
          totalFileCount: diag.totalFileCount,
          topLevelEntries: diag.topLevelEntries,
          candidates: diag.candidates,
          halfExtracted: diag.halfExtracted,
          reason: diag.reason,
        },
        null,
        2
      );
      await fsp.writeFile(stageDebugPath, payload, 'utf8');
      debugWritten = true;
      await fsp.writeFile(stageDebugFallback, payload, 'utf8');
    } catch {
      /* 诊断写入失败不影响主流程报错 */
    }
    const missingText = diag.missing.length ? `（缺 ${diag.missing.join('、缺 ')}）` : '';
    const halfText = diag.halfExtracted ? ` ${diag.reason}` : '';
    const writeNote = debugWritten ? '' : '（注意：诊断文件写入失败）';
    throw new Error(
      `这个 ZIP 不是有效的花筱灵便携版更新包（解压后找不到启动器主程序${missingText}）。` +
        `${halfText}解压清单与逐候选诊断已记入 ${stageDebugPath}${writeNote}`
    );
  }

  let packageVersion = '';
  try {
    packageVersion = String(
      JSON.parse(await fsp.readFile(path.join(source, 'resources', 'app', 'package.json'), 'utf8')).version || ''
    );
  } catch {
    packageVersion = '';
  }
  const declared = String(declaredVersion || '').trim().replace(/^v/i, '');
  const version = declared || packageVersion;
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error('更新包和清单里都没有版本号，不敢覆盖');
  }

  const target = path.dirname(process.execPath);
  if (path.resolve(source) === path.resolve(target)) throw new Error('更新包解压到了程序目录里，已中止');

  const listing = await listFiles(source);
  if (!listing.length) throw new Error('更新包是空的');
  const hasAsar = listing.includes('resources/app.asar');
  const hasAppDir = listing.includes('resources/app/electron/main.js');
  if (!hasAsar && !hasAppDir) {
    throw new Error('更新包里既没有 resources/app.asar 也没有 resources/app/electron/main.js，覆盖后启动器会打不开');
  }

  const files = listing.filter((rel) => !isProtected(rel));
  // 被覆盖的文件里可能有游戏正在跑的 exe，提前收集出来让主进程去核对
  const locks = files.filter((rel) => !rel.includes('/'));

  // 覆盖脚本是更新包的一部分，缺了这次的更新就等于装不上——必须在动程序目录之前拦下来
  const installerSource = path.join(source, 'resources', 'updater', 'HXL-Updater.ps1');
  const selfHealSource = path.join(source, 'resources', 'updater', 'self-heal.ps1');
  const applyJsSource = path.join(source, 'resources', 'updater', 'apply.js');
  // 覆盖器优先用 Node 版（不受安全软件拦 PowerShell 的影响）；
  // 老版本打出来的包里没有 apply.js，那种情况退回 ps1 兜底，所以不能一上来就抛错——
  // 只有「两套覆盖器都没有」才是真的装不上。
  const hasApplyJs = fs.existsSync(applyJsSource);
  if (!hasApplyJs) {
    if (!fs.existsSync(installerSource)) {
      throw new Error('更新包里既没有 resources/updater/apply.js 也没有 HXL-Updater.ps1，无法完成覆盖');
    }
    if (!fs.existsSync(selfHealSource)) {
      throw new Error('更新包里缺少 resources/updater/self-heal.ps1，升级失败后无法自动还原');
    }
  }

  // 新包里已经没有、但旧目录里还在的程序文件：覆盖时一起清掉，避免新旧掺杂
  const protectedExisting = new Set();
  try {
    const existing = await listFiles(target);
    for (const rel of existing) if (isProtected(rel)) protectedExisting.add(rel);
  } catch {
    /* 读不到就只做覆盖，不做清理 */
  }

  return {
    tempRoot,
    source,
    target,
    version,
    packageVersion,
    // 新包是 asar 还是展开目录：覆盖脚本据此清掉目标里另一套旧结构
    hasAsar,
    hasAppDir,
    files,
    removed: [],
    protectedExisting: [...protectedExisting],
    locks,
    installerSource,
    selfHealSource,
    applyJsSource,
  };
}

/* ---------------------------------------------------------------- */
/* 覆盖                                                               */
/* ---------------------------------------------------------------- */

function relaunchPath() {
  const runningExe = String(process.execPath || '');
  if (runningExe && fs.existsSync(runningExe)) return runningExe;
  return path.join(path.dirname(process.execPath), EXE_NAME);
}

/**
 * 生成并启动覆盖脚本。
 *
 * 覆盖脚本（优先 resources/updater/apply.js，PowerShell 版 HXL-Updater.ps1 兜底）负责：
 *   1. 等旧进程退出；
 *   2. 把要覆盖的程序文件逐个备份到 data\tmp\backup-<版本>；
 *   3. 按清单覆盖（逐项复制，绝不镜像整个目录）；
 *   4. 写「升级成功」标记，重新拉起启动器；
 *   5. 用户要求回滚时，先把旧备份还原回去再拉起。
 *
 * @returns {Promise<{ok:true, restarting:true, version:string, target:string}>}
 */
async function apply({ staged, onReadyToQuit }) {
  const meta = buildApplyMeta(staged);
  const metaPath = path.join(staged.tempRoot || staged.backupDir, 'apply-meta.json');
  await fsp.mkdir(path.dirname(metaPath), { recursive: true });
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  /*
   * 退出前先跟覆盖脚本握手。
   *
   * 老版本是「spawn 完立刻 app.quit()」：脚本要是压根没起来（PowerShell 被策略拦住、
   * 被杀软拦下、脚本自己一上来就报错），启动器已经关了，用户看到的就是
   *
   * 现在脚本一进来就写 apply-started.json，等不到这个文件就不退出，把错误抛给界面。
   */
  const statusDir = updateStatusDir(meta.target);
  const startedPath = path.join(statusDir, 'apply-started.json');
  const errorPath = path.join(statusDir, 'update-error.json');
  for (const stale of [startedPath, errorPath]) {
    await fsp.rm(stale, { force: true }).catch(() => {});
  }

  let spawnError = null;
  const child = spawnApplyInstaller({ meta, metaPath });
  child.on('error', (error) => {
    spawnError = error;
  });
  try {
    child.unref();
  } catch {
    /* ignore */
  }

  const started = await waitForFile(startedPath, APPLY_HANDSHAKE_TIMEOUT, () => spawnError);
  if (!started) {
    const detail = await readUpdateError(errorPath);
    if (spawnError) {
      throw new Error(
        `系统没能启动覆盖脚本（${spawnError.message}），更新已取消，启动器没有被关闭`
      );
    }
    if (detail) {
      throw new Error(`覆盖脚本一启动就出错了：${detail}\n日志：${path.join(statusDir, 'update-log.txt')}`);
    }
    throw new Error(
      `覆盖脚本 ${Math.round(APPLY_HANDSHAKE_TIMEOUT / 1000)} 秒内没有响应，更新已取消，启动器没有被关闭`
    );
  }

  // 握手成功但脚本随即失败（比如解压目录被删）：别急着退出，先看一眼错误文件
  const early = await readUpdateError(errorPath);
  if (early) {
    throw new Error(`覆盖脚本准备阶段失败：${early}\n日志：${path.join(statusDir, 'update-log.txt')}`);
  }

  if (typeof onReadyToQuit === 'function') onReadyToQuit();
  return { ok: true, restarting: true, version: meta.targetVersion, target: meta.target };
}

/**
 * 拉起覆盖安装器。
 *
 * 首选 JS 版（resources/updater/apply.js）：它是这个 Electron 自带的 Node 跑起来的，
 * 不经过 PowerShell。这里踩过坑——不少机器的安全软件/策略会拦「Electron 进程调
 * PowerShell 执行脚本」，脚本压根没被执行，更新永远停在 100%。
 * PowerShell 那条路留作兜底：只有两份 apply.js 都不在时才走。
 */
function spawnApplyInstaller({ meta, metaPath }) {
  const applyJs = String((meta && meta.applyJs) || '');
  if (applyJs && fs.existsSync(applyJs)) {
    return spawn(process.execPath, [applyJs, '--meta', metaPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  }
  return spawn(
    powershellCommand(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      meta.installer,
      '-MetaPath',
      metaPath,
    ],
    { detached: true, windowsHide: true, stdio: 'ignore' }
  );
}

/** 覆盖脚本报到的等待上限。脚本起来后要先建目录、写日志，给它留够时间。 */
const APPLY_HANDSHAKE_TIMEOUT = 25000;

/**
 * 等一个文件出现，期间每 250ms 看一眼。
 * probe 返回真值表示「别等了，已经失败」，用于 spawn 报错这类外部信号。
 */
function waitForFile(target, timeoutMs, probe) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      if (typeof probe === 'function' && probe()) {
        resolve(false);
        return;
      }
      if (fs.existsSync(target)) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }
      setTimeout(tick, 250);
    };
    tick();
  });
}

/** 读覆盖脚本留下的错误说明，没有就返回空串。 */
async function readUpdateError(file) {
  try {
    const text = await fsp.readFile(file, 'utf8');
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    return String(parsed.message || '').trim();
  } catch {
    return '';
  }
}

/**
 * PowerShell 的绝对路径。
 *
 * 定位逻辑统一在 ./ps-path（SystemRoot 绝对路径，Sysnative 兜底）。走 PATH 的裸名字
 * 在某些机器上会失败（PATH 被改过、只装了 pwsh），而这类失败在 detached +
 * stdio:'ignore' 下完全静默 —— 正是「更新卡在 100%」的来源之一。
 */
function powershellCommand() {
  return powershellExe();
}

/**
 * 覆盖前的最后一道核对。返回空字符串表示可以覆盖，否则是要给用户看的拒绝理由。
 * 「新版本不比当前新」还硬装，等于让用户白下一次几百 MB —— 直接拦。
 */
function describeApplyProblem({ staged, currentVersion }) {
  const latest = String(staged.version || '');
  const current = String(currentVersion || '');
  if (compareVersions(latest, current) <= 0) {
    return `更新包的版本是 ${latest}，不比当前的 ${current} 新，已中止`;
  }
  const packageVersion = String(staged.packageVersion || '');
  if (packageVersion && compareVersions(packageVersion, latest) !== 0) {
    return `更新包里的 package.json 写的版本是 ${packageVersion}，和清单里的 ${latest} 对不上，已中止`;
  }
  return '';
}

/** 把 staged 对象整理成覆盖脚本要读的 apply-meta.json。 */
function buildApplyMeta(staged) {
  const applyJs = applyJsPath(staged);
  const installer = installerPs1Path(staged);
  if (!applyJs && !installer) {
    throw new Error('找不到覆盖脚本，更新包里缺少 resources/updater/apply.js 或 HXL-Updater.ps1');
  }
  return {
    action: staged.action || 'update',
    mainPid: process.pid,
    fromVersion: String(staged.fromVersion || ''),
    targetVersion: String(staged.version || staged.backupMeta?.fromVersion || ''),
    target: staged.target,
    source: staged.source || '',
    files: staged.files && staged.files.length ? staged.files : staged.backupMeta?.files || [],
    protectedExisting: staged.protectedExisting || staged.backupMeta?.protectedExisting || [],
    relaunch: relaunchPath(),
    selfHeal: selfHealPath(staged),
    statusDir: path.join(updateStatusDir(staged.target), ''),
    backupDir: staged.backupDir || '',
    staging: staged.tempRoot || '',
    installer,
    applyJs,
    /*
     * 增量包独有的「删掉这些文件」清单（build-delta.js 写的 removed）。
     *
     * 从 2.10 起 delta.json 一直带着它，但覆盖脚本从来没读过 —— 于是每次增量升级
     * 都只增不减，被淘汰的音源脚本、旧 qrcode 依赖会一直留在用户目录里。
     * 现在原样交给 apply.js，由它按清单清理。
     */
    removed: Array.isArray(staged.removed) ? staged.removed : [],
  };
}

/**
 * 覆盖安装器的路径：优先用更新包里那份（跟着版本走、能持续升级），
 * 包里没有就退回程序目录里现有的那份。两份都不在时返回空串。
 */
function applyJsPath(staged) {
  const fromPackage = String(staged.applyJsSource || '');
  if (fromPackage && fs.existsSync(fromPackage)) return fromPackage;
  const fallback = staged.source ? path.join(staged.source, 'resources', 'updater', 'apply.js') : '';
  if (fallback && fs.existsSync(fallback)) return fallback;
  const local = path.join(path.dirname(process.execPath), 'resources', 'updater', 'apply.js');
  return fs.existsSync(local) ? local : '';
}

/**
 * PowerShell 版覆盖脚本（兜底用）。同样优先包里那份，其次程序目录里那份。
 * 回滚时 staged 里没有 installerSource，必须能退到程序目录那份，否则回滚永远失败。
 */
function installerPs1Path(staged) {
  const fromPackage = String(staged.installerSource || '');
  if (fromPackage && fs.existsSync(fromPackage)) return fromPackage;
  const local = path.join(path.dirname(process.execPath), 'resources', 'updater', 'HXL-Updater.ps1');
  return fs.existsSync(local) ? local : '';
}

/**
 * 监护人脚本的路径：优先用更新包里那份（跟着版本走），
 * 包里没有就退回程序目录里现有的那份。
 */
function selfHealPath(staged) {
  const fromPackage = staged.tempRoot ? path.join(staged.tempRoot, 'resources', 'updater', 'self-heal.ps1') : '';
  if (fromPackage && fs.existsSync(fromPackage)) return fromPackage;
  const local = path.join(path.dirname(process.execPath), 'resources', 'updater', 'self-heal.ps1');
  return fs.existsSync(local) ? local : '';
}

/** 状态目录：放在程序目录旁边，跨版本保留。 */
function updateStatusDir(target) {
  return path.join(target, 'data', 'tmp');
}

/**
 * 准备回滚：把上一次升级留下的备份整理成一次「反向覆盖」。
 * 备份目录名是 backup-<旧版本>，所以不能写死 'backup'，要按 marker 找。
 * @returns {Promise<null|object>} 没有备份时返回 null
 */
async function prepareRollback({ tempBase }) {
  void tempBase;
  const target = path.dirname(process.execPath);
  const statusDir = updateStatusDir(target);
  let found = '';
  try {
    const marker = JSON.parse(await fsp.readFile(path.join(statusDir, 'last-update.json'), 'utf8'));
    if (marker.backupRoot && fs.existsSync(String(marker.backupRoot))) found = String(marker.backupRoot);
  } catch {
    /* marker 不在就扫目录 */
  }
  if (!found) {
    try {
      const entries = await fsp.readdir(statusDir, { withFileTypes: true });
      const backup = entries
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('backup-'))
        .map((entry) => path.join(statusDir, entry.name))
        .filter((dir) => fs.existsSync(path.join(dir, 'meta.json')))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (backup) found = backup;
    } catch {
      /* ignore */
    }
  }
  if (!found) return null;

  let meta;
  try {
    meta = JSON.parse(await fsp.readFile(path.join(found, 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
  const files = (await listFiles(found)).filter((rel) => rel !== 'meta.json');
  return {
    action: 'rollback',
    target,
    source: found,
    version: String(meta.fromVersion || ''),
    fromVersion: String(meta.targetVersion || ''),
    files,
    protectedExisting: [],
    locks: files.filter((rel) => !rel.includes('/')),
    backupMeta: meta,
    tempRoot: '',
    backupDir: path.join(statusDir, 'rollback-staging'),
  };
}

/** 清理上一次留下的临时目录（尽力而为，备份目录不动；用 original-fs 绕开 Electron ASAR 虚拟层）。 */
async function cleanTemp(tempBase) {
  let rawFsp = fsp;
  try {
    const origFs = require('original-fs');
    if (origFs && origFs.promises) rawFsp = origFs.promises;
  } catch {
    /* ignore */
  }
  try {
    const entries = await rawFsp.readdir(tempBase, { withFileTypes: true });
    await Promise.all(
      entries
        .filter(
          (entry) =>
            entry.isDirectory() && entry.name.startsWith('vela-update-') && !entry.name.includes('staging')
        )
        .map((entry) =>
          rawFsp.rm(path.join(tempBase, entry.name), { recursive: true, force: true, maxRetries: 2, retryDelay: 120 }).catch(() => {})
        )
    );
  } catch {
    /* 没有临时目录就算了 */
  }
}

/* ---------------------------------------------------------------- */
/* 增量更新（HDiffPatch 逐文件差分）                                    */
/* ---------------------------------------------------------------- */

/**
 * hpatchz.exe 的真实路径。
 * 打包后它在 resources/app.asar.unpacked/electron/vendor/ 下（asarUnpack 解出来的）；
 * 开发态在 electron/vendor/。asar 虚拟路径能 existsSync 成 true，但拿去 spawn 会被系统
 * 当成「文件不存在」，所以优先取 unpacked 的真实路径。
 */
function hpatchzPath() {
  const dir = __dirname || '';
  const candidates = [];
  if (dir.includes('app.asar')) {
    candidates.push(path.join(dir.replace('app.asar', 'app.asar.unpacked'), 'vendor', 'hpatchz.exe'));
  }
  candidates.push(path.join(dir, 'vendor', 'hpatchz.exe'));
  const root = path.dirname(process.execPath);
  candidates.push(path.join(root, 'resources', 'app.asar.unpacked', 'electron', 'vendor', 'hpatchz.exe'));
  for (const file of candidates) {
    if (file && fs.existsSync(file)) return file;
  }
  return '';
}

function normalizeRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.?\//, '');
}

/** 从清单里挑一条「当前版本 -> 目标版本」的增量（版本号忽略前缀 v）。 */
function pickDelta(manifest, fromVersion, toVersion) {
  const from = String(fromVersion || '').trim().replace(/^v/i, '');
  const to = String(toVersion || '').trim().replace(/^v/i, '');
  const list = Array.isArray(manifest && manifest.deltas) ? manifest.deltas : [];
  return (
    list.find(
      (d) =>
        String(d.from || '').replace(/^v/i, '') === from &&
        (!to || String(d.to || '').replace(/^v/i, '') === to)
    ) || null
  );
}

/**
 * 解压增量包 + 逐文件重建出新版本文件，产出一个和 stage() 同构的 staged 对象，
 * 之后原样交给 apply()（备份 + 覆盖 + 重启那条已验证的链路）。
 *
 * 安全约定（任何一条不满足都抛错，让上层退回整包）：
 *   · 每个补丁先核对本地基文件的 size/sha256 与清单一致——对不上说明用户的版本不是
 *     做差分时假设的那一版（或文件被改过），硬套只会产出错误内容；
 *   · 重建结果再核对目标 size/sha256；
 *   · 路径必须是相对、不含 ..、不落在 data/downloads 等受保护目录。
 *
 * @param {object} options
 * @param {string} [options.deltaPath] 已下载的增量 zip（不给则用 options.extractedRoot 里现成的）
 * @param {string} [options.extractedRoot] 事先解压好的临时根（测试用）
 * @param {string} options.tempBase     临时目录根
 * @param {string} options.version      目标版本（清单声明）
 * @param {string} [options.currentVersion] 当前版本（校验增量起点）
 * @param {string} [options.target]     覆盖目标目录（默认 process.execPath 所在目录，测试时可指定）
 */
async function stageDelta({ deltaPath, tempBase, version, currentVersion = '', target, extractedRoot }) {
  const destTarget = target || path.dirname(process.execPath);
  const want = String(version || '').trim().replace(/^v/i, '');
  const from = String(currentVersion || '').trim().replace(/^v/i, '');

  await fsp.mkdir(tempBase, { recursive: true });
  const tempRoot = extractedRoot || (await fsp.mkdtemp(path.join(tempBase, 'vela-delta-')));
  const bundle = path.join(tempRoot, 'delta');
  if (!extractedRoot) await extractZip(deltaPath, bundle, '增量包');

  let delta;
  try {
    delta = JSON.parse((await fsp.readFile(path.join(bundle, 'delta.json'), 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('增量包缺少 delta.json 或格式损坏');
  }
  if (!delta || Number(delta.format) !== 1) throw new Error('增量包格式版本不认识');
  if (String(delta.from || '').replace(/^v/i, '') !== from) {
    throw new Error(`增量包的起点是 v${delta.from}，和当前 v${from} 不符`);
  }
  if (want && String(delta.to || '').replace(/^v/i, '') !== want) {
    throw new Error(`增量包的终点是 v${delta.to}，和清单 v${want} 不符`);
  }

  const entries = Array.isArray(delta.files) ? delta.files : [];
  if (!entries.length) throw new Error('增量包里没有要重建的文件');

  const hpatchz = hpatchzPath();
  if (!hpatchz) throw new Error('找不到 hpatchz.exe，无法应用增量');

  const source = path.join(tempRoot, 'source');
  await fsp.mkdir(source, { recursive: true });
  const files = [];

  for (const entry of entries) {
    const rel = normalizeRel(entry.path);
    if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
      throw new Error(`增量包里的路径非法：${entry.path}`);
    }
    if (isProtected(rel)) throw new Error(`增量包试图写入受保护目录：${rel}`);
    /*
     * 更新清单 latest.json 永不从增量包重建：
     *   · 打包基线里它是精简版（build/latest.json 生成），用户机器上的是更新流程
     *     从更新源拉来的完整版（带 sig/deltas/sha256），两者天然不同，patch 前
     *     校验 baseSize 必然抛「基准文件大小不符」，导致整个增量退回整包；
     *   · 它本来就该由更新流程自己从远端维护，不靠增量补丁同步。
     * 这里对旧包（2.12.4 及之前，增量里仍带 latest.json）做容错跳过，让 app.asar
     * 等真正的补丁照常应用；新包已在 build-delta.js 侧彻底不产出这个条目。
     */
    if (rel === 'latest.json') continue;
    const destination = path.join(source, rel);
    await fsp.mkdir(path.dirname(destination), { recursive: true });

    if (entry.mode === 'full') {
      const srcFile = path.join(bundle, normalizeRel(entry.src));
      if (!fs.existsSync(srcFile)) throw new Error(`增量包缺少文件：${entry.src}`);
      await fsp.copyFile(srcFile, destination);
    } else if (entry.mode === 'patch') {
      const baseFile = path.join(destTarget, rel);
      if (!fs.existsSync(baseFile)) throw new Error(`本地缺少基准文件，无法打补丁：${rel}`);
      const baseSize = (await fsp.stat(baseFile)).size;
      if (Number(entry.baseSize) && baseSize !== Number(entry.baseSize)) {
        throw new Error(
          `基准文件大小不符：${rel}（本地 ${baseSize} 字节，期望 ${entry.baseSize} 字节）`
        );
      }
      if (entry.baseSha256) {
        const actualBase = await sha256File(baseFile);
        if (actualBase !== String(entry.baseSha256).toLowerCase()) {
          /*
           * 两边都留一段前缀：用户把这个日志发回来，一眼就能看出是「本地被改过」
           * 还是「增量包基准写错了」。差一个字节就得退回整包，这是设计如此，
           * 但要让人知道是哪一步拦下的。
           */
          throw new Error(
            `基准文件校验不符：${rel}（本地 ${actualBase.slice(0, 12)}…，期望 ${String(entry.baseSha256).slice(0, 12)}…）`
          );
        }
      }
      const patchFile = path.join(bundle, normalizeRel(entry.patch));
      if (!fs.existsSync(patchFile)) throw new Error(`增量包缺少补丁：${entry.patch}`);
      const outTmp = `${destination}.rebuilt`;
      /*
       * hpatchz 的输出文件必须不存在，否则直接报 exit 12（outNewPath already exists）。
       * 上一次增量如果中途失败（超时被 SIGTERM、磁盘满、进程被杀），hpatchz 会留下一个
       * 半截的 .rebuilt，而它自己不会清理 —— 那样之后每次重试都会撞 exit 12，
       * 永久失败，用户只能手动去 resources 里删掉才能再更新。
       * 打补丁前先清掉残留（把 rm 放在校验 baseFile 之后，避免动到不该动的路径）。
       */
      await fsp.rm(outTmp, { force: true }).catch(() => {});
      // 不要给这里加 -f：hpatchz 的 -f 是 fopen(...,"wb+") 直接打开输出，
      // 会先把已存在的文件截断再打补丁。失败时原内容就永久没了。
      await execFileAsync(hpatchz, [baseFile, patchFile, outTmp], {
        windowsHide: true,
        timeout: 5 * 60 * 1000,
      });
      try {
        await fsp.rename(outTmp, destination);
      } catch {
        await fsp.rm(destination, { force: true }).catch(() => {});
        await fsp.rename(outTmp, destination);
      }
    } else {
      throw new Error(`未知的增量模式：${entry.mode}`);
    }

    const stat = await fsp.stat(destination);
    if (Number(entry.size) && stat.size !== Number(entry.size)) {
      throw new Error(`重建文件大小不符：${rel}`);
    }
    if (entry.sha256) {
      const actual = await sha256File(destination);
      if (actual !== String(entry.sha256).toLowerCase()) throw new Error(`重建文件校验不符：${rel}`);
    }
    files.push(rel);
  }

  const hasAsar = files.includes('resources/app.asar');
  const hasAppDir = files.includes('resources/app/electron/main.js');
  if (!hasAsar && !hasAppDir) {
    throw new Error('增量包里既没有 resources/app.asar 也没有 resources/app/electron/main.js，覆盖后启动器会打不开');
  }

  const protectedExisting = new Set();
  try {
    const existing = await listFiles(destTarget);
    for (const rel of existing) if (isProtected(rel)) protectedExisting.add(rel);
  } catch {
    /* 读不到就只做覆盖 */
  }

  const applyJsSource = path.join(source, 'resources', 'updater', 'apply.js');
  const installerSource = path.join(source, 'resources', 'updater', 'HXL-Updater.ps1');
  const selfHealSource = path.join(source, 'resources', 'updater', 'self-heal.ps1');

  return {
    action: 'update',
    tempRoot,
    source,
    target: destTarget,
    version: want || String(delta.to || ''),
    packageVersion: '',
    fromVersion: from,
    hasAsar,
    hasAppDir,
    files,
    removed: Array.isArray(delta.removed) ? delta.removed : [],
    protectedExisting: [...protectedExisting],
    locks: files.filter((rel) => !rel.includes('/')),
    installerSource,
    selfHealSource,
    applyJsSource,
    delta: true,
    deltaFrom: from,
    deltaTo: String(delta.to || ''),
  };
}

module.exports = {
  EXE_NAME,
  parseVersion,
  compareVersions,
  isHttpLocation,
  readManifest,
  resolveManifest,
  checkForUpdate,
  downloadToFile,
  sha256File,
  extractZip,
  readZipFileEntryCount,
  findPackageRoot,
  inspectPackageRoot,
  listFiles,
  isProtected,
  stage,
  stageDelta,
  apply,
  buildApplyMeta,
  pickDelta,
  hpatchzPath,
  normalizeRel,
  describeApplyProblem,
  updateStatusDir,
  prepareRollback,
  cleanTemp,
  rankSources,
  accelerateCandidates,
};
