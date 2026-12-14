
## 2026-12-04：蓝原可跳过官方启动器（用户发现）

用户 m21372 报：`G:\AzurPromilia_Game\AzurPromilia.exe` 建快捷方式，目标后加 `-start=azurpromilia_launcher`，就能跳过官方启动器直接进游戏。
m21400 给了真实快捷方式（`G:\AzurPromilia_Game\AzurPromilia.exe - 快捷方式.lnk`，1,136 B，2026-12-04 02:43:10），已读：
- TargetPath: `G:\AzurPromilia_Game\AzurPromilia.exe`
- Arguments: `-start=azurpromilia_launcher`
- WorkingDir: `G:\AzurPromilia_Game`

m21384 补充：作者说理论上 `-force-d3d12` / `-force-vulkan` 也能加，但渲染有 bug。
m21404 补充：**用这个方法进游戏读不到账号记录**。

### 意义
如果成立，`azur-launcher.js` 那套「CDP 触发 r2m.gameEntry 让官方启动器拉游戏」的托管链可以从**主路径降级为兜底**——直接 spawn 游戏 exe 带 `-start=azurpromilia_launcher` 即可，省掉提权、开 CDP、等 5 秒、检测进程、关启动器这一串。

### 已做的初步排查（未出结论）
- `G:\AzurPromilia_Game\AzurPromilia.exe` 777,832 B（0.74 MB），是 Unity 启动器壳，游戏逻辑在 `GameAssembly.dll` 293.3 MB。
- 在 `GameAssembly.dll` 里按 ASCII 搜 `azurpromilia_launcher` / `-start` / `start=` / `launcher` → **全部 0 命中**（只有 `GetCommandLineA/W` 这种 P/Invoke 导入名）。
- `AzurPromiliaBase.dll` 36.2 MB 搜同样关键字 → 0 命中。
- `global-metadata.dat` 52.27 MB（魔数 `dafe5713e4484403`）搜 `azurpromilia_launcher` / `start=` / `launcher` → 0 命中（`-start` 的 2 处命中是别的语境的巧合片段）。

说明：字符串不在明文字符串表里，需要正经逆向（用户提示用 REA）。

### 待查
1. `-start=` 参数在哪解析（可能是 mj_sdk 的 napi 模块，或 Unity 侧 `Environment.GetCommandLineArgs()`）。
2. `azurpromilia_launcher` 这个值对应的分支做了什么（跳过启动器校验 / 直接进游戏）。
3. **为什么读不到账号记录** —— 账号凭证多半是官方启动器通过环境变量或命令行传给游戏的，直接起 exe 少了这一步。
4. 托管改兜底的具体改法。

### 跨机器路径发现修复
盘符枚举误把 powershellExe 函数传给 execFileSync，异常被吞，非预设盘无法发现；手选 exe 失效时原本只检查旧路径。现在先检查设置与同根新版本，再按实际固定盘的常见安装位置检查，使用内置渠道配置比对，不递归扫整盘。隔离验证 Y 盘只装官服/只装 B 服，以及旧版本路径恢复和错误国际服拒绝。运行副本与源码逐字节一致。未在问题机器上验证启动或登录，未打包。

### 登录态交接渠道（2026-12-04 结论）
反编译两者 app.asar 的 main.js：launchGameClient() 在 spawn 前只做两件事 —— 设 process.env.manjuu_user_info={uid,utoken,accountType}、process.env.manjuu_channel_info={channelCode,subChannelCode,tapLoginSwitch,initTraceId,currentTraceId,previousTraceId}，然后 spawn(exe, launchParams.split(' '), {detached,cwd:rootPath})。
也就是说：登录态不是命令行参数，是**环境变量**，其中 utoken 就是登录凭据本身。
另：两版启动器都无 setAsDefaultProtocolClient / setJumpList / second-instance / autoLaunchGame 等入口；第二次启动只会 showMainWin。
结论：不存在『直启 + 某参数 = 带登录态』的官方参数。要带登录态必须由官方启动器自己 spawn 游戏（现有托管模式），否则就要自读 utoken 并自设环境变量 —— 属凭据处理，不做。
游戏侧未静态确认：global-metadata.dat 为加密布局（魔数 dafe5713…），AzurPromilia.exe/GameAssembly.dll 搜 manjuu_ 零命中，无法证明游戏如何消费这两个变量。

