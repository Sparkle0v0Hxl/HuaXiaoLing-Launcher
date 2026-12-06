# 原神硬链接到 B 服后缺独立目录 · 2026-12-05

> 用户 2026-12-05 05:05：「还有个事，晚点你弄好了蓝原再干，就是原神硬链接完B服会缺失独立目录，别的用户也这样」
> 关键词：**别的用户也这样** —— 不是本机个例，是通用缺陷。

## 一、现场对比（本机）

官服源：`G:\米哈游\GenshinImpact Game`
B服目标：`G:\VelaRuntimes\genshin\bilibili`

### 根目录对比（含隐藏文件）
- 官服 11 项 / B服 12 项
- 只在 B服有：`sdk_pkg_version`（正常，渠道标记）
- 只在官服有：**无**

### config.ini 对比（正常，渠道差异已写对）
```
官服: sub_channel=1  sdk_version=       cps=hyp_mihoyo  channel=1
B服 : sub_channel=0  sdk_version=5.0.4   cps=bilibili    channel=14
```

### YuanShen_Data 顶层对比
官服 29 项 / B服 29 项，子目录都是 8 个（Managed / Native / Persistent / Plugins / Resources / SDKCaches / StreamingAssets / webCaches）——**表面看完全一致**。

### Plugins 对比
官服 51 / B服 53 —— B服 多 `BLPlatform64`（目录）、`PCGameSDK.dll`，这两个是 B 服渠道 SDK，**正常**。

### ★ Persistent 对比 —— 问题在这里
官服 23 项 / B服 21 项，**B服 缺两个目录**：

| 目录 | 官服 | B服 |
|---|---|---|
| `Persistent\AudioAssets` | 存在（**0 文件 / 0 MB**，空壳目录） | **不存在** |
| `Persistent\VideoAssets` | 存在（**0 文件 / 0 MB**，空壳目录） | **不存在** |

对照：真正的资源在 `StreamingAssets` 下，那里官服有：
- `StreamingAssets\AudioAssets`：315 文件 / 39,912.34 MB
- `StreamingAssets\VideoAssets`：283 文件 / 43,998.91 MB

也就是说 `Persistent\AudioAssets` / `VideoAssets` 是**游戏首次运行时自己会建的空目录**，用来放后续增量下载的语音/视频。

## 二、根因（已定位到代码）

`H:\花筱灵启动器-源码\electron\runtime.js` 的 `walkFiles(root, signal, onProgress)`（第 35 行起）：

```js
async function walkFiles(root, signal, onProgress) {
  const files = [];
  async function walk(dir, relative) {
    entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relative ? path.join(relative, entry.name) : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (shouldSkipDir(entry.name)) continue;
        await walk(full, rel);          // ← 只是递归进去
      } else if (entry.isFile()) {
        files.push({ rel, full, size: stat.size });   // ← 只有文件进结果
      }
    }
  }
  await walk(root, '');
  return files;
}
```

**只收集文件，空目录直接丢掉**（递归进去发现没文件，什么都不产生）。
`hardlinkTree` 按这份清单逐个 place，自然不会在目标端创建这些空目录。

## 三、影响

- 官服源里 `Persistent\AudioAssets` / `VideoAssets` 是空壳，硬链接后 B服 没有这两个目录。
- 游戏首次运行会自己建（所以有些用户感觉不到），但**如果游戏在建成之前就去读这两个路径，会报错或触发重新下载**。
- 用户明确说「别的用户也这样」—— 这是通用缺陷，不是本机偶发。

## 四、修复方案（待实施）

在 `walkFiles` 里额外收集空目录，或者在 `hardlinkTree` 里补一轮 mkdir：

**方案 A（推荐）**：`walkFiles` 返回 `{ files, emptyDirs }`，`hardlinkTree` 在放置文件后按 `emptyDirs` 逐个 `mkdir -p`。
   - 优点：一次遍历同时拿到文件和空目录，不额外 IO。
   - 注意：`walkFiles` 在 `runtime.js` 里被多处调用（第 753、1105 行等），改返回结构要同步改所有调用点。

**方案 B**：新增独立函数 `ensureEmptyDirs(sourceRoot, targetRoot, signal)`，在 `hardlinkTree` 结束后单独跑一遍。
   - 优点：不动现有 `walkFiles` 签名，风险低。
   - 缺点：多一次目录遍历（但只是 readdir，很轻）。

倾向 **方案 B**（改动面小，不影响已稳定的文件放置逻辑），但要把「哪些目录算空目录」判准：
- 只补「源端存在、目标端不存在、且递归下去一个文件都没有」的目录。
- 跳过 `shouldSkipDir` 排除的目录名。

## 五、待验证

- 修复后重跑硬链接，确认 B服 `Persistent` 下出现 `AudioAssets` / `VideoAssets` 两个空目录。
- 确认官服源没有被写入（只读边界）。
- 确认其它渠道（国际服）同样补上。

## 六、相关日志

- `H:\花筱灵启动器-源码\docs\日志-蓝原跨机器兼容审查.md`（蓝原那摊，先做完的）
- `H:\花筱灵启动器-源码\docs\日志-蓝原托管卡住修复.md`

## 七、修复实现（2026-12-05，方案 B 落实）

