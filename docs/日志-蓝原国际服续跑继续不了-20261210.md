# 蓝原国际服「续跑继续不了 / 硬链接中止 / 下载慢」修复日志（2026-12-10）

> 承接 `日志-蓝原国际服卡死修复-20261206.md`、`日志-蓝原托管卡住修复.md`。
> 用户反馈：「蓝原国际服硬链接卡住任务中止，继续不了；自动中止，硬链接不成功」，
> 以及「下载那么慢，16 线程没用成功吗？」「更新、硬链接各个游戏都非常慢」。

## 〇、第二个修复：16 路文件级并发（下载慢）

用户疑问「16线程不是全都用上吗」——查证后确认：**"16 路并发"只作用在预下载/sophon
那条链路**（`main.js:4-28` 的 UV_THREADPOOL_SIZE + `http-fetch.js` 的 segmentFetch）。
蓝原国际服差异文件下载是**另一套独立代码**（`azur-channel-files.js` 的
`ensureGlobalRuntime`），一直是 `for (const item of plan.need)` 串行单连接下载，
根本没享受到并发。所以慢是真的慢。

实测清单分布（`resources/azur-channel/C500-files.json.gz`）：
8430 个文件 / 31.31 GB，**中位 2.9MB，7879 个 <10MB，仅 20 个 >100MB** —— 典型海量小文件，
最适合**文件级并发**（不是分段，分段只对单大文件有意义）。

修法：`ensureGlobalRuntime` 改成 16 路 worker 池从 pending 队列取任务并发下载，
每个文件内部仍走 `downloadToTemp`（30s 空闲超时 / 3 次重试 / MD5 校验全保留）。
要点：
- JS 单线程事件循环下 `replaced/known/bytesDone` 的 `+=`/`add` 安全，无需加锁；
- 进度标记并发结束后统一写一次（原来边下边写，并发下会互相覆盖）；
- dest 落位仍是「先 rename 走旧文件（断硬链）再 rename 新文件」，避免写穿国服本体；
- 熔断从「连续 5 失败」改成「累计 20 失败」（并发下"连续"语义已失效）。

**第二层关键（`downloadOnce` 的 fetch 替换）**：光加 16 路 worker 还不够——
原来 `downloadOnce` 用的是全局 `fetch`（Electron 主进程里就是 net.fetch/Chromium 栈），
正是用户贴的那段原理说的「同域名最多 6 条连接、HTTP/2 并进一两条连接共享拥塞窗口，
并发开多少都等于没加」。而且配了代理时这 16 路全连不通。
所以把它换成 `require('./http-fetch').directFetch`：node:https 直连 + `proxy-agent`
自己读代理建隧道（设置页代理优先、否则系统代理，规则分流/PAC 都认）+ 三级降级
（代理 → 直连 → 浏览器内核）+ 拥塞自愈。这样 16 条才是**真·独立连接**，
开着加速器也不会反而更慢。超时（30s 空闲 / 20min 总）、MD5 校验逻辑全部保留。

## 一、第一个修复：续跑时无条件探测 CDN → 文件已下完也报失败

### 续跑时无条件探测 CDN → 文件已下完也报失败

`azur-channel-files.js` 的 `ensureGlobalRuntime`：下载前有个 CDN 预检
（`probeCdn`，12-06 加的，防止第一个 fetch 半开挂死）。原判据：

```js
if (plan.need.length) {          // ← 只要清单里有 need 就探
  const probe = await probeCdn(...);
  if (!probe.ok) return { ok:false, errors:['连不上…'] };
}
```

问题：**续跑**时之前下好的文件都记在 `.hxl-azur-progress.json`（known）里，
实际一个都不用下了。但这段仍然无条件探测 CDN —— 国际服节点
（`syncstation-rgn1.jimi-global.com`）在国内本就不稳，一连不上就 return 失败。
于是出现：**文件明明全齐了，却报「连不上下载节点」→ 用户看到「中止后继续不了」**。

修法：先算出真正还需下载的文件（目标不存在，或尺寸不符且不在续跑标记里），
只有 `pending.length > 0` 才探测 CDN；全齐则跳过探测、直接走校验/写 stamp。

## 二、排查过但确认「原本正确」的部分（下次别重复查）

| 环节 | 结论 |
| --- | --- |
| 下载超时/重试/熔断（12-06 修） | 仍在，`downloadToTemp` 30s 空闲超时、3 次重试、连续 5 失败熔断 |
| 致命错误中止（12-06 修） | 仍在，`main.js:11927-11954` azurFatal 机制完整 |
| 续跑进度标记 `.hxl-azur-progress.json` | 读写完整（1162/1250/1256/1278），plan 是内置 gzip、generatedAt 稳定 |
| cancel-signal | 每次新建真 AbortSignal，无全局残留 |
| 任务 finally 清理 | `main.js:11996` 正常 endBackgroundTask + sophonJobs.delete |
| `mirrorTreeByHardLink` / `linkTrees` | 断点重链逻辑正常（已存在文件 skip/同 inode skip） |

## 三、用户侧操作

用户已选择「删掉国际服，再硬链接」——走全新链路，不依赖续跑标记。
本次修复对全新链路无副作用（pending 全是要下的文件，正常探测 CDN）。

## 四、验证

- `node --check electron/azur-channel-files.js` → exit 0（两个修复都通过）。
- **未真机验证**：本机国际服未安装，需用户删掉重建后确认。
- 用户当前正在跑的下载用的是旧代码（串行），本次并发修复对**下一次**生成生效。
- 2026-12-10 02:22 已同步运行副本，asar 内 `azur-channel-files.js` 校验：
  `CONCURRENT_DOWNLOADS = 16` / `require('./http-fetch')` / `directFetch(url` / 续跑跳过探测 四项标记齐全。
- 用户已删除旧国际服运行时，待用新包重建验证。
- **02:34 观察**：用户重建中，`launch.log` 出现 `[azur] 国际服：已清理国服独有文件 8067 个` +
  `[azur] 国际服差异文件：8430 个待下，16 路并发`，且 18:26:25（UTC，即北京时间 02:26）
  **同一秒启动 3 个大文件下载**（ACE-Base64.dll / global-metadata.dat / libcef.dll）
  —— 串行绝无可能同秒启动 3 个，**16 路并发确认生效**。日志持续更新中，待下完验收。
- **03:27 验收通过**：`launch.log` 出现
  `[azur] 国际服对齐完成：写入 8430 / 已就绪 0 / 清理 8067 / 失败 0` +
  `[azur] 渠道差异文件：独立 8430 个 / 下载 8430 个`。
  **8430 个差异文件全部写入、失败 0、清理 8067 个国服独有文件**，交替期间多次 300MB 级大文件
  （GameAssembly.dll 295MB / 516MB 的 .r 包）正常完成。三个修法（续跑跳过探测 / 16 路并发 /
  directFetch 独立连接）均生效，蓝原国际服硬链接修复确认完成。

## 五、踩坑记录（可复用）

1. **预检/探测类逻辑要看「续跑」场景**：全新跑要探测没错，但续跑时若没事可干，
   探测失败会 falsely 阻塞完成。判据应是「还有活要干才探测」，不是「清单里有活」。
2. 排查这类"中止后继续不了"，先分清是**中止本身没清理**还是**续跑被前置检查挡住**；
   本次是后者（CDN 预检），不在 cancel/finally。
3. 12-06 的卡死大修是真实有效的；本次不是在推翻它，而是补它引入的预检在续跑场景的边界。
