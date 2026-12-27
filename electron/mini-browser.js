'use strict';

/**
 * 悬浮小窗（Overlay Mini Browser · 多标签版）
 *
 * - 支持多标签页（新建 / 切换 / 关闭 / 独立音频静音 / 新窗口自动新开标签 / 关闭记忆恢复）
 * - 无边框永远置顶小窗（可开关）、失焦自动半透明（20%–100%）、鼠标穿透锁定、沉浸隐藏顶栏
 * - 顶栏自动隐藏（鼠标移至顶部边缘自动弹出）、可视化自定义全部全局热键
 */

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, WebContentsView, ipcMain, globalShortcut, screen } = require('electron');

const DEFAULT_URL = 'https://www.bilibili.com/';
const HEADER_FULL_H = 104;     // 32px 标签栏 + 38px 地址栏 + 34px 快捷书签栏
const HEADER_HOTKEYS_H = 296;  // 展开快捷键面板
const HEADER_HISTORY_H = 340;  // 展开浏览历史面板（104 + 236）
const HEADER_IMMERSIVE_H = 0;
const MAX_HISTORY = 120;

const DEFAULT_BOOKMARKS = [
  { title: 'B 站', url: 'https://www.bilibili.com/' },
  { title: '原神大地图', url: 'https://act.mihoyo.com/ys/app/interactive-map/index.html' },
  { title: '星铁大地图', url: 'https://sr.mihoyo.com/map' },
  { title: '星铁 Wiki', url: 'https://wiki.biligame.com/sr/' },
  { title: '绝区零 Wiki', url: 'https://wiki.biligame.com/zzz/' },
  { title: 'PRTS 方舟', url: 'https://prts.wiki/' },
  { title: '终末地 Wiki', url: 'https://yuanaruru.com/endfield-wiki/zh-cn/' },
  { title: '星原档案室', url: 'https://promilia.wiki/' },
  { title: '鸣潮 Wiki', url: 'https://wiki.kurobbs.com/mc/home' },
];

const DEFAULT_HOTKEYS = {
  toggleWindow: 'Alt+W',
  toggleLock: 'Alt+L',
  toggleImmersive: 'Alt+H',
  videoToggle: 'Alt+P',
  videoRewind: 'Alt+Left',
  videoForward: 'Alt+Right',
  videoMute: 'Alt+M',
};

let miniWin = null;
let tabs = [];
let activeTabId = 0;
let nextTabSeq = 1;
let userDataDir = '';
let stateFile = '';
let isFocused = true;
let hotkeysPanelOpen = false;
let historyPanelOpen = false;
let autoHideRevealed = false;
let autoHideTimer = null;
let autoHideLeaveAt = 0;
let saveDebounceTimer = null;

let registeredToggleAccel = '';
let registeredWindowAccels = [];

let cfg = {
  url: DEFAULT_URL,
  savedTabs: [DEFAULT_URL],
  bounds: { width: 860, height: 580, x: null, y: null },
  alwaysOnTop: true,
  autoHideHeader: false,
  inactiveOpacity: 60,
  locked: false,
  fixed: false,
  immersive: false,
  zoomFactor: 1.0,
  hotkeys: { ...DEFAULT_HOTKEYS },
  bookmarks: DEFAULT_BOOKMARKS.map((b) => ({ ...b })),
  history: [],
};

function sanitizeAccel(val) {
  const s = String(val == null ? '' : val).trim();
  if (!s || s.length > 40) return '';
  return /^[A-Za-z0-9+]+$/.test(s) ? s : '';
}

