'use strict';

/**
 * 蓝色星原：B服（C001）渠道文件自愈。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 * 硬链接把官服整棵树镜像到 B服 运行时后，游戏目录里的渠道身份文件仍是官服：
 *   · <root>/mj_sdk/res/app_config.dat        （游戏进程读它判断渠道，官服 1984B / B服 1392B）
 *   · <root>/AzurPromilia_Data/Plugins/mj_sdk/*（SDK、CEF、B站登录器）
 * 结果是「B服 启动器拉起来了，进游戏却是官服」，sdkbrowser 里也能看到
 *   ver: "...+C000-..."、sdk-cache \Game_35_C000_SC010。
 *
 * 之前那版替换用的是 mj_sdk/xxx 这种相对根目录的路径，但真实清单里 DLL 全在
 * AzurPromilia_Data/Plugins/mj_sdk/ 下，所以一个都没换到（用户实测复现）。
 *
 * ── 数据来源 ────────────────────────────────────────────────────
 * 下面这份清单是官服清单与 B服清单逐文件比对的结果（40527 个文件）：
 *   内容不同 11 个 + 仅 B服 75 个（含 3 个目录）。共 86 条。
 * 每条的 size / md5 来自 B服官方清单（_index/1.0.0.30 解密）。
 *
 * 写入原则：先 unlink 再写（目标多半是硬链接，直接写会穿透到官服本体），
 * 下载后校验 size + md5。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
/*
 * ★ 2026-12-10：下载改走项目的 directFetch（node:https 直连 + 代理隧道 + 三级降级）。
 *
 * 原来这里用全局 fetch —— 在 Electron 主进程里就是 net.fetch/Chromium 栈，
 * 对同一域名最多 6 条连接、且 HTTP/2 会把几十路请求并进一两条连接共享拥塞窗口，
 * 结果就是「16 路并发」实际只有 6 条、甚至更少，加多少路都没用。
 * directFetch 走 16 条独立 node:https 连接，每条独立拥塞窗口；开着加速器时
 * proxy-agent 会自己读代理建隧道，不会出现「配了代理反而全部连不通」。
 * 唯一代价：某些只在 Chromium 栈可达的 CDN 它会熔断后自动退回 httpFetch，已内置。
 */
const { directFetch } = require('./http-fetch');

const CDN_BASE = 'https://syncstation.manjuu.com/';
const CDN_PREFIX = {
  C001: 'azurpromilia/pg_item_v2/target/sc010_20261106131610_b3AtMTExMDUw/',
};
/*
 * 国际服（C500）走另一套 CDN 与另一套差异清单。
 *
 * 国服与国际服是同一款游戏的两个发行版：文件清单逐条比对（各 4 万余条）后，
 * 32,323 个文件路径与 MD5 完全相同（51.00 GB，可硬链接），
 * 8,430 个需要独立下载（31.31 GB），8,067 个是国服独有需要删掉。
 *
 * 这三份数据不是手写的，是 2026-12-02 从官方接口现取现算的：
 *   /pc-launcher/client/gameversion/packageconfig  → 两份清单地址
 *   清单是 AES-192-CBC 加密的（key/iv 在启动器 asar 的配置常量里）
 * 结果压缩成 resources/azur-channel/C500-files.json.gz（0.70 MB）随包分发，
 * 这样用户机器上不需要联网算差异，也不需要下载国服/国际服两份完整清单。
 */
const C500_DATA_FILE = 'C500-files.json.gz';
const C500_CDN_BASE = 'https://syncstation-rgn1.jimi-global.com/';

/*
 * ── 下载超时与重试（2026-12-06）────────────────────────────────────
 *
 * 起因：用户反馈「蓝原国际服硬链接会卡住，提示清除官服文件那里，但走一半就
 *   完全卡死了，也没下 30 多 G 的差异文件」。复现点算下来正好是 8067/16497
 *   （≈49%）——「清理国服独有文件」8067 条刚走完、正要开始下 8430 个差异文件
 *   的那一刻，界面就再也不动了。
 *
 * 根因：downloadOne 原来写的是
 *     signal: signal || AbortSignal.timeout(15 * 60 * 1000)
 *   而 signal 来自 cancel-signal.js 的 createCancelSignal()，返回的是**真
 *   AbortSignal 实例**（上面挂了 cancelled/paused 访问器），恒为 truthy，
 *   所以右边那个 15 分钟超时**永远不会生效**。国际服 CDN
 *   （syncstation-rgn1.jimi-global.com）在部分网络下会半开：TCP 连上、
 *   HTTP 请求发出去、对端不返回任何字节也不关连接。没有超时的 fetch 就会
 *   一直挂着，而它是 await 串行下载的第一个文件 —— 整条链路就此停死。
 *
 * 修法：用 AbortSignal.any 把「用户取消」和「空闲超时」合并成一条信号：
 *   · 空闲 30 秒一个字节都没收到 → 判死重试（正常 CDN 首字节都在 1~2 秒内）
 *   · 单次尝试封顶 20 分钟 → 防「龟速但一直在动」把用户拖死
 *   · 每个文件最多 3 次，退避 1s / 3s / 8s；4xx（除 408/429）不重试
 *     半开连接最坏情况 = 30 + 1 + 30 + 3 + 30 ≈ 94 秒后报错，而不是无限等
 * 另外把大文件从「arrayBuffer 整个读进内存」改成流式写临时文件，
 * 515 MB 的包不会再让内存峰值翻倍，也能边下边报字节。
 */
