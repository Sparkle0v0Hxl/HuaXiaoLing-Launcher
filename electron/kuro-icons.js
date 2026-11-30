'use strict';

/**
 * 鸣潮抽卡记录的头像图鉴。
 *
 * 为什么需要这个模块：
 *   鸣潮抽卡接口（gmserver-api.aki-game2.com）返回的字段只有
 *   name/resourceId/resourceType/qualityLevel，没有图标字段，所以
 *   只靠抽卡接口本身拿不到任何图标。要画头像只能另找一份
 *  「名字 -> 图片」的对照表。
 *
 * 数据来源是库街区（kurobbs.com）的鸣潮 WIKI 图鉴：
 *   1. 官方站点，角色图标全（共鸣者 67、武器 125，含星级）；
 *   2. 图鉴接口 /wiki/core/catalogue/item/getPage 返回条目的
 *      content.contentUrl 就是图标。
 *
 * 接口协议（2026-11-30 抓库街区前端 bundle 实测确认）：
 *   - 请求头必须带 wiki_type=9（鸣潮的库 id，走 header 不走 body）、
 *     source=web、devcode=任意 32 位设备码；
 *   - Content-Type 是 application/x-www-form-urlencoded（发 JSON 会「系统异常」）；
 *   - 目录树 /wiki/core/catalogue/config/getTree 空表单，共鸣者目录 id=1105、
 *     武器目录 id=1106；条目分页 {catalogueId, page, limit}；
 *   - 不需要访问令牌。
 *
 * 缓存策略跟 gacha-icons.js 一致：落盘 + TTL，抓取失败就退回上一次缓存，
 * 绝不让抽卡页因为图鉴接口挂了而打不开。
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 图鉴一天拉一次就够 —— 新角色上线当天重开一次就会带上。 */
const ICON_TTL = 24 * 60 * 60 * 1000;

const KUROBBS_HOST = 'https://api.kurobbs.com';
/** 鸣潮在库街区 wiki 的库 id（请求头 wiki_type）。战双是 2，鸣潮是 9。 */
const WIKI_TYPE = 9;
/** 库街区图鉴目录 id：共鸣者 / 武器（从 getTree 实测取到）。 */
const CATALOGUE_CHARACTER = 1105;
const CATALOGUE_WEAPON = 1106;

/** 设备码：库街区前端用 localStorage 存一个 32 位随机串，这里进程级生成一个即可。 */
const DEV_CODE = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 32);

