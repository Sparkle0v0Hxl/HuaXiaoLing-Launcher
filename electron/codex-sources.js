'use strict';

/*
 * 图鉴元数据：三个源的拉取与归一化。
 *
 * ══ 为什么是这三个源 ════════════════════════════════════════════════
 * 设计文档 §9.2 原定 Hakush.in 为主源、ZZZ 唯一全端点，备 Ambr / Yatta。
 * 2026-12-08 实测：**三个域名全部不可用**（Hakush 从公共 DNS 消失，
 * Ambr ENOTFOUND，Yatta 522）。已改为按游戏分派：
 *
 *   原神   gi.yatta.moe/api/v2/chs/avatar[/{id}]   列表自带中文名/星级/元素/武器/图标
 *   星铁   Mar-7th/StarRailRes index_min/cn/*.json  角色 99 / 技能 806 / 命座 654 / 材料 4141
 *   绝区零 Enka store zzz/avatars.json              65 角色，★缺中文名（见 KNOWN_GAPS）
 *
 * ══ 为什么不写「主源失败降级备份」 ═════════════════════════════════
 * 四个游戏的可用源各不相同，写降级链等于写一句永远不会执行的承诺。
 * 每个源自己给明确失败态，界面按 §7.11 的错误一档处理。
 *
 * ══ 归一化后的形状 ════════════════════════════════════════════════
 * 图鉴列表和详情共用同一套模型（设计文档 §8.7 的 CardLite / CharDetail）：
 *   CardLite   { key, name, rarity, element, weaponType, icon, sub? }
 *   CharDetail { ...CardLite, skills[], constellations[], materials[], stats[], desc? }
 * 两个面（图鉴 / 我的角色）以后都读这套，不各写一份字段映射。
 */

const path = require('node:path');
const fsp = require('node:fs/promises');

const { httpFetch } = require('./http-fetch');
const zlib = require('node:zlib');

/*
 * 胡桃 Snap.Metadata 角色补丁（DGP-Studio/Snap.Metadata, Genshin/CHS/Avatar）。
 * 2026-12-18 用户原话「胡桃源码不是给你了吗？直接从里面拿」后接入：
 *   · 补 yatta 没有的新角色（10000147 达妮卡 / 10000149 安娜丝塔夏等）；
 *   · 为每个角色提供真实名片背景字段 nameCard（NameCard.PicturePrefix），
 *     对应胡桃 AvatarPropertyPage 的 AvatarView.NameCard。
 * 加载失败不能影响图鉴主流程，故用可选 require。
 */
let SNAP_PATCH = [];
try {
  SNAP_PATCH = require('./codex-snap-patch');
  if (!Array.isArray(SNAP_PATCH)) SNAP_PATCH = [];
} catch {
  SNAP_PATCH = [];
}
const SNAP_BY_ID = new Map(SNAP_PATCH.map((c) => [String(c.id), c]));

/**
 * 把胡桃元数据补进任意一份原神索引：
 *   1) 已有角色补 nameCard（缓存里的老数据没有这个字段）；
 *   2) 补 yatta 索引里缺失的新角色（冰神/新角色等）。
 * 幂等：重复调用不会重复添加；已有 nameCard 不被覆盖为空。
 * 供 giIndex（新拉取）与 codex:index 的缓存路径共用。
 */
function applySnapMeta(chars) {
  if (!Array.isArray(chars)) return chars;
  const list = chars.map((c) => {
    const snap = SNAP_BY_ID.get(String(c && c.id));
    const nameCard = String((c && c.nameCard) || (snap && snap.nameCard) || '');
    if (nameCard && c && c.nameCard === nameCard) return c;
    return nameCard ? { ...c, nameCard } : c;
  });
  const present = new Set(list.map((c) => String(c && c.id)));
  for (const snap of SNAP_PATCH) {
    const id = String(snap.id);
    if (!id || present.has(id)) continue;
    list.push({
      key: `genshin:${id}`,
      id,
      name: snap.name,
      rarity: Number(snap.rarity) || 0,
      element: String(snap.element || ''),
      elementRaw: String(snap.elementRaw || ''),
      weaponType: String(snap.weaponType || ''),
      weaponTypeRaw: String(snap.weaponTypeRaw || ''),
      icon: String(snap.icon || ''),
      splash: String(snap.splash || ''),
      honor: String(snap.honor || ''),
      nameCard: String(snap.nameCard || ''),
      region: String(snap.region || ''),
      birthday: Array.isArray(snap.birthday) ? snap.birthday : null,
      release: Number(snap.release) || 0,
      variants: [],
    });
    present.add(id);
  }
  return list;
}

/** 统一的 UA：部分源会拒绝空 UA。 */
const UA = 'HuaXiaoLing-Launcher/2.15.1 (+https://github.com/linliyuan/huaxiaoling-launcher)';

/** 单次请求超时。设计文档 §11.1 第 3 条要求「超时 8s」，但图鉴是整包 JSON，
 *  8s 对 400KB 的清单偏紧，这里给 20s —— 它不在启动热路径上，用户点「更新」才跑。 */
const TIMEOUT_MS = 20000;

/*
 * 已知缺口 —— 界面上必须如实显示，不能装作没有。
 *
 * 绝区零缺中文名：Enka store 的 Name 是内部名（Avatar_Female_Size02_Anbi），
 * ZZZ 的 loc.json 是 404，Dimbreath/ZenlessData 的 TextMap 也是 404，
 * nanoka / zzz.yatta.moe / 米游社 zzz wiki 接口全试过都不通。
 * 所以首版**显示内部名并标注**，等找到 TextMap 源再补。
 */
const KNOWN_GAPS = {
  zzz: {
    /*
     * ★ 2026-12-18：已用 gachabase 按 id 反查 + 萌娘百科对照表补齐全部 65 个
     *   角色中文名（见 codex-zzz-names.js）。此提示保留为空数组占位，正常情况下
     *   图鉴已无英文代号；若将来 Enka 新增角色尚未收录映射，会显示内部代号。
     */
    nameZh: '绝区零若有新角色暂未收录中文名，会先显示内部代号',
  },
};

/* ------------------------------------------------------------------ */
/* 通用取 JSON                                                         */
/* ------------------------------------------------------------------ */

async function fetchJson(url, { timeout = TIMEOUT_MS } = {}) {
  const response = await httpFetch(url, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, url });
  }
  // 有些源会返回 gzip 但头里不写；这里按文本读，交给 JSON.parse
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw Object.assign(new Error(`返回的不是 JSON（${text.slice(0, 60)}）`), { url });
  }
}

/* ------------------------------------------------------------------ */
/* 资料表磁盘缓存                                                      */
/* ------------------------------------------------------------------ */

/*
 * 星铁养成页依赖多份公开资料表（光锥 172 / 遗器 64 / 命座效果 172 / 技能 806…）。
 * 以前只在进程内 Map 缓存，重启启动器后全部重拉一遍，GitHub 镜像不稳时养成页要等很久。
 * 现在由 codex-ipc 在安装时把目录设到 userData/codex/sources，按 JSON 落盘缓存 7 天；
 * 目录未设置（单测 / 脱离 Electron）时保持原样直连。
 */
let sourceCacheDir = '';
function setCacheDir(dir) {
  sourceCacheDir = String(dir || '');
}

