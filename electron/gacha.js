'use strict';

const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('./vendor/sql-wasm.js');
const { readImportGroups } = require('./gacha-import');
const { loadGachaMeta, ENDFIELD_SLUG_ALIAS } = require('./gacha-meta');
// 原神的抽卡记录没有 item_id，只能靠「名字 -> 观测枢图标」补头像
const { loadIcons } = require('./gacha-icons');
// 鸣潮的抽卡记录没有 icon 字段，用库街区 wiki 图鉴按名字补头像
const { loadIcons: loadKuroIcons } = require('./kuro-icons');
// 蓝色星原：旅谣的内置物品字典（角色 / 灵子名称与星级），导入记录时补名字用
const { AZUR_POOL_SPECS, azurItemInfo } = require('./azur-gacha-names');

const GAME_DEFS = [
  {
    key: 'genshin',
    name: '原神',
    table: 'GenshinGachaItem',
    infoTable: 'GenshinGachaInfo',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 5,
    fourRank: 4,
    banners: {
      100: '新手祈愿',
      200: '常驻祈愿',
      301: '角色活动祈愿',
      302: '武器活动祈愿',
      400: '集录祈愿',
    },
    // 常驻池（算进「常驻池」分类）、「不是 ItemType=weapon 但确实是武器池」的卡池类型、
    // 以及独立的邦布池（目前只有绝区零的邦布频段）
    standard: [200],
    weaponBanners: [302],
    /*
     * 原神按**卡池**归类。抽卡保底是按卡池各自累计的，而每个卡池里都会混着
     * 低星陪跑（角色池 301 里 560 条是三星武器，只有 70 条角色），
     * 按物品类型分池必然把陪跑算到隔壁去。
     *   100 新手祈愿 / 200 常驻祈愿 / 301 角色活动祈愿
     *   302 武器活动祈愿 / 400 集录祈愿（角色+武器混池，保底独立）
     * 表里没有的卡池类型（官方以后新加的）继续走 itemKind 兜底。
     */
    poolBanners: { 100: 'standard', 200: 'standard', 301: 'character', 302: 'weapon', 400: 'character' },
  },
  {
    key: 'starrail',
    name: '崩坏：星穹铁道',
    table: 'StarRailGachaItem',
    infoTable: 'StarRailGachaInfo',
    infoId: 'ItemId',
    infoName: 'ItemName',
    infoIcon: 'IconUrl',
    fiveRank: 5,
    fourRank: 4,
    banners: {
      1: '常驻跃迁',
      2: '角色活动跃迁',
      11: '角色活动跃迁',
      12: '光锥活动跃迁',
      /* 21 / 22 在 poolBanners 里已单开 collab，这里少了名字会显示成「卡池 21」 */
      21: '联动跃迁',
      22: '联动光锥跃迁',
    },
    standard: [1],
    weaponBanners: [12],
    /*
     * 星铁同样按跃迁类型归类：
     *   1 常驻跃迁 / 2、11 角色活动跃迁 / 12 光锥活动跃迁
     *   21 联动跃迁（Fate[UBW] 角色）、22 联动光锥跃迁
     * 角色跃迁里 2053 条是三星光锥陪跑、只有 244 条角色，按物品类型分池会把这些
     * 陪跑全部算进光锥池（和绝区零那个 bug 同源）。
     *
     * 21 / 22 是联动专属跃迁，官方口径的保底与常规跃迁**完全独立**
     * （联动说明里写明「联动跃迁保底单独计算，不与其他跃迁共享」），
     * 所以它们不能并进角色池 / 光锥池 —— 并进去会把两套保底混成一条垫数，
     * 用户看到的「已垫」既不是联动池的、也不是主池的。单独归成 collab。
     */
    poolBanners: {
      1: 'standard',
      2: 'character',
      11: 'character',
      12: 'weapon',
      21: 'collab',
      22: 'collab',
    },
  },
  {
    key: 'zzz',
    name: '绝区零',
    table: 'ZZZGachaItem',
    infoTable: 'ZZZGachaInfo',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 4,
    fourRank: 3,
    banners: {
      1: '常驻频段',
      2: '独家频段',
      3: '音擎频段',
      4: '邦布频段',
      5: '邦布频段',
      102: '音擎回响',
      103: '音擎回响',
    },
    standard: [1],
    weaponBanners: [3],
    bangbooBanners: [5],
    /*
     * 绝区零必须**按频段**分类，不能按物品类型分。
     *
     * 代理人频段（2）抽卡时会大量掉 B/A 级音擎当陪跑（实测该段 1684 条里有 1453 条
     * 是音擎），但它一次 S 级音擎都不会出 —— S 级只出代理人。按物品类型分类时，
     * 那 1453 条陪跑音擎全被算进「武器池」，而武器池里永远等不到 S 级来清零，
     * 「已垫」就变成整个池子的长度（用户 2026-11-29 报的「已垫 1649」正是此因）。
     * 反过来角色池又只统计到 231 条代理人记录，垫数少算了陪跑的那部分。
     *
     * 保底本来就是按频段各自累计的，所以频段 -> 卡池 才是权威口径；
     * itemKind 只在频段未知（记录缺 GachaType）时才当兜底。
     */
    poolBanners: {
      1: 'standard',
      2: 'character',
      3: 'weapon',
      4: 'bangboo',
      5: 'bangboo',
      102: 'weapon',
      103: 'weapon',
    },
    /*
     * 音擎回响（102）是限时送十连的活动频段：整池只有 B/A 级音擎，按设计就没有 S 级。
     * 它不参与保底，必须从垫数里排除 —— 否则「0 个 S 级」的池子会让已垫恒等于它的抽数。
     *
     * 103 与 102 同族（同步侧的 types 列表里两个都会抓），同样按「无 S 级活动频段」处理。
     * 之前只在同步 types 里加了 103、却没同步进这两张表，是同一个「表没跟上」的问题。
     */
    nonPityBanners: [102, 103],
  },
{
    key: 'endfield',
    name: '明日方舟：终末地',
    table: '',
    infoTable: '',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 6,
    fourRank: 5,
    banners: {
      1: '特许寻访',
      2: '重构寻访',
      3: '辉光庆典',
      4: '基础寻访',
      5: '启程寻访',
      101: '限定申领',
      102: '常驻申领',
      103: '重构申领',
    },
    standard: [4, 102],
    weaponBanners: [],
  },
  {
    key: 'neverness',
    name: '异环',
    table: '',
    infoTable: '',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 5,
    fourRank: 4,
    banners: {
      1: '限定棋盘',
      2: '标准棋盘',
      3: '弧盘研募',
    },
    standard: [2],
    /*
     * 弧盘研募（3）是异环唯一的武器池。
     *
     * 以前这里是空数组，指望 itemKind() 的 `gachaType >= 100` 兜底 —— 但那个
     * 100 偏移是**终末地**的池号约定（武器池 101/102/103），异环的武器池是 3 号，
     * `3 >= 100` 永远为 false，两处兜底同时失效：武器抽数全被算进角色池垫数，
     * 抽到五星武器还会把角色池清零。这里按池号显式声明，不再依赖那个偏移。
     */
    weaponBanners: [3],
  },
  /*
   * 明日方舟。
   *
   * 它一直没能出现在抽卡页，不是因为同步没跑通，而是因为这里根本没有它：
   * arknights-gacha.js 把记录写进 gacha-imports.json 之后，loadGachaHistory
   * 只遍历 GAME_DEFS，方舟不在表里 —— 数据躺在文件里，界面上一栏都没有。
   *
   * 和米哈游那套的区别：
   *   - 没有本机 sqlite 库（table 空），记录全部来自导入/同步的那份 JSON；
   *   - 六星制（fiveRank 6 / fourRank 5），保底 99 抽；
   *   - 池子不分「角色/武器」，而是常驻 / 限定 / 中坚三类，且三类的保底
   *     各自独立。分类靠 GachaType，值来自 arknights-gacha.js 的 poolType()：
   *     1 = 常驻、2 = 限定（含联动）、3 = 中坚。
   */
  {
    key: 'arknights',
    name: '明日方舟',
    table: '',
    infoTable: '',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 6,
    fourRank: 5,
    banners: {
      1: '常驻寻访',
      2: '限定寻访',
      3: '中坚寻访',
    },
    standard: [1],
    weaponBanners: [],
  },
  /*
   * 鸣潮。
   *
   * 它一直读不到记录，不是因为同步没跑通 —— kuro-gacha.js 早就把 11 个卡池
   * 拉回来写进 gacha-imports.json 了，问题在这里：loadGachaHistory 只遍历
   * GAME_DEFS，而这张表里没有 wutheringwaves，数据躺在文件里、界面上一栏都没有。
   *
   * 和米哈游那套的区别：
   *   - 没有本机 sqlite 库（table 空），记录全部来自 imports 文件；
   *   - 五星制（fiveRank 5 / fourRank 4），限定角色 80 抽硬保底；
   *   - 池子按 GachaType 分：1 角色活动 / 2 武器活动 / 3 角色常驻 / 4 武器常驻，
   *     其余（新手、感恩、新旅、联动）都是常驻性质的活动池，归到 character。
   *     武器池靠 ItemType（kuro-gacha 写的是接口里的 resourceType）判，
   *     但接口对武器不下发统一文案，所以同时用 GachaType 兜一层。
   */
  {
    key: 'wutheringwaves',
    name: '鸣潮',
    table: '',
    infoTable: '',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 5,
    fourRank: 4,
    banners: {
      1: '角色活动唤取',
      2: '武器活动唤取',
      3: '角色常驻唤取',
      4: '武器常驻唤取',
      5: '新手唤取',
      6: '新手自选唤取',
      7: '感恩定向唤取',
      8: '角色新旅唤取',
      9: '武器新旅唤取',
      10: '角色联动唤取',
      11: '武器联动唤取',
    },
    standard: [3, 4],
    weaponBanners: [2, 4, 9, 11],
  },
  /*
   * 蓝色星原：旅谣（2026-12-21 新增）。
   *
   * 官方没有公开的 HTTP 抽卡接口（历史记录走加密的游戏协议），记录全部来自导入：
   * 星图 / yoyo-gate 导出的 yoyo-data（data.json）或 yoyo-gacha，以及 AP-Url 的 OCR 导出。
   * 五类观测池各自独立计保底：
   *   1 弦定观测（限定角色，90）/ 9 角色常驻（90）/ 2 羁点观测（限定灵子，80）/
   *   10 灵子常驻（80）/ 8 新手观测（30）。
   * 限定池跨期继承，同一分类（category）共用一条垫数；常驻与限定互不相通。
   * 分类直接按 GachaType（= category）查 poolBanners，不走 itemKind（角色池里抽到的低星灵子
   * 只是陪跑，不能算进灵子池垫数，和绝区零音擎陪跑同一类坑）。
   */
  {
    key: 'azurpromilia',
    name: '蓝色星原：旅谣',
    table: '',
    infoTable: '',
    infoId: 'Id',
    infoName: 'Name',
    infoIcon: 'Icon',
    fiveRank: 5,
    fourRank: 4,
    banners: {
      1: '弦定观测',
      2: '羁点观测',
      8: '新手观测',
      9: '角色常驻',
      10: '灵子常驻',
    },
    standard: [9, 10],
    weaponBanners: [],
    poolBanners: {
      1: 'limited',
      9: 'standard',
      2: 'spirit',
      10: 'spiritStandard',
      8: 'novice',
    },
  },
];

