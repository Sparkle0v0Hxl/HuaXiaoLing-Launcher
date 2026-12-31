'use strict';

/**
 * 崩坏3 渠道扫码器 IPC、加密账号存储与独立窗口管理。
 *
 * 所有账号凭据（官服 SToken/MID、B服 AccessKey、自定义 ComboToken）
 * 均通过 secret-store.js 走系统 safeStorage 加密落盘，不写明文、不打印日志。
 */

const http = require('node:http');
const path = require('node:path');
const { ipcMain, BrowserWindow, desktopCapturer, shell } = require('electron');
const { loadSecret, saveSecret } = require('./secret-store');
const stokenLogin = require('./stoken-login');
const scanner = require('./bh3-scanner');

const STORE_KEY = 'bh3-scanner-store';
const STORE_VERSION = 1;

const CHANNEL_LABELS = {
  official: '官服',
  bilibili: 'B服',
  yyb: '应用宝',
  wegame: 'WeGame',
  custom: '自定义渠道',
};

function maskUid(uid) {
  const s = String(uid || '').trim();
  if (s.length <= 4) return s || '—';
  return `${s.slice(0, 2)}***${s.slice(-3)}`;
}

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * 弹出官方可见极验 v3（Geetest v3）滑块验证窗口（由用户手动拖动完成）。
 * 临时本地 HTTP 服务在验证完成或窗口关闭时立即释放，不留端口泄漏。
 */
function openBiliGeetestWindow(parentWin, { gt, challenge, gt_user_id }) {
  return new Promise((resolve) => {
    let settled = false;
    let modalWin = null;
    let server = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        if (modalWin && !modalWin.isDestroyed()) modalWin.close();
      } catch {
        /* ignore */
      }
      try {
        if (server) server.close();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>B站安全验证 · 花筱灵启动器</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%;
    background: #161822; color: #f3f5fa;
    font-family: "Segoe UI Variable Text", "Microsoft YaHei UI", system-ui, sans-serif;
    display: flex; align-items: center; justify-content: center;
  }
  .card {
    width: 340px; padding: 22px 20px; border-radius: 14px;
    background: #1f2230; border: 1px solid rgba(255,255,255,0.1);
    box-shadow: 0 16px 40px rgba(0,0,0,0.45);
    text-align: center;
  }
  h2 { margin: 0 0 6px; font-size: 16px; }
  p { margin: 0 0 16px; font-size: 12.5px; color: #9aa4b8; line-height: 1.5; }
  #captcha-box { min-height: 46px; display: flex; align-items: center; justify-content: center; }
  .status { margin-top: 12px; font-size: 12px; color: #f48fb1; min-height: 18px; }
</style>
<script src="https://static.geetest.com/static/tools/gt.js"></script>
</head>
<body>
  <div class="card">
    <h2>B站账号安全验证</h2>
    <p>请手动完成下方极验滑块验证，验证通过后将自动继续登录。</p>
    <div id="captcha-box">正在加载极验组件…</div>
    <div class="status" id="status"></div>
  </div>
  <script>
    (function () {
      var box = document.getElementById('captcha-box');
      var statusEl = document.getElementById('status');
      if (typeof window.initGeetest !== 'function') {
        box.textContent = '极验脚本加载失败，请检查网络后重试';
        return;
      }
      window.initGeetest({
        gt: ${JSON.stringify(String(gt || ''))},
        challenge: ${JSON.stringify(String(challenge || ''))},
        offline: false,
        new_captcha: true,
        product: 'popup',
        width: '100%'
      }, function (captchaObj) {
        box.textContent = '';
        captchaObj.appendTo('#captcha-box');
        captchaObj.onReady(function () {
          statusEl.textContent = '请点击上方按钮完成拼图验证';
        });
        captchaObj.onSuccess(function () {
          var res = captchaObj.getValidate();
          if (!res) {
            statusEl.textContent = '未获取到验证凭据，请重试';
            return;
          }
          statusEl.textContent = '验证通过，正在提交登录…';
          fetch('/callback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              challenge: res.geetest_challenge,
              validate: res.geetest_validate,
              seccode: res.geetest_seccode
            })
          }).catch(function () {});
        });
        captchaObj.onError(function () {
          statusEl.textContent = '验证加载出错，请关闭窗口后重试';
        });
      });
    })();
  </script>
</body>
</html>`;

    server = http.createServer((req, res) => {
      if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (req.method === 'POST' && req.url === '/callback') {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 16384) req.destroy();
        });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
          try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.validate && parsed.challenge) {
              finish({
                ok: true,
                captcha: {
                  gt_user_id: String(gt_user_id || ''),
                  challenge: String(parsed.challenge),
                  validate: String(parsed.validate),
                },
              });
              return;
            }
          } catch {
            /* ignore */
          }
          finish({ ok: false, error: '极验回调数据无效' });
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      if (!port) {
        finish({ ok: false, error: '无法启动本地验证服务' });
        return;
      }
      modalWin = new BrowserWindow({
        width: 420,
        height: 500,
        resizable: false,
        parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
        modal: Boolean(parentWin && !parentWin.isDestroyed()),
        autoHideMenuBar: true,
        backgroundColor: '#161822',
        title: 'B站安全验证',
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      modalWin.on('closed', () => {
        finish({ ok: false, cancelled: true, error: '已取消安全验证' });
      });
      modalWin.loadURL(`http://127.0.0.1:${port}/`).catch((err) => {
        finish({ ok: false, error: `打开验证窗口失败：${err.message}` });
      });
    });

    server.on('error', (err) => {
      finish({ ok: false, error: `本地验证服务启动失败：${err.message}` });
    });
  });
}

