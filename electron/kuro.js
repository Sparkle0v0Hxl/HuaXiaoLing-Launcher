'use strict';

/**
 * 库街区（KuroBBS）官方 API 客户端 —— 鸣潮（gameId = 3）。
 *
 * 鉴权与请求头口径对齐 2026 实测协议（core_kuro / XutheringWavesUID）：
 *   · 公共头：source (ios / h5), User-Agent, devCode (did), version (4.0.0), Content-Type: application/x-www-form-urlencoded
 *   · 角色列表 / 便笺 / 签到：需要 token + did（及可选 b-at）
 *   · roleBox/akiBox/*（角色列表、角色详情、逆境深塔、冥歌海墟）：需要 b-at（由 /aki/roleBox/requestToken 换取）+ did
 *   · 错误码：code === 0 || code === 200 为成功；220 = token 过期；10903 = b-at 过期（自动重换并重试一次）；270 = 环境风控
 */

const crypto = require('node:crypto');

const MAIN_URL = 'https://api.kurobbs.com';
const WAVES_GAME_ID = 3;
const KURO_VERSION = '4.0.0';
const SERVER_ID_CN = '76402e5b20be2c39f095a152090afddc';
const NET_SERVER_ID_MAP = {
  5: '591d6af3a3090d8ea00d8f86cf6d7501',
  6: '6eb2a235b30d05efd77bedb5cf60999e',
  7: '86d52186155b148b5c138ceb41be9650',
  8: '919752ae5ea09c1ced910dd668a63ffb',
  9: '10cd7254d57e58ae560b15d51e34b4c',
};
const IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)  KuroGameBox/4.0.0';

function randomDid() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().toUpperCase()
    : crypto.randomBytes(16).toString('hex').toUpperCase();
}

let cachedPublicIp = '';
let cachedPublicIpAt = 0;
async function getPublicIp() {
  if (cachedPublicIp && Date.now() - cachedPublicIpAt < 30 * 60 * 1000) {
    return cachedPublicIp;
  }
  const endpoints = [
    'https://myip.ipip.net/',
    'https://api.ipify.org/?format=text',
  ];
  for (const url of endpoints) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      const txt = await res.text();
      const m = txt.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      if (m) {
        cachedPublicIp = m[1];
        cachedPublicIpAt = Date.now();
        return cachedPublicIp;
      }
    } catch { /* try next */ }
  }
  return cachedPublicIp || '127.0.0.1';
}

function serverIdOf(roleId, explicitServerId) {
  const exp = String(explicitServerId || '').trim();
  if (exp) return exp;
  const uid = String(roleId || '').trim();
  if (uid.length >= 9) {
    const first = Number(uid[0]);
    if (NET_SERVER_ID_MAP[first]) return NET_SERVER_ID_MAP[first];
  }
  return SERVER_ID_CN;
}

function decodeJwtUserId(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length < 2) return '';
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const parsed = JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
    const uid = parsed && (parsed.userId ?? parsed.uid ?? parsed.id);
    return uid != null ? String(uid) : '';
  } catch {
    return '';
  }
}

function parseKuroData(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return raw;
      }
    }
  }
  return raw;
}

