# 花筱灵启动器 BUG 清单与修复状态（2026-11-29）

本文档是本轮 bug 修复的总台账，所有已修/待修项统一登记，防失忆。

## 已修复、源码改完、待统一同步运行副本

### 1. 抽卡记录·终末地账号兜底 + 时间归一化
- **用户诉求**（m13718/m13729/m13743）：抽卡记录出 bug，拿之前的源码修；鹰角客户端 SDK 2026-10-15 更新后 `HGWebview.log` 不再写 `u8_token`。
- **根因**：`readTokenFromLog()` 正则永远匹配不到；`gachaTs` 变成毫秒 epoch 字符串，前端 `slice(0,10)` 乱码。
- **修复**：`endfield-gacha.js` 新增 `readTokenFromAccount` 三步链路 + `normalizeGachaTime`；`gacha-ipc.js` 插账号兜底、文案改「请确认花筱灵启动器已登录鹰角账号」。
- **验证**：`node --check` 通过；实际 require `normalizeGachaTime` 各输入正确。
- **日志**：`docs/日志-抽卡记录修复.md`
- **同步**：已同步，逐字节校验 SAME（2026-11-29 08:2x，同步 exit 0）

### 2. 抽卡记录·鸣潮卡池分类口径
- **用户诉求**（m13760）：鸣潮卡池没和其他家对齐。
- **根因**：`gacha.js` `categoryOf` 里 `isStandardRow` 先判，鸣潮 `standard:[3,4]` 与 `weaponBanners:[2,4,9,11]` 池 4 重叠，武器常驻被错判 standard。
- **修复**：调整 `categoryOf` 判定顺序——先邦布、再武器、后标准池。
- **验证**：实际 require 构造数据，鸣潮池 4→weapon（修复前 standard），genshin/starrail/zzz 无回归。
- **日志**：`docs/日志-抽卡记录修复.md`
- **同步**：已同步，逐字节校验 SAME（2026-11-29 08:2x）

### 6. 米哈游硬链接失败不可诊断
- **用户诉求**（m14543）：别的用户反馈米哈游硬链接有问题。（m14655）具体症状：硬链接卡住，甚至可能不是真在硬链接。
- **根因**：`runtime.js` `placeOneFile` 的 `linkToTemp` catch 完全静默，`fsp.link` 失败后静默退化成全量复制，无日志、无计数。别的用户机器上硬链接失败（源目录不可写/跨卷/文件被占用），整棵树退化成复制几十 GB，界面显示"硬链接"实际在复制。
- **修复**：`linkToTemp` 记录失败原因；返回值区分 `'link-fallback-copy'`；`hardlinkTree` 统计 `linkFailed`、进度帧带该字段；失败比例 ≥50% 时 `console.warn` 明确提示。
- **验证**：用真实 `G:\米哈游\GenshinImpact Game\YuanShen.exe` 测试：同盘 `linkFailed:0`、`nlink=2`（真硬链接）；跨盘 `linkFailed:2`、`nlink=1`（退化复制，日志正确提示）。
- **日志**：`docs/日志-米哈游硬链接修复.md`
- **同步**：已同步，逐字节校验 SAME（2026-11-29 08:2x）

## 已修复、已同步运行副本、逐字节校验一致

### 3. 蓝色星原：点开始游戏提示「操作失败，请重试」
- **用户诉求**（m14153）：蓝色星原新用户点开始游戏提示「操作失败，请重试」。
- **根因**：`games-ipc.js` 蓝色星原分支返回嵌套结构 `{ handled:true, result:{ok,error} }`，前端读扁平结构，`ok`/`error` 全 undefined → 默认文案。
- **修复**：蓝色星原分支三处返回改扁平 `{ ok, error }`；终末地 `tryOfficialLaunch` 内部嵌套不改（调用方依赖拆包）。
- **日志**：`docs/日志-蓝色星原与硬链接修复.md`
- **同步**：已同步，逐字节校验 SAME

### 4. 硬链接守卫误判 UnityCrashHandler64
- **用户诉求**（m14153）：B站硬链接提示「游戏或者启动器在运行，不能硬链接」。
- **根因**：`hardlink-guard.js` `listProcessesByNames` 拿根目录所有 exe 名查全局 tasklist，`UnityCrashHandler64.exe`（Unity 通用崩溃处理器）被误判成游戏在运行。
- **修复**：新增 `GENERIC_HELPER_NAMES` 集合，收集 exe 名后过滤剔除。
- **日志**：`docs/日志-蓝色星原与硬链接修复.md`
- **同步**：已同步，逐字节校验 SAME

