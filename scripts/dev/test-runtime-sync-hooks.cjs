'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  kuroSyncManifest,
  yostarSyncManifest,
  syncKuroRuntime,
  syncYostarRuntime,
  syncArknightsCnRuntime,
  syncAzurRuntime,
} = require('../../electron/runtime-sync-adapters');
const { sameInode } = require('../../electron/link');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hxl-runtime-hooks-'));
}
function md5(text) {
  return crypto.createHash('md5').update(text).digest('hex');
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

test('kuroSyncManifest maps official manifest entries and urls', () => {
  const remote = {
    index: { cdnUrl: 'https://cdn.example/', baseUrl: 'launcher/base/' },
    manifest: { files: [{ path: 'data\\a.pak', hash: 'ABCD', size: 4, baseUrl: 'packbase/' }] },
  };
  const list = kuroSyncManifest(remote, {
    buildDownloadUrl: (cdn, base, rel) => `${cdn}|${base}|${rel}`,
  });
  assert.deepEqual(list, [
    { rel: 'data/a.pak', size: 4, md5: 'abcd', url: 'https://cdn.example/|packbase/|data/a.pak' },
  ]);
});

test('yostarSyncManifest maps crc64 manifest and urls', () => {
  const remote = {
    config: { version: '1.0', basis: 'basis', exeName: 'Arknights', params: ['-a'] },
    cdn: { primaryCdn: 'https://cdn.example/' },
    manifest: { source: 'src', files: [{ path: 'a.pak', hash: '1234', size: '9' }] },
  };
  const list = yostarSyncManifest(remote, {
    buildDownloadUri: (domain, source, rel) => `${domain}|${source}|${rel}`,
  });
  assert.deepEqual(list, [
    { rel: 'a.pak', size: 9, crc64: '1234', url: 'https://cdn.example/|src|a.pak' },
  ]);
});

test('syncKuroRuntime links shared files and downloads channel diff', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(sourceRoot, 'data/shared.pak'), 'SAME');
    write(path.join(runtimeRoot, 'data/shared.pak'), 'SAME');
    write(path.join(runtimeRoot, 'data/old.pak'), 'STALE');
    write(path.join(runtimeRoot, 'sdk/identity.dat'), 'LOCAL-ID');
    const metadataCalls = [];
    const launcherCalls = [];
    const kuro = {
      profileFor: (channel) => ({ channel, name: '官服', defaultExe: 'Client.exe' }),
      normalizeBundleName: (b) => String(b || '').toUpperCase(),
      readLocalBundle: async () => 'HD',
      loadRemoteTargetPackage: async () => ({
        index: {
          cdnUrl: 'https://cdn/',
          baseUrl: 'base/',
          version: '1.0',
          bundle: 'HD',
          packNames: ['common', 'hd'],
        },
        manifest: {
          files: [
            { path: 'data/shared.pak', hash: md5('SAME'), size: 4 },
            { path: 'data/channel.pak', hash: md5('DIFF'), size: 4 },
            { path: 'sdk/identity.dat', hash: md5('TARGET-ID'), size: 9 },
          ],
        },
      }),
      buildDownloadUrl: (cdn, base, rel) => `${cdn}${base}${rel}`,
      downloadOne: async ({ dest }) => {
        write(dest, 'DIFF');
      },
      writeMetadata: async (root, payload) => {
        metadataCalls.push({ root, payload });
      },
      writeLauncherConfig: async (payload) => {
        launcherCalls.push(payload);
      },
      mustCopyForCrossRuntime: (rel) => rel.startsWith('sdk/'),
    };
    const result = await syncKuroRuntime({
      runtimeRoot,
      sourceRoot,
      channel: 'official',
      deps: { kuroPacks: kuro },
    });
    assert.equal(result.ok, true);
    assert.equal(result.linked, 1);
    assert.equal(result.downloaded, 1);
    assert.equal(result.deleted, 1);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'data/channel.pak'), 'utf8'), 'DIFF');
    assert.equal(
      await sameInode(path.join(sourceRoot, 'data/shared.pak'), path.join(runtimeRoot, 'data/shared.pak')),
      true
    );
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'sdk/identity.dat'), 'utf8'), 'LOCAL-ID');
    assert.equal(fs.existsSync(path.join(runtimeRoot, 'data/old.pak')), false);
    assert.equal(metadataCalls.length, 1);
    assert.equal(metadataCalls[0].payload.config.channel, 'official');
    assert.equal(launcherCalls.length, 1);
    assert.equal(launcherCalls[0].version, '1.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncYostarRuntime verifies crc64 and writes target metadata', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(sourceRoot, 'a.pak'), 'AAA');
    write(path.join(runtimeRoot, 'a.pak'), 'AAA');
    const crc = (text) => 'crc-' + md5(text);
    const metadataCalls = [];
    const fake = {
      profileFor: (channel) => ({ channel, tag: 'Arknights_EN', defaultExe: 'Arknights.exe' }),
      loadRemoteTargetPackage: async () => ({
        config: {
          version: '2.0',
          basis: 'basis',
          exeName: 'Arknights',
          params: ['-x'],
          raw: { game_uninstall_script: 'uninst' },
        },
        cdn: { primaryCdn: 'https://cdn/' },
        manifest: {
          source: 'src',
          files: [
            { path: 'a.pak', hash: crc('AAA'), size: 3 },
            { path: 'b.pak', hash: crc('BBB'), size: 3 },
          ],
        },
      }),
      buildDownloadUri: (domain, source, rel) => `${domain}${source}/${rel}`,
      crc64File: async (file) => crc(fs.readFileSync(file, 'utf8')),
      downloadOne: async ({ dest }) => {
        write(dest, 'BBB');
      },
      metadataConfigFor: (config, profile) => ({
        tag: profile.tag,
        name: config.exeName,
        params: config.params,
        version: config.version,
        gameUninstallScript: config.raw.game_uninstall_script,
      }),
      writeMetadata: async (root, payload) => {
        metadataCalls.push({ root, payload });
      },
    };
    const result = await syncYostarRuntime({
      runtimeRoot,
      sourceRoot,
      channel: 'global-en',
      deps: { yostarPacks: fake },
    });
    assert.equal(result.ok, true);
    assert.equal(result.linked, 1);
    assert.equal(result.downloaded, 1);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'b.pak'), 'utf8'), 'BBB');
    assert.equal(
      await sameInode(path.join(sourceRoot, 'a.pak'), path.join(runtimeRoot, 'a.pak')),
      true
    );
    assert.equal(metadataCalls.length, 1);
    assert.equal(metadataCalls[0].payload.config.tag, 'Arknights_EN');
    assert.equal(metadataCalls[0].payload.manifest.version, '2.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncArknightsCnRuntime maps md5 manifest and downloads missing files', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(sourceRoot, 'data/shared.pak'), 'SAME');
    const downloaded = [];
    const packs = {
      ARKNIGHTS_OFFICIAL_PROFILE: { directory: 'Arknights' },
      ARKNIGHTS_BILIBILI_PROFILE: { directory: 'ArkBilibili' },
      ARKNIGHTS_TW_PROFILE: { directory: 'ArkTaiwan' },
      loadRemoteManifest: async () => ({
        version: '80.0',
        base: 'https://cdn.ark/',
        files: [
          { path: 'data/shared.pak', md5: md5('SAME'), size: 4, urlPath: 'data/shared.pak' },
          { path: 'data/new.pak', md5: md5('NEW'), size: 3, urlPath: 'data/new.pak' },
        ],
      }),
      downloadPackFile: async (url, dest, options) => {
        downloaded.push(url);
        write(dest, 'NEW');
      },
    };
    const result = await syncArknightsCnRuntime({
      runtimeRoot,
      sourceRoot,
      channel: 'official',
      deps: { endfieldPacks: packs },
    });
    assert.equal(result.ok, true);
    assert.equal(result.linked, 1);
    assert.equal(result.downloaded, 1);
    assert.deepEqual(downloaded, ['https://cdn.ark/data/new.pak']);
    assert.equal(
      await sameInode(path.join(sourceRoot, 'data/shared.pak'), path.join(runtimeRoot, 'data/shared.pak')),
      true
    );
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'data/new.pak'), 'utf8'), 'NEW');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncAzurRuntime uses official manifest when available', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    const sourceRoot = path.join(dir, 'source');
    write(path.join(sourceRoot, 'data/shared.pak'), 'SAME');
    write(path.join(runtimeRoot, 'data/old.pak'), 'OLD');
    const predownload = {
      resolveChannel: (channel) => ({ ok: true, code: 'C001', launcherDir: 'X:/launcher', local: {} }),
      readVersionConfig: () => ({ ok: true, config: { released: {} } }),
      loadItemManifest: async () => ({ text: 'manifest' }),
      _downloadOne: async (entry, dest) => {
        write(dest, 'DIFF');
      },
    };
    const azur = {
      CDN_ROOT: 'https://syncstation.manjuu.com/',
      summarizeConfig: () => ({ versionCode: '1.0.0.31', itemPackage: { downloadUrl: 'x' } }),
      parseItemManifest: () => ({
        entries: [
          { rel: 'data/shared.pak', size: 4, md5: md5('SAME'), remote: 'r/shared.pak' },
          { rel: 'data/diff.pak', size: 4, md5: md5('DIFF'), remote: 'r/diff.pak' },
        ],
      }),
    };
    const result = await syncAzurRuntime({
      runtimeRoot,
      sourceRoot,
      channel: 'bilibili',
      deps: {
        azurPredownload: predownload,
        azurPackages: azur,
        azurChannelFiles: {
          channelCodeOf: () => 'C001',
          CHANNEL_FILES: [{ rel: 'data/diff.pak', size: 4, md5: md5('DIFF'), dir: false }],
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.linked, 1);
    assert.equal(result.downloaded, 1);
    assert.equal(result.deleted, 1);
    assert.equal(fs.readFileSync(path.join(runtimeRoot, 'data/diff.pak'), 'utf8'), 'DIFF');
    assert.equal(fs.existsSync(path.join(runtimeRoot, 'data/old.pak')), false);
    assert.equal(
      await sameInode(path.join(sourceRoot, 'data/shared.pak'), path.join(runtimeRoot, 'data/shared.pak')),
      true
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncAzurRuntime rejects manifest that belongs to another Azur channel', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const predownload = {
      resolveChannel: () => ({ ok: true, code: 'C500', launcherDir: 'X:/launcher', local: {} }),
      readVersionConfig: () => ({ ok: true, config: { released: {} } }),
      loadItemManifest: async () => ({ text: 'manifest' }),
      _downloadOne: async () => {
        throw new Error('should not download');
      },
    };
    const azur = {
      CDN_ROOT: 'https://syncstation.manjuu.com/',
      summarizeConfig: () => ({ versionCode: '1.0.0.31', itemPackage: { downloadUrl: 'x' } }),
      parseItemManifest: () => ({
        entries: [{ rel: 'data/cn-only.pak', size: 4, md5: md5('CN'), remote: 'r/cn.pak' }],
      }),
    };
    let fallbackCalled = false;
    const result = await syncAzurRuntime({
      runtimeRoot,
      channel: 'global',
      deps: {
        azurPredownload: predownload,
        azurPackages: azur,
        azurChannelFiles: {
          channelCodeOf: () => 'C500',
          loadC500Plan: () => ({ need: [{ rel: 'data/global-only.pak', size: 5, md5: md5('GLOBAL') }] }),
          ensureChannelRuntime: async () => {
            fallbackCalled = true;
            return { ok: true };
          },
        },
        runtime: { repairRuntimeLinks: async () => ({ relinked: 0 }) },
      },
    });
    assert.equal(fallbackCalled, true);
    assert.equal(result.fallback, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncAzurRuntime falls back to channel files and relink repair when manifest unavailable', async () => {
  const dir = tmpDir();
  try {
    const runtimeRoot = path.join(dir, 'runtime');
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const calls = [];
    const predownload = {
      resolveChannel: () => {
        throw new Error('no launcher cache');
      },
    };
    const channelFiles = {
      ensureChannelRuntime: async (options) => {
        calls.push(['channel', options.channel]);
        return { ok: true, replaced: 2 };
      },
    };
    const runtime = {
      repairRuntimeLinks: async (options) => {
        calls.push(['repair', options.sourceRoots]);
        return { relinked: 1 };
      },
    };
    const result = await syncAzurRuntime({
      runtimeRoot,
      sourceRoot: 'G:/src',
      channel: 'global',
      deps: { azurPredownload: predownload, azurChannelFiles: channelFiles, runtime },
    });
    assert.equal(result.ok, true);
    assert.equal(result.fallback, true);
    assert.deepEqual(calls, [
      ['channel', 'global'],
      ['repair', ['G:/src']],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
