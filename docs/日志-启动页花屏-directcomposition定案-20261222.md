# 启动页花屏 —— 真根因纠正与 `--disable-direct-composition` 修复（2026-12-22）

> 承接：12-22 凌晨用户连报三次「花屏还是有哦」「之前别的用户也反馈有花屏」「现在花屏更严重了，还不停的了」。
> 前案：`docs\日志-启动页花屏定案-20261207.md`、`日志-启动页花屏复发排查-20261210.md`、`日志-启动页花屏-backdrop视频层漏网修复-20261220.md`。
> **本文纠正前三份的核心判断**：坏的不是「最后贴屏」，也不是叠加层直通。

## 一、现场（复现）

- 启动页背景视频 `hxl-data://local/backgrounds/starrail.webm`（1920×1080 VP9 Profile0 30fps，17,444,214 B，12-21 19:44 拉取的官方新动图）。
- 画面：右半 500–1200px 区密集彩色宏块，右侧 1330–1600px 纯灰；左侧 UI 正常。间歇，有时「纯灰一下」。
- 环境：Electron 45.0.0 / Chromium 156.0.8078.48，启动器 2.15.3，Intel Arc B580，驱动 32.0.101.9261（注：12-07 定案时是 9175，**现已换驱动仍复现**）。
- 文件本身没坏：`ffmpeg -v error -xerror -i starrail.webm -f null -` exit 0；抽第 60 帧 `_shots\starrail-f60-src.png` 正常。

## 二、推翻的旧证据 / 新证据

| 旧判断（12-07） | 12-22 实测 |
|---|---|
| CDP `Page.captureScreenshot` 永远干净，只有屏幕上花 → 坏在最后贴屏 | **CDP 截图也拍到同样的花屏**（`_shots\glitch-now-cdp.png` 与屏幕截图 `_shots\glitch-now.png` 一致） |
| `.start-art video { transform: scale(1.001) }` 即可摆脱叠加层 | 该 scale 明明生效（computedStyle `matrix(1.001,…)`）**仍然花** |
| 换编码能绕开（后来又否掉） | 没换编码，仍是 VP9 源；问题与编码无关 |

进一步定位（`_cvtest_on.js` / `_cvtest_cpu.js`）：把 `<video>` 逐帧 `drawImage` 到 canvas、原视频 opacity 0.02：
- GPU canvas 与 CPU canvas（`getContext('2d',{willReadFrequently:true})`）**都拍到花屏**（`_shots\cvtest-0.png`、`cvtest-cpu-long-0.png`）；
- → **从 video 取出的解码帧本身已经错**，采样/合成/贴屏都不是元凶。12-07「只坏在贴屏」定案作废。

## 三、Chromium 开关对照（每次重启 + CDP 连拍，按右半区像素标准差判花：sd<5~8 判花）

| 开关 | 是否透传到 GPU 子进程 | 结果 |
|---|---|---|
| 默认（仅源码里原有的 `disable-direct-composition-video-overlays`） | 该 switch 不透传到 GPU 子进程 | 间歇花（8 张里 6OK/2GLITCH；另一次 30 张全 OK） |
| `--disable-accelerated-video-decode` | — | video 被 error 监听移除、`video:false` → 无视频，不可用 |
| `--disable-gpu-compositing` | 不透传 | 同上 video:false，不可用 |
| `--use-angle=swiftshader` | 是 | video:false，不可用 |
| `--use-angle=gl` | 是 | video:false，不可用 |
| `--disable-gpu-rasterization` | 是 | video 正常播放，约 82 张连拍全 OK（备选方案） |
| **`--disable-direct-composition`** | **是** | **video 正常播放，累计 100 张（20+40+40）全 OK，无花屏** |

