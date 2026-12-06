# 蓝原（蓝色星原）跨机器兼容性审查 · 2026-12-05

> 用户问：「别的用户使用都能正常识别了吗？别离开了本机，别的用户使用，完全又是 bug」
> 这份日志记录逐条排查结论，以及为此做的修复。**压缩上下文前先读这份。**

## 一、排查方法

不是靠推测，而是把 `electron/azur-launcher.js` 里每一处「可能依赖本机状态」的假设列出来，逐个做实验验证。
审查脚本：`H:\deepseek-harness\default-workspace\_audit_crossmachine.cjs`（只读，不改东西）。

## 二、结论总表

| 项 | 是否本机专有 | 结论 |
|---|---|---|
| 注册表键名 `SOFTWARE\{b8}\{gameId}_{channelCode}` | **否** | b8 写死在启动器里（国服 AzurPromilia / 国际服 Azurpromilia_TC）；gameId 来自解密后的 `res/app_config.dat`，35=国服、43=国际服是**游戏编号**不是渠道编号，全机器一致 |
| `AZUR_REG_KEYS` 里写死的 35/43 | **否** | 同上，是常量 |
| `ensureInstallRegistry` 的完整性判据 | **否** | 要求目录里有 `AzurPromilia.exe` + `_index\version`，这是游戏本体标准结构，官方原生安装同样满足 |
| `LAUNCHER_ROOTS` 里写死的 H: 路径 | **是** | 只是优先探测候选，不存在就跳过；后面有盘符扫描兜底 |
| `elevate.exe` 第 ③ 候选 `H:\花筱灵启动器\resources` | **是** | 本机兜底，别的用户不存在；但第 ①② 候选（process.resourcesPath / __dirname/../resources）已覆盖安装版和便携版 |
| `launcherFamily` 读 asar 尾部找 jimi-global / manjuu.com | **否** | 官方启动器固件特征，所有机器一样；读不到时放行不拒绝 |
| 我手动写过的注册表值 | **是** | 但那是运行结果，不随代码分发 |

## 三、实测证据

### 3.1 注册表键名来源（反编译官方 main.js）
官方启动器 init() 里的写法：

    this.regPath = `SOFTWARE\\${c.b8}\\${Vf.appConfig.gameId}_${Vf.appConfig.channelCode}`
    this.rootPath = S.cutils.getRegedit(S.HKEY.HKEY_CURRENT_USER, this.regPath, "Path")

- c.b8 来自启动器内嵌常量：官服/B服 asar 里是 "b8":"AzurPromilia"，国际服是 "b8":"Azurpromilia_TC"。
- appConfig 来自 initConfig()：res/app_config.dat 经 S.cutils.extApi1() 解密后 JSON.parse。
- 本机注册表实测结构与代码完全对应：
  - HKCU\SOFTWARE\AzurPromilia 下有 35_C000 / 35_C001 / Game_35_C000_SC000 等
  - HKCU\SOFTWARE\Azurpromilia_TC 下有 43_C500 / Game_43_C500_SC000 等

### 3.2 模拟「别的用户从没装过」——注册表清空后走托管
把 35_C000 和 43_C500 的 Path 删掉（备份在 _reg-backup-crossmachine.json），然后调托管：

    [0.4s] [azur] 已把 C000 的安装路径补写进注册表：G:\AzurPromilia_Game   ← 自动补写成功
    [1.9s] [azur] 启动 H:\AzurPromilia\1.0.1.1\launcher.exe --remote-debugging-port=9560
    [9.1s] [azur] CDP 已连接
    [9.8s] [azur] 页面就绪：更新 当前版本：1.0.0 已安装？定位游戏
    [9.9s] [azur] r2m.gameEntry → sent
    [285.8s] [azur] 游戏进程出现 pid=43696
    [290.0s] [azur] 官方启动器已关闭
    → { ok: true, pid: 43696 }

**结论：注册表为空时能自动补写并正常拉起**（耗时久是因为当时还在用旧的慢速等待循环，见第四节）。

### 3.3 模拟「装在非标准位置」
用目录联接（mklink /J）把国际服启动器映射到 F:\HxlTestNonStd\MyLauncher：

- 手填路径 → {"ok":true,"family":"global","channelCode":"C500","manual":true} ✓
- 不手填自动扫描 → **扫不到**（目录名不是标准三个之一，且父目录不在扫描列表）

用标准目录名放非常规父目录（F:\HxlTest2\AzurPromilia global）：

- **也扫不到** ← 这是真问题，见第五节。

## 四、顺带修掉的性能 bug：等待循环拿轮次当秒用

