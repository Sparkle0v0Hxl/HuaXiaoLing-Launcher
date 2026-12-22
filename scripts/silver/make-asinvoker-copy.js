'use strict';
/*
 * 把官方启动器的「版本目录」复制到工作区，并把 exe 的 manifest 从
 * requireAdministrator 改成 asInvoker（等长替换，PE 结构不动）。
 *
 * 为什么复制而不是硬链接：启动器会往自己目录里写 app.conf.dat / 日志，
 * 硬链接会让那些写入穿透到原始安装目录。这里一律真复制，原目录零改动。
 *
 * 用法：node make-asinvoker-copy.js <版本目录> <输出目录>
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [src, dst] = process.argv.slice(2);
if (!src || !dst) {
  console.error('用法：node make-asinvoker-copy.js <版本目录> <输出目录>');
  process.exit(1);
}

const PATCHES = [
  ['level="requireAdministrator"', 'level="asInvoker"'],
  ["level='requireAdministrator'", "level='asInvoker'"],
];

function patchManifest(file) {
  const buf = fs.readFileSync(file);
  let hits = 0;
  for (const [from, to] of PATCHES) {
    const pad = ' '.repeat(from.length - to.length);
    let idx = 0;
    for (;;) {
      const at = buf.indexOf(from, idx);
      if (at < 0) break;
      hits += 1;
      Buffer.from(to + pad, 'latin1').copy(buf, at);
      idx = at + from.length;
    }
  }
  if (!hits) return { patched: false, bytes: buf.length };
  fs.writeFileSync(file, buf);
  return { patched: true, hits, bytes: buf.length };
}

const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');

fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.cpSync(src, dst, { recursive: true });

const out = { src, dst, exes: [] };
for (const name of fs.readdirSync(dst)) {
  if (!/\.exe$/i.test(name)) continue;
  if (!/SilverPalaceLauncher/i.test(name)) continue;
  const file = path.join(dst, name);
  const before = md5(file);
  const r = patchManifest(file);
  out.exes.push({ name, ...r, md5_before: before, md5_after: md5(file) });
}
console.log(JSON.stringify(out, null, 2));
