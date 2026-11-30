'use strict';

/**
 * endfield/gacha.js —— 终末地抽卡记录同步编排
 * =============================================
 *
 * 只负责「拿到凭据后，把各池记录拉下来并落盘」这一层。
 * 池列表、接口地址来自 ./config，凭据获取来自 ./account。
 *
 * 需要改时：
 *   - 新增 / 调整卡池、接口搬迁 → 改 ./config.js
 *   - 日志格式、账号换 token 的链路变了 → 改 ./account.js
 *   - 只有同步编排、字段映射、分页逻辑变了 → 才改本文件
 */

const {
  CHAR_POOLS,
  WEAPON_POOLS,
  WEAPON_GACHA_TYPE_BASE,
  UA,
  RECORD_CHAR_PATH,
  RECORD_WEAPON_PATH,
  ROLE_QUERY_PATH,
} = require('./config');
const { readTokenFromLog, readTokenFromAccount } = require('./account');
const {
  mergeGroups,
  saveImportGroups,
  readImportGroups,
  importsPath,
} = require('../gacha-import');

/** gachaTs 从接口拿到的可能是毫秒 epoch 字符串，统一转成 'YYYY-MM-DD HH:mm:ss'（北京时间）。 */
function normalizeGachaTime(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  // 已经是 'YYYY-MM-DD HH:mm:ss' / ISO 字符串：保持原样（只把 T 换成空格、去掉 Z）
  if (/[T\-]/.test(raw)) return raw.replace('T', ' ').replace(/Z$/, '');
  // 纯数字：毫秒 epoch；13 位按毫秒，10 位按秒
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    const ms = raw.length >= 13 ? n : n * 1000;
    const d = new Date(ms + 8 * 3600 * 1000); // 转成北京时间
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().replace('T', ' ').slice(0, 19);
    }
  }
  return raw;
}

async function getJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'user-agent': UA,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`终末地接口 HTTP ${response.status}`);
  const json = await response.json();
  if (json.code !== 0) throw new Error(json.msg || `终末地接口错误 ${json.code}`);
  return json;
}

async function queryUid(auth) {
  try {
    const response = await fetch(
      `https://u8.${auth.provider}.com${ROLE_QUERY_PATH}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
        body: JSON.stringify({ token: auth.token, serverId: auth.serverId }),
        signal: AbortSignal.timeout(20000),
      }
    );
    const json = await response.json();
    if (json?.status === 0 && json.data?.uid) {
      return {
        uid: String(json.data.uid),
        roleId: String(json.data.roles?.[0]?.roleId || ''),
      };
    }
  } catch {
    /* fall through */
  }
  return { uid: auth.uid ? String(auth.uid) : `endfield-${auth.serverId}`, roleId: '' };
}

async function fetchPool(auth, type, poolName, index, mode = 'char') {
  const records = [];
  const isWeapon = mode === 'weapon';
  const endpoint = isWeapon ? RECORD_WEAPON_PATH : RECORD_CHAR_PATH;
  let seqId = '';
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({
      lang: 'zh-cn',
      token: auth.token,
      server_id: auth.serverId,
      pool_type: type,
    });
    if (seqId) query.set('seq_id', seqId);
    const json = await getJson(
      `https://ef-webview.${auth.provider}.com${endpoint}?${query.toString()}`
    );
    const list = json.data?.list || [];
    if (!list.length) break;
    for (const item of list) {
      if (String(item.kind || '').startsWith('gift')) continue;
      records.push({
        Id: String(item.seqId || ''),
        // 接口按 seqId 降序返回，同一十连（gachaTs 相同）内部也是后抽的在前。
        // gacha-import.js 的 mergeGroups 在同一 Time 内按 pos 升序还原真实抽卡顺序，
        // 终末地记录没有 ak-<ts>-<pos>-<id> 这种 Id，recordPos 兜底取不到，
        // 这里直接把 seqId 作为 pos：同十连内 seqId 升序就是真实抽卡顺序。
        pos: Number(item.seqId) || 0,
        // 角色用 charName/charId，武器用 weaponName/weaponId；名字为空时交给图鉴补
        Name: String((isWeapon ? item.weaponName : item.charName) || ''),
        Time: normalizeGachaTime(item.gachaTs),
        ItemId: String((isWeapon ? item.weaponId : item.charId) || ''),
        ItemType: isWeapon ? 'weapon' : String(item.poolType || type),
        RankType: Number(item.rarity) || 0,
        GachaType: isWeapon ? WEAPON_GACHA_TYPE_BASE + index + 1 : index + 1,
        poolName,
      });
    }
    if (!json.data?.hasMore) break;
    seqId = String(list[list.length - 1]?.seqId || '');
    if (!seqId) break;
  }
  return records;
}

async function syncEndfieldGacha({ userData, auth: providedAuth }) {
  let auth = providedAuth && providedAuth.token ? providedAuth : readTokenFromLog();
  // 日志凭据失效（10-15 SDK 更新后日志不再写 token）时，用鹰角账号重新换一个
  if (!auth || !auth.token) {
    try {
      auth = await readTokenFromAccount(userData);
    } catch {
      auth = null;
    }
  }
  if (!auth) {
    throw new Error(
      '没有找到终末地抽卡 Token。请确认花筱灵启动器里已登录鹰角账号，或在游戏里打开一次抽卡记录页面。'
    );
  }
  const { uid } = await queryUid(auth);
  const all = [];
  const poolErrors = [];
  for (let index = 0; index < CHAR_POOLS.length; index += 1) {
    const [type, poolName] = CHAR_POOLS[index];
    try {
      const records = await fetchPool(auth, type, poolName, index, 'char');
      all.push(...records);
    } catch (error) {
      poolErrors.push(`${poolName}: ${error.message}`);
    }
  }
  // 武器池单独拉；没有权限或没有记录时静默跳过，不影响角色同步
  for (let index = 0; index < WEAPON_POOLS.length; index += 1) {
    const [type, poolName] = WEAPON_POOLS[index];
    try {
      const records = await fetchPool(auth, type, poolName, index, 'weapon');
      all.push(...records);
    } catch (error) {
      poolErrors.push(`${poolName}: ${error.message}`);
    }
  }
  const rows = all
    .filter((row) => row.Id && row.Time)
    .map((row) => ({ Uid: uid, ...row }));
  if (!rows.length) {
    throw new Error(
      poolErrors.length
        ? `终末地抽卡同步失败：${poolErrors.join('；')}`
        : 'Token 可用，但最近没有可读取的终末地寻访记录'
    );
  }
  const groups = mergeGroups(readImportGroups(importsPath(userData)), [
    { game: 'endfield', uid, records: rows },
  ]);
  await saveImportGroups(importsPath(userData), groups);
  return { ok: true, game: 'endfield', uid, imported: rows.length };
}

module.exports = {
  syncEndfieldGacha,
  readTokenFromLog,
  readTokenFromAccount,
  normalizeGachaTime,
};