旧代码 for (let i = 0; i < 240; i++) { await delay(1000); ... }，日志里写「已等 ${i} 秒」。
但每轮实际要：查游戏进程（PowerShell 约 700ms）+ 查启动器进程（再 700ms）+ 每 5 轮重连 CDP 读页面。

**实测偏差**：日志显示「已等 15 秒」时，真实过了 **92 秒**；「已等 45 秒」时真实 **265 秒**。整个 90 轮跑完要 **8 分钟**。

修法：

1. 新增 pidsOfMany(names)，一次 PowerShell 调用同时查游戏和启动器两个进程名。
   实测：逐次查询每轮 1640ms → 合并查询每轮 **685ms**，快 **2.39 倍**（90 轮 148 秒 → 62 秒）。
   对比过 tasklist 方案：单进程 376ms（两次 752ms）、全量 CSV 1267ms，都不如 PowerShell 合并。
2. 等待循环改用真实经过时间：const startAt = Date.now()，判断 Date.now() - startAt < WAIT_MS，
   进度提示、页面复查、补发间隔全部按 elapsed 算，不再用轮次下标。

## 五、发现但**尚未修**的问题（下一步）

### 5.1 自动扫描覆盖不到「非标准父目录」——已修 ✅

**问题**：盘符扫描的父目录只有 ["", "Games", "Program Files", "Program Files (x86)"]，
目录名只认 ["AzurPromilia", "AzurPromilia bilibili", "AzurPromilia global"]。
用户把启动器装在 F:\我的游戏\AzurPromilia global 这种位置就扫不到，只能手填。

**修法**：新增 `launcherDirsFromUninstall()`，从官方卸载注册表反推真实安装位置。

官方启动器安装时会写：

    HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\AzurPromilia_35_C000
      DisplayName     = 蓝色星原：旅谣
      InstallLocation = H:\AzurPromilia
      DisplayIcon     = H:\AzurPromilia\1.0.1.1\launcher.exe

`launcherDirsFromUninstall()` 遍历三个根（HKLM 原生 / HKLM WOW6432Node / HKCU），
用 `reg query <root> /s /f AzurPromilia_ /k` 找出所有匹配键，再逐个读 DisplayIcon 与 InstallLocation，
取存在的 launcher.exe。这些候选**排在 discoverLauncherDirs 最前面**（仅次于手填），
并且把它们所在父目录加进 roots 去重集合。

**验证（_verify_only_nonstd2.cjs）**：把启动器真复制一份到 `F:\HxlTest6\SomeOddFolder`，
写一条 HKCU 卸载表项指向它，再把 H 盘三个标准目录全部改名藏起来，然后调 `findLauncherForChannel("C000")`：

    注册表反推收集到 1 项: F:\HxlTest6\SomeOddFolder\1.0.1.1\launcher.exe
    findLauncherForChannel(C000): {"ok":true,"exe":"F:\HxlTest6\SomeOddFolder\1.0.1.1\launcher.exe","fromRegistry":true,"channelCode":"C000"}
    ✅ 只靠注册表反推，找到了非标准目录里的启动器

**注意**：国际服是绿色版，**不写卸载表**，所以这一路只覆盖国服/B服。
国际服仍要靠：手填 / 标准目录名扫描 / `HKCU\SOFTWARE\Azurpromilia_TC\43_C500` 的 Path（如果官方装过）。

### 5.2 第一次验证失败的原因（记下来别重犯）

第一版验证用 junction（mklink /J）指向 `H:\AzurPromilia`，然后把 `H:\AzurPromilia` 改名 —— 
junction 是路径重定向，源目录一改名链接就断了，于是「找不到」。
**这是测试设计错误，不是代码问题**。第二版改成「真复制一份到 F 盘」（独立实体），才验证通过。
教训：模拟「目录不存在」时不能靠改名指向它的链接，必须用独立副本。

### 5.3 国际服没有任何注册表安装记录时（全新机器）
如果用户从没装过国际服启动器、也没有标准目录名，自动发现必然失败 —— 这时只能靠手填或设置页的「下载国际服启动器」按钮。
代码里 findLauncherForChannel 的 C500 分支已有 missingLauncher: true 与专门文案，提示用户去设置页下载，这条是对的。

## 六、本次已完成的修复（蓝原托管三个问题）

详见 H:\花筱灵启动器-源码\docs\日志-蓝原托管卡住修复.md：

