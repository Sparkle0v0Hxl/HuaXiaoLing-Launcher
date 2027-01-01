'use strict';

/*
 * 角色图鉴：把三款米哈游游戏的角色数据抓下来、归一成同一套字段。
 *
 * 为什么放在主进程：
 *   1. 要读登录态里的 cookie（渲染进程拿不到明文 cookie）；
 *   2. 一次请求几百 KB，缓存落盘比每次重抓省事；
 *   3. 归一化逻辑（元素中文名、圣遗物主副词条）放在这里，前端只管画。
 *
 * 三款游戏的接口差异（都实测过）：
 *   原神   POST /game_record/app/genshin/api/character/list
 *          → list[]，每条有 base 字段（等级/命座/好感）+ weapon
 *          → 但列表里 **没有圣遗物**，要再打 character/detail（支持批量 ids）
 *   星铁   GET  /game_record/app/hkrpg/api/avatar/info?role_id=&server=&need_wiki=false
 *          → avatar_list[]，一次就带齐光锥、遗器、属性、技能，不需要第二次请求
 *   绝区零 GET  /event/game_record_zzz/api/zzz/index?server=&role_id=
 *          → avatar_list[]（等级/命座/稀有度/阵营/职业/元素）+ buddy_list[]（邦布）
 *          → avatar/info 恒回 -400005「网页异常」，官方没开这个接口，
 *            所以绝区零拿不到音擎和驱动盘，只有基础练度
 */

const fs = require('node:fs');
const path = require('node:path');

const CACHE_FILE = 'roster-cache.json';
/*
 * 缓存版本：归一化输出结构变了就 +1。
 * 不加这个的话，改了字段之后老缓存还会被当成有效数据返回，
 * 界面上就永远是旧样子（踩过一次：补了词条名，缓存里还是旧结构）。
 */
const CACHE_VERSION = 2;
/* 角色数据不像抽卡记录那样每分钟都在变，半小时足够新 */
const TTL = 30 * 60 * 1000;

const GAMES = {
  genshin: {
    key: 'genshin',
    name: '原神',
    listPath: '/game_record/app/genshin/api/character/list',
    listMethod: 'POST',
    detailPath: '/game_record/app/genshin/api/character/detail',
    /* 原神列表不含圣遗物，详情必须单独请求 */
    needsDetail: true,
  },
  starrail: {
    key: 'starrail',
    name: '崩坏：星穹铁道',
    listPath: '/game_record/app/hkrpg/api/avatar/info',
    listMethod: 'GET',
    detailPath: '',
    needsDetail: false,
  },
  zzz: {
    key: 'zzz',
    name: '绝区零',
    listPath: '/event/game_record_zzz/api/zzz/avatar/basic',
    listMethod: 'GET',
    detailPath: '',
    needsDetail: false,
  },
  bh3: {
    key: 'bh3',
    name: '崩坏3',
    listPath: '/game_record/app/honkai3rd/api/characters',
    listMethod: 'GET',
    detailPath: '',
    needsDetail: false,
  },
};

const ELEMENT_CN = {
  /* 原神 */
  Cryo: '冰',
  Hydro: '水',
  Pyro: '火',
  Electro: '雷',
  Anemo: '风',
  Geo: '岩',
  Dendro: '草',
  /* 星铁 */
  ice: '冰',
  fire: '火',
  wind: '风',
  lightning: '雷',
  physical: '物理',
  quantum: '量子',
  imaginary: '虚数',
};

/* 绝区零的属性是数字枚举，202=冰 是拿艾莲（冰属性）实测对上的 */
const ZZZ_ELEMENT_CN = {
  200: '物理',
  201: '火',
  202: '冰',
  203: '电',
  204: '风',
  205: '以太',
};

const ZZZ_PROFESSION_CN = {
  1: '强攻',
  2: '击破',
  3: '支援',
  4: '防护',
  5: '异常',
  6: '命破',
};

/*
 * 原神圣遗物 / 武器的词条 id → 中文名。
 * 数字来自游戏内 FIGHT_PROP_* 枚举，对照实测数据逐条核过。
 */
