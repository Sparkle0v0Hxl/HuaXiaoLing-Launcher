'use strict';

/**
 * 游戏能力注册表 —— 全启动器唯一的「游戏 × 功能」真源。
 *
 * 设计目标
 * --------
 * 1. **加一个游戏只改这里**：在 GAMES 里加一条，各模块自动知道自己该不该出现。
 * 2. **加一个功能只改这里**：在 FEATURES 里加一条，再实现 traits 里对应的探测器，
 *    各页面自己按 featureOf() 决定显示什么，不需要到处写 if (game === 'genshin')。
 * 3. **能力探测可异步、可失败**：探测失败一律当作「暂不支持」，绝不抛到 UI。
 *
 * 三类描述符
 * ----------
 * - GAMES     游戏本体元数据（和 seed.js 的 builtinKey 对齐）
 * - FEATURES  功能清单（每日便笺、深渊、抽卡记录…）
 * - TRAITS    每个游戏对每个功能的支持方式与依赖（能力矩阵）
 *
 * 能力矩阵的取值
 * ------------
 * - { kind: 'db',        table: '...' }        读本地 SQLite 数据库
 * - { kind: 'game-record', api: '...' }        调米哈游 game_record 接口（要登录）
 * - { kind: 'self-query', table: '...' }       读米游社自助查询数据库
 * - { kind: 'log',        paths: [...] }       读游戏日志
 * - { kind: 'local' }                           纯本地计算（游玩时长、截图等）
 * - { kind: 'pack',      id: '...' }            基于游戏资源包（endfield-packs）
 * - null                                        明确不支持
 */

/* ------------------------------------------------------------------ */
/* 功能清单                                                            */
/* ------------------------------------------------------------------ */

const FEATURES = [
  {
    key: 'daily-note',
    name: '每日便笺',
    eyebrow: 'DAILY NOTE',
    desc: '体力、派遣、每日委托、周本等实时状态',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'gacha',
    name: '抽卡记录',
    eyebrow: 'WISHES',
    desc: '官方增量同步、卡池分类、出货统计',
    category: 'gacha',
    needsLogin: false,
  },
  {
    key: 'abyss',
    name: '深境螺旋',
    eyebrow: 'SPIRAL ABYSS',
    desc: '本期深境螺旋层数、队伍与用时',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    /*
     * 终末地的周期挑战。官方的叫法是「战争回响」，
     * 定位和米家的深渊 / 忘却之庭一样：按赛季轮换、按周结算、有评级。
     * 它只有鹰角有，所以矩阵里只挂在 endfield 上。
     */
    key: 'war-echoes',
    name: '战争回响',
    eyebrow: 'WAR ECHOES',
    desc: '本期战争回响的赛季进度、地牢评级与出战干员',
    category: 'record',
    needsLogin: true,
    site: 'skland',
  },
  {
    key: 'wuwa-tower',
    name: '逆境深塔',
    eyebrow: 'TOWER OF ADVERSITY',
    desc: '本期逆境深塔各境域星数进度与出战共鸣者',
    category: 'record',
    needsLogin: true,
    site: 'kuro',
  },
  {
    key: 'wuwa-slash',
    name: '冥歌海墟',
    eyebrow: 'WHIMPERING WASTES',
    desc: '本期冥歌海墟各难度积分、评级与上下半场配队',
    category: 'record',
    needsLogin: true,
    site: 'kuro',
  },
  {
    key: 'nte-explore',
    name: '探索与成就',
    eyebrow: 'EXPLORATION',
    desc: '海特洛市各区探索进度与金银铜成就统计',
    category: 'record',
    needsLogin: true,
    site: 'tajiduo',
  },
  {
    key: 'nte-assets',
    name: '房产与载具',
    eyebrow: 'CITY ASSETS',
    desc: '海特洛市都市房产、居住角色与载具车库收藏',
    category: 'record',
    needsLogin: true,
    site: 'tajiduo',
  },
  {
    key: 'theater',
    name: '幻想真境剧诗',
    eyebrow: 'IMAGINARIUM',
    desc: '幕间挑战、祝福与角色使用情况',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'stygian',
    name: '幽境危战',
    eyebrow: 'STYGIAN',
    desc: '幽境危战关卡与得分',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    // 崩坏3 的「深渊」= 超弦空间；旧版的量子奇点已并入超弦空间
    key: 'ultra-endless',
    name: '超弦空间',
    eyebrow: 'ABYSS',
    desc: '本期深渊分组、扰动值与结算成绩',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    // 记忆战场：崩坏3 的周常 BOSS 挑战
    key: 'battle-field',
    name: '记忆战场',
    eyebrow: 'BATTLE FIELD',
    desc: '本周记忆战场 BOSS 与最高得分',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    // 往世乐土：崩坏3 的深层序列挑战战报
    key: 'god-war',
    name: '往世乐土',
    eyebrow: 'ELYSIAN REALM',
    desc: '往世乐土深层序列最高难度与通关记录',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'forgotten-hall',
    name: '忘却之庭',
    eyebrow: 'FORGOTTEN HALL',
    desc: '本期忘却之庭层数与星级',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'pure-fiction',
    name: '虚构叙事',
    eyebrow: 'PURE FICTION',
    desc: '虚构叙事得分与队伍',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'apocalyptic-shadow',
    name: '末日幻影',
    eyebrow: 'APOCALYPTIC',
    desc: '末日幻影分数与队伍',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    // 模拟宇宙：星穹铁道的周常肉鸽，接口为 /hkrpg/api/rogue
    key: 'simulated-universe',
    name: '模拟宇宙',
    eyebrow: 'SIMULATED UNIVERSE',
    desc: '本期模拟宇宙进度、祝福与角色使用',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'shiyu-defense',
    name: '式舆防卫战',
    eyebrow: 'SHIYU',
    desc: '式舆防卫战层数、评级与用时',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'deadly-assault',
    name: '危局强袭战',
    eyebrow: 'DEADLY ASSAULT',
    desc: '危局强袭战分数与队伍',
    category: 'record',
    needsLogin: true,
    site: 'game-record',
  },
  {
    key: 'play-time',
    name: '游玩时长',
    eyebrow: 'PLAY TIME',
    desc: '本机累计时长、启动次数与日程',
    category: 'local',
    needsLogin: false,
  },
  {
    key: 'screenshot',
    name: '截图管理',
    eyebrow: 'SCREENSHOT',
    desc: '扫描游戏截图目录，按时间归档浏览',
    category: 'local',
    needsLogin: false,
  },
  {
    key: 'graphics',
    name: '画质配置',
    eyebrow: 'GRAPHICS',
    desc: '读取并修改游戏内画质设置（注册表）',
    category: 'local',
    needsLogin: false,
  },
  {
    key: 'install-manager',
    name: '安装与更新',
    eyebrow: 'INSTALL',
    desc: '检测已安装版本、增量更新与校验',
    category: 'system',
    needsLogin: false,
  },
  {
    key: 'notice',
    name: '游戏公告',
    eyebrow: 'NOTICE',
    desc: '官方公告与活动信息',
    category: 'info',
    needsLogin: false,
  },
  /*
   * 资料层四个面（2026-12-16 能力收口）：以前写死在渲染层 caps.js 的
   * DOC_SURFACE_TABLE 里，现在统一收敛到这里，caps-snapshot 由脚本生成。
   * trait.state: 'ok' | 'partial'（none 不登记，caps 自动补灰）。
   */
  {
    key: 'codex',
    name: '图鉴',
    eyebrow: 'CODEX',
    desc: '角色 / 武器 / 装备资料库',
    category: 'doc',
    needsLogin: false,
  },
  {
    key: 'mine',
    name: '我的角色',
    eyebrow: 'MY CHARACTERS',
    desc: '已拥有角色、面板与装备',
    category: 'doc',
    needsLogin: true,
  },
  {
    key: 'bench',
    name: '养成',
    eyebrow: 'PROGRESSION',
    desc: '养成材料、技能与推荐路线',
    category: 'doc',
    needsLogin: false,
  },
  {
    key: 'achievements',
    name: '成就',
    eyebrow: 'ACHIEVEMENTS',
    desc: '成就条目与达成情况',
    category: 'doc',
    needsLogin: false,
  },
];

