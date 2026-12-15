/*
 * 游戏页 · 能力矩阵读取与归一（caps.js）
 *
 * 设计依据：设计文档 §8.2「caps.js 是唯一读 game-features.js 的地方，
 * 其它文件只用归一后的 Cap[]」。
 *
 * 为什么要有这一层：
 *   game-features.js 的结构对「渲染」并不友好 ——
 *     · describeAll() 返回 { games, features, matrix, providers, methodLabels }，
 *       其中 matrix[gameKey] 只是「支持的 feature key 数组」；
 *     · featuresOf(key) 也是**字符串数组**，不是对象数组（这点很容易误判，
 *       实测确认：JSON.stringify(featuresOf('genshin')) 就是 ["daily-note", ...]）；
 *     · 真正判断「支持方式」要用 traitOf(gameKey, featureKey)，返回 null 即不支持。
 *   如果让每个面自己去拼这些，三处就会写出三套口径。所以全部收敛到这里，
 *   对外只暴露扁平的 Cap[]。
 *
 * ★ 关键：能力矩阵是**静态声明**，随构建进渲染层即可。
 *   设计文档 §15.4 明确写了「caps 走内存，不应产生一次 IPC 往返」。
 *   所以本文件 import 的是 electron/game-features.js 的同一份数据 ——
 *   但渲染层不能直接 require 主进程模块，因此这里内置一份**编译期快照**，
 *   由 scripts/game/gen-caps-snapshot.js 生成，保证与主进程同源。
 *
 *   P0 阶段用快照；将来若要做成运行时联动，只需换掉 SNAPSHOT 的来源，
 *   本文件其余逻辑一行不用改（这正是把它单独成文件的目的）。
 */

import { CAPS_SNAPSHOT } from './caps-snapshot.js';

/** 面的标识（顺序即 Tab 顺序；panel-card 是动作不是面，故不在此列）。 */
export const SURFACE_ORDER = ['overview', 'records', 'codex', 'mine', 'bench', 'achievements', 'note', 'plugins'];

/** 面的显示名。 */
export const SURFACE_LABEL = {
  overview: '概览',
  records: '战绩',
  codex: '图鉴',
  mine: '我的角色',
  bench: '养成',
  achievements: '成就',
  note: '便签',
  plugins: '插件',
};

/** 面的英文小标（与项目其它页 eyebrow 风格一致）。 */
export const SURFACE_EYEBROW = {
  overview: 'OVERVIEW',
  records: 'RECORDS',
  codex: 'CODEX',
  mine: 'MY CHARACTERS',
  bench: 'PROGRESSION',
  achievements: 'ACHIEVEMENTS',
  note: 'DAILY NOTE',
  plugins: 'PLUGINS',
};

/**
 * feature key → 面 的映射。
 *
 * 只有「页面级」的 feature 才映射成面；抽卡 / 截图 / 下载 / 画质这类
 * 属于**别的页面**的能力，不在这里映射 —— 它们在概览里以「文字入口」出现，
 * 点了跳到既有页面（设计文档 §7.3：文字入口抽卡/截图/下载跳既有页，不重做）。
 */
export const FEATURE_TO_SURFACE = {
  'daily-note': 'note',
  abyss: 'records',
  'war-echoes': 'records',
  theater: 'records',
  stygian: 'records',
  'ultra-endless': 'records',
  'battle-field': 'records',
  'forgotten-hall': 'records',
  'pure-fiction': 'records',
  'apocalyptic-shadow': 'records',
  'simulated-universe': 'records',
  'shiyu-defense': 'records',
  'deadly-assault': 'records',
  // 图鉴 / 我的角色 / 养成 / 成就 在 P0 还没有对应的 game-features feature，
  // 由下面的 CODEX_SURFACE 单独声明（P1 起才有真实数据支撑）。
};

/**
 * 「资料层」能力的声明（P0 占位）。
 *
 * 设计文档 §6.1 的矩阵里，图鉴/我的角色这些列的取值跟 game-features.js 的
 * feature 不是一一对应 —— 后者是「战绩/抽卡/便笺」这类已经实现的能力，
 * 图鉴是**新增能力**，矩阵里还没有它的键。
 *
 * P0 只做壳，所以这里用一张显式的表把「哪些游戏将来会有哪些面」写清楚。
 * 这张表的值来自设计文档 §6.1，逐游戏核对过；
 * state 取值：'ok' 可用 / 'partial' 部分 / 'none' 不可用。
 *
 * ★ 将来 P1 落地图鉴后，这张表要改成从 game-features 的新增键里读
 *   （设计文档 §11.1 第 7 条：能力表先行，在 game-features.js 新增
 *   codex / profileCard 能力键，后续按表判断）。到那时删掉这张表即可，
 *   外部调用方（caps 的使用者）不受影响。
 */
