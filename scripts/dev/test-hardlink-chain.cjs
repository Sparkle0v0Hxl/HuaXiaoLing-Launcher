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
