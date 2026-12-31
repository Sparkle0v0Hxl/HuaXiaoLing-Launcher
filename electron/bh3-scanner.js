'use strict';

/**
 * 崩坏3 多渠道桌面扫码登录协议引擎（纯 Node，无 Electron UI 依赖，便于单测）。
 *
 * 支持协议：
 *   1. 官服（米哈游通行证）：
 *      - PandaScanQRCode (api-sdk.mihoyo.com/<biz>/combo/panda/qrcode/scan)
 *      - Passport scanQRLogin / confirmQRLogin (passport-api.mihoyo.com)
 *      - 除崩坏3外，亦兼容原神 / 星穹铁道 / 绝区零 / 星布谷地 PC 端登录二维码。
 *   2. B服（哔哩哔哩渠道 · channel_id=14）：
 *      - B站 Game SDK RSA 加密登录 + 极验 v3 滑块验证 (line1-sdk-center-login-sh.biligame.net)
 *      - MiHoYo combo/granter/login/v2/login (HMAC-SHA256)
 *      - 实时 B服 OA dispatch 拉取 + 本地缓存兜底
 *      - bh3_cn/combo/panda/qrcode/scan & confirm
 *   3. 自定义渠道 Combo 凭据（高级用户扩展）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('./qrcode-lib');

/* ------------------------------------------------------------------ */
/* 常量与游戏映射                                                       */
/* ------------------------------------------------------------------ */

const API_SDK = 'https://api-sdk.mihoyo.com';
const PASSPORT_HOST = 'https://passport-api.mihoyo.com';
const MYS_USERINFO_URL = 'https://bbs-api.miyoushe.com/user/api/getUserFullInfo';

const PASS_SALT = 'JwYDpKvLj6MrMqqYU6jTKF17KNO2PXoS';
const PASSPORT_APP_ID = 'bll8iq97cem8';
const PASSPORT_APP_VERSION = '2.70.1';
const PASSPORT_UA = 'okhttp/4.8.0';

const BH3_COMBO_KEY = '0ebc517adb1b62c6b408df153331f9aa';
const BH3_DEFAULT_DEVICE = '0000000000000000';
const BH3_BILI_OA_URL = 'https://api.v6qbb.cloud/get_bh3_bilibili_oa';

const BILI_SDK_HOST = 'https://line1-sdk-center-login-sh.biligame.net';
const BILI_SIGN_SALT = 'dbf8f1b4496f430b8a3c0f436a35b931';

const GAME_MAP_BY_BIZ = {
  bh3_cn: { appId: 1, bizKey: 'bh3_cn', gameName: '崩坏3' },
  hk4e_cn: { appId: 4, bizKey: 'hk4e_cn', gameName: '原神' },
  hkrpg_cn: { appId: 8, bizKey: 'hkrpg_cn', gameName: '崩坏：星穹铁道' },
  nap_cn: { appId: 12, bizKey: 'nap_cn', gameName: '绝区零' },
  hyg_cn: { appId: 13, bizKey: 'hyg_cn', gameName: '星布谷地' },
};

const GAME_MAP_BY_APP_ID = {
  1: GAME_MAP_BY_BIZ.bh3_cn,
  4: GAME_MAP_BY_BIZ.hk4e_cn,
  8: GAME_MAP_BY_BIZ.hkrpg_cn,
  11: GAME_MAP_BY_BIZ.hkrpg_cn,
  12: GAME_MAP_BY_BIZ.nap_cn,
  13: GAME_MAP_BY_BIZ.hyg_cn,
};

const BILI_BASE_PARAMS = {
  operators: '5',
  merchant_id: '590',
  isRoot: '0',
  domain_switch_count: '0',
  sdk_type: '1',
  sdk_log_type: '1',
  timestamp: '1613035485639',
  support_abis: 'x86,armeabi-v7a,armeabi',
  access_key: '',
  sdk_ver: '3.4.2',
  oaid: '',
  dp: '1280*720',
  original_domain: '',
  imei: '',
  version: '1',
  udid: 'KREhESMUIhUjFnJKNko2TDQFYlZkB3cdeQ==',
  apk_sign: '4502a02a00395dec05a4134ad593224d',
  platform_type: '3',
  old_buvid: 'XZA2FA4AC240F665E2F27F603ABF98C615C29',
  android_id: '84567e2dda72d1d4',
  fingerprint: '',
  mac: '08:00:27:53:DD:12',
  server_id: '378',
  domain: 'line1-sdk-center-login-sh.biligame.net',
  app_id: '180',
  version_code: '510',
  net: '4',
  pf_ver: '12',
  cur_buvid: 'XZA2FA4AC240F665E2F27F603ABF98C615C29',
  c: '1',
  brand: 'Android',
  client_timestamp: '1613035486888',
  channel_id: '1',
  uid: '',
  game_id: '180',
  ver: '6.1.0',
  model: 'MuMu',
};

