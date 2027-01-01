'use strict';

/**
 * 塔吉多（异环官方社区）账号体系与 IPC。
 *
 * 凭据通过 safeStorage 加密保存，支持多账号、自动续期、联网验活、
 * 实时便笺（roleHome）、都市档案战绩、游戏/社区双签到与异能者面板。
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { ipcMain, BrowserWindow } = require('electron');
const { loadSecret, saveSecret } = require('./secret-store');

const TAJIDUO_STORE_KEY = 'tajiduo-store';
const TAJIDUO_STORE_VERSION = 1;
const ACCESS_TOKEN_TTL_MS = 45 * 60 * 1000;

function installTajiduoIpc(ctx) {
  const { tajiduo, win } = ctx;

  async function readStore() {
    const empty = { version: TAJIDUO_STORE_VERSION, activeId: '', accounts: [] };
    const raw = await loadSecret(TAJIDUO_STORE_KEY);
    if (!raw) return empty;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return empty; }
    if (!parsed || typeof parsed !== 'object') return empty;
    const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : [])
      .filter((a) => a && a.refreshToken)
      .map((a) => ({
        id: String(a.id || `tjd${Math.random().toString(36).slice(2, 8)}`),
        deviceId: String(a.deviceId || tajiduo.makeDeviceId()),
        accessToken: String(a.accessToken || ''),
        refreshToken: String(a.refreshToken || ''),
        centerUid: String(a.centerUid || ''),
        nickname: String(a.nickname || ''),
        avatarUrl: String(a.avatarUrl || ''),
        roles: Array.isArray(a.roles) ? a.roles : [],
        tokenAt: Number(a.tokenAt) || 0,
        savedAt: Number(a.savedAt) || 0,
      }));
    const activeId = accounts.some((a) => a.id === parsed.activeId)
      ? parsed.activeId
      : (accounts[0]?.id || '');
    return { version: TAJIDUO_STORE_VERSION, activeId, accounts };
  }

  async function writeStore(store) {
    await saveSecret(TAJIDUO_STORE_KEY, JSON.stringify(store));
  }

  function publicAccount(a) {
    const roles = Array.isArray(a.roles) ? a.roles : [];
    const primary = roles.find((r) => r && r.isDefault) || roles[0] || null;
    const label = String((primary && primary.roleName) || a.nickname || (a.centerUid ? `塔吉多 ${a.centerUid}` : '塔吉多账号'));
    return {
      id: a.id,
      centerUid: a.centerUid,
      label,
      nickname: a.nickname || label,
      avatarUrl: a.avatarUrl || '',
      savedAt: a.savedAt || 0,
      roles,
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

  function pickRole(account, roleId) {
    const roles = Array.isArray(account && account.roles) ? account.roles : [];
    const wanted = String(roleId || '').trim();
    if (wanted) {
      const hit = roles.find((r) => String(r.roleId || r.uid) === wanted);
      if (hit) return hit;
    }
    return roles.find((r) => r && r.isDefault) || roles[0] || null;
  }

  const refreshInFlight = new Map();

  async function refreshAccountOnce(accountId, expectedRefreshToken) {
    if (refreshInFlight.has(accountId)) {
      return refreshInFlight.get(accountId);
    }
    const task = (async () => {
      const st = await readStore();
      const latest = st.accounts.find((a) => a.id === accountId);
      if (!latest || !latest.refreshToken) {
        return { ok: false, tokenInvalid: true, needLogin: true, error: '还没登录塔吉多账号' };
      }
      // 并发请求中另一条已经刚刚刷过 token 了，直接复用，避免同一 refreshToken 被重复消费导致 402
      if (
        latest.accessToken &&
        latest.tokenAt &&
        Date.now() - latest.tokenAt < ACCESS_TOKEN_TTL_MS &&
        expectedRefreshToken &&
        latest.refreshToken !== expectedRefreshToken
      ) {
        return { ok: true, account: latest };
      }
      const rf = await tajiduo.refreshSession(latest.refreshToken, latest.deviceId, latest.centerUid);
      if (!rf.ok) return rf;
      const updated = {
        ...latest,
        accessToken: rf.accessToken,
        refreshToken: rf.refreshToken || latest.refreshToken,
        centerUid: rf.centerUid || latest.centerUid,
        tokenAt: Date.now(),
      };
      const st2 = await readStore();
      st2.accounts = st2.accounts.map((a) => (a.id === accountId ? { ...a, ...updated } : a));
      await writeStore(st2).catch(() => {});
      return { ok: true, account: updated };
    })();
    refreshInFlight.set(accountId, task);
    try {
      return await task;
    } finally {
      if (refreshInFlight.get(accountId) === task) refreshInFlight.delete(accountId);
    }
  }

  async function withAccessToken(account, fn) {
    const expired = !account.accessToken || !account.tokenAt || (Date.now() - account.tokenAt > ACCESS_TOKEN_TTL_MS);
    if (expired) {
      const rf = await refreshAccountOnce(account.id, account.refreshToken);
      if (rf.ok && rf.account) {
        account.accessToken = rf.account.accessToken;
        account.refreshToken = rf.account.refreshToken;
        account.centerUid = rf.account.centerUid;
        account.tokenAt = rf.account.tokenAt;
      } else if (!account.accessToken || rf.tokenInvalid) {
        return rf;
      }
    }
    let res = await fn(account.accessToken, account.deviceId);
    if (!res.ok && res.tokenInvalid) {
      const rf = await refreshAccountOnce(account.id, account.refreshToken);
      if (!rf.ok) return { ...rf, tokenInvalid: true, needLogin: true };
      if (rf.account) {
        account.accessToken = rf.account.accessToken;
        account.refreshToken = rf.account.refreshToken;
        account.centerUid = rf.account.centerUid;
        account.tokenAt = rf.account.tokenAt;
      }
      res = await fn(account.accessToken, account.deviceId);
    }
    return res;
  }

  async function upsertAccount({ accessToken, refreshToken, centerUid, deviceId }) {
    const dev = String(deviceId || '').trim() || tajiduo.makeDeviceId();
    const [infoRes, rolesRes] = await Promise.all([
      tajiduo.getUserFullInfo(accessToken, dev).catch(() => null),
      tajiduo.getGameRoles(accessToken, dev).catch(() => null),
    ]);
    const uid = String(centerUid || (infoRes && infoRes.uid) || '').trim();
    const nickname = String((infoRes && infoRes.nickname) || '');
    const avatarUrl = String((infoRes && infoRes.avatarUrl) || '');
    const roles = (rolesRes && rolesRes.ok && Array.isArray(rolesRes.roles)) ? rolesRes.roles : [];

    const store = await readStore();
    const existing = store.accounts.find((a) => (uid && a.centerUid === uid) || a.refreshToken === refreshToken);
    const id = existing ? existing.id : `tjd${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      deviceId: dev,
      accessToken,
      refreshToken,
      centerUid: uid,
      nickname,
      avatarUrl,
      roles,
      tokenAt: Date.now(),
      savedAt: Date.now(),
    };
    const nextAccounts = existing
      ? store.accounts.map((a) => (a.id === id ? record : a))
      : [...store.accounts, record];
    await writeStore({ version: TAJIDUO_STORE_VERSION, activeId: id, accounts: nextAccounts });
    return {
      ok: true,
      account: publicAccount(record),
      accounts: nextAccounts.map(publicAccount),
      activeId: id,
      roles,
    };
  }

  async function ensureAccountAndRole(input = {}) {
    const store = await readStore();
    const account = pickAccount(store, input.accountId);
    if (!account) return { ok: false, needLogin: true, error: '还没登录塔吉多账号' };
    let role = pickRole(account, input.roleId);
    if (!role) {
      const rr = await withAccessToken(account, (at, dev) => tajiduo.getGameRoles(at, dev));
      if (!rr.ok) return { ...rr, needLogin: Boolean(rr.tokenInvalid) };
      account.roles = rr.roles || [];
      store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, roles: account.roles } : a));
      await writeStore(store).catch(() => {});
      role = pickRole(account, input.roleId);
    }
    if (!role) {
      return { ok: false, error: '该塔吉多账号下没有找到异环角色，请先在塔吉多 App 绑定异环角色' };
    }
    return { ok: true, store, account, role };
  }

  /* ── 内置登录窗口 ── */
  let loginWin = null;
  let loginPromise = null;
  let loginServer = null;
  let loginSessionDev = '';
  let loginFinish = null;

  ipcMain.handle('tajiduo-login:send-sms', async (_event, input = {}) => {
    const dev = loginSessionDev || tajiduo.makeDeviceId();
    loginSessionDev = dev;
    return tajiduo.sendSmsCode(input.mobile, dev);
  });

  ipcMain.handle('tajiduo-login:submit-sms', async (_event, input = {}) => {
    const dev = loginSessionDev || tajiduo.makeDeviceId();
    const lr = await tajiduo.loginWithSms(input.mobile, input.code, dev);
    if (!lr.ok) return lr;
    const uc = await tajiduo.userCenterLogin(lr.token, lr.userId, lr.deviceId || dev);
    if (!uc.ok) return uc;
    const saved = await upsertAccount({
      accessToken: uc.accessToken,
      refreshToken: uc.refreshToken,
      centerUid: uc.centerUid,
      deviceId: lr.deviceId || dev,
    });
    if (saved.ok && typeof loginFinish === 'function') {
      setTimeout(() => loginFinish && loginFinish(saved), 260);
    }
    return saved;
  });

  ipcMain.handle('tajiduo-login:submit-token', async (_event, input = {}) => {
    const rt = String(input.refreshToken || '').trim();
    if (!rt) return { ok: false, error: '请粘贴塔吉多 refreshToken' };
    const dev = loginSessionDev || tajiduo.makeDeviceId();
    const rf = await tajiduo.refreshSession(rt, dev);
    if (!rf.ok) return rf;
    const saved = await upsertAccount({
      accessToken: rf.accessToken,
      refreshToken: rf.refreshToken,
      centerUid: rf.centerUid,
      deviceId: dev,
    });
    if (saved.ok && typeof loginFinish === 'function') {
      setTimeout(() => loginFinish && loginFinish(saved), 260);
    }
    return saved;
  });

  ipcMain.handle('tajiduo-login:cancel', async () => {
    if (typeof loginFinish === 'function') {
      loginFinish({ ok: false, cancelled: true, error: '已取消塔吉多登录' });
    }
    return { ok: true };
  });

  function openLoginWindow() {
    if (loginPromise) {
      if (loginWin && !loginWin.isDestroyed()) loginWin.focus();
      return loginPromise;
    }
    loginPromise = new Promise((resolve) => {
      let finished = false;
      loginSessionDev = tajiduo.makeDeviceId();
      const finish = (result) => {
        if (finished) return;
        finished = true;
        loginFinish = null;
        if (loginServer) {
          try { loginServer.close(); } catch { /* ignore */ }
          loginServer = null;
        }
        if (loginWin && !loginWin.isDestroyed()) {
          try { loginWin.close(); } catch { /* ignore */ }
        }
        loginWin = null;
        loginPromise = null;
        resolve(result);
      };
      loginFinish = finish;

      let htmlBody = '';
      try {
        htmlBody = fs.readFileSync(path.join(__dirname, 'tajiduo-login.html'), 'utf8');
      } catch (err) {
        finish({ ok: false, error: `缺少塔吉多登录页：${String((err && err.message) || err)}` });
        return;
      }

      loginServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(htmlBody);
      });
      loginServer.on('error', (err) => {
        finish({ ok: false, error: `启动登录服务失败：${String((err && err.message) || err)}` });
      });
      loginServer.listen(0, '127.0.0.1', () => {
        if (finished) return;
        const addr = loginServer.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        if (!port) { finish({ ok: false, error: '无法分配登录端口' }); return; }
        const parent = win && !win.isDestroyed() ? win : null;
        loginWin = new BrowserWindow({
          width: 480,
          height: 580,
          resizable: false,
          parent: parent || undefined,
          title: '登录塔吉多（异环）',
          autoHideMenuBar: true,
          backgroundColor: '#101622',
          webPreferences: {
            preload: path.join(__dirname, 'tajiduo-login-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        loginWin.on('closed', () => finish({ ok: false, cancelled: true, error: '已取消塔吉多登录' }));
        loginWin.loadURL(`http://127.0.0.1:${port}/`).catch(() => {});
      });
    });
    return loginPromise;
  }

  /* ── 对外 IPC ── */
  ipcMain.handle('tajiduo:login', async () => openLoginWindow());

  ipcMain.handle('tajiduo:login-token', async (_event, input = {}) => {
    const rt = String(input.refreshToken || input.token || '').trim();
    if (!rt) return { ok: false, error: '请粘贴塔吉多 refreshToken' };
    const dev = tajiduo.makeDeviceId();
    const rf = await tajiduo.refreshSession(rt, dev);
    if (!rf.ok) return rf;
    return upsertAccount({ accessToken: rf.accessToken, refreshToken: rf.refreshToken, centerUid: rf.centerUid, deviceId: dev });
  });

  ipcMain.handle('tajiduo:status', async (_event, input = {}) => {
    const store = await readStore();
    const active = pickAccount(store, input && input.accountId ? input.accountId : store.activeId);
    if (!active) {
      return { ok: true, loggedIn: false, verified: false, activeId: '', account: null, accounts: [], roles: [] };
    }
    if (input && input.verify === true) {
      const rr = await withAccessToken(active, (at, dev) => tajiduo.getGameRoles(at, dev));
      if (rr && rr.ok) {
        active.roles = Array.isArray(rr.roles) ? rr.roles : (active.roles || []);
        const st2 = await readStore();
        st2.accounts = st2.accounts.map((a) => (a.id === active.id ? { ...a, roles: active.roles } : a));
        await writeStore(st2).catch(() => {});
        return {
          ok: true,
          loggedIn: true,
          verified: true,
          expired: false,
          activeId: st2.activeId,
          account: publicAccount(active),
          accounts: st2.accounts.map(publicAccount),
          roles: active.roles || [],
        };
      }
      if (rr && rr.tokenInvalid) {
        return {
          ok: true,
          loggedIn: false,
          verified: false,
          expired: true,
          tokenInvalid: true,
          reason: '塔吉多登录已过期，请重新登录',
          activeId: store.activeId,
          account: publicAccount(active),
          accounts: store.accounts.map(publicAccount),
          roles: [],
        };
      }
      return {
        ok: true,
        loggedIn: true,
        verified: false,
        expired: false,
        reason: String((rr && rr.error) || ''),
        activeId: store.activeId,
        account: publicAccount(active),
        accounts: store.accounts.map(publicAccount),
        roles: active.roles || [],
      };
    }
    return {
      ok: true,
      loggedIn: true,
      verified: false,
      activeId: store.activeId,
      account: publicAccount(active),
      accounts: store.accounts.map(publicAccount),
      roles: active.roles || [],
    };
  });

  ipcMain.handle('tajiduo:roles', async (_event, input = {}) => {
    const store = await readStore();
    const account = pickAccount(store, input.accountId);
    if (!account) return { ok: false, needLogin: true, error: '还没登录塔吉多账号' };
    const rr = await withAccessToken(account, (at, dev) => tajiduo.getGameRoles(at, dev));
    if (!rr.ok) return rr;
    account.roles = rr.roles || [];
    const st2 = await readStore();
    st2.accounts = st2.accounts.map((a) => (a.id === account.id ? { ...a, roles: account.roles } : a));
    await writeStore(st2).catch(() => {});
    return { ok: true, roles: account.roles, account: publicAccount(account) };
  });

  ipcMain.handle('tajiduo:use-account', async (_event, input = {}) => {
    const store = await readStore();
    const id = String(input.accountId || input.id || '').trim();
    const found = store.accounts.find((a) => a.id === id);
    if (!found) return { ok: false, error: '找不到该塔吉多账号' };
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

  ipcMain.handle('tajiduo:logout', async (_event, input = {}) => {
    const store = await readStore();
    const nextAccounts = input && input.all === true
      ? []
      : (() => {
          const id = String(input.accountId || input.id || store.activeId || '').trim();
          return id ? store.accounts.filter((a) => a.id !== id) : [];
        })();
    const nextActive = nextAccounts[0] ? nextAccounts[0].id : '';
    await writeStore({ version: TAJIDUO_STORE_VERSION, activeId: nextActive, accounts: nextAccounts });
    return {
      ok: true,
      loggedIn: nextAccounts.length > 0,
      activeId: nextActive,
      accounts: nextAccounts.map(publicAccount),
    };
  });

  function normalizeNteGender(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (s === '2' || s === 'female' || s === 'f' || s === '女') return 'female';
    if (s === '1' || s === 'male' || s === 'm' || s === '男') return 'male';
    return '';
  }

  async function saveRoleGender(accountId, roleId, gender) {
    const g = normalizeNteGender(gender);
    if (!g || !accountId || !roleId) return;
    try {
      const st = await readStore();
      let changed = false;
      st.accounts = st.accounts.map((a) => {
        if (a.id !== accountId || !Array.isArray(a.roles)) return a;
        const nextRoles = a.roles.map((r) => {
          if (r && String(r.roleId || r.uid) === String(roleId) && r.gender !== g) {
            changed = true;
            return { ...r, gender: g };
          }
          return r;
        });
        return { ...a, roles: nextRoles };
      });
      if (changed) await writeStore(st).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  ipcMain.handle('tajiduo:note', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    const res = await withAccessToken(account, (at, dev) => tajiduo.fetchRoleHome(at, dev, role.roleId));
    if (!res.ok) return { ...res, needLogin: Boolean(res.tokenInvalid) };
    const g = normalizeNteGender(res.data && res.data.gender);
    if (g && role.gender !== g) {
      role.gender = g;
      saveRoleGender(account.id, role.roleId || role.uid, g).catch(() => {});
    }
    return { ok: true, data: res.data, role, accountId: account.id };
  });

  ipcMain.handle('tajiduo:record', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    const feature = String(input.feature || 'nte-explore');
    const homeRes = await withAccessToken(account, (at, dev) => tajiduo.fetchRoleHome(at, dev, role.roleId));
    if (!homeRes.ok) return { ...homeRes, needLogin: Boolean(homeRes.tokenInvalid) };

    if (feature === 'nte-assets') {
      const [hRes, vRes] = await Promise.all([
        withAccessToken(account, (at, dev) => tajiduo.fetchRealestate(at, dev, role.roleId)),
        withAccessToken(account, (at, dev) => tajiduo.fetchVehicles(at, dev, role.roleId)),
      ]);
      const view = tajiduo.normalizeAssetsView(
        hRes.ok ? hRes.data : null,
        vRes.ok ? vRes.data : null,
        homeRes.data,
        role
      );
      return { ok: true, feature, data: { houses: hRes.data, vehicles: vRes.data, home: homeRes.data }, view, role, accountId: account.id };
    }

    const [aRes, cRes] = await Promise.all([
      withAccessToken(account, (at, dev) => tajiduo.fetchAreaProgress(at, dev, role.roleId)),
      withAccessToken(account, (at, dev) => tajiduo.fetchAchieveProgress(at, dev, role.roleId)),
    ]);
    const view = tajiduo.normalizeExploreView(
      aRes.ok ? aRes.data : null,
      cRes.ok ? cRes.data : null,
      homeRes.data,
      role
    );
    return { ok: true, feature: 'nte-explore', data: { areas: aRes.data, achieve: cRes.data, home: homeRes.data }, view, role, accountId: account.id };
  });

  ipcMain.handle('tajiduo:sign', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    return withAccessToken(account, (at, dev) => tajiduo.signInAll(at, dev, role.roleId));
  });

  /* ── 供 codex-ipc.js 调用的桥接 ── */
  return {
    async getStatus() {
      const store = await readStore();
      const active = pickAccount(store, store.activeId);
      return { loggedIn: Boolean(active), activeId: store.activeId, account: active ? publicAccount(active) : null };
    },
    async getPlayerGender(input = {}) {
      const store = await readStore();
      const account = pickAccount(store, input && input.accountId ? input.accountId : store.activeId);
      if (!account) return '';
      const role = pickRole(account, input && input.roleId);
      return normalizeNteGender(role && role.gender);
    },
    async fetchNteRoleList(input = {}) {
      const ctxRes = await ensureAccountAndRole(input);
      if (!ctxRes.ok) return ctxRes;
      const { account, role } = ctxRes;
      const [res, homeRes] = await Promise.all([
        withAccessToken(account, (at, dev) => tajiduo.fetchRoleCharacters(at, dev, role.roleId)),
        withAccessToken(account, (at, dev) => tajiduo.fetchRoleHome(at, dev, role.roleId)).catch(() => null),
      ]);
      if (!res.ok) return { ...res, needLogin: Boolean(res.tokenInvalid) };
      const gender = normalizeNteGender((homeRes && homeRes.ok && homeRes.data && homeRes.data.gender) || role.gender);
      if (gender && role.gender !== gender) {
        role.gender = gender;
        saveRoleGender(account.id, role.roleId || role.uid, gender).catch(() => {});
      }
      return { ok: true, data: res.data, role, accountId: account.id, gender };
    },
  };
}

module.exports = { installTajiduoIpc };
