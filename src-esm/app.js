/*
 * ES Module 版（由 _tools/build-esm.js 从原经典脚本机械转换）。
 * 改动仅限：去 use strict、顶层声明加 export、加 import、
 * 跨模块赋值改 setter 调用。其余内容（含注释与格式）逐字保持原样。
 */
import { applyAudioFx, applySongVolume, audioFxLabel, setAudioFxIntensity } from './services/audio-fx.js';
import { AUDIO_FX_PRESETS, AUDIO_FX_KEYS, AUDIO_FX_STORAGE } from './services/audio-fx-const.js';
import { esc, icon } from './services/helpers.js';
import { playUiSound, uiSoundKindFor } from './services/ui-sound.js';
import { formatMB, formatSpeed, isUpdateSnoozed, openUpdateModal, setUpdateProgress, startReleaseNotesWatch, updateProgressText } from './services/update.js';
import { openAccountCenter } from './views/account-center.js';
import { handleAction } from './views/actions.js';
import { applySettings, navigate, refreshSidebarAccount, render, setIdleMode, setStartNavOpen, updateChrome } from './views/chrome.js';
import { renderNteCapture } from './views/downloads.js';
import { loadGacha } from './views/gacha.js';
import { closeBgPanel, closeStartServerMenu, loadGameNotices } from './views/home.js';
import { closeModal, openCloseChoiceDialog, openGameDownloadModal, openGameModal, openGameUpdateModal, openLinkModal, openModal, openSophonModal, renderTaskDock, restoreTaskModal } from './views/modals.js';
import { setUiScale, stepUiScale } from './views/settings.js';
import { addChartSongToQueue, openMyPlaylist, playlistBlockRange, pruneOtherPlaylistBlocks } from './views/song-playlist.js';
import { importMusicSource, musicSourceFileText } from './views/song-view.js';
import { closeSongPops, handleBiliDanmuEvent, playSongAt, resumeLastSong } from './views/song.js';
import { onState, toast } from './views/toasts.js';
import { initSidebarScroll, loadFeatures, primeGraphicsFrontend, syncNavToolsOpen } from './views/tools.js';

/* 以下模块只提供副作用（原经典脚本靠 index.html 顺序加载），
   模块图里没人 import 它们，这里显式引入以确保求值。 */
import './record-model.js';
import './plugin-runtime.js';

export const api = window.launcher;

/* 音效预设 / 存储键 / 音量 / 音效链已拆到 services/audio-fx.js。
 * 普通 script 共享全局作用域，那边的常量与函数在这里照常可用。 */


/* ------------------------------------------------------------------ */
/* 界面缩放                                                             */
/* ------------------------------------------------------------------ */

/** 可选的界面缩放档位。窗口本体尺寸固定，靠缩放把内容等比放大或缩小。 */
export const UI_SCALE_STEPS = [80, 90, 100, 110, 120, 130];

/**
 * 项目的 GitHub 地址。
 *
 * 内置的「检查更新」走 latest.json，网络受限或想直接看版本说明时，
 * 设置页还留了一个手动入口，直接跳到发版页自己下 ZIP。
 */
export const REPO_URL = 'https://github.com/Sparkle0v0Hxl/HuaXiaoLing-Launcher';
export const REPO_RELEASES_URL = `${REPO_URL}/releases`;
/**
 * 国内镜像更新源（Gitee 上只放一个 latest.json，几 KB）。
 * 老版本客户端不认清单里的 mirrors 字段、只认 url，裸连 GitHub 下不动包；
 * 这份清单里的下载地址已经换成镜像前缀，填进「更新源」就能发现 + 下载一次搞定。
 */
export const GITEE_MANIFEST_URL = 'https://gitee.com/SparkleHxl/hxl-update/raw/master/latest.json';
/**
 * GitCode 上的更新源（同样只放一份 latest.json，几 KB）。
 * GitCode 的 Release 附件接口不开放，Setup.exe / Portable.zip 传不上去，
 * 所以这里只当「清单源」用：清单里的下载地址仍指向 GitHub Release（带加速前缀）。
 */
export const GITCODE_MANIFEST_URL = 'https://raw.gitcode.com/huahuozuikeai/hxl-update/raw/master/latest.json';
/**
 * 设置页「项目主页 / 问题反馈」这两个入口的地址。
 *
 * 反馈走仓库自带的 issue 表单（`.github/ISSUE_TEMPLATE/bug_report.yml`），
 * 提前把模板选好，省得用户进去还得自己挑用哪个模板、再手写一遍版本号。
 * 版本号用 URL 编码塞进 query，模板里对应的 input 会把预填值直接显示出来。
 */
export const REPO_NEW_ISSUE_URL = `${REPO_URL}/issues/new?template=bug_report.yml`;
/**
 * 主题包下载站。
 *
 * 主题包不随安装包发，也不进源码仓库——单独放在这个静态站上，
 * 设置 → 外观的「主题包」一栏给一个按钮直接过去挑，省得用户自己找。
 * 站点是纯静态托管，地址写死即可，不做可达性探测：连不上时
 * openExternal 自己会失败，配合按钮上的「需联网」说明就够了。
 */
export const THEME_PACK_SITE_URL = 'https://37l2m9tz2jw0adtxxq1.traesite.cn/index.html';
export const REPO_FEEDBACK_URL = () => {
  const version = (state.app && state.app.version) || '';
  return version ? `${REPO_NEW_ISSUE_URL}&version=${encodeURIComponent(version)}` : REPO_NEW_ISSUE_URL;
};

export function normalizeUiScale(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 100;
  return Math.round(Math.max(80, Math.min(130, number)));
}

/** 当前缩放比例；优先用设置里的值，渲染层本地记忆作为兜底。 */
export function currentUiScale() {
  const fromSettings = Number(state.settings?.uiScale);
  if (Number.isFinite(fromSettings)) return normalizeUiScale(fromSettings);
  try {
    const saved = Number(localStorage.getItem('vela:ui-scale'));
    if (Number.isFinite(saved)) return normalizeUiScale(saved);
  } catch {
    /* 可选本地记忆 */
  }
  return 100;
}

/** 把缩放比例写进 CSS 变量，让纯 CSS 的地方也能跟着变。 */
export function applyUiScaleClass(scale) {
  const value = normalizeUiScale(scale);
  document.documentElement.style.setProperty('--ui-scale', String(value / 100));
  document.documentElement.dataset.uiScale = String(value);
}

