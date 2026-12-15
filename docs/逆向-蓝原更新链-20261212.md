# 蓝色星原（AzurPromilia）更新链逆向报告

时间：2026-12-12　目标：搞清「官方启动器怎么知道要更新、从哪下」，评估能不能自建预下载与更新。

---

## 0. 结论速览

| 环节 | 能不能自己做 | 依据 |
|---|---|---|
| 下载文件（79 GiB/4 万个） | ✅ 能，完全免签 | `syncstation.manjuu.com` 直连 200 |
| 解析清单（谁需要更新） | ✅ 能，密钥就在启动器里 | AES-192-CBC，key/iv 见 §3 |
| 判断「最新版本是哪个」 | ⚠️ 只能间接拿 | 接口要签名；但官方启动器的响应缓存里有一份 |
| 触发更新 / 预下载 | ✅ 能（我们自己下） | 清单里有全部 CDN 路径 |

一句话：**除了「最新版本号」还得借官方启动器一次，其余全链路可自建。**

---

## 1. 官方启动器的三段链路

`launcher.exe` 是 Electron 应用（`resources/app.asar`，2026-11-24 构建，v1.0.1.1）。

```
① GET /pc-launcher/client/gameversion/config?launcherId=<id>
     → { code:0, data:{ downloadMode, released:{ versionCode, versionName,
                                                  packageSize, gamePackageList[], domainList[] },
                         preload:{...} } }
② gamePackageList[i].downloadUrl → https://syncstation.manjuu.com/<相对路径>  (.txt，加密清单)
③ 清单里每行给出 CDN 相对路径 → 直接下载原始文件
```

`gamePackageList` 只有两项：

| packageType | 含义 | 本次实测 |
|---|---|---|
| 1 | chunk（大文件 100MB 分块） | `pg_chunk/.../ck-593fa2dd-....txt`，148,184 B |
| 2 | item（逐文件清单） | `pg_item_v2/.../mf-89eafc71-....txt`，15,024,044 B |

两者都带 `fileMd5` / `fileSize`，下载后可自校验。

---

## 2. 签名：算法是裸 MD5，但缺一段口令

```js
sign(e, t) { return cutils.extApi3(String(e) + t + Vf.user.utoken) }   // e=时间戳, t=查询串
mkGetSign(data) { const ts = Date.now(); return { timestamp: ts, sign: sign(ts, querystr(data)) } }
```

`extApi3` 实测：

```
extApi3("abc")   = 900150983cd24fb0d6963f7d28e17f72 = md5("abc")
extApi3(200 字符) = 887f30b43b2867f4a9accceee7d16e6c = md5(同名串)
```

→ **就是标准 md5，没有加盐、没有私有混淆。** 原生模块 `napi-cutils` 6.9 MB，
`CUtils` 上还有 `extApi1`（解密 app_config）/`extApi2`/`extApi4`。

而 `utoken` 在未登录时是空串，但我按空串算 `md5(ts + "launcherId=..." + "")` 打接口，
服务端一律回 `{"code":2,"msg":"MD5校验错误"}`；零参数接口 `md5(ts)` 也一样。
另外试过 64 种顺序排列、`secretKey`/`launcherId`/`appId`/`gameId` 当 token、
大小写、带路径、带问号等，全部失败。

**结论：服务端签的串里还有一段我们没拿到的值（大概率是启动器内部维护的会话 token）。**
这不是「再猜几次」能解决的，所以本方案不依赖它。

> 对照：官网下载接口 `/activity/web/download/info` 用的是**同一套 md5 规则**
> （`md5(ts + 参数串)`），实测 `code:0` 成功——说明 md5 本身没错，缺的就是那一段口令。

---

## 3. 清单加密：AES-192-CBC，密钥在 main.js 里

启动器解密清单的代码（minified 名 `parseInstallIndex`）：

```js
const r = Buffer.from(t, 'base64');
const n = b.aesDecrypt(r, Buffer.from(c.HM, 'utf-8'), Buffer.from(c.rs, 'utf-8'));
n.split(/\r?\n/)
```

常量就在 main.js 的配置对象里：

```json
{ "uz":1, "$j":false, "e7":"web", "b8":"AzurPromilia", "JB":"蓝色星原：旅谣",
  "HM":"mJ9dH2bR7fT1zW4eQ6cY8a==", "rs":"aP3sD8fG0hJ6kL9z", ... }
```

- key = `mJ9dH2bR7fT1zW4eQ6cY8a==` 的 **ASCII 24 字节** → `aes-192-cbc`
- iv  = `aP3sD8fG0hJ6kL9z` 的 **ASCII 16 字节**

实测两份清单都能完整解开：chunk 111,125 字符 / item 11,268,025 字符。

### 清单格式

