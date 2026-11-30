'use strict';

/**
 * endfield/config.js —— 终末地抽卡相关配置
 * ============================================
 *
 * 这里只放「会变的东西」：池列表、appCode、接口地址、请求头。
 * 游戏版本更新、新增卡池、接口搬迁时，只改本文件即可，
 * 不用碰凭据获取（endfield/account.js）和编排逻辑（endfield/gacha.js）。
 *
 * 适配新游戏时，照抄一个 <游戏名>/ 目录（config.js + account.js + gacha.js），
 * 各游戏互不干扰。
 */

/**
 * HGWebview.log 的候选位置，按 provider（官服 / 海外）区分。
 * 这些是相对「本地应用数据目录」的标准路径，与具体哪台机器无关。
 */
const LOG_PATHS = [
  ['hypergryph', 'AppData/LocalLow/Hypergryph/Endfield/sdklogs/HGWebview.log'],
  ['gryphline', 'AppData/LocalLow/Gryphline/Endfield/sdklogs/HGWebview.log'],
];

/** 角色池：[pool_type 枚举, 池显示名]。数组下标决定 GachaType。 */
const CHAR_POOLS = [
  ['E_CharacterGachaPoolType_Special', '特许寻访'],
  ['E_CharacterGachaPoolType_Rerun', '重构寻访'],
  ['E_CharacterGachaPoolType_Joint', '辉光庆典'],
  ['E_CharacterGachaPoolType_Standard', '基础寻访'],
  ['E_CharacterGachaPoolType_Beginner', '启程寻访'],
];

/** 武器（申领）记录走 /api/record/weapon，池类型与角色不同。 */
const WEAPON_POOLS = [
  ['E_WeaponGachaPoolType_Special', '限定申领'],
  ['E_WeaponGachaPoolType_Standard', '常驻申领'],
  ['E_WeaponGachaPoolType_Rerun', '重构申领'],
];

/** 武器记录在界面里用 gacha_type 101+ 区分，不会和角色池混在一起。 */
const WEAPON_GACHA_TYPE_BASE = 100;

/* ------------------------------------------------------------------ */
/* 鹰角账号体系接口                                                    */
/* ------------------------------------------------------------------ */

/** 账号登录 / OAuth 接口。 */
const ACCOUNT_API = 'https://as.hypergryph.com';
/** 账号绑定关系接口。 */
const BINDING_API = 'https://binding-api-account-prod.hypergryph.com';

/** 终末地在 OAuth 侧登记的 appCode（binding_list 里按 'endfield' 过滤）。 */
const ENDFIELD_APP_CODE = '4df8f5a7c2ad711b497a';
/** 花筱灵沿用的方舟 APP_CODE，用来换 OAuth token。 */
const LAUNCHER_APP_CODE = 'be36d44aa36bfb5b';

/** 通用请求头 UA。 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* 接口路径（按 provider 拼域名）                                      */
/* ------------------------------------------------------------------ */

/** 抽卡记录接口：角色 / 武器。 */
const RECORD_CHAR_PATH = '/api/record/char';
const RECORD_WEAPON_PATH = '/api/record/weapon';
/** 角色列表查询，用来确认 uid / roleId。 */
const ROLE_QUERY_PATH = '/game/role/v1/query_role_list';

/** 账号换取凭据的三步路径。 */
const GRANT_PATH = '/user/oauth2/v2/grant';
const BINDING_LIST_PATH = '/account/binding/v1/binding_list';
const U8_TOKEN_BY_UID_PATH = '/account/binding/v1/u8_token_by_uid';

module.exports = {
  LOG_PATHS,
  CHAR_POOLS,
  WEAPON_POOLS,
  WEAPON_GACHA_TYPE_BASE,
  ACCOUNT_API,
  BINDING_API,
  ENDFIELD_APP_CODE,
  LAUNCHER_APP_CODE,
  UA,
  RECORD_CHAR_PATH,
  RECORD_WEAPON_PATH,
  ROLE_QUERY_PATH,
  GRANT_PATH,
  BINDING_LIST_PATH,
  U8_TOKEN_BY_UID_PATH,
};