export const state = {
  games: [],
  settings: {},
  stats: { launches: 0, playSeconds: 0, playLog: [] },
  downloads: [],
  app: {},
  news: [],
  // 动态页分类筛选：all / release / guide
  newsFilter: 'all',
    // 窗口状态（2026-11-24）：最小化 / 大窗口两个信号合并决定是否降级渲染
    windowMinimized: false,
    largeWindow: false,
  // 动态页「更新日志」是否展开全部版本（默认只显示最新几个，旧版本折叠）
  newsReleasesExpanded: false,
  // 游戏能力注册表（主进程 game-features.js 提供），tools 页据此渲染
  features: null,
  // 侧栏「工具」分组的展开状态
  navToolsOpen: false,
  // 启动页左上「导航」浮层的开合状态（不落盘；开合只切 class 不重绘，视频不中断）
  startNavOpen: false,
  // 这次展开是不是把窗口往左外扩了（收起时要按外扩量缩回去）
  startNavExpanded: false,
  hoyolab: null,
  // 鹰角 / 完美世界 / 库街区等通行证的登录态，key 是 provider id
  passport: null,
  /*
   * 森空岛登录态（终末地）。
   * 结构：{ loading, loggedIn, accounts, roles }，由 tools.js 的 refreshSklandStatus 填。
   */
  skland: null,
  // 截图管理：按游戏分组，组内按时间倒序
  shots: null,
  shotsLoading: false,
  shotsError: '',
  shotsGame: '',
  // 画质配置：读的是注册表，每一项都能改（改动前自动备份旧值）
  graphics: null,
  graphicsLoading: false,
  graphicsError: '',
  graphicsGame: 'starrail',
  // 'trait'＝能力表里写死了注册表项；'auto'＝主进程探测出来的（终末地 / 明日方舟这类）
  graphicsSource: '',
  // 自动探测命中的注册表项，仅供排查显示，不做任何写入依据
  graphicsDetectKey: '',
  // 画质读取结果缓存：{ [gameKey]: { at, result, dirty } }，见 loadGraphics()
  graphicsCache: {},
  // 正在写入的那一项，画质页用它显示「写入中」，形如 { name, value }
  graphicsPending: null,
  // 安装与更新的展示改由启动页承担（版本、更新入口都在启动页上），
  // 这里不再单开一个页面，state 里也不再保留 install / installLoading 等字段。
  noticeBoard: {},
  noticeBoardLoading: false,
  noticeBoardUpdatedAt: 0,
  noticeBoardError: '',
  // 更新弹窗的配图：米游社画师同人图，key 是游戏的 builtinKey。
  // 主进程抓不到就是空表，versionHero() 会退回官网美术图，弹窗不会开天窗。
  postArt: {},
  // 主题包列表（2026-11-20）：boot 时拉一次，设置页「重新扫描」时刷新。
  // null = 还没拉过，设置页据此显示「正在读取」。
  themePacks: null,
  // 老平铺布局里已自定义的素材名（内置包换图就写到这里，用来标记"自定义"）
  themeFlat: [],
  themeAssetStamp: 0,
  // 正在启动中（还没真正拉起）的游戏 id 列表。渲染层本地状态机：
  // 点「开始游戏」立即置位 -> 按钮禁用显示「启动中…」；游戏真正 running 后才清除并切计时。
  // 只用于防重复点击与中间态展示，不参与主进程快照（onState 不会覆盖它）。
  launchingGames: [],
  route: 'home',
  filter: 'all',
  search: '',
  sort: 'recent',
  gacha: null,
  gachaLoading: false,
  gachaError: '',
  gachaGameKey: '',
  gachaUid: '',
  nteAccount: null,
  update: {
    checkedAt: 0,
    ok: false,
    hasUpdate: false,
    current: '',
    latest: '',
    notes: '',
    url: '',
    sha256: '',
    size: 0,
    mandatory: false,
    error: '',
    downloading: false,
    percent: 0,
  },
  nteCapture: { running: false, phase: '', message: '' },
  /*
   * 启动页「更新游戏」按钮的进行中状态。
   *
   * 以前是 `gameUpdate: null` 一个槽 —— 终末地正在更新时去点方舟的「更新游戏」，
   * 会被 `if (state.gameUpdate)` 直接挡掉并提示「已经有更新在进行中了」，
   * 明明是两款互不相干的游戏。这和以前 `switchingKey` 那个全局锁是同一类缺陷。
   *
   * 现在按 gameId 分开记：{ [gameId]: { gameId, jobId, label, percent, minimized } }。
   * 用对象而不是 Map，是为了能被 structuredClone / JSON 直接处理（state 会被整体拷贝）。
   */
  gameUpdates: {},
  /*
   * 启动页那块统一进度面板的唯一数据源。
   *
   * 以前下载/更新/硬链接生成各写各的：下载写按钮文字、更新写按钮文字、
   * 硬链接只在弹窗里，用户看到的就是「点下载还是和以前一样」。
   * 现在四个来源都往这一个对象里写 { gameId, kind, jobId, label, percent, stats, phase }，
   * 面板只认它；没有在跑的任务就是 null，这块整块不显示（用户要求）。
   */
  task: null,
  nteAutoPage: localStorage.getItem('vela:nte-auto-page') !== '0',
  songs: [],
  songIndex: 0,
  startGameId: '',
  startServerMenu: false,
  starrailFps: 60,
  notices: [],
  noticesGameId: '',
  noticesLoading: false,
  // 弹幕点歌的输入框记忆上次连接的直播间链接（localStorage），重启后不用重新复制
  live: { roomUrl: localStorage.getItem('vela:live-room-url') || '', connecting: false },
  // 最近连接过的直播间（最多 5 个）：重启后一键重连，不用再翻聊天记录找链接
  liveHistory: (() => {
    try {
      const list = JSON.parse(localStorage.getItem('vela:live-room-history') || '[]');
      return Array.isArray(list) ? list.filter((item) => typeof item === 'string').slice(0, 5) : [];
    } catch {
      return [];
    }
  })(),
  /* 已连接的直播间列表（支持同时连多个平台）：每项
   * { id, url, connected, connecting, roomTitle, roomId, platform, platformLabel, danmaku, status, captured } */
  liveRooms: [],
  /*
   * B 站账号状态（2026-11-18）：轮播/未开播房间的点歌依赖登录态
   * （未登录时聊天区接口返回空），所以卡片头部要常驻显示登录没登录。
   * checked=false 表示还没问过主进程，避免首屏闪一下"未登录"。
   */
  biliAccount: { loggedIn: false, uname: '', checked: false },
  charts: { platform: 'all', loading: false, list: [], detail: null, error: '' },
  musicLogin: { qq: null, kugou: null, kuwo: null, loading: false },
  neteaseLogin: { loggedIn: false, apiBase: '' },
  songTab: localStorage.getItem('vela:song-tab') || 'queue',
  /*
   * 最近播放（2026-11-18）：主流播放器左栏都有这一块。
   * 只存最近的 20 条元数据，不存直链（地址有时效），点击时按需解析。
   */
  recentSongs: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem('vela:recent-songs') || '[]');
      return Array.isArray(raw) ? raw.slice(0, 20) : [];
    } catch {
      return [];
    }
  })(),
  // 底部播放条「播放列表」浮层是否展开（会话内状态，不落盘）
  dockListOpen: false,
  /*
   * 我的队列（2026-11-18）。
   *
   * 从这儿开始，「手动加的歌」和「当前在播的歌单」分开存：
   *   · state.songs       当前播放列表（点歌单会被替换，这是播放上下文）
   *   · state.pickedSongs 你自己一首首加进来的歌，持久保存，点歌单不会动它
   */
  pickedSongs: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem('vela:picked-songs') || '[]');
      return Array.isArray(raw) ? raw.slice(0, 500) : [];
    } catch {
      return [];
    }
  })(),
  /*
   * 队列快照（2026-11-18）。
   *
   * 「整张播放」会替换当前播放列表。卡片上的播放键很容易误触，
   * 用户攒了很久的队列一下就没了还找不回来，所以替换前存一份快照。
   */
  queueBackup: null,
  /*
   * 批量选择（2026-11-18）：队列页的「批量选择」按钮与 Shift 刷选共用这套状态。
   * queueSelected 存的是 pickedSongs 的下标，render 时按它给行加高亮。
   */
  queueSelectMode: false,
  queueSelected: [],
  /*
   * 歌单详情的批量选择（2026-11-18）。
   * —之前只做了「我的队列」页，
   * 这里补上歌单详情页：选中若干首直接加进「我的队列」。
   */
  detailSelectMode: false,
  detailSelected: [],
  /*
   * 本地歌单（2026-11-18）。
   *
   * 结构：{ id, name, songs: [entry], createdAt }
   * 只存在本地，和账号歌单完全隔离。
   */
  localPlaylists: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem('vela:local-playlists') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  })(),
  localDetailId: '',
  /*
   * 弹幕点歌面板是否展开（2026-11-18）。
   * null = 还没手动点过，按「有没有已连接房间」自动决定：连过就展开，没连就折叠成一行。
   * 折叠态常驻在右栏顶部，随时能看到状态、点一下展开，不再被歌词/大封面挤到看不见。
   */
  livePanelOpen: null,
  // 点歌台搜索：无状态输入放在 input 里，结果只在内存
  /*
   * `mode` 是 2026-11-25 新增的「搜什么」：'song' 找单曲（默认）/ 'playlist' 找歌单。
   * 用户当时的原话是「搜索能分类一下吗？目前歌名/歌手/专辑嘛，得分吧？然后再加个歌单上去搜索」——
   * 前一半是「搜的结果要分得清歌名/歌手/专辑」，后一半是「加一类：歌单」。
   * 歌单搜索结果放在 playlistList 里，和单曲列表分开存，切 tab 不用重搜。
   */
  songSearch: {
    keyword: '',
    platform: 'all',
    mode: 'song',
    loading: false,
    list: [],
    playlistList: [],
    playlistError: '',
    errors: [],
    done: false,
  },
  /*
   * 队列页的折叠与过滤（会话内状态，不落盘）：
   *   queueExpanded[段序号] = true/false，用户点过「展开/收起」的段按记忆来，
   *   没点过的段里含当前播放的默认展开、其余默认折叠（见 song-ui.js）。
   *   queueFilter 是队列顶部的轻量过滤词，输入即过滤标题/歌手。
   * 队列变化（增删歌）后段序号可能漂移，折叠状态允许漂，不影响正确性。
   */
  queueExpanded: {},
  queueFilter: '',
  // syncedAt / syncDurationMs 来自主进程 music:all-playlists 的返回值，用来显示「上次同步」
  myPlaylists: {
    /*
     * 左栏「我的歌单」上次选中的平台标签（2026-11-18）。
     * —
     * all / netease / qq / kugou / local，落盘记住。
     */
    sidePlatform: localStorage.getItem('vela:side-platform') || 'all',
    platform: '',
    loading: false,
    list: [],
    error: '',
    detail: null,
    groups: [],
    loadingAll: false,
    /*
     * 每个平台各自的同步开关：loadingAll 是「同步全部」，这里是单平台。
     * 分开存是因为界面上「同步中…」只该出现在被点的那一个平台行里，
     * 用一个全局布尔会把四行一起点亮。
     */
    syncing: { netease: false, qq: false, kugou: false, kuwo: false },
    syncedAt: 0,
    syncDurationMs: 0,
    plaza: {},
    plazaPlatform: 'netease',
    /*
     * 后台静默刷新中：和 loadingAll 分开。
     * loadingAll 会让界面整片转圈、按钮变「同步中…」，而冷启动时按缓存画完卡片墙之后
     * 偷偷补一次最新数据，不该让用户看着转圈 —— 所以单独一个标记。
     */
    bgRefreshing: false,
    /*
     * 歌单详情的会话内缓存：key=`${platform}:${id}`，值={ detail, at }。
     * 之前每点一次歌单卡片都重新拉一遍全量曲目（网易大歌单公开直连失败时
     * 要退本地 API 全量解析，动辄几十秒），来回切换就是来回重拉。
     * 只存内存、不落盘：刷新应用即清，TTL 过期后先显示旧的再后台补新。
     */
    detailCache: {},
    // 歌单详情是否「显示全部」：key = `${platform}:${id}`，只存会话内
    detailExpanded: {},
    // 各歌单正在后台静默刷新的标记，防止同一张歌单并发刷两次
    detailRefreshing: {},
  },
  // 默认 Hi-Res；用户手动改过后会记住那个选择
  songQuality: (() => {
    const saved = localStorage.getItem('vela:song-quality');
    return ['standard', 'higher', 'exhigh', 'lossless', 'hires'].includes(saved) ? saved : 'hires';
  })(),
  playMode: (() => {
    const saved = localStorage.getItem('vela:play-mode') || 'list';
    return ['order', 'list', 'single', 'shuffle'].includes(saved) ? saved : 'list';
  })(),
  sound: (() => {
    const defaults = { enabled: true, volume: 35, click: true, notify: true, launch: true };
    try {
      const saved = JSON.parse(localStorage.getItem('vela:sound-settings') || 'null');
      if (saved && typeof saved === 'object') Object.assign(defaults, saved);
    } catch {
      /* optional local preference */
    }
    const volume = Number(defaults.volume);
    defaults.volume = Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) : 35;
    return defaults;
  })(),
  songVolume: (() => {
    const value = Number(localStorage.getItem('vela:song-volume') ?? 80);
    return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 80;
  })(),
  songMuted: localStorage.getItem('vela:song-muted') === '1',
  // 打开启动器是否自动继续上次听的歌；默认关闭，需要手动点播放
  autoResumeSong: localStorage.getItem('vela:auto-resume-song') === '1',
  audioFx: (() => {
    const defaults = { enabled: false, preset: 'off', intensity: 55 };
    try {
      const saved = JSON.parse(localStorage.getItem(AUDIO_FX_STORAGE) || 'null');
      if (saved && typeof saved === 'object') Object.assign(defaults, saved);
    } catch {
      /* optional local preference */
    }
    const intensity = Number(defaults.intensity);
    defaults.intensity = Number.isFinite(intensity)
      ? Math.max(0, Math.min(100, intensity))
      : 55;
    if (!AUDIO_FX_KEYS.includes(defaults.preset)) defaults.preset = 'off';
    defaults.enabled = defaults.preset !== 'off';
    return defaults;
  })(),
  /*
   * 战绩页状态。
   *
   * cache 的键是 `${game}/${feature}`，值是 { loading, error, view, url, at }。
   * 之所以按组合缓存而不是只存一份：用户会在「原神便笺 → 深渊 → 星铁便笺」
   * 之间来回点，每次都重新请求既慢又容易触发风控。
   */
  /* 工具页右侧能力面板当前显示哪个游戏（key），空则用列表第一个 */
  toolsGame: '',
  /*
   * 二级页「返回工具页」条的来路标记。
   * 从工具页点功能入口进 record / gacha 等页时置真，目标页据此渲染返回条；
   * 任何不带 fromTools 的路由切换都会清掉它，从侧栏直接进这些页面不会多出按钮。
   */
  fromTools: false,
  /* 工具页「按游戏查看」里展开的是哪张游戏卡（'' 表示全部收起） */
  toolsGame: '',
  record: {
    feature: 'daily-note',
    game: 'genshin',
    // 上期/当期开关：1 当期，2 上期
    schedule: 1,
    /*
     * 当前看的是哪个通行证账号（米游社多账号）。
     * 空串表示「跟随工具页当前激活的账号」，登录/切换账号时会同步写进来。
     */
    account: '',
    // 每个游戏选中的角色 { genshin: { uid, region, nickname, level } }
    role: {},
    cache: {},
    /*
     * 战绩请求的闸门，按游戏记：{ [game]: { lastAt, blockedUntil } }。
     * 米哈游对便笺/战绩接口按分钟限流，连点刷新是 retcode 1034 最常见的成因；
     * 被拦一次之后 5 分钟内再查只会继续被拒，所以本地自己先拦住。
     */
    gate: {},
  },
  /*
   * 插件页。
   *
   * list 是 plugins.list() 的原始结果（null 表示还没读过）；views / errors / running
   * 由 window.HXLPlugin.Host 通过回调写回来，这里只存快照，好让重绘时能还原现场。
   * active 是右边面板正在看哪个插件；pending 是刚导入、还没确认权限的插件。
   */
  plugins: {
    list: null,
    loading: false,
    error: '',
    active: '',
    views: {},
    errors: {},
    running: {},
    pending: '',
  },
};
/*
 * 多直播间并存的运行时句柄：room.id → { socket, heartbeat, timer }。
 * B 站的 WebSocket / 其它平台的轮询定时器都挂在各自房间上，互不影响。
 */
export const liveRuntimes = new Map();

/*
 * 弹幕 WebSocket 已迁到主进程：渲染层只负责发 connect/disconnect、收 live:danmu-event。
 * 这里统一订阅主进程转发过来的弹幕事件，按 bilibili 房间号路由到对应卡片，更新 UI。
 * 主进程持有长连接（Node 栈，实测 95 秒以上稳定），渲染层约 70 秒被本机网络层掐断的
 * 问题在这一层根治，无需渲染层再做任何 WebSocket 建连 / 重连。
 */
export let unsubscribeDanmu = null;
try {
  // preload 的 onDanmuEvent 现在返回解绑函数；再次订阅前先移除旧的 listener，
  // 避免重复订阅把 listener 越堆越多、同一条弹幕被处理多次。
  if (typeof unsubscribeDanmu === 'function') unsubscribeDanmu();
  unsubscribeDanmu = api.live.onDanmuEvent(handleBiliDanmuEvent) || null;
} catch (error) {
  // 旧版主进程可能没暴露该桥：不再静默降级，给出可见提示，方便排查「为什么没弹幕」。
  console.warn('[弹幕] 事件桥订阅失败，弹幕点歌将收不到主进程事件', error);
  try {
    if (typeof toast === 'function') toast('弹幕事件桥订阅失败，可能收不到弹幕', 'error');
  } catch {
    /* toast 自身异常不该拖垮启动流程 */
  }
}

try {
  const savedSongs = JSON.parse(localStorage.getItem('vela:songs') || '[]');
  if (Array.isArray(savedSongs)) state.songs = savedSongs;
  /*
   * 连「听到第几首」一起恢复。
   * 以前只存队列不存下标，关掉再开永远是第 1 首。
   */
  const savedIndex = Number(localStorage.getItem('vela:song-index') || 0);
  if (Number.isFinite(savedIndex) && savedIndex >= 0 && savedIndex < state.songs.length) {
    state.songIndex = savedIndex;
  }
} catch {
  state.songs = [];
}

/*
 * 恢复「上次打开的歌单」（2026-11-18）。
 *
 * 用户反馈关掉启动器再开，「上次选的歌单」没了，主区回到别处。
 * 这里在首屏渲染完、空闲时悄悄把这张歌单读回来（只拉一次，失败静默）。
 */
setTimeout(() => {
  try {
    const last = JSON.parse(localStorage.getItem('vela:last-playlist') || 'null');
    if (!last || !last.platform || !last.id) return;
    if (typeof openMyPlaylist !== 'function') return;
    if (state.myPlaylists?.detail) return;
    openMyPlaylist(last.platform, last.id).catch(() => {});
  } catch {
    /* 恢复失败就当没有上次记录 */
  }
}, 1500);

export const PAGE_META = {
  home: { label: '主页', eyebrow: 'OVERVIEW' },
  // 侧栏导航叫「启动页」，标题栏 / 窗口标题跟着用它，别一处叫开始一处叫启动页
  start: { label: '启动页', eyebrow: 'START' },
  library: { label: '游戏库', eyebrow: 'LIBRARY' },
  /*
   * 游戏页（2026-12-07 P0）：一级页面，按游戏组织「概览 / 战绩 / 图鉴 / 我的角色…」。
   * 与「游戏库」的区别：库是「我装了哪些」，游戏页是「这款游戏能干什么」。
   * 入口受 settings.codex.enabled 控制，关着时侧栏这一项不显示。
   */
  game: { label: '游戏', eyebrow: 'GAMES' },
  gacha: { label: '抽卡', eyebrow: 'WISHES' },
  downloads: { label: '下载', eyebrow: 'DOWNLOADS' },
  song: { label: '音乐', eyebrow: 'MUSIC' },
  news: { label: '动态', eyebrow: 'JOURNAL' },
  /*
   * tools 现在是「画质配置」页（2026-12-07）。
   *
   * 路由名保留 tools 不改成 graphics：`views/tools.js` 里有十几处
   * `state.route === 'tools'` 的分支（加载画质、登录卡重绘、返回条…），
   * 改路由名等于同时改那些判断，一次动十几处不如一次只动内容。
   * 侧栏显示名与 page-head 都是「画质配置」，用户看到的不是 tools。
   */
  tools: { label: '画质配置', eyebrow: 'GRAPHICS' },
  record: { label: '战绩', eyebrow: 'RECORD' },
  screenshots: { label: '截图管理', eyebrow: 'GALLERY' },
  graphics: { label: '画质配置', eyebrow: 'GRAPHICS' },
  plugins: { label: '插件', eyebrow: 'PLUGINS' },
  // 公告已并入动态页；保留键只为兼容旧数据的 lastPage
  announcements: { label: '动态', eyebrow: 'JOURNAL' },
  settings: { label: '设置', eyebrow: 'PREFERENCES' },
};