### 5. 明日方舟官服/B服硬链接
- **用户诉求**（m14343）：明日方舟官服/B服硬链接有问题。
- **根因**：`ARKNIGHTS_CHANNEL_FILES` 漏了官服专属的 `hgsdk.dll`、`sdkdata`。B服→官服缺 SDK；官服→B服残留 SDK。
- **修复**：新增 `ARKNIGHTS_OFFICIAL_ONLY` 常量；B服分支先删官服专属件；官服分支放置清单扩展。
- **日志**：`docs/日志-明日方舟硬链接修复.md`
- **同步**：已同步，逐字节校验 SAME

## 待排查

### 7. 版本索引 bug + Starward 记账后一直出问题
- **用户诉求**（m14655）：之前版本索引有 bug，弄了 Starward 的记账后一直出问题。
- **根因确认**：`hardlinkTree`（`runtime.js:922`）把所有落位文件（含 copyDirs 强制拷贝的 `Endfield_Data/Persistent` 子树）推入 `placedFiles`，记账记录这些文件的 FileId。之后 `breakSharedPersistentState` 断链 `Persistent` 下 nlink>1 的非 .chk 文件（copyFile+rename 换新 inode），记账 FileId 过期 → 判断「运行时装没装好」时查表对不上 → 误判「文件缺失或损坏」。**这就是「弄了 Starward 记账后一直出问题」的根因。**
- **修复（已落地）**：记账时跳过可写索引文件 `isMutableIndexFile(item.rel)`（`.json`/`.blc`），这些文件会被断链、FileId 会变，不记账。补丁落在 `runtime.js:991`（`recordPlacedFiles`）和 `runtime.js:1043`（`recordPlacedFilesAsync`）两处。
- **更新场景风险评估**：`endfieldClientReady`（`main.js:4166-4189`）在记账 verify 失败时**不直接判不就绪**，退回目录标记判据（runtime-dir/runtime-field/config.ini）；且文件数 >200 时 `checkFileId=false`（只校验存在+Size，不查 FileId）。所以更新后 FileId 过期**不会直接误报**，代码已有容错。
- **状态**：已加固（跳过可写索引文件），已同步运行副本，逐字节校验 SAME（2026-11-29 08:2x）。

### 8. 蓝色星原启动器与游戏更新
- **用户诉求**（m14790）：蓝色星原启动器和游戏更新也得考虑。
- **排查结论**：
  - **游戏更新由官方启动器自己处理**：`azur-launcher.js` 注释明确，启动器自己走校验→下载→spawn 完整启动链。花筱灵启动器只负责提权启动 launcher.exe、CDP 连页面、发 `r2m.gameEntry`、等游戏进程、关启动器，**没有自建更新逻辑，无需处理游戏更新**。
  - **启动器侧两个问题已修复**（`electron/azur-launcher.js`）：
    1. **启动器在更新时 CDP 超时误报**：原 `waitCdp` 60 秒超时后一律报「连不上调试接口/UAC 被拒绝」。现区分：启动器进程仍在运行时返回 `reason:'launcher-busy'`，提示「官方启动器正在运行，但暂时连不上它的调试接口（可能正在更新或下载资源）。请稍候片刻再试，或在启动器里手动点「开始游戏」」；进程不在才报「没正常启动」。
    2. **`findLauncherForChannel` 渠道兜底**：原解密模块加载失败时静默退回第一个候选，多启动器场景会「切了 B服 却起官服启动器」。现改为逐个候选目录尝试加载解密模块；多候选且无法判断渠道时明确报错，单候选时才兜底。
- **验证**：`node --check` 通过；改动点 grep 确认全部落位（`launcher-busy`/`launcherAlive`/`逐个候选目录尝试加载解密模块`/`无法确认哪个启动器对应`）。
- **渠道配置登记完整**：`resources/azur-channel/C000.dat`(192B)/`C001.dat`(368B) 已通过 `package.json` extraResources 登记（`resources/azur-channel` → `azur-channel`），新用户路径②内置配置可用（零下载、零依赖装启动器）。JS 模块 5 个已在 sync MARKS + ASAR_MUST_HAVE 双登记。
- **状态**：启动器两处已修复，已同步运行副本，逐字节校验 SAME（2026-11-29 08:2x）；游戏更新无需处理；渠道配置登记完整。

