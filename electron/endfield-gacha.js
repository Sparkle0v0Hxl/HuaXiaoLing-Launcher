'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { mergeGroups, saveImportGroups, readImportGroups, importsPath } = require('./gacha-import');

const LOG_PATHS = [
  ['hypergryph', 'AppData/LocalLow/Hypergryph/Endfield/sdklogs/HGWebview.log'],
  ['gryphline', 'AppData/LocalLow/Gryphline/Endfield/sdklogs/HGWebview.log'],
];

const CHAR_POOLS = [
  ['E_CharacterGachaPoolType_Special', '特许寻访'],
  ['E_CharacterGachaPoolType_Rerun', '重构寻访'],
  ['E_CharacterGachaPoolType_Joint', '辉光庆典'],
  ['E_CharacterGachaPoolType_Standard', '基础寻访'],
  ['E_CharacterGachaPoolType_Beginner', '启程寻访'],
];

/** 武器（申领）记录走 /api/record/weapon，池类型与角色不同。 */
const WEAPON_POOLS = [
  ['E_WeaponGachaPoolType_Special', '限定申领'],
  ['E_WeaponGachaPoolType_Standard', '常驻申领'],
  ['E_WeaponGachaPoolType_Rerun', '重构申领'],
];

/** 武器记录在界面里用 gacha_type 101+ 区分，不会和角色池混在一起。 */
const WEAPON_GACHA_TYPE_BASE = 100;

/*
 * 鹰角账号接口：和 ef-webview 抽卡接口是两套返回口径。
 *   抽卡接口 ef-webview 返回 `code`，账号/绑定接口返回 `status`。
 *   readTokenFromAccount 必须走账号接口，所以用独立的 accountJson + accountStatusOk，
 *   不能复用下面 getJson（它只认 code !== 0，会把 status 当成错误）。
 */
const ACCOUNT_API = 'https://as.hypergryph.com';
const BINDING_API = 'https://binding-api-account-prod.hypergryph.com';
/* 花筱灵启动器自身的 appCode，OAuth grant 用它。 */
const LAUNCHER_APP_CODE = 'be36d44aa36bfb5b';
/* 绑定列表里终末地的 appCode，用它定位终末地 uid。 */
const ENDFIELD_APP_CODE = 'endfield';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 鹰角账号记录的落盘位置：先查 userData，再查安装目录的 data 目录。 */
function hypergryphAccountsPath(userData) {
  const candidates = [];
  if (userData) {
    candidates.push(path.join(userData, 'hypergryph-accounts.json'));
  }
  try {
    const exeDir = path.dirname(process.execPath || '');
    if (exeDir) candidates.push(path.join(exeDir, 'data', 'hypergryph-accounts.json'));
  } catch {
    /* process.execPath 不可用时跳过 */
  }
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      /* 存在性检查失败就试下一个 */
    }
  }
  return candidates[0] || path.join(os.homedir(), 'hypergryph-accounts.json');
}

/** 账号接口统一请求：带 UA、20 秒超时，返回解析后的 JSON。 */
async function accountJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'user-agent': UA, ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`鹰角账号接口 HTTP ${response.status}`);
  return response.json();
}

/** 账号接口的成败判定：鹰角返回 `status`，兼容旧的 `code`。 */
function accountStatusOk(json) {
  return Boolean(json) && (json.status === 0 || json.code === 0);
}

/**
 * 从本地已登录的鹰角账号换终末地 u8_token。
 *
 * 游戏 SDK 2026-10-15 起不再在 HGWebview.log 里写 u8_token，日志这条路失效，
 * 改成用花筱灵自己存的鹰角账号走三步认证：
 *   1. OAuth grant 换 oauth token；
 *   2. binding_list 里找 appCode === 'endfield'，拿到终末地 uid；
 *   3. u8_token_by_uid 用终末地 uid 换 184 字符的 u8_token。
 *
 * 必须用终末地的 uid：用账号本身的方舟 uid 换出来的 token，
 * query_role_list 会报「区服角色不存在」，record/char 报 Token is invalid。
 */
