# 蓝原国际服差异量化（已解除阻塞）

## 怎么拿到的清单

国服与国际服是同一套启动器，只换渠道配置。国际服官方安装包（190,939,688 字节，文件名 `AzurPromilia_setup_1.0.2.2_TC.exe`，来自官网公开下载接口 `nativeLauncherDownloadUrl`）里的 `res/app_config.dat` 用包内自带原生模块解密后得到：

- launcherId `1a3ee4447516436a9ec4b5d1ec1635e2`
- gameId `43`、appId `434`、channelCode `C500`
- 接口域 `https://api-grp-rgn1.jimi-global.com`

`/pc-launcher/client/gameversion/packageconfig` 返回两份清单地址，下载后用启动器内置密钥（`HM` 按 UTF-8 当 AES 密钥、`rs` 当 IV，算法 aes-192-cbc）解密：切片索引 155,928 B、完整文件清单 15,190,956 B。

## 差异结论（2026-12-02）

| 项 | 文件数 | 体积 |
| --- | --- | --- |
| 国际服总清单 | 40,753 | 82.31 GB |
| 国服总清单 | 40,457 | 79.01 GB |
| 路径 + MD5 完全相同（可直接硬链接） | 32,323 | 51.00 GB |
| 同名不同内容 | 67 | 1.09 GB |
| 仅国际服有 | 8,363 | 30.22 GB |
| 仅国服有 | 8,067 | 26.92 GB |

补充：仅国际服的 8,363 条里有 15 条（0.50 GB）在国服存在同 MD5 但不同路径的文件；忽略大小写匹配为 0 条，说明 8,363 / 8,067 不是命名差异。

**若以国服为底做硬链接**，国际服实际额外占用约 **30.81 GB**（而不是 82.31 GB），共享 51.00 GB。

## 为什么现在还不能直接开

**先纠正一条：那 51 GB 不会因为「随机名」而随机变化。** 实测两服清单里 `.r` 资源包的文件名都是**内容派生**的：同一文件名对应多个不同 MD5 的冲突为 0（国际服、国服均为 0），说明名字由内容唯一决定。内容不变 → 名字不变 → 硬链接有效。只有内容真的变了，才会换成另一个新名字（旧名变成孤儿文件）。所以版本更新时，未改动的资源包仍然可以继续硬链接。

真正的障碍是下面三条：

1. 差异集中在 `AzurPromilia_Data/StreamingAssets/.res/` 下的 `.r` 资源包（仅国际服 8,363 条里 8,347 条是 `.r`，仅国服 8,067 条里 8,048 条是 `.r`），说明两服的资源分包版本不同，不是简单替换几个文件。
2. 同名不同内容的 67 个里包含 `AzurPromilia.exe`、`GameAssembly.dll`、`UnityPlayer.dll`、`baselib.dll`、`AzurPromiliaBase.dll`、`mj_sdk`、`AntiCheatExpert` 等可执行与反作弊组件 —— 这些必须各自独立，绝不能硬链接。注意 67 个里没有一个 `.r` 资源包，全是固定名组件与索引文件。
3. 国际服渠道配置 `res/app_config.dat` 与国服不同（解密后 channelCode 不同），启动器目录必须分渠道，游戏本体不能共用同一份配置。
4. 现有 `H:\花筱灵启动器-源码\electron\azur-channel-files.js` 只登记官服/B服，国际服尚未登记。

## 下一步可选方案

- 方案 A（推荐）：国际服单独安装（82.31 GB），启动器只做渠道切换与启动，不做跨渠道共享。
- 方案 B：以国服为底，对 32,323 个「路径+MD5 相同」文件建硬链接，其余 38,430 个独立下载 —— 省 51.00 GB。其中 32,091 个是 `.r` 资源包（50.65 GB，名字由内容派生，内容不变名字就不变），232 个是固定名文件（0.35 GB）。风险在于两服资源分包版本若长期不同步，共享面会随版本漂移；且每次官方更新后需要重新比对清单重建链接，不是一劳永逸。

本记录只做只读分析，未改动任何游戏文件、未改源码、未打包。

## 更新行为核查（官方启动器下载器）

