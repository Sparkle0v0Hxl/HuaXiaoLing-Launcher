# Inno Setup 7 安装器进度

- 用户已安装 Inno Setup 7.1.1，并指定用它；本地编译器在 `E:\Inno Setup 7\ISCC.exe`。本轮只做本地成品与验收，不自动发布。
- 安装流程和构建接口已经落盘：`installer/inno/setup.iss` 原生目录页先出现，确认后解包；`H:\HXL-pack\installer-build.js` 从独立构建目录按白名单打包，沿用 `pack.js` 调用契约。隔离小负载通过编译。
- 第一版预览用户指出背景不完整、系统向导感重。改为 720×405 等比展示整图，不裁边，只压暗左边为控制区；用贴图自绘交互按钮，沿用 Inno 的目录浏览、磁盘检查和后台安装。
- 用户又指出左侧压暗过重、控件和字体像旧式向导、无边框后无法拖动、关闭弹原生确认。新主题改为浅粉半透卡片与圆角按钮，关闭确认嵌入同一面板；拖动改用 `WM_NCHITTEST`，绕开 Inno Pascal 类不暴露 `OnMouseDown` 的限制。以上源码通过 ISCC 无输出编译检查，尚未用最新可执行文件验证。
- 上一版完整图预览实测窗口 720×405，启动后约 2 秒已找到子进程窗口，且目标目录未写入。真实点击脚本因当时窗口非前台而保护性拒绝；不能据此断言交互已通过。
- 新主题预览：约 2.7 秒已显示 720×405 置顶窗口，目标目录未创建；拖动区域返回 HTCAPTION=2；同主题关闭确认和继续安装通过窗口消息实测，最小化与恢复后可按开始安装写入测试文件。
- 完整负载白名单共 4200 文件。第一次静默安装在日志记录 `Installation process succeeded` 后、`Deinitializing Setup` 阶段退出 `-1073740771`，Windows 事件同时记录 `0xc0000005` / `0xc000041d`。修复为 `DeinitializeSetup` 主动调用 `HxlDetachDrag`，在 Pascal 回调释放前解除窗口子类化。
- 修后完整隔离安装退出 0，4200 个负载文件加 1 个卸载入口；主 EXE、app.asar、latest.json 的 SHA-256 与构建输入一致，`fsutil` 验证两个 EXE 为同一硬链接。目录内双击入口及 `--uninstall` 都打开新版卸载窗；测试未点击确认，不影响本机卸载注册项和快捷方式。
- 本地最终成品 `H:\deepseek-harness\default-workspace\_inno-smoke-src\verified\HuaXiaoLing-2.14.0-Setup-Custom.exe`，177193281 字节，SHA-256 `57b63733408bbea3c244a31db3053c65b63213378ca7019b3dce6644fa92c020`。完整成品启动探针首见窗口约 6.1 秒，720×405、置顶，未点击安装时目标目录不存在；同目录 `安装器首屏.png`。未执行正式发布；当前编译器输出标记为 Non-commercial use only。

