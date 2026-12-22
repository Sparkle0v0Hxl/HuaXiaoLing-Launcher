# 运行时更新后自动同步执行器（A2 核心）Implementation Plan（已完成）

> 状态（2026-12-16）：执行器、设置开关、各游戏更新后钩子、蓝原三渠道与白银逐文件判定均已合入；`node --test scripts/dev/test-runtime-sync.cjs scripts/dev/test-runtime-sync-hooks.cjs scripts/dev/test-hardlink-chain.cjs` 共 23 项全绿。

**Goal:** 新增通用执行器，把目标运行时目录与官方清单对齐：清单内相同文件链接复用、不同/缺失文件走目标渠道下载、清单外文件先备份再删除，受保护的可写文件永不跨渠道共享或覆盖。

**Architecture:** 新增 `electron/runtime-sync.js`。调用方传入规范化清单 `[{ rel, size, md5 }]`、目标渠道下载回调 `downloadFile(entry, tempPath)` 和可选源目录；执行器负责校验、硬链接、临时文件下载、备份替换与删除备份清单。各游戏官方清单解析和调用点在后续任务接入。

**Tech Stack:** Node.js 26、`node:test`/`node:assert/strict`、CommonJS、`electron/link.js`、`electron/runtime.js`。

---

### Task 1: 通用同步执行器

**Files:**
- Create: `electron/runtime-sync.js`
- Test: `scripts/dev/test-runtime-sync.cjs`

- [x] 写失败测试 `scripts/dev/test-runtime-sync.cjs`：受保护路径判定、源端同内容链接、下载替换、清单外文件备份删除、受保护文件不覆盖、错误源不链接、自定义 verifyFile / isProtected。
- [x] 实现 `electron/runtime-sync.js`：导出 `isProtectedPath`、`normalizeManifest`、`syncRuntimeTree`。
- [x] 新增 `electron/runtime-sync-adapters.js` + `scripts/dev/test-runtime-sync-hooks.cjs`：鸣潮 md5 清单、Yostar CRC64 清单、方舟国服/B服/台服 md5 清单、蓝原三渠道（官方清单 + 渠道件兜底）、更新后刷新目标渠道元数据。
- [x] `main.js` 的 `invalidateRuntimesAfterUpdate` 接入各游戏自动同步（银白/鸣潮/方舟/蓝原/终末地）并修复 `silverPackages` 未引入问题。
- [x] 运行 `node --test scripts/dev/test-runtime-sync.cjs scripts/dev/test-runtime-sync-hooks.cjs scripts/dev/test-hardlink-chain.cjs` 确认全绿（23 项）。
- [x] 语法检查与 `node scripts/dev/check-load-order.cjs` 回归；运行副本 `H:\花筱灵启动器\resources\app.asar` 已重建同步（348 条目）。

## Self-Review

- 覆盖 A 的「同内容链接 / 差异或缺失走目标渠道下载 / 清单外删除并写备份清单 / 可写文件白名单」。
- 下载器、取消信号、进度回调均作为参数注入，后续接蓝原、白银和其他游戏。
- 后续计划：接各游戏清单与 `downloadFile`、`main.js` 调用点、设置总开关、蓝原/白银逐文件判定。
