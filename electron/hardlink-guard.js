'use strict';

/**
 * 硬链接安全守卫（2026-11-26）。
 *
 * 背景：游戏运行中做「硬链接生成」「修复」「切换渠道」会改到目标目录里的文件。
 * 如果游戏/官方启动器正持有句柄，轻则 EPERM/EBUSY 中断任务，重则覆盖到一半、
 * 运行时变成半新半旧。这里把四件事集中起来：
 *
 *   1. 进程探活：按可执行文件路径前缀找出真正在跑的游戏进程；
 *   2. 启动占位：调用方在 spawn 之后立即占位，生成任务据此避让（见 main.js 的 launching）；
 *   3. EPERM 中文提示：把 Node 的「操作不支持 / EPERM」翻译成可操作的话；
 *   4. rename 前占用探测：写入前先试开目标文件，被占用就跳过/报错，绝不硬写。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { powershellExe } = require('./ps-path');

function norm(p) {
  return String(p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/** 一次快照查出匹配任意目录前缀的进程，避免多目录循环重复起 PowerShell 阻塞主进程。 */
function listProcessesFromRoots(roots) {
  const dirs = roots.map(norm).filter(Boolean);
  if (!dirs.length) return [];
  const listExpr = dirs.map((d) => psQuote(d)).join(',');
  const script = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;
$roots=@(${listExpr});
$list=@(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  if (-not $_.ExecutablePath) { return $false }
  $ep=$_.ExecutablePath.ToLower();
  foreach ($r in $roots) {
    if ($ep -eq $r -or $ep.StartsWith($r + '\\')) { return $true }
  }
  return $false
} | Select-Object ProcessId,Name,ExecutablePath);
$list | ConvertTo-Json -Compress`;
  try {
    const out = execFileSync(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: 20000, windowsHide: true }
    ).trim();
    if (!out) return [];
    const data = JSON.parse(out);
    return (Array.isArray(data) ? data : [data]).filter(Boolean).map((x) => ({
      pid: Number(x.ProcessId) || 0,
      name: String(x.Name || ''),
      exe: String(x.ExecutablePath || ''),
    }));
  } catch {
    return [];
  }
}

/**
 * 通用辅助进程名：崩溃处理器 / 崩溃上报 / 平台注入器这类程序。
 *
 * 这些程序**不属于任何具体游戏**：只要机器上有同类游戏（甚至别的软件）在跑，
 * 就可能带起它们。如果拿根目录里的同名 exe 去 tasklist 查，会把「别的游戏
 * 带起来的崩溃处理器」误判成「本游戏在运行」，导致硬链接被无谓拒绝。
 *
 * 蓝色星原客户端第一层就有 `UnityCrashHandler64.exe`（Unity 通用崩溃处理器），
 * 任何 Unity 游戏在跑都会带起它，是 2026-11-28 报障的直接原因。
 */
const GENERIC_HELPER_NAMES = new Set([
  'unitycrashhandler',
  'unitycrashhandler64',
  'unitycrashhandler32',
  'crashpad_handler',
  'crashpadhandler',
  'werfault',
  'werfaultui',
  'wercore',
  'wersvc',
  'dwm',
  'explorer',
  'audiodg',
  'zfgamebrowser',
  'uninst',
  'uninstall',
  'unins000',
  'setup',
  'dxsetup',
  'vc_redist.x64',
  'vc_redist.x86',
  'launcher',
]);

/** 兜底：汇总多个根目录第一层的 exe 名字，只跑一次 tasklist 查同名进程。 */
function listProcessesByNamesForRoots(roots) {
  const nameSet = new Set();
  for (const root of roots) {
    const dir = String(root || '');
    if (!dir) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile() || !/\.exe$/i.test(e.name)) continue;
        const base = e.name.replace(/\.exe$/i, '').toLowerCase();
        if (base && !GENERIC_HELPER_NAMES.has(base)) nameSet.add(base);
      }
    } catch {
      /* 目录不存在或无权读取时跳过 */
    }
  }
  if (!nameSet.size) return [];
  try {
    const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    const hit = [];
    for (const line of out.split(/\r?\n/)) {
      const cols = line.split('","').map((x) => x.replace(/^"|"$/g, ''));
      const image = (cols[0] || '').replace(/\.exe$/i, '');
      if (!image) continue;
      if (nameSet.has(image.toLowerCase())) {
        hit.push({ pid: Number(cols[1]) || 0, name: image + '.exe', exe: '' });
      }
    }
    return hit;
  } catch {
    return [];
  }
}

/** 找出从这些目录启动的进程（单次快照合并两种探测），按 pid 去重。 */
function findRunningProcesses(roots) {
  const dirs = [...new Set((Array.isArray(roots) ? roots : [roots]).filter(Boolean))];
  if (!dirs.length) return [];
  const map = new Map();
  for (const p of listProcessesFromRoots(dirs)) map.set(p.pid, p);
  for (const p of listProcessesByNamesForRoots(dirs)) if (!map.has(p.pid)) map.set(p.pid, p);
  return [...map.values()];
}

/**
 * 生成/修复/切服前的强校验：有任何进程从这些目录启动就拒绝。
 * @param {string|string[]} roots
 * @param {string} [action] 动作名，用于文案
 */
function assertNoGameRunning(roots, action = '生成硬链接') {
  const procs = findRunningProcesses(roots);
  if (!procs.length) return true;
  const names = [...new Set(procs.map((p) => p.name || ('PID ' + p.pid)))].join('、');
  throw new Error(
    `检测到游戏或官方启动器正在运行（${names}）。为避免硬链接写入时被占用、把运行时改坏，` +
      `请先完全退出游戏和官方启动器，再${action}。`
  );
}

/**
 * rename / 覆盖前的占用探测。
 *
 * Windows 上「文件被占用」最可靠的探测是拿一次写句柄：打开失败（EPERM/EBUSY/EACCES）
 * 就是被独占。只读打开挡不住共享读，所以这里用 'r+'。不存在返回 false。
 * @param {string} file
 * @returns {boolean}
 */
function isFileLocked(file) {
  try {
    const fd = fs.openSync(file, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    return true;
  }
}

/** 把文件系统错误翻译成用户能照着操作的中文。 */
function humanizeFsError(error, what) {
  const code = String((error && error.code) || '');
  const raw = String((error && error.message) || error || '');
  if (/EPERM|EACCES|EBUSY/.test(code) || /EPERM|EACCES|EBUSY|占用|permission denied/i.test(raw)) {
    return (
      `${what}：目标文件被其它进程占用或权限不足。` +
      '请先完全退出游戏与官方启动器；若仍失败，请以管理员身份运行启动器后重试。'
    );
  }
  if (code === 'ENOSPC') {
    return `${what}：磁盘空间不足。请清理该盘空间后重试。`;
  }
  return `${what}：${raw || code || '未知错误'}`;
}

module.exports = {
  findRunningProcesses,
  assertNoGameRunning,
  isFileLocked,
  humanizeFsError,
};
