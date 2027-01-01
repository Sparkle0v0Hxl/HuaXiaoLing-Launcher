'use strict';

/**
 * 游戏平台能力表 —— 唯一权威来源。
 *
 * 为什么要有这个文件：
 *   「哪几款游戏支持 Sophon 硬链接运行时」这类名单，原本以字面量数组的形式
 *   散落在 7 个文件、14 处。每接一款新游戏（最近三次：鸣潮、终末地、星布谷地）
 *   都要人工把每处补齐，漏一处就是一个只在特定操作路径才暴露的 bug ——
 *   星布谷地当时就漏了 servers-ipc 的两处和前端两个按钮，
 *   表现为「硬链接生成出来的运行时没有检查更新入口」，日志里什么线索都没有。
 *
 * 与 game-features.js 的分工（两者不要混）：
 *   · game-features.js  = 游戏「里面」有什么 —— 抽卡、深渊、每日便签、登录方式。
 *                         它回答「这个游戏的战绩页能显示哪些卡片」。
 *   · game-registry.js  = 启动器「对游戏」能做什么 —— 能不能下载、能不能硬链接、
 *                         有没有官方动态背景、要不要同步公告。
 *                         它回答「这个游戏在启动器里能点哪些按钮」。
 *   两者都会列出游戏键，但回答的是不同问题，合并会让两边都变得难以维护。
 *
 * 使用约定：
 *   · 新增游戏时，先在这里登记能力，再去改业务代码。
 *   · 业务代码里**不要**再写 `['genshin', 'starrail', ...].includes(key)`。
 *     确实需要一次性的临时列表（例如自检脚本要逐个点击页签），
 *     就地写并注明「这是自检用的固定样本，不是能力表」。
 *   · 能力键名用业务含义，不要用文件名 —— 否则一重构就名不副实。
 */

/**
 * 能力表：能力键 → 支持的游戏键数组。
 *
 * 每一条后面的注释写明「谁在用」和「当初为什么是这几个」，
 * 这样下次有人想加游戏时能判断该不该动这里，而不是靠猜。
 */
