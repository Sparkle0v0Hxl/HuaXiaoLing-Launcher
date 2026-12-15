## 进行中记录（2026-12-02 06:00 追加）

### 已完成的代码改动

1. `H:\花筱灵启动器-源码\electron\azur-channel.js`
   - `KNOWN_CHANNELS` 增加 `C500: { channel: 'global', label: '国际服', size: 192 }`
   - `INSTALLER_URLS.C500` 填官方地址（`syncstation-rgn1.jimi-global.com/.../AzurPromilia_setup_1.0.2.2_TC.exe`）
   - 注释补国际服安装包来源

2. `H:\花筱灵启动器-源码\resources\azur-channel\C500.dat`（192 字节，从官方安装包原样复制）
   - 意义：用户装任一渠道启动器即可切国际服，不必再下 190 MB 启动器

3. `H:\花筱灵启动器-源码\resources\azur-channel\C500-files.json.gz`（0.70 MB）
   - 内含 `need` 8,430 条（31.31 GB）+ `drop` 8,067 条（26.92 GB）
   - 由官方清单现算，不是手写

4. `H:\花筱灵启动器-源码\electron\azur-channel-files.js`
   - `channelCodeOf` 加 `global/国际服/c500 → C500`
   - 新增 `loadC500Plan()` 读内置 gz
   - 新增 `ensureGlobalRuntime()`：先删国服独有（断链后删）、再下载缺失（先断链再落位）、全成功才写 stamp
   - `quickReady` 按渠道分表（C500 抽两条最大文件核尺寸）
   - `ensureChannelRuntime` 分流：C000 跳过 / C500 → ensureGlobalRuntime / C001 原逻辑

5. `H:\花筱灵启动器-源码\electron\azur-switch.js`
   - `channelToCode` 加 `global → C500`
   - `LAUNCHER_ROOTS` 加 `H:\AzurPromilia global` 等

6. `H:\花筱灵启动器-源码\electron\azur-launcher.js`
   - `LAUNCHER_ROOTS` 同上
   - `findLauncherForChannel` 渠道号循环加 `C500`

7. `H:\花筱灵启动器-源码\electron\games-ipc.js`
   - 启动前渠道准备条件从 `channel === 'bilibili'` 扩到 `bilibili || global`
   - 国际服缺路径时给出中文提示

8. `H:\花筱灵启动器-源码\electron\runtime.js`
   - 试加过 `.r` 硬链接白名单，**实测多余已撤除**：`.r` 不在 MUTABLE_EXTS、不命中任何黑名单片段，默认就允许链接。留了注释说明，避免以后重复加。

### 已验证

- `findLauncherForChannel('C000'/'C001'/'C500')` 分别正确命中 `H:\AzurPromilia\1.0.1.1`、`H:\AzurPromilia bilibili\1.0.2.3`、`H:\AzurPromilia global\1.0.2.2`
- `readChannelCode` 能从国际服目录解出 `C500`
- `mustCopyNotLink` 对蓝原 `.r` 资源包返回 false（可链接）、对 `.json`/`.part` 返回 true（拷贝）
- 全部改动文件 `node --check` 通过

### 国际服启动器落地

`H:\AzurPromilia global\1.0.2.2`：81 个文件 / 391,586,421 字节，含 `launcher.exe`（211,137,064）、`resources\app.asar`（29,419,302）、`res\app_config.dat`（192）、`resources\app.asar.unpacked\node_modules\napi-cutils`（cutils.node 6,978,600）。

### 运行时生成（进行中）

后台任务 `_intl_build_runtime.js`：
- 硬链接：42,796 个文件，42,714 链接 / 82 拷贝 / 0 失败，103,948,941,677 字节
- 差异对齐：已清理国服独有 8,067 个，正在下载 8,430 个国际服文件（31.31 GB）

### 2026-12-02 09:40 状态

- 国际服启动器已落地并可被识别：`H:\AzurPromilia global\1.0.2.2`（81 文件 / 391.6 MB），`readChannelCode` 解出 C500，`findLauncherForChannel('C500')` 命中。
- 代码全部改完并通过 `node --check`；已同步运行副本，逐字节比对 6 个模块全部 ok；`resources\azur-channel` 内已有 `C500.dat`（192B）与 `C500-files.json.gz`（734,577B）。
- 新增：找不到国际服启动器时给出明确中文提示（说明国服/国际服启动器不能共用，并指引去设置页下载），带 `missingLauncher: true` 标记。
- 运行时生成：硬链接 42,796 个文件完成；国服独有 8,067 个已清理；国际服 8,430 个文件下载中，**22.6%（11.00 / 31.31 GB）**。
- 实测 CDN 速度约 1.18 MB/s（`l2-` 备用域更慢，0.70 MB/s；6 路并发仅 1.28 MB/s，说明是带宽上限）。剩余约 20.31 GB，预计还需 **约 5 小时**。
- 后台任务：`_intl_build_runtime.js`（PID 23284），日志 `_intl_build.log`。
