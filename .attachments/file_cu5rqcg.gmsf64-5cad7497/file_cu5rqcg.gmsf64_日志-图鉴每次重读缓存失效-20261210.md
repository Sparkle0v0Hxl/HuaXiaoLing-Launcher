# 图鉴每次进都重新读取 / 缓存没用上 —— 排查与修复（2026-12-10）

## 一、现象（用户原话）

> "图鉴每次进都重新读取，300M 缓存没用上"

指图鉴面每次切进去都要重新拉索引（角色列表），盘上已有的缓存不生效。
userData 里 `Cache/` 正好 335MB（Chromium HTTP 缓存），索引每次重拉会连带图片重新请求，
所以用户感知为"缓存白下了"。

## 二、排查过程

1. **先排除索引缓存文件缺失**：`H:\花筱灵启动器\data\codex\` 下有
   `genshin.json`(42KB) / `starrail.json`(38KB) / `zzz.json`(20KB) + detail/ + player-*.json，
   共 0.8MB。文件在、chars 有内容（原神 126 / 星铁 89 / 绝区零 65）。**不是没落盘**。
2. **查新鲜度判断** `codex-ipc.js:117 isIndexFresh()`：
   ```js
   function isIndexFresh(cached, gameVersion) {
     if (!cached || !Array.isArray(cached.chars) || !cached.chars.length) return false;
     if (!cached.gameVersion) return false;   // ← 关键
     if (!gameVersion) return true;
     return String(cached.gameVersion) === String(gameVersion);
   }
   ```
   第一条就是 `if (!cached.gameVersion) return false` —— **缓存版本号为空时永久判过期**。
3. **读盘上缓存的 gameVersion**（用 Node 读，PowerShell ConvertFrom-Json 因 GBK 乱码失败）：
   三份缓存的 `gameVersion` **全是空串 `""`**。→ 每次都走"过期 → 重拉"分支。
4. **追 gameVersion 来源**：
   - `codex-sources.js:1726 codexIndex()` 返回的对象**没有 gameVersion 字段**
     （grep 整个文件只有这一处函数定义，无该字段）。
   - `codex-ipc.js:182 resolveGameVersion()` 从 `<game>/config.ini` 读 `game_version=`；
     读不到返回 `''`。本机 / 多数游戏这个字段要么没有、要么路径对不上 → 空串。
   - 写入时 `gameVersion: String((result && result.gameVersion) || gameVersion || '')`
     → result 没有该字段、gameVersion 又是空 → 落盘空串。
5. **另一个漏点**：`codex:update`（用户点"更新"）的 payload（line 601-608）也**没写 gameVersion**，
   手动更新一次同样把缓存写成无版本 → 下次依然判过期。

## 三、根因

版本号链路三处断裂，导致 `cached.gameVersion` 恒为空，`isIndexFresh` 第一条永远 return false：

| 环节 | 问题 |
|---|---|
| `codexIndex()` 返回 | 无 gameVersion 字段 |
| `resolveGameVersion()` | 读 config.ini 常失败 → 空串 |
| `isIndexFresh()` | `if(!cached.gameVersion) return false` —— 空版本缓存永久过期 |
| `codex:update` 写盘 | payload 漏 gameVersion |

## 四、修法

### 修法 1：`isIndexFresh` 用时间 TTL 兜底（核心）

读不到游戏版本是常态（不是错误），不能因此每次重拉。改为分三种情况：

```js
function isIndexFresh(cached, gameVersion) {
  if (!cached || !Array.isArray(cached.chars) || !cached.chars.length) return false;
  const cachedVer = String(cached.gameVersion || '');
  const nowVer = String(gameVersion || '');
  // 两边都读得到版本：版本不同才重拉
  if (cachedVer && nowVer) return cachedVer === nowVer;
  // 至少一边读不到版本：退化成时间 TTL（7 天），不再因空版本每次重拉
  const age = Date.now() - (Number(cached.updatedAt) || 0);
  return age >= 0 && age < INDEX_TTL;
}
```

`INDEX_TTL = 7 * 24 * 60 * 60 * 1000`（7 天）。理由：静态资料（角色表 / 技能 / 命座）
半个月都不会变；真有新角色，用户手点"更新"即可。7 天平衡"不浪费流量"与"数据别太旧"。

### 修法 2：`codex:update` 写盘补 gameVersion

payload 增加 `gameVersion`，值用本次 `resolveGameVersion(game)` 的结果，
与 `codex:index` 的写入口径一致（都可能是空串，但配合修法 1 的空串走 TTL，不再误判过期）。

## 五、验证（2026-12-10T03:42Z）

`node --check electron/codex-ipc.js` 通过；
独立脚本 `.tmp/verify-codex-fresh.js` 内联新版 isIndexFresh 逻辑，**8/8 全过**：

```
PASS  两边同版本 → 新鲜
PASS  两边不同版本 → 过期(游戏更新)
PASS  缓存空版本+刚更新 → 新鲜(本次核心修复)
PASS  缓存空版本+有当前版本 → 走TTL新鲜(本次修复)
PASS  缓存有版本+当前空 → 走TTL新鲜(本次修复)
PASS  缓存空版本+超7天 → 过期
PASS  无chars → 过期
PASS  null缓存 → 过期
```

盘上现有三份缓存（gameVersion 空、updatedAt 在 7 天内）现在会被判为新鲜 →
下次进图鉴直接读盘，不再重拉。用户点"更新"仍可强制刷新（走 codex:update，force 分支）。

## 六、踩坑

- **PowerShell `ConvertFrom-Json` 读这些缓存会因 GBK 中文乱码失败**（报"应为 : 或 }"）——
  文件本身是合法 UTF-8 JSON，只是中文值名在 PS 默认编码下解坏了。用 Node `JSON.parse` 读即可。
- **"版本号为空"不等于"缓存过期"**：设计初衷是"版本变了就重拉"，但把"读不到版本"
  也当成"版本对不上"，是这次的错。无版本信息时应该退化为时间维度判断。
- **不要让 `codexIndex()` 自己去读版本号** —— 它属于 sources 层（只管拉数据），
  版本号是 ipc 层从本地 config.ini 读的，分层要保持。修法只动 ipc 层。
