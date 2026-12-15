/*
 * ES Module 版（由 _tools/build-esm.js 从原经典脚本机械转换）。
 * 改动仅限：去 use strict、顶层声明加 export、加 import、
 * 跨模块赋值改 setter 调用。其余内容（含注释与格式）逐字保持原样。
 */
import { PAGE_META, activeDownloads, api, avatarContent, dom, humanError, initial, state, toFileUrl, updateTaskPanel } from '../app.js';
import { esc } from '../services/helpers.js';
import { bindView, locateFlashTargetTop } from './bindings.js';
import { downloadsView } from './downloads.js';
import { afterRenderGame, gameView } from './game/index.js';
import { gachaView2, loadGacha, stopGachaRefresh } from './gacha.js';
import { homeView, loadGameNotices, startView, stopStartRunningTimer } from './home.js';
import { libraryView, renderQuickPanel } from './library.js';
import { closeModal } from './modals.js';
import { settingsView } from './settings.js';
import { ensureSongQuality, refreshMusicLogin, refreshNeteaseLogin } from './song-playlist.js';
import { songView } from './song-view.js';
import { hydrateSong, setupStartDrawerSync, setupStartGameRail, updateSongChrome } from './song.js';
import { toast } from './toasts.js';
import { RECORD_FEATURE_SET, announcementsView, graphicsView, loadFeatures, loadGraphics, loadNoticeBoard, loadPlugins, loadRecord, loadScreenshots, newsView, pickRecordGame, pluginsView, recordFeaturesOf, recordView, refreshHoyolabStatus, refreshPassportStatus, shotsView, startNoticeBoardTimer, stopAllPlugins, stopNoticeBoardTimer, syncNavToolsOpen, toolsView } from './tools.js';

/**
 * 视图层：chrome（外壳状态）与路由。
 *
 * 从 app.js 拆出 —— 「前后端分离」第 4 批，也是 `src/views/` 的第一块。
 *
 * 这里装的是「整个界面怎么切」的控制流，不是某个页面的内容：
 *   · 设置落地：applyBackdrop / applySettings / applySettingLocally
 *   · 外壳刷新：updateChrome（侧栏徽章、标题、播放条、账号胶囊…）
 *   · 启动页导航抽屉：startNav* 一组 + readStartNavRoom 的宽度缓存
 *   · 路由：navigate（切页 + 焦点捕获/恢复 + 滚动位置记忆）
 *   · 启动页动态背景：liveStartArt / liveStartVideo / memoStartVideo /
 *     restoreStartVideo / handoffStartArt / bindStartArtVideo / setIdleMode
 *   · 主渲染循环：render —— 全项目所有状态变更最后都汇到这里
 *
 * 加载约定：普通 script，与 app.js 共享全局词法作用域。必须排在 app.js
 * **之前**（app.js 启动时会调 render）。反向依赖（renderHome、bindView、
 * updateSongChrome 等仍留在 app.js / song-ui.js）在调用时解析，不依赖顺序。
 *
 * 顶层只有函数声明与常量数据，没有立即执行的 DOM 访问 —— 因此可以安全地
 * 排在 `dom` 定义（app.js 顶部）之前加载。
 */

/* ------------------------------------------------------------------ */
/* chrome & routing                                                    */
/* ------------------------------------------------------------------ */

/**
 * 背景层：把「窗口材质」和「自定义背景图」两件事分开。
 * - `:root[data-material]` 决定 body 要不要透明。有材质时 body 必须透明，
 *   否则会盖住 DWM 合成的亚克力/云母。
 * - `#app-backdrop` 是自定义背景图的独立一层，`--bg-opacity` 控制它的不透明度，
 *   `--bg-blur` 控制模糊半径。它铺在 body 之上、`.app` 之下，所以不会挡住内容。
 */
export const MATERIAL_LABEL = {
  none: '无',
  acrylic: '亚克力',
  mica: '云母',
  micaTabbed: '云母·选项卡',
  auto: '自动',
};

/* 材质候选值：按钮渲染、点击校验、主进程白名单必须是同一份，否则会出现
 * 「界面上根本没有这个按钮，但数据里是它」这种对不上的状态。 */
export const MATERIAL_OPTIONS = ['none', 'acrylic', 'mica', 'micaTabbed', 'auto'];

/*
 * 背景层的「动」是怎么来的：
 *   · 每一张背景包成 .backdrop-plate > .backdrop-media 两层。
 *     外层只负责淡入淡出和鼠标视差（translate），内层负责缓慢运镜
 *     （scale + 位移的 78 秒长循环）。分两层是因为两者都要用 transform，
 *     挤在一个元素上会互相覆盖。
 *   · 换背景不直接替换，而是新建一层淡入、旧层淡出后再摘掉，
 *     所以点官方背景缩略图时看到的是溶解，不是硬闪。
 *   · 视频（mp4/webm）走 <video> 循环播放，视差和淡入逻辑完全一致。
 *   · 「背景动态效果」关掉或系统开了减少动态时，只保留静态层。
 */
export const backdropState = { url: '', kind: '', source: '', parallaxBound: false };

/* 官方背景轮播：只在「当前背景是同步下来的官方主视觉」时启动。
 * 每 26 秒换一张，走的是和点缩略图同一条淡入路径，所以换图是溶解不是硬切。
 * 只改画面、不改设置 —— 用户设置里存的仍是他自己选的那张，重启后不会
 * 莫名其妙变成别的图。 */
export const backdropRotate = { timer: 0, list: [], loading: false, source: '' };

export function backdropMotionAllowed() {
  const settings = state.settings || {};
  if (settings.backgroundMotion === false) return false;
  // 系统级「减少动态效果」优先于应用设置：无障碍选项不该被开关绕过去
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return true;
}

export function bindBackdropParallax() {
  if (backdropState.parallaxBound) return;
  backdropState.parallaxBound = true;
  let frame = 0;
  window.addEventListener(
    'pointermove',
    (event) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const layer = document.getElementById('app-backdrop');
        if (!layer || layer.hidden) return;
        const halfW = window.innerWidth / 2 || 1;
        const halfH = window.innerHeight / 2 || 1;
        const dx = Math.max(-1, Math.min(1, (event.clientX - halfW) / halfW));
        const dy = Math.max(-1, Math.min(1, (event.clientY - halfH) / halfH));
        // 反向位移一点点就够了，幅度大了会晕
        layer.style.setProperty('--bg-px', `${(-dx * 16).toFixed(1)}px`);
        layer.style.setProperty('--bg-py', `${(-dy * 12).toFixed(1)}px`);
      });
    },
    { passive: true }
  );
}

/** 把一张背景（图或视频）挂成新的一层，淡入后摘掉旧层。 */
export function mountBackdropVisual(layer, url, kind) {
  const plate = document.createElement('div');
  plate.className = 'backdrop-plate';
  const media = document.createElement(kind === 'video' ? 'video' : 'div');
  media.className = 'backdrop-media';
  if (kind === 'video') {
    media.src = url;
    media.autoplay = true;
    media.muted = true;
    media.loop = true;
    media.playsInline = true;
    // Qt/Chromium 两个内核下 muted 必须落成属性，光设 JS 属性自动播放会被拦
    media.setAttribute('muted', '');
    media.setAttribute('playsinline', '');
  } else {
    media.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
  }
  plate.appendChild(media);

  const old = Array.from(layer.querySelectorAll('.backdrop-plate'));
  layer.appendChild(plate);

  let activated = false;
  const activate = () => {
    if (activated) return;
    activated = true;
    plate.classList.add('is-active');
    old.forEach((node) => node.classList.remove('is-active'));
    // 等淡出跑完再删，否则旧层会瞬间消失，露出底色
    setTimeout(() => old.forEach((node) => node.remove()), 1000);
  };

  if (kind === 'video') {
    media.addEventListener('loadeddata', activate, { once: true });
    // 视频迟迟不解码（编码不支持/文件坏了）也要让这一层露出来
    setTimeout(activate, 1600);
    const played = media.play();
    if (played && typeof played.catch === 'function') played.catch(() => {});
  } else {
    const probe = new Image();
    probe.onload = activate;
    probe.onerror = activate;
    probe.src = url;
    // 命中内存缓存时 onload 可能不触发，兜底一次
    setTimeout(activate, 600);
  }
}

/** 官方背景列表（渲染层缓存一份，够轮播用）。 */
export async function loadOfficialBackdropList() {
  if (backdropRotate.list.length) return backdropRotate.list;
  if (backdropRotate.loading) return [];
  if (!api || typeof api.officialBackgroundState !== 'function') return [];
  backdropRotate.loading = true;
  try {
    const snapshot = await api.officialBackgroundState();
    backdropRotate.list = (snapshot && snapshot.backgrounds) || [];
  } catch {
    backdropRotate.list = [];
  } finally {
    backdropRotate.loading = false;
  }
  return backdropRotate.list;
}

export function stopBackdropRotation() {
  if (backdropRotate.timer) {
    clearInterval(backdropRotate.timer);
    backdropRotate.timer = 0;
  }
}

export function startBackdropRotation(source) {
  stopBackdropRotation();
  backdropRotate.source = source;
  let step = 0;
  backdropRotate.timer = setInterval(async () => {
    // 窗口在后台时换图没意义，切回来还会看到「跳了一张」
    if (document.hidden) return;
    const list = await loadOfficialBackdropList();
    if (list.length < 2) return;
    step += 1;
    const current = list.findIndex((item) => item.relative === backdropRotate.source);
    const next = list[((current < 0 ? 0 : current) + step) % list.length];
    const layer = document.getElementById('app-backdrop');
    const url = toFileUrl(next.relative);
    if (!layer || !url) return;
    mountBackdropVisual(layer, url, 'image');
    layer.classList.toggle('is-live', backdropMotionAllowed());
  }, 26000);
}

/** 轮播只对官方主视觉生效：用户自己导入的图不该被换走。 */
export function backdropRotationWanted(image) {
  if (!image) return false;
  if (!/^backgrounds\/ef-/i.test(String(image))) return false;
  if ((state.settings || {}).backgroundRotate === false) return false;
  return backdropMotionAllowed();
}

export function applyBackdrop(settings) {
  const root = document.documentElement;
  const material = settings.material || 'none';
  const image = settings.customBackground || '';
  const opacity = Math.max(0, Math.min(100, Number(settings.backgroundOpacity ?? 100)));
  const blur = Math.max(0, Math.min(60, Number(settings.backgroundBlur ?? 0)));

  root.dataset.material = material;
  root.style.setProperty('--bg-opacity', String(opacity / 100));
  root.style.setProperty('--bg-blur', `${blur}px`);
  // 背景图越实（opacity 高），内容底就越实，否则文字读不清；
  // 背景图拉得很淡时，内容底也跟着让位，让材质纹理透上来。
  root.style.setProperty('--bg-veil', `${Math.round(34 + (opacity / 100) * 34)}%`);

  let layer = document.getElementById('app-backdrop');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'app-backdrop';
    document.body.insertBefore(layer, document.body.firstChild);
  }

  const url = image ? toFileUrl(image) : '';
  const kind = /\.(mp4|webm)(\?|#|$)/i.test(String(image)) ? 'video' : 'image';

  if (!url) {
    if (backdropState.url) {
      layer.querySelectorAll('.backdrop-plate').forEach((node) => node.remove());
      backdropState.url = '';
      backdropState.kind = '';
    }
    backdropState.source = '';
    stopBackdropRotation();
    layer.hidden = true;
  } else {
    layer.hidden = false;
    layer.classList.toggle('is-authoritative', material === 'none');
    if (image !== backdropState.source) {
      backdropState.source = image;
      backdropState.url = url;
      backdropState.kind = kind;
      mountBackdropVisual(layer, url, kind);
      bindBackdropParallax();
      // 换背景时重新排队，否则新图会沿上一张的计时继续跑
      if (backdropRotationWanted(image)) startBackdropRotation(image);
      else stopBackdropRotation();
    } else if (backdropRotationWanted(image)) {
      if (!backdropRotate.timer) startBackdropRotation(image);
    } else if (backdropRotate.timer) {
      stopBackdropRotation();
    }
  }
  layer.classList.toggle('is-live', Boolean(url) && backdropMotionAllowed());
  document.body.classList.toggle('has-material', material !== 'none');
  document.body.classList.toggle('has-backdrop', Boolean(image));
}

