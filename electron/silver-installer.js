'use strict';

/**
 * 白银之城 · 渠道安装包解析
 *
 * 为什么单独一个模块：官服 / B服 / 国际服 三个渠道各自只有一个「官方安装器 exe」，
 * 没有公开的整包清单（那是 launcher 内部私有接口，且全程 Lys 加密 —— 见
 * docs/逆向-白银之城Lys加密-20261213.md）。所以这三条渠道的「下载」只能是
 * 「下官方安装包 → 交给官方安装器装」，这也是官网自己在做的事，不是我们发明的入口。
 *
 * 三条渠道的地址来源（都实测过，2026-12-13）：
 *
 *   official  官网 www.silverpalace.cn 的下载按钮指向
 *             hestore.happyelements.cn/api/he/download?appId=sdk_launchcn_prod…
 *             实测 Range 请求 206 + MZ 头（真 PE）。
 *   bilibili  B站详情页 www.biligame.com/detail/?id=118197 的数据接口
 *             line1-h5-pc-api.biligame.com/game/detail/gameinfo?game_base_id=118197
 *             里的 data.pc_download_link（另有 pc_download_link2 镜像）。
 *             **活取不硬编码** —— B站每次重新打包文件名都会变（当前是
 *             byzcPCb_bilibili_20261202_…exe），写死就会 404。
 *   global    国际服 silverpalace.elementagames.com 的 Nuxt 文案常量里写着
 *             hestore.elementagames.com/api/he/download?appId=sdk_launchen_prod
 *             &platform=global_prod，实测 206 + MZ 头。
 */

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** B站的游戏 ID（详情页 ?id=118197 那个数字）。 */
const BILIBILI_GAME_BASE_ID = '118197';

/** B站详情页数据接口。返回 JSON，data.pc_download_link 是 PC 安装包直链。 */
const BILIBILI_INFO_API =
  `https://line1-h5-pc-api.biligame.com/game/detail/gameinfo?game_base_id=${BILIBILI_GAME_BASE_ID}`;

/**
 * 三渠道的静态信息。url 为 null 的是「要活取」的渠道（B服）。
 * site 一律给官网/商店页，作为「安装包下不动时」的兜底出口。
 */
const CHANNELS = {
  official: {
    label: '官服',
    site: 'https://www.silverpalace.cn/',
    url: 'https://hestore.happyelements.cn/api/he/download?appId=sdk_launchcn_prod&source=KHNpZ21vYnx8KQ&platform=cn_prod',
    fileName: 'SilverPalace_Launcher_CN_Setup.exe',
    note: '官方启动器（境内官服）',
  },
  bilibili: {
    label: 'B服',
    site: 'https://www.biligame.com/detail/?id=118197',
    url: null,
    fileName: '',
    note: 'B站游戏中心下载的官方启动器（B服）',
  },
  global: {
    label: '国际服',
    site: 'https://silverpalace.elementagames.com/en-us/home',
    url: 'https://hestore.elementagames.com/api/he/download?appId=sdk_launchen_prod&source=KHNpZ21vYnx8KQ&platform=global_prod',
    fileName: 'SilverPalace_Launcher_Global_Setup.exe',
    note: '官方启动器（国际服）',
  },
};

/** B站解析结果缓存：文件名变化不频繁，但没必要每次点按钮都打一次接口。 */
const biliCache = { at: 0, value: null };
const BILI_TTL = 10 * 60 * 1000;

/** 从 URL 里取一个能当文件名的名字（去掉查询串、解码 %2B 之类）。 */
function fileNameFromUrl(url, fallback) {
  try {
    const pathname = new URL(url).pathname;
    const base = decodeURIComponent(pathname.split('/').filter(Boolean).pop() || '');
    if (base && /\.(exe|zip|msi)$/i.test(base)) return base;
  } catch {
    /* 落到 fallback */
  }
  return fallback;
}

/**
 * 活取 B站 PC 安装包地址。
 *
 * 返回 { url, mirror, fileName, title }；拿不到就抛错（调用处会退回官网入口）。
 * 注意接口返回的链接是 `https://pkg.biligame.com/...`，镜像字段是
 * `https://pkgdl.biligame.net/...` —— 两个都留着，下载时可以互为备份。
 */