let cachedBiliOa = { value: '', fetchedAt: 0 };
const OA_TTL_MS = 15 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function md5(text) {
  return crypto.createHash('md5').update(String(text), 'utf8').digest('hex');
}

function hmacSha256(text, key) {
  return crypto.createHmac('sha256', String(key)).update(String(text), 'utf8').digest('hex');
}

function loadDeviceId(userData) {
  const file = path.join(userData || os.tmpdir(), 'stoken-device-id.txt');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 16) return saved;
  } catch {
    /* ignore */
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let id = '';
  for (let i = 0; i < 32; i += 1) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, id, 'utf8');
  } catch {
    /* ignore */
  }
  return id;
}

function qrSvgDataUrl(text) {
  const qr = QRCode(0, 'M');
  qr.addData(String(text));
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 6, margin: 8 });
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

/* ------------------------------------------------------------------ */
/* 二维码解析                                                          */
/* ------------------------------------------------------------------ */

function parseLoginQr(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { ok: false, error: '二维码内容为空' };

  // 情况 1：纯 ticket 字符串（默认按崩坏3处理）
  if (/^[A-Za-z0-9_-]{16,96}$/.test(text)) {
    const meta = GAME_MAP_BY_BIZ.bh3_cn;
    return {
      ok: true,
      ticket: text,
      appId: meta.appId,
      bizKey: meta.bizKey,
      gameName: meta.gameName,
      scanUrl: `${API_SDK}/${meta.bizKey}/combo/panda/qrcode/scan`,
      confirmUrl: `${API_SDK}/${meta.bizKey}/combo/panda/qrcode/confirm`,
    };
  }

  // 情况 2：米哈游游戏内扫码登录 URL
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: '不是有效的米哈游游戏登录二维码或 Ticket' };
  }

  const sp = url.searchParams;
  const ticket = String(sp.get('ticket') || '').trim();
  if (!ticket) {
    return { ok: false, error: '二维码中缺少 ticket 参数，请确认扫描的是游戏登录二维码' };
  }

  const bizParam = String(sp.get('biz_key') || '').trim().toLowerCase();
  const appIdParam = Number(sp.get('app_id') || 0);

  let meta = (bizParam && GAME_MAP_BY_BIZ[bizParam]) || GAME_MAP_BY_APP_ID[appIdParam] || null;
  if (!meta && bizParam && /^[a-z0-9_]+$/.test(bizParam)) {
    meta = { appId: appIdParam || 1, bizKey: bizParam, gameName: bizParam };
  }
  if (!meta) {
    return { ok: false, error: `暂不支持该游戏的扫码登录（app_id=${appIdParam || '?'} / biz_key=${bizParam || '?'}）` };
  }

  return {
    ok: true,
    ticket,
    appId: meta.appId,
    bizKey: meta.bizKey,
    gameName: meta.gameName,
    scanUrl: `${API_SDK}/${meta.bizKey}/combo/panda/qrcode/scan`,
    confirmUrl: `${API_SDK}/${meta.bizKey}/combo/panda/qrcode/confirm`,
  };
}

/* ------------------------------------------------------------------ */
/* 官服（米哈游通行证）协议                                              */
/* ------------------------------------------------------------------ */

function ds2(body, query, salt) {
  const t = String(Math.floor(Date.now() / 1000));
  const r = String(Math.floor(Math.random() * 100000) + 100001);
  const text = `salt=${salt}&t=${t}&r=${r}&b=${body}&q=${query}`;
  return `${t},${r},${md5(text)}`;
}

function passportHeaders(bodyStr, device, cookie) {
  const headers = {
    'x-rpc-device_id': device,
    'x-rpc-app_id': PASSPORT_APP_ID,
    'x-rpc-device_name': 'Xiaomi MI 6',
    'x-rpc-device_fp': '38d7ee0e96649',
    'x-rpc-device_model': 'Mi 6',
    'x-rpc-app_version': PASSPORT_APP_VERSION,
    'x-rpc-game_biz': 'bbs_cn',
    'x-rpc-sys_version': '11',
    'x-rpc-aigis': '',
    'Content-Type': 'application/json;',
    'x-rpc-client_type': '2',
    DS: ds2(bodyStr, '', PASS_SALT),
    'x-rpc-sdk_version': '1.3.1.2',
    'User-Agent': PASSPORT_UA,
    Connection: 'Keep-Alive',
    'x-rpc-channel': 'appstore',
  };
  if (cookie) headers.Cookie = cookie;
  return headers;
}

async function postJson(url, bodyObj, headers = {}, timeoutMs = 15000) {
  const bodyStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: bodyStr,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { retcode: -999, message: `HTTP ${res.status}: ${text.slice(0, 180)}` };
  }
}

