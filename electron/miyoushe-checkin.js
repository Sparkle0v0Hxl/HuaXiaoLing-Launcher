'use strict';

/*
 * 米游社多账号 × 按游戏独立每日自动签到（electron/miyoushe-checkin.js）
 * 支持：原神（hk4e_cn）、崩坏：星穹铁道（hkrpg_cn）、绝区零（nap_cn）、崩坏3（bh3_cn）。
 * 支持按单个 gameKey / 多个 gameKeys 独立签到，按自然日记录本地台账，已签自动跳过。
 */

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const miyoushe = require('./miyoushe-login');
const { httpFetch } = require('./http-fetch');

const DS1_SALT = 't0qEgfub6cvueAPgR5m9aQWWVciEer7v';
const APP_VER = '2.71.1';

const GAME_KEY_TO_BIZ = {
  genshin: 'hk4e_cn',
  starrail: 'hkrpg_cn',
  zzz: 'nap_cn',
  bh3: 'bh3_cn',
  hyg: 'hyg_cn',
};

const BIZ_TO_GAME_KEY = {
  hk4e_cn: 'genshin',
  hkrpg_cn: 'starrail',
  nap_cn: 'zzz',
  bh3_cn: 'bh3',
  hyg_cn: 'hyg',
};

const SIGN_GAMES = {
  hk4e_cn: {
    gameKey: 'genshin',
    name: '原神',
    actId: 'e202311201442471',
    url: 'https://api-takumi.mihoyo.com/event/luna/sign',
    signGame: 'hk4e',
    origin: 'https://act.mihoyo.com',
  },
  hkrpg_cn: {
    gameKey: 'starrail',
    name: '崩坏：星穹铁道',
    actId: 'e202304121516551',
    url: 'https://api-takumi.mihoyo.com/event/luna/hkrpg/sign',
    signGame: 'hkrpg',
    origin: 'https://act.mihoyo.com',
  },
  nap_cn: {
    gameKey: 'zzz',
    name: '绝区零',
    actId: 'e202406242138391',
    url: 'https://act-nap-api.mihoyo.com/event/luna/zzz/sign',
    signGame: 'zzz',
    origin: 'https://act.mihoyo.com',
  },
  bh3_cn: {
    gameKey: 'bh3',
    name: '崩坏3',
    actId: 'e202306201626331',
    url: 'https://api-takumi.mihoyo.com/event/luna/sign',
    signGame: 'bh3',
    origin: 'https://act.mihoyo.com',
  },
  hyg_cn: {
    gameKey: 'hyg',
    name: '星布谷地',
    actId: 'e202611241658231',
    url: 'https://api-takumi.mihoyo.com/event/luna/sign',
    signGame: 'planet',
    origin: 'https://act.mihoyo.com',
  },
};

