# 蓝色星原「检查更新 / 预下载」补齐（2026-12-12）

## 一、现象

> 用户：「启动器是不是没做蓝色星原的预下载和更新？你看看，把它们补上」

核对 `electron/game-channels.js`：`azurpromilia` 的 `update` / `predownload` 都是空数组，
注释写的理由是「拿不到可用的逐文件清单，更新必须由官方启动器自己拉」。
结论是**确实没做**——界面上蓝原的服务器行只有「启动 / 编辑 / 生成 / 卸载」，没有更新与预下载入口。

## 二、先确认「我们能不能自己下」（不能）

把本机官方启动器 `H:\AzurPromilia\1.0.1.1\resources\app.asar` 解包后读它的 main.js，
版本与预下载全部走这几个接口：

| 用途 | 接口 |
|---|---|
| 检查版本 | `/pc-launcher/client/gameversion/config` |
| 版本包配置 | `/pc-launcher/client/gameversion/packageconfig` |
| 预下载清单 | `/pc-launcher/client/gameversion/pre/check` |

请求头：

```js
mkGetSign(params) {
  const t = Date.now();
  return { timestamp: t, sign: this.sign(t, querystr(params)) };
}
sign(e, t) { return S.cutils.extApi3(e.toString() + t + Vf.user.utoken); }
```

三个卡点：

1. `extApi3` 是官方启动器自带的原生模块（`node_modules/napi-cutils/build/Release/cutils.node`）；
2. 签名串末尾是 `Vf.user.utoken` —— 用户登录态；
3. 接口域名分两套（国服 `api-grp.manjuu.com` / 国际服 `api-grp-l2.manjuu.com`），
   渠道身份由 `res/app_config.dat` 决定。

自己复刻 = 重写半个官方客户端 + 拿人家的登录态，既不现实也不该做。

## 三、方案：CDP 驱动官方启动器

和现有「启动游戏」同一条通道（`azur-launcher.js` 的 `launchViaAzurLauncher`）：

```
提权拉起 launcher.exe --remote-debugging-port=<port>
  → 连页面 → 挂 m2r.syncGame 监听
  → 发官方自己的 IPC：
       r2m.checkGameUpgrade   检查版本（官方比对后把 btnState 设成 start / upgrade）
       r2m.preDownload        开始预下载
       r2m.gameEntry          btnState==='upgrade' 时点主按钮同一条链路，官方自己下载安装
  → 轮询页面里同步过来的 game 状态（btnState / preDownloadState / targetVersionName）
  → 断开 CDP，**不关**官方启动器（进度与安装在它窗口里看）
```

为什么不自己画进度：官方启动器窗口本来就有进度条，两边各画一套只会出现
「我们 30%、官方 31%」的对不上。我们只负责「一键打开 + 自动点到对应按钮 + 把结论说清楚」。

## 四、改动清单

| 文件 | 改动 |
|---|---|
| `electron/azur-launcher.js` | 新增 `runLauncherTask()` / `openLauncherCdp()` / `sendLauncherIpc()` / `findElevateExe()` 与页面注入脚本 `AZUR_HOOK_EXPR`；导出 `runLauncherTask` |
| `electron/servers-ipc.js` | 新增 `servers:azur-task`，按 `server.channel` → `channelToCode()` 选启动器，调 `runLauncherTask` |
| `electron/preload.js` | `servers.azurTask(input)` |
| `src/views/servers.js` | 蓝原服务器行新增「检查更新」「预下载」两个 `st-tool` 按钮（`canAzurOfficialTask` 门控） |
| `src/views/actions.js` | 新增 `case "azur-task"` 与 `__act_azur_task()`：忙锁、toast 结论 |

门控条件（`src/views/servers.js`）：

```js
const canAzurOfficialTask =
  String(game.builtinKey || '') === 'azurpromilia' &&
  usable &&
  Boolean(server.channel) &&
  Boolean(server.root || server.path);
```

没有安装目录就定位不到启动器，所以不给入口——按惯例「不给点了必然报错的按钮」。

`game-channels.js` 的 `update` / `predownload` **保持空数组没动**：那两个能力位是给
「我们自己的清单下载器」用的，蓝原走的是独立的官方启动器任务，混在一起会让
`servers:update-sophon` 之类通用链路误判成「能下」。

## 五、验证

`.tmp/verify-azur-task.js`（15/15）：

```
PASS  导出 runLauncherTask
PASS  未知任务直接拒绝（不启动任何进程）
PASS  能定位 AZUR_HOOK_EXPR 定义
PASS  注入脚本语法合法   15 行
PASS  注入脚本可执行并返回快照   {"seq":0,"game":{},"text":"检查版本 已安装？"}
PASS  监听到 m2r.syncGame
PASS  状态回读正确（upgrade / ready / 版本号）
PASS  后端注册 servers:azur-task
PASS  后端用了 channelToCode
PASS  preload 暴露 azurTask
PASS  动作层有 azur-task 分支
PASS  动作层函数存在
PASS  界面渲染更新按钮
PASS  界面渲染预下载按钮
PASS  按钮只在蓝原出现
15/15 passed
```

`node --check` 全过：`electron/azur-launcher.js`、`electron/servers-ipc.js`、
`electron/preload.js`、`src/views/servers.js`、`src/views/actions.js`。

## 六、未验证 / 风险（必须知道）

1. **没有端到端实跑**：整条链路要 UAC 提权 + 官方启动器登录态，本机脚本环境里
   没法点 UAC、也没法替用户登录，所以「发 IPC → 官方真的开始下载」这一段未实测。
   首次使用时请观察日志（`写 launch log` 里 `azur-task <task> → {...}`）与官方窗口。
2. **官方启动器已开着时不接管**：现有窗口没有调试端口，硬猜按钮位置很脆，
   所以直接提示「请在那个窗口里点」。要接管得先让用户关掉。
3. **未登录时读不到状态**：`checkGameUpgrade` 依赖登录后的版本接口。读不到 `btnState`
   会明确报「没从官方启动器读到版本状态」，不会假装「已是最新」。
4. **`src-esm/` 未同步**：主窗口仍 `loadFile('src/index.html')`，本次只改了 `src/`；
   若以后切模块版，需要先跑 `_tools/build-esm.js` 重新生成。
5. 官方改 IPC 通道名（`r2m.*`）或状态字段（`btnState` / `preDownloadState`）会让本功能失效，
   失效表现是「没读到状态」，不会误报成功。

## 七、踩坑

1. **asar 里解包要反斜杠**：`@electron/asar` 的 `listPackage` 返回 `\_next\static\chunks\x.js`，
   `extractFile` 必须传 `_next\static\chunks\x.js`（反斜杠），传正斜杠报
   `was not found in this archive`。
2. **别把「没读到状态」当成「已是最新」**：官方状态是异步推过来的，超时读到空对象时
   如果按 `hasUpdate = false` 处理，用户会被告知「已是最新」而实际根本没检查。
   现在 `btnState` 不是 `start`/`upgrade` 一律报错。
3. **官方启动器的 `checkGameUpgrade` 只在 `btnState==='start'` 时执行**：它内部第一句就是
   状态闸门，页面还在 loading 时发过去是空操作。所以必须先等 `ipcRenderer` 就绪再发。
4. **`r2m.preDownload` 只是「触发」**：真正的进度靠 `m2r.syncGame` 回推，
   `preDownloadState` 取值 `none / ready / reDownload / downloading / pause / error`，
   这些值直接从页面 chunk 里读出来的，别自己猜。