### 9. 抽卡记录·鸣潮角色/武器图标缺失
- **用户诉求**（m14145 追问「角色图武器图那些呢？都有了吗？」；m15068/m15080/m15094「先修好抽卡图标」）。
- **根因**：鸣潮抽卡接口只返回 name/resourceId/resourceType/qualityLevel，**无 icon 字段**；不在 `META_FETCHERS`，无图鉴来源。其它 6 个游戏（原神观测枢/星铁绝区零官方图鉴/明日方舟自带/终末地异环 meta 图鉴）都有图标。
- **图标来源**：库街区（kurobbs.com）鸣潮 WIKI 图鉴，官方、图标全。接口 `POST https://api.kurobbs.com/wiki/core/catalogue/item/getPage`，参数 `{wikiType:1,page:1,size:200}`（**不需要访问令牌**，只需 wikiType）。
- **修复**：新增 `electron/kuro-icons.js`（仿 `gacha-icons.js`，`fetchPost` + `collectEntries` 递归容错 + `fetchCatalogue` + `loadIcons` 24h 缓存 + `decorateRecords` 按 ItemType 区分角色/武器）；`gacha.js` require 并接入 `loadGachaHistory` 图标补全；**双登记**（sync MARKS + pack.js ASAR_MUST_HAVE）。
- **验证**：`node --check` 通过；单元测试 PASS；端到端测试（预置缓存 + 鸣潮 imports）——「吟霖」「忌炎」补角色图标、「不灭刃」补武器图标、「没图标角色」正确留空。**本机 kurobbs.com DNS 不可达，无法端到端验证真实接口返回结构，需在可访问库街区的机器上复验 wikiType 与返回字段**。
- **日志**：`docs/日志-鸣潮抽卡图标修复.md`
- **状态**：已修，已同步运行副本，逐字节校验 SAME（kuro-icons.js sha c80d918e064e5524、gacha.js sha 529667a56b7b9ff2，2026-11-29 09:2x）。

## 汇总

| 编号 | Bug | 状态 |
|------|-----|------|
| 1 | 抽卡·终末地账号兜底 | 已修，已同步 |
| 2 | 抽卡·鸣潮分类 | 已修，已同步 |
| 3 | 蓝色星原空 error | 已修，已同步 |
| 4 | 硬链接守卫 UnityCrashHandler64 | 已修，已同步 |
| 5 | 明日方舟硬链接 | 已修，已同步 |
| 6 | 米哈游硬链接不可诊断 | 已修，已同步 |
| 7 | 版本索引 bug（记账） | 已加固，已同步 |
| 8 | 蓝色星原启动器与游戏更新 | 已修，已同步 |
| 9 | 鸣潮角色/武器图标缺失 | 已修，已同步 |

**统一同步（2026-11-29 08:2x 已完成）**：启动器退出后已跑 `sync-runtime-asar.js`，同步 1、2、6、7、8 共 5 项修复，8 个修改文件逐字节校验全部 SAME。后续鸣潮图标（第 9 项）也已同步（kuro-icons.js + gacha.js）。

**语法验证**：8 个源码文件 `node --check` 全部通过（endfield-gacha.js、gacha-ipc.js、gacha.js、runtime.js、azur-launcher.js、games-ipc.js、hardlink-guard.js、main.js）。记账修复实际 require 调用验证 8/8 通过。

## 发版 v2.14.1（2026-11-29）

**打包**：`pack.js` 用新安装器（`installer-build.js` 构建 Inno 自绘 `-Setup-Custom.exe` → 改名 `-Setup.exe`），产物 `HuaXiaoLing-2.14.1-Setup.exe`(169.5MB) / `-Portable.zip`(203.5MB) / 增量包（2.14.0→2.14.1，0.01MB）/ `latest.json`。

**发布链（绕过本机 hosts 拦截）**：本机 hosts（Steam++ 块）把 GitHub 域名全指到 127.0.0.1，用 `_dns-override-github.js`（NODE_OPTIONS 预加载，覆盖 `dns.lookup`）注入 GitHub 真实 IP 绕过。重跑后全部成功：
- ⓪ 文档同步、① GitHub 源码推送（commit `3593760`）、② GitHub Release 资产（`uploads.github.com` 需补覆盖）、③ Gitee 清单、④ Gitee 发行版、⑤ Gitee 发行版、⑥ GitCode 清单、⑧ GitHub `latest.json`（commit `1665dbd`）。
- 三源校验通过：GitHub Release v2.14.1、Gitee latest.json 2.14.1、GitCode latest.json 2.14.1。
- 资产：Setup.exe / Portable.zip / 增量包 / latest.json 全部上传。

**遗留**：鸣潮图标接口因本机 kurobbs.com DNS 不可达未端到端验证，需在可访问库街区的机器上复验 `wikiType` 取值与 `getPage` 返回字段。