const DOC_SURFACE_TABLE = {
  genshin: {
    codex: { state: 'ok', provider: '静态资料 + 米游社官方角色数据' },
    bench: { state: 'none', reason: '养成建议目前只接入了崩坏：星穹铁道' },
  },
  starrail: {
    codex: { state: 'ok', provider: 'StarRailRes + 米游社官方角色数据' },
    bench: { state: 'ok', provider: 'StarRailRes' },
  },
  zzz: {
    codex: { state: 'ok', provider: 'Enka + 米游社官方角色数据' },
    bench: { state: 'none', reason: '公开资料只有角色列表，未接入养成建议' },
  },
};

/*
 * 其余游戏不能因为「设计文档里规划过」就显示可用：
 * codex 只有上面三个结构化数据源，bench 只有星铁；mine 已并入 codex，
 * records / achievements 的游戏页内嵌实现尚未接入（战绩仍走既有独立页）。
 */
for (const game of gamesMeta()) {
  const table = DOC_SURFACE_TABLE[game.key] || (DOC_SURFACE_TABLE[game.key] = {});
  if (!table.codex) table.codex = { state: 'none', reason: '没有接入内置结构化图鉴；请从下方资料站查看' };
  if (!table.bench) table.bench = { state: 'none', reason: '这款游戏的养成建议尚未接入' };
  const hasNote = Array.isArray(CAPS_SNAPSHOT.matrix?.[game.key]) && CAPS_SNAPSHOT.matrix[game.key].includes('daily-note');
  table.note = hasNote
    ? { state: 'none', reason: '每日便笺已整合在「概览」顶部' }
    : { state: 'none', reason: '官方没有开放每日便笺接口' };
  table.mine = { state: 'none', reason: '「我的角色」已合并进图鉴，不再单独提供页面' };
  table.achievements = { state: 'none', reason: '成就页尚未接入' };
}

/**
 * 归一后的 Cap 形状：
 *   { surface, label, eyebrow, state: 'ok'|'partial'|'none', reason?, provider? }
 *
 * reason 只在 state !== 'ok' 时有意义，且**必须**给 —— 设计文档 §6.2 要求
 * 「四种不支持表达，不允许第五种」，灰条目一定要带原因。
 */
function makeCap(surface, entry) {
  const state = entry && entry.state ? entry.state : 'none';
  return {
    surface,
    label: SURFACE_LABEL[surface] || surface,
    eyebrow: SURFACE_EYEBROW[surface] || '',
    state,
    reason: (entry && entry.reason) || '',
    provider: (entry && entry.provider) || '',
    // 灰条目的判定统一走这个字段，调用方不要自己比字符串
    available: state === 'ok',
    partial: state === 'partial',
  };
}

/**
 * 取某款游戏的全部能力（含不可用的），按 SURFACE_ORDER 排好。
 *
 * 概览页要「该游戏全部面 + 支持状态 + 原因」，所以不可用的也要返回；
 * Tab 栏只要可用的，调用方自己 filter(c => c.state !== 'none')。
 */
export function capsOf(gameKey) {
  const key = String(gameKey || '');
  const out = [];
  for (const surface of SURFACE_ORDER) {
    if (surface === 'overview') {
      // 概览永远可用（它是本页的入口面）
      out.push(makeCap(surface, { state: 'ok' }));
      continue;
    }
    /*
     * 插件面：**对每款游戏都恒为可用**。
     *
     * 为什么不做成「按游戏声明」：插件是用户自己导入的 .hxl，
     * 它读的是启动器给出的全局数据（games / gacha / records 全在里面），
     * 不绑某一款游戏。所以它跟「图鉴有没有数据源」不是一类问题 ——
     * 只要有插件机制，这个面就有意义。
     *
     * 也不该像别的面那样灰掉：灰条目表达的是「官方没开接口」，
     * 而插件是本地能力，没有「官方」这个前置条件。
     */
    if (surface === 'plugins') {
      out.push(makeCap(surface, { state: 'ok', provider: '本地 .hxl' }));
      continue;
    }
    /*
     * 战绩面特殊：它不由 DOC_SURFACE_TABLE 声明，而是**看 game-features 里有没有
     * 任何战绩类 feature**（深渊/忘却/虚构/末日/模拟宇宙/剿灭…）。
     *
     * 为什么这样：设计文档 §5.7 与 §7.7 都要求「战绩复用现有 recordView，不重写」，
     * 那它到底有没有，唯一真源就是 game-features 已经实现了哪些。
     * 在 DOC_SURFACE_TABLE 里手抄一遍「谁有战绩」等于又开了一份名单 ——
     * 而「同一份名单散在多处」正是这个项目出过事故的地方。
     */
    if (surface === 'records') {
      out.push(makeCap(surface, recordsCapOf(key)));
      continue;
    }
    out.push(makeCap(surface, (DOC_SURFACE_TABLE[key] || {})[surface]));
  }
  return out;
}