let sqlModule = null;
let cache = { path: '', mtime: 0, metaAt: 0, data: null };

const META_TTL = 2 * 60 * 60 * 1000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function getSql() {
  // 启动器被原地覆盖 app.asar 后，旧进程可能还缓存着旧包的 asar 头，用旧偏移
  // 读新文件会正好落进 sql-wasm.js 的源码文本里，把 "SIni" 当成 wasm 喂给
  // WebAssembly.instantiate，抛晦涩的 "expected magic word"。磁盘上的 wasm
  // 本身是好的，代码修不了陈旧头，只能在喂进去之前快速失败、给一句能照做的
  // 中文指引。预检读的是和 initSqlJs 的 locateFile 完全相同的路径，陈旧头时
  // 两者会读到同样的错字节，所以预检能提前拦住；完全退出重开后即可恢复。
  const hint = '抽卡数据库组件读取异常，请完全退出启动器后重新打开';
  if (!sqlModule) {
    const wasmPath = path.join(__dirname, 'vendor', 'sql-wasm.wasm');
    let head;
    try {
      head = fs.readFileSync(wasmPath).subarray(0, 4);
    } catch {
      throw new Error(hint);
    }
    if (
      head.length !== 4 ||
      head[0] !== 0x00 ||
      head[1] !== 0x61 ||
      head[2] !== 0x73 ||
      head[3] !== 0x6d
    ) {
      // 魔数不是 \0asm：wasm 内容被陈旧 asar 头读歪了。抛错前 sqlModule 仍为
      // null，下次调用（重启后）会重新预检重试。
      throw new Error(hint);
    }
    try {
      // 保留原有 locateFile 初始化方式：纯 Node 与 asar 内都已验证可用。
      sqlModule = await initSqlJs({
        locateFile: (file) => path.join(__dirname, 'vendor', file),
      });
    } catch (error) {
      const text = String(error && error.message ? error.message : error || '');
      // 其它 wasm 初始化异常（如 Aborted(CompileError...)）也统一成人话指引，
      // 别让晦涩英文冒泡；不含这些关键词的错误原样抛出，不吞。
      if (/magic word|WebAssembly/i.test(text)) throw new Error(hint);
      throw error;
    }
  }
  return sqlModule;
}