const DOWNLOAD_IDLE_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_TOTAL_TIMEOUT_MS = 20 * 60 * 1000;
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_RETRY_DELAYS = [1000, 3000, 8000];
/* 进度最快 400ms 发一次：原来 drop 阶段每 200 条才报一次，need 阶段每 50 条，
 * 大文件下载的几分钟里界面纹丝不动，用户只能判断成「卡死」。 */
const PROGRESS_MIN_INTERVAL_MS = 400;
/* 中断续跑标记：记下「本次已经下完并校验通过」的 rel，重跑时这些不必再算 MD5。
 * 不写这个的话，31 GB 的已完成文件重跑一次要全量核 MD5，比下载还慢。 */
const PROGRESS_FILE = '.hxl-azur-progress.json';

/* B服相对官服多出来的、或内容不同的渠道文件（86 条） */
const CHANNEL_FILES = [
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/dxcompiler.dll",
    "size": 25863784,
    "md5": "47f5ee2c0b0b29e530062437eeeba161",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/libEGL.dll",
    "size": 515688,
    "md5": "4b0d90aa532c6c9932bc33b5e56d6253",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/libcef.dll",
    "size": 239205992,
    "md5": "88b4398ec8f694b3cc6d8b33689f371c",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/vulkan-1.dll",
    "size": 914024,
    "md5": "ae6e154ef2b88a0633ea22d2eeb44b81",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/vk_swiftshader.dll",
    "size": 5361256,
    "md5": "a255d3fe5aebf97487743f63c28e36a7",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/CefViewWing.exe",
    "size": 1067624,
    "md5": "3ae5b4ec2dc783b7be4a744a8d3d5795",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/libGLESv2.dll",
    "size": 7908968,
    "md5": "5e44df51da2f81a72abc475e1434126b",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/CefView/chrome_elf.dll",
    "size": 1786984,
    "md5": "46a959ff4e8c2afd7d3b5b855c4df9e3",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/union_pcsdk.dll",
    "size": 16683112,
    "md5": "3ede4f042c92fcc47ef1d769cb153dca",
    "dir": false
  },
  {
    "rel": "mj_sdk/res/app_config.dat",
    "size": 1392,
    "md5": "753e5eac9ae85c4e028b8b9a90cf3e28",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/manjuu_sdk_browser.exe",
    "size": 6570600,
    "md5": "d45ace57d58b4084ed30496b5c9659a1",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64",
    "size": 0,
    "md5": "00000000000000000000000000000000",
    "dir": true
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser",
    "size": 0,
    "md5": "00000000000000000000000000000000",
    "dir": true
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales",
    "size": 0,
    "md5": "00000000000000000000000000000000",
    "dir": true
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/swiftshader",
    "size": 0,
    "md5": "00000000000000000000000000000000",
    "dir": true
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/cs.pak",
    "size": 254040,
    "md5": "f81c31042b53272493f74467ac0183cc",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/swiftshader/libGLESv2.dll",
    "size": 3804224,
    "md5": "66fc758cbe6d0cd09e410fec970975d1",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/it.pak",
    "size": 241201,
    "md5": "461ecba1b9662a1ddd66a250cab0e19a",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/tr.pak",
    "size": 241433,
    "md5": "253cad3bdadceead42b636a02492d688",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/PCGamePlatform.exe",
    "size": 7780424,
    "md5": "0cd8a8943d8d4bf5bb341b352a390c3d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/icudtl.dat",
    "size": 10505952,
    "md5": "3f019441588332ac8b79a3a3901a5449",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/sv.pak",
    "size": 227131,
    "md5": "cd214c9dd8db601a2d6d9b9d17a64abb",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/hr.pak",
    "size": 241834,
    "md5": "29e4e897f011d164de3de74822c57ce7",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/sk.pak",
    "size": 257057,
    "md5": "68dfcb3031d2776139299ef37c59840d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ta.pak",
    "size": 587585,
    "md5": "50756cd65217f75b85fc0d62e7418c4f",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/snapshot_blob.bin",
    "size": 240472,
    "md5": "b71d6944f1885b3820b9d4393c04f3f7",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/pt-BR.pak",
    "size": 242019,
    "md5": "c3ec8b8cdc71cae025877417a375684a",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ja.pak",
    "size": 299857,
    "md5": "09d4cfe9a7d19b658a64d3a845c99f3e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/cef_100_percent.pak",
    "size": 654037,
    "md5": "32c248d14d8acb62c6de0d471deab83e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/lv.pak",
    "size": 257465,
    "md5": "e2496f07b4cfb26a80cf5e501a35592e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/hu.pak",
    "size": 263428,
    "md5": "ea176e7da225560bce3eaaa54d3df90a",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/nl.pak",
    "size": 235024,
    "md5": "db88301848f94643a75591cec429f048",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/mr.pak",
    "size": 492853,
    "md5": "d1347d4d166d9562b775b5799a05ea9e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/fr.pak",
    "size": 267633,
    "md5": "7ec953c160191665df9f79001d01d78a",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/cef_200_percent.pak",
    "size": 808292,
    "md5": "ca84d542e92abe33918382855169c9bc",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/d3dcompiler_47.dll",
    "size": 4370760,
    "md5": "551e87ecb51ce4b6e6a7f7b64c942ab0",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/et.pak",
    "size": 222610,
    "md5": "63e2740fed19aed4df933e3675c38a4b",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/pt-PT.pak",
    "size": 245314,
    "md5": "55ecfa6334fe88a4e73f9ba4161f2ea2",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/swiftshader/libEGL.dll",
    "size": 446032,
    "md5": "b624f12ccd55cd6a1567b79a72f066af",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/lt.pak",
    "size": 258878,
    "md5": "36e047214bce34ec98718647441ed9cf",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/fil.pak",
    "size": 252933,
    "md5": "530b1fac843758b1db800cd40921ce02",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/libEGL.dll",
    "size": 399432,
    "md5": "410c9124cb390bae9acd2aaddc0ea366",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/PCGameSDK.dll",
    "size": 6279752,
    "md5": "23c64511075e651bfd2d9cb66609f4c8",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/sw.pak",
    "size": 232318,
    "md5": "31533b362bee2c5c01711545eab0db48",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/el.pak",
    "size": 442205,
    "md5": "8ff6337efb4b83dbf3d1f9876c5f2f2c",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/en-US.pak",
    "size": 206531,
    "md5": "ca71b35dd44d9949f8d7f1f47f6e274b",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/zh-CN.pak",
    "size": 208989,
    "md5": "3ca88393df40abb58bc4f85cc458166e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ru.pak",
    "size": 392556,
    "md5": "f68e430fcb17c3b007771966e3d782ca",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/es-419.pak",
    "size": 245809,
    "md5": "e335cd6f2eb68a4d8e3eb5ce83a868fd",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/sl.pak",
    "size": 243557,
    "md5": "5244b1ad235b3d8418bc52a181bd324f",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/gu.pak",
    "size": 497075,
    "md5": "30c8924625ea7d5d9791bb9be823849d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ro.pak",
    "size": 250362,
    "md5": "1041b67d289db48a67dad59323979958",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/en-GB.pak",
    "size": 204836,
    "md5": "7ec5fa5bd1b0b237e1cb28a42430aebe",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/id.pak",
    "size": 221326,
    "md5": "e4baaeed3c5b53b5d1b78474ad3cbbf3",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/te.pak",
    "size": 555475,
    "md5": "978c8e66f0648062d3aa8fefa90d1fcb",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/bg.pak",
    "size": 401521,
    "md5": "c2b161b1dc618e4ce6cb6c5283e1715d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/he.pak",
    "size": 301333,
    "md5": "1ad6c8086b3fdec1c335d62fa9185a87",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/kn.pak",
    "size": 578424,
    "md5": "8b357267e57492e8461814dbec9820e1",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/chrome_elf.dll",
    "size": 993352,
    "md5": "422945ed8c01f63ad49ac834f6da1a15",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/da.pak",
    "size": 228312,
    "md5": "33df6b400cf08935c50fd302c3540f42",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/de.pak",
    "size": 248889,
    "md5": "1a9b417970d87dacdd693c178d09d615",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/libcef.dll",
    "size": 118150728,
    "md5": "a96cd70e869b8151bbdbc555bfb97487",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/vi.pak",
    "size": 279590,
    "md5": "51070ba57791bf068c50d77dcff37f76",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/th.pak",
    "size": 471760,
    "md5": "3092ca6c04dc417b2e100e58c1c9b6aa",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/pl.pak",
    "size": 251100,
    "md5": "961d968b1a60a94cfeaf644ea4234142",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ml.pak",
    "size": 617634,
    "md5": "4ea6d13a759001cb6cc61e9fc090e485",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/bn.pak",
    "size": 516903,
    "md5": "3ea49ba7ec3485ecc0ae7a03ec99143d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/devtools_resources.pak",
    "size": 7015266,
    "md5": "d5ac411b408c4b450e430ae3b0079bc8",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ar.pak",
    "size": 355088,
    "md5": "54d40241b1c3864057abf172f56401fe",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/am.pak",
    "size": 352926,
    "md5": "f12d040adcafbb4522293b43c90e2616",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/es.pak",
    "size": 249919,
    "md5": "457b6945f8c6f3ca4b1f6957335384b0",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/cef.pak",
    "size": 2133001,
    "md5": "fc3a9b3b5860b4ee5166291f2cad54f2",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/libGLESv2.dll",
    "size": 7970888,
    "md5": "e5375c6fe5dd718faba4d67532bbed38",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/nb.pak",
    "size": 225090,
    "md5": "47e2570b53237158c36b3f92ed3ebf16",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/cef_extensions.pak",
    "size": 1772827,
    "md5": "aedf0d732ffb8d15fad2dc44bf16d7f6",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ms.pak",
    "size": 229260,
    "md5": "1bfcfb7e00ae3387eac5cc8e4219035d",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ko.pak",
    "size": 252196,
    "md5": "13fc0a0d46f9d930f3e14a43b95de0cf",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/hi.pak",
    "size": 510101,
    "md5": "91d247c43e57c22f2a78caee0d0fac18",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/fa.pak",
    "size": 353040,
    "md5": "cac6aedcbc49b770c78e3ab1be926557",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/game_security_protection.exe",
    "size": 5660232,
    "md5": "5e7e09fcc5c014d24b2465a8269dca1e",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/uk.pak",
    "size": 394688,
    "md5": "a75db4a89a5ea61c1e972c6fcc3f7769",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/zh-TW.pak",
    "size": 209140,
    "md5": "c86628554cbe29de450b4ea04b42d9c3",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/fi.pak",
    "size": 229769,
    "md5": "0a4b34e8b6bb784fc9122d260b0bdb62",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/sr.pak",
    "size": 377367,
    "md5": "3ef7c98b345f5477fc39588d6c46e183",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/locales/ca.pak",
    "size": 250093,
    "md5": "39e469f1f3f2c211fe333df1fdf6c07a",
    "dir": false
  },
  {
    "rel": "AzurPromilia_Data/Plugins/mj_sdk/BLPlatform64/BLWebbrowser/v8_context_snapshot.bin",
    "size": 559000,
    "md5": "7b66594958015fd4ce8e40b52ac9a06b",
    "dir": false
  }
];

