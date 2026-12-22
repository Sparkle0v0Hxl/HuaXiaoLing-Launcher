'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  isProtectedPath,
  syncRuntimeTree,
} = require('../../electron/runtime-sync');
const { sameInode } = require('../../electron/link');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hxl-runtime-sync-'));
}
function md5(text) {
  return crypto.createHash('md5').update(text).digest('hex');
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

test('isProtectedPath protects config, logs and mutable game files', () => {
  assert.equal(isProtectedPath('config.ini'), true);
  assert.equal(isProtectedPath('logs/run.log'), true);
  assert.equal(isProtectedPath('user/account.json'), true);
  assert.equal(isProtectedPath('data/shared.pak'), false);
});

test('syncRuntimeTree links identical manifest file from source root', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(runtimeRoot, 'data/shared.pak'), 'SAME');
    write(path.join(sourceRoot, 'data/shared.pak'), 'SAME');
    const result = await syncRuntimeTree({
      runtimeRoot,
      manifest: [{ rel: 'data/shared.pak', size: 4, md5: md5('SAME') }],
      sourceRoots: [sourceRoot],
      downloadFile: async () => { throw new Error('should not download'); },
    });
    assert.equal(result.linked, 1);
    assert.equal(await sameInode(path.join(sourceRoot, 'data/shared.pak'), path.join(runtimeRoot, 'data/shared.pak')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree downloads mismatched file and removes old target', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    write(path.join(runtimeRoot, 'data/old.pak'), 'OLD');
    const downloads = [];
    const result = await syncRuntimeTree({
      runtimeRoot,
      manifest: [{ rel: 'data/old.pak', size: 3, md5: md5('NEW') }],
      downloadFile: async (entry, tempPath) => {
        downloads.push(entry.rel);
        fs.writeFileSync(tempPath, 'NEW');
      },
    });
    assert.equal(result.downloaded, 1);
    assert.deepEqual(downloads, ['data/old.pak']);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'data/old.pak'), 'utf8'), 'NEW');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree moves extraneous file into backup with manifest', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const backupDir = path.join(dir, 'backup');
    write(path.join(runtimeRoot, 'extra/old.bin'), 'EXTRA');
    write(path.join(runtimeRoot, 'config.ini'), 'KEEP');
    const result = await syncRuntimeTree({
      runtimeRoot,
      backupDir,
      manifest: [],
      downloadFile: async () => {},
    });
    assert.equal(result.deleted, 1);
    assert.equal(fs.existsSync(path.join(runtimeRoot, 'extra/old.bin')), false);
    assert.equal(fs.readFileSync(path.join(backupDir, 'extra/old.bin'), 'utf8'), 'EXTRA');
    const manifest = JSON.parse(fs.readFileSync(result.backupManifest, 'utf8'));
    assert.equal(manifest.files.some((item) => item.rel === 'extra/old.bin'), true);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'config.ini'), 'utf8'), 'KEEP');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree never overwrites existing protected file', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    write(path.join(runtimeRoot, 'config.ini'), 'LOCAL');
    const result = await syncRuntimeTree({
      runtimeRoot,
      manifest: [{ rel: 'config.ini', size: 5, md5: md5('OTHER') }],
      downloadFile: async () => { throw new Error('should not download protected'); },
    });
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'config.ini'), 'utf8'), 'LOCAL');
    assert.equal(result.protectedKept, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree uses custom verifyFile for non-md5 manifests', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(runtimeRoot, 'data/a.pak'), 'GOOD');
    write(path.join(sourceRoot, 'data/a.pak'), 'GOOD');
    write(path.join(sourceRoot, 'data/b.pak'), 'GOOD');
    const manifest = [
      { rel: 'data/a.pak', size: 4, crc64: 'HASH-GOOD' },
      { rel: 'data/b.pak', size: 4, crc64: 'HASH-GOOD' },
      { rel: 'data/c.pak', size: 3, crc64: 'HASH-NEW' },
    ];
    let verifyCalls = 0;
    const verifyFile = async (file, entry) => {
      verifyCalls += 1;
      const text = fs.readFileSync(file, 'utf8');
      if (entry.crc64 === 'HASH-GOOD') return text === 'GOOD';
      if (entry.crc64 === 'HASH-NEW') return text === 'NEW';
      return false;
    };
    const downloads = [];
    const result = await syncRuntimeTree({
      runtimeRoot,
      sourceRoots: [sourceRoot],
      manifest,
      verifyFile,
      downloadFile: async (entry, tempPath) => {
        downloads.push(entry.rel);
        fs.writeFileSync(tempPath, 'NEW');
      },
    });
    assert.ok(verifyCalls > 0);
    assert.equal(result.linked, 2);
    assert.equal(result.downloaded, 1);
    assert.deepEqual(downloads, ['data/c.pak']);
    assert.equal(await sameInode(path.join(sourceRoot, 'data/a.pak'), path.join(runtimeRoot, 'data/a.pak')), true);
    assert.equal(await sameInode(path.join(sourceRoot, 'data/b.pak'), path.join(runtimeRoot, 'data/b.pak')), true);
    assert.equal(result.failed.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree honors custom isProtected predicate', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(runtimeRoot, 'sdk/identity.bin'), 'LOCAL-CHANNEL');
    write(path.join(sourceRoot, 'sdk/identity.bin'), 'SOURCE-CHANNEL');
    write(path.join(runtimeRoot, 'sdk/extra-id.bin'), 'EXTRA-LOCAL');
    const downloads = [];
    const result = await syncRuntimeTree({
      runtimeRoot,
      sourceRoots: [sourceRoot],
      manifest: [
        { rel: 'sdk/identity.bin', size: 13, md5: md5('SOURCE-CHANNEL') },
        { rel: 'sdk/missing-identity.bin', size: 6, md5: md5('TARGET') },
      ],
      isProtected: (rel) => rel.startsWith('sdk/'),
      downloadFile: async (entry, tempPath) => {
        downloads.push(entry.rel);
        fs.writeFileSync(tempPath, 'TARGET');
      },
    });
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'sdk/identity.bin'), 'utf8'), 'LOCAL-CHANNEL');
    assert.equal(fs.existsSync(path.join(runtimeRoot, 'sdk/extra-id.bin')), true);
    assert.deepEqual(downloads, ['sdk/missing-identity.bin']);
    assert.equal(result.protectedKept, 2);
    assert.equal(result.downloaded, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRuntimeTree ignores source file that does not match manifest hash', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(sourceRoot, 'data/a.pak'), 'BAD');
    const result = await syncRuntimeTree({
      runtimeRoot,
      sourceRoots: [sourceRoot],
      manifest: [{ rel: 'data/a.pak', size: 3, md5: md5('NEW') }],
      downloadFile: async (entry, tempPath) => {
        fs.writeFileSync(tempPath, 'NEW');
      },
    });
    assert.equal(result.linked, 0);
    assert.equal(result.downloaded, 1);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'data/a.pak'), 'utf8'), 'NEW');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