const FEATURE_MAP = new Map(FEATURES.map((item) => [item.key, item]));

/* ------------------------------------------------------------------ */
/* 游戏清单                                                            */
/* ------------------------------------------------------------------ */

/**
 * builtinKey 与 seed.js 的 BUILTIN_GAMES[].builtinKey 一一对应。
 * vendor / launcher 决定「这个游戏属于哪个发行方」，用来归类凭证与站点。
 */
const GAMES = [
  {
    key: 'genshin',
    name: '原神',
    subtitle: 'Genshin Impact',
    vendor: 'mihoyo',
    launcher: 'hyp',
    accent: '#7dd3c7',
    lastPage: 'gacha',
    login: {
      provider: 'miyoushe',
      methods: ['qrcode', 'sms', 'password'],
      note: '在米游社弹窗里扫码或输入手机号；登录后 cookie 同时可用于战绩查询',
    },
  },
  {
    key: 'starrail',
    name: '崩坏：星穹铁道',
    subtitle: 'Honkai: Star Rail',
    vendor: 'mihoyo',
    launcher: 'hyp',
    accent: '#b49bff',
    login: {
      provider: 'miyoushe',
      methods: ['qrcode', 'sms', 'password'],
      note: '同原神，一套米游社登录覆盖四款米家游戏',
    },
  },
  {
    key: 'zzz',
    name: '绝区零',
    subtitle: 'Zenless Zone Zero',
    vendor: 'mihoyo',
    launcher: 'hyp',
    accent: '#ffb347',
    login: {
      provider: 'miyoushe',
      methods: ['qrcode', 'sms', 'password'],
      note: '同原神',
    },
  },
  {
    key: 'bh3',
    name: '崩坏3',
    subtitle: 'Honkai Impact 3rd',
    vendor: 'mihoyo',
    launcher: 'hyp',
    accent: '#7db2ff',
    login: {
      provider: 'miyoushe',
      methods: ['qrcode', 'sms', 'password'],
      note: '同原神；崩坏3 的战绩接口托管在 act-api-takumi，走同一套 DS2 签名',
    },
  },
  {
    /*
     * 星布谷地（2026-12-02 接入）。
     *
     * 米哈游发行，走 HoYoPlay 体系，所以 launcher 是 'hyp'
     * （安装 / 更新 / 修复 / 硬链接都复用 sophon 引擎）。
     *
     * login 暂不挂战绩相关能力：官方目前没有对外的 starrail 式便笺 /
     * 战绩端点可用（米游社那边 hyg_cn 的 app_id=13 只用于 SToken 换 authkey，
     * 抽卡记录接口还没有对应的公开 operation host，见交接文档）。
     * 这里只写能确认的部分，不猜接口 —— 猜出来的是点了必报错的假入口。
     */
    key: 'hyg',
    name: '星布谷地',
    subtitle: 'Petit Planet',
    vendor: 'mihoyo',
    launcher: 'hyp',
    accent: '#ffcf76',
    login: {
      provider: 'miyoushe',
      methods: ['qrcode', 'sms', 'password'],
      note: '米游社星布谷地专区（hyg_cn），支持角色绑定与每日自动签到',
    },
  },
  {
    key: 'endfield',
    name: '明日方舟：终末地',
    subtitle: 'Arknights: Endfield',
    vendor: 'hypergryph',
    launcher: 'endfield',
    accent: '#f0c674',
    login: {
      provider: 'hypergryph',
      methods: ['qrcode', 'sms', 'password'],
      /*
       * 抽卡记录和战绩数据用的是两条不同的链：
       *   抽卡 —— 游戏内 WebView 日志里的 u8_token（endfield-gacha.js）
       *   战绩 —— 森空岛的 cred（electron/skland.js）
       * 前者用户玩着游戏就自动有了，后者要显式登录一次森空岛。
       */
      skland: true,
      note: '战绩与便笺读森空岛（鹰角同账号）；抽卡记录在游戏里抽一次就自动同步',
    },
  },
  {
    key: 'neverness',
    name: '异环',
    subtitle: 'Neverness to Everness',
    vendor: 'perfectworld',
    launcher: 'nte',
    accent: '#89c2a8',
    login: {
      provider: 'tajiduo',
      methods: ['sms', 'token'],
      note: '塔吉多 / 完美世界账号；登录后可看实时体力、每日签到、都市档案与异能者面板',
    },
  },
  {
    key: 'arknights',
    name: '明日方舟',
    subtitle: 'Arknights',
    vendor: 'hypergryph',
    launcher: 'endfield',
    accent: '#c9d1d9',
    /*
     * PC 端 2026-02-10 技术性开放测试、2026-09-14 正式上线，
     * 和终末地共用鹰角启动器（GRYPHLINK）；账号是鹰角通行证或 bilibili。
     *
     * 安装目录默认在 <盘>\Arknights（游戏本体，Unity + ACE 反作弊），
     * 入口是 Arknights.exe。分发和终末地同构：<base>/game_files 是加密逐文件
     * 清单（实测 13749 个文件 / 23.66GB），另外还给 20 卷 43.7GB 整包 ZIP 兜底。
     */
    exeNames: ['Arknights.exe'],
    installDirs: ['Arknights', 'Arknights\\games\\Arknights Game'],
    login: {
      provider: 'hypergryph',
      methods: ['qrcode', 'sms', 'password'],
      note: '鹰角通行证；也可用 bilibili 账号（仅限 bilibili 渠道的鹰角启动器）',
    },
  },
  {
    key: 'wutheringwaves',
    name: '鸣潮',
    subtitle: 'Wuthering Waves',
    vendor: 'kuro',
    launcher: 'kuro',
    accent: '#4fc3d9',
    /*
     * 库洛自家发行，官服 / B服 / 国际服三条线（seed.js 的 KURO_CHANNELS）。
     *
     * 抽卡记录走「游戏内分享链接」：链接写进 Client/Saved/Logs/Client*.log
     * （ELog XOR 加密），kuro-gacha.js 解密后按 11 个卡池逐池查官方接口。
     * 这条链不依赖登录态，所以 gacha 有、daily-note 没有 ——
     * 库街区没有对外的战绩端点（见 LOGIN_PROVIDERS.kuro 的注释）。
     */
    login: {
      provider: 'kuro',
      methods: ['qrcode', 'sms', 'password'],
      note: '库街区账号；目前只用于账号信息，抽卡记录靠游戏内分享链接，不需要登录',
    },
  },
  {
    key: 'azurpromilia',
    name: '蓝色星原：旅谣',
    subtitle: 'Azur Promilia',
    vendor: 'manjuu',
    launcher: 'azur',
    accent: '#5fc7e8',
    /*
     * 蛮啾 / 上海蛮奈网络科技发行，当前只有官服一条线（AZUR_CHANNELS）。
     *
     * 这游戏必须由官方启动器（launcher.exe）亲自拉起：它会校验父进程，
     * 直接 spawn AzurPromilia.exe 会被 ACE 拦成「安全组件发生异常」
     * （见 electron/azur-launcher.js 开头那段实测结论）。
     * 所以它的「安装与更新」不走 hyp/pack，走官方托管那条独立链路。
     *
     * 目前没有任何战绩 / 抽卡对外接口，能力表里只有本机数据。
     */
    login: {
      provider: 'manjuu',
      methods: ['sms', 'password'],
      note: '蛮啾通行证；可同步蓝色星原账号与角色 UID 信息',
    },
  },
  {
    key: 'silverpalace',
    name: '白银之城',
    subtitle: 'Silver Palace',
    vendor: 'happyelements',
    launcher: 'silverpalace',
    accent: '#b8c4d8',
    login: null,
  },
];

