/*
 * 游戏活动日历 · 主进程模块（2026-12-23）
 *
 * 用户：「还有游戏活动、活动时间和卡池、卡池时间你也可以弄一弄，我还挺需要活动、
 * 卡池时间提醒的」。
 *
 * 数据来自两个公开聚合源（都不是官方接口，只读）：
 *   · Game Events Calendar（gebc）：原神 / 明日方舟 / 绝区零（只取其中的卡池条目）；
 *   · StarRailAssistant 公开活动 API（SRA）：星铁 / 崩坏3 / 鸣潮 / 异环 / 终末地。
 * 每个来源各自缓存：某个源这次抓失败，就保留它上一次成功的数据并标 stale，
 * 不会把上一个好端端的列表清空。
 *
 * 提醒：主进程每分钟 tick 一次，对「进行中、非长期」的条目按提前量（1/3/24/72 小时）
 * 用系统通知提醒一次。已提醒过的写进 data/game-events-state.json，重启不会重复打扰。
 *
 * 只依赖 Node 内置模块 +（可选）electron；构造时可注入 notify/now，方便离线自测。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let httpFetchFn = null;
try {
  const mod = require('./http-fetch');
  if (mod && typeof mod.httpFetch === 'function') httpFetchFn = mod.httpFetch;
} catch { /* 离线单测无 http-fetch 时回退全局 fetch */ }

const CACHE_FILE = 'game-events-cache.json';
const STATE_FILE = 'game-events-state.json';
const CACHE_VERSION = 5;
const REFRESH_TTL = 10 * 60 * 1000;
const SYNC_EVERY = 30 * 60 * 1000;
const TICK_EVERY = 60 * 1000;
const LEAD_HOURS_ALLOWED = [1, 3, 24, 72, 168];
const DEFAULT_LEAD_HOURS = [24];
const GEBEC_BASE = 'https://gebc.lee-sikaha.cloudns.ch';
const SRA_BASE = 'https://starrailassistant.top/api/v1/activity';
const LONG_TERM_FROM = Date.UTC(2030, 0, 1);
const FETCH_TIMEOUT = 10000;
const BILI_API = 'https://wiki.biligame.com/sr/api.php';
const BILI_YS_API = BILI_API.replace('/sr/', '/ys/');
const BILI_ZZZ_API = BILI_API.replace('/sr/', '/zzz/');
const BILI_TOC_PAGE = '历史跃迁';
const BILI_SUBPAGES_FALLBACK = ['1.0', '2.0', '3.0', '4.0'];
const BILI_KEEP_MS = 14 * 24 * 3600 * 1000;
// BWIKI「长期」联动的池子没有结束日期：用一个明显在未来的占位时间，并标 longTerm（不参与到期提醒）。
const BILI_OPEN_END = Date.UTC(2036, 11, 31, 15, 59, 59);
// 鸣潮的卡池时间没有官方结构化接口：用社区整理的 BannerHistory「鸣潮卡池时间表」。
// 它的页面是 Next.js 的 flight 数据（self.__next_f.push），需要先把字符串解出来再找卡池对象。
const BH_URL = 'https://bannerhistory.app/zh/wuwa-pickup-history';
// 终末地也接入了同一个社区站：它的页面按「寻访」组织，一个寻访里可能有多个干员池（时间各不相同）。
const BH_URL_EF = 'https://bannerhistory.app/zh/endfield-pickup-history';
// 异环（NTE）：BannerHistory 的「卡池时间表」页，数据形状与终末地一致（game:"nte"），卡池在社区里叫「限定棋盘」。
const BH_URL_NTE = 'https://bannerhistory.app/zh/nte-pickup-history';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/*
 * 每款游戏用哪些源。顺序决定合并顺序。
 *   kind 'sra'  → SRA 的 activities + pools
 *   kind 'gebec' → GEBEC 的 JSON；怎么判活动/卡池按下面的 gebecKind 走
 */
const GAME_SOURCES = {
  genshin: [
    { key: 'gebec', kind: 'gebec', path: '/genshin' },
    { key: 'bili', kind: 'bili_ys' },
  ],
  starrail: [
    { key: 'sra', kind: 'sra', id: 'sr' },
    { key: 'bili', kind: 'bili' },
  ],
  zzz: [
    { key: 'sra', kind: 'sra', id: 'zzz' },
    { key: 'bili', kind: 'bili_zzz' },
  ],
  bh3: [{ key: 'sra', kind: 'sra', id: 'bh3' }],
  hyg: [{ key: 'hyp_hyg', kind: 'hyp_hyg' }],
  wutheringwaves: [
    { key: 'sra', kind: 'sra', id: 'ww' },
    { key: 'bh', kind: 'bh' },
  ],
  neverness: [
    { key: 'sra', kind: 'sra', id: 'nte' },
    { key: 'bh', kind: 'bh' },
  ],
  endfield: [
    { key: 'sra', kind: 'sra', id: 'end' },
    { key: 'bh', kind: 'bh' },
  ],
  arknights: [{ key: 'gebec', kind: 'gebec', path: '/ak' }],
};

const GAME_LABEL = {
  genshin: '原神',
  starrail: '星穹铁道',
  zzz: '绝区零',
  bh3: '崩坏3',
  hyg: '星布谷地',
  wutheringwaves: '鸣潮',
  neverness: '异环',
  endfield: '终末地',
  arknights: '明日方舟',
};

/** 深渊 / 周期挑战模式识别：通知时单独标出模式名，不再笼统归为「活动」。 */
const CHALLENGE_MODE_RULES = [
  { label: '深境螺旋', pattern: /深境螺旋/ },
  { label: '幻想真境剧诗', pattern: /幻想真境剧诗|剧诗/ },
  { label: '幽境危战', pattern: /幽境危战/ },
  { label: '混沌回忆', pattern: /混沌回忆/ },
  { label: '忘却之庭', pattern: /忘却之庭/ },
  { label: '虚构叙事', pattern: /虚构叙事/ },
  { label: '末日幻影', pattern: /末日幻影/ },
  { label: '异相仲裁', pattern: /异相仲裁/ },
  { label: '式舆防卫战', pattern: /式舆防卫战|式舆/ },
  { label: '危局强袭战', pattern: /危局强袭战|危局强袭/ },
  { label: '超弦空间', pattern: /超弦空间/ },
  { label: '记忆战场', pattern: /记忆战场/ },
  { label: '往世乐土', pattern: /往世乐土/ },
  { label: '逆境深塔', pattern: /逆境深塔|深塔/ },
  { label: '冥歌海墟', pattern: /冥歌海墟|海墟/ },
  { label: '千道门扉的异想', pattern: /千道门扉/ },
  { label: '战争回响', pattern: /战争回响/ },
  { label: '剿灭作战', pattern: /剿灭作战/ },
  { label: '危机合约', pattern: /危机合约/ },
  { label: '生息演算', pattern: /生息演算/ },
  { label: '深渊', pattern: /深渊/ },
];

function detectChallengeMode(item) {
  if (!item || item.kind === 'pool') return '';
  const text = `${String(item.title || '')} ${String(item.subtitle || '')} ${String(item.tag || '')}`;
  for (const rule of CHALLENGE_MODE_RULES) {
    if (rule.pattern.test(text)) return rule.label;
  }
  return '';
}

/** 标题本身以模式名开头时去掉重复前缀（如「混沌回忆·创世之柱」→「创世之柱」）。 */
function trimModePrefix(title, mode) {
  const raw = String(title || '').trim();
  if (!raw || !mode) return raw;
  if (!raw.startsWith(mode)) return raw;
  const rest = raw.slice(mode.length).replace(/^[·•：:\-\s—–|「『（(]+/, '').trim();
  return rest || '';
}

const SOURCE_LABEL = {
  sra: 'StarRailAssistant 活动日历',
  gebec: 'Game Events Calendar',
  bili: 'BWIKI · 星铁跃迁一览',
  bili_ys: 'BWIKI · 原神往期祈愿',
  bili_zzz: 'BWIKI · 绝区零往期调频',
  bh: 'BannerHistory · 鸣潮卡池时间表（社区）',
  hyp_hyg: '星布谷地 · HoYoPlay 官方活动与公告',
};

function loadElectron() {
  try {
    return require('electron');
  } catch (err) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 纯函数：时间 / 文本                                                    */
/* ------------------------------------------------------------------ */

/**
 * 解析数据源的时间字符串。
 * 两个源给的都是「北京时间、无时区后缀」的裸时间（'2026-12-14 12:00:00' 或
 * '2026-12-14T12:00:00'），直接 new Date(str) 在不同运行环境里会被当本地时间，
 * 必须自己按 UTC+8 算。带 Z / ±hh:mm 的串就交给 Date.parse。
 */
function parseTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  const str = String(value == null ? '' : value).trim();
  if (!str) return NaN;
  const m = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 8 * 3600 * 1000;
    return Number.isFinite(ms) ? ms : NaN;
  }
  const t = Date.parse(str.includes(' ') ? str.replace(' ', 'T') : str);
  return Number.isFinite(t) ? t : NaN;
}

