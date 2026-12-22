'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { normalizeGachaTime } = require('./gacha-time');
const {
  AZUR_POOL_BY_NAME,
  AZUR_POOL_CATEGORIES,
  AZUR_POOL_NAMES,
  azurItemByName,
  azurItemInfo,
} = require('./azur-gacha-names');

/*
 * AP-Url 的 pool_category 填的是「具体池名」（桃笺为契 / 恒常观测 / 恒序观测 …），
 * 而 AZUR_POOL_BY_NAME 只收分类名（弦定观测 / 角色常驻 …）。按池 id 的前四位反查
 * 出分类号，两种写法都能认。1001→1、9001→9、10001→10。
 */
const AZUR_POOL_NAME_TO_CATEGORY = Object.fromEntries(
  Object.entries(AZUR_POOL_NAMES).map(([id, name]) => [
    String(name).replace(/\s+/g, ''),
    Math.floor(Number(id) / 1000),
  ])
);

/*
 * 能导入的游戏。
 *
 * 明日方舟没有公开的抽卡接口，只能靠第三方工具导出 ——
 * 所以这里必须认它，否则导入时会被 GAMES.has 挡掉，用户看到的是
 * 「无法判断这是哪个游戏的抽卡记录」，而其实他只是选了明日方舟。
 *
 * 崩坏3 已整块移除（官方从未开放补给记录接口，公共 API 域名都不存在）。
 */
const GAMES = new Set(['genshin', 'starrail', 'zzz', 'endfield', 'arknights', 'neverness', 'wutheringwaves', 'azurpromilia']);

function importsPath(userData) {
  return path.join(userData, 'gacha-imports.json');
}

function readImportGroups(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    return groups.filter(
      (group) =>
        GAMES.has(group?.game) &&
        group.uid &&
        Array.isArray(group.records) &&
        group.records.length
    );
  } catch {
    return [];
  }
}

function unwrapDocument(data) {
  /*
   * 2026-12-21：蓝色星原的三种导出（星图 / yoyo-gacha / AP-Url）都不是 UIGF，
   * 这里顺带把顶层 format / schema / uid 带出去，后面按格式分派给 normalizeAzurRecords。
   * yoyo-data 的记录在 `gacha` 数组里，顶层 `account.uid` 是账号；AP-Url 的 uid 在顶层。
   */
  const info = { ...(data?.info && typeof data.info === 'object' ? data.info : {}) };
  if (data && typeof data === 'object') {
    if (data.uid) info.uid = data.uid;
    if (data.account && typeof data.account === 'object' && data.account.uid) info.uid = data.account.uid;
    /* yoyo-gate 直出的 yoyo-gacha 用的是 account.player_id，不是 uid */
    if (data.account && typeof data.account === 'object' && data.account.player_id) {
      info.player_id = data.account.player_id;
    }
  }
  const wrap = (list, extra = {}) => ({
    list,
    info,
    format: data?.format || '',
    schema: data?.schema || '',
    game: extra.game,
  });
  if (Array.isArray(data?.list)) return wrap(data.list);
  for (const [key, game] of [
    ['hk4e', 'genshin'],
    ['hkrpg', 'starrail'],
    ['nap', 'zzz'],
    ['endfield', 'endfield'],
    ['arknights', 'arknights'],
    ['nte', 'neverness'],
  ]) {
    if (Array.isArray(data?.[key])) return wrap(data[key], { game });
    if (Array.isArray(data?.[key]?.list)) {
      return wrap(data[key].list, { game });
    }
  }
  if (Array.isArray(data?.records)) return wrap(data.records);
  // yoyo-data（星图 data.json / yoyo-plugin 导出）：抽卡记录在 gacha 数组
  if (Array.isArray(data?.gacha)) return wrap(data.gacha);
  // AP-Url 的导入器还支持「按池名分组」的 JSON：{ 弦定观测: [ ... ], 羁点观测: [ ... ] }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const grouped = [];
    for (const [key, group] of Object.entries(data)) {
      if (!Array.isArray(group)) continue;
      if (!AZUR_POOL_BY_NAME[String(key).replace(/\s+/g, '')]) continue;
      for (const row of group) {
        if (row && typeof row === 'object') grouped.push({ pool_category: key, ...row });
      }
    }
    if (grouped.length) return wrap(grouped);
  }
  return wrap([]);
}

