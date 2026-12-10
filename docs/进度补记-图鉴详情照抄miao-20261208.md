# 进度补记：图鉴详情页照抄 miao-plugin（2026-12-08）

> 这是对本轮「图鉴难看」的最终收口。做法：**先离线渲染对比，再改启动器**，
> 不再自己凭空设计。

## 一、做了什么

1. **离线渲染对比**（`_cmp.png`）：
   - A 版照抄 miao-plugin 的 `profile-detail` 骨架 → 立绘铺满、信息压右上、数值浮层
   - B 版是原来的（横幅 300px + 内容在下方）
   - 结论：A 明显体面，按 A 改。

2. **把详情页改成 miao 骨架**（`src-esm/views/game/surfaces/codex.js` + `styles/game.css`）：
   - `.cdx-hero` 立绘大面积铺（对应 `.main-pic`，`object-fit:contain` 不裁人物）
   - `.cdx-hero-info` 绝对定位压右上（对应 `.detail`）
   - `.cdx-hero-name` 42px 大字 + 多层 text-shadow（对应 `.char-name` 50px）
   - `.cdx-hero-facts` 半透明模糊浮层 + 隔行深浅（对应 `.char-attr`）

3. **窄容器适配**（离线验证踩了三个坑）：
   - 只有 `right` → 名字顶出容器右边被裁
   - `left:40%` → 名字仍可能溢出
   - 现在 `left:46%` + 名字 `nowrap+ellipsis` → 长名字完整可读，不溢出

4. **修 MARKS**：`cdx-banner` 改成 `cdx-hero` 后同步报「改动标记缺失」，已更新。

## 二、当前状态

- 真机验证通过：技能 7 / 命座 6 / 材料 14，零异常
- 详情页已是 miao 骨架，列表页仍是官方观测枢风格（头像 + 名字 + 称号）

## 三、遗留

- 绝区零竖版立绘（1268×1716）在横版容器里 `contain` 显示较小，
  要不要针对竖版立绘做特殊裁切，待用户看效果后定。
- 绝区零中文名仍未接入（见 `调研-绝区零中文名-20261208.md`）。