function loadConfig() {
  if (!stateFile) return;
  try {
    if (!fs.existsSync(stateFile)) return;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url)) cfg.url = raw.url;
      if (Array.isArray(raw.savedTabs)) {
        const list = raw.savedTabs.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)).slice(0, 10);
        if (list.length) cfg.savedTabs = list;
      } else if (cfg.url) {
        cfg.savedTabs = [cfg.url];
      }
      if (raw.bounds && Number.isFinite(raw.bounds.width) && Number.isFinite(raw.bounds.height)) {
        cfg.bounds = {
          width: Math.max(380, Math.min(1800, Math.round(raw.bounds.width))),
          height: Math.max(280, Math.min(1200, Math.round(raw.bounds.height))),
          x: Number.isFinite(raw.bounds.x) ? Math.round(raw.bounds.x) : null,
          y: Number.isFinite(raw.bounds.y) ? Math.round(raw.bounds.y) : null,
        };
      }
      if (typeof raw.alwaysOnTop === 'boolean') cfg.alwaysOnTop = raw.alwaysOnTop;
      if (typeof raw.autoHideHeader === 'boolean') cfg.autoHideHeader = raw.autoHideHeader;
      if (Number.isFinite(raw.inactiveOpacity)) {
        cfg.inactiveOpacity = Math.max(20, Math.min(100, Math.round(raw.inactiveOpacity)));
      }
      if (Number.isFinite(raw.zoomFactor)) {
        cfg.zoomFactor = Math.max(0.6, Math.min(1.6, Number(raw.zoomFactor)));
      }
      if (raw.hotkeys && typeof raw.hotkeys === 'object') {
        for (const k of Object.keys(DEFAULT_HOTKEYS)) {
          if (k in raw.hotkeys) cfg.hotkeys[k] = sanitizeAccel(raw.hotkeys[k]);
        }
      }
      if (Array.isArray(raw.bookmarks)) {
        const bms = raw.bookmarks
          .filter((b) => b && typeof b.url === 'string' && /^https?:\/\//i.test(b.url))
          .slice(0, 30)
          .map((b) => ({
            title: typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 24) : b.url,
            url: b.url,
          }));
        cfg.bookmarks = bms;
      }
      if (Array.isArray(raw.history)) {
        cfg.history = raw.history
          .filter((it) => it && typeof it.url === 'string' && /^https?:\/\//i.test(it.url))
          .slice(0, MAX_HISTORY)
          .map((it) => ({
            url: it.url,
            title: typeof it.title === 'string' && it.title.trim() ? it.title.trim().slice(0, 140) : it.url,
            favicon: typeof it.favicon === 'string' ? it.favicon.slice(0, 400) : '',
            time: Number.isFinite(it.time) ? it.time : Date.now(),
          }));
      }
    }
  } catch {
    /* ignore */
  }
}

function saveConfig() {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  if (!stateFile) return;
  try {
    const liveUrls = tabs
      .map((t) => t.url)
      .filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u))
      .slice(0, 10);
    if (liveUrls.length) cfg.savedTabs = liveUrls;
    const active = getActiveTab();
    if (active && /^https?:\/\//i.test(active.url)) cfg.url = active.url;
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify(
        {
          url: cfg.url,
          savedTabs: cfg.savedTabs,
          bounds: cfg.bounds,
          alwaysOnTop: cfg.alwaysOnTop,
          autoHideHeader: cfg.autoHideHeader,
          inactiveOpacity: cfg.inactiveOpacity,
          zoomFactor: cfg.zoomFactor,
          hotkeys: cfg.hotkeys,
          bookmarks: cfg.bookmarks.slice(0, 30),
          history: cfg.history.slice(0, MAX_HISTORY),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    /* ignore */
  }
}

function scheduleSaveConfig() {
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    saveConfig();
  }, 1500);
}

function recordHistory(url, title, favicon) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
  const cleanTitle = (typeof title === 'string' && title.trim() && title.trim() !== '加载中…')
    ? title.trim().slice(0, 140)
    : '';
  const idx = cfg.history.findIndex((it) => it.url === url);
  let prev = null;
  if (idx >= 0) prev = cfg.history.splice(idx, 1)[0];
  let fallbackTitle = url;
  try { fallbackTitle = new URL(url).hostname || url; } catch {}
  cfg.history.unshift({
    url,
    title: cleanTitle || (prev && prev.title) || fallbackTitle,
    favicon: (typeof favicon === 'string' && favicon) ? favicon.slice(0, 400) : ((prev && prev.favicon) || ''),
    time: Date.now(),
  });
  if (cfg.history.length > MAX_HISTORY) cfg.history.length = MAX_HISTORY;
  scheduleSaveConfig();
}

