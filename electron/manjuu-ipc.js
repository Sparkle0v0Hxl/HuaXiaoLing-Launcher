'use strict';

/**
 * 蛮啾通行证（蓝色星原：旅谣）账号体系与 IPC。
 *
 * 走官方网页商城 https://pay.manjuu.com/azurpromilia/ 内置 SSO 登录，
 * 旁路捕获官方接口 /passportv2/web/user/accountinfo 与 /webmart/web/home/getplayerinfo
 * 返回的账号与蓝色星原角色列表，并加密保存至 safeStorage。
 */

const { ipcMain, session, BrowserWindow } = require('electron');
const { loadSecret, saveSecret } = require('./secret-store');

const MANJUU_STORE_KEY = 'manjuu-store';
const MANJUU_STORE_VERSION = 1;
const MANJUU_PARTITION = 'persist:manjuu';
const MANJUU_LOGIN_URL = 'https://pay.manjuu.com/azurpromilia/';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CAPTURE_HOOK_SCRIPT = `
(function () {
  if (window.__hxlManjuuHooked) return;
  window.__hxlManjuuHooked = true;
  window.__hxlManjuuCapture = window.__hxlManjuuCapture || { account: null, player: null };
  function inspectJson(url, text) {
    try {
      if (!url || typeof text !== 'string') return;
      if (url.indexOf('/passportv2/web/user/accountinfo') !== -1) {
        var j1 = JSON.parse(text);
        if (j1 && (j1.code === 0 || j1.code === 200 || j1.data)) {
          window.__hxlManjuuCapture.account = j1.data || j1;
        }
      } else if (url.indexOf('/webmart/web/home/getplayerinfo') !== -1) {
        var j2 = JSON.parse(text);
        if (j2 && (j2.code === 0 || j2.code === 200 || j2.data)) {
          window.__hxlManjuuCapture.player = j2.data || j2;
        }
      }
    } catch (e) {}
  }
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function () {
      var reqUrl = typeof arguments[0] === 'string' ? arguments[0] : (arguments[0] && arguments[0].url) || '';
      return origFetch.apply(this, arguments).then(function (resp) {
        try {
          if (reqUrl.indexOf('accountinfo') !== -1 || reqUrl.indexOf('getplayerinfo') !== -1) {
            resp.clone().text().then(function (t) { inspectJson(reqUrl, t); }).catch(function () {});
          }
        } catch (e) {}
        return resp;
      });
    };
  }
  if (typeof XMLHttpRequest !== 'undefined') {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, url) {
      this.__hxlUrl = String(url || '');
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var self = this;
      this.addEventListener('load', function () {
        if (self.__hxlUrl && (self.__hxlUrl.indexOf('accountinfo') !== -1 || self.__hxlUrl.indexOf('getplayerinfo') !== -1)) {
          inspectJson(self.__hxlUrl, self.responseText);
        }
      });
      return origSend.apply(this, arguments);
    };
  }
})();
`;

