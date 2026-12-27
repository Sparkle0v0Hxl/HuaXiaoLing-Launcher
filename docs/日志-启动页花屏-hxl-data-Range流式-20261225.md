# 启动页花屏 —— 星铁动图 hxl-data 协议无 Range/非流式修复（2026-12-25）

> 承接：`docs\日志-启动页花屏-directcomposition定案-20261222.md`（当时采用 `--disable-direct-composition` 等开关，认为解码帧已坏）。
> 用户 2026-12-25 06:14 再报花屏（原图 `m02711-de080048.jpg`：右半彩色宏块 + 右侧纯灰），并要求「先修前端视频渲染问题，再继续游戏页」。
> 本文记录这次真正改了什么、验证了什么、**哪些还没被证明**。

## 一、今天拿到了什么新事实

1. **星铁素材本身最极端**（`ffprobe` 实测，`H:\花筱灵启动器\data\backgrounds\`）：

| 文件 | 时长 | 体积 | 码率 | 关键帧 |
|---|---|---|---|---|
| starrail.webm (VP9 P0 1920x1080 30fps) | 5.333 s | 17,444,214 B | **26,167,956 bps** | **仅 2 个**：0.000（847,834 B）与 4.267（845,709 B），其余 158 个 P 帧；平均包 109,000 B / 最大 847,834 B / 最小 7,751 B |
| genshin.webm | 13.184 s | 11,688,893 B | 19,263,296 | 10 关键帧 / 791 帧 |
| zzz.webm | 15.048 s | 7,811,469 B | 14,693,374 | 4 关键帧 / 451 帧 |
| hyg.webm | 10.7 s | 11,659,016 B | 15,593,934 | 2 关键帧 / 321 帧 |
| bh3.webm | 10 s | 6,605,752 B | 8,257,190 | 5 关键帧 / 600 帧 |
| arknights.mp4 (H.264) | 18.125 s | 15,385,478 B | 34,857,725 | — |
| endfield.mp4 | 8.567 s | 17,836,605 B | 19,100,033 | — |
| azurpromilia.mp4 (3840x2160) | 15.033 s | 16,808,723 B | 31,586,393 | — |

   → 星铁的「短视频 + 最高码率 + 极少关键帧 + 每 5.33 秒循环回绕到 0」组合是全部内置动图里独有的，和「只有星铁花」的现象吻合。原神 / 绝区零 等同为 VP9，所以「编码格式本身」不是充分条件。
2. **hxl-data 协议对媒体不友好**（源码 `electron\main.js` 的 hxl-data handler）：原来是 `net.fetch(fileURL) → arrayBuffer()`，整份读进内存后回 200，**不解析 Range、不回 206、不带 Accept-Ranges/Content-Range**。`_r32_range_probe.cjs` 实测：请求 `Range: bytes=1000-2000` 得到 `200`、全长 `17,444,214` 字节。→ `<video loop>` 每次回绕、或 seek 时不能再按字节段续读，只能整份重来。星铁刚好是码率最高、循环最短的那个。
3. **今天新加的两个开关已确认透传到 GPU 子进程**（`Win32_Process`）：主进程 8952 只有 `--remote-debugging-port=9333`；GPU 子进程命令行含 `--disable-gpu-rasterization`、`--disable-direct-composition`、`disable-features=D3D11VideoDecoder,DirectCompositionUseNV12DecodeSwapChain,...`。但这是 12-22 已经有的开关组合上叠加的，**是否真的治住没被现场复现证实**——我这边的 CDP 连拍（12-06 340 帧、12-22 100+24 帧、12-25 改前改后各 90 帧）一次都没拍到花屏，包括 12-25 改后 `_r32_moviewatch.cjs` 90 帧。
4. Windows System 日志查 -9 天没有 GPU/TDR 事件（IGFX/nvlddmkm/dxgkrnl/Display 相关 0 条；只有 Windows Terminal/商店更新等无关项）。

## 二、本轮真正改的代码（已同步运行副本）

`H:\花筱灵启动器-源码\electron\main.js`

- **文件顶部**：`const { Readable } = require('node:stream');`
- **hxl-data 协议 handler**（约 L11170 起；`protocol.handle('hxl-data', …)`）：
  - 原来：`net.fetch(pathToFileURL(target))` → `arrayBuffer()` → `new Response(buf, { headers: { 'content-type': …, 'cache-control': 'no-store' } })`（一律 200 全长）。
  - 现在：
    - `fs.statSync(target)` 得 `fileSize`；
    - 自带 `DATA_MIME` 表（`.webm`→`video/webm`、`.mp4`→`video/mp4`、图片/音频/`.json`/`.txt` 等），不依赖 file:// 推断；
    - 公共头：`content-type`、`accept-ranges: bytes`、`cache-control: no-store, max-age=0`；
    - `Range` 头解析（正则 `bytes=\s*(\d*)-(\d*)`，单段）：有 start 用 start、有 end 用 end、缺 end 取 `fileSize-1`、`bytes=-N` 取最后 N 字节；多段 Range 退回整份 200；`start > end` / 越界 → `416` + `content-range: bytes */${fileSize}`；正常 → `206` + `content-range: bytes ${start}-${end}/${fileSize}` + 精确 `content-length`；
    - `HEAD` → 200（空体，全长 content-length）；`length===0` → 空体 206/200；
    - GET → `fs.createReadStream(target, { start, end })` 包 `Readable.toWeb(...)` 流式发出，**不再整份缓冲**；
    - try/catch 仍回 500 文本。
- `node --check electron/main.js` 通过。

运维备份：改后快照 `_bak_r32_main.js`（737,144 B）。同步：先停全部 `花筱灵启动器.exe` → 源码目录 `node .tmp\sync-runtime-asar.js`（exit 0，extraResources 6 项）→ `_restart_hxl.ps1 -WaitSec 8` 新 pid 8952，CDP 9333 在线。asar 41,436,457 B。

## 三、验证（`_r32_range_probe2.cjs`，重启后实测）

| 请求 | 结果 |
|---|---|
| `Range: bytes=1000-2000` on `backgrounds/starrail.webm` | 206，len 1001，`content-range: bytes 1000-2000/17444214`，`accept-ranges: bytes` |
| `Range: bytes=0-1023` | 206，len 1024，content-range 从 0 开始 |
| `Range: bytes=-2048` | 206，len 2048，`bytes 17442166-17444213/17444214` |
| `Range: bytes=17444000-` | 206，len 214，`bytes 17444000-17444213/17444214` |
| `Range: bytes=99999999-99999999` | 416，`content-range: bytes */17444214` |
| 多段 `items=0-1`（非 Range 格式） | 200，全长，`accept-ranges: bytes` |
| `Range: bytes=0-1` on genshin.webm | 206，len 2，`bytes 0-1/19263296` |
| HEAD | 200，content-length 17444214，type video/webm |

`_r32_probe_video.cjs`：视频 `readyState:4`、`paused:false`、currentTime 在走、loop 正常。

## 四、哪些已证明 / 哪些未证明（重要）

**已证明**：
- 协议层确实缺了 Range/206/流式；现在补齐并逐项实测通过（上表）。
- 视频文件不是坏文件：ffmpeg 全量解码 exit 0、关键帧/码率等参数如上；星铁素材在全部内置背景里参数最极端。
- 改后启动器视频正常加载播放，CDP 连续抓帧无花。

**未证明 / 仍需观察**：
- **没有在用户现场复现过花屏**：我的连拍（改前改后）一帧花屏都没出现过，无法证明 Range 修复就是用户 06:14 那次花屏的根因。
- 12-25 新加的两个 Chromium 开关（`disable-features=D3D11VideoDecoder,DirectCompositionUseNV12DecodeSwapChain` 与 `disable-gpu-rasterization`）是否真治住 Intel Arc 的硬解花屏：**没有对照实验证明**；只能在日志里保留为「风险叠加的缓解措施」，不要当定案。
- 若用户再报花屏，下一步建议（未做）：把 starrail.webm 用 ffmpeg 转成 H.264（原神 12-06 有先例，见 `electron/main.js` 里 … 原神 VP9 → H.264 的说明），或转成多关键帧 VP9（例如每 1 秒强制 IDR），或在 `<video>` 循环时用分段/双 video 交叉淡入替代 loop 回绕。注意转码需在本地有 ffmpeg 可执行文件，目前启动器 resources 里只有 Electron 的 `ffmpeg.dll`，没有 ffmpeg.exe，需要用户环境里有（本机系统 PATH 有 winget Gyan ffmpeg 9.0.2，但**不能假设用户机器也有**）。

## 五、回滚 / 相关

- 回滚 main.js：`_bak_r32_main.js` 是改后快照；`electron\main.js.bak-20261223-azurver` 等历史备份在源码 electron 目录。改前版本可从 `resources/app.asar.bak-*` 恢复（12-25 07:02 那次同步自动生成了备份）。
- 相关脚本（工作区 `H:\deepseek-harness\default-workspace`）：`_r32_range_probe.cjs`、`_r32_range_probe2.cjs`、`_r32_probe_video.cjs`、`_r32_video_loop_probe.cjs`、`_r32_moviewatch.cjs`、`_r32_mediacap.js`、`_r32_sysinfo_now.json`。
- 同步后铁律：启动器必须自动重新打开（清 `ELECTRON_RUN_AS_NODE`、起 `H:\花筱灵启动器\花筱灵启动器.exe`），`_restart_hxl.ps1` 已做。