- 进度页原 7 条横带实测：原生 Inno 进度条是系统主题灰底 + 绿色条 `(15,123,15)`，与浅粉界面格格不入。用户要求自绘。
- 第一轮用 `TPanel` 拼「轨道 + 填充」，`BevelOuter:=bvNone`、`ParentColor:=False`，实测进度页 y205-235 区域全部是底色 `(250,236,246)`，进度条完全不画。改 `TBitmapImage`：`pbar-track.png` 304x14 浅粉灰圆角、`pbar-fill.png` 304x14 纯色 `(184,110,244)`，由 `make-pbar.py` 生成。创建处 `Stretch:=True` + `PngImage.LoadFromFile(ExpandConstant('{tmp}\') + 'pbar-track.png')`（注意 `{tmp}\` 必须带反斜杠，否则拼成 `tmppbar-track.png` 报 Cannot open file），`[Files]` 加 `Flags: dontcopy`，`HxlInitUi` 里 `ExtractTemporaryFile`。
- Inno 7 页面常量与 Inno 6 不同：`wpWelcome=1 wpSelectDir=6 wpInstalling=12 wpFinished=14`（不是 11）。日志实测 `page=12 installing=1`。
- 真实双击实测：粉色进度条逐帧增长 5.3% → 42.8%，轨道色占比 48-81%，底色占比 0%，自绘进度条生效。
- 完成页修复：`[Run]` 去掉 `postinstall`（Inno 不再在完成页渲染原生 RunList 复选框）；`ui.iss` 隐藏 `FinishedHeadingLabel`/`FinishedLabel`、`FinishedPage.Color:=$00F6ECFA`；`HxlShowArt` 对每张底图切 `Visible` 后 `BringToFront`（修「完成页底图被 FinishedPage 纯色盖住 → 卡片区平色、字消失」）。
- 完成页验证：差异块 done vs `bg-finished.png` 只剩 `[(651,707),(36,327),(246,352)]`（标题栏按钮 + 按钮行），左侧文字区 dark 占比 3.14%、avg=(236,221,232) 浅粉，与底图一致，用户报的「字下面有黑底」已彻底消除。
- 完整包 `H:\HXL-pack\dist\HuaXiaoLing-2.14.0-Setup-Custom.exe` 177766639 字节，SHA-256 `F6F60968D276663937F4E063915D72210928706E6F45ACC8CC7F54E48D790EFA`。真实双击首窗约 1 秒，720x405、置顶；点开始安装后落盘 4201 文件，主 EXE 与卸载入口为同一硬链接（`fsutil hardlink list` 两条路径）；卸载入口双击弹出「卸载 花筱灵启动器」窗口。
- 用户 m12420「你弄完自己截图看看咯，完全没问题了，你就重新上传，就差这个包了」—— 三页截图 + 卸载入口全链路验证通过后，已重新跑 `pack.js` 发布。
- 用户 m13479 反馈「前面我点的时候没问题呀，后面又啥情况了」：排查「点开始安装后页面不切换」。日志停在 `[pbar] page=6 installing=0`，不进 `page=12`，安装目录不生成。根因是 `HxlGoNext` 原用同步 `SendMessage(BM_CLICK)` 发 `WizardForm.NextButton`，按钮被藏到屏幕外后不触发翻页。`HxlDoBrowse` 也改用同法。
- 修复：`ui.iss` 新增 `HxlPost`（PostMessageW），`HxlGoNext`/`HxlDoBrowse` 都改用 `HxlPost(handle, $00F5, 0, 0)` 异步发 BM_CLICK。Inno Delphi 子集里 `TButton.Click` 不可见（编译报 `Unknown identifier 'CLICK'`），只能用消息方式。编译通过，真实包重建为 `H:\HXL-pack\dist\HuaXiaoLing-2.14.0-Setup-Custom.exe`（169.5 MiB）。
- 验证踩坑（2026-11-28 03:5x）：安装器窗口标题是中文，GBK 控制台显示乱码，按标题前缀匹配窗口失败。改用 C# 静态方法 `Win.List()` 按窗口尺寸 `720 x 405` 匹配，成功定位窗口 `pos=920,337`，按钮中心屏幕坐标 `(1156,687)`。但点击脚本因 `_win.cs` 里 `Click` 类未加载成功（`[Click]` 找不到），点击实际未执行，日志仍停在 `page=6`。待修：重加 `Click` 类，重新验证翻页。
- 验证突破（2026-11-28 04:2x）：按钮真实坐标 `(1156,687)` 与猜测一致，但鼠标点击后 `[gonext]` 不出现——根因是**窗口非前台，真实鼠标事件被前台窗口截走**，点击没落到按钮上。改用 `PostMessage(BM_CLICK)` 直接敲按钮句柄（`Click.BtnClick`），`[gonext]` 触发，页面从 `page=6` → `page=11` → `page=12 installing=1`，翻页修复确认有效。之前用户自己点击正常、测试脚本卡住，正是前台状态差异所致，安装器本身无问题。
- `_win.cs` 踩坑：C# 文件里写中文注释会被 GBK 编码弄坏导致 `Add-Type` 编译失败，改英文注释后正常。`GetWindowRect` 必须是 `public` 才能被 PowerShell 调用。
- 上传完成（2026-11-28 04:4x）：dist 里 `-Setup.exe` 是旧版（sha256 `CA9DD92F…`），用已验证的 Inno 自绘版 `Setup-Custom.exe`（sha256 `01A3461E…`，169.5 MB）覆盖后上传。GitHub Release `v2.14.0` 的 `Setup.exe` / `Portable.zip` / `latest.json` 全部 `OK uploaded`；Gitee 清单仓库与发行版仓库 latest.json 校验通过 2.14.0、附件齐全；GitCode 发布页 v2.14.0 清单校验通过。三源同步完成，安装器分发闭环。
