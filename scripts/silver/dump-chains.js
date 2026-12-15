'use strict';
/*
 * 输出三渠道完整「下载链」实测摘要（整包分卷 + 逐文件清单 + 节点可达性）。
 * 只读，不写任何游戏文件。
 */
const sp = require('H:/花筱灵启动器-源码/electron/silver-packages.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

async function probe(node, rel) {
  const started = Date.now();
  try {
    const res = await fetch(node + rel, {
      headers: { 'user-agent': UA, range: 'bytes=0-1048575' },
      signal: AbortSignal.timeout(20000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf.length, ms: Date.now() - started };
  } catch (e) {
    return { status: 0, error: e.message };
  }
}

(async () => {
  for (const channel of ['official', 'bilibili', 'global']) {
    const snap = sp.snapshotOf(channel);
    const [fileList, full] = await Promise.all([sp.fetchFileList(channel), sp.fetchFullPackage(channel)]);
    const chunks = (full.full_package && full.full_package.chunks) || [];
    const chunkBytes = chunks.reduce((s, c) => s + (Number(c.size) || 0), 0);
    const fileBytes = fileList.files.reduce((s, f) => s + (Number(f.size) || 0), 0);
    const probeRes = chunks[0] ? await probe(snap.cdnNodes[0], chunks[0].url) : null;
    console.log(JSON.stringify({
      channel,
      label: snap.label,
      region: snap.region,
      version: snap.version,
      build: snap.build,
      nodes: snap.cdnNodes,
      fileListManifest: { index: snap.index, md5: fileList.manifestMd5, expected: snap.fileManifestMd5, entries: fileList.files.length, gb: +(fileBytes / 1024 ** 3).toFixed(2) },
      fullPackageManifest: { index: snap.fullPackageIndex, chunks: chunks.length, gb: +(chunkBytes / 1024 ** 3).toFixed(2), firstChunk: chunks[0] ? chunks[0].file_name : '', firstChunkProbe: probeRes },
    }, null, 2));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
