# 蓝原国际服硬链接卡死修复（2026-12-06）

## 报障

> 别的用户反馈，蓝原国际服硬链接会卡住，提示清除官服文件那里，但走一半就完全卡死了，也没下 30 多 G 的差异文件。

现象拆开是三件事：

1. 界面上停在「清理官服文件」那一步，进度条再也不动；
2. 剩下的 8430 个差异文件（31.31 GB）一个都没下来；
3. 就算最后自己退了，界面也可能报「完成」，点启动进不去。

## 根因

### ① 下载没有超时（真凶）

`azur-channel-files.js` 里国际服差异文件是串行 `await fetch()` 下载的。

```js
// 旧写法
const res = await fetch(url, { signal: AbortSignal.timeout(...) });
const buf = Buffer.from(await res.arrayBuffer());
```

问题有两层：

- 国际服 CDN（`syncstation-rgn1.jimi-global.com`）在部分网络下**半开**：TCP 连得上、请求发得出去、对端一个字节都不返回也不关连接。没有超时的 fetch 会一直挂着，而它是串行队列的第一个 await —— 整条链路就此停死，界面看起来就是「卡在清理官服文件」。
- 原来那个「15 分钟超时」也是假的：`signal` 来自 `cancel-signal.js` 的 `createCancelSignal()`，返回的是**真 AbortSignal 实例**（上面挂了 `cancelled/paused` 访问器），恒为 truthy，所以 `signal || AbortSignal.timeout(15min)` 的右边永远不生效。

### ② 大文件整个读进内存

515 MB 的分块用 `arrayBuffer()` 一次性读，内存峰值翻倍；期间不报字节，进度条也纹丝不动。

### ③ 没下完也照写配置（「报完成、进不去」）

`main.js` 的 `prepareAzurRuntimeJob` 里，`ensureChannelRuntime` 无论 `ok` 与否都继续往下走，最后 `return { ok: true }` 把 `server.path` 写进配置。国际服缺 8430 个文件必然开不了，但界面报的是完成。

### ④ 中途补的「必须中止」被自己吞掉

上一轮加的中止判断写成了在同一个 `try` 里 `throw`，而这一层 `catch` 的语义是「自愈失败不拦启动」（B 服 少几个渠道件照样能开），于是异常被当场吞掉、只写一行日志，然后照样往下写配置 —— 中止等于没写。

### ⑤ `errors` 未定义时会抛 TypeError

`ensureGlobalRuntime` 的「已就绪」早退分支只返回 `{ ok, skipped, note }`，没有 `errors`；后面日志直接取 `channelFiles.errors.length`，就绪状态下会崩在写日志这一行。

## 改动

### `electron/azur-channel-files.js`

新增下载层（文件头 2026-12-06 段有完整说明）：

| 项 | 值 / 做法 |
| --- | --- |
| 空闲超时 | 30 秒一个字节都没来 → 判死重试（正常 CDN 首字节 1~2 秒） |
| 单次封顶 | 20 分钟，防「龟速但一直在动」把用户拖死 |
| 重试 | 每文件 3 次，退避 1s / 3s / 8s；4xx（除 408/429）不重试 |
| 最坏耗时 | 30 + 1 + 30 + 3 + 30 ≈ 94 秒后报错并给出明确文案，不再无限等 |
| 写入方式 | 流式写临时文件 + 边下边算 MD5，不再整读内存 |
| 连接预检 | 下载前先 `probeCdn` 探最小文件，连不上立刻说「请开加速器」，不让第一个 fetch 永久挂着 |
| 熔断 | 连续 5 个文件下载失败即停手，并提示「已下好的 N 个文件下次不会重下」 |
| 续跑标记 | `.hxl-azur-progress.json` 记已完成 rel，重跑不再全量核 31 GB 的 MD5 |
| 断链安全 | 先 `rename` 把旧目标挪走，再 `rename` 落位，避免写穿国服本体的硬链接 |
| 取消 | `isCancelled` 认 `cancelled` 和 `aborted` 两种，取消返回 `ECANCELED` 并保住进度标记 |
| 进度 | 最快 400ms 一次，报当前文件名和已下/总 MB |
| 导出 | `__test__` 暴露 `downloadToTemp / probeCdn` 供隔离实测 |

### `electron/main.js`

```
let azurFatal = null;                       // 致命错误收集，catch 之后再抛
const azurIsGlobal = /^(global|国际服|c500)$/i.test(channel);
try { ...; if (C500/国际服 && !ok) azurFatal = new Error(...); }
catch (e) { 记日志; if (azurIsGlobal) azurFatal = azurFatal || e; }
if (azurFatal) throw azurFatal;            // ← 真正中止，不再写进配置
```

顺带把 `channelFiles.errors` 改成 `channelFiles.errors || []`，修掉 ⑤。

## 验证（隔离环境，真 require + 真调用）

`node --check electron/azur-channel-files.js`、`node --check electron/main.js` 通过。

探针脚本 `H:\deepseek-harness\default-workspace\_azur_verify.js`（真 CDN，非 mock）：

| 用例 | 结果 |
| --- | --- |
| 已就绪（`G:\VelaRuntimes\azurpromilia\global`，stamp 齐） | 93 ms，`ok:true skipped:true`，不碰任何文件 |
| 正常下载（`wikxx1thnor6k5mac7sx2a.r`，20078 B） | 2050 ms，落地 20078 / 期望 20078，MD5 校验通过 |
| 预检-不可达（`127.0.0.1:1`） | 1 ms，`ok:false`，不等待 |
| 预检-真 CDN | 250 ms，`HTTP 200` |
| **半开连接**（本机服务收请求不回字节） | **94054 ms 抛 `ETIMEDOUT`，文案「连接超时（30 秒没收到任何数据）」**，不再无限挂 |
| 取消信号 | 823 ms 抛 `ECANCELED` |

失败分支返回值（决定 main.js 是否中止）：

```
国际服目录不存在 → {ok:false, errors:["目录不存在：…"], code:"C500"}   ← 有 code，main.js 必中止
B服目录不存在    → {ok:false, errors:["目录不存在：…"]}                ← 无 code，按老规矩不拦启动
官服             → {ok:true, skipped:true}                             ← 不动
```

## 界面侧

`src-esm/views/modals.js` 现有收尾逻辑已覆盖这几种结局，**未改动**：

- 抛错：写 `errorBox`、恢复「重新开始」按钮、隐藏取消/暂停/最小化；
- 用户取消：`cancelled` 直接 toast + 关窗，不报红。

## 未做 / 遗留

1. **没有打包，也没有同步 asar**（用户 2026-12-06 20:46 明确要求「别打包」）。改动只在源码 `H:\花筱灵启动器-源码`，运行副本 `H:\花筱灵启动器\resources\app.asar` 仍是 12-06 10:22 那份，重启也不会带上本次修复。
2. 真实「半开连接」只在本地复现（本机不回字节的假服务），没有在用户那台真实网络环境里跑完整 8430 文件链路 —— 差异文件总耗时取决于带宽，无法在验证里压缩。
3. 半开连接的最坏耗时是 94 秒/文件；如果某台机器的网络是「大量文件都半开」，熔断会在连续 5 个失败后停手（约 8 分钟），不会跑几十小时，但也意味着这类网络必须先解决加速器问题。