function updateHistoryMeta(url, { title, favicon } = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
  const item = cfg.history.find((it) => it.url === url);
  if (!item) return;
  let changed = false;
  if (typeof title === 'string' && title.trim() && title.trim() !== '加载中…') {
    const nextTitle = title.trim().slice(0, 140);
    if (item.title !== nextTitle) {
      item.title = nextTitle;
      changed = true;
    }
  }
  if (typeof favicon === 'string' && favicon && item.favicon !== favicon.slice(0, 400)) {
    item.favicon = favicon.slice(0, 400);
    changed = true;
  }
  if (changed) scheduleSaveConfig();
}

function normalizeUrl(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(s)) return `https://${s}`;
  return `https://search.bilibili.com/all?keyword=${encodeURIComponent(s)}`;
}

function getActiveTab() {
  return tabs.find((t) => t.id === activeTabId) || tabs[0] || null;
}

function getSnapshot() {
  const active = getActiveTab();
  return {
    url: active ? active.url : DEFAULT_URL,
    title: active ? active.title : '悬浮小窗',
    loading: active ? active.loading : false,
    canGoBack: active ? active.canGoBack : false,
    canGoForward: active ? active.canGoForward : false,
    activeTabId: active ? active.id : 0,
    tabs: tabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title || '新标签页',
      favicon: t.favicon || '',
      loading: Boolean(t.loading),
      audible: Boolean(t.audible),
      muted: Boolean(t.muted),
    })),
    alwaysOnTop: cfg.alwaysOnTop,
    autoHideHeader: cfg.autoHideHeader,
    inactiveOpacity: cfg.inactiveOpacity,
    locked: cfg.locked,
    fixed: Boolean(cfg.fixed),
    immersive: cfg.immersive,
    zoomFactor: cfg.zoomFactor,
    focused: isFocused,
    hotkeys: { ...cfg.hotkeys },
    hotkeysOpen: hotkeysPanelOpen,
    historyOpen: historyPanelOpen,
    bookmarks: cfg.bookmarks.slice(0, 30),
    history: cfg.history.slice(0, 100),
  };
}

function pushState() {
  if (!miniWin || miniWin.isDestroyed()) return;
  try {
    miniWin.webContents.send('mini:state-changed', getSnapshot());
  } catch {
    /* ignore */
  }
}

function currentHeaderHeight() {
  if (cfg.immersive) return HEADER_IMMERSIVE_H;
  if (hotkeysPanelOpen) return HEADER_HOTKEYS_H;
  if (historyPanelOpen) return HEADER_HISTORY_H;
  if (cfg.autoHideHeader && !autoHideRevealed) return 0;
  return HEADER_FULL_H;
}

function layoutTabs() {
  if (!miniWin || miniWin.isDestroyed()) return;
  const [w, h] = miniWin.getContentSize();
  const top = currentHeaderHeight();
  const rect = { x: 0, y: top, width: Math.max(0, w), height: Math.max(0, h - top) };
  for (const t of tabs) {
    if (!t.view) continue;
    const isOn = t.id === activeTabId;
    t.view.setVisible(isOn);
    if (isOn) t.view.setBounds(rect);
  }
}

function stopAutoHideWatcher() {
  if (autoHideTimer) {
    clearInterval(autoHideTimer);
    autoHideTimer = null;
  }
}

function startAutoHideWatcher() {
  stopAutoHideWatcher();
  if (!cfg.autoHideHeader || !miniWin || miniWin.isDestroyed()) return;
  autoHideTimer = setInterval(() => {
    if (!miniWin || miniWin.isDestroyed() || !miniWin.isVisible()) return;
    if (!cfg.autoHideHeader || cfg.immersive || cfg.locked || hotkeysPanelOpen || historyPanelOpen) return;
    const pt = screen.getCursorScreenPoint();
    const b = miniWin.getBounds();
    const insideX = pt.x >= b.x && pt.x <= b.x + b.width;
    const relY = pt.y - b.y;
    const hotZone = autoHideRevealed ? HEADER_FULL_H + 8 : 14;
    const inHot = insideX && relY >= -4 && relY <= hotZone;
    if (inHot) {
      autoHideLeaveAt = 0;
      if (!autoHideRevealed) {
        autoHideRevealed = true;
        layoutTabs();
      }
    } else if (autoHideRevealed) {
      const now = Date.now();
      if (!autoHideLeaveAt) autoHideLeaveAt = now;
      if (now - autoHideLeaveAt >= 360) {
        autoHideRevealed = false;
        autoHideLeaveAt = 0;
        layoutTabs();
      }
    }
  }, 110);
}