function normalizeIcon(icon) {
  if (!icon) return null;
  return String(icon).replace(/^http:/i, 'https:');
}

function addEntry(map, id, name, icon) {
  if (id === undefined || id === null) return;
  map.set(String(id), { name: String(name || ''), icon: normalizeIcon(icon) });
}

async function fetchGenshinMeta() {
  const response = await fetch(
    'https://api-takumi.mihoyo.com/event/platsimulator/config?gids=2&game=hk4e',
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) }
  );
  if (!response.ok) throw new Error(`原神元数据 HTTP ${response.status}`);
  const json = await response.json();
  if (json.retcode !== 0) throw new Error(json.message || '原神元数据返回错误');
  const map = new Map();
  for (const item of json.data?.all_avatar || []) addEntry(map, item.id, item.name, item.icon);
  for (const item of json.data?.all_weapon || []) addEntry(map, item.id, item.name, item.icon);
  return map;
}

async function fetchStarRailMeta() {
  const response = await fetch(
    'https://api-takumi.mihoyo.com/event/rpgsimulator/config?game=hkrpg',
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) }
  );
  if (!response.ok) throw new Error(`星穹铁道元数据 HTTP ${response.status}`);
  const json = await response.json();
  if (json.retcode !== 0) throw new Error(json.message || '星穹铁道元数据返回错误');
  const map = new Map();
  for (const item of json.data?.avatar || [])
    addEntry(map, item.item_id, item.item_name, item.new_icon_url || item.icon_url);
  for (const item of json.data?.equipment || [])
    addEntry(map, item.item_id, item.item_name, item.new_icon_url || item.icon_url);
  return map;
}

async function fetchZzzMeta() {
  const response = await fetch(
    'https://starward-static.scighost.com/metadata/v1/zzz/ZZZGachaInfo.nap_cn.zh-cn.json',
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) }
  );
  if (!response.ok) throw new Error(`绝区零元数据 HTTP ${response.status}`);
  const json = await response.json();
  if (json.retcode !== 0) throw new Error(json.message || '绝区零元数据返回错误');
  const map = new Map();
  for (const item of json.data?.list || []) addEntry(map, item.id, item.name, item.icon);
  return map;
}

const META_FETCHERS = {
  genshin: fetchGenshinMeta,
  starrail: fetchStarRailMeta,
  zzz: fetchZzzMeta,
};

/**
 * 终末地 / 异环没有官方图鉴接口，用导入记录自身补一份 id -> 名称 的映射，
 * 至少保证不同渠道包改名时能显示记录里的原始名称。
 */
function metaFromImports(rows) {
  const map = new Map();
  for (const row of rows) {
    const id = String(row.ItemId || '');
    if (!id || map.has(id)) continue;
    map.set(id, { name: String(row.Name || ''), icon: null });
  }
  return map;
}

function serializeMeta(maps) {
  const games = {};
  for (const [key, map] of Object.entries(maps)) {
    games[key] = Object.fromEntries(map);
  }
  return games;
}

function deserializeMeta(games) {
  const result = {};
  for (const key of Object.keys(META_FETCHERS)) {
    const map = new Map();
    for (const [id, item] of Object.entries(games?.[key] || {})) {
      if (item && item.name) map.set(String(id), { name: item.name, icon: normalizeIcon(item.icon) });
    }
    result[key] = map;
  }
  return result;
}

async function loadOfficialMeta(cachePath, force = false) {
  let stored = null;
  try {
    stored = JSON.parse(await fs.promises.readFile(cachePath, 'utf8'));
  } catch {
    stored = null;
  }
  if (!force && stored && Date.now() - Number(stored.updatedAt || 0) < META_TTL) {
    return { maps: deserializeMeta(stored.games), updatedAt: stored.updatedAt };
  }

  const maps = stored ? deserializeMeta(stored.games) : {};
  await Promise.all(
    Object.entries(META_FETCHERS).map(async ([key, fetcher]) => {
      try {
        maps[key] = await fetcher();
      } catch (error) {
        console.warn('更新抽卡元数据失败：', key, error.message);
        if (!maps[key]) maps[key] = new Map();
      }
    })
  );
  const updatedAt = Date.now();
  try {
    await fs.promises.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.promises.writeFile(
      cachePath,
      JSON.stringify({ updatedAt, games: serializeMeta(maps) }),
      'utf8'
    );
  } catch {
    /* cache write is best-effort */
  }
  return { maps, updatedAt };
}

function bannerName(def, type) {
  return def.banners[type] || `卡池 ${type}`;
}