function detectGame(document, fileName = '') {
  if (document.game && GAMES.has(document.game)) return document.game;
  const list = document.list || [];
  /*
   * 蓝色星原：三种导出都有各自标记，优先按格式认；没有标记时按行字段认
   * （reward_index + pool_id + item_type 1/9 是 yoyo 系；pool_category 中文池名是 AP-Url）。
   * 必须在米哈游那几条按 gacha_type 数字的判断之前，避免被误认。
   */
  const fmt = String(document.format || '');
  const schema = String(document.schema || '');
  if (fmt === 'yoyo-data' || fmt === 'yoyo-gacha' || schema === 'lsxy-gacha-ocr') return 'azurpromilia';
  if (
    list.some((item) => {
      if (!item || typeof item !== 'object') return false;
      if (typeof item.pool_category === 'string' && AZUR_POOL_BY_NAME[item.pool_category.replace(/\s+/g, '')]) return true;
      const kind = Number(item.item_type);
      return item.reward_index !== undefined && item.pool_id !== undefined && (kind === 1 || kind === 9);
    })
  ) {
    return 'azurpromilia';
  }
  if (/蓝色星原|蓝原|azurpromilia|promilia/i.test(fileName)) return 'azurpromilia';
  const types = new Set(list.map((item) => Number(item.gacha_type)));
  const text = list
    .slice(0, 200)
    .map((item) => `${item.item_type || ''} ${item.name || ''}`)
    .join(' ');
  if (/光锥/.test(text) || types.has(11) || types.has(12)) return 'starrail';
  if (/音擎|邦布/.test(text)) return 'zzz';
  if (/终末地|endfield/i.test(fileName)) return 'endfield';
  if (/异环|neverness|nte/i.test(fileName)) return 'neverness';
  if (list.some((item) => /^E_.*PoolType_/.test(String(item.pool_type || item.poolType || '')))) {
    return 'endfield';
  }
  if (list.some((item) => /^CardPool_|^Lottery_/.test(String(item.pool_id || '')))) {
    return 'neverness';
  }
  if (types.has(3) || types.has(4)) {
    const ranks = list.map((item) => Number(item.rank_type)).filter(Boolean);
    if (ranks.length && Math.max(...ranks) <= 4) return 'zzz';
  }
  if ([100, 200, 301, 302, 400, 500].some((type) => types.has(type))) return 'genshin';
  /*
   * 崩坏3 的抽卡类型是 1-5 / 20，和星铁的 1/2/11/12 有重叠，
   * 所以只能靠文件名和道具名区分 —— 上面那几条内容判定要保持在前面。
   */
  if (/明日方舟|arknights|prts/i.test(fileName)) return 'arknights';
  if (/星铁|starrail|hkrpg/i.test(fileName)) return 'starrail';
  if (/绝区零|zenless|zzz|nap/i.test(fileName)) return 'zzz';
  if (/原神|genshin|hk4e/i.test(fileName)) return 'genshin';
  return '';
}

/*
 * 时间戳归一。
 *
 * 以前是 `text.replace('T',' ').replace(/Z$/,'')` —— 砍掉 Z 就等于把 UTC 当北京时间，
 * 整体早 8 小时。排序和「已垫取哪一池」都靠这个字符串比较，偏移会让记录插错位置。
 * 统一交给 gacha-time：带 Z / 带 offset 的按真实时刻转东八区，朴素时间原样保留。
 */
function normalizeTime(value) {
  return normalizeGachaTime(value);
}

