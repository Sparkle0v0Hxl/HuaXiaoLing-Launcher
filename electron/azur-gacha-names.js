'use strict';

/*
 * 蓝色星原：旅谣 —— 抽卡记录物品字典（item_type:item_id → 中文名 / 星级）。
 *
 * 数据来源（2026-12-21 拉取，两源交叉核对）：
 *   · BWIKI 灵子图鉴 SMW（[[分类:灵子]]，75 条）与角色图鉴（[[分类:角色]]，24 条）；
 *   · 社区工具 AP-Url（github.com/33kurumi/AP-Url）内置客户端表 data/templates/mappings.json。
 *   灵子 75 条两源零差异；角色 23 条一致，BWIKI 另列「洛卿」「源千代」，AP-Url 另列
 *   「星临者（男）199002」，这里取并集 25 条（星临者男女同名，共用一条）。
 *
 * 用途：yoyo-data / yoyo-gacha / AP-Url records.json 等导出里常常只有 item_id 或只有名字，
 *       由这里补回中文名与星级；字典里没有的新物品仍保留导出里的原始名称。
 */

const AZUR_HEROES = {
  '101003': { name: '寒悠悠', stars: 4 },
  '101006': { name: '洛卿', stars: 5 },
  '101007': { name: '芃芃', stars: 4 },
  '101008': { name: '佩佩', stars: 5 },
  '101010': { name: '涂山小玉', stars: 5 },
  '101014': { name: '兰香子', stars: 5 },
  '102001': { name: '莉莉', stars: 4 },
  '103002': { name: '红宝石', stars: 5 },
  '104001': { name: '源千代', stars: 5 },
  '107001': { name: '西芙莉雅', stars: 4 },
  '107002': { name: '米砂', stars: 5 },
  '107003': { name: '阿比', stars: 5 },
  '108001': { name: '忒拉拉', stars: 4 },
  '108002': { name: '璐璐卡', stars: 5 },
  '108003': { name: '米蒂', stars: 4 },
  '108005': { name: '卡塔露', stars: 4 },
  '109001': { name: '末音', stars: 5 },
  '109002': { name: '夏儿', stars: 5 },
  '111001': { name: '法兰塔', stars: 5 },
  '112001': { name: '姬瑟贝露', stars: 5 },
  '112002': { name: '艾妮丝', stars: 4 },
  '199001': { name: '星临者', stars: 4 },
  '199002': { name: '星临者', stars: 4 },
  '199003': { name: '诺诺', stars: 4 },
  '199008': { name: '枫糖', stars: 4 },
};

const AZUR_SPIRITS = {
  '10001': { name: '汁石就是力量', stars: 4 },
  '10008': { name: '可以吃吗', stars: 4 },
  '10011': { name: '功夫是这样的！', stars: 4 },
  '10014': { name: '怀疑', stars: 3 },
  '10015': { name: '黯星花', stars: 3 },
  '10018': { name: '飞行试验', stars: 4 },
  '10021': { name: '修行中', stars: 5 },
  '10032': { name: '唤灵', stars: 5 },
  '10034': { name: '五谷丰登', stars: 3 },
  '10037': { name: '厨房的秘密', stars: 5 },
  '10044': { name: '狩猎姿态', stars: 4 },
  '10047': { name: '传承', stars: 3 },
  '10048': { name: '璇枢', stars: 3 },
  '10050': { name: '魂引', stars: 3 },
  '10052': { name: '小小木雕', stars: 3 },
  '10055': { name: '远古秘钥', stars: 3 },
  '10056': { name: '淳朴之音', stars: 3 },
  '10057': { name: '命土', stars: 3 },
  '10058': { name: '往事', stars: 3 },
  '10059': { name: '禁呪', stars: 3 },
  '10060': { name: '宵祝', stars: 3 },
  '10061': { name: '残局', stars: 3 },
  '10062': { name: '分道扬镳', stars: 3 },
  '10063': { name: '屋嘟娃娃', stars: 3 },
  '10066': { name: '森境之灵', stars: 3 },
  '10067': { name: '水境之灵', stars: 3 },
  '10068': { name: '苍鹰图腾', stars: 3 },
  '10069': { name: '狼魂图腾', stars: 3 },
  '10070': { name: '夜鸮图腾', stars: 3 },
  '10071': { name: '羽夜的思念', stars: 5 },
  '10073': { name: '岚境之灵', stars: 3 },
  '10074': { name: '焰境之灵', stars: 3 },
  '10076': { name: '碧空之下', stars: 5 },
  '10078': { name: '星晚的追忆', stars: 4 },
  '10083': { name: '一梦千约', stars: 5 },
  '10084': { name: '风语之愿', stars: 4 },
  '10094': { name: '陪伴', stars: 4 },
  '10095': { name: '甜点时光', stars: 4 },
  '10101': { name: '归来', stars: 4 },
  '10107': { name: '药草大丰收', stars: 4 },
  '10120': { name: '来者何人', stars: 4 },
  '10121': { name: '折纸寄情', stars: 4 },
  '10122': { name: '花之舞', stars: 5 },
  '10130': { name: '女仆的疗养日', stars: 4 },
  '10132': { name: '暗中观察', stars: 4 },
  '10146': { name: '新生', stars: 5 },
  '10147': { name: '充能时间', stars: 5 },
  '10149': { name: '失控飞行', stars: 4 },
  '10154': { name: '月下秘仪', stars: 5 },
  '10155': { name: '恶作剧前奏', stars: 4 },
  '10170': { name: '攀高的幼崽', stars: 4 },
  '10175': { name: '一点都不痛', stars: 4 },
  '10196': { name: '热火朝天', stars: 5 },
  '10197': { name: '安睡吧，宝贝', stars: 4 },
  '10198': { name: '星之种', stars: 4 },
  '10200': { name: '未来之星', stars: 4 },
  '10216': { name: '耕种之时', stars: 4 },
  '10217': { name: '编织温暖', stars: 4 },
  '10218': { name: '点滴积累', stars: 5 },
  '10219': { name: '迫不及待', stars: 5 },
  '10220': { name: '捕捉「闪亮」', stars: 5 },
  '10221': { name: '利箭锋芒', stars: 5 },
  '10222': { name: '拉锯！战！', stars: 4 },
  '10223': { name: '嘟噜的自我修养', stars: 4 },
  '10224': { name: '加大火力', stars: 4 },
  '10225': { name: '美味稍等片刻', stars: 4 },
  '10237': { name: '碧水激浪', stars: 5 },
  '10238': { name: '破坏大王', stars: 5 },
  '10239': { name: '猛攻对决', stars: 5 },
  '10240': { name: '林间舞会', stars: 5 },
  '10241': { name: '夜栖鸮语', stars: 5 },
  '10248': { name: '精打细算', stars: 4 },
  '10252': { name: '今日风平浪静', stars: 4 },
  '10253': { name: '星之意志', stars: 4 },
  '10255': { name: '彻底清理！', stars: 5 },
};