**item（逐文件）**：

```
id,size,md5,相对路径,CDN相对路径
40485,1470368,a48240fd22156f5700f161a4ce5eed1f,AzurPromilia_Data\StreamingAssets\.res\raw_streaming_package\nyusqjxeu9gevmslyj3aa.r,azurpromilia/pg_item_v2/target/c000_20261106144507_b3AtMTExMDQ4/AzurPromilia_Data/StreamingAssets/.res/raw_streaming_package/nyusqjxeu9gevmslyj3aa.r
```

目录行：`size=0`、md5 全 0、CDN 路径为空。

**chunk（分块）**：

```
752,75145275761,4f7bcd95fbe655e1fe6d8381bd75783f          ← 汇总：条目数,总字节,整表 md5
0,0,100000000,cffba1cf341d24592b57418701099747,azurpromilia/pg_chunk/.../3c349d79-....
```

---

## 4. 本地版本从哪读（不用问启动器）

```
HKCU\SOFTWARE\AzurPromilia\<gameId>_<channelCode>
  Path = G:\AzurPromilia_Game
  Version = 1.0.0.30
  VersionName = 1.0.0
  preDownloadVersion = (预下载完成版本)
```

`gameId`：C000/C001 → 35，C500 → 43。
另有 `<安装目录>/_index/version` = `{"version":"1.0.0.30","versionName":"1.0.0"}`，启动器安装完会写。

---

## 5. 「最新版本」从哪读（缓存法）

官方启动器每次启动都会请求一次 `/gameversion/config`，Chromium 把响应体落在：

```
<启动器目录>\AppData\Cache\Cache_Data\data_0 … data_3
```

条目里能同时看到请求 URL 和响应体：

```
… /pc-launcher/client/launcher/versionconfig?launcherId=93cdd43e096046138053253dc56d3562
… {"code":0,"msg":"success","data":{"downloadMode":2,"released":{"versionCode":"1.0.0.30",…
```

所以只要官方启动器跑过一次，我们就能**只读缓存**拿到最新版本号 + 两份清单的 URL，
不碰它的账号、不改它的任何状态。缓存条目的 mtime 就是这次检查的时间。

代价：缓存过期（启动器很久没开）时会读到旧值，需要用 mtime 提示「上次检查于 …」。

---

## 6. 原型实现：`electron/azur-packages.js`

| 导出 | 作用 |
|---|---|
| `decryptManifest(buf)` | base64 → AES-192-CBC → 明文 |
| `parseItemManifest(text)` | → `{ entries:[{id,size,md5,rel,remote}], dirs, bytes }` |
| `parseChunkManifest(text)` | → `{ chunks:[{id,start,size,md5,remote}] }` |
| `readLocalVersion(channelCode)` | 读注册表 Path/Version/VersionName |
| `readCachedVersionConfig(launcherDir)` | 扫缓存拿版本配置（带 mtime） |
| `summarizeConfig(config)` | 抽出 versionCode / 清单引用 / 域名 / 预下载槽 |
| `fetchManifest(pkg)` | 从 CDN 拉清单、校验 fileMd5、解密 |
| `diffByStat(root, entries)` | 缺失/大小不符统计（只 stat，秒级） |
| `verifyFiles(root, entries, {limit})` | 逐文件 md5 校验（慢，用于抽查/修复） |

### 实测（`.tmp/verify-azur-packages.js`）

```
① 缓存版本配置：OK  2026/12/12 17:35:47
   最新版本 1.0.0.30（1.0.0），整包 79.01 GiB
   清单：item=15024044B  chunk=148184B
   域名列表 2 条   预下载槽 无
② 本地注册表：OK   Path=G:\AzurPromilia_Game  Version=1.0.0.30
③ 清单拉取：15024044B  md5=3a424275bd3b15a259689b0fb3d08e8d  解密后 11268025 字符
   条目 40457 个文件 / 29 个目录，合计 79.01 GiB
④ 差异（size/存在性）：缺失 0，大小不符 0
⑤ 抽样 md5：校验 60，一致 60，异常 0
结论：本地与线上一致（1.0.0.30），无更新
```

另外单独做过一次 120 文件抽样 md5 全量核对：`一致 120 / 不一致 0`，说明清单里的
md5 与真实文件逐字节对得上（清单可信）。

---

## 7. 还没做 / 待验证

1. **签名没破**：`/gameversion/*` 的 sign 串里缺一段口令（不是登录 token，本机没有登录过）。
   所以「最新版本号」只能走缓存法。
2. **下载器没写**：清单能拉、差异能算，但「按清单下 4 万个文件 + 断点续传 + 并发限流」
   还没实现（约等于 predownload-kuro 那套工程量）。
