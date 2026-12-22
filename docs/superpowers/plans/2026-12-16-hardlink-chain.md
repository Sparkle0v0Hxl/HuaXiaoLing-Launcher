# 硬链接底层修复（A1）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复跨渠道硬链接底层的三个数据安全缺陷：Windows 覆盖替换失败、复用时先删后建丢文件、运行时无法重新链接漂移文件；并加入运行时 stale 状态记录，为后续「更新后自动同步」提供基础。

**Architecture:** 只改底层文件操作与运行时辅助函数。`link.js` 提供原子 `replaceWithLink` 和统一的 `skipFile` 过滤；`link-source.js` 统一用 `placeReusedFile` 做「临时链接/副本 → 旧目标改名备份 → 新文件就位 → 清理备份」；`runtime.js` 新增 `repairRuntimeLinks` 做运行时与源端同内容文件的重新链接；新增 `runtime-state.js` 记录待校验标记。所有写入先建临时文件，任何失败都还原旧目标，绝不原地覆盖。

**Tech Stack:** Node.js 26（`node:test` / `node:assert/strict`）、`fs.promises`、Windows NTFS 硬链接、CommonJS。

---

## 范围说明

本计划只覆盖交接单 **A. 硬链接与更新后自动同步** 的第一层基础：

- `electron/link.js`
- `electron/link-source.js`
- `electron/runtime.js`
- 新增 `electron/runtime-state.js`
- 新增 `scripts/dev/test-hardlink-chain.cjs`

下列内容不在本计划内，另开下一份计划：
- 更新后自动同步执行器（官方清单三分类、备份清单、续跑）
- 蓝原三渠道与白银之城逐文件判定
- `main.js` 源目录记忆/调用点接入
- 设置里的自动同步总开关

---

### Task 1: link.js 原子替换与统一过滤

**Files:**
- Modify: `H:\花筱灵启动器-源码\electron\link.js`
- Test: `H:\花筱灵启动器-源码\scripts\dev\test-hardlink-chain.cjs`

- [ ] **Step 1: 写失败测试（临时目录）**

在 `scripts/dev/test-hardlink-chain.cjs` 写入以下初始内容：

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  replaceWithLink,
  sameInode,
  skipFile,
} = require('../../electron/link');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hxl-link-test-'));
}

