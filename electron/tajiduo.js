'use strict';

/**
 * 完美世界 · 塔吉多（异环官方社区）协议客户端。
 *
 * 登录链：
 *   1. user.laohu.com（老虎通行证手机验证码登录，AES-128-ECB + MD5 签名）→ { userId, token }
 *   2. bbs-api.tajiduo.com/usercenter/api/login → { accessToken, refreshToken, uid }
 *   3. 业务接口带 ds 签名与 authorization: accessToken；45 分钟或失效时用 refreshToken 自动续期。
 */

const crypto = require('node:crypto');

const LAOHU_BASE = 'https://user.laohu.com';
const LAOHU_APP_ID = '10550';
const LAOHU_APP_KEY = '89155cc4e8634ec5b1b6364013b23e3e';
const LAOHU_SDK_VERSION = '4.273.0';
const LAOHU_BID = 'com.pwrd.htassistant';
const LAOHU_VERSION_CODE = '12';
const LAOHU_UA = 'okhttp/4.9.0';

const TAJIDUO_BASE = 'https://bbs-api.tajiduo.com';
const TAJIDUO_USER_CENTER_APP_ID = '10551';
const TAJIDUO_APP_VERSION = '1.2.5';
const TAJIDUO_DS_SALT = 'pUds3dfMkl';
const TAJIDUO_UA = 'okhttp/4.12.0';
const GAME_ID_YIHUAN = '1289';
const COMMUNITY_ID_YIHUAN = '2';

const NONCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function makeDeviceId() {
  return `HT${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
}

function md5Hex(text) {
  return crypto.createHash('md5').update(String(text), 'utf8').digest('hex');
}

function aesEncrypt(plain, appKey = LAOHU_APP_KEY) {
  const key = Buffer.from(String(appKey).slice(-16), 'utf8');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return enc.toString('base64');
}

function laohuSign(params, appKey = LAOHU_APP_KEY) {
  const keys = Object.keys(params).sort();
  const raw = keys.map((k) => String(params[k] ?? '')).join('') + String(appKey);
  return md5Hex(raw);
}

function tajiduoDs(appVersion = TAJIDUO_APP_VERSION) {
  const ts = String(Math.floor(Date.now() / 1000));
  let nonce = '';
  const rnd = crypto.randomBytes(8);
  for (let i = 0; i < 8; i += 1) nonce += NONCE_CHARS[rnd[i] % NONCE_CHARS.length];
  const digest = md5Hex(`${ts}${nonce}${appVersion}${TAJIDUO_DS_SALT}`);
  return `${ts},${nonce},${digest}`;
}

function laohuCommonFields(deviceId, { useMillis = false } = {}) {
  const dev = String(deviceId || '').trim() || makeDeviceId();
  const ts = useMillis ? String(Date.now()) : String(Math.floor(Date.now() / 1000));
  const base = {
    appId: LAOHU_APP_ID,
    channelId: '1',
    deviceId: dev,
    deviceType: 'Pixel 6',
    deviceModel: 'Pixel 6',
    deviceName: 'Pixel 6',
    deviceSys: 'Android 14',
    adm: dev,
    idfa: '',
    sdkVersion: LAOHU_SDK_VERSION,
    bid: LAOHU_BID,
    t: ts,
  };
  if (useMillis) {
    base.version = LAOHU_VERSION_CODE;
    base.mac = '';
  } else {
    base.versionCode = LAOHU_VERSION_CODE;
    base.imei = '';
  }
  return base;
}

async function laohuPost(pathname, params, { keepEmpty = false } = {}) {
  const signed = { ...params };
  signed.sign = laohuSign(signed);
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(signed)) {
    if (v === undefined || v === null) continue;
    const s = String(v);
    if (!keepEmpty && s === '') continue;
    form.append(k, s);
  }
  try {
    const res = await fetch(`${LAOHU_BASE}${pathname}`, {
      method: 'POST',
      headers: {
        platform: 'android',
        'User-Agent': LAOHU_UA,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (!json || typeof json !== 'object') {
      return { ok: false, error: `老虎接口返回异常（HTTP ${res.status}）` };
    }
    if (json.code !== 0 && json.code !== '0') {
      return { ok: false, code: json.code, error: String(json.message || json.msg || `老虎接口错误（code ${json.code}）`) };
    }
    return { ok: true, data: json.result !== undefined && json.result !== null ? json.result : {} };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || '网络请求失败') };
  }
}

async function sendSmsCode(phone, deviceId) {
  const m = String(phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(m)) return { ok: false, error: '请输入正确的 11 位中国大陆手机号' };
  const dev = String(deviceId || '').trim() || makeDeviceId();
  const params = laohuCommonFields(dev, { useMillis: false });
  params.cellphone = m;
  params.areaCodeId = '1';
  params.type = '16';
  const res = await laohuPost('/m/newApi/sendPhoneCaptchaWithOutLogin', params);
  if (!res.ok) return res;
  return { ok: true, deviceId: dev, message: '短信验证码已发送，请注意查收' };
}

async function checkSmsCode(phone, code, deviceId) {
  const params = laohuCommonFields(deviceId, { useMillis: false });
  params.cellphone = String(phone || '').trim();
  params.captcha = String(code || '').trim();
  return laohuPost('/m/newApi/checkPhoneCaptchaWithOutLogin', params);
}

async function loginWithSms(phone, code, deviceId) {
  const m = String(phone || '').trim();
  const c = String(code || '').trim();
  if (!/^1[3-9]\d{9}$/.test(m)) return { ok: false, error: '手机号格式不正确' };
  if (!/^\d{4,8}$/.test(c)) return { ok: false, error: '请输入短信验证码' };
  const dev = String(deviceId || '').trim() || makeDeviceId();
  const ck = await checkSmsCode(m, c, dev);
  if (!ck.ok) return ck;
  const params = laohuCommonFields(dev, { useMillis: true });
  params.cellphone = aesEncrypt(m);
  params.captcha = aesEncrypt(c);
  params.areaCodeId = '1';
  params.type = '16';
  const res = await laohuPost('/openApi/sms/new/login', params, { keepEmpty: true });
  if (!res.ok) return res;
  const d = res.data || {};
  const userId = String(d.userId || '').trim();
  const token = String(d.token || '').trim();
  if (!userId || !token) {
    return { ok: false, error: '老虎登录未返回有效凭据' };
  }
  return { ok: true, userId, token, deviceId: dev };
}

async function tajiduoRequest(pathname, { method = 'GET', query = null, body = null, accessToken = '', deviceId = '', uid = '0' } = {}) {
  const dev = String(deviceId || '').trim() || makeDeviceId();
  let url = `${TAJIDUO_BASE}${pathname}`;
  if (query && typeof query === 'object') {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') qs.append(k, String(v));
    }
    const qstr = qs.toString();
    if (qstr) url += (url.includes('?') ? '&' : '?') + qstr;
  }
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': TAJIDUO_UA,
    platform: 'android',
    deviceid: dev,
    appversion: TAJIDUO_APP_VERSION,
    uid: String(uid || '0'),
    authorization: String(accessToken || ''),
    ds: tajiduoDs(TAJIDUO_APP_VERSION),
  };
  const init = {
    method,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  };
  if (body !== null && method !== 'GET') {
    const form = new URLSearchParams();
    if (body && typeof body === 'object') {
      for (const [k, v] of Object.entries(body)) {
        if (v !== undefined && v !== null) form.append(k, String(v));
      }
    }
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = form.toString();
  }
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (!json || typeof json !== 'object') {
      const tokenInvalid = res.status === 401 || res.status === 402 || res.status === 403;
      const errMsg = res.status === 402
        ? '塔吉多登录凭据无效或已过期（HTTP 402），请重新登录'
        : `塔吉多接口返回异常（HTTP ${res.status}）`;
      return { ok: false, status: res.status, tokenInvalid, error: errMsg };
    }
    const code = json.code;
    if (code !== 0 && code !== '0') {
      const msg = String(json.msg || json.message || `塔吉多接口错误（code ${code}）`);
      const numCode = Number(code);
      const tokenInvalid = res.status === 401 || res.status === 402 || numCode === 401 || numCode === 402 || numCode === 10001 || /token|登录|过期|未授权|失效/i.test(msg);
      return { ok: false, code, tokenInvalid, error: msg };
    }
    return { ok: true, data: json.data };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || '网络请求失败') };
  }
}

async function userCenterLogin(laohuToken, laohuUserId, deviceId) {
  const res = await tajiduoRequest('/usercenter/api/login', {
    method: 'POST',
    deviceId,
    body: {
      token: String(laohuToken),
      userIdentity: String(laohuUserId),
      appId: TAJIDUO_USER_CENTER_APP_ID,
    },
  });
  if (!res.ok) {
    return { ...res, error: `用户中心登录失败：${res.error || '未知错误'}` };
  }
  const d = res.data || {};
  const accessToken = String(d.accessToken || '').trim();
  const refreshToken = String(d.refreshToken || '').trim();
  const centerUid = String(d.uid || '').trim();
  if (!accessToken || !refreshToken || !centerUid) {
    return { ok: false, error: '塔吉多用户中心返回凭据不完整' };
  }
  return { ok: true, accessToken, refreshToken, centerUid };
}

async function refreshSession(refreshToken, deviceId, uid = '0') {
  const rt = String(refreshToken || '').trim();
  if (!rt) return { ok: false, tokenInvalid: true, error: '缺少 refreshToken' };
  const res = await tajiduoRequest('/usercenter/api/refreshToken', {
    method: 'POST',
    accessToken: rt,
    deviceId,
    uid: String(uid || '0'),
  });
  if (!res.ok) return res;
  const d = res.data || {};
  const accessToken = String(d.accessToken || '').trim();
  const nextRefresh = String(d.refreshToken || rt).trim();
  const centerUid = String(d.uid || '').trim();
  if (!accessToken) {
    return { ok: false, tokenInvalid: true, error: '刷新塔吉多会话失败' };
  }
  return { ok: true, accessToken, refreshToken: nextRefresh, centerUid };
}

async function getUserFullInfo(accessToken, deviceId, uid = '0') {
  const res = await tajiduoRequest('/usercenter/api/getUserFullInfo', {
    method: 'GET',
    accessToken,
    deviceId,
    uid: String(uid || '0'),
  });
  if (!res.ok) return res;
  const d = res.data || {};
  return {
    ok: true,
    uid: String(d.uid || d.userId || ''),
    nickname: String(d.nickname || d.userName || d.name || ''),
    avatarUrl: String(d.avatar || d.avatarUrl || d.headImg || ''),
    raw: d,
  };
}

function normalizeRoles(raw) {
  let list = [];
  let bindRoleId = '';
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    bindRoleId = String(raw.bindRole || raw.bindRoleId || '');
    if (Array.isArray(raw.roles)) list = raw.roles;
    else if (Array.isArray(raw.list)) list = raw.list;
  }
  return list
    .filter((r) => r && (r.roleId || r.roleid || r.id))
    .map((r, idx) => {
      const roleId = String(r.roleId || r.roleid || r.id || '');
      return {
        roleId,
        uid: roleId,
        roleName: String(r.roleName || r.rolename || r.nickname || r.name || `角色 ${roleId}`),
        serverId: String(r.serverId || r.serverid || ''),
        serverName: String(r.serverName || r.servername || '官服'),
        roleLevel: Number(r.lev || r.level || r.roleLevel || 0) || 0,
        isDefault: bindRoleId ? roleId === bindRoleId : idx === 0,
      };
    });
}

async function getGameRoles(accessToken, deviceId, gameId = GAME_ID_YIHUAN, uid = '0') {
  const res = await tajiduoRequest('/usercenter/api/v2/getGameRoles', {
    method: 'GET',
    query: { gameId },
    accessToken,
    deviceId,
    uid: String(uid || '0'),
  });
  if (!res.ok) return res;
  return { ok: true, roles: normalizeRoles(res.data) };
}

async function signInAll(accessToken, deviceId, roleId) {
  const msgs = [];
  let anyOk = false;
  let allAlready = true;

  // 1. 异环游戏每日签到
  if (roleId) {
    const gr = await tajiduoRequest('/apihub/awapi/sign', {
      method: 'POST',
      body: { roleId: String(roleId), gameId: GAME_ID_YIHUAN },
      accessToken,
      deviceId,
    });
    if (gr.ok) {
      anyOk = true;
      allAlready = false;
      msgs.push('异环游戏签到成功');
    } else if (/已签到|重复|already/i.test(String(gr.error || ''))) {
      anyOk = true;
      msgs.push('异环游戏今日已签');
    } else {
      msgs.push(`游戏签到：${gr.error || '失败'}`);
      if (gr.tokenInvalid) return gr;
    }
  }

  // 2. 塔吉多异环社区每日签到
  const st = await tajiduoRequest('/apihub/api/getSignState', {
    method: 'GET',
    query: { communityId: COMMUNITY_ID_YIHUAN },
    accessToken,
    deviceId,
  });
  if (st.ok && st.data === true) {
    anyOk = true;
    msgs.push('塔吉多社区今日已签');
  } else {
    const cr = await tajiduoRequest('/apihub/api/signin', {
      method: 'POST',
      body: { communityId: COMMUNITY_ID_YIHUAN },
      accessToken,
      deviceId,
    });
    if (cr.ok) {
      anyOk = true;
      allAlready = false;
      msgs.push('塔吉多社区签到成功');
    } else if (/已签到|重复|already/i.test(String(cr.error || ''))) {
      anyOk = true;
      msgs.push('塔吉多社区今日已签');
    } else if (cr.tokenInvalid) {
      return cr;
    }
  }

  return {
    ok: anyOk,
    already: anyOk && allAlready,
    message: msgs.join(' · ') || '签到完成',
  };
}

async function fetchRoleHome(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/roleHome', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

async function fetchRoleCharacters(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/characters', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

async function fetchAreaProgress(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/areaProgress', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

async function fetchAchieveProgress(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/achieveProgress', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

async function fetchRealestate(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/realestate', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

async function fetchVehicles(accessToken, deviceId, roleId) {
  return tajiduoRequest('/apihub/awapi/yh/vehicles', {
    method: 'GET',
    query: { roleId: String(roleId) },
    accessToken,
    deviceId,
  });
}

function normalizeExploreView(areasRaw, achieveRaw, homeRaw, role = {}) {
  const areas = Array.isArray(areasRaw) ? areasRaw : (Array.isArray(homeRaw?.areaProgress) ? homeRaw.areaProgress : []);
  const ach = (achieveRaw && typeof achieveRaw === 'object') ? achieveRaw : (homeRaw?.achieveProgress || {});
  const areaList = areas.map((a) => {
    const progress = Number(a?.progress) || 0;
    const total = Number(a?.total) || 0;
    const pct = total > 0 ? Math.min(100, Math.round((progress / total) * 100)) : 0;
    const details = (Array.isArray(a?.detail) ? a.detail : []).map((d) => ({
      id: String(d?.id || ''),
      name: String(d?.name || ''),
      progress: d?.progress === null || d?.progress === undefined ? null : Number(d.progress) || 0,
      total: Number(d?.total) || 0,
    }));
    return { id: String(a?.id || ''), name: String(a?.name || '区域'), progress, total, pct, details };
  });
  const achCats = (Array.isArray(ach?.detail) ? ach.detail : []).map((c) => ({
    id: String(c?.id || ''),
    name: String(c?.name || ''),
    progress: Number(c?.progress) || 0,
    total: Number(c?.total) || 0,
  }));
  return {
    kind: 'nte-explore',
    title: '海特洛市 · 探索与成就',
    roleName: String(homeRaw?.rolename || role.roleName || ''),
    roleId: String(homeRaw?.roleid || role.roleId || ''),
    level: Number(homeRaw?.lev || role.roleLevel || 0) || 0,
    worldLevel: Number(homeRaw?.worldlevel || 0) || 0,
    tycoonLevel: Number(homeRaw?.tycoonLevel || 0) || 0,
    loginDays: Number(homeRaw?.roleloginDays || 0) || 0,
    charCount: Number(homeRaw?.charidCnt || 0) || 0,
    achieve: {
      done: Number(ach?.achievementCnt) || 0,
      total: Number(ach?.total) || 0,
      gold: Number(ach?.goldUmdCnt) || 0,
      silver: Number(ach?.silverUmdCnt) || 0,
      bronze: Number(ach?.bronzeUmdCnt) || 0,
      categories: achCats,
    },
    areas: areaList,
  };
}

function normalizeAssetsView(housesRaw, vehiclesRaw, homeRaw, role = {}) {
  const houseListRaw = Array.isArray(housesRaw)
    ? housesRaw
    : (Array.isArray(housesRaw?.detail) ? housesRaw.detail : []);
  const houses = houseListRaw.map((h) => ({
    id: String(h?.id || ''),
    name: String(h?.name || '房产'),
    own: Boolean(h?.own),
    furnitureOwn: (Array.isArray(h?.fdetail) ? h.fdetail : []).filter((f) => f && f.own).length,
    furnitureTotal: Array.isArray(h?.fdetail) ? h.fdetail.length : 0,
  }));
  const vehRaw = (vehiclesRaw && typeof vehiclesRaw === 'object') ? vehiclesRaw : {};
  const vehicles = (Array.isArray(vehRaw.detail) ? vehRaw.detail : []).map((v) => ({
    id: String(v?.id || ''),
    name: String(v?.name || '载具'),
    own: Boolean(v?.own),
    stats: (Array.isArray(v?.base) ? v.base : []).slice(0, 4).map((s) => ({
      name: String(s?.name || ''),
      value: String(s?.value || ''),
    })),
  }));
  return {
    kind: 'nte-assets',
    title: '海特洛市 · 房产与载具',
    roleName: String(homeRaw?.rolename || role.roleName || ''),
    roleId: String(homeRaw?.roleid || role.roleId || ''),
    houseOwn: houses.filter((h) => h.own).length || Number(homeRaw?.realestate?.ownCnt) || 0,
    houseTotal: houses.length || Number(homeRaw?.realestate?.total) || 0,
    vehicleOwn: vehicles.filter((v) => v.own).length || Number(vehRaw.ownCnt || homeRaw?.vehicle?.ownCnt) || 0,
    vehicleTotal: vehicles.length || Number(homeRaw?.vehicle?.total) || 0,
    houses,
    vehicles,
  };
}

module.exports = {
  LAOHU_BASE,
  TAJIDUO_BASE,
  GAME_ID_YIHUAN,
  COMMUNITY_ID_YIHUAN,
  makeDeviceId,
  sendSmsCode,
  loginWithSms,
  userCenterLogin,
  refreshSession,
  getUserFullInfo,
  getGameRoles,
  signInAll,
  fetchRoleHome,
  fetchRoleCharacters,
  fetchAreaProgress,
  fetchAchieveProgress,
  fetchRealestate,
  fetchVehicles,
  normalizeExploreView,
  normalizeAssetsView,
};