### 2026-12-04 补充证据（游戏侧与参数性质）
- launchParams 来源已确认：官方日志里 'this.cmd=e.data.launchParams'，而该值是服务端返回、内容即 '-start=azurpromilia_launcher'（与用户快捷方式一致）。**它不含账号字段。**
- 游戏侧日志对照：直启那次 G:\\AzurPromilia_Game\\PersistentDataPath\\Log\\MJLog_2026_1204_0242_43.log 只有 36 行，MJUnionSDK Initialize 后 3 秒即 'game quitting, calling native UnInit'；官方启动那次同目录 1195 行，含 FsmGameSDKLogin → 'SDK登录回调, code:0' → 'Player login successful'。
- 据此：直启缺的不是某个命令行参数，而是官方启动器 spawn 前设的两个环境变量。
- 鸣潮 -krqlv=<画质档位>（electron/wuwa-launch.js:127）只是公开的画质档位，与登录凭据不同性质，不能类推。
- 可行路线：带登录态的启动只有『官方启动器自己 spawn 游戏』这一条，即现有托管模式；本次已修好跨机器路径发现，托管可靠性提升。直启模式保留，但必须明确提示不继承登录态。

## 2026-12-04 需求：直启/托管二选一 + 兜底直启
用户 m36813：让用户二选一；选不到、设置不了，就直接用直启。
- 现状：launchViaAzurLauncher 失败时返回 reason（manual-required / need-elevation / launcher-busy 等），界面只报错。
- 目标：设置项记录选择；托管失败自动落到直启（带参数 -start=azurpromilia_launcher，不继承登录态，界面要说明）。
- 待办：找 games-ipc 启动分流点、加设置项、加界面二选一与回退提示、同步与验证。

## 2026-12-04 用户定案：默认直启 + 托管做第二按钮
- m36813/m36824/m36831/m36851：开始游戏默认直启（AzurPromilia.exe -start=azurpromilia_launcher）；按钮下面再放一个「启动器托管启动」，副标题写「保持登录态」；三个服都要有对应直启；托管沿用原逻辑，任一官方启动器定位到即可用，各服记得写对应 res/app_config.dat。
- 实现：games-ipc 蓝原分支改为 options.via==='launcher' 才走托管，否则直启并补 -start 参数；home.js dock 加第二个按钮；actions.js 接新 action。

## 2026-12-04 实装：默认直启 + 托管按钮（已完成，未打包）

### 改动
- electron/games-ipc.js：蓝原分支拆成两条。options.via==='launcher' 才走原托管链（提权 launcher.exe → CDP r2m.gameEntry）；否则直启，并按渠道补 ensureChannelRuntime（B服/国际服要先对齐自己目录的 mj_sdk/res/app_config.dat，官服跳过）。
- electron/games-ipc.js 参数区：对 AzurPromilia.exe 补 -start=azurpromilia_launcher（用户自定义参数里已有 -start= 就不重复）。
- src-esm/views/home.js + src/views/home.js：蓝原 dock 在「开始游戏」下方加「启动器托管启动 / 保持登录态」按钮（data-action=start-hosted）。
- src-esm/views/actions.js + src/views/actions.js：__act_start_selected 增加 via 参数，start-hosted 传 'launcher'，提权重试也带 via。
- src-esm/styles.css + src/styles.css：.start-dock-hosted 两行式按钮样式。
- .tmp/sync-runtime-asar.js：加 5 条 MARKS（azurVia 分流、直启参数、child_process 引入、两版 home.js 的 start-hosted）。

### 顺手修掉一个重构遗留的真 bug
P3 把权限探测拆成 electron/elevation.js 时**漏了 child_process 和 ps-path 的 require**，导致 execFile / execFileSync / spawn / powershellExe 全是未定义：
- probeElevation 走 PowerShell 兜底必抛异常；
- startWithShellExecute 直接 'execFile is not defined'（本次直启第一次调用就撞上，返回 ok:false）。
已补 require('node:child_process') 的 execFile/execFileSync/spawn 与 require('./ps-path')，实测 require 后 probeElevation 返回 {"elevated":false,"via":"integrity-0x2000"}。

