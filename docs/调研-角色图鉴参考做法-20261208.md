# 参考调研：官方观测枢 / miao-plugin 怎么做角色图鉴

> 2026-12-08。这份记录**只写查证过的事实**，不写猜测。
> 目的：停止盲改，先把「别人怎么做」弄清楚。

---

## 一、miao-plugin（云崽生态里画面板最成熟的一支）

仓库：`github.com/yoimiya-kokomi/miao-plugin`
相关文件：`resources/character/profile-detail.html` / `.css`（角色详情）、`avatar-list.html` / `.css`（角色列表）

### 1.1 角色详情的版式（profile-detail）

| 手法 | 代码证据 |
| --- | --- |
| **立绘是主角，大面积铺** | `.main-pic { width:1400px; height:500px; background-size:contain; margin-left:-545px }` |
| 立绘靠负 margin 居中（不是 flex 居中） | 同上 `margin-left:-545px` |
| **信息块绝对定位压在立绘上** | `.detail { position:absolute; right:20px; top:20px }` |
| **名字超大 + 多层阴影** | `.char-name { font-size:50px; text-shadow: 0 0 3px #000, 2px 2px 4px rgba(0,0,0,.7) }` |
| **数值条半透明 + 模糊，压在图上** | `.char-attr { backdrop-filter:blur(2px); background:rgba(0,0,0,.2); border-radius:8px }` |
| 数值条**隔行变色** | `.char-attr li:nth-child(even){background:rgba(0,0,0,.4)}` / `odd{rgba(50,50,50,.4)}` |
| 每个数值带小图标 | `.char-attr li .icon i { background-image:url("./imgs/icon.png"); background-size:auto 16px }` |
| 天赋等级用**图标 + 数字角标**，满级打「皇冠」 | `.talent-icon { }` / `.talent-crown` / `strong>{{talent.level}}` |

**核心思想**：立绘占满视觉，文字与数值以半透明层压在图上，靠阴影保证可读。
不是「左边一张小图、右边一列表单」。

### 1.2 角色列表的版式（avatar-list）

| 手法 | 代码证据 |
| --- | --- |
| 顶部横幅 + 圆形头像 | `.user-banner .face { width:70px; height:70px; border-radius:50%; border:3px solid #fff }` |
| 右上角**横排统计胶囊** | `.user-banner .stat { position:absolute; right:0; top:0; border-radius:29px }` |
| 统计胶囊**隔行深浅**、圆角 29px | `.stat-li:nth-child(odd){rgba(255,255,255,.65)}` |
| 探索度用**图形条**（背景图 + 百分比） | `.exploration .item { width:82px; height:102.5px; background:url(exploration.webp) }` |

---

## 二、官方观测枢（米游社）

接口：`https://api-takumi-static.mihoyo.com/common/blackboard/ys_obc/v1/home/content/list?app_sn=ys_obc&channel_id=25`

### 2.1 列表页的真实结构（实拉到的数据）

```
栏目: 角色 (channel_id=25)
展示配置: col_per_row=3, display_type=collectionAvatar
条目数: 140
```

单条字段（全部）：

```json
{
  "content_id": 507503,
  "title": "兹白",
  "ext": "{\"c_25\":{\"filter\":{\"text\":\"[\\\"地区/璃月港\\\",\\\"星级/五星\\\",\\\"神之眼所属/未知\\\",\\\"元素/岩\\\",\\\"武器/单手剑\\\",\\\"特殊机制/月兆\\\"]\"}}}",
  "icon": "https://act-upload.mihoyo.com/wiki-user-upload/.../xxx.png",
  "summary": "驹隙隐泉 · 兹白",
  "corner_mark": "None",
  "alias_name": "",
  "bbs_url": "",
  "avatar_url": "",
  "article_user_name": "",
  "article_time": "0"
}
```