/** 战绩类 feature 的 key（来自 electron/game-features.js 的 FEATURES）。 */
const RECORD_FEATURES = [
  'abyss',
  'war-echoes',
  'theater',
  'stygian',
  'ultra-endless',
  'battle-field',
  'forgotten-hall',
  'pure-fiction',
  'apocalyptic-shadow',
  'simulated-universe',
  'shiyu-defense',
  'deadly-assault',
];

/**
 * 游戏页「战绩」面的当前状态。
 *
 * 既有战绩页在独立路由中已经完整可用，但游戏页内嵌版本尚未接入渲染，
 * 因此这里不能沿用 game-features 的后端能力直接标 ok/partial。
 * matrix 只用于决定原因文案：有后端战绩的提示去侧栏，没有的提示官方未开放。
 */
function recordsCapOf(gameKey) {
  const caps = (CAPS_SNAPSHOT.matrix && CAPS_SNAPSHOT.matrix[gameKey]) || [];
  const hit = RECORD_FEATURES.filter((f) => caps.includes(f));
  if (!hit.length) {
    return { state: 'none', reason: '官方没有开放战绩接口' };
  }
  return {
    state: 'none',
    provider: `${hit.length} 类战绩`,
    reason: '游戏页内嵌战绩面尚未接入；请从侧栏「战绩」查看',
  };
}

/**
 * 只取「会显示成 Tab」的面。
 *
 * 设计文档 §7.2：Tab 数量由能力矩阵生成；◐ 的面照常出现（进入后顶部说明条写清缺什么），
 * 只有 none 才不生成 Tab。
 */
export function surfacesOf(gameKey) {
  return capsOf(gameKey).filter((cap) => cap.state !== 'none');
}

/** rail 上那个「N 项」计数 = 该游戏可用的面数（不含概览自身）。 */
export function surfaceCountOf(gameKey) {
  return surfacesOf(gameKey).filter((cap) => cap.surface !== 'overview').length;
}

/** 10 款游戏的基础信息（名称、副标题、强调色、登录 provider），来自快照。 */
export function gamesMeta() {
  return CAPS_SNAPSHOT.games || [];
}

/** 单款游戏的基础信息。 */
export function gameMeta(gameKey) {
  const key = String(gameKey || '');
  return gamesMeta().find((g) => g.key === key) || null;
}

/**
 * 游戏图标 URL（src-esm/assets/game-icons/<key>.png，256×256）。
 *
 * 这些图标是**从游戏自己的 exe 里提取的官方 app icon**（RT_GROUP_ICON /
 * RT_ICON 资源，取最大档 256×256），本机没装的 3 款（鸣潮/明日方舟/崩坏3）
 * 取各自官网 favicon 并放大到 256。
 *
 * 为什么走这条路而不是裁官方主视觉：
 *   实测把 16:9 主视觉裁 1:1 再缩到 40px 全是糊色块（星铁/绝区零/异环认不出），
 *   而 exe 里的 app icon 本身就是为小尺寸设计的，40px 下一眼可辨。
 * 也不违反素材红线：那是「应用图标」，用于标识应用本身，且就在用户本机。
 *
 * 生成脚本：scripts/game/extract-game-icons.py（PE 资源解析，见该文件头注释）。
 */
export function gameIconUrl(gameKey) {
  const key = String(gameKey || '');
  if (!CAPS_SNAPSHOT.games.some((g) => g.key === key)) return '';
  return `assets/game-icons/${key}.png`;
}

/**
 * 「跨页面能力」的文字入口（概览页用）。
 *
 * 这些能力不在游戏页里重做，只给一个入口跳到既有页面 ——
 * 设计文档 §7.3 与 §5.7 反模式表都要求：游戏页只放一行文字链接，不复制页面。
 */
export function crossPageLinksOf(gameKey) {
  const caps = CAPS_SNAPSHOT.matrix && CAPS_SNAPSHOT.matrix[String(gameKey || '')];
  const has = (key) => Array.isArray(caps) && caps.includes(key);
  const links = [];
  if (has('gacha')) links.push({ label: '抽卡记录', route: 'gacha', feature: 'gacha' });
  if (has('screenshot')) links.push({ label: '截图管理', route: 'screenshots', feature: 'screenshot' });
  // 只有后端登记了 install-manager 的游戏才给下载/安装入口，避免假可用。
  if (has('install-manager')) {
    links.push({ label: '下载与安装', route: 'downloads', feature: 'install-manager' });
  }
  if (has('graphics')) links.push({ label: '画质配置', route: 'graphics', feature: 'graphics' });
  return links;
}