/** 物品类型：1 = 角色，9 = 灵子（yoyo-gate / 星图导出里的 item_type）。 */
const AZUR_ITEM_TYPE_CHARACTER = 1;
const AZUR_ITEM_TYPE_SPIRIT = 9;

/** 观测分类（category = pool_id // 1000，新手池 8 单独一档）。 */
const AZUR_POOL_CATEGORIES = { 1: '弦定观测', 2: '羁点观测', 8: '新手观测', 9: '角色常驻', 10: '灵子常驻' };
const AZUR_POOL_BY_NAME = { 弦定观测: 1, 羁点观测: 2, 新手观测: 8, 角色常驻: 9, 灵子常驻: 10 };

/** 首期卡池 id → 池名（AP-Url 客户端表；后续版本新增的池未命中时退回分类名）。 */
const AZUR_POOL_NAMES = { 1001: '桃笺为契', 2001: '绯影入怀', 8001: '始源观测', 9001: '恒常观测', 10001: '恒序观测' };

/**
 * 五类观测池的保底上限（社区工具 yoyo-plugin / 星图 / AP-Url 共同口径）：
 *   弦定观测 / 角色常驻 90，羁点观测 / 灵子常驻 80，新手观测 30。
 *   限定角色池跨期继承保底；限定灵子池同样跨期继承，与常驻互不相通。
 */
const AZUR_POOL_SPECS = [
  { type: 1, name: '弦定观测', label: '限定角色', cap: 90, kind: 'character' },
  { type: 9, name: '角色常驻', label: '常驻角色', cap: 90, kind: 'character' },
  { type: 2, name: '羁点观测', label: '限定灵子', cap: 80, kind: 'spirit' },
  { type: 10, name: '灵子常驻', label: '常驻灵子', cap: 80, kind: 'spirit' },
  { type: 8, name: '新手观测', label: '新手', cap: 30, kind: 'character' },
];

function azurItemInfo(itemType, itemId) {
  const type = Number(itemType);
  const id = String(itemId ?? '');
  const table = type === AZUR_ITEM_TYPE_SPIRIT ? AZUR_SPIRITS : AZUR_HEROES;
  return table[id] || null;
}

/** 由中文名反查 item_id（AP-Url OCR 导出只有名字时用）；同名取第一个。 */
const AZUR_BY_NAME = new Map();
for (const [id, item] of Object.entries(AZUR_HEROES)) if (!AZUR_BY_NAME.has(item.name)) AZUR_BY_NAME.set(item.name, { itemType: AZUR_ITEM_TYPE_CHARACTER, itemId: id });
for (const [id, item] of Object.entries(AZUR_SPIRITS)) if (!AZUR_BY_NAME.has(item.name)) AZUR_BY_NAME.set(item.name, { itemType: AZUR_ITEM_TYPE_SPIRIT, itemId: id });
function azurItemByName(name) {
  const key = String(name || '').replace(/\s+/g, '').trim();
  return AZUR_BY_NAME.get(key) || null;
}

module.exports = {
  AZUR_HEROES,
  AZUR_SPIRITS,
  AZUR_ITEM_TYPE_CHARACTER,
  AZUR_ITEM_TYPE_SPIRIT,
  AZUR_POOL_CATEGORIES,
  AZUR_POOL_BY_NAME,
  AZUR_POOL_NAMES,
  AZUR_POOL_SPECS,
  azurItemInfo,
  azurItemByName,
};