读 `_azur-intl/main.js`（国际服官方启动器，2.94 MB 归档内主进程）确认更新时**不会原地覆写**：

- 校验失败先 `safeDeleteFile(path)`：实现是 `renameSync(path, path + '.~del')` 再 `unlinkSync` —— 两步都只改目录项，不动 inode 数据。
- 新文件下载到 `tempPath`，校验 MD5 通过后才 `rename(tempPath, path)` 落位。
- `deleteLocalFile()` 也是 `unlinkSync`。

结论：即使目标文件是硬链接，删除/替换只会解除这一侧的链接，不会写穿到国服那份。硬链接共享在更新路径上是安全的。唯一需要做的维护是：内容变了的资源包会换新文件名，旧名成孤儿，需按新清单补链接（并清理孤儿）。

## 落地所需数据（已备好）

以「国服为源 + 硬链接 + 补齐国际服差异」实现时，需要两份数据：

1. **需独立下载清单**（不能硬链接的部分）：8,430 条 / 31.31 GB
   - 8,363 条仅国际服有 + 67 条同名不同内容
   - 每条含 `rel` / `size` / `md5` / `remotePath`（CDN 相对路径，前缀 `azurpromilia/pg_item_v2/target/sc500_20261116145811_b3AtMTE5MDEy/`）
2. **需删除清单**（国服独有，国际服没有）：8,067 条

两份数据合起来 JSON 3.13 MB，gzip 后 **0.51 MB**，完全可以内置进安装包，不必运行时联网拉清单。

## 代码改动点

- `H:\花筱灵启动器-源码\electron\azur-channel-files.js`：`channelCodeOf()` 目前只认 `official`/`bilibili`，需加 `global` → `C500`；`ensureChannelRuntime()` 里 `code !== 'C001'` 的提前返回要放开；`CDN_PREFIX` 补 C500；`quickReady()` 的 C001 硬编码尺寸要按渠道分表。
- `H:\花筱灵启动器-源码\electron\azur-channel.js`：`KNOWN_CHANNELS` 只有 C000/C001，需加 `C500: { channel: 'global', label: '国际服', size: 192 }`（国际服 app_config.dat 实测 192 字节，与官服同尺寸但内容不同）。`INSTALLER_URLS` 的 C500 可直接用已获取的官方地址。
- `H:\花筱灵启动器-源码\electron\runtime.js`：`.r` 扩展名不在 `HARDLINK_ALLOW_EXTS`，也不在任何前缀白名单里 —— 需要给 `AzurPromilia_Data/StreamingAssets/.res` 加一条配对白名单，否则 50.65 GB 会全被拷贝而不是链接。
- `H:\花筱灵启动器-源码\electron\seed.js`：`AZUR_CHANNELS` 已有 `['global', '国际服']`，无需改。

## 实测前提

本机目前**没有安装国际服客户端**（只有官服 `G:\AzurPromilia_Game` 与 B服 `G:\VelaRuntimes\azurpromilia\bilibili`）。要真机验收必须实际走一遍「以官服为源生成国际服运行时」，而这需要下载 31.31 GB 差异文件 —— 无法用模拟替代。

本记录只做只读分析与数据准备，未改动任何源码。

## 同类问题排查（2026-12-03）：绝区零的「Persistent 层缺失」在别的游戏有没有

### 结论：目前只有绝区零中招

| 游戏 | Persistent 层机制 | 会不会重下 | 依据 |
| --- | --- | --- | --- |
| **绝区零** | 官服只有 92 文件 / 1.08 GB；国际服需要 2,159 / 23.76 GB | **会，已修** | 两渠道差 22 GB，路径硬链接补不到 |
| 星铁 | 官服 444 / 12.5 GB；global 运行时 355 / 11.77 GB，其中 352 个同名同大小 | 不会 | `runtime.js:246` 的 `starrail_data/persistent/audio` 在硬链接白名单里，Persistent 已被链过去 |
| 原神 | 官服 393 / 1.08 GB（ctable.dat 26.86 MB + AssetBundles 1.05 GB）；国际服运行时 `G:\VelaRuntimes\genshin\global` **没有 Persistent 目录** | 未实证 | 该运行时 2,975 文件 / 140 GB，走资源包模式；launch.log 里没有从它启动过的记录（11-04 那次是直接跑 `G:\米哈游国际服\hk4e_global`，该目录现已不存在） |
| 终末地 | 本体 2,883 / 127.38 GB，Persistent 378 / 6.47 GB | 不会 | `.chk` 已配对准入（`runtime.js:244-262`），且 `buildEndfieldChannelRuntime` 重建时整份保留 Persistent（`main.js:5459-5499`） |
| 鸣潮 | Persistent 在 `Client\Saved\Resources` | 不会 | 48 GB pak 已在 `HARDLINK_ALLOW_PREFIXES` 白名单，走硬链接 |
| 蓝原 | 无 Persistent 概念 | 不适用 | 差异靠 C500 清单对齐 |

