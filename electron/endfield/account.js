'use strict';

/**
 * endfield/account.js —— 终末地抽卡凭据（u8_token）获取
 * ==============================================================
 *
 * 抽卡记录接口需要 u8_token，本文件负责拿到它，提供两条互为兜底的路径：
 *   1. readTokenFromLog()      读游戏内 WebView 日志里带 token 的 URL（老路径）
 *   2. readTokenFromAccount()  用本地鹰角账号重新换 token（新路径）
 *
 * 游戏 SDK 更新、日志格式变化、账号接口调整时，只改本文件，
 * 编排逻辑（endfield/gacha.js）不受影响。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  LOG_PATHS,
  ACCOUNT_API,
  BINDING_API,
  ENDFIELD_APP_CODE,
  LAUNCHER_APP_CODE,
  UA,
  GRANT_PATH,
  BINDING_LIST_PATH,
  U8_TOKEN_BY_UID_PATH,
} = require('./config');

/**
 * Windows 上「当前用户的本地应用数据」目录。
 * 游戏与启动器的标准存放位置都在这里，与具体哪台机器无关。
 * 优先用系统环境变量，取不到时按 Windows 惯例回退。
 */
function localAppDataDir() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

/* ------------------------------------------------------------------ */
/* 日志路径（老路径：从 HGWebview.log 里抠带 u8_token 的 URL）          */
/* ------------------------------------------------------------------ */

/**
 * 从 HGWebview.log 里找带 u8_token 的抽卡 URL。
 *
 * 注意：游戏 SDK 在 2026-10-15 前后更新后，日志不再写入这种 URL，
 * 本函数从此大概率返回 null —— 这是预期行为，由 readTokenFromAccount 兜底。
 */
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
        const serverId =
          url.searchParams.get('server') || url.searchParams.get('server_id') || '1';
        return { provider, token, serverId };
      } catch {
        /* 换下一行 */
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 账号路径（新路径：本地鹰角账号换 u8_token）                          */
/* ------------------------------------------------------------------ */

/*
 * 背景：日志路径失效后，改用启动器本地登录过的鹰角账号。
 * data/hypergryph-accounts.json 里有账号 token 和终末地绑定 uid，
 * 通过「账号 token -> OAuth token -> 指定 uid 换 u8_token」三步换出凭据，
 * 完全绕开已失效的日志。实测可用（2026-11-28）。
 */

/**
 * 启动器账号文件的候选位置。
 * userData 是 Electron 的 app.getPath('userData')，通常就是启动器的 data 目录；
 * 另外按 Windows 标准目录再兜底找一遍。
 */
function hypergryphAccountsPath(userData) {
  const candidates = [
    path.join(userData || '', 'hypergryph-accounts.json'),
    path.join(localAppDataDir(), 'HuaXiaoLing Launcher', 'data', 'hypergryph-accounts.json'),
  ];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** 带 UA 和超时的 JSON 请求，返回 { status, json, text }，不抛异常。 */
async function accountJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'user-agent': UA, ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 接口异常时不是 JSON */
  }
  return { status: response.status, json, text };
}

/**
 * 判断账号接口是否成功。
 * 鹰角账号接口用 status 字段（不是 code），所以两种都认。
 */
function accountStatusOk(json) {
  return Boolean(json && (json.status === 0 || json.code === 0) && json.data);
}

/**
 * 从本地鹰角账号换取终末地可用的 u8_token。
 * 返回 { provider, token, serverId, uid }，失败返回 null（不抛异常，交给调用方兜底）。
 */
async function readTokenFromAccount(userData) {
  const file = hypergryphAccountsPath(userData);
  if (!file) return null;
  let store;
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const accounts = Array.isArray(store.accounts) ? store.accounts : [];
  const account =
    accounts.find((a) => a && a.token) ||
    (store.activeId && accounts.find((a) => String(a.id) === String(store.activeId)));
  if (!account || !account.token) return null;

  // 1) 账号 token -> OAuth token
  const grant = await accountJson(ACCOUNT_API + GRANT_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json;charset=utf-8' },
    body: JSON.stringify({
      token: String(account.token),
      appCode: LAUNCHER_APP_CODE,
      type: 1,
    }),
  });
  if (!accountStatusOk(grant.json)) return null;
  const oauthToken = grant.json.data && grant.json.data.token;
  if (!oauthToken) return null;

  // 2) OAuth token -> 绑定列表，取终末地 uid
  const binding = await accountJson(
    BINDING_API + BINDING_LIST_PATH + '?token=' + encodeURIComponent(oauthToken)
  );
  if (!accountStatusOk(binding.json)) return null;
  const list = (binding.json.data && binding.json.data.list) || [];
  const ef =
    list.find((x) => x && x.appCode === 'endfield') ||
    list.find((x) => x && x.appCode === ENDFIELD_APP_CODE);
  if (!ef) return null;
  const bindingList = (ef.bindingList || []).filter((b) => b && b.uid && !b.isDeleted);
  const efBinding =
    bindingList.find((b) => b.isDefault) ||
    bindingList.find((b) => b.isOfficial) ||
    bindingList[0];
  if (!efBinding) return null;
  const uid = String(efBinding.uid);
  const serverId = String(efBinding.serverId || '1');

  // 3) 终末地 uid -> u8_token
  const u8 = await accountJson(BINDING_API + U8_TOKEN_BY_UID_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json;charset=utf-8' },
    body: JSON.stringify({ token: oauthToken, uid }),
  });
  if (!accountStatusOk(u8.json)) return null;
  const token = u8.json.data && u8.json.data.token;
  if (!token) return null;

  // provider 用官服；海外 provider（gryphline）目前本地账号接口不支持，
  // 账号体系只覆盖官服，这与启动器现有账号体系一致。
  return { provider: 'hypergryph', token: String(token), serverId, uid };
}

module.exports = {
  readTokenFromLog,
  readTokenFromAccount,
};
