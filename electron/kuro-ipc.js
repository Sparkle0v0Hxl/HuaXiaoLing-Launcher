'use strict';

/**
 * 库街区（KuroBBS）账号体系与 IPC —— 鸣潮官方数据源。
 *
 * 凭据分层（全部通过 secret-store.js 走 safeStorage 加密存储，不落明文）：
 *   token  —— 库街区登录 JWT（eyJhbGci...）
 *   did    —— 设备标识（devCode / did）
 *   bat    —— roleBox 数据令牌（b-at，由 /aki/roleBox/requestToken 换取，过期自动续期）
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  ipcMain,
  BrowserWindow,
} = require('electron');
const { loadSecret, saveSecret } = require('./secret-store');

function installKuroIpc(ctx) {
  const { kuro, win } = ctx;

  const KURO_STORE_KEY = 'kuro-store';
  const KURO_STORE_VERSION = 1;

  async function readKuroStore() {
    const empty = { version: KURO_STORE_VERSION, accounts: [], activeId: '' };
    const raw = await loadSecret(KURO_STORE_KEY);
    if (!raw) return empty;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return empty;
    }
    if (!parsed || typeof parsed !== 'object') return empty;
    const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : [])
      .filter((item) => item && item.token)
      .map((item) => ({
        id: String(item.id || `kr${Math.random().toString(36).slice(2, 8)}`),
        token: String(item.token),
        did: String(item.did || '').trim() || kuro.randomDid(),
        bat: String(item.bat || ''),
        source: 'ios',
        userId: String(item.userId || kuro.decodeJwtUserId(item.token) || ''),
        roles: Array.isArray(item.roles) ? item.roles : [],
        savedAt: Number(item.savedAt) || 0,
      }));
    const activeId = accounts.some((item) => item.id === parsed.activeId)
      ? parsed.activeId
      : accounts[0]?.id || '';
    return { version: KURO_STORE_VERSION, accounts, activeId };
  }

  async function writeKuroStore(store) {
    await saveSecret(KURO_STORE_KEY, JSON.stringify(store));
  }

  function publicKuroAccount(account) {
    const roles = Array.isArray(account.roles) ? account.roles : [];
    const primary = roles[0] || null;
    const nickname = String((primary && (primary.roleName || primary.nickname)) || '');
    return {
      id: account.id,
      userId: account.userId,
      label: nickname || (account.userId ? `库街区 ${String(account.userId).slice(-6)}` : '库街区账号'),
      nickname,
      savedAt: account.savedAt || 0,
      roles,
    };
  }

  function pickKuroAccount(store, accountId) {
    const wanted = String(accountId || '').trim();
    if (wanted) {
      const found = store.accounts.find((item) => item.id === wanted);
      if (found) return found;
    }
    return store.accounts.find((item) => item.id === store.activeId) || store.accounts[0] || null;
  }

  function pickKuroRole(account, roleId) {
    const roles = Array.isArray(account && account.roles) ? account.roles : [];
    const wanted = String(roleId || '').trim();
    if (wanted) {
      const hit = roles.find((r) => String(r.roleId || r.uid) === wanted);
      if (hit) return hit;
    }
    return roles.find((r) => r.isDefault) || roles[0] || null;
  }

  function looksLikeJwt(val) {
    const s = String(val || '').trim();
    return s.length >= 30 && s.length <= 2048 && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s);
  }

  async function upsertKuroAccount({ token, did, source }) {
    const cleanToken = String(token || '').trim();
    const cleanDid = String(did || '').trim() || kuro.randomDid();
    if (!cleanToken) return { ok: false, error: '未获取到有效的库街区 Token' };

    const roleRes = await kuro.fetchRoleList(cleanToken, cleanDid, { source });
    if (!roleRes.ok) {
      return { ok: false, error: roleRes.error || '库街区 Token 校验失败', tokenInvalid: Boolean(roleRes.tokenInvalid) };
    }

    const usedSource = 'ios';
    const roles = Array.isArray(roleRes.roles) ? roleRes.roles : [];
    const userId = String((roles[0] && roles[0].userId) || kuro.decodeJwtUserId(cleanToken) || '');

    let bat = '';
    if (roles[0]) {
      const batRes = await kuro.requestBatToken(roles[0].roleId, roles[0].serverId, cleanToken, cleanDid);
      if (batRes.ok && batRes.bat) bat = batRes.bat;
    }

    const store = await readKuroStore();
    const existing = store.accounts.find((a) =>
      (userId && a.userId && a.userId === userId) || a.token === cleanToken
    );
    const id = existing ? existing.id : `kr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      token: cleanToken,
      did: cleanDid,
      bat,
      source: usedSource,
      userId,
      roles,
      savedAt: Date.now(),
    };
    const nextAccounts = existing
      ? store.accounts.map((a) => (a.id === id ? record : a))
      : [...store.accounts, record];
    const nextStore = { version: KURO_STORE_VERSION, accounts: nextAccounts, activeId: id };
    await writeKuroStore(nextStore);

    return {
      ok: true,
      account: publicKuroAccount(record),
      accounts: nextAccounts.map(publicKuroAccount),
      activeId: id,
    };
  }

  /**
   * 需要 b-at 的接口统一走这里：缺 b-at 或 10903 过期时自动重换并重试一次。
   */
  async function withBat(account, role, fn) {
    let bat = String(account.bat || '').trim();
    const source = account.source || 'ios';
    if (!bat) {
      const br = await kuro.requestBatToken(role.roleId, role.serverId, account.token, account.did, source);
      if (!br.ok) return br;
      bat = br.bat;
      account.bat = bat;
      const store = await readKuroStore();
      store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, bat } : a));
      await writeKuroStore(store);
    }
    let res = await fn(bat, source);
    if (!res.ok && res.batInvalid) {
      const br = await kuro.requestBatToken(role.roleId, role.serverId, account.token, account.did, source);
      if (!br.ok) return br;
      bat = br.bat;
      account.bat = bat;
      const store = await readKuroStore();
      store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, bat } : a));
      await writeKuroStore(store);
      res = await fn(bat, source);
    }
    return res;
  }

  async function ensureAccountAndRole(input = {}) {
    const store = await readKuroStore();
    const account = pickKuroAccount(store, input.accountId);
    if (!account) {
      return { ok: false, needLogin: true, error: '还没登录库街区账号' };
    }
    let role = pickKuroRole(account, input.roleId);
    if (!role) {
      const rr = await kuro.fetchRoleList(account.token, account.did, { source: account.source });
      if (!rr.ok) {
        return { ok: false, needLogin: Boolean(rr.tokenInvalid), error: rr.error || '读取鸣潮角色失败' };
      }
      account.roles = rr.roles || [];
      store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, roles: account.roles } : a));
      await writeKuroStore(store);
      role = pickKuroRole(account, input.roleId);
    }
    if (!role) {
      return { ok: false, error: '当前库街区账号下没有找到鸣潮角色，请先在库街区 App 绑定鸣潮角色' };
    }
    return { ok: true, store, account, role };
  }

  /* ── 内置库街区登录窗口（手机验证码 iOS sdkLogin + 粘贴 Token 双模式）── */
  let loginWin = null;
  let loginPromise = null;
  let loginServer = null;
  let loginSessionDid = '';
  let loginFinish = null;

  ipcMain.handle('kuro-login:send-sms', async (_event, input = {}) => {
    const mobile = String(input.mobile || '').trim();
    const geeTestData = input.geeTestData || '';
    const did = loginSessionDid || kuro.randomDid();
    return kuro.sendSmsCode(mobile, geeTestData, did.replace(/-/g, ''));
  });

  ipcMain.handle('kuro-login:submit-sms', async (_event, input = {}) => {
    const mobile = String(input.mobile || '').trim();
    const code = String(input.code || '').trim();
    const did = loginSessionDid || kuro.randomDid();
    const loginRes = await kuro.loginWithSms(mobile, code, did);
    if (!loginRes.ok) return loginRes;
    const saved = await upsertKuroAccount({ token: loginRes.token, did: loginRes.did || did, source: 'ios' });
    if (saved.ok && typeof loginFinish === 'function') {
      setTimeout(() => loginFinish && loginFinish(saved), 260);
    }
    return saved;
  });

  ipcMain.handle('kuro-login:submit-token', async (_event, input = {}) => {
    const token = String(input.token || '').trim();
    const did = String(input.did || '').trim() || loginSessionDid || kuro.randomDid();
    const saved = await upsertKuroAccount({ token, did, source: 'ios' });
    if (saved.ok && typeof loginFinish === 'function') {
      setTimeout(() => loginFinish && loginFinish(saved), 260);
    }
    return saved;
  });

  ipcMain.handle('kuro-login:cancel', async () => {
    if (typeof loginFinish === 'function') {
      loginFinish({ ok: false, cancelled: true, error: '已取消库街区登录' });
    }
    return { ok: true };
  });

  function openKuroLoginWindow() {
    if (loginPromise) {
      if (loginWin && !loginWin.isDestroyed()) loginWin.focus();
      return loginPromise;
    }
    loginPromise = new Promise((resolve) => {
      let finished = false;
      loginSessionDid = kuro.randomDid();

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

      const htmlPath = path.join(__dirname, 'kuro-login.html');
      let htmlBody = '';
      try {
        htmlBody = fs.readFileSync(htmlPath, 'utf8');
      } catch (err) {
        finish({ ok: false, error: `缺少库街区登录页文件：${String((err && err.message) || err)}` });
        return;
      }

      loginServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(htmlBody);
      });

      loginServer.on('error', (err) => {
        finish({ ok: false, error: `启动登录窗口服务失败：${String((err && err.message) || err)}` });
      });

      loginServer.listen(0, '127.0.0.1', () => {
        if (finished) return;
        const addr = loginServer.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        if (!port) {
          finish({ ok: false, error: '无法分配本地登录端口' });
          return;
        }
        const parent = win && !win.isDestroyed() ? win : null;
        loginWin = new BrowserWindow({
          width: 480,
          height: 620,
          resizable: false,
          parent: parent || undefined,
          title: '登录库街区（鸣潮）',
          autoHideMenuBar: true,
          backgroundColor: '#0f172a',
          webPreferences: {
            preload: path.join(__dirname, 'kuro-login-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
          },
        });

        loginWin.on('closed', () => {
          finish({ ok: false, cancelled: true, error: '已取消库街区登录' });
        });

        loginWin.loadURL(`http://127.0.0.1:${port}/`).catch(() => {});
      });
    });
    return loginPromise;
  }

  /* ── IPC 注册 ── */
  ipcMain.handle('kuro:login', async () => openKuroLoginWindow());

  ipcMain.handle('kuro:login-token', async (_event, input = {}) => {
    const token = String(input.token || '').trim();
    const did = String(input.did || '').trim();
    if (!token) return { ok: false, error: '请粘贴库街区 Token' };
    return upsertKuroAccount({ token, did, source: 'ios' });
  });

  ipcMain.handle('kuro:status', async (_event, input = {}) => {
    const store = await readKuroStore();
    const active = pickKuroAccount(store, input && input.accountId ? input.accountId : store.activeId);
    if (!active) {
      return {
        ok: true,
        loggedIn: false,
        verified: false,
        activeId: '',
        account: null,
        accounts: [],
        roles: [],
      };
    }
    if (input && input.verify === true) {
      const rr = await kuro.fetchRoleList(active.token, active.did, { source: active.source }).catch((e) => ({
        ok: false,
        error: String((e && e.message) || e || '网络校验失败'),
      }));
      if (rr && rr.ok) {
        active.roles = Array.isArray(rr.roles) ? rr.roles : (active.roles || []);
        store.accounts = store.accounts.map((a) => (a.id === active.id ? { ...a, roles: active.roles } : a));
        await writeKuroStore(store).catch(() => {});
        return {
          ok: true,
          loggedIn: true,
          verified: true,
          expired: false,
          activeId: store.activeId,
          account: publicKuroAccount(active),
          accounts: store.accounts.map(publicKuroAccount),
          roles: active.roles || [],
        };
      }
      if (rr && (rr.tokenInvalid || Number(rr.code) === 220 || Number(rr.code) === 10901)) {
        return {
          ok: true,
          loggedIn: false,
          verified: false,
          expired: true,
          tokenInvalid: true,
          reason: '库街区登录已过期，请重新登录',
          activeId: store.activeId,
          account: publicKuroAccount(active),
          accounts: store.accounts.map(publicKuroAccount),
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
        account: publicKuroAccount(active),
        accounts: store.accounts.map(publicKuroAccount),
        roles: active.roles || [],
      };
    }
    return {
      ok: true,
      loggedIn: true,
      verified: false,
      activeId: store.activeId,
      account: publicKuroAccount(active),
      accounts: store.accounts.map(publicKuroAccount),
      roles: active.roles || [],
    };
  });

  ipcMain.handle('kuro:roles', async (_event, input = {}) => {
    const store = await readKuroStore();
    const account = pickKuroAccount(store, input.accountId);
    if (!account) return { ok: false, needLogin: true, error: '还没登录库街区账号' };
    const rr = await kuro.fetchRoleList(account.token, account.did, { source: account.source });
    if (!rr.ok) return rr;
    account.roles = rr.roles || [];
    store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, roles: account.roles } : a));
    await writeKuroStore(store);
    return { ok: true, roles: account.roles, account: publicKuroAccount(account) };
  });

  ipcMain.handle('kuro:use-account', async (_event, input = {}) => {
    const store = await readKuroStore();
    const id = String(input.accountId || input.id || '').trim();
    const found = store.accounts.find((a) => a.id === id);
    if (!found) return { ok: false, error: '找不到该库街区账号' };
    store.activeId = found.id;
    await writeKuroStore(store);
    return {
      ok: true,
      activeId: store.activeId,
      account: publicKuroAccount(found),
      accounts: store.accounts.map(publicKuroAccount),
      roles: found.roles || [],
    };
  });

  ipcMain.handle('kuro:logout', async (_event, input = {}) => {
    const store = await readKuroStore();
    const nextAccounts = input && input.all === true
      ? []
      : (() => {
          const id = String(input.accountId || input.id || store.activeId || '').trim();
          return id ? store.accounts.filter((a) => a.id !== id) : [];
        })();
    const nextActive = nextAccounts[0] ? nextAccounts[0].id : '';
    await writeKuroStore({ version: KURO_STORE_VERSION, accounts: nextAccounts, activeId: nextActive });
    return {
      ok: true,
      loggedIn: nextAccounts.length > 0,
      activeId: nextActive,
      accounts: nextAccounts.map(publicKuroAccount),
    };
  });

  ipcMain.handle('kuro:note', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    let bat = String(account.bat || '').trim();
    if (!bat) {
      const br = await kuro.requestBatToken(role.roleId, role.serverId, account.token, account.did);
      if (br.ok && br.bat) {
        bat = br.bat;
        account.bat = bat;
        const store = await readKuroStore();
        store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, bat } : a));
        await writeKuroStore(store);
      }
    }
    let res = await kuro.fetchDailyNote(role.roleId, role.serverId, account.token, bat, account.did);
    if (!res.ok && res.batInvalid) {
      const br = await kuro.requestBatToken(role.roleId, role.serverId, account.token, account.did);
      if (br.ok && br.bat) {
        bat = br.bat;
        account.bat = bat;
        const store = await readKuroStore();
        store.accounts = store.accounts.map((a) => (a.id === account.id ? { ...a, bat } : a));
        await writeKuroStore(store);
        res = await kuro.fetchDailyNote(role.roleId, role.serverId, account.token, bat, account.did);
      }
    }
    if (!res.ok) {
      return { ...res, needLogin: Boolean(res.tokenInvalid || Number(res.code) === 220 || Number(res.code) === 10901) };
    }
    return { ok: true, data: res.data, role, accountId: account.id };
  });

  ipcMain.handle('kuro:record', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    const feature = String(input.feature || 'wuwa-tower');
    // 先尝试刷新一次，失败不阻断查询
    await withBat(account, role, (bat, source) =>
      kuro.refreshRoleBox(role.roleId, role.serverId, bat, account.did, source)
    ).catch(() => {});

    if (feature === 'wuwa-slash') {
      const res = await withBat(account, role, (bat, source) =>
        kuro.fetchSlashDetail(role.roleId, role.serverId, bat, account.did, source)
      );
      if (!res.ok) return res;
      return {
        ok: true,
        feature,
        data: res.data,
        view: kuro.normalizeSlashView(res.data, role),
        role,
        accountId: account.id,
      };
    }

    const res = await withBat(account, role, (bat, source) =>
      kuro.fetchTowerDetail(role.roleId, role.serverId, bat, account.did, source)
    );
    if (!res.ok) return res;
    return {
      ok: true,
      feature: 'wuwa-tower',
      data: res.data,
      view: kuro.normalizeTowerView(res.data, role),
      role,
      accountId: account.id,
    };
  });

  ipcMain.handle('kuro:sign', async (_event, input = {}) => {
    const ctxRes = await ensureAccountAndRole(input);
    if (!ctxRes.ok) return ctxRes;
    const { account, role } = ctxRes;
    return withBat(account, role, (bat, source) =>
      kuro.signIn(role.roleId, role.serverId, account.userId || role.userId, account.token, bat, account.did, source)
    );
  });

  /* ── 供 codex-ipc.js 调用的桥接方法 ── */
  return {
    async getStatus() {
      const store = await readKuroStore();
      const active = pickKuroAccount(store, store.activeId);
      return { loggedIn: Boolean(active), activeId: store.activeId, account: active ? publicKuroAccount(active) : null };
    },
    async fetchWuwaRoleList(input = {}) {
      const ctxRes = await ensureAccountAndRole(input);
      if (!ctxRes.ok) return ctxRes;
      const { account, role } = ctxRes;
      await withBat(account, role, (bat, source) =>
        kuro.refreshRoleBox(role.roleId, role.serverId, bat, account.did, source)
      ).catch(() => {});
      const res = await withBat(account, role, (bat, source) =>
        kuro.fetchRoleData(role.roleId, role.serverId, bat, account.did, source)
      );
      if (!res.ok) return res;
      return { ok: true, data: res.data, role, accountId: account.id };
    },
    async fetchWuwaRoleDetail(input = {}) {
      const charId = String(input.charId || '').trim();
      if (!charId) return { ok: false, error: '缺少共鸣者 ID' };
      const ctxRes = await ensureAccountAndRole(input);
      if (!ctxRes.ok) return ctxRes;
      const { account, role } = ctxRes;
      const res = await withBat(account, role, (bat, source) =>
        kuro.fetchRoleDetail(charId, role.roleId, role.serverId, bat, account.did, source)
      );
      if (!res.ok) return res;
      return { ok: true, data: res.data, role, accountId: account.id };
    },
  };
}

module.exports = { installKuroIpc };
