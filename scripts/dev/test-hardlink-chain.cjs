'use strict';

/*
 * 官服 / B服硬链接链路的无游戏回归测试。
 * 运行：node scripts/dev/test-hardlink-chain.cjs
 *
 * Linux 的 rename 会原子覆盖已有文件，Windows 不会。下面用包装 rename
 * 模拟 Windows 的 EEXIST，确保测试在 Linux 上也能复现旧缺陷。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

async function withTempDir(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'hxl-hardlink-test-'));
  try {
    await fn(root);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
}

test('linkTrees replaces an existing identical file when Windows rename rejects EEXIST', async () => {
  await withTempDir(async (root) => {
    const sourceRoot = path.join(root, 'source');
    const targetRoot = path.join(root, 'target');
    await fsp.mkdir(sourceRoot);
    await fsp.mkdir(targetRoot);
    await fsp.writeFile(path.join(sourceRoot, 'shared.bin'), 'same payload');
    await fsp.writeFile(path.join(targetRoot, 'shared.bin'), 'same payload');

    const link = require('../../electron/link');
    const realRename = fsp.rename;
    fsp.rename = async (from, to) => {
      const looksLikeLinkTemp = String(from).includes('.hxlink-');
      if (looksLikeLinkTemp && fs.existsSync(to)) {
        const error = new Error(`EEXIST: simulated Windows rename ${from} -> ${to}`);
        error.code = 'EEXIST';
        throw error;
      }
      return realRename(from, to);
    };

    let result;
    try {
      result = await link.linkTrees({ sourceRoot, targetRoot });
    } finally {
      fsp.rename = realRename;
    }

    assert.equal(result.linked, 1, `expected one link, errors=${JSON.stringify(result.errors)}`);
    assert.equal(result.errors.length, 0);
    const sourceStat = await fsp.stat(path.join(sourceRoot, 'shared.bin'));
    const targetStat = await fsp.stat(path.join(targetRoot, 'shared.bin'));
    assert.equal(sourceStat.ino, targetStat.ino);
    assert.equal(await fsp.readFile(path.join(targetRoot, 'shared.bin'), 'utf8'), 'same payload');
  });
});

test('reuseFromSources never writes through an existing shared inode when unlink fails', async () => {
  await withTempDir(async (root) => {
    const sourceRoot = path.join(root, 'source');
    const targetRoot = path.join(root, 'target');
    await fsp.mkdir(sourceRoot);
    await fsp.mkdir(targetRoot);
    const candidate = path.join(sourceRoot, 'shared.bin');
    const target = path.join(targetRoot, 'shared.bin');
    const protectedOther = path.join(root, 'protected.bin');
    await fsp.writeFile(candidate, 'new version');
    await fsp.writeFile(protectedOther, 'old shared payload');
    await fsp.link(protectedOther, target);

    const linkSource = require('../../electron/link-source');
    const realUnlink = fsp.unlink;
    fsp.unlink = async (file) => {
      if (path.resolve(file) === path.resolve(target)) {
        const error = new Error('EACCES: simulated delete failure');
        error.code = 'EACCES';
        throw error;
      }
      return realUnlink(file);
    };

    let result;
    try {
      result = await linkSource.reuseFromSources({
        file: { file: 'shared.bin' },
        target,
        sources: [sourceRoot],
        match: async () => true,
      });
    } finally {
      fsp.unlink = realUnlink;
    }

    assert.equal(result.ok, true, `expected safe replacement, got ${JSON.stringify(result)}`);
    assert.equal(await fsp.readFile(protectedOther, 'utf8'), 'old shared payload');
    assert.equal(await fsp.readFile(target, 'utf8'), 'new version');
  });
});

test('runtime source memory survives switching root to the generated directory', async () => {
  await withTempDir(async (root) => {
    const source = path.join(root, 'official');
    const runtime = path.join(root, 'runtime');
    await fsp.mkdir(source);
    await fsp.mkdir(runtime);
    const state = require('../../electron/runtime-state');
    const server = { id: 'bili', channel: 'bilibili', root: source };

    state.rememberRuntimeSource(server, source);
    server.root = runtime;
    server.runtimeLinked = true;

    assert.equal(state.runtimeSourceRoot(server), path.resolve(source));
    assert.equal(server.originalRoot, path.resolve(source));
    assert.equal(server.rootDir, path.resolve(source));

    state.markRuntimeStale(server, 'official updated');
    assert.equal(state.isRuntimeStale(server), true);
    assert.equal(await fsp.readFile(path.join(runtime, state.STALE_MARKER), 'utf8').then(() => true), true);

    await state.clearRuntimeStale(server);
    assert.equal(state.isRuntimeStale(server), false);
    await assert.rejects(fsp.access(path.join(runtime, state.STALE_MARKER)), { code: 'ENOENT' });
  });
});

test('update invalidation marks only other linked runtimes and never the updated server', async () => {
  await withTempDir(async (root) => {
    const officialRoot = path.join(root, 'official');
    const biliRuntime = path.join(root, 'bili-runtime');
    const independent = path.join(root, 'independent');
    for (const dir of [officialRoot, biliRuntime, independent]) await fsp.mkdir(dir);
    const state = require('../../electron/runtime-state');
    const official = { id: 'official', channel: 'official', root: officialRoot };
    const bili = {
      id: 'bili', channel: 'bilibili', root: biliRuntime,
      originalRoot: officialRoot, rootDir: officialRoot, runtimeLinked: true,
    };
    const plain = { id: 'plain', channel: 'global', root: independent };
    const game = { servers: [official, bili, plain] };

    const marked = state.markOtherRuntimesStale(game, official, 'source updated');
    assert.equal(marked, 1);
    assert.equal(bili.runtimeStale, true);
    assert.equal(official.runtimeStale, undefined);
    assert.equal(plain.runtimeStale, undefined);
    assert.equal(state.isRuntimeStale(bili), true);

    await state.clearRuntimeStale(bili);
    state.markOtherRuntimesStale(game, bili, 'bili updated itself');
    assert.equal(bili.runtimeStale, undefined);
    assert.equal(official.runtimeStale, undefined);
  });
});

test('findInstallSource uses remembered real root after the row points at its runtime', async () => {
  await withTempDir(async (root) => {
    const source = path.join(root, 'official');
    const runtime = path.join(root, 'bili-runtime');
    await fsp.mkdir(source);
    await fsp.mkdir(runtime);
    await fsp.writeFile(path.join(source, 'Arknights.exe'), 'exe');
    const state = require('../../electron/runtime-state');
    const official = { id: 'official', channel: 'official', root: source, path: path.join(source, 'Arknights.exe') };
    const bili = {
      id: 'bili', channel: 'bilibili', root: runtime,
      originalRoot: source, rootDir: source, runtimeLinked: true,
      path: path.join(runtime, 'Arknights.exe'),
    };

    const found = state.findInstallSource({ servers: [official, bili] }, bili, {
      executable: 'Arknights.exe',
      channels: ['official', 'bilibili'],
    });
    assert.equal(found, path.resolve(source));

    await fsp.rm(path.join(source, 'Arknights.exe'));
    const fallback = state.findInstallSource({ servers: [official, bili] }, bili, {
      executable: 'Arknights.exe',
      channels: ['official', 'bilibili'],
    });
    assert.equal(fallback, '');
  });
});

test('repairRuntimeLinks relinks only identical read-only files and preserves different/mutable files', async () => {
  await withTempDir(async (root) => {
    const sourceRoot = path.join(root, 'source');
    const targetRoot = path.join(root, 'target');
    const rel = path.join('Client', 'Saved', 'Resources', 'shared.pak');
    const differentRel = path.join('Client', 'Saved', 'Resources', 'different.pak');
    const mutableRel = 'config.json';
    for (const file of [rel, differentRel, mutableRel]) {
      await fsp.mkdir(path.dirname(path.join(sourceRoot, file)), { recursive: true });
      await fsp.mkdir(path.dirname(path.join(targetRoot, file)), { recursive: true });
    }
    await fsp.writeFile(path.join(sourceRoot, rel), 'same readonly payload');
    await fsp.writeFile(path.join(targetRoot, rel), 'same readonly payload');
    await fsp.writeFile(path.join(sourceRoot, differentRel), 'new source version');
    await fsp.writeFile(path.join(targetRoot, differentRel), 'old target version');
    await fsp.writeFile(path.join(sourceRoot, mutableRel), '{"same":true}');
    await fsp.writeFile(path.join(targetRoot, mutableRel), '{"same":true}');
    await fsp.writeFile(path.join(targetRoot, 'missing.pak'), 'target only');

    const runtime = require('../../electron/runtime');
    const result = await runtime.repairRuntimeLinks({ sourceRoot, targetRoot });

    assert.equal(result.linked, 1);
    assert.equal(result.different, 1);
    const sourceStat = await fsp.stat(path.join(sourceRoot, rel));
    const targetStat = await fsp.stat(path.join(targetRoot, rel));
    assert.equal(sourceStat.ino, targetStat.ino);
    const mutableSource = await fsp.stat(path.join(sourceRoot, mutableRel));
    const mutableTarget = await fsp.stat(path.join(targetRoot, mutableRel));
    assert.notEqual(mutableSource.ino, mutableTarget.ino);
    assert.equal(await fsp.readFile(path.join(targetRoot, differentRel), 'utf8'), 'old target version');
  });
});

test('preview and linkTrees exclude mutable files when a safety filter is supplied', async () => {
  await withTempDir(async (root) => {
    const sourceRoot = path.join(root, 'source');
    const targetRoot = path.join(root, 'target');
    await fsp.mkdir(sourceRoot);
    await fsp.mkdir(targetRoot);
    for (const name of ['resource.pak', 'config.ini']) {
      await fsp.writeFile(path.join(sourceRoot, name), 'same');
      await fsp.writeFile(path.join(targetRoot, name), 'same');
    }
    const link = require('../../electron/link');
    const { mustCopyNotLink } = require('../../electron/runtime');
    const skipFile = (rel) => mustCopyNotLink(rel);
    const preview = await link.previewTrees({ sourceRoot, targetRoot, skipFile });
    assert.equal(preview.matchable, 1);
    const result = await link.linkTrees({ sourceRoot, targetRoot, skipFile });
    assert.equal(result.linked, 1);
    assert.equal(result.total, 1);
    const configStat = await fsp.stat(path.join(targetRoot, 'config.ini'));
    assert.equal(configStat.nlink, 1);
  });
});

test('placeReusedFile forceCopy keeps mutable channel files as independent inodes', async () => {
  await withTempDir(async (root) => {
    const source = path.join(root, 'source.dat');
    const target = path.join(root, 'target.dat');
    await fsp.writeFile(source, 'channel state');
    const linkSource = require('../../electron/link-source');
    const result = await linkSource.placeReusedFile(source, target, { forceCopy: true });
    assert.equal(result.linked, false);
    const left = await fsp.stat(source);
    const right = await fsp.stat(target);
    assert.notEqual(left.ino, right.ino);
    assert.equal(await fsp.readFile(target, 'utf8'), 'channel state');
  });
});

test('stale marker replacement works when Windows rename cannot overwrite', async () => {
  await withTempDir(async (root) => {
    const state = require('../../electron/runtime-state');
    const server = { root: root };
    state.markRuntimeStale(server, 'first');
    const realRenameSync = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (fs.existsSync(to)) {
        const error = new Error('EEXIST');
        error.code = 'EEXIST';
        throw error;
      }
      return realRenameSync(from, to);
    };
    try {
      state.markRuntimeStale(server, 'second');
    } finally {
      fs.renameSync = realRenameSync;
    }
    const marker = JSON.parse(await fsp.readFile(path.join(root, state.STALE_MARKER), 'utf8'));
    assert.equal(marker.reason, 'second');
    await state.clearRuntimeStale(server);
    assert.equal(state.isRuntimeStale(server), false);
  });
});

test('externalLinkSources includes remembered real roots for generated rows', async () => {
  await withTempDir(async (root) => {
    const source = path.join(root, 'official');
    const runtime = path.join(root, 'bili-runtime');
    await fsp.mkdir(source);
    await fsp.mkdir(runtime);
    const { externalLinkSources } = require('../../electron/path-probe');
    const official = { id: 'official', channel: 'official', root: source };
    const bili = {
      id: 'bili', channel: 'bilibili', root: runtime, originalRoot: source, rootDir: source,
      path: path.join(runtime, 'StarRail.exe'),
    };
    const roots = externalLinkSources({ builtinKey: 'starrail', servers: [official, bili] }, bili, runtime);
    assert.deepEqual(roots, [path.resolve(source)]);
  });
});

(async () => {
  let failed = 0;
  for (const item of tests) {
    try {
      await item.fn();
      console.log(`PASS ${item.name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${item.name}\n${error.stack || error}`);
    }
  }
  if (failed) process.exitCode = 1;
  else console.log(`${tests.length} passed`);
})();
