'use strict';

/**
 * 鸣潮抽卡记录的头像 / 立绘图鉴。
 *
 * 为什么需要这个模块：
 *   鸣潮抽卡接口（gmserver-api.aki-game2.com）返回的字段只有
 *   name/resourceId/resourceType/qualityLevel，没有图标字段，所以
 *   只靠抽卡接口本身拿不到任何图标。要画头像只能另找一份
 *  「名字 -> 图片」的对照表。
 *
 * 数据来源选了库街区（kurobbs.com）的鸣潮 WIKI 图鉴：
 *   1. 官方站点，角色图标全，用户确认「全都有，还是官方的」；
 *   2. 图鉴接口 /wiki/core/catalogue/item/getPage 返回条目含名称与图标。
 *
 * 缓存策略跟 gacha-icons.js 一致：落盘 + TTL，抓取失败就退回上一次缓存，
 * 绝不让抽卡页因为图鉴接口挂了而打不开。
 *
 * 说明：getPage 接口不需要访问令牌，但需要 wikiType 参数。本机 DNS
 * 对 kurobbs.com 不可达，接口返回结构基于库街区 wiki 图鉴接口族推断，
 * 已做多重字段名容错，需在可访问库街区的机器上验证。
 */

const fsp = require('node:fs/promises');
const path = require('node:path');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 图鉴一天拉一次就够 —— 新角色上线当天重开一次就会带上。 */
const ICON_TTL = 24 * 60 * 60 * 1000;

const KUROBBS_HOST = 'https://api.kurubbs.com';
/** 鸣潮在库街区 wiki 的库类型（getPage 的 wikiType 参数）。 */
const WIKI_TYPE = 1;

async function fetchPost(url, body, timeout = 20000) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * 递归收集图鉴条目里的「名字 -> 图标」。
 * 接口返回结构可能改版（list/items/records 等字段名不一，data 等中间层
 * 可能是对象而非数组），这里递归所有对象/数组子节点，结构改版时不会
 * 直接失效。
 */
function collectEntries(node, out) {
  if (Array.isArray(node)) {
    for (const item of node) collectEntries(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const name = node.name || node.title || node.itemName || node.item_name;
  const icon =
    node.icon ||
    node.iconUrl ||
    node.icon_url ||
    node.image ||
    node.cover ||
    node.pic ||
    node.imageUrl;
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

async function fetchCatalogue() {
  const json = await fetchPost(`${KUROBBS_HOST}/wiki/core/catalogue/item/getPage`, {
    wikiType: WIKI_TYPE,
    page: 1,
    size: 200,
  });
  // 库街区接口可能用 code 或 status 表示结果，都认。
  const code = json.code !== undefined ? json.code : json.status;
  if (code !== 0) throw new Error(json.msg || json.message || `code ${code}`);
  const out = {};
  collectEntries(json.data, out);
  return out;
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
    // 库街区图鉴的角色与武器都在同一份条目里，靠名称匹配；这里把条目
    // 同时放进两张表，decorateRecords 会按 ItemType 决定优先查哪张。
    icons.character = catalogue;
    icons.weapon = catalogue;
  }
  icons.updatedAt = Date.now();

  // 一个都没拉到就别覆盖旧缓存 —— 网络抖一下不该把头像全清空
  if (!catalogue) {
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
