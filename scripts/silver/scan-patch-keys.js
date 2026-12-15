'use strict';
/*
 * 从启动器二进制里找「更新/补丁」相关的 JSON 字段名。
 * 目的：在官方还没放补丁之前，先把 diffManifest 可能的字段结构记下来。
 * 只读扫描，不执行。
 */
const fs = require('node:fs');

const KEYS = [
  'diffManifest', 'patchManifest', 'deltaManifest', 'preDownloadManifest', 'predownloadManifest',
  'updateStrategy', 'needUpdateMainPackage', 'mainPackageChanged', 'fullPackageManifest',
  'fileListManifest', 'manifestFileUrl', 'manifestFileMd5', 'patchFileUrl', 'patchFileMd5',
  'diffFileList', 'filesToDownload', 'deleteFileList', 'removeFiles', 'packageUrl',
  'chunk_count', 'full_package', 'chunks', 'requiredDiskSpace', 'useCdnSort',
];

function scan(file) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const CHUNK = 8 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(CHUNK + 256);
  let pos = 0;
  let carry = Buffer.alloc(0);
  const hits = new Map();
  while (pos < size) {
    const n = fs.readSync(fd, buf, 0, CHUNK, pos);
    if (n <= 0) break;
    const chunk = Buffer.concat([carry, buf.subarray(0, n)]);
    const text = chunk.toString('latin1');
    for (const k of KEYS) {
      if (!hits.has(k) && text.includes(k)) hits.set(k, pos);
    }
    carry = chunk.subarray(Math.max(0, chunk.length - 512));
    pos += n;
  }
  fs.closeSync(fd);
  return hits;
}

for (const file of process.argv.slice(2)) {
  const hits = scan(file);
  console.log(`\n=== ${require('node:path').basename(file)}：命中 ${hits.size}/${KEYS.length}`);
  console.log('  ' + [...hits.keys()].join(', '));
  const missing = KEYS.filter((k) => !hits.has(k));
  if (missing.length) console.log('  未出现：' + missing.join(', '));
}
