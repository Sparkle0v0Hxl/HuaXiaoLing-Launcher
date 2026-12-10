# 日志 · 图鉴详情：官方数据接管 + 一屏版式收口（2026-12-08）

> 接 `进度补记-图鉴详情照抄miao-20261208.md` 之后。
> 本轮用户已经从「界面难看」推进到「数据要真、信息要全、一屏放完」。

---

## 一、本轮解决的问题（按严重程度）

### 1.1 【P0·数据缺失】技能 / 命座在整个详情页里不存在

**现象**：详情页右侧只有「突破材料」一行，上方一大块空白。
用户截图反馈：「你看看人家显示的多详细」。

**根因**（两个独立原因叠加）：

| 层 | 问题 | 证据 |
| --- | --- | --- |
| 数据源 | `gi.yatta.moe/api/v2/chs/avatar/{id}` 的响应里 **`talent` 和 `constellation` 两个字段已被删除**，只剩 `id/rank/name/element/weaponType/region/.../upgrade/ascension/items` | 直接 curl 该接口，`Object.keys(data)` 里没有 talent |
| 前端 | 详情页只读 `detail.skills` / `detail.constellations`，而 detail 就是这个接口 | `codex.js:596` |

**修法**：改走**官方 `character/detail`**（米游社登录态）。
它的 `skills[]` 带 `icon/level/name/desc/is_unlock`，`constellations[]` 带 `id/name/icon/effect`，
字段比 yatta 更权威，也不依赖第三方站。

- `electron/roster.js` · `normGenshin()` 补 `skills` / `constellations`
- `electron/roster.js` · `normStarrail()` 补 `constellations`（来自 `ranks{}`）
- `electron/codex-ipc.js` · `fromRoster()` 透出 `constellations`
- `codex.js` · 渲染时 **玩家数据优先、图鉴详情兜底**

**验证**（真机 CDP）：
```
原神 旅行者：技能 6（首条「异邦岩锋」Lv.1，有图标）/ 命座 6（「巍然的青岩」，有图标）
星铁 白露：  技能 18 / 星魂 6（已解锁 3）
```

### 1.2 【P0·数据错误】星铁面板十行全是空标签

`item.properties[].property_name` 在星铁接口里**不存在**，只有 `property_type`（数字）。
真名在同一个响应的 `property_info`（56 条词条字典）里 —— 而这份字典早就在 `fetchList` 里被读成 `propMap` 了，只是 `normStarrail` 没查它。

**修法**：`name: nameOf(prop.property_type)`。
**验证**：白露 → 生命值 10160 / 攻击力 1759 / 防御力 1382 / 速度 98（10 行全有名字）。

### 1.3 【P0·数据错误】星铁技能名与图标全空

字段名全错：

| 想要 | 实际字段 |
| --- | --- |
| 技能名 | `skill.skill_stages[0].name`（不是 `skill.name`） |
| 技能图标 | `skill.item_url`（不是 `skill.icon`） |
| 分类 | `skill.remake`（普攻/战技/终结技/天赋/秘技） |

**验证**：白露首条 → 「望 、闻、问…蹴！」Lv.3，图标 200。

### 1.4 【P0·数据失真】「霓裳花 ×1」——突破材料数量是假的

yatta 的 `ascension` 形如 `{"100029":1,"104111":2,"104112":3,...}`。
上一版把它当数量渲染，界面出现「霓裳花 ×1」「燃愿玛瑙碎屑 ×2」。

**实测三个角色（胡桃 / 神里绫华 / 旅行者），14/14 条的「值」都等于该材料的 `rank`** ——
它是**稀有度档位**，不是数量。胡桃突破要 168 个霓裳花，怎么可能 ×1。

**修法**：突破材料**不再显示 ×N**，只给图标 + 悬停名字。
真实分档消耗 yatta 没给、米游社也没有公开接口，**不编**。
（天赋材料 `talent[].promote[].costItems` 是真数量，保留。）

### 1.5 【P0·数据错误】旅行者元素显示成「火」

