# 绝区零国际服 Persistent 层修复（实现中）

## 关键量化结果（2026-12-02 13:33）

用用户手动下完的 `G:\VelaRuntimes\zzz\global` 当基线，统计整个 `ZenlessZoneZero_Data\Persistent` 层：

| 项 | 数量 | 体积 |
| --- | --- | --- |
| Persistent 层总文件 | 2,159 | 23.76 GB |
| 官服能找到同名同大小的 | 1,888 | 22.49 GB |
| 官服找不到、必须下载的 | 271 | **1.27 GB** |

**结论：按内容匹配的话，Persistent 层只需要下载 1.27 GB，而不是 23.76 GB。**
现有实现是「Persistent 层完全不铺」，全靠游戏自己下 23.76 GB。

基线清单已生成：`H:\花筱灵启动器-源码\resources\zzz-global\persistent-baseline.json`（2.44 MB，
每条含 rel / size / md5，以及官服里同名同大小的候选路径 mirror）。

## 修复方案

新增 `electron/zzz-global-persistent.js`，在「生成一份」（servers-ipc 的 prepare-sophon）
过程中、prepareSophon 完成之后调用：

1. 只在 `gameKey === 'zzz'` 且 `channel === 'global'` 时生效。
2. 遍历基线清单：
   - 目标已存在且 size 对 → 跳过
   - 官服（或 linkSources）里同名同大小 → **拷贝**（不是硬链接！Persistent 是可写目录，
     硬链接会被游戏写穿到官服 StreamingAssets）
   - 拷贝后核 MD5，不符就删掉让它走下一步
   - 都找不到 → 记入「待游戏自补」，不阻塞（1.27 GB，游戏会自己下）
3. 全程写 `launch.log`，并把统计回传给进度条。

## 为什么不能硬链接

`ZenlessZoneZero_Data\Persistent` 是游戏运行时自己写的目录（实测 964 个 .blk 时间戳
全是游戏启动后写入）。若硬链接到官服 `StreamingAssets` 的只读资源，游戏写国际服那份
会顺着 inode 改坏官服本体。所以这一层必须拷贝或独立下载。

## 进度

- [x] 基线清单生成
- [ ] 实现 zzz-global-persistent.js
- [ ] 接入 servers-ipc
- [ ] 双登记 + 语法检查
- [ ] 同步运行副本
- [ ] 实机验收
- [ ] 发版

## 2.14.3 发版准备（2026-12-02 下午）

- 双登记完成：`H:\HXL-pack\pack.js` 的 ASAR_MUST_HAVE 加入 `'electron/zzz-global-persistent.js',`（第 70 行，曾误加两行已去重）；`.tmp\sync-runtime-asar.js` MARKS 第 465 行已含该模块校验。
- 版本信息：`package.json` 2.14.3；`build/latest.json` version 2.14.3 / title「花筱灵启动器 2.14.3 · 绝区零切换不再重复下载」/ date 2026-12-02 / notes 16 条；`src/data/news.json` 89 条首条 release-2-14-3；`更新说明.md` 顶部新增 v2.14.3 章节 14 条。
- 三份发版文件均已备份 `.bak-2.14.3`。
- 语法校验：pack.js / sync-runtime-asar.js / zzz-global-persistent.js / servers-ipc.js 全部通过。
- 待办：同步运行副本 → 跑 pack.js（HXL_NO_DELTA=1 + 三令牌）→ 核对 GitHub/Gitee/GitCode 三源。

## 2.14.3 发版执行清单（2026-12-02）

| 步骤 | 内容 | 状态 |
| --- | --- | --- |
| 0 | 备份 package.json / build/latest.json / src/data/news.json | 已完成（.bak-2.14.3） |
| 1 | 版本号 2.14.3（package.json / latest.json / news.json / 更新说明.md） | 已完成 |
| 2 | 绝区零 Persistent 层补齐模块 zzz-global-persistent.js | 已完成 |
| 3 | 双登记：sync-runtime-asar.js MARKS + pack.js ASAR_MUST_HAVE | 已完成（pack.js 去重后第 70 行） |
| 4 | 版本校验标记 2.14.2 → 2.14.3 + README 徽章 | 已完成 |
| 5 | 同步运行副本（逐字节回读一致） | 已完成 |
| 6 | pack.js 打包 + 自绘 Inno 安装器 + 发布三源 | 进行中 |
| 7 | 三源清单核对（GitHub / Gitee / GitCode） | 待做 |
| 8 | 蓝原国际服硬链接 | 本版不发，已用 GLOBAL_RUNTIME_ENABLED=false 门禁 |
| 9 | 蓝原国际服与官方启动器共用 | 下版再说 |