1. 页面就绪判据加「必须看到实际文字」——修「转了好久才认出来」。
2. 等待循环里补发 r2m.gameEntry（最多 3 次、间隔 10 秒）——修「不会自动进去」。
3. 等待循环盯启动器死活，连续 3 轮没有启动器且游戏未出现 → 立刻返回 reason: "launcher-closed"——修「关掉官方启动器还在显示启动中」。
4. 状态判据从裸 /安装/ 改成精确进行时（正在安装|下载中|更新中|校驗中 等）——否则正常文案「已安装？」会被误判成正在安装。

实测（_test_azur_hosted.cjs 直接调模块）：

| 渠道 | 页面就绪 | gameEntry | 游戏进程 | 关闭启动器 |
|---|---|---|---|---|
| 官服 C000 | 6.6s | 6.6s | 13.6s | 23.5s |
| 国际服 C500 | 11.7s | 12.4s | 22.9s | 26.8s |

## 七、临时脚本与回滚点

- H:\deepseek-harness\default-workspace\_audit_crossmachine.cjs：跨机器假设逐条验证（只读）
- _sim_otheruser.cjs：清空/恢复注册表（**restore 分支有 bug：会用自己的备份覆盖，需手工补 43_C500**）
- _sim_nonstd_path.cjs / _sim_scanorder.cjs：非标准路径与扫描顺序验证
- _bench_pids.cjs / _bench_tasklist.cjs：进程查询性能对比
- _test_azur_hosted.cjs：直接调托管启动（参数 official / global / bilibili）
- 注册表备份：_reg-backup-crossmachine.json（原始值：35_C000=G:\AzurPromilia_Game，43_C500=G:\VelaRuntimes\azurpromilia\global）
- 运行副本 asar 备份：H:\花筱灵启动器\resources\app.asar.bak-*

## 八、同步状态

- 源码已改：electron/azur-launcher.js（就绪判据、精确状态闸门、等待循环重写、pidsOfMany）。
- 同步脚本 .tmp/sync-runtime-asar.js 的 MARKS 已加 3 条：launcherGoneStreak、补发 r2m.gameEntry、ipcReady。
- 最后一次改动（pidsOfMany + 真实时间循环 + launcherDirsFromUninstall 注册表反推）**尚未同步到运行副本**；pidsOfMany 已用 _bench_pids.cjs 单独验证过性能，注册表反推已用 _verify_only_nonstd2.cjs 验证过功能。
- 未打包、未发版。

## 九、用户新交代的待办（蓝原做完再干）

> 用户 2026-12-05 05:05：「还有个事，晚点你弄好了蓝原再干，就是原神硬链接完B服会缺失独立目录，别的用户也这样」

**原神硬链接到 B 服后，B 服缺独立目录；用户明确说「别的用户也这样」——不是本机个例。**
下一步查：GenshinImpact_Data / 渠道专属目录（B 服 SDK、渠道 config）是否没被铺进运行时。
参考已有经验：明日方舟 B服 曾有同类问题（ARKNIGHTS_OFFICIAL_ONLY = ["hgsdk.dll","sdkdata"] 的 SDK 主件漏放），
以及鸣潮「渠道 SDK 根目录强制复制（防渠道写穿）」的修法。

## 十、三渠道实测（2026-12-05 05:20–05:26，同步后）

运行副本同步完成后，用 `_test_azur_hosted.cjs` 直接调 `launchViaAzurLauncher`，三个渠道依次跑：

| 渠道 | CDP 连上 | 页面就绪 | gameEntry | 游戏进程 | 关闭启动器 | 总耗时 |
|---|---|---|---|---|---|---|
| 官服 C000 | 3.3s | 4.3s | 4.3s | 7.1s | 10.5s | **10.5s** |
| B服 C001 | 5.6s | 6.5s | 7.0s | 10.0s | 13.3s | **13.3s** |
| 国际服 C500 | 7.8s | 10.2s | 10.4s | 14.7s | 18.1s | **18.1s** |

三次都是 `{ ok: true }`。对比修复前：官服 23.5s、国际服 26.8s，快了约一半。
（提速来自 pidsOfMany 合并查询 + 真实时间循环，不再每轮起两次 PowerShell）

## 十一、清理确认

- 测试进程全部结束：游戏 0 个、启动器 0 个。
- 注册表三渠道 Path 完好：35_C000=`G:\AzurPromilia_Game`、35_C001=`G:\VelaRuntimes\azurpromilia\bilibili`、43_C500=`G:\VelaRuntimes\azurpromilia\global`。
- F 盘测试目录（HxlTest / HxlTest2~6）全部删除，无残留。
- 临时注册表项（AzurPromilia_96~99_C99x）全部删除。