function mapGachaType(game, item) {
  if (game === 'azurpromilia') return azurGachaType(item);
  const direct = Number(item.gacha_type);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const pool = String(item.pool_type || item.poolType || item.pool_id || item.poolId || '').toLowerCase();
  if (game === 'endfield') {
    if (pool.includes('weapon')) return 101;
    if (pool.includes('special')) return 1;
    if (pool.includes('rerun')) return 2;
    if (pool.includes('joint')) return 3;
    if (pool.includes('standard')) return 4;
    if (pool.includes('beginner')) return 5;
  }
  if (game === 'neverness') {
    if (pool.includes('arc')) return 3;
    if (pool.includes('standard')) return 2;
    return 1;
  }
  /*
   * 明日方舟的导出文件不一定带 gacha_type，按池子名归到 1-3 即可。
   *
   * 口径必须和 arknights-gacha.js 的 poolType() 一致：
   *   1 = 常驻 / 2 = 限定（**含联动**）/ 3 = 中坚
   * 以前这里把 link 归成了 3（中坚），而在线同步把 LINKAGE 归成 2（限定）——
   * 同一条联动寻访记录，导入来的进中坚、同步来的进限定，两边垫数都不对。
   * 官方口径是「联动池属于限定体系、保底与常规限定不互通」，后端统一按 2 处理。
   */
  if (game === 'arknights') {
    if (pool.includes('limited') || pool.includes('limit')) return 2;
    if (pool.includes('link')) return 2;
    if (pool.includes('classic') || pool.includes('fesclassic')) return 3;
    return 1;
  }
  return 0;
}

/* ───────────────────────── 蓝色星原：旅谣 ───────────────────────── */

/** 从导出记录里取观测池类型（1 弦定观测 / 2 羁点观测 / 8 新手观测 / 9 角色常驻 / 10 灵子常驻）。 */
function azurGachaType(item) {
  const cat = Number(item.category);
  if ([1, 2, 8, 9, 10].includes(cat)) return cat;
  const poolCategory = String(item.pool_category || item.poolCategory || '').replace(/\s+/g, '');
  if (AZUR_POOL_BY_NAME[poolCategory]) return AZUR_POOL_BY_NAME[poolCategory];
  if (AZUR_POOL_NAME_TO_CATEGORY[poolCategory]) return AZUR_POOL_NAME_TO_CATEGORY[poolCategory];
  const poolName = String(item.pool_name || item.poolName || '').trim();
  for (const [id, name] of Object.entries(AZUR_POOL_NAMES)) {
    if (name === poolName) return Math.floor(Number(id) / 1000);
  }
  const poolId = Number(item.pool_id || item.poolId);
  if (Number.isFinite(poolId) && poolId > 0) return poolId >= 1000 ? Math.floor(poolId / 1000) : poolId;
  const direct = Number(item.gacha_type);
  if (Number.isFinite(direct) && direct > 0) return direct;
  return 0;
}

/** 角色 / 灵子：yoyo 系用数字 item_type（1 / 9），AP-Url 用中文 type（角色 / 灵子）。 */
function azurItemKind(item, name) {
  const raw = item.item_type !== undefined ? item.item_type : item.type;
  const text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (text === '9' || text === '灵子' || /spirit|soul/i.test(text)) return 'spirit';
  if (text === '1' || text === '角色' || /character|hero/i.test(text)) return 'character';
  if (/^\d+$/.test(text)) return Number(text) === 9 ? 'spirit' : 'character';
  const hit = azurItemByName(name);
  return hit && Number(hit.itemType) === 9 ? 'spirit' : 'character';
}

function azurPoolName(item, type) {
  const poolName = String(item.pool_name || item.poolName || '').trim();
  if (poolName) return poolName;
  const poolId = Number(item.pool_id || item.poolId);
  if (AZUR_POOL_NAMES[poolId]) return AZUR_POOL_NAMES[poolId];
  return AZUR_POOL_CATEGORIES[type] || '';
}