async function fetchMysNickname(uid) {
  if (!uid) return '';
  try {
    const res = await fetch(`${MYS_USERINFO_URL}?uid=${encodeURIComponent(String(uid))}`, {
      headers: { 'User-Agent': PASSPORT_UA },
      signal: AbortSignal.timeout(8000),
    });
    const j = await res.json();
    return String(j?.data?.user_info?.nickname || '').trim();
  } catch {
    return '';
  }
}

async function createOfficialLoginQr(device) {
  const dev = String(device || loadDeviceId());
  const bodyStr = JSON.stringify({});
  const res = await postJson(
    `${PASSPORT_HOST}/account/ma-cn-passport/app/createQRLogin`,
    bodyStr,
    passportHeaders(bodyStr, dev, '')
  );
  if (!res || res.retcode !== 0 || !res.data || !res.data.url || !res.data.ticket) {
    return { ok: false, error: `申请米游社登录二维码失败：${res?.message || '未知错误'} (retcode=${res?.retcode ?? '?'})` };
  }
  const url = String(res.data.url);
  const ticket = String(res.data.ticket);
  return {
    ok: true,
    ticket,
    url,
    qrSvgDataUrl: qrSvgDataUrl(url),
  };
}

async function pollOfficialLoginQr(ticket, device) {
  const dev = String(device || loadDeviceId());
  const bodyStr = JSON.stringify({ ticket: String(ticket || '') });
  const res = await postJson(
    `${PASSPORT_HOST}/account/ma-cn-passport/app/queryQRLoginStatus`,
    bodyStr,
    passportHeaders(bodyStr, dev, '')
  );
  if (!res) return { ok: false, status: 'Error', error: '网络无响应' };
  if (res.retcode !== 0) {
    if (res.retcode === -106 || res.retcode === -3501) {
      return { ok: true, status: 'Expired' };
    }
    return { ok: false, status: 'Error', error: `${res.message || '查询失败'} (${res.retcode})` };
  }
  const status = String(res.data?.status || '');
  if (status !== 'Confirmed') {
    return { ok: true, status: status || 'Created' };
  }
  const info = res.data?.user_info || {};
  const uid = String(info.aid || info.uid || info.account_id || '');
  const mid = String(info.mid || '');
  const tokens = Array.isArray(res.data?.tokens) ? res.data.tokens : [];
  const hit = tokens.find((t) => t && (t.name === 'stoken' || t.name === 'stoken_v2')) || tokens[0];
  const stoken = hit ? String(hit.token || '') : '';
  if (!stoken || !mid) {
    return { ok: false, status: 'Error', error: '扫码已确认，但未返回有效的 SToken / MID' };
  }
  const nickname = (await fetchMysNickname(uid)) || `米游社 ${uid.slice(-6)}`;
  return {
    ok: true,
    status: 'Confirmed',
    account: { uid, mid, stoken, nickname },
  };
}

