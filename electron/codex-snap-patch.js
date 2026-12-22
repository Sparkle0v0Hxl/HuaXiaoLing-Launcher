'use strict';
/*
 * 原神角色元数据补丁 —— 来自 Snap.Hutao.Remastered 的 Snap.Metadata（DGP-Studio/Snap.Metadata, Genshin/CHS/Avatar）。
 * 拉取时间 2026-12-18。用途：
 *   1) yatta 索引落后/漏掉的新角色（如 10000149 安娜丝塔夏、10000147 达妮卡）；
 *   2) 为每个角色提供真实名片背景（NameCard.PicturePrefix，对应胡桃 AvatarPropertyPage 的名称卡）。
 * 只含基础元数据，不含技能倍率，技能详情仍由 yatta 详情接口提供。
 */
module.exports = [
 {
  "id": "10000002",
  "name": "神里绫华",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Ayaka",
  "splash": "UI_Gacha_AvatarImg_Ayaka",
  "honor": "白鹭霜华",
  "region": "社奉行",
  "birthday": [
   9,
   28
  ],
  "release": 1626796800000,
  "nameCard": "UI_NameCardPic_Ayaka"
 },
 {
  "id": "10000003",
  "name": "琴",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Qin",
  "splash": "UI_Gacha_AvatarImg_Qin",
  "honor": "蒲公英骑士",
  "region": "西风骑士团",
  "birthday": [
   3,
   14
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Qin"
 },
 {
  "id": "10000006",
  "name": "丽莎",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Lisa",
  "splash": "UI_Gacha_AvatarImg_Lisa",
  "honor": "蔷薇魔女",
  "region": "西风骑士团",
  "birthday": [
   6,
   9
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Lisa"
 },
 {
  "id": "10000014",
  "name": "芭芭拉",
  "rarity": 4,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Barbara",
  "splash": "UI_Gacha_AvatarImg_Barbara",
  "honor": "闪耀偶像",
  "region": "西风教会",
  "birthday": [
   7,
   5
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Barbara"
 },
 {
  "id": "10000015",
  "name": "凯亚",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Kaeya",
  "splash": "UI_Gacha_AvatarImg_Kaeya",
  "honor": "寒风剑士",
  "region": "西风骑士团",
  "birthday": [
   11,
   30
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Kaeya"
 },
 {
  "id": "10000016",
  "name": "迪卢克",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Diluc",
  "splash": "UI_Gacha_AvatarImg_Diluc",
  "honor": "晨曦的暗面",
  "region": "晨曦酒庄",
  "birthday": [
   4,
   30
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Diluc"
 },
 {
  "id": "10000020",
  "name": "雷泽",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Razor",
  "splash": "UI_Gacha_AvatarImg_Razor",
  "honor": "狼少年",
  "region": "奔狼领",
  "birthday": [
   9,
   9
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Razor"
 },
 {
  "id": "10000021",
  "name": "安柏",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Ambor",
  "splash": "UI_Gacha_AvatarImg_Ambor",
  "honor": "飞行冠军",
  "region": "西风骑士团",
  "birthday": [
   8,
   10
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Ambor"
 },
 {
  "id": "10000022",
  "name": "温迪",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Venti",
  "splash": "UI_Gacha_AvatarImg_Venti",
  "honor": "风色诗人",
  "region": "蒙德城",
  "birthday": [
   6,
   16
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Venti"
 },
 {
  "id": "10000023",
  "name": "香菱",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Xiangling",
  "splash": "UI_Gacha_AvatarImg_Xiangling",
  "honor": "万民百味",
  "region": "万民堂",
  "birthday": [
   11,
   2
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Xiangling"
 },
 {
  "id": "10000024",
  "name": "北斗",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Beidou",
  "splash": "UI_Gacha_AvatarImg_Beidou",
  "honor": "无冕的龙王",
  "region": "南十字船队",
  "birthday": [
   2,
   14
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Beidou"
 },
 {
  "id": "10000025",
  "name": "行秋",
  "rarity": 4,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Xingqiu",
  "splash": "UI_Gacha_AvatarImg_Xingqiu",
  "honor": "少年春衫薄",
  "region": "飞云商会",
  "birthday": [
   10,
   9
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Xingqiu"
 },
 {
  "id": "10000026",
  "name": "魈",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Xiao",
  "splash": "UI_Gacha_AvatarImg_Xiao",
  "honor": "护法夜叉",
  "region": "璃月仙人",
  "birthday": [
   4,
   17
  ],
  "release": 1612195200000,
  "nameCard": "UI_NameCardPic_Xiao"
 },
 {
  "id": "10000027",
  "name": "凝光",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Ningguang",
  "splash": "UI_Gacha_AvatarImg_Ningguang",
  "honor": "掩月天权",
  "region": "璃月七星",
  "birthday": [
   8,
   26
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Ningguang"
 },
 {
  "id": "10000029",
  "name": "可莉",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Klee",
  "splash": "UI_Gacha_AvatarImg_Klee",
  "honor": "逃跑的太阳",
  "region": "西风骑士团",
  "birthday": [
   7,
   27
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Klee"
 },
 {
  "id": "10000030",
  "name": "钟离",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Zhongli",
  "splash": "UI_Gacha_AvatarImg_Zhongli",
  "honor": "尘世闲游",
  "region": "璃月港",
  "birthday": [
   12,
   31
  ],
  "release": 1606852800000,
  "nameCard": "UI_NameCardPic_Zhongli"
 },
 {
  "id": "10000031",
  "name": "菲谢尔",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Fischl",
  "splash": "UI_Gacha_AvatarImg_Fischl",
  "honor": "断罪皇女！！",
  "region": "冒险家协会",
  "birthday": [
   5,
   27
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Fischl"
 },
 {
  "id": "10000032",
  "name": "班尼特",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Bennett",
  "splash": "UI_Gacha_AvatarImg_Bennett",
  "honor": "命运试金石",
  "region": "冒险家协会",
  "birthday": [
   2,
   29
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Bennett"
 },
 {
  "id": "10000033",
  "name": "达达利亚",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Tartaglia",
  "splash": "UI_Gacha_AvatarImg_Tartaglia",
  "honor": "「公子」",
  "region": "愚人众",
  "birthday": [
   7,
   20
  ],
  "release": 1605038400000,
  "nameCard": "UI_NameCardPic_Tartaglia"
 },
 {
  "id": "10000034",
  "name": "诺艾尔",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Noel",
  "splash": "UI_Gacha_AvatarImg_Noel",
  "honor": "未授勋之花",
  "region": "西风骑士团",
  "birthday": [
   3,
   21
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Noel"
 },
 {
  "id": "10000035",
  "name": "七七",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Qiqi",
  "splash": "UI_Gacha_AvatarImg_Qiqi",
  "honor": "冻冻回魂夜",
  "region": "不卜庐",
  "birthday": [
   3,
   3
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Qiqi"
 },
 {
  "id": "10000036",
  "name": "重云",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Chongyun",
  "splash": "UI_Gacha_AvatarImg_Chongyun",
  "honor": "雪融有踪",
  "region": "天衡方士",
  "birthday": [
   9,
   7
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Chongyun"
 },
 {
  "id": "10000037",
  "name": "甘雨",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Ganyu",
  "splash": "UI_Gacha_AvatarImg_Ganyu",
  "honor": "循循守月",
  "region": "月海亭",
  "birthday": [
   12,
   2
  ],
  "release": 1610445600000,
  "nameCard": "UI_NameCardPic_Ganyu"
 },
 {
  "id": "10000038",
  "name": "阿贝多",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Albedo",
  "splash": "UI_Gacha_AvatarImg_Albedo",
  "honor": "白垩之子",
  "region": "西风骑士团",
  "birthday": [
   9,
   13
  ],
  "release": 1608566400000,
  "nameCard": "UI_NameCardPic_Albedo"
 },
 {
  "id": "10000039",
  "name": "迪奥娜",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Diona",
  "splash": "UI_Gacha_AvatarImg_Diona",
  "honor": "猫尾特调",
  "region": "猫尾酒馆",
  "birthday": [
   1,
   18
  ],
  "release": 1605038400000,
  "nameCard": "UI_NameCardPic_Diona"
 },
 {
  "id": "10000041",
  "name": "莫娜",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Mona",
  "splash": "UI_Gacha_AvatarImg_Mona",
  "honor": "星天水镜",
  "region": "蒙德城",
  "birthday": [
   8,
   31
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Mona"
 },
 {
  "id": "10000042",
  "name": "刻晴",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Keqing",
  "splash": "UI_Gacha_AvatarImg_Keqing",
  "honor": "霆霓快雨",
  "region": "璃月七星",
  "birthday": [
   11,
   20
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Keqing"
 },
 {
  "id": "10000043",
  "name": "砂糖",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Sucrose",
  "splash": "UI_Gacha_AvatarImg_Sucrose",
  "honor": "无害甜度",
  "region": "西风骑士团",
  "birthday": [
   11,
   26
  ],
  "release": 1600113600000,
  "nameCard": "UI_NameCardPic_Sucrose"
 },
 {
  "id": "10000044",
  "name": "辛焱",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Xinyan",
  "splash": "UI_Gacha_AvatarImg_Xinyan",
  "honor": "燥热旋律",
  "region": "「红弦」",
  "birthday": [
   10,
   16
  ],
  "release": 1606852800000,
  "nameCard": "UI_NameCardPic_Xinyan"
 },
 {
  "id": "10000045",
  "name": "罗莎莉亚",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Rosaria",
  "splash": "UI_Gacha_AvatarImg_Rosaria",
  "honor": "棘冠恩典",
  "region": "西风教会",
  "birthday": [
   1,
   24
  ],
  "release": 1617703200000,
  "nameCard": "UI_NameCardPic_Rosaria"
 },
 {
  "id": "10000046",
  "name": "胡桃",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Hutao",
  "splash": "UI_Gacha_AvatarImg_Hutao",
  "honor": "雪霁梅香",
  "region": "往生堂",
  "birthday": [
   7,
   15
  ],
  "release": 1614679200000,
  "nameCard": "UI_NameCardPic_Hutao"
 },
 {
  "id": "10000047",
  "name": "枫原万叶",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Kazuha",
  "splash": "UI_Gacha_AvatarImg_Kazuha",
  "honor": "红叶逐荒波",
  "region": "南十字船队",
  "birthday": [
   10,
   29
  ],
  "release": 1624960800000,
  "nameCard": "UI_NameCardPic_Kazuha"
 },
 {
  "id": "10000048",
  "name": "烟绯",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Feiyan",
  "splash": "UI_Gacha_AvatarImg_Feiyan",
  "honor": "智明无邪",
  "region": "烟绯律法咨询事务所",
  "birthday": [
   7,
   28
  ],
  "release": 1619452800000,
  "nameCard": "UI_NameCardPic_Feiyan"
 },
 {
  "id": "10000049",
  "name": "宵宫",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Yoimiya",
  "splash": "UI_Gacha_AvatarImg_Yoimiya",
  "honor": "琉焰华舞",
  "region": "长野原烟花店",
  "birthday": [
   6,
   21
  ],
  "release": 1628589600000,
  "nameCard": "UI_NameCardPic_Yoimiya"
 },
 {
  "id": "10000050",
  "name": "托马",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Tohma",
  "splash": "UI_Gacha_AvatarImg_Tohma",
  "honor": "渡来介者",
  "region": "社奉行",
  "birthday": [
   1,
   9
  ],
  "release": 1635847200000,
  "nameCard": "UI_NameCardPic_Tohma"
 },
 {
  "id": "10000051",
  "name": "优菈",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Eula",
  "splash": "UI_Gacha_AvatarImg_Eula",
  "honor": "浪沫的旋舞",
  "region": "西风骑士团",
  "birthday": [
   10,
   25
  ],
  "release": 1621332000000,
  "nameCard": "UI_NameCardPic_Eula"
 },
 {
  "id": "10000052",
  "name": "雷电将军",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Shougun",
  "splash": "UI_Gacha_AvatarImg_Shougun",
  "honor": "一心净土",
  "region": "稻妻城",
  "birthday": [
   6,
   26
  ],
  "release": 1630425600000,
  "nameCard": "UI_NameCardPic_Shougun"
 },
 {
  "id": "10000053",
  "name": "早柚",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Sayu",
  "splash": "UI_Gacha_AvatarImg_Sayu",
  "honor": "忍里之貉",
  "region": "终末番",
  "birthday": [
   10,
   19
  ],
  "release": 1628589600000,
  "nameCard": "UI_NameCardPic_Sayu"
 },
 {
  "id": "10000054",
  "name": "珊瑚宫心海",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Kokomi",
  "splash": "UI_Gacha_AvatarImg_Kokomi",
  "honor": "真珠之智",
  "region": "海祇岛",
  "birthday": [
   2,
   22
  ],
  "release": 1632218400000,
  "nameCard": "UI_NameCardPic_Kokomi"
 },
 {
  "id": "10000055",
  "name": "五郎",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Gorou",
  "splash": "UI_Gacha_AvatarImg_Gorou",
  "honor": "戎犬锵锵",
  "region": "海祇岛",
  "birthday": [
   5,
   18
  ],
  "release": 1639476000000,
  "nameCard": "UI_NameCardPic_Gorou"
 },
 {
  "id": "10000056",
  "name": "九条裟罗",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Sara",
  "splash": "UI_Gacha_AvatarImg_Sara",
  "honor": "黑羽鸣镝",
  "region": "天领奉行",
  "birthday": [
   7,
   14
  ],
  "release": 1630425600000,
  "nameCard": "UI_NameCardPic_Sara"
 },
 {
  "id": "10000057",
  "name": "荒泷一斗",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Itto",
  "splash": "UI_Gacha_AvatarImg_Itto",
  "honor": "花坂豪快",
  "region": "荒泷派",
  "birthday": [
   6,
   1
  ],
  "release": 1639476000000,
  "nameCard": "UI_NameCardPic_Itto"
 },
 {
  "id": "10000058",
  "name": "八重神子",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Yae",
  "splash": "UI_Gacha_AvatarImg_Yae",
  "honor": "浮世笑百姿",
  "region": "鸣神大社",
  "birthday": [
   6,
   27
  ],
  "release": 1644940800000,
  "nameCard": "UI_NameCardPic_Yae1"
 },
 {
  "id": "10000059",
  "name": "鹿野院平藏",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Heizo",
  "splash": "UI_Gacha_AvatarImg_Heizo",
  "honor": "心朝乂安",
  "region": "天领奉行",
  "birthday": [
   7,
   24
  ],
  "release": 1657641600000,
  "nameCard": "UI_NameCardPic_Heizo"
 },
 {
  "id": "10000060",
  "name": "夜兰",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Yelan",
  "splash": "UI_Gacha_AvatarImg_Yelan",
  "honor": "兰生幽谷",
  "region": "岩上茶室",
  "birthday": [
   4,
   20
  ],
  "release": 1653926400000,
  "nameCard": "UI_NameCardPic_Yelan"
 },
 {
  "id": "10000061",
  "name": "绮良良",
  "rarity": 4,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Momoka",
  "splash": "UI_Gacha_AvatarImg_Momoka",
  "honor": "檐宇猫游",
  "region": "狛荷屋",
  "birthday": [
   1,
   22
  ],
  "release": 1684771200000,
  "nameCard": "UI_NameCardPic_Kirara"
 },
 {
  "id": "10000062",
  "name": "埃洛伊",
  "rarity": 105,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Aloy",
  "splash": "UI_Gacha_AvatarImg_Aloy",
  "honor": "「异界的救世主」",
  "region": "游侠",
  "birthday": [
   4,
   4
  ],
  "release": 1630425600000,
  "nameCard": "UI_NameCardPic_Aloy"
 },
 {
  "id": "10000063",
  "name": "申鹤",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Shenhe",
  "splash": "UI_Gacha_AvatarImg_Shenhe",
  "honor": "孤辰茕怀",
  "region": "留云借风真君洞天",
  "birthday": [
   3,
   10
  ],
  "release": 1641312000000,
  "nameCard": "UI_NameCardPic_Shenhe"
 },
 {
  "id": "10000064",
  "name": "云堇",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Yunjin",
  "splash": "UI_Gacha_AvatarImg_Yunjin",
  "honor": "红毹婵娟",
  "region": "云翰社",
  "birthday": [
   5,
   21
  ],
  "release": 1641312000000,
  "nameCard": "UI_NameCardPic_Yunjin"
 },
 {
  "id": "10000065",
  "name": "久岐忍",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Shinobu",
  "splash": "UI_Gacha_AvatarImg_Shinobu",
  "honor": "烦恼刈除",
  "region": "荒泷派",
  "birthday": [
   7,
   27
  ],
  "release": 1655805600000,
  "nameCard": "UI_NameCardPic_Shinobu"
 },
 {
  "id": "10000066",
  "name": "神里绫人",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Ayato",
  "splash": "UI_Gacha_AvatarImg_Ayato",
  "honor": "磐祭叶守",
  "region": "社奉行",
  "birthday": [
   3,
   26
  ],
  "release": 1648569600000,
  "nameCard": "UI_NameCardPic_Ayato"
 },
 {
  "id": "10000067",
  "name": "柯莱",
  "rarity": 4,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Collei",
  "splash": "UI_Gacha_AvatarImg_Collei",
  "honor": "萃念初蘖",
  "region": "化城郭",
  "birthday": [
   5,
   8
  ],
  "release": 1661270400000,
  "nameCard": "UI_NameCardPic_Collei"
 },
 {
  "id": "10000068",
  "name": "多莉",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Dori",
  "splash": "UI_Gacha_AvatarImg_Dori",
  "honor": "梦园藏金",
  "region": "艾尔卡萨扎莱宫",
  "birthday": [
   12,
   21
  ],
  "release": 1662717600000,
  "nameCard": "UI_NameCardPic_Dori"
 },
 {
  "id": "10000069",
  "name": "提纳里",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Tighnari",
  "splash": "UI_Gacha_AvatarImg_Tighnari",
  "honor": "浅蔚轻行",
  "region": "化城郭",
  "birthday": [
   12,
   29
  ],
  "release": 1661270400000,
  "nameCard": "UI_NameCardPic_Tighnari"
 },
 {
  "id": "10000070",
  "name": "妮露",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Nilou",
  "splash": "UI_Gacha_AvatarImg_Nilou",
  "honor": "莲光落舞筵",
  "region": "祖拜尔剧场",
  "birthday": [
   12,
   3
  ],
  "release": 1665741600000,
  "nameCard": "UI_NameCardPic_Nilou"
 },
 {
  "id": "10000071",
  "name": "赛诺",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Cyno",
  "splash": "UI_Gacha_AvatarImg_Cyno",
  "honor": "缄秘的裁遣",
  "region": "缄默之殿",
  "birthday": [
   6,
   23
  ],
  "release": 1664208000000,
  "nameCard": "UI_NameCardPic_Cyno"
 },
 {
  "id": "10000072",
  "name": "坎蒂丝",
  "rarity": 4,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Candace",
  "splash": "UI_Gacha_AvatarImg_Candace",
  "honor": "浮金的誓愿",
  "region": "阿如村",
  "birthday": [
   5,
   3
  ],
  "release": 1664208000000,
  "nameCard": "UI_NameCardPic_Candace"
 },
 {
  "id": "10000073",
  "name": "纳西妲",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Nahida",
  "splash": "UI_Gacha_AvatarImg_Nahida",
  "honor": "白草净华",
  "region": "须弥城",
  "birthday": [
   10,
   27
  ],
  "release": 1667232000000,
  "nameCard": "UI_NameCardPic_Nahida"
 },
 {
  "id": "10000074",
  "name": "莱依拉",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Layla",
  "splash": "UI_Gacha_AvatarImg_Layla",
  "honor": "绮思晚星",
  "region": "梨多梵谛学院",
  "birthday": [
   12,
   19
  ],
  "release": 1668765600000,
  "nameCard": "UI_NameCardPic_Layla"
 },
 {
  "id": "10000075",
  "name": "流浪者",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Wanderer",
  "splash": "UI_Gacha_AvatarImg_Wanderer",
  "honor": "久世浮倾",
  "region": "无",
  "birthday": [
   1,
   3
  ],
  "release": 1670256000000,
  "nameCard": "UI_NameCardPic_Wanderer"
 },
 {
  "id": "10000076",
  "name": "珐露珊",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Faruzan",
  "splash": "UI_Gacha_AvatarImg_Faruzan",
  "honor": "机逐封秘",
  "region": "室罗婆耽学院",
  "birthday": [
   8,
   20
  ],
  "release": 1670256000000,
  "nameCard": "UI_NameCardPic_Faruzan"
 },
 {
  "id": "10000077",
  "name": "瑶瑶",
  "rarity": 4,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Yaoyao",
  "splash": "UI_Gacha_AvatarImg_Yaoyao",
  "honor": "仙蕊玲珑",
  "region": "歌尘浪市真君洞天",
  "birthday": [
   3,
   6
  ],
  "release": 1673884800000,
  "nameCard": "UI_NameCardPic_Yaoyao"
 },
 {
  "id": "10000078",
  "name": "艾尔海森",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Alhatham",
  "splash": "UI_Gacha_AvatarImg_Alhatham",
  "honor": "诲韬诤言",
  "region": "须弥教令院",
  "birthday": [
   2,
   11
  ],
  "release": 1673884800000,
  "nameCard": "UI_NameCardPic_Alhatham"
 },
 {
  "id": "10000079",
  "name": "迪希雅",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Dehya",
  "splash": "UI_Gacha_AvatarImg_Dehya",
  "honor": "炽鬃之狮",
  "region": "镀金旅团",
  "birthday": [
   4,
   7
  ],
  "release": 1677513600000,
  "nameCard": "UI_NameCardPic_Dehya"
 },
 {
  "id": "10000080",
  "name": "米卡",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Mika",
  "splash": "UI_Gacha_AvatarImg_Mika",
  "honor": "晴霜的标绘",
  "region": "西风骑士团",
  "birthday": [
   8,
   11
  ],
  "release": 1679392800000,
  "nameCard": "UI_NameCardPic_Mika"
 },
 {
  "id": "10000081",
  "name": "卡维",
  "rarity": 4,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Kaveh",
  "splash": "UI_Gacha_AvatarImg_Kaveh",
  "honor": "天穹之镜",
  "region": "独立设计工作室",
  "birthday": [
   7,
   9
  ],
  "release": 1683021600000,
  "nameCard": "UI_NameCardPic_Kaveh"
 },
 {
  "id": "10000082",
  "name": "白术",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Baizhuer",
  "splash": "UI_Gacha_AvatarImg_Baizhuer",
  "honor": "遵生合和",
  "region": "不卜庐",
  "birthday": [
   4,
   25
  ],
  "release": 1683021600000,
  "nameCard": "UI_NameCardPic_Baizhuer"
 },
 {
  "id": "10000083",
  "name": "琳妮特",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Linette",
  "splash": "UI_Gacha_AvatarImg_Linette",
  "honor": "丽影绮行",
  "region": "布法蒂公馆",
  "birthday": [
   2,
   2
  ],
  "release": 1692028800000,
  "nameCard": "UI_NameCardPic_Linette"
 },
 {
  "id": "10000084",
  "name": "林尼",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Liney",
  "splash": "UI_Gacha_AvatarImg_Liney",
  "honor": "惑光幻戏",
  "region": "布法蒂公馆",
  "birthday": [
   2,
   2
  ],
  "release": 1692028800000,
  "nameCard": "UI_NameCardPic_Liney"
 },
 {
  "id": "10000085",
  "name": "菲米尼",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Freminet",
  "splash": "UI_Gacha_AvatarImg_Freminet",
  "honor": "潜怀遐梦",
  "region": "布法蒂公馆",
  "birthday": [
   9,
   24
  ],
  "release": 1693908000000,
  "nameCard": "UI_NameCardPic_Freminet"
 },
 {
  "id": "10000086",
  "name": "莱欧斯利",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Wriothesley",
  "splash": "UI_Gacha_AvatarImg_Wriothesley",
  "honor": "寂罪的密使",
  "region": "梅洛彼得堡",
  "birthday": [
   11,
   23
  ],
  "release": 1697536800000,
  "nameCard": "UI_NameCardPic_Wriothesley"
 },
 {
  "id": "10000087",
  "name": "那维莱特",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Neuvillette",
  "splash": "UI_Gacha_AvatarImg_Neuvillette",
  "honor": "谕告的潮音",
  "region": "枫丹廷",
  "birthday": [
   12,
   18
  ],
  "release": 1695657600000,
  "nameCard": "UI_NameCardPic_Neuvillette"
 },
 {
  "id": "10000088",
  "name": "夏洛蒂",
  "rarity": 4,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Charlotte",
  "splash": "UI_Gacha_AvatarImg_Charlotte",
  "honor": "朗镜索真",
  "region": "蒸汽鸟报社",
  "birthday": [
   4,
   10
  ],
  "release": 1699286400000,
  "nameCard": "UI_NameCardPic_Charlotte"
 },
 {
  "id": "10000089",
  "name": "芙宁娜",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Furina",
  "splash": "UI_Gacha_AvatarImg_Furina",
  "honor": "不休独舞",
  "region": "枫丹廷",
  "birthday": [
   10,
   13
  ],
  "release": 1699286400000,
  "nameCard": "UI_NameCardPic_Furina"
 },
 {
  "id": "10000090",
  "name": "夏沃蕾",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Chevreuse",
  "splash": "UI_Gacha_AvatarImg_Chevreuse",
  "honor": "明律决罚",
  "region": "特巡队",
  "birthday": [
   1,
   10
  ],
  "release": 1704794400000,
  "nameCard": "UI_NameCardPic_Chevreuse"
 },
 {
  "id": "10000091",
  "name": "娜维娅",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Navia",
  "splash": "UI_Gacha_AvatarImg_Navia",
  "honor": "明花蔓舵",
  "region": "刺玫会",
  "birthday": [
   8,
   16
  ],
  "release": 1702915200000,
  "nameCard": "UI_NameCardPic_Navia"
 },
 {
  "id": "10000092",
  "name": "嘉明",
  "rarity": 4,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Gaming",
  "splash": "UI_Gacha_AvatarImg_Gaming",
  "honor": "骏猊頕首",
  "region": "剑匣镖局",
  "birthday": [
   12,
   22
  ],
  "release": 1706544000000,
  "nameCard": "UI_NameCardPic_Gaming"
 },
 {
  "id": "10000093",
  "name": "闲云",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Liuyun",
  "splash": "UI_Gacha_AvatarImg_Liuyun",
  "honor": "鸾音鹤信",
  "region": "奥藏山",
  "birthday": [
   4,
   11
  ],
  "release": 1706544000000,
  "nameCard": "UI_NameCardPic_Liuyun"
 },
 {
  "id": "10000094",
  "name": "千织",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Chiori",
  "splash": "UI_Gacha_AvatarImg_Chiori",
  "honor": "鸣雷的裁锦师",
  "region": "枫丹廷",
  "birthday": [
   8,
   17
  ],
  "release": 1710172800000,
  "nameCard": "UI_NameCardPic_Chiori"
 },
 {
  "id": "10000095",
  "name": "希格雯",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Sigewinne",
  "splash": "UI_Gacha_AvatarImg_Sigewinne",
  "honor": "龙女妙变",
  "region": "梅洛彼得堡",
  "birthday": [
   3,
   30
  ],
  "release": 1719396000000,
  "nameCard": "UI_NameCardPic_Sigewinne"
 },
 {
  "id": "10000096",
  "name": "阿蕾奇诺",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Arlecchino",
  "splash": "UI_Gacha_AvatarImg_Arlecchino",
  "honor": "孤暝厄月",
  "region": "愚人众",
  "birthday": [
   8,
   22
  ],
  "release": 1713801600000,
  "nameCard": "UI_NameCardPic_Arlecchino"
 },
 {
  "id": "10000097",
  "name": "赛索斯",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Sethos",
  "splash": "UI_Gacha_AvatarImg_Sethos",
  "honor": "衡明知度",
  "region": "缄默之殿",
  "birthday": [
   5,
   31
  ],
  "release": 1717430400000,
  "nameCard": "UI_NameCardPic_Sethos"
 },
 {
  "id": "10000098",
  "name": "克洛琳德",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Clorinde",
  "splash": "UI_Gacha_AvatarImg_Clorinde",
  "honor": "秉烛狝影",
  "region": "审判庭",
  "birthday": [
   9,
   20
  ],
  "release": 1717430400000,
  "nameCard": "UI_NameCardPic_Clorinde"
 },
 {
  "id": "10000099",
  "name": "艾梅莉埃",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Emilie",
  "splash": "UI_Gacha_AvatarImg_Emilie",
  "honor": "千缕之踪",
  "region": "枫丹廷",
  "birthday": [
   9,
   22
  ],
  "release": 1722938400000,
  "nameCard": "UI_NameCardPic_Emilie"
 },
 {
  "id": "10000100",
  "name": "卡齐娜",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Kachina",
  "splash": "UI_Gacha_AvatarImg_Kachina",
  "honor": "斑金矿朴",
  "region": "纳茨卡延",
  "birthday": [
   4,
   22
  ],
  "release": 1724688000000,
  "nameCard": "UI_NameCardPic_Kachina"
 },
 {
  "id": "10000101",
  "name": "基尼奇",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Kinich",
  "splash": "UI_Gacha_AvatarImg_Kinich",
  "honor": "回火之狩",
  "region": "维茨特兰",
  "birthday": [
   11,
   11
  ],
  "release": 1726567200000,
  "nameCard": "UI_NameCardPic_Kinich"
 },
 {
  "id": "10000102",
  "name": "玛拉妮",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Mualani",
  "splash": "UI_Gacha_AvatarImg_Mualani",
  "honor": "哗啦啦逐浪客",
  "region": "梅兹特利",
  "birthday": [
   8,
   3
  ],
  "release": 1724688000000,
  "nameCard": "UI_NameCardPic_Mualani"
 },
 {
  "id": "10000103",
  "name": "希诺宁",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Xilonen",
  "splash": "UI_Gacha_AvatarImg_Xilonen",
  "honor": "焮火铸魂",
  "region": "纳茨卡延",
  "birthday": [
   3,
   13
  ],
  "release": 1728316800000,
  "nameCard": "UI_NameCardPic_Xilonen"
 },
 {
  "id": "10000104",
  "name": "恰斯卡",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Chasca",
  "splash": "UI_Gacha_AvatarImg_Chasca",
  "honor": "巡宇翦定",
  "region": "特拉洛坎",
  "birthday": [
   12,
   10
  ],
  "release": 1731945600000,
  "nameCard": "UI_NameCardPic_Chasca"
 },
 {
  "id": "10000105",
  "name": "欧洛伦",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Olorun",
  "splash": "UI_Gacha_AvatarImg_Olorun",
  "honor": "深黯的谜烟",
  "region": "米克特兰",
  "birthday": [
   10,
   14
  ],
  "release": 1731945600000,
  "nameCard": "UI_NameCardPic_Olorun"
 },
 {
  "id": "10000106",
  "name": "玛薇卡",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Mavuika",
  "splash": "UI_Gacha_AvatarImg_Mavuika",
  "honor": "焚夜以炎",
  "region": "维茨特兰",
  "birthday": [
   8,
   28
  ],
  "release": 1735574400000,
  "nameCard": "UI_NameCardPic_Mavuika"
 },
 {
  "id": "10000107",
  "name": "茜特菈莉",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Citlali",
  "splash": "UI_Gacha_AvatarImg_Citlali",
  "honor": "白星黑曜",
  "region": "米克特兰",
  "birthday": [
   1,
   20
  ],
  "release": 1735574400000,
  "nameCard": "UI_NameCardPic_Citlali"
 },
 {
  "id": "10000108",
  "name": "蓝砚",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Lanyan",
  "splash": "UI_Gacha_AvatarImg_Lanyan",
  "honor": "翦玉编春",
  "region": "沉玉谷",
  "birthday": [
   1,
   6
  ],
  "release": 1737453600000,
  "nameCard": "UI_NameCardPic_Lanyan"
 },
 {
  "id": "10000109",
  "name": "梦见月瑞希",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Mizuki",
  "splash": "UI_Gacha_AvatarImg_Mizuki",
  "honor": "绮梦缱绻",
  "region": "稻妻",
  "birthday": [
   3,
   16
  ],
  "release": 1739203200000,
  "nameCard": "UI_NameCardPic_Mizuki"
 },
 {
  "id": "10000110",
  "name": "伊安珊",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Iansan",
  "splash": "UI_Gacha_AvatarImg_Iansan",
  "honor": "熔石百炼",
  "region": "特特奥坎",
  "birthday": [
   8,
   8
  ],
  "release": 1742832000000,
  "nameCard": "UI_NameCardPic_Iansan"
 },
 {
  "id": "10000111",
  "name": "瓦雷莎",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Varesa",
  "splash": "UI_Gacha_AvatarImg_Varesa",
  "honor": "悠暇豪劲",
  "region": "特特奥坎",
  "birthday": [
   11,
   15
  ],
  "release": 1742832000000,
  "nameCard": "UI_NameCardPic_Varesa"
 },
 {
  "id": "10000112",
  "name": "爱可菲",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Escoffier",
  "splash": "UI_Gacha_AvatarImg_Escoffier",
  "honor": "明绚千韵",
  "region": "枫丹",
  "birthday": [
   6,
   8
  ],
  "release": 1746460800000,
  "nameCard": "UI_NameCardPic_Escoffier"
 },
 {
  "id": "10000113",
  "name": "伊法",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Ifa",
  "splash": "UI_Gacha_AvatarImg_Ifa",
  "honor": "蔚风引灵",
  "region": "特拉洛坎",
  "birthday": [
   3,
   23
  ],
  "release": 1746460800000,
  "nameCard": "UI_NameCardPic_Ifa"
 },
 {
  "id": "10000114",
  "name": "丝柯克",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_SkirkNew",
  "splash": "UI_Gacha_AvatarImg_SkirkNew",
  "honor": "虚渊暗星",
  "region": "寰宇劫灭",
  "birthday": [
   11,
   5
  ],
  "release": 1750089600000,
  "nameCard": "UI_NameCardPic_SkirkNew"
 },
 {
  "id": "10000115",
  "name": "塔利雅",
  "rarity": 4,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Dahlia",
  "splash": "UI_Gacha_AvatarImg_Dahlia",
  "honor": "颂礼祝祭",
  "region": "西风教会",
  "birthday": [
   5,
   25
  ],
  "release": 1750089600000,
  "nameCard": "UI_NameCardPic_Dahlia"
 },
 {
  "id": "10000116",
  "name": "伊涅芙",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Ineffa",
  "splash": "UI_Gacha_AvatarImg_Ineffa",
  "honor": "轰隆雷鸣波",
  "region": "叮铃哐啷蛋卷工坊",
  "birthday": [
   4,
   2
  ],
  "release": 1753718400000,
  "nameCard": "UI_NameCardPic_Ineffa"
 },
 {
  "id": "10000119",
  "name": "菈乌玛",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Lauma",
  "splash": "UI_Gacha_AvatarImg_Lauma",
  "honor": "永月的祀歌",
  "region": "霜月之子",
  "birthday": [
   3,
   1
  ],
  "release": 1757347200000,
  "nameCard": "UI_NameCardPic_Lauma"
 },
 {
  "id": "10000120",
  "name": "菲林斯",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Flins",
  "splash": "UI_Gacha_AvatarImg_Flins",
  "honor": "诡灯陌影",
  "region": "执灯人",
  "birthday": [
   10,
   31
  ],
  "release": 1759226400000,
  "nameCard": "UI_NameCardPic_Flins"
 },
 {
  "id": "10000121",
  "name": "爱诺",
  "rarity": 4,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Aino",
  "splash": "UI_Gacha_AvatarImg_Aino",
  "honor": "妙械咣咣铛",
  "region": "叮铃哐啷蛋卷工坊",
  "birthday": [
   9,
   21
  ],
  "release": 1757347200000,
  "nameCard": "UI_NameCardPic_Aino"
 },
 {
  "id": "10000122",
  "name": "奈芙尔",
  "rarity": 5,
  "element": "草",
  "elementRaw": "Grass",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Nefer",
  "splash": "UI_Gacha_AvatarImg_Nefer",
  "honor": "湮沙的秘闻",
  "region": "秘闻馆",
  "birthday": [
   5,
   9
  ],
  "release": 1760976000000,
  "nameCard": "UI_NameCardPic_Nefer"
 },
 {
  "id": "10000123",
  "name": "杜林",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Durin",
  "splash": "UI_Gacha_AvatarImg_Durin",
  "honor": "「不熄灭的火」",
  "region": "魔女会",
  "birthday": [
   3,
   14
  ],
  "release": 1764604800000,
  "nameCard": "UI_NameCardPic_Durin"
 },
 {
  "id": "10000124",
  "name": "雅珂达",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Jahoda",
  "splash": "UI_Gacha_AvatarImg_Jahoda",
  "honor": "系风攘影",
  "region": "秘闻馆",
  "birthday": [
   1,
   5
  ],
  "release": 1764604800000,
  "nameCard": "UI_NameCardPic_Jahoda"
 },
 {
  "id": "10000125",
  "name": "哥伦比娅",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Columbina",
  "splash": "UI_Gacha_AvatarImg_Columbina",
  "honor": "空月归乡",
  "region": "银月之庭",
  "birthday": [
   1,
   14
  ],
  "release": 1768233600000,
  "nameCard": "UI_NameCardPic_Columbina"
 },
 {
  "id": "10000126",
  "name": "兹白",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Zibai",
  "splash": "UI_Gacha_AvatarImg_Zibai",
  "honor": "驹隙隐泉",
  "region": "璃月港",
  "birthday": [
   5,
   15
  ],
  "release": 1770112800000,
  "nameCard": "UI_NameCardPic_Zibai"
 },
 {
  "id": "10000127",
  "name": "叶洛亚",
  "rarity": 4,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Illuga",
  "splash": "UI_Gacha_AvatarImg_Illuga",
  "honor": "魇夜燃芯",
  "region": "执灯人",
  "birthday": [
   12,
   23
  ],
  "release": 1770112800000,
  "nameCard": "UI_NameCardPic_Illuga"
 },
 {
  "id": "10000128",
  "name": "法尔伽",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Varka",
  "splash": "UI_Gacha_AvatarImg_Varka",
  "honor": "北风骑士",
  "region": "西风骑士团",
  "birthday": [
   2,
   17
  ],
  "release": 1771862400000,
  "nameCard": "UI_NameCardPic_Varka"
 },
 {
  "id": "10000129",
  "name": "洛恩",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Lohen",
  "splash": "UI_Gacha_AvatarImg_Lohen",
  "honor": "恣锐锋镞",
  "region": "西风骑士团",
  "birthday": [
   4,
   3
  ],
  "release": 1780999200000,
  "nameCard": "UI_NameCardPic_Lohen"
 },
 {
  "id": "10000130",
  "name": "莉奈娅",
  "rarity": 5,
  "element": "岩",
  "elementRaw": "Rock",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Linnea",
  "splash": "UI_Gacha_AvatarImg_Linnea",
  "honor": "博闻异旅",
  "region": "冒险家协会",
  "birthday": [
   5,
   23
  ],
  "release": 1775491200000,
  "nameCard": "UI_NameCardPic_Linnea"
 },
 {
  "id": "10000131",
  "name": "尼可",
  "rarity": 5,
  "element": "火",
  "elementRaw": "Fire",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Nicole",
  "splash": "UI_Gacha_AvatarImg_Nicole",
  "honor": "喧寂于心",
  "region": "魔女会",
  "birthday": [
   9,
   29
  ],
  "release": 1779120000000,
  "nameCard": "UI_NameCardPic_Nicole"
 },
 {
  "id": "10000132",
  "name": "布伦妮",
  "rarity": 4,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Prune",
  "splash": "UI_Gacha_AvatarImg_Prune",
  "honor": "稚梦归心",
  "region": "蒙德城",
  "birthday": [
   11,
   20
  ],
  "release": 1779120000000,
  "nameCard": "UI_NameCardPic_Prune"
 },
 {
  "id": "10000133",
  "name": "桑多涅",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_MarionetteNew",
  "splash": "UI_Gacha_AvatarImg_MarionetteNew",
  "honor": "镜水析谬",
  "region": "愚人众",
  "birthday": [
   1,
   13
  ],
  "release": 1782748800000,
  "nameCard": "UI_NameCardPic_MarionetteNew"
 },
 {
  "id": "10000136",
  "name": "米提亚",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Mitya",
  "splash": "UI_Gacha_AvatarImg_Mitya",
  "honor": "列律名虚",
  "region": "至冬皇家能源协会",
  "birthday": [
   2,
   8
  ],
  "release": 1793635200000,
  "nameCard": "UI_NameCardPic_Mitya"
 },
 {
  "id": "10000137",
  "name": "瓦列里",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Valeriy",
  "splash": "UI_Gacha_AvatarImg_Valeriy",
  "honor": "霆骇军垒",
  "region": "愚人众第一近卫掷弹兵团",
  "birthday": [
   3,
   24
  ],
  "release": 1793635200000,
  "nameCard": "UI_NameCardPic_Valeriy"
 },
 {
  "id": "10000140",
  "name": "沃雅妮莎",
  "rarity": 5,
  "element": "水",
  "elementRaw": "Water",
  "weaponType": "法器",
  "weaponTypeRaw": "WEAPON_CATALYST",
  "icon": "UI_AvatarIcon_Vodyanitsa",
  "splash": "UI_Gacha_AvatarImg_Vodyanitsa",
  "honor": "幽歌萦渊",
  "region": "科洛列夫茨基剧团",
  "birthday": [
   3,
   29
  ],
  "release": 1790006400000,
  "nameCard": "UI_NameCardPic_Vodyanitsa"
 },
 {
  "id": "10000143",
  "name": "薇斯纳",
  "rarity": 5,
  "element": "风",
  "elementRaw": "Wind",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Vesna",
  "splash": "UI_Gacha_AvatarImg_Vesna",
  "honor": "雪宴之锋",
  "region": "冬契军",
  "birthday": [
   2,
   4
  ],
  "release": 1790006400000,
  "nameCard": "UI_NameCardPic_Vesna"
 },
 {
  "id": "10000147",
  "name": "达妮卡",
  "rarity": 5,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "双手剑",
  "weaponTypeRaw": "WEAPON_CLAYMORE",
  "icon": "UI_AvatarIcon_Danica",
  "splash": "UI_Gacha_AvatarImg_Danica",
  "honor": "冬宫侍影",
  "region": "至冬宫",
  "birthday": [
   4,
   9
  ],
  "release": 1797264000000,
  "nameCard": "UI_NameCardPic_Danica"
 },
 {
  "id": "10000148",
  "name": "阿罗夏",
  "rarity": 4,
  "element": "雷",
  "elementRaw": "Electric",
  "weaponType": "长柄武器",
  "weaponTypeRaw": "WEAPON_POLE",
  "icon": "UI_AvatarIcon_Alyosha",
  "splash": "UI_Gacha_AvatarImg_Alyosha",
  "honor": "疾掠弋缇",
  "region": "至冬",
  "birthday": [
   2,
   9
  ],
  "release": 1786377600000,
  "nameCard": "UI_NameCardPic_Alyosha"
 },
 {
  "id": "10000149",
  "name": "安娜丝塔夏",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "弓",
  "weaponTypeRaw": "WEAPON_BOW",
  "icon": "UI_AvatarIcon_Anastasya",
  "splash": "UI_Gacha_AvatarImg_Anastasya",
  "honor": "霜冕昭苏",
  "region": "苍星王廷",
  "birthday": [
   12,
   22
  ],
  "release": 1797264000000,
  "nameCard": "UI_NameCardPic_Anastasya"
 },
 {
  "id": "10000150",
  "name": "奥黛塔",
  "rarity": 5,
  "element": "冰",
  "elementRaw": "Ice",
  "weaponType": "单手剑",
  "weaponTypeRaw": "WEAPON_SWORD_ONE_HAND",
  "icon": "UI_AvatarIcon_Odette",
  "splash": "UI_Gacha_AvatarImg_Odette",
  "honor": "翾风回雪",
  "region": "科洛列夫茨基剧团",
  "birthday": [
   2,
   20
  ],
  "release": 1786377600000,
  "nameCard": "UI_NameCardPic_Odette"
 }
];
