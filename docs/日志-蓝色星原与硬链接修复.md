# 蓝色星原与 B站硬链接新用户 bug 修复日志（2026-11-28）

## 用户诉求（m14153）

1. **蓝色星原新用户根本用不了**，点开始游戏就提示「操作失败，请重试」。
2. **B站硬链接就提示「游戏或者启动器在运行，不能硬链接」**。

## 根因一：蓝色星原「操作失败，请重试」（空 error）

**现象**：点开始游戏，前端弹出 toast「操作失败，请重试」。

**排查链路**：
- 「操作失败，请重试」是 `src/views/toasts.js:24` 的**默认文案**——当 `message` 为 undefined / null / 空字符串时显示。说明主进程返回给前端的 error 是空的。
- 前端调用链：`src/views/actions.js:1352` `api.games.launch(id)` → `src/views/servers.js:691` `launchGameOrExplain`。
- 桥接：`electron/preload.js:263` `launch: (id, options) => ipcRenderer.invoke('games:launch', id, options)`——**直接透传，不拆包**。
- 主进程蓝色星原分支：`electron/games-ipc.js:838` `game.builtinKey === 'azurpromilia'`。

**真因**：蓝色星原分支在 `games:launch` handler 里**直接返回给前端**，但返回的是**嵌套结构**：

```js
// 修复前（bug）
return { handled: true, result: { ok: true, pid, official: true, managed: true } };
return { handled: true, result: { ok: false, error: azurMsg } };
```

而前端读的是**扁平结构**：`result.ok`、`result.error`。因为 `ok`/`error` 被包在 `result` 里，`result.ok` 和 `result.error` 全为 `undefined`，于是走 `else` 分支 `toast(result.error, 'error')`，`result.error` 是 `undefined` → 显示 toast 默认的「操作失败，请重试」。

**对照**：终末地 `tryOfficialLaunch` 内部虽然也返回 `{ handled, result }` 嵌套结构，但它在 1259 行被调用方**拆包**（`if (officialLaunch && officialLaunch.handled) return officialLaunch.result;`），前端最终拿到的是扁平结构，所以没有这个 bug。**蓝色星原分支没有经过任何拆包，直接把嵌套结构抛给了前端。**

## 根因二：B站硬链接「游戏或者启动器在运行」（误判）

**现象**：点 B站硬链接生成，提示「检测到游戏或官方启动器正在运行（XXX）。为避免硬链接写入时被占用…请先完全退出游戏和官方启动器」。

**排查链路**：
- 文案来源：`electron/hardlink-guard.js:111` `assertNoGameRunning()` 抛的错。
- 调用点：`electron/main.js:12104` `hardlinkGuard.assertNoGameRunning([baseRoot, runtime.target], '生成蓝色星原运行时')`。
- 误判来源：`electron/hardlink-guard.js:57` `listProcessesByNames()`——拿**根目录第一层所有 exe 文件名**，用 `tasklist` 查**同名进程**（不区分目录）。

**真因**：蓝色星原客户端目录第一层只有两个 exe：
- `AzurPromilia.exe`（游戏主程序，正常）
- **`UnityCrashHandler64.exe`**（Unity 通用崩溃处理器）

`UnityCrashHandler64.exe` 是 **Unity 引擎的通用崩溃处理器，不属于任何具体游戏**——只要机器上任何 Unity 游戏在跑（甚至其它软件），都会把它带起来。`listProcessesByNames` 拿目录里的 `UnityCrashHandler64` 去全局 `tasklist` 查同名进程，**命中任何机器上跑着的 UnityCrashHandler64**，于是被误判成「蓝色星原在运行」，硬链接被无谓拒绝。

当前这台机器 tasklist 里没有该进程，所以本机不复现；新用户机器上有 Unity 游戏时触发。

## 修复

### 1. 蓝色星原返回扁平结构（`electron/games-ipc.js`）

把蓝色星原分支的三处返回从 `{ handled: true, result: {...} }` 改成扁平结构：

```js
// 修复后
return { ok: true, pid: azurResult.pid, official: true, managed: true };
// ...
return { ok: false, manualOpened: true, reason: azurResult.reason, error: azurMsg };
// ...
return { ok: false, error: azurMsg };
```

**注意**：终末地 `tryOfficialLaunch` 内部的三处嵌套返回**不改**——调用方 1259 行依赖 `officialLaunch.handled` 判断并拆包 `officialLaunch.result`，是设计如此，前端最终收到扁平结构。

### 2. 硬链接守卫过滤通用辅助进程（`electron/hardlink-guard.js`）

新增 `GENERIC_HELPER_NAMES` 集合，在 `listProcessesByNames` 收集 exe 名时过滤掉崩溃处理器 / 崩溃上报 / 平台注入器等**不属于任何具体游戏**的通用程序：

```js
const GENERIC_HELPER_NAMES = new Set([
  'unitycrashhandler', 'unitycrashhandler64', 'unitycrashhandler32',
  'crashpad_handler', 'crashpadhandler',
  'werfault', 'werfaultui', 'wercore', 'wersvc',
  'dwm', 'explorer', 'audiodg',
]);
```

