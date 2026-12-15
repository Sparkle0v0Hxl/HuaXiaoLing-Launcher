'use strict';
/*
 * 解密并概览任意一份「加密清单」（zip_manifest_*_encrypt.json，或将来出现的 diffManifest）。
 *
 * 用法：
 *   node scripts/silver/decrypt-manifest.js --channel global --url "glb_release/.../zip_manifest_61_encrypt.json"
 *   node scripts/silver/decrypt-manifest.js --channel cn --url "https://sppkgprod.happyelement.com.cn/..."
 *   node scripts/silver/decrypt-manifest.js --channel global --index 60          # 整包清单
 *
 * 只读：拉清单 + 解密 + 打印统计，不下载任何游戏文件。
 */
const sp = require('../../electron/silver-packages');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

function arg(name, fallback = '') {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

(async () => {
  const channel = arg('channel', 'official');
  const snap = sp.snapshotOf(channel);
  let url = arg('url');
  const index = arg('index');

  if (!url && index) {
    url = sp.manifestRelPath(snap.version, snap.build, index, snap.region);
  }
  if (!url) {
    console.error('需要 --url <清单地址> 或 --index <序号>');
    process.exit(1);
  }
  if (!/^https?:\/\//i.test(url)) {
    url = url.replace(/^\/+/, '');
    url = snap.cdnNodes[0] + url;
  }

  const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) {
    console.error(`HTTP ${res.status}: ${url}`);
    process.exit(1);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const data = sp.decryptManifest(buf);
  const files = Array.isArray(data.files) ? data.files : [];
  const chunks = (data.full_package && data.full_package.chunks) || [];
  const list = files.length ? files : chunks;
  const bytes = list.reduce((s, f) => s + (Number(f.size) || 0), 0);

  console.log(JSON.stringify({
    url,
    md5: sp.md5(buf),
    sizeBytes: buf.length,
    keys: Object.keys(data),
    version: data.version || '',
    files: files.length,
    chunks: chunks.length,
    totalGB: +(bytes / 1024 ** 3).toFixed(2),
    sample: list.slice(0, 3),
  }, null, 2));
})().catch((e) => {
  console.error('失败：' + e.message);
  process.exit(1);
});