function createTab(initialUrl, { activate = true } = {}) {
  if (!miniWin || miniWin.isDestroyed()) return null;
  const id = nextTabSeq++;
  const startUrl = normalizeUrl(initialUrl) || DEFAULT_URL;

  const view = new WebContentsView({
    webPreferences: {
      partition: 'persist:mini-browser',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  miniWin.contentView.addChildView(view);

  const tab = {
    id,
    view,
    url: startUrl,
    title: '加载中…',
    favicon: '',
    loading: true,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    muted: false,
  };
  tabs.push(tab);

  const wc = view.webContents;
  wc.setZoomFactor(cfg.zoomFactor || 1.0);

  wc.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) createTab(url, { activate: true });
    return { action: 'deny' };
  });

  const sync = () => {
    if (!wc || wc.isDestroyed()) return;
    const u = wc.getURL() || tab.url;
    if (/^https?:\/\//i.test(u)) tab.url = u;
    tab.title = wc.getTitle() || tab.title || '新标签页';
    tab.loading = wc.isLoading();
    tab.canGoBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    tab.canGoForward = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    tab.audible = typeof wc.isCurrentlyAudible === 'function' ? wc.isCurrentlyAudible() : false;
    tab.muted = wc.isAudioMuted();
    pushState();
  };

  wc.on('did-start-loading', sync);
  wc.on('did-stop-loading', sync);
  wc.on('did-navigate', () => {
    sync();
    recordHistory(tab.url, tab.title, tab.favicon);
    pushState();
  });
  wc.on('did-navigate-in-page', () => {
    sync();
    recordHistory(tab.url, tab.title, tab.favicon);
    pushState();
  });
  wc.on('page-title-updated', () => {
    sync();
    updateHistoryMeta(tab.url, { title: tab.title });
  });
  wc.on('page-favicon-updated', (_ev, favicons) => {
    if (Array.isArray(favicons) && favicons[0]) {
      tab.favicon = favicons[0];
      updateHistoryMeta(tab.url, { favicon: tab.favicon });
      pushState();
    }
  });
  wc.on('media-started-playing', sync);
  wc.on('media-paused', sync);
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if ((input.control || input.meta) && !input.alt && !input.shift) {
      const k = String(input.key || '').toLowerCase();
      if (k === 't') {
        event.preventDefault();
        createTab(DEFAULT_URL, { activate: true });
      } else if (k === 'w') {
        event.preventDefault();
        closeTab(tab.id);
      } else if (k === 'tab' && tabs.length > 1) {
        event.preventDefault();
        const curIdx = tabs.findIndex((t) => t.id === activeTabId);
        const nextTab = tabs[(curIdx + 1) % tabs.length];
        if (nextTab) switchTab(nextTab.id);
      }
    }
  });

  if (activate || !activeTabId) activeTabId = id;
  layoutTabs();
  wc.loadURL(startUrl).catch(() => {});
  pushState();
  return tab;
}

function switchTab(id) {
  const found = tabs.find((t) => t.id === id);
  if (!found) return;
  activeTabId = found.id;
  layoutTabs();
  pushState();
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const [removed] = tabs.splice(idx, 1);
  try {
    if (miniWin && !miniWin.isDestroyed() && removed.view) {
      miniWin.contentView.removeChildView(removed.view);
    }
    if (removed.view && removed.view.webContents && !removed.view.webContents.isDestroyed()) {
      removed.view.webContents.close();
    }
  } catch {
    /* ignore */
  }
  if (!tabs.length) {
    createTab(DEFAULT_URL, { activate: true });
    return;
  }
  if (activeTabId === id) {
    const next = tabs[Math.min(idx, tabs.length - 1)];
    activeTabId = next ? next.id : 0;
  }
  layoutTabs();
  saveConfig();
  pushState();
}

function toggleTabMute(id) {
  const t = tabs.find((x) => x.id === id);
  if (!t || !t.view || t.view.webContents.isDestroyed()) return;
  const next = !t.view.webContents.isAudioMuted();
  t.view.webContents.setAudioMuted(next);
  t.muted = next;
  pushState();
}