async function resolveBilibili(force = false) {
  if (!force && biliCache.value && Date.now() - biliCache.at < BILI_TTL) return biliCache.value;
  const response = await fetch(BILIBILI_INFO_API, {
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json',
      referer: 'https://www.biligame.com/',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`B站接口 HTTP ${response.status}`);
  const json = await response.json();
  if (!json || Number(json.code) !== 0 || !json.data) {
    throw new Error(`B站接口返回 code=${json && json.code}`);
  }
  const data = json.data;
  const url = String(data.pc_download_link || '').trim();
  if (!url) throw new Error('B站接口没有给 PC 下载地址');
  const value = {
    url,
    mirror: String(data.pc_download_link2 || '').trim(),
    fileName: fileNameFromUrl(url, 'SilverPalace_Launcher_Bilibili_Setup.exe'),
    title: String(data.title || data.game_name_v2 || '白银之城').trim(),
  };
  biliCache.at = Date.now();
  biliCache.value = value;
  return value;
}

/**
 * 解析某渠道的安装包信息。
 *
 * 永不抛错：解析失败时返回 ok:false + site，界面据此只给「打开官网」，
 * 而不是给一个点了必然失败的下载按钮。
 *
 * @param {string} channel official | bilibili | global
 * @param {boolean} force 忽略缓存（用户手动「重新获取」时用）
 * @returns {Promise<{ok:boolean, channel:string, label:string, site:string,
 *   url:string, mirror:string, fileName:string, note:string, error:string}>}
 */
async function resolve(channel, force = false) {
  const key = String(channel || '').trim() || 'official';
  const base = CHANNELS[key];
  if (!base) {
    return {
      ok: false,
      channel: key,
      label: key,
      site: '',
      url: '',
      mirror: '',
      fileName: '',
      note: '',
      error: '没有这个渠道的安装包信息',
    };
  }
  if (key === 'bilibili') {
    try {
      const info = await resolveBilibili(force);
      return {
        ok: true,
        channel: key,
        label: base.label,
        site: base.site,
        url: info.url,
        mirror: info.mirror,
        fileName: info.fileName,
        note: base.note,
        error: '',
      };
    } catch (error) {
      return {
        ok: false,
        channel: key,
        label: base.label,
        site: base.site,
        url: '',
        mirror: '',
        fileName: '',
        note: base.note,
        error: (error && error.message) || 'B站接口解析失败',
      };
    }
  }
  return {
    ok: true,
    channel: key,
    label: base.label,
    site: base.site,
    url: base.url,
    mirror: '',
    fileName: base.fileName,
    note: base.note,
    error: '',
  };
}

/**
 * 探一次链接是不是真的能下（返回 PE 才算数）。
 *
 * 用途：B服 / 国际服的链接可能因为官方换包而失效，下载前先探一下，
 * 免得用户点了下载、进度条走到 0% 才收到一句 404。
 *
 * @param {string} url
 * @returns {Promise<{ok:boolean, status:number, size:number, isPe:boolean, error:string}>}
 */
async function probe(url) {
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': BROWSER_UA, accept: '*/*', range: 'bytes=0-63' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok && response.status !== 206) {
      return { ok: false, status: response.status, size: 0, isPe: false, error: `HTTP ${response.status}` };
    }
    const head = Buffer.from(await response.arrayBuffer()).subarray(0, 2);
    /* content-range: bytes 0-63/1234567 —— 取斜杠后面的总长度 */
    const total = Number((String(response.headers.get('content-range') || '') || '').split('/')[1] || 0);
    const isPe = head.length === 2 && head[0] === 0x4d && head[1] === 0x5a;
    return { ok: isPe, status: response.status, size: total, isPe, error: isPe ? '' : '返回的不是可执行文件' };
  } catch (error) {
    return { ok: false, status: 0, size: 0, isPe: false, error: (error && error.message) || '探测失败' };
  }
}

module.exports = {
  CHANNELS,
  BILIBILI_GAME_BASE_ID,
  BILIBILI_INFO_API,
  resolve,
  resolveBilibili,
  probe,
  fileNameFromUrl,
};