function compareAzurRecordId(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return sa.length - sb.length;
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function pushAzurGroup(groups, record) {
  if (!groups.has(record.Uid)) groups.set(record.Uid, []);
  groups.get(record.Uid).push(record);
}

/**
 * 蓝色星原的三种导出格式（都是 JSON，不是 UIGF）：
 *   · 星图 / yoyo-data：`{format:'yoyo-data', account:{uid}, gacha:[...]}`，行里只有 record_id / pool_id /
 *     category / item_type / item_id / reward_index / gacha_time_raw，没有名字和星级；
 *   · yoyo-gacha：`{format:'yoyo-gacha', records:[...]}`，行里带 item_name / stars / time；
 *   · AP-Url：`{schema:'lsxy-gacha-ocr', uid, records:[...]}`，行里带 pool_category（中文分类）/
 *     pool_name / time（精确到分钟）/ name / type（角色|灵子）/ stars，records 是「新 → 旧」。
 * 同一次十连的 10 条记录时间相同，靠 reward_index 排先后：
 *   yoyo 系（星图 / yoyo-gate 直出）reward_index 是 enumerate 的下标（0 = 最后抽、最大 = 最先抽，
 *   见星图 personal_data.py / yoyo-gate gate/gacha.py），所以降序 = 先抽在前；
 *   yoyo-plugin 内部数据是 1 起升序（1 = 最先抽），这里按批次最小值是否为 0 区分两种口径。
 * 落盘统一用 pos 表示「真实抽卡顺序」（升序），mergeGroups 再按 Time + pos 排序。
 */
function normalizeAzurRecords(document, fallbackUid) {
  const list = document.list;
  const isApUrl =
    document.schema === 'lsxy-gacha-ocr' ||
    list.some(
      (item) =>
        item &&
        typeof item.pool_category === 'string' &&
        AZUR_POOL_BY_NAME[item.pool_category.replace(/\s+/g, '')]
    );
  const groups = new Map();

  if (isApUrl) {
    /*
     * AP-Url 的 records 是「新 → 旧」；从尾部（最旧）往前编号 pos，旧记录的位置不会因为
     * 以后在头部新增记录而变化。有 draw_index（本池校准序号，1 = 最早）时优先用它。
     * Id 在无 draw_index 时用「时间|池|物品|星数|从尾部数第几次同键」——同一分钟内抽到两个
     * 同名同星物品时也能区分，重复导入同一份文件不会重复计数。
     */
    const seenTail = new Map();
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (!item || typeof item !== 'object') continue;
      const uid = String(item.uid || fallbackUid || '').trim();
      if (!uid) continue;
      const time = normalizeTime(item.time || item.gacha_ts || item.gachaTs);
      if (!time) continue;
      const gachaType = azurGachaType(item);
      if (!gachaType) continue;
      const rawName = String(item.name || item.item_name || '').trim();
      const hit = azurItemByName(rawName);
      const info = hit ? azurItemInfo(hit.itemType, hit.itemId) : null;
      const name = rawName || (info && info.name) || '';
      const itemType = azurItemKind(item, name);
      const itemId = hit ? String(hit.itemId) : String(item.item_id || item.itemId || '');
      const stars = Number(item.stars || item.rank_type || item.rarity) || (info && info.stars) || 0;
      const key = `${time}|${gachaType}|${itemType}|${name}|${stars}`;
      const tailSeq = (seenTail.get(key) || 0) + 1;
      seenTail.set(key, tailSeq);
      const drawIndex = Number(item.draw_index);
      const hasDrawIndex = Number.isFinite(drawIndex) && drawIndex > 0;
      pushAzurGroup(groups, {
        Uid: uid,
        Id: hasDrawIndex
          ? `az-ap-${gachaType}-${drawIndex}`
          : `az-ap-${time}-${gachaType}-${itemType}-${name}-${stars}-${tailSeq}`,
        Name: name,
        Time: time,
        ItemId: itemId,
        ItemType: itemType,
        RankType: stars,
        GachaType: gachaType,
        poolName: azurPoolName(item, gachaType),
        pos: hasDrawIndex ? drawIndex : list.length - i,
      });
    }
    return [...groups.entries()].map(([uid, records]) => ({ game: 'azurpromilia', uid, records }));
  }

  // yoyo 系：先收集原始行，再按「真实顺序」全局排序编号 pos。
  const rows = [];
  const batchMin = new Map();
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (!item || typeof item !== 'object') continue;
    const uid = String(item.uid || item.player_id || fallbackUid || '').trim();
    if (!uid) continue;
    const time = normalizeTime(
      item.time || item.gacha_ts || item.gachaTs || item.gacha_time_raw || item.gachaTimeRaw
    );
    if (!time) continue;
    const gachaType = azurGachaType(item);
    if (!gachaType) continue;
    const itemType = azurItemKind(item, String(item.item_name || item.name || '').trim());
    const rawItemId = item.item_id !== undefined ? item.item_id : item.itemId;
    const itemId = String(rawItemId === undefined || rawItemId === null ? '' : rawItemId);
    const info = azurItemInfo(itemType === 'spirit' ? 9 : 1, itemId);
    const name = String(item.item_name || item.name || '').trim() || (info && info.name) || '';
    const stars = Number(item.stars || item.rank_type || item.rarity) || (info && info.stars) || 0;
    const recordId = String(item.record_id || item.recordId || item.id || '');
    const rewardRaw = item.reward_index !== undefined ? item.reward_index : item.rewardIndex;
    const rewardIndex = Number(rewardRaw);
    const hasReward = Number.isFinite(rewardIndex);
    if (recordId && hasReward) {
      const batchKey = `${uid}|${recordId}`;
      const cur = batchMin.get(batchKey);
      if (cur === undefined || rewardIndex < cur) batchMin.set(batchKey, rewardIndex);
    }
    rows.push({ item, index, uid, time, gachaType, itemType, itemId, name, stars, recordId, rewardIndex, hasReward });
  }
  // 排序：时间升序 → record_id 升序 → 批内真实顺序（0 起口径降序 / 1 起口径升序）。
  rows.sort((a, b) => {
    const byTime = a.time.localeCompare(b.time);
    if (byTime !== 0) return byTime;
    const byId = compareAzurRecordId(a.recordId, b.recordId);
    if (byId !== 0) return byId;
    if (a.hasReward && b.hasReward) {
      const asc = (batchMin.get(`${a.uid}|${a.recordId}`) ?? 0) >= 1;
      const diff = asc ? a.rewardIndex - b.rewardIndex : b.rewardIndex - a.rewardIndex;
      if (diff !== 0) return diff;
    }
    return a.index - b.index;
  });
  const counters = new Map();
  for (const row of rows) {
    const pos = (counters.get(row.uid) || 0) + 1;
    counters.set(row.uid, pos);
    const id =
      row.recordId && row.hasReward
        ? `az-${row.recordId}-${row.rewardIndex}`
        : `az-${row.time}-${row.gachaType}-${row.itemId}-${row.name}-${row.stars}-${row.index}`;
    pushAzurGroup(groups, {
      Uid: row.uid,
      Id: id,
      Name: row.name,
      Time: row.time,
      ItemId: row.itemId,
      ItemType: row.itemType,
      RankType: row.stars,
      GachaType: row.gachaType,
      poolName: azurPoolName(row.item, row.gachaType),
      pos,
    });
  }
  return [...groups.entries()].map(([uid, records]) => ({ game: 'azurpromilia', uid, records }));
}