async function kuroPost(pathname, formObj = {}, opts = {}) {
  const source = String(opts.source || 'ios');
  const did = String(opts.did || '').trim() || randomDid();
  const headers = {
    source,
    'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
    'User-Agent': IOS_UA,
    Accept: 'application/json, text/plain, */*',
  };
  if (opts.emptyDevcode) {
    headers.devcode = '';
  } else if (opts.useDidAsDevCode) {
    headers.devCode = did;
  } else {
    const ip = await getPublicIp();
    headers.devCode = `${ip}, ${IOS_UA}`;
  }
  if (opts.withVersion) headers.version = KURO_VERSION;
  if (opts.token) headers.token = String(opts.token);
  if (opts.sendDid) headers.did = did;
  if (opts.bat !== undefined) headers['b-at'] = String(opts.bat || '');
  if (opts.extraHeaders && typeof opts.extraHeaders === 'object') {
    Object.assign(headers, opts.extraHeaders);
  }

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(formObj || {})) {
    if (v !== undefined && v !== null) body.set(k, String(v));
  }

  const url = `${MAIN_URL}${pathname}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 15000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: body.toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      return {
        ok: false,
        status: res.status,
        code: -1,
        error: `库街区返回了非 JSON 响应（HTTP ${res.status}）`,
        url,
      };
    }
    const code = Number(json && json.code);
    const ok = code === 0 || code === 200;
    const msg = String((json && (json.msg || json.message)) || '');
    const data = parseKuroData(json && json.data);
    if (!ok) {
      return {
        ok: false,
        status: res.status,
        code,
        data,
        tokenInvalid: code === 220,
        batInvalid: code === 10903,
        dangerEnv: code === 270,
        error: code === 220
          ? '当前库街区登录凭证已失效（网页版登录不支持鸣潮工具箱），请点下方使用「手机验证码登录」重新登录'
          : code === 10901
            ? '当前登录凭证无权访问鸣潮工具箱（10901），请使用「手机验证码登录」重新登录库街区'
            : code === 10903
              ? '库街区数据令牌已失效，正在尝试刷新'
              : code === 130
                ? '短信验证码错误，请核对后重新输入'
                : code === 132
                  ? '短信验证码已过期，请重新获取'
                  : code === 270
                    ? '当前网络环境触发库街区风控，请稍后重试'
                    : (msg || `库街区接口返回错误（code ${code}）`),
        url,
      };
    }
    return { ok: true, status: res.status, code, msg, data, url };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      code: -999,
      error: error && error.name === 'AbortError' ? '连接库街区超时，请检查网络' : String((error && error.message) || error),
      url,
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeRoles(rawList, fallbackUserId = '') {
  const arr = Array.isArray(rawList) ? rawList : [];
  const out = [];
  const seen = new Set();
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    const roleId = String(r.roleId || r.uid || '').trim();
    if (!roleId || seen.has(roleId)) continue;
    seen.add(roleId);
    out.push({
      roleId,
      uid: roleId,
      serverId: serverIdOf(roleId, r.serverId),
      serverName: String(r.serverName || '鸣潮官服').trim(),
      roleName: String(r.roleName || r.nickname || `漂泊者 ${roleId.slice(-4)}`).trim(),
      nickname: String(r.roleName || r.nickname || `漂泊者 ${roleId.slice(-4)}`).trim(),
      roleLevel: Number(r.roleLevel || r.level) || 0,
      gameId: Number(r.gameId) || WAVES_GAME_ID,
      userId: String(r.userId || fallbackUserId || '').trim(),
      isDefault: Boolean(r.isDefault),
    });
  }
  return out;
}

async function fetchRoleList(token, did) {
  const fallbackUid = decodeJwtUserId(token);
  let lastErr = null;
  for (const source of ['ios', 'h5']) {
    const r1 = await kuroPost('/gamer/role/list', { gameId: WAVES_GAME_ID }, {
      token, did, source, useDidAsDevCode: true, sendDid: false,
    });
    if (r1.ok) {
      const roles = normalizeRoles(r1.data, fallbackUid);
      if (roles.length) return { ok: true, roles, source: 'ios' };
    } else {
      lastErr = r1;
      if (r1.tokenInvalid) return { ok: false, tokenInvalid: true, error: r1.error, code: r1.code };
    }
    const r2 = await kuroPost('/user/role/findRoleList', { gameId: WAVES_GAME_ID }, {
      token, did, source, sendDid: true,
    });
    if (r2.ok) {
      const roles = normalizeRoles(r2.data, fallbackUid);
      if (roles.length) return { ok: true, roles, source: 'ios' };
      return { ok: true, roles: [], source: 'ios' };
    } else {
      lastErr = r2;
      if (r2.tokenInvalid) return { ok: false, tokenInvalid: true, error: r2.error, code: r2.code };
    }
  }
  return lastErr || { ok: false, error: '未能读取库街区绑定的鸣潮角色列表' };
}

async function requestBatToken(roleId, serverId, token, did) {
  const sid = serverIdOf(roleId, serverId);
  const res = await kuroPost(
    '/aki/roleBox/requestToken',
    { serverId: sid, roleId: String(roleId) },
    { token, did, bat: '', source: 'ios', sendDid: true }
  );
  if (!res.ok) return res;
  const accessToken = String((res.data && res.data.accessToken) || '').trim();
  if (!accessToken) {
    return { ok: false, error: '库街区未返回有效的数据令牌（b-at）' };
  }
  return { ok: true, bat: accessToken };
}

async function refreshRoleBox(roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/refreshData',
    { gameId: WAVES_GAME_ID, serverId: serverIdOf(roleId, serverId), roleId: String(roleId) },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function fetchDailyNote(roleId, serverId, token, bat, did) {
  return kuroPost(
    '/gamer/widget/game3/getData',
    {
      type: '2',
      sizeType: '1',
      gameId: WAVES_GAME_ID,
      serverId: serverIdOf(roleId, serverId),
      roleId: String(roleId),
    },
    { token, did, bat: bat || '', source: 'ios', sendDid: true }
  );
}

async function fetchBaseData(roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/baseData',
    { gameId: WAVES_GAME_ID, serverId: serverIdOf(roleId, serverId), roleId: String(roleId) },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function fetchRoleData(roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/roleData',
    { gameId: WAVES_GAME_ID, serverId: serverIdOf(roleId, serverId), roleId: String(roleId) },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function fetchRoleDetail(charId, roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/getRoleDetail',
    {
      gameId: WAVES_GAME_ID,
      serverId: serverIdOf(roleId, serverId),
      roleId: String(roleId),
      channelId: '19',
      countryCode: '1',
      id: String(charId),
    },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function fetchTowerDetail(roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/towerDataDetail',
    { gameId: WAVES_GAME_ID, serverId: serverIdOf(roleId, serverId), roleId: String(roleId) },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function fetchSlashDetail(roleId, serverId, bat, did) {
  return kuroPost(
    '/aki/roleBox/akiBox/slashDetail',
    { gameId: WAVES_GAME_ID, serverId: serverIdOf(roleId, serverId), roleId: String(roleId) },
    { did, bat, source: 'ios', sendDid: true }
  );
}

async function signIn(roleId, serverId, userId, token, bat, did) {
  const now = new Date();
  const reqMonth = String(now.getMonth() + 1).padStart(2, '0');
  const sid = serverIdOf(roleId, serverId);
  const uid = String(userId || decodeJwtUserId(token) || '');
  const res = await kuroPost(
    '/encourage/signIn/v2',
    {
      gameId: WAVES_GAME_ID,
      serverId: sid,
      roleId: String(roleId),
      userId: uid,
      reqMonth,
    },
    { token, did, bat: bat || '', source: 'ios', sendDid: true, emptyDevcode: true }
  );
  if (res.ok) {
    return { ok: true, already: false, message: '库街区鸣潮每日签到成功', data: res.data };
  }
  const msg = String(res.error || '');
  if (/已签到|请勿重复|重复签到|1511/.test(msg) || Number(res.code) === 1511) {
    return { ok: true, already: true, message: '今日已完成库街区签到', data: res.data };
  }
  return res;
}

function normalizeTowerView(raw, role = {}) {
  const d = (raw && typeof raw === 'object') ? raw : {};
  const diffs = Array.isArray(d.difficultyList) ? d.difficultyList : [];
  const primaryDiff = diffs.find((x) => Number(x && x.difficulty) === 3) || diffs[diffs.length - 1] || null;
  const areas = primaryDiff && Array.isArray(primaryDiff.towerAreaList) ? primaryDiff.towerAreaList : [];
  let totalStar = 0;
  let totalMax = 0;
  const areaList = areas.map((a) => {
    const star = Number(a && a.star) || 0;
    const maxStar = Number(a && a.maxStar) || 0;
    totalStar += star;
    totalMax += maxStar;
    const floors = (Array.isArray(a && a.floorList) ? a.floorList : []).map((fl) => ({
      floor: Number(fl && fl.floor) || 0,
      star: Number(fl && fl.star) || 0,
      roles: (Array.isArray(fl && fl.roleList) ? fl.roleList : []).map((r) => ({
        roleId: String((r && r.roleId) || ''),
        icon: String((r && r.iconUrl) || ''),
      })),
    }));
    return {
      areaId: Number(a && a.areaId) || 0,
      areaName: String((a && a.areaName) || '境域'),
      star,
      maxStar,
      floors,
    };
  });
  return {
    kind: 'wuwa-tower',
    title: '逆境深塔',
    difficultyName: String((primaryDiff && primaryDiff.difficultyName) || '深境区'),
    isUnlock: Boolean(d.isUnlock),
    seasonEndTime: Number(d.seasonEndTime) || 0,
    totalStar,
    totalMax,
    roleName: String((role && (role.roleName || role.nickname)) || ''),
    roleId: String((role && (role.roleId || role.uid)) || ''),
    areas: areaList,
  };
}

function normalizeSlashView(raw, role = {}) {
  const d = (raw && typeof raw === 'object') ? raw : {};
  const diffs = Array.isArray(d.difficultyList) ? d.difficultyList : [];
  const list = diffs.map((df) => ({
    difficulty: Number(df && df.difficulty) || 0,
    difficultyName: String((df && df.difficultyName) || '冥歌海墟'),
    allScore: Number(df && df.allScore) || 0,
    maxScore: Number(df && df.maxScore) || 0,
    challenges: (Array.isArray(df && df.challengeList) ? df.challengeList : []).map((ch) => ({
      challengeId: Number(ch && ch.challengeId) || 0,
      challengeName: String((ch && ch.challengeName) || ''),
      score: Number(ch && ch.score) || 0,
      rank: String((ch && ch.rank) || ''),
      halves: (Array.isArray(ch && ch.halfList) ? ch.halfList : []).filter(Boolean).map((h) => ({
        score: Number(h && h.score) || 0,
        buffName: String((h && h.buffName) || ''),
        buffIcon: String((h && h.buffIcon) || ''),
        roles: (Array.isArray(h && h.roleList) ? h.roleList : []).map((r) => ({
          roleId: String((r && r.roleId) || ''),
          icon: String((r && r.iconUrl) || ''),
        })),
      })),
    })),
  }));
  return {
    kind: 'wuwa-slash',
    title: '冥歌海墟',
    isUnlock: Boolean(d.isUnlock),
    seasonEndTime: Number(d.seasonEndTime) || 0,
    roleName: String((role && (role.roleName || role.nickname)) || ''),
    roleId: String((role && (role.roleId || role.uid)) || ''),
    difficulties: list,
  };
}

async function sendSmsCode(mobile, geeTestData, did) {
  const m = String(mobile || '').trim();
  if (!/^1[3-9]\d{9}$/.test(m)) {
    return { ok: false, error: '请输入正确的 11 位中国大陆手机号' };
  }
  const gt = typeof geeTestData === 'string' ? geeTestData : JSON.stringify(geeTestData || {});
  const dev = String(did || '').trim() || randomDid().replace(/-/g, '');
  const res = await kuroPost(
    '/user/getSmsCodeForH5',
    { mobile: m, geeTestData: gt },
    { source: 'h5', useDidAsDevCode: true, did: dev, sendDid: false, extraHeaders: { devcode: dev } }
  );
  if (!res.ok) return res;
  return { ok: true, message: '短信验证码已发送，请注意查收' };
}

async function loginWithSms(mobile, code, did) {
  const m = String(mobile || '').trim();
  const c = String(code || '').trim();
  if (!/^1[3-9]\d{9}$/.test(m)) return { ok: false, error: '手机号格式不正确' };
  if (!/^\d{4,8}$/.test(c)) return { ok: false, error: '请输入 6 位短信验证码' };
  const usedDid = String(did || '').trim() || randomDid();
  const res = await kuroPost(
    '/user/sdkLogin',
    { mobile: m, code: c, devCode: usedDid },
    { source: 'ios', did: usedDid, sendDid: false }
  );
  if (!res.ok) return res;
  const d = res.data && typeof res.data === 'object' ? res.data : null;
  const token = String((d && d.token) || '').trim();
  if (!token) {
    return { ok: false, error: '登录未返回有效 Token，请确认该手机号已注册库街区并绑定鸣潮角色' };
  }
  const userId = String((d && d.userId) || decodeJwtUserId(token) || '');
  return { ok: true, token, userId, did: usedDid };
}

module.exports = {
  MAIN_URL,
  WAVES_GAME_ID,
  KURO_VERSION,
  SERVER_ID_CN,
  NET_SERVER_ID_MAP,
  randomDid,
  serverIdOf,
  decodeJwtUserId,
  kuroPost,
  sendSmsCode,
  loginWithSms,
  fetchRoleList,
  requestBatToken,
  refreshRoleBox,
  fetchDailyNote,
  fetchBaseData,
  fetchRoleData,
  fetchRoleDetail,
  fetchTowerDetail,
  fetchSlashDetail,
  signIn,
  normalizeTowerView,
  normalizeSlashView,
};