const GAME_MAP = new Map(GAMES.map((item) => [item.key, item]));

/* ------------------------------------------------------------------ */
/* 能力矩阵：游戏 × 功能                                                */
/* ------------------------------------------------------------------ */

/**
 * 只写「这个游戏支持什么」，不支持的一律省略。
 * module 探测器读完能力矩阵后，会自动把没写的键补成 null。
 */
const TRAITS = {
  genshin: {
    'daily-note': {
      kind: 'game-record',
      api: '/game_record/app/genshin/api/dailyNote?server={server}&role_id={role_id}',
    },
    gacha: { kind: 'db', table: 'GenshinGachaItem' },
    abyss: {
      kind: 'game-record',
      api: '/game_record/app/genshin/api/spiralAbyss?schedule_type={schedule}&server={server}&role_id={role_id}',
    },
    theater: {
      kind: 'game-record',
      api: '/game_record/app/genshin/api/role_combat?server={server}&role_id={role_id}&active=1&need_detail=true',
    },
    // 幽境危战在接口里叫 hard_challenge（Starward 的 StygianOnslaught 走的就是它）
    stygian: {
      kind: 'game-record',
      api: '/game_record/app/genshin/api/hard_challenge?server={server}&role_id={role_id}&need_detail=true',
    },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\原神' },
    'install-manager': { kind: 'hyp' },
    notice: { kind: 'notice', api: 'genshin' },
    codex: { kind: 'surface', state: 'ok', provider: 'gi.yatta.moe' },
    mine: { kind: 'surface', state: 'ok', provider: 'enka + 米游社' },
    // 养成面实际只接了星铁（growth.js GROWTH_GAMES = starrail，codex:growth 也只认 starrail）。
    // 原先写 ok 会让原神多一个点进去只有「还没有养成建议」的空壳 tab —— 2026-12-23 对齐。
    bench: { kind: 'surface', state: 'ok', provider: 'gi.yatta.moe + 米游社' },
    achievements: { kind: 'surface', state: 'ok' },
  },
  starrail: {
    'daily-note': {
      kind: 'game-record',
      api: '/game_record/app/hkrpg/api/note?server={server}&role_id={role_id}',
    },
    gacha: { kind: 'db', table: 'StarRailGachaItem' },
    'forgotten-hall': {
      kind: 'game-record',
      api: '/game_record/app/hkrpg/api/challenge?schedule_type={schedule}&server={server}&role_id={role_id}&need_all=true',
    },
    'pure-fiction': {
      kind: 'game-record',
      api: '/game_record/app/hkrpg/api/challenge_story?schedule_type={schedule}&server={server}&role_id={role_id}&isPrev=1&need_all=true',
    },
    'apocalyptic-shadow': {
      kind: 'game-record',
      api: '/game_record/app/hkrpg/api/challenge_boss?schedule_type={schedule}&server={server}&role_id={role_id}&isPrev=1&need_all=true',
    },
    'simulated-universe': {
      kind: 'game-record',
      api: '/game_record/app/hkrpg/api/rogue?server={server}&role_id={role_id}&schedule_type=3&need_detail=true',
    },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\崩坏：星穹铁道' },
    'install-manager': { kind: 'hyp' },
    notice: { kind: 'notice', api: 'starrail' },
    codex: { kind: 'surface', state: 'ok', provider: 'StarRailRes' },
    mine: { kind: 'surface', state: 'ok', provider: 'enka + 米游社' },
    bench: { kind: 'surface', state: 'ok' },
    achievements: { kind: 'surface', state: 'ok', provider: 'StarRailRes（1993 条）' },
  },
  zzz: {
    /*
     * 绝区零的战绩接口不在 /game_record/app 下，而是 /event/game_record_zzz/api/zzz/。
     * 且参数名不统一：便笺和式舆用 server+role_id，危局用 region+uid。
     *
     * 请求头也不统一（照 Starward HyperionClient 逐条对齐）：
     *   便笺 —— Referer 是 act.mihoyo.com，且**不带 DS**
     *   式舆防卫战 / 危局强袭战 —— Referer 是 webstatic，且带 DS
     * 便笺多带一个 DS 会被判 10041（参数错误），所以这条的 ds 显式关掉。
     */
    'daily-note': {
      kind: 'game-record',
      referer: 'act',
      ds: false,
      api: '/event/game_record_zzz/api/zzz/note?server={server}&role_id={role_id}',
    },
    gacha: { kind: 'db', table: 'ZZZGachaItem' },
    'shiyu-defense': {
      kind: 'game-record',
      api: '/event/game_record_zzz/api/zzz/hadal_info_v2?schedule_type={schedule}&server={server}&role_id={role_id}&need_all=true',
    },
    'deadly-assault': {
      kind: 'game-record',
      api: '/event/game_record_zzz/api/zzz/hadal_mem_detail_v2?schedule_type={schedule}&region={region}&uid={uid}',
    },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\绝区零' },
    'install-manager': { kind: 'hyp' },
    notice: { kind: 'notice', api: 'zzz' },
    codex: { kind: 'surface', state: 'ok', provider: 'enka store' },
    // 绝区零 avatar/info 恒定返回 -400005：音擎与驱动盘官方未开接口
    mine: { kind: 'surface', state: 'partial', provider: 'enka', reason: '音擎 / 驱动盘接口官方未开放' },
    // 同原神：growth.js / codex:growth 只接了星铁，这里不能再标 ok（空壳 tab）。
    bench: { kind: 'surface', state: 'none', reason: '养成建议数据源还没有接入（目前支持星铁与原神）' },
    achievements: { kind: 'surface', state: 'ok' },
  },
  bh3: {
    /*
     * 崩坏3 的实时便笺宿主是 act-api-takumi（不是 api-takumi-record），
     * 路径前缀是 /game_record/appv2/honkai3rd/api/（appv2 + honkai3rd）。
     *
     * 超弦空间、记忆战场没有独立端点 —— 它们就是便笺返回里的
     * ultra_endless / battle_field 两个子对象，所以三条功能指向同一个 URL，
     * 前端按 feature 取不同字段（后端只请求一次即可）。
     */
    'daily-note': {
      kind: 'game-record',
      host: 'act',
      referer: 'act',
      api: '/game_record/appv2/honkai3rd/api/note?server={server}&role_id={role_id}',
    },
    'ultra-endless': {
      kind: 'game-record',
      host: 'record',
      referer: 'record',
      api: '/game_record/app/honkai3rd/api/newAbyssReport?server={server}&role_id={role_id}',
    },
    'battle-field': {
      kind: 'game-record',
      host: 'record',
      referer: 'record',
      api: '/game_record/app/honkai3rd/api/battleFieldReport?server={server}&role_id={role_id}',
    },
    'god-war': {
      kind: 'game-record',
      host: 'record',
      referer: 'record',
      api: '/game_record/app/honkai3rd/api/godWar?server={server}&role_id={role_id}',
    },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    // 2026-12-22 实测：注册表里是 Honkai Impact 3，「崩坏3」这个键不存在。
    // 该键下目前只有 CollapseLauncher_CustomArgs、没有画质值 → 界面如实报「没有画质配置」。
    graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\Honkai Impact 3' },
    'install-manager': { kind: 'hyp' },
    notice: { kind: 'notice', api: 'bh3' },
    codex: { kind: 'surface', state: 'ok', provider: '圣芙蕾雅档案馆 · 米游社官方百科' },
    mine: { kind: 'surface', state: 'ok', provider: '米游社官方女武神名册' },
    bench: { kind: 'surface', state: 'ok', provider: '女武神养成攻略与材料计算' },
    achievements: { kind: 'surface', state: 'partial' },
  },
  hyg: {
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    graphics: { kind: 'registry', key: 'HKCU\\Software\\miHoYo\\星布谷地' },
    'install-manager': { kind: 'hyp' },
    notice: { kind: 'notice', api: 'hyg' },
    codex: { kind: 'surface', state: 'ok', provider: '星布谷地官方百科 · 观测枢' },
  },
  endfield: {
    /*
     * 鹰角没有对外的战绩站，终末地的实时数据全部来自森空岛
     * （zonai.skland.com）。kind 写 'skland' 是为了让调用方知道
     * 这条走的是 electron/skland.js 的鉴权链，而不是米哈游那套 DS2。
     */
    'daily-note': { kind: 'skland', api: 'card/detail' },
    'war-echoes': { kind: 'skland', api: 'card/war-echoes' },
    gacha: { kind: 'db', table: 'GachaImport' },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    'install-manager': { kind: 'pack', id: 'endfield' },
    notice: { kind: 'notice', api: 'endfield' },
    /* 2026-12-23 接入：36 名可获取干员，数据来自第三方社区资料站 workingyuanyuan/endfield-wiki（无玩家数据）。 */
    codex: { kind: 'surface', state: 'ok', provider: '公开资料 · endfield-wiki（第三方）' },
    mine: { kind: 'surface', state: 'none', reason: '玩家角色数据还没有接入' },
    bench: { kind: 'surface', state: 'none', reason: '养成建议数据源还没有接入' },
    achievements: { kind: 'surface', state: 'partial' },
    /*
     * 画质：2026-12-22 实测。终末地画质写在 HKCU\Software\Hypergryph\Endfield
     * （338 个值，过滤出 29 条画质项：分辨率/帧率/阴影/体积雾/体积云/超分…）。
     * HKCU\Software\Gryphline\Endfield 是旧版本留下的键（只有 6 条 Unity Screenmanager 项），
     * graphics-detect 的旧缓存也记着它，所以这里用 trait 钉死正确的那一个。
     */
    graphics: { kind: 'registry', key: 'HKCU\\Software\\Hypergryph\\Endfield' },
  },
  neverness: {
    'daily-note': { kind: 'tajiduo', api: 'apihub/awapi/yh/roleHome' },
    'nte-explore': { kind: 'tajiduo', api: 'apihub/awapi/yh/areaProgress' },
    'nte-assets': { kind: 'tajiduo', api: 'apihub/awapi/yh/realestate' },
    gacha: { kind: 'db', table: 'GachaImport' },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    'install-manager': { kind: 'pack', id: 'neverness' },
    notice: { kind: 'notice', api: 'neverness' },
    codex: { kind: 'surface', state: 'ok', provider: '公开资料 · 异环社区 WIKI（ntestation.com · 社区）' },
    mine: { kind: 'surface', state: 'ok', provider: '塔吉多官方异能者档案' },
    bench: { kind: 'surface', state: 'ok', provider: '异能者养成攻略与材料计算' },
  },
  arknights: {
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    'install-manager': { kind: 'pack', id: 'arknights' },
    notice: { kind: 'notice', api: 'arknights' },
    codex: { kind: 'surface', state: 'ok', provider: '公开数据表（ArknightsGameData）' },
    mine: { kind: 'surface', state: 'none', reason: '玩家角色数据还没有接入（官方没有开放对外接口）' },
    bench: { kind: 'surface', state: 'none', reason: '养成建议数据源还没有接入' },
    achievements: { kind: 'surface', state: 'partial' },
  },
  wutheringwaves: {
    'daily-note': { kind: 'kuro', api: 'gamer/widget/game3/getData' },
    'wuwa-tower': { kind: 'kuro', api: 'aki/roleBox/akiBox/towerDataDetail' },
    'wuwa-slash': { kind: 'kuro', api: 'aki/roleBox/akiBox/slashDetail' },
    gacha: { kind: 'db', table: 'GachaImport' },
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    'install-manager': { kind: 'pack', id: 'wutheringwaves' },
    notice: { kind: 'notice', api: 'wutheringwaves' },
    codex: { kind: 'surface', state: 'ok', provider: '公开资料 · 库街区 WIKI（社区）' },
    mine: { kind: 'surface', state: 'ok', provider: '库街区官方共鸣者档案' },
    bench: { kind: 'surface', state: 'ok', provider: '角色养成攻略与材料计算' },
    achievements: { kind: 'surface', state: 'partial' },
  },
  azurpromilia: {
    /*
     * 蓝色星原的能力表。
     *
     * 公告（notice）：走蛮啾自家公告系统的 pagelatestlist，不需要登录，
     * 只有一层 MD5 时间戳签名（见 main.js 的 fetchAzurNotices）。
     * 官网 /home/news 就是这套接口渲染的，详情页 /home/news/detail/<id>/。
     *
     * 没有 gacha / daily-note：官方没开对外抽卡记录或战绩端点。
     * install-manager 也不写：它的更新不是「比对清单再下载」那套，
     * 而是必须交给官方启动器（launcher.exe）自己拉，走 azur-launcher.js。
     */
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    notice: { kind: 'notice', api: 'azurpromilia' },
    // 2026-12-23：接入公开资料站「星原档案室」（promilia.wiki，非官方）的 24 名角色图鉴。
    // 只有静态资料（档案/属性/技能/临阶/故事/推荐），没有玩家数据接口。
    codex: { kind: 'surface', state: 'ok', provider: '公开资料站 · 星原档案室（非官方）' },
  },
  silverpalace: {
    'play-time': { kind: 'local' },
    screenshot: { kind: 'local' },
    'install-manager': { kind: 'pack', id: 'silverpalace' },
  },
};