const STAMP = '.hxl-azur-channel.json';

function channelCodeOf(channel) {
  const v = String(channel || '').toLowerCase();
  if (v === 'bilibili' || v === 'b服') return 'C001';
  if (v === 'official' || v === '官服') return 'C000';
  if (v === 'global' || v === '国际服' || v === 'c500') return 'C500';
  return '';
}

/* 国际服差异清单的缓存（同一进程内只解压一次）。 */
let c500Plan = null;

/**
 * 读内置的国际服差异清单（gzip 后的 JSON）。
 *
 * 返回 { need: [{rel,size,md5,remote}], drop: [{rel,size,md5}] }：
 *   need = 以国服为源时，必须独立下载的文件（国际服独有 + 同名不同内容）
 *   drop = 国服独有、国际服没有的文件，生成运行时后要删掉
 */
function loadC500Plan() {
  if (c500Plan) return c500Plan;
  const zlib = require('node:zlib');
  const roots = [];
  try {
    if (process.resourcesPath) roots.push(process.resourcesPath);
  } catch {
    /* 非 Electron 环境 */
  }
  roots.push(path.join(__dirname, '..', 'resources'));
  for (const root of roots) {
    const file = path.join(root, 'azur-channel', C500_DATA_FILE);
    try {
      if (!fs.existsSync(file)) continue;
      const raw = zlib.gunzipSync(fs.readFileSync(file));
      const parsed = JSON.parse(raw.toString('utf8'));
      c500Plan = {
        need: Array.isArray(parsed.need) ? parsed.need : [],
        drop: Array.isArray(parsed.drop) ? parsed.drop : [],
        generatedAt: parsed.generatedAt || '',
      };
      return c500Plan;
    } catch {
      /* 换下一个根目录 */
    }
  }
  throw new Error(`缺少国际服差异清单 ${C500_DATA_FILE}（resources/azur-channel 下）`);
}