### 7.1 新增 `ensureEmptyDirs(sourceRoot, targetRoot, signal)`

位置：`H:\花筱灵启动器-源码\electron\runtime.js`（`shouldSkipLink` 之后，约第 742 行）。

逻辑：递归遍历源端，返回「整棵子树一个文件都没有」的判断；
对每一条纯空目录链，在目标端按相对路径 `mkdir -p`（先 stat 判存在，避免重复 IO）。

判准从严（防误建）：
- 只补递归下去一个文件都没有的目录 —— 有文件的目录本来就会被文件放置带出来；
- 跳过 `shouldSkipDir` 排除的目录名（`.git` / `node_modules` / `.vela-linked-runtime` / `crashsightlog` / `sdklogs`），与 `walkFiles` 口径一致；
- 跳过符号链接；
- 目标端已存在的目录不重复建。

### 7.2 接入两处

1. **`hardlinkTree`**（约第 1060 行，文件全部放完之后）：
```js
let createdEmptyDirs = [];
try {
  createdEmptyDirs = await ensureEmptyDirs(sourceRoot, targetRoot, signal);
} catch { createdEmptyDirs = []; }
const out = { total, processed, linked, copied, linkFailed, reused, reusedBytes, totalBytes, skipped, skippedBytes };
if (createdEmptyDirs.length) out.createdEmptyDirs = createdEmptyDirs;
```
   - 失败不抛，不影响已放好的文件；结果里带 `createdEmptyDirs` 便于排查。
   - **原神走的是 `prepareLinkedRuntime` → `hardlinkTree`（第 1348 行），所以这条主链已覆盖。**

2. **`copyTree`**（渠道包铺运行时那条路）：
```js
try { await ensureEmptyDirs(sourceRoot, targetRoot, null); } catch { /* 不影响已复制的文件 */ }
```
   - 同一个坑（`walkFiles` 只收文件），一并修掉。

### 7.3 导出
`module.exports` 追加 `ensureEmptyDirs`（同时导出便于单测）。

## 八、测试结果

### 8.1 隔离单测（`_test_emptydirs.cjs`）

造了一棵测试树：两个纯空目录、一个纯空目录链（emptyA/emptyB）、有文件的目录（hasFile/x、hasFile/child/y）、
混合目录（mixed/f.txt + mixed/emptyLeaf）、`node_modules/junk` 应被跳过、根文件 fileAtRoot.txt。
目标端只放文件（模拟 hardlinkTree 行为）。

结果：**9 项检查全部 OK**
```
OK   YuanShen_Data\Persistent\AudioAssets        期望存在  实际存在
OK   YuanShen_Data\Persistent\VideoAssets        期望存在  实际存在
OK   YuanShen_Data\Persistent\emptyA             期望存在  实际存在
OK   YuanShen_Data\Persistent\emptyA\emptyB      期望存在  实际存在
OK   YuanShen_Data\Persistent\hasFile            期望存在  实际存在
OK   YuanShen_Data\Persistent\mixed              期望存在  实际存在
OK   YuanShen_Data\Persistent\mixed\emptyLeaf   期望存在  实际存在
OK   node_modules                                 期望不存在 实际不存在
OK   node_modules\junk                            期望不存在 实际不存在
```
幂等性：第二次调用创建 **0** 个目录 ✓

### 8.2 真实场景补齐（本机官服 → B服）

```
源:   G:\米哈游\GenshinImpact Game
目标: G:\VelaRuntimes\genshin\bilibili
耗时 213 ms
补齐了 7 个目录:
  YuanShen_Data\Persistent\AudioAssets
  YuanShen_Data\Persistent\VideoAssets\StandaloneWindows64
  YuanShen_Data\webCaches\2.49.0.0\blob_storage\f8ec9db0-...
  YuanShen_Data\webCaches\2.52.0.0\blob_storage\af9d0d0b-...
  YuanShen_Data\webCaches\2.54.0.0\blob_storage\4c7dfe1b-...
  YuanShen_Data\webCaches\2.55.0.0\blob_storage\ea14b4d3-...
  YuanShen_Data\webCaches\2.57.0.0\blob_storage\20a15182-...
```

补齐后验证：
- B服 `Persistent\AudioAssets` 已存在 ✓
- B服 `Persistent\VideoAssets` 已存在 ✓
- **Persistent 项数：官服 23 / B服 23**（修复前 B服 21）✓
- 官服源目录 `LastWriteTime` 仍是 2026-11-29 07:42:21，未被改动（只读边界守住了）

## 九、同步状态

- 源码已改：`electron/runtime.js`（新增 `ensureEmptyDirs`、接入 `hardlinkTree` 与 `copyTree`、导出）。
- 同步脚本 `.tmp/sync-runtime-asar.js` 的 MARKS 追加 2 条：`ensureEmptyDirs`、`createdEmptyDirs`。
- 运行副本已同步：`完成：运行副本已是源码当前状态，版本 v2.15.0`。
- **未打包、未发版**（用户没说发）。

## 十、下一次发版要写进更新记录的条目（草稿）

```
修复：原神切换 B 服后缺少独立资源目录。
```

（正文要点 18 字，符合「动词前缀 + ≤30 字 + 句号」规范）