### 实测（官服）
- launch.log：	arget=G:\AzurPromilia_Game\AzurPromilia.exe args=-start=azurpromilia_launcher cwd=G:\AzurPromilia_Game，pid=9992。
- 进程起来并存活（PID 8556，窗口标题 AzurPromilia，Responding=True）。
- 游戏日志 MJLog_2026_1204_1143_28.log 走到 FsmGameSDKLogin「开始SDK登录」，停在 SDK 登录（无启动器给的 manjuu_user_info 环境变量），与「直启不继承登录态」的判断一致。
- 界面：模块版 dock 实际渲染出 start-selected + start-hosted 两个按钮，文案「启动器托管启动 保持登录态」，dock 宽 320、无横向溢出、两按钮上下排列。
- 未执行：托管按钮的真实启动（会弹 UAC 并拉起官方启动器），以及 B服/国际服直启实机。这三项留给下一轮实机确认。

### 状态
已同步运行副本（第 3 次同步 exit 0，全部标记通过），asar 内 games-ipc.js 80182 B / elevation.js 含 child_process / 两版 home.js 均含 start-hosted，与源逐字节一致。未打包、未发版。

### 补充实测：托管按钮端到端成功（2026-12-04 12:08）
点 dock 上的「启动器托管启动」后，launch.log 完整链路：
- [azur] 启动 H:\AzurPromilia\1.0.1.1\launcher.exe --remote-debugging-port=9560
- [azur] CDP 已连接 .../index.html?lang=zh-CN&channel
- [azur] r2m.gameEntry → sent → [azur] 游戏进程出现 pid=15084 → [azur] 官方启动器已关闭
- 游戏日志 MJLog_2026_1204_1208_50.log：FsmGameSDKLogin 开始SDK登录 → SDK登录回调, code:0（**有登录会话**，与直启停在"开始SDK登录"形成对照）
所以两条路径都真实走通：直启进游戏但无登录态，托管带登录态。

注意：本轮测试启动的游戏（PID 15084，提权进程）普通权限关不掉，留给用户手动退出。

## 2026-12-04 国际服托管报「初始化失败，请检查网络」

用户报：国际服用启动器托管启动，官方启动器显示「初始化失败，请检查网络后重试」。
launch.log 证据（12:28:03–12:28:08）：
- [azur] 渠道配置来源：cached（192 字节）
- [azur] 已把 C500 配置写入 H:\AzurPromilia\1.0.1.1（192 字节）
- [azur] 启动 H:\AzurPromilia\1.0.1.1\launcher.exe --remote-debugging-port=9560
- 页面就绪：获取游戏 已安装？定位游戏 初始化失败 启动器初始化失败，请检查网络后重试。 检测网络

**根因（初步）**：games-ipc 托管分支用 zurSwitch.resolveLauncher(settings) 取启动器，这个函数**不带渠道偏好**，返回发现到的第一个启动器（本机是 H:\AzurPromilia\1.0.1.1 官服）。发现 channelCode 不符就把 C500 的 app_config.dat 写进官服启动器目录，再用这个官服启动器去跑国际服。但国际服启动器的 asar 内嵌接口域与国服不同（C500 ≠ C000 是两套服务端），**官服启动器带着 C500 配置去请求国际服接口必然初始化失败** —— 这正是「初始化失败，请检查网络」。
副作用：官服启动器目录的 app_config.dat 现在被写成了 C500（B13961…），官服身份被污染，需要写回 C000。
待验证：三套启动器 asar 里可区分的接口域特征，用于「启动器族」判别，避免只看 app_config.dat 就选错启动器。

### 修复与实测（2026-12-04 13:00）

**根因确认**：托管分支用 esolveLauncher(settings) 取启动器，不传渠道 → 拿到本机第一个（官服）。发现 channelCode 不符就把 C500 配置写进官服启动器目录。但国际服启动器是另一套程序（asar 内 jimi-global，国服是 manjuu.com），官服启动器带 C500 配置必然「初始化失败，请检查网络」。