export const dom = {
  view: document.querySelector('#view'),
  modalRoot: document.querySelector('#modal-root'),
  toastRoot: document.querySelector('#toast-root'),
  nav: document.querySelector('#nav'),
  tbSection: document.querySelector('#tb-section'),
  tbVersion: document.querySelector('#tb-version'),
  profileName: document.querySelector('#profile-name'),
  profileAvatar: document.querySelector('#profile-avatar'),
  badgeLibrary: document.querySelector('#badge-library'),
  badgeDownloads: document.querySelector('#badge-downloads'),
  navToolsGroup: document.querySelector('#nav-tools-group'),
  navToolsSub: document.querySelector('#nav-tools-sub'),
};

export let editingId = null;
export let editingCover = null;
export let editingCoverUrl = null;
export let modalOnClose = null;
export let gachaRefreshTimer = null;
export let noticeBoardTimer = null;
export let sophonUi = null;
export let sophonJobs = [];
export let activeSophonJob = null;
export let quickOpen = false;

/* helpers（esc / icon）已拆到 services/helpers.js（第 3 批），全局可见。 */

/* 界面音效状态与音效链已拆到 services/audio-fx.js（全局可见，用法不变）。
 * 只有 lyricFollowPaused 是歌词状态，留在本文件。 */
/*
 * 歌词是否暂停了「自动跟播」。必须放在模块级：
 * 歌词面板每次 render 都会重建，状态挂在 DOM 上会跟着丢，
 * 表现就是切个界面回来歌词又开始自动滚。
 */
export let lyricFollowPaused = false;

/* 更新域（发现新版本弹窗 / 更新内容公告 / 版本配图 / 进度显示）已拆到
 * services/update.js（第 3 批）。splitNotes、notesMarkup、versionHero、
 * updateStatusText、formatUpdateSize、openUpdateModal、openReleaseNotesModal、
 * startReleaseNotesWatch 等均在其中，全局可见，调用方式不变。 */

/** 收起音效小窗口。 */
export function closeFxPop() {
  const pop = document.querySelector('#fx-pop');
  if (pop) pop.remove();
  document.querySelectorAll('[data-action="open-audio-fx"]').forEach((button) => {
    button.setAttribute('aria-expanded', 'false');
  });
}

/**
 * 音效小窗口：贴着播放条右上角弹出的一小块，不再开成整屏弹窗。
 * 14 个预设按「基础 / 空间 / 频段 / 场景」分行排成胶囊，一屏放得下。
 * 按钮本身是开关：再点一次、点外面、点右上角 × 都收起。
 */
export function openAudioFxModal() {
  if (document.querySelector('#fx-pop')) {
    closeFxPop();
    return;
  }
  const groups = [];
  AUDIO_FX_PRESETS.forEach((item) => {
    let group = groups.find((entry) => entry.name === item.group);
    if (!group) groups.push((group = { name: item.group, items: [] }));
    group.items.push(item);
  });
  const preset = state.audioFx.preset;
  const pop = document.createElement('div');
  pop.className = 'fx-pop';
  pop.id = 'fx-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '音效');
  pop.innerHTML = `
    <div class="fx-pop-head">
      <strong>音效</strong>
      <small>${esc(audioFxLabel())}</small>
      <button class="fx-pop-x" data-action="close-fx-pop" title="收起" aria-label="收起">${icon('x')}</button>
    </div>
    <div class="fx-pop-body">
      ${groups
        .map(
          (group) => `<div class="fx-pop-group">
            <span class="fx-pop-group-label">${esc(group.name)}</span>
            <div class="fx-pop-chips">
              ${group.items
                .map(
                  (item) =>
                    `<button class="fx-chip${preset === item.key ? ' active' : ''}" data-action="fx-preset" data-value="${item.key}" title="${esc(item.desc)}">${esc(item.label)}</button>`
                )
                .join('')}
            </div>
          </div>`
        )
        .join('')}
      <div class="fx-pop-intensity">
        <span>强度</span>
        <input id="fx-intensity" type="range" min="0" max="100" step="1" value="${state.audioFx.intensity}" aria-label="音效强度" />
        <small id="fx-intensity-value">${state.audioFx.intensity}%</small>
      </div>
      <p class="fx-pop-hint">直链不允许跨域时自动回原声，不打断听歌。</p>
    </div>`;
  document.body.appendChild(pop);
  document.querySelectorAll('[data-action="open-audio-fx"]').forEach((button) => {
    button.setAttribute('aria-expanded', 'true');
  });

  const intensity = pop.querySelector('#fx-intensity');
  if (intensity) {
    const label = pop.querySelector('#fx-intensity-value');
    intensity.addEventListener('input', () => {
      const value = setAudioFxIntensity(intensity.value);
      if (label) label.textContent = `${value}%`;
    });
  }
}

/* ---------- 界面音效：已拆到 services/ui-sound.js（第 2 批） ----------
 * uiSoundNoise / playUiSound / uiSoundBudget / uiSoundKindFor 及私有状态
 * （uiSoundContext、uiNoiseBuffer、uiSoundStamp、uiSoundAnyStamp）都在那里，
 * 全局可见，调用方式不变。
 */

export function cssUrl(url) {
  return `url("${String(url).replace(/["\\\n\r]/g, (ch) => encodeURIComponent(ch))}")`;
}

export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const value = n / 1024 ** index;
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function fmtSpeed(bytes) {
  return `${fmtBytes(bytes)}/s`;
}

export function etaText(download) {
  if (!download.total || !download.speed || download.speed <= 0) return '';
  const left = Math.max(0, download.total - download.received);
  const seconds = Math.round(left / download.speed);
  if (seconds < 60) return `${Math.max(1, seconds)} 秒`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} 分钟`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.ceil((seconds % 3600) / 60)} 分`;
}

/**
 * 「更新游戏」按钮上的文字：把主进程的进度事件翻成一句人话。
 *
 * 为什么不能直接用 event.current：这个字段在不同阶段含义不同 ——
 * version/manifest 阶段是一句中文（「目标版本 5.3.0」「读取官方清单…」），
 * 但 download 阶段是分块 id、install 阶段是文件路径
 * （`YuanShen_Data/StreamingAssets/AssetBundles/blocks/00/03…`）。
 * 2.9.0 把这些原样塞进 dock 的胶囊按钮，46px 高的按钮被一段长路径撑破，
 * 文字溢出压到下面的卡片上（用户截图反馈的就是这个）。
 *
 * 所以这里按阶段给短句，进度用百分比 / 计数表示，路径只作为 tooltip 的细节。
 */
export const DOCK_UPDATE_PHASES = {
  start: '准备更新',
  version: '读取版本信息',
  manifest: '比对文件清单',
  download: '下载更新',
  install: '安装更新',
  patch: '打增量补丁',
  extract: '解压更新包',
  stage: '整理更新内容',
  commit: '写入游戏目录',
  link: '整理文件',
  verify: '校验文件',
  apply: '应用更新',
  // 下面这些是主进程一直在发、但这份白名单漏掉的阶段。漏了的表现是：事件到了、
  // 字节数也有，就因为查不到短语而落回「正在更新…」，用户以为卡死了。
  clean: '清理旧文件',
  scan: '扫描文件',
  pack: '下载更新包',
  ldiff: '修补增量补丁',
  overlay: '覆盖渠道文件',
  predownload: '使用预下载内容',
  delete: '清理多余文件',
  compare: '比对文件',
  done: '更新完成',
  error: '出错',
};

