'use strict';

/**
 * 启动页外扩独立侧栏伴随窗口（透明无边框，紧贴主窗口左边缘）
 *
 * 相比对主窗口调 win.setBounds 向左撑宽：
 *   · 主窗口 HWND 尺寸与坐标纹丝不动，Windows DWM 绝不会拉伸或抖动启动页封面图；
 *   · 伴随窗口在主窗口左侧独立滑出（纯 GPU translate3d），绝不遮挡启动页封面；
 *   · parent: mainWin 保持与主窗同层、不进任务栏、不抢焦点、绝不置顶（alwaysOnTop: false）。
 */

const path = require('node:path');
const { BrowserWindow, ipcMain, screen } = require('electron');

let drawerWin = null;
let drawerReady = false;
let readyWaiters = [];
let attachedMain = null;
let isOpen = false;
let openGen = 0;
let currentDipW = 72;
let lastState = null;
let ipcInstalled = false;

function computeDipWidth(mainWin, cssWidth) {
  let zf = 1;
  try {
    zf = mainWin.webContents.getZoomFactor() || 1;
  } catch {
    zf = 1;
  }
  const base = Number(cssWidth) || 72;
  return Math.max(48, Math.round(base * zf));
}

function measureRoom(mainWin) {
  if (!mainWin || mainWin.isDestroyed()) return { ok: false, room: 0, bounds: null };
  if (mainWin.isMaximized() || mainWin.isFullScreen()) {
    return { ok: false, room: 0, bounds: null, reason: 'fullscreen' };
  }
  const bounds = mainWin.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const room = Math.max(0, Math.round(bounds.x - area.x));
  return { ok: true, room, bounds, area };
}

function dockToMain(mainWin, dipWidth) {
  const info = measureRoom(mainWin);
  if (!info.ok || !info.bounds || info.room < dipWidth) {
    return { ok: false, room: info.room || 0 };
  }
  const x = Math.round(info.bounds.x - dipWidth);
  const y = Math.round(info.bounds.y);
  const width = Math.round(dipWidth);
  const height = Math.round(info.bounds.height);
  if (drawerWin && !drawerWin.isDestroyed()) {
    drawerWin.setBounds({ x, y, width, height });
  }
  return { ok: true, room: info.room, x, y, width, height };
}

function notifyMainClosed(mainWin) {
  try {
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('start-nav-drawer:closed');
    }
  } catch {
    /* ignore */
  }
}

function hideImmediately(mainWin, notify = false) {
  openGen += 1;
  isOpen = false;
  if (drawerWin && !drawerWin.isDestroyed()) {
    try {
      drawerWin.webContents.send('start-nav-drawer:reset');
    } catch {
      /* ignore */
    }
    try {
      if (drawerWin.isVisible()) drawerWin.hide();
    } catch {
      /* ignore */
    }
  }
  if (notify) notifyMainClosed(mainWin);
}

function attachMainListeners(mainWin) {
  if (!mainWin || mainWin.isDestroyed() || attachedMain === mainWin) return;
  attachedMain = mainWin;

  const syncDock = () => {
    if (!isOpen || !drawerWin || drawerWin.isDestroyed()) return;
    const docked = dockToMain(mainWin, currentDipW);
    if (!docked.ok) {
      hideImmediately(mainWin, true);
    }
  };

  mainWin.on('move', syncDock);
  mainWin.on('resize', syncDock);
  mainWin.on('minimize', () => {
    if (isOpen) hideImmediately(mainWin, true);
  });
  mainWin.on('maximize', () => {
    if (isOpen) hideImmediately(mainWin, true);
  });
  mainWin.on('enter-full-screen', () => {
    if (isOpen) hideImmediately(mainWin, true);
  });
  mainWin.on('hide', () => {
    if (isOpen) hideImmediately(mainWin, true);
  });
  mainWin.on('closed', () => {
    isOpen = false;
    attachedMain = null;
    if (drawerWin && !drawerWin.isDestroyed()) {
      try {
        drawerWin.destroy();
      } catch {
        /* ignore */
      }
    }
    drawerWin = null;
    drawerReady = false;
  });
}