### 同步回读结果
- 运行副本 app.asar 内 `electron/zzz-global-persistent.js` 9,749 B、`electron/servers-ipc.js` 79,288 B、`electron/azur-channel-files.js` 32,205 B、`electron/azur-launcher.js` 23,047 B、`electron/azur-switch.js` 6,366 B、`electron/games-ipc.js` 75,892 B、`electron/runtime.js` 58,691 B、`src/views/tools.js` 170,662 B、`src/data/news.json` 272,046 B 全部与源码逐字节一致。
- asar 内 package.json version = 2.14.3（精简形态 284 B，属正常）。

## 2.14.3 打包产物（2026-12-02 15:38 完成）
- 便携包 `H:\HXL-pack\dist\HuaXiaoLing-2.14.3-Portable.zip`：214,370,305 B，sha256 `6b6acb0f45f55d36043ee98475c1cc8e20e8d87fb0f0625523feec5bd970c32e`。
- 自绘 Inno 安装包 `H:\HXL-pack\dist\HuaXiaoLing-2.14.3-Setup.exe`：170.26 MB（白名单收集 4,202 个文件）。
- `H:\HXL-pack\dist\win-unpacked\resources\zzz-global\persistent-baseline.json` 457,938 B 已随包；`app.asar` 内 package.json version=2.14.3。
- 清单已签名 keyId `dff6dc4c71f12733`，写入三处：`H:\HXL-pack\latest.json`、`H:\花筱灵启动器-源码\latest.json`、`H:\花筱灵启动器\latest.json`。
- 按 HXL_NO_DELTA=1 只发完整包，清单不带 deltas。
- 发布链进度：⓪ sync-version-docs ✓、① gh-push ✓、①-b gitee-src-sync ✓、② gh-release 上传中（Portable 204.4 MB / Setup 170.3 MB / latest.json）。
- 待复核：打包后回读 asar 时用 `electron\\\\xxx` 双反斜杠查文件报了「缺失」，但 package.json 能正常读出 2.14.3 —— 疑为路径转义写法问题，需用 `path.join` 重新核一次新模块是否真在 asar 里。

## 2.14.3 发布完成与四源核对（2026-12-02 16:00）

### 发布链
- ⓪ sync-version-docs ✓ / ① gh-push ✓ / ①-b gitee-src-sync ✓ / ② gh-release ✓ / ③ gitee-sync ✓ / ④ gitee-release ✓ / ⑤ gitee-dist-release ✓ / ⑥ gitcode-sync ✓ / ⑦ gitee-docs-sync ✓ / ⑧ gh-push(ONLY=latest.json) ✓ —— 全部 10 步完成。
- 后台 job exit code 1 的原因：日志第 ①-b 步出现 `FullyQualifiedErrorId : NativeCommandError`，是 PowerShell 把子进程 stderr 当错误流收集，导致整体退出码为 1；**不是发布失败**，各步均 ✓、清单可回读。
- GitHub commit：`185842204f3caf47e1eca11ce3ab250f1e10db8a`（清单），源码 `45b92563`。

### 四源清单回读（均 2.14.3 / 16 条 / 214370305 B）
| 源 | 结果 |
| --- | --- |
| GitHub raw `main/latest.json` | 2.14.3 ✓ sha 6b6acb0f45f55d36… |
| Gitee 发行版 `SparkleHxl/HuaXiaoLing-Launcher/raw/main` | 2.14.3 ✓ |
| Gitee 清单仓 `SparkleHxl/hxl-update/raw/master`（启动器自动模式首选） | 2.14.3 ✓ |
| GitCode `raw.gitcode.com/huahuozuikeai/hxl-update/raw/master` | 2.14.3 ✓ |

### GitHub Release v2.14.3 资产（3 个齐全）
- HuaXiaoLing-2.14.3-Portable.zip 204.4 MB
- HuaXiaoLing-2.14.3-Setup.exe 170.3 MB
- latest.json

### jsDelivr 缓存滞后（已知、非阻塞）
- `cdn.jsdelivr.net` 与 `fastly.jsdelivr.net` 此刻仍返回 2.14.2 / 12 条（旧缓存）；purge 已提交且 status=finished，TTL 内未刷新。
- 不影响更新：启动器自动模式首选 Gitee 清单仓（已 2.14.3），其次 GitCode（已 2.14.3），jsDelivr 仅作兜底，会随时间自然刷新。

### 打包产物回读复核（更正此前"路径转义导致缺失"的误报）
用 `path.join` 正确路径回读 asar 确认：`electron/zzz-global-persistent.js` 9,749 B、`src/views/tools.js` 170,662 B、`electron/servers-ipc.js` 79,288 B 全部在包内；`resources/zzz-global/persistent-baseline.json` 457,938 B 随包；asar 内 package.json version=2.14.3。此前"缺失"是双击反斜杠写法错误，非真实缺失。
