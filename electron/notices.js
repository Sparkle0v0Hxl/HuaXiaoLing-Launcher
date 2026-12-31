'use strict';

/**
 * 官方公告抓取
 *
 * 各游戏官方公告列表的抓取与归一（原神系 / 终末地 / 异环 / 方舟 / 崩坏3 / 鸣潮 / 蓝色星原）
 *
 * 从 main.js 拆出（P3）。**实现逐字照搬，未改逻辑** ——
 * 这个项目有过「凭记忆重写导致语义悄悄变化」的教训（targetExists 只认文件
 * 被写成文件/目录都算，40 处调用受影响），所以搬运一律用源码切片。
 */

const crypto = require('node:crypto');
const gameRegistry = require('./game-registry');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BASIC_GAME_IDS = {
  genshin: '1Z8W5NHUQb',
  starrail: '64kMb5iAWu',
  zzz: 'x6znKlJ0xK',
  /*
   * 星布谷地（2026-12-02 接入）：从
   * getAllGameBasicInfo(launcher_id=jGHBHlcOq1) 的 biz=hyg_cn 条目实测拿到。
   * 进这张表就等于接上了「官方版本图 / 动态背景」那条链（fetchVersionArtwork），
   * 和原神/星铁/绝区零同一套取图规则，不需要额外特判。
   */
  hyg: 'ERYDdvf0w8',
};

// 2.4.0 合并：明日方舟接入官网公告（ak.hypergryph.com）
// 2.4.x 增量：崩坏3 接入 HoYoPlay 官方启动器内容接口（hyp-api.mihoyo.com），
// getGameContent 的 posts 就是启动器里的公告，banners 是轮播大图。
// 2.10.x 增量：鸣潮（库洛），公告来自 kurobbs + 国际服 ArticleMenu。
// 缺表时下面用 store.data.games 的 builtinKey 动态兜底，但显式列上更稳：
// 游戏记录还没建（新用户首次启动）时也要能拿到公告。
const NOTICE_GAME_KEYS = gameRegistry.gamesWith('notice');

const NOTICE_CACHE_TTL = 5 * 60 * 1000;

const noticeCache = new Map();