/**
 * 打开隔离的手机版 QQ 网页授权窗口（用于应用宝 / WeGame 渠道），
 * 自动拦截 auth:// 回调提取 openid 与 access_token，不弹窗外链协议提示。
 */
function openQqWebLoginWindow(parentWin, mode) {
  return new Promise((resolve) => {
    let settled = false;
    let capturedUin = '';
    const partition = `temp:bh3-qq-${Date.now().toString(36)}`;
    const authWin = new BrowserWindow({
      width: 440,
      height: 640,
      resizable: true,
      parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
      modal: Boolean(parentWin && !parentWin.isDestroyed()),
      autoHideMenuBar: true,
      backgroundColor: '#161822',
      title: mode === 'wegame' ? 'WeGame（QQ）网页授权登录' : '应用宝（QQ）网页授权登录',
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        if (!authWin.isDestroyed()) authWin.close();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    const inspectUrl = (urlStr) => {
      const s = String(urlStr || '');
      const uinMatch = s.match(/[?&#]uin=([1-9][0-9]{4,10})(?:[&#]|$)/);
      if (uinMatch) capturedUin = uinMatch[1];

      if (s.startsWith('auth://') || (s.includes('imgcache.qq.com') && s.includes('access_token'))) {
        const parsed = scanner.parseQqAuthCallbackUrl(s);
        if (parsed.ok) {
          finish({
            ok: true,
            openid: parsed.openid,
            accessToken: parsed.accessToken,
            uin: capturedUin,
          });
          return true;
        }
        if (parsed.blocked) {
          finish({ ok: false, error: parsed.error });
          return true;
        }
      }
      return false;
    };

    const mobileUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 13_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    authWin.webContents.setUserAgent(mobileUa);

    authWin.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const urlStr = String(details.url || '');
      const handled = inspectUrl(urlStr);
      if (handled || urlStr.startsWith('auth://')) {
        callback({ cancel: true });
        return;
      }
      callback({});
    });

    authWin.webContents.on('will-redirect', (event, urlStr) => {
      if (inspectUrl(urlStr) || String(urlStr || '').startsWith('auth://')) {
        event.preventDefault();
      }
    });
    authWin.webContents.on('will-navigate', (event, urlStr) => {
      if (inspectUrl(urlStr) || String(urlStr || '').startsWith('auth://')) {
        event.preventDefault();
      }
    });
    authWin.webContents.on('did-finish-load', () => {
      try {
        inspectUrl(authWin.webContents.getURL());
      } catch {
        /* ignore */
      }
    });
    authWin.on('closed', () => {
      finish({ ok: false, cancelled: true, error: '已取消 QQ 网页授权登录' });
    });

    authWin.loadURL(scanner.buildQqOAuthUrl(mode), { userAgent: mobileUa }).catch((err) => {
      finish({ ok: false, error: `加载 QQ 登录页失败：${err.message}` });
    });
  });
}

function installBh3ScannerIpc(ctx) {
  const { win, userData } = ctx;
  const getUserData = () => (typeof userData === 'function' ? userData() : String(userData || ''));

  let scannerWin = null;

  async function readStore() {
    const empty = { version: STORE_VERSION, activeId: '', accounts: [] };
    const raw = await loadSecret(STORE_KEY);
    if (!raw) return empty;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return empty;
    }
    if (!parsed || typeof parsed !== 'object') return empty;
    const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : []).filter(
      (a) => a && a.id && a.channel
    );
    const activeId = accounts.some((a) => a.id === parsed.activeId)
      ? parsed.activeId
      : accounts[0]?.id || '';
    return { version: STORE_VERSION, activeId, accounts };
  }

  async function writeStore(store) {
    await saveSecret(STORE_KEY, JSON.stringify(store));
  }

  function publicAccount(acc, activeId) {
    const ch = String(acc.channel || 'official');
    const customTag = ch === 'custom' && acc.channelId ? `渠道 ${acc.channelId}` : '';
    const hasDispatch = Boolean(String(acc.dispatch || '').trim());
    return {
      id: acc.id,
      channel: ch,
      channelLabel: customTag || CHANNEL_LABELS[ch] || ch,
      uid: String(acc.uid || acc.openId || ''),
      uidMasked: maskUid(acc.uid || acc.openId || ''),
      name: String(acc.name || ''),
      savedAt: Number(acc.savedAt) || 0,
      active: acc.id === activeId,
      hasDispatch,
      needsDispatch: (ch === 'yyb' || ch === 'wegame') && !hasDispatch,
    };
  }

  function readImportableMiyousheAccounts() {
    try {
      const store = stokenLogin.readStokenStore(getUserData());
      const list = Array.isArray(store?.accounts) ? store.accounts : [];
      return list.filter((a) => a && a.stoken && a.mid);
    } catch {
      return [];
    }
  }

  function buildListPayload(store) {
    const importable = readImportableMiyousheAccounts();
    return {
      ok: true,
      activeId: store.activeId,
      accounts: store.accounts.map((a) => publicAccount(a, store.activeId)),
      importableMiyousheCount: importable.length,
    };
  }

  function openScannerWindow() {
    if (scannerWin && !scannerWin.isDestroyed()) {
      if (scannerWin.isMinimized()) scannerWin.restore();
      scannerWin.show();
      scannerWin.focus();
      return { ok: true, reused: true };
    }

    const parent = typeof win === 'function' ? win() : win;
    scannerWin = new BrowserWindow({
      width: 900,
      height: 670,
      minWidth: 780,
      minHeight: 580,
      autoHideMenuBar: true,
      backgroundColor: '#161822',
      title: '崩坏3 渠道扫码器 · 花筱灵启动器',
      icon: path.join(__dirname, '..', 'build', 'icon.png'),
      parent: undefined, // 独立窗口，方便与游戏窗口并排或最小化启动器后单独使用
      webPreferences: {
        preload: path.join(__dirname, 'bh3-scanner-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    scannerWin.on('closed', () => {
      scannerWin = null;
    });
    scannerWin.loadFile(path.join(__dirname, 'bh3-scanner.html')).catch(() => {});
    if (parent && !parent.isDestroyed()) {
      // 确保聚焦到扫码器窗口
      scannerWin.focus();
    }
    return { ok: true, reused: false };
  }

  ipcMain.handle('bh3-scanner:open', async () => {
    try {
      return openScannerWindow();
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.handle('bh3-scanner:list', async () => {
    const store = await readStore();
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:set-active', async (_ev, accountId) => {
    const id = String(accountId || '').trim();
    const store = await readStore();
    if (!store.accounts.some((a) => a.id === id)) {
      return { ok: false, error: '未找到指定账号' };
    }
    store.activeId = id;
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:remove', async (_ev, accountId) => {
    const id = String(accountId || '').trim();
    const store = await readStore();
    store.accounts = store.accounts.filter((a) => a.id !== id);
    if (store.activeId === id) {
      store.activeId = store.accounts[0]?.id || '';
    }
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:import-miyoushe', async () => {
    const src = readImportableMiyousheAccounts();
    if (!src.length) {
      return { ok: false, error: '启动器里暂无已保存 SToken 的米游社账号（请先用米游社 App 扫码登录）' };
    }
    const store = await readStore();
    let imported = 0;
    for (const acc of src) {
      const mid = String(acc.mid || '').trim();
      const stoken = String(acc.stoken || '').trim();
      const uid = String(acc.ltuid || acc.uid || acc.id || '').trim();
      const name = String(acc.nickname || '').trim() || `米游社 ${maskUid(uid || mid)}`;
      if (!mid || !stoken) continue;
      const existing = store.accounts.find((a) => a.channel === 'official' && a.mid === mid);
      if (existing) {
        existing.stoken = stoken;
        existing.uid = uid || existing.uid;
        existing.name = name || existing.name;
        existing.savedAt = Date.now();
      } else {
        const rec = {
          id: genId('off'),
          channel: 'official',
          uid,
          mid,
          stoken,
          name,
          savedAt: Date.now(),
        };
        store.accounts.push(rec);
        if (!store.activeId) store.activeId = rec.id;
      }
      imported += 1;
    }
    await writeStore(store);
    return { ...buildListPayload(store), imported };
  });

  ipcMain.handle('bh3-scanner:official-qr-start', async () => {
    const device = scanner.loadDeviceId(getUserData());
    return scanner.createOfficialLoginQr(device);
  });

  ipcMain.handle('bh3-scanner:official-qr-poll', async (_ev, ticket) => {
    const device = scanner.loadDeviceId(getUserData());
    const res = await scanner.pollOfficialLoginQr(ticket, device);
    if (res.ok && res.status === 'Confirmed' && res.account) {
      const { uid, mid, stoken, nickname } = res.account;
      const store = await readStore();
      const existing = store.accounts.find((a) => a.channel === 'official' && a.mid === mid);
      let id;
      if (existing) {
        existing.stoken = stoken;
        existing.uid = uid;
        existing.name = nickname;
        existing.savedAt = Date.now();
        id = existing.id;
      } else {
        id = genId('off');
        store.accounts.push({
          id,
          channel: 'official',
          uid,
          mid,
          stoken,
          name: nickname,
          savedAt: Date.now(),
        });
      }
      store.activeId = id;
      await writeStore(store);
      return { ok: true, status: 'Confirmed', ...buildListPayload(store) };
    }
    return res;
  });

  ipcMain.handle('bh3-scanner:bili-login', async (_ev, input) => {
    const account = String(input?.account || '').trim();
    const password = String(input?.password || '');
    if (!account || !password) {
      return { ok: false, error: '请输入 B站账号和密码' };
    }

    let loginRes = await scanner.biliLoginPassword({ account, password });
    if (!loginRes.ok && loginRes.needCaptcha && loginRes.captcha) {
      const capResult = await openBiliGeetestWindow(scannerWin, loginRes.captcha);
      if (!capResult.ok) {
        return { ok: false, cancelled: Boolean(capResult.cancelled), error: capResult.error || '未完成安全验证' };
      }
      loginRes = await scanner.biliLoginPassword({
        account,
        password,
        captcha: capResult.captcha,
      });
    }

    if (!loginRes.ok) {
      return { ok: false, error: loginRes.error || 'B站登录失败' };
    }

    // 校验一次米哈游 B服 v2/login，确认该 B站号可用于崩坏3
    const verifyRes = await scanner.bh3V2Login({
      channelId: 14,
      dataObj: { access_key: loginRes.access_key, uid: Number(loginRes.uid) },
    });
    const warning = verifyRes.ok ? '' : `（提示：B站登录成功，但崩坏3渠道预检返回：${verifyRes.error}）`;

    const store = await readStore();
    const existing = store.accounts.find((a) => a.channel === 'bilibili' && a.uid === loginRes.uid);
    let id;
    if (existing) {
      existing.accessKey = loginRes.access_key;
      existing.name = loginRes.uname;
      existing.savedAt = Date.now();
      id = existing.id;
    } else {
      id = genId('bili');
      store.accounts.push({
        id,
        channel: 'bilibili',
        uid: loginRes.uid,
        accessKey: loginRes.access_key,
        name: loginRes.uname,
        savedAt: Date.now(),
      });
    }
    store.activeId = id;
    await writeStore(store);
    return { ...buildListPayload(store), warning };
  });

  ipcMain.handle('bh3-scanner:bili-add-token', async (_ev, input) => {
    const uid = String(input?.uid || '').trim();
    const accessKey = String(input?.accessKey || '').trim();
    const customName = String(input?.name || '').trim();
    if (!uid || !accessKey) {
      return { ok: false, error: '请填写完整的 B站 UID 和 AccessKey' };
    }

    const info = await scanner.biliGetUserInfo(uid, accessKey);
    const verifyRes = await scanner.bh3V2Login({
      channelId: 14,
      dataObj: { access_key: accessKey, uid: Number(uid) },
    });
    if (!verifyRes.ok && !info.ok) {
      return { ok: false, error: verifyRes.error || info.error || 'B站凭据无效或已过期' };
    }

    const name = customName || (info.ok && info.uname) || `B服 ${maskUid(uid)}`;
    const store = await readStore();
    const existing = store.accounts.find((a) => a.channel === 'bilibili' && a.uid === uid);
    let id;
    if (existing) {
      existing.accessKey = accessKey;
      existing.name = name;
      existing.savedAt = Date.now();
      id = existing.id;
    } else {
      id = genId('bili');
      store.accounts.push({
        id,
        channel: 'bilibili',
        uid,
        accessKey,
        name,
        savedAt: Date.now(),
      });
    }
    store.activeId = id;
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:custom-add', async (_ev, input) => {
    const channelId = String(input?.channelId || '').trim();
    const accountType = String(input?.accountType || '2').trim();
    const openId = String(input?.openId || '').trim();
    const comboId = String(input?.comboId || '').trim();
    const comboToken = String(input?.comboToken || '').trim();
    const dispatch = String(input?.dispatch || '').trim();
    const name = String(input?.name || '').trim() || `渠道${channelId} ${maskUid(openId)}`;

    if (!channelId || !openId || !comboId || !comboToken || !dispatch) {
      return { ok: false, error: '请完整填写 channel_id、open_id、combo_id、combo_token 和 OA dispatch' };
    }

    const store = await readStore();
    const id = genId('cust');
    store.accounts.push({
      id,
      channel: 'custom',
      channelId,
      accountType,
      openId,
      comboId,
      comboToken,
      dispatch,
      uid: openId,
      name,
      savedAt: Date.now(),
    });
    store.activeId = id;
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:android-release', async () => {
    return scanner.getAndroidScannerRelease();
  });

  ipcMain.handle('bh3-scanner:open-external', async (_ev, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!/^https:\/\//i.test(url)) {
      return { ok: false, error: '仅允许打开安全的 HTTPS 链接' };
    }
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.handle('bh3-scanner:qq-login', async (_ev, input) => {
    const mode = input?.mode === 'wegame' ? 'wegame' : 'yyb';
    const cleanDispatch = String(input?.dispatch || '').trim();
    const authRes = await openQqWebLoginWindow(scannerWin, mode);
    if (!authRes.ok) {
      return { ok: false, cancelled: Boolean(authRes.cancelled), error: authRes.error || 'QQ 登录未完成' };
    }

    const verifyRes =
      mode === 'wegame'
        ? await scanner.verifyWegameAccount({ openid: authRes.openid, accessToken: authRes.accessToken })
        : await scanner.verifyYybAccount({ openid: authRes.openid, accessToken: authRes.accessToken });

    if (!verifyRes.ok) {
      return { ok: false, error: verifyRes.error || '渠道账号校验失败' };
    }

    const store = await readStore();
    const existing = store.accounts.find((a) => a.channel === mode && a.openid === authRes.openid);
    const labelPrefix = mode === 'wegame' ? 'WeGame' : '应用宝';
    const displayName = authRes.uin ? `${labelPrefix} QQ ${authRes.uin}` : `${labelPrefix} ${maskUid(authRes.openid)}`;
    let id;
    if (existing) {
      existing.accessToken = authRes.accessToken;
      existing.uid = authRes.uin || existing.uid || authRes.openid;
      existing.name = displayName;
      if (cleanDispatch) existing.dispatch = cleanDispatch;
      existing.savedAt = Date.now();
      id = existing.id;
    } else {
      id = genId(mode);
      store.accounts.push({
        id,
        channel: mode,
        uid: authRes.uin || authRes.openid,
        openid: authRes.openid,
        accessToken: authRes.accessToken,
        dispatch: cleanDispatch,
        name: displayName,
        savedAt: Date.now(),
      });
    }
    store.activeId = id;
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:update-dispatch', async (_ev, input) => {
    const id = String(input?.accountId || '').trim();
    const dispatch = String(input?.dispatch || '').trim();
    const store = await readStore();
    const acc = store.accounts.find((a) => a.id === id);
    if (!acc) return { ok: false, error: '未找到指定账号' };
    acc.dispatch = dispatch;
    await writeStore(store);
    return buildListPayload(store);
  });

  ipcMain.handle('bh3-scanner:sources', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window', 'screen'],
        thumbnailSize: { width: 240, height: 135 },
      });
      const BH3_RE = /崩坏3|Honkai Impact|BH3/i;
      const MHY_RE = /原神|Genshin|YuanShen|崩坏：星穹铁道|星穹铁道|StarRail|绝区零|Zenless/i;
      const EXCLUDE_RE = /花筱灵启动器|渠道扫码器|B站安全验证|OCR 成就识别/;

      const list = sources
        .filter((s) => s && s.id && s.name && !EXCLUDE_RE.test(s.name))
        .map((s) => {
          const isBh3 = BH3_RE.test(s.name);
          const isGame = isBh3 || MHY_RE.test(s.name);
          const isScreen = String(s.id).startsWith('screen:');
          return {
            id: s.id,
            name: s.name,
            isBh3,
            isGame,
            isScreen,
          };
        })
        .sort(
          (a, b) =>
            Number(b.isBh3) - Number(a.isBh3) ||
            Number(b.isGame) - Number(a.isGame) ||
            Number(b.isScreen) - Number(a.isScreen)
        );
      return { ok: true, sources: list };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.handle('bh3-scanner:capture', async (_ev, sourceId) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window', 'screen'],
        thumbnailSize: { width: 1920, height: 1080 },
      });
      const wanted = String(sourceId || '').trim();
      const chosen =
        (wanted && sources.find((s) => s.id === wanted)) ||
        sources.find((s) => /崩坏3|Honkai Impact|BH3/i.test(String(s.name || ''))) ||
        sources.find((s) => String(s.id || '').startsWith('screen:')) ||
        sources[0];

      if (!chosen || !chosen.thumbnail || chosen.thumbnail.isEmpty()) {
        return { ok: false, error: '未捕获到有效画面，请确认游戏窗口未被最小化' };
      }
      return {
        ok: true,
        sourceId: chosen.id,
        sourceName: chosen.name,
        dataUrl: chosen.thumbnail.toDataURL(),
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.handle('bh3-scanner:scan', async (_ev, input) => {
    const rawText = String(input?.text || '').trim();
    const qr = scanner.parseLoginQr(rawText);
    if (!qr.ok) return qr;

    const store = await readStore();
    const wantedId = String(input?.accountId || '').trim();
    const account =
      (wantedId && store.accounts.find((a) => a.id === wantedId)) ||
      store.accounts.find((a) => a.id === store.activeId) ||
      store.accounts[0] ||
      null;

    if (!account) {
      return { ok: false, error: '请先在左侧添加或导入至少一个渠道账号' };
    }

    const device = scanner.loadDeviceId(getUserData());
    let res;
    if (account.channel === 'official') {
      res = await scanner.scanWithOfficial({
        qr,
        stoken: account.stoken,
        mid: account.mid,
        device,
      });
    } else if (account.channel === 'bilibili') {
      res = await scanner.scanWithBilibili({
        qr,
        uid: account.uid,
        accessKey: account.accessKey,
        name: account.name,
        userData: getUserData(),
      });
    } else if (account.channel === 'yyb') {
      res = await scanner.scanWithYyb({
        qr,
        openid: account.openid,
        accessToken: account.accessToken,
        dispatch: account.dispatch,
        name: account.name,
      });
    } else if (account.channel === 'wegame') {
      res = await scanner.scanWithWegame({
        qr,
        openid: account.openid,
        accessToken: account.accessToken,
        dispatch: account.dispatch,
        name: account.name,
      });
    } else if (account.channel === 'custom') {
      res = await scanner.scanWithCombo({
        qr,
        channelId: account.channelId,
        accountType: account.accountType,
        openId: account.openId,
        comboId: account.comboId,
        comboToken: account.comboToken,
        dispatch: account.dispatch,
        displayName: account.name,
        channelLabel: `自定义渠道 ${account.channelId}`,
      });
    } else {
      return { ok: false, error: `不支持的账号渠道：${account.channel}` };
    }

    if (!res.ok) return res;
    return {
      ok: true,
      gameName: res.gameName || qr.gameName,
      channelLabel: res.channelLabel || CHANNEL_LABELS[account.channel] || account.channel,
      accountName: account.name,
      ticketShort: qr.ticket.slice(0, 8),
    };
  });

  return { openScannerWindow };
}

module.exports = { installBh3ScannerIpc };