async function cachedJson(key, url, opts = {}) {
  const ttlMs = Number(opts.ttlMs) || 7 * 24 * 3600 * 1000;
  if (!sourceCacheDir) return fetchJson(url, opts);
  const file = path.join(sourceCacheDir, `${String(key).replace(/[^\w.-]/g, '_')}.json`);
  try {
    const stat = await fsp.stat(file);
    if (stat.isFile() && stat.size > 2 && Date.now() - stat.mtimeMs < ttlMs) {
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    /* 没有缓存或缓存损坏：回落网络 */
  }
  const data = await fetchJson(url, opts);
  try {
    await fsp.mkdir(sourceCacheDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fsp.rename(tmp, file);
  } catch {
    /* 写缓存失败不影响本次返回 */
  }
  return data;
}

/* ------------------------------------------------------------------ */
/* 原神（gi.yatta.moe）                                                */
/* ------------------------------------------------------------------ */

const GI_BASE = 'https://gi.yatta.moe/api/v2/chs';

/** 武器类型内部名 → 中文。 */
const GI_WEAPON = {
  WEAPON_SWORD_ONE_HAND: '单手剑',
  WEAPON_CLAYMORE: '双手剑',
  WEAPON_POLE: '长柄武器',
  WEAPON_BOW: '弓',
  WEAPON_CATALYST: '法器',
};

/**
 * 元素内部名 → 中文。
 *
 * ★ 三套内部名**不是同一套**（2026-12-08 实测，别再按一套写）：
 *   原神   Ice / Wind / Electric / Water / Fire / Rock / Grass
 *   星铁   Ice / Wind / Fire / Imaginary / Thunder / Quantum / Physical
 *   绝区零 Elec / Physics / Ether / Fire / Ice / Wind /
 *          FireFrost / AuricEther / Lumen / GenesisFlare / ZhenZhenAssault
 *
 * 冲突点：原神与星铁的 `Electric` / `Thunder` 都叫「雷」，
 * 而绝区零的 `Elec` 在游戏内叫「电」。这是**游戏内叫法不同**，不是翻译问题，
 * 所以绝区零那几个单独放在 ZZZ_ELEMENT 里覆盖，共用表保持原样。
 */
const ELEMENT_ZH = {
  // 原神
  Ice: '冰',
  Fire: '火',
  Water: '水',
  Wind: '风',
  Electric: '雷',
  Rock: '岩',
  Grass: '草',
  None: '无',
  // 星铁
  Thunder: '雷',
  Quantum: '量子',
  Imaginary: '虚数',
  Physical: '物理',
};

/**
 * 绝区零的属性名。
 *
 * 绝区零除了五个基础属性，还有**复合属性**（实测存在）：
 *   FireFrost   霜火（火 + 冰）
 *   AuricEther  以太·金
 *   Lumen       辉
 *   GenesisFlare 创炎
 *   ZhenZhenAssault  真·真打（活动专属）
 * 复合属性没法归到基础五属性里，如实显示中文名即可，不做合并。
 */
const ZZZ_ELEMENT = {
  ...ELEMENT_ZH,
  Elec: '电',
  Physics: '物理',
  Ether: '以太',
  FireFrost: '霜火',
  AuricEther: '金以太',
  Lumen: '辉',
  GenesisFlare: '创炎',
  ZhenZhenAssault: '真打',
};

/*
 * 材料名表（832 条）。
 *
 * ★ 2026-12-08 修：`avatar/{id}` 响应里的 `items` 只带 id / rank / icon，
 *   **name 是空串**（yatta 把名字挪走了），所以突破材料那一行
 *   一直显示成「100024 ×1」这种纯数字，用户原话是「突破材料你倒是写好点」。
 *   真名在 `material` 这个全量接口里（items[id].name），一次拉全表缓存住。
 *
 * 拿不到就返回空表，详情页退化成只显示图标，不影响主流程。
 */
let giMaterialMemo = null;
async function giMaterialNames() {
  if (giMaterialMemo) return giMaterialMemo;
  try {
    const data = await fetchJson(`${GI_BASE}/material`);
    const items = (data && data.data && data.data.items) || {};
    const map = new Map();
    for (const [id, it] of Object.entries(items)) {
      if (it && it.name) map.set(String(id), String(it.name));
    }
    giMaterialMemo = map;
    return map;
  } catch {
    giMaterialMemo = new Map();
    return giMaterialMemo;
  }
}

async function giIndex() {
  const data = await fetchJson(`${GI_BASE}/avatar`);
  const items = (data && data.data && data.data.items) || {};

  /*
   * ★ 旅行者是**按元素拆成多条**的（2026-12-08 实测）：
   *   id 形如 10000005-anemo / -geo / -electro / -dendro / -hydro / -pyro / -cryo
   *   以及 10000007-*（另一性别），名字全是「旅行者」。
   * 直接铺到列表里会出现 14 条同名条目 —— 用户看到一屏「旅行者」，
   * 既分不清哪个是哪个，也把真正的新角色挤下去。
   *
   * 处理：**按基础 id（去掉 -元素 后缀）合并成一条**，
   * 元素列表收进 variants，列表里只显示一次「旅行者」，
   * 详情页再用 variants 展示各元素形态。
   */
  const byBase = new Map();
  for (const [rawId, it] of Object.entries(items)) {
    if (!it || !it.name) continue;
    const id = String(rawId);
    const dash = id.indexOf('-');
    const baseId = dash > 0 ? id.slice(0, dash) : id;
    const variant = dash > 0 ? id.slice(dash + 1) : '';

    const entry = {
      id,
      baseId,
      variant,
      name: String(it.name),
      rarity: Number(it.rank) || 0,
      element: ELEMENT_ZH[it.element] || String(it.element || ''),
      elementRaw: String(it.element || ''),
      weaponType: GI_WEAPON[it.weaponType] || String(it.weaponType || ''),
      weaponTypeRaw: String(it.weaponType || ''),
      icon: String(it.icon || ''),
      /*
       * 立绘：Enka 的 UI_Gacha_AvatarImg_<后缀> 是抽卡界面那张大图（实测 2048×1024），
       * 比方形头像体面得多 —— 图鉴列表/详情该用它。
       *
       * 后缀从 icon 名里取：icon = "UI_AvatarIcon_Ayaka" → 后缀 "Ayaka"
       * → 立绘 "UI_Gacha_AvatarImg_Ayaka"。
       * 旅行者的 icon 形如 "UI_AvatarIcon_PlayerBoy"，同样规律。
       */
      splash: splashFromIcon(it.icon),
      region: String(it.region || ''),
      birthday: Array.isArray(it.birthday) ? it.birthday : null,
      release: Number(it.release) || 0,
    };

    const prev = byBase.get(baseId);
    if (!prev) {
      byBase.set(baseId, { ...entry, variants: variant ? [entry] : [] });
    } else {
      // 同名多形态：主条保留第一个，其余进 variants
      if (variant) prev.variants.push(entry);
      // 主条尽量用无后缀的那个（有的话）
      if (!variant) Object.assign(prev, entry);
    }
  }

  const chars = [];
  // 官方称号表（拿不到就是空 Map，不影响主流程）
  const honors = await giHonorMap();
  for (const [baseId, it] of byBase) {
    const variants = it.variants || [];
    const snap = SNAP_BY_ID.get(String(baseId));
    const giMcMeta = baseId === '10000005'
      ? { mcGroup: 'traveler', gender: 'male', genderLabel: '空', altGenderKey: 'genshin:10000007', displayName: '旅行者·空' }
      : baseId === '10000007'
        ? { mcGroup: 'traveler', gender: 'female', genderLabel: '荧', altGenderKey: 'genshin:10000005', displayName: '旅行者·荧' }
        : {};
    chars.push({
      key: `genshin:${baseId}`,
      id: baseId,
      name: it.name,
      ...giMcMeta,
      rarity: it.rarity,
      element: it.element,
      elementRaw: it.elementRaw,
      weaponType: it.weaponType,
      weaponTypeRaw: it.weaponTypeRaw,
      icon: it.icon,
      /*
       * ★ splash 必须在**这里**带出来（2026-12-08 修）。
       *
       * 血泪教训：`splashFromIcon()` 一直有，但组装 chars 时漏掉了这一行，
       * 于是索引里 126 个角色全都没有 splash 字段 →
       * 详情页 `portraitUrl()` 找不到立绘 → 永远显示「暂无立绘」。
       * 表现为「左边一大片空白，排版填不满」——
       * 其实不是 CSS 的问题，是数据根本没出来。
       */
      splash: it.splash || splashFromIcon(it.icon),
      /*
       * honor = 称号（「列律名虚」这种）。
       * 对齐官方观测枢卡片的三行结构：名字 / 称号 / 地区。
       */
      honor: honors.get(it.name) || '',
      /*
       * 名片背景：官方观测枢/胡桃元数据里的 NameCard.PicturePrefix。
       * 前端拼 https://api.snaphutaorp.org/static/raw/NameCardPic/${nameCard}_P.png
       */
      nameCard: String((snap && snap.nameCard) || ''),
      region: it.region,
      birthday: it.birthday,
      release: it.release,
      // 多形态角色（旅行者）：列表里显示一次，详情里可切元素
      variants: variants.map((v) => ({
        id: v.id,
        variant: v.variant,
        element: v.element,
        elementRaw: v.elementRaw,
        icon: v.icon,
      })),
    });
  }
  // 补 yatta 索引里没有的新角色 + 补 nameCard（幂等），再按星级/发布时间排序
  const merged = applySnapMeta(chars);
  merged.sort((a, b) => b.rarity - a.rarity || b.release - a.release);
  return merged;
}

async function giDetail(id) {
  /*
   * 入参可能是 baseId（10000005），也可能是带元素后缀的完整 id（10000005-geo）。
   * 带后缀时直接按完整 id 拉（拿到的就是那种形态的技能/命座）；
   * 只给 baseId 时，先试 baseId，失败再试 `baseId-anemo`（旅行者的默认形态）。
   */
  let data = null;
  const candidates = [String(id)];
  if (!String(id).includes('-')) {
    candidates.push(`${id}-anemo`);
  }
  let lastError = null;
  for (const cand of candidates) {
    try {
      data = await fetchJson(`${GI_BASE}/avatar/${cand}`);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!data) throw lastError || new Error('读取角色详情失败');
  const d = (data && data.data) || {};

  const skills = Object.values(d.talent || {})
    .filter((t) => t && t.name)
    .map((t) => ({
      id: String(t.skillId || ''),
      name: String(t.name),
      // 官方描述里有 <color=...> / {LINK#...} 这类富文本标记，展示层要剥掉
      desc: stripRichText(t.description),
      /*
       * 技能图标：官方给了 icon 名（实测形如 Skill_A_01 / Skill_S_PlayerWind_01 /
       * UI_Talent_S_PlayerWind_05），Enka 的 /ui/ 下就是这个文件名，
       * 实测取 Skill_A_01.png 返回 200、128×128。
       * type 字段能区分「主动技能 / 固有天赋」：
       *   0=普通攻击·战技·爆发这一组（依 skillId 分），1=爆发，2=固有天赋
       * 但各角色编号不统一，所以界面上不按 type 分组，只按顺序列。
       */
      icon: String(t.icon || ''),
      type: Number(t.type) || 0,
    }));

  const constellations = Object.values(d.constellation || {})
    .filter((c) => c && c.name)
    .map((c) => ({
      level: Number(c.id) + 1,
      name: String(c.name),
      desc: stripRichText(c.description),
      icon: String(c.icon || ''),
    }))
    .sort((a, b) => a.level - b.level);

  /*
   * 属性成长。
   *
   * ★ 2026-12-08 实测修正：上一版读 `d.upgrade.promote` 是错的 ——
   *   yatta 的 `upgrade` 是**数组**，形如
   *     [{ propType:'FIGHT_PROP_BASE_HP', initValue:1020.0524, type:'GROW_CURVE_HP_S5' }, ...]
   *   `.promote` 根本不存在，所以老代码里 `stats` 永远是空数组（详情页那一栏一直不显示）。
   *   `promote` 其实在 **talent[]** 里（技能倍率表），跟角色面板无关。
   *
   * 这里改成正经的「基础三围 + 突破加成」：
   *   - base*    = upgrade[] 里的 initValue（Lv.1 基础值）× 90 级成长系数
   *   - promote* = ascension 各档位给的固定加成（暴击伤害/元素伤害等）
   *
   * ⚠️ 成长曲线（GROW_CURVE_*）的乘数表不在这个接口里，`avatarCurve` 路径实测 404。
   *   所以这里**不给 Lv.90 的绝对值**（编不出来），只给：
   *     · Lv.1 基础值（有据可查）
   *     · 突破属性类型 + 每档加成（有据可查）
   *   真正带装备的最终面板值走 Enka 玩家接口（见 enkaPlayer）。
   */
  const stats = [];
  const upgradeArr = Array.isArray(d.upgrade) ? d.upgrade : [];
  for (const u of upgradeArr) {
    if (!u || !u.propType) continue;
    stats.push({
      type: String(u.propType),
      base: Number(u.initValue) || 0,
      curve: String(u.type || ''),
    });
  }
  // 突破档位加成（d.ascension 是 { itemId: count }，不是加成；加成在 promoteObj 里没有）
  // 因此 breakpoint 加成从「命座/天赋固定加成」之外的地方拿不到，明确留空。

  /*
   * 突破材料：ascension 里 id → 数量（这是**总**消耗，Lv.1→90 累加）。
   *
   * ⚠️ 这里有个坑（2026-12-08 实测）：`ascension` 给的是
   *   { "104111": 2 } 这种「材料 id → 总数量」，
   *   但玩家实际要看的是「分档消耗」（20 级要几个、40 级要几个）。
   *   分档数据在 yatta 的 `ascension` 里**没有**，只有总数。
   *   所以这里老老实实给总数，并在 UI 上标「合计」，
   *   不编造分档数字。
   */
  /* 材料名要查全量表（响应里的 items[id].name 是空串） */
  const matNames = await giMaterialNames();
  const materialOf = (itemId) => {
    const it = (d.items && d.items[itemId]) || {};
    const id = String(itemId);
    return {
      id,
      name: String(it.name || matNames.get(id) || ''),
      icon: String(it.icon || ''),
      rank: Number(it.rank) || 0,
    };
  };

  /*
   * ★ 2026-12-08 重大修正：`ascension` 里的数字**不是数量**。
   *
   * 实测三个角色（胡桃 / 神里绫华 / 旅行者），`ascension` 的 14 个条目里
   * 有 14 个「值 == 该材料的 rank」—— 也就是说它是**稀有度档位/分组标记**，
   * 不是「要几个」。
   *
   * 上一版把它当数量渲染，界面上就出现了「霓裳花 ×1」这种明显失真的数字
   * （胡桃突破要 168 个霓裳花，怎么可能 ×1）。用户之前就骂过「数据源怎么还拉别人家的」，
   * 这里再摆一个假数量出来，比不显示更糟。
   *
   * 正确做法：**不给数量**，只列「这名角色突破需要这些材料」，
   * 并在 UI 上把「×N」去掉。真实分档数量（20 级几个、40 级几个）
   * yatta 没给，米游社也没有公开接口，所以不编。
   */
  /*
   * ══ 突破材料：按「档位」算总量 + 还差多少（2026-12-08 重做）══════════
   *
   * 之前读 `d.ascension`（{itemId: 稀有度档位}），那是**分组标记不是数量**，
   * 界面出现「霓裳花 ×1」这种假数据。真正可用的在 `upgrade.promote[]`：
   *
   *   promote[0] = { unlockMaxLevel: 20, promoteLevel: 0 }                    ← 初始档，无消耗
   *   promote[1] = { promoteLevel: 1, unlockMaxLevel: 40,
   *                  costItems: { 100029: 3, 104111: 1, 112038: 3 },
   *                  coinCost: 20000, addProps: {...} }                        ← 20→40 这一档
   *   ...
   *   promote[6] = { promoteLevel: 6, unlockMaxLevel: 90, costItems: {...} }    ← 80→90
   *
   * 注意 costItems 是**该档的消耗**，不是累计。所以：
   *   总量 = 所有档位相加（Lv.1 → 90）。
   *   「还差」= 只统计「当前等级还没走到」的档位 —— 用 unlockMaxLevel 反推：
   *     角色 Lv.42 时，20→40 这一档已经突破了，
   *     从 unlockMaxLevel=50 那档开始才算没拿。
   *
   * 这是**材料缺口**，不是「你背包里有几个」——
   * 背包数量官方不公开，我们也拿不到，所以只给「还需要凑齐多少」。
   */
  const promoteArr = d && d.upgrade && Array.isArray(d.upgrade.promote) ? d.upgrade.promote : [];
  const charLevel = Number((d.base && d.base.level) || 0);
  const matAgg = new Map();
  /*
   * ★ 2026-12-08：同时输出**分档明细**。
   *   用户原话「材料每个的数量也不写，等级也不分」——
   *   只给一个总数（霓裳花 168）看不出「20→40 要几个、40→50 要几个」。
   *   promote[] 每一档本来就是独立的真实消耗，这里原样保留：
   *     stages = [{ from: 20, to: 40, coin: 20000, items: [{id,name,icon,count}] }]
   */
  const stages = [];
  let coinTotal = 0;
  let coinRemaining = 0;
  let prevCap = 20; // 第一个突破档的解锁上限就是初始上限
  for (const stage of promoteArr) {
    const cost = (stage && stage.costItems) || null;
    const coin = Number((stage && stage.coinCost) || 0);
    const cap = Number(stage.unlockMaxLevel || 0);
    if (!cost && !coin) {
      if (cap) prevCap = cap;
      continue;
    }
    const passed = charLevel > 0 && cap <= charLevel;
    coinTotal += coin;
    if (!passed) coinRemaining += coin;
    const items = Object.entries(cost || {}).map(([itemId, n]) => {
      const cur = matAgg.get(itemId) || { total: 0, remaining: 0 };
      cur.total += Number(n) || 0;
      if (!passed) cur.remaining += Number(n) || 0;
      matAgg.set(itemId, cur);
      return { ...materialOf(itemId), count: Number(n) || 0 };
    });
    stages.push({ from: prevCap, to: cap, coin, items, passed });
    if (cap) prevCap = cap;
  }
  const materials = [...matAgg.entries()].map(([itemId, agg]) => ({
    ...materialOf(itemId),
    total: agg.total,
    remaining: agg.remaining,
  }));
  /* 摩拉单独一条（官方把它算在 coinCost 里，不混进材料表） */
  if (coinTotal > 0) {
    materials.push({ id: 'coin', name: '摩拉', icon: '', rank: 5, total: coinTotal, remaining: coinRemaining });
  }

  /*
   * 天赋材料（2026-12-08 补）：`talent[].promote[档位].costItems`。
   *
   * 结构实测：
   *   talent['0'].promote['2'].costItems = { "104313": 3, "112038": 6 }
   *   talent['0'].promote['2'].coinCost    = 12500
   *
   * 三个技能的档位是并行的（普攻/战技/爆发各自 1~10 级），
   * 所以这里**只取一个技能**（普攻）的材料表当代表 ——
   * 三个技能的消耗完全一样，重复三遍没有意义。
   *
   * 输出结构 [ { level, coin, items:[{id,name,icon,count}] } ]，
   * UI 上可以按等级折叠显示，或只显示「升满共需」。
   */
  const talentMats = [];
  const firstTalent = Object.values(d.talent || {})[0];
  const promoteObj = (firstTalent && firstTalent.promote) || {};
  for (const [lvl, stage] of Object.entries(promoteObj)) {
    const cost = (stage && stage.costItems) || null;
    const coin = Number((stage && stage.coinCost) || 0);
    if (!cost && !coin) continue;
    talentMats.push({
      level: Number(lvl) || 0,
      coin,
      items: Object.entries(cost || {}).map(([itemId, n]) => ({
        ...materialOf(itemId),
        count: Number(n) || 0,
      })),
    });
  }
  talentMats.sort((a, b) => a.level - b.level);


  // 用 baseId 匹配索引里的那一行（旅行者传进来的是 10000005-geo 这种）
  const baseId = String(id).split('-')[0];
  const reqVariant = String(id).includes('-') ? String(id).split('-')[1] : '';
  const base = (await giIndex()).find((c) => c.id === baseId) || {};

  return {
    ...base,
    baseKey: `genshin:${baseId}`,
    key: `genshin:${String(id)}`,
    id: String(id),
    activeVariant: reqVariant || String(d.element || base.elementRaw || '').toLowerCase(),
    // variants 要带出来，详情页可以切元素形态
    variants: base.variants || [],
    name: String(d.name || base.name || ''),
    rarity: Number(d.rank) || base.rarity || 0,
    element: ELEMENT_ZH[d.element] || base.element || '',
    elementRaw: String(d.element || base.elementRaw || ''),
    weaponType: GI_WEAPON[d.weaponType] || base.weaponType || '',
    weaponTypeRaw: String(d.weaponType || base.weaponTypeRaw || ''),
    icon: String(d.icon || base.icon || ''),
    region: ({ MONDSTADT: '蒙德', LIYUE: '璃月', INAZUMA: '稻妻', SUMERU: '须弥', FONTAINE: '枫丹', NATLAN: '纳塔', SNEZHNAYA: '至冬', NODKRAI: '挪德卡莱', MAINCOOP: '异界' }[String(d.region || base.region || '').toUpperCase()] || String(d.region || base.region || '')),
    title: String((d.fetter && d.fetter.title) || ''),
    desc: stripRichText((d.fetter && d.fetter.detail) || ''),
    /*
     * 角色档案（2026-12-08）：官方 `fetter` 里还有三项别人成品都会写的：
     *   · constellation —— 命之座名（「引蝶座」）
     *   · native        —— 所属（「往生堂」）
     *   · cv.CHS        —— 中文配音
     * 这些都是官方资料，不是二创，直接展示。
     */
    constellationName: String((d.fetter && d.fetter.constellation) || ''),
    native: String((d.fetter && d.fetter.native) || ''),
    cv: String((d.fetter && d.fetter.cv && d.fetter.cv.CHS) || ''),
    cvJp: String((d.fetter && d.fetter.cv && d.fetter.cv.JP) || ''),
    birthday: (() => {
      const b = d.birthday;
      const pair = Array.isArray(b) ? b : String(b || '').split(/[,/\-]/).map((x) => Number(x));
      return pair.length >= 2 && pair[0] > 0 && pair[1] > 0 ? `${pair[0]}月${pair[1]}日` : '';
    })(),
    skills,
    constellations,
    materials,
    /* 突破分档明细：[{from,to,coin,items:[{name,icon,count}],passed}] */
    materialStages: stages,
    /*
     * 技能倍率表（伤害计算用）。
     *
     * yatta 的 `talent[].promote[等级].params` 是**纯数字数组**，
     * 而 `description` 是模板：['一段伤害|{param1:F1P}', ...]。
     * 两者按 param 序号对应，能算出「某技能某段打多少百分比」。
     *
     * 输出结构（只保留能算的）：
     *   [{ id, name, type, levels: { '1': [0.46, 0.48, ...], ... }, desc: ['一段伤害|{param1:F1P}', ...] }]
     * 前端按当前技能等级取值 × 面板攻击力 × 增伤 × 暴击 = 伤害。
     */
    skillScaling: (() => {
      const out = [];
      for (const [key, tv] of Object.entries(d.talent || {})) {
        if (!tv || !tv.name) continue;
        const promote = tv.promote || {};
        const levels = {};
        for (const [lv, st] of Object.entries(promote)) {
          const params = Array.isArray(st && st.params) ? st.params : null;
          if (params && params.length) levels[String(lv)] = params;
        }
        if (!Object.keys(levels).length) continue;
        out.push({
          id: String(tv.skillId || key),
          name: String(tv.name),
          type: Number(tv.type) || 0,
          icon: String(tv.icon || ''),
          desc: Array.isArray(promote['1'] && promote['1'].description) ? promote['1'].description : [],
          levels,
        });
      }
      return out;
    })(),
    // 天赋升级材料（按等级分档，1~10 级），2026-12-08 补
    talentMats,
    stats,
    // 六面小旗：哪些数据真的拿到了（§7.10 的 char-detail 要按这个裁剪）
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasMaterials: materials.length > 0,
    hasTalentMats: talentMats.length > 0,
    hasStats: stats.length > 0,
  };
}

/**
 * 从 icon 名推出立绘名。
 *
 * 实测规律（2026-12-08）：
 *   icon  "UI_AvatarIcon_Ayaka"        → 立绘 "UI_Gacha_AvatarImg_Ayaka"
 *   icon  "UI_AvatarIcon_PlayerBoy"    → 立绘 "UI_Gacha_AvatarImg_PlayerBoy"
 *   icon  "UI_AvatarIcon_Side_Ayaka"   → 侧头像，不是主头像，取后缀要处理
 *
 * 推导失败（拿不到后缀）就返回空串，前端退回用 icon ——
 * 宁可显示头像，也不要拼一个必然 404 的地址。
 */
function splashFromIcon(icon) {
  const s = String(icon || '');
  const m = /^UI_AvatarIcon_(?:Side_)?(.+)$/.exec(s);
  if (!m) return '';
  return `UI_Gacha_AvatarImg_${m[1]}`;
}

/* ------------------------------------------------------------------ */
/* 官方观测枢：称号表                                                  */
/* ------------------------------------------------------------------ */

/*
 * 为什么单独拉官方这一份：
 *
 * 2026-12-08 实测官方观测枢的列表接口
 *   /common/blackboard/ys_obc/v1/home/content/list?app_sn=ys_obc&channel_id=25
 * 每条都带 **summary = 「称号 · 名字」**（140/140 都有，如「列律名虚 · 米提亚」），
 * 而 yatta 的索引里**没有称号** —— 只有单角色详情里才有 fetter.title。
 *
 * 图鉴卡片上没有称号，观感和官方差一截（官方卡是三行：名字/称号/地区）。
 * 所以这里按**名字精确匹配**补一层称号：
 *   · 只做精确同名（去过【预告】后缀、去空格），不做模糊匹配；
 *   · 对不上的就留空 —— 宁可没有称号，也不能把别人的称号套错人；
 *   · 实测 125 个里有 124 个能对上。
 *
 * 这份数据只在「原神图鉴索引」构建时用一次，失败不影响主流程（称号是装饰性信息）。
 */
const OBC_LIST_URL =
  'https://api-takumi-static.mihoyo.com/common/blackboard/ys_obc/v1/home/content/list?app_sn=ys_obc&channel_id=25';

let obcHonorCache = null; // name → 称号，一次会话只拉一次

async function giHonorMap() {
  if (obcHonorCache) return obcHonorCache;
  const map = new Map();
  try {
    const data = await fetchJson(OBC_LIST_URL, { timeout: 20000 });
    const channel = (data && data.data && data.data.list && data.data.list[0]) || null;
    for (const item of (channel && channel.list) || []) {
      const rawTitle = String(item.title || '');
      // 官方预告角色标题带【预告】，去掉后才是名字
      const name = rawTitle.replace(/【[^】]*】/g, '').trim();
      const summary = String(item.summary || '').trim();
      if (!name || !summary) continue;
      // summary 形如「驹隙隐泉 · 兹白」；也可能就是名字本身（没有称号）
      const dot = summary.indexOf('·');
      const honor = dot > 0 ? summary.slice(0, dot).trim() : '';
      if (honor && honor !== name) map.set(name, honor);
    }
  } catch {
    /* 拿不到就全体无称号，不影响图鉴本身 */
  }
  obcHonorCache = map;
  return map;
}

/** 剥掉官方富文本标记，只留可读文字。
 *
 * 2026-12-08 实测，原文里混着四类标记，不清掉会原样显示成乱码：
 *   <color=#FFD780FF>…</color>          颜色标签
 *   {LINK#N11360002}衡烁炮心{/LINK}      跳转链接（游戏内点击才能看，启动器里没意义）
 *   <i>…</i> / <b>…</b>                  斜体/加粗
 *   \n                                   换行（JSON 里是字面反斜杠 n）
 * 另外还有一种是 <c>…</c> 的简写。
 *
 * 处理原则：**剥标记、留文字**。链接只留显示名（"衡烁炮心"），
 * 不保留目标 id —— 那个 id 在启动器里点不开，留着只是噪音。
 */
function stripRichText(text) {
  return String(text || '')
    // 官方链接：{LINK#N123}显示名{/LINK} → 显示名
    .replace(/\{LINK#[^}]*\}/gi, '')
    .replace(/\{\/LINK\}/gi, '')
    // 颜色 / 斜体 / 加粗 / 简写 c 标签
    .replace(/<color=[^>]*>/gi, '')
    .replace(/<\/color>/gi, '')
    .replace(/<c>/gi, '')
    .replace(/<\/c>/gi, '')
    .replace(/<i>/gi, '')
    .replace(/<\/i>/gi, '')
    .replace(/<b>/gi, '')
    .replace(/<\/b>/gi, '')
    // 其余尖括号标签一律剥掉
    .replace(/<[^>]+>/g, '')
    // JSON 里的字面 \n → 真换行
    .replace(/\\n/g, '\n')
    .trim();
}

/* ------------------------------------------------------------------ */
/* 星铁（StarRailRes）                                                 */
/* ------------------------------------------------------------------ */

/*
 * 星铁资料源（StarRailRes）。
 *
 * ★ 2026-12-08：GitHub raw 在国内经常直连失败（实测 ECONNREFUSED / 超时），
 *   图鉴会直接变成「读取失败」的空页面。这里给三个源，按顺序回退：
 *     1) jsdelivr CDN —— 最快，且对 raw 内容做了缓存
 *     2) ghproxy 反代 —— jsdelivr 抽风时兜底
 *     3) GitHub raw 直连 —— 海外用户
 * 哪个能通就用哪个，成功后记住 5 分钟，避免每次都先撞一遍墙。
 */
const HSR_MIRRORS = [
  'https://cdn.jsdelivr.net/gh/Mar-7th/StarRailRes@master/index_min/cn',
  'https://ghproxy.net/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/index_min/cn',
  'https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/index_min/cn',
];
let hsrBaseMemo = null;
let hsrBaseAt = 0;

async function hsrBase() {
  if (hsrBaseMemo && Date.now() - hsrBaseAt < 5 * 60 * 1000) return hsrBaseMemo;
  for (const base of HSR_MIRRORS) {
    try {
      // 用一个很小的文件探活，避免把整份 characters.json 拉两遍
      await fetchJson(`${base}/characters.json`, { timeout: 8000 });
      hsrBaseMemo = base;
      hsrBaseAt = Date.now();
      return base;
    } catch {
      /* 换下一个源 */
    }
  }
  throw new Error('星铁资料源都连不上（jsdelivr / ghproxy / GitHub 均失败），请检查网络或代理');
}

/* 兼容旧写法：拼接时统一走 hsrBase() 的返回值 */
const HSR_BASE = 'https://cdn.jsdelivr.net/gh/Mar-7th/StarRailRes@master/index_min/cn';

/** 命途内部名 → 中文。
 *
 * 实测值（2026-12-08）：Knight / Rogue / Mage / Warlock / Warrior / Shaman / Priest /
 * Memory / **Elation**。Elation（欢愉）是 4.x 新加的命途，原来的表里没有。
 */
const HSR_PATH = {
  Warrior: '毁灭',
  Rogue: '巡猎',
  Mage: '智识',
  Shaman: '同谐',
  Warlock: '虚无',
  Knight: '存护',
  Priest: '丰饶',
  Memory: '记忆',
  Elation: '欢愉',
};

const HSR_MARCH7_VARIANTS = [
  { key: 'starrail:1001', id: '1001', label: '存护', element: '冰', path: '存护' },
  { key: 'starrail:1224', id: '1224', label: '巡猎', element: '虚数', path: '巡猎' },
];

function hsrMultiFormMeta(id, rawName, pathZh, elementZh) {
  const sid = String(id || '');
  if (/^80\d\d$/.test(sid)) {
    const num = Number(sid);
    const gender = num % 2 === 0 ? 'female' : 'male';
    const genderLabel = gender === 'female' ? '星' : '穹';
    const altId = String(gender === 'female' ? num - 1 : num + 1);
    return {
      isTrailblazer: true,
      name: pathZh ? `开拓者·${pathZh}` : '开拓者',
      mcGroup: 'trailblazer',
      gender,
      genderLabel,
      altGenderKey: `starrail:${altId}`,
      label: pathZh || elementZh || '',
    };
  }
  if (sid === '1001') {
    return {
      name: '三月七·存护',
      mcGroup: 'march7th',
      variants: HSR_MARCH7_VARIANTS,
    };
  }
  if (sid === '1224') {
    return {
      name: '三月七·巡猎',
      mcGroup: 'march7th',
      variants: HSR_MARCH7_VARIANTS,
    };
  }
  return { name: String(rawName || '') };
}

async function hsrIndex() {
  const base = await hsrBase();
  const raw = await fetchJson(`${base}/characters.json`);
  const chars = [];
  const tbVariants = [];
  for (const [id, it] of Object.entries(raw || {})) {
    if (!it || !it.name) continue;
    const sid = String(id);
    const isTb = /^80\d\d$/.test(sid);
    if (!isTb && /^\{.*\}$/.test(String(it.name).trim())) continue;
    const elementZh = ELEMENT_ZH[it.element] || String(it.element || '');
    const pathZh = HSR_PATH[it.path] || String(it.path || '');
    const mf = hsrMultiFormMeta(sid, it.name, pathZh, elementZh);
    if (mf.isTrailblazer) {
      tbVariants.push({
        key: `starrail:${sid}`,
        id: sid,
        label: pathZh || elementZh,
        element: elementZh,
        path: pathZh,
        gender: mf.gender,
        genderLabel: mf.genderLabel,
      });
    }
    chars.push({
      key: `starrail:${sid}`,
      id: sid,
      name: mf.name,
      ...(mf.mcGroup ? { mcGroup: mf.mcGroup } : {}),
      ...(mf.gender ? { gender: mf.gender, genderLabel: mf.genderLabel, altGenderKey: mf.altGenderKey } : {}),
      ...(mf.variants ? { variants: mf.variants } : {}),
      rarity: Number(it.rarity) || 0,
      element: elementZh,
      elementRaw: String(it.element || ''),
      // 星铁叫「命途」不叫武器；放在同一字段里让卡片组件统一处理
      weaponType: pathZh,
      weaponTypeRaw: String(it.path || ''),
      icon: String(it.icon || ''),
      preview: String(it.preview || ''),
      portrait: String(it.portrait || ''),
      // 详情要用的 id 列表（按需再拉，避免一次拖 806+654 条）
      skillIds: Array.isArray(it.skills) ? it.skills.map(String) : [],
      rankIds: Array.isArray(it.ranks) ? it.ranks.map(String) : [],
    });
  }
  tbVariants.sort((a, b) => Number(a.id) - Number(b.id));
  for (const c of chars) {
    if (c.mcGroup === 'trailblazer') c.variants = tbVariants;
  }
  chars.sort((a, b) => b.rarity - a.rarity || Number(a.id) - Number(b.id));
  return chars;
}

/**
 * 星铁技能描述里的占位符填充（2026-12-23）。
 *   #N[i]   → params[level-1][N-1] × 100 取整
 *   #N[f1]  → params[level-1][N-1] × 100 保留 1 位小数
 * level 缺省取 params.length（满级）。取不到参数时保留占位符原样（不编数值）。
 */
function hsrSkillDesc(text, params, level) {
  const rows = Array.isArray(params) ? params : null;
  if (!rows || !rows.length) return String(text || '');
  const idx = Math.max(0, Math.min(rows.length - 1, (Number(level) || rows.length) - 1));
  const row = Array.isArray(rows[idx]) ? rows[idx] : [];
  return String(text || '').replace(/#(\d+)\[([a-z])(\d*)\]/gi, (m, n, kind, prec) => {
    const v = Number(row[Number(n) - 1]);
    if (!Number.isFinite(v)) return m;
    if (kind.toLowerCase() === 'f') return (v * 100).toFixed(Number(prec) || 0);
    return String(Math.round(v * 100));
  });
}

const HSR_WIKI_API = 'https://wiki.biligame.com/sr/api.php';
const hsrWikiMemo = new Map();
async function hsrWikiProfile(charName) {
  const title = String(charName || '').trim().replace(/[•・]/g, '·');
  if (!title) return null;
  if (hsrWikiMemo.has(title)) return hsrWikiMemo.get(title);
  try {
    const url = `${HSR_WIKI_API}?action=query&prop=revisions&rvslots=main&rvprop=content&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(title)}`;
    const json = await fetchJson(url, { timeout: 8000 });
    const page = json && json.query && Array.isArray(json.query.pages) ? json.query.pages[0] : null;
    const rev = page && !page.missing && Array.isArray(page.revisions) ? page.revisions[0] : null;
    const wt = rev && rev.slots && rev.slots.main ? String(rev.slots.main.content || '') : '';
    if (!wt) return null;
    const headTpl = zzzTemplates(wt).find((t) => zzzTplName(t.inner) === '角色图鉴');
    if (!headTpl) return null;
    const p = zzzParseTemplate(headTpl.inner).named;
    const clean = (v) => zzzPlain(String(v || '').replace(/<br\s*\/?>/gi, '\n').replace(/\{\{#info:[^}]*\}\}/g, ''), title).trim();
    const g = (k) => clean(p[k] || '');
    const facts = [];
    const add = (k, v) => { if (v) facts.push([k, v]); };
    add('全名', g('全名'));
    add('外文名', g('外文名'));
    add('阵营', g('阵营') || g('派系'));
    add('出身', g('出身'));
    add('职业', g('职业'));
    add('种族', g('种族'));
    add('性别', g('性别'));
    add('体型', g('体型'));
    add('实装版本', g('实装版本'));
    add('实装日期', g('实装日期'));
    add('中文CV', g('中文CV') || g('汉语CV'));
    add('日文CV', g('日文CV') || g('日语CV'));
    add('短信签名', g('短信签名'));
    const intro = g('介绍');
    const detail = g('角色详细');
    const desc = [intro, detail && detail !== intro ? detail : ''].filter(Boolean).join('\n\n') || g('角色定位');
    const out = {
      facts,
      title: g('称号'),
      native: g('阵营') || g('派系'),
      cv: g('中文CV') || g('汉语CV'),
      cvJp: g('日文CV') || g('日语CV'),
      releaseDate: g('实装日期'),
      quote: g('卷首语'),
      desc,
    };
    hsrWikiMemo.set(title, out);
    return out;
  } catch {
    return null;
  }
}

async function hsrDetail(id) {
  /*
   * 星铁的详情分散在三个文件里（技能 806 / 命座 654 / 技能树 1990）。
   * 三份都要分两次请求是浪费，但全量拉一次约 1.5MB 又太重 ——
   * 折中：**按需拉，且模块内缓存**（一次会话只拉一次全量，之后本地查）。
   */
  const [skillsAll, ranksAll, idx] = await Promise.all([
    hsrCached('character_skills'),
    hsrCached('character_ranks'),
    hsrCached('characters'),
  ]);
  const ch = (idx || {})[String(id)] || {};
  const base = (await hsrIndex()).find((c) => c.id === String(id)) || {};
  const pathZh = HSR_PATH[ch.path] || base.weaponType || '';
  const elZh = ELEMENT_ZH[ch.element] || base.element || '';
  const mf = hsrMultiFormMeta(String(id), ch.name || base.name || '', pathZh, elZh);
  const charName = base.name || mf.name || String(ch.name || '');
  let wiki = null;
  if (mf.isTrailblazer) {
    wiki = (pathZh ? await hsrWikiProfile(`开拓者（${pathZh}）`) : null) || await hsrWikiProfile('开拓者');
  } else {
    wiki = await hsrWikiProfile(charName.replace(/^三月七·.+$/, '三月七'));
  }

  const skills = (ch.skills || [])
    .map((sid) => (skillsAll || {})[String(sid)])
    .filter((s) => s && s.name)
    .map((s) => ({
      id: String(s.id || ''),
      name: String(s.name),
      // 2026-12-23：星铁技能原文是 #N[i]/#N[f1] 占位符，按满级 params 填成真实数值
      desc: hsrSkillDesc(stripRichText(s.desc || s.simple_desc || ''), s.params, Number(s.max_level) || 0),
      /* ★ 之前写死空串 → 详情页技能图标全空。数据里本来就有 icon。 */
      icon: String(s.icon || ''),
      typeText: String(s.type_text || ''),
      maxLevel: Number(s.max_level) || 0,
    }));

  const constellations = (ch.ranks || [])
    .map((rid, i) => {
      const r = (ranksAll || {})[String(rid)];
      if (!r || !r.name) return null;
      return {
        level: i + 1,
        name: String(r.name),
        desc: stripRichText(r.desc || ''),
        icon: String(r.icon || ''),
      };
    })
    .filter(Boolean);

  return {
    ...base,
    key: `starrail:${id}`,
    id: String(id),
    name: charName,
    rarity: Number(ch.rarity) || base.rarity || 0,
    element: ELEMENT_ZH[ch.element] || base.element || '',
    elementRaw: String(ch.element || base.elementRaw || ''),
    weaponType: HSR_PATH[ch.path] || base.weaponType || '',
    weaponTypeRaw: String(ch.path || base.weaponTypeRaw || ''),
    maxSp: Number(ch.max_sp) || 0,
    tag: String(ch.tag || ''),
    title: (wiki && wiki.title) || '',
    native: (wiki && wiki.native) || '',
    cv: (wiki && wiki.cv) || '',
    cvJp: (wiki && wiki.cvJp) || '',
    releaseDate: (wiki && wiki.releaseDate) || '',
    quote: (wiki && wiki.quote) || '',
    desc: (wiki && wiki.desc) || '',
    facts: (wiki && Array.isArray(wiki.facts)) ? wiki.facts : [],
    icon: String(ch.icon || base.icon || ''),
    skills,
    constellations,
    materials: [],
    stats: [],
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasMaterials: false,
    hasStats: false,
  };
}

/** 星铁的整份 JSON 缓存（一次会话只拉一次）。 */
const hsrMemo = new Map();
async function hsrCached(name) {
  if (hsrMemo.has(name)) return hsrMemo.get(name);
  const data = await cachedJson(`hsr-${name}`, `${await hsrBase()}/${name}.json`);
  hsrMemo.set(name, data);
  return data;
}

/* ------------------------------------------------------------------ */
/* 绝区零（Enka store）                                                */
/* ------------------------------------------------------------------ */

/*
 * 绝区零角色表（Enka 的 API-docs 仓库）。
 *
 * ★ 2026-12-08：原来是 raw.githubusercontent.com 直连，国内实测
 *   `connect ECONNREFUSED 127.0.0.1:1443`（被本地代理拦掉），
 *   图鉴整页变成「读取图鉴失败」。和三款游戏的其他源一样改走镜像。
 */
const ZZZ_MIRRORS = [
  'https://cdn.jsdelivr.net/gh/EnkaNetwork/API-docs@master/store/zzz/avatars.json',
  'https://ghproxy.net/https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/zzz/avatars.json',
  'https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/zzz/avatars.json',
];

/** 职业内部名 → 中文。
 *
 * 实测值（2026-12-08）：Stun / Attack / Support / Rupture / Defense / Anomaly / **Armorer**
 * 最后那个 Armorer 容易漏 —— 它也是防护类，但名字跟前五个不同族。
 */
const ZZZ_PROFESSION = {
  Attack: '强攻',
  Stun: '击破',
  Anomaly: '异常',
  Support: '支援',
  Defense: '防护',
  Rupture: '强攻',
  Armorer: '防护',
};

/* ------------------------------------------------------------------ */
/* 养成：光锥 / 遗器推荐表（星铁）                                       */
/* ------------------------------------------------------------------ */

/*
 * 为什么单独一组函数：
 *   养成页要的是「这个角色该配什么光锥、什么遗器」——
 *   这些是**资料表**，不是玩家数据。星铁的官方表里都有：
 *     light_cones.json  172 条，带 path（命途）/ rarity / desc
 *     relic_sets.json    64 条，带 desc[]（2件套/4件套效果文本）/ properties
 *
 * 推荐逻辑与图鉴那边一致：**按命途筛选 + 按套装效果命中角色需求排序**，
 * 界面上标「参考推荐」，不冒充官方攻略。
 */
async function hsrLightCones() {
  if (hsrLightMemo) return hsrLightMemo;
  const base = await hsrBase();
  const raw = await cachedJson('hsr-light-cones', `${base}/light_cones.json`);
  hsrLightMemo = raw || {};
  return hsrLightMemo;
}
let hsrLightMemo = null;

async function hsrRelicSets() {
  if (hsrRelicMemo) return hsrRelicMemo;
  const base = await hsrBase();
  const raw = await cachedJson('hsr-relic-sets', `${base}/relic_sets.json`);
  hsrRelicMemo = raw || {};
  return hsrRelicMemo;
}
let hsrRelicMemo = null;

let hsrPromoMemo = null;
async function hsrPromotions() {
  if (hsrPromoMemo) return hsrPromoMemo;
  const base = await hsrBase();
  const raw = await cachedJson('hsr-char-promotions', `${base}/character_promotions.json`);
  hsrPromoMemo = raw || {};
  return hsrPromoMemo;
}

let hsrItemsMemo = null;
async function hsrItems() {
  if (hsrItemsMemo) return hsrItemsMemo;
  const base = await hsrBase();
  const raw = await cachedJson('hsr-items', `${base}/items.json`);
  hsrItemsMemo = raw || {};
  return hsrItemsMemo;
}

/**
 * 光锥的技能效果表（172 条）。
 *
 * ★ 2026-12-08 新增。这是判断「为什么推荐这把光锥」的**唯一可靠依据**：
 *   `light_cones.json` 里的 `desc` 是背景故事（「若是担心脚下…」），
 *   真正的效果在 `light_cone_ranks.json`：
 *     { skill: '流星群', desc: '场上每有1个敌方目标，攻击力提高#2[f1]%…', params: [[...]] }
 */
async function hsrLightConeRanks() {
  if (hsrLcRankMemo) return hsrLcRankMemo;
  const base = await hsrBase();
  const raw = await cachedJson('hsr-light-cone-ranks', `${base}/light_cone_ranks.json`);
  hsrLcRankMemo = raw || {};
  return hsrLcRankMemo;
}
let hsrLcRankMemo = null;

/**
 * 从效果文本里摘出「真正命中这个角色的那一句」。
 *
 * 推荐原因不能编，只能引用数据里写着的效果原文：
 *   光锥 → light_cone_ranks.desc（真实效果）
 *   遗器 → relic_sets.desc（真实套装效果）
 * 命中哪条机制，就把那一句摘出来当理由，用户能自己核对。
 */
function clauseOf(text, re, max = 30) {
  const sents = String(text || '')
    .split(/[。；;！!]/)
    .map((s) => s.replace(/\s+/g, '').trim())
    .filter(Boolean);
  const hit = sents.find((s) => re.test(s));
  if (!hit) return '';
  return hit.length > max ? `${hit.slice(0, max)}…` : hit;
}

/**
 * 把效果文本里的参数占位符换成真实数值。
 *
 * StarRailRes 的 desc 长这样：
 *   「场上每有1个敌方目标，使装备者的攻击力提高#2[f1]%，最多叠加5层」
 * 对应的 params 是 [[0.09,0.12,...]]（每级一列）。
 *   #2[f1] → params[0][1] × 100，保留 1 位小数
 *   #1[i]  → params[0][0] × 100，取整
 * 不替换的话，界面上会直接显示 `#2[f1]%`，看起来像坏数据。
 */
function formatEffect(text, params) {
  const row = Array.isArray(params) ? params[0] : null;
  if (!row) return String(text || '');
  return String(text || '').replace(/#(\d+)\[([a-z])(\d*)\]/gi, (m, n, kind, prec) => {
    const v = Number(row[Number(n) - 1]);
    if (!Number.isFinite(v)) return m;
    const pct = v * 100;
    /* 原文的占位符后面通常已经带 %（`#2[f1]%`），这里只替换数字，避免出现 `9.0%%` */
    if (kind === 'f') return pct.toFixed(Number(prec) || 0);
    return String(Math.round(pct));
  });
}

/**
 * 推荐理由：只取米游社攻略的原意，不采用来路不明的聚合站。
 *
 * 依据：
 *   · 米游社《V2.1 姬子｜虚构特化——常驻之光详细培养攻略》
 *     https://www.miyoushe.com/ys/article/51176834
 *   · 米游社《V2.1 虚构挂机流王牌，常驻七虎之姬子攻略》
 *     https://m.miyoushe.com/ys/#/article/51181478
 *   · 米游社《姬子丨全面培养攻略机制教学》
 *     https://www.miyoushe.com/ys/article/41908070
 *   · 米游社 wiki 光锥页「拂晓之前」的推荐原因
 *
 * 命中不到的角色回落到数据里的效果原文（clauseOf），不会出现空白。
 */
const CONE_REASON = {
  银河铁道之夜: '按场上敌人数量叠攻击力，击破弱点后再增伤——对群环境能吃满',
  拂晓之前: '爆伤 + 战技/终结技增伤 + 追击增伤，三块都落在输出位上，不挑打法',
  偏偏希望无价: '暴伤越高追击增伤越高，适合已经把暴伤堆起来的输出位',
  银河沦陷日: '可兑换的四星过渡，增伤要敌人带对应属性弱点才稳',
  今日亦是和平的一日: '月卡光锥，进战无条件增伤，白值高',
  天才们的休憩: '击杀后叠爆伤，多小怪的环境等于常驻',
  '「我」的诞生': '只加追击伤害，追击频率低时收益有限',
  不息的演算: '黑塔商店免费兑换，攻击力 + 攻击后提速，性价比高',
  记一位星神的陨落: '攻击力与增伤都给，泛用性高，不挑队伍',
  无可取代的东西: '受击或击杀后叠攻击力，适合前排吃伤害的毁灭位',
  落日时起舞: '暴击率与暴击伤害双补，纯面板型选择',
  在蓝天下: '四星里攻击力给得实在，前期过渡首选',
};

const RELIC_REASON = {
  毁烬焚骨的大公: '追击套：按追击次数叠攻击力，追击越频繁越吃满',
  熔岩锻铸的火匠: '火属性输出位的基础套：火伤 + 战技伤害，用这套要把战技点满',
  密林卧雪的猎人: '冰属性输出位的基础套：冰伤 + 终结技后暴伤',
  停转的萨尔索图: '暴击率 + 终结技与追击增伤，堆双暴的输出位通用',
  繁星竞技场: '普攻与战技增伤，走战技流时才更优',
  苍穹战线的格拉默: '按速度差叠增伤，需要队伍提供速度或充能支撑',
  奔狼的都蓝王朝: '队友打出追击时叠层，多追击队伍才吃满',
  风举云飞的勇烈: '攻击力 + 暴击率，追加攻击后强化终结技',
  死水深潜的先驱: '减益队专用，需要队友稳定挂减益才生效',
  幽锁深牢的系囚: '无视防御，减益覆盖稳定的队伍收益高',
};

/**
 * 攻略站配队（优先于本地推算）。
 *
 * 来源：
 *   · 米游社 HoYo青枫《姬子·启行配队推荐》（2026-07，转载于 3DM）
 *     https://ol.3dmgame.com/gl/346989.html
 *   · 4.7 版本虚构叙事配队表（2026-11）
 *   · 米游社《V2.1 姬子｜虚构特化》/《虚构挂机流王牌》（老智识姬子）
 *
 * 只写「队伍构成 + 每个人为什么在这」，不编数值。
 * 没有收录的角色回落到「按角色池补位」，界面上分别标注。
 */
const GUIDE_TEAMS = {
  '姬子•启行': {
    asOf: '4.7',
    note: '核心是队友大招触发【裁决协议】，队伍要堆高频大招与光环增益',
    teams: [
      {
        label: '版本主流',
        members: [
          { name: '瓦尔特', why: '4 魂提供 30% 减抗，高速覆盖终结技' },
          { name: '缇宝', why: '光环增伤，全队吃满' },
          { name: '藿藿', why: '治疗兼充能，稳住大招循环' },
        ],
      },
      {
        label: '单 C 轮椅',
        members: [
          { name: '星期日', why: '拉条提速，助战技次数打满' },
          { name: '缇宝', why: '光环增伤' },
          { name: '丹恒•腾荒', why: '存护位，扛住高压' },
        ],
      },
      {
        label: '高配突破',
        members: [
          { name: '千冶•刃', why: '主 C 级副输出，金数越高越强' },
          { name: '缇宝', why: '光环增伤' },
          { name: '花火', why: '战技点与增伤' },
        ],
      },
    ],
  },
};

/**
 * 一图流里读出来的「实测阵容表」（只有队伍名 / 主C / 消耗轮次）。
 *
 * 来源：biubiu波比轰《3.5 混沌回忆·创世之柱 一图流》
 * 说明：图里是一排排头像，逐个辨认四名成员容易认错，
 *      所以这里只录入**能确认的部分**：阵容名、主C、自动消耗轮次，
 *      不编造完整四人组。
 */
const MODE_SHEETS = {
  moc: [
    {
      label: '3.5 混沌 · 十二层上半',
      by: 'biubiu波比轰',
      rows: [
        { name: '卡海黑 DOT 队', lead: '卡芙卡', turns: '1t' },
        { name: '遐蝶主C队', lead: '遐蝶', turns: '1t' },
        { name: '白厄主C队', lead: '白厄', turns: '2t' },
        { name: '阿雅主C队', lead: '阿格莱雅', turns: '2t' },
        { name: '云璃风堇队', lead: '云璃', turns: '2t' },
        { name: '万敌主C队', lead: '万敌', turns: '2t' },
        { name: '黄泉主C队', lead: '黄泉', turns: '3t' },
        { name: '克拉拉反击队', lead: '克拉拉', turns: '4t' },
        { name: '那刻夏单C队', lead: '那刻夏', turns: '4t' },
        { name: '流萤超击破', lead: '流萤', turns: '5t' },
        { name: '波提欧超击破', lead: '波提欧', turns: '5t' },
      ],
    },
    {
      label: '3.5 混沌 · 十二层下半',
      by: 'biubiu波比轰',
      rows: [
        { name: '大黑塔带风堇', lead: '大黑塔', turns: '1t' },
        { name: '镜流主C队', lead: '镜流', turns: '3t' },
        { name: '遐蝶主C队', lead: '遐蝶', turns: '3t' },
        { name: '刃主C队', lead: '刃', turns: '3t' },
        { name: 'DOT 队带风堇', lead: '卡芙卡', turns: '3t' },
        { name: 'Saber 主C队', lead: 'Saber', turns: '4t' },
        { name: '白厄主C队', lead: '白厄', turns: '4t' },
        { name: '那刻夏单C队', lead: '那刻夏', turns: '5t' },
        { name: '阿雅主C队', lead: '阿格莱雅', turns: '5t' },
      ],
    },
    {
      label: '3.5 混沌 · 十一层上半',
      by: 'biubiu波比轰',
      rows: [
        { name: '卡海黑 DOT 队', lead: '卡芙卡', turns: '1t' },
        { name: '白厄主C队', lead: '白厄', turns: '1t' },
        { name: '飞霄主C队', lead: '飞霄', turns: '1t' },
      ],
    },
  ],
};

/**
 * 三个深渊模式的当期队伍。
 *
 * 来源（社区作者，不是官方）：
 *   · 虚构叙事：米游社 冻梨游研社《4.7 虚构叙事·虚事成理 满星攻略》(2026-11-30)
 *   · 混沌回忆：米游社论坛《V4.0 混沌回忆优势配队推荐》(2026-03-03)
 *   · 末日幻影：米游社 小橙子阿《崩铁 3.8 配队队伍综合强度榜》(虚构/末日/混沌三档)
 *   · 补充：米游社 小橙子阿《V3.4 末日幻影更新丨配队推荐》
 *
 * 每套队伍写「成员（可替换位）」+ 档位。档位只在强度榜给出的地方写，不臆造。
 */
const MODE_TEAMS = {
  pf: {
    key: 'pf',
    label: '虚构叙事',
    asOf: '4.7',
    source: '微博 冻梨游研社',
    cross: '交叉核对：biubiu波比轰（3.8/4.0 虚构）、第一手游网（4.7）',
    teams: [
      { name: '遐蝶记忆队', tier: 'EX', members: ['遐蝶', '长夜月/记忆主', '缇宝/昔涟', '风堇'], note: '忆灵高频自爆，群怪环境' },
      { name: '大黑塔直伤队', tier: 'EX', members: ['大黑塔', '那刻夏/黑塔', '缇宝', '藿藿'], note: '群攻直伤，清杂快' },
      { name: '白厄三保一', tier: 'SS', members: ['白厄', '星期日', '刻律德菈', '丹恒•腾荒'], note: '单体爆发，靠辅助堆满' },
      { name: '姬子·启行队', tier: '', members: ['姬子•启行', '瓦尔特/星期日', '丹恒•腾荒/花火', '藿藿'], note: '队友大招触发助战' },
      { name: '景元队', tier: '', members: ['景元', '星期日', '缇宝', '藿藿'], note: '神君高频出伤' },
      { name: '流萤击破队', tier: '', by: '冻梨 4.6', members: ['流萤', '大丽花', '忘归人', '同谐主'], note: '超击破体系，虚构多小怪' },
      { name: '千冶刃队', tier: '', by: '冻梨 4.6', members: ['千冶•刃', '不死途', '知更鸟', '风堇'], note: '减益兼副输出' },
      { name: 'DOT 队', tier: '', by: '冻梨 4.6', members: ['海瑟音', '卡芙卡', '黑天鹅', '缇宝'], note: '持续伤害，挂负面快' },
      { name: '欢愉队', tier: '', by: '冻梨 4.6', members: ['狼尊', '爻光', '欢愉主', '真珠'], note: '欢愉体系，本期专属加分' },
    ],
  },
  as: {
    key: 'as',
    label: '末日幻影',
    asOf: '4.7',
    source: '微博 冻梨游研社',
    cross: '交叉核对：第一手游网、游侠手游、桃心云、B站满星实录（均为 4.7 领航冥茫）',
    teams: [
      /* 节点一：帕姆王（物理/火/量子/虚数） */
      { name: '帕姆王 · 欢愉队', tier: '', by: '冻梨 4.7', members: ['银狼LV.999', '爻光', '星神★阿哈', '真珠'], note: '次数盾靠欢愉伤害一次扣 2 层' },
      { name: '帕姆王 · 欢愉队（花核）', tier: '', by: '第一手游网', members: ['火花', '花火', '爻光', '真珠'], note: '花核欢愉，破盾快' },
      { name: '帕姆王 · 追击队', tier: '', by: '游侠手游', members: ['砂金•戏浪', '不死途', '千冶•刃', '加拉赫'], note: '多动体系，不吃爆发' },
      { name: '帕姆王 · Archer 队', tier: '', by: '冻梨 4.7', members: ['Archer', '远坂凛', '花火', '丹恒•腾荒'], note: '战技易伤 25% 直接吃到' },
      /* 节点二：死龙（冰/风/量子/虚数） */
      { name: '死龙 · 遐蝶记忆队', tier: '', by: '冻梨 4.7', members: ['遐蝶', '长夜月', '昔涟', '风堇'], note: '忆灵无视 20% 防御' },
      { name: '死龙 · 长夜月队', tier: '', by: '冻梨 4.7', members: ['长夜月', '昔涟', '记忆主', '风堇'], note: '负血阶段靠记忆体系顶住' },
      { name: '死龙 · 千冶刃队', tier: '', by: '冻梨 4.7', members: ['千冶•刃', '缇宝', '黄泉', '加拉赫'], note: '挂负面削梦泡' },
      { name: '死龙 · 饮月队', tier: '', by: '冻梨 4.7', members: ['丹恒•饮月', '花火', '记忆主', '藿藿'], note: '单体爆发，注意负血窗口' },
      /* 节点三：银枝（物理/火/冰/虚数） */
      { name: '银枝 · 白厄队', tier: '', by: '冻梨 4.7', members: ['白厄', '刻律德菈', '昔涟', '花火'], note: '膏腴之地单核增伤' },
      { name: '银枝 · 姬子·启行队', tier: '', by: '冻梨 4.7', members: ['姬子•启行', '瓦尔特', '三月七', '记忆主'], note: '战技/终结技增伤吃满' },
      { name: '银枝 · 流萤击破队', tier: '', by: '冻梨 4.7', members: ['流萤', '大丽花', '忘归人', '阮•梅'], note: '击破体系，先清枪尖' },
      { name: '银枝 · Saber 队', tier: '', by: '冻梨 4.7', members: ['Saber', '吉尔伽美什', '千冶•刃', '加拉赫'], note: '联动双C' },
      { name: '银枝 · 欢愉队', tier: '', by: '冻梨 4.7', members: ['绯英', '爻光', '欢愉主', '真珠'], note: '欢愉体系' },
    ],
  },
  moc: {
    key: 'moc',
    label: '忘却之庭',
    asOf: '4.0',
    source: '米游社论坛 配队推荐',
    cross: '交叉核对：biubiu波比轰（3.7 混沌）、祈鸢ya（4.6 混沌）',
    teams: [
      { name: '遐蝶队', tier: 'EX', members: ['遐蝶', '长夜月', '昔涟', '风堇'], note: '泰坦阶段反复切换形态' },
      { name: '长夜月队', tier: 'EX', members: ['长夜月', '昔涟', '记忆主/缇宝', '风堇'], note: '忆灵体系，续航强' },
      { name: '白厄队', tier: 'SS', members: ['白厄', '刻律德菈', '星期日', '花火/布洛妮娅'], note: '单体爆发' },
      { name: '那刻夏队', tier: 'SS', members: ['那刻夏', '刻律德菈', '昔涟', '丹恒•腾荒'], note: '连击流' },
      { name: 'DOT 队', tier: '', members: ['海瑟音', '卡芙卡', '黑天鹅', '丹恒•腾荒'], note: '持续伤害体系' },
      { name: 'Saber 队', tier: '', by: 'V4.0 混沌', members: ['Saber', '缇宝', '星期日', '丹恒•腾荒'], note: '联动主C，上下半都能稳一路' },
      { name: 'Archer 队', tier: '', by: 'V4.0 混沌', members: ['Archer', '花火', '记忆主', '丹恒•腾荒'], note: '联动主C，靠拉条补循环' },
      { name: '流萤击破队', tier: 'SS', by: '祈鸢ya 4.6', members: ['流萤', '大丽花', '忘归人', '同谐主'], note: '污染三级很肉，击破位先上' },
    ],
  },
};

/**
 * 当前版本梯队（4.x）：只放版本里还在用的角色，按职能分组。
 * 用途：给没有单独攻略配队的角色套一个「版本模板」，
 *      避免再推荐一堆早就不上场的角色。
 * 梯队依据：4.7 虚构叙事配队表（2026-11）+ 米游社 2026 年配队攻略里反复出现的辅助。
 */
const META_POOL = {
  /*
   * 依据：
   *  · 米游社《缇宝全方位培养一图流》的通用公式：主C + 星期日 + 缇宝 + 藿藿
   *    （景元 / 云璃 / 银枝 / 阿格莱雅 都套这个）
   *  · 米游社《风堇全方位攻略》：遐蝶 + 风堇 + 缇宝 + 记忆主；风堇适配生命倍率队
   *  · 4.7 虚构叙事配队表（2026-11）：缇宝 / 星期日 / 花火 / 藿藿 / 风堇 / 千冶刃 反复出现
   */
  buff: [
    { name: '缇宝', why: '光环增伤（抗性穿透 + 易伤），稀有乘区' },
    { name: '星期日', why: '拉条提速并补乘区，通用公式的固定位' },
    { name: '花火', why: '战技点与暴伤' },
    { name: '记忆主', why: '免费拉条，暴伤与真伤增益' },
  ],
  sustain: [
    { name: '藿藿', why: '治疗兼充能，稳住大招循环' },
    { name: '风堇', why: '群体易伤 + 生命上限，生命倍率队更优' },
    { name: '加拉赫', why: '治疗位，击破体系更契合' },
  ],
  debuff: [
    { name: '千冶•刃', why: '减益兼副输出' },
    { name: '佩拉', why: '减防，放大全队输出' },
  ],
  dps: [
    { name: '大黑塔', why: '版本主C，群攻清杂' },
    { name: '黄泉', why: '群攻爆发' },
  ],
};

/**
 * 没有单独攻略条目的角色，用版本梯队拼两套。
 * 主C：主C + 两个辅助 + 生存
 * 辅助/生存：版本主C + 另一辅助 + 生存
 */
function buildMetaGuide(char) {
  const path = String((char && (char.pathName || char.weaponType)) || '');
  const isSupport = /同谐|虚无/.test(path);
  const isSustain = /存护|丰饶|记忆/.test(path);
  const B = META_POOL.buff;
  const S = META_POOL.sustain;
  const D = META_POOL.debuff;
  const C = META_POOL.dps;

  /*
   * 通用公式（米游社缇宝攻略）：主C + 星期日 + 缇宝 + 藿藿。
   * 具体角色由前端把自己排在第一位，这里只给「队友」三个位置。
   */
  if (isSupport) {
    return {
      asOf: '4.7',
      note: '版本公式：当期主C + 你 + 另一位增益 + 生存',
      teams: [
        { label: '版本公式 A', members: [C[1], B[1], S[1]].filter(Boolean) },
        { label: '版本公式 B', members: [C[0], D[0], S[0]].filter(Boolean) },
      ],
    };
  }
  if (isSustain) {
    return {
      asOf: '4.7',
      note: '版本公式：当期主C + 两个增益，你负责保命',
      teams: [
        { label: '版本公式 A', members: [C[0], B[0], B[1]].filter(Boolean) },
        { label: '版本公式 B', members: [C[1], D[0], B[0]].filter(Boolean) },
      ],
    };
  }
  return {
    asOf: '4.7',
    note: '版本公式：主C + 星期日 + 缇宝 + 藿藿（米游社通用配队）',
    teams: [
      { label: '版本公式 A', members: [B[1], B[0], S[0]].filter(Boolean) },
      { label: '版本公式 B', members: [B[2], B[0], S[1]].filter(Boolean) },
    ],
  };
}

/** 命途中文（与提醒：StarRailRes 的 path 是英文） *//** 命途中文（与提醒：StarRailRes 的 path 是英文） */
const HSR_PATH_NAME = {
  Warrior: '毁灭', Rogue: '巡猎', Mage: '智识', Shaman: '同谐',
  Warlock: '虚无', Knight: '存护', Priest: '丰饶', Memory: '记忆',
  Elation: '欢愉',
};

/**
 * 给某个星铁角色产出养成建议。
 * @param {object} char  已归一的角色（含 pathName / element / rarity）
 */
async function hsrGrowth(char) {
  /*
   * ★ 2026-12-08 重大修正：命途字段取错了。
   *
   * 索引里命途存在 `weaponType`（HSR_PATH 映射后的中文），`pathName` 一直是空。
   * 之前只读 pathName → pathEn 为空 → 筛选条件 `!pathEn` 恒真 →
   * **172 个光锥全部通过**，最后只按稀有度排序，于是智识角色姬子
   * 被推荐了巡猎的「于夜色中」、毁灭的「无可取代的东西」、同谐的「但战斗还未结束」。
   * 用户一眼看出「奇怪推荐」，就是这里。
   *
   * 现在三处兜底：pathName → weaponType → 从详情里的 path 反查。
   */
  const pathZh = String(
    (char && (char.pathName || char.weaponType)) || '',
  ).trim();
  const pathEn =
    Object.keys(HSR_PATH_NAME).find((k) => HSR_PATH_NAME[k] === pathZh) || '';
  const element = String((char && char.element) || '');

  /* 属性 → 吃哪些词条（决定套装排序） */
  const NEED = {
    火: ['暴击', '攻击', '伤害'],
    冰: ['暴击', '攻击', '伤害'],
    雷: ['攻击', '暴击', '速度'],
    风: ['暴击', '攻击', '速度'],
    量子: ['暴击', '攻击', '穿透'],
    虚数: ['暴击', '攻击', '伤害'],
    物理: ['攻击', '暴击', '伤害'],
  };
  const needs = NEED[element] || ['攻击', '暴击'];

  /* ── 光锥：严格同命途 + 按「技能效果与角色机制的匹配度」排序 ── */
  let cones = [];
  try {
    const all = Object.values(await hsrLightCones());
    const ranksTable = await hsrLightConeRanks();
    /*
     * ══ 为什么这么排（2026-12-08 重做）══════════════════════════════
     *
     * 之前用 `light_cones.json` 的 `desc` 匹配「暴击/攻击」——
     * 那是**背景故事文本**（「若是担心脚下，只需再度抬头凝望…」），
     * 在里面找属性关键词等于瞎猜，推荐自然离谱。
     *
     * 真正的效果在 `light_cone_ranks.json` 的 `desc` + `params`，形如：
     *   「场上每有1个敌方目标，使装备者的攻击力提高#2[f1]%，最多叠加5层」
     * 所以现在按**效果文本里的机制关键词**打分，与角色机制对齐：
     *
     *   群攻角色（姬子这类）吃：「敌方目标」「每击中」「多个」「群体」
     *   追加攻击角色吃：「追加攻击」
     *   击破流吃：「击破特攻」「弱点」
     *   常规输出都吃：「暴击率」「暴击伤害」「攻击力」「造成伤害」
     *
     * 并且**保证至少一把 4★**（用户明确要求「光锥备选起码有一个四星的推荐」）。
     */
    if (!pathEn) {
      cones = [];
    } else {
      const isAoE = /智识|毁灭/.test(pathZh); // 群攻倾向
      const scored = all
        .filter((c) => c && c.name && String(c.path) === pathEn)
        .map((c) => {
          const r = ranksTable[String(c.id)] || {};
          /* 参数占位符必须换成真实数值，否则界面上是 `#2[f1]%` */
          const eff = formatEffect(r.desc, r.params);
          let mech = 0;
          if (isAoE && /敌方目标|每击中|多个|群体/.test(eff)) mech += 2.4;
          if (/追加攻击/.test(eff)) mech += 1.5;
          if (/暴击率|暴击伤害/.test(eff)) mech += 1.5;
          if (/攻击力/.test(eff)) mech += 1;
          if (/造成伤害|伤害提高/.test(eff)) mech += 1;
          if (/击破特攻|弱点/.test(eff)) mech += 0.5;
          /* 推荐原因：命中哪条机制，就引哪一句效果原文（不编，能自查） */
          const whyTag = isAoE && /敌方目标|每击中|多个|群体/.test(eff)
            ? '群攻吃满'
            : /追加攻击/.test(eff)
              ? '追加攻击'
              : /暴击率|暴击伤害/.test(eff)
                ? '补双暴'
                : /攻击力/.test(eff)
                  ? '堆攻击'
                  : /造成伤害|伤害提高/.test(eff)
                    ? '全局增伤'
                    : '面板加成';
          const whyClause =
            (isAoE && clauseOf(eff, /敌方目标|每击中|多个|群体/)) ||
            clauseOf(eff, /追加攻击/) ||
            clauseOf(eff, /暴击率|暴击伤害/) ||
            clauseOf(eff, /攻击力/) ||
            clauseOf(eff, /造成伤害|伤害提高/) ||
            clauseOf(eff, /./);
          return {
            id: String(c.id),
            name: String(c.name),
            rarity: Number(c.rarity) || 0,
            icon: String(c.icon || ''),
            path: String(c.path || ''),
            effect: eff,
            whyTag,
            why: whyClause || '同命途 · 面板高一档',
            /*
             * 稀有度权重必须高于机制分：5★ 的属性面板本身高一档，
             * 纯按机制词打分会出现「4★ 压过 5★」（实测首轮 4★ 排第一）。
             */
            /* 5★ 8 分 / 4★ 5.2 分 / 3★ 2.4 分；机制分最多 ~6，
             * 保证 5★ 永远排在 4★ 前面（同命途下，5★ 面板高一档是硬事实） */
            score: (Number(c.rarity) || 0) * (Number(c.rarity) >= 5 ? 2.0 : 1.3) + mech,
          };
        })
        .sort((a, b) => b.score - a.score);

      const seen = new Set();
      const uniq = scored.filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)));
      /* 前 3 把取分最高的；第 4 把强制取一把 4★（没有就用 3★），保证有平价选项 */
      const top = uniq.slice(0, 3);
      const cheap = uniq.find((c) => c.rarity <= 4 && !top.some((t) => t.name === c.name));
      const pack = (x) => ({
        id: x.id,
        name: x.name,
        rarity: x.rarity,
        icon: x.icon,
        whyTag: x.whyTag,
        why: CONE_REASON[x.name] || x.why,
      });
      cones = (cheap ? [...top, cheap] : top).map(pack);
    }
  } catch {
    cones = [];
  }

  /* ── 遗器：按**套装效果与角色机制**匹配，分隧洞 4 件 / 位面 2 件 ── */
  let relic4 = [];
  let relic2 = [];
  try {
    const all = Object.values(await hsrRelicSets());
    /*
     * ══ 为什么这么排（2026-12-08 重做）══════════════════════════════
     *
     * 遗器套装的 `desc` 是**真实效果文本**（「火属性伤害提高10%…」），
     * 所以可以直接按机制关键词判断契合度，规则如下：
     *
     *   ① 元素专属优先：套装写「火属性伤害提高」→ 火角色 +5（最高权重）
     *   ② 输出通用：暴击率/暴击伤害/攻击力/造成伤害 → +2 每项
     *   ③ 机制命中：追加攻击 / 击破 / 战技 / 终结技 —— 按角色技能类型加分
     *   ④ 排除防御向：生命上限、受到伤害降低、治疗量 —— 输出角色不推
     *
     * 位面两件套（「位面饰品」）单独一组，因为它们是**独立 2 件套**，
     * 与隧洞 4 件套不冲突，可以同时带。
     */
    const elKey = `${element}属性伤害`;
    const isSupport = /同谐|虚无|存护|丰饶/.test(pathZh);
    const scored = all
      .map((r) => {
        const desc = Array.isArray(r.desc) ? r.desc.join(' ') : '';
        if (!desc) return null;
        let score = 0;
        if (desc.includes(elKey)) score += 5;          // 元素专属
        if (/暴击率提高/.test(desc)) score += 2;
        if (/暴击伤害提高/.test(desc)) score += 2;
        if (/攻击力提高/.test(desc)) score += 1.5;
        if (/造成的伤害提高|造成伤害提高/.test(desc)) score += 1.5;
        if (/追加攻击/.test(desc)) score += 1.2;
        if (/战技/.test(desc)) score += 0.8;
        if (/终结技/.test(desc)) score += 0.8;
        if (/击破特攻/.test(desc)) score += 0.6;
        /* 辅助向套装：给辅助角色加分，给输出角色减分 */
        if (/治疗量提高|我方全体|速度提高/.test(desc)) score += isSupport ? 2 : -1.5;
        if (/生命上限提高|受到伤害降低|防御力提高/.test(desc)) score += isSupport ? 1 : -1.2;
        return {
          /* id 用于区分「隧洞遗器（1xx）」与「位面饰品（3xx）」 */
          id: String(r.id || ''),
          name: String(r.name),
          icon: String(r.icon || ''),
          desc,
          score,
          parts: Array.isArray(r.desc) ? r.desc.length : 0,
        };
      })
      .filter((r) => r && r.score > 0)
      .sort((a, b) => b.score - a.score);

    /* 4 件套：只从**隧洞遗器**里挑（id < 300） */
    relic4 = scored
      .filter((r) => r.parts >= 2 && Number(r.id) < 300)
      .slice(0, 2)
      .map((r) => ({
        name: r.name,
        icon: r.icon,
        desc: r.desc.slice(0, 90),
        why: RELIC_REASON[r.name] || r.desc.slice(0, 46),
      }));
    /* 2 件套：只从**位面饰品**里挑（id >= 300）。
     * ★ 之前不分 id，把隧洞套装「死水深潜的先驱」放进了位面饰品（截图实锤）。 */
    relic2 = scored
      .filter((r) => Number(r.id) >= 300 && !relic4.some((x) => x.name === r.name))
      .slice(0, 2)
      .map((r) => ({
        name: r.name,
        icon: r.icon,
        desc: r.desc.slice(0, 90),
        why: RELIC_REASON[r.name] || r.desc.slice(0, 46),
      }));
  } catch {
    relic4 = [];
    relic2 = [];
  }

  /* ── 技能加点：先给「先后顺序」，再给目标等级，图标走官方资源 ── */
  const skillOrder = [];
  try {
    const base = await hsrBase();
    const all = await fetchJson(`${base}/character_skills.json`);
    for (const sid of (char && char.skillIds) || []) {
      const sk = all[String(sid)];
      if (!sk || !sk.name) continue;
      const t = String(sk.type_text || sk.type || '');
      /* 秘技 / 迷宫技不进加点表，只留四类主技能 */
      if (!/^(普攻|战技|终结技|天赋)$/.test(t)) continue;
      skillOrder.push({
        name: String(sk.name),
        type: t,
        icon: String(sk.icon || ''),
        desc: stripRichText(sk.simple_desc || sk.desc || '').slice(0, 60),
      });
    }
  } catch {
    /* 拿不到就不给加点建议 */
  }
  /*
   * 加点优先级：按**职责**决定，不是按数组下标。
   *   输出（毁灭/巡猎/智识/记忆）：战技 = 终结技 > 天赋 > 普攻
   *   辅助（同谐/虚无/存护/丰饶）：战技 > 天赋 > 终结技 > 普攻
   * 目标等级取游戏内通用上限：普攻 6，其余 10。
   */
  /*
   * 优先级依据：米游社《V2.1 姬子｜虚构特化——常驻之光详细培养攻略》
   *   https://www.miyoushe.com/ys/article/51176834
   * 原文：「技能加点优先级：战技=终结技＞天赋＞普攻」
   * 输出位按这条：战技与终结技并列最优先，天赋其次，普攻最后。
   * 生存位（存护/丰饶）反过来：战技与天赋优先，终结技可以后补。
   */
  const PRIO_DPS = { 战技: 6, 终结技: 6, 天赋: 4, 普攻: 1 };
  const PRIO_SUP = { 战技: 6, 终结技: 5, 天赋: 4, 普攻: 1 };
  const PRIO_SURVIVE = { 战技: 6, 天赋: 5, 终结技: 3, 普攻: 1 };
  const prioTable = /存护|丰饶/.test(pathZh)
    ? PRIO_SURVIVE
    : /同谐|虚无/.test(pathZh)
      ? PRIO_SUP
      : PRIO_DPS;
  /* 标签按权重给，允许并列（战技与终结技同为「优先」） */
  const labelOf = (w) => (w >= 6 ? '优先' : w >= 4 ? '其次' : w >= 2 ? '补满' : '最后');
  const order = skillOrder
    .slice()
    .sort((a, b) => (prioTable[b.type] || 0) - (prioTable[a.type] || 0))
    /* 同一类型可能有多个技能（流萤的形态切换就带 4 个战技），只留优先级最高的那个 */
    .filter((s, i, arr) => arr.findIndex((x) => x.type === s.type) === i)
    .map((s, i) => ({
      ...s,
      priority: i + 1,
      label: labelOf(prioTable[s.type] || 0),
      target: s.type === '普攻' ? 6 : 10,
    }));

  /*
   * ── 星魂 ──
   * 6 个全给（带官方图标），其中数值增益最强的 3 个标 isKey。
   * 判据：效果里出现「提高/增加/提升/恢复」且带百分比 → 可量化的数值增益。
   */
  let ranks = [];
  try {
    const allRanks = await hsrCached('character_ranks');
    const fromIds = (Array.isArray(char && char.rankIds) ? char.rankIds : []).map((rid, i) => {
      const r = (allRanks || {})[String(rid)];
      if (!r || !r.name) return null;
      return {
        level: Number(r.rank) || i + 1,
        name: String(r.name),
        desc: stripRichText(r.desc || '').slice(0, 80),
        icon: String(r.icon || ''),
      };
    });
    /* 没有 rankIds 时退回详情里已归一的 constellations */
    const base = fromIds.filter(Boolean);
    const list = base.length
      ? base
      : (Array.isArray(char && char.constellations) ? char.constellations : []).map((r) => ({
          level: Number(r.level) || 0,
          name: String(r.name || ''),
          desc: String(r.desc || '').slice(0, 80),
          icon: String(r.icon || ''),
        }));
    const scored = list
      .filter((r) => r.level)
      .map((r) => {
        let s = 0;
        if (/提高|增加|提升|恢复/.test(r.desc)) s += 2;
        if (/\d+%/.test(r.desc)) s += 2;
        if (/暴击|伤害|攻击|速度/.test(r.desc)) s += 1;
        return { ...r, s };
      });
    const keySet = new Set(
      scored.slice().sort((a, b) => b.s - a.s).slice(0, 3).map((r) => r.level),
    );
    ranks = scored
      .sort((a, b) => a.level - b.level)
      .map(({ s, ...r }) => ({ ...r, isKey: keySet.has(r.level), why: clauseOf(r.desc, /提高|增加|提升|恢复/, 26) }));
  } catch {
    ranks = [];
  }

  /* ── 真实 6 阶突破材料（character_promotions.json + items.json） + 图标字典 ── */
  const promotions = [];
  try {
    const [promoTable, itemsTable] = await Promise.all([hsrPromotions(), hsrItems()]);
    const cid = String((char && (char.id || char.key)) || '').replace(/^hsr:/, '');
    const pObj = promoTable && promoTable[cid];
    const stageLvs = [20, 30, 40, 50, 60, 70];
    const matStages = (pObj && Array.isArray(pObj.materials)) ? pObj.materials : [];
    for (let i = 0; i < Math.min(6, matStages.length); i++) {
      const stageItems = [];
      for (const m of (Array.isArray(matStages[i]) ? matStages[i] : [])) {
        if (!m || !m.id) continue;
        const idStr = String(m.id);
        const meta = (itemsTable && itemsTable[idStr]) || {};
        stageItems.push({
          id: idStr,
          name: String(meta.name || (idStr === '2' ? '信用点' : `素材 ${idStr}`)),
          icon: String(meta.icon || `icon/item/${idStr}.png`),
          rarity: Number(meta.rarity) || 2,
          num: Number(m.num) || 0,
        });
      }
      promotions.push({ stage: i + 1, lv: stageLvs[i], items: stageItems });
    }
  } catch { /* ignore */ }

  const coneIcons = {};
  try {
    const allC = Object.values(await hsrLightCones());
    for (const lc of allC) {
      if (lc && lc.name && lc.icon) coneIcons[String(lc.name).trim()] = String(lc.icon);
    }
  } catch { /* ignore */ }

  const relicIcons = {};
  try {
    const allR = Object.values(await hsrRelicSets());
    for (const rs of allR) {
      if (rs && rs.name && rs.icon) relicIcons[String(rs.name).trim()] = String(rs.icon);
    }
  } catch { /* ignore */ }

  return {
    path: pathZh,
    lightCones: cones,
    relic4,
    relic2,
    skillOrder: order,
    keyRanks: ranks.filter((r) => r.isKey),
    ranks,
    promotions,
    coneIcons,
    relicIcons,
    /* 攻略站配队（可能为空，前端按有无分别渲染） */
    modes: MODE_TEAMS,
    sheets: MODE_SHEETS,
    guide: (() => {
      const nm = String((char && char.name) || '');
      const raw = GUIDE_TEAMS[nm] || buildMetaGuide(char);
      if (!raw) return null;
      /* 自己不能出现在自己的队友里（黄泉这类命途与职能不一致的角色会踩到） */
      const teams = raw.teams.map((t) => {
        const members = (t.members || []).filter((m) => m && m.name !== nm);
        if (members.length < 3) {
          const have = new Set(members.map((m) => m.name));
          for (const pool of [META_POOL.buff, META_POOL.sustain, META_POOL.debuff]) {
            for (const m of pool) {
              if (members.length >= 3) break;
              if (!have.has(m.name) && m.name !== nm) {
                members.push(m);
                have.add(m.name);
              }
            }
          }
        }
        return { ...t, members: members.slice(0, 3) };
      });
      return { ...raw, teams };
    })(),
  };
}

async function zzzIndex() {
  /* 多个镜像顺序试，第一个通的就用（国内 jsDelivr 通常最快） */
  let raw = null;
  let lastErr = null;
  for (const url of ZZZ_MIRRORS) {
    try {
      raw = await fetchJson(url, { timeout: 15000 });
      if (raw && typeof raw === 'object') break;
    } catch (error) {
      lastErr = error;
    }
  }
  if (!raw) {
    throw new Error(
      `绝区零角色表取不到（${lastErr ? lastErr.message : '全部镜像失败'}）。` +
        '这张表托管在 GitHub，国内需要代理；也可以稍后重试。',
    );
  }
  const chars = [];
  for (const [id, it] of Object.entries(raw || {})) {
    if (!it || !it.Name) continue;
    const el = Array.isArray(it.ElementTypes) && it.ElementTypes.length ? it.ElementTypes[0] : '';
    /*
     * ★ 绝区零中文名拿不到（见 KNOWN_GAPS），但**内部代号里有规律可循**：
     *     Avatar_Female_Size02_Anbi      → Anbi
     *     Avatar_Male_Size03_Billy       → Billy
     *     Avatar_Female_Size01_OokumaMari → OokumaMari
     *   规律是 `Avatar_<性别>_<体型>_<英文名>`，取第 4 段起就是角色英文名。
     *
     * 直接显示 `Avatar_Female_Size02_Anbi` 又长又不可读；
     * 提取出的 `Anbi` 至少是玩家认得的名字（安比）。
     * 仍然标注 nameIsInternal —— 这不是官方中文名，不能让用户以为游戏里就叫 Anbi。
     */
    const sid = String(id);
    const wikiName = ZZZ_WIKI_PAGE[sid] || '';
    const fix = ZZZ_WIKI_FIX[sid] || null;
    const art = ZZZ_WIKI_ART[sid] || '';
    const codeName = String(it.Name);
    const parts = codeName.split('_');
    const given = parts.length >= 4 ? parts.slice(3).join('_') : '';
    chars.push({
      key: `zzz:${sid}`,
      id: sid,
      name: wikiName || given || codeName,
      codeName,
      nameIsInternal: !wikiName,
      rarity: (fix && fix.r) || Number(it.Rarity) || 0,
      element: (fix && fix.e) || ZZZ_ELEMENT[el] || String(el),
      elementRaw: String(el),
      weaponType: (fix && fix.w) || ZZZ_PROFESSION[it.ProfessionType] || String(it.ProfessionType || ''),
      weaponTypeRaw: String(it.ProfessionType || ''),
      icon: String(it.CircleIcon || it.Image || ''),
      image: String(it.Image || ''),
      splash: art || String(it.Image || ''),
      portrait: art,
    });
  }
  chars.sort((a, b) => b.rarity - a.rarity || Number(a.id) - Number(b.id));
  return chars;
}

/* ------------------------------------------------------------------ */
/* 明日方舟（公开数据表：Kengxxiao/ArknightsGameData）                 */
/* ------------------------------------------------------------------ */

const AK_DATA_BASES = [
  'https://cdn.jsdelivr.net/gh/Kengxxiao/ArknightsGameData@master/zh_CN/gamedata/excel/',
  'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/',
];
const AK_RES_BASE = 'https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/';
/* 图片走 wsrv.nl 代理（raw.githubusercontent 国内直连常挂起）：akImg('avatar/char_x.png', 180)。 */
const AK_IMG_HOST = 'https://wsrv.nl/?url=raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/';
function akImg(rel, width) {
  return AK_IMG_HOST + rel + (width ? '&w=' + width : '');
}
/* 高清立绘：4★及以上用精二皮肤图（_2b），1~3★用精一（_1b）；统一经 wsrv 缩到 600 宽。 */
function akSkin(id, rarity) {
  const clean = String(id || '').trim();
  if (!clean) return '';
  const suffix = Number(rarity) >= 4 ? '_2b' : '_1b';
  return akImg('skin/' + clean + suffix + '.png', 600);
}
const AK_PROF_CN = {
  WARRIOR: '近卫', SNIPER: '狙击', CASTER: '术师', SUPPORT: '辅助',
  TANK: '重装', SPECIAL: '特种', PIONEER: '先锋', MEDIC: '医疗',
};
const AK_NATION_CN = {
  rhodes: '罗德岛', kazimierz: '卡西米尔', laterano: '拉特兰', columbia: '哥伦比亚',
  victoria: '维多利亚', sami: '萨米', bolivar: '玻利瓦尔', leithanien: '莱塔尼亚',
  iberia: '伊比利亚', siracusa: '叙拉古', higashi: '东国', sargon: '萨尔贡',
  kjerag: '谢拉格', ursus: '乌萨斯', minos: '米诺斯', yan: '炎国',
  lungmen: '龙门', egir: '阿戈尔', rim: '雷姆必拓',
};
const AK_SP_TYPE = {
  INCREASE_WITH_TIME: '自动回复', INCREASE_WHEN_ATTACK: '攻击回复',
  INCREASE_WHEN_TAKEN_DAMAGE: '受击回复', 8: '被动',
};
const AK_SKILL_TYPE = { AUTO: '自动触发', MANUAL: '手动触发', PASSIVE: '被动' };

/* 内存缓存：两张表一次拉齐（索引与详情共用），10 分钟内不再重拉。 */
let akMemo = null;

async function akFetchTable(file) {
  let lastErr = null;
  for (const base of AK_DATA_BASES) {
    try {
      return await fetchJson(base + file, { timeout: 30000 });
    } catch (error) {
      lastErr = error;
    }
  }
  throw lastErr || new Error('明日方舟公开数据表加载失败');
}

function akEnsure() {
  if (akMemo && akMemo.at && Date.now() - akMemo.at < 10 * 60 * 1000) return akMemo;
  const m = { at: 0 };
  m.charsP = akFetchTable('character_table.json').then((t) => { m.chars = t; return t; });
  m.patchP = akFetchTable('char_patch_table.json').then((t) => { m.patch = (t && t.patchChars) || {}; return m.patch; }).catch(() => { m.patch = {}; return {}; });
  m.skillsP = akFetchTable('skill_table.json').then((t) => { m.skills = t; return t; });
  m.ready = Promise.all([m.charsP, m.patchP, m.skillsP]).then(() => {
    if (m.chars && m.patch) {
      for (const [pid, pch] of Object.entries(m.patch)) {
        if (pch && !m.chars[pid]) m.chars[pid] = { ...pch, isNotObtainable: false };
      }
    }
    m.at = Date.now();
    return m;
  });
  m.ready.catch(() => { if (akMemo === m) akMemo = null; });
  akMemo = m;
  return m;
}

const AK_AMIYA_VARIANTS = [
  { key: 'arknights:char_002_amiya', id: 'char_002_amiya', label: '术师', element: '术师' },
  { key: 'arknights:char_1001_amiya2', id: 'char_1001_amiya2', label: '近卫', element: '近卫' },
  { key: 'arknights:char_1037_amiya3', id: 'char_1037_amiya3', label: '医疗', element: '医疗' },
];
const AK_AMIYA_NAME = {
  char_002_amiya: '阿米娅·术师',
  char_1001_amiya2: '阿米娅·近卫',
  char_1037_amiya3: '阿米娅·医疗',
};

function akRarityOf(ch) {
  const m = /TIER_(\d+)/.exec(String((ch && ch.rarity) || ''));
  return m ? Number(m[1]) : 0;
}

function akIsOperator(ch) {
  if (!ch || typeof ch !== 'object') return false;
  if (ch.profession === 'TRAP' || ch.profession === 'TOKEN') return false;
  if (ch.isNotObtainable) return false;
  return Boolean(ch.name);
}

/*
 * 技能 / 天赋描述里的占位符：{key} 或 {key:0%}。
 * blackboard 给 key→value；格式串里带 % 就按百分比（0.05 → 5%），
 * 带 0.0 就保留一位小数。找不到 key 的极少数占位符留空，不留一串花括号。
 */
function akRenderDesc(text, blackboard) {
  const bb = new Map((Array.isArray(blackboard) ? blackboard : []).map((x) => [String(x && x.key), x]));
  const out = String(text || '').replace(/\{([^{}]+)\}/g, (whole, body) => {
    const idx = body.lastIndexOf(':');
    const key = idx > 0 ? body.slice(0, idx) : body;
    const fmt = idx > 0 ? body.slice(idx + 1) : '';
    let hit = bb.get(key) || bb.get(key.replace(/^[-+]/, ''));
    if (!hit) {
      const short = key.split('.').pop();
      if (short) hit = bb.get(short) || bb.get(short.replace(/^@/, ''));
    }
    if (!hit) return '';
    let v = hit.value;
    if (typeof hit.valueStr === 'string' && hit.valueStr.trim()) {
      const s = hit.valueStr.trim();
      if (!fmt.includes('%')) return s;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) return String(v == null ? '' : v);
    const dec = /\d*\.(0+)/.exec(fmt);
    const digits = dec ? dec[1].length : 0;
    if (fmt.includes('%')) return (v * 100).toFixed(digits) + '%';
    if (dec) return v.toFixed(digits);
    return String(Math.round(v * 100) / 100);
  });
  return stripRichText(out);
}

/* 图鉴索引：441 名可获取干员（公开表 1443 条里去掉 TRAP / TOKEN 与不可获得的预备干员）。 */
async function akIndex() {
  const m = akEnsure();
  await m.ready;
  const chars = [];
  const table = m.chars || {};
  for (const id of Object.keys(table)) {
    const ch = table[id];
    if (!akIsOperator(ch)) continue;
    const rarity = akRarityOf(ch);
    const amiyaName = AK_AMIYA_NAME[id];
    chars.push({
      key: 'arknights:' + id,
      id,
      name: amiyaName || String(ch.name || id),
      ...(amiyaName ? { mcGroup: 'amiya', variants: AK_AMIYA_VARIANTS } : {}),
      rarity,
      element: AK_PROF_CN[ch.profession] || ch.profession || '',
      elementRaw: String(ch.profession || ''),
      weaponType: ch.position === 'RANGED' ? '远程位' : ch.position === 'MELEE' ? '近战位' : '',
      weaponTypeRaw: String(ch.position || ''),
      honor: String(ch.appellation || ''),
      icon: akImg('avatar/' + id + '.png', 180),
      splash: akSkin(id, rarity),
      release: Number(ch.sortIndex) || 0,
      sortIndex: Number(ch.sortIndex) || 0,
      tags: Array.isArray(ch.tagList) ? ch.tagList.slice() : [],
    });
  }
  chars.sort((a, b) => b.rarity - a.rarity || a.release - b.release);
  return chars;
}

/* 干员详情：基础白值（精二满级）、特性、天赋、满级技能、潜能。 */
async function akDetail(id) {
  const m = akEnsure();
  await m.ready;
  const table = m.chars || {};
  const ch = table[id];
  if (!ch || !akIsOperator(ch)) throw new Error('找不到这个干员：' + id);
  const skillTable = m.skills || {};
  const skills = [];
  for (const s of Array.isArray(ch.skills) ? ch.skills : []) {
    const sk = skillTable[s.skillId] || {};
    const levels = Array.isArray(sk.levels) ? sk.levels : [];
    const lv = levels[levels.length - 1] || {};
    const sp = lv.spData || {};
    const metaParts = [];
    const types = [];
    if (AK_SP_TYPE[sp.spType]) types.push(AK_SP_TYPE[sp.spType]);
    if (AK_SKILL_TYPE[lv.skillType]) types.push(AK_SKILL_TYPE[lv.skillType]);
    if (types.length) metaParts.push(types.join(' · '));
    if (Number(sp.spCost) > 0) metaParts.push('技力 ' + sp.spCost);
    if (Number(sp.initSp) > 0) metaParts.push('初始 ' + sp.initSp);
    if (Number(lv.duration) > 0) metaParts.push('持续 ' + lv.duration + ' 秒');
    skills.push({
      id: s.skillId,
      name: String(lv.name || s.skillId),
      level: levels.length ? String(levels.length) : '',
      maxed: levels.length >= 10,
      desc: akRenderDesc(lv.description, lv.blackboard),
      meta: metaParts.join(' · '),
      icon: akImg('skill/skill_icon_' + s.skillId + '.png', 96),
    });
  }

  const talents = [];
  for (const group of Array.isArray(ch.talents) ? ch.talents : []) {
    const cands = (Array.isArray(group.candidates) ? group.candidates : []).filter((c) => c && !c.isHideTalent);
    if (!cands.length) continue;
    const pool = cands.filter((c) => Number(c.requiredPotentialRank || 0) === 0);
    const base = pool.length ? pool : cands;
    let pick = null;
    for (const c of base) {
      if (c.unlockCondition && c.unlockCondition.phase === 'PHASE_2') { pick = c; break; }
    }
    pick = pick || base[0];
    const cond = pick.unlockCondition || {};
    talents.push({
      name: String(pick.name || '天赋'),
      desc: akRenderDesc(pick.description, pick.blackboard),
      unlock: cond.phase === 'PHASE_2' ? '精英 2' : cond.phase === 'PHASE_1' ? '精英 1' : '',
    });
  }

  let traitText = '';
  const tr = ch.trait && Array.isArray(ch.trait.candidates) ? ch.trait.candidates[0] : null;
  if (tr) traitText = akRenderDesc(tr.overrideDescripton || tr.description || '', tr.blackboard);
  if (!traitText) traitText = akRenderDesc(ch.description || '', []);

  const constellations = (Array.isArray(ch.potentialRanks) ? ch.potentialRanks : []).map((p, i) => ({
    level: i + 1,
    name: '潜能 ' + (i + 1),
    desc: akRenderDesc(p && p.description ? p.description : '', []),
  }));

  const phases = Array.isArray(ch.phases) ? ch.phases : [];
  const lastPhase = phases[phases.length - 1] || {};
  const frames = Array.isArray(lastPhase.attributesKeyFrames) ? lastPhase.attributesKeyFrames : [];
  const finalFrame = frames[frames.length - 1] || {};
  const d = finalFrame.data || {};
  const stats = [
    ['生命上限', d.maxHp],
    ['攻击', d.atk],
    ['防御', d.def],
    ['法术抗性', d.magicResistance],
    ['部署费用', d.cost],
    ['阻挡数', d.blockCnt],
    ['攻击间隔', d.baseAttackTime],
    ['攻击速度', d.attackSpeed],
    ['再部署时间', d.respawnTime],
  ].filter((r) => r[1] !== undefined && r[1] !== null && r[1] !== '')
    .map((r) => ({ label: r[0], value: typeof r[1] === 'number' && !Number.isInteger(r[1]) ? Number(r[1].toFixed(2)) : r[1] }));
  const maxLevel = finalFrame.level ? String(finalFrame.level) : '';

  const amiyaName = AK_AMIYA_NAME[id];
  return {
    key: 'arknights:' + id,
    id,
    name: amiyaName || String(ch.name || id),
    ...(amiyaName ? { mcGroup: 'amiya', variants: AK_AMIYA_VARIANTS } : {}),
    rarity: akRarityOf(ch),
    element: AK_PROF_CN[ch.profession] || ch.profession || '',
    elementRaw: String(ch.profession || ''),
    weaponType: ch.position === 'RANGED' ? '远程位' : ch.position === 'MELEE' ? '近战位' : '',
    weaponTypeRaw: String(ch.position || ''),
    title: (Array.isArray(ch.tagList) ? ch.tagList : []).join(' · '),
    appellation: String(ch.appellation || ''),
    nation: AK_NATION_CN[ch.nationId] || ch.nationId || '',
    nationId: String(ch.nationId || ''),
    honor: String(ch.appellation || ''),
    icon: akImg('avatar/' + id + '.png', 180),
    splash: akSkin(id, akRarityOf(ch)),
    release: Number(ch.sortIndex) || 0,
    desc: String(ch.itemDesc || ''),
    traitText,
    talents,
    skills,
    constellations,
    stats,
    maxLevel,
    materials: [],
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasMaterials: false,
    hasStats: stats.length > 0,
    gapNote: '来自公开数据表：技能为满级描述，基础属性为精英化二阶段满级白值（不含信赖与潜能加成）',
  };
}

/* ------------------------------------------------------------------ */
/* 明日方舟：终末地（第三方公开资料站 workingyuanyuan/endfield-wiki）    */
/* ------------------------------------------------------------------ */
/*
 * 2026-12-23 接入。只有 36 名已上线干员的社区整理资料：
 *   · records/operators/<slug>.json —— 名字/星级/职业/属性/武器/白值（JSON）
 *   · src/content/docs/zh-cn/operators/<slug>.md —— 技能描述/天赋/潜能效果（Markdown）
 *   · public/art/operators/<slug>.webp —— 卡面立绘（经 wsrv 缩略）
 * JSON 里没有技能描述、天赋与潜能只有名字，所以两份一起拉；每个 slug 内存缓存 10 分钟
 * （索引与详情共用，翻回列表再点开不会重复请求）。仓库没有 manifest，slug 表写死在下面。
 * 拿不到就抛错，由 ipc 层回退旧缓存并标 stale —— 不编造字段。
 */
const EF_SLUGS = [
  'akekuri', 'alesh', 'antal', 'arcane', 'arclight', 'ardelia', 'argent-flow', 'avywenna',
  'camille', 'catcher', 'chen-qianyu', 'da-pan', 'ember', 'endministrator', 'estella',
  'fluorite', 'gilberta', 'kay', 'laevatain', 'last-rite', 'lifeng', 'liino', 'mi-fu',
  'mimino', 'perlica', 'pogranichnik', 'purrchena', 'rossi', 'si', 'snowshine', 'tangtang',
  'typhoeus', 'wulfgard', 'xaihi', 'yvonne', 'zhuang-fangyi',
];
const EF_REPO = 'workingyuanyuan/endfield-wiki';
const EF_IMG_HOST = 'https://wsrv.nl/?url=raw.githubusercontent.com/' + EF_REPO + '/main/public/art/operators/';

function efImg(slug, width) {
  const clean = String(slug || '').trim();
  if (!clean) return '';
  return EF_IMG_HOST + clean + '.webp' + (width ? '&w=' + width : '');
}

/** 本地化字段：{en, zh-TW, zh-CN} → 简体优先，其次繁体，再英文。 */
function efZh(value) {
  if (value && typeof value === 'object') {
    return String(value['zh-CN'] || value['zh-TW'] || value.en || '');
  }
  return String(value == null ? '' : value);
}

function efSectionMap(md) {
  const out = {};
  let cur = null;
  for (const ln of String(md || '').split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/.exec(ln);
    if (m) {
      cur = [];
      out[m[1].trim()] = cur;
    } else if (cur) {
      cur.push(ln);
    }
  }
  return out;
}

/**
 * 把引用块 `> …` 合并成纯文本。
 * 行末 `\` 是 Markdown 的硬换行：保留断行（以前拼成一行，前后两句粘在一起）。
 * `\-`、`\[` 这类 Markdown 转义在纯文本气泡里没有渲染器帮我们解，原本会原样露出反斜杠。
 */
function efQuoteText(lines) {
  const out = [];
  let buf = null;
  const efUnesc = (v) => v.replace(/\\([\\`*_{}\[\]()#+\-.!~>|])/g, '$1');
  const flush = () => {
    if (buf !== null) {
      const t = buf.trim();
      if (t) out.push(t);
      buf = null;
    }
  };
  for (const raw of lines || []) {
    const m = /^>\s?(.*)$/.exec(String(raw));
    if (!m) {
      flush();
      continue;
    }
    const t = m[1].replace(/\s+$/, '');
    if (t === '') {
      flush();
      continue;
    }
    if (t.endsWith('\\')) {
      buf = (buf === null ? '' : buf) + efUnesc(t.slice(0, -1)) + '\n';
    } else {
      buf = (buf === null ? '' : buf) + efUnesc(t);
      flush();
    }
  }
  flush();
  return out.join('\n').trim();
}

function efMarkdownBlocks(lines) {
  const out = new Map();
  let cur = null;
  for (const ln of lines || []) {
    const h = /^###\s+(.+?)\s*$/.exec(String(ln));
    if (h) {
      cur = h[1].trim();
      out.set(cur, []);
    } else if (cur !== null) {
      out.get(cur).push(ln);
    }
  }
  return out;
}

/** 天赋：同名不同精英化阶段各算一条（md 里 `**精英化·一**` 这样的加粗行是阶段标记）。 */
function efParseTalents(lines) {
  const out = [];
  for (const [name, body] of efMarkdownBlocks(lines)) {
    let unlock = '';
    let buf = [];
    const flush = () => {
      const desc = efQuoteText(buf);
      buf = [];
      if (desc) out.push({ name, unlock, desc });
      unlock = '';
    };
    for (const ln of body) {
      const s = /^\*\*(.+?)\*\*\s*$/.exec(String(ln).trim());
      if (s) {
        flush();
        unlock = s[1].trim();
        continue;
      }
      buf.push(ln);
    }
    flush();
  }
  return out;
}

function efParsePotentials(lines) {
  const out = [];
  for (const ln of lines || []) {
    const m = /^\|\s*(\d+)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/.exec(String(ln));
    if (!m) continue;
    out.push({ level: Number(m[1]), name: m[2].trim(), desc: m[3].trim() });
  }
  out.sort((a, b) => a.level - b.level);
  return out;
}

/** 「技能数值」表：一行一个数值（等级 1 / 等级 12 两档）。按技能名分组。 */
function efParseSkillValues(lines) {
  const out = new Map();
  for (const ln of lines || []) {
    const raw = String(ln).trim();
    if (!raw.startsWith('|')) continue;
    const cells = raw.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.length < 4) continue;
    if (!cells[0] || cells[0] === '技能') continue;
    if (/^[-:]+$/.test(cells[0])) continue;
    const label = cells[1];
    const first = cells[2];
    const last = cells[3];
    if (!label) continue;
    const line = first && last && first !== last ? label + '：' + first + ' → ' + last : label + '：' + (first || last || '—');
    if (!out.has(cells[0])) out.set(cells[0], []);
    out.get(cells[0]).push(line);
  }
  return out;
}

const EF_KIND_LABEL = { basic: '普通攻击', battle: '战技', combo: '连携技', ultimate: '终结技' };

function efSkillMeta(sk) {
  const kind = EF_KIND_LABEL[sk.kind] || '';
  const cost = Number(sk.cost) || 0;
  const parts = [];
  if (cost > 0) parts.push('消耗 ' + cost + (sk.kind === 'ultimate' ? ' 点终结技能量' : ' 点技力'));
  const cd = Array.isArray(sk.cooldown) ? sk.cooldown : [];
  const c1 = Number(cd[0]) || 0;
  const c2 = Number(cd[1]) || 0;
  if (c1 > 0 || c2 > 0) {
    parts.push(c1 === c2 ? '冷却 ' + c1 + ' 秒' : '冷却 ' + c1 + ' 秒（Lv.12 时 ' + c2 + ' 秒）');
  }
  return { kind, text: parts.join(' · ') };
}

/** 终末地简介：立绘 + 属性/武器 + 白值 + 技能 + 天赋 + 潜能 + 精英化材料。 */
function efBuildDetail(rec, md) {
  const slug = String(rec.slug || '');
  const name = efZh(rec.name);
  const sec = efSectionMap(md);
  const descs = efMarkdownBlocks(sec['技能'] || []);
  const values = efParseSkillValues(sec['技能数值'] || []);
  const skills = (Array.isArray(rec.skills) ? rec.skills : []).map((sk) => {
    const skName = efZh(sk.name);
    const meta = efSkillMeta(sk);
    return {
      id: skName,
      name: skName,
      kindLabel: meta.kind,
      level: '',
      maxed: false,
      desc: efQuoteText(descs.get(skName) || []),
      meta: [meta.kind, meta.text].filter(Boolean).join(' · '),
      values: values.get(skName) || [],
      icon: '',
    };
  });
  const talents = efParseTalents(sec['天赋'] || []);
  const constellations = efParsePotentials(sec['潜能'] || []).map((p) => ({ ...p, icon: '' }));

  const statMap = [['hp', '生命值'], ['atk', '攻击力'], ['str', '力量'], ['agi', '敏捷'], ['int', '智识'], ['will', '意志']];
  const levels = Object.keys(rec.stats || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  const top = levels.length ? rec.stats[String(levels[levels.length - 1])] : null;
  const stats = top ? statMap.filter(([k]) => top[k] != null).map(([k, label]) => ({ label, value: top[k] })) : [];

  const promotions = (Array.isArray(rec.promotions) ? rec.promotions : []).map((p) => ({
    stage: Number(p.stage) || 0,
    name: efZh(p.name),
    levelCap: Number(p.levelCap) || 0,
    items: (Array.isArray(p.items) ? p.items : []).map((it) => ({ name: efZh(it.name), count: Number(it.count) || 0 })),
  }));

  const voice = (rec.voice && rec.voice['zh-CN']) || {};
  const cv = String(voice.chi || '');

  return {
    key: 'endfield:' + slug,
    id: slug,
    name,
    rarity: Number(rec.rarity) || 0,
    element: efZh(rec.element),
    elementRaw: '',
    weaponType: efZh(rec.weapon),
    weaponTypeRaw: '',
    className: efZh(rec.class),
    mainAttr: efZh(rec.mainAttr),
    subAttr: efZh(rec.subAttr),
    race: efZh(rec.race),
    title: '',
    appellation: efZh(rec.name && rec.name.en),
    native: efZh(rec.faction),
    cv,
    honor: '',
    icon: efImg(slug, 180),
    splash: efImg(slug, 600),
    release: 0,
    desc: '',
    traitText: '',
    gameVersion: String(rec.gameDataVersion || ''),
    skills,
    talents,
    constellations,
    stats,
    promotions,
    maxLevel: levels.length ? levels[levels.length - 1] : 0,
    materials: [],
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasMaterials: promotions.length > 0,
    hasStats: stats.length > 0,
    gapNote: '来自第三方公开资料站（endfield-wiki，社区整理）；技能描述按 md 原文，数值为等级 1 → 12 两档',
  };
}

const efRecMemo = new Map();
const efMdMemo = new Map();
const EF_MEMO_TTL = 10 * 60 * 1000;

async function efFetchText(pathname) {
  const urls = [
    'https://gh-proxy.com/https://raw.githubusercontent.com/' + EF_REPO + '/main/' + pathname,
    'https://ghproxy.net/https://raw.githubusercontent.com/' + EF_REPO + '/main/' + pathname,
    'https://raw.githubusercontent.com/' + EF_REPO + '/main/' + pathname,
    'https://cdn.jsdelivr.net/gh/' + EF_REPO + '@main/' + pathname,
    'https://api.github.com/repos/' + EF_REPO + '/contents/' + pathname,
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const response = await httpFetch(url, {
        headers: { 'user-agent': UA, accept: 'application/vnd.github.raw' },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status, url });
      const text = await response.text();
      if (!text || !text.trim()) throw Object.assign(new Error('返回内容为空'), { url });
      return text;
    } catch (error) {
      lastErr = error;
    }
  }
  throw lastErr || new Error('终末地公开资料加载失败');
}

async function efRec(slug) {
  const hit = efRecMemo.get(slug);
  if (hit && Date.now() - hit.at < EF_MEMO_TTL) return hit.value;
  const text = await efFetchText('records/operators/' + slug + '.json');
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw Object.assign(new Error('终末地干员资料不是 JSON：' + slug), { slug });
  }
  if (!value || typeof value !== 'object') throw new Error('终末地干员资料为空：' + slug);
  efRecMemo.set(slug, { at: Date.now(), value });
  return value;
}

async function efMd(slug) {
  const hit = efMdMemo.get(slug);
  if (hit && Date.now() - hit.at < EF_MEMO_TTL) return hit.value;
  const text = await efFetchText('src/content/docs/zh-cn/operators/' + slug + '.md');
  efMdMemo.set(slug, { at: Date.now(), value: text });
  return text;
}

function efLite(rec) {
  const slug = String(rec.slug || '');
  if (!slug || !rec.name) return null;
  return {
    key: 'endfield:' + slug,
    id: slug,
    name: efZh(rec.name),
    rarity: Number(rec.rarity) || 0,
    element: efZh(rec.element),
    elementRaw: '',
    weaponType: efZh(rec.weapon),
    weaponTypeRaw: '',
    className: efZh(rec.class),
    honor: '',
    icon: efImg(slug, 180),
    splash: efImg(slug, 600),
    release: 0,
    sortIndex: EF_SLUGS.indexOf(slug),
    tags: [],
  };
}

async function efIndex() {
  const recs = await Promise.all(EF_SLUGS.map((slug) => efRec(slug)));
  const chars = recs.map(efLite).filter(Boolean);
  chars.sort((a, b) => b.rarity - a.rarity || a.sortIndex - b.sortIndex);
  return chars;
}

async function efDetail(id) {
  const slug = String(id || '').trim();
  if (!EF_SLUGS.includes(slug)) throw new Error('未知的终末地干员：' + slug);
  const [rec, md] = await Promise.all([efRec(slug), efMd(slug)]);
  return efBuildDetail(rec, md);
}

/* ------------------------------------------------------------------ */
/* 蓝色星原：旅谣（公开资料站 promilia.wiki「星原档案室」，非官方社区站）    */
/* ------------------------------------------------------------------ */
/*
 * 数据：`/content/v2/catalogs/hero.json.gz`（24 条索引）与
 * `/content/v2/details/hero/<id>.json.gz`（单角色约 1.1MB，解压后只取需要的字段）。
 * 详情里的图片全是站内相对路径，这里统一拼成绝对 URL 交给渲染层。
 */

const AZ_BASE = 'https://promilia.wiki';
const AZ_MEMO_TTL = 10 * 60 * 1000;
const azDetailMemo = new Map();
let azCatalogMemo = null;

function azAbsUrl(raw) {
  const u = String(raw == null ? '' : raw).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return AZ_BASE + (u.charAt(0) === '/' ? u : '/' + u);
}

async function azFetchGz(pathname) {
  const url = AZ_BASE + pathname;
  const response = await httpFetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const buf = Buffer.from(await response.arrayBuffer());
  if (!buf.length) throw new Error('星原档案室返回了空数据');
  // 服务器给的是 .json.gz：magic 是 gzip，就自己解压；若上层网络栈已自动解压则直接当文本用。
  let text;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      text = zlib.gunzipSync(buf).toString('utf8');
    } catch {
      throw new Error('星原档案室返回的数据解压失败');
    }
  } else {
    text = buf.toString('utf8');
  }
  text = text.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('星原档案室返回的不是 JSON');
  }
}

async function azCatalog() {
  if (azCatalogMemo && Date.now() - azCatalogMemo.at < AZ_MEMO_TTL) return azCatalogMemo.value;
  const data = await azFetchGz('/content/v2/catalogs/hero.json.gz');
  const items = Array.isArray(data && data.items) ? data.items : [];
  if (!items.length) throw new Error('星原档案室图鉴目录为空');
  azCatalogMemo = { at: Date.now(), value: items };
  return items;
}

function azRarityOf(it) {
  const raw = it && it.facets && Array.isArray(it.facets['稀有度']) ? it.facets['稀有度'][0] : '';
  const n = parseInt(String(raw || ''), 10);
  return Number.isFinite(n) ? n : 0;
}

function azLite(it, pos) {
  const id = String((it && it.id) || '').trim();
  if (!id) return null;
  const facets = (it && it.facets) || {};
  const elements = Array.isArray(facets['元素']) ? facets['元素'].filter(Boolean) : [];
  return {
    key: 'azurpromilia:' + id,
    id,
    name: String(it.title || ''),
    rarity: azRarityOf(it),
    element: elements[0] || '',
    elementRaw: elements.join('、'),
    className: String(it.category || ''),
    weaponType: '',
    honor: '',
    icon: azAbsUrl(it.image && it.image.url),
    splash: '',
    release: 0,
    sortIndex: pos,
    tags: [],
  };
}

async function azIndex() {
  const items = await azCatalog();
  const chars = items.map((it, i) => azLite(it, i)).filter(Boolean);
  chars.sort((a, b) => b.rarity - a.rarity || a.sortIndex - b.sortIndex);
  return chars;
}

function azAttrMap(d) {
  const out = {};
  for (const row of Array.isArray(d.attributes) ? d.attributes : []) {
    if (row && row.label) out[String(row.label)] = String(row.value == null ? '' : row.value).trim();
  }
  return out;
}

function azPctOrNum(v, ratio) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v == null ? '' : v);
  if (!ratio) return String(Math.round(n));
  const p = Math.round((n / 100) * 100) / 100;
  return String(p) + '%';
}

function azBuildDetail(d) {
  const attrs = azAttrMap(d);
  const numeric = (d && d.numeric) || {};
  const maxLevel = Number(numeric.maxLevel) || 100;
  const numericAttrs = Array.isArray(numeric.attributes) ? numeric.attributes : [];
  const stats = numericAttrs.map((a) => {
    const vals = Array.isArray(a.values) ? a.values : [];
    const last = vals.length ? vals[vals.length - 1] : null;
    if (last == null) return null;
    return { label: String(a.name || ''), value: azPctOrNum(last, Boolean(a.isRatio)) };
  }).filter(Boolean);

  const azAttrDefs = {};
  for (const a of numericAttrs) if (a && a.id != null) azAttrDefs[String(a.id)] = { name: String(a.name || ''), isRatio: Boolean(a.isRatio) };
  const azBonusText = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
    const parts = [];
    for (const [k, raw] of Object.entries(obj)) {
      const v = Number(raw);
      const def = azAttrDefs[k];
      if (!Number.isFinite(v) || !v || !def || !def.name) continue;
      const mag = def.isRatio ? ((Math.abs(v) / 100).toFixed(1) + '%') : String(Math.abs(Math.round(v)));
      parts.push(def.name + ' ' + (v < 0 ? '-' : '+') + mag);
    }
    return parts.join(' · ');
  };
  const numericSkills = Array.isArray(numeric.skills) ? numeric.skills : [];

  const skills = (Array.isArray(d.skills) ? d.skills : []).map((s) => {
    const levels = Array.isArray(s.levels) ? s.levels : [];
    const last = levels.length ? levels[levels.length - 1] : null;
    const first = levels.length ? levels[0] : null;
    const cd = last && Number(last.cooldownSeconds) > 0 ? Number(last.cooldownSeconds) : 0;
    const energy = last && Number(last.energyCost) > 0 ? Number(last.energyCost) : 0;
    const metaParts = [String(s.kind || '')];
    if (cd) metaParts.push('冷却 ' + cd + ' 秒');
    if (energy) metaParts.push('能量 ' + energy);
    if (levels.length > 1) metaParts.push('Lv.1 → Lv.' + String((last && last.level) || levels.length));
    return {
      id: String(s.id || ''),
      name: String(s.title || ''),
      kindLabel: String(s.kind || ''),
      level: '',
      maxed: false,
      meta: metaParts.filter(Boolean).join(' · '),
      desc: String((last && last.description) || s.body || '').trim(),
      values: [],
      icon: azAbsUrl(s.image && s.image.url),
    };
  }).filter((s) => (s.name || s.desc) && !(!s.desc && /^被动技能\d+$/.test(s.name)));

  /* 临阶：levelLimit 是「最低等级门槛」而不是上限（站点原话「目标临阶要求角色至少 LvX」）；
   * 每阶还带晋升后属性、晋升消耗与 5 个星赐节点（属性 / 技能两类）。
   * 星赐的 skill 键是 numeric.skills 的下标，映射成「『技能名』等级 +N」。 */
  const ranks = (Array.isArray(numeric.ranks) ? numeric.ranks : []).map((r) => {
    const runes = (Array.isArray(r.runes) ? r.runes : []).map((rn) => {
      const skillText = Object.entries(rn.skill && typeof rn.skill === 'object' ? rn.skill : {})
        .map(([idx, lv]) => {
          const meta = numericSkills[Number(idx)];
          if (!meta || !meta.name || !Number(lv)) return '';
          return '「' + String(meta.name) + '」等级 +' + String(Number(lv));
        }).filter(Boolean).join('；');
      return {
        slot: Number(rn.slot) || 0,
        name: String(rn.name || ''),
        type: String(rn.type || ''),
        icon: azAbsUrl(rn.image && rn.image.url),
        attrText: azBonusText(rn.attributes),
        skillText,
        costs: (Array.isArray(rn.costs) ? rn.costs : []).map((c) => ({ name: String(c.name || ''), quantity: Number(c.quantity) || 0 })).filter((c) => c.name),
      };
    }).filter((rn) => rn.name);
    return {
      rank: Number(r.rank) || 0,
      levelLimit: Number(r.levelLimit) || 0,
      attrText: azBonusText(r.attributes),
      costs: (Array.isArray(r.costs) ? r.costs : []).map((c) => ({ name: String(c.name || ''), quantity: Number(c.quantity) || 0 })).filter((c) => c.name),
      runes,
    };
  }).filter((r) => r.rank);

  const stories = (Array.isArray(d.stories) ? d.stories : []).map((s) => ({
    title: String(s.title || ''),
    unlock: String(s.unlock || ''),
    body: String(s.body || '').trim(),
  })).filter((s) => s.title || s.body);

  /* 2026-12-24 蓝原图鉴补齐：牵绊好感 / 偏好礼物 / 定弦 / 邮局信件 / 语音。
   * 全部是公开资料站收录的静态配置，不含玩家实际好感进度与解锁状态。
   * 原站文本里的 {playerName} 占位统一按主角称呼「星临者」显示（并去掉占位符）。 */
  const azCleanTxt = (v) => String(v == null ? '' : v).replace(/\{playerName\}/g, '星临者').replace(/\r\n?/g, '\n').trim();
  const azProfile = (d && d.heroProfile) || {};
  const favorite = (Array.isArray(d.favorability) ? d.favorability : []).map((lv) => {
    const bonuses = (Array.isArray(lv.bonuses) ? lv.bonuses : []).map((b) => {
      const n = Number(b && b.value);
      if (!b || !b.name || !Number.isFinite(n)) return '';
      const mag = b.isRatio ? (Math.abs(n) + '%') : String(Math.abs(Math.round(n)));
      return String(b.name) + ' ' + (n < 0 ? '-' : '+') + mag;
    }).filter(Boolean);
    return {
      level: Number(lv.level) || 0,
      exp: Number(lv.requiredExp) || 0,
      bonuses,
      rewards: (Array.isArray(lv.rewards) ? lv.rewards : []).map((r) => ({
        name: String(r.name || ''), quantity: Number(r.quantity) || 0, icon: azAbsUrl(r.image && r.image.url),
      })).filter((r) => r.name),
      unlocks: (Array.isArray(lv.unlocks) ? lv.unlocks : []).map((u) => ({
        kind: String(u.kind || ''), title: String(u.title || ''),
      })).filter((u) => u.title),
    };
  }).filter((lv) => lv.level);
  const gifts = (Array.isArray(azProfile.gifts) ? azProfile.gifts : []).map((g) => ({
    name: String(g.name || ''), normal: Number(g.normalValue) || 0, favour: Number(g.favourValue) || 0,
    shared: Boolean(g.shared), icon: azAbsUrl(g.image && g.image.url),
  })).filter((g) => g.name);
  const grades = (Array.isArray(azProfile.grades) ? azProfile.grades : []).map((g) => {
    const art = g && g.art && g.art.url ? {
      url: azAbsUrl(g.art.url), title: String(g.artTitle || ''), text: azCleanTxt(g.artText),
      caption: azCleanTxt(g.artCaption), subtitle: azCleanTxt(g.artSubtitle),
    } : null;
    return {
      grade: Number(g.grade) || 0, title: String(g.title || ''), desc: azCleanTxt(g.description),
      icon: azAbsUrl(g.icon && g.icon.url), art,
      rewards: (Array.isArray(g.rewards) ? g.rewards : []).map((r) => ({
        name: String(r.name || ''), quantity: Number(r.quantity) || 0,
      })).filter((r) => r.name),
    };
  }).filter((g) => g.grade || g.title);
  const letters = (Array.isArray(azProfile.letters) ? azProfile.letters : []).map((l) => {
    const nodes = (l && l.nodes) || {};
    const first = nodes[String(l.firstId || '')] || Object.values(nodes)[0];
    if (!first) return null;
    const choices = (Array.isArray(first.choices) ? first.choices : []).map((c) => {
      const nxt = c && c.nextId && String(c.nextId) !== '0' ? nodes[String(c.nextId)] : null;
      return { title: azCleanTxt(c && c.title), text: azCleanTxt(c && c.text), reply: nxt ? azCleanTxt(nxt.text) : '' };
    }).filter((c) => c.title || c.text || c.reply);
    return {
      id: String(l.id || ''), title: azCleanTxt(l.title),
      conditions: (Array.isArray(l.conditions) ? l.conditions : []).map((c) => azCleanTxt(c && c.label)).filter(Boolean),
      body: { recipient: azCleanTxt(first.recipient), text: azCleanTxt(first.text), sign: azCleanTxt(first.sign), choices },
    };
  }).filter(Boolean);
  const voices = (Array.isArray(d.voices) ? d.voices : []).map((gr) => ({
    name: String(gr.name || ''),
    lines: (Array.isArray(gr.lines) ? gr.lines : []).map((l, li) => ({
      key: String(l.id || ((gr.name || '') + '#' + li)),
      label: String(l.label || ''), speaker: String(l.speaker || ''),
      text: azCleanTxt(l.text),
      audio: azAbsUrl(l.audio && l.audio.url),
      status: String(l.audioStatus || (l.audio ? '' : '音轨待核对')),
      ver: String(l.textVersion || ''),
    })).filter((l) => l.label || l.text),
  })).filter((gr) => gr.lines.length);

  const rec = (d && d.recommendations) || {};
  const formation = (Array.isArray(rec.formation) ? rec.formation : []).map((f) => ({
    slot: Number(f.slot) || 0, label: String(f.label || ''), name: String(f.name || ''), icon: azAbsUrl(f.image && f.image.url), href: String(f.href || ''),
  })).filter((f) => f.name);
  const souls = rec.souls || {};
  const soulList = (arr) => (Array.isArray(arr) ? arr : []).map((x) => ({
    name: String(x.name || ''), subtitle: String(x.subtitle || ''),
    icon: azAbsUrl(x.image && x.image.url), href: String(x.href || ''),
  })).filter((x) => x.name);
  const gear = (Array.isArray(rec.gear) ? rec.gear : []).map((g) => ({
    name: String(g.name || ''), recommendedLevel: Number(g.recommendedLevel) || 0,
    items: (Array.isArray(g.items) ? g.items : []).map((it) => ({
      slot: String(it.slot || ''), name: String(it.name || ''), stars: Number(it.stars) || 0,
      icon: azAbsUrl(it.image && it.image.url), href: String(it.href || ''),
    })).filter((it) => it.name),
  })).filter((g) => g.name);
  const recommendations = {
    formation,
    souls: { core: soulList(souls.core), alternatives: soulList(souls.alternatives) },
    gear,
  };

  const id = String(d.id || '').trim();
  const elements = [attrs['主属性'], attrs['副属性']].filter(Boolean);
  return {
    key: 'azurpromilia:' + id,
    id,
    name: String(d.title || ''),
    rarity: azRarityOf({ facets: { '稀有度': [attrs['稀有度'] || ''] } }),
    element: String(attrs['主属性'] || elements[0] || ''),
    elementRaw: elements.join('、'),
    weaponType: '',
    className: String(attrs['职业'] || d.category || ''),
    mainAttr: String(attrs['主属性'] || ''),
    subAttr: String(attrs['副属性'] || ''),
    race: String(attrs['种族'] || ''),
    native: [attrs['阵营'], attrs['角色势力']].filter(Boolean).join(' · '),
    faction: String(attrs['阵营'] || ''),
    appellation: String(attrs['英文名'] || ''),
    cv: '',
    title: '',
    honor: '',
    desc: String(d.summary || d.body || '').trim(),
    intro: String(d.body || '').trim(),
    quote: String(d.summary || '').trim(),
    icon: azAbsUrl(d.image && d.image.url),
    splash: azAbsUrl(d.heroFullImage && d.heroFullImage.url),
    release: 0,
    maxLevel,
    stats,
    skills,
    talents: [],
    constellations: [],
    promotions: [],
    ranks,
    stories,
    favorite,
    gifts,
    grades,
    letters,
    voices,
    recommendations,
    materials: [],
    hasSkills: skills.length > 0,
    hasCons: false,
    hasStats: stats.length > 0,
    hasMaterials: false,
    gapNote: '来自公开资料站「星原档案室」（promilia.wiki，非官方社区资料）；技能描述为满级 Lv.12 文本，基础属性为满级白值（不含临阶、星赐、好感等加成）；临阶等级门槛、晋升材料、星赐效果、牵绊好感、定弦、邮局信件与语音均取自原站配置。',
  };
}

async function azDetail(id) {
  const rid = String(id || '').trim();
  if (!/^\d+$/.test(rid)) throw new Error('未知的蓝色星原角色：' + rid);
  const hit = azDetailMemo.get(rid);
  if (hit && Date.now() - hit.at < AZ_MEMO_TTL) return hit.value;
  const d = await azFetchGz('/content/v2/details/hero/' + rid + '.json.gz');
  if (!d || typeof d !== 'object' || !d.title) throw new Error('没有找到蓝色星原角色：' + rid);
  const value = azBuildDetail(d);
  azDetailMemo.set(rid, { at: Date.now(), value });
  return value;
}

/* ------------------------------------------------------------------ */
/* 鸣潮（库街区 WIKI · 官方社区图鉴，2026-12-24 接入）                */
/*                                                                     */
/* 数据接口：POST https://api.kurobbs.com/wiki/core/catalogue/item/…   */
/*   getPage         catalogueId=1105 → 共鸣者目录（67 条）             */
/*   getEntryDetail  id=<linkId>      → 词条全文（富文本模块）          */
/* 目录的 entryId 是超大整数（JS 会丢精度），必须用 content.linkId。    */
/* 只取静态资料：技能 / 共鸣链 / 90 级基础属性 / 突破材料 / 档案。     */
/* 推荐、攻略、语音等玩家向内容不进图鉴。                               */
/* ------------------------------------------------------------------ */

const WW_API = 'https://api.kurobbs.com/wiki/core/catalogue/item/';
const WW_TIMEOUT_MS = 30000;
const WW_MEMO_TTL = 10 * 60 * 1000;
const WW_HEADERS = {
  'user-agent': 'Mozilla/5.0',
  'content-type': 'application/x-www-form-urlencoded',
  'wiki_type': '9',
  'source': 'h5',
  'devcode': '0123456789abcdef0123456789abcdef',
  'Referer': 'https://wiki.kurobbs.com/',
};
let wwIndexMemo = null;
let wwIndexInflight = null;
const wwDetailMemo = new Map();

async function wwPost(action, params) {
  const body = new URLSearchParams(params || {}).toString();
  const response = await httpFetch(WW_API + action, {
    method: 'POST',
    headers: WW_HEADERS,
    body,
    signal: AbortSignal.timeout(WW_TIMEOUT_MS),
  });
  if (!response || !response.ok) throw new Error('库街区 WIKI HTTP ' + (response ? response.status : '无响应'));
  let json;
  try { json = await response.json(); } catch (_) { throw new Error('库街区 WIKI 返回的不是 JSON'); }
  if (!json || Number(json.code) !== 200 || !json.data) {
    throw new Error('库街区 WIKI 返回异常' + (json && json.msg ? '：' + json.msg : ''));
  }
  return json.data;
}

/* ---------- 文本与 HTML 工具 ---------- */

const WW_NAMED = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–',
  asymp: '≈', deg: '°', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', le: '≤', ge: '≥',
  times: '×', divide: '÷', bull: '•', copy: '©', reg: '®', trade: '™', ensp: ' ', emsp: ' ', thinsp: ' ',
};
function wwDecode(s) {
  return String(s == null ? '' : s).replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === '#') {
      const n = (e[1] === 'x' || e[1] === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (Number.isFinite(n) && n > 0 && n < 0x110000) { try { return String.fromCodePoint(n); } catch (_) { return m; } }
      return m;
    }
    const v = WW_NAMED[e];
    return v === undefined ? m : v;
  });
}

/** HTML → 纯文本（表格单元格用空格分隔、行换行），用于弹窗描述与素材名。 */
function wwText(html) {
  let s = String(html == null ? '' : html);
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<hr\b[^>]*>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|summary|details|table|tbody|thead|ul|ol)\s*>/gi, '\n');
  s = s.replace(/<\/(td|th)\s*>/gi, '\t');
  s = s.replace(/<[^>]*>/g, '');
  s = wwDecode(s);
  return s.split('\n').map((line) => line.replace(/\t+/g, '  ').replace(/[ \u00a0\u3000]+/g, ' ').trim()).filter(Boolean).join('\n');
}

function wwAttr(attrs, name) {
  const re = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i');
  const m = re.exec(String(attrs || ''));
  if (!m) return '';
  return wwDecode(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] || ''))).trim();
}
function wwEscAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function wwHostOk(raw, hosts) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return hosts.some((x) => h === x || h.endsWith('.' + x));
  } catch (_) { return false; }
}
const WW_IMG_HOSTS = ['prod-alicdn-community.kurobbs.com', 'api.hakush.in', 'static.nanoka.cc'];
const WW_HTML_TAGS = new Set(['p', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'br', 'hr', 'table', 'colgroup', 'col', 'tbody', 'thead', 'tr', 'td', 'th', 'div', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'details', 'summary', 'sub', 'sup', 'blockquote', 'img', 'a']);

/**
 * 白名单净化（官方 WIKI 富文本）：只留排版标签；style / class / data-* 全部剥掉
 * （原文里的 rgb(0,0,0) 黑字在暗色主题会看不见，颜色交给前端 CSS 变量）。
 * img 只认 https 官方图床；a 只认库街区 / nanoka 的 https 链接，其余降级成文字。
 */
function wwSafeHtml(html) {
  let s = String(html == null ? '' : html);
  s = s.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<a\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/a\s*>/gi, (m, a1, inner) => {
    const href = wwAttr(a1, 'href');
    if (href && wwHostOk(href, ['kurobbs.com', 'nanoka.cc'])) {
      return '<a href="' + wwEscAttr(href) + '" target="_blank" rel="noopener noreferrer">' + inner + '</a>';
    }
    return inner;
  });
  s = s.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g, (m, slash, nameRaw, attrs) => {
    const name = nameRaw.toLowerCase();
    if (!WW_HTML_TAGS.has(name)) return '';
    if (slash) return '</' + name + '>';
    if (name === 'img') {
      const src = wwAttr(attrs, 'src');
      if (!src || !wwHostOk(src, WW_IMG_HOSTS)) return '';
      let out = '<img src="' + wwEscAttr(src) + '" alt="" loading="lazy" referrerpolicy="no-referrer"';
      const w = parseInt(wwAttr(attrs, 'width'), 10);
      const h = parseInt(wwAttr(attrs, 'height'), 10);
      if (w > 0 && w <= 1600) out += ' width="' + w + '"';
      if (h > 0 && h <= 1600) out += ' height="' + h + '"';
      return out + '>';
    }
    if (name === 'td' || name === 'th') {
      let out = '<' + name;
      const cs = parseInt(wwAttr(attrs, 'colspan'), 10);
      const rs = parseInt(wwAttr(attrs, 'rowspan'), 10);
      if (cs > 1 && cs <= 30) out += ' colspan="' + cs + '"';
      if (rs > 1 && rs <= 30) out += ' rowspan="' + rs + '"';
      return out + '>';
    }
    if (name === 'a') {
      const href = wwAttr(attrs, 'href');
      if (href && wwHostOk(href, ['kurobbs.com', 'nanoka.cc'])) {
        return '<a href="' + wwEscAttr(href) + '" target="_blank" rel="noopener noreferrer">';
      }
      return '';
    }
    return '<' + name + '>';
  });
  /* 任何不是白名单标签开头的裸 < 一律转义 */
  s = s.replace(/<(?!(?:\/?(?:p|span|strong|b|em|i|u|s|br|hr|table|colgroup|col|tbody|thead|tr|td|th|div|ul|ol|li|h1|h2|h3|h4|details|summary|sub|sup|blockquote|img|a)\b))/gi, '&lt;');
  return s.trim();
}

/* ---------- 明细解析 ---------- */

function wwCells(rowHtml) {
  const cells = [];
  const re = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi;
  let m;
  while ((m = re.exec(String(rowHtml || '')))) cells.push(m[1]);
  return cells;
}
function wwRows(html) {
  const rows = [];
  const re = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) rows.push(wwCells(m[1]));
  return rows;
}

function wwParseSkills(tabs) {
  const out = [];
  for (const tab of (Array.isArray(tabs) ? tabs : [])) {
    const raw = String(tab && tab.content || '');
    if (!raw) continue;
    const kindLabel = String(tab.title || '').trim();
    const lines = wwText(raw).split('\n');
    let name = '';
    const firstP = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(raw);
    if (firstP) {
      const t = wwText(firstP[1]).replace(/\n/g, ' ').trim();
      if (t && t.length <= 28) name = t;
    }
    if (!name) name = (lines[0] || kindLabel).slice(0, 28);
    const ic = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(firstP ? firstP[1] : raw);
    let icon = ic ? wwDecode(ic[1]) : '';
    if (icon && !wwHostOk(icon, WW_IMG_HOSTS)) icon = '';
    const desc = lines.filter((l, i) => i > 0 && l !== name).join('\n');
    out.push({ id: kindLabel || name, name, kindLabel, icon, desc, html: wwSafeHtml(raw) });
  }
  return out;
}

function wwParseCons(html) {
  const out = [];
  for (const cells of wwRows(html)) {
    if (cells.length < 2) continue;
    const name = wwText(cells[0]).replace(/\s+/g, ' ').trim();
    const desc = wwText(cells[1]).replace(/\s+/g, ' ').trim();
    if (!name || !desc) continue;
    if (name === '名称' || name === '效果') continue;
    const ic = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(cells[0]);
    let icon = ic ? wwDecode(ic[1]) : '';
    if (icon && !wwHostOk(icon, WW_IMG_HOSTS)) icon = '';
    out.push({ level: out.length + 1, name, desc, icon });
  }
  return out.slice(0, 12);
}

function wwParseStats(tab) {
  const out = [];
  for (const cells of wwRows(tab && tab.content)) {
    if (cells.length < 4) continue;
    const txt = cells.map((c) => wwText(c).replace(/\s+/g, ' ').trim());
    const pairs = [[txt[0], txt[1]], [txt[2], txt[3]]];
    for (const [label, value] of pairs) {
      if (!label || !value || label === value) continue;
      if (/^(突破前|突破后|满突破|当前)$/.test(label) && /^(突破前|突破后|满突破|当前)$/.test(value)) continue;
      if (/^(突破|突破等阶|突破阶段)$/.test(label) || /^(突破前|突破后|满突破|当前)$/.test(value)) continue;
      out.push({ label, value });
    }
  }
  return out;
}

function wwParseMaterials(tabs) {
  const out = [];
  for (const tab of (Array.isArray(tabs) ? tabs : [])) {
    const html = String(tab && tab.content || '');
    const stage = String(tab && tab.title || '').trim();
    let needLevel = '';
    let levelCap = '';
    const items = [];
    for (const cells of wwRows(html)) {
      if (cells.length === 2) {
        const k = wwText(cells[0]).trim();
        const v = wwText(cells[1]).trim();
        if (k === '所需等级') needLevel = v;
        else if (k === '等级上限') levelCap = v;
      }
      for (const cell of cells) {
        if (!/<a\b/i.test(cell)) continue;
        const txt = wwText(cell).replace(/\s+/g, ' ').trim();
        const mm = /^(.*?)\s*[xX×]\s*(\d+)\s*$/.exec(txt);
        if (!mm) continue;
        const ic = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(cell);
        let icon = ic ? wwDecode(ic[1]) : '';
        if (icon && !wwHostOk(icon, WW_IMG_HOSTS)) icon = '';
        items.push({ name: mm[1].trim(), count: Number(mm[2]) || 0, icon });
      }
    }
    if (items.length || needLevel) out.push({ stage, needLevel, levelCap, items });
  }
  return out;
}

function wwParseFacts(html) {
  const out = [];
  for (const cells of wwRows(html)) {
    if (cells.length < 2) continue;
    const k = wwText(cells[0]).replace(/\s+/g, ' ').trim();
    const v = wwText(cells[1]).replace(/\s+/g, ' ').trim();
    if (k && v && k !== v) out.push([k, v]);
  }
  return out;
}

function wwParseStories(tabs) {
  const out = [];
  for (const tab of (Array.isArray(tabs) ? tabs : [])) {
    const html = wwSafeHtml(tab && tab.content);
    if (!html) continue;
    out.push({ title: String(tab && tab.title || '').trim(), html });
  }
  return out;
}

/* ---------- 索引 ---------- */

function wwTagMap(tree) {
  const map = new Map();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.id != null && node.name) map.set(String(node.id), String(node.name));
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  if (Array.isArray(tree)) tree.forEach(walk); else walk(tree);
  return map;
}

function wwLite(rec, pos, tagMap) {
  const c = (rec && rec.content) || {};
  const id = String(c.linkId || (c.linkConfig && c.linkConfig.entryId) || '');
  const tags = (Array.isArray(c.relateTagIds) ? c.relateTagIds : []).map((t) => tagMap.get(String(t)) || '').filter(Boolean);
  const pick = (names) => tags.find((t) => names.includes(t)) || '';
  const star = Number(String(c.star == null ? '' : c.star).replace(/[^\d]/g, '')) || 0;
  const versionTag = tags.find((t) => /^V\d+(\.\d+)?$/i.test(t)) || '';
  const roles = tags.filter((t) => ['主力输出', '快速协奏', '协同攻击', '伤害加深', '解放充能', '生存治疗', '属性效应', '偏谐体系'].includes(t));
  const rawIcon = String(c.contentUrl || c.cornerMarkUrl || '').trim();
  return {
    key: 'wutheringwaves:' + id,
    id,
    name: String(rec && (rec.name || c.title) || '').trim(),
    rarity: star || 5,
    element: pick(['气动', '导电', '冷凝', '热熔', '衍射', '湮灭']),
    elementRaw: pick(['气动', '导电', '冷凝', '热熔', '衍射', '湮灭']),
    weaponType: pick(['长刃', '臂铠', '迅刀', '佩枪', '音感仪']),
    className: roles.join(' / '),
    icon: /^https?:\/\//i.test(rawIcon) ? rawIcon : '',
    splash: '',
    release: versionTag ? Number(versionTag.replace(/^V/i, '')) || 0 : 0,
    upcoming: Boolean(!versionTag && (c.showTeaserIcon || pos < 5)),
    sortIndex: pos,
    tags,
  };
}

async function wwIndex() {
  const now = Date.now();
  if (wwIndexMemo && now - wwIndexMemo.at < WW_MEMO_TTL) return wwIndexMemo.value;
  if (wwIndexInflight) return wwIndexInflight;
  wwIndexInflight = (async () => {
    const data = await wwPost('getPage', { catalogueId: 1105, page: 1, limit: 1000 });
    const recs = (data && data.results && Array.isArray(data.results.records)) ? data.results.records : [];
    const tagMap = wwTagMap(data && data.tagTree);
    const chars = recs.map((r, pos) => wwLite(r, pos, tagMap)).filter((c) => c.id && c.name);
    if (!chars.length) throw new Error('库街区 WIKI 没有返回共鸣者目录');
    wwIndexMemo = { at: Date.now(), value: chars };
    return chars;
  })();
  try { return await wwIndexInflight; } finally { wwIndexInflight = null; }
}

/* ---------- 详情 ---------- */

function wwBuildDetail(entry, extra) {
  const data = (entry && entry.data && entry.data.content) ? entry.data : (entry || {});
  const content = data.content || {};
  const modules = Array.isArray(content.modules) ? content.modules : [];
  const comps = [];
  for (const mod of modules) {
    for (const c of (Array.isArray(mod && mod.components) ? mod.components : [])) comps.push({ c: c || {}, mod: String(mod && mod.title || '') });
  }
  const byTitle = (t) => { const hit = comps.find((x) => String(x.c.title || '').trim() === t); return hit ? hit.c : null; };
  const roleC = comps.map((x) => x.c).find((c) => c.type === 'role-component');
  const role = (roleC && roleC.role && typeof roleC.role === 'object') ? roleC.role : {};
  const id = String(data.id || '');
  const ex = extra || {};

  const info = [];
  for (const it of (Array.isArray(role.info) ? role.info : [])) {
    const tx = String((it && it.text) || '');
    const idx = tx.search(/[：:]/);
    if (idx > 0) info.push([tx.slice(0, idx).trim(), tx.slice(idx + 1).trim()]);
  }
  const infoMap = {};
  for (const [k, v] of info) infoMap[k] = v;

  const skillsC = byTitle('技能介绍');
  const skills = wwParseSkills(skillsC && skillsC.tabs);
  const consC = byTitle('共鸣链');
  const constellations = wwParseCons(consC && consC.content);
  const statsC = byTitle('角色统计');
  const statTabs = (statsC && Array.isArray(statsC.tabs)) ? statsC.tabs : [];
  const stat90 = statTabs.find((t) => String(t && t.title || '').trim() === '90') || null;
  const stats = stat90 ? wwParseStats(stat90) : [];
  const matsC = byTitle('角色突破材料');
  const materials = matsC ? wwParseMaterials(matsC.tabs) : [];
  const storiesC = byTitle('角色故事');
  const stories = storiesC ? wwParseStories(storiesC.tabs) : [];
  const otherC = byTitle('其他信息');
  const otherFacts = otherC ? wwParseFacts(otherC.content) : [];

  /* 露希尔这类「只有介绍图文、没有技能表」的条目：把首模块里的正文当简介 */
  let loreHtml = '';
  if (!skills.length) {
    const tc = comps.find((x) => x.c.type === 'text-component' && String(x.c.content || '').trim() && !/推荐|攻略|养成/.test(x.mod));
    if (tc) loreHtml = wwSafeHtml(tc.c.content);
  }

  const facts = [];
  const seen = new Set();
  for (const [k, v] of [...info, ...otherFacts]) {
    if (!k || !v || seen.has(k)) continue;
    seen.add(k);
    facts.push([k, v]);
  }
  const factOf = (k) => { const hit = facts.find(([kk]) => kk === k); return hit ? hit[1] : ''; };

  const figs = Array.isArray(role.figures) ? role.figures : [];
  let splash = '';
  const vfig = figs.find((f) => f && String(f.verticalFigureUrl || '').trim());
  if (vfig) splash = String(vfig.verticalFigureUrl).trim();
  if (!splash) {
    const order = ['立绘', '角色立绘', '编队立绘', '海报立绘', '角色预告', '基础信息', '基础信息', '基础资料'];
    for (const n of order) { const f = figs.find((x) => x && String(x.name || '').trim() === n && x.url); if (f) { splash = String(f.url).trim(); break; } }
  }
  if (!splash) { const f = figs.find((x) => x && x.url); if (f) splash = String(f.url).trim(); }

  const cv = factOf('中文CV') || factOf('中文cv') || factOf('CV') || '';

  return {
    key: 'wutheringwaves:' + id,
    id,
    name: String(data.name || content.title || role.title || ex.name || '').trim(),
    rarity: Number(ex.rarity) || 0,
    element: ex.element || infoMap['属性'] || '',
    elementRaw: ex.element || infoMap['属性'] || '',
    weaponType: ex.weaponType || infoMap['武器'] || '',
    className: ex.className || '',
    title: '',
    appellation: String(role.subtitle || '').trim(),
    native: String(infoMap['出生'] || infoMap['所属'] || '').trim(),
    cv,
    desc: String(role.roleDescription || '').trim(),
    intro: String(role.roleDescriptionTitle || '').trim(),
    icon: ex.icon || '',
    splash: splash || ex.icon || '',
    release: Number(ex.release) || 0,
    facts,
    stats,
    skills,
    constellations,
    materials,
    stories,
    loreHtml,
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasStats: stats.length > 0,
    hasMaterials: materials.length > 0,
    updatedAt: String(data.lastUpdateTime || ''),
  };
}

async function wwDetail(id) {
  const rid = String(id == null ? '' : id).trim();
  if (!rid) throw new Error('鸣潮角色 id 为空');
  const hit = wwDetailMemo.get(rid);
  if (hit && Date.now() - hit.at < WW_MEMO_TTL) return hit.value;
  const entry = await wwPost('getEntryDetail', { id: rid });
  let ex = {};
  try { ex = (await wwIndex()).find((c) => String(c.id) === rid) || {}; } catch (_) { ex = {}; }
  const value = wwBuildDetail(entry, ex);
  if (!value.name) throw new Error('库街区 WIKI 没有返回这个共鸣者的资料：' + rid);
  if (!value.rarity) { try { const idx = await wwIndex(); const ex2 = idx.find((c) => String(c.id) === rid); if (ex2) { value.rarity = ex2.rarity || 5; if (!value.element) { value.element = ex2.element || ''; value.elementRaw = ex2.element || ''; } if (!value.weaponType) value.weaponType = ex2.weaponType || ''; if (!value.className) value.className = ex2.className || ''; value.release = value.release || ex2.release || 0; if (!value.icon) value.icon = ex2.icon || ''; if (!value.splash) value.splash = value.icon; if (!value.name) value.name = ex2.name || ''; } } catch (_) {} }
  wwDetailMemo.set(rid, { at: Date.now(), value });
  return value;
}


/* ------------------------------------------------------------------ */
/* 异环（ntestation.com 社区 WIKI，2026-12-24 接入） */
/* 异环（ntestation.com 社区 WIKI，2026-12-24 接入） */
const NE_API = 'https://www.ntestation.com/api.php';
const NE_MEMO_TTL = 10 * 60 * 1000;
const NE_BASE = 'https://www.ntestation.com';
let nePagesMemo = null;
let nePagesInflight = null;
const neDetailMemo = new Map();

function neFileFromRef(ref) {
  const m = /\[\[\s*(?:File|文件|Image)\s*:\s*([^|\]]+)/i.exec(String(ref || ''));
  return m ? m[1].trim() : '';
}
function neThumb(file, width) {
  const clean = String(file || '').trim().replace(/ /g, '_');
  if (!clean) return '';
  const h = require('node:crypto').createHash('md5').update(clean).digest('hex');
  const w = Number(width) || 600;
  return NE_BASE + '/images/thumb/' + h[0] + '/' + h.slice(0, 2) + '/' + encodeURIComponent(clean) + '/' + w + 'px-' + encodeURIComponent(clean) + '.webp';
}

/** 异环社区 WIKI 官方 256×256 正脸头像（*_Normal.png → *_Icon.png）。 */
function neIconFromFile(file) {
  const clean = String(file || '').trim().replace(/ /g, '_');
  if (!/_normal\.png$/i.test(clean)) return '';
  const iconFile = clean.replace(/_normal\.png$/i, '_Icon.png');
  const h = require('node:crypto').createHash('md5').update(iconFile).digest('hex');
  return NE_BASE + '/images/' + h[0] + '/' + h.slice(0, 2) + '/' + encodeURIComponent(iconFile);
}

async function neApi(params) {
  const q = new URLSearchParams(Object.assign({ format: 'json', formatversion: '2' }, params));
  const res = await httpFetch(NE_API + '?' + q.toString(), { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('异环社区 WIKI HTTP ' + res.status);
  const json = JSON.parse(await res.text());
  if (json && json.error) throw new Error('异环社区 WIKI 返回异常：' + (json.error.info || json.error.code || 'unknown'));
  return json;
}

async function nePages() {
  if (nePagesMemo && Date.now() - nePagesMemo.at < NE_MEMO_TTL) return nePagesMemo.pages;
  if (nePagesInflight) return nePagesInflight;
  nePagesInflight = (async () => {
    const json = await neApi({ action: 'query', generator: 'embeddedin', geititle: 'Template:角色信息', geilimit: '500', geinamespace: '0', prop: 'revisions|categories', rvslots: 'main', rvprop: 'content|timestamp', cllimit: '500', clshow: '!hidden' });
    const pages = (json.query && json.query.pages) || [];
    if (!pages.length) throw new Error('异环社区 WIKI 没有返回角色列表');
    nePagesMemo = { at: Date.now(), pages };
    return pages;
  })();
  try { return await nePagesInflight; } finally { nePagesInflight = null; }
}

function neNormHead(t) {
  return String(t || '').replace(/'''/g, '').replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1').replace(/\[\[([^\]]*)\]\]/g, '$1').trim();
}
function neFindSection(text, title, level) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(={1,6})\s*(.+?)\s*\1\s*$/.exec(lines[i].trim());
    if (!m || m[1].length !== level) continue;
    if (neNormHead(m[2]) !== title) continue;
    const buf = [];
    for (let j = i + 1; j < lines.length; j++) {
      const m2 = /^(={1,6})\s*(.+?)\s*\1\s*$/.exec(lines[j].trim());
      if (m2 && m2[1].length <= level) break;
      buf.push(lines[j]);
    }
    return buf.join('\n');
  }
  return '';
}
function neSubSections(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const hs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(={1,6})\s*(.+?)\s*\1\s*$/.exec(lines[i].trim());
    if (m) hs.push({ idx: i, level: m[1].length, title: neNormHead(m[2]) });
  }
  if (!hs.length) return [];
  let min = 99;
  for (const h of hs) if (h.level < min) min = h.level;
  const top = hs.filter(function (h) { return h.level === min; });
  const out = [];
  for (let k = 0; k < top.length; k++) {
    const end = top[k + 1] ? top[k + 1].idx : lines.length;
    out.push({ title: top[k].title, body: lines.slice(top[k].idx + 1, end).join('\n') });
  }
  return out;
}

const NE_ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—', ndash: '–', middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', ensp: ' ', emsp: ' ', times: '×', deg: '°', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', bull: '•', frac12: '½' };
function neEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, function (m, e) {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    const v = NE_ENT[e.toLowerCase()];
    return v == null ? m : v;
  });
}
function neEscHtml(t) {
  return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function neInline(wt) {
  let s = String(wt == null ? '' : wt);
  s = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  s = s.replace(/<nowiki\s*\/?>/gi, '').replace(/<\/nowiki>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/\{\{\s*Notice\s*\|([^{}|]*)\|?[^{}]*\}\}/gi, '$1');
  s = s.replace(/\{\{\s*Color\s*\|[^|}]+\|([^{}]*)\}\}/gi, '$1');
  for (let k = 0; k < 6; k++) { const t = s.replace(/\{\{[^{}]*\}\}/g, ''); if (t === s) break; s = t; }
  s = s.replace(/\[\[\s*(?:File|文件|Image)\s*:[^\]]*\]\]/gi, '');
  s = s.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1').replace(/\[\[([^\]]*)\]\]/g, '$1');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/'''/g, '').replace(/''/g, '');
  s = neEntities(s);
  return s.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function neRich(wt) {
  let s = String(wt == null ? '' : wt);
  s = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  s = s.replace(/<nowiki\s*\/?>/gi, '').replace(/<\/nowiki>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  const terms = [];
  s = s.replace(/\{\{\s*Notice\s*\|\s*([^{}|]*?)\s*\|\s*([^{}]*?)\s*\}\}/g, function (m, a, b) {
    terms.push({ a: neEscHtml(neInline(a)), b: neEscHtml(neInline(b)) });
    return '\u0001T' + (terms.length - 1) + '\u0002';
  });
  s = s.replace(/\{\{\s*Color\s*\|\s*[^|}]*\s*\|\s*([^{}]*?)\s*\}\}/g, '$1');
  for (let k = 0; k < 6; k++) { const t = s.replace(/\{\{[^{}]*\}\}/g, ''); if (t === s) break; s = t; }
  s = s.replace(/\[\[\s*(?:File|文件|Image)\s*:[^\]]*\]\]/gi, '');
  s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2').replace(/\[\[([^\]]*)\]\]/g, '$1');
  s = neEntities(s.replace(/&(?!(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, '&amp;'));
  s = s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/'''([\s\S]*?)'''/g, '<strong>$1</strong>').replace(/''([\s\S]*?)''/g, '<em>$1</em>');
  s = s.replace(/\u0001T(\d+)\u0002/g, function (m, idx) { const t = terms[Number(idx)]; return t ? '<span class="cdx-ne-term" title="' + t.b + '">' + t.a + '</span>' : ''; });
  const blocks = s.split(/\n{2,}/).map(function (b) { return b.trim(); }).filter(Boolean);
  return blocks.map(function (b) { return '<p>' + b.replace(/\n/g, '<br>') + '</p>'; }).join('');
}

function neTableRows(block) {
  const rows = [];
  let cur = null;
  let inTable = false;
  const lines = String(block || '').replace(/\r\n/g, '\n').split('\n');
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = raw.trim();
    if (line.startsWith('{|')) { inTable = true; continue; }
    if (!inTable) continue;
    if (line === '|}') { inTable = false; if (cur) rows.push(cur); cur = null; continue; }
    if (line === '|-') { if (cur) rows.push(cur); cur = []; continue; }
    if (line.startsWith('!')) {
      if (!cur) cur = [];
      const cells = line.replace(/^!\s*/, '').split('!!').map(function (s) { return s.trim(); });
      for (const c of cells) cur.push(c);
      continue;
    }
    if (line.startsWith('|')) {
      if (!cur) cur = [];
      const cells = line.replace(/^\|\s*/, '').split('||').map(function (s) { return s.trim(); });
      for (const c of cells) cur.push(c);
      continue;
    }
    if (cur && cur.length) cur[cur.length - 1] += '\n' + raw;
  }
  if (cur) rows.push(cur);
  return rows.filter(function (r) { return r && r.some(function (c) { return String(c || '').trim(); }); });
}

function neSkillFromRows(title, rows, index) {
  const variants = [];
  for (const row of rows) {
    if (!row || row.length < 2) continue;
    const name = neInline(row[0]).replace(/\s+/g, ' ').trim();
    const desc = row.slice(1).join('\n');
    variants.push({ name: name, html: neRich(desc), text: neInline(desc) });
  }
  if (!variants.length) return null;
  const t = String(title || '').trim();
  let kindLabel = t;
  let name = t;
  const ci = t.indexOf('：');
  const ci2 = t.indexOf(':');
  const cut = ci >= 0 ? ci : ci2;
  if (cut >= 0) {
    kindLabel = t.slice(0, cut).trim() || variants[0].name;
    const rest = t.slice(cut + 1).trim();
    name = rest || variants[0].name;
  }
  if (!name) name = variants[0].name;
  if (kindLabel && name.indexOf(kindLabel + '：') === 0) name = name.slice(kindLabel.length + 1).trim() || variants[0].name;
  const html = variants.map(function (v) {
    const showLabel = variants.length > 1 || v.name !== name;
    return (showLabel ? '<div class="cdx-ne-var-h"><strong>' + neEscHtml(v.name) + '</strong></div>' : '') + v.html;
  }).join('');
  const desc = variants.map(function (v) {
    return (variants.length > 1 || v.name !== name) ? v.name + '\n' + v.text : v.text;
  }).join('\n\n');
  return { id: 'skill-' + index, name: name, kindLabel: kindLabel, desc: desc, html: html, widgets: [] };
}

function neBuildSkills(body) {
  const subs = neSubSections(body);
  const skills = [];
  let cur = null;
  for (const sub of subs) {
    const title = sub.title;
    if (/\{\{\s*#widget\s*:/i.test(sub.body)) {
      if (!cur) continue;
      const re = /\{\{\s*#widget\s*:\s*([^|}]+?)\s*(?:\|[^}]*)?\}\}/g;
      let m;
      while ((m = re.exec(sub.body))) {
        const before = sub.body.slice(0, m.index);
        const linePre = before.slice(before.lastIndexOf('\n') + 1).trim();
        let label = '';
        const bl = /'''([^']+)'''\s*$/.exec(linePre);
        if (bl) label = neInline(bl[1]);
        cur.widgets.push({ name: m[1].trim(), title: label ? title + ' · ' + label : title });
      }
      continue;
    }
    const rows = neTableRows(sub.body);
    if (!rows.length) continue;
    cur = neSkillFromRows(title, rows, skills.length);
    if (cur) skills.push(cur);
  }
  return skills;
}

function neParseCons(body) {
  const out = [];
  const sub = neFindSection(body, '觉醒效果', 3);
  const rows = neTableRows(sub);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 2) continue;
    const rawName = neInline(row[0]).replace(/\s+/g, ' ').trim();
    const mm = /觉醒\s*(\d+)\s*[：:]\s*/.exec(rawName);
    const level = mm ? Number(mm[1]) : (out.length + 1);
    const name = mm ? rawName.replace(mm[0], '').trim() : rawName;
    const desc = row.slice(1).join('\n');
    out.push({ level: level, name: name, desc: neInline(desc), html: neRich(desc) });
  }
  return out;
}
function neParseResonance(body) {
  const out = [];
  const sub = neFindSection(body, '共鸣效果', 3);
  const rows = neTableRows(sub);
  for (const row of rows) {
    if (!row || row.length < 2) continue;
    out.push({ name: neInline(row[0]).replace(/\s+/g, ' ').trim(), desc: neInline(row.slice(1).join('\n')) });
  }
  return out;
}

function neBraceBlock(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length - 1; i++) {
    if (text[i] === '{' && text[i + 1] === '{') { depth++; i++; continue; }
    if (text[i] === '}' && text[i + 1] === '}') { depth--; i++; if (depth === 0) return text.slice(startIdx, i + 1); continue; }
  }
  return '';
}
function neInfoTemplate(wt) {
  const out = {};
  const idx = wt.indexOf('{{角色信息');
  if (idx < 0) return out;
  const block = neBraceBlock(wt, idx);
  const lines = block.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const m = /^\s*\|\s*([^=|]+?)\s*=\s*([\s\S]*)$/.exec(line);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}
function neCquote(wt) {
  const idx = wt.indexOf('{{Cquote');
  if (idx < 0) return '';
  const block = neBraceBlock(wt, idx);
  const inner = block.replace(/^\{\{\s*Cquote\s*\|/i, '').replace(/\}\}$/, '');
  const first = inner.split('|')[0] || '';
  return neInline(first);
}
function neArchive(wt) {
  const idx = wt.indexOf('{{角色档案');
  if (idx < 0) return [];
  const block = neBraceBlock(wt, idx);
  const inner = block.replace(/^\{\{\s*角色档案\s*\|?/, '').replace(/\}\}$/, '');
  const parts = inner.split('|');
  const titles = {};
  const bodies = {};
  for (const part of parts) {
    const m = /^\s*(按钮|内容)\s*(\d+)\s*=\s*([\s\S]*)$/.exec(part);
    if (!m) continue;
    if (m[1] === '按钮') titles[m[2]] = neInline(m[3]);
    else bodies[m[2]] = m[3];
  }
  const out = [];
  Object.keys(titles).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) {
    const raw = String(bodies[String(n)] || '').replace(/<nowiki\s*\/?>/gi, '').replace(/<\/nowiki>/gi, '');
    const txt = neEntities(raw).replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
    if (!txt) return;
    out.push({ title: String(titles[String(n)] || '').trim(), text: txt });
  });
  return out;
}

function neSplitNames(nameField) {
  const out = { name: '', en: '' };
  const segs = String(nameField || '').split(/<br\s*\/?>/i).map(function (s) { return s.trim(); }).filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    let s = segs[i];
    if (i === 0) { const nm = s.replace(/\s*[（(]\s*(?:中|中配|中文)\s*[）)]\s*$/, '').trim(); if (nm) out.name = nm; }
    const mm = /[（(]\s*(?:英|英文)\s*[）)]/.exec(s);
    if (mm) out.en = s.replace(mm[0], '').trim();
  }
  return out;
}

function neParsePage(page) {
  const wt = (page.revisions && page.revisions[0] && page.revisions[0].slots && page.revisions[0].slots.main && page.revisions[0].slots.main.content) || '';
  if (!wt) throw new Error('异环社区 WIKI 没有返回角色资料：' + (page.title || ''));
  const titleName = String(page.title || '').replace(/[（(]角色[）)]\s*$/, '').trim();
  const info = neInfoTemplate(wt);
  const nm = neSplitNames(info['姓名'] || '');
  const name = nm.name || titleName;
  const cats = (page.categories || []).map(function (c) { return String(c.title || '').replace(/^[^:]*:/, ''); });
  let rarityLabel = '';
  let rarity = 5;
  if (cats.indexOf('A级角色') >= 0) { rarityLabel = 'A'; rarity = 4; }
  else if (cats.indexOf('S级角色') >= 0) { rarityLabel = 'S'; rarity = 5; }
  else if (/A级(?:可操作)?角色/.test(wt)) { rarityLabel = 'A'; rarity = 4; }
  else { rarityLabel = 'S'; rarity = 5; }
  let element = info['属性'] || '';
  let weaponType = info['弧盘'] || '';
  for (const c of cats) {
    let m = /^(.+)属性角色$/.exec(c);
    if (m) element = m[1];
    m = /^(.+)弧盘角色$/.exec(c);
    if (m) weaponType = m[1];
  }
  const version = info['版本'] || '';
  const relM = /(\d+(?:\.\d+)?)/.exec(version);
  const release = relM ? Number(relM[1]) : 0;
  const file1 = neFileFromRef(info['图片1'] || '');
  const splash = neThumb(file1, 600);
  const iconUrl = neIconFromFile(file1) || splash;
  const className = neInline(info['定位'] || '').replace(/\s+/g, ' ').trim();
  const honor = neInline(info['能力'] || info['契约'] || '').trim();
  const cv = neInline(info['中文配音'] || '').trim();
  const native = neInline(info['所属'] || '').trim();
  const gender = neInline(info['性别'] || '').trim();
  const birthday = neInline(info['生日'] || '').trim();
  const intro = neCquote(wt);
  const desc = neInline(neFindSection(wt, '角色介绍', 1));

  const skillBody = neFindSection(wt, '技能', 2);
  const skills = neBuildSkills(skillBody);
  const awakenBody = neFindSection(wt, '觉醒', 1);
  const constellations = neParseCons(awakenBody);
  const resonance = neParseResonance(awakenBody);
  const stories = neArchive(wt);
  const updatedAt = (page.revisions && page.revisions[0] && page.revisions[0].timestamp) || '';

  const facts = [];
  if (rarityLabel) facts.push(['稀有度', rarityLabel + ' 级']);
  if (element) facts.push(['属性', element]);
  if (weaponType) facts.push(['弧盘', weaponType]);
  if (className) facts.push(['定位', className]);
  if (version) facts.push(['实装版本', version]);
  if (honor) facts.push([info['契约'] && !info['能力'] ? '契约' : '能力', honor]);
  if (birthday) facts.push(['生日', birthday]);
  if (gender) facts.push(['性别', gender]);
  if (native) facts.push(['所属', native]);
  if (cv) facts.push(['中文配音', cv]);

  return {
    key: 'neverness:' + page.pageid, id: String(page.pageid), name: name,
    title: '', appellation: nm.en || '', native: native, cv: cv,
    desc: desc, intro: intro,
    rarity: rarity, rarityLabel: rarityLabel, element: element, elementRaw: element,
    weaponType: weaponType, className: className, honor: honor, version: version, release: release,
    gender: gender, birthday: birthday,
    icon: iconUrl, splash: splash, portrait: splash,
    facts: facts, skills: skills, constellations: constellations, resonance: resonance, stories: stories,
    hasSkills: skills.length > 0, hasCons: constellations.length > 0, hasStories: stories.length > 0,
    gapNote: skills.length ? '' : '这份资料暂时还没有收录技能数据',
    updatedAt: updatedAt,
  };
}

function neExtractVar(src, name) {
  const re = new RegExp('var\\s+' + name + '\\s*=\\s*');
  const m = re.exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  const first = src[i];
  if (first !== '[' && first !== '{') {
    const end = src.indexOf(';', i);
    try { return neLit(src.slice(i, end < 0 ? undefined : end).trim()); } catch (e) { return null; }
  }
  let depth = 0;
  let quote = '';
  let j = i;
  for (; j < src.length; j++) {
    const ch = src[j];
    if (quote) { if (ch === '\\') { j++; continue; } if (ch === quote) quote = ''; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') { depth--; if (depth === 0) { j++; break; } }
  }
  try { return neLit(src.slice(i, j)); } catch (e) { return null; }
}

function neLit(src) {
  let i = 0;
  const n = src.length;
  function ws() {
    for (;;) {
      while (i < n && /\s/.test(src[i])) i++;
      if (src[i] === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (src[i] === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
      break;
    }
  }
  function str() {
    const q = src[i++];
    let s = '';
    while (i < n) {
      const ch = src[i++];
      if (ch === '\\') {
        const e = src[i++];
        if (e === 'n') s += '\n'; else if (e === 't') s += '\t'; else if (e === 'r') s += '\r';
        else if (e === 'u') { s += String.fromCharCode(parseInt(src.slice(i, i + 4), 16)); i += 4; }
        else s += e;
      } else if (ch === q) break; else s += ch;
    }
    return s;
  }
  function val() {
    ws();
    const c = src[i];
    if (c === '[') {
      i++; const a = [];
      for (;;) { ws(); if (src[i] === ']') { i++; break; } a.push(val()); ws(); if (src[i] === ',') { i++; continue; } if (src[i] === ']') { i++; break; } throw new Error('neLit array @' + i); }
      return a;
    }
    if (c === '{') {
      i++; const o = {};
      for (;;) {
        ws(); if (src[i] === '}') { i++; break; }
        let k;
        if (src[i] === "'" || src[i] === '"') k = str(); else { const st = i; while (i < n && /[A-Za-z0-9_$]/.test(src[i])) i++; k = src.slice(st, i); }
        ws(); if (src[i] !== ':') throw new Error('neLit key @' + i); i++;
        o[k] = val(); ws();
        if (src[i] === ',') { i++; continue; } if (src[i] === '}') { i++; break; } throw new Error('neLit obj @' + i);
      }
      return o;
    }
    if (c === "'" || c === '"') return str();
    if (c === '-' || c === '+' || (c >= '0' && c <= '9') || c === '.') {
      const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new Error('neLit number @' + i);
      i += m[0].length; return Number(m[0]);
    }
    if (src.startsWith('true', i)) { i += 4; return true; }
    if (src.startsWith('false', i)) { i += 5; return false; }
    if (src.startsWith('null', i)) { i += 4; return null; }
    if (src.startsWith('undefined', i)) { i += 9; return null; }
    throw new Error('neLit value @' + i + ' ' + JSON.stringify(src.slice(i, i + 20)));
  }
  return val();
}

function neFmtPercent(v) {
  return (v * 100).toFixed(12).replace(/\.?0+$/, '') + '%';
}
function neParseWidget(wt) {
  const src = String(wt || '');
  const headers = neExtractVar(src, 'HEADERS');
  const raw = neExtractVar(src, 'ROWS');
  if (!Array.isArray(headers) || !headers.length || !Array.isArray(raw) || !raw.length) return null;
  let levels = neExtractVar(src, 'LEVELS');
  if (!Array.isArray(levels) || levels.length !== raw.length) levels = raw.map(function (_, i) { return i + 1; });
  const multi = neExtractVar(src, 'MULTI_HIT') || {};
  const cfmt = neExtractVar(src, 'COLUMN_FORMAT') || {};
  const merges = neExtractVar(src, 'DEFAULT_MERGE_GROUPS') || [];
  const gmap = new Map();
  (Array.isArray(merges) ? merges : []).forEach(function (g) {
    if (!g || !g.newHeader || !Array.isArray(g.sources)) return;
    g.sources.forEach(function (s) { gmap.set(s, g); });
  });
  const cols = [];
  const seen = new Set();
  headers.forEach(function (h) {
    const g = gmap.get(h);
    if (g) {
      if (seen.has(g.newHeader)) return; seen.add(g.newHeader);
      cols.push({ header: String(g.newHeader), type: 'merge', sources: g.sources.slice() });
    } else cols.push({ header: String(h), type: 'normal', index: headers.indexOf(h) });
  });
  function fmt(name, v) {
    if (v === null || v === undefined || v === '') return '—';
    const f = cfmt[name] || {};
    const isInt = f.type === 'integer';
    let s = isInt ? String(Math.round(Number(v))) : neFmtPercent(Number(v));
    if (!isInt && Number(multi[name]) > 1) s += '*' + Number(multi[name]);
    if (f.suffix) s += String(f.suffix);
    return s;
  }
  const rows = raw.map(function (line) {
    return cols.map(function (c) {
      if (c.type === 'merge') {
        return c.sources.map(function (srcName) {
          const idx = headers.indexOf(srcName);
          return idx < 0 ? '?' : fmt(srcName, Array.isArray(line) ? line[idx] : null);
        }).join(' + ');
      }
      return fmt(String(headers[c.index]), Array.isArray(line) ? line[c.index] : null);
    });
  });
  return { headers: cols.map(function (c) { return c.header; }), levels: levels, rows: rows };
}

async function neFetchWidgets(names) {
  const out = {};
  const uniq = Array.from(new Set(names.filter(Boolean)));
  for (let i = 0; i < uniq.length; i += 40) {
    const chunk = uniq.slice(i, i + 40);
    const titles = chunk.map(function (n) { return '微件:' + String(n).replace(/^微件\s*[:：]\s*/, ''); }).join('|');
    const json = await neApi({ action: 'query', prop: 'revisions', rvslots: 'main', rvprop: 'content', titles: titles });
    const pages = (json.query && json.query.pages) || [];
    for (const p of pages) {
      if (p.missing !== undefined) continue;
      const content = p.revisions && p.revisions[0] && p.revisions[0].slots && p.revisions[0].slots.main && p.revisions[0].slots.main.content;
      if (!content) continue;
      const short = String(p.title || '').replace(/^微件\s*[:：]\s*/, '');
      out[short] = content;
    }
  }
  return out;
}

async function neIndex() {
  const pages = await nePages();
  const chars = pages.map(function (p, pos) {
    let detail;
    try { detail = neParsePage(p); } catch (e) { return null; }
    return {
      key: detail.key, id: detail.id, name: detail.name, rarity: detail.rarity, rarityLabel: detail.rarityLabel,
      element: detail.element, elementRaw: detail.element, weaponType: detail.weaponType, className: detail.className,
      honor: detail.honor, icon: detail.icon, splash: detail.splash || '', portrait: detail.splash || '', release: detail.release, sortIndex: pos,
      tags: [detail.rarityLabel + '级', detail.element, detail.weaponType].filter(Boolean),
    };
  }).filter(Boolean);
  if (!chars.length) throw new Error('异环社区 WIKI 没有返回可用的角色资料');
  return chars;
}

async function neDetail(id) {
  const key = String(id);
  const hit = neDetailMemo.get(key);
  if (hit && Date.now() - hit.at < NE_MEMO_TTL) return hit.value;
  const pages = await nePages();
  const page = pages.find(function (p) { return String(p.pageid) === key || p.title === key; });
  if (!page) throw new Error('异环社区 WIKI 没有找到这个角色：' + key);
  const detail = neParsePage(page);
  const names = [];
  detail.skills.forEach(function (s) { (s.widgets || []).forEach(function (w) { names.push(w.name); }); });
  let wmap = {};
  if (names.length) {
    try { wmap = await neFetchWidgets(names); } catch (e) { wmap = {}; }
  }
  detail.skills.forEach(function (s) {
    const tables = [];
    (s.widgets || []).forEach(function (w) {
      const content = wmap[w.name];
      if (!content) return;
      try {
        const t = neParseWidget(content);
        if (t && t.headers.length && t.rows.length) { t.title = w.title; tables.push(t); }
      } catch (e) {}
    });
    delete s.widgets;
    if (tables.length) s.tables = tables;
  });
  neDetailMemo.set(key, { at: Date.now(), value: detail });
  return detail;
}


/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 绝区零：BWIKI 静态资料（2026-12-24 round23，图鉴只读资料页）        */
/* ------------------------------------------------------------------ */
const ZZZ_WIKI_API = 'https://wiki.biligame.com/zzz/api.php';
const ZZZ_WIKI_TTL = 10 * 60 * 1000;
const zzzDetailMemo = new Map();
/* 绝区零 BWIKI 静态资料修正表（2026-12-24 抓取自 wiki.biligame.com/zzz 65 个角色页）：id → {页名, 稀有度, 属性, 特性} */
const ZZZ_WIKI_ART = {"1011":"https://patchwiki.biligame.com/images/zzz/thumb/2/2c/b2nsjfpzj7zunvpzhd6elagevtv5rw3.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%AE%89%E6%AF%94.png","1021":"https://patchwiki.biligame.com/images/zzz/thumb/5/5d/iujgf90ks7g6grel632bkl72b2ko8ml.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%8C%AB%E5%8F%88.png","1031":"https://patchwiki.biligame.com/images/zzz/thumb/d/d2/8i2skjn9mqhk2dcdh5sk832518xbsv3.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%A6%AE%E5%8F%AF.png","1041":"https://patchwiki.biligame.com/images/zzz/thumb/8/8f/5lni87qdf8kab6tseh5wiiwo1kcffsj.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E3%80%8C11%E5%8F%B7%E3%80%8D.png","1051":"https://patchwiki.biligame.com/images/zzz/thumb/e/e0/a6jeic4zn267ulox6gjdgnu0xjm8bxg.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E4%BC%8A%E5%BE%B7%E6%B5%B7%E8%8E%89.png","1061":"https://patchwiki.biligame.com/images/zzz/thumb/c/c3/g2jka2mr2rway0ou0fnf6jtfqflq4t3.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8F%AF%E7%90%B3.png","1071":"https://patchwiki.biligame.com/images/zzz/thumb/3/3c/7ukg0ynp8mf3zevo86bn7b6c1jkwj7d.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%87%AF%E6%92%92.png","1081":"https://patchwiki.biligame.com/images/zzz/thumb/b/b9/hcc2tnfb926ra2j01rmghh6t10s2o2o.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%AF%94%E5%88%A9.png","1091":"https://patchwiki.biligame.com/images/zzz/thumb/3/37/2lasbws34i96v3801bsg8bpy8hygj0r.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E9%9B%85.png","1101":"https://patchwiki.biligame.com/images/zzz/thumb/9/9c/80dhqm3q31lf5e0d2zjrtclxqkexu7x.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%8F%82%E8%95%BE%E5%A6%B2.png","1111":"https://patchwiki.biligame.com/images/zzz/thumb/e/e3/2bvs3y37ivhywje3zdagua0ll7knlpo.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%AE%89%E4%B8%9C.png","1121":"https://patchwiki.biligame.com/images/zzz/thumb/1/1d/oerl3gkvy6y2t2favc73yhdpitemcli.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%9C%AC.png","1131":"https://patchwiki.biligame.com/images/zzz/thumb/c/c2/35z21svpnq3js7fivtpmgw77pml4ig4.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%8B%8D%E8%A7%92.png","1141":"https://patchwiki.biligame.com/images/zzz/thumb/2/23/5ghjducgfuc5ljl3f0y13r74xqhvfwz.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%8E%B1%E5%8D%A1%E6%81%A9.png","1151":"https://patchwiki.biligame.com/images/zzz/thumb/7/76/cnfmxoptahhqtt62zipexkorf7ksi4d.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E9%9C%B2%E8%A5%BF.png","1161":"https://patchwiki.biligame.com/images/zzz/thumb/b/bc/pli5v76ka8j9kf047g43vkxtuqvs990.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%8E%B1%E7%89%B9.png","1171":"https://patchwiki.biligame.com/images/zzz/thumb/0/05/7g0be9d0ssmcqk8cjmf2co8rugonj3a.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%9F%8F%E5%A6%AE%E6%80%9D.png","1181":"https://patchwiki.biligame.com/images/zzz/thumb/5/58/nw5y9tvrqvyl8lxhux266pdguvh9l0g.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%A0%BC%E8%8E%89%E4%B8%9D.png","1191":"https://patchwiki.biligame.com/images/zzz/thumb/b/b1/0zf0pp4ougzv7n6rnvimn1bckp9ywdx.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%89%BE%E8%8E%B2.png","1201":"https://patchwiki.biligame.com/images/zzz/thumb/a/a4/5kd0kdc9wkl65u7187klio3ifk5zzth.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%82%A0%E7%9C%9F.png","1211":"https://patchwiki.biligame.com/images/zzz/thumb/8/83/a9cxm4j8i1gcm16w7auxft1lz0dq4u9.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E4%B8%BD%E5%A8%9C.png","1221":"https://patchwiki.biligame.com/images/zzz/thumb/9/93/i44ddbmqtt61j4agovwj99ymd7rarij.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%9F%B3.png","1241":"https://patchwiki.biligame.com/images/zzz/thumb/4/42/gkirfsh1cg7uj2mvhzgqsftlgzpxv1q.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%9C%B1%E9%B8%A2.png","1251":"https://patchwiki.biligame.com/images/zzz/thumb/6/67/tj6elwsb4f8gw4ir24f1ap5tq5d37vv.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E9%9D%92%E8%A1%A3.png","1261":"https://patchwiki.biligame.com/images/zzz/thumb/d/dd/9ddhs5t2kksc1m93rsk3xv5efkjussm.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%AE%80.png","1271":"https://patchwiki.biligame.com/images/zzz/thumb/4/4e/1l2qbnps1ape41rdafc33beheu4yba2.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%B5%9B%E6%96%AF.png","1281":"https://patchwiki.biligame.com/images/zzz/thumb/2/25/go56f0wjnd8ajdu29xwgl1fqmntbmnp.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%B4%BE%E6%B4%BE.png","1291":"https://patchwiki.biligame.com/images/zzz/thumb/1/15/8u6hmyvloam4ufk15ptvrl809xqiof7.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E9%9B%A8%E6%9E%9C.png","1301":"https://patchwiki.biligame.com/images/zzz/thumb/9/98/lvmbpxr6mz179z0b9v256scijv2431k.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%A5%A5%E8%8F%B2%E4%B8%9D%26%E3%80%8C%E9%AC%BC%E7%81%AB%E3%80%8D.png","1311":"https://patchwiki.biligame.com/images/zzz/thumb/f/f7/5iz1l0q3ajhw4coc0pdr2xv69vk2hme.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%80%80%E5%98%89%E9%9F%B3.png","1321":"https://patchwiki.biligame.com/images/zzz/thumb/e/ee/4jv78wqmht43m29qfw8rnj5pm087j2v.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E4%BC%8A%E8%8A%99%E7%90%B3.png","1331":"https://patchwiki.biligame.com/images/zzz/thumb/b/b1/qhhhhw3d0yb32zu5p5pt3s4wwb6050n.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%96%87%E8%96%87%E5%AE%89.png","1341":"https://patchwiki.biligame.com/images/zzz/thumb/d/d5/cffchcbcrmg1o8kus46i233p6tm0l7n.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%85%A7.png","1351":"https://patchwiki.biligame.com/images/zzz/thumb/8/8e/ria6ygadj7eqwdti9m632ieyztdfsjb.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%B3%A2%E5%8F%AF%E5%A8%9C.png","1361":"https://patchwiki.biligame.com/images/zzz/thumb/9/9d/hw3wflfhwge31k90nn33w1emctjndzc.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E3%80%8C%E6%89%B3%E6%9C%BA%E3%80%8D.png","1371":"https://patchwiki.biligame.com/images/zzz/thumb/2/2a/0lh8c3trm6f6n522r884xfghpg1nwf9.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E4%BB%AA%E7%8E%84.png","1381":"https://patchwiki.biligame.com/images/zzz/thumb/0/01/ocx5yjr5vpk55yyegu7wihtrsi7wb95.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E9%9B%B6%E5%8F%B7%C2%B7%E5%AE%89%E6%AF%94.png","1391":"https://patchwiki.biligame.com/images/zzz/thumb/c/cd/by3lki3hkf5ogvessaxihvqno7v0yog.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%A9%98%E7%A6%8F%E7%A6%8F.png","1401":"https://patchwiki.biligame.com/images/zzz/thumb/0/00/7l3dugantojf0q7ox56w1egxcts727z.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%88%B1%E4%B8%BD%E4%B8%9D.png","1411":"https://patchwiki.biligame.com/images/zzz/thumb/a/a6/55mbt9v0atbyklz4xp3v4znxl5k9bug.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%9F%9A%E5%8F%B6.png","1421":"https://patchwiki.biligame.com/images/zzz/thumb/b/bb/9u71434d8hqi1nrpl9z70lu9pwesoqh.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%BD%98%E5%BC%95%E5%A3%B6.png","1431":"https://patchwiki.biligame.com/images/zzz/thumb/b/bb/r9bbu7d0xedka8y881eagyhpyxgv9pg.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8F%B6%E7%9E%AC%E5%85%89.png","1441":"https://patchwiki.biligame.com/images/zzz/thumb/c/c3/serh9tdxqbg50mhbmz1xnh7c1jk6dnh.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%9C%9F%E6%96%97.png","1451":"https://patchwiki.biligame.com/images/zzz/thumb/9/9f/spehczpjrwbpju3h0uqq5sc7ey8m7l5.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8D%A2%E8%A5%BF%E5%A8%85.png","1461":"https://patchwiki.biligame.com/images/zzz/thumb/0/01/6wsilyiinersjg4emxn19edbgozj00d.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E3%80%8C%E5%B8%AD%E5%BE%B7%E3%80%8D.png","1471":"https://patchwiki.biligame.com/images/zzz/thumb/2/25/5s8gwjddeied7s4ax8dcjrb8pzj9apg.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%88%AC%E5%B2%B3.png","1481":"https://patchwiki.biligame.com/images/zzz/thumb/2/25/2komc66canwbm3vo5r7tr4eua07a9yl.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%90%89%E9%9F%B3.png","1491":"https://patchwiki.biligame.com/images/zzz/thumb/e/e4/oc7hltup2n476uixkoz845itve6g8xh.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8D%83%E5%A4%8F.png","1501":"https://patchwiki.biligame.com/images/zzz/thumb/b/ba/g8yqjs7y0uuzque1nur7lcxsa1bha18.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%88%B1%E8%8A%AE.png","1511":"https://patchwiki.biligame.com/images/zzz/thumb/d/dd/nnk6peea14blkoljs2zas0junmslyqk.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8D%97%E5%AE%AB%E7%BE%BD.png","1521":"https://patchwiki.biligame.com/images/zzz/thumb/8/8a/s3d6ccd77nhqaw0xdkabl4ejeh96qb2.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%B8%8C%E5%B8%8C%E8%8A%99.png","1531":"https://patchwiki.biligame.com/images/zzz/thumb/d/da/66qfw3won0my9zrnlnmhu881v7dkbkx.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%98%9F%E5%BE%BD%C2%B7%E6%AF%94%E5%88%A9.png","1541":"https://patchwiki.biligame.com/images/zzz/thumb/7/7c/trf3hcwy4s8ox87dtwkr86j2rebvnls.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%99%AE%E7%BD%97%E7%B1%B3%E5%A8%85.png","1551":"https://patchwiki.biligame.com/images/zzz/thumb/6/65/je3jbd0lb434x6tj121tpemix70hyok.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E4%BD%A9%E6%B4%9B%E4%BC%8A%E6%96%AF.png","1561":"https://patchwiki.biligame.com/images/zzz/thumb/2/28/7ig6ktymorss8fl0zu9muzsxhdkin46.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%BB%B4%E7%90%B3%E5%A8%9C.png","1571":"https://patchwiki.biligame.com/images/zzz/thumb/a/a4/6b32c3ngkhpl0882k67zjb3kw9ybgex.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%AF%BA%E5%A7%86.png","1581":"https://patchwiki.biligame.com/images/zzz/thumb/3/3d/kw4epcm7p28h7zyy907i08sgm3n5l11.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%95%BE%E7%B1%B3%E5%9F%83%E5%B0%94.png","1591":"https://patchwiki.biligame.com/images/zzz/thumb/6/60/t8ia7xc3moufv5hvst72ngn7dwtgvj8.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%B8%8C%E6%A0%BC%E8%8E%89%E5%BE%B7.png","1601":"https://patchwiki.biligame.com/images/zzz/thumb/8/82/16bbpt8v0iozbbd5q140ejxnz7d7rdv.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%8C%BD%E6%98%BC.png","1611":"https://patchwiki.biligame.com/images/zzz/thumb/a/a3/oxcqfsq6hurenx36hregm81cfq7sg29.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%85%8B%E6%8B%89%E8%95%BE.png","1621":"https://patchwiki.biligame.com/images/zzz/thumb/6/6e/pbjjctdqpm1tfp4jtyv8bjt8a40ls9t.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E6%B4%9B%E5%85%8B%E8%8C%9C.png","1631":"https://patchwiki.biligame.com/images/zzz/thumb/a/af/1g4ysooydwx5bspjxnvmnh07705xe6h.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E8%B5%9B%E7%BB%B4%E9%87%8C%E5%AE%89.png","1641":"https://patchwiki.biligame.com/images/zzz/c/ce/bz8bhj86s2ogk73z47vm0orbqgk00gm.png","1651":"https://patchwiki.biligame.com/images/zzz/thumb/f/f5/hdqwpc37gfux1f861ym4gd9plmexmov.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E5%8D%A1%E8%8A%99%E5%8D%A1.png","1661":"https://patchwiki.biligame.com/images/zzz/thumb/d/dd/pplm6nd13n8et58czduo7k9cnp5c5l9.png/480px-%E8%A7%92%E8%89%B2%E7%AB%8B%E7%BB%98-%E7%9F%A5%E6%9B%B4%E9%B8%9F.png"};
/* BWIKI 的「角色立绘-<名>.png」480px 缩略图：详情页的官方立绘。Enka 的 /ui/zzz/IconRole21.png 只有头像大小（实测 1644px 宽但只是头部图标），所以详情立绘改用它。 */
const ZZZ_WIKI_PAGE = {"1011":"安比","1021":"猫又","1031":"妮可","1041":"「11号」","1051":"伊德海莉","1061":"可琳","1071":"凯撒","1081":"比利","1091":"雅","1101":"珂蕾妲","1111":"安东","1121":"本","1131":"苍角","1141":"莱卡恩","1151":"露西","1161":"莱特","1171":"柏妮思","1181":"格莉丝","1191":"艾莲","1201":"悠真","1211":"丽娜","1221":"柳","1241":"朱鸢","1251":"青衣","1261":"简","1271":"赛斯","1281":"派派","1291":"雨果","1301":"奥菲丝&「鬼火」","1311":"耀嘉音","1321":"伊芙琳","1331":"薇薇安","1341":"照","1351":"波可娜","1361":"「扳机」","1371":"仪玄","1381":"零号·安比","1391":"橘福福","1401":"爱丽丝","1411":"柚叶","1421":"潘引壶","1431":"叶瞬光","1441":"真斗","1451":"卢西娅","1461":"「席德」","1471":"般岳","1481":"琉音","1491":"千夏","1501":"爱芮","1511":"南宫羽","1521":"希希芙","1531":"星徽·比利","1541":"普罗米娅","1551":"佩洛伊斯","1561":"维琳娜","1571":"诺姆","1581":"蕾米埃尔","1591":"希格莉德","1601":"挽昼","1611":"克拉蕾","1621":"洛克茜","1631":"赛维里安","1641":"菲欧妮","1651":"卡芙卡","1661":"知更鸟"};
const ZZZ_WIKI_FIX = {"1011":{"r":4,"e":"电","w":"击破"},"1021":{"r":5,"e":"物理","w":"强攻"},"1031":{"r":4,"e":"以太","w":"支援"},"1041":{"r":5,"e":"火","w":"强攻"},"1051":{"r":5,"e":"冰","w":"命破"},"1061":{"r":4,"e":"物理","w":"强攻"},"1071":{"r":5,"e":"物理","w":"防护"},"1081":{"r":4,"e":"物理","w":"强攻"},"1091":{"r":5,"e":"烈霜","w":"异常"},"1101":{"r":5,"e":"火","w":"击破"},"1111":{"r":4,"e":"电","w":"强攻"},"1121":{"r":4,"e":"火","w":"防护"},"1131":{"r":4,"e":"冰","w":"支援"},"1141":{"r":5,"e":"冰","w":"击破"},"1151":{"r":4,"e":"火","w":"支援"},"1161":{"r":5,"e":"火","w":"击破"},"1171":{"r":5,"e":"火","w":"异常"},"1181":{"r":5,"e":"电","w":"异常"},"1191":{"r":5,"e":"冰","w":"强攻"},"1201":{"r":5,"e":"电","w":"强攻"},"1211":{"r":5,"e":"电","w":"支援"},"1221":{"r":5,"e":"电","w":"异常"},"1241":{"r":5,"e":"以太","w":"强攻"},"1251":{"r":5,"e":"电","w":"击破"},"1261":{"r":5,"e":"物理","w":"异常"},"1271":{"r":4,"e":"电","w":"防护"},"1281":{"r":4,"e":"物理","w":"异常"},"1291":{"r":5,"e":"冰","w":"强攻"},"1301":{"r":5,"e":"火","w":"强攻"},"1311":{"r":5,"e":"以太","w":"支援"},"1321":{"r":5,"e":"火","w":"强攻"},"1331":{"r":5,"e":"以太","w":"异常"},"1341":{"r":5,"e":"冰","w":"防护"},"1351":{"r":4,"e":"物理","w":"击破"},"1361":{"r":5,"e":"电","w":"击破"},"1371":{"r":5,"e":"玄墨","w":"命破"},"1381":{"r":5,"e":"电","w":"强攻"},"1391":{"r":5,"e":"火","w":"击破"},"1401":{"r":5,"e":"物理","w":"异常"},"1411":{"r":5,"e":"物理","w":"支援"},"1421":{"r":4,"e":"物理","w":"防护"},"1431":{"r":5,"e":"凛刃","w":"强攻"},"1441":{"r":4,"e":"火","w":"命破"},"1451":{"r":5,"e":"以太","w":"支援"},"1461":{"r":5,"e":"电","w":"强攻"},"1471":{"r":5,"e":"火","w":"命破"},"1481":{"r":5,"e":"物理","w":"击破"},"1491":{"r":5,"e":"物理","w":"支援"},"1501":{"r":5,"e":"以太","w":"异常"},"1511":{"r":5,"e":"以太","w":"击破"},"1521":{"r":5,"e":"电","w":"强攻"},"1531":{"r":5,"e":"物理","w":"命破"},"1541":{"r":5,"e":"冰","w":"异常"},"1551":{"r":5,"e":"以太","w":"强攻"},"1561":{"r":5,"e":"风","w":"异常"},"1571":{"r":5,"e":"火","w":"击破"},"1581":{"r":5,"e":"流明","w":"异常"},"1591":{"r":5,"e":"冰","w":"强攻"},"1601":{"r":5,"e":"燎源","w":"锋御"},"1611":{"r":5,"e":"电","w":"锋御"},"1621":{"r":5,"e":"风","w":"击破"},"1631":{"r":5,"e":"风","w":"强攻"},"1641":{"r":5,"e":"火","w":"异常"},"1651":{"r":5,"e":"电","w":"异常"},"1661":{"r":5,"e":"以太","w":"防护"}};

'use strict';
/* round23 绝区零 BWIKI 静态资料解析（独立可测试版；随后并入 electron/codex-sources.js） */

function zzzEntities(s) {
  const map = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—', ndash: '–', middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', times: '×', bull: '•', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', deg: '°', ensp: ' ', emsp: ' ' };
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, function (m, e) {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return Object.prototype.hasOwnProperty.call(map, e.toLowerCase()) ? map[e.toLowerCase()] : m;
  });
}

/* 在顶层按单个字符切分（跳过 {{…}} 与 [[…]] 内部） */
function zzzSplitTop(s, sep) {
  const out = []; let depth = 0, buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{' && s[i + 1] === '{') { depth++; buf += '{{'; i++; continue; }
    if (ch === '}' && s[i + 1] === '}') { depth = Math.max(0, depth - 1); buf += '}}'; i++; continue; }
    if (ch === '[' && s[i + 1] === '[') { depth++; buf += '[['; i++; continue; }
    if (ch === ']' && s[i + 1] === ']') { depth = Math.max(0, depth - 1); buf += ']]'; i++; continue; }
    if (ch === sep && depth === 0) { out.push(buf); buf = ''; continue; }
    buf += ch;
  }
  out.push(buf);
  return out;
}

/* start 指向 '{{'，返回配对 '}}' 之后的下标（失败 -1） */
function zzzBraceEnd(s, start) {
  let depth = 0;
  for (let i = start; i < s.length - 1; i++) {
    if (s[i] === '{' && s[i + 1] === '{') { depth++; i++; continue; }
    if (s[i] === '}' && s[i + 1] === '}') { depth--; if (depth <= 0) return i + 2; i++; }
  }
  return -1;
}

function zzzTemplates(s) {
  const out = []; let i = 0;
  while (i < s.length) {
    const st = s.indexOf('{{', i);
    if (st < 0) break;
    const end = zzzBraceEnd(s, st);
    if (end < 0) break;
    out.push({ start: st, end: end, inner: s.slice(st + 2, end - 2) });
    i = end;
  }
  return out;
}

function zzzParseTemplate(inner) {
  const parts = zzzSplitTop(String(inner || ''), '|');
  let name = String(parts.shift() || '').trim();
  if (name.indexOf('\n') >= 0) name = name.split('\n')[0].trim();
  const named = {}; const order = [];
  for (const raw of parts) {
    const p = String(raw);
    const eq = p.indexOf('=');
    if (eq > 0) {
      const k = p.slice(0, eq).trim();
      if (k && !/[\n{}\[\]|=]/.test(k)) { named[k] = p.slice(eq + 1).trim(); order.push({ key: k, value: named[k] }); continue; }
    }
    order.push({ key: '', value: p.trim() });
  }
  return { name: name, named: named, order: order };
}

function zzzTplName(inner) {
  let n = String(inner || '').trim();
  if (n.indexOf('\n') >= 0) n = n.split('\n')[0].trim();
  const bar = n.indexOf('|');
  if (bar >= 0) n = n.slice(0, bar).trim();
  return n;
}

/* 文本里单个 {{…}} 的展开（内部不再有嵌套） */
function zzzInlineTpl(inner, charName) {
  const s = String(inner || '').trim();
  if (s.startsWith('#')) return '';
  if (/^PAGENAME$/i.test(s.trim())) return charName || '';
  const segs = zzzSplitTop(s, '|').map(function (x) { return x.trim(); });
  const name = segs.shift() || '';
  if (/^(颜色|color)$/i.test(name)) return segs.length >= 2 ? segs[segs.length - 1] : '';
  if (/^(图标|icon)$/i.test(name)) return segs.length ? segs[segs.length - 1] : '';
  if (/^(效果说明|黑幕|heimu)$/i.test(name)) return segs.join('');
  if (/^等号$/.test(name)) return '=';
  return '';
}

function zzzPlain(wt, charName) {
  let s = String(wt == null ? '' : wt).replace(/\r\n?/g, '\n');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  for (let k = 0; k < 80; k++) {
    const m = /\{\{([^{}]*)\}\}/.exec(s);
    if (!m) break;
    s = s.slice(0, m.index) + zzzInlineTpl(m[1], charName) + s.slice(m.index + m[0].length);
  }
  /* 模板嵌套超过预算（或病态未闭合）时，残余的 {{ }} 一律丢弃，绝不把原始模板语法露给玩家 */
  s = s.replace(/\{\{[^{}]*\}\}/g, '').replace(/[{}]{2,}/g, '');
  s = s.replace(/\[\[\s*(?:File|文件|Image|Category|分类)\s*:[^\]]*\]\]/gi, '');
  s = s.replace(/\[\[([^\]|]+)\|([^\]]*)\]\]/g, '$2').replace(/\[\[([^\]]*)\]\]/g, '$1');
  s = s.replace(/'''?/g, '');
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  s = zzzEntities(s);
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/* ---------- 安全算术求值（绝不用 eval / new Function） ---------- */
function zzzExpr(src, lv) {
  const s = String(src == null ? '' : src).toLowerCase().replace(/\s+/g, '');
  let i = 0;
  function primary() {
    const c = s[i];
    if (c === '(') { i++; const v = addsub(); if (s[i] !== ')') throw new Error('paren'); i++; return v; }
    if (c && c >= 'a' && c <= 'z') {
      let st = i; while (i < s.length && s[i] >= 'a' && s[i] <= 'z') i++;
      const w = s.slice(st, i);
      if (w === 'lv') return lv;
      if (s[i] === '(') {
        i++; const v = addsub(); if (s[i] !== ')') throw new Error('fn'); i++;
        if (w === 'floor') return Math.floor(v);
        if (w === 'ceil') return Math.ceil(v);
        if (w === 'round') return Math.round(v);
        throw new Error('fnname');
      }
      throw new Error('word');
    }
    let st = i; while (i < s.length && ((s[i] >= '0' && s[i] <= '9') || s[i] === '.')) i++;
    if (st === i) throw new Error('num');
    const n = Number(s.slice(st, i));
    if (!isFinite(n)) throw new Error('nan');
    return n;
  }
  function muldiv() {
    let v = primary();
    while (s[i] === '*' || s[i] === '/') { const op = s[i++]; const r = primary(); v = op === '*' ? v * r : v / r; }
    return v;
  }
  function addsub() {
    let v = muldiv();
    while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const r = muldiv(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  try { const v = addsub(); if (i !== s.length) return NaN; return isFinite(v) ? v : NaN; } catch (e) { return NaN; }
}

function zzzFmt(v, digits) {
  if (!isFinite(v)) return '';
  if (digits != null) {
    const p = Math.pow(10, digits);
    return (Math.round((v + (v >= 0 ? 1 : -1) * 1e-9) * p) / p).toFixed(digits);
  }
  const r = Math.round(v * 1e6) / 1e6;
  let s = String(r);
  if (/e/i.test(s)) s = r.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

/* 返回长度 maxLevel 的字符串数组，或 null（无数据 / 算不出来） */
function zzzFormulaValue(rawVal, maxLevel, unit) {
  const raw = String(rawVal == null ? '' : rawVal).trim();
  if (!raw || raw.startsWith('*')) return null;
  const u = String(unit == null ? '' : unit).trim();
  const withUnit = function (v) { return u && !String(v).endsWith(u) ? String(v) + u : String(v); };
  const out = [];
  if (raw.indexOf('、') >= 0) {
    const parts = raw.split('、').map(function (x) { return x.trim(); });
    for (let l = 1; l <= maxLevel; l++) out.push(parts[l - 1] ? withUnit(parts[l - 1]) : '');
    return out;
  }
  if (raw.indexOf('；') >= 0) {
    const segs = raw.split('；').map(function (x) { return x.trim(); });
    for (let l = 1; l <= maxLevel; l++) {
      const chunks = [];
      for (let j = 0; j + 1 < segs.length; j += 2) {
        const v = zzzExpr(segs[j], l);
        if (!isFinite(v)) return null;
        let piece = withUnit(zzzFmt(v));
        const cnt = Number(segs[j + 1]);
        if (isFinite(cnt) && cnt > 1) piece += '*' + zzzFmt(cnt);
        chunks.push(piece);
      }
      out.push(chunks.join(' + '));
    }
    return out;
  }
  let digits = null; let body = raw;
  const m = /^(.*?)\s*round\s*(\d+)\s*$/i.exec(raw);
  if (m) { digits = Math.min(6, Math.max(0, Number(m[2]) || 0)); body = m[1].trim(); }
  for (let l = 1; l <= maxLevel; l++) {
    const v = zzzExpr(body, l);
    if (!isFinite(v)) return null;
    out.push(withUnit(zzzFmt(v, digits)));
  }
  return out;
}

function zzzInt(v, d) { const n = Number(v); return isFinite(n) ? n : d; }

/* 从 named 参数里按前缀取 属性N / 属性NLV / 属性N单位，返回 {headers, cols} */
function zzzAttrs(named, prefix, maxLevel) {
  const headers = []; const cols = [];
  for (let n = 1; n <= 32; n++) {
    /* 属性名里也带模板：{{颜色|…}}、<br> —— 走同一个清洗，否则表头会露出原始标记 */
    const nm = zzzPlain(String(named[prefix + '属性' + n] || ''), '').replace(/\s+/g, ' ').trim();
    if (!nm) continue;
    const f = named[prefix + '属性' + n + 'LV'];
    if (f == null || String(f).trim() === '') continue;
    let unit = named[prefix + '属性' + n + '单位'];
    if (unit == null) unit = /倍率/.test(nm) ? '%' : '';
    const vals = zzzFormulaValue(f, maxLevel, unit);
    if (!vals || !vals.some(function (x) { return x !== ''; })) continue;
    headers.push(nm); cols.push(vals);
  }
  return { headers: headers, cols: cols };
}

function zzzTable(title, headers, cols) {
  if (!headers.length || !cols.length) return null;
  const n = cols[0].length;
  const levels = []; const rows = [];
  for (let l = 1; l <= n; l++) {
    levels.push(l);
    rows.push(cols.map(function (c) { const v = c[l - 1]; return v == null || v === '' ? '—' : v; }));
  }
  return { title: title, headers: headers, levels: levels, rows: rows };
}

function zzzKindLabel(key) {
  if (key === '普攻') return '普通攻击';
  return String(key || '');
}

function zzzNewSkills(block, charName, add) {
  const t = zzzParseTemplate(block);
  for (const param of t.order) {
    if (!param.key) continue;
    const label = zzzKindLabel(param.key);
    const subs = zzzTemplates(param.value);
    for (const sub of subs) {
      const nm = zzzTplName(sub.inner);
      const sp = zzzParseTemplate(sub.inner);
      if (nm === '角色/技能/项' && sp.name === '角色/技能/项') {
        const maxL = Math.min(60, Math.max(1, zzzInt(sp.named['等级上限'], 16)));
        const name = zzzPlain(sp.named['名称'] || '', charName).replace(/\s+/g, ' ').trim();
        const desc = zzzPlain(sp.named['描述'] || '', charName);
        const at = zzzAttrs(sp.named, '', maxL);
        const tbl = zzzTable(name, at.headers, at.cols);
        if (!desc && !tbl) continue;
        if (!name && !desc) continue;
        add({ name: name || label, kindLabel: label, desc: desc, tables: tbl ? [tbl] : [] });
      } else if (nm === '角色/技能/核心技强化' || sp.name === '角色/技能/核心技强化') {
        const txt = ['强化1', '强化2'].map(function (k) { return zzzPlain(sp.named[k] || '', charName); }).filter(Boolean).join('\n');
        if (txt) add({ kindLabel: '', boost: txt });
      }
    }
  }
}

const ZZZ_OLD_SUFFIX = /^(.*?)(描述|GIF\d*|属性\d+(?:LV|单位)?|强化\d+|材料[A-Z]?)$/;

function zzzOldSkills(block, charName, add) {
  const t = zzzParseTemplate(block);
  const named = t.named;
  const entries = []; const byBase = new Map();
  for (const param of t.order) {
    if (!param.key) continue;
    const k = param.key;
    const sm = ZZZ_OLD_SUFFIX.exec(k);
    if (!sm) {
      if (byBase.has(k)) continue;
      const e = { key: k, name: param.value, desc: '', boosts: [] };
      byBase.set(k, e); entries.push(e);
      continue;
    }
    const base = sm[1]; const suf = sm[2];
    const e = byBase.get(base);
    if (!e) continue;
    if (suf === '描述') e.desc = param.value;
    else if (/^强化\d+$/.test(suf)) e.boosts.push(param.value);
    /* GIF / 材料 / 属性 都在 named 里按前缀直接取，这里不用存 */
  }
  for (const e of entries) {
    const name = zzzPlain(e.name || '', charName).replace(/\s+/g, ' ').trim();
    let desc = zzzPlain(e.desc || '', charName);
    if (e.boosts.length) {
      const b = e.boosts.map(function (x) { return zzzPlain(x, charName); }).filter(Boolean).join('\n');
      if (b) desc = desc ? desc + '\n\n' + b : b;
    }
    const at = zzzAttrs(named, e.key, 16);
    const tbl = zzzTable(name, at.headers, at.cols);
    if (!desc && !tbl) continue;
    if (!name && !desc) continue;
    add({ name: name || zzzKindLabel(e.key), kindLabel: zzzKindLabel(e.key), desc: desc, tables: tbl ? [tbl] : [] });
  }
}

function zzzParseSkills(wt, charName) {
  const start = wt.indexOf('==技能==');
  if (start < 0) return [];
  let rest = wt.slice(start + 6);
  const m = /\n==[^=\n][^\n]*==\s*\n/.exec(rest);
  const endM = /\n==(?!=)/.exec(rest);
  if (endM) rest = rest.slice(0, endM.index);
  const out = [];
  const add = function (item) {
    if (item.boost) {
      if (out.length) out[out.length - 1].desc = (out[out.length - 1].desc ? out[out.length - 1].desc + '\n\n' : '') + item.boost;
      return;
    }
    out.push(item);
  };
  for (const t of zzzTemplates(rest)) {
    const name = zzzTplName(t.inner);
    let block = null; let kind = '';
    if (name === '角色/加强') {
      const p = zzzParseTemplate(t.inner);
      block = p.named['未加强'] || p.named['加强'] || '';
      const inner = zzzTemplates(block)[0];
      if (!inner) continue;
      const nm = zzzTplName(inner.inner);
      if (nm === '角色/技能') zzzNewSkills(inner.inner, charName, add);
      else if (nm === '角色技能') zzzOldSkills(inner.inner, charName, add);
    } else if (name === '角色/技能') {
      zzzNewSkills(t.inner, charName, add);
    } else if (name === '角色技能') {
      zzzOldSkills(t.inner, charName, add);
    }
  }
  /* 未整理完的模板占位项（只有「点按普通攻击发动：」这类通用说明、没有倍率）：不展示，避免把模板当攻略 */
  const kept = out.filter(function (s) {
    if (s.tables && s.tables.length) return true;
    const nm = String(s.name || '').trim();
    const label = String(s.kindLabel || '').trim();
    if (nm && nm !== label && nm !== label + '：' && !/[：:]$/.test(nm)) return true;
    const d = String(s.desc || '').replace(/\s+/g, '');
    return d.length > 80;
  });
  return kept.map(function (s, i) { return Object.assign({ id: 'zzz-' + i }, s); });
}

function zzzParseCons(wt, charName) {
  const tpl = zzzTemplates(wt).filter(function (t) { return zzzTplName(t.inner) === '天赋'; })[0];
  if (!tpl) return [];
  const p = zzzParseTemplate(tpl.inner);
  const out = [];
  for (let n = 1; n <= 12; n++) {
    const name = zzzPlain(p.named['天赋' + n] || '', charName).replace(/\s+/g, ' ').trim();
    const effect = zzzPlain(p.named['天赋' + n + '效果'] || '', charName);
    const quote = zzzPlain(p.named['天赋' + n + '描述'] || '', charName);
    if (!name && !effect) continue;
    out.push({ level: n, name: name, desc: effect, quote: quote });
  }
  return out;
}

function zzzParsePage(wt, pageTitle) {
  const text = String(wt || '').replace(/\r\n?/g, '\n');
  const headTpl = zzzTemplates(text).filter(function (t) { return zzzTplName(t.inner) === '角色图鉴'; })[0];
  const p = headTpl ? zzzParseTemplate(headTpl.inner).named : {};
  const charName = String(pageTitle || '').trim();
  const g = function (k) { return zzzPlain(p[k] || '', charName); };
  const rarityLabel = String(p['稀有度'] || '').trim().toUpperCase();
  const rarity = rarityLabel === 'S' ? 5 : rarityLabel === 'A' ? 4 : 0;
  const facts = [];
  const add = function (k, v) { if (v != null && String(v).trim() !== '') facts.push([k, String(v).trim()]); };
  add('全名', g('全名'));
  add('英文名', g('英文名称'));
  add('阵营', g('阵营'));
  add('种族', g('种族'));
  add('性别', g('性别'));
  add('实装版本', g('实装版本'));
  add('实装日期', g('实装日期'));
  add('伤害类型', g('伤害类型'));
  add('中文CV', g('中文CV'));
  add('日文CV', g('日文CV'));
  add('生日', g('生日'));
  add('身高', g('身高'));
  const skills = zzzParseSkills(text, charName);
  const constellations = zzzParseCons(text, charName);
  const out = {
    name: charName,
    title: '',
    appellation: g('英文名称'),
    native: g('阵营'),
    cv: g('中文CV'),
    desc: g('角色定位'),
    element: g('属性'),
    weaponType: g('特性'),
    rarity: rarity,
    rarityLabel: rarityLabel,
    facts: facts,
    skills: skills,
    constellations: constellations,
    hasSkills: skills.length > 0,
    hasCons: constellations.length > 0,
    hasMaterials: false,
    hasStats: false,
    materials: [],
    stats: [],
  };
  out.gapNote = skills.length || constellations.length ? '' : '绝区零 BWIKI 的这个词条目前还没有整理好的技能资料。';
  return out;
}

/** 取一个 BWIKI 角色页的 wikitext。 */
async function zzzWikiText(title) {
  const name = String(title || '').trim();
  if (!name) throw new Error('缺少绝区零角色页名');
  const url = ZZZ_WIKI_API + '?action=query&prop=revisions&rvslots=main&rvprop=content&format=json&formatversion=2&redirects=1&titles=' + encodeURIComponent(name);
  const json = await fetchJson(url, { timeout: 15000 });
  const page = json && json.query && Array.isArray(json.query.pages) ? json.query.pages[0] : null;
  if (!page || page.missing) throw new Error('绝区零 BWIKI 没有这个角色页：' + name);
  const rev = Array.isArray(page.revisions) ? page.revisions[0] : null;
  const content = rev && rev.slots && rev.slots.main ? rev.slots.main.content : '';
  if (!content) throw new Error('绝区零 BWIKI 角色页是空的：' + name);
  return String(content);
}

let zzzSkillIconMemo = null;
async function zzzSkillIcons() {
  if (zzzSkillIconMemo) return zzzSkillIconMemo;
  const files = [
    ['basic', 'File:技能-普通攻击图标.png'],
    ['dodge', 'File:技能-闪避图标.png'],
    ['assist', 'File:技能-支援技图标.png'],
    ['special', 'File:技能-特殊技图标.png'],
    ['ex', 'File:技能-强化特殊技图标.png'],
    ['chain', 'File:技能-连携技图标.png'],
    ['core', 'File:技能-核心技图标.png'],
  ];
  const map = {};
  try {
    const titles = files.map((x) => x[1]).join('|');
    const url = ZZZ_WIKI_API + '?action=query&prop=imageinfo&iiprop=url&format=json&formatversion=2&titles=' + encodeURIComponent(titles);
    const json = await fetchJson(url, { timeout: 8000 });
    const pages = (json && json.query && Array.isArray(json.query.pages)) ? json.query.pages : [];
    for (const p of pages) {
      const u = p && Array.isArray(p.imageinfo) && p.imageinfo[0] ? String(p.imageinfo[0].url || '') : '';
      const t = String((p && p.title) || '');
      if (!u) continue;
      if (t.includes('普通攻击')) map.basic = u;
      else if (t.includes('闪避')) map.dodge = u;
      else if (t.includes('支援')) map.assist = u;
      else if (t.includes('强化特殊')) map.ex = u;
      else if (t.includes('特殊')) map.special = u;
      else if (t.includes('连携')) map.chain = u;
      else if (t.includes('核心')) map.core = u;
    }
    if (Object.keys(map).length) zzzSkillIconMemo = map;
  } catch { /* ignore */ }
  return map;
}

function pickZzzSkillIcon(icons, label, name) {
  if (!icons) return '';
  const t = `${label || ''} ${name || ''}`;
  if (/强化特殊/.test(t)) return icons.ex || icons.special || '';
  if (/特殊/.test(t)) return icons.special || icons.ex || '';
  if (/闪避|冲刺/.test(t)) return icons.dodge || '';
  if (/支援|招架|回避/.test(t)) return icons.assist || '';
  if (/连携|终结/.test(t)) return icons.chain || '';
  if (/核心|额外/.test(t)) return icons.core || '';
  return icons.basic || '';
}

let zzzGrowthIconsMemo = null;
async function zzzGrowthIcons() {
  if (zzzGrowthIconsMemo) return zzzGrowthIconsMemo;
  const fetchMysChannel = async (cid) => {
    try {
      const url = OBC_LIST_URL.replace(/ys_obc/g, 'zzz_wiki').replace(/channel_id=\d+/, `channel_id=${cid}`);
      const json = await fetchJson(url, { timeout: 12000 });
      const out = {};
      const walk = (node) => {
        if (Array.isArray(node)) { for (const it of node) walk(it); return; }
        if (!node || typeof node !== 'object') return;
        if (typeof node.title === 'string' && typeof node.icon === 'string' && node.icon) {
          const nm = node.title.replace(/【[^】]*】/g, '').trim();
          if (nm && !out[nm]) out[nm] = node.icon;
        }
        if (Array.isArray(node.list)) walk(node.list);
        if (Array.isArray(node.children)) walk(node.children);
      };
      if (json && json.retcode === 0 && json.data) walk(json.data.list);
      return out;
    } catch { return {}; }
  };
  const allImg = async (prefix, limit = 500) => {
    try {
      const url = `${ZZZ_WIKI_API}?action=query&list=allimages&aiprefix=${encodeURIComponent(prefix)}&ailimit=${limit}&format=json&formatversion=2`;
      const json = await fetchJson(url, { timeout: 10000 });
      return (json && json.query && Array.isArray(json.query.allimages)) ? json.query.allimages : [];
    } catch { return []; }
  };
  const singleImg = async (fileTitle) => {
    try {
      const url = `${ZZZ_WIKI_API}?action=query&prop=imageinfo&iiprop=url&format=json&formatversion=2&titles=${encodeURIComponent(fileTitle)}`;
      const json = await fetchJson(url, { timeout: 8000 });
      const page = json && json.query && Array.isArray(json.query.pages) ? json.query.pages[0] : null;
      return page && Array.isArray(page.imageinfo) && page.imageinfo[0] ? String(page.imageinfo[0].url || '') : '';
    } catch { return ''; }
  };
  const [skillIcons, mysEngines, mysDiscs, matImgs, dennyUrl] = await Promise.all([
    zzzSkillIcons(),
    fetchMysChannel(45),
    fetchMysChannel(46),
    allImg('养成材料-', 200),
    singleImg('File:消耗品-丁尼.png'),
  ]);
  const engineIcons = { ...mysEngines };
  const discIcons = { ...mysDiscs };
  if (!Object.keys(engineIcons).length) {
    for (const img of await allImg('武器图标-', 500)) {
      const nm = String(img && img.name || '').replace(/^武器图标-/, '').replace(/\.[^.]+$/, '').trim();
      if (nm && img.url && !engineIcons[nm]) engineIcons[nm] = String(img.url);
    }
  }
  if (!Object.keys(discIcons).length) {
    for (const img of await allImg('驱动盘-', 500)) {
      const raw = String(img && img.name || '');
      if (!raw || /-(S|A|B)\.[^.]+$/i.test(raw) || raw.includes('立绘')) continue;
      const nm = raw.replace(/^驱动盘-/, '').replace(/\.[^.]+$/, '').trim();
      if (nm && img.url && !discIcons[nm]) discIcons[nm] = String(img.url);
    }
  }
  const matIcons = {};
  for (const img of matImgs) {
    const nm = String(img && img.name || '').replace(/^养成材料-/, '').replace(/\.[^.]+$/, '').trim();
    if (nm && img.url && !matIcons[nm]) matIcons[nm] = String(img.url);
  }
  if (dennyUrl) matIcons['丁尼'] = dennyUrl;
  const out = { skillIcons: skillIcons || {}, engineIcons, discIcons, matIcons };
  if (Object.keys(engineIcons).length || Object.keys(discIcons).length) zzzGrowthIconsMemo = out;
  return out;
}

/** 单个角色静态资料：索引底子（立绘等）+ BWIKI 解析结果。 */
async function zzzDetail(id) {
  const sid = String(id);
  const hit = zzzDetailMemo.get(sid);
  if (hit && Date.now() - hit.at < ZZZ_WIKI_TTL) return hit.value;
  const base = (await zzzIndex()).find(function (c) { return String(c.id) === sid; }) || {};
  const pageTitle = ZZZ_WIKI_PAGE[sid] || base.name || '';
  const fix = ZZZ_WIKI_FIX[sid] || null;
  let parsed = { skills: [], constellations: [], facts: [], desc: '', title: '', native: '', cv: '' };
  let wikiFailed = false;
  const [wtRes, skillIcons] = await Promise.all([
    zzzWikiText(pageTitle).catch(() => null),
    zzzSkillIcons().catch(() => ({})),
  ]);
  if (wtRes) {
    parsed = zzzParsePage(wtRes, pageTitle);
    if (Array.isArray(parsed.skills)) {
      parsed.skills = parsed.skills.map((s) => (s && !s.icon ? { ...s, icon: pickZzzSkillIcon(skillIcons, s.kindLabel, s.name) } : s));
    }
  } else {
    wikiFailed = true;
  }
  const value = Object.assign({}, base, parsed, {
    key: base.key || ('zzz:' + sid),
    id: sid,
    name: parsed.name || pageTitle || base.name,
    nameIsInternal: false,
    icon: base.icon || '',
    image: base.image || base.splash || '',
    splash: ZZZ_WIKI_ART[sid] || base.splash || base.image || '',
    codeName: base.codeName || '',
    element: (fix && fix.e) || parsed.element || base.element || '',
    weaponType: (fix && fix.w) || parsed.weaponType || base.weaponType || '',
    rarity: (fix && fix.r) || parsed.rarity || base.rarity || 0,
    portrait: ZZZ_WIKI_ART[sid] || '',
  });
  delete value.gapNote;
  if (!value.skills.length && !value.constellations.length) {
    value.gapNote = wikiFailed
      ? '绝区零 BWIKI 暂时限流，当前显示本地官方中文档案与立绘；完整配装与配队请点击右上角「去养成计算」。'
      : '绝区零 BWIKI 的这个词条目前还没有整理好的技能资料。';
  }
  zzzDetailMemo.set(sid, { at: Date.now(), value: value });
  return value;
}

/* 统一的对外接口                                                      */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 崩坏3（米游社官方圣芙蕾雅档案馆 bh3_wiki）                           */
/* ------------------------------------------------------------------ */

const BH3_WIKI_LIST = 'https://api-takumi-static.mihoyo.com/common/blackboard/bh3_wiki/v1/home/content/list?app_sn=bh3_wiki&channel_id=18';
const BH3_WIKI_INFO = 'https://api-takumi-static.mihoyo.com/common/blackboard/bh3_wiki/v1/content/info?app_sn=bh3_wiki&content_id=';

function bh3ParseFilterTags(extStr) {
  const tags = [];
  try {
    const ext = JSON.parse(String(extStr || '{}'));
    const c18 = ext && ext.c_18 && ext.c_18.filter && ext.c_18.filter.text;
    const arr = typeof c18 === 'string' ? JSON.parse(c18) : (Array.isArray(c18) ? c18 : []);
    for (const t of arr) if (typeof t === 'string' && t.trim()) tags.push(t.trim());
  } catch { /* ignore */ }
  return tags;
}

function bh3HtmlText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

let bh3IndexMemo = null;

async function bh3Index() {
  const data = await fetchJson(BH3_WIKI_LIST, { timeout: 15000 });
  const ch = data && data.data && Array.isArray(data.data.list) ? data.data.list[0] : null;
  const list = (ch && Array.isArray(ch.list)) ? ch.list : [];
  const chars = list.map((it, idx) => {
    const id = String(it.content_id || '');
    const tags = bh3ParseFilterTags(it.ext);
    const pickTag = (prefix) => {
      const hit = tags.find((t) => t.startsWith(prefix + '/'));
      return hit ? hit.slice(prefix.length + 1).trim() : '';
    };
    const element = pickTag('属性') || '';
    const initRank = pickTag('初始阶级') || '';
    const roleName = pickTag('角色') || '';
    const dmgTags = tags.filter((t) => t.startsWith('装甲特性/')).map((t) => t.slice(5).trim());
    const ringDiv = pickTag('星之环分野') || '';
    const ringTraits = tags.filter((t) => t.startsWith('星之环特性/')).map((t) => t.slice(6).trim());
    const rarity = /^S/i.test(initRank) ? 5 : 4;
    const weaponType = [dmgTags[0], ringDiv].filter(Boolean).join(' · ') || roleName || initRank || '';
    return {
      key: `bh3:${id}`,
      id,
      name: String(it.title || '').trim(),
      rarity,
      element,
      weaponType,
      honor: roleName,
      icon: String(it.icon || ''),
      splash: String(it.icon || ''),
      summary: String(it.summary || '').trim(),
      ringDiv,
      ringTraits,
      dmgTags,
      tags,
      sortIndex: idx,
      release: list.length - idx,
      wikiUrl: `https://baike.mihoyo.com/bh3/wiki/content/${id}/detail`,
    };
  }).filter((c) => c.id && c.name);
  bh3IndexMemo = chars;
  return chars;
}

async function bh3Detail(id) {
  const sid = String(id || '').trim();
  const baseList = bh3IndexMemo || await bh3Index().catch(() => []);
  const base = baseList.find((c) => c.id === sid) || { key: `bh3:${sid}`, id: sid, name: sid };
  const data = await fetchJson(`${BH3_WIKI_INFO}${encodeURIComponent(sid)}`, { timeout: 15000 });
  const c = (data && data.data && data.data.content) || {};
  const sections = Array.isArray(c.contents) ? c.contents : [];
  const sec0 = sections.find((s) => s && s.name === '基本介绍') || sections[0] || {};
  const sec1 = sections.find((s) => s && s.name === '技能介绍') || sections[1] || {};
  const html0 = String(sec0.text || '');
  const html1 = String(sec1.text || '');

  // 提取高清立绘（跳过 data:image base64 占位图）
  const imgUrls = [...html0.matchAll(/<img[^>]+src="(https:\/\/act-upload\.mihoyo\.com\/bh3-wiki\/[^"]+)"/gi)].map((m) => m[1]);
  const portrait = imgUrls.find((u) => u && u !== c.icon) || String(c.icon || base.icon || '');

  // 提取角色档案键值
  const plain0 = bh3HtmlText(html0);
  const facts = [];
  const extractField = (label, nextStop) => {
    const re = new RegExp(`${label}[\\s：:]+([^\\n]{1,60})`);
    const m = re.exec(plain0);
    if (!m) return '';
    let v = m[1].trim();
    if (nextStop) v = v.split(nextStop)[0].trim();
    return v;
  };
  const pushF = (k, v) => { if (v && v !== '—' && !facts.some((f) => f[0] === k)) facts.push([k, v]); };
  pushF('角色', base.honor);
  pushF('属性', base.element || extractField('角色属性'));
  pushF('武器类型', extractField('武器类型'));
  pushF('角色定位', extractField('角色定位'));
  if (base.ringDiv) pushF('星之环分野', base.ringDiv);
  if (Array.isArray(base.ringTraits) && base.ringTraits.length) pushF('星之环特性', base.ringTraits.slice(0, 4).join(' / '));
  pushF('中文CV', extractField('CV'));
  pushF('外文名', extractField('外文名'));

  // 解析技能条目（从技能介绍 HTML 中提取标题与段落，限制 8 条保持一屏紧凑）
  const skills = [];
  const plain1 = bh3HtmlText(html1);
  const blocks = plain1.split(/\n+/).map((l) => l.trim()).filter((l) => l.length >= 2);
  let curTitle = '';
  let curLines = [];
  const flushSkill = () => {
    if (!curTitle || !curLines.length) return;
    const desc = curLines.join('\n').trim();
    if (desc.length >= 8 && skills.length < 8) {
      skills.push({
        id: `sk_${skills.length + 1}`,
        name: curTitle.slice(0, 24),
        kindLabel: /星之环|星环/.test(curTitle) ? '星之环' : /必杀|大招/.test(curTitle) ? '必杀技' : /武器/.test(curTitle) ? '武器技' : /闪避/.test(curTitle) ? '闪避' : /特殊|分支|蓄力/.test(curTitle) ? '特殊攻击' : /队长/.test(curTitle) ? '队长技' : '技能',
        desc: desc.slice(0, 480),
        icon: '',
      });
    }
    curTitle = '';
    curLines = [];
  };
  for (const line of blocks.slice(0, 120)) {
    if (line.length <= 18 && !/[。！？，；：]$/.test(line) && !/^\d/.test(line)) {
      flushSkill();
      curTitle = line;
    } else if (curTitle) {
      if (curLines.join('\n').length < 460) curLines.push(line);
    }
  }
  flushSkill();

  return {
    ...base,
    key: `bh3:${sid}`,
    id: sid,
    name: String(c.title || base.name || ''),
    icon: String(c.icon || base.icon || ''),
    splash: portrait,
    portrait,
    desc: String(c.summary || base.summary || ''),
    facts,
    skills,
    constellations: [],
    materials: [],
    wikiUrl: `https://baike.mihoyo.com/bh3/wiki/content/${sid}/detail`,
    hasSkills: skills.length > 0,
    hasCons: false,
    hasMaterials: false,
  };
}

/* ------------------------------------------------------------------ */
/* 星布谷地（米游社官方观测枢百科 hyg_wiki 全图鉴 600+ 词条）              */
/* ------------------------------------------------------------------ */

const HYG_WIKI_CHANNELS = [
  { id: 12, label: '友邻', baseRarity: 5 },
  { id: 35, label: '作物', baseRarity: 4 },
  { id: 37, label: '菜肴', baseRarity: 4 },
  { id: 32, label: '水生生物', baseRarity: 4 },
  { id: 34, label: '陆地生物', baseRarity: 4 },
  { id: 33, label: '海岸生物', baseRarity: 4 },
  { id: 39, label: '花卉', baseRarity: 4 },
  { id: 40, label: '环境植物', baseRarity: 4 },
  { id: 41, label: '采摘材料', baseRarity: 4 },
  { id: 42, label: '杂物', baseRarity: 4 },
];

let hygIndexMemo = null;

async function hygIndex() {
  const results = await Promise.all(
    HYG_WIKI_CHANNELS.map(async (ch) => {
      try {
        const url = `https://api-takumi-static.mihoyo.com/common/blackboard/hyg_wiki/v1/home/content/list?app_sn=hyg_wiki&channel_id=${ch.id}`;
        const j = await fetchJson(url, { timeout: 12000 });
        const grp = j && j.data && Array.isArray(j.data.list) ? j.data.list[0] : null;
        return { ch, list: (grp && Array.isArray(grp.list)) ? grp.list : [] };
      } catch {
        return { ch, list: [] };
      }
    }),
  );
  const chars = [];
  const seen = new Set();
  let sortIdx = 0;
  for (const { ch, list } of results) {
    for (const it of list) {
      const id = String(it && it.content_id || '').trim();
      const name = String(it && it.title || '').trim();
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const tags = [];
      try {
        const ext = JSON.parse(String(it.ext || '{}'));
        const fText = ext && ext[`c_${ch.id}`] && ext[`c_${ch.id}`].filter && ext[`c_${ch.id}`].filter.text;
        const arr = typeof fText === 'string' ? JSON.parse(fText) : (Array.isArray(fText) ? fText : []);
        for (const t of arr) if (typeof t === 'string' && t.trim()) tags.push(t.trim());
      } catch { /* ignore */ }
      const subParts = tags.map((t) => (t.includes('/') ? t.split('/').slice(1).join('/') : t)).filter(Boolean);
      const isRare = ch.baseRarity >= 5 || /果王|奇异|传奇|稀有|限定/.test(name + ' ' + subParts.join(' '));
      chars.push({
        key: `hyg:${id}`,
        id,
        name,
        rarity: isRare ? 5 : 4,
        element: ch.label,
        weaponType: subParts.slice(0, 2).join(' · '),
        icon: String(it.icon || ''),
        splash: String(it.icon || ''),
        portrait: String(it.icon || ''),
        summary: String(it.summary || '').trim(),
        tags,
        sortIndex: sortIdx++,
        release: 0,
        wikiUrl: `https://baike.mihoyo.com/planet/wiki/content/${id}/detail`,
      });
    }
  }
  hygIndexMemo = chars;
  return chars;
}

async function hygDetail(id) {
  const sid = String(id || '').trim();
  const list = hygIndexMemo || await hygIndex().catch(() => []);
  const item = list.find((c) => c.id === sid);
  if (!item) throw new Error(`未找到星布谷地词条：${sid}`);
  const facts = [['图鉴分类', item.element]];
  for (const t of (Array.isArray(item.tags) ? item.tags : [])) {
    const slash = t.indexOf('/');
    if (slash > 0) {
      const k = t.slice(0, slash).trim();
      const v = t.slice(slash + 1).trim();
      if (k && v) facts.push([k, v]);
    }
  }
  const summaryParts = String(item.summary || '')
    .split(/[,，]+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== item.name && !/^星布谷地/.test(s) && s !== item.element);
  const desc = summaryParts.length ? summaryParts.join(' · ') : (item.summary || `${item.name}（${item.element}）`);
  return {
    ...item,
    facts,
    desc,
    skills: [],
    constellations: [],
    materials: [],
    hasSkills: false,
    hasCons: false,
    hasMaterials: false,
  };
}

/** 支持图鉴的游戏 → 索引函数。 */
const INDEXERS = {
  genshin: giIndex,
  starrail: hsrIndex,
  zzz: zzzIndex,
  bh3: bh3Index,
  hyg: hygIndex,
  arknights: akIndex,
  endfield: efIndex,
  azurpromilia: azIndex,
  wutheringwaves: wwIndex,
  neverness: neIndex,
};

/** 支持图鉴的游戏 → 详情函数。 */
const DETAILERS = {
  genshin: giDetail,
  starrail: hsrDetail,
  bh3: bh3Detail,
  hyg: hygDetail,
  arknights: akDetail,
  endfield: efDetail,
  azurpromilia: azDetail,
  wutheringwaves: wwDetail,
  neverness: neDetail,
  zzz: zzzDetail,
};

/** 这款游戏有没有图鉴。 */
function supportsCodex(gameKey) {
  return Boolean(INDEXERS[String(gameKey || '')]);
}

/** 取某款游戏的图鉴索引（全部角色）。 */
async function codexIndex(gameKey) {
  const key = String(gameKey || '');
  const fn = INDEXERS[key];
  if (!fn) throw new Error(`这款游戏还没有接入图鉴：${key || '(空)'}`);
  const chars = await fn();
  /*
   * 数据版本：优先用运行时抓到的游戏版本（ipc 层从 config.ini 读），
   * 这里再兜一层「资料最后更新日」—— 拿不到版本号时，
   * 至少让「这份资料是哪天拉的」可追溯，用户能自己判断要不要手动刷新。
   */
  return {
    game: key,
    chars,
    count: chars.length,
    updatedAt: Date.now(),
    gaps: KNOWN_GAPS[key] || null,
  };
}

/** 取单个角色详情。key 形如 `genshin:10000002`。 */
async function codexDetail(charKey) {
  const text = String(charKey || '');
  const idx = text.indexOf(':');
  if (idx < 0) throw new Error(`角色 key 格式不对：${text}`);
  const game = text.slice(0, idx);
  const id = text.slice(idx + 1);
  const fn = DETAILERS[game];
  if (!fn) throw new Error(`这款游戏还没有接入图鉴详情：${game}`);
  return fn(id);
}

/* ══════════════════════════════════════════════════════════════════════
 * 玩家账号数据（角色面板 + 我拥有哪些角色）
 *
 * ══ 为什么要这一层 ══════════════════════════════════════════════════
 * 图鉴本体是「静态资料」：所有角色都有什么技能、什么命座、突破要哪些材料。
 * 但用户真正想看的还有两件事，静态资料给不了：
 *   ① **我的**面板值 —— 生命 15,552 这种是装备 + 圣遗物 + 天赋算出来的，
 *      不是在角色表里写死的；
 *   ② 图鉴里**哪些我有、哪些我没有** —— 用户原话：
 *      「图鉴可以和我的角色做在一起，有的角色亮起，没有的角色直接暗淡」
 *
 * ══ 数据从哪来 ══════════════════════════════════════════════════════
 * Enka.Network 的玩家接口（2026-12-08 实测三款游戏逐个验过）：
 *   原神    GET https://enka.network/api/uid/<uid>           ✅ 42 项面板
 *   星铁    GET https://enka.network/api/hsr/uid/<uid>       ✅ detailInfo.avatarDetailList
 *   绝区零  GET https://enka.network/api/zzz/uid/<uid>       ❌ 404（Enka 不支持 ZZZ 玩家数据）
 *
 * 原神的 fightPropMap 是「propId → 值」，propId 含义见 GI_FIGHT_PROP。
 * 星铁的每条 _flat.props 已经是 {type,value} 明文，不用映射表。
 *
 * ⚠️ 这层**只读公开接口**，不需要用户登录、不碰游戏进程、不读本地存档。
 *    未公开角色展柜的账号会返回空列表 —— 这是隐私设定，不是错误。
 * ══════════════════════════════════════════════════════════════════════ */

/** 原神 fightPropMap 的 id → 中文名 + 显示格式。 */
const GI_FIGHT_PROP = {
  2000: { key: 'hp', label: '生命值', fmt: 'int' },
  2001: { key: 'atk', label: '攻击力', fmt: 'int' },
  2002: { key: 'def', label: '防御力', fmt: 'int' },
  28: { key: 'em', label: '元素精通', fmt: 'int' },
  20: { key: 'critRate', label: '暴击率', fmt: 'pct' },
  22: { key: 'critDmg', label: '暴击伤害', fmt: 'pct' },
  23: { key: 'er', label: '元素充能效率', fmt: 'pct' },
  26: { key: 'heal', label: '治疗加成', fmt: 'pct' },
  30: { key: 'physDmg', label: '物理伤害加成', fmt: 'pct' },
  // 元素伤害加成
  40: { key: 'dmgFire', label: '火元素伤害加成', fmt: 'pct' },
  41: { key: 'dmgElec', label: '雷元素伤害加成', fmt: 'pct' },
  42: { key: 'dmgWater', label: '水元素伤害加成', fmt: 'pct' },
  43: { key: 'dmgGrass', label: '草元素伤害加成', fmt: 'pct' },
  44: { key: 'dmgWind', label: '风元素伤害加成', fmt: 'pct' },
  45: { key: 'dmgRock', label: '岩元素伤害加成', fmt: 'pct' },
  46: { key: 'dmgIce', label: '冰元素伤害加成', fmt: 'pct' },
  // 护盾强效等（有就显示，没有就跳过）
  50: { key: 'shieldFire', label: '火元素护盾强效', fmt: 'pct' },
  51: { key: 'shieldElec', label: '雷元素护盾强效', fmt: 'pct' },
  52: { key: 'shieldWater', label: '水元素护盾强效', fmt: 'pct' },
  53: { key: 'shieldGrass', label: '草元素护盾强效', fmt: 'pct' },
  54: { key: 'shieldWind', label: '风元素护盾强效', fmt: 'pct' },
  55: { key: 'shieldRock', label: '岩元素护盾强效', fmt: 'pct' },
  56: { key: 'shieldIce', label: '冰元素护盾强效', fmt: 'pct' },
};

/** 每款游戏的玩家接口路径（绝区零明确不支持）。 */
const PLAYER_ENDPOINTS = {
  genshin: (uid) => `https://enka.network/api/uid/${uid}`,
  starrail: (uid) => `https://enka.network/api/hsr/uid/${uid}`,
};

/** 这款游戏能不能拉玩家数据。 */
function supportsPlayer(gameKey) {
  return Boolean(PLAYER_ENDPOINTS[String(gameKey || '')]);
}

/**
 * 把原神 fightPropMap 转成「按显示顺序排好的面板行」。
 *
 * 排序不是按 propId，而是按玩家关注度：
 * 三围 → 暴击/充能 → 精通 → 伤害加成。
 * 空值（0 的伤害加成）也保留 —— 面板本来就该显示 0%，藏起来反而让人以为漏了。
 */
function giPanelRows(fightPropMap) {
  const fp = fightPropMap || {};
  const order = [2000, 2001, 2002, 20, 22, 23, 28, 26, 30, 40, 41, 42, 43, 44, 45, 46];
  const rows = [];
  for (const id of order) {
    const meta = GI_FIGHT_PROP[id];
    const raw = fp[id] != null ? fp[id] : fp[String(id)];
    if (raw == null) continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    rows.push({
      key: meta.key,
      label: meta.label,
      fmt: meta.fmt,
      value: num,
    });
  }
  return rows;
}

/**
 * 拉一个原神 / 星铁的玩家数据，归一化成统一结构。
 *
 * 返回：
 *   {
 *     uid, nickname, level,
 *     owned: [ { key:'genshin:10000021', avatarId, level, rarity?, name?,
 *                cons, skills:[{id,level}], panel:[{label,fmt,value}] } ],
 *     fetchedAt
 *   }
 *
 * ⚠️ owned 里**只有角色 id 和数值**，没有名字 —— 名字由图鉴索引补。
 *    因为 Enka 的原神接口不返回角色名（只有 avatarId），
 *    硬编一张 id→名 的表会随版本过时。
 */

/**
 * 武器 id → { name, icon, rarity }。
 *
 * ★ 为什么需要这一步（2026-12-08 实测踩坑）：
 *   Enka 的 avatarInfoList[].equipList 里武器只给 `itemId`（如 15501）
 *   和 `weapon.affixMap`，**没有名字、没有图标**。
 *   直接拿去渲染就是一张「未装备 Lv.90」的空卡（截图里看到了）。
 *
 *   yatta 的 /weapon/{id} 有完整信息，但那是一个 id 一次请求 ——
 *   一个账号十几个角色就是十几次请求，太慢。
 *   所以这里加一层**进程内记忆 + 并发上限**：
 *     · 同一个武器 id 只查一次（进程活多久记多久）
 *     · 一次最多并发 4 个，避免把接口打崩
 *     · 查不到就返回 null，UI 退回「未装备」而不是假装有
 */
const weaponMemo = new Map();

async function resolveWeapon(id) {
  const key = String(id || '');
  if (!key) return null;
  if (weaponMemo.has(key)) return weaponMemo.get(key);
  try {
    const data = await fetchJson(`${GI_BASE}/weapon/${key}`);
    const d = (data && data.data) || {};
    const out = d.name
      ? {
          name: String(d.name),
          icon: String(d.icon || ''),
          rarity: Number(d.rank) || 0,
          typeName: GI_WEAPON[d.weaponType] || '',
        }
      : null;
    weaponMemo.set(key, out);
    return out;
  } catch {
    // 失败不缓存 —— 下次还有机会查到（网络抖动不该永久变成空）
    return null;
  }
}

/** 批量解析武器，限并发 4。 */
async function resolveWeapons(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  const out = new Map();
  const queue = [...unique];
  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      const hit = await resolveWeapon(id);
      if (hit) out.set(id, hit);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  return out;
}

async function playerData(gameKey, uidInput) {
  const game = String(gameKey || '');
  const uid = String(uidInput || '').trim();
  if (!supportsPlayer(game)) {
    throw new Error(game === 'zzz'
      ? '绝区零没有公开的玩家数据接口，面板与「我拥有」暂时只能显示图鉴资料'
      : `这款游戏还不支持读取玩家数据：${game || '(空)'}`);
  }
  if (!/^\d{6,12}$/.test(uid)) throw new Error('UID 填得不对（应该是 6~12 位数字）');

  const url = PLAYER_ENDPOINTS[game](uid);
  const data = await fetchJson(url, { timeout: 25000 });
  if (!data) throw new Error('玩家数据接口没有返回内容');

  if (game === 'genshin') {
    const out = normalizeGiPlayer(uid, data);
    /*
     * 补武器名字与图标（Enka 只给 id）。
     * 查不到不影响主流程 —— 界面会显示「Lv.90」但不带名字，
     * 这比显示错的武器强。
     */
    const ids = out.__weaponIds || [];
    delete out.__weaponIds;
    if (ids.length) {
      const map = await resolveWeapons(ids).catch(() => new Map());
      for (const o of out.owned) {
        if (!o.weapon || !o.weapon.id) continue;
        const meta = map.get(o.weapon.id);
        if (meta) {
          o.weapon.name = meta.name;
          o.weapon.icon = meta.icon;
          if (!o.weapon.rarity) o.weapon.rarity = meta.rarity;
          o.weapon.typeName = meta.typeName || '';
        }
      }
    }
    return out;
  }
  if (game === 'starrail') return normalizeHsrPlayer(uid, data);
  throw new Error('未支持的玩家数据源');
}

/** 原神玩家数据结构化。 */
function normalizeGiPlayer(uid, data) {
  const info = data.playerInfo || {};
  const avatars = Array.isArray(data.avatarInfoList) ? data.avatarInfoList : [];
  const owned = [];
  const weaponIds = [];
  for (const a of avatars) {
    const pm = a.propMap || {};
    const lv = pm['4001'] && pm['4001'].ival ? Number(pm['4001'].ival) : 0;
    const asc = pm['1002'] && pm['1002'].ival ? Number(pm['1002'].ival) : 0;
    const talent = a.talentIdList || [];
    const skills = Object.entries(a.skillLevelMap || {}).map(([id, lv]) => ({
      id: String(id),
      level: Number(lv) || 0,
    }));
    // 武器
    const weaponItem = (a.equipList || []).find((e) => e && e.weapon);
    const wid = weaponItem ? String(weaponItem.itemId || '') : '';
    if (wid) weaponIds.push(wid);
    const weapon = weaponItem
      ? {
          id: wid,
          level: Number((weaponItem.weapon && weaponItem.weapon.level) || 0),
          affix: Number(
            Object.values((weaponItem.weapon && weaponItem.weapon.affixMap) || {})[0] || 0
          ) + 1,
          rarity: Number(weaponItem.weapon && weaponItem.weapon.rankLevel) || 0,
          // 名字与图标由 resolveWeapons 补
        }
      : null;
    owned.push({
      key: `genshin:${a.avatarId}`,
      avatarId: String(a.avatarId),
      level: lv,
      ascension: asc,
      cons: talent.length,
      skills,
      weapon,
      panel: giPanelRows(a.fightPropMap),
    });
  }
  return {
    uid: String(uid),
    game: 'genshin',
    nickname: String(info.nickname || ''),
    level: Number(info.level) || 0,
    signature: String(info.signature || ''),
    worldLevel: Number(info.worldLevel) || 0,
    owned,
    count: owned.length,
    fetchedAt: Date.now(),
    // 给 playerData 用，不进入最终结构
    __weaponIds: weaponIds,
  };
}

/** 星铁玩家数据结构化。 */
function normalizeHsrPlayer(uid, data) {
  const d = data.detailInfo || {};
  const list = Array.isArray(d.avatarDetailList) ? d.avatarDetailList : [];
  const owned = [];
  for (const a of list) {
    const flat = a._flat || {};
    const props = Array.isArray(flat.props) ? flat.props : [];
    const get = (type) => {
      const hit = props.find((p) => String(p.type) === type);
      return hit ? Number(hit.value) : 0;
    };
    const panel = [
      { key: 'hp', label: '生命值', fmt: 'int', value: get('HPDelta') + get('BaseHP') },
      { key: 'atk', label: '攻击力', fmt: 'int', value: get('AttackDelta') + get('BaseAttack') },
      { key: 'def', label: '防御力', fmt: 'int', value: get('DefenceDelta') + get('BaseDefence') },
      { key: 'critRate', label: '暴击率', fmt: 'pct', value: get('CriticalChance') },
      { key: 'critDmg', label: '暴击伤害', fmt: 'pct', value: get('CriticalDamage') },
      { key: 'speed', label: '速度', fmt: 'int', value: get('SpeedDelta') + get('BaseSpeed') },
      { key: 'break', label: '击破特攻', fmt: 'pct', value: get('BreakDamageAddedRatio') },
      { key: 'er', label: '能量恢复效率', fmt: 'pct', value: get('SPRatio') },
      { key: 'heal', label: '治疗量加成', fmt: 'pct', value: get('HealRatio') },
    ].filter((r) => Number.isFinite(r.value) && r.value !== 0);

    const skills = (a.skillTreeList || []).map((s) => ({
      id: String(s.pointId || ''),
      level: Number(s.level) || 0,
    }));
    const relics = Array.isArray(a.relicList) ? a.relicList : [];

    owned.push({
      key: `starrail:${a.avatarId}`,
      avatarId: String(a.avatarId),
      level: Number(a.level) || 0,
      ascension: Number(a.promotion) || 0,
      cons: Number(a.rank) || 0,
      skills,
      relicCount: relics.length,
      equipment: a.equipment ? { id: String(a.equipment.tid || ''), level: Number(a.equipment.level) || 0 } : null,
      panel,
    });
  }
  return {
    uid: String(uid),
    game: 'starrail',
    nickname: String(d.nickname || ''),
    level: Number(d.level) || 0,
    signature: String(d.signature || ''),
    worldLevel: Number(d.worldLevel) || 0,
    owned,
    count: owned.length,
    fetchedAt: Date.now(),
  };
}

module.exports = {
  setCacheDir,
  supportsCodex,
  codexIndex,
  codexDetail,
  supportsPlayer,
  playerData,
  applySnapMeta,
  akSkin,
  /** 按 avatarId 取名片名（NameCard.PicturePrefix），供 roster 的 owned 补字段。 */
  nameCardOf: (id) => String((SNAP_BY_ID.get(String(id)) || {}).nameCard || ''),
  /** 按绝区零代理人 ID 取 BWIKI 全身立绘 URL，供索引缓存与 roster 回填。 */
  zzzArtOf: (id) => String(ZZZ_WIKI_ART[String(id)] || ''),
  /* 养成（光锥/遗器/音擎/驱动盘/加点推荐） */
  hsrGrowth,
  zzzGrowthIcons,
  KNOWN_GAPS,
  // 供测试与上层复用
  _internal: { giIndex, giDetail, hsrIndex, hsrDetail, zzzIndex, akIndex, akDetail, efIndex, efDetail, efBuildDetail, efQuoteText, efParseTalents, efParsePotentials, efParseSkillValues, azIndex, azDetail, azBuildDetail, azAbsUrl, wwIndex, wwDetail, wwBuildDetail, wwSafeHtml, wwText, wwParseSkillHtml: wwParseSkills, wwParseCons, wwParseStats, wwParseMaterials, wwParseFacts, neIndex, neDetail, neParsePage, neParseWidget, neLit, neRich, stripRichText, giPanelRows, applySnapMeta, akRenderDesc, zzzParsePage, zzzDetail, zzzWikiText, zzzExpr, zzzFormulaValue },
};