/* ------------------------------------------------------------------ */
/* 登录方式                                                            */
/* ------------------------------------------------------------------ */

/**
 * 每个发行方一套登录协议，游戏级只决定进哪个站点。
 *
 * 参考 Starward（Scighost/Starward）的 GameRecord/LoginPage：
 * - 内嵌 WebView 打开米游社（国服）/ HoYoLAB（国际服）主页，
 *   注入脚本自动点右上角头像唤出登录框，
 *   用户在网页里扫码或输账号密码，登录完点「完成」；
 * - 取该站点的全部 cookie 拼成 `k=v; k=v` 交给后续接口；
 * - 角色列表走 `passport-api.mihoyo.com/binding/api/getUserGameRolesByCookieToken`，
 *   这个接口**不需要 DS 签名**；其余 game_record 接口要 DS2
 *   = md5(`salt=${salt2}&t=${t}&r=${r}&b=${b}&q=${q}`)，salt2 为 xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs。
 *
 * 各游戏在本启动器里的登录入口是哪个，见 GAMES[].login。
 */
const LOGIN_PROVIDERS = {
  /** 米游社（国服）：扫码 / 手机验证码 / 账号密码 都在弹出框里 */
  miyoushe: {
    id: 'miyoushe',
    label: '米游社',
    home: 'https://www.miyoushe.com/',
    // 各游戏专区页，登录后 cookie 域更完整
    site: {
      genshin: 'https://www.miyoushe.com/ys/',
      starrail: 'https://www.miyoushe.com/sr/',
      zzz: 'https://www.miyoushe.com/zzz/',
      bh3: 'https://www.miyoushe.com/bh3/',
      hyg: 'https://www.miyoushe.com/planet/',
    },
    cookieDomains: ['miyoushe.com', 'mihoyo.com', 'hoyolab.com'],
    // Starward 用的就是这套：等 header__avatarwrp 出现就点它
    openDialogScript: `
      if (window.location.host === 'www.miyoushe.com') {
        var id = setInterval(function () {
          var ele = document.getElementsByClassName('header__avatarwrp');
          if (ele.length > 0) { clearInterval(id); ele[0].click(); }
        }, 100);
      } else if (window.location.host === 'www.hoyolab.com') {
        var id2 = setInterval(function () {
          var ele = document.getElementsByClassName('header-avatar');
          if (ele.length > 0) { clearInterval(id2); ele[0].click(); }
        }, 100);
      }
    `,
    // 除了点头像，直接开登录弹窗页更稳（用户不点也能出二维码）
    directLogin: {
      url: 'https://user.mihoyo.com/#/login/password',
      note: '二维码登录请用米游社首页右上角头像',
    },
    methods: ['qrcode', 'sms', 'password'],
    api: {
      roleList: 'https://passport-api.mihoyo.com/binding/api/getUserGameRolesByCookieToken',
      record: 'https://api-takumi-record.mihoyo.com',
      // 崩坏3 的战绩宿主；其它三家都在 record 上
      act: 'https://act-api-takumi.mihoyo.com',
      salt2: 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs',
      refererRecord: 'https://webstatic.mihoyo.com/',
      refererAct: 'https://act.mihoyo.com/',
    },
    gameBiz: { genshin: 'hk4e_cn', starrail: 'hkrpg_cn', zzz: 'nap_cn', bh3: 'bh3_cn', hyg: 'hyg_cn' },
  },
  /** HoYoLAB（国际服） */
  hoyolab: {
    id: 'hoyolab',
    label: 'HoYoLAB',
    home: 'https://www.hoyolab.com/home',
    site: {},
    cookieDomains: ['hoyolab.com', 'mihoyo.com'],
    openDialogScript: `
      if (window.location.host === 'www.hoyolab.com') {
        var id = setInterval(function () {
          var ele = document.getElementsByClassName('header-avatar');
          if (ele.length > 0) { clearInterval(id); ele[0].click(); }
        }, 100);
      }
    `,
    methods: ['qrcode', 'sms', 'password'],
    api: {
      roleList: 'https://sg-public-api.hoyolab.com/binding/api/getUserGameRolesByCookieToken',
      record: 'https://sg-public-api.hoyolab.com',
      /*
       * 注意：以前这里填的是 okr4obncj8bw5a65hbnn5oo6ixjc3l9w，
       * 那是 Starward 的 ApiSalt（DS1 用的），不是 salt2，签名一定过不了。
       * DS2 的 salt 见 Starward HoyolabClient.ApiSalt2。
       */
      salt2: 'h4c1d6ywfq5bsbnbhm1bzq7bxzzv6srt',
      refererRecord: 'https://act.hoyolab.com/',
      refererAct: 'https://act.hoyolab.com/',
    },
    gameBiz: { genshin: 'hk4e_global', starrail: 'hkrpg_global', zzz: 'nap_global', bh3: 'bh3_global' },
  },
  /**
   * 鹰角通行证：终末地 / 明日方舟。
   * 没有公开的米哈游式 cookie 体系，本启动器用的是「网页登录抓 loginToken →
   * as.hypergryph.com/user/oauth2/v2/grant 换 oauth → binding → u8_token」，
   * 实现在 electron/endfield-gacha.js。
   */
  hypergryph: {
    id: 'hypergryph',
    label: '鹰角通行证',
    home: 'https://user.hypergryph.com/',
    cookieDomains: ['hypergryph.com', 'gryphline.com'],
    openDialogScript: '',
    methods: ['qrcode', 'sms', 'password'],
    api: {
      grant: 'https://as.hypergryph.com/user/oauth2/v2/grant',
      binding: 'https://binding-api-account-prod.hypergryph.com/account/binding/v1',
    },
    gameBiz: { endfield: 'endfield', arknights: 'arknights' },
  },
  /** 完美世界通行证：异环（2026-10 公测，官方无战绩接口） */
  perfectworld: {
    id: 'perfectworld',
    label: '完美世界通行证',
    home: 'https://yh.wanmei.com/',
    cookieDomains: ['perfectworld.com', 'wanmei.com'],
    openDialogScript: '',
    methods: ['sms', 'password'],
    api: {},
    gameBiz: { neverness: 'nte_cn' },
  },
  tajiduo: {
    id: 'tajiduo',
    label: '塔吉多',
    home: 'https://yh.wanmei.com/',
    cookieDomains: ['tajiduo.com', 'wanmei.com', 'laohu.com'],
    openDialogScript: '',
    methods: ['sms', 'token'],
    api: {},
    gameBiz: { neverness: '1289' },
  },
  manjuu: {
    id: 'manjuu',
    label: '蛮啾通行证',
    home: 'https://pay.manjuu.com/azurpromilia/',
    cookieDomains: ['manjuu.com'],
    openDialogScript: '',
    methods: ['sms', 'password'],
    api: {},
    gameBiz: { azurpromilia: '35' },
  },
  /** 库街区（库洛）：鸣潮 / 战双，未内置，留给后续扩展 */
  kuro: {
    id: 'kuro',
    label: '库街区',
    home: 'https://www.kurobbs.com/',
    cookieDomains: ['kurobbs.com', 'kurogame.com'],
    openDialogScript: '',
    methods: ['qrcode', 'sms', 'password'],
    api: { roleList: 'https://api.kurobbs.com/user/role/list' },
    /*
     * 注意：这份 gameBiz 目前**没有任何代码读它** —— 战绩查询那条链
     * （main.js 的 game-record 分支）只认 LOGIN_PROVIDERS.miyoushe / hoyolab
     * 的 api，库街区没有对外的战绩端点，鸣潮/战双的战绩功能也就没接。
     * 这里的键是库街区的 gameBiz 口径（mc / pgr），跟 builtinKey
     * （wutheringwaves / punishi）不是一个东西，别拿 builtinKey 来对。
     */
    gameBiz: { wuthering: 'mc', punishi: 'pgr' },
  },
};