`--disable-direct-composition` 生效后的 `SystemInfo.getInfo`（`_gpu_sysinfo_fix.json` / `_gpu_sysinfo2.json`）：
- `auxAttributes.directComposition=false`、`supportsOverlays=false`、`nv12OverlaySupport=NONE`、`bgra8OverlaySupport=NONE`、`p010OverlaySupport=NONE`、`rgb10a2OverlaySupport=NONE`、`yuy2OverlaySupport=NONE`；
- `displayType=ANGLE_D3D11`，驱动 32.0.101.9261，Intel Arc B580；
- `featureStatus`: `gpu_compositing=enabled`、`video_decode=enabled`、`2d_canvas=enabled`、`webgl=enabled`、`webgpu=enabled`、`direct_rendering_display_compositor=disabled_off_ok`、`rasterization=enabled`；
- `processCrashCount=0`。

## 四、正式改动（已落地源码 + 已同步运行副本）

`H:\花筱灵启动器-源码\electron\main.js` 原 L487-507 的注释块与 switch 改为（现 L487-511）：

```js
if (process.env.HXL_VIDEO_OVERLAY !== '1') {
  app.commandLine.appendSwitch('disable-direct-composition');
  app.commandLine.appendSwitch('disable-direct-composition-video-overlays');
}
```

- 注释同步改写：记下 12-22 的实测证据（CDP 也花、canvas 也花、ffmpeg 解码正常、各开关对照结论），标明推翻 12-07 旧判断。
- 保留 `HXL_VIDEO_OVERLAY=1` 回到默认行为的出口；仍保留 `disable-direct-composition-video-overlays` 作第二道保险。
- **没有**关 GPU 合成、**没有**关硬解（`gpu_compositing`/`video_decode` 仍 enabled）；也没动 `--safe-mode` 段。
- 影响面：窗口级关闭 DirectComposition 对整个启动器窗口生效（不只启动页视频）。代价/副作用本轮未观察到异常；后续如见拖动/动画变卡或 CPU 升高，可改走备选 `--disable-gpu-rasterization`。

## 五、验证（改后、正常模式启动，不带任何试验开关）

- `node --check electron/main.js` 通过；同步脚本 exit 0；运行副本 `H:\花筱灵启动器\resources\app.asar` = 40,386,531 B / 340 条目；`_verify-cleanup-sync.cjs` **ALL OK**（main.js 逐字节一致 725,099 B，卫生断言全过）。
- 正常启动（只带 `--remote-debugging-port=9333`）：主进程 pid 23792「花筱灵启动器 · 启动页」；**GPU 子进程（pid 23140）命令行带 `--disable-direct-composition`**（主进程命令行没有，由 Electron 透传）。
- `video:true, readyState:4, error:null, currentTime 在走, cls="start-art video-ready", softwareRendering:false`。
- 修复后连拍 24 张 `_shots\fix-dcomp-24..` 实际 `fix-dcomp-0..23.png`：right.sd 全在 64.8–67，无 GLITCH；肉眼看 `fix-dcomp-12.png` 正常。
- 加上改造前的 100 张对照，共 124 张无花（100 张是手动带参试验、24 张是正常启动验证）。

## 六、回滚 / 相关

- 回滚：删掉 `disable-direct-composition` 这一行（或设 `HXL_VIDEO_OVERLAY=1` 临时恢复默认）。改动前 main.js 在归档 `H:\HXL-归档\13-打包残留清理-20261222\` 的旧备份是更早版本，非本次回滚点；本次只改了 main.js 这一处。
- 未重新打包（只同步了运行副本 `H:\花筱灵启动器`）；`H:\HXL-pack\dist` 里的旧 2.15.2 包仍无此开关，需用户明说「打包」时才出新包。
- 复现/验收脚本（工作区 `H:\deepseek-harness\default-workspace`）：`_cdp_shot.cjs <out>`、`_imgstat.cjs <files…>`、`_cdp_sysinfo.cjs <out.json>`、`_cdp_eval.cjs "<expr>"`、`_restart_hxl.ps1 -ExtraArgs @(...) -WaitSec 6`、`_trial.ps1 -Tag X -ExtraArgs @('--flag') -Shots N`。