function ensureDrawerWindow(mainWin) {
  if (!mainWin || mainWin.isDestroyed()) return null;
  attachMainListeners(mainWin);
  if (drawerWin && !drawerWin.isDestroyed()) return drawerWin;

  drawerReady = false;
  drawerWin = new BrowserWindow({
    width: 72,
    height: 600,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: false,
    parent: mainWin,
    webPreferences: {
      preload: path.join(__dirname, 'start-nav-drawer-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  drawerWin.on('closed', () => {
    drawerWin = null;
    drawerReady = false;
    isOpen = false;
  });

  drawerWin.webContents.once('did-finish-load', () => {
    drawerReady = true;
    try {
      const zf = mainWin && !mainWin.isDestroyed() ? mainWin.webContents.getZoomFactor() || 1 : 1;
      drawerWin.webContents.setZoomFactor(zf);
      if (lastState) drawerWin.webContents.send('start-nav-drawer:state', lastState);
    } catch {
      /* ignore */
    }
    const list = readyWaiters.splice(0);
    for (const resolve of list) resolve(true);
  });

  drawerWin.loadURL('hxl-app://app/start-nav-drawer.html').catch(() => {});
  return drawerWin;
}

function waitDrawerReady(timeoutMs = 2000) {
  if (drawerReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    readyWaiters.push(done);
    setTimeout(() => done(false), timeoutMs);
  });
}

function prewarmStartNavDrawer(mainWin) {
  try {
    if (!mainWin || mainWin.isDestroyed()) return;
    ensureDrawerWindow(mainWin);
  } catch {
    /* 预热失败不影响主流程 */
  }
}

function installStartNavDrawerIpc({ getMainWindow }) {
  if (ipcInstalled) return;
  ipcInstalled = true;

  ipcMain.on('start-nav-drawer:ready', () => {
    drawerReady = true;
    const list = readyWaiters.splice(0);
    for (const resolve of list) resolve(true);
  });

  ipcMain.on('start-nav-drawer:sync', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    lastState = payload;
    if (drawerWin && !drawerWin.isDestroyed() && drawerReady) {
      try {
        drawerWin.webContents.send('start-nav-drawer:state', payload);
      } catch {
        /* ignore */
      }
    }
  });

  ipcMain.on('start-nav-drawer:action', (_event, payload) => {
    const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!mainWin || mainWin.isDestroyed()) return;
    if (payload && payload.type === 'navigate') {
      hideImmediately(mainWin, false);
      try {
        mainWin.focus();
      } catch {
        /* ignore */
      }
    } else if (payload && payload.type === 'close') {
      try {
        mainWin.focus();
      } catch {
        /* ignore */
      }
    }
    try {
      mainWin.webContents.send('start-nav-drawer:action', payload || {});
    } catch {
      /* ignore */
    }
  });

  ipcMain.handle('start-nav-drawer:open', async (_event, input = {}) => {
    const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!mainWin || mainWin.isDestroyed()) return { ok: false, mode: 'unavailable', room: 0 };

    const dipWidth = computeDipWidth(mainWin, input.width);
    const probe = measureRoom(mainWin);
    if (!probe.ok || probe.room < dipWidth) {
      return { ok: true, mode: 'unavailable', room: probe.room || 0 };
    }

    if (input.state && typeof input.state === 'object') lastState = input.state;
    const winRef = ensureDrawerWindow(mainWin);
    if (!winRef) return { ok: false, mode: 'unavailable', room: probe.room || 0 };

    if (!drawerReady) {
      const ok = await waitDrawerReady(2200);
      if (!ok || !drawerWin || drawerWin.isDestroyed()) {
        return { ok: false, mode: 'unavailable', room: probe.room || 0 };
      }
    }

    const gen = ++openGen;
    currentDipW = dipWidth;
    try {
      const zf = mainWin.webContents.getZoomFactor() || 1;
      drawerWin.webContents.setZoomFactor(zf);
    } catch {
      /* ignore */
    }
    if (lastState) {
      try {
        drawerWin.webContents.send('start-nav-drawer:state', lastState);
      } catch {
        /* ignore */
      }
    }
    try {
      drawerWin.webContents.send('start-nav-drawer:reset');
    } catch {
      /* ignore */
    }

    const docked = dockToMain(mainWin, dipWidth);
    if (!docked.ok) {
      return { ok: true, mode: 'unavailable', room: docked.room || 0 };
    }

    isOpen = true;
    try {
      if (!drawerWin.isVisible()) drawerWin.showInactive();
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      if (gen !== openGen || !isOpen || !drawerWin || drawerWin.isDestroyed()) return;
      try {
        drawerWin.webContents.send('start-nav-drawer:open');
      } catch {
        /* ignore */
      }
    }, 16);

    return { ok: true, mode: 'outward', width: dipWidth, x: docked.x, y: docked.y };
  });

  ipcMain.handle('start-nav-drawer:close', async (_event, input = {}) => {
    const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
    const gen = ++openGen;
    isOpen = false;
    if (!drawerWin || drawerWin.isDestroyed()) return { ok: true };
    if (input && input.instant) {
      hideImmediately(mainWin, false);
      return { ok: true };
    }
    try {
      drawerWin.webContents.send('start-nav-drawer:close-anim');
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      if (gen !== openGen || isOpen || !drawerWin || drawerWin.isDestroyed()) return;
      try {
        drawerWin.webContents.send('start-nav-drawer:reset');
      } catch {
        /* ignore */
      }
      try {
        if (drawerWin.isVisible()) drawerWin.hide();
      } catch {
        /* ignore */
      }
    }, 200);
    return { ok: true };
  });

  ipcMain.handle('start-nav-drawer:resize', async (_event, input = {}) => {
    const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!mainWin || mainWin.isDestroyed() || !drawerWin || drawerWin.isDestroyed() || !isOpen) {
      return { ok: false, mode: 'unavailable' };
    }
    const dipWidth = computeDipWidth(mainWin, input.width);
    const docked = dockToMain(mainWin, dipWidth);
    if (!docked.ok) {
      return { ok: false, mode: 'unavailable', room: docked.room || 0 };
    }
    currentDipW = dipWidth;
    if (input.state && typeof input.state === 'object') {
      lastState = input.state;
      try {
        drawerWin.webContents.send('start-nav-drawer:state', lastState);
      } catch {
        /* ignore */
      }
    }
    return { ok: true, mode: 'outward', width: dipWidth, x: docked.x };
  });
}

module.exports = {
  installStartNavDrawerIpc,
  prewarmStartNavDrawer,
};
