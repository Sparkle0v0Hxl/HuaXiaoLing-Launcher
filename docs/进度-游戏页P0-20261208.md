# 进度日志 · 游戏页 P0 + 工具页收窄（2026-12-08 凌晨）

> **这份是「中途落盘」的进度记录**，防上下文压缩失忆用。
> 收工时的完整版见 `日志-游戏页P0与工具页收窄-20261207.md`。
>
> **最新进展（04:10）：图鉴 P1 已做完并跑通**，见文末「八、图鉴 P1」。

---

## 八、图鉴 P1（2026-12-08）

### 8.1 数据源：设计文档 §9.2 已按实测改写

Hakush.in **已从公共 DNS 消失**（8.8.8.8 权威查询无记录），文档列的备份 Ambr / Yatta 也不可用。
已改写 §9.2 与 §13，改为按游戏分派：

| 游戏 | 源 | 实测结果 |
| --- | --- | --- |
| 原神 | `gi.yatta.moe/api/v2/chs/avatar[/{id}]` | 138 条 → 去重后 **126**；技能 7 / 命座 6 / 材料 14 |
| 星铁 | `Mar-7th/StarRailRes` `index_min/cn/` | **99** 角色；技能 806 / 命座 654 / 光锥 172 / 遗器 64 / 材料 4141 / 成就 1993 |
| 绝区零 | Enka store `zzz/avatars.json` | **65** 角色；**缺中文名**（只有内部代号） |

### 8.2 新增文件

```
electron/codex-sources.js          三个源的拉取 + 归一化（唯一数据转换处）
electron/codex-ipc.js              codex:index / detail / update / clear + 版本化落盘
src-esm/views/game/surfaces/codex.js   图鉴面（列表/详情/筛选/搜索）
```

改动：`main.js` 注册 `installCodexIpc`、`preload.js` 暴露 `codex.*`、`styles/game.css` 加图鉴样式。

### 8.3 版式：查了官方与 miao-plugin 才定下来

调研记录见 `docs/调研-角色图鉴参考做法-20261208.md`。关键结论：

**官方观测枢（米游社）的列表卡结构**（实拉接口核对，140/140 条）：
```
col_per_row=3, display_type=collectionAvatar
每条 = icon(方形头像) + title(名字) + summary(称号·名字) + corner_mark(角标)
筛选维度 6 个：地区 / 星级 / 神之眼所属 / 元素 / 武器 / 特殊机制
```

**miao-plugin 的详情页结构**：
- `.main-pic { width:1400px; height:500px }` 立绘大面积铺 + 负 margin 居中
- `.detail { position:absolute; right:20px; top:20px }` 信息压在图上
- `.char-name { font-size:50px; text-shadow: 多层 }` 名字超大 + 阴影
- `.char-attr { backdrop-filter:blur(2px); rgba(0,0,0,.2) }` 数值半透明浮层、隔行变色

**我踩过的两次方向错误**（记录在案，别再犯）：
1. 第一版：头像 + 下方一整条灰条 → 头像被裁成证件照，灰条又和技能卡同款，整面像证件照墙；
2. 第二版：改用立绘当列表封面 → **方向反了**。官方列表恰恰用方形头像，
   立绘是详情页横幅才用的（miao-plugin 也是这个分工）。

最终版式：
- **列表**：头像在上 + 独立信息区（名字 / 称号 / 元素·武器），对齐官方；
- **详情**：立绘大横幅（300px，`object-fit:cover`、`object-position:72% 22%`）+ 名字 34px 压在渐变上 + 技能带图标。

### 8.4 补齐的字段

| 字段 | 来源 | 说明 |
| --- | --- | --- |
| **honor（称号）** | 官方观测枢 `summary` | yatta 索引里没有，按**名字精确匹配**补；124/125 对上，41+ 个拿到称号 |
| 技能图标 | 官方 `talent[].icon` | 实测 `Skill_A_01.png` = 128×128，可取 |
| 命座图标 | 官方 `constellation[].icon` | 同上 |
| 地区中文 | 本地 `REGION_ZH` | 实测有 `SNEZHNAYA_STAR` 这类带后缀的值，先精确再剥后缀 |

### 8.5 筛选器：从 3 个补到 5 个

元素 / 星级 / **武器** / **地区** / 排序。官方有 6 个，缺的「神之眼所属」「特殊机制」
数据源没给，**不做假**。

### 8.6 验收

