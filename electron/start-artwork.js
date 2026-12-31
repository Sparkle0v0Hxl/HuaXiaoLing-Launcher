'use strict';

/**
 * 启动页动态背景的取用策略。
 *
 * 实测各家官方渠道能拿到的内容：
 *   - 原神（hk4e_cn / hk4e_global）：4 张静态宣传图，**没有视频**；
 *   - 星铁（hkrpg）：1 张图 + 1 个 webm 视频；
 *   - 绝区零（nap）：1 张图 + 1 个 webm 视频；
 *   - 终末地：官网首屏 mp4；
 *   - 异环：本机官方启动器的 bg.mp4。
 *
 * 所以「全都能动」的可行做法是：
 *   1. 有官方视频的直接用（星铁 / 绝区零 / 终末地 / 异环）；
 *   2. 原神没有官方视频，用官方的静态宣传图 + 极缓的镜头位移（Ken Burns）
 *     模拟动态，这样看起来也不呆板，而且不会像卡池图那样压着字。
 */

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const { httpFetch, nodeRequest } = require('./http-fetch');

const HOYO_BASIC_BASE = 'https://hyp-api.mihoyo.com/hyp/hyp-connect/api';
const HOYO_OS_BASE = 'https://sg-hyp-api.hoyoverse.com/hyp/hyp-connect/api';
const CN_LAUNCHER = 'jGHBHlcOq1';
const OS_LAUNCHER = 'VYTpXlbWo8';

/**
 * 取一次 JSON，双栈兜底。
 *
 * 这里原来是直接 fetch（Electron 主进程里等于 Chromium 的 net.fetch）。开了
 * Steam++ 之类的本地中间人代理时，这条链路对 hyp-api 会一直挂到 20 秒超时，
 * 于是崩坏3 的官方 webm 永远取不到，启动页背景按钮跟着消失（2026-11-02）。
 * Node 的 https 栈不读系统代理，反而经常能直连；两条栈各自有盲区，互为兜底。
 */
async function fetchJson(url, timeoutMs = 9000) {
  const headers = { 'user-agent': BROWSER_UA, accept: 'application/json' };
  try {
    const response = await nodeRequest(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return await response.json();
  } catch {
    /* 换 Chromium 栈 */
  }
  const response = await httpFetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** 游戏 key -> 官方 category。 */
const CATEGORY_BY_GAME = {
  genshin: ['hk4e_cn', 'hk4e_global'],
  starrail: ['hkrpg_cn', 'hkrpg_global'],
  zzz: ['nap_cn', 'nap_global'],
  /* 2.4.x 增量：崩坏3 也挂进官方素材接口。实测 getAllGameBasicInfo 的
     bh3_cn 条目带 2 组背景，每组都有官方 webm 动图（10MB / 17MB，均
     在 cacheStartVideo 的 80MB 上限内），启动页动态背景因此可以接通；
     此前 CATEGORY_BY_GAME 无 bh3，officialBackgrounds 返回空、bh3 一直
     回落到 pan + 钉住封面。 */
  bh3: ['bh3_cn', 'bh3_global'],
  /* 2026-12-02：星布谷地（hyg）。官方 getAllGameBasicInfo 里 hyg_cn 条目
     实测有 1 组背景（2560x1440 横版图），所以启动页可以走官方素材；
     加进来之前官方背景接口对它是空的，只能一直用内置 SVG 封面。
     注意：这条只管「背景图 / 官方视频素材」，与硬链接无关。 */
  hyg: ['hyg_cn', 'hyg_global'],
};

/**
 * 从素材 URL 里提炼日期，用作「哪张更新」的排序键。
 *
 * 官方 getAllGameBasicInfo 的 background / video 对象里**没有 time 字段**，
 * 按旧的 `item.video.time` 排序其实是拿空串互相比较，顺序等于接口返回顺序。
 * 真正可靠的时间信息只在 URL 路径里：
 *   https://launcher-webstatic.mihoyo.com/launcher-public/2026/09/24/xxx.webm
 *                                                   ^^^^ ^^ ^^
 * 返回 'YYYYMMDD'（便于字符串比较），提取不到返回 ''。
 */
function urlDateKey(url) {
  const m = /\/launcher-public\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(String(url || ''));
  if (m) return m[1] + m[2] + m[3];
  const m2 = /\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(String(url || ''));
  if (m2) return m2[1] + m2[2] + m2[3];
  return '';
}

const BASIC_INFO_CACHE_TTL = 2 * 60 * 1000;
const basicInfoCache = new Map();
const basicInfoInFlight = new Map();

async function fetchBasicInfoList(base, launcher) {
  const key = `${base}|${launcher}`;
  const cached = basicInfoCache.get(key);
  if (cached && Date.now() - cached.at < BASIC_INFO_CACHE_TTL) return cached.list;
  if (basicInfoInFlight.has(key)) return basicInfoInFlight.get(key);
  const req = fetchJson(`${base}/getAllGameBasicInfo?launcher_id=${launcher}&language=zh-cn`)
    .then((json) => {
      const list = json.data?.game_info_list || [];
      if (list.length) basicInfoCache.set(key, { at: Date.now(), list });
      return list;
    })
    .finally(() => {
      basicInfoInFlight.delete(key);
    });
  basicInfoInFlight.set(key, req);
  return req;
}

/**
 * 取某款游戏官方的背景素材。
 * 返回 { videos: [{id,url,time}], images: [{id,url,time}] }，**最新的排在最前**。
 */
async function officialBackgrounds(gameKey) {
  const categories = CATEGORY_BY_GAME[gameKey];
  if (!categories) return { videos: [], images: [] };

  for (const [base, launcher] of [
    [HOYO_BASIC_BASE, CN_LAUNCHER],
    [HOYO_OS_BASE, OS_LAUNCHER],
  ]) {
    try {
      const list = await fetchBasicInfoList(base, launcher);
      for (const category of categories) {
        const game = list.find((item) => item.game?.biz === category);
        if (!game) continue;
        const backgrounds = game.backgrounds || [];
        const videos = [];
        const images = [];
        for (const item of backgrounds) {
          // time 优先用接口给的，没有就从 URL 日期段补（官方现在不给 time）
          if (item.video?.url) {
            videos.push({
              id: item.id,
              url: item.video.url,
              time: String(item.video.time || '') || urlDateKey(item.video.url),
            });
          }
          if (item.background?.url) {
            images.push({
              id: item.id,
              url: item.background.url,
              time: String(item.background.time || '') || urlDateKey(item.background.url),
            });
          }
        }
        if (videos.length || images.length) {
          videos.sort((a, b) => String(b.time).localeCompare(String(a.time)));
          images.sort((a, b) => String(b.time).localeCompare(String(a.time)));
          return { videos, images };
        }
      }
    } catch (error) {
      // 静默失败会让「没有动态背景」变成无解问题，留一行日志方便排查
      console.warn(`[启动页素材] ${gameKey} 读取失败（${base}）：`, error.message);
    }
  }
  return { videos: [], images: [] };
}

module.exports = { officialBackgrounds, CATEGORY_BY_GAME, urlDateKey };