/** 毫秒 → 'YYYY-MM-DD HH:mm'（固定北京时间，不依赖运行环境时区）。 */
function formatCn(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** 剩余毫秒 → 'X 天 Y 小时' / 'X 小时 Y 分' / 'X 分钟'。 */
function remainText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '已结束';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return '不到 1 分钟';
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时${mins % 60 ? ` ${mins % 60} 分` : ''}`;
  const days = Math.floor(hours / 24);
  return `${days} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}`;
}

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function stripTags(value) {
  return cleanText(String(value == null ? '' : value).replace(/<[^>]*>/g, ' '));
}

function clip(text, max) {
  const s = String(text == null ? '' : text);
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

function safeUrl(value) {
  const str = String(value == null ? '' : value).trim();
  if (!str) return '';
  try {
    const u = new URL(str);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch (err) {
    return '';
  }
}

function shortHash(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 12);
}

/* ------------------------------------------------------------------ */
/* 纯函数：把两个源的 JSON 归一条目                                        */
/* ------------------------------------------------------------------ */
/*
 * 条目形状：
 *   { id, game, kind: 'activity'|'pool', title, start, end (ms),
 *     longTerm, banner, link, tag, kindLabel, desc, source }
 */

function gebecKind(game, raw) {
  const tag = cleanText(raw.tag || raw.tag_label || raw.type || '');
  const title = cleanText(raw.title || raw.name || '');
  if (game === 'genshin') return tag === '扭蛋' || tag === '祈愿' ? 'pool' : 'activity';
  if (game === 'arknights') return /限时寻访|限定寻访|寻访开启/.test(title) ? 'pool' : 'activity';
  if (game === 'zzz') {
    // 绝区零的活动用 SRA 那份；GEBEC 这里只吸收卡池相关条目
    if (tag === '卡池公告') return 'pool';
    if (/限时频段|调频|频段/.test(title)) return 'pool';
    return null;
  }
  return null;
}

function gebecItems(game, json) {
  const list = Array.isArray(json)
    ? json
    : (json && Array.isArray(json.list) ? json.list : (json && Array.isArray(json.data) ? json.data : []));
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const kind = gebecKind(game, raw);
    if (!kind) continue;
    let title = cleanText(raw.title || raw.name || '');
    if (!title) continue;
    if (game === 'arknights') title = title.replace(/^[一二三四五六七八九十]+、\s*/, '');
    const start = parseTime(raw.start_time);
    const end = parseTime(raw.end_time);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const nativeId = raw.ann_id != null ? 'a' + raw.ann_id : (raw.id != null ? 'i' + raw.id : '');
    const id = `${game}:${kind}:g:${nativeId || shortHash(`${title}|${start}|${end}`)}`;
    const tag = cleanText(raw.tag || raw.tag_label || '');
    out.push({
      id,
      game,
      kind,
      title,
      start,
      end,
      longTerm: end >= LONG_TERM_FROM,
      banner: safeUrl(raw.banner || raw.cover || ''),
      link: safeUrl(raw.linkUrl || raw.link || ''),
      tag: tag && tag !== '扭蛋' && tag !== '活动' ? tag : '',
      kindLabel: game === 'arknights' && kind === 'pool' ? '限时寻访' : (game === 'genshin' && kind === 'pool' ? '祈愿' : ''),
      desc: clip(stripTags(raw.content || raw.description || raw.subtitle || ''), 220),
      source: 'gebec',
    });
  }
  return out;
}

function sraItems(game, json, meta) {
  const out = [];
  const cover = safeUrl(json && json.cover);
  const push = (raw, kind) => {
    if (!raw || typeof raw !== 'object') return;
    const title = cleanText(raw.name || raw.title || '');
    if (!title) return;
    const start = parseTime(raw.startTime);
    const end = parseTime(raw.endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const id = `${game}:${kind}:s:${shortHash(`${title}|${start}|${end}`)}`;
    const up = Array.isArray(raw.upCharacters) ? raw.upCharacters.map(cleanText).filter(Boolean) : [];
    let desc = clip(stripTags(raw.description || ''), 220);
    if (kind === 'pool' && up.length) desc = clip(`UP：${up.join('、')}${desc ? ' · ' + desc : ''}`, 220);
    out.push({
      id,
      game,
      kind,
      title,
      start,
      end,
      longTerm: end >= LONG_TERM_FROM,
      banner: safeUrl(raw.cover || raw.banner || '') || (cover && kind === 'activity' ? cover : ''),
      link: safeUrl(raw.link || raw.url || ''),
      tag: '',
      kindLabel: cleanText(kind === 'pool' ? (raw.type || '') : (raw.kind || '')),
      desc,
      source: 'sra',
    });
  };
  for (const raw of (json && Array.isArray(json.activities)) ? json.activities : []) push(raw, 'activity');
  for (const raw of (json && Array.isArray(json.pools)) ? json.pools : []) push(raw, 'pool');
  return { items: out, meta: meta || {} };
}

/* ------------------------------------------------------------------ */
/* BWIKI · 星铁跃迁一览（社区整理的卡池时间表，2026-12-23 新增）           */
/* ------------------------------------------------------------------ */
function stripHtmlComments(value) {
  return String(value == null ? '' : value).replace(/<!--[\s\S]*?-->/g, '');
}

/** 从「历史跃迁」页的 wikitext 里找分期子页（形如 {{:跃迁/4.0}}）。 */
function biliSubpages(tocText) {
  const out = [];
  const re = /\{\{:跃迁\/([^}|\n]+)\}\}/g;
  let m;
  while ((m = re.exec(String(tocText || '')))) {
    const name = m[1].trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** 解析一页 wikitext 里的「角色活动跃迁 / 光锥活动跃迁」模板。 */
function biliParsePage(pageName, wikitext) {
  const src = String(wikitext || '');
  const found = [];
  const re = /\{\{跃迁\/(角色活动跃迁|光锥活动跃迁)/g;
  const marks = [];
  let m;
  while ((m = re.exec(src))) marks.push({ at: m.index, type: m[1] });
  for (let i = 0; i < marks.length; i++) {
    const seg = stripHtmlComments(src.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : src.length));
    const endPos = seg.indexOf('}}');
    const body = endPos > 0 ? seg.slice(0, endPos) : seg;
    const get = (key) => {
      const mm = body.match(new RegExp('\\|\\s*' + key + '\\s*=([^\\n|}]*)'));
      return mm ? mm[1].trim() : '';
    };
    const isChar = marks[i].type === '角色活动跃迁';
    found.push({
      page: pageName,
      type: marks[i].type,
      version: get('版本'),
      period: get('期数'),
      order: get('编号'),
      name: get('名称'),
      start: get('开始时间'),
      end: get('结束时间'),
      startDesc: get('开始时间描述'),
      five: isChar ? get('5星角色') : get('5星光锥'),
      four: isChar ? get('4星角色') : get('4星光锥'),
    });
  }
  return found;
}

/**
 * 把各分期的 wikitext 变成卡池条目。只保留「结束不久（BILI_KEEP_MS 内）或还在未来」的池子，
 * 免得把两三年前的旧池子全部灌进列表和提醒。
 */
function biliItems(game, pages, now) {
  const out = [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  for (const pg of Array.isArray(pages) ? pages : []) {
    if (!pg || typeof pg.text !== 'string') continue;
    for (const t of biliParsePage(pg.name || '', pg.text)) {
      const five = String(t.five || '').replace(/[、,，]\s*$/, '').trim();
      if (!five) continue;
      const isChar = t.type === '角色活动跃迁';
      const typeLabel = isChar ? '角色' : '光锥';
      const rawEnd = String(t.end || '').trim();
      const longTerm = /长期|永久/.test(rawEnd);
      const end = longTerm ? BILI_OPEN_END : parseTime(rawEnd);
      const start = parseTime(t.start);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (!longTerm && end < nowMs - BILI_KEEP_MS) continue;
      const four = String(t.four || '').replace(/[、,，]\s*$/, '').trim();
      const baseName = String(t.name || '').replace(/[「」]/g, '').trim();
      // 模板里有些复刻/联动池的「名称」是空的：用「UP / 5★」当标题开头，并保留卡池类型做提示。
      const title = baseName ? `「${baseName}」· ${five}` : `${isChar ? (longTerm ? '联动角色' : '角色') : (longTerm ? '联动光锥' : '光锥')}跃迁 · ${five}`;
      const bits = [];
      if (four) bits.push(`4★ UP：${four}`);
      if (t.version) bits.push(`版本 ${t.version}`);
      if (longTerm) bits.push('BWIKI 标注为「长期」开放');
      if (/版本更新后/.test(t.startDesc)) bits.push(`BWIKI 按「${t.startDesc}」估记了开池时间，实际以游戏内为准`);
      const fiveFirst = five.split(/[、,，/／]+/)[0].trim();
      out.push({
        id: `${game}:pool:b:${shortHash(`${t.version}|${t.period}|${t.order}|${typeLabel}|${five}|${t.start}`)}`,
        game,
        kind: 'pool',
        title,
        start,
        end,
        longTerm: longTerm || end >= LONG_TERM_FROM,
        banner: '',
        link: `https://wiki.biligame.com/sr/${encodeURIComponent('跃迁/' + (pg.name || ''))}`,
        tag: '',
        kindLabel: `${typeLabel}活动跃迁`,
        desc: clip(bits.join(' · '), 220),
        source: 'bili',
        _biliFile: fiveFirst ? (isChar ? `文件:${fiveFirst}立绘.png` : `文件:光锥-立绘-${fiveFirst}.png`) : '',
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* BWIKI · 原神往期祈愿 / 绝区零往期调频（按星铁卡池标准结构化解析）       */
/* ------------------------------------------------------------------ */
function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function extractCellLinkNames(cellHtml) {
  const names = [];
  const push = (raw) => {
    let s = cleanText(decodeHtmlEntities(raw || ''));
    if (!s) return;
    if (/^(?:文件|File|分类|Category|模板|Template|特殊|Special):/i.test(s)) return;
    s = s.replace(/\.(?:png|jpe?g|webp|gif|svg)$/i, '');
    s = s.replace(/^(?:角色头像|角色立绘|武器立绘|武器图标|音擎图标|音擎立绘|无背景-角色|无背景|图标)[-_·\s]+/i, '').trim();
    if (!s || s.length > 30) return;
    if (/^(?:编辑|查看|更多|展开|收起|图标|头像|星级|元素|属性|命途|特性|职业|S级|A级|B级|5星|4星|3星|物理|火|水|风|雷|草|冰|岩|电|以太|烈霜|玄墨|凛刃|流明|燎源|强攻|异常|击破|支援|防护|命破|锋御|单手剑|双手剑|长柄武器|法器|弓)$/i.test(s)) return;
    if (!names.includes(s)) names.push(s);
  };
  let m;
  const aRe = /<a\b[^>]*\btitle="([^"]+)"/gi;
  while ((m = aRe.exec(cellHtml))) push(m[1]);
  if (!names.length) {
    const imgRe = /<img\b[^>]*\balt="([^"]+)"/gi;
    while ((m = imgRe.exec(cellHtml))) push(m[1]);
  }
  return names;
}

function parseHtmlTableRows(sliceHtml) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(sliceHtml))) {
    const cells = [];
    const tdRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
    let td;
    while ((td = tdRe.exec(tr[1]))) {
      const rawCell = td[1];
      const text = cleanText(decodeHtmlEntities(rawCell.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')));
      const links = extractCellLinkNames(rawCell);
      cells.push({ text, links });
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function splitByPoolHeaders(html, headerRe) {
  const src = String(html || '');
  const re = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : headerRe.flags + 'g');
  const matches = [];
  let m;
  while ((m = re.exec(src))) {
    matches.push({
      index: m.index,
      poolName: cleanText(decodeHtmlEntities(m[1] || '')),
      kindLabel: cleanText(m[2] || ''),
    });
  }
  const chunks = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextIdx = i + 1 < matches.length ? matches[i + 1].index : src.length;
    chunks.push({
      poolName: cur.poolName,
      kindLabel: cur.kindLabel,
      html: src.slice(cur.index, nextIdx),
    });
  }
  return chunks;
}

function extractTableBannerImg(sliceHtml, wikiSlug) {
  const re = /<img\b[^>]*>/gi;
  const slugRe = new RegExp(`/images/${wikiSlug}/`, 'i');
  let bestUrl = '';
  let bestWidth = -1;
  let m;
  while ((m = re.exec(sliceHtml))) {
    const tag = m[0];
    const sm = tag.match(/\b(?:data-src|src)="([^"]+)"/i);
    if (!sm) continue;
    let raw = sm[1].trim();
    if (raw.startsWith('//')) raw = 'https:' + raw;
    const img = safeUrl(raw);
    if (!img || !slugRe.test(img)) continue;
    const wm = tag.match(/\bwidth="(\d+)"/i);
    const w = wm ? Number(wm[1]) : 0;
    if (w > 0 && w < 120) continue;
    const am = tag.match(/\balt="([^"]*)"/i);
    let decoded = img;
    try { decoded = decodeURIComponent(img); } catch { /* ignore */ }
    const hay = `${decoded} ${am ? am[1] : ''}`;
    if (/图标|头像|星级|元素|属性|命途|特性|职业|icon|无背景/i.test(hay)) continue;
    if (w > bestWidth) {
      bestWidth = w;
      bestUrl = img;
    }
  }
  return bestUrl;
}

function parsePoolTimeRange(text) {
  const s = String(text || '').replace(/[～—–]/g, '~');
  const m = s.match(/(?:(\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)|(\d+\.\d+)\s*版本更新后)\s*~\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|长期|永久)/);
  if (!m) return null;
  const rawEnd = m[3];
  const longTerm = /长期|永久/.test(rawEnd);
  const end = longTerm ? BILI_OPEN_END : parseTime(rawEnd);
  if (!Number.isFinite(end)) return null;
  let start = m[1] ? parseTime(m[1]) : NaN;
  const startVersion = m[2] || '';
  if (!Number.isFinite(start) && startVersion && !longTerm) {
    // 默认按 21 天半版本估算开池时间，后续若 SRA 有同版本精确开服时间会覆盖
    start = end - 21 * 24 * 3600 * 1000;
  }
  if (!Number.isFinite(start) || end <= start) return null;
  return { start, end, longTerm, startVersion };
}

function cleanGenshinUpNames(raw, isWeapon) {
  const quoted = [];
  const qRe = /「([^」]+)」/g;
  let m;
  while ((m = qRe.exec(String(raw || '')))) quoted.push(m[1].trim());
  const tokens = quoted.length
    ? quoted
    : String(raw || '').split(/[、,，/／\s]+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const tok of tokens) {
    let s = tok.replace(/[（(][^）)]*[）)]/g, '').trim();
    if (isWeapon) {
      s = s.replace(/^(?:单手剑|双手剑|长柄武器|法器|弓)\s*[·•・]\s*/, '').trim();
    } else if (/[·•・]/.test(s)) {
      s = s.split(/[·•・]/).pop().trim();
    }
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function cleanZzzUpNames(raw) {
  const s = String(raw || '').replace(/\[|\]/g, ' ');
  const cleaned = s.replace(/[（(][^）)]*[）)]/g, ' ');
  const tokens = cleaned.split(/[、,，/／\s]+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const tok of tokens) {
    if (tok && !out.includes(tok)) out.push(tok);
  }
  return out;
}