图鉴索引把旅行者按元素拆成 7 条（anemo/geo/electro/dendro/hydro/pyro/cryo），
合并成一条时按 Map 迭代顺序取了第一个 —— 实测是 `Fire`。
于是详情页标签写「火」，而面板里明明是「岩元素伤害加成」。

**修法**：元素**玩家数据优先**（官方按该账号真实形态给的是「岩」）。
**验证**：标签变「岩」，主题色 `#e8c47a`。

### 1.6 【P0·布局崩溃】命座与突破材料两行文字叠在一起

原来是「标签在上、图标在下」的竖排，三行要 162px，
但 600 高的卡片里只剩 68px（头部 93 + 面板 124 + 武器 54 + 圣遗物 67 + 配队 71 + 底栏 24）。

**修法**：改成**横排**（左侧 52px 固定标签 + 右侧图标横排），每行 30px，三行 90px。
图标超过 8 个只画前 8 个 + 「+N」（星铁 18 条技能点，全铺会把行撑成两排）。

### 1.7 【P1·视觉】卡片没拉满、「立绘只剩腰以下」

两个独立问题：

**(a) 没拉满**：`max-width: 1080px` 写死在 1425px 的内容区里，右边空出 340px。
用户原话「也没拉满整个排版」。→ 去掉上限，卡片吃满；信息区 520 → 604。

**(b) 立绘被切成半身**：原神**图鉴 `splash` 是横版 2048×1024（人物只占 56.5% 宽）**，
而**玩家数据 `image` 是竖版 1031×1200（人物占 97.8% 宽）**。
同一个类写死 `cover` 或 `contain`，必然有一种是错的：
- 竖版用 cover → 只截到中间 598px，**头被切掉，只剩腰以下**（截图实锤）；
- 横版用 contain → 人缩成中间一小块，右边空。

**修法**：加载后用游离 `Image` 量真实比例，`h/w > 1.15` 判为竖版：
- 竖版 → `contain` + 底部对齐 + 容器收窄（保证全身）
- 横版 → `cover` + 底部对齐（裁掉两侧透明边，人撑满高度）

### 1.8 【P1·视觉】装饰挂件压在详情卡上

`is-subpage`（隐藏装饰）的名单里没有 `game`，于是右侧「Lv.42 花火小牌」和粉色缎带
直接落在通栏后的详情卡右半边，叠出一个半透明角色残影。
→ 名单补 `game`。

### 1.9 【P2·功能】设置页没有 UID 输入框

图鉴的「我的角色 / 面板」依赖 UID，但界面里没有入口，只能改配置文件，
表现为「图鉴里我的角色永远是暗的」。

**修法**：设置 → 游戏与渠道包 → 「图鉴 UID」，三个游戏各一个输入框 + 保存。
（`save-codex-uid` 专用 action，因为 `settings.codex.uid` 是嵌套对象，扁平 toggle 会写错键。）

### 1.10 【P2·功能】配队推荐

用户要求「自动拉官方推荐配队，或者自动获取常用配队推荐」。查过三条路都不通：

| 路径 | 结果 |
| --- | --- |
| 米游社 / 观测枢「角色推荐配队」接口 | 不存在（只有攻略帖，正文非结构化） |
| 胡桃数据库（miao-plugin 用的 `miao.games/api/hutao`） | 第三方私有服务，需上传玩家数据换统计 |
| yatta / Enka | 只有角色本身，没有配队 |

**所以不冒充官方**：基于玩家角色池 + **官方定位字段**生成候选，标题写明依据。
- 星铁：`base_type` → 命途（毁灭/巡猎/智识/同谐/虚无/存护/丰饶/记忆）
- 绝区零：`avatar_profession` → 职业（强攻/击破/支援/防护/异常/命破）
- 原神：**没有等价字段**（官方只给武器类型），所以只按星级+等级推荐主力三人，
  并在标题写「按星级与等级（这款游戏没有官方定位字段）」。

> 宁可说清楚是本地推荐，也不编一个「官方推荐」的假标签。

---

## 二、改动清单

