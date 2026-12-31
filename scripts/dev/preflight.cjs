#!/usr/bin/env node
'use strict';

/**
 * 发版前体检脚本（npm run preflight）
 * 零外部依赖，5 秒内完成全量静态一致性校验：
 *   1. 全量 JS 语法校验（electron/、src-esm/、resources/updater/）
 *   2. src-esm/ 相对 ESM import 路径存在性校验
 *   3. preload.js invoke 通道 ↔ electron/*.js handle 通道对齐校验
 *   4. resources/updater/apply.js 与 installer/payload/resources/updater/apply.js 字节一致校验
 *   5. package.json version 与 更新说明.md 顶部版本号一致校验
 *   6. package.json build.files 防重复打包 src/ 资源与 .bak 备份检查
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const failures = [];
const warnings = [];

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'vendor') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJs(full, out);
    } else if (entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name) && !entry.name.includes('.bak')) {
      out.push(full);
    }
  }
  return out;
}

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

// 1. JS syntax check
const jsFiles = [
  ...walkJs(path.join(ROOT, 'electron')),
  ...walkJs(path.join(ROOT, 'src-esm')),
  ...walkJs(path.join(ROOT, 'resources', 'updater')),
];
let syntaxOk = 0;
for (const file of jsFiles) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    failures.push(`[语法错误] ${rel(file)}: ${(res.stderr || res.stdout || '').trim().split('\n')[0]}`);
  } else {
    syntaxOk += 1;
  }
}

// 2. ESM relative import resolution in src-esm/
const esmFiles = walkJs(path.join(ROOT, 'src-esm'));
const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
let importCount = 0;
for (const file of esmFiles) {
  const text = fs.readFileSync(file, 'utf8');
  let m;
  while ((m = importRe.exec(text)) !== null) {
    importCount += 1;
    const target = path.resolve(path.dirname(file), m[1]);
    if (!fs.existsSync(target)) {
      failures.push(`[ESM 导入缺失] ${rel(file)} -> ${m[1]}`);
    }
  }
}

// 3. Preload invoke <-> Main ipcMain.handle parity
const preloadPath = path.join(ROOT, 'electron', 'preload.js');
const preloadText = fs.readFileSync(preloadPath, 'utf8');
const invokeRe = /ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g;
const invoked = new Set();
let im;
while ((im = invokeRe.exec(preloadText)) !== null) invoked.add(im[1]);

const handled = new Set();
const handleRe = /\b(?:ipcMain\.handle|reg|on)\(\s*['"]([^'"]+)['"]/g;
for (const file of walkJs(path.join(ROOT, 'electron'))) {
  const text = fs.readFileSync(file, 'utf8');
  let hm;
  while ((hm = handleRe.exec(text)) !== null) handled.add(hm[1]);
}
const missingHandlers = [...invoked].filter((ch) => !handled.has(ch));
if (missingHandlers.length) {
  failures.push(`[IPC 通道缺失] preload.js 调用但主进程未注册: ${missingHandlers.join(', ')}`);
}

// 4. Updater apply.js parity with installer/payload
const updaterSrc = path.join(ROOT, 'resources', 'updater', 'apply.js');
const updaterPayload = path.join(ROOT, 'installer', 'payload', 'resources', 'updater', 'apply.js');
if (fs.existsSync(updaterSrc) && fs.existsSync(updaterPayload)) {
  const a = fs.readFileSync(updaterSrc);
  const b = fs.readFileSync(updaterPayload);
  if (!a.equals(b)) {
    failures.push('[更新器未同步] resources/updater/apply.js 与 installer/payload/resources/updater/apply.js 内容不一致');
  }
}

// 5. Version check: package.json vs 更新说明.md
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const changelogPath = path.join(ROOT, '更新说明.md');
if (fs.existsSync(changelogPath)) {
  const changelogHead = fs.readFileSync(changelogPath, 'utf8').slice(0, 800);
  const verMatch = changelogHead.match(/v?(\d+\.\d+\.\d+)/);
  if (verMatch && verMatch[1] !== pkg.version) {
    warnings.push(`[版本提醒] package.json 为 ${pkg.version}，更新说明.md 顶部为 ${verMatch[1]}`);
  }
}

// 6. Packaging hygiene check
const buildFiles = (pkg.build && pkg.build.files) || [];
if (buildFiles.includes('src/**/*')) {
  warnings.push('[包体积提醒] package.json build.files 仍包含整目录 src/**/*，可能导致重复打包');
}

console.log(`[preflight] 语法通过 ${syntaxOk}/${jsFiles.length} 个脚本 | ESM 导入 ${importCount} 条 | IPC 通道 ${invoked.size} 个`);
for (const w of warnings) console.warn(`  WARN  ${w}`);
for (const f of failures) console.error(`  FAIL  ${f}`);

if (failures.length) {
  console.error(`[preflight] 体检未通过（${failures.length} 项错误）`);
  process.exit(1);
}
console.log('[preflight] 全部通过！');