test('replaceWithLink replaces an existing target atomically', async () => {
  const dir = tmpDir();
  try {
    const source = path.join(dir, 'source.bin');
    const target = path.join(dir, 'target.bin');
    fs.writeFileSync(source, 'SOURCE-CONTENT');
    fs.writeFileSync(target, 'OLD-TARGET');
    await replaceWithLink(source, target);
    assert.equal(fs.readFileSync(target, 'utf8'), 'SOURCE-CONTENT');
    assert.equal(await sameInode(source, target), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skipFile filters temp/log files and accepts regular files', () => {
  assert.equal(skipFile('game.log'), true);
  assert.equal(skipFile('patch.tmp'), true);
  assert.equal(skipFile('resource.pak'), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: FAIL，`replaceWithLink`/`sameInode`/`skipFile` 未导出或旧实现无法替换已存在目标。

- [ ] **Step 3: 修改 `electron/link.js`**

3a. 把 `shouldSkipFile` 改为导出用的 `skipFile`，并跳过临时备份名：

```js
function skipFile(name) {
  const lower = String(name || '').toLowerCase();
  if (SKIP_EXT.has(path.extname(lower))) return true;
  return /\.(hxlink|hxold|hxl-new|hxl-old|hxl-reuse|hxplaced)-/i.test(lower);
}
```

`collectFiles` 中 `if (shouldSkipFile(entry.name)) continue;` 改为 `if (skipFile(entry.name)) continue;`。
删除旧 `shouldSkipFile` 定义。

3b. 替换 `replaceWithLink` 为备份交换实现：

```js
async function replaceWithLink(source, target) {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${target}.hxlink-${stamp}`;
  const backup = `${target}.hxold-${stamp}`;
  await fsp.link(source, tmp);
  let backedUp = false;
  try {
    try {
      await fsp.rename(target, backup);
      backedUp = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    try {
      await fsp.rename(tmp, target);
    } catch (error) {
      if (backedUp) {
        try {
          await fsp.rename(backup, target);
          backedUp = false;
        } catch {
          /* 还原失败时保留 backup 路径，至少数据不丢 */
        }
      }
      if (backedUp) {
        throw new Error(`无法替换目标文件，原文件已保留在 ${backup}：${error.message}`);
      }
      throw error;
    }
    if (backedUp) {
      try {
        await fsp.unlink(backup);
      } catch {
        /* 备份清理失败不影响已完成的替换 */
      }
    }
  } catch (error) {
    try {
      await fsp.unlink(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
}
```

- [ ] **Step 4: 导出新函数**

`module.exports` 增加 `replaceWithLink`、`sameInode`、`skipFile`。

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: PASS（当前 2 项）。

---

### Task 2: link-source.js 安全复用（绝不先删后建）

**Files:**
- Modify: `H:\花筱灵启动器-源码\electron\link-source.js`
- Test: `H:\花筱灵启动器-源码\scripts\dev\test-hardlink-chain.cjs`

- [ ] **Step 1: 追加失败测试**

```js
const linkSource = require('../../electron/link-source');
const { placeReusedFile } = linkSource;

test('placeReusedFile keeps existing target when source cannot be linked or copied', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'target.bin');
    fs.writeFileSync(target, 'KEEP-ME');
    await assert.rejects(() => placeReusedFile(path.join(dir, 'missing.bin'), target));
    assert.equal(fs.readFileSync(target, 'utf8'), 'KEEP-ME');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('placeReusedFile replaces existing target by backup swap', async () => {
  const dir = tmpDir();
  try {
    const source = path.join(dir, 'source.bin');
    const target = path.join(dir, 'target.bin');
    fs.writeFileSync(source, 'NEW');
    fs.writeFileSync(target, 'OLD');
    const result = await placeReusedFile(source, target);
    assert.equal(result.ok, true);
    assert.equal(result.linked, true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'NEW');
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.hxold-')).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: FAIL，`placeReusedFile` 不存在。

- [ ] **Step 3: 实现 `placeReusedFile` 并替换两处旧逻辑**

在 `electron/link-source.js` 中新增（放在 `reuseFromSources` 前）：

```js
async function placeReusedFile(source, target) {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${target}.hxplaced-${stamp}`;
  const backup = `${target}.hxold-${stamp}`;
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
  } catch {
    /* 目录建不出来让后面的写失败 */
  }
  let linked = false;
  try {
    await fs.promises.link(source, tmp);
    linked = true;
  } catch {
    try { await fs.promises.rm(tmp, { force: true }); } catch {}
    try {
      await fs.promises.copyFile(source, tmp);
      linked = false;
    } catch (error) {
      try { await fs.promises.rm(tmp, { force: true }); } catch {}
      throw error;
    }
  }
  let backedUp = false;
  try {
    try {
      await fs.promises.rename(target, backup);
      backedUp = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    try {
      await fs.promises.rename(tmp, target);
    } catch (error) {
      if (backedUp) {
        try {
          await fs.promises.rename(backup, target);
          backedUp = false;
        } catch {
          /* 保留 backup，至少不丢原文件 */
        }
      }
      throw error;
    }
    if (backedUp) {
      try { await fs.promises.rm(backup, { force: true }); } catch {}
    }
    return { ok: true, linked };
  } catch (error) {
    try { await fs.promises.rm(tmp, { force: true }); } catch {}
    throw error;
  }
}
```

`reuseFromSources` 与 `reuseNamedFile` 中的 `unlink(target) → link/copyFile` 代码块都替换为：

```js
try {
  const placed = await placeReusedFile(candidate, target);
  return { ok: true, source: candidate, linked: placed.linked };
} catch {
  /* 换下一个候选 */
}
```

- [ ] **Step 4: 导出 `placeReusedFile` 并运行测试**

`module.exports` 增加 `placeReusedFile`。

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: PASS（当前 4 项）。

---

### Task 3: runtime.js 重新链接与 runtime-state.js

**Files:**
- Modify: `H:\花筱灵启动器-源码\electron\runtime.js`
- Create: `H:\花筱灵启动器-源码\electron\runtime-state.js`
- Test: `H:\花筱灵启动器-源码\scripts\dev\test-hardlink-chain.cjs`

- [ ] **Step 1: 追加失败测试**

```js
const { repairRuntimeLinks } = require('../../electron/runtime');
const runtimeState = require('../../electron/runtime-state');

test('repairRuntimeLinks relinks identical file and skips mutable file', async () => {
  const dir = tmpDir();
  try {
    const sourceRoot = path.join(dir, 'source');
    const runtimeRoot = path.join(dir, 'runtime');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(runtimeRoot);
    fs.writeFileSync(path.join(sourceRoot, 'shared.pak'), 'SAME');
    fs.writeFileSync(path.join(runtimeRoot, 'shared.pak'), 'SAME');
    fs.writeFileSync(path.join(sourceRoot, 'config.ini'), 'x=1');
    fs.writeFileSync(path.join(runtimeRoot, 'config.ini'), 'x=1');
    const result = await repairRuntimeLinks({ runtimeRoot, sourceRoots: [sourceRoot] });
    assert.equal(result.relinked, 1);
    assert.equal(await sameInode(path.join(sourceRoot, 'shared.pak'), path.join(runtimeRoot, 'shared.pak')), true);
    assert.equal(await sameInode(path.join(sourceRoot, 'config.ini'), path.join(runtimeRoot, 'config.ini')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repairRuntimeLinks leaves different content untouched', async () => {
  const dir = tmpDir();
  try {
    const sourceRoot = path.join(dir, 'source');
    const runtimeRoot = path.join(dir, 'runtime');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(runtimeRoot);
    fs.writeFileSync(path.join(sourceRoot, 'a.pak'), 'AAA');
    fs.writeFileSync(path.join(runtimeRoot, 'a.pak'), 'BBB');
    const result = await repairRuntimeLinks({ runtimeRoot, sourceRoots: [sourceRoot] });
    assert.equal(result.relinked, 0);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'a.pak'), 'utf8'), 'BBB');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runtime-state marks, reads, and clears stale marker', async () => {
  const dir = tmpDir();
  try {
    await runtimeState.markRuntimeStale(dir, { sourceRoot: 'G:/src', channel: 'global' });
    const state = await runtimeState.readRuntimeState(dir);
    assert.equal(state.stale, true);
    assert.equal(state.channel, 'global');
    assert.equal(runtimeState.isRuntimeStale(dir), true);
    await runtimeState.clearRuntimeStale(dir);
    assert.equal(runtimeState.isRuntimeStale(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: FAIL，`repairRuntimeLinks` 未导出、`runtime-state.js` 不存在。

- [ ] **Step 3: 新建 `electron/runtime-state.js`**

```js
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const STALE_FILE = '.hxl-runtime-stale.json';

function runtimeMetaPath(runtimeRoot) {
  return path.join(String(runtimeRoot || ''), STALE_FILE);
}

async function readRuntimeState(runtimeRoot) {
  try {
    const raw = await fsp.readFile(runtimeMetaPath(runtimeRoot), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function isRuntimeStale(runtimeRoot) {
  if (!runtimeRoot) return false;
  try {
    return fs.existsSync(runtimeMetaPath(runtimeRoot));
  } catch {
    return false;
  }
}

async function markRuntimeStale(runtimeRoot, info = {}) {
  const next = {
    ...(await readRuntimeState(runtimeRoot)),
    stale: true,
    staleAt: new Date().toISOString(),
    ...info,
  };
  await fsp.mkdir(runtimeRoot, { recursive: true });
  await fsp.writeFile(runtimeMetaPath(runtimeRoot), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function clearRuntimeStale(runtimeRoot) {
  try {
    await fsp.rm(runtimeMetaPath(runtimeRoot), { force: true });
  } catch {
    /* ignore */
  }
}

module.exports = {
  STALE_FILE,
  runtimeMetaPath,
  readRuntimeState,
  isRuntimeStale,
  markRuntimeStale,
  clearRuntimeStale,
};
```

- [ ] **Step 4: 在 `electron/runtime.js` 顶部引入 link 助手并实现 `repairRuntimeLinks`**

顶部增加：

```js
const { replaceWithLink, sameInode } = require('./link');
```

在 `module.exports` 前新增：

```js
/**
 * 重新链接运行时里与源端内容完全相同、且允许共享的文件。
 * 只处理两端都存在、大小相等、MD5 相同的文件；可写/渠道态文件由 mustCopyNotLink 跳过。
 */
async function repairRuntimeLinks({
  runtimeRoot,
  sourceRoots = [],
  onProgress = () => {},
  shouldLink = null,
  signal,
} = {}) {
  const result = { checked: 0, alreadyLinked: 0, relinked: 0, skipped: 0, failed: 0, errors: [] };
  if (!runtimeRoot) return result;
  const files = await walkFiles(runtimeRoot, signal, (progress) =>
    onProgress({ phase: 'scan', processed: progress.scanned, total: 0, current: progress.current })
  );
  for (const file of files) {
    if (signal && signal.cancelled) break;
    const allowed = typeof shouldLink === 'function'
      ? Boolean(shouldLink(file.rel))
      : !mustCopyNotLink(file.rel);
    if (!allowed) {
      result.skipped += 1;
      continue;
    }
    result.checked += 1;
    let sourceHit = '';
    for (const root of sourceRoots || []) {
      if (!root) continue;
      const candidate = path.join(root, file.rel);
      try {
        const stat = await fsp.stat(candidate);
        if (!stat.isFile() || stat.size !== file.size) continue;
        if (await sameInode(candidate, file.full)) {
          result.alreadyLinked += 1;
          sourceHit = '';
          break;
        }
        const [left, right] = await Promise.all([fileMd5(candidate), fileMd5(file.full)]);
        if (left && right && left === right) {
          sourceHit = candidate;
          break;
        }
      } catch {
        /* 该源没有这个文件，换下一个源 */
      }
    }
    if (!sourceHit) continue;
    try {
      await replaceWithLink(sourceHit, file.full);
      result.relinked += 1;
    } catch (error) {
      result.failed += 1;
      result.errors.push({ file: file.rel, message: error.message });
    }
  }
  const done = { ...result, phase: 'done' };
  onProgress(done);
  return result;
}
```

`module.exports` 增加 `repairRuntimeLinks`。

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test scripts/dev/test-hardlink-chain.cjs`
Expected: PASS（全部 7 项）。

---

### Task 4: 回归与语法检查

- [ ] **Step 1: 运行全量检查**

Run:
```powershell
node --check electron/link.js
node --check electron/link-source.js
node --check electron/runtime.js
node --check electron/runtime-state.js
node --test scripts/dev/test-hardlink-chain.cjs
node scripts/dev/check-load-order.cjs
```
Expected: 语法检查全通过；测试全部 PASS；加载顺序 24 通过 0 失败 1 跳过。

---

## Self-Review

- 规格覆盖：只覆盖 A 的底层三项（原子替换、复用安全、运行时重连/状态标记）；更新同步执行器、蓝原/白银适配、设置开关明确留给下一份计划。
- 无占位符：每个任务都有实际代码与验证命令。
- 类型/函数名一致：`replaceWithLink(source, target)`、`placeReusedFile(source, target)`、`repairRuntimeLinks({ runtimeRoot, sourceRoots, shouldLink, signal })`、`markRuntimeStale(runtimeRoot, info)`。