| 文件 | 改了什么 |
| --- | --- |
| `electron/roster.js` | 加 `stripRichText()`、`STARRAIL_PATH_CN`；`normGenshin` 补 skills/constellations；`normStarrail` 修 properties/skills + 补 constellations/pathName；`normZzz` 保留 profession |
| `electron/codex-sources.js` | 加 `giMaterialNames()`（`/material` 全量表 832 条，解材料名空串）；`giDetail` 材料不再给假数量 |
| `electron/codex-ipc.js` | `fromRoster` 透出 `constellations` / `pathName` / `profession` / `weaponType` |
| `src-esm/views/game/surfaces/codex.js` | `owned` 声明提前（TDZ）；元素玩家数据优先；`afterRenderCodexDetail()` 量图比例；`iconRow` 改横排 + 8 个上限；`teamRecHtml` 配队推荐；`regionZh` 过滤 `MAINACTOR` 等内部枚举；`sourceLabel` 如实写「米游社官方」；`matIconHtml` 去假数量 |
| `src-esm/styles/game.css` | `.cdx-detail` 去 max-width；`.cdx-info` 520→604、纵向留白收紧；`.cdx-hero-art` 加 `.is-tall` / `.is-wide`；`.cdx-info-icons` 改横排；`.cdx-team*` 新增；`.cdx-uid-row` 新增 |
| `src-esm/views/game/index.js` | import + 调用 `afterRenderCodexDetail()` |
| `src-esm/views/chrome.js` | `is-subpage` 名单补 `game` |
| `src-esm/views/settings.js` | 新增「图鉴 UID」设置行 |
| `src-esm/views/actions.js` | 新增 `__act_save_codex_uid` |

---

## 三、实测验收

真机（Electron 45 开发版 + CDP :9333），账号已登录米游社：

| 项 | 结果 |
| --- | --- |
| 原神 旅行者 | 技能 6 / 命座 6 / 突破材料 8 / 面板 8 项 / 武器「试作斩岩」+圣遗物 3 件 |
| 星铁 白露 | 技能 18 / 星魂 6（解锁 3）/ 遗器 6 / 面板 10 项全有名字 |
| 绝区零 艾莲·乔 | 4 个角色，职业「强攻」、元素「冰」 |
| 详情卡 | 1419×600，内容底边 590 < 598，**无溢出、无重叠** |
| 装饰层 | `#page-deco` display:none（游戏页已隐藏） |
| 元素 | 旅行者 = 岩 `#e8c47a`（原为「火」） |
| 数据源标注 | 「米游社官方 · 角色详情与面板」 |

---

## 四、已知缺口（如实标注，不装）

1. **绝区零只有角色列表**：官方 `zzz/index` 只给 `avatar_list`（名字/元素/职业/等级/星级），
   没有技能、驱动盘、面板。`hollow_icon_path` 是竖版立绘可用，但详情内容基本空。
2. **原神没有官方定位字段**：配队推荐只能按星级+等级，不能分出「盾/奶/拐」。
3. **突破材料真实分档数量拿不到**：yatta 只给稀有度档位，米游社无公开接口。
4. **天赋材料明细未上界面**：`talentMats` 数据已抓（含 coinCost），但一屏放不下，暂不显示。
5. **未同步运行副本、未打包、未发版**。

---

## 五、踩坑记录（别再犯）

1. **`owned` 的声明位置**：中途把 `const owned = ownedOf(key)` 挪到使用点之后，
   直接 TDZ 报错 `Cannot access 'owned' before initialization`，
   整个游戏页 `#game-main` 变空 —— 而且**控制台不报红**，只在 `console.error` 里有一行
   `[game] afterRender 失败`。查这类白屏先抓 console.error，别盯 DOM。
2. **yatta 的 `items[id].name` 是空串**：材料名要查 `/material` 全量表。
3. **星铁 `base_type` 是数字不是英文名**：按英文写表 → `pathName: "7"`。
4. **PowerShell 写中文会乱码**：改文件一律用 Python + `io.open(encoding='utf-8')`。