| 项 | 结果 |
| --- | --- |
| 原神图鉴列表 | 126 卡、5 个筛选器、90/126 张图已加载 ✅ |
| 原神角色详情 | 技能 7 / 命座 6 / 材料 14、立绘加载 ✅ |
| 星铁 / 绝区零 | 索引可取（99 / 65）✅ |
| 图鉴落盘 | `userData/codex/<game>.json`，一次拉全量后进图鉴不再等网络 ✅ |
| 异常 | 0 ✅ |

### 8.7 已知缺口（如实标注，不装）

1. **绝区零缺中文名**：Enka 只给内部代号（`Avatar_Female_Size02_Anbi`）。
   试过 Dimbreath TextMap(404)、nanoka(404)、zzz.yatta.moe(域名不存在)、
   米游社 zzz wiki 接口(404)，全失败。界面按 `nameIsInternal` 标记如实显示。
2. **官方详情接口没拿到**：`/v1/content/info` 路径找对了（从 Nuxt bundle 挖出），
   但传 `content_id` 一律 `-2010 内容不存在`。没摸到真实结构，所以**没照它写**。
3. **材料没有图标**：只有名字 + 数量，Enka 的 items 表还没接。
4. 星铁 / 绝区零的详情页尚未逐个真机验证（只验了原神）。

---

## 一、当前状态（截至 2026-12-08 00:20）

**已同步到运行副本、已真机验证通过的部分：**

| 项 | 状态 |
| --- | --- |
| 游戏页壳（rail + tabbar + 四容器 patch） | ✅ 已验证 |
| 概览面（hero + 便笺 + 仪表盘 + 功能卡 + 灰条目 + 相关功能 + 资料站 + 最近游玩） | ✅ 已验证 |
| 每日便笺（森空岛 / 米游社四态） | ✅ 已验证（真实 401 场景正确显示「需要重新登录」） |
| 10 个游戏图标（exe PE 资源提取 + 商店图标兜底） | ✅ 已验证 |
| 插件面（复用 pluginsView bodyOnly，右上角浮层按钮） | ✅ 已验证（截图 `_hxl_plugins4.png` 铺满整行） |
| 工具页收窄为画质配置页 | ✅ 已验证 |
| 侧栏顺序（主页/启动页/游戏/抽卡/画质/音乐/动态/下载/设置） | ✅ 已验证 |
| 默认关闭闸门（codex.enabled=false） | ✅ 已验证 |

**正在做（未完成）：**

1. **`src/styles.css` 花括号配平 −1 的排查**
   - 已确认：第一个负深度在**第 7707 行**，且当时「未闭合块栈」是**空的** →
     说明 7707 那个 `}` 之前所有块都已闭合，它是**多出来的一个**。
   - 下一步：往 7707 之前找，看哪一段是「多写了一个 }」而不是「少写了一个 }」。
   - 注意：这**极可能是历史遗留**（v2.15.1 原件同样 −1），不是本轮引入；
     但它会让我的 `_hxl_css_check.js` 永远报红，需要定案。

2. **全站最终验收 + MARKS 复验 + 逐字节比对**（每次改动后都要重跑）

3. **更新完整日志**（`日志-游戏页P0与工具页收窄-20261207.md`）

---

## 二、本轮所有改动清单（便于回退与接手）

### 2.1 新增文件

```
src-esm/views/game/index.js                    壳 + 事件委托 + 便笺/插件接线
src-esm/views/game/caps.js                     能力矩阵归一 + 游戏图标 URL
src-esm/views/game/caps-snapshot.js            自动生成（别手改）
src-esm/views/game/state.js                    模块内单例状态
src-esm/views/game/surfaces/overview.js        概览面
src-esm/views/game/surfaces/note-live.js       每日便笺（森空岛/米游社）
src-esm/views/game/surfaces/plugins-surface.js 插件面（复用 tools.js）
src-esm/styles/game.css                        游戏页样式（独立文件）
src-esm/assets/game-icons/*.png                10 个官方游戏图标 256×256
scripts/game/gen-caps-snapshot.js              生成能力矩阵快照（含按厂商排序）
scripts/game/extract-game-icons.py             从 exe 的 PE 资源提取图标
scripts/game/fetch-missing-icons.py            本机未装的游戏取官网站标
```

### 2.2 改动的既有文件

