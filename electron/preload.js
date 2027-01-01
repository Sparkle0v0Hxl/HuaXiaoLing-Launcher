'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('launcher', {
  getState: () => ipcRenderer.invoke('state:get'),
  notifyFirstPaint: () => ipcRenderer.send('app:first-paint'),
  getInfo: () => ipcRenderer.invoke('app:info'),
  gameNotices: (gameId) => ipcRenderer.invoke('game:notices', gameId),
  // 完整更新说明（打包进来的 更新说明.md）
  readChangelog: () => ipcRenderer.invoke('app:changelog'),
  allGameNotices: (force = false) => ipcRenderer.invoke('games:notices', force),
  // 更新弹窗的配图（米游社同人图，取不到时前端退回官网美术图）
  postArt: (force = false) => ipcRenderer.invoke('postart:list', force),
  installUpdate: () => ipcRenderer.invoke('app:install-update'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  pickUpdateSource: () => ipcRenderer.invoke('update:pick-source'),
  updateBackup: () => ipcRenderer.invoke('update:backup'),
  rollbackUpdate: () => ipcRenderer.invoke('update:rollback'),
  // 网络代理：一键读系统代理、实测一条规则能不能连出去
  proxy: {
    system: () => ipcRenderer.invoke('proxy:system'),
    test: (rules) => ipcRenderer.invoke('proxy:test', rules),
  },
  // 诊断：把版本、网络请求记录、更新与崩溃日志导出成桌面上的一个 txt
  exportDiagnostics: () => ipcRenderer.invoke('diag:export'),
  endfieldLogin: () => ipcRenderer.invoke('endfield:login-token'),

  // 游戏能力注册表：前端据此决定显示哪些入口，不必硬编码游戏名
  features: {
    all: () => ipcRenderer.invoke('features:all'),
    describe: (gameKey) => ipcRenderer.invoke('features:describe', gameKey),
    byCategory: () => ipcRenderer.invoke('features:by-category'),
  },

  // 米游社 / HoYoLAB 登录与战绩
  hoyolab: {
    login: (input) => ipcRenderer.invoke('hoyolab:login', input),
    status: (input) => ipcRenderer.invoke('hoyolab:status', input),
    accounts: (input) => ipcRenderer.invoke('hoyolab:accounts', input),
    switchAccount: (input) => ipcRenderer.invoke('hoyolab:switch', input),
    logout: (input) => ipcRenderer.invoke('hoyolab:logout', input),
    record: (input) => ipcRenderer.invoke('hoyolab:record', input),
    // 角色图鉴（等级 / 命座 / 武器 / 圣遗物）
    roster: (input) => ipcRenderer.invoke('roster:load', input),
    rosterDetail: (input) => ipcRenderer.invoke('roster:detail', input),
    // 社区昵称 + 头像（公开资料，按 uid 查）
    profile: (input) => ipcRenderer.invoke('hoyolab:profile', input),
    // 米游社多账号×多游戏每日签到
    checkinAll: (input) => ipcRenderer.invoke('hoyolab:checkin-all', input),
    checkinSummary: () => ipcRenderer.invoke('hoyolab:checkin-summary'),
  },

  // 通用通行证（鹰角 / 完美世界 / 库街区）
  passport: {
    login: (input) => ipcRenderer.invoke('passport:login', input),
    status: (input) => ipcRenderer.invoke('passport:status', input),
    logout: (input) => ipcRenderer.invoke('passport:logout', input),
  },

  // 森空岛（终末地 / 明日方舟的官方数据源）
  skland: {
    login: (input) => ipcRenderer.invoke('skland:login', input),
    loginToken: (input) => ipcRenderer.invoke('skland:login-token', input),
    status: (input) => ipcRenderer.invoke('skland:status', input),
    roles: (input) => ipcRenderer.invoke('skland:roles', input),
    logout: (input) => ipcRenderer.invoke('skland:logout', input),
    useAccount: (input) => ipcRenderer.invoke('skland:use-account', input),
    note: (input) => ipcRenderer.invoke('skland:note', input),
    record: (input) => ipcRenderer.invoke('skland:record', input),
    sign: (input) => ipcRenderer.invoke('skland:sign', input),
  },

  // 库街区（鸣潮的官方数据源）
  kuro: {
    login: (input) => ipcRenderer.invoke('kuro:login', input),
    loginToken: (input) => ipcRenderer.invoke('kuro:login-token', input),
    status: (input) => ipcRenderer.invoke('kuro:status', input),
    roles: (input) => ipcRenderer.invoke('kuro:roles', input),
    logout: (input) => ipcRenderer.invoke('kuro:logout', input),
    useAccount: (input) => ipcRenderer.invoke('kuro:use-account', input),
    note: (input) => ipcRenderer.invoke('kuro:note', input),
    record: (input) => ipcRenderer.invoke('kuro:record', input),
    sign: (input) => ipcRenderer.invoke('kuro:sign', input),
  },

  // 塔吉多（异环官方社区与游戏档案数据源）
  tajiduo: {
    login: (input) => ipcRenderer.invoke('tajiduo:login', input),
    loginToken: (input) => ipcRenderer.invoke('tajiduo:login-token', input),
    status: (input) => ipcRenderer.invoke('tajiduo:status', input),
    roles: (input) => ipcRenderer.invoke('tajiduo:roles', input),
    logout: (input) => ipcRenderer.invoke('tajiduo:logout', input),
    useAccount: (input) => ipcRenderer.invoke('tajiduo:use-account', input),
    note: (input) => ipcRenderer.invoke('tajiduo:note', input),
    record: (input) => ipcRenderer.invoke('tajiduo:record', input),
    sign: (input) => ipcRenderer.invoke('tajiduo:sign', input),
  },

  // 蛮啾通行证（蓝色星原：旅谣）
  manjuu: {
    login: (input) => ipcRenderer.invoke('manjuu:login', input),
    status: (input) => ipcRenderer.invoke('manjuu:status', input),
    useAccount: (input) => ipcRenderer.invoke('manjuu:use-account', input),
    logout: (input) => ipcRenderer.invoke('manjuu:logout', input),
  },

  // 崩坏3 渠道扫码器
  bh3Scanner: {
    open: () => ipcRenderer.invoke('bh3-scanner:open'),
  },

  // 截图管理
  screenshots: {
    list: () => ipcRenderer.invoke('screenshots:list'),
    checkDir: (dir) => ipcRenderer.invoke('screenshots:check-dir', dir),
    thumb: (filePath) => ipcRenderer.invoke('screenshots:thumb', filePath),
    open: (filePath) => ipcRenderer.invoke('screenshots:open', filePath),
    reveal: (filePath) => ipcRenderer.invoke('screenshots:reveal', filePath),
  },

  // 画质配置
  graphics: {
    read: (gameKey) => ipcRenderer.invoke('graphics:read', gameKey),
    write: (input) => ipcRenderer.invoke('graphics:write', input),
    // 开机预读完成的通知：画质页收到后不需要做什么，只是方便界面知道自己已被预热
    onPrimed: (callback) => subscribe('graphics:primed', callback),
  },

  // 安装与更新
  install: {
    list: () => ipcRenderer.invoke('install:list'),
    checkRemote: (input) => ipcRenderer.invoke('install:check-remote', input),
    open: (input) => ipcRenderer.invoke('install:open', input),
  },

  // 主题包（2026-11-20）：一个包 = userData/art-pack/<id>/ 目录，内含 theme.json + 图
  theme: {
    list: () => ipcRenderer.invoke('theme:list'),
    apply: (id) => ipcRenderer.invoke('theme:apply', { id }),
    refresh: () => ipcRenderer.invoke('theme:refresh'),
    open: () => ipcRenderer.invoke('theme:open'),
    pickAsset: (name) => ipcRenderer.invoke('theme:asset-pick', { name }),
    clearAsset: (name) => ipcRenderer.invoke('theme:asset-clear', { name }),
    createPack: (input) => ipcRenderer.invoke('theme:pack-create', input || {}),
  },

  // 窗口材质（亚克力 / 云母）
  windowMaterial: {
    apply: (material) => ipcRenderer.invoke('window:material', { material }),
    state: () => ipcRenderer.invoke('window:material-state'),
  },

  // 自定义背景图
  importBackground: (path) => ipcRenderer.invoke('background:import', path),

  // 官方背景（跟随鹰角版本简报自动换）
  syncOfficialBackground: () => ipcRenderer.invoke('background:sync-official'),
  officialBackgroundState: () => ipcRenderer.invoke('background:official-state'),

  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  openMiniBrowser: (url) => ipcRenderer.invoke('mini:open', url),
  toggleMiniBrowser: () => ipcRenderer.invoke('mini:toggle'),
  openCompass: () => ipcRenderer.invoke('compass:open'),
  toggleCompass: () => ipcRenderer.invoke('compass:toggle'),
  // 首次点关闭：主进程问「收托盘还是退出」，渲染层答完由主进程记住并执行
  // remember=false 表示这一次不记住（弹窗里没勾「以后不再询问」）
  closeChoice: (choice, remember = true) =>
    ipcRenderer.invoke('window:close-choice', { action: choice, remember }),
  closeAskCancel: () => ipcRenderer.invoke('window:close-cancel'),
  moveWindowBy: (dx, dy) => ipcRenderer.invoke('window:move-by', { dx, dy }),

  /*
   * 启动页侧栏的「往外推」：窗口向左外扩一块放侧栏，画面原地不动。
   * room 先问空间（渲染层据此同步决定用外扩还是往里推），
   * expand / collapse 是真正改窗口（渲染层不等返回值，才能和画面补偿同帧生效）。
   */
  startNavRoom: () => ipcRenderer.invoke('window:start-nav-room'),
  // 单向 send：补间期间每帧都调，不需要回值，也不该为它排一条请求-响应往返
  startNavResize: (delta) => ipcRenderer.send('window:start-nav-resize', { delta }),
  startNavCollapse: () => ipcRenderer.invoke('window:start-nav-collapse'),
  // 启动页外扩独立侧栏伴随窗口（紧贴主窗左沿滑出，零封面拉伸/位移）
  startNavDrawer: {
    open: (input) => ipcRenderer.invoke('start-nav-drawer:open', input),
    close: (input) => ipcRenderer.invoke('start-nav-drawer:close', input),
    resize: (input) => ipcRenderer.invoke('start-nav-drawer:resize', input),
    sync: (payload) => ipcRenderer.send('start-nav-drawer:sync', payload),
    onAction: (callback) => subscribe('start-nav-drawer:action', callback),
    onClosed: (callback) => subscribe('start-nav-drawer:closed', callback),
  },

  onState: (callback) => subscribe('state:changed', callback),
  onToast: (callback) => subscribe('toast', callback),
  onUpdateAvailable: (callback) => subscribe('update:available', callback),
  onUpdateProgress: (callback) => subscribe('update:progress', callback),
  onGachaUpdated: (callback) => subscribe('gacha:updated', callback),
  // 自动同步发现抽卡链接过期（前端在抽卡记录页顶部挂提醒，用户回游戏刷新后自动撤掉）
  onGachaLinkExpired: (callback) => subscribe('gacha:link-expired', callback),
  onGameExited: (callback) => subscribe('game:exited', callback),
  // 提权重启之后接着开刚才点的那款游戏（主进程在页面加载完后发）
  onGameAutolaunch: (callback) => subscribe('game:autolaunch', callback),
  // 因为权限不足被中断的更新，在用户点了「以管理员身份重启」之后接着做
  onUpdateResume: (callback) => subscribe('update:resume', callback),
  onLinkProgress: (callback) => subscribe('link:progress', callback),
  onLinkDone: (callback) => subscribe('link:done', callback),
  onLinkPreviewProgress: (callback) => subscribe('link:preview-progress', callback),
  onLinkPreviewDone: (callback) => subscribe('link:preview-done', callback),
  onSophonProgress: (callback) => subscribe('sophon:progress', callback),
  onPredownloadProgress: (callback) => subscribe('predownload:progress', callback),
  // 终末地切非官服渠道时要现做链接运行时（几十秒），进度必须能看到，
  // 否则「点切换」和「卡死」在界面上是同一件事。
  onEndfieldProgress: (callback) => subscribe('endfield:progress', callback),
  // 修复游戏时主进程会逐文件 / 逐 chunk 回传进度，不显示的话界面看起来像卡死。
  onRepairProgress: (callback) => subscribe('repair:progress', callback),

  // 窗口全屏状态（Electron 原生全屏不会触发 CSS :fullscreen，只能由主进程告知）
  onFullscreenChange: (callback) => subscribe('window:fullscreen', callback),

  // 窗口最小化状态（渲染层据此停循环视频 + 装饰动画省 GPU；音频不停）
  onMinimizeChange: (callback) => subscribe('window:minimize-state', callback),

    // 大窗口模式（窗口拉到超大时降级：停循环视频 + 装饰动画，防 GPU 合成压力过大导致崩溃）
    onLargeWindowChange: (callback) => subscribe('window:large-mode', callback),

  // 第一次点关闭按钮：主进程拦下 close 事件，让这里弹「收进托盘 / 退出程序」
  onCloseAsk: (callback) => subscribe('window:close-ask', callback),

  // 预下载：新版本上线前先把内容拉到本地，上线后再应用
  predownload: {
    check: (input) => ipcRenderer.invoke('predownload:check', input),
    start: (input) => ipcRenderer.invoke('predownload:start', input),
    apply: (input) => ipcRenderer.invoke('predownload:apply', input),
    clear: (input) => ipcRenderer.invoke('predownload:clear', input),
    cancel: (jobId) => ipcRenderer.invoke('predownload:cancel', jobId),
    pause: (input) => ipcRenderer.invoke('predownload:pause', input),
    // 单个服务器覆盖「剧情等分类资源包」开关；传 null 表示跟随全局设置
    setStoryResources: (input) => ipcRenderer.invoke('predownload:set-story-resources', input),
  },

  // 异环官服 / B服：改启动器配置里的 Branch / serialNumber / Partner，不动游戏文件
  neverness: {
    channel: (input) => ipcRenderer.invoke('neverness:channel', input),
    setChannel: (input) => ipcRenderer.invoke('neverness:set-channel', input),
    // 切到 B服后一键拉起官方启动器下载 B服资源（只有首次需要）
    openLauncher: () => ipcRenderer.invoke('neverness:open-launcher'),
    // 花筱灵自己按官方清单预下载渠道资源（可取消），进度走 onPredownload
    predownload: (input) => ipcRenderer.invoke('neverness:predownload', input),
    predownloadCancel: () => ipcRenderer.invoke('neverness:predownload-cancel'),
    onPredownload: (callback) => subscribe('nte-predownload', callback),
  },
  onNteCapture: (callback) => subscribe('nte-capture', callback),

  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  exportSettings: () => ipcRenderer.invoke('settings:export'),
  importSettings: () => ipcRenderer.invoke('settings:import'),

  endfield: {
    importPacks: () => ipcRenderer.invoke('endfield:import-packs'),
    syncPacks: () => ipcRenderer.invoke('endfield:sync-packs'),
    updateOfficial: (options) => ipcRenderer.invoke('endfield:update-official-packs', options),
    packUsage: () => ipcRenderer.invoke('endfield:pack-usage'),
    deletePacks: (options) => ipcRenderer.invoke('endfield:delete-packs', options),
    updateArknights: () => ipcRenderer.invoke('arknights:update-packs'),
    updateArknightsGame: (options) => ipcRenderer.invoke('arknights:update-game', options),
    updateGame: (options) => ipcRenderer.invoke('endfield:update-game', options),
    // 渠道包按需下载（安装包不再内置）：查状态 → 用户确认 → 下载 → 可取消
    packStatus: (input) => ipcRenderer.invoke('endfield:channel-pack-status', input),
    packDownload: (input) => ipcRenderer.invoke('endfield:channel-pack-download', input),
    packCancel: (input) => ipcRenderer.invoke('endfield:channel-pack-cancel', input),
    packList: () => ipcRenderer.invoke('endfield:channel-pack-list'),
    resolveOfficialGamesExe: (picked) => ipcRenderer.invoke('endfield:resolve-official-games-exe', picked),
    onPackProgress: (callback) => subscribe('endfield:pack-progress', callback),
  },

  /*
   * 鸣潮（Wuthering Waves）本体更新。
   *
   * 主进程 electron/wuwa-ipc.js 早就注册了 wutheringwaves:update-game 与
   * wutheringwaves:game-progress，但这里一直没暴露 → 渲染层根本调不到，
   * 等于这条链路是死的（界面上只能靠启动页 dock 走 predownload:apply 绕）。
   * 补上之后，服务器卡片与 dock 都能走同一套「先应用预下载暂存、否则逐文件刷」。
   */
  wutheringwaves: {
    updateGame: (options) => ipcRenderer.invoke('wutheringwaves:update-game', options),
    onProgress: (callback) => subscribe('wutheringwaves:game-progress', callback),
  },

  games: {
    add: (input) => ipcRenderer.invoke('games:add', input),
    update: (id, input) => ipcRenderer.invoke('games:update', id, input),
    setCover: (id, cover) => ipcRenderer.invoke('games:update-cover', id, cover),
    // 只改渲染后端这一个字段：走 games:update 得把整份表单补齐，容易漏字段覆盖用户数据
    setRenderApi: (id, mode) => ipcRenderer.invoke('games:render-api', id, mode),
    remove: (id) => ipcRenderer.invoke('games:remove', id),
    clearDemo: () => ipcRenderer.invoke('games:clear-demo'),
    detect: (id) => ipcRenderer.invoke('games:detect', id),
    // 按渠道扫：只认这个服自己的客户端，不会把官服 exe 记到 B服 那一行
    detectServer: (id, serverId) => ipcRenderer.invoke('games:detect-server', id, serverId),
    deepScan: () => ipcRenderer.invoke('games:deep-scan'),
    // 把勾选的扫描结果写进对应渠道行
    applyDeepScan: (items) => ipcRenderer.invoke('games:apply-deep-scan', items),
    syncOfficial: () => ipcRenderer.invoke('games:sync-official'),
    launch: (id, options) => ipcRenderer.invoke('games:launch', id, options),
    stop: (id) => ipcRenderer.invoke('games:stop', id),
    reveal: (id) => ipcRenderer.invoke('games:reveal', id),
    repair: (input) => ipcRenderer.invoke('games:repair-game', input),
  },

  servers: {
    add: (input) => ipcRenderer.invoke('servers:add', input),
    update: (input) => ipcRenderer.invoke('servers:update', input),
    remove: (input) => ipcRenderer.invoke('servers:remove', input),
    clearPath: (input) => ipcRenderer.invoke('servers:clear-path', input),
    activate: (input) => ipcRenderer.invoke('servers:activate', input),
    link: (input) => ipcRenderer.invoke('servers:link', input),
    linkPreview: (input) => ipcRenderer.invoke('servers:link-preview', input),
    prepareEndfield: (input) => ipcRenderer.invoke('servers:prepare-endfield', input),
    // 切服前问一句「这个服要不要先下渠道包」：不需要就返回 { needed:false }
    channelPackPlan: (input) => ipcRenderer.invoke('servers:channel-pack-plan', input),
    prepareSophon: (input) => ipcRenderer.invoke('servers:prepare-sophon', input),
    updateSophon: (input) => ipcRenderer.invoke('servers:update-sophon', input),
    // 蓝色星原：检查更新 / 预下载 / 更新 —— 由官方启动器自己执行，这里只是触发器
    azurTask: (input) => ipcRenderer.invoke('servers:azur-task', input),
    // 一键下载：未安装游戏的全新安装（进度仍走 sophon:progress 通道）
    downloadEstimate: (input) => ipcRenderer.invoke('servers:download-estimate', input),
    downloadGame: (input) => ipcRenderer.invoke('servers:download-game', input),
    cancelSophon: (jobId) => ipcRenderer.invoke('servers:cancel-sophon', jobId),
    pauseSophon: (input) => ipcRenderer.invoke('servers:pause-sophon', input),
    cancelLink: (jobId) => ipcRenderer.invoke('servers:cancel-link', jobId),
    openFolder: (input) => ipcRenderer.invoke('servers:open-folder', input),
    // 卸载这个渠道的客户端：先问能不能删（共用目录 / 盘符根目录会被拒），再真删
    uninstallPlan: (input) => ipcRenderer.invoke('servers:uninstall-plan', input),
    uninstall: (input) => ipcRenderer.invoke('servers:uninstall', input),
    // WeGame 版鸣潮转换：探针（找源/目标目录）与执行（硬链接整树）
    weGameProbe: () => ipcRenderer.invoke('wegame:wuwa-probe'),
    weGameConvert: (input) => ipcRenderer.invoke('wegame:wuwa-convert', input),
  },

  /*
   * 图鉴（2026-12-08 · 游戏页 P1）。
   *
   * 四个通道对应设计文档 §8.7 的契约（codex:index / codex:detail /
   * codex:update / codex:ranking；ranking 本期没做，榜单等 P6）。
   * 统一返回 { ok, ... }，异常已在主进程消化成 ok:false + 可展示文案，
   * 所以这里**不需要 try/catch**，调用方只看 ok。
   *
   * 2026-12-21 起游戏页常驻显示，不再有开关闸门，通道无条件可用。
   */
  codex: {
    index: (input) => ipcRenderer.invoke('codex:index', input),
    detail: (input) => ipcRenderer.invoke('codex:detail', input),
    /* 养成建议（光锥/遗器/技能加点），养成页专用 */
    growth: (input) => ipcRenderer.invoke('codex:growth', input),
    update: (input) => ipcRenderer.invoke('codex:update', input),
    clear: (input) => ipcRenderer.invoke('codex:clear', input),
    clearPlayers: (input) => ipcRenderer.invoke('codex:clear-players', input),
    // 玩家账号数据（角色面板 + 我拥有哪些角色），2026-12-08 加
    player: (input) => ipcRenderer.invoke('codex:player', input),
    // 鸣潮单共鸣者详细面板（武器 / 5 声骸 / 属性 / 共鸣链 / 技能），按需读取
    wuwaDetail: (input) => ipcRenderer.invoke('codex:wuwa-detail', input),
  },

  /* 原神成就自动读取（YaeAchievement.exe → UIAF v1.1），2026-12-18 */
  yae: {
    probe: () => ipcRenderer.invoke('yae:probe'),
    exportAchievements: (input) => ipcRenderer.invoke('yae:export-achievements', input),
  },

  pick: {
    executable: () => ipcRenderer.invoke('dialog:pick-executable'),
    image: () => ipcRenderer.invoke('dialog:pick-image'),
    background: () => ipcRenderer.invoke('dialog:pick-background'),
    audio: () => ipcRenderer.invoke('dialog:pick-audio'),
    directory: () => ipcRenderer.invoke('dialog:pick-directory'),
  },
  mediaUrl: (source) => ipcRenderer.invoke('media:url', source),
  neteasePlaylist: (input) => ipcRenderer.invoke('media:netease-playlist', input),
  musicCharts: (platform) => ipcRenderer.invoke('music:charts', platform),
  musicLogin: (platform) => ipcRenderer.invoke('music:login', platform),
  musicLoginConfirm: () => ipcRenderer.invoke('music:login-confirm'),
  musicLoginDebug: () => ipcRenderer.invoke('music:login-debug'),
  musicStatus: () => ipcRenderer.invoke('music:status'),
  // 第三方音源导入：传 { text, name }（本地文件内容）或 { url }（订阅地址）
  musicImportSources: (input) => ipcRenderer.invoke('music:sources-import', input),
  // 第三方音源脚本：列出 / 删除已导入的脚本
  musicLxSources: () => ipcRenderer.invoke('music:lx-list'),
  musicLxRemove: (name) => ipcRenderer.invoke('music:lx-remove', name),
  musicLogout: (platform) => ipcRenderer.invoke('music:logout', platform),
  musicVerify: (platform) => ipcRenderer.invoke('music:verify', platform),
  musicMyPlaylists: (platform) => ipcRenderer.invoke('music:my-playlists', platform),
  /*
   * 可以只同步指定的平台：musicAllPlaylists({ platforms: ['kugou'] })。
   * 老代码 musicAllPlaylists() 不传参照旧 —— 主进程那边把「没传」当「全部」。
   */
  musicAllPlaylists: (payload) => ipcRenderer.invoke('music:all-playlists', payload || {}),
  /*
   * 我的歌单本地缓存。「我的歌单」原来只存在内存里，关掉启动器再开就要重新拉一遍，
   * 这组接口让卡片墙在冷启动时先按上次的结果画出来，再决定要不要后台刷新。
   */
  musicPlaylistsCache: () => ipcRenderer.invoke('music:playlists-cache'),
  musicSavePlaylistsCache: (payload) => ipcRenderer.invoke('music:playlists-cache-save', payload || {}),
  musicDropPlaylistsCache: (payload) => ipcRenderer.invoke('music:playlists-cache-drop', payload || {}),
  /* 删掉一张链接导入的歌单：按 id 精确从缓存剔除（合并写遇到空列表会跳过，救不了删除） */
  musicRemovePlaylist: (payload) => ipcRenderer.invoke('music:playlist-remove', payload || {}),
  musicResolve: (input) => ipcRenderer.invoke('music:resolve', input),
  /* 音乐缓存：统计 / 列表 / 逐首删除 / 清空 / 打开缓存目录 / 同步开关与上限 */
  musicCacheStats: () => ipcRenderer.invoke('music-cache:stats'),
  musicCacheList: () => ipcRenderer.invoke('music-cache:list'),
  musicCacheDelete: (keys) => ipcRenderer.invoke('music-cache:delete', keys),
  musicCacheClear: () => ipcRenderer.invoke('music-cache:clear'),
  musicCacheOpen: () => ipcRenderer.invoke('music-cache:open'),
  musicCacheConfig: (patch) => ipcRenderer.invoke('music-cache:config', patch || {}),
  musicLyric: (input) => ipcRenderer.invoke('music:lyric', input),
  musicPlaylistSongs: (input) => ipcRenderer.invoke('music:playlist-songs', input),
  musicParsePlaylistLink: (url) => ipcRenderer.invoke('music:parse-playlist-link', { url }),
  musicPlaza: (platform, page) => ipcRenderer.invoke('music:plaza', { platform, page }),
  musicSearchPlaylists: (input) => ipcRenderer.invoke('music:search-playlists', input),
  musicChartSongs: (input) => ipcRenderer.invoke('music:chart-songs', input),
  musicSearch: (input) => ipcRenderer.invoke('music:search', input),
  netease: {
    startService: (apiBase) => ipcRenderer.invoke('netease:service-start', apiBase),
    songMeta: (input) => ipcRenderer.invoke('netease:song-meta', input),
    searchSong: (input) => ipcRenderer.invoke('netease:search-song', input),
    songUrl: (input) => ipcRenderer.invoke('netease:song-url', input),
    status: () => ipcRenderer.invoke('netease:status'),
    logout: () => ipcRenderer.invoke('netease:logout'),
  },
  starrail: {
    getFps: () => ipcRenderer.invoke('starrail:fps:get'),
    setFps: (fps) => ipcRenderer.invoke('starrail:fps:set', fps),
  },
  /*
   * 渲染层日志桥：点歌链路（解析 → 搜索 → 入队）以前全在 DevTools 里，
   * 用户报"没效果"时主进程日志一片空白。这里把关键节点写进 launch.log。
   */
  logClient: (message) => ipcRenderer.send('app:client-log', String(message == null ? '' : message)),
  live: {
    biliRoom: (input) => ipcRenderer.invoke('live:bili-room', input),    room: (input) => ipcRenderer.invoke('live:bili-room', input),
    danmakuStart: (input) => ipcRenderer.invoke('live:danmaku-start', input),
    danmakuPoll: (id) => ipcRenderer.invoke('live:danmaku-poll', id),
    danmakuStop: (id) => ipcRenderer.invoke('live:danmaku-stop', id),
    danmuInfo: (roomId) => ipcRenderer.invoke('live:danmu-info', roomId),
    // 未开播 / 轮播房间没有 WS 推送时的聊天区补拉
    danmuHistory: (roomId) => ipcRenderer.invoke('live:danmu-history', roomId),
    biliLogin: () => ipcRenderer.invoke('bili:login'),
    biliLoginStatus: () => ipcRenderer.invoke('bili:login-status'),
    // 弹幕长连接已迁到主进程：渲染层只发 connect/disconnect（send，不等回值），
    // 再用 onDanmuEvent 订阅主进程转发过来的 open/pushing/danmu/status/closed/reconnecting 事件。
    danmuConnect: (payload) => ipcRenderer.send('live:danmu-connect', payload),
    danmuDisconnect: (roomId) => ipcRenderer.send('live:danmu-disconnect', roomId),
    onDanmuEvent: (callback) => {
      const channel = 'live:danmu-event';
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(channel, listener);
      // 返回解绑函数，渲染层可精确移除本 listener，避免重复订阅累积。
      return () => ipcRenderer.removeListener(channel, listener);
    },
  },

  importCover: (path) => ipcRenderer.invoke('cover:import', path),
  importAvatar: (path) => ipcRenderer.invoke('avatar:import', path),
  openPath: (path) => ipcRenderer.invoke('shell:open-path', path),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),
  openDownloadFolder: () => ipcRenderer.invoke('app:open-download-folder'),

  /* 文件管理：分类统计与按类清理（只碰 userData 里明确列出的目录） */
  storage: {
    usage: (opts) => ipcRenderer.invoke('fs:usage', opts),
    clean: (id) => ipcRenderer.invoke('fs:clean', { id }),
  },
  openUpdateLog: () => ipcRenderer.invoke('app:open-update-log'),
  readUpdateLog: () => ipcRenderer.invoke('app:read-update-log'),
  /*
   * 报错日志（设置页「社区」分组）。
   * 三个方法都不接受路径：日志在哪儿由主进程算，渲染层只按文件名指哪份。
   */
  logList: () => ipcRenderer.invoke('app:log-list'),
  readErrorLog: (name) => ipcRenderer.invoke('app:read-error-log', name),
  openErrorLog: (name) => ipcRenderer.invoke('app:open-error-log', name),
  createDesktopShortcut: () => ipcRenderer.invoke('app:create-desktop-shortcut'),
  setUiScale: (value) => ipcRenderer.invoke('app:ui-scale', value),
  exportStartVideo: (gameId) => ipcRenderer.invoke('start:export-video', gameId),
  refreshStartArt: (gameId) => ipcRenderer.invoke('start:refresh-art', gameId),
  relaunchAdmin: (input) => ipcRenderer.invoke('app:relaunch-admin', input),
  elevation: () => ipcRenderer.invoke('app:elevation'),
  quit: () => ipcRenderer.invoke('app:quit'),

  news: {
    list: () => ipcRenderer.invoke('news:list'),
  },

  gacha: {
    load: (force = false) => ipcRenderer.invoke('gacha:load', force),
    pickDatabase: () => ipcRenderer.invoke('gacha:pick-db'),
    import: (game = '') => ipcRenderer.invoke('gacha:import', { game }),
    // options: { accountId, uid, allowCache, manualUrl, full }
    //   accountId   走 SToken 账号（米哈游三款）
    //   allowCache  SToken 失败时退回读游戏缓存
    //   manualUrl   用户自己粘的抽卡链接，最高优先级
    //   full        全量重拉（默认只增量）
    sync: (gameId, auth, options = {}) =>
      ipcRenderer.invoke('gacha:sync', { gameId, auth, ...options }),
    nteFolder: () => ipcRenderer.invoke('gacha:nte-folder'),
    nteRefresh: () => ipcRenderer.invoke('gacha:nte-refresh'),
    nteCaptureInfo: () => ipcRenderer.invoke('gacha:nte-capture-info'),
    nteCaptureStart: (autoPage = true) =>
      ipcRenderer.invoke('gacha:nte-capture-start', { autoPage }),
    nteCaptureStop: () => ipcRenderer.invoke('gacha:nte-capture-stop'),
    // 异环导出工具一键获取（下载+解压到下载目录），进度走 onNteTool
    nteToolDownload: () => ipcRenderer.invoke('gacha:nte-tool'),
    nteToolCancel: () => ipcRenderer.invoke('gacha:nte-tool-cancel'),
    onNteTool: (callback) => subscribe('nte-tool', callback),
    refreshMeta: () => ipcRenderer.invoke('gacha:refresh-meta'),
    /* 抽卡记录云备份：设置项 + 测试连接 + 列云端 + 从云端恢复（没有手动备份） */
    backupStatus: () => ipcRenderer.invoke('gacha:backup-status'),
    backupSave: (patch) => ipcRenderer.invoke('gacha:backup-save', patch),
    backupTest: () => ipcRenderer.invoke('gacha:backup-test'),
    backupList: () => ipcRenderer.invoke('gacha:backup-list'),
    backupRestore: (name = '') => ipcRenderer.invoke('gacha:backup-restore', { name }),
    backupNow: () => ipcRenderer.invoke('gacha:backup-now'),
    // SToken 账号管理（2026-11-13）
    stokenList: () => ipcRenderer.invoke('gacha:stoken-list'),
    stokenBind: (input) => ipcRenderer.invoke('gacha:stoken-bind', input),
    stokenBindBundle: (input) => ipcRenderer.invoke('gacha:stoken-bind-bundle', input),
    stokenLoginState: () => ipcRenderer.invoke('gacha:stoken-login-state'),
    stokenBindLogin: (input) => ipcRenderer.invoke('gacha:stoken-bind-login', input),
    stokenScanStart: (input) => ipcRenderer.invoke('gacha:stoken-scan-start', input),
    stokenScanStop: () => ipcRenderer.invoke('gacha:stoken-scan-stop'),
    stokenRemove: (input) => ipcRenderer.invoke('gacha:stoken-remove', input),
    /*
     * 明日方舟：鹰角账号 token → 寻访记录。
     * 参数形状与上方 stoken* 保持一致的「整体对象」风格（上游约定）。
     */
    akList: () => ipcRenderer.invoke('gacha:ak-list'),
    akBind: (token) => ipcRenderer.invoke('gacha:ak-bind', { token }),
    akLogin: (input) => ipcRenderer.invoke('gacha:ak-login', input),
    akRemove: (id) => ipcRenderer.invoke('gacha:ak-remove', { id }),
    akActive: (id) => ipcRenderer.invoke('gacha:ak-active', { id }),
    stokenActive: (input) => ipcRenderer.invoke('gacha:stoken-active', input),
    stokenRefresh: (input) => ipcRenderer.invoke('gacha:stoken-refresh', input),
    stokenSync: (input) => ipcRenderer.invoke('gacha:stoken-sync', input),
    stokenReveal: (input) => ipcRenderer.invoke('gacha:stoken-reveal', input),
    /* 迁移期别名：早期代码调用 onStokenScan，这里保留一份等价实现。 */
    onStokenScan: (handler) => {
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('gacha:stoken-scan', listener);
      return () => ipcRenderer.removeListener('gacha:stoken-scan', listener);
    },
    onGachaStokenScan: (cb) => {
      const l = (_e, data) => cb(data);
      ipcRenderer.on('gacha:stoken-scan', l);
      return () => ipcRenderer.removeListener('gacha:stoken-scan', l);
    },
  },

  downloads: {
    add: (input) => ipcRenderer.invoke('downloads:add', input),
    pause: (id) => ipcRenderer.invoke('downloads:pause', id),
    resume: (id) => ipcRenderer.invoke('downloads:resume', id),
    cancel: (id) => ipcRenderer.invoke('downloads:cancel', id),
    remove: (id) => ipcRenderer.invoke('downloads:remove', id),
    open: (id) => ipcRenderer.invoke('downloads:open', id),
    openFolder: (id) => ipcRenderer.invoke('downloads:open-folder', id),
  },

  /*
   * 白银之城官方安装包（官服 / B服 / 国际服）。
   * 游戏本体由官方启动器私有接口分发（Lys 加密），启动器做不了整包直装，
   * 能做实的是「把官网那个安装包下下来」，所以这三个口子只围着安装包转。
   */
  silver: {
    installerInfo: (channel, force) => ipcRenderer.invoke('silver:installer-info', channel, force),
    installerProbe: (channel) => ipcRenderer.invoke('silver:installer-probe', channel),
    downloadInstaller: (channel) => ipcRenderer.invoke('silver:download-installer', channel),
    runInstaller: (downloadId) => ipcRenderer.invoke('silver:run-installer', downloadId),
  },

  /* 游戏活动日历（2026-12-23）：主进程 game-events.js 拉取/缓存/系统通知 */
  events: {
    list: (game) => ipcRenderer.invoke('events:list', game),
    refresh: (game) => ipcRenderer.invoke('events:refresh', game),
    prefs: (patch) => ipcRenderer.invoke('events:prefs', patch),
    test: () => ipcRenderer.invoke('events:test'),
    status: () => ipcRenderer.invoke('events:status'),
    onChanged: (cb) => subscribe('events:changed', cb),
  },

  /* 星铁成就清单（2026-12-23）：公开中文成就资料表，主进程拉取并缓存 */
  achievements: {
    meta: (input) => ipcRenderer.invoke('achv:meta', input),
    clearCache: (input) => ipcRenderer.invoke('achv:clear-cache', input),
    openScanner: (input) => ipcRenderer.invoke('achievements:open-scanner', input),
    ocrSources: () => ipcRenderer.invoke('achv:ocr-sources'),
    ocrScan: (input) => ipcRenderer.invoke('achv:ocr-scan', input),
    ocrCommit: (input) => ipcRenderer.invoke('achv:ocr-commit', input),
    syncMiyoushe: (input) => ipcRenderer.invoke('achv:sync-miyoushe', input),
    onOcrImported: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const handler = (_e, payload) => { try { cb(payload); } catch {} };
      ipcRenderer.on('achv:ocr-imported', handler);
      return () => ipcRenderer.removeListener('achv:ocr-imported', handler);
    },
  },

  /* 托盘右键菜单与 Windows 任务栏跳转列表桥接 */
  onTrayMusicCmd: (cb) => subscribe('tray:music-cmd', cb),
  onQuickLaunchGame: (cb) => subscribe('tray:quick-launch', cb),
});