// 抽卡分类：角色池 / 武器池 / 常驻池 / 邦布池
// 只按「记录本身」判断，不依赖卡池名字，卡池改名也不影响分类。
// 各游戏对武器的叫法不同，必须全部列上：
//   原神 武器 / 星铁 光锥 / 绝区零 音擎 / 终末地·异环 weapon(w-引擎)
function itemKind(def, row) {
  /*
   * 100+ 的池号偏移**只对终末地成立**（它的武器池是 101/102/103）。
   * 异环的武器池是 3 号，`3 >= 100` 永远为 false —— 以前这里把两款游戏并成一个
   * 条件，导致异环的武器抽数全被算进角色池垫数。异环已改为在 weaponBanners
   * 里显式声明 [3]，这里不再让它借道这个偏移。
   *
   * 原神/星铁/绝区零的 100/200/301/302 是「卡池类型」，同样不能当成武器。
   */
  const usesWeaponTypeRange = def.key === 'endfield';
  const gachaType = Number(row.GachaType);
  const itemType = String(row.ItemType || '').toLowerCase();
  if (/邦布|bangboo/.test(itemType)) return 'bangboo';
  /*
   * 光锥（星铁）以前漏了：只写了音擎。星铁的光锥池（12）靠 weaponBanners 兜住，
   * 所以没暴露出问题；但角色池（11）里抽角色时掉的低星光锥同样会被当成「角色」，
   * 反过来把垫数算错。这和绝区零「陪跑音擎被算进武器池」是同一类错误，一并补齐。
   */
  if (itemType === 'weapon' || /音擎|光锥|w-?engine|light ?cone|弧盘/.test(itemType)) return 'weapon';
  return usesWeaponTypeRange && gachaType >= 100 ? 'weapon' : 'character';
}

function isStandardRow(def, row) {
  return (def.standard || []).includes(Number(row.GachaType));
}

/*
 * 一次十连的 10 条记录时间戳完全相同，真实抽卡顺序要看 pos：
 * 接口按 pos 降序返回，而真实顺序是 pos 升序（gacha-import.js 落盘时已按此排好）。
 * 这里给「五星记录」列表按时间降序排列时，同一秒内还需要用 pos 做二次比较，
 * 否则同秒出的几个五星会保持落盘的升序，最后抽出的那个反而被排到下面。
 * pos 的来源有两种：导入记录自带 pos 字段（终末地网页获取即如此，pos = seqId），
 * 明日方舟则从 Id 里抠，Id 形如 ak-<gachaTs>-<pos>-<charId>。
 */
function recordPos(record) {
  const direct = Number(record && record.pos);
  if (Number.isFinite(direct)) return direct;
  const matched = /^ak-\d+-(\d+)-/.exec(String((record && record.Id) || ''));
  return matched ? Number(matched[1]) : NaN;
}

function categoryOf(def, row) {
  /*
   * 明日方舟是另一套分类口径：没有角色池 / 武器池的概念，池子按
   * 常驻 / 限定 / 中坚分，三类的保底各自独立。GachaType 由
   * arknights-gacha.js 的 poolType() 逐条按 poolId 判定：
   *   1 = 常驻（NORM / SINGLE / DOUBLE / ATTAIN / SPECIAL / RETURN）
   *   2 = 限定（LIMITED / LINKAGE）
   *   3 = 中坚（CLASSIC / FESCLASSIC）
   * 前端 gachaOverview 的 POOLS 用的就是 limited / standard / classic 这三个键，
   * 必须同名返回，否则 breakdown 里查不到、三张卡全是空的。
   */
  if (def.key === 'arknights') {
    const type = Number(row.GachaType);
    if (type === 2) return 'limited';
    if (type === 3) return 'classic';
    return 'standard';
  }
  /*
   * 蓝色星原：按观测分类（category）分池，五类各自独立计保底，互不相通。
   *   1 弦定观测（限定角色）→ limited；9 角色常驻 → standard；
   *   2 羁点观测（限定灵子）→ spirit；10 灵子常驻 → spiritStandard；8 新手观测 → novice。
   * 前端 gachaOverview 的 POOLS 用的就是这五个键，每个键一张池卡、各自显示垫数。
   */
  if (def.key === 'azurpromilia') {
    const type = Number(row.GachaType);
    if (type === 1) return 'limited';
    if (type === 2) return 'spirit';
    if (type === 8) return 'novice';
    if (type === 10) return 'spiritStandard';
    return 'standard';
  }
  const type = Number(row.GachaType);
  /*
   * 有 poolBanners 的游戏（星铁、绝区零）必须**先按频段**归类，再走
   * itemKind 兜底 —— 顺序反了会出大错：
   *   · 星铁角色活动跃迁（11/2）每抽陪跑是光锥，itemKind 先判就整池被
   *     归进武器池（实测角色池只剩 375 抽、武器池 4542 抽，出金间隔全
   *     变成几抽十几抽，就是用户看到的）；
   *   · 绝区零代理人频段（2）陪跑全是音擎，同理。
   * 保底本就按频段独立累计，poolBanners 是权威表；itemKind 只在频段
   * 未知（记录缺 GachaType）时才兜底。
   */
  if (def.poolBanners && def.poolBanners[type]) return def.poolBanners[type];
  // 没有 poolBanners 的游戏，或该 GachaType 不在表里时，再按物品类型 / 横幅归类
  if ((def.bangbooBanners || []).includes(type) || itemKind(def, row) === 'bangboo') return 'bangboo';
  if (itemKind(def, row) === 'weapon' || (def.weaponBanners || []).includes(type)) return 'weapon';
  if (isStandardRow(def, row)) return 'standard';
  return 'character';
}

// 分类统计：对每个子集复用 summarize，避免两套口径。
// 注意 withBreakdown=false，防止递归。
function buildBreakdown(def, list, infoMap) {
  const pick = (kind) =>
    summarize(def, list.filter((row) => categoryOf(def, row) === kind), infoMap, false)[0] || null;
  if (def.key === 'arknights') {
    /*
     * 方舟三类池子；前端三张卡永远都摆（哪怕 0 抽），所以这里也要给全。
     * 没抽过的池子给一个空壳而不是 null —— 前端 gachaPoolCard 会读
     * poolData.total / five / four，null 会在那块直接抛错。
     */
    const empty = () => ({
      total: 0,
      five: 0,
      four: 0,
      low: 0,
      currentPity: 0,
      fiveRate: 0,
      fourRate: 0,
      averagePity: 0,
      luckiest: 0,
      fivePulls: 0,
      weaponFive: 0,
      bangbooFive: 0,
      charFive: 0,
      firstTime: null,
      lastTime: null,
      pities: [],
      pityExact: false,
      fiveHistory: [],
      fourHistory: [],
      recentFive: [],
      breakdown: null,
    });
    const pickOr = (kind) => pick(kind) || empty();
    return {
      limited: pickOr('limited'),
      standard: pickOr('standard'),
      classic: pickOr('classic'),
    };
  }
  if (def.key === 'azurpromilia') {
    return {
      limited: pick('limited'),
      standard: pick('standard'),
      spirit: pick('spirit'),
      spiritStandard: pick('spiritStandard'),
      novice: pick('novice'),
    };
  }
  return {
    character: pick('character'),
    weapon: pick('weapon'),
    standard: pick('standard'),
    bangboo: pick('bangboo'),
    /*
     * 联动跃迁（星铁 21 / 22）：保底与常规跃迁独立，单开一栏。
     * 只有星铁会有这一项，其它游戏恒为 null，前端按「有没有数据」决定画不画。
     */
    collab: pick('collab'),
  };
}

