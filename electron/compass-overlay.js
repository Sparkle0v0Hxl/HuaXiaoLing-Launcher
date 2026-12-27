'use strict';

/**
 * 小地图罗盘（东南西北置顶透明浮标）
 *
 * - 全透明无边框永远置顶小窗，直接套在游戏小地图外圈显示「北/南/东/西」与八向方位
 * - 未锁定时可自由拖动对齐位置、调节直径（120~380px）、切换 4向/8向 与透明度
 * - 锁定后（Alt+K 或点锁定键）自动隐藏控制条并开启鼠标穿透，不抢游戏焦点
 * - 自动记忆位置、尺寸、4/8向与透明度，全局热键 Alt+N 随时显隐
 */

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, ipcMain, globalShortcut, screen } = require('electron');

let compassWin = null;
let stateFile = '';
let shortcutsBound = false;

let cfg = {
  x: null,
  y: null,
  size: 220,    // 罗盘外圈直径（px）
  fontSize: 14, // 方位字体大小（10~26px）
  eightWay: false,
  showRing: true,
  opacity: 90,  // 30~100
  locked: false,
};

const TOOLBAR_H = 38;

function winDims() {
  const pad = Math.max(32, Math.ceil((cfg.fontSize || 14) * 1.85));
  const w = Math.max(296, cfg.size + pad * 2);
  const h = cfg.size + pad * 2 + TOOLBAR_H;
  return { width: w, height: h };
}

function loadCfg() {
  if (!stateFile) return;
  try {
    if (!fs.existsSync(stateFile)) return;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (Number.isFinite(raw.x)) cfg.x = Math.round(raw.x);
      if (Number.isFinite(raw.y)) cfg.y = Math.round(raw.y);
      if (Number.isFinite(raw.size)) cfg.size = Math.max(120, Math.min(380, Math.round(raw.size)));
      if (Number.isFinite(raw.fontSize)) cfg.fontSize = Math.max(10, Math.min(26, Math.round(raw.fontSize)));
      if (typeof raw.eightWay === 'boolean') cfg.eightWay = raw.eightWay;
      if (typeof raw.showRing === 'boolean') cfg.showRing = raw.showRing;
      if (Number.isFinite(raw.opacity)) cfg.opacity = Math.max(30, Math.min(100, Math.round(raw.opacity)));
    }
  } catch {
    /* ignore */
  }
}

function saveCfg() {
  if (!stateFile) return;
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ x: cfg.x, y: cfg.y, size: cfg.size, fontSize: cfg.fontSize, eightWay: cfg.eightWay, showRing: cfg.showRing, opacity: cfg.opacity }, null, 2),
      'utf8'
    );
  } catch {
    /* ignore */
  }
}

function pushState() {
  if (!compassWin || compassWin.isDestroyed()) return;
  try {
    compassWin.webContents.send('compass:state-changed', { ...cfg });
  } catch {
    /* ignore */
  }
}

function applyCompassState() {
  if (!compassWin || compassWin.isDestroyed()) return;
  try {
    compassWin.setAlwaysOnTop(true, 'screen-saver');
    compassWin.setIgnoreMouseEvents(Boolean(cfg.locked));
    compassWin.setFocusable(!cfg.locked);
    if (cfg.locked) compassWin.blur();
    compassWin.setOpacity(Math.max(0.3, Math.min(1, cfg.opacity / 100)));
  } catch {
    /* ignore */
  }
  pushState();
}

function resizeKeepCenter(newSize) {
  const clamped = Math.max(120, Math.min(380, Math.round(newSize)));
  if (clamped === cfg.size) return;
  if (compassWin && !compassWin.isDestroyed()) {
    const b = compassWin.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + (b.height - TOOLBAR_H) / 2;
    cfg.size = clamped;
    const d = winDims();
    const nx = Math.round(cx - d.width / 2);
    const ny = Math.round(cy - (d.height - TOOLBAR_H) / 2);
    compassWin.setBounds({ x: nx, y: ny, width: d.width, height: d.height });
    cfg.x = nx;
    cfg.y = ny;
  } else {
    cfg.size = clamped;
  }
  saveCfg();
  pushState();
}

function registerCompassShortcuts() {
  if (shortcutsBound) return;
  shortcutsBound = true;
  try {
    globalShortcut.register('Alt+K', () => {
      if (!compassWin || compassWin.isDestroyed()) return;
      cfg.locked = !cfg.locked;
      applyCompassState();
    });
  } catch {
    /* ignore */
  }
}

function unregisterCompassShortcuts() {
  if (!shortcutsBound) return;
  shortcutsBound = false;
  try {
    globalShortcut.unregister('Alt+K');
  } catch {
    /* ignore */
  }
}