function installManjuuIpc(ctx) {
  const { win } = ctx;

  async function readStore() {
    const empty = { version: MANJUU_STORE_VERSION, activeId: '', accounts: [] };
    const raw = await loadSecret(MANJUU_STORE_KEY);
    if (!raw) return empty;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return empty; }
    if (!parsed || typeof parsed !== 'object') return empty;
    const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : [])
      .filter((a) => a && (a.uid || a.cookie))
      .map((a) => ({
        id: String(a.id || `mj${Math.random().toString(36).slice(2, 8)}`),
        uid: String(a.uid || ''),
        openId: String(a.openId || ''),
        nickname: String(a.nickname || ''),
        phone: String(a.phone || ''),
        roles: Array.isArray(a.roles) ? a.roles : [],
        cookie: String(a.cookie || ''),
        expiresAt: Number(a.expiresAt) || 0,
        savedAt: Number(a.savedAt) || 0,
      }));
    const activeId = accounts.some((a) => a.id === parsed.activeId)
      ? parsed.activeId
      : (accounts[0]?.id || '');
    return { version: MANJUU_STORE_VERSION, activeId, accounts };
  }

  async function writeStore(store) {
    await saveSecret(MANJUU_STORE_KEY, JSON.stringify(store));
  }

  function publicAccount(a) {
    const roles = Array.isArray(a.roles) ? a.roles : [];
    const primary = roles[0] || null;
    const label = String((primary && primary.roleName) || a.nickname || a.phone || (a.uid ? `蛮啾 ${a.uid}` : '蛮啾通行证'));
    return {
      id: a.id,
      uid: a.uid,
      openId: a.openId,
      label,
      nickname: a.nickname || label,
      phone: a.phone || '',
      roles,
      expiresAt: a.expiresAt || 0,
      savedAt: a.savedAt || 0,
    };
  }

  function pickAccount(store, accountId) {
    const wanted = String(accountId || '').trim();
    if (wanted) {
      const hit = store.accounts.find((a) => a.id === wanted);
      if (hit) return hit;
    }
    return store.accounts.find((a) => a.id === store.activeId) || store.accounts[0] || null;
  }

  function isAccountExpired(a) {
    if (!a) return true;
    if (a.expiresAt && a.expiresAt > 0 && a.expiresAt <= Date.now()) return true;
    return false;
  }

  ipcMain.handle('manjuu:login', async (_event, input = {}) => {
    const ses = session.fromPartition(MANJUU_PARTITION);
    if (input.clearSession || input.addAccount) {
      try {
        await ses.clearStorageData({
          storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'],
        });
      } catch { /* ignore */ }
    }

    return new Promise((resolve) => {
      let settled = false;
      let poll = null;
      let timeout = null;

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (poll) clearInterval(poll);
        if (timeout) clearTimeout(timeout);
        try {
          if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
        } catch { /* ignore */ }
        resolve(payload);
      };

      const loginWindow = new BrowserWindow({
        width: 980,
        height: 760,
        parent: win && !win.isDestroyed() ? win : undefined,
        modal: false,
        show: true,
        title: '登录蛮啾通行证（蓝色星原：旅谣）',
        autoHideMenuBar: true,
        webPreferences: {
          session: ses,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      loginWindow.setMenuBarVisibility(false);
      loginWindow.webContents.setUserAgent(UA);

      const injectHook = () => {
        if (!loginWindow || loginWindow.isDestroyed()) return;
        loginWindow.webContents.executeJavaScript(CAPTURE_HOOK_SCRIPT, true).catch(() => {});
      };
      loginWindow.webContents.on('dom-ready', injectHook);
      loginWindow.webContents.on('did-frame-finish-load', (_e, isMainFrame) => {
        if (isMainFrame) injectHook();
      });
      loginWindow.on('closed', () => finish({ ok: false, cancelled: true, reason: '已取消蛮啾通行证登录' }));

      loginWindow.loadURL(MANJUU_LOGIN_URL).catch(() => {});

      poll = setInterval(async () => {
        if (settled || !loginWindow || loginWindow.isDestroyed()) return;
        try {
          const cap = await loginWindow.webContents.executeJavaScript('window.__hxlManjuuCapture || null', true).catch(() => null);
          const acc = cap && cap.account && typeof cap.account === 'object' ? cap.account : null;
          const pl = cap && cap.player && typeof cap.player === 'object' ? cap.player : null;
          const hasPlayer = Boolean(pl && (pl.uid || pl.openId || (Array.isArray(pl.playerInfos) && pl.playerInfos.length)));
          const hasAcc = Boolean(acc && (acc.uid || acc.userId || acc.accountId || acc.phone || acc.mobile));
          if (!hasPlayer && !hasAcc) return;

          const allCookies = await ses.cookies.get({});
          const now = Date.now();
          const picked = allCookies.filter((c) => {
            const host = String(c.domain || '').replace(/^\./, '');
            if (!(host === 'manjuu.com' || host.endsWith('.manjuu.com'))) return false;
            if (typeof c.expirationDate === 'number' && c.expirationDate > 0 && c.expirationDate * 1000 <= now) return false;
            return true;
          });
          const cookieStr = picked.map((c) => `${c.name}=${c.value}`).join('; ');
          const maxExpSec = picked.reduce((mx, c) => Math.max(mx, Number(c.expirationDate) || 0), 0);
          const expiresAt = maxExpSec > 0 ? Math.round(maxExpSec * 1000) : (now + 7 * 86400 * 1000);

          const uid = String((pl && pl.uid) || (acc && (acc.uid || acc.userId || acc.accountId)) || '').trim();
          const openId = String((pl && pl.openId) || (acc && acc.openId) || '').trim();
          const phone = String((acc && (acc.phone || acc.mobile || acc.account)) || '').trim();
          const nickname = String((acc && (acc.nickname || acc.userName || acc.name)) || '').trim();
          const roles = (Array.isArray(pl && pl.playerInfos) ? pl.playerInfos : []).map((r, idx) => ({
            roleId: String(r.playerUuid || r.roleId || ''),
            uid: String(r.playerUuid || r.roleId || ''),
            roleName: String(r.playerNick || r.roleName || '星临者'),
            serverId: String(r.serverId || ''),
            serverName: String(r.serverName || '官服'),
            isDefault: idx === 0,
          })).filter((r) => r.roleId || r.roleName);

          const store = await readStore();
          const existing = store.accounts.find((a) => (uid && a.uid === uid) || (openId && a.openId === openId));
          const id = existing ? existing.id : `mj${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          const record = {
            id,
            uid,
            openId,
            nickname: nickname || (roles[0] && roles[0].roleName) || phone || '蛮啾通行证',
            phone,
            roles,
            cookie: cookieStr,
            expiresAt,
            savedAt: now,
          };
          const nextAccounts = existing
            ? store.accounts.map((a) => (a.id === id ? record : a))
            : [...store.accounts, record];
          await writeStore({ version: MANJUU_STORE_VERSION, activeId: id, accounts: nextAccounts });
          finish({
            ok: true,
            account: publicAccount(record),
            accounts: nextAccounts.map(publicAccount),
            activeId: id,
            roles,
          });
        } catch {
          /* wait next tick */
        }
      }, 1200);

      timeout = setTimeout(() => {
        finish({ ok: false, cancelled: true, reason: '登录超时（5 分钟）' });
      }, 5 * 60 * 1000);
    });
  });

  ipcMain.handle('manjuu:status', async (_event, input = {}) => {
    const store = await readStore();
    const active = pickAccount(store, input && input.accountId ? input.accountId : store.activeId);
    if (!active) {
      return { ok: true, loggedIn: false, verified: false, expired: false, activeId: '', account: null, accounts: [], roles: [] };
    }
    const expired = isAccountExpired(active);
    return {
      ok: true,
      loggedIn: !expired,
      verified: !expired && Boolean(active.uid || active.roles.length),
      expired,
      reason: expired ? '蛮啾通行证登录已过期，请重新登录' : '',
      activeId: store.activeId,
      account: publicAccount(active),
      accounts: store.accounts.map(publicAccount),
      roles: expired ? [] : (active.roles || []),
    };
  });

  ipcMain.handle('manjuu:use-account', async (_event, input = {}) => {
    const store = await readStore();
    const id = String(input.accountId || input.id || '').trim();
    const found = store.accounts.find((a) => a.id === id);
    if (!found) return { ok: false, error: '找不到该蛮啾账号' };
    store.activeId = found.id;
    await writeStore(store);
    return {
      ok: true,
      activeId: store.activeId,
      account: publicAccount(found),
      accounts: store.accounts.map(publicAccount),
      roles: found.roles || [],
    };
  });

  ipcMain.handle('manjuu:logout', async (_event, input = {}) => {
    const store = await readStore();
    const nextAccounts = input && input.all === true
      ? []
      : (() => {
          const id = String(input.accountId || input.id || store.activeId || '').trim();
          return id ? store.accounts.filter((a) => a.id !== id) : [];
        })();
    const nextActive = nextAccounts[0] ? nextAccounts[0].id : '';
    await writeStore({ version: MANJUU_STORE_VERSION, activeId: nextActive, accounts: nextAccounts });
    if (!nextAccounts.length) {
      try {
        const ses = session.fromPartition(MANJUU_PARTITION);
        await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] });
      } catch { /* ignore */ }
    }
    return {
      ok: true,
      loggedIn: nextAccounts.length > 0,
      activeId: nextActive,
      accounts: nextAccounts.map(publicAccount),
    };
  });
}

module.exports = { installManjuuIpc };