function readRows(db, def) {
  const exists = db.exec(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${def.table}'`
  );
  if (!exists.length) return [];
  // 星铁表带 GachaId（每个角色 UP 池一个）；原神/绝区零没有。探测一下，
  // 有就带出来 —— 保底必须按「卡池」各自累计，同一 GachaType 下多个角色池
  // 混着连加会跨池虚高（昔涟 101、制胜的瞬间 124 超 90 硬保底正是这个原因）。
  const cols = db.exec(`PRAGMA table_info(${def.table})`);
  const hasGachaId = cols.some((r) => r.values.some((c) => String(c[1]).toLowerCase() === 'gachaid'));
  const selectCols = hasGachaId ? 'Uid, Id, Name, Time, ItemId, ItemType, RankType, GachaType, GachaId' : 'Uid, Id, Name, Time, ItemId, ItemType, RankType, GachaType';
  const stmt = db.prepare(
    `SELECT ${selectCols} FROM ${def.table} ORDER BY Time ASC, Id ASC`
  );
  const rows = [];
  const seen = new Set();
  while (stmt.step()) {
    const row = stmt.getAsObject();
    // 去重键必须保留 Id：Starward 的 Id 是按十连批次复用的，不是每抽独有。
    // 同秒同物品同星在十连里本就会重复出现（不同 Id），去掉它们会把真实
    // 抽卡误删、垫数虚低。只有「同 Id + 同秒 + 同物品 + 同星级」才是
    // Starward 同步写入的真重复，才该删。
    const key = `${row.Uid}|${row.Time}|${row.ItemId}|${row.Name}|${row.RankType}|${row.Id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  stmt.free();
  return rows;
}

function readInfoMap(db, def) {
  const map = new Map();
  try {
    const exists = db.exec(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='${def.infoTable}'`
    );
    if (!exists.length) return map;
    const stmt = db.prepare(
      `SELECT ${def.infoId} AS ItemId, ${def.infoName} AS Name, ${def.infoIcon} AS Icon FROM ${def.infoTable}`
    );
    while (stmt.step()) {
      const row = stmt.getAsObject();
      const icon = row.Icon ? String(row.Icon).replace(/^http:/i, 'https:') : null;
      map.set(String(row.ItemId), { name: row.Name, icon });
    }
    stmt.free();
  } catch {
    /* icon metadata is optional */
  }
  return map;
}