function formatLocalDate(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function htmlText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => {
      try {
        return String.fromCodePoint(parseInt(code, 16));
      } catch {
        return match;
      }
    })
    .replace(/&#(\d+);/g, (match, code) => {
      try {
        return String.fromCodePoint(Number(code));
      } catch {
        return match;
      }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchHoyoNotices(gameKey) {
  const gameId = BASIC_GAME_IDS[gameKey];
  if (!gameId) return [];
  const endpoints = [
    ['https://hyp-api.mihoyo.com/hyp/hyp-connect/api', 'jGHBHlcOq1'],
    ['https://sg-hyp-api.hoyoverse.com/hyp/hyp-connect/api', 'VYTpXlbWo8'],
  ];
  for (const [base, launcherId] of endpoints) {
    try {
      const response = await fetch(
        `${base}/getGameContent?launcher_id=${launcherId}&language=zh-cn&game_id=${gameId}`,
        {
          headers: { 'user-agent': BROWSER_UA, accept: 'application/json' },
          signal: AbortSignal.timeout(15000),
        }
      );
      if (!response.ok) continue;
      const json = await response.json();
      const posts = json.data?.content?.posts;
      if (!Array.isArray(posts)) continue;
      return posts
        .filter((post) => post?.title && post?.link)
        .slice(0, 8)
        .map((post) => ({
          title: String(post.title),
          link: String(post.link),
          date: String(post.date || ''),
          type: String(post.type || ''),
        }));
    } catch {
      /* try the other launcher channel */
    }
  }
  return [];
}

async function fetchEndfieldNotices() {
  const response = await fetch('https://endfield.hypergryph.com/', {
    headers: { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return [];
  const html = await response.text();
  const items = [];
  const seen = new Set();
  for (const anchor of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = anchor[1];
    const href = (attrs.match(/\bhref="([^"]+)"/i) || [])[1];
    const label = (attrs.match(/\baria-label="([^"]+)"/i) || [])[1];
    if (!href || !label || !/^\/news\/\d+$/.test(href)) continue;
    const link = new URL(href, 'https://endfield.hypergryph.com/').href;
    if (seen.has(link)) continue;
    seen.add(link);
    items.push({ title: htmlText(label), link, date: '', type: '公告' });
    if (items.length >= 8) break;
  }
  return items;
}

async function fetchNevernessNotices() {
  const pages = [
    'https://yh.wanmei.com/news/gamebroad/index.html',
    'https://yh.wanmei.com/news/gamebroad/index1.html',
  ];
  const items = [];
  const seen = new Set();
  for (const page of pages) {
    try {
      const response = await fetch(page, {
        headers: { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml' },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) continue;
      const html = await response.text();
      for (const anchor of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
        const href = (anchor[1].match(/\bhref="([^"]+)"/i) || [])[1];
        if (!href || !/^\/news\/gamebroad\/\d+\/\d+\.html$/.test(href)) continue;
        const inner = anchor[2];
        const title = (inner.match(/<h2[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i) || [])[1];
        if (!title) continue;
        const date = (inner.match(/<p[^>]*class="[^"]*date[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1];
        const type = (inner.match(/<p[^>]*class="[^"]*type[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1];
        const link = new URL(href, 'https://yh.wanmei.com').href;
        if (seen.has(link)) continue;
        seen.add(link);
        items.push({
          title: htmlText(title),
          link,
          date: htmlText(date || ''),
          type: htmlText(type || '公告'),
        });
        if (items.length >= 8) break;
      }
    } catch {
      /* try the next page */
    }
    if (items.length >= 8) break;
  }
  return items;
}

// 2.4.0 合并自对方分支：明日方舟官网公告（ak.hypergryph.com/news）
async function fetchArknightsNotices() {
  /* 官网是 Next.js App Router，新闻列表藏在 self.__next_f.push 的 Flight 数据里，
     结构为 initialData.LATEST.list[{cid,tab,title,displayTime,...}]，tab 0=公告 1=活动 2=资讯 */
  const response = await fetch('https://ak.hypergryph.com/news', {
    headers: { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return [];
  const html = await response.text();
  const flight = [...html.matchAll(/self\.__next_f\.push\(([\s\S]*?)\)<\/script>/g)]
    .map((chunk) => chunk[1])
    .join('\n');
  if (!flight) return [];
  /* Flight 载荷里 JSON 被多包了一层转义，先还原再定位数组 */
  const plain = flight.split('\\"').join('"').split('\\\\').join('\\');
  const anchor = plain.indexOf('"initialData":');
  if (anchor < 0) return [];
  const listKey = plain.indexOf('"list":[', anchor);
  if (listKey < 0) return [];
  const start = plain.indexOf('[', listKey);
  let depth = 0;
  let end = -1;
  for (let index = start; index < plain.length; index += 1) {
    const char = plain[index];
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (start < 0 || end < 0) return [];
  let entries = [];
  try {
    entries = JSON.parse(plain.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const labels = { 0: '公告', 1: '活动', 2: '资讯' };
  const items = [];
  const seen = new Set();
  for (const entry of entries) {
    const cid = String(entry?.cid || '').trim();
    const title = htmlText(entry?.title || '');
    if (!cid || !title || seen.has(cid)) continue;
    seen.add(cid);
    const seconds = Number(entry?.displayTime) || 0;
    const date = seconds ? new Date(seconds * 1000) : null;
    const dateText =
      date && !Number.isNaN(date.getTime())
        ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        : '';
    items.push({
      title,
      link: `https://ak.hypergryph.com/news/${cid}`,
      date: dateText,
      type: labels[Number(entry?.tab)] || '公告',
    });
    if (items.length >= 8) break;
  }
  return items;
}

/*
 * 2.4.x 增量：崩坏3 走 HoYoPlay 官方启动器内容接口（米哈游官方、bh3 官服）。
 *   GET getGameContent?launcher_id=jGHBHlcOq1&game_id=osvnlOc0S8&language=zh-cn
 * 实测返回：
 *   - data.content.banners[]：4 项，image.url 是官方启动器轮播大图
 *     （launcher-webstatic.mihoyo.com），image.link 是米游社文章；
 *   - data.content.posts[]：5 项 {title, link, date("10/20"), type}，即公告；
 *   - 没有 background_video 字段；动态背景视频由 getAllGameBasicInfo
 *     （officialBackgrounds，见 start-artwork.js）的 bh3_cn 条目提供。
 */
const BH3_GAME_CONTENT_URL =
  'https://hyp-api.mihoyo.com/hyp/hyp-connect/api/getGameContent?launcher_id=jGHBHlcOq1&game_id=osvnlOc0S8&language=zh-cn';

/* 拉取崩坏3启动器内容；带 UA 与超时，任何失败静默返回 null（启动页不受影响） */
async function fetchBh3Content() {
  try {
    const response = await fetch(BH3_GAME_CONTENT_URL, {
      headers: { 'user-agent': BROWSER_UA, accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const json = await response.json();
    return json.data?.content || null;
  } catch {
    return null;
  }
}

async function fetchBh3Notices() {
  const content = await fetchBh3Content();
  const posts = content?.posts;
  if (!Array.isArray(posts)) return [];
  const now = new Date();
  const fullDate = (text) => {
    const match = String(text || '').match(/^(\d{1,2})\/(\d{1,2})$/);
    if (!match) return String(text || '');
    let year = now.getFullYear();
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (new Date(year, month - 1, day).getTime() - now.getTime() > 60 * 24 * 3600 * 1000) {
      year -= 1;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };
  const typeLabels = {
    POST_TYPE_ANNOUNCE: '公告',
    POST_TYPE_ACTIVITY: '活动',
    POST_TYPE_INFO: '资讯',
    POST_TYPE_POST: '资讯',
  };
  return posts
    .filter((post) => post?.title && post?.link)
    .slice(0, 8)
    .map((post) => ({
      title: String(post.title),
      link: String(post.link),
      date: fullDate(post.date),
      type: typeLabels[String(post.type || '')] || String(post.type || '公告'),
    }));
}

/*
 * 鸣潮公告（2026-11-12）：两条源，都实测可用（接口研究见工作区 _wuwa-art-report.md）。
 *   · 国服/B服：库街区 companyEvent/findEventList（表单 gameId=3=鸣潮，无需登录 token）
 *   · 国际服：官网静态 CDN ArticleMenu.json（zh 走 media-cdn 域、en 走 hw-media-cdn 域，域名严格绑定）
 * 字段映射到启动器统一模型 {title, link, date, type}。
 */
async function fetchKuroNotices() {
  const items = [];
  // ① 国服：库街区活动公告列表
  try {
    const devCode = crypto.randomBytes(16).toString('hex');
    const body = new URLSearchParams({ gameId: '3', page: '1', pageSize: '30' }).toString();
    const response = await fetch('https://api.kurobbs.com/forum/companyEvent/findEventList', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
        source: 'h5',
        version: '1.0.0',
        devCode,
        distinct_id: devCode,
        'User-Agent': BROWSER_UA,
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) {
      const json = await response.json();
      const list = json?.data?.list || [];
      const typeNames = { 1: '活动', 2: '资讯', 3: '公告' };
      for (const entry of list) {
        if (!entry?.postTitle || !entry?.postId) continue;
        items.push({
          title: String(entry.postTitle),
          link: `https://www.kurobbs.com/mc/post/${entry.postId}`,
          date: entry.publishTime ? formatLocalDate(entry.publishTime) : '',
          type: typeNames[entry.eventType] || '公告',
          image: entry.coverUrl ? String(entry.coverUrl) : '',
        });
      }
    }
  } catch (error) {
    console.warn('鸣潮国服公告（库街区）读取失败：', error.message);
  }
  // ② 国际服：官网 ArticleMenu（zh 源当补充；en 用户量少，暂只接 zh 的 CDN）
  if (items.length < 8) {
    try {
      const response = await fetch(
        'https://media-cdn-mingchao.kurogame.com/akiwebsite/website2.0/json/G152/zh/ArticleMenu.json',
        { headers: { 'User-Agent': BROWSER_UA, accept: 'application/json' }, signal: AbortSignal.timeout(15000) }
      );
      if (response.ok) {
        const json = await response.json();
        const flat = Array.isArray(json) ? json : (json?.list || json?.data || []);
        const typeNames = { 52: '公告', 51: '新闻', 53: '活动' };
        for (const entry of flat) {
          if (!entry?.articleTitle || !entry?.articleId) continue;
          items.push({
            title: String(entry.articleTitle),
            link: `https://wutheringwaves.kurogames.com/zh/main/news/detail/${entry.articleId}`,
            date: entry.startTime ? formatLocalDate(entry.startTime) : '',
            type: typeNames[entry.articleType] || '公告',
            /* 这条源本来就没封面图：2026-11-12 实网核对，199 条里 suggestCover 非空的 0 条，
             * 只有 articleContent/articleDesc/articleId/articleTitle/articleType/createTime/
             * sortingMark/startTime/suggestCover/top 这十个键。所以这里恒空是事实，不是漏字段；
             * 封面图由 pickKuroCover（MainMenu.json 的 pcTopPicture.coverImage）另外提供。 */
            image: '',
          });
        }
      }
    } catch (error) {
      console.warn('鸣潮国际服公告（官网 CDN）读取失败：', error.message);
    }
  }
  // 去重（两个源可能报同一件事）+ 取前 8
  const seen = new Set();
  const deduped = [];
  for (const item of items) {
    if (seen.has(item.title)) continue;
    seen.add(item.title);
    deduped.push(item);
    if (deduped.length >= 8) break;
  }
  return deduped;
}

/*
 * 蓝色星原公告（2026-11-26）：蛮啾自家的公告系统，官网 /home/news 就是它渲染的。
 *
 * 之前以为蓝原「没有公告」，是因为只在主站 azurpromilia.manjuu.com 的 index-*.js
 * 里翻了一圈 —— 那是宣传页，本来就没有公告位。真正的新闻页是独立的 /home 子站，
 * 接口写在它的 App-*.js 里：
 *   GET  /announce/web/announcement/pagelatestlist?gameId=35
 *   GET  /announce/web/announcement/getdetail?gameId=35&id=<id>
 *
 * 鉴权只有一层 MD5 签名，不需要登录：
 *   sign = md5(String(timestamp) + querystring)
 * 必须带 gameId=35（35 = 蓝原，官方前端 index-*.js 的 GAME_ID 常量），
 * 且 querystring 参与签名时字段顺序要和实际发送顺序一致 —— 所以这里固定用
 * 同一个字符串既拼 URL 又算签名，不要让它俩各写一遍。
 *
 * 返回体里 type 只有两种：notice（公告）/ activity（活动），映射成中文。
 * 详情页是 SPA，正文要再调 getdetail 拿 contentUrl；列表页只需要标题和跳转链接，
 * 所以这里不额外发详情请求，把 link 指向官网详情页即可。
 */
const AZUR_NOTICE_GAME_ID = '35';

const AZUR_API_BASE = 'https://api-grp.manjuu.com';

/** 蓝原公告接口的签名请求头。querystring 必须与实际发送的完全一致。 */
function azurSignHeaders(queryString) {
  const timestamp = Date.now();
  const sign = crypto
    .createHash('md5')
    .update(String(timestamp) + queryString)
    .digest('hex');
  return {
    'user-agent': BROWSER_UA,
    'Content-Type': 'application/json',
    'device-id': crypto.randomUUID(),
    'grp-trace-id': '',
    'sdk-version': '2.4.1',
    lang: 'zh-Hans',
    timestamp: String(timestamp),
    sign,
  };
}

async function fetchAzurNotices() {
  const query = new URLSearchParams({
    gameId: AZUR_NOTICE_GAME_ID,
    pageSize: '10',
  }).toString();
  const response = await fetch(`${AZUR_API_BASE}/announce/web/announcement/pagelatestlist?${query}`, {
    headers: azurSignHeaders(query),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (!json || json.code !== 0) {
    throw new Error(`公告接口返回 ${json && json.code}：${(json && json.msg) || '未知错误'}`);
  }
  const rows = Array.isArray(json.data?.rows) ? json.data.rows : [];
  const typeLabels = { notice: '公告', activity: '活动' };
  const items = [];
  for (const row of rows) {
    if (!row?.id || !row?.title) continue;
    items.push({
      title: String(row.title),
      link: `https://azurpromilia.manjuu.com/home/news/detail/${row.id}/`,
      // startTime 是毫秒时间戳；缺失时留空，前端会隐藏日期那一栏
      date: row.startTime ? formatLocalDate(row.startTime) : '',
      type: typeLabels[String(row.type || '')] || '公告',
      // 列表接口给的是 356x200 横图，和别的游戏一样当封面用
      image: row.pcCoverImageUrl ? String(row.pcCoverImageUrl) : '',
    });
    if (items.length >= 8) break;
  }
  return items;
}

/*
 * 白银之城（Silver Palace，乐元素 / Happy Elements）—— 2026-12-13 接入。
 *
 * 官网是 Nuxt 3，但页面只是壳（8.6 KB，正文异步拉）。真正的数据接口在
 * 站点同源的 PHP 后端上，且**完全公开、不需要签名**：
 *
 *   GET https://www.silverpalace.cn/server/index.php/home/news_list
 *       ?lang=zh-cn&page=1&size=N[&type=news|events|announcements]
 *   GET .../home/news_detail?id=<id>
 *
 * 返回 { code:0, desc:"ok", data:{ list:[{id,title,cover,desc,banner_img,
 *          category,show_time,tag,publish_date}], total_page, current_page } }
 * category 三种：news（资讯）/ events（活动）/ announcements（公告）。
 * 详情页 URL 是 /zh-cn/newsDetail?id=<id>（实测 200，路径式 /newsDetail/31 是 404）。
 *
 * 注意：其它语言（en-us / zh-tw / ja-jp）目前 list 都是空数组 —— 国服才有内容，
 * 所以这里固定 lang=zh-cn，别按系统语言去猜。
 */
const SILVER_API_BASE = 'https://www.silverpalace.cn/server/index.php';
const SILVER_NOTICE_PAGE = 'https://www.silverpalace.cn/zh-cn/newsDetail?id=';

/*
 * 白银之城公告有两个发布源（2026-12-13 实测）：
 *   · 国服 / B服 —— www.silverpalace.cn（B站渠道是「官B同服」，公告同一份）
 *   · 国际服     —— silverpalace.elementagames.com，四语齐全
 *
 * 两个站是同一套 PHP 接口（/server/index.php/home/news_list），只是域名和 lang 不同，
 * 所以这里只按渠道换 base + lang，取数逻辑完全共用。
 *
 * 实测（2026-12-13）：
 *   elementagames.com 的 en-us / zh-tw / ja-jp / zh-cn 四种语言列表**都有内容**；
 *   leyuansu.com 那个镜像除 zh-cn 外全是空数组，所以镜像不用于国际服。
 */
const SILVER_SOURCES = {
  official: { base: 'https://www.silverpalace.cn', lang: 'zh-cn' },
  bilibili: { base: 'https://www.silverpalace.cn', lang: 'zh-cn' },
  global: { base: 'https://silverpalace.elementagames.com', lang: 'en-us' },
};

/** 系统语言 → 国际服公告语言。国际服只发布了这四种。 */
function silverGlobalLang(locale) {
  const raw = String(locale || '').toLowerCase();
  if (raw.startsWith('zh-tw') || raw.startsWith('zh-hk') || raw.startsWith('zh-hant')) return 'zh-tw';
  if (raw.startsWith('zh')) return 'zh-cn';
  if (raw.startsWith('ja')) return 'ja-jp';
  return 'en-us';
}

/**
 * 抓白银之城官方公告。
 *
 * @param {string} [channel] 渠道键（official / bilibili / global）；缺省按官服
 * @param {string} [locale]  系统语言，仅国际服用它挑语言
 */
async function fetchSilverNotices(channel, locale) {
  const key = String(channel || 'official');
  const source = SILVER_SOURCES[key] || SILVER_SOURCES.official;
  /* B服与官服同一份公告，但 link 也指向国服站，行为一致；国际服走自己的域名 */
  const lang = key === 'global' ? silverGlobalLang(locale) : source.lang;
  const query = new URLSearchParams({ lang, page: '1', size: '10' }).toString();
  const response = await fetch(`${source.base}/server/index.php/home/news_list?${query}`, {
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json',
      referer: `${source.base}/${lang}/news`,
      'accept-language': lang === 'zh-cn' ? 'zh-CN,zh;q=0.9' : 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (!json || json.code !== 0) {
    throw new Error(`公告接口返回 ${json && json.code}：${(json && json.desc) || '未知错误'}`);
  }
  const rows = Array.isArray(json.data?.list) ? json.data.list : [];
  const typeLabels = { news: '资讯', events: '活动', announcements: '公告' };
  const items = [];
  for (const row of rows) {
    if (!row?.id || !row?.title) continue;
    items.push({
      title: String(row.title),
      link: `${source.base}/${lang}/newsDetail?id=${row.id}`,
      /* publish_date 已经是 YYYY-MM-DD；show_time 是秒级时间戳，做兜底 */
      date: row.publish_date || (row.show_time ? formatLocalDate(Number(row.show_time) * 1000) : ''),
      type: typeLabels[String(row.category || '')] || '公告',
      image: row.cover ? String(row.cover) : (row.banner_img ? String(row.banner_img) : ''),
    });
    if (items.length >= 8) break;
  }
  return items;
}
/** 系统语言（国际服公告按它挑语言）。只有主进程能拿到 electron.app，拿不到就交给默认值。 */
function systemLocale() {
  try {
    const { app } = require('electron');
    return (app && typeof app.getLocale === 'function' && app.getLocale()) || '';
  } catch {
    return '';
  }
}

/**
 * @param {string} gameKey
 * @param {boolean} force 跳过缓存
 * @param {{channel?:string, locale?:string}} [options]
 *        渠道 / 语言。白银之城三个渠道的公告源不同（官服与 B服 共用国服站、
 *        国际服走 elementagames.com 的四语接口），所以必须把渠道传进来；
 *        其它游戏不关心这两个参数。
 */
async function fetchGameNotices(gameKey, force = false, options = {}) {
  const channel = String((options && options.channel) || 'official');
  const locale = (options && options.locale) || systemLocale();
  /* 白银之城的缓存按渠道分开，免得切服后还看到上一个渠道的公告 */
  const cacheKey = gameKey === 'silverpalace' ? `${gameKey}:${channel}` : gameKey;
  const cached = noticeCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < NOTICE_CACHE_TTL) return cached.items;
  let items = [];
  try {
    if (BASIC_GAME_IDS[gameKey]) items = await fetchHoyoNotices(gameKey);
    else if (gameKey === 'endfield') items = await fetchEndfieldNotices();
    else if (gameKey === 'neverness') items = await fetchNevernessNotices();
    // 2.4.0 合并：明日方舟公告分发
    else if (gameKey === 'arknights') items = await fetchArknightsNotices();
    // 2.4.x 增量：崩坏3 公告（HoYoPlay 官方启动器内容接口，米游社文章直链）
    else if (gameKey === 'bh3') items = await fetchBh3Notices();
    // 鸣潮：库街区 + 官网 CDN（2026-11-12）
    else if (gameKey === 'wutheringwaves') items = await fetchKuroNotices();
    // 蓝色星原：蛮啾公告系统（官网 /home/news 同源，2026-11-26）
    else if (gameKey === 'azurpromilia') items = await fetchAzurNotices();
    // 白银之城：官网 PHP 接口（2026-12-13 接入，免签名）
    else if (gameKey === 'silverpalace') items = await fetchSilverNotices(channel, locale);
  } catch (error) {
    console.warn(`官方公告读取失败（${gameKey}）：`, error.message);
    items = [];
  }
  items = items.slice(0, 8);
  if (items.length) {
    noticeCache.set(cacheKey, { at: Date.now(), items });
    return items;
  }
  /* 拉取失败或返回空列表时不写 5 分钟死缓存；若有上次非空旧缓存则先兜底展示 */
  if (cached && Array.isArray(cached.items) && cached.items.length) {
    return cached.items;
  }
  return items;
}

module.exports = {
  htmlText,
  fetchHoyoNotices,
  fetchEndfieldNotices,
  fetchNevernessNotices,
  fetchArknightsNotices,
  fetchBh3Content,
  fetchBh3Notices,
  fetchKuroNotices,
  azurSignHeaders,
  fetchAzurNotices,
  fetchSilverNotices,
  SILVER_API_BASE,
  SILVER_NOTICE_PAGE,
  fetchGameNotices,
  BROWSER_UA,
  BH3_GAME_CONTENT_URL,
  AZUR_API_BASE,
  AZUR_NOTICE_GAME_ID,
  NOTICE_CACHE_TTL,
  noticeCache,
  BASIC_GAME_IDS,
  NOTICE_GAME_KEYS,
};