/** 把字节数写成「1.2 GB」这种，按钮上要用短形式。 */
export function shortBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[index]}`;
}

export function dockUpdateText(event) {
  const phase = String((event && event.phase) || '');
  const processed = Number(event && event.processed) || 0;
  const total = Number(event && event.total) || 0;
  const bytesDone = Number(event && event.bytesDone) || 0;
  const totalBytes = Number(event && event.totalBytes) || 0;
  const detail = String((event && event.current) || '');
  // 硬链接生成阶段：写盘速度是链接落盘（1.3GB/s 级），不是真下载——用户实测时
  // 以为「下完 103GB 还要去 WeGame 下载」，文案得说清楚这是「链接」不是「下载」。
  if (phase === 'link') {
    const scale = totalBytes > 1 ? `${shortBytes(bytesDone)} / ${shortBytes(totalBytes)}` : '';
    const percent = totalBytes > 1 ? Math.max(0, Math.min(99, Math.floor((bytesDone / totalBytes) * 100))) : 0;
    const label = percent ? `硬链接生成 ${percent}%` : '硬链接生成中';
    return { label: scale ? `${label} · ${scale}` : label, percent, detail, stats: scale };
  }
  if (phase === 'done') return { label: '更新完成', percent: 100, detail, stats: '' };

  /*
   * 有字节总量就用百分比（比「37/500 个文件」直观），没有就退到文件计数。
   *
   * 「覆盖了多少」按用户要求补在后面：进度条能看出比例，看不出绝对量 ——
   * 1.2 GB / 2.9 GB 才让人知道还要等多久。总量不知道时（比如扫清单阶段）不显示，
   * 绝不写成「0 B / 0 B」。
   */
  const percent =
    totalBytes > 1 ? Math.max(0, Math.min(99, Math.floor((bytesDone / totalBytes) * 100))) : 0;
  const scale = totalBytes > 1 ? `${shortBytes(bytesDone)} / ${shortBytes(totalBytes)}` : '';
  const verb = DOCK_UPDATE_PHASES[phase];
  let label = '';
  if (verb) {
    if (percent) label = `${verb} ${percent}%`;
    else if (total > 0 && processed > 0) label = `${verb} ${processed}/${total}`;
    else label = `${verb}…`;
    // 百分比有了才在后面带字节量；纯计数阶段（整理文件）已经有「4200/11300」了
    if (percent && scale) label = `${label} · ${scale}`;
  } else if (detail && detail.length <= 16 && !/[\\/]/.test(detail)) {
    // 不认识的阶段：只有短的、不像路径的文案才敢直接上按钮
    label = detail;
  }
  return { label: label || '正在更新…', percent, detail, stats: scale };
}

/*
 * ── 启动页统一进度面板 ───────────────────────────────────────────────────
 *
 * 用户 2026-11-11 的要求：不要任务坞、不要单独的下载列表、不要一堆弹窗，
 * 「都统一用面板」+「面板做到开始游戏按钮的上方」+「面板本身也是个按钮，
 * 点开就是本来那个详情过程窗口」。
 *
 * 数据流：主进程各条进度频道（sophon / predownload / endfield / link / repair）
 * → setTaskState() 归一成同一份 { gameId, kind, jobId, label, percent, stats, phase }
 * → updateTaskPanel() 就地改 DOM（不整页重绘，否则背景 <video> 会重启闪一下）。
 *
 * kind 决定点开面板时叫哪个详情窗口：
 *   update    → openGameUpdateModal   （「更新游戏」那条，走 predownload/endfield）
 *   link      → openLinkModal         （硬链接生成）
 *   download  → openGameDownloadModal （一键下载）
 *   sophon    → openSophonModal       （硬链接安装 / 渠道包）
 */
export function setTaskState(next) {
  const previous = state.task;
  if (!next) {
    if (!previous) return;
    state.task = null;
    updateTaskPanel();
    return;
  }
  state.task = { ...previous, ...next };
  updateTaskPanel();
}

/** 当前游戏正在跑的任务；没有就返回 null（面板整块不显示）。 */
export function taskStateForGame(gameId) {
  const task = state.task;
  if (!task) return null;
  if (gameId && task.gameId && task.gameId !== gameId) return null;
  return task;
}

/* ------------------------------------------------------------------ */
/* 「更新游戏」的按游戏状态                                             */
/*                                                                     */
/* 以前是 state.gameUpdate 一个全局槽，A 游戏更新中 B 游戏就点不动。     */
/* 下面四个访问器把「按 gameId 取/写/清」收敛到一处，避免以后又散开。    */
/* ------------------------------------------------------------------ */

/** 取某款游戏的更新状态；不传 gameId 时返回「任意一个正在进行中的」。 */
export function gameUpdateOf(gameId) {
  const all = state.gameUpdates || {};
  if (gameId) return all[gameId] || null;
  const keys = Object.keys(all);
  return keys.length ? all[keys[0]] : null;
}

/** 是否有任意一款游戏在更新（用于「更新游戏」按钮的整体忙碌态）。 */
export function hasAnyGameUpdate() {
  return Object.keys(state.gameUpdates || {}).length > 0;
}

/** 写入/更新某款游戏的更新状态（合并语义，和原来的 current.label = 一致）。 */
export function setGameUpdate(gameId, patch) {
  if (!gameId) return null;
  if (!state.gameUpdates) state.gameUpdates = {};
  const previous = state.gameUpdates[gameId] || {};
  const next = { ...previous, ...patch, gameId };
  state.gameUpdates[gameId] = next;
  return next;
}

/** 清掉某款游戏的更新状态；不传 gameId 时清空全部。 */
export function clearGameUpdate(gameId) {
  if (!state.gameUpdates) return;
  if (gameId) delete state.gameUpdates[gameId];
  else state.gameUpdates = {};
}

/** 进度事件 → 面板字段。四项来源字段不一样，只在这里做一次归一。 */
export function taskFromEvent(kind, event, extra) {
  const text = dockUpdateText(event);
  /*
   * 优先用主进程算好的 percent（progress-meter 按阶段分桶、滑动窗口算的，比这里再估一遍准）；
   * 它用 -1 表示「总量还不知道」，那种情况才退回 dockUpdateText 的估算。
   */
  const reported = Number(event && event.percent);
  const percent = Number.isFinite(reported) && reported >= 0 ? Math.min(100, reported) : text.percent;
  return {
    kind,
    ...(extra || {}),
    jobId: (event && event.jobId) || '',
    label: text.label,
    percent,
    stats: text.stats,
    detail: text.detail,
    phase: String((event && event.phase) || ''),
    // 三行子任务与整条任务的速度/剩余时间都由主进程算好（progress-meter 的 rows）
    rows: (event && event.rows) || null,
    bytesPerSec: Number(event && event.bytesPerSec) || 0,
    etaSeconds: Number(event && event.etaSeconds) || 0,
  };
}

/*
 * 三行子任务的图标与名字。
 *
 * 照 Starward 那版：下载 / 安装 / 校验各占一行，各自带「完成量 / 总量」与自己的速度。
 * 这三行的数据由主进程 progress-meter 按 phase 归好（见 electron/progress-meter.js
 * 的 ROW_OF_PHASE），渲染层只负责画，不重新算 —— 两边各算一遍必然对不上。
 */
export const TASK_ROW_META = [
  { key: 'download', icon: '↓', label: '下载' },
  { key: 'install', icon: '📦', label: '安装' },
  { key: 'verify', icon: '✓', label: '校验' },
];

/** 当前阶段对应哪一行高亮（进度条与速度只挂在这一行）。 */
export const TASK_PHASE_ROW = {
  download: 'download',
  ldiff: 'download',
  link: 'download',
  predownload: 'download',
  scan: 'download',
  compare: 'download',
  pack: 'download',
  install: 'install',
  patch: 'install',
  overlay: 'install',
  verify: 'verify',
};

/** 顶行那个「下载中 / 安装中 / 校验中 / 下载失败」。 */
export function taskPhaseTitle(phase) {
  /*
   * 失败 / 取消：任务已经不在推进，标题不能再写「进行中」——
   * 2026-12-07 实测面板上出现过「进行中 … 下载失败，点这里看原因」这种自相矛盾的一行。
   */
  if (phase === 'error') return '下载失败';
  if (phase === 'cancelled') return '已取消';
  const row = TASK_PHASE_ROW[String(phase || '')];
  if (row === 'download') return '下载中';
  if (row === 'install') return '安装中';
  if (row === 'verify') return '校验中';
  return '进行中';
}

/** 剩余时间写成 01:11:03 / 11:03；算不出来就返回空串，绝不显示 00:00。 */
export function taskEtaText(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (total <= 0) return '';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 一行子任务的 HTML；没有数据就返回空串（由调用方决定整块显不显示）。 */
export function taskRowMarkup(meta, row, activeKey) {
  if (!row) return '';
  const done = Number(row.done) || 0;
  const total = Number(row.total) || 0;
  if (!done && !total) return '';
  const speed = Number(row.bytesPerSec) || 0;
  const value = total > 0 ? `${shortBytes(done)} / ${shortBytes(total)}` : shortBytes(done);
  const active = meta.key === activeKey ? ' is-active' : '';
  // 速度只挂在正在走的那一行：三行同时显示速度会让人以为三条链路在并行跑
  const speedText = active && speed > 0 ? `${shortBytes(speed)}/s` : '';
  return `<span class="sdt-row${active}" data-row="${meta.key}">
        <span class="sdt-ico">${meta.icon}</span>
        <span class="sdt-rlabel">${meta.label}</span>
        <span class="sdt-value">${esc(value)}</span>
        <span class="sdt-speed">${esc(speedText)}</span>
      </span>`;
}

export function taskPanelMarkup(task) {
  const percent = Math.max(0, Math.min(100, Number(task.percent) || 0));
  const title = task.serverName || task.gameName || '';
  const activeKey = TASK_PHASE_ROW[String(task.phase || '')] || '';
  const rows = task.rows || {};
  const rowsHtml = TASK_ROW_META.map((meta) => taskRowMarkup(meta, rows[meta.key], activeKey))
    .filter(Boolean)
    .join('');
  const eta = taskEtaText(task.etaSeconds);
  // 没有三行数据时退回原来那行文字，保证「扫清单」这类没有字节的阶段也有话说
  const fallback = rowsHtml
    ? ''
    : `<span class="sdt-foot"><span class="sdt-label">${esc(task.label || '进行中…')}</span>${
        task.stats ? `<span class="sdt-stats">${esc(task.stats)}</span>` : ''
      }</span>`;
  return `<button class="start-dock-task" type="button" data-action="focus-task" title="点开看详细进度">
      <span class="sdt-head">
        <span class="sdt-kind">${esc(taskPhaseTitle(task.phase))}</span>
        ${title ? `<span class="sdt-title">${esc(title)}</span>` : ''}
        <span class="sdt-percent">${percent >= 100 ? '100' : percent.toFixed(1)}%</span>
        ${eta ? `<span class="sdt-eta">⏱ ${esc(eta)}</span>` : ''}
      </span>
      ${rowsHtml ? `<span class="sdt-rows">${rowsHtml}</span>` : ''}
      <span class="sdt-bar"><span class="sdt-fill" style="width:${percent}%"></span></span>
      ${fallback}
    </button>`;
}

/**
 * 把面板画进 #start-dock-task-host。
 *
 * 每次进度事件都会调到这里，所以只碰这一个子节点；没有宿主（不在启动页）就直接返回。
 * 任务从无到有 / 换了阶段行数变了时改整块 innerHTML，其余时候只改数字与宽度。
 */
export function updateTaskPanel() {
  const host = document.querySelector('#start-dock-task-host');
  if (!host) return;
  const gameId = host.dataset.game || '';
  const task = taskStateForGame(gameId);
  if (!task) {
    if (host.innerHTML) host.innerHTML = '';
    host.dataset.kind = '';
    return;
  }
  const percent = Math.max(0, Math.min(100, Number(task.percent) || 0));
  const button = host.querySelector('.start-dock-task');
  const activeKey = TASK_PHASE_ROW[String(task.phase || '')] || '';
  const rows = task.rows || {};
  // 行数会随阶段增减（刚开始只有下载行，收尾才有校验行），签名一变就整块重画
  const signature = `${task.kind}|${Object.keys(rows)
    .sort()
    .map((key) => `${key}:${rows[key].total > 0 ? 1 : 0}`)
    .join(',')}`;
  if (!button || host.dataset.signature !== signature) {
    host.dataset.kind = task.kind || '';
    host.dataset.signature = signature;
    host.innerHTML = taskPanelMarkup(task);
    return;
  }
  const fill = button.querySelector('.sdt-fill');
  if (fill) fill.style.width = `${percent}%`;
  const percentEl = button.querySelector('.sdt-percent');
  if (percentEl) percentEl.textContent = `${percent >= 100 ? '100' : percent.toFixed(1)}%`;
  const kindEl = button.querySelector('.sdt-kind');
  if (kindEl) kindEl.textContent = taskPhaseTitle(task.phase);
  const etaEl = button.querySelector('.sdt-eta');
  const eta = taskEtaText(task.etaSeconds);
  if (etaEl) {
    if (eta) etaEl.textContent = `⏱ ${eta}`;
    else etaEl.remove();
  } else if (eta) {
    const head = button.querySelector('.sdt-head');
    if (head) head.insertAdjacentHTML('beforeend', `<span class="sdt-eta">⏱ ${esc(eta)}</span>`);
  }
  // 三行：只改文字与高亮，不重建 DOM
  TASK_ROW_META.forEach((meta) => {
    const row = rows[meta.key];
    const rowEl = button.querySelector(`.sdt-row[data-row="${meta.key}"]`);
    if (!rowEl || !row) return;
    const done = Number(row.done) || 0;
    const total = Number(row.total) || 0;
    const valueEl = rowEl.querySelector('.sdt-value');
    if (valueEl) valueEl.textContent = total > 0 ? `${shortBytes(done)} / ${shortBytes(total)}` : shortBytes(done);
    const active = meta.key === activeKey;
    rowEl.classList.toggle('is-active', active);
    const speed = Number(row.bytesPerSec) || 0;
    const speedEl = rowEl.querySelector('.sdt-speed');
    if (speedEl) speedEl.textContent = active && speed > 0 ? `${shortBytes(speed)}/s` : '';
  });
  const labelEl = button.querySelector('.sdt-label');
  if (labelEl) labelEl.textContent = task.label || '进行中…';
  const statsEl = button.querySelector('.sdt-stats');
  if (statsEl) {
    if (task.stats) statsEl.textContent = task.stats;
    else statsEl.remove();
  }
}

/** 点面板：按任务类型叫出对应的详情窗口（不新做一套界面）。 */
export function openTaskDetail() {
  const task = state.task;
  if (!task) return;
  const gameId = task.gameId || '';
  try {
    /*
     * 先看有没有「已经收起来、原样存着」的任务窗口。
     *
     * 报错后关窗 / 最小化时，那块 DOM 是整块拔下来存着的（进度条、错误详情、
     * 「重新开始」按钮都还在）。直接新建一个窗口会把它重建成初始状态 ——
     * 用户点回来看到的是干净的「开始下载」，出错信息反而没了。
     * 这里优先把它照原样挂回去。
     */
    if (typeof restoreTaskModal === 'function' && restoreTaskModal()) return;
    if (task.kind === 'link') {
      if (typeof openLinkModal === 'function') openLinkModal(gameId);
      return;
    }
    if (task.kind === 'download') {
      if (typeof openGameDownloadModal === 'function') openGameDownloadModal(gameId);
      return;
    }
    if (task.kind === 'sophon') {
      if (typeof openSophonModal === 'function' && task.serverId) {
        openSophonModal(gameId, task.serverId, task.mode || 'prepare', { focus: true });
        return;
      }
    }
    if (typeof openGameUpdateModal === 'function') openGameUpdateModal(gameId);
  } catch (error) {
    toast(humanError(error), 'error');
  }
}

/** 启动页当前显示的那款游戏（进度事件没带 gameId 时用它兜底）。 */
export function currentDockGameId() {
  if (state.startGameId) return state.startGameId;
  const active = (state.games || []).find((game) => game.installed);
  return active ? active.id : '';
}

/** 进度事件里没带 gameId 时，按服务器名反查是哪款游戏。 */
export function gameIdForServerName(serverName) {
  if (!serverName) return '';
  const game = (state.games || []).find(
    (item) => Array.isArray(item.servers) && item.servers.some((server) => server && server.name === serverName)
  );
  return game ? game.id : '';
}

export function relativeDate(iso) {
  if (!iso) return '尚未启动';
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return '尚未启动';
  const diff = Date.now() - value.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 48 * 60 * 60 * 1000) return '昨天';
  return `${value.getMonth() + 1} 月 ${value.getDate()} 日`;
}

export function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || '');
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** 截图列表用的紧凑时间：今天只显示时分，其余显示月-日 时:分。 */
export function formatShotTime(value) {
  const date = new Date(Number(value) || 0);
  if (Number.isNaN(date.getTime()) || !Number(value)) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameDay ? `今天 ${time}` : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

export function formatPlaytime(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return total > 0 ? `${total} 秒` : '0 分钟';
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 100) return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

export function homeMood() {
  const hour = new Date().getHours();
  if (hour < 5) {
    return {
      greeting: '夜深了',
      sub: '后台的灯还亮着，最后一场戏，留给还不想睡的你。',
      kicker: '散场之后',
      title: '灯火还未谢幕',
      desc: '深夜的舞台安静下来，只剩未读完的剧目。想再演一场，或把故事留到晨光里，都由你。',
    };
  }
  if (hour < 11) {
    return {
      greeting: '早上好',
      sub: '晨光落进后台，今天的第一幕，想从哪个世界开始？',
      kicker: '晨间场',
      title: '新的一幕，正在开场',
      desc: '把昨夜的余韵收进后台，替今天挑一个合适的开场。',
    };
  }
  if (hour < 14) {
    return {
      greeting: '中午好',
      sub: '午间的幕间休息，刚好够一场短途冒险。',
      kicker: '午间幕间',
      title: '幕间小憩',
      desc: '灯光暂歇，茶还温着。挑一幕不用赶时间的剧情，当作今天的间奏。',
    };
  }
  if (hour < 18) {
    return {
      greeting: '下午好',
      sub: '日影偏西，后台的剧目单还停在昨天那一页。',
      kicker: '午后场',
      title: '把下午交给下一幕',
      desc: '阳光慢下来，正好续上未完的故事。',
    };
  }
  return {
    greeting: '晚上好',
    sub: '今晚的舞台，想从哪里开幕？帷幕拉开之前，先选好你的剧目。',
    kicker: '今夜舞台',
    title: '帷幕已经拉开',
    desc: '把喜欢的游戏放在同一个书架，把不同服务器收进同一座后台。今晚想从哪里开幕，由你决定。',
  };
}

export function initial(name) {
  const text = String(name || '').trim();
  return text ? Array.from(text)[0] : '花';
}

export function avatarContent(settings) {
  const name = settings.profileName || '大小姐';
  if (settings.avatar) {
    const url = toFileUrl(settings.avatar);
    if (url) return `<img src="${esc(url)}" alt="" />`;
  }
  return esc(initial(name));
}

/*
 * userData 下的相对路径 → 可加载的 URL。
 *
 * 页面源可能有两种（见 electron/main.js 的 createWindow）：
 *   · hxl-app://（ES Module 版，默认）
 *   · file://（HXL_LEGACY_SCRIPTS=1 回退经典脚本）
 * 页面在 hxl-app:// 下时，file:// 资源会被 Chromium 拒绝
 * （Not allowed to load local resource），所以要改走 hxl-data:// 协议。
 * 这里按当前页面源自动选择，两个版本共用同一份代码。
 */
export function toFileUrl(relative) {
  if (!relative) return null;
  if (/^(data:|https?:|file:|hxl-data:)/i.test(relative)) return relative;
  const base = String(state.app.userData || '').replace(/\\/g, '/');
  if (!base) return null;
  const encoded = encodeURI(`${base}/${relative}`);
  if (location.protocol === 'hxl-app:') return `hxl-data://local/${encoded.replace(/^\/+/, '')}`;
  return `file:///${encoded}`;
}