function applyWindowOpacity() {
  if (!miniWin || miniWin.isDestroyed()) return;
  const pct = cfg.locked || !isFocused ? cfg.inactiveOpacity : 100;
  try {
    miniWin.setOpacity(Math.max(0.2, Math.min(1, pct / 100)));
  } catch {
    /* ignore */
  }
}

function applyFixedState() {
  if (!miniWin || miniWin.isDestroyed()) return;
  try {
    miniWin.setMovable(!cfg.fixed);
    miniWin.setResizable(!cfg.fixed);
  } catch {
    /* ignore */
  }
}

function applyLockState() {
  if (!miniWin || miniWin.isDestroyed()) return;
  try {
    if (cfg.locked) {
      miniWin.setAlwaysOnTop(true, 'screen-saver');
      miniWin.setIgnoreMouseEvents(true);
      miniWin.setFocusable(false);
      miniWin.blur();
    } else {
      miniWin.setIgnoreMouseEvents(false);
      miniWin.setFocusable(true);
      miniWin.setAlwaysOnTop(Boolean(cfg.alwaysOnTop), 'screen-saver');
    }
  } catch {
    /* ignore */
  }
  applyWindowOpacity();
  pushState();
}

function runVideoAction(action) {
  const active = getActiveTab();
  if (!active || !active.view || active.view.webContents.isDestroyed()) return;
  const scripts = {
    toggle: `(() => { const v = document.querySelector('video'); if (v) { v.paused ? v.play() : v.pause(); } })()`,
    forward: `(() => { const v = document.querySelector('video'); if (v) v.currentTime = Math.min(v.duration || v.currentTime + 5, v.currentTime + 5); })()`,
    rewind: `(() => { const v = document.querySelector('video'); if (v) v.currentTime = Math.max(0, v.currentTime - 5); })()`,
    mute: `(() => { const v = document.querySelector('video'); if (v) v.muted = !v.muted; })()`,
  };
  const code = scripts[action];
  if (!code) return;
  active.view.webContents.executeJavaScript(code).catch(() => {});
}

function registerToggleShortcut() {
  if (registeredToggleAccel) {
    try { globalShortcut.unregister(registeredToggleAccel); } catch {}
    registeredToggleAccel = '';
  }
  const accel = sanitizeAccel(cfg.hotkeys.toggleWindow);
  if (!accel) return false;
  try {
    const ok = globalShortcut.register(accel, () => toggleMiniBrowser());
    if (ok) registeredToggleAccel = accel;
    return ok;
  } catch {
    return false;
  }
}

function unregisterWindowShortcuts() {
  for (const accel of registeredWindowAccels) {
    try { globalShortcut.unregister(accel); } catch {}
  }
  registeredWindowAccels = [];
}

function registerWindowShortcuts() {
  unregisterWindowShortcuts();
  const pairs = [
    [cfg.hotkeys.toggleLock, () => {
      if (!miniWin || miniWin.isDestroyed()) return;
      cfg.locked = !cfg.locked;
      applyLockState();
    }],
    [cfg.hotkeys.toggleImmersive, () => {
      if (!miniWin || miniWin.isDestroyed()) return;
      cfg.immersive = !cfg.immersive;
      if (cfg.immersive) {
        hotkeysPanelOpen = false;
        historyPanelOpen = false;
      }
      layoutTabs();
      pushState();
    }],
    [cfg.hotkeys.videoToggle, () => runVideoAction('toggle')],
    [cfg.hotkeys.videoForward, () => runVideoAction('forward')],
    [cfg.hotkeys.videoRewind, () => runVideoAction('rewind')],
    [cfg.hotkeys.videoMute, () => runVideoAction('mute')],
  ];
  const failed = [];
  for (const [rawAccel, fn] of pairs) {
    const accel = sanitizeAccel(rawAccel);
    if (!accel || accel === registeredToggleAccel) continue;
    try {
      if (globalShortcut.register(accel, fn)) registeredWindowAccels.push(accel);
      else failed.push(accel);
    } catch {
      failed.push(accel);
    }
  }
  return failed;
}