function normalizeRecords(document, game, options = {}) {
  const fallbackUid = String(
    options.fallbackUid ||
      document.info?.uid ||
      document.info?.player_id ||
      (game === 'neverness' ? 'NTE' : '') ||
      ''
  ).trim();
  if (game === 'azurpromilia') return normalizeAzurRecords(document, fallbackUid);
  const groups = new Map();
  document.list.forEach((item, index) => {
    const uid = String(item.uid || item.player_id || fallbackUid || '').trim();
    if (!uid) return;
    const time = normalizeTime(item.time || item.gacha_ts || item.gachaTs);
    if (!time) return;
    const gachaType = mapGachaType(game, item);
    const itemId = String(item.item_id || item.itemId || item.charId || '');
    const name = String(item.name || item.item_name || item.charName || item.weaponName || '');
    const id = String(
      item.id ||
        item.record_id ||
        item.seqId ||
        `${time}|${gachaType}|${itemId}|${name}|${index}`
    );
    const record = {
      Uid: uid,
      Id: id,
      Name: name,
      Time: time,
      ItemId: itemId,
      ItemType: String(item.item_type || item.record_type || item.pool_type || item.poolType || ''),
      RankType: Number(item.rank_type || item.rarity) || 0,
      GachaType: gachaType,
    };
    if (!groups.has(uid)) groups.set(uid, []);
    groups.get(uid).push(record);
  });
  return [...groups.entries()].map(([uid, records]) => ({ game, uid, records }));
}