const CAPS = {
  /*
   * Sophon 硬链接差异客户端：生成运行时、检查更新、本体修复。
   * 用到的地方：
   *   electron/servers-ipc.js  servers:prepare-sophon / servers:update-sophon
   *   electron/games-ipc.js    games:repair-game 的米哈游分支
   *   src/views/servers.js     canUpdateSophon / canRepairGame 的游戏级判断
   * 为什么是这五款：它们都由 HoYoPlay 发布，官方发 sophon 清单（game/zh-cn/... 分块）。
   * 星布谷地 2026-12-04 上线，官方同样发清单（实测 2244 文件 / 13163 分块 / 13.204 GiB），
   * 所以它走的是通用链路，一行特例都不需要。
   */
  sophonRuntime: ['genshin', 'starrail', 'zzz', 'bh3', 'hyg'],

  /*
   * 渠道体检：判断服务器卡片实际指向哪个渠道（官服 / B服 / 国际服）。
   * 用到的地方：electron/servers-ipc.js、electron/games-ipc.js 的 MIHOYO_CHANNEL_KEYS。
   * 漏掉某款游戏的后果：切换服务器时不提示渠道不符，玩家会把 B服路径当官服启动，
   * 轻则登录失败，重则账号串服。
   */
  channelProbe: ['genshin', 'starrail', 'zzz', 'bh3', 'hyg'],

  /*
   * 官方动态背景（启动页 webm / 官方插画）。
   * 用到的地方：electron/main.js 的 refreshMihoyoStartVideo 与取背景 URL 的分支。
   * 数据源是 hyp-connect 的 getAllGameBasicInfo，按 launcher_id 查，
   * 所以只对 HoYoPlay 体系（hyp launcher）的游戏有效。
   */
  startArtwork: ['genshin', 'starrail', 'zzz', 'bh3', 'hyg'],

  /*
   * 启动封面「去字」：把官方版本图上的游戏名去掉，只留插画。
   * 用到的地方：electron/main.js 的 ERASED_COVER_KEYS。
   * 只对原神 / 星铁 / 绝区零开放 —— 这三款的版本图版式固定、字在某处，
   * 去字算法是照着它们调出来的。别的游戏也能去，但没验证过效果，
   * 宁可留着原图也不要把图糊掉。想加游戏先进 repairErasedStartCovers 验一遍。
   */
  erasedCover: ['genshin', 'starrail', 'zzz'],

  /*
   * 本体修复入口（界面上「修复游戏」按钮的游戏级条件）。
   * 用到的地方：src/views/servers.js 的 canRepairGame。
   * 判据是「后端有没有修复实现」：米哈游走 Sophon 逐 chunk 校验，
   * 终末地 / 方舟走官方逐文件清单，鸣潮走 bundle 清单逐文件 size+md5。
   * 异环（neverness）不在表内：没有常态修复，本体修复交给官方启动器，
   * 只在拉不到更新时才提示。蓝色星原 2026-12-12 起有清单，已接入逐文件 md5 修复。
   * 白银之城 2026-12-13 起有免签清单（AES-192-CBC 密钥已解），走自实现逐文件 md5 修复。
   * 具体渠道能不能修由 server.caps.repair 把关（权威表在 game-channels.js）。
   */
  repair: ['genshin', 'starrail', 'zzz', 'bh3', 'hyg', 'endfield', 'arknights', 'wutheringwaves', 'azurpromilia', 'silverpalace'],

  /*
   * 抽卡记录同步（官方增量同步）。
   * 用到的地方：electron/gacha-ipc.js 的 GACHA_SYNC_KEYS。
   * 纯 UIGF 导入型的游戏不进来 —— 它走 gacha:import-uigf 独立 IPC。
   * 星布谷地没有抽卡，故不在表内。
   */
  gachaSync: ['genshin', 'starrail', 'zzz', 'endfield', 'wutheringwaves', 'arknights'],

  /*
   * 米哈游抽卡记录的文件监视（本地日志 / 数据库变更后自动增量同步）。
   * 用到的地方：electron/main.js 的 startMihoyoGachaWatcher。
   * 只涵盖有本地抽卡记录库的三款；崩坏3 的抽卡记录体系不同，没有接。
   */
  gachaWatcher: ['genshin', 'starrail', 'zzz'],

  /*
   * 抽卡页默认扫描的游戏（用户没指定 game 时的兜底目标）。
   * 用到的地方：electron/gacha-ipc.js 的 scanGame。
   * 含崩坏3 是因为它的抽卡记录能扫到，只是监视器没接。
   */
  gachaScan: ['genshin', 'starrail', 'zzz', 'bh3'],

  /*
   * 米游社登录（扫码 / 短信 / 密码）。
   * 用到的地方：electron/miyoushe-login.js、src/views/tools.js 的 MIYOUSHE_GAMES。
   * 依据是 game-features.js 里 login.provider === 'miyoushe' 的那几款，
   * 星布谷地暂无米游社 gameBiz，所以不在表内。
   */
  miyousheLogin: ['genshin', 'starrail', 'zzz', 'bh3', 'hyg'],

  /*
   * HoYoPlay 预下载（提前拉下一版本的分块）。
   * 用到的地方：electron/predownload-hoyo.js 的 HOYO_GAME_KEYS。
   * 星布谷地**有意排除**：game-channels.js 里它的 predownload 是空数组 ——
   * 官方还没为它开预下载分支，硬拉会打到不存在的清单上。
   * 等官方开放后，先改 game-channels.js 的 predownload，再往这里加。
   */
  hoyoPredownload: ['genshin', 'starrail', 'zzz', 'bh3'],

  /*
   * 启动器里展示官方公告（getGameContent）。
   * 用到的地方：electron/main.js 的 NOTICE_GAME_KEYS。
   * 这张表是「所有可能出公告的游戏」，缺表时还有 store.data.games 的 builtinKey 兜底，
   * 显式列出只是为了新用户首次启动（游戏记录还没建）时也能拿到公告。
   */
  notice: [
    'genshin',
    'starrail',
    'zzz',
    'endfield',
    'neverness',
    'arknights',
    'bh3',
    'wutheringwaves',
    'azurpromilia',
    // 白银之城（2026-12-13 接入，官网 PHP 公告接口公开可用）
    'silverpalace',
    'hyg',
  ],
};

/** 所有登记过的游戏键（按首次出现顺序去重）。 */
const ALL_KEYS = [...new Set(Object.values(CAPS).flat())];

/**
 * 某款游戏是否支持某项能力。
 * @param {string} cap 能力键（见 CAPS）
 * @param {string} gameKey builtinKey
 * @returns {boolean}
 */
function supports(cap, gameKey) {
  const list = CAPS[cap];
  if (!list) return false;
  return list.includes(String(gameKey || ''));
}

/**
 * 支持某项能力的全部游戏键。返回的是副本，调用方改不到 CAPS。
 * @param {string} cap
 * @returns {string[]}
 */
function gamesWith(cap) {
  return (CAPS[cap] || []).slice();
}

/**
 * 序列化给渲染层：前端据此决定按钮显隐，不必再自己抄一份名单。
 * @returns {Record<string, string[]>}
 */
function serialize() {
  return Object.fromEntries(Object.entries(CAPS).map(([cap, list]) => [cap, list.slice()]));
}

module.exports = {
  CAPS,
  ALL_KEYS,
  supports,
  gamesWith,
  serialize,
};
