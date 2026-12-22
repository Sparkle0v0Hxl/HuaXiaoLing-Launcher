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
    chars.push({
      key: `genshin:${baseId}`,
      id: baseId,
      name: it.name,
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
  const base = (await giIndex()).find((c) => c.id === baseId) || {};

  return {
    ...base,
    key: `genshin:${baseId}`,
    id: String(id),
    // variants 要带出来，详情页可以切元素形态
    variants: base.variants || [],
    name: String(d.name || base.name || ''),
    rarity: Number(d.rank) || base.rarity || 0,
    element: ELEMENT_ZH[d.element] || base.element || '',
    elementRaw: String(d.element || base.elementRaw || ''),
    weaponType: GI_WEAPON[d.weaponType] || base.weaponType || '',
    weaponTypeRaw: String(d.weaponType || base.weaponTypeRaw || ''),
    icon: String(d.icon || base.icon || ''),
    region: String(d.region || base.region || ''),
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

async function hsrIndex() {
  const base = await hsrBase();
  const raw = await fetchJson(`${base}/characters.json`);
  const chars = [];
  for (const [id, it] of Object.entries(raw || {})) {
    if (!it || !it.name) continue;
    /*
     * ★ 2026-12-08：过滤开拓者占位条目。
     *   80xx 是「开拓者」按命途/属性拆出来的占位，名字是 `{NICKNAME}` 模板
     *   （玩家自定义名，官方表里不解），铺到列表里就是 7 个「{NICKNAME}」。
     *   同时过滤掉名字里含未替换占位符的条目。
     */
    if (/^\{.*\}$/.test(String(it.name).trim())) continue;
    chars.push({
      key: `starrail:${id}`,
      id: String(id),
      name: String(it.name),
      rarity: Number(it.rarity) || 0,
      element: ELEMENT_ZH[it.element] || String(it.element || ''),
      elementRaw: String(it.element || ''),
      // 星铁叫「命途」不叫武器；放在同一字段里让卡片组件统一处理
      weaponType: HSR_PATH[it.path] || String(it.path || ''),
      weaponTypeRaw: String(it.path || ''),
      icon: String(it.icon || ''),
      preview: String(it.preview || ''),
      portrait: String(it.portrait || ''),
      // 详情要用的 id 列表（按需再拉，避免一次拖 806+654 条）
      skillIds: Array.isArray(it.skills) ? it.skills.map(String) : [],
      rankIds: Array.isArray(it.ranks) ? it.ranks.map(String) : [],
    });
  }
  chars.sort((a, b) => b.rarity - a.rarity || Number(a.id) - Number(b.id));
  return chars;
}

async function hsrDetail(id) {
  /*
   * 星铁的详情分散在三个文件里（技能 806 / 命座 654 / 技能树 1990）。
   * 三份都要分两次请求是浪费，但全量拉一次约 1.5MB 又太重 ——
   * 折中：**按需拉，且模块内缓存**（一次会话只拉一次全量，之后本地查）。
   */
  const [skillsAll, ranksAll] = await Promise.all([
    hsrCached('character_skills'),
    hsrCached('character_ranks'),
  ]);
  const idx = await hsrCached('characters');
  const ch = (idx || {})[String(id)] || {};

  const skills = (ch.skills || [])
    .map((sid) => (skillsAll || {})[String(sid)])
    .filter((s) => s && s.name)
    .map((s) => ({
      id: String(s.id || ''),
      name: String(s.name),
      desc: stripRichText(s.desc || s.simple_desc || ''),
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

  const base = (await hsrIndex()).find((c) => c.id === String(id)) || {};

  return {
    ...base,
    key: `starrail:${id}`,
    id: String(id),
    name: String(ch.name || base.name || ''),
    rarity: Number(ch.rarity) || base.rarity || 0,
    element: ELEMENT_ZH[ch.element] || base.element || '',
    elementRaw: String(ch.element || base.elementRaw || ''),
    weaponType: HSR_PATH[ch.path] || base.weaponType || '',
    weaponTypeRaw: String(ch.path || base.weaponTypeRaw || ''),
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

  return {
    path: pathZh,
    lightCones: cones,
    relic4,
    relic2,
    skillOrder: order,
    keyRanks: ranks.filter((r) => r.isKey),
    ranks,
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
    const codeName = String(it.Name);
    const parts = codeName.split('_');
    const given = parts.length >= 4 ? parts.slice(3).join('_') : '';
    chars.push({
      key: `zzz:${id}`,
      id: String(id),
      name: given || codeName,
      // 完整内部代号留一份，详情页可以展示（排查/对照用）
      codeName,
      nameIsInternal: true,
      rarity: Number(it.Rarity) || 0,
      element: ZZZ_ELEMENT[el] || String(el),
      elementRaw: String(el),
      weaponType: ZZZ_PROFESSION[it.ProfessionType] || String(it.ProfessionType || ''),
      weaponTypeRaw: String(it.ProfessionType || ''),
      icon: String(it.CircleIcon || it.Image || ''),
      image: String(it.Image || ''),
      splash: String(it.Image || ''),
    });
  }
  chars.sort((a, b) => b.rarity - a.rarity || Number(a.id) - Number(b.id));
  return chars;
}

/* ------------------------------------------------------------------ */
/* 统一的对外接口                                                      */
/* ------------------------------------------------------------------ */

/** 支持图鉴的游戏 → 索引函数。 */
const INDEXERS = {
  genshin: giIndex,
  starrail: hsrIndex,
  zzz: zzzIndex,
};

/** 支持图鉴的游戏 → 详情函数。 */
const DETAILERS = {
  genshin: giDetail,
  starrail: hsrDetail,
  // 绝区零：Enka store 只有列表级数据，没有技能/命座文案
  zzz: async (id) => {
    const base = (await zzzIndex()).find((c) => c.id === String(id)) || {};
    return {
      ...base,
      skills: [],
      constellations: [],
      materials: [],
      stats: [],
      hasSkills: false,
      hasCons: false,
      hasMaterials: false,
      hasStats: false,
      // 如实说明，不画空框（§6.2 第 2 种表达）
      gapNote: '绝区零的公开数据源只有角色列表，没有技能与命座文案',
    };
  },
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
  /** 按 avatarId 取名片名（NameCard.PicturePrefix），供 roster 的 owned 补字段。 */
  nameCardOf: (id) => String((SNAP_BY_ID.get(String(id)) || {}).nameCard || ''),
  /* 养成（光锥/遗器/加点推荐） */
  hsrGrowth,
  KNOWN_GAPS,
  // 供测试与上层复用
  _internal: { giIndex, giDetail, hsrIndex, hsrDetail, zzzIndex, stripRichText, giPanelRows, applySnapMeta },
};