3. **预下载应用没写**：官方 `preload` 字段出现时才能预下载；要把文件落到暂存目录，
   等版本切换时替换，并写注册表 `preDownloadVersion`。
4. **缓存读取的健壮性**：Chromium 缓存可能被清、可能一轮里被覆盖；需要在 UI 上标明
   「版本信息来自官方启动器 <时间> 的检查」，并在必要时提示先打开官方启动器。

## 8. 风险与注意

- 常量 `HM/rs` 一旦被官方换掉，解密会直接抛错（会明确报「清单解密失败」，不会静默出错）。
- 清单文件 15 MB，全量 stat 4 万文件约几秒；全量 md5 要几分钟，不能放在界面同步路径里。
- 本次所有探测都是**只读**：没有改官方启动器任何文件、没有登录、没有上传任何东西。

---

## 9. 落地实现（2026-12-12 同日完成）

### 9.1 新增文件

| 文件 | 职责 |
|---|---|
| `electron/azur-packages.js` | 清单解密 / 解析、注册表读版本、读官方启动器缓存、清单下载与差异统计 |
| `electron/azur-predownload.js` | 三阶段：`checkUpstream` / `downloadUpstream` / `applyUpstream`，外加 `hasCache` / `clearUpstream` |

### 9.2 接入点

- `electron/predownload.js`：`SUPPORT.azurpromilia = { supported: true, kind: 'azur' }`，
  并在 `check` / `start` / `apply` / `hasCache` / `clear` 五处分发到 azur 分支。
- `electron/game-channels.js`：`update` / `predownload` 对 `official` / `bilibili` / `global`
  三个渠道全部放行（`download` 全新安装、`repair` 全量校验仍不放）。
- `src/views/servers.js`：蓝原服务器行加一个和米哈游同款的「检查更新」按钮
  （`data-action="azur-check"`，刷新图标，位置与其它游戏一致）；预下载入口由
  `cardPredownloadEntry` / `startDockPredownload` 按 `caps.predownload` 自动出现，
  与其它游戏完全同一套面板。
- `src/views/actions.js`：`azur-check` → `predownload.check`，有更新就打开预下载面板，
  没有就 toast「已经是最新版本 x」。

### 9.3 自实现的取舍

- 版本配置**只读官方启动器的 Chromium 缓存**，不登录、不改它的文件；
  读到后顺手在 `<游戏目录>\_hxl_cache\version-config.json` 存一份副本，
  官方启动器被卸载/改目录时还能继续用。
- 清单明文缓存到 `<游戏目录>\_hxl_cache\manifests\<md5(url)>.txt`，避免每次检查都拉 15 MB。
- 下载落 `<游戏目录>\_hxl_predownload\<目标版本>\`，先写 `.part`、md5 通过才改名；
  并发 4，取消走 AbortSignal。
- 应用（`apply`）只替换 size 不一致的文件，然后写注册表 `Version`/`VersionName`
  （预下载模式额外写 `preDownloadVersion`）与 `<root>\_index\version`，最后删暂存。

### 9.4 验证结果

```
PASS  describe(official/bilibili/global) 支持预下载     3/3
PASS  game-channels 放行三渠道                         3/3
PASS  compareVersion 数值比较（1.0.0.30 > 1.0.0.4）
PASS  check 带本地 1.0.0.30 / 线上 1.0.0.30 与检查时间
PASS  本地已是最新时 state=none 且文案「已经是最新版本 1.0.0.30」
PASS  hasCache 初始 false
PASS  已是最新时 start 下载 0 个文件（不会误下）
12/12 passed
```

下载器单文件实测（清单里最小的三个文件）：

```
PASS  ...\5nadvmokhpvczfpr531tvg.r   0B    127ms
PASS  ...\ghndy5xhb8itmyt206dcla.r   4B     38ms
PASS  ...\qhvhjnmny5ugffba4jrcg.r    4B     32ms
3/3 个文件下载并校验通过
```

`node --check` 全过；asar 同步后逐字节比对：`SAME=6 DIFF=0`
（azur-packages / azur-predownload / predownload / game-channels / servers.js / actions.js）。

### 9.5 还没验证到 / 风险

1. **没有真实走完一次大版本更新**：本机 1.0.0.30 已是最新，差异为 0，
   所以「下几个 G / 应用 4 万个文件」这段只跑了单文件下载验证，没有整包实跑。
   下一次官方发版时第一次跑，建议先备份 `_index\version` 与注册表两项。
2. ~~清列表（`clearList`）没实现~~ → **已补**（2026-12-12 同日）：
   apply 会读 `<root>\_hxl_cache\applied-manifest.json`（上一版应用过的清单台账），
   把「上一版有、这一版没有」的条目删掉，并把因此变空的目录逐级收掉；
   同时兼容 `released.clearList`（当前恒为空，官方 main.js 里也没读它）。
   安全边界：路径解析后必须仍在游戏目录内（`..` 一律拒绝），并跳过 `_index` /
   `_hxl_cache` / `_hxl_predownload` 三处账本。沙盒测试 8/8 通过（含越界拦截）。
3. **缓存过期**：版本配置来自官方启动器上次检查（界面会带 `checkedAt`）。
   官方启动器很久没开时会提示「先打开一次官方启动器」。
4. **常量可能变**：官方换掉 `HM/rs` 会让清单解密抛错，报错是明确的
   「读官方清单失败：…」，不会静默当成最新。

### 9.6 升级前备份 + 清单级修复（同日第二轮）

**① 升级前备份版本标记**（用户要求）

apply 动手之前先落一份 `<_root>\_hxl_cache\version-backup-<yyyymmddHHMMSS>.json`，内容是：

```json
{ "at": 时间戳, "code": "C000", "root": "G:\AzurPromilia_Game",
  "registry": { "ok":true, "root":"…", "version":"1.0.0.30", "versionName":"1.0.0", "preDownloadVersion":"" },
  "indexVersion": "<_index\version 原文>" }