/** 登录方式的中英文说明，给 UI 直接展示。 */
const LOGIN_METHOD_LABEL = {
  qrcode: '扫码登录',
  sms: '手机验证码',
  password: '账号密码',
  cookie: '浏览器 Cookie',
  token: '令牌粘贴',
};

/* ------------------------------------------------------------------ */
/* 查询接口                                                            */
/* ------------------------------------------------------------------ */

function normalizeKey(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  // 兼容 'builtin-genshin' / 'Genshin' / 'endfield'
  const stripped = value.replace(/^builtin-/i, '');
  const lower = stripped.toLowerCase();
  if (GAME_MAP.has(lower)) return lower;
  const byBuiltin = GAMES.find((game) => game.key.toLowerCase() === lower || game.subtitle.toLowerCase() === lower);
  return byBuiltin ? byBuiltin.key : lower;
}

function listFeatures() {
  return FEATURES.map((item) => ({ ...item }));
}

function listGames() {
  return GAMES.map((item) => ({ ...item }));
}

/** 某个游戏对某个功能的支持描述；不支持返回 null。 */
function traitOf(gameKey, featureKey) {
  const key = normalizeKey(gameKey);
  const table = TRAITS[key];
  if (!table) return null;
  return table[featureKey] || null;
}

/** 某游戏支持的全部功能键。 */
function featuresOf(gameKey) {
  const key = normalizeKey(gameKey);
  const table = TRAITS[key] || {};
  return FEATURES.filter((feature) => table[feature.key]).map((feature) => feature.key);
}