**关键事实**：
1. 官方用**方形头像（icon），不是立绘**，三列布局；
2. 每条都有 **`summary` 称号**（格式「称号 · 名字」，如「驹隙隐泉 · 兹白」）；140/140 都有；
3. 筛选维度比我们更细：**地区 / 星级 / 神之眼所属 / 元素 / 武器 / 特殊机制**（我们只有元素 + 星级）；
4. `corner_mark` 是角标字段（当前全是 `None`，但预告角色标题里带 `【预告】`）；
5. 官方 140 条 vs 我们 126 条：差的主要是**旅行者按元素拆成 7 条**（官方拆，我合并了）和 2 个预告角色。

### 2.2 详情接口：**没拿到**

试过的路径（全部失败）：

| 路径 | 结果 |
| --- | --- |
| `/common/blackboard/ys_obc/v1/content/info?content_id=xxx` | `-2010 内容不存在` |
| 同上 + `channel_id=25` | 同上 |
| 同上 + `Referer/Origin` | 同上 |
| `/v1/content/detail`、`/content/detail`、`/home/content/detail` | 404 |
| `baike.mihoyo.com/ys/obc/v1/content/info` | 返回 HTML 壳，不是 JSON |

从 Nuxt bundle（`/ys/obc/_nuxt/*.js`，共 4 个、最大 6.1MB）里挖到的接口清单：

```
/v1/content/selector
/v1/content/is_allow_correct_error
/v1/content/correct_error
/v1/content/channel
/v1/content/latest
/v1/home/content/list
/v1/content/info
/v1/content/pv
/v1/content/contribution
/v1/content/report_error
```

**结论**：`/v1/content/info` 路径找对了，但传 `content_id` 拿不到 ——
说明要么参数名不对（可能叫 `id` / `post_id`），要么这类内容（角色）不走 `content/info`。
**没有拿到官方详情的真实结构**，所以不应该照它写。

> 下一步如果要继续挖：用 Electron 开 `webRequest.onBeforeRequest` 抓真实请求最直接。
> 但**本机 `花筱灵启动器.exe` 会忽略脚本参数、总去加载自己的 main.js**（多次踩到），
> 所以要么用真实的 `node_modules/electron/dist/electron.exe`，要么在页面里注入 hook。
> 本轮时间没走到那一步，如实记在这里。

---

## 三、对我们图鉴的结论

### 3.1 已经做对的

- 数据层：三个源按游戏分派、归一化、版本化落盘（原神 126 / 星铁 99 / ZZZ 65）；
- 技能/命座/材料/属性都拿到了（原神单角色：7 技能 / 6 命座 / 14 材料）；
- 前端内存过滤、竞态令牌、四态处理。

### 3.2 明显不如官方的（按重要性）

| # | 问题 | 官方/miao 怎么做 | 我们怎么改 |
| --- | --- | --- | --- |
| 1 | **没有称号** | 官方 140/140 都有 `summary`（「列律名虚 · 米提亚」） | 从官方列表按名字映射（实测 124/125 能对上，41+ 个拿到称号） |
| 2 | **筛选维度太少** | 官方 6 个维度：地区/星级/神之眼/元素/武器/特殊机制 | 补「地区」与「武器」两个；星级/元素已有 |
| 3 | **详情没有视觉重心** | miao：立绘大面积铺 + 信息绝对定位压上 + 多层阴影 | 已改：横幅 260px 立绘 + 名字 34px 压在渐变上 |
| 4 | **技能缺图标** | miao：天赋图标 + 等级角标 | 官方 `talent[].icon` 实测可取（128×128），已接 |
| 5 | **材料没有图标** | — | 材料只有名字，官方给的是 item id；Enka 的 `items` 表还没接 |
| 6 | **卡片信息太少** | 官方卡 = 头像 + 名字 + 称号 + 地区 + 角标 | 当前只有名字 + 星级 + 元素 |

### 3.3 立绘 vs 头像的结论

**推翻我之前的判断**：官方用**方形头像**做列表卡，不是立绘。
立绘（`UI_Gacha_AvatarImg_*`，2048×1024）更适合**详情页的大横幅**，
miao-plugin 也是这么分工的（列表用头像、详情用立绘）。

所以正确做法是：
- 列表卡 → 方形头像 + 名字 + 称号 + 地区（对齐官方）
- 详情 → 立绘大横幅（对齐 miao-plugin）

我之前把列表也改成立绘，方向错了。