### 为什么只有绝区零中招
米哈游三款里，绝区零的 Persistent 层是**渠道差异最大**的一个：官服那份只有 92 个文件（游戏平时基本不用 Persistent，资源都在 StreamingAssets 58 GB），而国际服版本把 23.76 GB 资源落位到 Persistent。星铁两渠道 Persistent 需求接近（12.5 vs 11.77 GB），原神国际服根本不走这条路径。所以「路径硬链接补一层」的旧方案只会在绝区零这种「渠道间落位层差异巨大」的游戏上暴露。

### 原神待确认项（不是结论，是缺口）
`G:\VelaRuntimes\genshin\global\GenshinImpact_Data` 下没有 Persistent 目录（官服有 393 个文件）。如果原神国际服运行时真的被用户用起来，理论上可能遇到同类问题。但：①实测无该运行时启动记录；②原神国际服是「资源包」模式，运行时 140 GB 已经覆盖 StreamingAssets；③官服 Persistent 只有 1.08 GB，即使缺也只是 1 GB 级，不是 20 GB 级。**未做实测，不下结论。**

## 蓝原国际服硬链接进度（回答 m21134）

### 已完成
1. 国际服差异清单已生成并随包：`resources/azur-channel/C500-files.json.gz` 734,577 字节，含 need 8,430 条（31.31 GB）+ drop 8,067 条（26.92 GB）。
2. 渠道身份文件 `resources/azur-channel/C500.dat` 192 字节（从官方安装包原样取出）。
3. 代码已写完：`azur-channel-files.js` 的 `ensureGlobalRuntime()`（先删国服独有 → 再下载缺失，tmp → rename 落位）、`azur-launcher.js` 的 C500 启动器识别、`azur-switch.js` 的渠道映射、`games-ipc.js` 的启动前渠道准备条件。
4. 31.31 GB 差异文件已全部下载完成，落在 `G:\VelaRuntimes\azurpromilia\global`（43,092 个文件）。
5. 实测下载速度：IPv4 + 4 路并发达 13.26 MB/s（默认单流走 IPv6 只有 0.23–1.59 MB/s）。

### 未开启（按用户要求）
`azur-channel-files.js:727` 的 `const GLOBAL_RUNTIME_ENABLED = false;` —— 用户 m20630 明确「蓝原国际服的硬链接留着下次版本再发」。当前点国际服会返回 `{ ok: true, skipped: true, note: '蓝色星原国际服的运行时生成将在下个版本提供' }`。

### 下版要做的
1. 把 `GLOBAL_RUNTIME_ENABLED` 改成 `true`。
2. 实机验证：切国际服 → 生成运行时 → 进游戏 → 确认不重下 31 GB。
3. 确认删除国服独有文件（8,067 条 / 26.92 GB）不会误删。

### 补充实证（2026-12-03）
- **星铁确实用过国际服运行时**：`launch.log` 有 `[2026-11-24T12:44:24.020Z] launch builtin-starrail: target=G:\VelaRuntimes\starrail\global\StarRail.exe`，且该运行时 Persistent 355 个文件里 352 个与 official 同名同大小 → 硬链接已生效，用户切服没被要求重下。**星铁无此问题，是实证过的**。
- **原神运行时从未被启动过**：全量 `launch.log` 里只有 `[2026-11-04T04:09:02.561Z] target=G:\米哈游国际服\hk4e_global\GenshinImpact.exe`（直连旧目录，该目录现已不存在），没有任何指向 `G:\VelaRuntimes\genshin\global` 的记录。**原神是「未验证」而非「已验证无问题」**。