export function humanError(error) {
  const text = String(error && error.message ? error.message : error || '操作失败')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '');
  /*
   * ★ 2026-12-07 用户报「下载过程中报错：下载失败，error」。
   *
   * 那句「error」不是我们写的文案 —— 它是**主进程抛出来的错误本身就叫 error**。
   * 这类裸值有三个来源，以前一个都没兜住，于是原样贴到界面上了：
   *   · 某些底层库/网络栈 reject 一个字符串 'error'；
   *   · `String(error)` 对一个没有 message 的异常求值；
   *   · IPC 序列化后 message 变成空串，只剩兜底字面量。
   * 用户看到「下载失败：error」等于什么信息都没有，既不知道能不能重试，
   * 也不知道该改什么 —— 这种报错比不报还糟。
   *
   * 兜底原则：**宁可给出可执行的下一步，也不把内部标记当文案**。
   */
  const BARE = /^(error|failed|failure|unknown|undefined|null|object|null\s*undefined|\[object\s*object\]|操作失败)$/i;
  if (!text.trim() || BARE.test(text.trim())) {
    return '操作没有完成，但系统没有给出具体原因（常见是网络中断、磁盘写不进去，或文件被杀毒软件占用）。请先确认网络和磁盘空间后再试一次；仍然失败可以到「设置 → 导出诊断」把日志发给我们。';
  }
  /*
   * Windows 上最常见的几种失败，系统给的是英文原文，比如
   * 「EPERM: operation not permitted, rmdir 'E:\...\Service Worker'」——
   * 用户看不懂，也不知道该关掉什么。这里翻成人话，顺带把路径带出来。
   */
  const at = (text.match(/'(?:[A-Za-z]:\\|\\\\)[^']+'/) || [])[0] || '';
  /*
   * EPERM / EBUSY 不再一律说成「被占用」。
   *
   * Windows 上「文件被别的进程打开」和「ACL 里没有 DELETE 权限」在 Node 里
   * 报的都是 EPERM（errno -4048），错误码、syscall 都分不出来 —— 真正区分要靠
   * 主进程主动探测。2026-11-11 就有用户因为这条文案，把所有程序都关掉了还是
   * 更新不了（实际是游戏目录里的文件普通权限删不掉）。
   *
   * 所以这里把两种可能都摆出来，按「先关程序、再提权限」的顺序让用户试。
   * 更新链路另外加了写权限预检，会在动手前就直接问要不要以管理员身份重开。
   */
  if (/\bEPERM\b|\bEBUSY\b/.test(text)) {
    return `文件删不掉或改不动${at ? `：${at}` : ''}。 可能是游戏或更新器还开着（托盘里也退掉、杀毒软件在扫描的话也等它跑完），也可能是这个目录不让普通权限写入 —— 完全退出后还不行，就用管理员身份重新打开启动器再试一次。`;
  }
  if (/\bENOSPC\b/.test(text)) return '磁盘空间不足，清理一些空间后再试。';
  if (/\bEACCES\b/.test(text)) {
    return `没有权限写入${at ? `：${at}` : ''}。换一个目录，或用管理员身份运行启动器。`;
  }
  /*
   * 连接被重置：Node socket 层抛的是 read ECONNRESET 这种英文原文，用户看不懂，
   * 而且它几乎只发生在访问国际服清单接口时。翻成人话并直接给出可操作指引。
   */
  if (/\bECONNRESET\b|\bENETRESET\b|socket hang up|连接被重置|连接已被重置/i.test(text)) {
    return '网络连接被重置（连接中断）。读取国际服官方清单时容易被掐断：请确认加速器/代理覆盖了 sg-hyp-api.hoyoverse.com 与 sg-downloader-api.hoyoverse.com 两个域名，或换个节点、关闭加速器改直连后再试。';
  }
  /*
   * ABORTED / ERR_ABORTED 不是用户能理解的词——它是「请求被 signal 掐断」的内部
   * 标记。主进程已经改成本身就抛人话，这里再兜一道：老版本残留、Chromium 自己
   * 报的 net::ERR_ABORTED 都还会走到这。
   */
  const ABORT_HINT = '请求被中断（网络超时或已取消）';
  return text
    .replace(/\bnet::ERR_ABORTED\b/gi, ABORT_HINT)
    .replace(/\bERR_ABORTED\b/gi, ABORT_HINT)
    .replace(/\bABORTED\b/g, ABORT_HINT);
}

export function activeDownloads() {
  return state.downloads.filter((d) => d.status === 'downloading' || d.status === 'queued');
}

export function sortedGames() {
  const games = [...state.games];
  const mode = state.sort;
  games.sort((a, b) => {
    if (mode === 'name') return a.name.localeCompare(b.name, 'zh-Hans-CN');
    if (mode === 'added') return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    const aTime = new Date(a.lastPlayed || a.createdAt || 0).getTime();
    const bTime = new Date(b.lastPlayed || b.createdAt || 0).getTime();
    return bTime - aTime;
  });
  return games;
}