function createOrShowMiniBrowser(initialUrl) {
  if (miniWin && !miniWin.isDestroyed()) {
    if (miniWin.isMinimized()) miniWin.restore();
    miniWin.show();
    if (!cfg.locked) miniWin.focus();
    registerWindowShortcuts();
    if (initialUrl) createTab(initialUrl, { activate: true });
    return miniWin;
  }

  cfg.locked = false;
  cfg.immersive = false;
  hotkeysPanelOpen = false;
  historyPanelOpen = false;
  autoHideRevealed = false;
  isFocused = true;
  tabs = [];
  activeTabId = 0;

  const opts = {
    width: cfg.bounds.width || 860,
    height: cfg.bounds.height || 580,
    minWidth: 380,
    minHeight: 280,
    frame: false,
    transparent: false,
    backgroundColor: '#0e0d16',
    alwaysOnTop: Boolean(cfg.alwaysOnTop),
    skipTaskbar: false,
    resizable: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'mini-browser-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  if (Number.isFinite(cfg.bounds.x) && Number.isFinite(cfg.bounds.y)) {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const b = d.workArea;
      return cfg.bounds.x >= b.x - 120 && cfg.bounds.x <= b.x + b.width - 80 &&
             cfg.bounds.y >= b.y - 40 && cfg.bounds.y <= b.y + b.height - 80;
    });
    if (visible) {
      opts.x = cfg.bounds.x;
      opts.y = cfg.bounds.y;
    }
  }

  miniWin = new BrowserWindow(opts);
  if (cfg.alwaysOnTop) miniWin.setAlwaysOnTop(true, 'screen-saver');

  miniWin.on('resize', () => {
    layoutTabs();
    if (!miniWin.isMaximized() && !miniWin.isMinimized()) cfg.bounds = miniWin.getBounds();
  });
  miniWin.on('move', () => {
    if (!miniWin.isMaximized() && !miniWin.isMinimized()) cfg.bounds = miniWin.getBounds();
  });
  miniWin.on('focus', () => {
    isFocused = true;
    applyWindowOpacity();
    pushState();
  });
  miniWin.on('blur', () => {
    isFocused = false;
    applyWindowOpacity();
    pushState();
  });
  miniWin.on('closed', () => {
    stopAutoHideWatcher();
    unregisterWindowShortcuts();
    saveConfig();
    hotkeysPanelOpen = false;
    historyPanelOpen = false;
    autoHideRevealed = false;
    tabs = [];
    activeTabId = 0;
    miniWin = null;
  });

  miniWin.loadFile(path.join(__dirname, '..', 'src-esm', 'mini-browser.html')).catch(() => {});

  const urlsToOpen = initialUrl
    ? [initialUrl]
    : (Array.isArray(cfg.savedTabs) && cfg.savedTabs.length ? cfg.savedTabs : [cfg.url || DEFAULT_URL]);
  urlsToOpen.forEach((u, i) => createTab(u, { activate: i === 0 }));

  miniWin.once('ready-to-show', () => {
    if (!miniWin || miniWin.isDestroyed()) return;
    layoutTabs();
    miniWin.show();
    registerWindowShortcuts();
    if (cfg.autoHideHeader) startAutoHideWatcher();
    pushState();
  });

  return miniWin;
}

function toggleMiniBrowser() {
  if (miniWin && !miniWin.isDestroyed()) {
    if (miniWin.isVisible()) {
      miniWin.hide();
      unregisterWindowShortcuts();
    } else {
      miniWin.show();
      if (!cfg.locked) miniWin.focus();
      registerWindowShortcuts();
    }
    return;
  }
  createOrShowMiniBrowser();
}

function toggleMiniLock() {
  if (!miniWin || miniWin.isDestroyed()) return false;
  cfg.locked = !cfg.locked;
  applyLockState();
  return cfg.locked;
}