`listProcessesByNames` 收集目录第一层 exe 名后，`.filter((name) => !GENERIC_HELPER_NAMES.has(...))` 剔除这些通用名，不再拿它们去 tasklist 查同名进程。

## 验证

### 语法
- `node --check electron/hardlink-guard.js` → exit=0
- `node --check electron/games-ipc.js` → exit=0

### 硬链接守卫实测（真实 require 调用）
造临时目录 `H:\_hl-test`，放 `svchost.exe`（在跑）、`UnityCrashHandler64.exe`（不在跑）、`AzurPromilia.exe`（不在跑）三个假 exe，调用 `findRunningProcesses(['H:\\_hl-test'])`：
- 返回 83 个进程，**全部是 `svchost.exe`**（在跑，正确命中）。
- **`UnityCrashHandler64.exe` 被过滤掉，未出现在结果里**（修复生效）。
- `AzurPromilia.exe` 本机没在跑，未命中（正确）。

临时目录已清理。

### 蓝色星原返回结构
代码走查确认：蓝色星原分支现在返回 `{ ok, error, ... }` 扁平结构，前端 `actions.js:1359 if (result.ok)` / `1407 toast(result.error, 'error')` 和 `servers.js:692/699/705` 都能正确读取。

## 下一步（待办）

- 按铁律，两处源码改动（`games-ipc.js`、`hardlink-guard.js`）改完后**统一同步运行副本**（`sync-runtime-asar.js`），同步后校验逐字节一致。
- 同步后做一次端到端验证（能起真实 Electron 时用探针，不能起就至少 require 调用验证）。
- 同步运行副本后更新本日志状态。
2026-12-01：用户确认官服和 B 服共用同一个官方启动器，只安装任一版本均需支持，切服配置和实际启动路径必须一致。正在核对历史实现。
2026-12-01：切服与启动共用 resolveLauncher。优先使用手动指定的 exe，其次使用旧的目录设置，自动发现时使用首个可识别入口。三个模块语法检查通过。
2026-12-01：运行副本同步完成，三个改动模块逐字节一致，已重启花筱灵。B 服登录仍待实机验收。
2026-12-01：隔离目录实测以 C000 或 C001 起步时，都能对同一个 launcher.exe 完成 B 服→官服配置切换，旧目录设置也解析为同一入口。实机仍有旧官方启动器实例，花筱灵当前页面未暴露蓝原操作控件，游戏进程及登录页尚未确认。
2026-12-01 00:46：实机从花筱灵切 B 服，C001 写入 H:\AzurPromilia\1.0.1.1，启动命中同目录旧进程 4012。已恢复 C000；旧窗口 4012、12820 已尝试正常关闭，继续复验。
2026-12-01 00:49：正常关闭两套旧窗口后，从花筱灵切 B 服，将 C001 写入 H:\AzurPromilia\1.0.1.1，并用同目录 launcher.exe 启动。00:49:45 出现 AzurPromilia.exe PID 16664。登录画面未取得确认。
2026-12-01：结合一键启动实机日志（PID 16664）与用户亲验已进入 B 服登录界面，B 服登录验收通过，用户已关闭测试游戏。
2026-12-01：官服 C000 已恢复。用户指定发布 v2.14.2，使用 Inno Setup 7 自绘安装器，随后推送并校验三源。
v2.14.2 首次发版预检拦住弹窗文案，已补版本行并按修复条目重跑。
v2.14.2 发版链全部成功，GitHub 清单提交 fe00b738，Gitee 和 GitCode 脚本回读 2.14.2。Inno 安装包 177782162 字节、便携包 213451499 字节、2.14.1 → 2.14.2 增量包 36972 字节。
2.14.2 首发后用户要求补全全部改动，包括小伙伴并入事项及启动器内更新记录，并重发。
已补写 2.14.2 内置新闻、更新弹窗及更新说明，覆盖蓝原、抽卡、硬链接、路径扫描与窗口背景。
2.14.2 重发完成：内置新闻恢复数组结构，与发布包 app.asar 逐字节一致。发布链完成，GitHub、Gitee、GitCode 清单已更新，jsDelivr 已刷新。Inno 177782545 B，便携 213452202 B，增量 37756 B。

2026-12-01：README 顶部添加 Listed in Awesome NTE 徽章（GitHub issue #6）。先仅推 GitHub（commit e1ea4b4cd63cc800d0c30483de10edf06f19439a），用户确认徽章指向 GitHub 后也同步到 Gitee。

2026-12-01：README 顶部改为居中 logo（build/icon.png，宽160）+ 居中标题 + 一行简介 + 居中徽章区；Awesome NTE 徽章单独居中一行。初版用 Markdown 徽章语法放进 <p align=center>，两端都渲染成纯文本链接（失败）；改用纯 HTML <a><img> 标签后两端正常显示。最终 GitHub commit 9618e07466f96d80fd9142d07db3d9c980378a95，Gitee README 已同步，版本同步脚本 DRY 校验通过，用户确认渲染正常。