function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createDs1() {
  const t = Math.floor(Date.now() / 1000);
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let r = '';
  for (let i = 0; i < 6; i++) r += chars[Math.floor(Math.random() * chars.length)];
  const h = crypto.createHash('md5').update(`salt=${DS1_SALT}&t=${t}&r=${r}`).digest('hex');
  return `${t},${r},${h}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readLog(file) {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (raw && raw.date === todayKey() && raw.done && typeof raw.done === 'object') {
      if (!raw.byGame || typeof raw.byGame !== 'object') raw.byGame = {};
      return raw;
    }
  } catch { /* ignore */ }
  return { date: todayKey(), done: {}, byGame: {}, lastSummary: null };
}

async function writeLog(file, data) {
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(data, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function resolveRoleBiz(role) {
  if (!role || typeof role !== 'object') return '';
  const rawBiz = String(role.gameBiz || role.game_biz || '').trim();
  if (rawBiz && SIGN_GAMES[rawBiz]) return rawBiz;
  const gKey = String(role.game || '').trim();
  if (gKey && GAME_KEY_TO_BIZ[gKey]) return GAME_KEY_TO_BIZ[gKey];
  return '';
}

function resolveRoleUid(role) {
  if (!role || typeof role !== 'object') return '';
  return String(role.uid || role.game_uid || '').trim();
}

async function signOneRole(cookieHeader, role, biz, uid, deviceId, deviceFp) {
  const cfg = SIGN_GAMES[biz];
  if (!cfg) return null;

  const headers = {
    Accept: 'application/json, text/plain, */*',
    Cookie: cookieHeader,
    'Content-Type': 'application/json;charset=UTF-8',
    'User-Agent': `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 miHoYoBBS/${APP_VER}`,
    Origin: cfg.origin,
    Referer: `${cfg.origin}/`,
    'X-Requested-With': 'com.mihoyo.hyperion',
    'x-rpc-app_version': APP_VER,
    'x-rpc-client_type': '5',
    'x-rpc-device_id': deviceId,
    'x-rpc-device_fp': deviceFp || '',
    'x-rpc-signgame': cfg.signGame,
    DS: createDs1(),
  };
  const body = JSON.stringify({
    act_id: cfg.actId,
    region: String(role.region || ''),
    uid,
    lang: 'zh-cn',
  });

  const resp = await httpFetch(cfg.url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await resp.json().catch(() => ({}));
  const rc = Number(json.retcode);
  const msg = String(json.message || '');
  if (rc === 0) {
    const risk = json.data && (json.data.is_risk || json.data.risk_code);
    if (risk) return { status: 'risk', message: '触发米游社风控验证，请稍后在米游社手动签到' };
    return { status: 'signed', message: '签到成功' };
  }
  if (rc === -5003) return { status: 'already', message: '今日已签到' };
  if (rc === -100 || rc === -101) return { status: 'expired', message: '登录已失效，请重新登录米游社' };
  return { status: 'failed', message: msg || `错误码 ${rc}` };
}

function buildByGameMap(items, date) {
  const map = {};
  for (const it of items) {
    const gk = it.gameKey;
    if (!gk) continue;
    if (!map[gk]) {
      map[gk] = {
        date,
        gameKey: gk,
        gameName: it.gameName,
        total: 0,
        signed: 0,
        already: 0,
        failed: 0,
        items: [],
        at: Date.now(),
      };
    }
    const bucket = map[gk];
    bucket.total++;
    if (it.status === 'signed') bucket.signed++;
    else if (it.status === 'already') bucket.already++;
    else bucket.failed++;
    bucket.items.push(it);
  }
  return map;
}

function installMiyousheCheckinIpc({ ipcMain, userData, readHoyolabStore }) {
  const logFile = () => path.join(userData(), 'miyoushe-checkin-log.json');

  ipcMain.handle('hoyolab:checkin-summary', async () => {
    const log = await readLog(logFile());
    return { ok: true, date: log.date, byGame: log.byGame || {}, summary: log.lastSummary || null };
  });

  ipcMain.handle('hoyolab:checkin-all', async (_event, input = {}) => {
    const force = Boolean(input && input.force);
    const wantedBiz = new Set();
    if (input && input.gameKey && GAME_KEY_TO_BIZ[input.gameKey]) {
      wantedBiz.add(GAME_KEY_TO_BIZ[input.gameKey]);
    }
    if (Array.isArray(input && input.gameKeys)) {
      for (const gk of input.gameKeys) {
        if (GAME_KEY_TO_BIZ[gk]) wantedBiz.add(GAME_KEY_TO_BIZ[gk]);
      }
    }
    const filterByBiz = wantedBiz.size > 0;

    const file = logFile();
    const log = await readLog(file);
    const saved = await readHoyolabStore('miyoushe').catch(() => null);
    const accounts = Array.isArray(saved && saved.accounts) ? saved.accounts : [];
    if (!accounts.length) {
      return {
        ok: false,
        error: '尚未登录米游社账号，请先登录米游社。',
        date: todayKey(),
        gameKey: (input && input.gameKey) || '',
        total: 0,
        signed: 0,
        already: 0,
        failed: 0,
        items: [],
        byGame: {},
      };
    }

    const items = [];
    const seenRole = new Set();
    let signed = 0;
    let already = 0;
    let failed = 0;

    for (const acc of accounts) {
      // readHoyolabStore 存的是 acc.cookie（兼容旧字段 acc.cookieHeader）
      const cookieHeader = String((acc && (acc.cookie || acc.cookieHeader)) || '').trim();
      if (!cookieHeader) continue;

      const accName = String(acc.nickname || acc.label || acc.ltuid || acc.id || '米游社账号');
      const deviceId = String(
        acc.deviceId ||
        (typeof miyoushe.cookieValue === 'function' ? miyoushe.cookieValue(cookieHeader, '_MHYUUID') : '') ||
        crypto.randomUUID().toUpperCase()
      );
      let deviceFp = '';
      try {
        if (typeof miyoushe.ensureDeviceFp === 'function') {
          deviceFp = (await miyoushe.ensureDeviceFp(cookieHeader)) || '';
        }
        if (!deviceFp && typeof miyoushe.cookieValue === 'function') {
          deviceFp = miyoushe.cookieValue(cookieHeader, 'DEVICEFP') || '';
        }
      } catch { /* ignore */ }

      let roles = Array.isArray(acc.roles) && acc.roles.length ? acc.roles : [];
      // 如果缓存的角色里不包含目标游戏，实时拉一次角色列表兜底
      const hasMatchingRole = roles.some((r) => {
        const b = resolveRoleBiz(r);
        return b && (!filterByBiz || wantedBiz.has(b));
      });
      if (!roles.length || !hasMatchingRole) {
        try {
          const fresh = typeof miyoushe.fetchAllRoles === 'function'
            ? await miyoushe.fetchAllRoles(cookieHeader, 'miyoushe')
            : [];
          if (Array.isArray(fresh) && fresh.length) roles = fresh;
        } catch { /* keep existing roles */ }
      }

      for (const role of roles) {
        const biz = resolveRoleBiz(role);
        const cfg = SIGN_GAMES[biz];
        const uid = resolveRoleUid(role);
        if (!cfg || !uid) continue;
        if (filterByBiz && !wantedBiz.has(biz)) continue;

        const rk = `${biz}:${uid}`;
        if (seenRole.has(rk)) continue;
        seenRole.add(rk);

        if (!force && log.done[rk]) {
          already++;
          items.push({
            accountName: accName,
            gameKey: cfg.gameKey,
            gameName: cfg.name,
            nickname: role.nickname || uid,
            uid,
            status: 'already',
            message: '今日已签到',
          });
          continue;
        }

        try {
          const res = await signOneRole(cookieHeader, role, biz, uid, deviceId, deviceFp);
          if (!res) continue;
          if (res.status === 'signed') {
            signed++;
            log.done[rk] = Date.now();
          } else if (res.status === 'already') {
            already++;
            log.done[rk] = Date.now();
          } else {
            failed++;
          }
          items.push({
            accountName: accName,
            gameKey: cfg.gameKey,
            gameName: cfg.name,
            nickname: role.nickname || uid,
            uid,
            status: res.status,
            message: res.message,
          });
        } catch (err) {
          failed++;
          items.push({
            accountName: accName,
            gameKey: cfg.gameKey,
            gameName: cfg.name,
            nickname: role.nickname || uid,
            uid,
            status: 'failed',
            message: String((err && err.message) || err),
          });
        }
        await sleep(350);
      }
    }

    const date = todayKey();
    const byGame = buildByGameMap(items, date);
    if (!log.byGame || typeof log.byGame !== 'object') log.byGame = {};
    for (const [gk, bucket] of Object.entries(byGame)) {
      log.byGame[gk] = bucket;
    }

    const singleGameKey = (input && input.gameKey) || '';
    const singleGameName = singleGameKey && GAME_KEY_TO_BIZ[singleGameKey]
      ? SIGN_GAMES[GAME_KEY_TO_BIZ[singleGameKey]].name
      : '';
    const emptyError = items.length === 0
      ? (singleGameName ? `当前已登录的米游社账号未绑定「${singleGameName}」角色` : '当前已登录的米游社账号未检测到可签到的游戏角色')
      : '';

    const summary = {
      ok: items.length > 0,
      error: emptyError || undefined,
      date,
      gameKey: singleGameKey,
      total: items.length,
      signed,
      already,
      failed,
      items,
      byGame,
      at: Date.now(),
    };
    log.lastSummary = summary;
    await writeLog(file, log);
    return summary;
  });
}

module.exports = { installMiyousheCheckinIpc, SIGN_GAMES, GAME_KEY_TO_BIZ, BIZ_TO_GAME_KEY };
