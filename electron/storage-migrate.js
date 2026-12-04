'use strict';

/*
 * localStorage 跨源迁移（file:// → hxl-app://）。
 *
 * 背景：ES Module 只能在非 null origin 下加载，所以模块版页面跑在
 * hxl-app://app/ 而不是 file://。而 localStorage 是**按 origin 隔离**的，
 * 换源后原来存的东西一个都读不到 —— 表现成「升级后所有设置回到默认」：
 * 界面缩放、音效强度、音量、歌单、上次停留的页面、侧栏状态全丢。
 *
 * 做法：
 *   1. 用一个隐藏窗口加载 file:///.../src/__migrate.html（仍在旧源下），
 *      executeJavaScript 把 localStorage 全量读出来；
 *   2. 主窗口就绪后，把键值写进 hxl-app:// 源；
 *   3. 写 store 里的标记，之后不再重复。
 *
 * 为什么不在页面里做：页面自己运行在新源下，看不到旧源的数据；必须由主进程
 * 开一个「还留在旧源」的窗口去读。
 *
 * 安全性：只搬本应用自己的键（vela: 前缀），不搬第三方/残留数据。值原样
 * 传递，不解析不加工 —— 解析逻辑属于前端，这里动它只会引入第二个真相。
 */

const { BrowserWindow } = require('electron');
const path = require('node:path');

const KEY_PREFIX = 'vela:';

/**
 * 从旧源读出全部 localStorage。
 * @param {string} migratePagePath file:// 侧桥页面的绝对路径
 * @returns {Promise<Record<string,string>>}
 */
function readLegacyStorage(migratePagePath) {
  return new Promise((resolve) => {
    let win = null;
    let settled = false;

    const done = (value) => {
      if (settled) return;
      settled = true;
      try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* 忽略 */ }
      resolve(value);
    };

    /* 读不到就当没有旧数据，绝不能因为迁移失败挡住启动 */
    const timer = setTimeout(() => done({}), 8000);

    try {
      win = new BrowserWindow({
        show: false,
        width: 200,
        height: 200,
        webPreferences: {
          offscreen: true,
          javascript: true,
          /* 桥页面不引任何脚本，不需要 preload 桥 */
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
        },
      });
    } catch (error) {
      clearTimeout(timer);
      resolve({});
      return;
    }

    win.webContents.once('did-finish-load', async () => {
      try {
        const data = await win.webContents.executeJavaScript(
          `(() => {
             const out = {};
             for (let i = 0; i < localStorage.length; i += 1) {
               const k = localStorage.key(i);
               if (k && k.startsWith('${KEY_PREFIX}')) out[k] = localStorage.getItem(k);
             }
             return out;
           })()`,
          true,
        );
        clearTimeout(timer);
        done(data && typeof data === 'object' ? data : {});
      } catch {
        clearTimeout(timer);
        done({});
      }
    });

    win.webContents.once('did-fail-load', () => {
      clearTimeout(timer);
      done({});
    });

    win.loadFile(migratePagePath).catch(() => {
      clearTimeout(timer);
      done({});
    });
  });
}

/**
 * 把旧源数据写进当前窗口的新源。
 *
 * 必须在主窗口 did-finish-load 之后调 —— 早了页面还没建好自己的存储区。
 *
 * @param {Electron.WebContents} contents 主窗口 webContents
 * @param {Record<string,string>} data 旧源键值
 * @returns {Promise<number>} 实际写入的键数
 */
async function writeIntoNewOrigin(contents, data) {
  const keys = Object.keys(data || {});
  if (!keys.length) return 0;
  try {
    const written = await contents.executeJavaScript(
      `(() => {
         const data = ${JSON.stringify(data)};
         let n = 0;
         for (const [k, v] of Object.entries(data)) {
           /* 已存在的键不覆盖：用户可能在新版本里已经改过设置，
              旧值没有资格盖掉新值。 */
           if (localStorage.getItem(k) === null) {
             try { localStorage.setItem(k, v); n += 1; } catch {}
           }
         }
         return n;
       })()`,
      true,
    );
    return Number(written) || 0;
  } catch {
    return 0;
  }
}

/**
 * 完整迁移流程。
 *
 * @param {object} opts
 * @param {string} opts.migratePagePath file:// 侧桥页面绝对路径
 * @param {Electron.WebContents} opts.contents 主窗口 webContents
 * @returns {Promise<{moved:number, keys:number}>}
 */
async function migrate(opts) {
  const data = await readLegacyStorage(opts.migratePagePath);
  const total = Object.keys(data).length;
  const moved = await writeIntoNewOrigin(opts.contents, data);
  return { moved, keys: total };
}

module.exports = { migrate, readLegacyStorage, writeIntoNewOrigin };