function summarize(def, rows, infoMap, withBreakdown = true) {
  /*
   * 这里原本还有一个 usesWeaponTypeRange 局部变量，但函数体内一次都没用到 ——
   * 是从 itemKind() 复制过来的残骸。武器判定统一走 categoryOf() -> itemKind()，
   * 删除以免以后有人照着它再写一版池号偏移。
   */
  const byUid = new Map();
  for (const row of rows) {
    const uid = String(row.Uid);
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid).push(row);
  }

  const users = [];
  for (const [uid, list] of byUid) {
    const five = list.filter((row) => Number(row.RankType) === def.fiveRank);
    const four = list.filter((row) => Number(row.RankType) === def.fourRank);
    const byType = new Map();
    for (const row of list) {
      const type = Number(row.GachaType);
      if (!byType.has(type)) byType.set(type, []);
      byType.get(type).push(row);
    }
    // 保底按「卡池」分组：星铁带 GachaId，同 GachaType 下每个角色 UP 池是
    // 独立的保底池，必须各自累计；原神/绝区零没有 GachaId，退化为按 GachaType
    // 分组（同类型池保底本就共享）。key = `${type}|${gachaId}`。
    const byBanner = new Map();
    for (const row of list) {
      const type = Number(row.GachaType);
      const gachaId = row.GachaId === undefined || row.GachaId === null ? '' : String(row.GachaId);
      const key = gachaId ? `${type}|${gachaId}` : `${type}`;
      if (!byBanner.has(key)) byBanner.set(key, { type, gachaId, pulls: [] });
      byBanner.get(key).pulls.push(row);
    }

    const pities = [];
    /*
     * 不参与保底的频段（绝区零 102 音擎回响：整池没有 S 级，只送十连）。
     * 这类池子必须排除在垫数之外，否则「0 个 S 级」会让已垫恒等于它的抽数。
     * 抽数和记录仍保留在 total / fiveHistory 之外的地方照常统计，只是不算垫。
     */
    const nonPity = new Set(def.nonPityBanners || []);
    for (const [key, group] of byBanner) {
      const { type, pulls } = group;
      if (nonPity.has(type)) continue;
      let lastFiveIndex = -1;
      for (let i = 0; i < pulls.length; i += 1) {
        if (Number(pulls[i].RankType) === def.fiveRank) lastFiveIndex = i;
      }
      const pity = pulls.length - lastFiveIndex - 1;
      const fiveList = pulls.filter((item) => Number(item.RankType) === def.fiveRank);
      pities.push({
        type,
        gachaId: group.gachaId || null,
        // 星铁同 GachaType 下多个角色池时，name 带上 GachaId 区分，
        // 避免几个池子都显示「角色活动跃迁」分不清。
        name: group.gachaId ? `${bannerName(def, type)}#${group.gachaId}` : bannerName(def, type),
        category: categoryOf(def, pulls[0]),
        pulls: pulls.length,
        five: fiveList.length,
        pity: lastFiveIndex >= 0 ? pity : pulls.length,
        lastFive: lastFiveIndex >= 0 ? pulls[lastFiveIndex].Time : null,
        // 这一池最后一次抽卡的时间：选出「当前正在垫的那一池」用它（见 currentPity）
        lastPull: pulls[pulls.length - 1] ? pulls[pulls.length - 1].Time : null,
      });
    }
    pities.sort((a, b) => b.pulls - a.pulls);

    /*
     * 「已垫」只代表**当前在抽的那一池**攒到哪了。
     *
     * 以前这里是 `Math.max(...pities.map(p => p.pity))`，取「各池垫数的最大值」，
     * 结果是垫数被一个用户早就没在抽的池子决定：
     *   · 原神角色池显示 81（来自集录祈愿 400 的 81 抽），而真正在抽的角色活动
     *     祈愿 301 只垫了 4；
     *   · 星铁角色池显示 46（来自 type 21 的 46 抽），而主力池 11 只垫了 4。
     * 用户看到「已垫 81」再去抽，和游戏里的实际保底进度完全对不上。
     *
     * 现在改成：按最后一次抽卡时间，取**最近还在抽**的那一池。同一时间戳（十连）
     * 时退回垫数较大的那个，保证结果稳定可复现。
     */
    const activePity = pities.reduce((best, item) => {
      if (!best) return item;
      const byTime = String(item.lastPull || '').localeCompare(String(best.lastPull || ''));
      if (byTime !== 0) return byTime > 0 ? item : best;
      return (item.pity || 0) > (best.pity || 0) ? item : best;
    }, null);

    // 逐池统计垫数：保底只在同一卡池内累计，跨池连加会算错。
    const fiveDetails = [];
    // 按单卡池累计：星铁同 GachaType 下多个角色池，保底各自独立，
    // 跨池连加会虚高（昔涟 101、制胜的瞬间 124 超 90 硬保底的根因）。
    for (const [key, group] of byBanner) {
      const { type, gachaId, pulls } = group;
      let counter = 0;
      for (const row of pulls) {
        counter += 1;
        if (Number(row.RankType) !== def.fiveRank) continue;
        const info = infoMap.get(String(row.ItemId));
        fiveDetails.push({
          name: (info && info.name) || row.Name,
          // row.icon 是给原神补的：那边 ItemId 恒为空串，infoMap 永远查不到
          icon: (info && info.icon) || row.icon || null,
          time: row.Time,
          /*
           * 方舟的卡池有具体池名（「石白深蓝之夜」这种），比只写「限定寻访」
           * 有用得多 —— 用户看图就是想知道这个六星是哪个池出的。
           * 其它游戏没有 poolName，照旧回落到 GachaType 对应的卡池名。
           */
          banner: row.poolName || bannerName(def, type),
          pity: counter,
          gachaType: type,
          gachaId: gachaId || null,
          // 与 categoryOf 保持同一口径（绝区零的邦布/音擎是中文名，直接看记录）
          itemType: categoryOf(def, row),
          /*
           * 方舟的 UP / 首次获得是鹰角服务端判定好的，记录里自带 up / isNew。
           * 前端 gachaJudgeBadges 直接读这两个字段打「UP / 歪 / NEW」标签 ——
           * 不把它们带到 fiveDetails 上，方舟的六星就永远没有欧非标记。
           * 其它游戏没有这两个字段，带过去是 undefined，前端也不会画。
           */
          up: row.up === true ? true : row.up === false ? false : null,
          isNew: row.isNew === true,
          poolName: row.poolName || '',
          // 排序用：同一秒内靠 Id / pos 还原真实抽卡先后，见 recordPos 注释
          Id: row.Id,
          pos: row.pos,
        });
        counter = 0;
      }
    }

    /*
     * 新的在前，供「五星记录」列表直接渲染。
     * 同一秒内还要按 pos 降序 —— 否则十连里同秒出的两个五星会保持落盘的
     * 升序排列，最后抽出的那个反而排在下面（例如同一次十连里小刻在前、
     * 黎风在后，但黎风才是最后抽出的，应该显示在最上面）。
     */
    fiveDetails.sort((a, b) => {
      const byTime = String(b.time).localeCompare(String(a.time));
      if (byTime !== 0) return byTime;
      const pa = recordPos(a);
      const pb = recordPos(b);
      if (Number.isFinite(pa) && Number.isFinite(pb) && pa !== pb) return pb - pa;
      return 0;
    });

    // 四星明细：合并版抽卡页的「4★」一栏要按名字聚合出次数榜
    const fourDetails = [];
    for (const pulls of byType.values()) {
      for (const row of pulls) {
        if (Number(row.RankType) !== def.fourRank) continue;
        const info = infoMap.get(String(row.ItemId));
        fourDetails.push({
          name: (info && info.name) || row.Name,
          icon: (info && info.icon) || row.icon || null,
          time: row.Time,
          itemType: categoryOf(def, row),
        });
      }
    }

    /*
     * 记录里没有低于四星的抽卡时（很多 UIGF 导出只存四星以上），
     * 垫数会把四星也算进去，只能当参考值。
     *
     * 必须排除 RankType = 0：缺 rank_type 字段的记录会被归一成 0（见
     * gacha-import.js 的 `Number(item.rank_type || item.rarity) || 0`），
     * 而 `0 < fourRank` 恒为真 —— 那样「有字段缺失」会被误判成「有低星明细」，
     * 界面把偏大的垫数标成「精确」。
     */
    const pityExact = list.some((row) => {
      const rank = Number(row.RankType);
      return rank > 0 && rank < def.fourRank;
    });

    const pityValues = fiveDetails.map((item) => item.pity);
    const averagePity = pityValues.length
      ? Math.round((pityValues.reduce((sum, value) => sum + value, 0) / pityValues.length) * 10) / 10
      : 0;
    const luckiest = pityValues.length ? Math.min(...pityValues) : 0;

    users.push({
      uid,
      total: list.length,
      five: five.length,
      four: four.length,
      // 低于四星的抽数（绝区零是 B 级，原神/铁道是 3★）
      low: list.filter((row) => Number(row.RankType) < def.fourRank).length,
      // 这个分类里当前攒下的垫抽：取最近还在抽的那一池（见上面 activePity 的注释）
      currentPity: activePity ? activePity.pity || 0 : 0,
      // 这一池叫什么，界面上可以直接写「音擎频段 已垫 9」而不是含糊的「已垫 9」
      currentPityName: activePity ? activePity.name : '',
      currentPityType: activePity ? activePity.type : null,
      fiveRate: list.length ? (five.length / list.length) * 100 : 0,
      fourRate: list.length ? (four.length / list.length) * 100 : 0,
      averagePity,
      luckiest,
      fivePulls: fiveDetails.length,
      weaponFive: fiveDetails.filter((item) => item.itemType === 'weapon').length,
      bangbooFive: fiveDetails.filter((item) => item.itemType === 'bangboo').length,
      charFive: fiveDetails.filter((item) => item.itemType === 'character').length,
      firstTime: list[0] ? list[0].Time : null,
      lastTime: list[list.length - 1] ? list[list.length - 1].Time : null,
      pities,
      pityExact,
      fiveHistory: fiveDetails.slice(0, 300),
      fourHistory: fourDetails.slice(0, 600),
      recentFive: fiveDetails.slice(0, 12),
      breakdown: withBreakdown ? buildBreakdown(def, list, infoMap) : null,
    });
  }

  users.sort((a, b) => b.total - a.total);
  return users;
}