/*
 * charms（装饰挂饰）和 charBg（角色背景水印）只在渲染进程里用：主进程的
 * settings:update 白名单没有这两个键，快照里永远不出现它们。于是任何一次
 * 状态回推 / applySettingLocally 回填，都会把刚点下去的值抹掉，开关看着就是
 * 「点了又弹回去」。这里在覆盖 state.settings 之前把这两个值捞回来。
 */
export const RENDERER_ONLY_SETTINGS = ['charms', 'charBg'];

export function keepRendererSettings(next, fallback) {
  const merged = { ...(next || {}) };
  for (const key of RENDERER_ONLY_SETTINGS) {
    if (fallback && key in fallback) merged[key] = fallback[key];
  }
  return merged;
}

/**
 * 主题包配色 → 内联 CSS 变量（2026-11-20）
 *
 * theme.json 里那 7 个颜色键落到具体变量。给了 accent 时要同时算 --accent-rgb：
 * --accent-soft / --accent-line 是用 rgba(var(--accent-rgb), …) 拼的，
 * 只换 --accent 不换 rgb，悬停底色和描边会残留上一个颜色。
 *
 * 切回内置包时把上一次设过的一律 removeProperty —— 不能留着内联值，
 * 否则用户换回内置皮肤会发现强调色怎么调都不对。
 */
export const THEME_PACK_VARS = {
  accent: ['--accent', '--accent-text'],
  accent2: ['--accent-2', '--accent-2-text'],
  bg: ['--bg'],
  surface: ['--surface'],
  text: ['--text'],
  muted: ['--muted'],
  gold: ['--gold', '--gold-text'],
};
export let themePackVarsOn = [];

