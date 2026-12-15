'use strict';
/*
 * 从二进制里抽「可打印字符串」并按关键字过滤（ASCII + UTF-16LE）。
 * 用途：挖 HeSDK / IPC / 登录 / 提权相关的字符串，定位协议字段与退出分支。
 *
 * 用法：node scan-strings.js <文件> [关键字正则]
 *   例：node scan-strings.js game.exe "ipc|pipe|hesdk|ticket|launcher|admin|elevat"
 */
const fs = require('node:fs');

const file = process.argv[2];
const pattern = process.argv[3] || '.';
const MAX = Number(process.argv[4]) || 150;
if (!file) {
  console.error('用法：node scan-strings.js <文件> [关键字正则] [上限]');
  process.exit(1);
}
const re = new RegExp(pattern, 'i');

function collect(text, out, seen) {
  const ascii = text.match(/[\x20-\x7e]{6,220}/g) || [];
  for (const s of ascii) {
    if (!re.test(s)) continue;
    const t = s.trim();
    if (t.length < 5 || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX) return true;
  }
  return false;
}

const fd = fs.openSync(file, 'r');
const size = fs.fstatSync(fd).size;
const CHUNK = 16 * 1024 * 1024;
const buf = Buffer.allocUnsafe(CHUNK + 256);
const out = [];
const seen = new Set();
let pos = 0;
let carry = Buffer.alloc(0);
while (pos < size && out.length < MAX) {
  const n = fs.readSync(fd, buf, 0, CHUNK, pos);
  if (n <= 0) break;
  const chunk = Buffer.concat([carry, buf.subarray(0, n)]);
  if (collect(chunk.toString('latin1'), out, seen)) break;
  if (collect(chunk.toString('utf16le'), out, seen)) break;
  carry = chunk.subarray(Math.max(0, chunk.length - 512));
  pos += n;
}
fs.closeSync(fd);

console.log(`# ${require('node:path').basename(file)}，命中 ${out.length} 条（上限 ${MAX}）`);
out.forEach((s, i) => console.log(`${String(i + 1).padStart(3, '0')}  ${s}`));