**修复**：
1. electron/azur-launcher.js 新增 launcherFamily(dir)（读 asar 尾部 4MB 找 jimi-global / manjuu.com）+ amilyForChannel()；indLauncherForChannel 先过族这一关。族读不到时放行，不凭空拒绝。
2. 两轮查找：族对且配置对 → 直接用；族对但配置不对 → 返回该目录（
eedsConfig=true）让上层写回，避免「国际服启动器配置被改成国服了」被误报成「没装国际服启动器」。
3. zur-switch.resolveLauncher(settings, channel) 增加渠道参数，内部 channelToCode 后传下去。
4. servers-ipc.js（切服）与 games-ipc.js（托管启动）调用处都传目标渠道。
5. 已把被误写的官服启动器配置恢复为 C000（D1E03EC2…）。
6. Electron 的 fs asar 补丁会拦截路径含 .asar 的读取 → launcherFamily 里临时 process.noAsar=true，try/finally 恢复。

**实测**：
- indLauncherForChannel：C000→1.0.1.1(cn)、C001→1.0.2.3(cn)、C500→1.0.2.2(global)、空→1.0.1.1。
- 污染测试：把国际服目录配置改成 C000 内容后选 C500 仍返回国际服目录（needsConfig=true）；选 C000 返回官服目录，不再误挑国际服。
- 切国际服：H:\AzurPromilia global\1.0.2.2 已是 C500，无需改动，官服启动器配置保持 C000 未被污染。
- 托管启动国际服：启动 H:\AzurPromilia global\1.0.2.2\launcher.exe → CDP 连上 lang=zh-TW&channelCode=C500 → **不再报「初始化失败，请检查网络」**，启动器正常显示公告与安装界面。

**新发现（不是花筱灵的 bug）**：国际服启动器本身显示「選擇遊戲安裝目錄 H:\AzurPromilia global\AzurPromilia_TC_game，遊戲包體大小 82.3GB，可用空間 66.9GB，磁碟空間不足」。说明这台机器的国际服游戏本体**没装**，且 H 盘空间不够。花筱灵里配的 G:\VelaRuntimes\azurpromilia\global 是自家硬链接运行时，官方启动器不认这个目录。所以国际服托管要能一键进游戏，前提是用户先用官方启动器把国际服本体装上。

### 国际服"没识别到路径"的真相（2026-12-04 13:25）

**证据**：
- HKCU:\SOFTWARE\AzurPromilia\35_C000 → Path=G:\AzurPromilia_Game、Version=1.0.0.30、VersionName=1.0.0、Exe=AzurPromilia.exe
- HKCU:\SOFTWARE\AzurPromilia\35_C001 → Path=G:\VelaRuntimes\azurpromilia\bilibili（B服能被认，因为这条有）
- HKCU:\SOFTWARE\Azurpromilia_TC\43_C500 → **只有 Exe，没有 Path**（原始值已备份到 H:\deepseek-harness\default-workspace\_reg-43_C500-backup.json）

官方启动器 init() 的逻辑是 	his.regPath = SOFTWARE\\_；ootPath = getRegedit(HKCU, regPath, "Path")。Path 空 ⇒ 认定未安装 ⇒ 走"选择安装目录 + 82.3GB 下载"。所以「没识别到国际服路径」不是花筱灵没传，而是官方国际服启动器**自己从来没记过安装路径**（这台机器上没装过国际服本体）。

**手工验证**：把 43_C500 补成 Path=G:\VelaRuntimes\azurpromilia\global、Version=1.0.0.30、VersionName=1.0.0。我方运行时 _index\version 内容与官服一字不差（{"version":"1.0.0.30","versionName":"1.0.0"}），_index 下有 1.0.0.30、paths，结构齐。**但没能实测启动器是否认**：老的国际服启动器进程（PID 22404，17:00 前启动的提权实例）占着单实例锁，普通权限杀不掉，新起的进程直接把老窗口拉到前面就退了，所以 CDP 9571 连不上。待用户在场或提权可用时复验。

**要不要做进花筱灵**：可以做成"托管启动前，若目标渠道注册表缺 Path/Path 失效，就用当前运行时根目录补写"，这是官方自己的机制、可逆、且能直接解决"明明装了却要重下 82GB"。前提必须校验目录里 _index\version 与 exe 都在，否则反而可能触发官方修复下载。