export function filteredGames() {
  const query = state.search.trim().toLowerCase();
  return sortedGames().filter((game) => {
    if (state.filter === 'favorite' && !game.favorite) return false;
    if (state.filter === 'installed' && !game.installed) return false;
    if (state.filter === 'demo' && !game.demo) return false;
    if (!query) return true;
    const haystack = [game.name, game.subtitle, game.description, game.version, game.versionName, ...(game.tags || [])]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}

/* chrome & routing（设置应用 / updateChrome / 启动页抽屉 / navigate /
 * 启动页动态背景 / render 主循环）已拆到 views/chrome.js（第 4 批）。 */
/* home + 启动页（首页卡片 / 启动页背景 / 启动页服务器面板 / 切服引导 /
 * 启动页视频状态 / homeView / startView）已拆到 views/home.js（第 5 批）。 */
/* library（游戏库骨架 / 卡片 / 筛选结果 / 快捷面板）已拆到
 * views/library.js（第 6 批）。 */
/* servers（服务器状态与卡片 / 切服 / 启动 / 预下载 / 终末地通道 / 修游戏）
 * 已拆到 views/servers.js（第 7 批）。 */
/* ------------------------------------------------------------------ */
/* gacha                                                               */
/* ------------------------------------------------------------------ */

/* gacha（固定游戏表 / 选择 / 稀有度与保底标签 / 卡片组件 / 整页 / 导入与同步弹窗 /
 * 刷新定时器）已拆到 views/gacha.js（第 8 批）。 */

/* ------------------------------------------------------------------ */
/* karaoke request queue                                               */
/* ------------------------------------------------------------------ */

/* karaoke request queue（点歌队列 / 播放模式 / 音质档位 / 播不动跳下一首 / 进度记忆 /
 * 迷你播放器 / 歌词区 / 直播间点歌）已拆到 views/song.js（第 9 批）。 */

/* 音乐 · 歌单广场 / 我的歌单同步与缓存 / 歌单播放 / 直播间点歌 / 音质档位
 * 已拆到 views/song-playlist.js（第 10 批）。 */

/* 音乐 · 导入/添加弹窗 / 音乐源与播放设置 / 直播间面板 / 点歌台与音乐页视图 /
 * 歌单卡片与榜单面板 已拆到 views/song-view.js（第 11 批）。 */

/* gacha（分类标签 / 头像 / 抽卡格 / 池卡片 / 概览）已拆到 views/gacha.js（第 8 批）。 */

/* downloads（下载任务队列）+ NTE 渠道资源补齐链路（预下载窗 / 抓包状态 / 同步面板）
 * + 终末地打包弹窗 已拆到 views/downloads.js（第 12 批）。 */

/* tools（能力注册表 / 米游社·HoYoLAB 登录 / 截图管理 / 插件 / 画质配置 / 工具页 /
 * 战绩页）+ news（动态页）+ official announcements（官方公告）
 * 已拆到 views/tools.js（第 13 批）。 */

/* settings（开关组件 / 设置回显 / 界面缩放 / 主题与强调色候选值 /
 * 设置页分组与整页渲染）已拆到 views/settings.js（第 14 批）。 */

/* view bindings（封面兜底 / 整页事件绑定）已拆到 views/bindings.js（第 15 批）。 */

/* actions（toggleFavorite / handleAction 全站 data-action 分发）
 * 已拆到 views/actions.js（第 15 批）。 */

/* modals（弹窗外壳 / 游戏与服务器弹窗 / 下载与 Sophon 差异更新窗 /
 * 任务坞 / 链接与动态详情）已拆到 views/modals.js（第 16 批）。 */

/* toasts & state subscription（提示条 / 下载行局部补丁 / 状态回推合并）
 * 已拆到 views/toasts.js（第 17 批）。 */

/* ------------------------------------------------------------------ */
/* global events & boot                                                */
/* ------------------------------------------------------------------ */

// 封面图挂掉时整块收掉，别留一个破图标（CSP 禁止内联 onerror，只能捕获阶段监听）。
document.addEventListener(
  'error',
  (event) => {
    const img = event.target;
    if (!img || img.tagName !== 'IMG') return;
    const figure = img.closest('.news-figure');
    if (figure) figure.remove();
  },
  true,
);

/* 点歌台音源文件导入：<input type="file"> 的 change 不走点击委托，
 * 而且整页重绘会把这个 input 换掉，所以挂在 document 上按 id 认。 */
document.addEventListener('change', async (event) => {
  const picker = event.target;
  if (!picker || picker.id !== 'music-source-file') return;
  const file = picker.files && picker.files[0];
  if (!file) return;
  const text = await musicSourceFileText(file).catch(() => '');
  picker.value = '';
  if (!text) {
    toast('这个文件读不出内容', 'error');
    return;
  }
  await importMusicSource({ text, name: file.name });
});

/* 点击涟漪：跟随指针的一层径向高光，圆角跟随宿主，不会溢到按钮外面。
 * 只在少数「扁平、纯色、有明确边界」的控件上用；卡片类自带 hover 抬升，不叠这一层。 */
export const TAP_FLASH_HOSTS =
  '.btn, .btn-primary, .btn-ghost, .btn-quiet, .btn-danger, .mini-chip, .chip, .segmented button, .fx-chip, .tg-rail-item';

export function spawnTapFlash(element, event) {
  if (!element || !element.matches(TAP_FLASH_HOSTS)) return;
  if (element.dataset.noRipple !== undefined) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rect = element.getBoundingClientRect();
  if (rect.width < 12 || rect.height < 12) return;
  const node = document.createElement('span');
  node.className = 'tap-flash';
  const x = event && typeof event.clientX === 'number' ? event.clientX - rect.left : rect.width / 2;
  const y = event && typeof event.clientY === 'number' ? event.clientY - rect.top : rect.height / 2;
  node.style.setProperty('--tap-x', `${Math.round(x)}px`);
  node.style.setProperty('--tap-y', `${Math.round(y)}px`);
  element.appendChild(node);
  window.setTimeout(() => node.remove(), 460);
}

/* 按下就出声、出光：等 click（松手）才反馈，手感会慢半拍。
 * 键盘激活没有 pointerdown，靠 click 里 detail===0 兜底。 */
document.addEventListener(
  'pointerdown',
  (event) => {
    if (event.button !== 0) return;
    const element = event.target.closest('button, [data-nav], [data-action]');
    if (!element || element.disabled) return;
    if (element.dataset.noSound !== undefined || element.dataset.sound === 'off') return;
    playUiSound(uiSoundKindFor(element));
    spawnTapFlash(element, event);
  },
  true,
);

document.addEventListener('click', async (event) => {
  /*
   * 双击的第二下空转，交给下面的 dblclick 委托。
   *
   * 不挡的话，双击歌曲行会先在第一次 click 里跑一遍「加入队列」，
   * 第二次 click 再跑一遍 —— 两路异步各自解析同一首歌，正是队列里
   * 冒出重复条目的老问题。detail === 0 是键盘激活（Enter / Space），
   * 没有第二下，照常往下走。
   */
  if (event.detail >= 2) return;

  const feedback = event.target.closest('button, [data-nav], [data-action]');
  if (
    feedback &&
    !feedback.disabled &&
    feedback.dataset.noSound === undefined &&
    feedback.dataset.sound !== 'off'
  ) {
    // 键盘（Enter / Space）激活的点击 detail 为 0，没有 pointerdown，这里补一次
    if (event.detail === 0) {
      playUiSound(uiSoundKindFor(feedback));
      spawnTapFlash(feedback, null);
    }
  }

  const close = event.target.closest('[data-close]');
  if (close) {
    closeModal();
    return;
  }

  /* 点在下拉外面就把它收起来 */
  if (!event.target.closest('.song-pop')) closeSongPops();

  /* 音效小窗口：点面板外或点开面板的按钮以外的地方就收起 */
  if (
    document.querySelector('#fx-pop') &&
    !event.target.closest('#fx-pop') &&
    !event.target.closest('[data-action="open-audio-fx"]')
  ) {
    closeFxPop();
  }

  /* 启动页背景面板：点在工具区之外就收起 */
  if (state.bgPanelOpen && !event.target.closest('.start-video-tools')) closeBgPanel();

  /*
   * 启动页唤出的侧栏：点在侧栏和菜单按钮之外的任意位置就收回。
   *
   * 「启动页菜单键固定」开着时例外（2026-11-26 用户反馈）：
   * 固定 = 真正钉住，点启动页空白处不该收回，只有
   * 返回箭头 / 侧栏「收起侧栏」/ Esc / 离开启动页 才收。
   * 否则那颗键「固定」了却一碰画面就整体收回，看着就是「没固定」。
   */
  if (
    state.startNavOpen &&
    state.settings?.startNavPinMenu !== true &&
    !event.target.closest('.sidebar') &&
    !event.target.closest('.chrome-menu') &&
    /*
     * 浮层「收回」键也是菜单键的一种：不加这一条，点它会先被这里判成「点外面」
     * 收一次、再走 handleAction 的 toggle 又打开一次 —— 结果就是点了没反应。
     */
    !event.target.closest('.start-nav-pin-btn')
  ) {
    setStartNavOpen(false).catch(() => {});
  }

  const nav = event.target.closest('[data-nav]');
  if (nav) {
    /*
     * 「工具」现在只是一条普通导航：侧栏不再挂子项，
     * 点了直接进工具页（工具页自己是左导航 + 右侧面板）。
     */
    if (nav.dataset.action === 'nav-tools-toggle') {
      state.navToolsOpen = false;
      syncNavToolsOpen();
      navigate('tools');
      return;
    }
    /*
     * 侧栏「工具」子项里，战绩类都指向同一个 record 页，
     * 靠 data-feature 区分具体看哪个功能 —— 只传 route 的话会永远停在便笺。
     */
    const navRoute = nav.dataset.nav;
    const navFeature = nav.dataset.feature || '';
    if (navRoute === 'record' && navFeature) {
      navigate('record', { feature: navFeature });
    } else {
      navigate(navRoute);
    }
    // 从工具子项跳走时把分组收起来，省得占着侧栏
    if (nav.classList.contains('nav-sub-item')) {
      state.navToolsOpen = false;
      syncNavToolsOpen();
    }
    return;
  }

  const actionElement = event.target.closest('[data-action]');
  if (!actionElement) return;
  event.preventDefault();
  const { action, id } = actionElement.dataset;
  if (!action || actionElement.disabled) return;
  /*
   * 下拉框不算「点一下就执行」的按钮。
   *
   * select 也带 data-action="graphics-set"，如果在这里同步执行，
   * 用户只是点开看看有哪些档位就会被写一次；选完选项再触发 change 又写一次，
   * 于是「点开切一次、选完再切一次」，弹出两条提示。
   * 下拉统一交给下面的 change 委托处理。
   */
  if (actionElement.tagName === 'SELECT') return;
  // 数字输入框同理：点进去只是想改数字，写入交给失焦 / 回车那条路径
  if (actionElement.tagName === 'INPUT') return;
  try {
    await handleAction(action, id, actionElement, event);
  } catch (error) {
    toast(humanError(error), 'error');
  }
});

/*
 * 双击歌曲行 = 直接从这首开始播。
 *
 * 搜索行单击只是「加入队列」，不出声 —— 用户很自然会再点一下想让它响，
 * 以前第二下又照原样插一条，队列里就堆了同一首歌好几个副本。
 * 现在第二下（dblclick）走这里：入队统一交给 addChartSongToQueue，
 * 它自带判重，命中时返回队列里**已有的那条** entry，所以反复双击
 * 只会跳到那一条开始播，不会再长出新条目。
 *
 * 队列行（song-select）故意不纳入：单击本来就播，而且第一次 click
 * 就整页重绘，节点被换掉之后 dblclick 不会再冒泡到 document。
 *
 * chart-to-netease 单击已经是「从这首开始连播整条榜单」，这里只补
 * 播放语义；my-playlist-song 单击走 playPlaylistFromIndex 会续排整张
 * 歌单，双击时按同一套 origin/from/insertAt 入队，落点与它保持一致。
 */
export function songRowPlayTarget(action, element) {
  const index = Number(element.dataset.index) || 0;

  if (action === 'song-search-add') {
    const song = state.songSearch.list?.[index];
    return song ? { song, options: { silent: true } } : null;
  }

  if (action === 'my-playlist-song') {
    const detail = state.myPlaylists.detail;
    const song = (detail?.songs || [])[index];
    if (!song || !detail) return null;
    /*
     * 插入点与 playPlaylistFromIndex 用同一套算法：已经有这张歌单的连续一段
     * 就接在段末，还没有就插在当前这首之后。origin/from 也必须一致，
     * 否则会插成一条 origin 不同的副本，歌单那一段里找不到它。
     */
    const fromName = detail.name || '歌单';
    /*
     * 双击这条路也得先摘掉「别的歌单」的残留，否则它会绕开
     * playPlaylistFromIndex 里的同一道清理，把几张歌单叠在一起
     * （用户报的「播放列表 2164 首 > 歌单本身 1944 首」就是这么攒出来的）。
     * 清理必须在算 block 之前做，不然段边界还是旧的。
     */
    pruneOtherPlaylistBlocks(fromName);
    const block = playlistBlockRange(fromName);
    const insertAt =
      block.start >= 0 ? block.end : Math.min(state.songs.length, (Number(state.songIndex) || 0) + 1);
    return {
      song,
      options: {
        silent: true,
        platform: element.dataset.platform || detail.platform || '',
        origin: 'playlist',
        from: fromName,
        insertAt,
      },
    };
  }

  if (action === 'chart-to-netease') {
    const song = (state.charts.detail?.songs || [])[index];
    if (!song) return null;
    const chartPlatform =
      state.charts.platform && state.charts.platform !== 'all'
        ? state.charts.platform
        : state.charts.detail?.platform || element.dataset.platform || '';
    return { song, options: { silent: true, platform: song.platform || chartPlatform } };
  }

  return null;
}

document.addEventListener('dblclick', async (event) => {
  const element = event.target.closest('[data-action]');
  if (!element) return;
  const row = songRowPlayTarget(element.dataset.action || '', element);
  if (!row) return;
  event.preventDefault();
  try {
    /*
     * 第一下 click 可能还在解析同一首（搜索行的 class 忙锁不会拦事件），
     * addChartSongToQueue 里的 in-flight 合并会让这里拿到同一个 Promise，
     * 结果是同一条 entry —— 不会播成两条。
     */
    const entry = await addChartSongToQueue(row.song, row.options);
    if (!entry) {
      toast(`「${row.song.title || '这首'}」暂时找不到可播放版本`, 'info');
      return;
    }
    const at = state.songs.indexOf(entry);
    if (at < 0) return;
    state.songIndex = at;
    /*
     * 这里不再弹「正在播放」：第一下 click 的 handleAction 已经提示过
     * 「已加入 / 队列里已有这首」，再补一条只会叠成两层 toast。
     * 播放条切过去、声音起来本身就是反馈。
     */
    await playSongAt(at, { preserveScroll: true });
  } catch (error) {
    toast(humanError(error), 'error');
  }
});

/*
 * 画质页的下拉与数字框。
 *
 * 全部走一个委托监听：下拉在 change 时立刻写入，数字框按回车或失焦才写入，
 * 免得每敲一个字符就打一次注册表。
 */
document.addEventListener('change', (event) => {
  const target = event.target;
  if (!target || target.dataset?.action !== 'graphics-set') return;
  if (target.tagName !== 'SELECT') return;
  handleAction('graphics-set', undefined, target, event).catch((error) => {
    toast(humanError(error), 'error');
  });
});

document.addEventListener(
  'blur',
  (event) => {
    const target = event.target;
    if (!target || target.dataset?.action !== 'graphics-set') return;
    if (target.tagName !== 'INPUT' || target.type !== 'number') return;
    if (target.dataset.manual !== '1') return;
    const changed = String(target.value) !== String(target.defaultValue);
    if (!changed) return;
    handleAction('graphics-set', undefined, target, event).catch((error) => {
      toast(humanError(error), 'error');
    });
  },
  true
);

document.addEventListener(
  'error',
  (event) => {
    const video = event.target.closest?.('video[data-start-video]');
    if (video) video.remove();
  },
  true
);

document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target && target.dataset?.action === 'graphics-set' && target.tagName === 'INPUT' && event.key === 'Enter') {
    event.preventDefault();
    handleAction('graphics-set', undefined, target, event).catch((error) => {
      toast(humanError(error), 'error');
    });
    return;
  }
  if (event.key === 'Escape' && dom.modalRoot.childElementCount) {
    closeModal();
  }
  /* Esc：启动页上先收服务器弹层，再收侧栏；侧栏没收起时就回主界面（原返回键的承诺） */
  if (event.key === 'Escape' && !dom.modalRoot.childElementCount && !event.target.closest?.('input, textarea, select')) {
    if (state.route === 'start' && state.startServerMenu) {
      closeStartServerMenu();
    } else if (state.route === 'start' && state.startNavOpen) {
      setStartNavOpen(false).catch(() => {});
    } else if (state.route === 'start') {
      navigate('home');
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n' && !dom.modalRoot.childElementCount) {
    event.preventDefault();
    openGameModal();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    if (state.route === 'library') {
      event.preventDefault();
      const search = document.querySelector('#game-search');
      if (search) search.focus();
    }
  }
  // Ctrl + 加号 / 减号 / 0：像浏览器一样快速缩放界面
  if (event.ctrlKey || event.metaKey) {
    const key = event.key;
    if (key === '+' || key === '=') {
      event.preventDefault();
      stepUiScale(1);
    } else if (key === '-' || key === '_') {
      event.preventDefault();
      stepUiScale(-1);
    } else if (key === '0') {
      event.preventDefault();
      setUiScale(100);
    }
  }
});

/* 侧栏底部「头像 + 名字」打开账号中心；左上角品牌图标才进启动页（走 data-nav）。 */
document.querySelector('#profile-btn').addEventListener('click', () => {
  if (typeof openAccountCenter === 'function') openAccountCenter();
  else navigate('settings');
});


/* 左上角品牌那块是 <div>，键盘也要能触发，补一下回车 / 空格 */
document.querySelector('.brand[data-nav]')?.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  navigate(event.currentTarget.dataset.nav);
});

/*
 * 品牌图标两种行为共存：
 *   按住拖动 → 移动窗口（它已经从 app-region: drag 改成 no-drag）
 *   单击     → 进启动页
 * 位移超过 5px 就算拖动，并吃掉紧随其后的那次 click，拖完不会顺带跳页。
 */