const GENSHIN_PROP_CN = {
  1: '基础生命值',
  2: '生命值',
  3: '生命值',
  4: '基础攻击力',
  5: '攻击力',
  6: '攻击力',
  7: '基础防御力',
  8: '防御力',
  9: '防御力',
  20: '暴击率',
  22: '暴击伤害',
  23: '元素充能效率',
  26: '治疗加成',
  27: '受治疗加成',
  28: '元素精通',
  30: '物理伤害加成',
  40: '火元素伤害加成',
  41: '雷元素伤害加成',
  42: '水元素伤害加成',
  43: '草元素伤害加成',
  44: '风元素伤害加成',
  45: '岩元素伤害加成',
  46: '冰元素伤害加成',
  /*
   * ★ 2000 系列（2026-12-08 实测补充）。
   *   官方 selected_properties 用的是这套 id，不是 1~9：
   *     2000 生命值 / 2001 攻击力 / 2002 防御力
   *   之前只写了小号，导致面板十行全是空标签，只有数字。
   */
  2000: '生命值',
  2001: '攻击力',
  2002: '防御力',
  2003: '元素精通',
  2004: '暴击率',
  2005: '暴击伤害',
  2006: '元素充能效率',
  2007: '治疗加成',
  2008: '受治疗加成',
  2009: '物理伤害加成',
  2010: '火元素伤害加成',
  2011: '雷元素伤害加成',
  2012: '水元素伤害加成',
  2013: '草元素伤害加成',
  2014: '风元素伤害加成',
  2015: '岩元素伤害加成',
  2016: '冰元素伤害加成',
};

/*
 * 星铁命途 → 中文。
 *
 * 官方 `base_type` 是**数字**（实测白露 = 7，白露是丰饶），
 * 不是 Warrior/Rogue 这种英文名 —— 一开始按英文写表，结果 pathName 变成 "7"。
 * 键一律用数字，另留英文键做兼容（别的渠道偶尔给英文）。
 */
const STARRAIL_PATH_CN = {
  1: '毁灭',
  2: '巡猎',
  3: '智识',
  4: '同谐',
  5: '虚无',
  6: '存护',
  7: '丰饶',
  8: '记忆',
  /* ★ 2026-12-08 补：9 = Elation（欢愉）。漏了这一条，火花/银枝这类角色
   *   的 pathName 会原样显示成「9」，界面上就出现「火花 · 9」这种怪值。 */
  9: '欢愉',
  Warrior: '毁灭',
  Rogue: '巡猎',
  Mage: '智识',
  Shaman: '同谐',
  Warlock: '虚无',
  Knight: '存护',
  Priest: '丰饶',
  Memory: '记忆',
};

/* 星铁的遗器部位 1..6（内圈两个是位面球 / 连结绳，跟外圈四件不是一套说法） */
const STARRAIL_POS_CN = {
  1: '头部',
  2: '手部',
  3: '躯干',
  4: '脚部',
  5: '位面球',
  6: '连结绳',
};

/* 原神的命座叫「命之座」，星铁叫「星魂」，绝区零叫「影画」 */
const RANK_LABEL = {
  genshin: '命座',
  starrail: '星魂',
  zzz: '影画',
};

/*
 * 剥掉官方描述里的富文本标记。
 *
 * 米游社的 desc / effect 里混着三种东西：
 *   <color=#FFD780FF>普通攻击</color>   行内高亮
 *   {LINK#123456}某些名词{/LINK}       术语跳转
 *   字面量反斜杠 + n                     换行
 * 直接塞进 title 属性会看到一堆尖括号，所以统一清掉。
 */