/*
 * 一次十连的 10 条记录 gachaTs 完全相同，接口是按 pos 降序（9→0）返回的，
 * 而真实抽卡顺序是 pos 升序。只按 Time 排会保留这个倒序，
 * 导致同一十连里「第几抽出货」全部算错（明日方舟的垫数就是这么错的）。
 * Id 形如 ak-<gachaTs>-<pos>-<charId>，从里面把 pos 抠出来。
 */
function recordPos(record) {
  const direct = Number(record && record.pos);
  if (Number.isFinite(direct)) return direct;
  const matched = /^ak-\d+-(\d+)-/.exec(String((record && record.Id) || ''));
  return matched ? Number(matched[1]) : NaN;
}

function mergeGroups(existing, incoming) {
  const map = new Map();
  for (const group of [...existing, ...incoming]) {
    if (!GAMES.has(group.game) || !group.uid) continue;
    const key = `${group.game}:${group.uid}`;
    if (!map.has(key)) map.set(key, { game: group.game, uid: String(group.uid), records: [] });
    const target = map.get(key);
    /*
     * 同一 Id 以后到的为准，而不是「已存在就跳过」。
     * 原来的跳过逻辑有个隐性 bug：同一批记录先以旧字段落过盘，
     * 之后代码升级给记录加了新字段（比如明日方舟的 up / isNew），
     * 重新同步时这些记录因为 Id 已存在被丢掉，字段永远补不上。
     */
    const index = new Map();
    for (let i = 0; i < target.records.length; i += 1) {
      index.set(String(target.records[i].Id || ''), i);
    }
    for (const record of group.records || []) {
      const id = String(record.Id || '');
      if (!id) continue;
      if (index.has(id)) {
        target.records[index.get(id)] = record;
        continue;
      }
      index.set(id, target.records.length);
      target.records.push(record);
    }
  }
  const groups = [...map.values()];
  for (const group of groups) {
    group.records.sort((a, b) => {
      const byTime = String(a.Time).localeCompare(String(b.Time));
      if (byTime !== 0) return byTime;
      /* 同一秒内按 pos 升序还原真实抽卡顺序，见 recordPos 注释 */
      const pa = recordPos(a);
      const pb = recordPos(b);
      if (Number.isFinite(pa) && Number.isFinite(pb) && pa !== pb) return pa - pb;
      return 0;
    });
    group.count = group.records.length;
  }
  return groups;
}

async function saveImportGroups(filePath, groups) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(
    filePath,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), groups }, null, 2),
    'utf8'
  );
}

async function importUigf({ filePath, userData, game, fallbackUid }) {
  const raw = await fsp.readFile(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('不是有效的 JSON 文件');
  }
  const document = unwrapDocument(parsed);
  if (!document.list.length) throw new Error('文件里没有抽卡记录（list 为空）');
  const detected = game && GAMES.has(game) ? game : detectGame(document, filePath);
  if (!detected) throw new Error('无法判断这是哪个游戏的抽卡记录，请选择游戏后再导入');
  const incoming = normalizeRecords(document, detected, { fallbackUid });
  if (!incoming.length) throw new Error('没有解析到带 UID 和时间的有效记录');
  const file = importsPath(userData);
  const existing = readImportGroups(file);
  const groups = mergeGroups(existing, incoming);
  await saveImportGroups(file, groups);
  return {
    ok: true,
    game: detected,
    imported: incoming.reduce((sum, group) => sum + group.records.length, 0),
    total: groups.reduce((sum, group) => sum + group.records.length, 0),
    uids: incoming.map((group) => group.uid),
  };
}

module.exports = {
  importsPath,
  readImportGroups,
  importUigf,
  detectGame,
  normalizeRecords,
  mergeGroups,
  saveImportGroups,
};