| 文件 | 改了什么 |
| --- | --- |
| `src-esm/index.html` | 加 `styles/game.css` link；侧栏加「游戏」项；侧栏顺序重排（主页/启动页/游戏/抽卡/画质/音乐/动态/下载）；「工具」改名「画质」并换 monitor 图标 |
| `src-esm/app.js` | `PAGE_META` 加 `game`；`tools` 改名为「画质配置」/eyebrow=GRAPHICS |
| `src-esm/views/chrome.js` | `render()` 视图映射加 `game: gameView`；afterRender 调 `afterRenderGame()`；`applySettings()` 加 codex 开关闸门；`navigate()` 加游戏页闸门 |
| `src-esm/views/tools.js` | `pluginsView(options)` 加 `bodyOnly`；`toolsView()` → 画质页；旧实现改名 `toolsCapabilitiesView()` 保留可回退 |
| `src-esm/views/settings.js` | 「游戏」组加「游戏页（资料与图鉴）」开关（专用 action `toggle-codex`） |
| `src-esm/views/actions.js` | 新增 `__act_toggle_codex`（嵌套 codex 对象，不能用扁平 toggle-setting） |
| `electron/settings-ipc.js` | `codex` 进白名单 + 形状归一化 |
| `electron/main.js` | `defaultSettings()` 加 `codex` 默认值（enabled:false） |
| `src/styles.css` | `.page-deco` 加 `--deco-safe-right`；4 个右侧挂件改相对安全边界定位 |
| `.tmp/sync-runtime-asar.js` | MUST_HAVE 加 6 个新文件 + 10 个图标；MARKS 加 16 条断言（已剔除 `scripts/` 相关，那些不在 asar 里） |

---

## 三、用户在本轮提出的 9 条要求（逐条对照）

| # | 要求 | 落地情况 |
| --- | --- | --- |
| 1 | 侧栏顺序：主页/启动页不变，游戏→抽卡→工具→动态→下载 | ✅ |
| 2 | 游戏名在图标下面，缩写不好看 | ✅ 竖排，完整显示 |
| 3 | 「N 项」计数没必要 | ✅ 已删 |
| 4 | 同厂商聚拢，崩坏3 排米哈游最后 | ✅ `WITHIN_VENDOR` 排序 |
| 5 | 蓝色星原该叫「蓝色星原」，旅谣是后缀 | ✅ `RAIL_SHORT` 按主体名取 |
| 6 | 装饰避开卡片区域 | ✅ `.page-deco` 安全边界 |
| 7 | 图标小一些、不用滑动 | ✅ 32px / 一屏放下 |
| 8 | 插件挪到游戏页，位置和工具页一样（右上角） | ✅ 插件面 + 右上角浮层按钮 |
| 9 | wiki 那些功能也得挪全 | ✅ 复用 `GAME_WIKI_SITES`（原来我硬写的那份 4 处 URL 全错） |

---

## 四、踩坑记录（后续别再重犯）

1. **ESM 相对路径少一层 = 整页白屏，只有一条 404**
   `views/game/surfaces/*` 回 `src-esm/` 要**三层**。查法：CDP `Network.responseReceived` 抓 4xx。
   已写 `_hxl_check_imports.js` 静态校验（19 条 import 全通过）。

2. **`closeModal()` 先清 DOM 再调 onClose** → 想保住界面只能放 `taskModalGuard`。

3. **MARKS 只能断言进 asar 的文件**。`scripts/**` 不在 `build.files` 里，登记进去同步必报
   `was not found in this archive`（连踩两次，已全部剔除）。

4. **`versionName` 可能是活动名**（终末地实测「穿越甚大蘑境与你相逢」）→ 取版本号只认
   「数字开头、≤12 字符、无空格」。

5. **PowerShell 吃引号**：带 `"`/`$`/`&&` 的命令一律写成 `.js` 文件再跑。

6. **`pluginsView` 的空态会挤在 280px 左列**（`.plugin-layout` 是两列网格，没插件时右列空）
   → 用 `:not(:has(.plugin-card))` 收成单列。

7. **切面时页头按钮不会自动更新**（壳不重建，只 patch #game-main 与 tabbar）
   → 必须单独 `syncHeadActions()`。

---

## 五、下次接着做（按顺序）

1. 定案 `src/styles.css` 的 −1（第 7707 行多一个 `}`，往前找）
2. 跑 `_hxl_final.js`（全站 9 页 + 10 游戏）+ `_hxl_verify_marks.js` + `_hxl_verify_bytes.js`
3. 更新完整版日志 `日志-游戏页P0与工具页收窄-20261207.md`
4. 确认运行副本能正常启动

**没做的事（明确）：**
- 图鉴（P1）还没做，进「图鉴」面是占位
- 没有打包、没有发版