function formBody(params) {
  return Object.entries(params || {})
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

async function fetchPost(pathname, params, timeout = 20000) {
  const response = await fetch(`${KUROBBS_HOST}${pathname}`, {
    method: 'POST',
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://wiki.kurobbs.com',
      referer: 'https://wiki.kurobbs.com/',
      wiki_type: String(WIKI_TYPE),
      source: 'web',
      devcode: DEV_CODE,
    },
    body: formBody(params),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * 从 getPage 的 records 里收集「名字 -> 图标」。
 * 实测结构：data.results.records[]，每条 { name, content: { contentUrl, star } }。
 * 保留对 list/items 等字段名的容错，结构改版时不直接失效。
 */
function collectEntries(node, out) {
  if (Array.isArray(node)) {
    for (const item of node) collectEntries(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const name = node.name || node.title;
  const icon = node.contentUrl || (node.content && node.content.contentUrl);
  if (typeof name === 'string' && typeof icon === 'string' && name && icon) {
    const key = name.trim();
    if (key && !out[key]) out[key] = icon;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value) || (value && typeof value === 'object')) {
      collectEntries(value, out);
    }
  }
}

/** 拉某个目录的全部条目（分页拉到完）。 */
async function fetchCataloguePage(catalogueId) {
  const out = {};
  for (let page = 1; page <= 20; page += 1) {
    const json = await fetchPost('/wiki/core/catalogue/item/getPage', {
      catalogueId,
      page,
      limit: 100,
    });
    const code = json.code !== undefined ? json.code : json.status;
    if (code !== 200 && code !== 0) throw new Error(json.msg || json.message || `code ${code}`);
    const results = json.data && json.data.results;
    const records = (results && (results.records || results.list || results.items)) || [];
    collectEntries(records, out);
    const total = Number(results && results.total) || 0;
    const pages = Number(results && results.pages) || 0;
    if (records.length === 0) break;
    if (pages > 0 && page >= pages) break;
    if (!pages && records.length < 100) break;
  }
  return out;
}

async function fetchCatalogue() {
  const [character, weapon] = await Promise.all([
    fetchCataloguePage(CATALOGUE_CHARACTER),
    fetchCataloguePage(CATALOGUE_WEAPON),
  ]);
  return { character, weapon };
}

function emptyIcons() {
  return { character: {}, weapon: {}, updatedAt: 0, errors: [] };
}

async function readCache(cachePath) {
  try {
    const raw = JSON.parse(await fsp.readFile(cachePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      ...emptyIcons(),
      ...raw,
      character: { ...(raw.character || {}) },
      weapon: { ...(raw.weapon || {}) },
    };
  } catch {
    return null;
  }
}

async function refresh(cachePath) {
  const icons = emptyIcons();
  const catalogue = await fetchCatalogue().catch((error) => {
    icons.errors.push(`图鉴：${error.message}`);
    return null;
  });

  if (catalogue) {
    icons.character = catalogue.character || {};
    icons.weapon = catalogue.weapon || {};
  }
  icons.updatedAt = Date.now();

  // 一个都没拉到就别覆盖旧缓存 —— 网络抖一下不该把头像全清空
  if (
    !catalogue ||
    (Object.keys(icons.character).length === 0 && Object.keys(icons.weapon).length === 0)
  ) {
    const cached = await readCache(cachePath);
    if (cached) return cached;
    return icons;
  }

  try {
    await fsp.mkdir(path.dirname(cachePath), { recursive: true });
    await fsp.writeFile(cachePath, JSON.stringify(icons), 'utf8');
  } catch {
    /* 写缓存失败不影响本次使用 */
  }
  return icons;
}

let memory = null;

/**
 * 取图鉴。返回 { character: {...}, weapon: {...} }。
 * 全部失败也要返回一个空表而不是抛错 —— 没有头像只是难看，不该报错。
 */
async function loadIcons(cachePath, force = false) {
  if (memory && !force && Date.now() - memory.updatedAt < ICON_TTL) return memory;

  const cached = await readCache(cachePath);
  if (cached && !force && Date.now() - cached.updatedAt < ICON_TTL) {
    memory = cached;
    return cached;
  }
  if (cached && !force && cached.updatedAt) {
    // 过期了先把旧的交出去，后台再刷
    memory = cached;
    refresh(cachePath)
      .then((fresh) => {
        memory = fresh;
      })
      .catch(() => {});
    return cached;
  }

  const fresh = await refresh(cachePath);
  memory = fresh;
  return fresh;
}

/**
 * 给一批鸣潮抽卡记录补 icon 字段。
 *
 * 只补不改：记录里本来就有 icon 的保持原样。
 * 鸣潮的 ItemType 是接口的 resourceType（1=角色、2=武器），认不出来时
 * 两边都查一遍，保证角色和武器都能对上。
 */
function decorateRecords(records, icons) {
  if (!icons) return records;
  const character = icons.character || {};
  const weapon = icons.weapon || {};
  return records.map((record) => {
    if (record.icon) return record;
    const name = (record.Name || record.name || '').trim();
    if (!name) return record;
    const type = String(record.ItemType || record.itemType || '');
    const isWeapon = type === '武器' || type === 'weapon' || type === '2';
    const icon = isWeapon
      ? weapon[name] || character[name] || ''
      : character[name] || weapon[name] || '';
    if (!icon) return record;
    return { ...record, icon };
  });
}

module.exports = {
  loadIcons,
  decorateRecords,
  fetchCatalogue,
  collectEntries,
  ICON_TTL,
  WIKI_TYPE,
};
