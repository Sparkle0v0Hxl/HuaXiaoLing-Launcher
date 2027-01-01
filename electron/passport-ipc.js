'use strict';

const { ipcMain, session, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { loadSecret, saveSecret } = require('./secret-store');

const miyoushe = require('./miyoushe-login');
const passport = require('./passport-login');

/**
 * 第三方通行证登录（鹰角 / 库洛 / 完美世界）。
 *
 * 从 main.js 的 installIpc() 里整段搬出来（那个函数一度有 11300 多行、
 * 两百多个 IPC，改一处要在万字里找位置）。搬运时逻辑未改。
 */

function installPassportIpc(ctx) {
  const { store, win } = ctx;

  /**
   * 尝试从内置登录分区自动接管有效 cookie（例如用户之前已在弹窗里完成登录，
   * 或升级前因为 loginKeys 不匹配没落盘）。
   */
  async function adoptFromSession(providerId) {
    const provider = passport.PROVIDERS[providerId];
    if (!provider) return null;
    try {
      const ses = session.fromPartition(`persist:passport-${providerId}`);
      const all = await ses.cookies.get({});
      const picked = passport.filterCookies(all, provider.cookieDomains);
      if (!passport.hasLoginCookie(picked, provider.loginKeys)) return null;
      if (providerId === 'perfectworld') {
        const parsed = passport.parsePerfectWorldCookies(picked);
        if (!parsed.ok) return null;
        const cookieStr = passport.cookieHeader(parsed.validCookies);
        const record = {
          cookie: cookieStr,
          savedAt: Date.now(),
          provider: providerId,
          uid: parsed.uid,
          username: parsed.username,
          avatarUrl: parsed.avatarUrl,
          expiresAt: parsed.expiresAt,
        };
        await saveSecret(`passport-${providerId}`, JSON.stringify(record));
        return record;
      }
      const cookieStr = passport.cookieHeader(picked);
      const record = { cookie: cookieStr, savedAt: Date.now(), provider: providerId };
      await saveSecret(`passport-${providerId}`, JSON.stringify(record));
      return record;
    } catch {
      return null;
    }
  }

    ipcMain.handle('passport:login', async (_event, input = {}) => {
      const providerId = String(input.provider || '');
      const provider = passport.PROVIDERS[providerId];
      if (!provider) return { ok: false, reason: `未知的通行证渠道：${providerId}` };

      const ses = session.fromPartition(`persist:passport-${providerId}`);
      if (input.clearSession || input.addAccount) {
        try {
          await ses.clearStorageData({
            storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'],
          });
        } catch {
          /* ignore */
        }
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
          } catch {
            /* ignore */
          }
          resolve(payload);
        };

        const loginWindow = new BrowserWindow({
          width: 560,
          height: 740,
          parent: win && !win.isDestroyed() ? win : undefined,
          modal: false,
          show: true,
          title: `登录${provider.label}`,
          autoHideMenuBar: true,
          webPreferences: {
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        loginWindow.setMenuBarVisibility(false);
        loginWindow.webContents.setUserAgent(passport.UA);

        const inject = () => {
          if (!provider.openDialogScript) return;
          loginWindow.webContents.executeJavaScript(provider.openDialogScript, true).catch(() => {});
        };
        loginWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
          if (isMainFrame) inject();
        });

        loginWindow.on('closed', () => {
          finish({ ok: false, cancelled: true, reason: '已取消登录' });
        });

        loginWindow.loadURL(provider.home).catch(() => {});

        poll = setInterval(async () => {
          if (settled || !loginWindow || loginWindow.isDestroyed()) return;
          try {
            const all = await ses.cookies.get({});
            const picked = passport.filterCookies(all, provider.cookieDomains);
            if (!passport.hasLoginCookie(picked, provider.loginKeys)) return;
            if (providerId === 'perfectworld') {
              const parsed = passport.parsePerfectWorldCookies(picked);
              if (!parsed.ok) return;
              const cookieStr = passport.cookieHeader(parsed.validCookies);
              const record = {
                cookie: cookieStr,
                savedAt: Date.now(),
                provider: providerId,
                uid: parsed.uid,
                username: parsed.username,
                avatarUrl: parsed.avatarUrl,
                expiresAt: parsed.expiresAt,
              };
              await saveSecret(`passport-${providerId}`, JSON.stringify(record));
              finish({
                ok: true,
                provider: providerId,
                cookie: cookieStr,
                roles: null,
                uid: parsed.uid,
                username: parsed.username,
                avatarUrl: parsed.avatarUrl,
                expiresAt: parsed.expiresAt,
                verified: true,
              });
              return;
            }
            const cookieStr = passport.cookieHeader(picked);
            const roles = await passport.fetchRoles(providerId, cookieStr);
            await saveSecret(
              `passport-${providerId}`,
              JSON.stringify({ cookie: cookieStr, savedAt: Date.now(), provider: providerId })
            );
            finish({ ok: true, provider: providerId, cookie: cookieStr, roles });
          } catch {
            // 网络抖动就下一轮再试
          }
        }, 1200);

        timeout = setTimeout(() => {
          finish({ ok: false, cancelled: true, reason: '登录超时（5 分钟）' });
        }, 5 * 60 * 1000);
      });
    });

    ipcMain.handle('passport:status', async (_event, input = {}) => {
      const providerId = String(input.provider || '');
      const provider = passport.PROVIDERS[providerId];
      if (!provider) return { ok: false, loggedIn: false, roles: null, reason: `未知的通行证渠道：${providerId}` };

      let saved = null;
      const raw = await loadSecret(`passport-${providerId}`);
      if (raw) {
        try {
          saved = JSON.parse(raw);
        } catch {
          saved = null;
        }
      }

      if (providerId === 'perfectworld') {
        let check = saved ? passport.verifyPerfectWorldSaved(saved) : { ok: false, expired: false };
        if (!saved || !check.ok || !check.uid || !check.username) {
          const adopted = await adoptFromSession('perfectworld');
          if (adopted) {
            saved = adopted;
            check = passport.verifyPerfectWorldSaved(saved);
          }
        }
        if (!saved) return { ok: true, loggedIn: false, verified: false, roles: null };
        if (!check.ok) {
          return {
            ok: true,
            loggedIn: false,
            verified: false,
            expired: Boolean(check.expired),
            reason: check.reason || '完美通行证登录已过期，请重新登录',
            savedAt: Number(saved.savedAt) || 0,
            uid: String(saved.uid || ''),
            username: String(saved.username || ''),
            avatarUrl: String(saved.avatarUrl || ''),
            roles: null,
          };
        }
        return {
          ok: true,
          loggedIn: true,
          verified: Boolean(check.verified),
          expired: false,
          uid: check.uid,
          username: check.username,
          avatarUrl: check.avatarUrl,
          savedAt: Number(saved.savedAt) || 0,
          expiresAt: Number(check.expiresAt || saved.expiresAt) || 0,
          roles: null,
        };
      }

      if (!saved) {
        const adopted = await adoptFromSession(providerId);
        if (adopted) saved = adopted;
      }
      if (!saved || !saved.cookie) return { ok: true, loggedIn: false, roles: null };
      return {
        ok: true,
        loggedIn: Boolean(saved.cookie),
        roles: null,
        savedAt: saved.savedAt || 0,
        verified: false,
      };
    });

    ipcMain.handle('passport:logout', async (_event, input = {}) => {
      const providerId = String(input.provider || '');
      await saveSecret(`passport-${providerId}`, '');
      try {
        const ses = session.fromPartition(`persist:passport-${providerId}`);
        await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] });
      } catch {
        /* ignore */
      }
      return { ok: true };
    });
}

module.exports = { installPassportIpc };