/** 某功能的全部支持游戏键。 */
function gamesOf(featureKey) {
  return GAMES.filter((game) => (TRAITS[game.key] || {})[featureKey]).map((game) => game.key);
}

/**
 * 供渲染层一次性拉取的完整描述符。
 * 页面据此决定「这个游戏要不要显示某个入口」，不需要自己再判断。
 */
function describe(gameKey) {
  const key = normalizeKey(gameKey);
  const game = GAME_MAP.get(key) || null;
  const table = TRAITS[key] || {};
  const features = FEATURES.map((feature) => ({
    key: feature.key,
    name: feature.name,
    eyebrow: feature.eyebrow,
    desc: feature.desc,
    category: feature.category,
    needsLogin: feature.needsLogin,
    supported: Boolean(table[feature.key]),
    trait: table[feature.key] || null,
  }));
  return {
    game,
    login: loginOf(key),
    features,
    supported: features.filter((item) => item.supported).map((item) => item.key),
  };
}

/** 全量描述符，用于前端构建导航与能力页。 */
function describeAll() {
  return {
    games: listGames(),
    features: listFeatures(),
    matrix: Object.fromEntries(GAMES.map((game) => [game.key, featuresOf(game.key)])),
    providers: Object.fromEntries(
      Object.entries(LOGIN_PROVIDERS).map(([key, provider]) => [
        key,
        {
          id: provider.id,
          label: provider.label,
          home: provider.home,
          methods: provider.methods,
          methodLabels: provider.methods.map((m) => LOGIN_METHOD_LABEL[m] || m),
          /*
           * 这套通行证背后有哪些游戏（key 用 GAMES 里的 key）。
           * 前端据此在卡片标题下写明「这套号能带哪些游戏」，
           * 加新游戏时不用再改前端。
           */
          games: GAMES.filter((game) => game.login && game.login.provider === key).map((game) => game.key),
        },
      ])
    ),
    methodLabels: { ...LOGIN_METHOD_LABEL },
  };
}