function stripRichText(text) {
  return String(text || '')
    .replace(/<color=[^>]*>/gi, '')
    .replace(/<\/color>/gi, '')
    .replace(/\{LINK#[^}]*\}/gi, '')
    .replace(/\{\/LINK\}/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cachePath(userData) {
  return path.join(userData, CACHE_FILE);
}

/** 缓存区分登录账号；同一账号重新登录仍复用，彼此凭据隔离。 */
function cacheIdentity(options) {
  const providerId = options.providerId || 'miyoushe';
  if (options.accountId) {
    return providerId + '|id:' + options.accountId;
  }
  return providerId + '|legacy';
}
function cacheKeyOf(game, uid, options = {}) {
  const identity = cacheIdentity(options);
  return identity === 'miyoushe|legacy' ? `${game}:${uid}` : `${game}:${uid}|${identity}`;
}
function removeCacheForAccount(userData, providerId, accountId) {
  if (!accountId) return 0;
  const cache = readCache(userData);
  const prefix = '|' + providerId + '|id:' + accountId;
  let count = 0;
  for (const key of Object.keys(cache)) {
    if (key.endsWith(prefix)) { delete cache[key]; count += 1; }
  }
  if (count) writeCache(userData, cache);
  return count;
}
function readCache(userData) {
  try {
    const raw = fs.readFileSync(cachePath(userData), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeCache(userData, cache) {
  try {
    fs.writeFileSync(cachePath(userData), JSON.stringify(cache), 'utf8');
  } catch {
    /* 缓存写不进去不影响功能，下次重抓而已 */
  }
}

/* ---------- 归一化 ---------- */

function normGenshin(item) {
  const base = item.base || item;
  const weapon = item.weapon || base.weapon || null;
  return {
    id: base.id,
    name: base.name || '',
    icon: base.icon || base.image || '',
    image: base.image || '',
    rarity: base.rarity || 0,
    level: base.level || 0,
    element: base.element || '',
    elementName: ELEMENT_CN[base.element] || base.element || '',
    rank: base.actived_constellation_num || 0,
    fetter: base.fetter || 0,
    weapon: weapon
      ? {
          name: weapon.name || '',
          icon: weapon.icon || '',
          rarity: weapon.rarity || 0,
          level: weapon.level || 0,
          refine: weapon.affix_level || 0,
          typeName: weapon.type_name || '',
          desc: String(weapon.desc || '').replace(/<[^>]+>/g, '').trim(),
          main: weapon.main_property
            ? {
                type: weapon.main_property.property_type,
                name: GENSHIN_PROP_CN[weapon.main_property.property_type] || '',
                value: weapon.main_property.final,
              }
            : null,
          sub: weapon.sub_property
            ? {
                type: weapon.sub_property.property_type,
                name: GENSHIN_PROP_CN[weapon.sub_property.property_type] || '',
                value: weapon.sub_property.final,
              }
            : null,
        }
      : null,
    relics: (item.relics || []).map((relic) => ({
      name: relic.name || '',
      icon: relic.icon || '',
      rarity: relic.rarity || 0,
      level: relic.level || 0,
      pos: relic.pos || 0,
      posName: relic.pos_name || '',
      set: relic.set ? relic.set.name : '',
      main: relic.main_property
        ? {
            type: relic.main_property.property_type,
            name: GENSHIN_PROP_CN[relic.main_property.property_type] || '',
            value: relic.main_property.value,
          }
        : null,
      subs: (relic.sub_property_list || []).map((sub) => ({
        type: sub.property_type,
        name: GENSHIN_PROP_CN[sub.property_type] || '',
        value: sub.value,
        /* 2026-12-18：强化次数（胡桃 EnhancedCount = times + 1）——官方接口本来带，
           之前归一化丢了。带上它，我的角色圣遗物卡才能画胡桃那个小圆圈数字。 */
        times: Number(sub.times) || 0,
      })),
    })),
    properties: (item.selected_properties || []).map((prop) => ({
      /*
       * ★ 2026-12-08 修：原来只读 prop.property_name，
       *   但米游社这个接口**根本不返回 property_name**（实测全是空串），
       *   真实字段是 property_type（数字），要查 GENSHIN_PROP_CN 翻译。
       *   表现为面板十行全是空白标签，只有右边一串数字。
       */
      type: prop.property_type,
      name: prop.property_name || GENSHIN_PROP_CN[prop.property_type] || '',
      value: prop.final || '',
      /* 官方给了 基础/加成/最终 三段，照抄给前端做「基础 + 加成」 */
      base: prop.base || '',
      add: prop.add || '',
    })),
    /*
     * ★ 2026-12-08：技能 / 命座 / 突破材料改从**官方 character/detail** 取。
     *
     * 之前这三样走 yatta（gi.yatta.moe），但实测该接口的 avatar/{id} 已经
     * 只剩基础字段（id/rank/name/element/weaponType/region/.../upgrade/items），
     * **talent 和 constellation 两个字段整个被去掉了** ——
     * 所以详情页永远没有技能和命座，只剩一行突破材料，右侧一大片空白。
     *
     * 官方详情本身就带 skills[]（含 icon/level/name/desc）
     * 和 constellations[]（含 id/name/icon/effect），字段还更权威。
     */
    skills: (item.skills || []).map((skill) => ({
      id: String(skill.skill_id || ''),
      name: skill.name || '',
      level: Number(skill.level) || 0,
      icon: skill.icon || '',
      desc: stripRichText(skill.desc || ''),
      unlocked: skill.is_unlock !== false,
    })),
    constellations: (item.constellations || []).map((c, i) => ({
      level: i + 1,
      name: c.name || '',
      icon: c.icon || '',
      desc: stripRichText(c.effect || ''),
    })),
    hasDetail: Array.isArray(item.relics) && item.relics.length > 0,
  };
}

function normStarrail(item, propMap) {
  const equip = item.equip || null;
  const nameOf = (type) => (propMap && propMap[type]) || '';
  return {
    id: item.id,
    name: item.name || '',
    icon: item.icon || '',
    image: item.image || '',
    rarity: item.rarity || 0,
    level: item.level || 0,
    element: item.element || '',
    elementName: ELEMENT_CN[item.element] || item.element || '',
    /*
     * 命途 / 定位。星铁的 avatar 带 base_type（存护/丰饶/巡猎/毁灭/智识/同谐/虚无/记忆），
     * 这是**官方字段**，不是我们推的。配队推荐要用它做「输出 / 生存 / 辅助」归类，
     * 所以必须原样透出去，不能让前端瞎猜。
     */
    pathName: STARRAIL_PATH_CN[item.base_type] || String(item.base_type || ''),
    rank: item.rank || 0,
    fetter: 0,
    weapon: equip
      ? {
          name: equip.name || '',
          icon: equip.icon || '',
          rarity: equip.rarity || 0,
          level: equip.level || 0,
          refine: equip.rank || 0,
          typeName: '光锥',
          desc: String(equip.desc || '').replace(/<[^>]+>/g, '').trim(),
          main: null,
          sub: null,
        }
      : null,
    /* 星铁的遗器和内圈饰品是两个字段，合并展示 */
    relics: [...(item.relics || []), ...(item.ornaments || [])].map((relic) => ({
      name: relic.name || '',
      icon: relic.icon || '',
      rarity: relic.rarity || 0,
      level: relic.level || 0,
      pos: relic.pos || 0,
      posName: STARRAIL_POS_CN[relic.pos] || (relic.pos ? `部位 ${relic.pos}` : ''),
      set: (relic.set && relic.set.name) || (relic.name && relic.name.includes('的') ? relic.name.split('的')[0] : ''),
      main: relic.main_property
        ? {
            type: relic.main_property.property_type,
            name: nameOf(relic.main_property.property_type),
            value: relic.main_property.value,
          }
        : null,
      subs: (relic.properties || []).map((prop) => ({
        type: prop.property_type,
        name: nameOf(prop.property_type),
        value: prop.value,
      })),
    })),
    /*
     * ★ 2026-12-08 修：星铁的 properties 里**没有 property_name**，
     *   只有 property_type（数字）。上一版直接读 property_name，
     *   结果面板十行全是「空标签 + 数字」，详情页看起来像没做完。
     *   真名在同一个响应顶层的 property_info（56 条词条字典）里，
     *   fetchList 已经把它翻成 propMap 传进来了，这里查表即可。
     */
    properties: (item.properties || []).map((prop) => ({
      type: prop.property_type,
      name: nameOf(prop.property_type),
      value: prop.final || '',
      base: prop.base || '',
      add: prop.add || '',
    })),
    /*
     * 星铁技能同理：
     *   - 名字是 skill_stages[0].name（技能名），不在 skill.name
     *   - 图标是 item_url，不在 skill.icon
     *   - unit 是「普攻 / 战技 / 终结技 / 天赋 / 秘技」这类分类，在 remake
     */
    skills: (item.skills || []).map((skill) => {
      const stage = Array.isArray(skill.skill_stages) ? skill.skill_stages[0] || {} : {};
      return {
        id: String(skill.point_id || ''),
        name: stage.name || skill.remake || '',
        level: Number(skill.level) || 0,
        icon: skill.item_url || stage.item_url || '',
        desc: stripRichText(stage.desc || ''),
        category: skill.remake || '',
        unlocked: skill.is_activated !== false,
      };
    }),
    /*
     * 星铁星魂（命座）：接口的 ranks 是 { id: {name, desc, icon, rank} }。
     * 之前完全没输出，所以详情页那行「命座」一直不出现。
     */
    constellations: Object.values(item.ranks || {})
      .filter((r) => r && r.name)
      .map((r, i) => ({
        level: Number(r.rank) || i + 1,
        name: r.name || '',
        icon: r.icon || '',
        desc: stripRichText(r.desc || ''),
      }))
      .sort((a, b) => a.level - b.level),
    hasDetail: true,
  };
}

function normZzz(item) {
  return {
    id: item.id,
    name: item.full_name_mi18n || item.name_mi18n || '',
    icon: item.role_square_url || item.group_icon_path || '',
    image: item.role_vertical_painting_url || item.full_avatar_url || item.hollow_icon_path || '',
    rarity: item.rarity === 'S' ? 5 : item.rarity === 'A' ? 4 : 3,
    level: item.level || 0,
    element: String(item.element_type || ''),
    elementName: ZZZ_ELEMENT_CN[item.element_type] || '',
    rank: item.rank || 0,
    fetter: 0,
    /* 绝区零的音擎 / 驱动盘接口没开，这两个字段恒空 */
    weapon: null,
    relics: [],
    properties: [],
    skills: [],
    hasDetail: false,
    camp: item.camp_name_mi18n || '',
    profession: ZZZ_PROFESSION_CN[item.avatar_profession] || '',
    shortName: item.name_mi18n || '',
  };
}

const BH3_ATTR_CN = {
  1: '生物', 2: '异能', 3: '机械', 4: '量子', 5: '虚数', 6: '星尘',
};
const BH3_RANK_CN = {
  1: 'B', 2: 'A', 3: 'S', 4: 'SS', 5: 'SSS',
};
const BH3_STIG_POS = ['上位', '中位', '下位'];

function normBh3(item) {
  const wrap = (item && item.character) ? item.character : (item || {});
  const av = wrap.avatar || wrap;
  if (!av || !av.id) return null;
  const star = Number(av.star) || 0;
  const rarity = star >= 3 ? 5 : (star === 2 ? 4 : 3);
  const w = wrap.weapon || null;
  const weapon = w && w.name ? {
    id: String(w.id || ''),
    name: String(w.name || ''),
    icon: String(w.icon || ''),
    level: Number(w.level) || 1,
    rarity: Number(w.rarity) || Number(w.max_rarity) || 5,
    refine: 1,
  } : null;
  const stigs = Array.isArray(wrap.stigmatas) ? wrap.stigmatas : [];
  const relics = stigs.filter((s) => s && s.name).map((s, idx) => ({
    id: String(s.id || ''),
    name: String(s.name || ''),
    icon: String(s.icon || ''),
    level: Number(s.level) || 0,
    rarity: Number(s.rarity) || 5,
    posName: BH3_STIG_POS[idx] || `圣痕 ${idx + 1}`,
    set: '',
    subs: [],
  }));
  return {
    id: String(av.id),
    name: String(av.name || ''),
    icon: String(av.icon || ''),
    splash: String(av.image || av.avatar_background_path || av.icon || ''),
    rarity,
    level: Number(av.level) || 1,
    element: BH3_ATTR_CN[Number(av.attribute)] || '',
    rank: star,
    rankLabel: BH3_RANK_CN[star] || (star >= 3 ? 'S' : 'A'),
    weapon,
    relics,
    properties: [],
    skills: [],
    hasDetail: Boolean(weapon || relics.length),
  };
}

function normOne(game, item, propMap) {
  if (game === 'genshin') return normGenshin(item);
  if (game === 'starrail') return normStarrail(item, propMap);
  if (game === 'zzz') return normZzz(item);
  if (game === 'bh3') return normBh3(item);
  return null;
}

/*
 * ★ 2026-12-19：绝区零角色详情（音擎 / 驱动盘 / 面板 / 官方评分）。
 *
 * /avatar/info?id_list[]=<id> 返回 avatar_list[0]，字段：
 *   weapon           音擎：name/icon/level/rarity/main_properties/properties/talent_*
 *   equip[]          驱动盘（6 件）：name/icon/level/rarity/equip_suit/main_properties/properties
 *   properties[]     面板：property_name/base/add/final
 *   equip_plan_info  官方评分：equip_rating/equip_rating_score/valid_property_cnt
 * 词条里 valid=true 表示命中有效词条，level 是强化档位，add 是强化次数。
 *
 * 归一化成前端 zzzEquipBlock 直接能画的结构（不复用原神圣遗物那套，
 * 因为驱动盘是 6 件、词条体系与评分口径都不同）。
 */
function normZzzDetail(item) {
  const a = item || {};
  const mapProp = (p) => ({
    name: String(p.property_name || ''),
    value: String(p.base ?? p.final ?? ''),
    valid: p.valid === true,
    level: Number(p.level) || 0,
    add: Number(p.add) || 0,
    id: Number(p.property_id) || 0,
  });
  const weapon = a.weapon ? {
    name: String(a.weapon.name || ''),
    icon: String(a.weapon.icon || ''),
    level: Number(a.weapon.level) || 0,
    star: Number(a.weapon.star) || 0,
    rarity: String(a.weapon.rarity || ''),
    desc: String(a.weapon.desc || '').replace(/<[^>]+>/g, '').trim(),
    main: (Array.isArray(a.weapon.main_properties) ? a.weapon.main_properties : []).map(mapProp),
    subs: (Array.isArray(a.weapon.properties) ? a.weapon.properties : []).map(mapProp),
    talent: {
      title: String(a.weapon.talent_title || ''),
      content: String(a.weapon.talent_content || '').replace(/<[^>]+>/g, '').trim(),
    },
  } : null;
  const relics = (Array.isArray(a.equip) ? a.equip : []).map((e) => ({
    name: String(e.name || ''),
    icon: String(e.icon || ''),
    level: Number(e.level) || 0,
    rarity: String(e.rarity || ''),
    set: String((e.equip_suit && e.equip_suit.name) || ''),
    main: (Array.isArray(e.main_properties) ? e.main_properties : []).map(mapProp),
    subs: (Array.isArray(e.properties) ? e.properties : []).map(mapProp),
  }));
  const panel = (Array.isArray(a.properties) ? a.properties : []).map((p) => ({
    label: String(p.property_name || ''),
    value: String(p.final ?? p.base ?? ''),
  }));
  const ZZZ_SKILL_CN = { 0: '普攻', 1: '闪避', 2: '支援', 3: '特殊技', 5: '核心技', 6: '连携技' };
  const skills = (Array.isArray(a.skills) ? a.skills : []).map((s) => {
    const first = Array.isArray(s.items) && s.items[0] ? s.items[0] : {};
    return {
      type: Number(s.skill_type),
      name: ZZZ_SKILL_CN[s.skill_type] || String(first.title || ''),
      level: Number(s.level) || 0,
    };
  }).filter((s) => s.level > 0);
  const painting = String(a.role_vertical_painting_url || a.full_avatar_url || '');
  const plan = a.equip_plan_info || {};
  const score = {
    rating: String(plan.equip_rating || ''),
    ratingScore: Number(plan.equip_rating_score) || 0,
    validCnt: Number(plan.valid_property_cnt) || 0,
  };
  return { weapon, relics, panel, skills, painting, score };
}

/* ---------- 请求 ---------- */

/*
 * 统一走 miyoushe.fetchRecord：它会补 DS 签名、设备指纹和 x-rpc 头，
 * 自己拼请求很容易被风控挡成 5003。
 */
async function callRecord(miyoushe, cookie, providerId, game, api, method, body) {
  const data = await miyoushe.fetchRecord(api, cookie, providerId, {
    referer: 'record',
    method,
    body,
  });
  return data || {};
}

async function fetchList(miyoushe, { game, uid, server, cookie, providerId }) {
  const def = GAMES[game];
  if (!def) throw new Error('不认识的游戏：' + game);
  if (def.listMethod === 'POST') {
    const api = def.listPath;
    const data = await callRecord(miyoushe, cookie, providerId, game, api, 'POST', {
      server,
      role_id: String(uid),
    });
    return { items: Array.isArray(data.list) ? data.list : [], propMap: {} };
  }
  const api = game === 'bh3'
    ? `${def.listPath}?role_id=${encodeURIComponent(uid)}&server=${encodeURIComponent(server)}`
    : `${def.listPath}?role_id=${encodeURIComponent(uid)}&server=${encodeURIComponent(server)}&need_wiki=false`;
  const data = await callRecord(miyoushe, cookie, providerId, game, api, 'GET');
  if (game === 'bh3') {
    return { items: Array.isArray(data.characters) ? data.characters : [], propMap: {} };
  }
  /*
   * 星铁的 avatar/info 顺带回了 property_info（56 条词条定义），
   * 拿它把遗器里那些数字 type 翻成名字，比在代码里抄一张表可靠。
   */
  const propMap = {};
  if (game === 'starrail' && data.property_info && typeof data.property_info === 'object') {
    for (const entry of Object.values(data.property_info)) {
      if (entry && entry.property_type && entry.name) propMap[entry.property_type] = entry.name;
    }
  }
  return {
    items: Array.isArray(data.avatar_list) ? data.avatar_list : [],
    propMap,
  };
}

/* 原神专有：一次最多传一批 ids 拿详情（含圣遗物） */
async function fetchGenshinDetail(miyoushe, { uid, server, cookie, providerId, ids }) {
  if (!ids.length) return {};
  const data = await callRecord(
    miyoushe,
    cookie,
    providerId,
    'genshin',
    '/game_record/app/genshin/api/character/detail',
    'POST',
    { server, role_id: String(uid), character_ids: ids },
  );
  const map = {};
  for (const item of data.list || []) {
    const base = item.base || {};
    if (base.id) map[base.id] = item;
  }
  return map;
}

/* ---------- 对外 ---------- */

/*
 * 拉整份图鉴。
 * options: { userData, game, uid, server, providerId, cookie, force }
 * 返回 { ok, game, uid, server, characters[], buddies[], updatedAt, fromCache }
 */
async function loadRoster(miyoushe, options) {
  const { userData, game, uid, server, providerId = 'miyoushe', accountId = '', cookie, force = false } = options;
  if (!GAMES[game]) return { ok: false, error: '不认识的游戏：' + game };
  if (!uid) return { ok: false, error: '缺少 UID' };
  if (!cookie) return { ok: false, error: '这个游戏还没登录，先去账号中心登录米游社' };

  const cache = readCache(userData);
  const key = cacheKeyOf(game, uid, { providerId, accountId, cookie });
  const hit = cache[key];
  if (!force && hit && hit.version === CACHE_VERSION && Date.now() - Number(hit.updatedAt || 0) < TTL) {
    return { ...hit, ok: true, fromCache: true };
  }

  try {
    const fetched = await fetchList(miyoushe, { game, uid, server, cookie, providerId });
    const raw = fetched.items;
    const propMap = fetched.propMap;

    /*
     * 原神的圣遗物只能靠详情接口拿。一次请求带上所有 5 星角色的 id
     * （96 个角色里五星只有十几个，其余四星角色本来也没什么人练），
     * 既不漏主力，也不会把请求撑爆。
     */
    let detailMap = {};
    if (game === 'genshin') {
      const ids = raw
        .filter((item) => {
          const base = item.base || item;
          return (base.rarity || 0) === 5 || (base.level || 0) >= 70;
        })
        .map((item) => (item.base || item).id)
        .filter(Boolean);
      if (ids.length) {
        detailMap = await fetchGenshinDetail(miyoushe, { uid, server, cookie, providerId, ids }).catch(() => ({}));
      }
    }

    const characters = raw
      .map((item) => {
        const base = item.base || item;
        const merged = detailMap[base.id] ? { ...item, ...detailMap[base.id] } : item;
        return normOne(game, merged, propMap);
      })
      .filter(Boolean)
      .sort((a, b) => b.rarity - a.rarity || b.level - a.level || String(a.name).localeCompare(String(b.name)));

    const payload = {
      ok: true,
      version: CACHE_VERSION,
      game,
      uid: String(uid),
      server,
      characters,
      updatedAt: Date.now(),
      fromCache: false,
      accountId: accountId ? String(accountId) : '',
      providerId,
    };
    cache[key] = payload;
    writeCache(userData, cache);
    return payload;
  } catch (error) {
    /* 网络抖动时宁可给旧数据，也不要让界面空着 */
    if (hit && hit.version === CACHE_VERSION) {
      return { ...hit, ok: true, fromCache: true, stale: true, error: String(error && error.message) };
    }
    return { ok: false, error: String((error && error.message) || error) };
  }
}

/* 单个角色的详情：原神（圣遗物）/ 绝区零（音擎+驱动盘）都走这里 */
async function loadCharacterDetail(miyoushe, options) {
  const { game, uid, server, providerId = 'miyoushe', cookie, characterId } = options;
  if (!cookie) return { ok: false, error: '这个游戏还没登录' };

  /* 绝区零：一次只查一个 id（多个会报 -400005），按需加载不触发风控 */
  if (game === 'zzz') {
    if (!characterId) return { ok: false, error: '缺少角色 id' };
    try {
      const infoApi = `/event/game_record_zzz/api/zzz/avatar/info?id_list[]=${encodeURIComponent(String(characterId))}&server=${encodeURIComponent(server)}&role_id=${encodeURIComponent(uid)}`;
      const d = await callRecord(miyoushe, cookie, providerId, game, infoApi, 'GET');
      const a = Array.isArray(d && d.avatar_list) ? d.avatar_list.find((x) => String(x && x.id) === String(characterId)) || d.avatar_list[0] : null;
      if (!a) return { ok: false, error: '没取到这个角色的详情' };
      const detail = normZzzDetail(a);
      return { ok: true, character: { ...normZzz(a), ...detail }, game: 'zzz' };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  if (game !== 'genshin') return { ok: false, error: '这个游戏不需要单独取详情' };
  try {
    const map = await fetchGenshinDetail(miyoushe, { uid, server, cookie, providerId, ids: [characterId] });
    const item = map[characterId];
    if (!item) return { ok: false, error: '没取到这个角色的详情' };
    return { ok: true, character: normGenshin(item) };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

module.exports = {
  GAMES,
  ELEMENT_CN,
  ZZZ_ELEMENT_CN,
  ZZZ_PROFESSION_CN,
  RANK_LABEL,
  GENSHIN_PROP_CN,
  STARRAIL_POS_CN,
  CACHE_FILE,
  CACHE_VERSION,
  TTL,
  cachePath,
  loadRoster,
  loadCharacterDetail,
  cacheKeyOf,
  cacheIdentity,
  removeCacheForAccount,
  normOne,
  normGenshin,
  normStarrail,
  normZzz,
};