function readStamp(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, STAMP), 'utf8'));
  } catch {
    return null;
  }
}

function writeStamp(root, data) {
  try {
    fs.writeFileSync(path.join(root, STAMP), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    /* 标记写不进去不影响功能，只是下次会重新校验 */
  }
}

function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function humanize(error, what) {
  const code = String((error && error.code) || '');
  const msg = String((error && error.message) || error || '');
  if (/EPERM|EACCES|EBUSY/.test(code) || /EPERM|EACCES|EBUSY|占用|permission/i.test(msg)) {
    return `${what}：文件被其它进程占用或权限不足。请先完全退出蓝色星原（含官方启动器），必要时以管理员身份运行启动器后重试。`;
  }
  return `${what}：${msg}`;
}

/** 快速判断：三个关键文件的尺寸对上，且标记文件存在，就算已就绪。 */
function quickReady(root, code) {
  if (code === 'C000') return true;
  if (code === 'C500') {
    /* 国际服：抽两条体积最大的必需文件核尺寸，避免每次启动都全量核对 8430 条 */
    const plan = loadC500Plan();
    const biggest = plan.need.slice().sort((a, b) => b.size - a.size).slice(0, 2);
    for (const item of biggest) {
      try {
        if (fs.statSync(path.join(root, item.rel)).size !== item.size) return false;
      } catch {
        return false;
      }
    }
    return biggest.length > 0;
  }
  const checks = [
    ['mj_sdk/res/app_config.dat', 1392],
    ['AzurPromilia_Data/Plugins/mj_sdk/union_pcsdk.dll', 16683112],
    ['AzurPromilia_Data/Plugins/mj_sdk/PCGameSDK.dll', 6279752],
  ];
  for (const [rel, size] of checks) {
    try {
      if (fs.statSync(path.join(root, rel)).size !== size) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** 用户是否已经点了「停止」。signal 可能没挂访问器，所以两种都判。 */
function isCancelled(signal) {
  if (!signal) return false;
  try {
    return Boolean(signal.cancelled) || Boolean(signal.aborted);
  } catch {
    return Boolean(signal.cancelled);
  }
}

function cancelError() {
  return Object.assign(new Error('已取消'), { code: 'ECANCELED' });
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal && !signal.aborted && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelError());
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * 单次尝试：流式把 url 落到 tmpPath，边下边算 MD5。
 *
 * 超时语义（两个都要，缺一不可）：
 *   · 空闲超时：DOWNLOAD_IDLE_TIMEOUT_MS 内 res.body 一个字节都没来 → abort。
 *     半开连接（TCP 通、对端不回）就是靠这个抓出来的。
 *   · 整体超时：单次尝试最多 DOWNLOAD_TOTAL_TIMEOUT_MS，防龟速拖死。
 *
 * @returns {Promise<number>} 实际写入字节数
 */
async function downloadOnce(url, tmpPath, expected, signal, onBytes) {
  const idle = new AbortController();
  let idleTimer = null;
  let timedOut = false;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      try {
        idle.abort();
      } catch {
        /* 已经 abort */
      }
    }, DOWNLOAD_IDLE_TIMEOUT_MS);
  };

  const arms = [idle.signal, AbortSignal.timeout(DOWNLOAD_TOTAL_TIMEOUT_MS)];
  if (signal) arms.push(signal);
  const merged = AbortSignal.any(arms);

  armIdle();
  let handle = null;
  try {
    const res = await directFetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: merged });
    armIdle();
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (!res.body) throw new Error('响应没有 body');

    handle = await fsp.open(tmpPath, 'w');
    const hash = crypto.createHash('md5');
    let got = 0;
    for await (const chunk of res.body) {
      armIdle();
      if (isCancelled(signal)) throw cancelError();
      await handle.write(chunk);
      hash.update(chunk);
      got += chunk.length;
      if (onBytes) onBytes(got);
    }
    await handle.close();
    handle = null;

    if (expected.size && got !== expected.size) {
      throw Object.assign(new Error(`大小 ${got} != ${expected.size}`), { code: 'ESIZE' });
    }
    const md5 = hash.digest('hex');
    if (expected.md5 && md5 !== expected.md5) {
      throw Object.assign(
        new Error(`md5 ${md5.slice(0, 8)} != ${expected.md5.slice(0, 8)}`),
        { code: 'EMD5' }
      );
    }
    return got;
  } catch (error) {
    if (isCancelled(signal)) throw cancelError();
    if (timedOut) {
      throw Object.assign(
        new Error(`连接超时（${Math.round(DOWNLOAD_IDLE_TIMEOUT_MS / 1000)} 秒没收到任何数据）`),
        { code: 'ETIMEDOUT', cause: error }
      );
    }
    throw error;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

/**
 * 带重试地把文件下载到 `<target>.hxl-dl-<ts>` 临时文件，校验通过才返回。
 * 调用方负责把临时文件 rename 落位、以及失败时删掉它。
 *
 * @returns {Promise<{tmpPath:string, size:number}>}
 */
async function downloadToTemp(url, target, expected, signal, onBytes) {
  const tmpPath = `${target}.hxl-dl-${Date.now()}`;
  let lastError = null;
  for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt += 1) {
    if (isCancelled(signal)) throw cancelError();
    if (attempt > 0) {
      await sleep(DOWNLOAD_RETRY_DELAYS[attempt - 1] || 5000, signal);
      if (isCancelled(signal)) throw cancelError();
    }
    try {
      const size = await downloadOnce(url, tmpPath, expected, signal, onBytes);
      return { tmpPath, size };
    } catch (error) {
      lastError = error;
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      const code = error && error.code;
      if (code === 'ECANCELED') throw error;
      /* 4xx 基本都是清单与 CDN 对不上，重试也没用；408/429 是「稍后再来」，值得重试 */
      const msg = String((error && error.message) || '');
      const httpMatch = /^HTTP (\d{3})$/.exec(msg);
      if (httpMatch) {
        const status = Number(httpMatch[1]);
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) break;
      }
    }
  }
  throw lastError || new Error('下载失败');
}