async function readTokenFromAccount(userData) {
  const accountsFile = hypergryphAccountsPath(userData);
  let store;
  try {
    store = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
  } catch {
    throw new Error('本地没有鹰角账号记录');
  }
  const accounts = Array.isArray(store.accounts)
    ? store.accounts.filter((item) => item && item.token)
    : [];
  if (!accounts.length) throw new Error('本地没有鹰角账号记录');
  const activeId = typeof store.activeId === 'string' ? store.activeId : '';
  const account = accounts.find((item) => item.id === activeId) || accounts[0];
  const accountToken = String(account.token);

  const grant = await accountJson(`${ACCOUNT_API}/user/oauth2/v2/grant`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: accountToken, appCode: LAUNCHER_APP_CODE, type: 1 }),
  });
  if (!accountStatusOk(grant)) throw new Error('鹰角 OAuth 授权失败');
  const oauthToken = String(grant.data?.token || '');
  if (!oauthToken) throw new Error('OAuth 授权没有拿到 token');

  const binding = await accountJson(
    `${BINDING_API}/account/binding/v1/binding_list?token=${encodeURIComponent(oauthToken)}`
  );
  if (!accountStatusOk(binding)) throw new Error('读取绑定列表失败');
  const entries = (binding.data?.list || []).filter((item) => item && item.appCode);
  const endfieldEntry = entries.find((item) => item.appCode === ENDFIELD_APP_CODE);
  const endfieldUid =
    endfieldEntry && Array.isArray(endfieldEntry.bindingList)
      ? String(endfieldEntry.bindingList[0]?.uid || '')
      : '';
  if (!endfieldUid) throw new Error('这个鹰角账号下没有查到终末地的角色');

  const u8 = await accountJson(`${BINDING_API}/account/binding/v1/u8_token_by_uid`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: oauthToken, uid: endfieldUid }),
  });
  if (!accountStatusOk(u8)) throw new Error('换取终末地 U8 token 失败');
  const u8Token = String(u8.data?.token || '');
  if (!u8Token) throw new Error('没有拿到终末地 U8 token');

  return { provider: 'hypergryph', token: u8Token, serverId: '1', uid: endfieldUid };
}

/**
 * 抽卡接口的 gachaTs 现在有两类格式：
 *   - 纯数字：13 位是毫秒、10 位是秒，需要 +8 小时转北京时间；
 *   - ISO 串（含 T / -）：只做 T/Z 替换，原样保留。
 * 不归一化的话，纯数字会被前端 slice(0,10) 截出乱码。
 */
function normalizeGachaTime(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';
  if (/^\d+$/.test(raw)) {
    const num = Number(raw);
    let epoch;
    if (raw.length === 13) {
      // 毫秒
      epoch = num;
    } else if (raw.length === 10) {
      // 秒
      epoch = num * 1000;
    } else {
      return raw;
    }
    const date = new Date(epoch + 8 * 3600 * 1000);
    if (Number.isNaN(date.getTime())) return raw;
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
      ` ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
    );
  }
  return raw.replace('T', ' ').replace(/Z$/, '');
}

function readTokenFromLog() {
  for (const [provider, relative] of LOG_PATHS) {
    const file = path.join(os.homedir(), relative);
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/).reverse();
    for (const line of lines) {
      const match = line.match(/https:\/\/ef-webview\.(?:hypergryph|gryphline)\.com\/page\/gacha_[^\s]+/);
      if (!match) continue;
      try {
        const url = new URL(match[0]);
        const token = url.searchParams.get('u8_token');
        if (!token) continue;
        const serverId = url.searchParams.get('server') || url.searchParams.get('server_id') || '1';
        return { provider, token, serverId };
      } catch {
        /* next line */
      }
    }
  }
  return null;
}

async function getJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
    const response = await fetch(`https://u8.${auth.provider}.com/game/role/v1/query_role_list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
      body: JSON.stringify({ token: auth.token, serverId: auth.serverId }),
      signal: AbortSignal.timeout(20000),
    });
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
  const endpoint = isWeapon ? 'weapon' : 'char';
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
      `https://ef-webview.${auth.provider}.com/api/record/${endpoint}?${query.toString()}`
    );
    const list = json.data?.list || [];
    if (!list.length) break;
    for (const item of list) {
      if (String(item.kind || '').startsWith('gift')) continue;
      records.push({
        Id: String(item.seqId || ''),
        // 角色用 charName/charId，武器用 weaponName/weaponId；名字为空时交给图鉴补
        Name: String((isWeapon ? item.weaponName : item.charName) || ''),
        // gachaTs 可能是毫秒 epoch 字符串（如 "1795827645190"），必须归一化，
        // 否则前端按 slice(0,10) 截出来是一串数字乱码。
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
  if (!auth?.token) {
    // 游戏 SDK 在 2026-10-15 起不再把 u8_token 写进 HGWebview.log，日志这条
    // 路对新用户是死的。退而用花筱灵本地已登录的鹰角账号自动换终末地 u8_token，
    // 用户不需要任何额外操作。
    try {
      auth = await readTokenFromAccount(userData);
    } catch {
      /* 没登录鹰角账号 / 网络失败时忽略，交给下面统一报错 */
    }
  }
  if (!auth?.token) {
    throw new Error('没有找到终末地抽卡 Token。请先在游戏里打开一次抽卡记录页面，或确认花筱灵启动器已登录鹰角账号，再同步。');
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
      poolErrors.length ? `终末地抽卡同步失败：${poolErrors.join('；')}` : 'Token 可用，但最近没有可读取的终末地寻访记录'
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