function installMiniBrowserIpc({ app }) {
  userDataDir = app.getPath('userData');
  stateFile = path.join(userDataDir, 'mini-browser.json');
  loadConfig();
  registerToggleShortcut();

  ipcMain.handle('mini:open', (_ev, url) => {
    createOrShowMiniBrowser(url);
    return { ok: true };
  });
  ipcMain.handle('mini:toggle', () => {
    toggleMiniBrowser();
    return { ok: true };
  });
  ipcMain.handle('mini:navigate', (_ev, url) => {
    const target = normalizeUrl(url);
    const active = getActiveTab();
    if (target && active && active.view && !active.view.webContents.isDestroyed()) {
      active.view.webContents.loadURL(target).catch(() => {});
    }
    return { ok: Boolean(target), url: target };
  });
  ipcMain.handle('mini:back', () => {
    const active = getActiveTab();
    if (active && active.view && !active.view.webContents.isDestroyed()) {
      const h = active.view.webContents.navigationHistory;
      if (h && h.canGoBack()) h.goBack();
      else if (active.view.webContents.canGoBack()) active.view.webContents.goBack();
    }
  });
  ipcMain.handle('mini:forward', () => {
    const active = getActiveTab();
    if (active && active.view && !active.view.webContents.isDestroyed()) {
      const h = active.view.webContents.navigationHistory;
      if (h && h.canGoForward()) h.goForward();
      else if (active.view.webContents.canGoForward()) active.view.webContents.goForward();
    }
  });
  ipcMain.handle('mini:reload', () => {
    const active = getActiveTab();
    if (active && active.view && !active.view.webContents.isDestroyed()) {
      if (active.view.webContents.isLoading()) active.view.webContents.stop();
      else active.view.webContents.reload();
    }
  });
  ipcMain.handle('mini:tab-new', (_ev, url) => {
    const t = createTab(url || DEFAULT_URL, { activate: true });
    return { ok: Boolean(t), id: t ? t.id : 0 };
  });
  ipcMain.handle('mini:tab-switch', (_ev, id) => {
    switchTab(Number(id));
    return { ok: true };
  });
  ipcMain.handle('mini:tab-close', (_ev, id) => {
    closeTab(Number(id));
    return { ok: true };
  });
  ipcMain.handle('mini:tab-mute', (_ev, id) => {
    toggleTabMute(Number(id));
    return { ok: true };
  });
  ipcMain.handle('mini:top', (_ev, on) => {
    cfg.alwaysOnTop = Boolean(on);
    if (miniWin && !miniWin.isDestroyed() && !cfg.locked) {
      miniWin.setAlwaysOnTop(cfg.alwaysOnTop, 'screen-saver');
    }
    saveConfig();
    pushState();
    return { ok: true, alwaysOnTop: cfg.alwaysOnTop };
  });
  ipcMain.handle('mini:opacity', (_ev, pct) => {
    cfg.inactiveOpacity = Math.max(20, Math.min(100, Math.round(Number(pct) || 60)));
    applyWindowOpacity();
    saveConfig();
    pushState();
    return { ok: true, inactiveOpacity: cfg.inactiveOpacity };
  });
  ipcMain.handle('mini:lock', (_ev, on) => {
    cfg.locked = Boolean(on);
    applyLockState();
    return { ok: true, locked: cfg.locked };
  });
  ipcMain.handle('mini:fixed', (_ev, on) => {
    cfg.fixed = Boolean(on);
    applyFixedState();
    saveConfig();
    pushState();
    return { ok: true, fixed: cfg.fixed };
  });
  ipcMain.handle('mini:immersive', (_ev, on) => {
    cfg.immersive = Boolean(on);
    if (cfg.immersive) {
      hotkeysPanelOpen = false;
      historyPanelOpen = false;
    }
    layoutTabs();
    pushState();
    return { ok: true, immersive: cfg.immersive };
  });
  ipcMain.handle('mini:autohide', (_ev, on) => {
    cfg.autoHideHeader = Boolean(on);
    autoHideRevealed = cfg.autoHideHeader;
    autoHideLeaveAt = 0;
    if (cfg.autoHideHeader) {
      cfg.immersive = false;
      startAutoHideWatcher();
    } else {
      stopAutoHideWatcher();
    }
    saveConfig();
    layoutTabs();
    pushState();
    return { ok: true, autoHideHeader: cfg.autoHideHeader };
  });
  ipcMain.handle('mini:hotkeys-open', (_ev, on) => {
    hotkeysPanelOpen = Boolean(on);
    if (hotkeysPanelOpen) {
      historyPanelOpen = false;
      cfg.immersive = false;
    }
    layoutTabs();
    pushState();
    return { ok: true, hotkeysOpen: hotkeysPanelOpen };
  });
  ipcMain.handle('mini:history-open', (_ev, on) => {
    historyPanelOpen = Boolean(on);
    if (historyPanelOpen) {
      hotkeysPanelOpen = false;
      cfg.immersive = false;
    }
    layoutTabs();
    pushState();
    return { ok: true, historyOpen: historyPanelOpen };
  });
  ipcMain.handle('mini:history-remove', (_ev, url) => {
    const target = String(url || '');
    cfg.history = cfg.history.filter((it) => it.url !== target);
    saveConfig();
    pushState();
    return { ok: true };
  });
  ipcMain.handle('mini:history-clear', () => {
    cfg.history = [];
    saveConfig();
    pushState();
    return { ok: true };
  });
  ipcMain.handle('mini:bookmark-toggle', (_ev, item) => {
    const active = getActiveTab();
    const url = (item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
      ? item.url
      : (active ? active.url : '');
    if (!url || !/^https?:\/\//i.test(url)) return { ok: false };
    const idx = cfg.bookmarks.findIndex((b) => b.url === url);
    if (idx >= 0) {
      cfg.bookmarks.splice(idx, 1);
    } else {
      let title = (item && typeof item.title === 'string' && item.title.trim())
        ? item.title.trim()
        : (active && active.title ? active.title.trim() : '');
      if (!title || title === '加载中…') {
        try { title = new URL(url).hostname; } catch { title = '收藏网页'; }
      }
      cfg.bookmarks.push({ title: title.slice(0, 18), url });
      if (cfg.bookmarks.length > 30) cfg.bookmarks.length = 30;
    }
    saveConfig();
    pushState();
    return { ok: true, bookmarks: cfg.bookmarks };
  });
  ipcMain.handle('mini:bookmark-remove', (_ev, url) => {
    const target = String(url || '');
    cfg.bookmarks = cfg.bookmarks.filter((b) => b.url !== target);
    saveConfig();
    pushState();
    return { ok: true, bookmarks: cfg.bookmarks };
  });
  ipcMain.handle('mini:hotkeys', (_ev, patch) => {
    if (patch && typeof patch === 'object') {
      for (const k of Object.keys(DEFAULT_HOTKEYS)) {
        if (k in patch) cfg.hotkeys[k] = sanitizeAccel(patch[k]);
      }
    }
    saveConfig();
    registerToggleShortcut();
    const failed = miniWin && !miniWin.isDestroyed() && miniWin.isVisible() ? registerWindowShortcuts() : [];
    pushState();
    return { ok: true, hotkeys: { ...cfg.hotkeys }, failed };
  });
  ipcMain.handle('mini:hotkeys-reset', () => {
    cfg.hotkeys = { ...DEFAULT_HOTKEYS };
    saveConfig();
    registerToggleShortcut();
    const failed = miniWin && !miniWin.isDestroyed() && miniWin.isVisible() ? registerWindowShortcuts() : [];
    pushState();
    return { ok: true, hotkeys: { ...cfg.hotkeys }, failed };
  });
  ipcMain.handle('mini:zoom', (_ev, delta) => {
    if (delta === 0) cfg.zoomFactor = 1.0;
    else cfg.zoomFactor = Math.max(0.6, Math.min(1.6, Number((cfg.zoomFactor + delta).toFixed(2))));
    for (const t of tabs) {
      if (t.view && !t.view.webContents.isDestroyed()) t.view.webContents.setZoomFactor(cfg.zoomFactor);
    }
    saveConfig();
    pushState();
    return { ok: true, zoomFactor: cfg.zoomFactor };
  });
  ipcMain.handle('mini:video', (_ev, act) => {
    runVideoAction(act);
    return { ok: true };
  });
  ipcMain.handle('mini:minimize', () => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.minimize();
  });
  ipcMain.handle('mini:close', () => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.close();
  });
  ipcMain.handle('mini:state', () => getSnapshot());
}

module.exports = {
  installMiniBrowserIpc,
  createOrShowMiniBrowser,
  toggleMiniBrowser,
  toggleMiniLock,
};