export function setupBrandDrag() {
  const brand = document.querySelector('.brand[data-nav]');
  if (!brand) return;
  let drag = null;
  brand.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    drag = {
      x: event.screenX,
      y: event.screenY,
      lx: event.screenX,
      ly: event.screenY,
      moved: false,
    };
    try {
      brand.setPointerCapture(event.pointerId);
    } catch {
      /* 指针捕获失败不影响拖动 */
    }
  });
  brand.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const totalX = event.screenX - drag.x;
    const totalY = event.screenY - drag.y;
    if (!drag.moved && Math.abs(totalX) < 5 && Math.abs(totalY) < 5) return;
    drag.moved = true;
    const dx = event.screenX - drag.lx;
    const dy = event.screenY - drag.ly;
    drag.lx = event.screenX;
    drag.ly = event.screenY;
    if (dx || dy) api.moveWindowBy(dx, dy);
  });
  const finish = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      brand.dataset.justDragged = '1';
      setTimeout(() => {
        delete brand.dataset.justDragged;
      }, 80);
    }
  };
  brand.addEventListener('pointerup', finish);
  brand.addEventListener('pointercancel', finish);
  brand.addEventListener(
    'click',
    (event) => {
      if (!brand.dataset.justDragged) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

setupBrandDrag();

export const media = window.matchMedia('(prefers-color-scheme: light)');
media.addEventListener('change', () => {
  if ((state.settings.theme || 'dark') === 'system') applySettings();
});

/**
 * 首次启动的隐私说明（只弹一次）。
 *
 * 目的不是让用户重读一遍 PRIVACY.md，而是让「我知道这程序在本地处理我的账号凭据」
 * 这件事有一次明确的确认动作——个保法要求的告知义务，落到交互上就是这个。
 * 点「我知道了」或关掉都算确认（不阻断使用），之后不再弹。
 */
/**
 * 「要不要用管理员权限启动」的主动询问框（2026-11-25 加）。
 *
 * 为什么要有这个框：
 *   终末地的启动授权由官方启动器把关，而官方启动器（Games.exe）的清单是
 *   requireAdministrator。启动器自己不是管理员时，整条自动启动链路会退化成
 *   「把官方启动器打开、让用户自己点」——用户看到的就是「怎么又弹启动器」。
 *
 *   以前的做法是**默默尝试提权**：只在设置里有个开关，从来不问。
 *   用户的真实诉求（原话）：「你有做弹提示来让用户确认点击开启管理员权限吗？
 *   用户一直不愿意开，你下次还提醒咋办？要不要弄个确认后，就不再显示，
 *   然后就是不愿意的话，也多个按钮选择以后不再提醒」。
 *
 * 所以三个出口，各自对应一个持久化字段：
 *   · 「开启」        → alwaysAdmin = true，重启后以管理员运行
 *   · 「这次先不用」  → 只关掉弹窗，下次启动还能再问（elevationAsked 不动）
 *   · 「以后不再提醒」→ elevationDontAsk = true，之后不再自动弹，只在设置里手动开
 *
 * 只在「确实需要、且没问过、且没被叫停」时才弹：
 *   · 已经是管理员 → 不弹
 *   · 用户已经开了开关 → 不弹
 *   · 用户点了「不再提醒」→ 不弹
 */
/**
 * 只在「真的要启动游戏、且确实需要提权」时问一次。
 *
 * 三个前置条件全部满足才弹，避免烦人：
 *   · 当前不是管理员（是就别问）
 *   · 用户没开过「总是以管理员身份运行」
 *   · 用户没点过「以后不再提醒」
 * 调用方保证只对终末地这类必须提权的游戏调它。
 *
 * @returns {Promise<boolean>} 用户是否当场选了「开启」
 */
export function maybeAskElevationForGame() {
  return new Promise((resolve) => {
    const settings = state.settings || {};
    if (state.app && state.app.elevated) return resolve(true);
    if (settings.alwaysAdmin) return resolve(true);
    if (settings.elevationDontAsk) return resolve(false);
    confirmElevation(resolve);
  });
}

export function confirmElevation(done) {
  openModal(
    `<div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><h2>让游戏启动更顺？</h2></div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <p>终末地只能由<strong>鹰角官方启动器</strong>授权启动，而它<strong>必须管理员权限</strong>。</p>
          <div class="elev-compare">
            <div class="elev-row elev-on">
              <span class="elev-tag">开启</span>
              <p>点一下直接进游戏，官方启动器自动最小化、进游戏后自动关掉，以后不再问。</p>
            </div>
            <div class="elev-row">
              <span class="elev-tag">不开</span>
              <p>每次会弹出官方启动器，你得自己再点一次「开始游戏」，玩完还得手动关它。</p>
            </div>
          </div>
          <p class="elev-tip">开启时会弹 <strong>Windows 权限窗口 → 点是</strong>；杀软拦截请<strong>允许并加白名单</strong>。权限只用于启动和关闭官方启动器。</p>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="elev-later">这次先不用</button>
          <button class="btn btn-ghost" id="elev-never">以后不再提醒</button>
          <button class="btn btn-primary" id="elev-yes">开启</button>
        </div>
      </div>
    </div>`,
    { onClose: () => {} }
  );

  const yes = document.querySelector('#elev-yes');
  const later = document.querySelector('#elev-later');
  const never = document.querySelector('#elev-never');

  if (yes) {
    yes.addEventListener('click', async () => {
      try {
        await api.updateSettings({ alwaysAdmin: true, elevationAsked: true, elevationDontAsk: false });
      } catch {
        /* 写设置失败也要把弹窗关掉，别把用户锁住 */
      }
      state.settings = { ...(state.settings || {}), alwaysAdmin: true, elevationDontAsk: false };
      closeModal();
      if (typeof done === 'function') done(true);
    });
  }

  if (later) {
    later.addEventListener('click', async () => {
      // 只是这次不用：不动 elevationDontAsk，下次启动还能问
      try {
        await api.updateSettings({ elevationAsked: true });
      } catch {
        /* ignore */
      }
      /* 「这次先不用」：不动 dontAsk，下次启动/下次点游戏还能再问一次 */
      closeModal();
      if (typeof done === 'function') done(false);
    });
  }

  if (never) {
    never.addEventListener('click', async () => {
      try {
        await api.updateSettings({ elevationDontAsk: true, elevationAsked: true });
      } catch {
        /* ignore */
      }
      /*
       * 关键：必须同步更新内存里的 state.settings。
       * 只写进后端、不同步前端的话，紧接着的下一次判定（maybeAskElevationForGame）
       * 还会看到 elevationDontAsk === false，把「不再提醒」当成没点过 → 又弹一次。
       * 界面测试就是这么抓到的（点完再触发仍然弹）。
       */
      state.settings = { ...(state.settings || {}), elevationDontAsk: true, elevationAsked: true };
      closeModal();
      if (typeof done === 'function') done(false);
      toast('好的，不再提醒。需要时可在「设置 → 行为」里打开。', 'info');
    });
  }
}

export function confirmPrivacyNotice() {
  openModal(
    `<div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><h2>关于你的数据</h2></div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <p>花筱灵启动器会在<strong>你自己的电脑上</strong>保存游戏账号凭据（SToken、Cookie 等）、抽卡记录和设置，用于自动同步抽卡、快速登录。</p>
          <p>这些数据<strong>只存在本地</strong>，凭据用 Windows 系统级加密（DPAPI）保护，<strong>不会上传到作者的服务器</strong>。</p>
          <p>你可以随时在「账号中心」退出登录，或在「设置 → 数据」清理缓存；完整说明见 <strong>PRIVACY.md</strong>。</p>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" id="privacy-ack">我知道了</button>
        </div>
      </div>
    </div>`,
    {
      onClose: () => {
        localStorage.setItem('vela:privacy-ack', '1');
      },
    }
  );
  const ok = document.querySelector('#privacy-ack');
  if (ok) {
    ok.addEventListener('click', () => {
      localStorage.setItem('vela:privacy-ack', '1');
      closeModal();
    });
  }
}

export async function boot() {
  try {
    const [snapshot, news] = await Promise.all([api.getState(), api.news.list()]);
    state.games = snapshot.games || [];
    state.settings = snapshot.settings || {};
    state.stats = snapshot.stats || state.stats;
    state.downloads = snapshot.downloads || [];
    state.app = snapshot.app || {};
    state.news = Array.isArray(news) ? news : [];
    /*
     * 主题包列表（2026-11-20）：只读一次目录，很快，但失败不该拖垮启动 ——
     * 所以单独 catch，拿到就填、拉不到就让设置页显示「正在读取」。
     */
    if (api.theme && typeof api.theme.list === 'function') {
      api.theme
        .list()
        .then((result) => {
          if (result && result.ok && Array.isArray(result.packs)) state.themePacks = result.packs;
          else state.themePacks = [];
          state.themeFlat = result && Array.isArray(result.flat) ? result.flat : [];
          if (state.route === 'settings') render({ preserveScroll: true });
        })
        .catch(() => {
          state.themePacks = [];
        });
    }
    state.startGameId = localStorage.getItem('vela:start-game') || '';
    state.route = state.games.length
      ? 'start'
      : PAGE_META[state.settings.lastPage]
        ? state.settings.lastPage === 'library'
          ? 'home'
          : state.settings.lastPage
        : 'home';
    state.settings.lastPage = state.route;
    applySettings();
    applyUiScaleClass(currentUiScale());
    initSidebarScroll();
    applySongVolume();
    applyAudioFx();
    updateChrome();
    /* 侧栏头像跟通行证账号走：先按缓存渲染（updateChrome 已经用了），再异步纠正 */
    if (typeof refreshSidebarAccount === 'function') refreshSidebarAccount();
    resumeLastSong();
    render({ preserveScroll: false });
    /* 首次启动的隐私说明：只弹一次，确认后写 localStorage。
       不阻塞主流程——弹窗关掉或确认都会继续，用户不需要读完整份 PRIVACY.md。 */
    /*
     * 提权询问**不在这里弹**（2026-11-25 定稿）。
     *
     * 用户原话：「不要是我一点启动游戏，右下角就一堆提示了」。
     * 打开启动器就弹框问权限，属于「还没说要玩就先拦一道」，很招人烦。
     * 所以改成「点开始游戏、真正需要提权时」才问一次，见 maybeAskElevationForGame()。
     */
    if (!localStorage.getItem('vela:privacy-ack') && typeof confirmPrivacyNotice === 'function') {
      confirmPrivacyNotice();
    }
    /* 冷启动的抽卡记录直接复用上次缓存，不重新获取：
       缓存由「抽卡数据 / 导入 / 图鉴是否变化」判定，没变就直接用上次的结果，
       避免每次冷启动都重新拉一遍抽卡记录（2026-11-29 用户要求）。 */
    if (state.route === 'gacha') loadGacha();
    if (state.route === 'start') {
      const startGame =
        state.games.find((game) => game.id === state.startGameId) ||
        [...state.games].sort(
          (a, b) => new Date(b.lastPlayed || b.createdAt || 0) - new Date(a.lastPlayed || a.createdAt || 0)
        )[0];
      if (startGame) loadGameNotices(startGame.id);
    }
    /*
     * 星铁帧率读取。api.starrail 理论上一定存在，但这里是 boot() 的中间环节 ——
     * 一旦取不到就抛错，后面的 onState 订阅、主题包同步、隐私弹窗全都不会执行，
     * 界面会整片空掉。所以能取就取，取不到就跳过，绝不中断启动。
     */
    try {
      if (api.starrail && typeof api.starrail.getFps === 'function') {
        api.starrail
          .getFps()
          .then((result) => {
            state.starrailFps = result.fps || 60;
            if (state.route === 'settings') render({ preserveScroll: true });
          })
          .catch(() => {});
      }
    } catch {
      /* 读不到就用默认值 */
    }

    /*
     * 主进程推送的所有订阅都包一层 —— boot() 是一条长流水线，任何一个订阅甩出
     * 异常，后面的主题包、画面渲染、隐私弹窗就全都不执行了，用户看到的是一整片
     * 「启动器没有正常加载」。宁可少一个订阅，也不能让启动断在半路。
     */
    const subscribeSafely = (name, fn) => {
      try {
        if (typeof fn === 'function') fn();
      } catch (error) {
        console.error('[boot] 订阅 ' + name + ' 失败（已跳过，继续启动）：', error && error.message);
      }
    };

    subscribeSafely('onState', () => api.onState(onState));
    subscribeSafely('onToast', () => {
      api.onToast((payload) => {
        if (payload && payload.message) toast(payload.message, payload.type || 'info');
      });
    });
    /*
     * 侧栏「工具」分组的内容来自 game-features，启动时就预取一份，
     * 用户第一次点开工具组不至于看到「读取中…」。
     * 失败了也无所谓，renderNavToolsSub 会显示错误提示，工具页自己还会重试。
     */
    loadFeatures().catch(() => {});
    /*
     * 开机就把画质配置读进渲染层缓存。
     *
     * 主进程会在窗口建好后自己
     * 串行预读一遍（primeGraphicsCache），这里再按启动页顺序把结果灌进
     * state.graphicsCache，用户点进画质页时首帧直接就是数据，连 loading 都没有。
     * 失败无所谓：点进画质页会走正常的读取路径。
     */
    primeGraphicsFrontend().catch(() => {});
    /*
     * 这里原本还有一次裸的 api.onToast(...)。
     * 上面 subscribeSafely('onToast', ...) 已经订阅过同一个频道，而 preload 的
     * subscribe() 每次调用都真的执行 ipcRenderer.on —— 于是每条主进程推送的提示
     * 都被弹了两遍（自动导入抽卡、增量更新回退整包、目录权限提示等 28 处）。
     * 已删除这一份，只保留上面那一处。
     */
    /*
     * 提权重启之后接着开游戏：主进程在页面加载完后用 game:autolaunch 通知，
     * 这里走同一条 launch-game 动作，提示与错误处理都复用，不另开一份逻辑。
     */
    if (typeof api.onGameAutolaunch === 'function') {
      api.onGameAutolaunch((payload) => {
        const gameId = payload && payload.gameId;
        if (!gameId) return;
        handleAction('launch-game', gameId).catch((error) => toast(humanError(error), 'error'));
      });
    }
    /*
     * 因为权限不足被打断的更新，在用户点了「以管理员身份重启」之后接着做。
     * 走同一条 update-game 动作：已经把权限拿到的这次一定过得了预检，
     * 之前下好的分块/补丁包会被缓存命中，不会重下。
     */
    if (typeof api.onUpdateResume === 'function') {
      api.onUpdateResume((payload) => {
        const gameId = payload && payload.gameId;
        if (!gameId) return;
        const game = state.games.find((item) => item.id === gameId);
        if (!game) return;
        // start-update-game 自己按当前选中的服务器走，这里只需要把游戏选中
        state.startGameId = game.id;
        toast('已获得管理员权限，正在接着更新…', 'info');
        handleAction('start-update-game', game.id).catch((error) => toast(humanError(error), 'error'));
      });
    }
    /*
     * 「更新游戏」这条的进度：全部交给上方那块统一面板，按钮不再自己画进度。
     *
     * 原来这里会把百分比写进按钮的 --update-progress 变量、还会改按钮文案，
     * 按钮上方有面板之后就是同一件事说两遍。
     * 这里只保留 state.gameUpdate 的状态同步，DOM 交给 updateTaskPanel 与 home.js。
     */
    if (typeof api.onPredownloadProgress === 'function') {
      api.onPredownloadProgress((event) => {
        if (!event) return;
        if (event.jobId) {
          /*
           * gameId 的推断顺序：事件自带 → 按 jobId 在所有「更新中」里反查 →
           * 当前任务坞指向的游戏。以前这里读的是单一槽 state.gameUpdate.gameId，
           * 多款游戏并行时会张冠李戴。
           */
          let gameId = event.gameId || '';
          if (!gameId) {
            const all = state.gameUpdates || {};
            for (const key of Object.keys(all)) {
              if (all[key] && all[key].jobId === event.jobId) {
                gameId = key;
                break;
              }
            }
          }
          if (!gameId) gameId = currentDockGameId();
          setTaskState(taskFromEvent('update', event, { gameId }));
          /* 只把进度写回同一 jobId 的那一条，别的游戏的更新不受影响 */
          const current = gameUpdateOf(gameId);
          if (current && current.jobId === event.jobId) {
            const next = dockUpdateText(event);
            setGameUpdate(gameId, { label: next.label, percent: next.percent });
          }
        }
      });
    }
    /*
     * 硬链接安装 / 渠道包 / 一键下载 / 启动器自更新都走 sophon:progress。
     * 按 job.mode 归成三类：download（一键下载）、sophon（硬链接安装/渠道包）、
     * update（启动器自更新），面板点开时按 kind 找对应详情窗口。
     */
    if (typeof api.onSophonProgress === 'function') {
      api.onSophonProgress((event) => {
        if (!event || !event.jobId) return;
        // 结束帧：任务跑完就把面板收掉（用户要「没任务就不显示」），
        // 结果由各自的弹窗/toast 交代，不留在启动页上。
        if (event.phase === 'done') {
          const current = state.task;
          if (current && current.jobId === event.jobId) setTaskState(null);
          return;
        }
        const job =
          (typeof sophonJobs !== 'undefined' && sophonJobs ? sophonJobs.find((item) => item.id === event.jobId) : null) ||
          null;
        const mode = event.mode || (job && job.mode) || '';
        const kind = mode === 'download' ? 'download' : mode === 'launcher' ? 'update' : mode === 'update' || mode === 'prepare' ? 'sophon' : 'sophon';
        const gameId = (job && job.gameId) || event.gameId || currentDockGameId();
        const serverId = (job && job.serverId) || event.serverId || '';
        const game = (state.games || []).find((item) => item.id === gameId);
        const server = game && Array.isArray(game.servers) ? game.servers.find((item) => item && item.id === serverId) : null;
        setTaskState(
          taskFromEvent(kind, event, {
            gameId,
            serverId,
            mode: mode || '',
            gameName: game ? game.name : '',
            serverName: server ? server.name : event.serverName || '',
          })
        );
      });
    }
    /*
     * 硬链接生成（去重/合并）走 link:progress，跟 sophon 那条完全独立。
     * 以前这条只有弹窗里能看到，启动页什么都不显示，用户点完以为没反应。
     */
    if (typeof api.onLinkProgress === 'function') {
      api.onLinkProgress((payload) => {
        if (!payload) return;
        const gameId = payload.gameId || currentDockGameId();
        if (payload.phase === 'done') {
          /*
           * 必须校验归属：硬链接与「更新游戏」是两条独立频道，可能同时在跑。
           * 以前这里无条件 setTaskState(null)，先收尾的那条会把另一条还在跑的
           * 面板清掉，用户以为任务被取消了（sophon 那条一直有校验，这里漏了）。
           */
          const current = state.task;
          if (!current || !payload.jobId || current.jobId === payload.jobId || current.gameId === gameId) {
            setTaskState(null);
          }
          return;
        }
        setTaskState(
          taskFromEvent('link', payload, {
            gameId,
            gameName: (state.games.find((item) => item.id === gameId) || {}).name || '',
            serverName: payload.targetName || payload.sourceName || '',
          })
        );
      });
    }
    /*
     * 终末地/明日方舟的「更新游戏」走 endfield:progress，字段是
     * current/processed/total/downloadedBytes（早期版本连 phase 都没有）。
     */
    if (typeof api.onEndfieldProgress === 'function') {
      api.onEndfieldProgress((progress) => {
        if (!progress) return;
        /*
         * 结束帧要把启动页那块内联面板收掉。
         *
         * 以前这条订阅只 setTaskState，从不处理 done：任务跑完了，面板还停在
         * 「第 5/5 步 · 完成」那一屏不消失。sophon / link 两条订阅都有这句「没任务
         * 就不显示」，这里补齐，三条进度频道的行为就一致了。
         */
        if (progress.phase === 'done') {
          /*
           * 和上面 link 那条同样要校验归属：这条频道可能没有 jobId，
           * 只有 serverName / gameId。三条频道都在跑时，谁先 done 都不该把
           * 别人的面板收掉。
           */
          const current = state.task;
          const doneGameId =
            progress.gameId || gameIdForServerName(progress.serverName) || currentDockGameId();
          const sameJob = current && progress.jobId && current.jobId === progress.jobId;
          const sameGame = current && doneGameId && current.gameId === doneGameId;
          if (!current || sameJob || sameGame) setTaskState(null);
          return;
        }
        // 这条频道没有 gameId，只有 serverName（终末地/方舟的服务器名各不相同），按名字反查
        const gameId = progress.gameId || gameIdForServerName(progress.serverName) || currentDockGameId();
        const game = state.games.find((item) => item.id === gameId);
        setTaskState(
          taskFromEvent('update', progress, {
            gameId,
            gameName: game ? game.name : '',
            serverName: progress.serverName || '',
          })
        );
      });
    }
    subscribeSafely('onUpdateAvailable', () => api.onUpdateAvailable((info) => {
      if (!info || !info.hasUpdate) return;
      if (state.update && state.update.downloading) return;
      // 用户点过「稍后再说」：同一版本在推迟窗口内不再自动弹（手动检查更新仍会弹）
      if (typeof isUpdateSnoozed === 'function' && isUpdateSnoozed(info)) return;
      // 已经有一个更新弹窗开着，别重复打开
      if (document.querySelector('.update-modal')) return;
      openUpdateModal(info);
    }));
    /*
     * 窗口全屏状态。
     *
     * Electron 的原生全屏（F11 / 窗口按钮）不会让 CSS 的 :fullscreen 伪类生效，
     * 那是 HTML5 Fullscreen API 专用的，所以只能由主进程把状态推过来，
     * 这里落成 body.is-fullscreen 供样式判断（启动页侧栏的展开方向靠它区分）。
     */
    if (typeof api.onFullscreenChange === 'function') {
      api.onFullscreenChange((value) => {
        document.body.classList.toggle('is-fullscreen', !!value);
      });
    }

    /*
     * 窗口最小化 / 页面不可见 → body.is-idle：停循环视频和装饰动画省 GPU
     * （CSS 见 styles.css 末尾的「空闲降跑」段）。主进程推 minimize 状态；
     * visibilitychange 是第二道闸，被别的窗口完全遮住时也停。音频不受影响。
     */
    // 三个「该降级」的信号合并成一条判据：最小化 / 大窗口 / 页面不可见。
    // 不能各调各的 setIdleMode，否则一个恢复就把另一个的降级覆盖掉了。
    const applyIdleMode = () => {
      setIdleMode(Boolean(state.windowMinimized || state.largeWindow || document.hidden));
    };
    /*
     * 空闲降级：窗口最小化时停掉循环背景视频和装饰动画，别白烧 GPU。
     * （backgroundThrottling 是 false，缩到任务栏后 CSS 动画和 video 解码照跑。）
     * visibilitychange 是第二道闸，被别的窗口完全遮住时也停。音频不受影响。
     */
    if (typeof api.onMinimizeChange === 'function') {
      api.onMinimizeChange((value) => {
        state.windowMinimized = !!value;
        applyIdleMode();
      });
    }
    /*
     * 大窗口模式（2026-11-24）：窗口拉到 4K 这种超大尺寸时，全屏背景视频 + 几十个
     * 装饰动画同时合成会把集显/老卡压垮（用户报「拉太大界面崩掉」）。
     * 主进程按窗口面积判定，超过阈值推 true —— 走同一套 setIdleMode 降级。
     */
    if (typeof api.onLargeWindowChange === 'function') {
      api.onLargeWindowChange((value) => {
        state.largeWindow = !!value;
        applyIdleMode();
      });
    }
    document.addEventListener('visibilitychange', () => {
      applyIdleMode();
    });

    /*
     * 第一次点右上角 ✕：主进程拦下 close、把选择权交回来（收托盘 / 退出）。
     * 选完主进程记住并执行，之后不再问；要改去 设置 → 行为。
     *
     * 先关掉手头那个弹窗再开询问框：openModal 是直接换掉 #modal-root 的
     * innerHTML，如果正开着下载任务弹窗，硬盖会让任务条再也回不来
     * （closeModal 里的 taskModalGuard 才是把它收进任务坞的正路）。
     */
    if (typeof api.onCloseAsk === 'function') {
      api.onCloseAsk(() => {
        if (document.body.classList.contains('modal-open')) closeModal();
        openCloseChoiceDialog();
      });
    }

    /*
     * 界面重载（Ctrl+R）时窗口可能还带着上次的外扩宽度：主进程没重启，
     * 那个宽度还在，但页面这一侧已经没有补偿了，画面会整体偏左 220px。
     * 开机先把外扩收回来，收不到也没关系（本来就没扩时它返回 0）。
     */
    if (typeof api.startNavCollapse === 'function') {
      Promise.resolve(api.startNavCollapse()).catch(() => {});
      document.body.classList.remove('start-nav-outward');
    }

    /*
     * 更新公告弹窗：等主进程开机后那次自动检查（15 秒）把清单读完。
     *
     * 主进程那边发现 hasUpdate 才会 push update:available，装完新版本时
     * 「远端 == 本地」，它不会推，所以这里只能轮询 state.update，几秒一次，
     * 最多看两分钟，读到清单里就是这个版本就弹。
     *
     * 顺序很重要：先弹「有新版本可装」，装完才轮到「这次更新改了什么」。
     * 自动检查被用户关掉时不打扰（自动更新都关了，弹窗也一并停下）。
     */
    startReleaseNotesWatch();

    subscribeSafely('onUpdateProgress', () => api.onUpdateProgress((progress) => {
      if (!progress) return;
      state.update = {
        ...state.update,
        downloading: true,
        percent: Number(progress.percent) || 0,
        received: Number(progress.received) || 0,
        total: Number(progress.total) || Number(state.update?.total) || 0,
        speed: Number(progress.speed) || 0,
      };
      setUpdateProgress(state.update.percent, progress.label);
      if (state.route === 'settings') {
        const bar = document.querySelector('.update-progress-bar span');
        if (bar) {
          bar.style.width = state.update.percent + '%';
          const label = document.querySelector('.update-progress small');
          if (label) label.textContent = updateProgressText(state.update.percent, progress.label);
        }
      }
      /*
       * 同一条进度也写进右下角那颗回弹胶囊（原来的任务坞已经撤掉了）。
       *
       * 弹窗只在你点「立即更新」的那一刻存在：切到别的页面、或者手滑关掉弹窗，
       * 200MB 的下载就完全没有任何可见反馈——
       * 胶囊是全局的，不依赖当前页面，所以这里和游戏预下载走同一套显示。
       */
      const job = sophonJobs.find((item) => item.mode === 'launcher');
      if (job) {
        job.percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
        job.phase = progress.label || `正在下载 ${job.percent}%`;
        const parts = [];
        if (state.update.received && state.update.total) {
          parts.push(`${formatMB(state.update.received)} / ${formatMB(state.update.total)}`);
        }
        if (state.update.speed) parts.push(formatSpeed(state.update.speed));
        job.stats = parts.join(' · ');
        // patchTaskDockJob 已经是空壳（坞撤了），这里直接刷新胶囊
        renderTaskDock();
      }
    }));
    subscribeSafely('onGachaUpdated', () => api.onGachaUpdated(() => {
      state.gacha = null;
      // 同步成功 = 链接还活着，过期提醒就该撤了
      if (state.gachaLinkExpired) state.gachaLinkExpired = null;
      if (state.route === 'gacha') loadGacha(true);
    }));
    // 自动同步发现链接过期：抽卡记录页顶部挂常驻提醒（gacha.js 渲染），点「知道了」可手动关
    api.onGachaLinkExpired?.((event) => {
      if (!event?.game) return;
      state.gachaLinkExpired = state.gachaLinkExpired || {};
      state.gachaLinkExpired[event.game] = { message: event.message || '' };
      if (state.route === 'gacha') loadGacha(true);
    });
    subscribeSafely('onGameExited', () => api.onGameExited(() => {
      toast('游戏已退出，本次游玩时长已记录', 'info');
    }));

    subscribeSafely('onNteCapture', () => api.onNteCapture((event) => {
      if (!event) return;
      const current = state.nteCapture || {};
      if (event.phase === 'done') {
        state.nteCapture = {
          running: false,
          phase: 'done',
          message: event.imported > 0
            ? `抓取完成，导入 ${event.imported} 条记录`
            : '抓取完成，没有新的抽卡记录',
        };
      } else if (event.phase === 'error') {
        state.nteCapture = { running: false, phase: 'error', message: event.message || '抓取失败' };
      } else if (event.phase === 'stopped') {
        state.nteCapture = { running: false, phase: 'stopped', message: event.message || '抓取已结束' };
      } else if (event.phase === 'capturing') {
        state.nteCapture = {
          running: true,
          phase: 'capturing',
          message: current.message || '抓取中，请在游戏里打开抽卡记录',
        };
      } else {
        state.nteCapture = {
          running: true,
          phase: event.phase || 'progress',
          message: event.message || current.message || '抓取中…',
        };
      }
      renderNteCapture();
    }));

    window.__navigate = (route) => navigate(route, { silent: true });
    window.__state = () => state;
    window.__render = () => render({ preserveScroll: true });
    window.__startGame = (id) => {
      state.startGameId = id;
      navigate('start', { silent: true });
    };
  } catch (error) {
    dom.view.innerHTML = `<div class="page"><div class="empty"><div class="empty-icon">${icon('alert')}</div><h3>启动器没有正常加载</h3><p>${esc(humanError(error))}</p></div></div>`;
  }
}

boot();




/* ------------------------------------------------------------------ */
/* 可变绑定写入器                                                     */
/*                                                                    */
/* 这些变量在原经典脚本里会被别的文件直接赋值。ES Module 的 import 是  */
/* 只读绑定，赋值会抛 "Cannot assign to import"，所以给每个变量生成一  */
/* 个 setter，写入点改调 setter。读取点不动 —— import 的值是实时的。  */
/* ------------------------------------------------------------------ */
export function __set_quickOpen(v) { quickOpen = v; return v; }
export function __set_modalOnClose(v) { modalOnClose = v; return v; }
export function __set_activeSophonJob(v) { activeSophonJob = v; return v; }
export function __set_sophonUi(v) { sophonUi = v; return v; }
export function __set_sophonJobs(v) { sophonJobs = v; return v; }
export function __set_gachaRefreshTimer(v) { gachaRefreshTimer = v; return v; }
export function __set_lyricFollowPaused(v) { lyricFollowPaused = v; return v; }
export function __set_noticeBoardTimer(v) { noticeBoardTimer = v; return v; }
export function __set_editingId(v) { editingId = v; return v; }
export function __set_editingCover(v) { editingCover = v; return v; }
export function __set_editingCoverUrl(v) { editingCoverUrl = v; return v; }