export function parseHexRgb(value) {
  const text = String(value || '').trim();
  let hex = text.replace(/^#/, '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) return '';
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

/** #rrggbb → [r,g,b]，拿不到返回 null（主题包只认 hex，rgba 键不参与派生）。 */
export function hexToRgb(value) {
  const triple = parseHexRgb(value);
  if (!triple) return null;
  return triple.split(',').map((n) => Number(n.trim()));
}

export function mixRgb(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return a.map((v, i) => Math.round(v + (b[i] - v) * k));
}

export function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

export function rgbLuma(rgb) {
  return (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255;
}

/**
 * 浅色主题下把包的深色配色翻成浅色（2026-11-22 用户反馈：浅色完全糊脸）。
 *
 * 主题包的 colors 是按深色场景配的（背景近黑、文字近白）。直接塞进浅色主题，
 * 就成了「深底 + 浅色主题的深字」——一片糊。这里从包的背景色提一个浅色调：
 * 背景往白里混 93%，卡片更白；文字用包底色压深，保留主题的色相。
 */
export function lightPackColors(colors) {
  const out = { ...colors };
  const bg = hexToRgb(colors.bg);
  if (!bg) return out;
  out.bg = rgbToHex(mixRgb(bg, [252, 250, 255], 0.93));
  out.surface = rgbToHex(mixRgb(bg, [255, 255, 255], 0.975));
  out.text = rgbToHex(mixRgb(bg, [14, 11, 16], 0.8));
  out.muted = rgbToHex(mixRgb(hexToRgb(out.text) || [40, 36, 44], [255, 255, 255], 0.45));
  return out;
}

/** 浅色下 accent / gold 直接当文字色太浅，压深后给 *-text 用（背景/光晕仍用原色）。 */
export function applyLightPackTextColors(set, colors) {
  const ink = [20, 16, 12];
  const accent = hexToRgb(colors.accent);
  const accent2 = hexToRgb(colors.accent2);
  const gold = hexToRgb(colors.gold);
  if (accent) set('--accent-text', rgbToHex(mixRgb(accent, ink, 0.5)));
  if (accent2) set('--accent-2-text', rgbToHex(mixRgb(accent2, ink, 0.45)));
  if (gold) set('--gold-text', rgbToHex(mixRgb(gold, ink, 0.6)));
}

/**
 * 主题包只给了 7 个基准色，但界面最底层还靠 --bg-deep / --surface-2 / --surface-3 /
 * --text-2 / --line / --line-strong / --panel-soft 这几层。不派生的话，换包只会
 * 换外层底色，卡片、分割线、次级文字仍是上一套皮肤的颜色（2026-11-22 用户反馈）。
 * 这里按基准色推导：深色主题把 surface 往 text 方向提亮，浅色主题同理压暗。
 */
export function applyThemePackBaseColors(set, colors, light) {
  const bg = hexToRgb(colors.bg);
  const surface = hexToRgb(colors.surface);
  const text = hexToRgb(colors.text);
  const muted = hexToRgb(colors.muted);
  const accent = hexToRgb(colors.accent);
  const gold = hexToRgb(colors.gold);

  if (bg) {
    set('--bg-deep', rgbToHex(mixRgb(bg, [0, 0, 0], light ? 0.04 : rgbLuma(bg) < 0.5 ? 0.22 : 0.04)));
    // 页面最底层的黑红/暖金辉光要用包的底色重算（见 styles.css 末尾 data-theme-pack 段）
    set('--bg-rgb', bg.join(', '));
    set('--glass', `rgba(${bg[0]}, ${bg[1]}, ${bg[2]}, ${light ? 0.78 : 0.72})`);
  }
  if (surface) {
    const toward = text || (light ? [0, 0, 0] : [255, 255, 255]);
    set('--surface-2', rgbToHex(mixRgb(surface, toward, light ? 0.035 : 0.055)));
    set('--surface-3', rgbToHex(mixRgb(surface, toward, light ? 0.07 : 0.1)));
    set('--surface-rgb', surface.join(', '));
  }
  if (text) {
    const [r, g, b] = text;
    if (muted) set('--text-2', rgbToHex(mixRgb(text, muted, 0.55)));
    set('--line', `rgba(${r}, ${g}, ${b}, ${light ? 0.1 : 0.09})`);
    set('--line-strong', `rgba(${r}, ${g}, ${b}, ${light ? 0.18 : 0.17})`);
    set('--panel-soft', `rgba(${r}, ${g}, ${b}, 0.05)`);
    // 浅色主题里 hero 仍是深色图卡，--hero-ink 必须留给皮肤（浅字），不能用包的深字色
    if (!light) {
      set('--hero-ink', rgbToHex(text));
      set('--hero-muted', `rgba(${r}, ${g}, ${b}, 0.68)`);
    }
  }
  if (accent) {
    // 强调色上的文字：亮色强调配深字，暗色强调配浅字
    const ink = rgbLuma(accent) > 0.55 ? mixRgb(accent, [0, 0, 0], 0.82) : mixRgb(accent, [255, 255, 255], 0.85);
    set('--accent-ink', rgbToHex(ink));
  }
  if (gold) set('--gold-rgb', gold.join(', '));
}

/* ------------------------------------------------------------------ */
/* 主题包页面挂饰：按角色元素手绘的内联 SVG（2026-11-22）                */
/*                                                                     */
/* 之前的做法是从角色立绘上裁一块当挂饰，用户明确否掉了：裁出来的东西   */
/* 认不出是什么，52px 下只剩一团色块。现在改成按每个角色的标志性元素     */
/* 手绘：人偶/狐面/罗盘/兔子电视……颜色取主题变量，换包自动换色。       */
/* 落在 5 个既有槽位（主挂饰、副挂饰、3 个漂浮小精灵）上，不动布局。     */
export function applyThemePackColors(settings) {
  const root = document.documentElement;
  for (const name of themePackVarsOn) root.style.removeProperty(name);
  themePackVarsOn = [];

  const rawColors = settings && settings.themePackColors;
  if (!rawColors || typeof rawColors !== 'object' || Array.isArray(rawColors)) {
    delete root.dataset.themePack;
    return;
  }
  // styles.css 末尾的 data-theme-pack 段专门重算“黑红底/暖金辉光”这些最底层字面色
  if (Object.keys(rawColors).length) root.dataset.themePack = String(settings.themePack || 'pack');
  else delete root.dataset.themePack;

  const light = String(settings.theme || '') === 'light';
  const colors = light ? lightPackColors(rawColors) : rawColors;

  const set = (name, value) => {
    root.style.setProperty(name, value);
    themePackVarsOn.push(name);
  };

  for (const [key, vars] of Object.entries(THEME_PACK_VARS)) {
    const value = typeof colors[key] === 'string' ? colors[key].trim() : '';
    if (!value) continue;
    for (const name of vars) set(name, value);
    if (key === 'accent') {
      const rgb = parseHexRgb(value);
      // rgba()/rgb() 形式拿不到三元组时不硬算，宁可让半透明强调色走默认值
      if (rgb) set('--accent-rgb', rgb);
    }
  }
  applyThemePackBaseColors(set, colors, light);
  if (light) applyLightPackTextColors(set, colors);
}

/*
 * 主题包素材的缓存戳（2026-11-22，2026-11-23 修）
 *
 * hxl-art:// 的 URL 是固定的（hxl-art://char-cool.png），src 不变时 Chromium
 * 会吃旧图。戳必须同时覆盖两种变更：
 *   1. 换主题包      -> themePack id 变了
 *   2. 同包内换素材  -> themeAssetStamp（pick/clear/createPack 时 Date.now()）变了
 * 之前只用包 id，导致「同一个包里换了图，URL 不变，换两下没反应」。
 * 现在把两者拼起来，任一变化都会换 URL，强制重新解析；主进程仍带 no-store 双保险。
 */
export function artStamp() {
  const id = String((state && state.settings && state.settings.themePack) || 'builtin');
  const asset = Number((state && state.themeAssetStamp) || 0);
  return `${encodeURIComponent(id) || 'builtin'}-${asset}`;
}

export function stampArtUrls() {
  const stamp = artStamp();
  const withStamp = (raw) => {
    const qIndex = raw.indexOf('?');
    const base = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
    // ?builtin=1 这类参数必须保留，只替换/补上 v
    const params = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : '');
    params.set('v', stamp);
    return `${base}?${params.toString()}`;
  };
  document.querySelectorAll('img[src^="hxl-art://"]').forEach((img) => {
    const raw = img.getAttribute('src') || '';
    const next = withStamp(raw);
    if (next !== raw) img.setAttribute('src', next);
  });
  // 启动页 hero-bg 这类是内联 background-image，不在 img 里
  document.querySelectorAll('[style*="hxl-art://"]').forEach((el) => {
    const raw = el.getAttribute('style') || '';
    const next = raw.replace(
      /hxl-art:\/\/([A-Za-z0-9._-]+)(\?[^"')\s]*)?/g,
      (_m, name, query) => withStamp(`hxl-art://${name}${query || ''}`)
    );
    if (next !== raw) el.setAttribute('style', next);
  });
}

export function applySettings() {
  const settings = state.settings || {};
  const mode = settings.theme || 'dark';
  const resolved =
    mode === 'system'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : mode;
  document.documentElement.dataset.theme = resolved === 'light' ? 'light' : 'dark';
  // 纯白主题已下线（2026-11-18），老设置里残留的 white 一律按浅色处理
  delete document.documentElement.dataset.tone;
  document.documentElement.dataset.accent = settings.accent || 'spark';
  // 皮肤只影响底色倾向，明暗仍由 theme 决定（2026-11-18）
  document.documentElement.dataset.skin = settings.skin || 'classic';
  syncSidebarCollapsed();
  // 启动页唤出侧栏：菜单键钉在原位（可关，见 styles.css 的 start-nav-pin）
  document.body.classList.toggle('start-nav-pin', settings.startNavPinMenu === true);
  document.body.classList.toggle('charms-on', settings.charms !== false);
  document.body.classList.toggle('charbg-on', settings.charBg !== false);
  document.body.classList.toggle('no-sidebar-char', settings.sidebarChar === false);
  // 主题包自带的配色：内联变量，盖住 [data-accent=\"xxx\"] 那批规则（2026-11-20）
  applyThemePackColors(settings);
  // 侧栏立绘等常驻节点不在 render 的 innerHTML 里，换包后要单独刷一次素材地址
  stampArtUrls();
  // 界面不透明度（40–100）：只作用在侧栏/主内容/弹窗，背景图不受影响
  {
    const value = Math.max(40, Math.min(100, Number(settings.uiOpacity ?? 100)));
    document.documentElement.style.setProperty('--ui-opacity', String(value / 100));
  }
  applyBackdrop(settings);
  /*
   * 游戏页入口（2026-12-07 P0）。
   *
   * 设计文档 §11.1 第 1 条：codex.enabled === false 时入口不渲染 —— 代码存在但等于不存在。
   * 这里复用「截图管理 / 画质配置」那套 hidden 机制，不另造一套显隐逻辑。
   *
   * 注意读法：settings.codex 可能不存在（老配置）或不是对象（手改坏），
   * 所以取不到一律当关闭，绝不让它抛错把整页 applySettings 搞挂。
   */
  {
    const codexOn = Boolean(settings.codex && settings.codex.enabled === true);
    const navGame = document.querySelector('#nav-game');
    if (navGame) navGame.hidden = !codexOn;
    document.body.classList.toggle('codex-on', codexOn);
  }
  document.title = `花筱灵启动器 · ${PAGE_META[state.route]?.label || '主页'}`;
}

/**
 * 改一项设置：先在本地生效，再等主进程落盘。
 *
 * 原来的写法是 `await api.updateSettings(...)` 然后什么都不做，界面完全靠
 * 主进程回推 state:changed 才刷新；而主进程是先 await store.saveNow() 写盘、
 * 之后才推状态，所以点一下要等磁盘写完才有反应，看起来就是「点了不改」。
 * 更糟的是回推时如果本地 state 还是旧值，applySettings 会照着旧值把刚画上去的
 * 主题/强调色又刷回去。
 *
 * 这里统一成乐观更新：本地先写、立刻重画，落盘失败再把旧值滚回去并提示。
 */
export async function applySettingLocally(patch) {
  const previous = { ...(state.settings || {}) };
  state.settings = { ...previous, ...patch };
  applySettings();
  updateChrome();

  let saved = null;
  try {
    saved = await api.updateSettings(patch);
  } catch (error) {
    state.settings = previous;
    applySettings();
    updateChrome();
    toast(humanError(error), 'error');
    return false;
  }

  if (saved?.settings) {
    // 就地保留 charms / charBg：主进程不认这两个键，直接覆盖会把它俩抹掉
    state.settings = keepRendererSettings(saved.settings, state.settings);
    applySettings();
    updateChrome();
  }
  return true;
}

/*
 * 启动页抽屉打开期间，侧栏必须按展开态呈现（2026-11-26）。
 *
 * 侧栏在别的页面被收成 72px 图标条之后，启动页抽屉如果也按 72px 打开，
 * 用户看到的只是一条图标栏，会觉得「侧栏根本没固定开」。抽屉的语义是
 * 完整导航，所以打开时临时摘掉 sidebar-collapsed，关闭时再按设置恢复。
 * 侧栏在启动页是 position:fixed，摘类不会推动画面，只影响抽屉自身宽度。
 */
export function startNavDrawerOpen() {
  /* 只有「固定」开着时，抽屉宽度才由抽屉自己管；关闭固定时周期行为回退到旧逻辑 */
  return (
    state.startNavOpen === true &&
    document.body.classList.contains('start-mode') &&
    state.settings?.startNavPinMenu === true
  );
}

export function syncSidebarCollapsed() {
  /*
   * 抽屉开着时，宽度归抽屉自己管：
   *   · 左上角菜单键 → 开 / 关整个抽屉；
   *   · 侧栏底部「收起侧栏」→ 只切侧栏宽度（238 ↔ 72），抽屉不关。
   * 所以这时不让设置回写把宽度改回去，由 toggleStartNavDrawerWidth() 自己维护。
   */
  if (!startNavDrawerOpen()) {
    document.body.classList.toggle('sidebar-collapsed', state.settings?.sidebarCollapsed === true);
  }
  syncSidebarToggleLabel();
}

/* 底部那颗键的文案/图标跟着「当前实际宽度」走，抽屉开着时也一样 */
export function syncSidebarToggleLabel() {
  const collapsed = document.body.classList.contains('sidebar-collapsed');
  document.querySelectorAll('.sidebar-toggle').forEach((button) => {
    button.title = collapsed ? '展开侧栏' : '收起侧栏';
    const label = button.querySelector('span');
    if (label) label.textContent = collapsed ? '展开侧栏' : '收起侧栏';
  });
}

export function updateChrome() {
  const settings = state.settings || {};
  syncSidebarCollapsed();
  // 启动页唤出侧栏：菜单键钉在原位（可关，见 styles.css 的 start-nav-pin）
  document.body.classList.toggle('start-nav-pin', settings.startNavPinMenu === true);
  syncSidebarToggleLabel();
  /* 侧栏这块跟着当前通行证账号走，没有登录才回落到设置里的名字和头像 */
  const displayName = sidebarDisplayName(settings);
  if (dom.profileName) dom.profileName.textContent = displayName;
  if (dom.profileAvatar) {
    dom.profileAvatar.innerHTML = sidebarAvatarHtml(settings);
    const image = dom.profileAvatar.querySelector('img');
    if (image) {
      image.addEventListener(
        'error',
        () => {
          /* 头像挂了退回首字，别留一个破图标 */
          dom.profileAvatar.textContent = initial(displayName);
        },
        { once: true }
      );
    }
  }
  /* 先按缓存渲染，再异步纠正成当前通行证的昵称 / 头像 */
  if (typeof refreshSidebarAccount === 'function') refreshSidebarAccount();
  if (dom.badgeLibrary) dom.badgeLibrary.textContent = String(state.games.length);
  const active = activeDownloads().length;
  if (dom.badgeDownloads) {
    dom.badgeDownloads.hidden = active === 0;
    dom.badgeDownloads.textContent = String(active);
  }
  if (dom.tbVersion) dom.tbVersion.textContent = `v${state.app.version || '1.0.0'}`;
  if (dom.tbSection) dom.tbSection.textContent = PAGE_META[state.route]?.label || '主页';
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('active', item.dataset.nav === state.route);
  });
  // 侧栏工具子项也参与高亮：点「抽卡记录」时高亮的是工具父项
  document.querySelectorAll('.nav-sub-item').forEach((item) => {
    item.classList.toggle('active', item.dataset.nav === state.route && item.dataset.feature !== undefined);
  });
  syncNavToolsOpen();
}

/*
 * 启动页唤出侧栏：抽屉不自己动，靠窗口往左「长」出来。
 *
 *   · 外扩（默认，普通窗口）：窗口一次性往左张开 push 宽，画面钉死在窗口右边缘，
 *     在屏幕上一像素都不动；抽屉就在新露出来的那一条里显形。
 *   · 内推（全屏 / 最大化 / 贴着屏幕左边缘没空间）：没有窗口可长，只能把画面
 *     往右推、右侧裁掉，抽屉压在左边。全屏没有窗口可用，只能是这一种。
 *
 * 外扩为什么不再逐帧推窗口：窗口每变一次尺寸，系统都会把上一帧位图按窗口左上角
 * 再贴一次，画面在屏幕上就跟着窗口左沿抖一段 —— 一帧几像素、连起来就是「背景
 * 跟着一起过去」。这是窗口层的账，画面这边怎么钉都追不上。所以窗口一步到位，
 * 动效交给抽屉自己（见 styles.css 的 startNavDrawerIn）。
 */
export const START_NAV_MS = 180;
export let startNavCloseTimer = 0;

/** 动画期间的守卫：这段时间里任何「跟着窗口尺寸重算」的活都可以先跳过。 */
export function startNavAnimating() {
  return document.body.classList.contains('start-nav-anim');
}

/** 动画收尾后补一次全局 resync，把补间期间跳过的尺寸相关布局补上。 */
export function resyncAfterStartNav() {
  requestAnimationFrame(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

/*
 * 展开方向要看窗口左边还剩多少空间，问主进程是一趟 IPC 往返。窗口不动的时候
 * 这个值恒定，所以缓存住：点下去立刻开跑，不用先站着等一次往返 —— 那 10~20ms
 * 的空档就是「点了没反应」的来源。窗口被人挪过或超过 4s 就当过期重问。
 */
export const startNavRoomCache = { room: -1, at: 0 };
export async function readStartNavRoom(force = false) {
  const age = performance.now() - startNavRoomCache.at;
  if (!force && startNavRoomCache.room >= 0 && age < 4000) return startNavRoomCache.room;
  try {
    const info = await api.startNavRoom();
    const room = Math.max(0, Number(info?.room) || 0);
    startNavRoomCache.room = room;
    startNavRoomCache.at = performance.now();
    return room;
  } catch {
    return startNavRoomCache.room >= 0 ? startNavRoomCache.room : 0;
  }
}
export function warmStartNavRoom() {
  readStartNavRoom(true).catch(() => {});
}

// 指针一沾到菜单键就先问起来，等真正点下去时缓存已经是热的
document.addEventListener(
  'pointerenter',
  (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-action="toggle-start-nav"]')) {
      warmStartNavRoom();
    }
  },
  true
);

/** 把窗口左沿一步挪到「基准 - delta」，画面那边靠 CSS 钉住右沿，两边不需要同步。 */
export function applyStartNavWidth(delta) {
  document.documentElement.style.setProperty('--start-nav-push', `${Math.round(delta)}px`);
  Promise.resolve(api.startNavResize(Math.round(delta))).catch(() => {});
}

/*
 * 抽屉开着时，侧栏底部「收起侧栏」只切侧栏自己：238 ↔ 72，抽屉不关（2026-11-26）。
 *
 * 之前这颗键在抽屉里被特判成「关抽屉」，和左上角菜单键的职责混在一起。
 * 现在的分工：
 *   · 左上角菜单键（展开后是返回箭头）→ 开 / 关整个抽屉；
 *   · 底部「收起侧栏 / 展开侧栏」→ 只改侧栏宽度，抽屉保持打开。
 * 宽度变了要同步改窗口外扩量（--start-nav-push / startNavResize），否则会剩下
 * 或缺少一条空白；同时把新状态写回设置，别的页面和下次收起时保持一致。
 */
export function toggleStartNavDrawerWidth() {
  if (state.startNavOpen !== true) return;
  const bar = document.querySelector('.sidebar');
  if (!bar) return;
  const nextCollapsed = !document.body.classList.contains('sidebar-collapsed');
  /* 停一帧宽度过渡：先让宽度落地，再按新宽度重设窗口，避免中间出现半宽空条 */
  bar.style.transition = 'none';
  document.body.classList.toggle('sidebar-collapsed', nextCollapsed);
  void bar.offsetWidth;
  const width = Math.round(bar.getBoundingClientRect().width) || (nextCollapsed ? 72 : 220);
  requestAnimationFrame(() => {
    bar.style.transition = '';
  });
  if (state.startNavExpanded) {
    applyStartNavWidth(width);
  } else {
    document.documentElement.style.setProperty('--start-nav-push', `${width}px`);
  }
  state.settings.sidebarCollapsed = nextCollapsed;
  Promise.resolve(api.updateSettings({ sidebarCollapsed: nextCollapsed })).catch(() => {});
  syncSidebarToggleLabel();
  requestAnimationFrame(() => positionStartNavPinBtn());
  setTimeout(positionStartNavPinBtn, 240);
}

/**
 * 浮层「收回」键对齐原菜单键。
 *
 * 抽屉展开时，画面整体让开 push，原来那颗键跟着画面移出去，还会掉到
 * start-screen 的裁剪区外（看得见、点不到）。所以展开时由 body 下这颗浮层键
 * 接手，它必须和原键在屏幕上的落点完全一致 —— 量出来写进内联样式，别写死。
 */
export function positionStartNavPinBtn() {
  const btn = document.querySelector('.start-nav-pin-btn');
  const anchor = document.querySelector('.start-top .chrome-menu');
  if (!btn || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  /*
   * 注意：这里必须按「当前」位置量，而不是写死收起态的坐标。
   *
   * 抽屉展开后画面会让开一个侧栏宽（外扩时窗口左沿左移，内推时 translateX），
   * 原菜单键在窗口坐标系里也跟着右移同样的距离。之前固定写 28px，结果这颗
   * 浮层键正好落在侧栏上 —— 用户反馈「收起的小箭头做到侧栏里了」。
   * 现在改为跟随原键，始终留在启动页画面左上角，不进入侧栏。
   */
  btn.style.left = `${Math.round(rect.left)}px`;
  btn.style.top = `${Math.round(rect.top)}px`;
  btn.style.width = `${Math.round(rect.width)}px`;
  btn.style.height = `${Math.round(rect.height)}px`;
}

export function syncStartNavPinBtn(pushValue) {
  /* 收起态先对齐一次：这是展开动画的起点，也是展开前的兜底 */
  positionStartNavPinBtn();

  /*
   * 启动页那块抬头（logo 图 + 「花筱灵 / HANABI STAGE」）飞到抽屉顶部那颗 logo 上。
   *
   * 对齐用**两颗 logo 图**（.start-brand-mark / .brand-mark）来算，不用整块品牌区：
   * 整块右侧带着一串文字，按整块对齐会让图形落在偏左的位置。
   *
   * 这里量到的都还是「收起态」的值（调用点保证 start-nav-open / start-nav-pin
   * 都还没挂上）；抽屉 logo 展开后会自己下移 46px 给「收回」键让位，这里补上。
   *
   * 位移里要减掉 push：这里量到的 from 是**展开前**的位置，而终态时整个
   * .start-screen 已经让开了一个侧栏宽（内推 translateX / 外扩视口原点左移），
   * 元素会被父级带着再走一次 —— 不减就正好多飞一个侧栏宽。
   */
  const brand = document.querySelector('.start-brand');
  const srcMark = brand && brand.querySelector('.start-brand-mark');
  const sideMark = document.querySelector('.sidebar .brand .brand-mark');
  if (!brand || !srcMark || !sideMark) return;

  /** 抽屉顶部不再给「收回」键让位（键已跟随启动页画面，不会压在侧栏 logo 上） */
  const SIDE_BRAND_DROP = 0;

  const from = brand.getBoundingClientRect();
  const src = srcMark.getBoundingClientRect();
  const dst = sideMark.getBoundingClientRect();
  if (!from.width || !from.height || !src.width || !src.height || !dst.width || !dst.height) return;

  // 缩放：让启动页那颗 logo 图正好缩成抽屉 logo 图的大小
  const scale = Math.max(0.15, Math.min(1, dst.width / src.width));

  /*
   * 位移：让「启动页 logo 图的中心」落到「抽屉 logo 图的中心」。
   *
   * 缩放基准是整块品牌的 transform-origin(left center) —— 缩放时整块按左沿
   * 为轴收缩，块内每个点的位置都会按 scale 往左收。所以不能只看块的中心，
   * 要把 logo 图在块内的偏移一起带上：
   *     块内偏移  ox = src.left - from.left
   *     缩放后    ox' = ox * scale
   *     块平移后  src 中心 = from.left + tx + ox' + src.width*scale/2
   * 解出 tx。纵向同理（origin 在纵向中点，缩放不改变纵向位置，用块中心即可）。
   */
  const wantCx = dst.left + dst.width / 2;
  const wantCy = dst.top + SIDE_BRAND_DROP + dst.height / 2;

  const ox = src.left - from.left;
  const srcCxAfter = from.left + ox * scale + (src.width * scale) / 2;
  const tx = wantCx - srcCxAfter - (Number(pushValue) || 0);

  // 纵向：origin 在 left center，缩放后块中心不动
  const blockCy = from.top + from.height / 2;
  const ty = wantCy - blockCy;

  document.documentElement.style.setProperty('--pin-fly-x', `${Math.round(tx)}px`);
  document.documentElement.style.setProperty('--pin-fly-y', `${Math.round(ty)}px`);
  document.documentElement.style.setProperty('--pin-fly-scale', scale.toFixed(3));
}

/*
 * 窗口尺寸 / 界面缩放变化后重新对齐浮层键。
 * 函数在模块求值时注册，用 window 上的标记保证不会重复挂监听。
 */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__hxlStartNavPinResizeBound) {
  window.__hxlStartNavPinResizeBound = true;
  window.addEventListener('resize', () => {
    if (document.body.classList.contains('start-nav-open')) positionStartNavPinBtn();
  });
}

export async function setStartNavOpen(open, options = {}) {
  /*
   * 状态和画面必须一致才提前返回。
   * 出现过「state 已经 false、画面还开着」的错位：这时点箭头会走 open 分支，
   * 看着就是「点了没反应 / 卡住」。所以只要画面与目标状态不一致就继续往下修。
   */
  if (state.startNavOpen === open) {
    const visualOpen = document.body.classList.contains('start-nav-open');
    if (visualOpen === open) return;
  }
  state.startNavOpen = open;
  /*
   * 「用户希望抽屉是开着的」这个意图要跨页面记住：
   * 离开启动页时窗口必须收回（别的页不需要那条外扩），但那只是视觉收起，
   * 不代表用户把抽屉关了。下次回到启动页要按这个意图重新展开。
   * 只有用户主动关（返回箭头 / Esc / 点画面收）才清掉 —— 导航收起带 keepWanted。
   */
  /*
   * 跨页保持展开只在「固定」开着时生效；关掉固定就走旧逻辑（离开就收、回来不重开）。
   */
  if (open && state.settings?.startNavPinMenu === true) state.startNavPinned = true;
  else if (!open && options.keepWanted !== true) state.startNavPinned = false;
  const bar = document.querySelector('.sidebar');
  /*
   * 抽屉宽度就按侧栏自己的状态来（2026-11-26 最终口径）：
   * 用户在侧栏底部点过「收起侧栏」，抽屉就只展开那条 72px 图标栏；
   * 侧栏是展开态时才开 238。**不要**在这里强行展开 ——
   * 用户明确说过「明明点了收起来的，启动页怎么默认全展开」。
   */
  const measured = bar ? Math.round(bar.getBoundingClientRect().width) : 0;
  // 展开态 220、收起态 72（图标条）：量出来当补间终点，画面补偿量、窗口外扩量共用它
  const push = measured > 0 ? measured : 220;
  const instant = options.instant === true;

  if (open) {
    // 正在退场（120ms）时又被点开：把那条收尾砍掉，抽屉原样留在原位
    if (startNavCloseTimer) {
      clearTimeout(startNavCloseTimer);
      startNavCloseTimer = 0;
    }
    document.body.classList.remove('start-nav-closing');
    // 命中缓存就直接开跑，同时后台把缓存刷成最新；没命中才等这一趟
    let room = startNavRoomCache.room;
    if (room < 0 || performance.now() - startNavRoomCache.at >= 4000) {
      room = await readStartNavRoom(true);
    } else {
      warmStartNavRoom();
    }
    // 等这一下的时间里用户可能又点回去了：那就什么都别做（顺手恢复收起态）
    if (state.startNavOpen !== true) {
      syncSidebarCollapsed();
      return;
    }
    const outward = room >= push;
    const wasOutward = document.body.classList.contains('start-nav-outward');
    state.startNavExpanded = outward;
    /*
     * 外扩的画面基准宽必须在窗口还没动、也还没挂 start-nav-open 的时候量：
     * 一旦挂上类，.start-screen 就 fixed 到右边缘了，这时量到的是「已经被撑开的
     * 视口」。中途被打断重开时也不能重量 —— 那会儿窗口本来就不是基准宽。
     */
    if (outward && !wasOutward) {
      /*
       * 基准宽取画面自己的宽度，不用 clientWidth：窗口带竖向滚动条时 clientWidth
       * 会少掉那条的宽度，画面会平白窄十几像素（看着就是「画面缩了一下」）。
       */
      const screenEl = document.querySelector('.start-screen');
      const baseW = Math.round(
        screenEl ? screenEl.getBoundingClientRect().width : document.documentElement.clientWidth
      );
      document.documentElement.style.setProperty('--start-nav-base-w', `${baseW}px`);
    }
    /*
     * 浮层「收回」键的落点：量一下收起态那颗原键现在在屏幕上的位置。
     * 写死 left/top 会在界面缩放、窗口变窄（padding 用 clamp 会缩）时错开几像素，
     * 而它要在展开瞬间和原键严丝合缝地重合，所以按实测值给。
     *
     * 必须在挂 start-nav-open 之前量 —— 挂上之后原键就淡出并随画面让开了，
     * 那时量到的是它被推开后的位置。
     */
    syncStartNavPinBtn(push);
    /*
     * 2026-11-26：立刻把浮层键挪到「展开后」的位置。
     *
     * 展开后原菜单键会随画面右移 push（外扩是窗口左移、内推是 translateX），
     * 而窗口 resize / resize 监听是异步的 —— 只等它来校正的话，展开后的前
     * 100~200ms 里这颗键还停在展开前的坐标（实测 120ms 时在 x=28，展开后应在
     * x=100），用户这时候点箭头就会点空，表现为「返回启动页后箭头失效」。
     * 这里按已知的 push 直接补上，等 resize 事件再精修。
     */
    {
      const pinBtn = document.querySelector('.start-nav-pin-btn');
      const oldLeft = pinBtn ? Number.parseFloat(pinBtn.style.left) : NaN;
      if (pinBtn && Number.isFinite(oldLeft)) {
        pinBtn.style.left = `${Math.round(oldLeft + push)}px`;
      }
    }
    document.body.classList.toggle('start-nav-outward', outward);
    document.body.classList.add('start-nav-open');
    syncSidebarToggleLabel();
    /*
     * 不再用 rAF 立刻重量：窗口还没变宽时量到的还是展开前坐标，会把上面的
     * push 修正覆盖回去。最终位置由 window resize 监听 + 下面这个兜底定时器校正。
     */
    setTimeout(positionStartNavPinBtn, START_NAV_MS + 40);
    if (!outward) {
      /*
       * 内推：全屏 / 最大化 / 窗口贴着屏幕左边缘，没有地方让窗口长，只能把画面
       * 整体往右推、右边被裁掉，侧栏压在左边。
       * 这里以前直接 return，--start-nav-push 一直是 0 —— 侧栏虽然置为可见，
       * 却被纹丝不动的画面整个盖住，全屏下点完只看到「什么都没发生」。
       */
      document.documentElement.style.setProperty('--start-nav-push', `${push}px`);
      setTimeout(resyncAfterStartNav, START_NAV_MS + 40);
      return;
    }
    /*
     * 外扩：窗口一步张开到位，画面在屏幕上不动。
     *
     * 以前这里是一帧一帧把窗口左沿往左挪、宽度跟着长，看着像把抽屉「推」出去；
     * 但窗口每变一次尺寸，系统都会把上一帧位图按窗口左上角再贴一次，画面就跟着
     * 窗口左沿抖一段（一帧几像素，连起来就是「背景跟着一起过去」）。这是窗口层
     * 面的事，画面怎么用 CSS 钉右沿都追不上。现在窗口只动一次，多出来的那条左侧
     * 由抽屉自己滑出来接住（styles.css 的 startNavDrawerIn）。
     */
    /*
     * 先把抽屉摆好，再让窗口长出去。
     * 顺序反过来的话会有一两帧「窗口已经宽了、左边那条还是空的」—— 那正是用户
     * 说的「闪一下」。读一次 offsetWidth 把刚加的类强制落地（同步重排），
     * 保证主进程 setBounds 生效时，抽屉已经画在新位置上。
     */
    void document.body.offsetWidth;
    applyStartNavWidth(push);
    // 窗口尺寸变了：小播放器那类按矩形定位的东西要重新量一次
    setTimeout(resyncAfterStartNav, 80);
    return;
  }

  const finish = () => {
    // 中途又被点开了：窗口和画面补偿都留着，别在这一刻收
    if (state.startNavOpen) return;
    state.startNavExpanded = false;
    // 先归零再摘类：摘类的一瞬间 translateX(var(--push)) 会立刻生效，顺序反了就跳一下
    document.documentElement.style.setProperty('--start-nav-push', '0px');
    document.documentElement.style.removeProperty('--start-nav-base-w');
    document.body.classList.remove(
      'start-nav-outward',
      'start-nav-open',
      'start-nav-anim',
      'start-nav-closing'
    );
    // 抽屉关了：把用户原本的「侧栏收起」状态还回去
    syncSidebarCollapsed();
    Promise.resolve(api.startNavCollapse()).catch(() => {});
  };

  if (!state.startNavExpanded) {
    // 内推模式：窗口没动过，把展开量归零，画面自己滑回去（transform 是常驻的）
    document.documentElement.style.setProperty('--start-nav-push', '0px');
    document.documentElement.style.removeProperty('--start-nav-base-w');
    document.body.classList.remove('start-nav-open', 'start-nav-outward');
    state.startNavExpanded = false;
    /*
     * 兜底还原窗口：正常内推时 startNavBase 是空的，这句是无害 no-op；
     * 但如果画面状态和 expanded 标记错位（窗口其实被撑大过），这句能把多出来的
     * 宽度收回去，避免「关了抽屉窗口还宽一条、下次启动也宽」。
     */
    Promise.resolve(api.startNavCollapse()).catch(() => {});
    syncSidebarCollapsed();
    setTimeout(resyncAfterStartNav, START_NAV_MS + 40);
    return;
  }
  if (instant) {
    finish();
    resyncAfterStartNav();
    return;
  }
  // 直接一步收回：抽屉不做退场动画，窗口缩回的同时那块区域一起消失，
  // 画面钉在右沿一帧都不动。以前是「先退 120ms 再收窗口」，那段时间窗口还宽着、
  // 左边空出一条，看上去就是闪了一下。
  finish();
  resyncAfterStartNav();
}

export function navigate(route, options = {}) {
  if (route === 'library') route = 'home';
  /*
   * 游戏页开关闸门（2026-12-07 P0）。
   *
   * 设计文档 §11.1 第 1 条：codex.enabled === false 时「入口不渲染、IPC 不注册」。
   * 只把侧栏项藏起来是不够的 —— 书签、lastPage 记住的上次页面、
   * 以及任何 data-nav="game" 的程序化跳转都还能把它打开。
   * 所以在路由归一这里再挡一道，统一打回启动页。
   *
   * 为什么打回 start 而不是 home：游戏页在用户心智里是「跟具体游戏相关的一页」，
   * 打回启动页（那里才是选游戏、点开始的地方）比打回主页顺。
   */
  if (route === 'game' && !(state.settings && state.settings.codex && state.settings.codex.enabled === true)) {
    route = 'start';
  }
  if (!PAGE_META[route]) route = 'home';
  /*
   * 启动页唤出的侧栏开着时跳走：顺手收回。
   *
   * 只收「离开启动页」这一种情况。以前这里没判断目标路由，条件是
   *   if (state.startNavOpen) setStartNavOpen(false, { instant: route !== 'start' })
   * 于是从别的页点回启动页时（route === 'start'）也会执行一句
   * setStartNavOpen(false)，带着 0.36s 动画把侧栏收回去 ——
   * 用户看到的就是「从别的页回来，侧栏自己收了」。
   *
   * 回到启动页应该保留用户上次的展开状态，不该替他收。
   */
  const wantReopenDrawer =
    state.settings?.startNavPinMenu === true && state.startNavPinned === true;
  if (state.startNavOpen && route !== 'start') {
    // 离开启动页时必须「立刻」收：画面马上要换成别的页，等 0.36s 动画的话，
    // 外层窗口还多着一条侧栏的宽度，新页面会先按窄画面画一帧再跳回来。
    // keepWanted：这只是离开页面，不是用户要关抽屉。
    setStartNavOpen(false, { instant: true, keepWanted: true }).catch(() => {});
  }
  const changed = route !== state.route;
  /*
   * 「返回工具页」条的来路标记：工具页的功能入口 navigate 时会带 fromTools，
   * 目标二级页据此显示返回条；任何其它路由切换都视为已离开工具页链路，
   * 自动清除，保证从侧栏直接进这些页面时不多出按钮、也不弄坏现有返回行为。
   */
  if (options.fromTools) state.fromTools = true;
  else if (changed) state.fromTools = false;
  state.route = route;
  if (!document.body.classList.contains('sophon-minimized')) closeModal();
  render({ preserveScroll: false });
  /*
   * 回到启动页：按 pinned 意图同步重开抽屉。
   * 不再用 60ms 定时器 —— 用户如果在定时器到点前点了箭头关闭，定时器还会把它
   * 弹回来，看起来就是「箭头不生效 / 卡住」。这里在 render 之后立刻恢复。
   */
  if (route === 'start' && wantReopenDrawer && state.startNavOpen !== true) {
    setStartNavOpen(true, { instant: true }).catch(() => {});
  }
  if (route !== 'gacha') stopGachaRefresh();
  if (route !== 'start') stopStartRunningTimer();
  // 离开插件页就把所有 Worker 停掉：它们没必要在后台占着 CPU 和内存
  if (changed && state.route === 'plugins') stopAllPlugins();
  if (route === 'gacha' && !state.gacha && !state.gachaLoading) {
    loadGacha();
  }
  if (route === 'announcements') {
    // 旧数据可能停在已合并的公告页：直接转到动态
    navigate('news', { silent: true });
    return;
  }
  if (route === 'news') {
    startNoticeBoardTimer();
    loadNoticeBoard();
  } else {
    stopNoticeBoardTimer();
  }
  if (route === 'tools' && !state.features) {
    // 先异步取数据，拿到后再重绘；失败也要重绘，否则会卡在「正在读取」
    loadFeatures().then(() => {
      // 2.4.0 修复：这里不能传 preserveScroll —— navigate 进工具页时是异步重绘，
      // 传 true 会把用户进入工具页之前的滚动位置原样还原回去，表现为「点进工具页滚动条跑到奇怪的地方」。
      if (state.route === 'tools') render();
    });
  }
  if (route === 'tools') {
    // 顺带刷一次米游社登录态，拿到角色后重绘
    refreshHoyolabStatus('miyoushe').then(() => {
      // 同上：异步数据回来后的重绘不还原滚动位
      if (state.route === 'tools') render();
    });
    // 鹰角 / 完美世界 / 库街区的登录态一并拉一次
    const passportIds = [
      ...new Set(
        (state.games || [])
          .map((game) => game?.login?.provider)
          .filter((id) => id && id !== 'miyoushe' && id !== 'hoyolab')
      ),
    ];
    Promise.all(passportIds.map((id) => refreshPassportStatus(id))).then(() => {
      // 同上：异步数据回来后的重绘不还原滚动位
      if (state.route === 'tools') render();
    });
  }
  if (route === 'record') {
    /*
     * 战绩页只认 13 个战绩功能。抽卡记录、截图管理、画质配置这些
     * 从别处误传进来时回落到每日便笺，不能把它们当战绩页的内容渲染。
     */
    const requested = String(options.feature || state.record.feature || 'daily-note');
    const feature = RECORD_FEATURE_SET.has(requested) ? requested : 'daily-note';
    const changed = feature !== state.record.feature;
    state.record.feature = feature;
    if (options.game) {
      state.record.game = String(options.game);
    } else if (changed) {
      /*
       * 从工具页点「打开 X」进来时只知道功能，不知道该看哪个游戏。
       * 优先选「已经登录且支持这个功能」的那款，用户点完就能直接看到数据。
       */
      state.record.game = pickRecordGame(feature);
    }
    if (options.schedule) state.record.schedule = Number(options.schedule) === 2 ? 2 : 1;
    /*
     * 战绩页依赖两份数据：能力矩阵（这个游戏支持哪些功能）和登录态（有哪些角色）。
     * 两份都要先就位再请求，否则会拿空 uid 去调接口、或者标签行少几个游戏。
     */
    (async () => {
      if (!state.features) await loadFeatures();
      /*
       * 能力矩阵回来后才发现「这个游戏不支持当前功能」很常见：
       * 深境螺旋只有原神有，切到星铁时不该停在空页，落到它自己的第一个战绩功能。
       */
      const supported = recordFeaturesOf(state.record.game);
      if (supported.length && !supported.includes(state.record.feature)) {
        state.record.feature = supported[0];
      }
      await refreshHoyolabStatus('miyoushe');
      if (state.route !== 'record') return;
      render({ preserveScroll: true });
      await loadRecord();
      if (state.route === 'record') render({ preserveScroll: true });
    })();
  }
  if (route === 'screenshots' && !state.shots && !state.shotsLoading) {
    loadScreenshots(false);
  }
  if (route === 'graphics' && !state.graphics && !state.graphicsLoading) {
    loadGraphics(state.graphicsGame);
  }
  if (route === 'plugins' && !state.plugins.list) {
    loadPlugins();
  }
  if (route === 'start') {
    const startGame =
      state.games.find((game) => game.id === state.startGameId) ||
      [...state.games].sort(
        (a, b) => new Date(b.lastPlayed || b.createdAt || 0) - new Date(a.lastPlayed || a.createdAt || 0)
      )[0];
    if (startGame) loadGameNotices(startGame.id);
  }
  if (route === 'song') {
    refreshMusicLogin();
    refreshNeteaseLogin();
    const song = state.songs[state.songIndex];
    if (song) {
      Promise.resolve()
        .then(() => hydrateSong(song))
        .then(() => ensureSongQuality(song))
        .then(() => {
          if (state.route === 'song') render({ preserveScroll: true });
        });
    }
  }
  if (changed) {
    dom.view.classList.remove('entering');
    void dom.view.offsetWidth;
    dom.view.classList.add('entering');
    window.setTimeout(() => dom.view.classList.remove('entering'), 600);
    if (!options.silent) {
      api.updateSettings({ lastPage: route }).catch(() => {});
    }
  }
}

export function captureFocus() {
  const active = document.activeElement;
  if (!active || !['INPUT', 'TEXTAREA'].includes(active.tagName) || !active.id) return null;
  return {
    id: active.id,
    start: active.selectionStart,
    end: active.selectionEnd,
  };
}

export function restoreFocus(snapshot) {
  if (!snapshot) return;
  const element = document.getElementById(snapshot.id);
  if (!element) return;
  element.focus();
  if (snapshot.start != null && typeof element.setSelectionRange === 'function') {
    element.setSelectionRange(snapshot.start, snapshot.end);
  }
}

/*
 * 启动页的动态背景是 <video>，每次整页重绘（切服务器、游戏状态刷新）都会
 * 把元素重新创建一遍，画面直接跳回第 0 秒 —— 看起来就像「又打开了一次启动页」。
 * 重绘前把播放位置和暂停状态记下来，重绘后原样还回去；
 * 换了游戏（src 变了）就不还原，免得新视频从中间开始播。
 */
/*
 * 重绘时 <video> 是全新节点，currentTime 从 0 开始、元数据也还没到，
 * 所以「读旧节点 + 写新节点」这条路在连续两次重绘时会读到 0 ——
 * 表现就是点服务器展开面板、切服务器时动态背景一直跳回开头。
 * 这里额外用一个模块级记忆记录最近一次真实播放进度，作为兜底。
 */
export let startVideoMemo = { src: '', time: 0, paused: false };

/*
 * 换游戏时旧画面会作为过渡层压在顶上，于是 DOM 里同时存在两个 .start-art。
 * 所有「当前画面」的查找都必须跳过过渡层，否则 querySelector 会命中旧的
 * 那一层 —— video-ready 加错节点，新视频一直是 opacity:0，用户看到的就是
 * 「换游戏之后只剩静态图」。下面这个选择器是唯一入口，别再手写 .start-art。
 */
export const START_ART_LIVE = '.start-art:not(.start-art-prev)';
export const START_VIDEO_LIVE = `${START_ART_LIVE} video[data-start-video]`;

export function liveStartArt(root = dom.view) {
  return root.querySelector(START_ART_LIVE);
}

export function liveStartVideo(root = dom.view) {
  return root.querySelector(START_VIDEO_LIVE);
}

export function memoStartVideo() {
  const video = liveStartVideo();
  if (!video) return null;
  const src = video.getAttribute('src') || '';
  const live = {
    src,
    time: Number(video.currentTime) || 0,
    paused: video.paused,
  };
  // 旧节点已经有真实进度：直接用它
  if (live.time > 0.05 || video.readyState >= 1) return live;
  // 旧节点是刚建出来的（进度 0 且未就绪）：退回记忆值
  if (startVideoMemo.src === src) {
    return { src, time: startVideoMemo.time, paused: live.paused };
  }
  return live;
}

export function restoreStartVideo(memo) {
  if (!memo) return;
  const video = liveStartVideo();
  if (!video) return;
  if ((video.getAttribute('src') || '') !== memo.src) return;
  const seek = () => {
    if (memo.time > 0.05 && Number.isFinite(video.duration) && memo.time < video.duration) {
      try {
        video.currentTime = memo.time;
      } catch {
        /* 元数据还没就绪，下一次重绘再还原 */
      }
    }
    if (memo.paused) video.pause();
    else video.play().catch(() => {});
  };
  if (video.readyState >= 1) seek();
  else video.addEventListener('loadedmetadata', seek, { once: true });
}

/*
 * 窗口最小化 / 页面不可见：停循环视频 + 停装饰动画，别白烧 GPU。
 *
 * webPreferences.backgroundThrottling 是 false（缩在后台也要继续放歌），
 * 副作用是窗口缩到任务栏后，CSS 合成动画和 <video> 解码照跑 —— 启动页那个
 * 循环背景视频加上几十个 infinite 动画，不可见时纯浪费。
 * 只停视频、不动音频：最小化后继续听歌是想要的行为。
 * 恢复时只放「本来在放」的视频；用户手动暂停过的（memo.paused）不擅自恢复。
 */
export let idlePausedVideo = null;

export function setIdleMode(idle) {
  document.body.classList.toggle('is-idle', !!idle);
  const video = liveStartVideo();
  if (idle) {
    if (video && !video.paused && !video.ended) {
      idlePausedVideo = video;
      video.pause();
    }
    return;
  }
  const paused = idlePausedVideo;
  idlePausedVideo = null;
  if (!paused || !paused.isConnected) return;
  const memo = startVideoMemo;
  const userPaused =
    memo && memo.src && memo.src === (paused.getAttribute('src') || '') && memo.paused;
  if (!userPaused) paused.play().catch(() => {});
}

/*
 * 切游戏 / 切服务器时整块 DOM 会重建，<video> 也跟着换新，
 * 新 video 在解出第一帧之前是空白，于是先露出下面的静态版本图 ——
 * 用户看到的就是「先闪一下静态图再放视频」（终末地、异环最明显）。
 * 做法：video 默认透明，真正有画面后再淡入；如果换的是同一个源，
 * 直接把就绪状态接上，连这一下淡入都省掉。
 */

/*
 * 重绘会把 .start-art 整块换掉，新 <video> 从零开始加载，
 * 于是先露一下静态版本图，再跳成视频（终末地、异环最明显）。
 * 这里做画面交接：
 *   · 指纹相同（切服务器、开合面板）→ 直接复用旧节点，视频不动
 *   · 指纹不同（换游戏）→ 旧画面盖在上面，新视频就绪后再淡出
 */
export function handoffStartArt(prevArt) {
  const screen = dom.view.querySelector('.start-screen');
  if (!screen || !prevArt) return;
  const nextArt = liveStartArt(screen);
  if (!nextArt || nextArt === prevArt) return;

  const prevKey = prevArt.dataset.artKey || '';
  const nextKey = nextArt.dataset.artKey || '';

  if (prevKey && prevKey === nextKey) {
    // 同一画面：旧节点（含正在播放的视频）直接顶替新节点
    nextArt.replaceWith(prevArt);
    return;
  }

  // 换画面：旧画面当过渡层压在顶部
  prevArt.classList.add('start-art-prev');
  screen.insertBefore(prevArt, screen.firstChild);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    prevArt.classList.add('start-art-prev-out');
    setTimeout(() => prevArt.remove(), 340);
  };

  const video = nextArt.querySelector('video[data-start-video]');
  if (!video) {
    setTimeout(close, 260);
    return;
  }
  if (video.readyState >= 2) {
    setTimeout(close, 200);
    return;
  }
  video.addEventListener('loadeddata', () => setTimeout(close, 200), { once: true });
  setTimeout(close, 2600);
}

export let startArtReadySrc = '';

export function bindStartArtVideo() {
  const wrap = liveStartArt();
  if (!wrap) return;
  const video = wrap.querySelector('video[data-start-video]');
  if (!video) return;
  const src = video.getAttribute('src') || '';
  const markReady = () => {
    startArtReadySrc = src;
    wrap.classList.add('video-ready');
  };
  // 同一个视频源：上一次播放过，直接接上，不再闪图
  if (startArtReadySrc && startArtReadySrc === src) wrap.classList.add('video-ready');
  if (video.readyState >= 2) markReady();
  else video.addEventListener('loadeddata', markReady, { once: true });
  video.addEventListener('playing', markReady, { once: true });
  // 把真实播放进度记到模块里，下一次重绘即使新节点还没就绪也能接上
  video.addEventListener('timeupdate', () => {
    if (video.currentTime > 0.05) {
      startVideoMemo = { src, time: video.currentTime, paused: video.paused };
    }
  });
  video.addEventListener('pause', () => {
    startVideoMemo = {
      src,
      time: Number(video.currentTime) || startVideoMemo.time,
      paused: true,
    };
  });
  video.addEventListener('play', () => {
    startVideoMemo = { src, time: Number(video.currentTime) || 0, paused: false };
  });
  video.addEventListener('error', () => {
    if (startArtReadySrc === src) startArtReadySrc = '';
    wrap.classList.remove('video-ready');
    video.remove();
  });
}

/**
 * 给顶栏小按钮挂上角色纹样（图案随当前主题包变化）。
 * 用真元素而不是伪元素 —— 这些按钮的 ::before 是光轨、::after 是底光，都占着。
 * 关闭键用冷白红，别和粉金混在一起。
 */
export function decorateCharacterMotifs() {
  const selector = [
    '.window-controls .window-control',
    '.start-screen .start-top .chrome-btn',
    '.start-screen .start-top .start-video-toggle',
    '.page-head-actions .btn-ghost',
  ].join(', ');
  document.querySelectorAll(selector).forEach((btn) => {
    if (btn.querySelector(':scope > .hx-orn')) return;
    const orn = document.createElement('span');
    orn.className = 'hx-orn';
    orn.setAttribute('aria-hidden', 'true');
    if (btn.classList.contains('window-control-close') || btn.classList.contains('chrome-close')) {
      orn.classList.add('hx-orn-danger');
    }
    btn.appendChild(orn);
  });
}

/*
 * 「点歌台点什么都跳回顶部」的根因：
 * .view 上写了 scroll-behavior: smooth，render() 里 `dom.view.scrollTop = scroll`
 * 因此变成一次平滑滚动动画而不是瞬间归位。下一次重绘读 scrollTop 时，动画
 * 还没滚到位，读到的是中途的较小值，再设回去又矮一截——连续几次操作就逐级
 * 衰减到 0，看起来就是"无论点啥都回到顶部"。
 *
 * 两条对策：
 *   1. 恢复滚动时临时关掉 smooth，让它瞬间归位（下一帧还原 CSS 的设定）；
 *      内容还没撑开时浏览器会把 scrollTop 钳到 0，所以下一帧再补一次。
 *   2. 记住上一次"命令式"设进去的位置，下回重绘优先用它，而不是读实时值。
 *      用户真的滚了（滚轮 / 按键 / 触摸 / 按滚动条）就以实时值为准。
 */
export let appliedViewScroll = null;
/*
 * 点歌台外层滚动容器（.song-app-scroll）的位置记忆。
 *
 * 以前只在 preserveScroll 为真时保存/还原它，可点歌台里有太多重绘不带这个参数
 * （主进程回推状态、入队、播放进度、封面加载…），每来一次列表就归零，
 * 表现就是「点什么都会跳回顶部」。这里改成模块级记忆：只要还在同一个 tab，
 * 不论哪次重绘都还原原位；换 tab / 离开页面才从头开始。
 */
export let songScrollMemo = { tab: '', top: 0, left: 0 };
/*
 * 用户真的滚了（滚轮 / 按键 / 触摸 / 按住滚动条）就丢掉「命令式位置记忆」，
 * 下回重绘以实时值为准 —— 否则 setViewScroll 写进去的位置会一直生效，用户自己
 * 滚到别处后只要一重绘就被拽回去。
 *
 * 注意顺序：dom 是 app.js 里的 const。经典脚本下本文件排在 app.js 之前加载，
 * 以前这段写在顶层，加载到这一行就 ReferenceError（chrome.js 从这里整个中断，
 * 监听器一次都没挂上，等于这段记忆只写不清）。
 *
 * 判断条件用 readyState !== 'complete' 而不是 === 'loading'：
 *   · 经典脚本在解析期执行，此时是 'loading' → 挂 DOMContentLoaded，符合预期
 *   · ES Module 是 defer 的，执行时 readyState 已经是 'interactive'，
 *     用 === 'loading' 会漏判、直接调 bindViewScrollMemory() 去读 dom，
 *     报 "ReferenceError: Cannot access 'dom' before initialization"
 *     （2026-12-03 实测：模块化改造后首次启动就是这个错，界面白屏）
 * 两种情况下 DOMContentLoaded 都晚于本文件执行，且它触发时 app.js 一定已经跑完
 * （defer 脚本全部在 DOMContentLoaded 之前执行完毕）。
 */
export function bindViewScrollMemory() {
  const view = dom.view;
  if (!view) return;
  for (const type of ['wheel', 'keydown', 'touchstart', 'mousedown']) {
    view.addEventListener(type, () => {
      appliedViewScroll = null;
    }, { passive: true });
  }
}
if (document.readyState !== 'complete') {
  document.addEventListener('DOMContentLoaded', bindViewScrollMemory, { once: true });
} else {
  bindViewScrollMemory();
}

export function setViewScroll(top) {
  const el = dom.view;
  const prevBehavior = el.style.scrollBehavior;
  el.style.scrollBehavior = 'auto';
  el.scrollTop = top;
  requestAnimationFrame(() => {
    el.scrollTop = top;
    el.style.scrollBehavior = prevBehavior;
  });
  appliedViewScroll = top;
}

/*
 * 侧栏左下角那个头像，跟着「当前选中的通行证账号」走。
 *
 * 以前它只认设置里手填的 profileName / avatar（默认「大小姐」）。用户明明登了
 * 米游社，那个位置还写着「大小姐」，看着像没登录。这里把当前激活账号的社区
 * 昵称和头像拉下来盖掉；没登录、或者拉不到（国际服在国内 IP 被 region_block
 * 挡掉）就退回设置里的值，不会变成空白。
 *
 * 缓存一份到 localStorage：下次开启动器先按上次的头像渲染，网络回来再纠正，
 * 避免冷启动时先闪一下「大小姐」。
 */
export const sidebarAccount = { provider: "", accountId: "", nickname: "", avatarUrl: "", loading: false };

/*
 * 在途刷新的 Promise。
 *
 * 以前并发控制只有一个 `sidebarAccount.loading` 布尔锁：
 * 用户在账号中心几栏之间快速切换时，第二次调用被 `if (loading) return` 直接吞掉，
 * 而且返回的是**上一次的结果** —— 调用方没法区分「没变化」和「被拒绝了」，
 * 于是点了鹰角登录，侧栏还显示米游社账号，要等前面几家串行查完才变。
 *
 * 现在被吞掉的那次会拿到同一个在途 Promise，等真结果回来再走自己的逻辑；
 * prefer 不同则说明用户换了目标栏，直接开新的、并让旧的结果作废。
 */
export let sidebarAccountInFlight = null;
export let sidebarAccountSeq = 0;

export function sidebarAccountLoad() {
  try {
    const raw = localStorage.getItem("vela:sidebar-account");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    sidebarAccount.provider = String(parsed.provider || "");
    sidebarAccount.accountId = String(parsed.accountId || "");
    sidebarAccount.nickname = String(parsed.nickname || "");
    sidebarAccount.avatarUrl = String(parsed.avatarUrl || "");
  } catch {
    /* 存坏了就当没有，下一次刷新会覆盖 */
  }
}

export function sidebarAccountSave() {
  try {
    localStorage.setItem(
      "vela:sidebar-account",
      JSON.stringify({
        provider: sidebarAccount.provider,
        accountId: sidebarAccount.accountId,
        nickname: sidebarAccount.nickname,
        avatarUrl: sidebarAccount.avatarUrl,
      })
    );
  } catch {
    /* 隐私模式写不进去也不影响显示 */
  }
}

/*
 * 冷启动时先把上次缓存的账号昵称 / 头像读回来。
 *
 * 必须在顶层调用（不能塞进 updateChrome）：第一次 render 时就要用上，
 * 否则会先闪一下设置里的「大小姐」再跳成真实昵称。
 */
sidebarAccountLoad();

export function sidebarDisplayName(settings) {
  if (sidebarAccount.nickname) return sidebarAccount.nickname;
  return (settings && settings.profileName) || "大小姐";
}

export function sidebarAvatarHtml(settings) {
  if (sidebarAccount.avatarUrl) {
    return '<img src="' + esc(sidebarAccount.avatarUrl) + '" alt="" referrerpolicy="no-referrer" />';
  }
  if (sidebarAccount.nickname) return esc(initial(sidebarAccount.nickname));
  return avatarContent(settings);
}

export async function sidebarAkAccount() {
  if (!api || !api.gacha || !api.gacha.akList) return null;
  const store = await api.gacha.akList().catch(() => null);
  const list = Array.isArray(store && store.accounts) ? store.accounts : [];
  if (!list.length) return null;
  const account =
    list.find((item) => String(item.id) === String(store.activeId)) || list[0] || null;
  if (!account) return null;
  return { provider: "hypergryph", account };
}

/*
 * 完美世界通行证账号。
 *
 * passport:status 只告诉我们「登录过没有 / 什么时候登的」，
 * 没有昵称也没有头像（官方没给这些接口），所以昵称固定成「完美通行证」。
 */
export async function sidebarPerfectAccount() {
  if (!api || !api.passport || !api.passport.status) return null;
  const store = await api.passport.status({ provider: 'perfectworld' }).catch(() => null);
  if (!store || store.loggedIn !== true) return null;
  return { provider: 'perfectworld', account: { id: 'perfectworld', nickname: '完美通行证', savedAt: store.savedAt || 0 } };
}

export async function refreshSidebarAccount(force, prefer) {
  if (!api) return sidebarAccount;
  /*
   * 并发策略（2026-12-01）：
   *   · 已经有同目标的在途请求 → 直接复用它，调用方能等到真结果，不再拿到旧值；
   *   · prefer 变了（用户切到另一栏）→ 开新的，并让旧那次的结果作废（序号比对）。
   * 以前只有一个布尔锁，第二次调用被吞掉且返回上一次的结果。
   */
  const flightKey = String(prefer || '');
  if (sidebarAccountInFlight && sidebarAccountInFlight.key === flightKey) {
    return sidebarAccountInFlight.promise;
  }
  const seq = ++sidebarAccountSeq;
  const promise = (async () => {
    try {
      return await refreshSidebarAccountInner(force, prefer, seq);
    } finally {
      if (sidebarAccountInFlight && sidebarAccountInFlight.seq === seq) sidebarAccountInFlight = null;
    }
  })();
  sidebarAccountInFlight = { key: flightKey, seq, promise };
  return promise;
}

/** 真正的取数逻辑。seq 用于判断「这次结果是否已被更新的请求取代」。 */
export async function refreshSidebarAccountInner(force, prefer, seq) {
  /** 半路被更新的请求取代时，直接交出当前值，不覆盖别人的结果。 */
  const superseded = () => seq !== sidebarAccountSeq;
  sidebarAccount.loading = true;
  try {
    let hit = null;
    const providers = ["miyoushe", "hoyolab"];
    if (api.hoyolab && api.hoyolab.status) {
      /*
       * prefer 是账号中心当前打开的那一栏。
       * 用户在鹰角那栏点「切换 / 登录」时，侧栏得跟着变成鹰角账号 ——
       * 所以先把 prefer 排到最前面试一次，命中就用它，不再看别的。
       */
      const order = prefer === "hoyolab" ? ["hoyolab", "miyoushe"] : providers;
      for (const providerId of order) {
        if (hit) break;
        const status = await api.hoyolab.status({ provider: providerId }).catch(() => null);
        if (!status || status.loggedIn !== true) continue;
        const list = Array.isArray(status.accounts) ? status.accounts : [];
        const account =
          list.find((item) => String(item.id) === String(status.activeId)) || list[0] || null;
        if (!account) continue;
        hit = { provider: providerId, account };
        if (prefer === providerId) break;
      }
    }
    /*
     * 用户正停在完美那栏时，完美最优先 —— 哪怕米游社也登着，
     * 因为在那一栏里点登录 / 退出，侧栏就该跟着变。
     */
    if (prefer === "perfectworld") {
      const perfect = await sidebarPerfectAccount();
      if (perfect) hit = perfect;
    }
    /* 米游社、HoYoLAB 都没登录（或用户正停在鹰角那栏）时，才轮到鹰角 */
    if (prefer === "hypergryph" || !hit) {
      const ak = await sidebarAkAccount();
      if (ak) hit = ak;
    }
    /* 上面都没命中时最后试完美：它是最后才接进来的一家 */
    if (!hit) {
      const perfect = await sidebarPerfectAccount();
      if (perfect) hit = perfect;
    }
    if (!hit) {
      /* 已被更新的请求取代：别用这份（可能过时的）结果去覆盖它 */
      if (superseded()) return sidebarAccount;
      const had = Boolean(sidebarAccount.provider || sidebarAccount.nickname);
      sidebarAccount.provider = "";
      sidebarAccount.accountId = "";
      sidebarAccount.nickname = "";
      sidebarAccount.avatarUrl = "";
      sidebarAccountSave();
      if (had) updateChrome();
      return sidebarAccount;
    }
    const accountId = String(hit.account.id || "");
    const changed =
      sidebarAccount.provider !== hit.provider || sidebarAccount.accountId !== accountId;
    /* 三个写状态分支共用的前置检查：被取代就不再落盘/重绘 */
    if (superseded()) return sidebarAccount;
    if (hit.provider === "perfectworld") {
      /*
       * 完美没有头像接口，昵称也只有「完美通行证」这一个固定值，
       * 所以清掉 avatarUrl —— 别把上一家（米游社 / 鹰角）的痕迹留在这里。
       */
      sidebarAccount.provider = hit.provider;
      sidebarAccount.accountId = accountId;
      sidebarAccount.nickname = String(hit.account.nickname || "完美通行证");
      sidebarAccount.avatarUrl = "";
      sidebarAccountSave();
      if (changed) updateChrome();
      return sidebarAccount;
    }
    if (hit.provider === "hypergryph") {
      /*
       * 鹰角没有头像接口，昵称也只存在本地账号库（登录时从 binding_list 拿的），
       * 所以这里不再发请求，直接用本地那份。avatarUrl 清空 —— 别把上一家
       * 米游社的头像留在方舟账号名下。
       */
      sidebarAccount.provider = hit.provider;
      sidebarAccount.accountId = accountId;
      sidebarAccount.nickname = String(hit.account.nickname || hit.account.uid || "");
      sidebarAccount.avatarUrl = "";
      sidebarAccountSave();
      if (changed) updateChrome();
      return sidebarAccount;
    }
    /* 账号自带的 label 已经是「角色昵称 > UID > 账号尾号」，先当兜底用 */
    let nickname = String(hit.account.label || "");
    let avatarUrl = "";
    if (api.hoyolab.profile) {
      const profile = await api.hoyolab
        .profile({ provider: hit.provider, uid: accountId, force: force === true })
        .catch(() => null);
      if (profile && profile.ok !== false) {
        if (profile.nickname) nickname = String(profile.nickname);
        if (profile.avatarUrl) avatarUrl = String(profile.avatarUrl);
      }
    }
    /* profile() 又是一次 await：回来时可能已经被更新的请求取代 */
    if (superseded()) return sidebarAccount;
    sidebarAccount.provider = hit.provider;
    sidebarAccount.accountId = accountId;
    sidebarAccount.nickname = nickname;
    /* 资料接口偶发失败时别把上次拿到的头像清掉，否则头像会凭空消失 */
    sidebarAccount.avatarUrl = avatarUrl || (changed ? "" : sidebarAccount.avatarUrl);
    sidebarAccountSave();
    updateChrome();
    return sidebarAccount;
  } finally {
    /* loading 只由最新那次复位，旧请求提前关掉会让新请求的转圈消失 */
    if (seq === sidebarAccountSeq) sidebarAccount.loading = false;
  }
}

export function render(options = {}) {
  /*
   * boot() 还没拿到状态前不要画。
   *
   * 判据是「游戏列表空 且 拿不到版本号」——也就是主进程 getState() 根本没回来。
   * 正常情况下 boot() 拿到状态后会再 render 一次。
   *
   * 但它有个副作用：只要 getState() 返回的数据缺了 games 或 app.version，
   * 之后所有 render() 都会在这里静默返回，界面上什么都不变，用户看到的是
   * 「点了没反应 / 页面空白」。所以这里留一行日志，出问题时能从控制台看出来。
   */
  if (!state.games.length && !state.app.version) {
    if (!render.warned) {
      render.warned = true;
      console.warn(
        '[render] 状态还没就绪（games 为空且没有 app.version），本次及后续渲染会被跳过。' +
          '如果界面一直空白，说明主进程 getState() 返回的数据不完整。'
      );
    }
    return;
  }
  render.warned = false;
  document.body.classList.toggle('start-mode', state.route === 'start');
  // 游戏页使用「固定页头 + 内部滚动」，不能让 .view 的外层滚动把 rail 一起带走。
  document.body.classList.toggle('game-mode', state.route === 'game');
  /*
   * 侧栏的滑入过渡要等启动页「站稳」之后才启用。
   * 刚进启动页那一帧，侧栏从布局内的可见元素变成 fixed + 藏到左边缘外，
   * 如果过渡已经生效，它会当着用户面从原地滑出去一次（进页面就看到侧栏往左跑）。
   * 等一帧（样式已落地）再挂 start-nav-ready，之后唤出/收起才有动画。
   */
  if (state.route === 'start') {
    requestAnimationFrame(() => {
      if (state.route === 'start') document.body.classList.add('start-nav-ready');
    });
  } else {
    document.body.classList.remove('start-nav-ready');
  }
  /*
   * 二级功能页隐藏悬挂装饰：挂件固定在左上角，正好压住战绩/抽卡页第一行标签的字。
   *
   * ★ 2026-12-08 补 game：游戏页的图鉴详情卡现在是**通栏**（1419px 宽，
   *   原来锁 1080），右侧装饰挂件（Lv.42 花火小牌、粉色缎带）正好落在卡片右半边，
   *   实测在详情页上叠出一个半透明角色残影，看起来像渲染错位。
   *   图谱/概览都是满宽内容，装饰无立足之地，所以整页关掉。
   */
  document.body.classList.toggle(
    'is-subpage',
    ['record', 'gacha', 'graphics', 'screenshots', 'downloads', 'game'].includes(state.route)
  );
  // 点歌台底部有 82px 的播放条：任务坞（硬链接/下载）fixed 在右下会压住它，CSS 里据此抬升
  document.body.classList.toggle('is-song-page', state.route === 'song');
  if (state.route !== 'start' && state.startServerMenu) state.startServerMenu = false;
  applySettings();
  updateChrome();
  const scroll = appliedViewScroll != null ? appliedViewScroll : dom.view.scrollTop;
  const view = {
    home: homeView,
    start: startView,
    library: libraryView,
    game: gameView,
    gacha: gachaView2,
    song: songView,
    downloads: downloadsView,
    news: newsView,
    tools: toolsView,
    record: recordView,
    screenshots: shotsView,
    graphics: graphicsView,
    plugins: pluginsView,
    announcements: announcementsView,
    settings: settingsView,
  }[state.route];
  // 小播放器正嵌在启动页标题行里时，先挪回 body，免得被整页重绘删掉
  const miniNode = document.querySelector('#mini-player');
  if (miniNode && miniNode.parentElement && miniNode.parentElement !== document.body) {
    document.body.appendChild(miniNode);
  }
  /*
   * 歌词面板也在重绘范围内，innerHTML 一换滚动位置就丢了，
   * 结果是每次切界面歌词都重新滚一遍。这里把滚动位置和
   * 「用户是否手动滚动过」一起存下来，重绘后原样还回去。
   */
  const lyricBox = dom.view.querySelector('#song-lyrics');
  const lyricScroll = lyricBox ? lyricBox.scrollTop : 0;
  /*
   * 内层滚动容器也要保滚：队列列表（.song-list）有 max-height + overflow，
   * 是自己的滚动容器。整页 innerHTML 重绘后这些节点是全新的，scrollTop 归零，
   * 表现为"点收起后列表跳回顶部"。按选择器记忆各容器位置，重绘后原样还回去。
   */
  // 点歌台真正的外层滚动容器是 .song-app-scroll（整块搜索结果 / 榜单 / 队列都在它里面滚），
  // 它由下面单独的 songScrollMemo 负责，不受 preserveScroll 影响。
  if (state.route === 'song') {
    const songScrollEl = dom.view.querySelector('.song-app-scroll');
    const songTabNow = String(state.songTab || 'queue');
    if (songScrollEl && songScrollMemo.tab === songTabNow) {
      songScrollMemo.top = songScrollEl.scrollTop;
      songScrollMemo.left = songScrollEl.scrollLeft;
    } else {
      // 刚进页面 / 换了 tab：容器内容整体换掉，回到顶部才对
      songScrollMemo = { tab: songTabNow, top: 0, left: 0 };
    }
  } else if (songScrollMemo.tab) {
    songScrollMemo = { tab: '', top: 0, left: 0 };
  }
  const INNER_SCROLL_SELECTORS = ['.song-list'];
  const innerScrollMemo = options.preserveScroll
    ? INNER_SCROLL_SELECTORS.map((sel) =>
        Array.from(dom.view.querySelectorAll(sel)).map((el) => ({ top: el.scrollTop, left: el.scrollLeft }))
      )
    : [];
  const videoMemo = memoStartVideo();
  const prevArt = dom.view.querySelector(`.start-screen ${START_ART_LIVE}`);
  dom.view.innerHTML = view ? view() : homeView();
  /*
   * 设置页：说明默认只显示一行短句，全文挂到 title 上（悬停可见）；
   * 点标题可原地展开全文。这样一屏能扫完所有设置项，又不用把
   * 那些「例外情况 / 原理」写丢。每次重绘重新绑定，旧节点随 innerHTML 一起丢弃。
   */
  if (state.route === 'settings') {
    dom.view.querySelectorAll('.setting-copy > span').forEach((span) => {
      const full = span.textContent.trim();
      if (!full) return;
      span.title = full;
      const strong = span.parentElement && span.parentElement.querySelector('strong');
      if (!strong) return;
      strong.classList.add('setting-hint-toggle');
      strong.addEventListener('click', () => span.classList.toggle('is-expanded'));
    });
  }
  handoffStartArt(prevArt);
  // 点歌台外层滚动位置还原：任何一次重绘都保住用户当前看到的位置
  if (state.route === 'song') {
    let wantTop = options.resetSongScroll ? 0 : songScrollMemo.top;
    const wantLeft = options.resetSongScroll ? 0 : songScrollMemo.left;
    const songScrollEl = dom.view.querySelector('.song-app-scroll');
    /*
     * 「定位正在播放」的 1.65 秒闪烁期内，这次重绘要保证那一行仍在视野中央：
     * 点歌台里 hydrateSong/ensureSongQuality 补完异步内容会触发一次重绘，
     * 行变高后按旧 scrollTop 还原会让它整体下移出视口（实测约 570ms 后）。
     * locateFlashTargetTop 会重算「居中」目标；用户手动滚动不触发 render，不会被抢。
     */
    if (songScrollEl && state.locateFlash && typeof locateFlashTargetTop === 'function') {
      const flashTop = locateFlashTargetTop(songScrollEl);
      if (flashTop != null) wantTop = flashTop;
    }
    if (songScrollEl) {
      songScrollEl.scrollTop = wantTop;
      songScrollEl.scrollLeft = wantLeft;
      // 列表里的封面图 / 异步内容可能晚一帧才把高度撑够，scrollTop 会先被钳小；
      // 下一帧补一次，确保真的回到原位。
      requestAnimationFrame(() => {
        const again = dom.view.querySelector('.song-app-scroll');
        if (again && Math.abs(again.scrollTop - wantTop) > 1) again.scrollTop = wantTop;
      });
    }
  }
  if (options.preserveScroll) {
    setViewScroll(scroll);
    INNER_SCROLL_SELECTORS.forEach((sel, i) => {
      const nodes = dom.view.querySelectorAll(sel);
      (innerScrollMemo[i] || []).forEach((memo, j) => {
        const el = nodes[j];
        if (!el) return;
        el.scrollTop = memo.top;
        el.scrollLeft = memo.left;
      });
    });
  } else setViewScroll(0);
  const nextLyricBox = dom.view.querySelector('#song-lyrics');
  if (nextLyricBox && lyricScroll) nextLyricBox.scrollTop = lyricScroll;
  bindView();
  // 抽卡页：SToken 面板挂在 .page 底部，整页 innerHTML 重绘会把它抹掉；
  // 之前打开过就重建 + 恢复展开状态（gacha.js，跨文件靠全局解析）
  if (state.route === 'gacha' && typeof gachaStokenRestore === 'function') gachaStokenRestore();
  restoreStartVideo(videoMemo);
  bindStartArtVideo();
  setupStartDrawerSync();
  setupStartGameRail();
  updateSongChrome();
  renderQuickPanel();
  decorateCharacterMotifs();
  // 刚换进来的 innerHTML 里也有 hxl-art 立绘 / 挂饰，统一补缓存戳
  stampArtUrls();
  /*
   * 启动页那块统一进度面板刚被 innerHTML 换成了空宿主，
   * 这里把 state.task 的内容补画回去，否则正在跑的任务会「消失」到下一次进度事件为止。
   */
  if (typeof updateTaskPanel === 'function') updateTaskPanel();
  /*
   * 游戏页的 afterRender（2026-12-07 P0）。
   *
   * 为什么必须放在这里：render() 是整页 innerHTML 重建，游戏页的壳（rail + tabbar）
   * 每次都会被换掉，原来绑在壳上的事件监听和面内容就一起没了。
   * 所以壳只负责「长得对」，真正的挂载（绑事件、渲染 tabbar、填当前面）在这里补。
   *
   * 只在游戏页调用，别的页面不做无谓的 DOM 查询。
   */
  if (state.route === 'game') {
    try {
      afterRenderGame();
    } catch (error) {
      // 游戏页自己出错不能把整个 render 拖垮 —— 其它页面还要用
      console.error('[game] afterRender 失败：', error);
    }
  }
}