function parsePassportQrUrl(passportUrl) {
  const raw = String(passportUrl || '');
  let tk = '';
  let tokenTypes = '';
  try {
    const u = new URL(raw);
    tk = u.searchParams.get('tk') || '';
    tokenTypes = u.searchParams.get('token_types') || '';
  } catch {
    /* fallback regex */
  }
  if (!tk) {
    const m = raw.match(/[?&#]tk=([^&#]+)/);
    if (m) tk = decodeURIComponent(m[1]);
  }
  if (!tokenTypes) {
    const m = raw.match(/[?&#]token_types=([^&#]+)/);
    if (m) tokenTypes = decodeURIComponent(m[1]);
  }
  return { tk, tokenTypes: tokenTypes || '1' };
}

async function scanWithOfficial({ qr, stoken, mid, device }) {
  if (!qr || !qr.ticket || !qr.scanUrl) {
    return { ok: false, error: '无效的二维码信息' };
  }
  if (!stoken || !mid) {
    return { ok: false, error: '官服账号缺少 SToken 或 MID，请重新登录/导入' };
  }
  const dev = String(device || loadDeviceId());

  // 第 1 步：PandaScanQRCode -> 换取 passport_qr_url
  const pandaBody = {
    passport_app_id: PASSPORT_APP_ID,
    ticket: qr.ticket,
    app_id: Number(qr.appId),
    device: dev,
    ts: Math.floor(Date.now() / 1000),
  };
  const pandaRes = await postJson(qr.scanUrl, pandaBody, {
    'x-rpc-app_id': PASSPORT_APP_ID,
    'x-rpc-device_id': dev,
  });
  if (!pandaRes || pandaRes.retcode !== 0) {
    const code = pandaRes?.retcode;
    const msg = pandaRes?.message || '二维码已过期或无效';
    return { ok: false, error: `游戏二维码扫描失败：${msg} (retcode=${code ?? '?'})` };
  }
  const passportUrl = String(pandaRes.data?.passport_qr_url || '');
  if (!passportUrl) {
    return { ok: false, error: '接口未返回 passport_qr_url，请刷新游戏内二维码后重试' };
  }

  const { tk, tokenTypes } = parsePassportQrUrl(passportUrl);
  if (!tk) {
    return { ok: false, error: '无法从 passport_qr_url 中解析 ticket' };
  }

  const authHeaders = {
    'x-rpc-app_id': PASSPORT_APP_ID,
    'x-rpc-device_id': dev,
    Cookie: `stoken=${stoken};mid=${mid}`,
  };
  const qrBody = { ticket: tk, token_types: [String(tokenTypes)] };

  // 第 2 步：scanQRLogin
  const scanRes = await postJson(`${PASSPORT_HOST}/account/ma-cn-passport/app/scanQRLogin`, qrBody, authHeaders);
  if (!scanRes || scanRes.retcode !== 0) {
    return {
      ok: false,
      error: `通行证扫码确认（阶段1）失败：${scanRes?.message || '账号凭据可能已过期'} (retcode=${scanRes?.retcode ?? '?'})`,
    };
  }

  // 第 3 步：confirmQRLogin
  const confirmRes = await postJson(`${PASSPORT_HOST}/account/ma-cn-passport/app/confirmQRLogin`, qrBody, authHeaders);
  if (!confirmRes || confirmRes.retcode !== 0) {
    return {
      ok: false,
      error: `通行证登录确认（阶段2）失败：${confirmRes?.message || '请重新登录官服账号'} (retcode=${confirmRes?.retcode ?? '?'})`,
    };
  }

  return {
    ok: true,
    gameName: qr.gameName,
    channelLabel: '官服',
  };
}

/* ------------------------------------------------------------------ */
/* B服（哔哩哔哩渠道 · channel_id=14）协议                               */
/* ------------------------------------------------------------------ */

function setBiliSign(rawParams) {
  const data = { ...rawParams };
  const nowSec = String(Math.floor(Date.now() / 1000));
  data.timestamp = nowSec;
  data.client_timestamp = nowSec;

  const keys = Object.keys(data).sort();
  let signRaw = '';
  const pairs = [];
  for (const k of keys) {
    const val = data[k] == null ? '' : String(data[k]);
    signRaw += val;
    if (k === 'pwd') {
      pairs.push(`${k}=${encodeURIComponent(val)}`);
    } else {
      pairs.push(`${k}=${val}`);
    }
  }
  const sign = md5(signRaw + BILI_SIGN_SALT);
  pairs.push(`sign=${sign}`);
  return pairs.join('&');
}

async function biliPost(endpointPath, paramsObj, timeoutMs = 15000) {
  const body = setBiliSign(paramsObj);
  const res = await fetch(`${BILI_SDK_HOST}${endpointPath}`, {
    method: 'POST',
    headers: {
      'User-Agent': 'Mozilla/5.0 BSGameSDK',
      'Content-Type': 'application/x-www-form-urlencoded',
      Host: 'line1-sdk-center-login-sh.biligame.net',
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { code: -999, message: `B站接口返回异常 HTTP ${res.status}` };
  }
}

async function biliGetRsa() {
  const res = await biliPost('/api/client/rsa', { ...BILI_BASE_PARAMS });
  if (!res || !res.rsa_key || !res.hash) {
    return { ok: false, error: `获取 B站 RSA 公钥失败：${res?.message || '网络异常'}` };
  }
  return { ok: true, rsa_key: String(res.rsa_key), hash: String(res.hash) };
}

function biliEncryptPwd(password, hash, rsaKey) {
  const buf = Buffer.from(String(hash) + String(password), 'utf8');
  return crypto
    .publicEncrypt(
      { key: String(rsaKey), padding: crypto.constants.RSA_PKCS1_PADDING },
      buf
    )
    .toString('base64');
}

async function biliStartCaptcha() {
  const res = await biliPost('/api/client/start_captcha', {
    ...BILI_BASE_PARAMS,
    imei: '227656364311444',
  });
  if (!res || !res.gt || !res.challenge) {
    return { ok: false, error: `获取极验滑块参数失败：${res?.message || '未知错误'}` };
  }
  return {
    ok: true,
    gt: String(res.gt),
    challenge: String(res.challenge),
    gt_user_id: String(res.gt_user_id || ''),
  };
}

async function biliGetUserInfo(uid, accessKey) {
  const res = await biliPost('/api/client/user.info', {
    ...BILI_BASE_PARAMS,
    uid: String(uid),
    access_key: String(accessKey),
    net: '5',
    udid: 'XXA31CBAB6CBA63E432E087B58411A213BFB7',
    channel_id: 1,
  });
  if (!res || Number(res.code) !== 0) {
    return { ok: false, error: res?.message || `B站凭据校验失败 (code=${res?.code ?? '?'})` };
  }
  return {
    ok: true,
    uid: String(res.uid || uid),
    uname: String(res.uname || '').trim() || `B服 ${String(uid).slice(-6)}`,
  };
}

async function biliLoginPassword({ account, password, captcha = null }) {
  const cleanAccount = String(account || '').trim();
  const cleanPassword = String(password || '');
  if (!cleanAccount || !cleanPassword) {
    return { ok: false, error: '请输入 B站账号和密码' };
  }

  const rsa = await biliGetRsa();
  if (!rsa.ok) return rsa;

  let encPwd;
  try {
    encPwd = biliEncryptPwd(cleanPassword, rsa.hash, rsa.rsa_key);
  } catch (err) {
    return { ok: false, error: `密码加密失败：${err.message}` };
  }

  const params = {
    ...BILI_BASE_PARAMS,
    imei: '227656364311444',
    access_key: '',
    uid: '',
    user_id: cleanAccount,
    pwd: encPwd,
    captcha_type: '1',
    gt_user_id: captcha ? String(captcha.gt_user_id || '') : '',
    challenge: captcha ? String(captcha.challenge || '') : '',
    validate: captcha ? String(captcha.validate || '') : '',
    seccode: captcha && captcha.validate ? `${captcha.validate}|jordan` : '',
  };

  const res = await biliPost('/api/client/login', params);
  if (res && res.access_key && res.uid) {
    const uid = String(res.uid);
    const accessKey = String(res.access_key);
    let uname = String(res.uname || '').trim();
    if (!uname) {
      const info = await biliGetUserInfo(uid, accessKey);
      if (info.ok && info.uname) uname = info.uname;
    }
    return {
      ok: true,
      uid,
      access_key: accessKey,
      uname: uname || `B服 ${uid.slice(-6)}`,
    };
  }

  const code = Number(res?.code ?? -1);
  const msg = String(res?.message || '');
  // 密码错误直接返回，不弹验证码
  if (code === -629 || /账号或密码错误|密码错误/.test(msg)) {
    return { ok: false, error: msg || 'B站账号或密码错误' };
  }

  // 未拿到 access_key 且非密码错误 -> 触发极验 v3 滑块
  if (!captcha) {
    const cap = await biliStartCaptcha();
    if (cap.ok) {
      return {
        ok: false,
        needCaptcha: true,
        captcha: { gt: cap.gt, challenge: cap.challenge, gt_user_id: cap.gt_user_id },
        message: msg || '需要完成极验滑块安全验证',
      };
    }
  }

  return { ok: false, error: msg || `B站登录失败 (code=${code})` };
}

/* ------------------------------------------------------------------ */
/* 崩坏3 渠道服 Combo 签名 / V2 Login / OA Dispatch / 扫码确认           */
/* ------------------------------------------------------------------ */

function bh3ComboSign(dataObj) {
  const keys = Object.keys(dataObj)
    .filter((k) => k !== 'sign')
    .sort();
  const parts = keys.map((k) => {
    const v = dataObj[k];
    const strVal = typeof v === 'string' ? v : JSON.stringify(v);
    return `${k}=${strVal}`;
  });
  return hmacSha256(parts.join('&'), BH3_COMBO_KEY);
}

async function bh3V2Login({ channelId, dataObj, device = BH3_DEFAULT_DEVICE }) {
  const body = {
    app_id: 1,
    channel_id: Number(channelId),
    data: typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj),
    device: String(device || BH3_DEFAULT_DEVICE),
  };
  body.sign = bh3ComboSign(body);

  const res = await postJson(`${API_SDK}/bh3_cn/combo/granter/login/v2/login`, body);
  if (!res || res.retcode !== 0 || !res.data) {
    return {
      ok: false,
      retcode: res?.retcode ?? -1,
      error: `米哈游渠道校验失败：${res?.message || '凭据无效或已过期'} (retcode=${res?.retcode ?? '?'})`,
    };
  }
  return {
    ok: true,
    open_id: String(res.data.open_id || ''),
    combo_token: String(res.data.combo_token || ''),
    combo_id: String(res.data.combo_id || ''),
  };
}

async function getBh3BiliOa(userData) {
  if (cachedBiliOa.value && Date.now() - cachedBiliOa.fetchedAt < OA_TTL_MS) {
    return { ok: true, dispatch: cachedBiliOa.value, cached: true };
  }
  const cacheFile = userData ? path.join(userData, 'bh3-bili-oa-cache.txt') : '';
  try {
    const res = await fetch(BH3_BILI_OA_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const text = (await res.text()).trim();
      if (text.length > 200) {
        cachedBiliOa = { value: text, fetchedAt: Date.now() };
        if (cacheFile) {
          try {
            fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
            fs.writeFileSync(cacheFile, text, 'utf8');
          } catch {
            /* ignore */
          }
        }
        return { ok: true, dispatch: text, cached: false };
      }
    }
  } catch {
    /* fallback to disk cache */
  }

  if (cacheFile) {
    try {
      const saved = fs.readFileSync(cacheFile, 'utf8').trim();
      if (saved.length > 200) {
        cachedBiliOa = { value: saved, fetchedAt: Date.now() };
        return { ok: true, dispatch: saved, cached: true };
      }
    } catch {
      /* ignore */
    }
  }
  return { ok: false, error: '获取崩坏3 B服 OA 服务器配置失败，请检查网络连接' };
}

async function scanWithCombo({
  qr,
  channelId,
  accountType = '2',
  openId,
  comboId,
  comboToken,
  dispatch,
  displayName = '崩坏3桌面扫码器用户',
  device = BH3_DEFAULT_DEVICE,
  channelLabel = '渠道服',
}) {
  if (!qr || !qr.ticket) return { ok: false, error: '无效的二维码信息' };
  if (Number(qr.appId) !== 1) {
    return {
      ok: false,
      error: `${channelLabel}扫码仅支持《崩坏3》PC 客户端二维码（当前识别为《${qr.gameName}》）`,
    };
  }
  const dev = String(device || BH3_DEFAULT_DEVICE);

  // 第 1 步：qrcode/scan
  const scanBody = {
    app_id: '1',
    device: dev,
    ticket: qr.ticket,
    ts: Math.floor(Date.now() / 1000),
  };
  scanBody.sign = bh3ComboSign(scanBody);
  const scanRes = await postJson(`${API_SDK}/bh3_cn/combo/panda/qrcode/scan`, scanBody);
  if (!scanRes || scanRes.retcode !== 0) {
    return {
      ok: false,
      error: `二维码扫描失败（可能已过期，请刷新游戏内二维码）：${scanRes?.message || ''} (retcode=${scanRes?.retcode ?? '?'})`,
    };
  }

  // 第 2 步：组装 payload 并 qrcode/confirm
  const raw = {
    heartbeat: false,
    open_id: String(openId),
    device_id: dev,
    app_id: '1',
    channel_id: String(channelId),
    combo_token: String(comboToken),
    asterisk_name: String(displayName || '崩坏3桌面扫码器用户'),
    combo_id: String(comboId),
    account_type: String(accountType || '2'),
  };
  const ext = {
    data: {
      accountType: String(accountType || '2'),
      accountID: String(openId),
      c: String(openId),
      accountToken: String(comboToken),
      dispatch: String(dispatch),
    },
  };
  const payload = {
    proto: 'Combo',
    raw: JSON.stringify(raw),
    ext: JSON.stringify(ext),
  };
  const confirmBody = {
    app_id: 1,
    device: dev,
    payload,
    ticket: qr.ticket,
    ts: Math.floor(Date.now() / 1000),
  };
  confirmBody.sign = bh3ComboSign(confirmBody);

  const confirmRes = await postJson(`${API_SDK}/bh3_cn/combo/panda/qrcode/confirm`, confirmBody);
  if (!confirmRes || confirmRes.retcode !== 0) {
    return {
      ok: false,
      error: `扫码确认失败：${confirmRes?.message || '请检查账号状态或刷新二维码'} (retcode=${confirmRes?.retcode ?? '?'})`,
    };
  }

  return {
    ok: true,
    gameName: qr.gameName,
    channelLabel,
  };
}

async function scanWithBilibili({ qr, uid, accessKey, name, userData }) {
  if (!qr || !qr.ticket) return { ok: false, error: '无效的二维码信息' };
  if (Number(qr.appId) !== 1) {
    return {
      ok: false,
      error: `B服扫码仅支持《崩坏3》PC 客户端二维码（当前识别为《${qr.gameName}》）`,
    };
  }

  const uidNum = Number(uid);
  const [v2Res, oaRes] = await Promise.all([
    bh3V2Login({
      channelId: 14,
      dataObj: { access_key: String(accessKey), uid: Number.isFinite(uidNum) ? uidNum : String(uid) },
    }),
    getBh3BiliOa(userData),
  ]);

  if (!v2Res.ok) return v2Res;
  if (!oaRes.ok) return oaRes;

  return scanWithCombo({
    qr,
    channelId: '14',
    accountType: '2',
    openId: v2Res.open_id,
    comboId: v2Res.combo_id,
    comboToken: v2Res.combo_token,
    dispatch: oaRes.dispatch,
    displayName: name || '崩坏3 B服扫码器用户',
    channelLabel: 'B服',
  });
}

/* ------------------------------------------------------------------ */
/* 应用宝（QQ · channel_id=13）与 WeGame（QQ · channel_id=27）协议        */
/* ------------------------------------------------------------------ */

const ANDROID_SCANNER_UPDATE_URL = 'https://api-v2.scanner.hellocraft.xyz/v4/update';
const ANDROID_SCANNER_GITHUB_URL = 'https://github.com/HonkaiScanner/bh3_login_simulation-memories';
const ANDROID_SCANNER_RELEASES_URL = 'https://github.com/HonkaiScanner/bh3_login_simulation-memories/releases';
const ANDROID_SCANNER_FALLBACK_APK =
  'https://gh-proxy.com/https://github.com/HonkaiScanner/bh3_login_simulation-memories/releases/download/1.8.5/Scanner-1.8.8-arm64-v8a-release.apk';

let cachedAndroidRelease = { data: null, fetchedAt: 0 };
const ANDROID_RELEASE_TTL_MS = 30 * 60 * 1000;

async function getAndroidScannerRelease() {
  if (cachedAndroidRelease.data && Date.now() - cachedAndroidRelease.fetchedAt < ANDROID_RELEASE_TTL_MS) {
    return cachedAndroidRelease.data;
  }

  let version = '1.8.8';
  let apkUrl = ANDROID_SCANNER_FALLBACK_APK;
  let isDomesticCdn = false;

  try {
    const res = await fetch(ANDROID_SCANNER_UPDATE_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const json = await res.json();
      if (json && typeof json.update_url === 'string' && /^https:\/\//i.test(json.update_url)) {
        apkUrl = json.update_url.trim();
        version = String(json.ver_name || version).trim();
        isDomesticCdn = /qq\.com|shiply-cdn|aliyuncs|myqcloud|biligame/i.test(apkUrl);
      }
    }
  } catch {
    /* fallback to GitHub mirror release */
  }

  const data = {
    ok: true,
    version,
    apkUrl,
    isDomesticCdn,
    githubUrl: ANDROID_SCANNER_GITHUB_URL,
    releasesUrl: ANDROID_SCANNER_RELEASES_URL,
    apkQrDataUrl: qrSvgDataUrl(apkUrl),
    repoQrDataUrl: qrSvgDataUrl(ANDROID_SCANNER_GITHUB_URL),
  };
  cachedAndroidRelease = { data, fetchedAt: Date.now() };
  return data;
}

function randomAlphaNum(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function buildQqOAuthUrl(mode) {
  const clientId = mode === 'wegame' ? '1110980452' : '1105553399';
  const traceId = `${randomAlphaNum(48)}_${Date.now()}`;
  return (
    `https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=716027609&pt_3rd_aid=${clientId}` +
    `&daid=381&pt_skey_valid=0&style=35&s_url=http%3A%2F%2Fconnect.qq.com&refer_cgi=m_authorize` +
    `&ucheck=1&fall_to_wv=1&status_os=13.3.1&redirect_uri=auth%3A%2F%2Fwww.qq.com` +
    `&client_id=${clientId}&response_type=token&scope=get_user_info%2Cget_simple_userinfo%2Cadd_t` +
    `&sdkp=i&sdkv=3.3.8_lite&state=test&status_machine=iPhone9%2C1&switch=1&traceid=${traceId}`
  );
}

function parseQqAuthCallbackUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return { ok: false, error: '回调链接为空' };
  if (text.includes('progress/0')) {
    return {
      ok: false,
      blocked: true,
      error: '腾讯网页登录触发风控拦截 (progress/0)，请稍后重试或改用「其他渠道」里的手机外置扫码器',
    };
  }
  const normalized = text.replace(/^auth:\/\//i, 'https://');
  let accessToken = '';
  let openid = '';
  try {
    const u = new URL(normalized);
    const hashParams = new URLSearchParams(String(u.hash || '').replace(/^#/, ''));
    accessToken = hashParams.get('access_token') || u.searchParams.get('access_token') || '';
    openid = hashParams.get('openid') || u.searchParams.get('openid') || '';
  } catch {
    /* fallback regex */
  }
  if (!accessToken) {
    const m = normalized.match(/[?&#]access_token=([^&#]+)/);
    if (m) accessToken = decodeURIComponent(m[1]);
  }
  if (!openid) {
    const m = normalized.match(/[?&#]openid=([^&#]+)/);
    if (m) openid = decodeURIComponent(m[1]);
  }
  if (!accessToken || !openid) {
    return { ok: false, error: '未能从 QQ 回调链接中解析出 access_token / openid' };
  }
  return { ok: true, openid, accessToken };
}

async function wegameUnionLogin({ openid, accessToken }) {
  const payload = {
    appid: '40000095',
    app_key: '6dcc7197c6cec4cd050ead6262702302',
    login_type: 'game_login',
    third_type: 0,
    login_state_type: 2,
    login_state_openid: String(openid || ''),
    login_state_token: String(accessToken || ''),
    common_parameters: { sdkversion: '3.1.1', plat: 0 },
  };
  const res = await postJson('https://m.wegame.com.cn/web/oauth2.0/union_login', payload);
  if (!res || Number(res.code) !== 0 || !res.access_token || !res.openid) {
    return {
      ok: false,
      error: `WeGame 联合登录换票失败：${res?.msg || res?.error_description || 'QQ 登录态已失效'} (code=${res?.code ?? '?'})`,
    };
  }
  return {
    ok: true,
    access_token: String(res.access_token),
    openid: String(res.openid),
    pc_rail_id: String(res.pc_rail_id || ''),
  };
}

async function verifyYybAccount({ openid, accessToken }) {
  return bh3V2Login({
    channelId: 13,
    dataObj: {
      platform: 1,
      openid: String(openid),
      openkey: String(accessToken),
      is_teenager: false,
    },
  });
}

async function verifyWegameAccount({ openid, accessToken }) {
  const wg = await wegameUnionLogin({ openid, accessToken });
  if (!wg.ok) return wg;
  return bh3V2Login({
    channelId: 27,
    dataObj: {
      access_token: wg.access_token,
      openid: wg.openid,
      uid: wg.pc_rail_id,
    },
  });
}

async function scanWithYyb({ qr, openid, accessToken, dispatch, name }) {
  if (!qr || !qr.ticket) return { ok: false, error: '无效的二维码信息' };
  if (Number(qr.appId) !== 1) {
    return { ok: false, error: `应用宝(QQ)扫码仅支持《崩坏3》PC 客户端二维码（当前为《${qr.gameName}》）` };
  }
  const cleanDispatch = String(dispatch || '').trim();
  if (!cleanDispatch) {
    return {
      ok: false,
      needDispatch: true,
      error: '应用宝(QQ)扫码确认需要填入当前版本的 OA dispatch 字符串（可点账号卡片上的「配置 OA」填入，或切到「其他渠道」使用安卓外置扫码器）',
    };
  }
  const v2 = await verifyYybAccount({ openid, accessToken });
  if (!v2.ok) return v2;
  return scanWithCombo({
    qr,
    channelId: '13',
    accountType: '5',
    openId: v2.open_id,
    comboId: v2.combo_id,
    comboToken: v2.combo_token,
    dispatch: cleanDispatch,
    displayName: name || '崩坏3 应用宝扫码器用户',
    channelLabel: '应用宝(QQ)',
  });
}

async function scanWithWegame({ qr, openid, accessToken, dispatch, name }) {
  if (!qr || !qr.ticket) return { ok: false, error: '无效的二维码信息' };
  if (Number(qr.appId) !== 1) {
    return { ok: false, error: `WeGame(QQ)扫码仅支持《崩坏3》PC 客户端二维码（当前为《${qr.gameName}》）` };
  }
  const cleanDispatch = String(dispatch || '').trim();
  if (!cleanDispatch) {
    return {
      ok: false,
      needDispatch: true,
      error: 'WeGame(QQ)扫码确认需要填入当前版本的 OA dispatch 字符串（可点账号卡片上的「配置 OA」填入，或切到「其他渠道」使用安卓外置扫码器）',
    };
  }
  const v2 = await verifyWegameAccount({ openid, accessToken });
  if (!v2.ok) return v2;
  return scanWithCombo({
    qr,
    channelId: '27',
    accountType: '21',
    openId: v2.open_id,
    comboId: v2.combo_id,
    comboToken: v2.combo_token,
    dispatch: cleanDispatch,
    displayName: name || '崩坏3 WeGame扫码器用户',
    channelLabel: 'WeGame(QQ)',
  });
}

module.exports = {
  GAME_MAP_BY_BIZ,
  GAME_MAP_BY_APP_ID,
  loadDeviceId,
  parseLoginQr,
  createOfficialLoginQr,
  pollOfficialLoginQr,
  scanWithOfficial,
  setBiliSign,
  biliGetRsa,
  biliEncryptPwd,
  biliStartCaptcha,
  biliGetUserInfo,
  biliLoginPassword,
  bh3ComboSign,
  bh3V2Login,
  getBh3BiliOa,
  scanWithCombo,
  scanWithBilibili,
  getAndroidScannerRelease,
  buildQqOAuthUrl,
  parseQqAuthCallbackUrl,
  wegameUnionLogin,
  verifyYybAccount,
  verifyWegameAccount,
  scanWithYyb,
  scanWithWegame,
};