```

只保留最近 3 份（与 asar 备份策略一致）。回滚时照这三样写回去即可。

**② 修复（repair）** —— 与其它游戏对齐，服务器卡片上的扳手图标现在对蓝原也出现。

| 环节 | 做法 |
|---|---|
| 校验 | 读线上清单，逐文件：缺失/大小不符直接判坏；大小相同再算 md5（流式，4 并发） |
| 修补 | 坏文件从 CDN 直接重下到原位（`.part` → md5 通过 → 改名） |
| 进度 | `phase=verify` 报 `verifiedBytes`，`phase=download` 报 `bytesDone`，用的是界面原有的三行进度条 |
| 兜底 | 拿不到版本配置时退回旧实现 `repairAzurGame`（同机跨渠道补文件） |
| 运行时 | 有文件被重写时 `invalidateRuntimesAfterUpdate(game)`，硬链接镜像失效重建 |

能力表：`game-channels.js` 的 `repair` 对 `official / bilibili / global` 全部放行。

**验证（沙盒，不碰真游戏目录）**

```
PASS  真目录抽查 40 个文件，坏 0 个        checked=40 broken=0
PASS  沙盒：识别出 2 个坏文件             broken=2
PASS  沙盒：重下 2 个                      {"repaired":2,"bytes":4}
PASS  沙盒：修完全部校验通过             broken=0
PASS  备份文件包含注册表版本            version=1.0.0.30
PASS  备份文件包含 Path                  G:\AzurPromilia_Game
6/6 passed
```

同步：旧包备份 `app.asar.bak-20261212175716`，逐字节 `SAME=5 DIFF=0`
（azur-packages / azur-predownload / predownload / game-channels / games-ipc）。

**仍未验证**：整包大版本更新 + 全量修复（79 GiB / 4 万文件）没有实跑过——本机已是最新，
40 个文件的抽查只证明了校验逻辑与下载落盘正确。第一次真跑建议先看一眼 `_hxl_cache` 里的备份。
### 9.7 踩坑：改渲染层必须改 `src-esm/`

**现象**：后端改完、asar 也同步了，用户重启后「修复」按钮出现，但「检查更新」始终不出现。

**根因**：主窗口的入口不是 `src/index.html`。

```js
// electron/main.js:9888
if (process.env.HXL_LEGACY_SCRIPTS === '1') {
  win.loadFile(path.join(ROOT, 'src', 'index.html'));      // 经典版（回退用）
} else {
  win.loadURL('hxl-app://app/index.html');                  // ← 默认走这里，映射到 src-esm/
}
```

`installAppProtocol()` 把 `hxl-app://` 映射到 `src-esm/`，所以**默认真实加载的是 `src-esm/`**；
`src/` 只有设了 `HXL_LEGACY_SCRIPTS=1` 才生效。我之前只改了 `src/views/servers.js`、
`src/views/actions.js`，等于改了一份没人加载的副本。

**为什么「修复」能出现**：`canRepairGame` 在 esm 版里本来就存在，缺的只是
`electron/game-registry.js` 的 `CAPS.repair` 名单 —— 那份是主进程，改了立刻生效。

**修法**：把同样的按钮与 `__act_azur_check` 动作补进 `src-esm/views/servers.js`、
`src-esm/views/actions.js`，再把 esm 两份文件也补进 `MARKS`，重新同步 asar。

**今后约定**：渲染层改动默认两份都改（`src/` + `src-esm/`），或者改完 `src/` 后跑
`_tools/build-esm.js` 重新生成；只改一份必然「改了没反应」。