function createOrShowCompass() {
  if (compassWin && !compassWin.isDestroyed()) {
    compassWin.show();
    if (!cfg.locked) compassWin.focus();
    registerCompassShortcuts();
    return compassWin;
  }

  cfg.locked = false;
  const dims = winDims();
  const opts = {
    width: dims.width,
    height: dims.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'compass-overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  if (Number.isFinite(cfg.x) && Number.isFinite(cfg.y)) {
    const displays = screen.getAllDisplays();
    const ok = displays.some((d) => {
      const b = d.workArea;
      return cfg.x >= b.x - 100 && cfg.x <= b.x + b.width - 40 && cfg.y >= b.y - 40 && cfg.y <= b.y + b.height - 40;
    });
    if (ok) {
      opts.x = cfg.x;
      opts.y = cfg.y;
    }
  } else {
    // 默认贴主屏左上角（常见小地图位置）
    const primary = screen.getPrimaryDisplay().workArea;
    opts.x = primary.x + 28;
    opts.y = primary.y + 28;
  }

  compassWin = new BrowserWindow(opts);
  compassWin.setAlwaysOnTop(true, 'screen-saver');

  compassWin.on('move', () => {
    if (!compassWin || compassWin.isDestroyed()) return;
    const b = compassWin.getBounds();
    cfg.x = b.x;
    cfg.y = b.y;
  });

  compassWin.on('closed', () => {
    unregisterCompassShortcuts();
    saveCfg();
    compassWin = null;
  });

  compassWin.loadFile(path.join(__dirname, '..', 'src-esm', 'compass-overlay.html')).catch(() => {});
  compassWin.once('ready-to-show', () => {
    if (!compassWin || compassWin.isDestroyed()) return;
    compassWin.show();
    registerCompassShortcuts();
    applyCompassState();
  });

  return compassWin;
}

function toggleCompass() {
  if (compassWin && !compassWin.isDestroyed()) {
    if (compassWin.isVisible()) {
      compassWin.hide();
      unregisterCompassShortcuts();
    } else {
      compassWin.show();
      if (!cfg.locked) compassWin.focus();
      registerCompassShortcuts();
    }
    return;
  }
  createOrShowCompass();
}

function toggleCompassLock() {
  if (!compassWin || compassWin.isDestroyed()) return false;
  cfg.locked = !cfg.locked;
  applyCompassState();
  return cfg.locked;
}

function installCompassIpc({ app }) {
  stateFile = path.join(app.getPath('userData'), 'compass-overlay.json');
  loadCfg();

  try {
    globalShortcut.register('Alt+N', () => toggleCompass());
  } catch {
    /* ignore */
  }

  ipcMain.handle('compass:open', () => {
    createOrShowCompass();
    return { ok: true };
  });
  ipcMain.handle('compass:toggle', () => {
    toggleCompass();
    return { ok: true };
  });
  ipcMain.handle('compass:state', () => ({ ...cfg }));
  ipcMain.handle('compass:size', (_ev, delta) => {
    resizeKeepCenter(cfg.size + Number(delta || 0));
    return { ok: true, size: cfg.size };
  });
  ipcMain.handle('compass:ring', (_ev, on) => {
    cfg.showRing = Boolean(on);
    saveCfg();
    pushState();
    return { ok: true, showRing: cfg.showRing };
  });
  ipcMain.handle('compass:fontsize', (_ev, delta) => {
    cfg.fontSize = Math.max(10, Math.min(26, Math.round((cfg.fontSize || 14) + Number(delta || 0))));
    saveCfg();
    pushState();
    return { ok: true, fontSize: cfg.fontSize };
  });
  ipcMain.handle('compass:eightway', (_ev, on) => {
    cfg.eightWay = Boolean(on);
    saveCfg();
    pushState();
    return { ok: true, eightWay: cfg.eightWay };
  });
  ipcMain.handle('compass:opacity', (_ev, pct) => {
    cfg.opacity = Math.max(30, Math.min(100, Math.round(Number(pct) || 90)));
    applyCompassState();
    saveCfg();
    return { ok: true, opacity: cfg.opacity };
  });
  ipcMain.handle('compass:lock', (_ev, on) => {
    cfg.locked = Boolean(on);
    applyCompassState();
    return { ok: true, locked: cfg.locked };
  });
  ipcMain.handle('compass:close', () => {
    if (compassWin && !compassWin.isDestroyed()) compassWin.close();
  });
}

module.exports = {
  installCompassIpc,
  createOrShowCompass,
  toggleCompass,
  toggleCompassLock,
};