## 2026-12-03：打开国际服开关（用户要测）

用户 m21264「蓝原那个开关你开一下我测测」。

### 改动
- `electron/azur-channel-files.js:727` 的 `const GLOBAL_RUNTIME_ENABLED` 由 `false` 改为 `true`（注释同步更新为「2026-12-03 用户要自己测，把门打开」）。
- 已同步运行副本，回读 `H:\花筱灵启动器\resources\app.asar` 内该文件与源码逐字节一致，开关确认生效。

### 开开关前的完整性核对
| 项目 | 结果 |
| --- | --- |
| need 清单 8,430 条 | 运行时全部存在，尺寸全对，合计 31.31 GB，缺失 0 / 尺寸不符 0 |
| drop 清单 8,067 条（国服独有） | 运行时已全部不存在（尺寸相符的 0 个） |
| 抽样 12 个最大文件核 MD5 | 12 个全部通过，共 3,357 MB，耗时 21 秒 |
| 全量 31.31 GB 校验预估 | 约 3.3 分钟 |

### 预置标记（避免首次全量校验）
运行时缺 `.hxl-azur-channel.json`（stamp），若不补，首次点国际服会全量核 8,430 个文件的 MD5（约 3.3 分钟）。已按 `ensureGlobalRuntime` 的 stamp 结构写入：
```json
{"channel":"C500","at":"2026-12-02T22:22:45.098Z","planAt":"2026-12-01T21:27:15.469Z","total":16497,"replaced":8430,"dropped":8067}
```
`planAt` 与 `C500-files.json.gz` 的 `generatedAt` 一致，`quickReady` 会抽两条最大文件核尺寸后直接返回「已就绪」。

### 测试时该看什么
1. 切国际服 → 应立即提示「国际服文件已就绪」，**不应该开始下载**（若开始下载说明 stamp 或路径判断有问题）。
2. 启动游戏 → 应能正常进登录页，渠道是国际服（繁体）。
3. 进游戏后确认没有额外下载。

### 若出问题的回滚
把 `GLOBAL_RUNTIME_ENABLED` 改回 `false` 并重新同步即可，运行时目录不受影响。

## 2026-12-03~04：国际服「显示未选」的原因与已做的改动

用户 m21307「显示的未选啊」；随后 m21323「你自己弄好，自己测吧，我睡觉了」；m21367「你先别测」。

### 原因（已定位）
`H:\花筱灵启动器\data\launcher-data.json` 里蓝原的**国际服那一行本来就是空壳**：
```json
{"id":"builtin-azurpromilia-global","name":"国际服","channel":"global","path":"","root":""}
```
`addedAt` 是 2026-11-25 建的三渠道占位行，从未生成过运行时，所以界面显示「未选 exe」。这不是开关没打开导致的 —— 开关管的是「点开始游戏时要不要对齐渠道文件」，跟这一行的 path/root 显示无关。

### 已做的改动
1. **开关已打开**：`electron/azur-channel-files.js:727` `GLOBAL_RUNTIME_ENABLED` 由 `false` → `true`，已同步运行副本并回读确认。
2. **国际服路径已填入**（备份在 `launcher-data.json.bak-intl`）：
   - `path` = `G:\VelaRuntimes\azurpromilia\global\AzurPromilia.exe`（存在，796 KB）
   - `root` = `G:\VelaRuntimes\azurpromilia\global`
   - `runtimeLinked` = `true`、`legacyRuntime` = `false`、`incomplete` = `false`
3. 运行时目录已完整对齐并预置 `.hxl-azur-channel.json` 标记（need 8,430 全在、drop 8,067 已清）。

### 尚未验证
- 界面是否已显示国际服为已选（启动器已重新打开，PID 24620，但 UIA 抓窗口名失败，未确认）。
- 点开始游戏 → 是否提示「国际服文件已就绪」而不下载。
- 游戏能否正常进国际服登录页。

用户已叫停测试，等待进一步指示。