const BILI_YS_POOL_HEADER_RE = /(?:「([^」<]{1,40})」(?:<[^>]*>|\s)*)?[\d-]*期?(?:<[^>]*>|\s)*(角色活动祈愿|武器活动祈愿|集录祈愿)/g;

function extractGenshinPoolBannerMap(html) {
  const map = new Map();
  const chunks = splitByPoolHeaders(html, BILI_YS_POOL_HEADER_RE);
  for (const ch of chunks) {
    if (!ch.poolName || ch.kindLabel === '武器活动祈愿' || ch.poolName === '神铸赋形') continue;
    if (map.has(ch.poolName)) continue;
    const img = extractTableBannerImg(ch.html, 'ys');
    if (img) map.set(ch.poolName, img);
  }
  return map;
}

function biliGenshinItems(html, now) {
  const out = [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const chunks = splitByPoolHeaders(html, BILI_YS_POOL_HEADER_RE);
  const pageUrl = `${BILI_YS_API.replace('/api.php', '/')}${encodeURIComponent('往期祈愿')}`;
  for (const ch of chunks) {
    const rows = parseHtmlTableRows(ch.html);
    if (rows.length < 2) continue;
    const flat = rows.map((r) => r.map((c) => c.text).join(' ')).join('\n');
    const tr = parsePoolTimeRange(flat);
    if (!tr) continue;
    if (!tr.longTerm && tr.end < nowMs - BILI_KEEP_MS) continue;
    const poolName = ch.poolName;
    const kindLabel = ch.kindLabel;
    const isWeapon = kindLabel === '武器活动祈愿';
    let fiveRaw = '';
    let fiveLinks = [];
    let fourRaw = '';
    let version = tr.startVersion || '';
    for (const r of rows) {
      for (let i = 0; i < r.length - 1; i++) {
        const k = r[i].text;
        const vc = r[i + 1];
        if (!vc.text && !vc.links.length) continue;
        if (/5星(?:角色|武器)|5星UP/i.test(k) && !fiveRaw && !fiveLinks.length) {
          fiveRaw = vc.text;
          fiveLinks = vc.links;
        } else if (/4星(?:角色|武器)|4星UP/i.test(k) && !fourRaw) {
          fourRaw = vc.text || vc.links.join('、');
        } else if (/^版本$/.test(k) && !version) {
          version = vc.text;
        }
      }
    }
    let upNames = cleanGenshinUpNames(fiveRaw, isWeapon);
    if (!upNames.length && fiveLinks.length) upNames = cleanGenshinUpNames(fiveLinks.join('、'), isWeapon);
    if (!upNames.length) continue;
    const upJoined = upNames.join(' / ');
    const title = poolName ? `「${poolName}」· ${upJoined}` : `${kindLabel} · ${upJoined}`;
    const banner = extractTableBannerImg(ch.html, 'ys');
    const bits = [];
    if (fourRaw) bits.push(`4★ UP：${clip(fourRaw, 60)}`);
    if (version) bits.push(`版本 ${version}`);
    if (tr.startVersion) bits.push(`BWIKI 标注「${tr.startVersion}版本更新后」开启`);
    out.push({
      id: `genshin:pool:b:${shortHash(`${kindLabel}|${poolName}|${upJoined}|${tr.start}|${tr.end}`)}`,
      game: 'genshin',
      kind: 'pool',
      title,
      start: tr.start,
      end: tr.end,
      longTerm: tr.longTerm || tr.end >= LONG_TERM_FROM,
      banner,
      link: pageUrl,
      tag: '',
      kindLabel,
      desc: clip(bits.join(' · '), 220),
      source: 'bili_ys',
      sortOrder: out.length,
      _startVersion: tr.startVersion || '',
      _upNames: upNames,
    });
  }
  return out;
}

function biliZzzItems(html, now) {
  const out = [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const chunks = splitByPoolHeaders(
    html,
    /(?:「([^」<]{1,40})」(?:<[^>]*>|\s)*)?(?:[\d.-]*版本|[\d-]*期)?(?:<[^>]*>|\s)*(独家频段|音擎频段|独家重映|音擎回响)/g
  );
  const pageUrl = `${BILI_ZZZ_API.replace('/api.php', '/')}${encodeURIComponent('往期调频')}`;
  for (const ch of chunks) {
    const rows = parseHtmlTableRows(ch.html);
    if (rows.length < 2) continue;
    const flat = rows.map((r) => r.map((c) => c.text).join(' ')).join('\n');
    const tr = parsePoolTimeRange(flat);
    if (!tr) continue;
    if (!tr.longTerm && tr.end < nowMs - BILI_KEEP_MS) continue;
    const poolName = ch.poolName;
    const kindLabel = ch.kindLabel;
    let sRaw = '';
    let sLinks = [];
    let aRaw = '';
    let version = tr.startVersion || '';
    for (const r of rows) {
      for (let i = 0; i < r.length - 1; i++) {
        const k = r[i].text;
        const vc = r[i + 1];
        if (!vc.text && !vc.links.length) continue;
        if (/S级(?:代理人|音擎)/i.test(k) && !sRaw && !sLinks.length) {
          sRaw = vc.text;
          sLinks = vc.links;
        } else if (/A级(?:代理人|音擎)/i.test(k) && !aRaw) {
          aRaw = vc.text || vc.links.join('、');
        } else if (/^版本$/.test(k) && !version) {
          version = vc.text;
        }
      }
    }
    let upNames = cleanZzzUpNames(sRaw);
    if (!upNames.length && sLinks.length) upNames = cleanZzzUpNames(sLinks.join('、'));
    if (!upNames.length) continue;
    const upJoined = upNames.join(' / ');
    const title = poolName ? `「${poolName}」· ${upJoined}` : `${kindLabel} · ${upJoined}`;
    const banner = extractTableBannerImg(ch.html, 'zzz');
    const bits = [];
    if (aRaw) bits.push(`A级 UP：${clip(cleanZzzUpNames(aRaw).join('、') || aRaw, 60)}`);
    if (version) bits.push(`版本 ${version}`);
    if (tr.startVersion) bits.push(`BWIKI 标注「${tr.startVersion}版本更新后」开启`);
    out.push({
      id: `zzz:pool:b:${shortHash(`${kindLabel}|${poolName}|${upJoined}|${tr.start}|${tr.end}`)}`,
      game: 'zzz',
      kind: 'pool',
      title,
      start: tr.start,
      end: tr.end,
      longTerm: tr.longTerm || tr.end >= LONG_TERM_FROM,
      banner,
      link: pageUrl,
      tag: '',
      kindLabel,
      desc: clip(bits.join(' · '), 220),
      source: 'bili_zzz',
      sortOrder: out.length,
      _startVersion: tr.startVersion || '',
      _upNames: upNames,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 鸣潮卡池：BannerHistory（社区整理的卡池时间表，含预测时间）                */
/* ------------------------------------------------------------------ */

/** 把 Next.js flight 的 push 串解出来拼成文本；解不开的块跳过，不抛。 */
function bhFlightText(html) {
  const src = String(html || '');
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g;
  let m;
  while ((m = re.exec(src))) {
    try {
      const v = JSON.parse(m[1]);
      if (typeof v === 'string') chunks.push(v);
    } catch (err) { /* 跳过坏块 */ }
  }
  return chunks.join('');
}

/** 从解码后的 flight 文本里按大括号配平逐个取出 {id:"wuwa-…"} 的卡池对象。 */
function bhPickups(html) {
  const text = bhFlightText(html);
  const out = [];
  let p = -1;
  while ((p = text.indexOf('{"id":"wuwa-', p + 1)) >= 0) {
    let depth = 0;
    let i = p;
    let inStr = false;
    let esc = false;
    for (; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { i++; break; }
      }
    }
    if (depth !== 0) continue; // 对象被截断，跳过
    try {
      const o = JSON.parse(text.slice(p, i));
      if (o && typeof o === 'object') out.push(o);
    } catch (err) { /* 不是合法 JSON 的块跳过 */ }
  }
  return out;
}

/**
 * BannerHistory 卡池对象 → 卡池条目（只收「角色活动唤取」，武器池/预告/无日期条目不收）。
 *   scheduleProjected === true  → 社区按惯例推算的预计时间：标 estimated，不参与结束提醒。
 */
function bhPoolItems(game, banners, now) {
  const out = [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  for (const b of Array.isArray(banners) ? banners : []) {
    if (!b || typeof b !== 'object') continue;
    const id = String(b.id || '');
    if (!/^wuwa-/.test(id)) continue;
    const title = typeof b.title === 'string' ? b.title : '';
    if (title && !/resonator convene/i.test(title)) continue; // 武器池之类不要
    const start = Number(b.startAt);
    const end = Number(b.endAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= start) continue; // 预告条目的时间不是数字
    if (end < nowMs - BILI_KEEP_MS) continue;
    const names = (Array.isArray(b.characters) ? b.characters : [])
      .map((c) => cleanText(c && (c.zhName || c.enName)))
      .filter(Boolean);
    if (!names.length) continue;
    const version = cleanText(b.version || '');
    const phase = Number(b.phase);
    const phaseText = Number.isFinite(phase) && phase > 0 ? `第 ${phase} 期` : '';
    const label = b.kind === 'collab' ? '联动角色活动唤取'
      : b.kind === 'legacy' ? '复刻角色活动唤取'
        : b.kind === 'anniversary' ? '周年角色活动唤取'
          : '角色活动唤取';
    const estimated = b.scheduleProjected === true || b.scheduleUnannounced === true;
    const bits = [];
    if (version) bits.push(`版本 ${version}`);
    if (phaseText) bits.push(phaseText);
    bits.push(`UP 角色：${names.join(' / ')}`);
    if (estimated) bits.push('日期为社区预测（官方尚未公布），以游戏内为准');
    out.push({
      id: `${game}:pool:bh:${shortHash(`${id}|${start}|${end}`)}`,
      game,
      kind: 'pool',
      title: `${label} · ${names.join(' / ')}`,
      start,
      end,
      longTerm: false,
      estimated,
      banner: '',
      link: BH_URL,
      tag: '',
      kindLabel: [version, phaseText].filter(Boolean).join(' · ') || '角色活动唤取',
      desc: clip(bits.join(' · '), 220),
      source: 'bh',
    });
  }
  return out;
}

/** BannerHistory 终末地页：flight 文本里 "data":{…"rows":[ … ]}，把 rows 数组整段取出来（字符串/转义感知的括号配平）。 */
function bhEndfieldRows(html, gameId) {
  const text = bhFlightText(html);
  const key = '"rows":';
  const at = text.indexOf(`"game":"${gameId || 'endfield'}"`);
  let p = at >= 0 ? text.indexOf(key, at) : text.indexOf(key);
  if (p < 0) return [];
  let i = p + key.length;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) return [];
  try {
    const rows = JSON.parse(text.slice(p + key.length, end));
    return Array.isArray(rows) ? rows : [];
  } catch (err) { return []; }
}

/**
 * BannerHistory 终末地「寻访」对象 → 卡池条目。
 * 同一 row 下可能有多个 group（同一期里不同干员的池子起止时间不同），按 group 各出一条。
 *   g.endAt 为 null → 官方只写了「版本更新维护前」之类的相对时间：标 openEnd、end=null，
 *   不推算结束时间、不参与结束提醒，界面显示「待官方公布」。
 */
function bhEndfieldItems(game, rows, now) {
  const out = [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const rt = r.title && typeof r.title === 'object' ? cleanText(r.title.zh || r.title.en || '') : cleanText(r.title || '');
    const groups = Array.isArray(r.groups) ? r.groups : [];
    for (const g of groups) {
      if (!g || typeof g !== 'object') continue;
      const gid = cleanText(g.id || r.id || '');
      if (!gid || seen.has(gid)) continue;
      const start = Number(g.startAt != null ? g.startAt : r.startAt);
      if (!Number.isFinite(start) || start <= 0) continue;
      const endNum = Number(g.endAt != null ? g.endAt : r.endAt);
      const hasEnd = Number.isFinite(endNum) && endNum > start;
      const openEnd = !hasEnd;
      if (hasEnd && endNum < nowMs - BILI_KEEP_MS) continue;
      const names = (Array.isArray(g.members) ? g.members : [])
        .map((m) => cleanText(m && typeof m === 'object' ? ((m.name && (m.name.zh || m.name.en)) || m.zhName || m.name) : m))
        .filter(Boolean);
      const banner = cleanText(rt);
      if (!names.length && !banner) continue;
      const badges = (Array.isArray(g.badges) ? g.badges : [])
        .map((b) => cleanText(b && typeof b === 'object' ? (b.labels && (b.labels.zh || b.labels.en)) || b.zh || '' : b || ''))
        .filter(Boolean);
      const kinds = Array.isArray(g.kinds) ? g.kinds : [];
      const rerun = kinds.includes('rerun') || badges.some((b) => /复刻|復刻|rerun/i.test(b));
      const isNTE = game === 'neverness';
      const poolWord = isNTE ? '限定棋盘' : rerun ? '重构寻访' : '特许寻访';
      const label = names.length ? `${poolWord} · ${names.join(' / ')}` : `${poolWord} · ${banner}`;
      const bits = [];
      if (banner) bits.push(`「${banner}」`);
      if (badges.length) bits.push(badges.join(' / '));
      if (names.length) bits.push(`UP ${isNTE ? '角色' : '干员'}：${names.join(' / ')}`);
      if (openEnd) bits.push('源未给出具体结束时间，以官方公告为准');
      seen.add(gid);
      out.push({
        id: `${game}:pool:bh:${shortHash(`${gid}|${start}|${hasEnd ? endNum : 'open'}`)}`,
        game,
        kind: 'pool',
        title: label,
        start,
        end: hasEnd ? endNum : null,
        openEnd,
        longTerm: false,
        estimated: r.scheduleProjected === true || r.scheduleUnannounced === true || g.scheduleProjected === true || g.scheduleUnannounced === true,
        banner: '',
        link: isNTE ? BH_URL_NTE : BH_URL_EF,
        tag: '',
        kindLabel: clip(banner || poolWord, 40),
        desc: clip(bits.join(' · '), 220),
        source: 'bh',
      });
    }
  }
  return out;
}

function sraMeta(json) {
  return {
    version: cleanText(json && json.version),
    versionName: cleanText(json && json.versionName),
    start: parseTime(json && json.startTime),
    end: parseTime(json && json.endTime),
  };
}

/* ------------------------------------------------------------------ */
/* 纯函数：配置 / 提醒判定                                                */
/* ------------------------------------------------------------------ */

function normalizeLeadHours(value, fallback) {
  const list = Array.isArray(value) ? value : fallback;
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const n = Number(raw);
    if (LEAD_HOURS_ALLOWED.includes(n) && !out.includes(n)) out.push(n);
  }
  out.sort((a, b) => a - b);
  return out;
}

function clonePrefs(p) {
  const activityEnabled = Boolean(p && p.activityEnabled);
  const poolEnabled = Boolean(p && p.poolEnabled);
  const activityLeadHours = Array.isArray(p && p.activityLeadHours) ? p.activityLeadHours.slice() : DEFAULT_LEAD_HOURS.slice();
  const poolLeadHours = Array.isArray(p && p.poolLeadHours) ? p.poolLeadHours.slice() : DEFAULT_LEAD_HOURS.slice();
  return {
    activityEnabled,
    poolEnabled,
    activityLeadHours,
    poolLeadHours,
    enabled: activityEnabled || poolEnabled,
    leadHours: activityLeadHours.slice(),
  };
}

function normalizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const activityEnabled = src.activityEnabled === true;
  const poolEnabled = src.poolEnabled === true;
  const fallbackLeads = Array.isArray(src.leadHours) ? src.leadHours : DEFAULT_LEAD_HOURS;
  const activityLeadHours = normalizeLeadHours(src.activityLeadHours, fallbackLeads);
  const poolLeadHours = normalizeLeadHours(src.poolLeadHours, fallbackLeads);
  return {
    activityEnabled,
    poolEnabled,
    activityLeadHours,
    poolLeadHours,
    enabled: activityEnabled || poolEnabled,
    leadHours: activityLeadHours.slice(),
  };
}

/**
 * 从一堆条目里算出「此刻该发哪些提醒」（不改状态，纯函数）。
 *   now      当前毫秒
 *   leads    升序的提前量（小时）
 *   seen     已提醒表 { 'id|hours': ts }
 * 同一时间只会有一个最小满足的阈值命中：比如提前量 [1,24]，剩 20 小时时命中 24；
 * 剩 40 分钟时命中 1 —— 于是「提前一天」「快结束」各提醒一次。
 */
function dueReminders(items, now, leads, seen) {
  const due = [];
  if (!Array.isArray(items) || !Array.isArray(leads) || !leads.length) return due;
  for (const it of items) {
    if (!it || it.longTerm || it.estimated || it.openEnd || !Number.isFinite(it.start) || !Number.isFinite(it.end)) continue; // estimated：预测时间不提醒；openEnd：结束时间未公布，没法算剩余时间
    if (!(it.start <= now && it.end > now)) continue;
    const remain = it.end - now;
    let hit = 0;
    for (const h of leads) {
      if (remain <= h * 3600 * 1000) {
        hit = h;
        break;
      }
    }
    if (!hit) continue;
    if (seen && seen[`${it.id}|${hit}`]) continue;
    due.push({ item: it, hours: hit });
  }
  return due;
}

/* ------------------------------------------------------------------ */
/* 主体                                                                */
/* ------------------------------------------------------------------ */

function createGameEvents(options = {}) {
  const userData = String(options.userData || '');
  if (!userData) throw new Error('game-events: userData 不能为空');
  const cachePath = path.join(userData, CACHE_FILE);
  const statePath = path.join(userData, STATE_FILE);
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const notifyFn = typeof options.notify === 'function' ? options.notify : defaultNotify;
  let electronRef = null;
  let ipcMainRef = null;

  const cache = loadCache();
  const state = loadState();
  const inflight = new Map();
  const handlers = [];
  let started = false;
  let timer = null;
  let bootTimer = null;
  let lastSync = 0;
  let lastNotify = null;

  function loadCache() {
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (raw && typeof raw === 'object' && Number(raw.version) === CACHE_VERSION && raw.games && typeof raw.games === 'object') {
        return { version: CACHE_VERSION, games: raw.games };
      }
    } catch (err) { /* 首次运行或文件损坏：从空开始，不阻塞 */ }
    return { version: CACHE_VERSION, games: {} };
  }

  function loadState() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch (err) { raw = null; }
    const src = raw && typeof raw === 'object' ? raw : {};
    const seen = {};
    if (src.seen && typeof src.seen === 'object') {
      for (const [k, v] of Object.entries(src.seen)) {
        if (typeof k === 'string' && Number.isFinite(Number(v))) seen[k] = Number(v);
      }
    }
    return { prefs: normalizePrefs(src.prefs), seen };
  }

  function writeJsonAtomic(file, data) {
    const text = JSON.stringify(data);
    const tmp = file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.writeFileSync(file, text, 'utf8'); } catch (err2) { console.warn('活动日历写入失败：', err2 && err2.message); }
      try { fs.unlinkSync(tmp); } catch (err3) { /* 临时文件可能不存在 */ }
    }
  }

  function saveCache() { writeJsonAtomic(cachePath, { version: CACHE_VERSION, games: cache.games }); }
  function saveState() { writeJsonAtomic(statePath, { prefs: state.prefs, seen: state.seen }); }

  function defaultNotify(title, body) {
    electronRef = electronRef || loadElectron();
    const N = electronRef && electronRef.Notification;
    try {
      if (!N || typeof N.isSupported !== 'function' || !N.isSupported()) return false;
      const n = new N({ title: String(title || ''), body: String(body || '') });
      n.on('click', () => {
        try { if (typeof options.showWindow === 'function') options.showWindow(); } catch (err) { /* 窗口不存在就算了 */ }
      });
      n.show();
      return true;
    } catch (err) {
      return false;
    }
  }

  function notificationsSupported() {
    electronRef = electronRef || loadElectron();
    const N = electronRef && electronRef.Notification;
    try {
      return !!(N && typeof N.isSupported === 'function' && N.isSupported());
    } catch (err) {
      return false;
    }
  }

  async function fetchJson(url, extraHeaders) {
    // 优先走 Electron Chromium 网络栈（支持系统代理与 Steam++ 根证书），失败自动回退 Node https。
    const doFetch = httpFetchFn || fetch;
    try {
      const res = await doFetch(url, {
        headers: { accept: 'application/json', 'user-agent': UA, ...(extraHeaders || {}) },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      const name = String((err && err.name) || '');
      const code = String((err && err.code) || '');
      if (name === 'TimeoutError' || name === 'AbortError' || code === 'REQUEST_ABORTED' || /aborted due to timeout/i.test(String((err && err.message) || ''))) throw new Error('请求超时');
      throw err;
    }
  }

  async function fetchText(url) {
    const doFetch = httpFetchFn || fetch;
    try {
      const res = await doFetch(url, {
        headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': UA },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      const name = String((err && err.name) || '');
      const code = String((err && err.code) || '');
      if (name === 'TimeoutError' || name === 'AbortError' || code === 'REQUEST_ABORTED' || /aborted due to timeout/i.test(String((err && err.message) || ''))) throw new Error('请求超时');
      throw err;
    }
  }

  async function fetchBh(game) {
    if (game === 'neverness') {
      const html = await fetchText(BH_URL_NTE);
      const rows = bhEndfieldRows(html, 'nte');
      if (!rows.length) throw new Error('没解析到异环卡池页面');
      const items = bhEndfieldItems('neverness', rows, nowFn());
      if (!items.length) throw new Error('异环卡池时间表里没有可用的近期卡池');
      return { items, meta: {} };
    }
    if (game === 'endfield') {
      const html = await fetchText(BH_URL_EF);
      const rows = bhEndfieldRows(html);
      if (!rows.length) throw new Error('没解析到终末地卡池页面');
      const items = bhEndfieldItems('endfield', rows, nowFn());
      if (!items.length) throw new Error('终末地卡池时间表里没有可用的近期卡池');
      return { items, meta: {} };
    }
    const html = await fetchText(BH_URL);
    const banners = bhPickups(html);
    if (!banners.length) throw new Error('没解析到鸣潮卡池页面');
    const items = bhPoolItems('wutheringwaves', banners, nowFn());
    if (!items.length) throw new Error('鸣潮卡池时间表里没有可用的近期卡池');
    return { items, meta: {} };
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 批量向 BWIKI 查询立绘缩略图（单次最多 45 个，返回 title -> url 映射）。 */
  async function fetchBiliImageMap(fileTitles, apiBase = BILI_API) {
    const uniq = Array.from(new Set((fileTitles || []).filter(Boolean)));
    const map = new Map();
    for (let i = 0; i < uniq.length; i += 45) {
      if (i > 0) await sleep(260);
      const chunk = uniq.slice(i, i + 45);
      const url = `${apiBase}?action=query&titles=${encodeURIComponent(chunk.join('|'))}&prop=imageinfo&iiprop=url&iiurlwidth=720&format=json&formatversion=2`;
      try {
        const json = await fetchJson(url);
        const q = json && json.query;
        if (!q) continue;
        const normFrom = new Map();
        for (const n of (Array.isArray(q.normalized) ? q.normalized : [])) {
          if (n && n.from && n.to) normFrom.set(n.to, n.from);
        }
        for (const p of (Array.isArray(q.pages) ? q.pages : [])) {
          const ii = p && Array.isArray(p.imageinfo) ? p.imageinfo[0] : null;
          const imgUrl = safeUrl((ii && (ii.thumburl || ii.url)) || '');
          if (!imgUrl || !p.title) continue;
          map.set(p.title, imgUrl);
          if (normFrom.has(p.title)) map.set(normFrom.get(p.title), imgUrl);
        }
      } catch { /* 单批失败不影响卡池主体 */ }
    }
    return map;
  }

  async function fetchBili(game) {
    const ask = async (page) => {
      const json = await fetchJson(`${BILI_API}?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&formatversion=2`);
      const text = json && json.parse && typeof json.parse.wikitext === 'string' ? json.parse.wikitext : '';
      if (!text) throw new Error('返回内容为空');
      return text;
    };
    const toc = await ask(BILI_TOC_PAGE);
    let subs = biliSubpages(toc);
    if (!subs.length) subs = BILI_SUBPAGES_FALLBACK.slice();
    // 只抓最新的 2 个大版本子页且顺序请求：避免一次性并发拉全历史版本触发 B 站 WAF（HTTP 567）并大幅提速。
    subs = subs.slice().sort((a, b) => (parseFloat(b) || 0) - (parseFloat(a) || 0)).slice(0, 2);
    const pages = [];
    let lastErr = null;
    for (const n of subs) {
      await sleep(220);
      try {
        pages.push({ name: n, text: await ask('跃迁/' + n) });
      } catch (err) {
        lastErr = err;
      }
    }
    if (!pages.length) throw lastErr || new Error('没拉到跃迁子页');
    const rawCount = pages.reduce((n, p) => n + (p.text.match(/\{\{跃迁\/(角色活动跃迁|光锥活动跃迁)/g) || []).length, 0);
    if (!rawCount) throw new Error('没解析到跃迁条目');
    const items = biliItems(game, pages, nowFn());
    // 用 1 次批量 imageinfo 请求拿到所有 5★ 角色立绘与 5★ 光锥立绘
    const fileTitles = items.map((it) => it._biliFile).filter(Boolean);
    if (fileTitles.length) {
      await sleep(240);
      const imgMap = await fetchBiliImageMap(fileTitles);
      for (const it of items) {
        if (it._biliFile && imgMap.has(it._biliFile)) {
          it.banner = imgMap.get(it._biliFile);
        }
        delete it._biliFile;
      }
    } else {
      for (const it of items) delete it._biliFile;
    }
    return { items, meta: {} };
  }

  async function fetchBiliWikiSectionHtml(apiBase, pageTitle, section = 1) {
    const ask = async (extra) => {
      const json = await fetchJson(`${apiBase}?action=parse&page=${encodeURIComponent(pageTitle)}&prop=text${extra}&format=json&formatversion=2`);
      return json && json.parse && typeof json.parse.text === 'string' ? json.parse.text : '';
    };
    const secHtml = await ask(`&section=${section}`);
    if (secHtml && /<table\b/i.test(secHtml)) return secHtml;
    if (section !== 1) return '';
    await sleep(240);
    const fullHtml = await ask('');
    if (!fullHtml) throw new Error('返回内容为空');
    return fullHtml;
  }

  async function fetchBiliGenshin() {
    const html = await fetchBiliWikiSectionHtml(BILI_YS_API, '往期祈愿', 1);
    const items = biliGenshinItems(html, nowFn());
    if (!items.length) throw new Error('没解析到原神近期祈愿');

    // 复刻角色池优先复用往期同名祈愿的官方横幅图（先查 7.x，再按需查 6.x）
    const sec1Map = extractGenshinPoolBannerMap(html);
    const poolNameOf = (it) => {
      const m = String((it && it.title) || '').match(/「([^」]+)」/);
      return m ? m[1] : '';
    };
    for (const it of items) {
      if (it.banner || it.kindLabel === '武器活动祈愿') continue;
      const pn = poolNameOf(it);
      if (pn && sec1Map.has(pn)) it.banner = sec1Map.get(pn);
    }
    let needRerunBanner = items.filter((it) => !it.banner && it.kindLabel !== '武器活动祈愿' && poolNameOf(it));
    if (needRerunBanner.length) {
      try {
        await sleep(240);
        const secMeta = await fetchJson(`${BILI_YS_API}?action=parse&page=${encodeURIComponent('往期祈愿')}&prop=sections&format=json&formatversion=2`);
        const allSecs = (secMeta && secMeta.parse && Array.isArray(secMeta.parse.sections)) ? secMeta.parse.sections : [];
        const topSecs = allSecs
          .filter((s) => s && Number(s.toclevel) === 1 && Number(s.index) > 1)
          .map((s) => Number(s.index))
          .filter((n) => Number.isFinite(n) && n > 1)
          .slice(0, 3);
        for (const secIdx of topSecs) {
          if (!needRerunBanner.length) break;
          await sleep(240);
          const olderHtml = await fetchBiliWikiSectionHtml(BILI_YS_API, '往期祈愿', secIdx);
          if (!olderHtml) continue;
          const olderMap = extractGenshinPoolBannerMap(olderHtml);
          for (const it of needRerunBanner) {
            const pn = poolNameOf(it);
            if (pn && olderMap.has(pn)) it.banner = olderMap.get(pn);
          }
          needRerunBanner = needRerunBanner.filter((it) => !it.banner);
        }
      } catch { /* 往期大版本横幅拉取失败不影响主体 */ }
    }

    const needArt = items.filter((it) => !it.banner && Array.isArray(it._upNames) && it._upNames.length);
    if (needArt.length) {
      const titles = [];
      for (const it of needArt) {
        const isWeapon = it.kindLabel === '武器活动祈愿';
        for (const name of it._upNames.slice(0, 2)) {
          if (isWeapon) {
            titles.push(`文件:${name}.png`);
          } else {
            titles.push(`文件:${name}抽卡立绘.png`, `文件:${name}立绘.png`);
          }
        }
      }
      await sleep(240);
      const imgMap = await fetchBiliImageMap(titles, BILI_YS_API);
      for (const it of needArt) {
        const isWeapon = it.kindLabel === '武器活动祈愿';
        if (isWeapon) {
          const pair = it._upNames.slice(0, 2).map((n) => imgMap.get(`文件:${n}.png`)).filter(Boolean);
          if (pair.length) {
            it.banner = pair[0];
            it.bannerPair = pair;
          }
          continue;
        }
        for (const name of it._upNames.slice(0, 2)) {
          const cands = [`文件:${name}抽卡立绘.png`, `文件:${name}立绘.png`];
          const hit = cands.find((t) => imgMap.has(t));
          if (hit) { it.banner = imgMap.get(hit); break; }
        }
      }
    }
    for (const it of items) delete it._upNames;
    return { items, meta: {} };
  }

  async function fetchBiliZzz() {
    const html = await fetchBiliWikiSectionHtml(BILI_ZZZ_API, '往期调频');
    const items = biliZzzItems(html, nowFn());
    if (!items.length) throw new Error('没解析到绝区零近期调频');
    const needWeapons = items.filter((it) => !it.banner && /音擎/.test(String(it.kindLabel || '')) && Array.isArray(it._upNames) && it._upNames.length);
    if (needWeapons.length) {
      try {
        const { zzzGrowthIcons } = require('./codex-sources');
        const icons = typeof zzzGrowthIcons === 'function' ? await zzzGrowthIcons() : null;
        const engineIcons = (icons && icons.engineIcons) || {};
        const normMap = new Map();
        for (const [k, v] of Object.entries(engineIcons)) {
          if (v) normMap.set(normMatchKey(k), v);
        }
        const findFuzzyEngine = (rawName) => {
          const nk = normMatchKey(rawName);
          if (nk.length < 4) return '';
          let best = '';
          let bestSame = 0;
          for (const [k, v] of normMap.entries()) {
            if (k.length !== nk.length) continue;
            let same = 0;
            for (let i = 0; i < nk.length; i++) if (k[i] === nk[i]) same++;
            if (same >= nk.length - 1 && same > bestSame) {
              bestSame = same;
              best = v;
            }
          }
          return best;
        };
        for (const it of needWeapons) {
          const name = it._upNames[0];
          const url = engineIcons[name] || normMap.get(normMatchKey(name)) || findFuzzyEngine(name) || '';
          if (url) {
            it.banner = url;
            it.bannerPair = [url];
          }
        }
      } catch { /* 音擎图标表失败时回退到 HoYoWiki / BWIKI */ }
      const stillMissing = needWeapons.filter((it) => !it.banner);
      if (stillMissing.length) {
        try {
          const doFetch = httpFetchFn || fetch;
          const res = await doFetch('https://sg-wiki-api.hoyolab.com/hoyowiki/wapi/get_entry_page_list', {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'user-agent': UA,
              'x-rpc-wiki_app': 'zzz',
              'x-rpc-language': 'zh-cn',
              'x-rpc-client_type': '4',
            },
            body: JSON.stringify({ filters: [], menu_id: '11', page_num: 1, page_size: 50, use_es: true }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT),
          });
          if (res && res.ok) {
            const json = await res.json();
            const list = (json && json.data && Array.isArray(json.data.list)) ? json.data.list : [];
            const hwMap = new Map();
            for (const row of list) {
              const nm = String((row && row.name) || '').trim();
              const icon = String((row && row.icon_url) || '').trim();
              if (nm && icon) {
                hwMap.set(nm, icon);
                hwMap.set(normMatchKey(nm), icon);
              }
            }
            for (const it of stillMissing) {
              const name = it._upNames[0];
              const url = hwMap.get(name) || hwMap.get(normMatchKey(name)) || '';
              if (url) {
                it.banner = url;
                it.bannerPair = [url];
              }
            }
          }
        } catch { /* HoYoWiki 不可达时继续回退 BWIKI */ }
      }
    }
    const needArt = items.filter((it) => !it.banner && Array.isArray(it._upNames) && it._upNames.length);
    if (needArt.length) {
      const titles = [];
      for (const it of needArt) {
        const isWeapon = /音擎/.test(String(it.kindLabel || ''));
        const name = it._upNames[0];
        if (!name) continue;
        if (isWeapon) {
          titles.push(`文件:武器立绘-${name}.png`, `文件:武器图标-${name}.png`);
        } else {
          titles.push(`文件:角色立绘-${name}.png`);
        }
      }
      await sleep(240);
      const imgMap = await fetchBiliImageMap(titles, BILI_ZZZ_API);
      for (const it of needArt) {
        const isWeapon = /音擎/.test(String(it.kindLabel || ''));
        const name = it._upNames[0];
        if (!name) continue;
        if (isWeapon) {
          const url = imgMap.get(`文件:武器立绘-${name}.png`) || imgMap.get(`文件:武器图标-${name}.png`) || '';
          if (url) {
            it.banner = url;
            it.bannerPair = [url];
          }
        } else {
          const key = `文件:角色立绘-${name}.png`;
          if (imgMap.has(key)) it.banner = imgMap.get(key);
        }
      }
    }
    for (const it of items) delete it._upNames;
    return { items, meta: {} };
  }

  async function fetchHypHyg() {
    const url = 'https://hyp-api.mihoyo.com/hyp/hyp-connect/api/getGameContent?launcher_id=jGHBHlcOq1&game_id=ERYDdvf0w8&language=zh-cn';
    const json = await fetchJson(url);
    const content = (json && json.data && json.data.content) || {};
    const posts = Array.isArray(content.posts) ? content.posts : [];
    const banners = Array.isArray(content.banners) ? content.banners : [];
    const firstBanner = safeUrl(banners[0] && banners[0].image && banners[0].image.url);
    const now = nowFn();
    const curYear = new Date(now + 8 * 3600 * 1000).getUTCFullYear();
    const items = [];
    for (const p of posts) {
      const title = cleanText(p && p.title);
      if (!title) continue;
      const isAct = String(p && p.type || '') === 'POST_TYPE_ACTIVITY';
      let start = now - 3 * 86400 * 1000;
      const dm = String(p && p.date || '').match(/^(\d{1,2})\/(\d{1,2})$/);
      if (dm) {
        const m = Number(dm[1]);
        const d = Number(dm[2]);
        let y = curYear;
        const cand = Date.UTC(y, m - 1, d, 0, 0, 0) - 8 * 3600 * 1000;
        if (cand > now + 45 * 86400 * 1000) y -= 1;
        start = Date.UTC(y, m - 1, d, 0, 0, 0) - 8 * 3600 * 1000;
      }
      const end = isAct ? Math.max(now + 14 * 86400 * 1000, start + 30 * 86400 * 1000) : LONG_TERM_FROM;
      items.push({
        id: `hyg:activity:hyp:${shortHash(`${title}|${p.link || ''}`)}`,
        game: 'hyg',
        kind: 'activity',
        title,
        start,
        end,
        longTerm: !isAct,
        banner: firstBanner || '',
        link: safeUrl(p && p.link),
        tag: isAct ? '官方活动' : '官方公告',
        kindLabel: isAct ? '社区/版本活动' : '公测公告',
        desc: isAct ? '点击查看米游社星布谷地官方活动详情与参与方式' : '点击查看星布谷地官方公告全文',
        source: 'hyp_hyg',
      });
    }
    return { items, meta: {} };
  }

  async function fetchSource(game, def) {
    if (def.kind === 'hyp_hyg') return await fetchHypHyg();
    if (def.kind === 'bili') return await fetchBili(game);
    if (def.kind === 'bili_ys') return await fetchBiliGenshin();
    if (def.kind === 'bili_zzz') return await fetchBiliZzz();
    if (def.kind === 'bh') return await fetchBh(game);
    if (def.kind === 'sra') {
      const json = await fetchJson(`${SRA_BASE}/${def.id}.json`);
      if (!json || typeof json !== 'object') throw new Error('返回不是 JSON 对象');
      const parsed = sraItems(game, json, sraMeta(json));
      return { items: parsed.items, meta: parsed.meta };
    }
    const json = await fetchJson(`${GEBEC_BASE}${def.path}`);
    return { items: gebecItems(game, json), meta: {} };
  }

  function broadcast(game) {
    try {
      if (typeof options.send === 'function') options.send('events:changed', { game: game || '', at: nowFn() });
    } catch (err) { /* 窗口不在也不影响缓存 */ }
  }

  function normMatchKey(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[「」『』【】[\]()（）<>《》·•・\-—_:：,，、。!！?？\s]/g, '');
  }

  const MYS_BBS_BASE = 'https://bbs-api.miyoushe.com';
  const MYS_HEADERS = { referer: 'https://www.miyoushe.com/' };

  function createAnnCollector() {
    const anns = [];
    const seenAnn = new Set();
    const pushAnn = (rawTitle, rawSub, rawImg, isCompositeCover = false) => {
      const img = safeUrl(rawImg || '');
      if (!img) return;
      const title = cleanText(rawTitle || '');
      const sub = cleanText(stripTags(rawSub || ''));
      const key = `${title}|${img}`;
      if (seenAnn.has(key)) return;
      seenAnn.add(key);
      const combined = `${title} ${sub}`;
      anns.push({
        title,
        sub,
        img,
        titleKey: normMatchKey(title),
        subKey: normMatchKey(sub),
        isLightCone: /光锥|流光定影|溯回忆象|音擎频段|音擎调频|音擎回响|璀璨韵律|激荡谐振/.test(combined),
        isWarp: /跃迁|流光定影|溯回忆象|调频|独家频段|音擎频段|独家重映|音擎回响/.test(combined),
        isCompositeCover: Boolean(isCompositeCover),
      });
    };
    return { anns, pushAnn };
  }

  /**
   * 拉取米游社官方公告横幅（星铁 gids=6 / 绝区零 gids=8）：
   * 1) getNewsList 拿到各活动说明帖的官方横幅封面；
   * 2) 对近期综合活动说明帖拉取 getPostFull，把正文里的「▌「子活动名」」也映射到该帖横幅；
   * 3) 可选按关键词搜索官方账号帖（如星铁「混沌回忆」官方阵容更新横幅）。
   */
  async function fetchMiyousheOfficialAnns(gids, opts = {}) {
    const { anns, pushAnn } = createAnnCollector();
    const pageSize = opts.pageSize || 25;
    const newsUrl = `${MYS_BBS_BASE}/painter/wapi/getNewsList?gids=${gids}&type=1&page_size=${pageSize}`;
    const searchKeywords = Array.isArray(opts.searchKeywords) ? opts.searchKeywords : [];
    const officialUidSet = Array.isArray(opts.officialUids) && opts.officialUids.length
      ? new Set(opts.officialUids.map(String))
      : null;

    const tasks = [fetchJson(newsUrl, MYS_HEADERS)];
    for (const kw of searchKeywords) {
      tasks.push(fetchJson(`${MYS_BBS_BASE}/post/wapi/searchPosts?gids=${gids}&size=8&keyword=${encodeURIComponent(kw)}`, MYS_HEADERS));
    }

    const results = await Promise.allSettled(tasks);
    const subEventCandidates = [];

    const newsRes = results[0];
    if (newsRes && newsRes.status === 'fulfilled' && newsRes.value && newsRes.value.data) {
      const list = Array.isArray(newsRes.value.data.list) ? newsRes.value.data.list : [];
      for (const item of list) {
        const post = item && item.post;
        if (!post || typeof post !== 'object') continue;
        const cover = safeUrl(post.cover || (Array.isArray(item.image_list) && item.image_list[0] && item.image_list[0].url) || '');
        if (!cover) continue;
        const subject = cleanText(post.subject || '');
        if (!subject) continue;
        pushAnn(subject, post.content || '', cover);
        if (opts.includePostSubEvents && post.post_id && /活动说明|活动合集|版本活动/.test(subject) && subEventCandidates.length < 3) {
          subEventCandidates.push({ postId: String(post.post_id), subject, cover });
        }
      }
    }

    for (let i = 1; i < results.length; i++) {
      const sr = results[i];
      if (!sr || sr.status !== 'fulfilled' || !sr.value || !sr.value.data) continue;
      const posts = Array.isArray(sr.value.data.posts) ? sr.value.data.posts : [];
      for (const item of posts) {
        const post = item && item.post;
        const user = item && item.user;
        if (!post || typeof post !== 'object') continue;
        if (officialUidSet && (!user || !officialUidSet.has(String(user.uid || post.uid || '')))) continue;
        const cover = safeUrl(post.cover || (Array.isArray(item.image_list) && item.image_list[0] && item.image_list[0].url) || '');
        if (!cover) continue;
        pushAnn(post.subject || '', post.content || '', cover);
      }
    }

    if (subEventCandidates.length) {
      const detailRes = await Promise.allSettled(
        subEventCandidates.map((c) =>
          fetchJson(`${MYS_BBS_BASE}/post/wapi/getPostFull?gids=${gids}&post_id=${encodeURIComponent(c.postId)}`, MYS_HEADERS)
            .then((json) => ({ c, json }))
        )
      );
      for (const r of detailRes) {
        if (r.status !== 'fulfilled' || !r.value || !r.value.json || !r.value.json.data) continue;
        const { c, json } = r.value;
        const post = json.data.post && json.data.post.post;
        if (!post) continue;
        // 合集帖正文里的内联图片多为奖励预览条/道具图标，不抓内联图，统一用帖子横幅封面并标记 isCompositeCover=true
        // 这样无独立横幅的主活动（如「嗯呢」乐园交响！）用「二相乐园游梦记」官方联动封面，
        // 而送角色福利活动（如「交错的旋律」）会优先落到角色立绘（耀嘉音）而不撞图。
        let textBlob = String(post.content || '');
        if (typeof post.structured_content === 'string' && post.structured_content) {
          try {
            const nodes = JSON.parse(post.structured_content);
            if (Array.isArray(nodes)) {
              textBlob += '\n' + nodes.map((n) => (n && typeof n.insert === 'string' ? n.insert : '')).join('');
            }
          } catch { /* ignore */ }
        }
        const re = /▌\s*「([^」]{2,32})」/g;
        let m;
        while ((m = re.exec(textBlob))) {
          const subName = cleanText(m[1]);
          if (subName) pushAnn(subName, c.subject, c.cover, true);
        }
      }
    }

    return anns;
  }

  /**
   * 拉取星铁官方活动/跃迁横幅源：并发请求米游社星铁官方公告（含综合活动帖内子活动与混沌回忆）与游戏内公告接口。
   */
  async function fetchStarRailOfficialAnns() {
    const { anns, pushAnn } = createAnnCollector();
    const annUrl = 'https://hkrpg-api.mihoyo.com/common/hkrpg_cn/announcement/api/getAnnList'
      + '?game=hkrpg&game_biz=hkrpg_cn&lang=zh-cn&bundle_id=hkrpg_cn&platform=pc&region=prod_gf_cn&level=60&uid=100000000';

    const [mysRes, mhyRes] = await Promise.allSettled([
      fetchMiyousheOfficialAnns(6, {
        pageSize: 20,
        includePostSubEvents: true,
        searchKeywords: ['混沌回忆'],
        officialUids: ['288909600', '288909601', '288909603'],
      }),
      fetchJson(annUrl),
    ]);

    if (mysRes.status === 'fulfilled' && Array.isArray(mysRes.value)) {
      for (const a of mysRes.value) pushAnn(a.title, a.sub, a.img, a.isCompositeCover);
    }

    if (mhyRes.status === 'fulfilled' && mhyRes.value && mhyRes.value.data) {
      const data = mhyRes.value.data;
      for (const grp of (Array.isArray(data.list) ? data.list : [])) {
        for (const a of (Array.isArray(grp && grp.list) ? grp.list : [])) {
          if (a && typeof a === 'object') pushAnn(a.title, a.subtitle, a.banner || a.img);
        }
      }
      for (const pgrp of (Array.isArray(data.pic_list) ? data.pic_list : [])) {
        for (const tgrp of (Array.isArray(pgrp && pgrp.type_list) ? pgrp.type_list : [])) {
          for (const a of (Array.isArray(tgrp && tgrp.list) ? tgrp.list : [])) {
            if (a && typeof a === 'object') pushAnn(a.title, a.subtitle, a.banner || a.img);
          }
        }
      }
    }

    return anns;
  }

  /**
   * 顺序在 fetchBili 之后请求一次 BWIKI「活动一览」HTML，提取各期活动的专属横幅图
   * （文件名形如 300px-「巡星之礼」第二十八期.png），用于替换 SRA 的通用版本封面。
   */
  async function fetchBiliActivityAnns() {
    const anns = [];
    const seenAnn = new Set();
    try {
      await sleep(260);
      const json = await fetchJson(`${BILI_API}?action=parse&page=${encodeURIComponent('活动一览')}&prop=text&format=json&formatversion=2`);
      const html = json && json.parse && typeof json.parse.text === 'string' ? json.parse.text : '';
      if (!html) return anns;
      const re = /<img\b[^>]*>/gi;
      let m;
      while ((m = re.exec(html))) {
        const tag = m[0];
        const sm = tag.match(/\bsrc="([^"]+)"/i);
        if (!sm) continue;
        const img = safeUrl(sm[1]);
        if (!img || !/\/images\/sr\//i.test(img)) continue;
        const wm = tag.match(/\bwidth="(\d+)"/i);
        const w = wm ? Number(wm[1]) : 0;
        if (w > 0 && w < 100) continue;
        const am = tag.match(/\balt="([^"]*)"/i);
        let decoded = img;
        try { decoded = decodeURIComponent(img); } catch { /* ignore */ }
        const tail = decoded.split('/').pop() || '';
        const rawName = (am && am[1] ? am[1] : tail)
          .replace(/^\d+px-/i, '')
          .replace(/\.(png|jpe?g|webp)(\.(png|jpe?g|webp))?$/i, '')
          .trim();
        if (!rawName || /图标|头像|星级|命途|属性|icon/i.test(rawName)) continue;
        const title = rawName.replace(/第[一二三四五六七八九十百\d]+期$/u, '').trim() || rawName;
        const key = `${title}|${img}`;
        if (seenAnn.has(key)) continue;
        seenAnn.add(key);
        anns.push({
          title,
          sub: rawName,
          img,
          titleKey: normMatchKey(title),
          subKey: normMatchKey(rawName),
          isLightCone: false,
          isWarp: false,
        });
      }
    } catch { /* 活动一览拉取失败不影响主数据 */ }
    return anns;
  }

  function applyOfficialActivityBanners(box, anns) {
    const annList = Array.isArray(anns) ? anns : [];
    // 识别日历源里多个活动共用的通用版本封面（同一张图在 >= 3 个活动里重复出现）
    const actBannerCounts = new Map();
    for (const srcBox of Object.values(box.sources || {})) {
      if (!srcBox || !Array.isArray(srcBox.items)) continue;
      for (const it of srcBox.items) {
        if (it && it.kind === 'activity' && it.banner) {
          actBannerCounts.set(it.banner, (actBannerCounts.get(it.banner) || 0) + 1);
        }
      }
    }
    // 收集当期卡池已拉到的真实星铁角色立绘，供送角色活动（如「交错的旋律」）在无专属横幅时兜底
    const poolCharArt = new Map();
    const biliItemsList = box.sources && box.sources.bili && Array.isArray(box.sources.bili.items) ? box.sources.bili.items : [];
    for (const p of biliItemsList) {
      if (!p || !p.banner || /光锥|流光定影|溯回忆象/.test(`${p.title || ''} ${p.kindLabel || ''}`)) continue;
      const dotIdx = String(p.title || '').indexOf('·');
      if (dotIdx < 0) continue;
      const nm = normMatchKey(String(p.title).slice(dotIdx + 1).split(/[、,，/／]+/)[0]);
      if (nm.length >= 2 && !poolCharArt.has(nm)) poolCharArt.set(nm, p.banner);
    }

    const GENERIC_POOL_QUOTES = new Set(['流光定影', '溯回忆象', '群星跃迁', '真意之汇', '始发跃迁']);
    const matchAnnForItem = (it) => {
      const title = String(it && it.title || '');
      if (!title) return '';
      const isPool = it.kind === 'pool';
      const isLc = isPool && /光锥|流光定影|溯回忆象|音擎|璀璨韵律|激荡谐振/.test(`${title} ${it.kindLabel || ''}`);

      const quoteM = title.match(/「([^」]+)」/);
      const quoteKey = quoteM ? normMatchKey(quoteM[1]) : '';
      const dotM = title.match(/[·•・]/);
      const dotIdx = dotM ? dotM.index : -1;
      const headKey = dotIdx > 0 ? normMatchKey(title.slice(0, dotIdx)) : '';
      const upPart = dotIdx >= 0 ? title.slice(dotIdx + 1) : title;
      const upNames = upPart.split(/[、,，/／\s]+/).map(normMatchKey).filter((k) => k.length >= 2);
      const fullKey = normMatchKey(title);

      let bestImg = '';
      let bestScore = 0;
      let bestCompImg = '';
      let bestCompScore = 0;
      for (const a of annList) {
        if (isPool) {
          if (isLc && !a.isLightCone) continue;
          if (!isLc && a.isLightCone) continue;
        }
        const hay = `${a.titleKey} ${a.subKey}`;
        let score = 0;
        if (isPool) {
          if (it.game === 'zzz' && !(quoteKey && a.titleKey.includes(quoteKey))) continue;
          if (quoteKey && quoteKey.length >= 2 && hay.includes(quoteKey)) {
            score += GENERIC_POOL_QUOTES.has(quoteKey) ? 20 : (100 + quoteKey.length);
          }
          for (const un of upNames) {
            if (hay.includes(un)) score += 90 + un.length;
          }
        } else {
          if (fullKey.length >= 3) {
            if (a.titleKey && a.titleKey.length >= 3 && (a.titleKey.includes(fullKey) || fullKey.includes(a.titleKey))) {
              score += 110 + Math.min(fullKey.length, a.titleKey.length);
            } else if (a.subKey && a.subKey.length >= 3 && (a.subKey.includes(fullKey) || fullKey.includes(a.subKey))) {
              score += 85 + Math.min(fullKey.length, a.subKey.length);
            }
          }
          // 只有当引号内本身就是完整活动名（而不是「嗯呢」这种 2 字前缀）时，才按引号词加分
          if (quoteKey && quoteKey.length >= 3 && quoteKey.length >= fullKey.length - 2 && hay.includes(quoteKey)) {
            score += 95 + quoteKey.length;
          }
          if (dotIdx > 0) {
            for (const un of upNames) {
              if (un.length >= 3 && hay.includes(un)) score += 90 + un.length;
            }
          }
          if (headKey.length >= 3 && hay.includes(headKey)) {
            score += 65 + headKey.length;
          }
        }
        if (a.isCompositeCover) {
          if (score > bestCompScore) {
            bestCompScore = score;
            bestCompImg = a.img;
          }
        } else if (score > bestScore) {
          bestScore = score;
          bestImg = a.img;
        }
      }
      if (bestScore >= 60) return bestImg;
      // 仅当活动明确是「免费送当期 5★ 角色」的福利活动（如交错的旋律）且暂无独立专属活动横幅时，优先借用该角色立绘而非合集帖总封面
      if (!isPool && it.desc && /免费领取|免费获取|领取[^。]*角色|获赠[^。]*角色/.test(it.desc)) {
        const descKey = normMatchKey(it.desc);
        for (const [nm, img] of poolCharArt.entries()) {
          if (descKey.includes(nm)) return img;
        }
      }
      if (bestCompScore >= 60) return bestCompImg;
      return '';
    };

    for (const srcBox of Object.values(box.sources || {})) {
      if (!srcBox || !Array.isArray(srcBox.items)) continue;
      for (const it of srcBox.items) {
        if (!it || typeof it !== 'object') continue;
        if (it.kind === 'activity') {
          const isGeneric = !it.banner || (actBannerCounts.get(it.banner) || 0) >= 3;
          if (!isGeneric) continue; // 保留已有独立专属横幅的活动
          const hit = matchAnnForItem(it);
          if (hit) it.banner = hit;
        } else if (it.kind === 'pool' && !it.banner) {
          const hit = matchAnnForItem(it);
          if (hit) it.banner = hit;
        }
      }
    }
  }

  function doRefreshGame(game) {
    const defs = GAME_SOURCES[game];
    if (!defs) return Promise.resolve(null);
    if (!cache.games[game] || typeof cache.games[game] !== 'object') cache.games[game] = { sources: {} };
    const box = cache.games[game];
    if (!box.sources || typeof box.sources !== 'object') box.sources = {};
    const annsPromise = game === 'starrail'
      ? fetchStarRailOfficialAnns()
      : (game === 'zzz'
        ? fetchMiyousheOfficialAnns(8, { pageSize: 35, includePostSubEvents: true, searchKeywords: ['调频说明', '限时调频', '音擎频段'] })
        : Promise.resolve([]));
    return Promise.all([
      annsPromise,
      ...defs.map(async (def) => {
        const prev = box.sources[def.key];
        try {
          const got = await fetchSource(game, def);
          box.sources[def.key] = {
            at: nowFn(),
            checkedAt: nowFn(),
            ok: true,
            error: '',
            items: Array.isArray(got.items) ? got.items : [],
            meta: got.meta || {},
          };
        } catch (err) {
          const msg = cleanText((err && err.message) || err) || '抓取失败';
          if (prev && typeof prev === 'object') {
            prev.ok = false;
            prev.error = msg;
            prev.checkedAt = nowFn();
            if (!Array.isArray(prev.items)) prev.items = [];
          } else {
            box.sources[def.key] = { at: 0, checkedAt: nowFn(), ok: false, error: msg, items: [], meta: {} };
          }
        }
      }),
    ]).then(async ([anns]) => {
      // 用 SRA 的版本开服精确时间修正 BWIKI 标注「X.Y版本更新后」的估算开池时间
      const sraM = box.sources.sra && box.sources.sra.meta;
      const biliBox = box.sources.bili;
      if (biliBox && Array.isArray(biliBox.items)) {
        for (const it of biliBox.items) {
          if (!it || typeof it !== 'object') continue;
          if (it._startVersion && sraM && sraM.version && Number.isFinite(sraM.start) && String(sraM.version) === String(it._startVersion) && sraM.start < it.end) {
            it.start = sraM.start;
          }
          delete it._startVersion;
        }
      }
      // 原神：若 gebec 当期祈愿已有官方高清横幅（sdk-webstatic.mihoyo.com），同步给对应的 BWIKI 祈愿条目
      if (game === 'genshin' && biliBox && Array.isArray(biliBox.items) && box.sources.gebec && Array.isArray(box.sources.gebec.items)) {
        const gPools = box.sources.gebec.items.filter((x) => x && x.kind === 'pool' && x.banner);
        for (const bp of biliBox.items) {
          if (!bp || bp.kind !== 'pool') continue;
          const qm = String(bp.title || '').match(/「([^」]+)」/);
          const qk = qm ? normMatchKey(qm[1]) : '';
          const dotIdx = String(bp.title || '').indexOf('·');
          const ups = (dotIdx >= 0 ? String(bp.title).slice(dotIdx + 1) : '').split(/[、,，/／\s]+/).map(normMatchKey).filter((k) => k.length >= 2);
          const hit = gPools.find((gp) => {
            const gk = normMatchKey(gp.title);
            if (qk && qk !== '神铸赋形' && gk.includes(qk)) return true;
            if (ups.length && ups.some((u) => gk.includes(u))) return true;
            return false;
          });
          if (hit && hit.banner) bp.banner = hit.banner;
        }
      }
      if (game === 'starrail') {
        const biliActAnns = await fetchBiliActivityAnns();
        applyOfficialActivityBanners(box, (anns || []).concat(biliActAnns || []));
      } else if (game === 'zzz') {
        applyOfficialActivityBanners(box, anns || []);
      }
      saveCache();
      broadcast(game);
      return gameView(game);
    });
  }

  function refreshGame(game) {
    const key = String(game || '');
    if (!GAME_SOURCES[key]) return Promise.resolve({ ok: false, error: '暂无该游戏的活动数据源' });
    if (inflight.has(key)) return inflight.get(key);
    const p = doRefreshGame(key).finally(() => { inflight.delete(key); });
    inflight.set(key, p);
    return p;
  }

  async function refreshAll() {
    lastSync = nowFn();
    const keys = Object.keys(GAME_SOURCES);
    const results = await Promise.all(keys.map((key) => refreshGame(key).catch(() => null)));
    return results.filter(Boolean);
  }

  function sourceName(def, game) {
    if (def.kind === 'bh' && game === 'endfield') return 'BannerHistory · 终末地寻访时间表（社区）';
    if (def.kind === 'bh' && game === 'neverness') return 'BannerHistory · 异环卡池时间表（社区）';
    return SOURCE_LABEL[def.kind] || def.key;
  }

  function gameView(gameKey) {
    const game = String(gameKey || '');
    if (!GAME_SOURCES[game]) return { ok: false, error: '暂无该游戏的活动数据源', game, items: [], sources: [], prefs: state.prefs };
    const box = cache.games[game] && cache.games[game].sources ? cache.games[game] : { sources: {} };
    const defs = GAME_SOURCES[game];
    const sources = [];
    const all = [];
    let meta = {};
    const nowMs = nowFn();
    const hasBiliActivePools = Boolean(game === 'genshin' && box.sources.bili && Array.isArray(box.sources.bili.items) && box.sources.bili.items.some((x) => x && x.kind === 'pool' && Number(x.start) <= nowMs && Number(x.end) > nowMs));
    for (const def of defs) {
      const s = box.sources[def.key] && typeof box.sources[def.key] === 'object' ? box.sources[def.key] : null;
      const items = s && Array.isArray(s.items) ? s.items : [];
      sources.push({
        key: def.key,
        label: sourceName(def, game),
        ok: !!(s && s.ok),
        at: s && Number.isFinite(s.at) ? s.at : 0,
        checkedAt: s && Number.isFinite(s.checkedAt) ? s.checkedAt : 0,
        error: s && s.error ? String(s.error) : '',
        count: items.length,
      });
      for (const it of items) {
        if (hasBiliActivePools && def.kind === 'gebec' && it && it.kind === 'pool') continue;
        all.push(it);
      }
      if (def.kind === 'sra' && s && s.meta && s.meta.version) meta = s.meta;
    }
    const seenId = new Set();
    const seenSig = new Set();
    const items = [];
    for (const it of all) {
      if (!it || typeof it !== 'object' || !it.id || !it.title) continue;
      const sig = `${it.kind}|${it.title}|${it.start}|${it.end}`;
      if (seenId.has(it.id) || seenSig.has(sig)) continue;
      seenId.add(it.id);
      seenSig.add(sig);
      items.push(it);
    }
    const endKey = (it) => (it && !it.openEnd && Number.isFinite(it.end)) ? it.end : Number.MAX_SAFE_INTEGER;
    const orderKey = (it) => (it && Number.isFinite(it.sortOrder)) ? it.sortOrder : Number.MAX_SAFE_INTEGER;
    items.sort((a, b) => a.start - b.start || endKey(a) - endKey(b) || orderKey(a) - orderKey(b) || String(a.title).localeCompare(String(b.title)));
    let updatedAt = 0;
    let anyOk = false;
    for (const s of sources) {
      if (s.ok) { anyOk = true; if (s.at > updatedAt) updatedAt = s.at; }
    }
    return {
      ok: true,
      game,
      items,
      sources,
      meta,
      updatedAt,
      anyOk,
      refreshing: inflight.has(game),
      ttl: REFRESH_TTL,
      prefs: clonePrefs(state.prefs),
      now: nowFn(),
    };
  }

  /* ---------------- 提醒 ---------------- */

  function checkReminders() {
    const now = nowFn();
    const actOn = state.prefs.activityEnabled === true;
    const poolOn = state.prefs.poolEnabled === true;
    if (!actOn && !poolOn) return { sent: 0 };
    const actLeads = actOn ? normalizeLeadHours(state.prefs.activityLeadHours, []) : [];
    const poolLeads = poolOn ? normalizeLeadHours(state.prefs.poolLeadHours, []) : [];
    if (!actLeads.length && !poolLeads.length) return { sent: 0 };
    const all = [];
    for (const game of Object.keys(GAME_SOURCES)) {
      const box = cache.games[game];
      if (!box || !box.sources) continue;
      for (const def of GAME_SOURCES[game]) {
        const s = box.sources[def.key];
        if (!s || !Array.isArray(s.items)) continue;
        for (const it of s.items) {
          if (it && typeof it === 'object') all.push(it.game ? it : { ...it, game });
        }
      }
    }
    const dueAct = actLeads.length ? dueReminders(all.filter((it) => it && it.kind !== 'pool'), now, actLeads, state.seen) : [];
    const duePool = poolLeads.length ? dueReminders(all.filter((it) => it && it.kind === 'pool'), now, poolLeads, state.seen) : [];
    const due = dueAct.concat(duePool);
    if (!due.length) return { sent: 0 };
    const kindText = (d) => (d.item.kind === 'pool' ? '卡池' : '活动');
    const modeOf = (d) => detectChallengeMode(d.item);
    const gameName = (d) => GAME_LABEL[d.item.game] || d.item.game || '';
    const lines = due.map((d) => {
      const g = gameName(d);
      const mode = modeOf(d);
      if (mode) {
        const tag = g ? `[${g} · ${mode}] ` : `[${mode}] `;
        const clean = trimModePrefix(d.item.title, mode);
        const namePart = clean ? `「${clip(clean, 24)}」` : '本期';
        return `${tag}${namePart} ${formatCn(d.item.end)} 结束（剩 ${remainText(d.item.end - now)}）`;
      }
      const prefix = g ? `[${g}] ` : '';
      return `${prefix}${kindText(d)}「${clip(d.item.title, 28)}」 ${formatCn(d.item.end)} 结束（剩 ${remainText(d.item.end - now)}）`;
    });
    let title;
    let body;
    if (due.length === 1) {
      const d = due[0];
      const g = gameName(d);
      const mode = modeOf(d);
      if (mode) {
        const head = g ? `【${g} · ${mode}】` : `【${mode}】`;
        const clean = trimModePrefix(d.item.title, mode);
        title = clean ? `${head}即将结束：${clip(clean, 36)}` : `${head}本期即将结束`;
      } else {
        title = g
          ? `【${g}】${kindText(d)}即将结束：${clip(d.item.title, 40)}`
          : `${kindText(d)}即将结束：${clip(d.item.title, 46)}`;
      }
      body = `剩余 ${remainText(d.item.end - now)} · 结束时间 ${formatCn(d.item.end)}`;
    } else {
      const hasPool = due.some((d) => d.item.kind === 'pool');
      const hasMode = due.some((d) => Boolean(modeOf(d)));
      const hasAct = due.some((d) => d.item.kind !== 'pool' && !modeOf(d));
      const uniqueModes = [...new Set(due.map((d) => modeOf(d)).filter(Boolean))];
      const parts = [];
      if (hasAct) parts.push('活动');
      if (hasPool) parts.push('卡池');
      if (hasMode) parts.push(uniqueModes.length === 1 && !hasAct && !hasPool ? uniqueModes[0] : '周期挑战');
      const groupWord = parts.join(' / ') || '活动';
      const uniqueGames = [...new Set(due.map((d) => gameName(d)).filter(Boolean))];
      if (uniqueGames.length === 1) {
        title = `【${uniqueGames[0]}】${due.length} 个${groupWord}即将结束`;
      } else if (uniqueGames.length > 1) {
        const head = uniqueGames.slice(0, 3).join('、') + (uniqueGames.length > 3 ? '等' : '');
        title = `${head} · ${due.length} 个${groupWord}即将结束`;
      } else {
        title = `${due.length} 个${groupWord}即将结束`;
      }
      body = clip(lines.slice(0, 3).join('\n') + (lines.length > 3 ? `\n等共 ${lines.length} 项，打开启动器查看` : ''), 240);
    }
    let delivered = false;
    try { delivered = !!notifyFn(title, body, { count: due.length }); } catch (err) { delivered = false; }
    if (!delivered) return { sent: 0, due: due.length };
    for (const d of due) state.seen[`${d.item.id}|${d.hours}`] = now;
    lastNotify = { at: now, count: due.length, title };
    pruneSeen(now, all);
    saveState();
    return { sent: due.length };
  }

  function pruneSeen(now, all) {
    const alive = new Map();
    for (const it of all) if (it && it.end > now) alive.set(it.id, it.end);
    for (const key of Object.keys(state.seen)) {
      const bar = key.lastIndexOf('|');
      const id = bar > 0 ? key.slice(0, bar) : key;
      const ts = state.seen[key];
      const end = alive.get(id);
      if (!end || now - ts > 30 * 24 * 3600 * 1000) delete state.seen[key];
    }
  }

  function testNotify() {
    const supported = notificationsSupported();
    let ok = false;
    try {
      ok = !!notifyFn('【示例游戏】活动提醒 · 测试通知', '通知能正常送达。活动或卡池快结束时，会带上所属游戏名称提醒你。', { test: true });
    } catch (err) {
      ok = false;
    }
    return { ok, supported };
  }

  function setPrefs(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = normalizePrefs({
      activityEnabled: typeof src.activityEnabled === 'boolean' ? src.activityEnabled : (typeof src.enabled === 'boolean' ? src.enabled : state.prefs.activityEnabled),
      poolEnabled: typeof src.poolEnabled === 'boolean' ? src.poolEnabled : (typeof src.enabled === 'boolean' ? src.enabled : state.prefs.poolEnabled),
      activityLeadHours: Array.isArray(src.activityLeadHours) ? src.activityLeadHours : (Array.isArray(src.leadHours) ? src.leadHours : state.prefs.activityLeadHours),
      poolLeadHours: Array.isArray(src.poolLeadHours) ? src.poolLeadHours : (Array.isArray(src.leadHours) ? src.leadHours : state.prefs.poolLeadHours),
    });
    state.prefs = next;
    saveState();
    broadcast('');
    return { ok: true, prefs: clonePrefs(next) };
  }

  /* ---------------- 定时 / IPC ---------------- */

  async function tick(forceSync) {
    const now = nowFn();
    try {
      if (forceSync || now - lastSync >= SYNC_EVERY) await refreshAll();
    } catch (err) { /* 抓取失败：用旧缓存继续 */ }
    try { checkReminders(); } catch (err) { console.warn('活动提醒检查失败：', err && err.message); }
  }

  function registerIpc() {
    if (ipcMainRef) return;
    electronRef = electronRef || loadElectron();
    ipcMainRef = electronRef && electronRef.ipcMain;
    if (!ipcMainRef) return;
    const on = (name, fn) => {
      try {
        ipcMainRef.handle(name, fn);
        handlers.push(name);
      } catch (err) { /* 已注册过：忽略 */ }
    };
    on('events:list', async (_e, game) => {
      try {
        const key = String(game || '');
        if (!key) {
          const games = Object.keys(GAME_SOURCES).map((g) => {
            const v = gameView(g);
            return { game: g, count: v.items.length, updatedAt: v.updatedAt };
          });
          return { ok: true, games, prefs: clonePrefs(state.prefs) };
        }
        return gameView(key);
      } catch (err) {
        return { ok: false, error: cleanText((err && err.message) || err) || '读取活动失败', game: String(game || ''), items: [], sources: [], prefs: state.prefs };
      }
    });
    on('events:refresh', async (_e, game) => {
      try {
        const key = String(game || '');
        if (key) return await refreshGame(key);
        await refreshAll();
        return { ok: true, games: Object.keys(GAME_SOURCES).map((g) => ({ game: g, count: gameView(g).items.length })) };
      } catch (err) {
        return { ok: false, error: cleanText((err && err.message) || err) || '刷新失败' };
      }
    });
    on('events:prefs', async (_e, patch) => {
      try { return setPrefs(patch); } catch (err) { return { ok: false, error: cleanText((err && err.message) || err) || '保存失败' }; }
    });
    on('events:test', async () => {
      try { return testNotify(); } catch (err) { return { ok: false, supported: false }; }
    });
    on('events:status', async () => ({
      ok: true,
      prefs: clonePrefs(state.prefs),
      lastSync,
      lastNotify,
      supported: notificationsSupported(),
    }));
  }

  function start() {
    if (started) return;
    started = true;
    registerIpc();
    timer = setInterval(() => { tick(false); }, TICK_EVERY);
    if (timer.unref) timer.unref();
    bootTimer = setTimeout(() => { tick(true); }, 3000);
    if (bootTimer.unref) bootTimer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    if (bootTimer) clearTimeout(bootTimer);
    timer = null;
    bootTimer = null;
    started = false;
    for (const name of handlers.splice(0)) {
      try { ipcMainRef && ipcMainRef.removeHandler(name); } catch (err) { /* 忽略 */ }
    }
    try { saveState(); saveCache(); } catch (err) { /* 忽略 */ }
  }

  return {
    start,
    stop,
    refreshAll,
    refreshGame,
    gameView,
    checkReminders,
    setPrefs,
    testNotify,
    tick,
    _state: () => ({ prefs: state.prefs, seen: state.seen }),
  };
}

module.exports = {
  createGameEvents,
  GAME_SOURCES,
  LEAD_HOURS_ALLOWED,
  DEFAULT_LEAD_HOURS,
  parseTime,
  formatCn,
  remainText,
  gebecItems,
  sraItems,
  sraMeta,
  biliSubpages,
  biliParsePage,
  biliItems,
  bhFlightText,
  bhPickups,
  bhPoolItems,
  bhEndfieldRows,
  bhEndfieldItems,
  dueReminders,
  normalizePrefs,
};