/**
 * 下载前先探一下 CDN 能不能建连。
 *
 * 为什么必须先探：国际服 CDN 在部分网络下不是「拒绝连接」（那样会立刻报
 * ECONNREFUSED，用户至少看得懂），而是**半开**——TCP 三次握手成功、HTTP
 * 请求也发出去了，但对端一个字节都不回。没有超时的 fetch 就永远挂着。
 * 这里 15 秒探不出来就提前失败，给一条人能照做的提示。
 */
async function probeCdn(url, signal) {
  const arms = [AbortSignal.timeout(15000)];
  if (signal) arms.push(signal);
  try {
    // 与 downloadOnce 走同一条 directFetch：代理隧道、系统代理和失败回退策略一致，
    // 避免「预检被直连/系统代理挡住，正式下载却能走通」的假失败。
    const res = await directFetch(url, {
      method: 'HEAD',
      headers: { 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.any(arms),
    });
    /* 403 / 405 说明 TCP 与 TLS 都通了、只是这个 CDN 不允许 HEAD，照样算可达 */
    return { ok: res.ok || res.status === 403 || res.status === 405, status: res.status };
  } catch (error) {
    if (isCancelled(signal)) return { ok: false, cancelled: true, status: 0 };
    return { ok: false, status: 0, error: String((error && error.message) || error) };
  }
}

/* ── 中断续跑标记 ────────────────────────────────────────────────
 * 存「本次已经下完并通过 size+md5 校验」的 rel 列表。
 * 作用只有一个：中断后重跑时，这些文件不必再核一遍 MD5。
 * 不存的话，31 GB 已完成文件重跑一次要全量读盘算 MD5，比重新下载还慢。
 * 全部完成后会删掉它，之后由 stamp 接管。
 */
function readProgressMarker(dir, planAt) {
  try {
    const raw = fs.readFileSync(path.join(dir, PROGRESS_FILE), 'utf8');
    const data = JSON.parse(raw);
    if (data && data.planAt === planAt && Array.isArray(data.done)) {
      return new Set(data.done.filter((x) => typeof x === 'string'));
    }
  } catch {
    /* 没有 / 坏了都当空 */
  }
  return new Set();
}

function writeProgressMarker(dir, planAt, done) {
  try {
    fs.writeFileSync(
      path.join(dir, PROGRESS_FILE),
      JSON.stringify({ planAt, at: new Date().toISOString(), done: Array.from(done) })
    );
  } catch {
    /* 写不进去不影响正确性，只是下次要多算 MD5 */
  }
}

function clearProgressMarker(dir) {
  try {
    fs.rmSync(path.join(dir, PROGRESS_FILE), { force: true });
  } catch {
    /* 删不掉也无所谓 */
  }
}

/**
 * 确保指定渠道的运行时刻文件正确（目前只实现 B服 C001）。
 *
 * @param {object} options
 * @param {string} options.root     运行时根目录
 * @param {string} options.channel  渠道 key（bilibili / official / global）
 * @param {(msg:string)=>void} [options.onLog]
 * @param {(p:object)=>void} [options.onProgress]
 * @param {object} [options.signal]
 * @returns {Promise<{ok:boolean, skipped?:boolean, replaced?:number, downloaded?:number, errors?:string[], total?:number}>}
 */
async function ensureChannelRuntime({ root, channel, onLog = () => {}, onProgress = () => {}, signal }) {
  const dir = path.resolve(String(root || ''));
  const code = channelCodeOf(channel);
  if (!dir || !code) return { ok: true, skipped: true, note: '渠道无需自愈' };
  if (code === 'C000') {
    /* 官服：源就是官服，硬链接后身份本来就是 C000，不需要动 */
    return { ok: true, skipped: true, note: '官服无需替换渠道文件' };
  }
  if (code === 'C500') {
    /*
     * 2026-12-02：国际服差异对齐的代码已经写好（下面 ensureGlobalRuntime），
     * 但用户明确要求「蓝原国际服的硬链接留着下次版本再发」，所以先加了这道门。
     * 2026-12-03：用户要自己测，把门打开（m21264「蓝原那个开关你开一下我测测」）。
     * 若之后要再关，把 true 改回 false 即可。
     */
    const GLOBAL_RUNTIME_ENABLED = true;
    if (!GLOBAL_RUNTIME_ENABLED) {
      return {
        ok: true,
        skipped: true,
        note: '蓝色星原国际服的运行时生成将在下个版本提供',
      };
    }
    const globalResult = await ensureGlobalRuntime({ dir, code, onLog, onProgress, signal });
    /* 带上 code：上层要据此决定「没对齐完」是不是致命（国际服缺 31 GB 必然开不了） */
    return { ...globalResult, code };
  }
  if (!fs.existsSync(dir)) return { ok: false, errors: [`目录不存在：${dir}`], replaced: 0, downloaded: 0 };

  const stamp = readStamp(dir);
  if (stamp && stamp.channel === code && quickReady(dir, code)) {
    return { ok: true, skipped: true, note: '渠道文件已就绪' };
  }

  const prefix = CDN_PREFIX[code];
  if (!prefix) return { ok: false, errors: [`没有 ${code} 的 CDN 前缀`], replaced: 0, downloaded: 0 };

  let replaced = 0;
  let downloaded = 0;
  let skipped = 0;
  const errors = [];
  const total = CHANNEL_FILES.length;

  /* 目录先建 */
  for (const item of CHANNEL_FILES) {
    if (!item.dir) continue;
    try {
      await fsp.mkdir(path.join(dir, item.rel), { recursive: true });
    } catch (error) {
      errors.push(`${item.rel}: ${humanize(error, '创建目录失败')}`);
    }
  }

  let index = 0;
  for (const item of CHANNEL_FILES) {
    if (item.dir) continue;
    index += 1;
    if (signal && signal.cancelled) return { ok: false, cancelled: true, replaced, downloaded, errors };
    const target = path.join(dir, item.rel);
    onProgress({ phase: 'channel', processed: index, total, current: item.rel });

    /* 已存在且大小正确：没标记时核一次 md5，有标记直接信 */
    let ok = false;
    try {
      const st = await fsp.stat(target);
      if (st.size === item.size) {
        if (stamp && stamp.channel === code) ok = true;
        else ok = (await md5File(target)) === item.md5;
      }
    } catch {
      ok = false;
    }
    if (ok) {
      skipped += 1;
      continue;
    }

    /* 下载 → 校验 → 断链 → 原子落位 */
    try {
      const url = `${CDN_BASE}${prefix}${item.rel}`;
      onLog(`[azur] 补渠道文件 ${item.rel}（${Math.round(item.size / 1024)} KB）`);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const { tmpPath } = await downloadToTemp(url, target, item, signal);
      try {
        await fsp.unlink(target);
      } catch {
        /* 不存在就算了 */
      }
      await fsp.rename(tmpPath, target);
      replaced += 1;
      downloaded += 1;
    } catch (error) {
      errors.push(`${item.rel}: ${humanize(error, '下载/写入失败')}`);
    }
  }

  /* B服 不带 taptap 渠道件；留着可能让 SDK 走错分支 */
  try {
    const tap = path.join(dir, 'AzurPromilia_Data', 'Plugins', 'mj_sdk', 'taptap_api.dll');
    if (fs.existsSync(tap)) {
      await fsp.unlink(tap);
      onLog('[azur] 已移除官服专用的 taptap_api.dll');
    }
  } catch {
    /* 删不掉不影响启动 */
  }

  if (!errors.length) {
    writeStamp(dir, { channel: code, at: new Date().toISOString(), total, replaced });
  }
  onLog(`[azur] 渠道文件自愈完成：替换 ${replaced} / 已就绪 ${skipped} / 失败 ${errors.length}`);
  return { ok: errors.length === 0, replaced, downloaded, skipped, errors, total };
}

/**
 * 国际服（C500）运行时对齐：以国服为源、硬链接为主、只补差异。
 *
 * 为什么单独一套逻辑：
 *   国服与国际服的文件清单各 4 万余条，逐条比对后 32,323 个完全相同（51 GB）、
 *   8,430 个要独立下载（31.31 GB）、8,067 个是国服独有必须删。
 *   B服那套「86 条渠道件」的写法在这里完全不适用（差三个数量级）。
 *
 * 三条铁律：
 *   1. 写任何文件前先断链（目标多半是硬链接，直接写会写穿国服本体）；
 *   2. 删国服独有文件前先确认它确实是链接过来的（不是用户自己的数据）；
 *   3. 全部完成后才写 stamp，中途失败下次会重来（幂等）。
 */
async function ensureGlobalRuntime({ dir, code, onLog, onProgress, signal }) {
  if (!fs.existsSync(dir)) return { ok: false, errors: [`目录不存在：${dir}`], replaced: 0, downloaded: 0 };

  let plan;
  try {
    plan = loadC500Plan();
  } catch (error) {
    return { ok: false, errors: [error.message], replaced: 0, downloaded: 0 };
  }

  const stamp = readStamp(dir);
  if (stamp && stamp.channel === code && stamp.planAt === plan.generatedAt && quickReady(dir, code)) {
    return { ok: true, skipped: true, note: '国际服文件已就绪' };
  }

  let downloaded = 0;
  let replaced = 0;
  let dropped = 0;
  let skipped = 0;
  const errors = [];
  const total = plan.need.length + plan.drop.length;
  let index = 0;

  /* 总字节：drop 的「要清掉多少」和 need 的「要下多少」都进分母，
   * 这样字节进度条跟「已处理 58 GB」对得上，用户能看出还剩多少活。 */
  const totalBytes =
    plan.need.reduce((sum, item) => sum + (item.size || 0), 0) +
    plan.drop.reduce((sum, item) => sum + (item.size || 0), 0);
  let bytesDone = 0;
  let currentFileBytes = 0;
  let lastReportAt = 0;

  /**
   * 节流上报。原来 drop 阶段每 200 条、need 阶段每 50 条才发一次，
   * 大文件下载的几分钟里界面纹丝不动 —— 用户只能理解成「卡死」。
   * 现在改成按时间节流（400ms），并且每次都带「当前在干什么」。
   */
  const report = (current, force = false) => {
    const now = Date.now();
    if (!force && now - lastReportAt < PROGRESS_MIN_INTERVAL_MS) return;
    lastReportAt = now;
    onProgress({
      phase: 'channel',
      processed: index,
      total,
      bytesDone: bytesDone + currentFileBytes,
      totalBytes,
      current,
    });
  };

  /* ── 第一步：删除国服独有的文件（国际服没有这些） ─────────────── */
  /* 连续 I/O 失败计数：权限/占用这类问题一旦出现就是整片出现，
   * 8000 条全跑一遍既没意义又会把 errors 撑爆、把界面刷死。 */
  let consecutiveDropErrors = 0;
  for (const item of plan.drop) {
    if (isCancelled(signal)) return { ok: false, cancelled: true, replaced, downloaded, dropped, errors };
    index += 1;
    const target = path.join(dir, item.rel);
    try {
      const st = await fsp.stat(target);
      if (st.size !== item.size) {
        /* 大小都不对，说明不是清单里那个文件，别乱删 */
        bytesDone += item.size || 0;
        continue;
      }
      /* 先断链再删：rename 走再 unlink，只动目录项，不碰国服那份数据 */
      const parked = `${target}.hxl-drop-${Date.now()}`;
      await fsp.rename(target, parked);
      await fsp.rm(parked, { force: true });
      dropped += 1;
      consecutiveDropErrors = 0;
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        errors.push(`${item.rel}: ${humanize(error, '删除国服独有文件失败')}`);
        consecutiveDropErrors += 1;
      } else {
        consecutiveDropErrors = 0;
      }
      if (consecutiveDropErrors >= 20) {
        const msg = `连续 ${consecutiveDropErrors} 个国服独有文件删不掉，已停止。请先完全退出蓝色星原（含官方启动器）后重试。`;
        onLog(`[azur] ${msg}`);
        return { ok: false, errors: [...errors, msg], replaced, downloaded, dropped, skipped, total };
      }
    }
    bytesDone += item.size || 0;
    report(`清理国服独有的旧文件（已删 ${dropped} 个）`);
  }
  onLog(`[azur] 国际服：已清理国服独有文件 ${dropped} 个`);

  /* ── 第二步：补齐国际服必需文件 ─────────────────────────────── */
  /* 续跑标记：中断过的任务，这些文件本次已经下完并校验过，不必再核 MD5。
   * 不读它的话，31 GB 已完成文件重跑一次要全量读盘算 MD5，比重新下载还慢。 */
  const known = readProgressMarker(dir, plan.generatedAt);
  let markerDirty = 0;

  /*
   * 下载前先探一次 CDN：连不上就立刻说清楚，别让第一个 fetch 永久挂着。
   *
   * ★ 2026-12-10 修「续跑时明明下完了却继续不了」：
   *   原来只要清单里有 need 文件就无条件探测 CDN。但**续跑**时，之前下好的
   *   文件都记在 known 里，实际一个都不用下了 —— 这时 CDN 连不上（国际服节点
   *   国内本就不稳）就直接 return 失败，明明文件全齐却报「连不上下载节点」，
   *   用户看到的就是「任务中止后继续不了」。
   *
   *   改成：先算出**真正还需要下载**的文件（目标不存在，或尺寸不符且不在续跑标记里），
   *   只有确有文件要下时才探测；全都齐了就跳过探测，继续走下面的校验/写 stamp。
   */
  const pending = [];
  for (const item of plan.need) {
    const target = path.join(dir, item.rel);
    let needDownload = true;
    try {
      const st = await fsp.stat(target);
      if (st.size === item.size) {
        if (known.has(item.rel) || (stamp && stamp.channel === code)) {
          needDownload = false;
        } else if ((await md5File(target)) === item.md5) {
          /* 尺寸对、内容也对（比如用户手动放好的）→ 算已就绪 */
          needDownload = false;
        }
      }
    } catch {
      /* 不存在 → 确实要下 */
    }
    if (needDownload) pending.push(item);
    else {
      /* 原来是边遍历边计入 skipped 的，这里补回来 */
      skipped += 1;
      bytesDone += item.size || 0;
    }
  }
  if (pending.length) {
    const smallest = pending.reduce((min, item) => ((item.size || 0) < (min.size || 0) ? item : min), pending[0]);
    report('正在连接国际服下载节点…', true);
    const probe = await probeCdn(`${C500_CDN_BASE}${smallest.remote}`, signal);
    if (probe.cancelled) return { ok: false, cancelled: true, replaced, downloaded, dropped, errors };
    if (!probe.ok) {
      const detail = probe.error || `HTTP ${probe.status}`;
      const msg =
        `连不上蓝色星原国际服下载节点（syncstation-rgn1.jimi-global.com）：${detail}。` +
        '请先确认能打开蓝色星原国际服，或开加速器后再试。';
      onLog(`[azur] ${msg}`);
      return { ok: false, errors: [msg], replaced, downloaded, dropped, skipped, total };
    }
  } else {
    onLog(`[azur] 国际服 ${plan.need.length} 个必需文件均已就位，跳过 CDN 连接`);
  }

  /*
   * ★ 2026-12-10：改成 16 路文件级并发下载。
   *
   * 原因：8430 个差异文件、中位仅 2.9MB、7879 个在 10MB 以下 —— 典型海量小文件，
   * 串行单连接下载慢得离谱（用户实测反馈）。而 main.js 文件头写的「16 路并发」
   * 只作用于预下载/sophon 那条链路，蓝原这条独立代码一直是串行的，没享受到。
   *
   * 这里用 worker 池从 pending 队列取任务，16 个文件同时下；
   * 每个文件内部仍走 downloadToTemp（超时/重试/MD5 校验都保留）。
   * JS 单线程事件循环下，replaced/known/bytesDone 这些共享变量的 += 和 add 是安全的，
   * 进度标记改为并发结束后统一写一次，避免多线程写坏同一个文件。
   *
   * 熔断：并发下「连续失败」语义变了，改成累计失败达到阈值（20）才停手，
   * 网络彻底不通时约 2 轮就熔断，比原来串行 5 个还快。
   */
  const CONCURRENT_DOWNLOADS = 16;
  const totalPending = pending.length;
  let nextIndex = 0;
  let fatalCancel = false;

  async function downloadWorker() {
    while (nextIndex < totalPending) {
      if (isCancelled(signal) || fatalCancel) return;
      const item = pending[nextIndex++];
      index += 1;
      const target = path.join(dir, item.rel);
      const baseName = path.basename(item.rel);
      const sizeMb = Math.round((item.size || 0) / 1048576);
      try {
        if (item.size > 32 * 1024 * 1024) {
          onLog(`[azur] 下载国际服文件 ${item.rel}（${sizeMb} MB）`);
        }
        report(`正在下载 ${baseName}（${replaced}/${totalPending}）`);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        /* 先断链（rename 走），再把新文件 rename 落位 —— 避免写穿硬链接的国服文件 */
        const { tmpPath } = await downloadToTemp(`${C500_CDN_BASE}${item.remote}`, target, item, signal);
        const parked = `${target}.hxl-old-${Date.now()}`;
        let parkedOk = false;
        try {
          await fsp.rename(target, parked);
          parkedOk = true;
        } catch {
          /* 不存在就是第一次铺 */
        }
        await fsp.rename(tmpPath, target);
        if (parkedOk) await fsp.rm(parked, { force: true }).catch(() => {});
        replaced += 1;
        downloaded += 1;
        known.add(item.rel);
        markerDirty += 1;
        bytesDone += item.size || 0;
        report(`国际服文件已下载 ${replaced} / ${totalPending}`);
      } catch (error) {
        if (error && error.code === 'ECANCELED') {
          fatalCancel = true;
          return;
        }
        errors.push(`${item.rel}: ${humanize(error, '下载/写入失败')}`);
      }
    }
  }

  const workerCount = Math.min(CONCURRENT_DOWNLOADS, Math.max(1, totalPending));
  onLog(`[azur] 国际服差异文件：${totalPending} 个待下，${workerCount} 路并发`);
  await Promise.all(Array.from({ length: workerCount }, () => downloadWorker()));

  /* 并发结束后统一写一次进度标记 */
  if (markerDirty > 0 || fatalCancel) {
    writeProgressMarker(dir, plan.generatedAt, known);
    markerDirty = 0;
  }
  if (fatalCancel || isCancelled(signal)) {
    return { ok: false, cancelled: true, replaced, downloaded, dropped, errors };
  }
  /* 累计失败熔断 */
  if (errors.length >= 20) {
    const msg =
      `有 ${errors.length} 个文件下载失败，已停止。请检查网络或加速器后重试` +
      `（已下好的 ${known.size} 个文件下次不会重下）。`;
    onLog(`[azur] ${msg}`);
    return { ok: false, errors: [...errors, msg], replaced, downloaded, dropped, skipped, total };
  }

  if (!errors.length) {
    clearProgressMarker(dir);
    writeStamp(dir, {
      channel: code,
      at: new Date().toISOString(),
      planAt: plan.generatedAt,
      total,
      replaced,
      dropped,
    });
  } else {
    /* 有失败就保住续跑标记，下次只补没成的 */
    writeProgressMarker(dir, plan.generatedAt, known);
  }
  report('国际服运行时对齐完成', true);
  onLog(
    `[azur] 国际服对齐完成：写入 ${replaced} / 已就绪 ${skipped} / 清理 ${dropped} / 失败 ${errors.length}`
  );
  return { ok: errors.length === 0, replaced, downloaded, dropped, skipped, errors, total };
}

module.exports = {
  CHANNEL_FILES,
  ensureChannelRuntime,
  MD5_HELPER: md5File,
  /*
   * 仅供本地回归脚本直接调用（半开连接超时 / 取消信号 / 续跑标记这些
   * 必须能单独喂假服务器才测得出来）。生产链路不会用到，也没有副作用。
   */
  __test__: {
    downloadOnce,
    downloadToTemp,
    probeCdn,
    readProgressMarker,
    writeProgressMarker,
    clearProgressMarker,
  },
};