async function loadGachaHistory(dbPath, metaCachePath, force = false, importsPath = '') {
  const importGroups = importsPath ? readImportGroups(importsPath) : [];
  const dbExists = Boolean(dbPath && fs.existsSync(dbPath));
  if (!dbExists && !importGroups.length) {
    throw new Error('本机还没有可读取的抽卡记录，先在线同步或用 UIGF 导入一份吧');
  }
  const stat = dbExists ? fs.statSync(dbPath) : null;
  let importMtime = 0;
  if (importsPath) {
    try {
      importMtime = fs.statSync(importsPath).mtimeMs;
    } catch {
      importMtime = 0;
    }
  }
  /*
   * 原神的头像图鉴，必须在缓存判定之前拿到：图鉴是后加的功能，老缓存里
   * 一条记录的图标都没有。不把它算进缓存判定的话，用户升级后要等两小时
   * （META_TTL）缓存过期才看得见头像，会以为这功能根本没做。
   * 拉不到就是 null，下面跳过补图标，不影响其它游戏。
   */
  const genshinIcons = await loadIcons(
    path.join(path.dirname(metaCachePath), 'genshin-icons.json'),
    force
  ).catch(() => null);
  const genshinIconsAt = genshinIcons ? Number(genshinIcons.updatedAt || 0) : 0;
  // 鸣潮的抽卡记录没有 icon 字段，用库街区 wiki 图鉴按名字补头像
  const kuroIcons = await loadKuroIcons(
    path.join(path.dirname(metaCachePath), 'kuro-icons.json'),
    force
  ).catch(() => null);
  const kuroIconsAt = kuroIcons ? Number(kuroIcons.updatedAt || 0) : 0;

  /*
   * 官方图鉴（角色/武器的名称与官方立绘）也要参与缓存判定。
   *
   * 缓存里一直写着 metaAt，但命中判定从没读过它 —— 于是注释承诺的
   * 「图鉴更新过（新角色上线）就得重算」只对两份 icon 文件生效，
   * 官方 meta 变了（新角色、改名）缓存照样复用，用户看到的是没头像的旧数据。
   *
   * 这里只读磁盘上那份缓存文件的 updatedAt（不触发任何网络请求），
   * 所以不会造成「先拉 meta 才能判缓存」的循环依赖。
   */
  let officialMetaAt = 0;
  try {
    const raw = await fs.promises.readFile(metaCachePath, 'utf8');
    officialMetaAt = Number(JSON.parse(raw).updatedAt || 0);
  } catch {
    /* 没有 meta 缓存就按 0 处理，下面的判定自然不命中 */
  }

  /*
   * 冷启动直接复用上次缓存，不重新获取（2026-11-29 用户要求）。
   * 缓存按「数据文件 / 导入文件 / 图鉴是否变化」判定，而不是固定时间：
   * 抽卡库没变（mtime 没动）、导入没变、官方图鉴没更新，就沿用上次的结果；
   * 有新抽卡、导入变了或图鉴更新过，才会重新加载。
   * 不再用 META_TTL 做固定时间过期 —— 那样每次冷启动间隔超过两小时，
   * 缓存就会作废、重新拉一遍抽卡记录。
   */
  if (
    !force &&
    cache.path === (dbExists ? dbPath : importsPath) &&
    cache.mtime === (stat ? stat.mtimeMs : importMtime) &&
    cache.importMtime === importMtime &&
    // 图鉴更新过（新角色上线）就得重算，否则新抽到的角色没有头像
    cache.iconsAt === genshinIconsAt &&
    cache.kuroIconsAt === kuroIconsAt &&
    // 官方 meta 同样参与判定（字段一直写着，以前从没读过）
    Number(cache.metaAt || 0) === officialMetaAt &&
    cache.data
  ) {
    return cache.data;
  }

  const meta = await loadOfficialMeta(metaCachePath, force);
  // 终末地 / 异环的图鉴（名称 + 官方立绘），失败时返回空表，不影响抽卡页
  const gachaMeta = await loadGachaMeta(
    path.join(path.dirname(metaCachePath), 'gacha-meta-ext.json'),
    force
  ).catch(() => ({ endfield: {}, neverness: {} }));
  const endfieldMeta = gachaMeta.endfield || {};
  const nevernessMeta = gachaMeta.neverness || {};
  let db = null;
  try {
    if (dbExists) {
      const SQL = await getSql();
      let buffer;
      try {
        buffer = fs.readFileSync(dbPath);
      } catch (error) {
        throw new Error(`读取抽卡数据库失败：${error.message}`);
      }
      db = new SQL.Database(buffer);
    }
    const games = [];
    for (const def of GAME_DEFS) {
      const rows = db ? readRows(db, def) : [];
      const infoMap = db ? readInfoMap(db, def) : new Map();
      for (const [id, item] of meta.maps[def.key] || []) {
        if (item && item.name) infoMap.set(id, item);
      }
      for (const group of importGroups) {
        if (group.game !== def.key) continue;
        rows.push(...group.records);
      }
      if (!META_FETCHERS[def.key]) {
        // 先用导入记录里的原始名称兜底（保证有名字可显示）
        for (const [id, item] of metaFromImports(rows)) {
          if (item.name && !infoMap.has(id)) infoMap.set(id, item);
        }
        // 再用官网图鉴补图标和更规范的名称
        if (def.key === 'endfield') {
          for (const row of rows) {
            const id = String(row.ItemId || '');
            if (!id) continue;
            // 角色：chr_0009_azrila → 剥出 slug 查官网干员页索引；
            // 武器：wpn_lance_0004 → 直接查社区图鉴仓库的武器表
            const slug = id.replace(/^chr_\d+_/, '');
            const hit =
              endfieldMeta.bySlug?.[slug] ||
              endfieldMeta.bySlug?.[ENDFIELD_SLUG_ALIAS[slug] || ''] ||
              endfieldMeta.byName?.[String(row.Name || '')] ||
              (id.startsWith('wpn_') ? endfieldMeta.weapons?.[id] : null);
            if (!hit) continue;
            const existing = infoMap.get(id) || {};
            infoMap.set(id, {
              name: existing.name || hit.name || '',
              icon: hit.icon || existing.icon || null,
            });
          }
        } else if (def.key === 'neverness') {
          for (const row of rows) {
            const id = String(row.ItemId || '');
            const name = String(row.Name || '');
            const hit =
              nevernessMeta.items?.[id] ||
              nevernessMeta.byName?.[name];
            if (!hit) continue;
            const existing = infoMap.get(id) || {};
            infoMap.set(id, {
              name: existing.name || hit.name || '',
              icon: hit.icon || existing.icon || null,
            });
          }
        }
      }
      if (def.key === 'azurpromilia') {
        /*
         * 蓝色星原：yoyo-data 行里没有名字和星级，只有 item_type + item_id。
         * 用内置字典按「类型 + 物品 id」补名字（角色与灵子 id 可能重号，必须带类型），
         * 再顺手把 RankType 缺失的记录按字典星级补齐，否则 5 星会被当成 0 星不算出金。
         */
        for (const row of rows) {
          const type = String(row.ItemType || '').toLowerCase() === 'spirit' ? 9 : 1;
          const id = String(row.ItemId || '');
          const hit = id ? azurItemInfo(type, id) : null;
          if (hit && hit.name && !infoMap.has(id)) {
            infoMap.set(id, { name: hit.name, icon: null });
          }
          if (hit && !Number(row.RankType)) row.RankType = Number(hit.stars) || 0;
        }
      }
      const seen = new Set();
      const unique = [];
      for (const row of rows) {
        // 与 readRows 同一套口径：键必须含 Id。Starward 的 Id 是每抽独有，
        // 同秒同物品同星在十连里本就不同 Id，去掉 Id 会把真实抽卡误删、
        // 垫数虚低（用户反馈抽数太少、运气太好了正是这个）。只有同 Id 才是
        // 同步写入的真重复。
        const rid = row.ItemId === undefined || row.ItemId === null ? '' : String(row.ItemId);
        const rname = row.Name === undefined || row.Name === null ? '' : String(row.Name);
        const rrank = row.RankType === undefined || row.RankType === null ? '' : String(row.RankType);
        const rId = row.Id === undefined || row.Id === null ? '' : String(row.Id);
        const key = `${row.Uid}|${row.Time}|${rid}|${rname}|${rrank}|${rId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(row);
      }
      if (!unique.length) continue;
      unique.sort((a, b) => String(a.Time).localeCompare(String(b.Time)));
      /*
       * 原神的抽卡记录 ItemId 恒为空串（接口就不给），所以 infoMap 查不到图标，
       * 界面上头像位置只能空着。这里按名字去观测枢图鉴里对一遍，把图标直接
       * 补在 row 上 —— summarize 那边用 row.icon 兜底。
       * 图鉴拉不到就跳过，不能因为头像接口挂了让抽卡页打不开。
       */
      if (def.key === 'wutheringwaves' && kuroIcons) {
        for (const row of unique) {
          if (row.icon) continue;
          const name = String(row.Name || "").trim();
          if (!name) continue;
          const icon =
            kuroIcons.character?.[name] ||
            kuroIcons.weapon?.[name] ||
            kuroIcons.character?.[String(row.ItemId || "")] ||
            kuroIcons.weapon?.[String(row.ItemId || "")];
          if (icon) row.icon = icon;
        }
      }
      if (def.key === 'genshin' && genshinIcons) {
        const icons = genshinIcons;
        {
          for (const row of unique) {
            if (row.icon) continue;
            const name = String(row.Name || '').trim();
            if (!name) continue;
            const isWeapon = String(row.ItemType || '') === '武器';
            const icon = isWeapon
              ? icons.weapon?.[name] || icons.character?.[name] || ''
              : icons.character?.[name] || icons.weapon?.[name] || '';
            if (icon) row.icon = icon;
          }
        }
      }
      games.push({
        key: def.key,
        name: def.name,
        users: summarize(def, unique, infoMap),
      });
    }
    const data = {
      ok: true,
      path: dbExists ? dbPath : importsPath,
      source: dbExists ? 'starward' : 'uigf',
      loadedAt: new Date().toISOString(),
      /*
       * 内容指纹：前端轮询时用它判断「数据变没变」。
       *
       * 以前前端每 15 秒对整包数据做两次 JSON.stringify 再比字符串 ——
       * 多游戏多账号时那是几十万个字符的同步序列化，停在抽卡页不动都会卡一下。
       * 这里在主进程顺手算一个便宜的指纹（各游戏的抽数与五星数拼起来），
       * loadedAt 每次都变、不能用来比较，这个可以。
       */
      dataRev: games
        .map((g) => {
          const totals = (g.users || []).map((u) => `${u.uid}:${u.total}:${u.five}`).join(',');
          return `${g.key}[${totals}]`;
        })
        .join('|'),
      metaUpdatedAt: new Date(meta.updatedAt).toISOString(),
      gachaMetaUpdatedAt: gachaMeta.updatedAt
        ? new Date(gachaMeta.updatedAt).toISOString()
        : null,
      gachaMetaErrors: gachaMeta.errors || [],
      games,
    };
    cache = {
      path: dbExists ? dbPath : importsPath,
      mtime: stat ? stat.mtimeMs : importMtime,
      importMtime,
      metaAt: meta.updatedAt,
      iconsAt: genshinIconsAt,
      kuroIconsAt,
      data,
    };
    return data;
  } finally {
    if (db) db.close();
  }
}

module.exports = { loadGachaHistory };