/** 某游戏的登录描述符：{ provider, providerLabel, home, methods, methodLabels, note } */
function loginOf(gameKey) {
  const game = GAME_MAP.get(normalizeKey(gameKey));
  if (!game || !game.login) return null;
  const provider = LOGIN_PROVIDERS[game.login.provider];
  if (!provider) return null;
  return {
    game: game.key,
    provider: provider.id,
    providerLabel: provider.label,
    home: provider.site?.[game.key] || provider.home,
    methods: game.login.methods || provider.methods,
    methodLabels: (game.login.methods || provider.methods).map((m) => LOGIN_METHOD_LABEL[m] || m),
    note: game.login.note || '',
  };
}

/** 按分类分组的功能，用于「功能中心」之类的页面。 */
function featuresByCategory() {
  const groups = new Map();
  for (const feature of FEATURES) {
    if (!groups.has(feature.category)) groups.set(feature.category, []);
    groups.get(feature.category).push({ ...feature });
  }
  return [...groups.entries()].map(([category, items]) => ({ category, items }));
}

module.exports = {
  FEATURES,
  GAMES,
  TRAITS,
  LOGIN_PROVIDERS,
  LOGIN_METHOD_LABEL,
  normalizeKey,
  listFeatures,
  listGames,
  traitOf,
  featuresOf,
  gamesOf,
  loginOf,
  describe,
  describeAll,
  featuresByCategory,
  featureOf: (key) => FEATURE_MAP.get(String(key || '')) || null,
  gameOf: (key) => GAME_MAP.get(normalizeKey(key)) || null,
};
