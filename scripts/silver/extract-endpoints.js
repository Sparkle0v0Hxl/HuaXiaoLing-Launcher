'use strict';
/*
 * 从官方启动器二进制里抽「静态链」：URL、API 路径、CDN 主机名。
 * 只读文件，不执行、不改动。
 */
const fs = require('node:fs');

const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]{4,140}/g;
const HOST_RE = /\b(?:sp|he|pkg|cdn|sdk)[a-z0-9-]*(?:\.[a-z0-9-]+)+\.[a-z]{2,6}\b/gi;
const API_RE = /\b(?:getGameData[A-Za-z0-9]*|\/api\/[a-z0-9/_-]{3,60}|[a-z0-9_]+_encrypt\.json)\b/gi;

function scan(file) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const CHUNK = 8 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(CHUNK);
  const urls = new Set();
  const hosts = new Set();
  const apis = new Set();
  let pos = 0;
  while (pos < size) {
    const n = fs.readSync(fd, buf, 0, CHUNK, pos);
    if (n <= 0) break;
    const text = buf.subarray(0, n).toString('latin1');
    for (const m of text.match(URL_RE) || []) urls.add(m.replace(/[\s"'<>]+$/, ''));
    for (const m of text.match(HOST_RE) || []) hosts.add(m.toLowerCase());
    for (const m of text.match(API_RE) || []) apis.add(m);
    pos += n;
  }
  fs.closeSync(fd);
  return { size, urls: [...urls], hosts: [...hosts], apis: [...apis] };
}

const targets = process.argv.slice(2);
for (const t of targets) {
  const r = scan(t);
  console.log(`\n=== ${require('node:path').basename(t)} (${(r.size / 1024 ** 2).toFixed(1)}MB)`);
  const interesting = r.urls.filter((u) => /sppkg|spcdn|hestore|elementagames|leyuansu|happyelement|silverpalace|biligame|sdk|download/i.test(u));
  console.log('URL(' + interesting.length + '):');
  interesting.slice(0, 40).forEach((u) => console.log('  ' + u));
  console.log('主机(' + r.hosts.length + ')：' + r.hosts.filter((h) => /sppkg|spcdn|hestore|elementagames|leyuansu|happyelement|silverpalace|biligame|sdkcdn|etlog/i.test(h)).join(', '));
  console.log('API(' + r.apis.length + ')：' + r.apis.filter((a) => /getGameData|manifest|download|he\//i.test(a)).slice(0, 30).join(', '));
}
