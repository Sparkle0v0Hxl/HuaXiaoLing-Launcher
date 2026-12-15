'use strict';

/*
 * 渠道运行时的“源目录记忆 + 更新后待刷新”状态。
 *
 * server.root 在生成成功后会指向独立运行时目录；真实安装目录必须另外保存在
 * originalRoot / rootDir，否则第二次切服、修复或更新后失效处理都会把运行时
 * 自己误当成基础客户端。标记文件放在运行时目录内，配置丢失时仍能从磁盘恢复。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const STALE_MARKER = '.hxl-runtime-stale.json';

function norm(value) {
  return path.resolve(String(value || '')).replace(/[\\/]+$/, '').toLowerCase();
}

function isInside(dir, parent) {
  if (!dir || !parent) return false;
  const left = norm(dir);
  const right = norm(parent);
  return left === right || left.startsWith(`${right}${path.sep}`);
}

function runtimeRootOf(server) {
  const root = String(server?.root || '').trim();
  return root ? path.resolve(root) : '';
}

function runtimeSourceRoot(server) {
  const candidates = [server?.originalRoot, server?.rootDir];
  for (const value of candidates) {
    const root = String(value || '').trim();
    if (!root) continue;
    const resolved = path.resolve(root);
    if (isInside(resolved, runtimeRootOf(server))) continue;
    return resolved;
  }
  return '';
}

function rememberRuntimeSource(server, sourceRoot, generatedRoot = '') {
  if (!server) return '';
  const source = String(sourceRoot || '').trim();
  if (!source) return runtimeSourceRoot(server);
  const resolved = path.resolve(source);
  // 生成前调用时 server.root 仍是源目录，因此必须显式传 generatedRoot 才能
  // 识别“把运行时自己记成源”的环。运行时当源时应传它背后的 baseRealRoot。
  if (generatedRoot && norm(resolved) === norm(path.resolve(generatedRoot))) {
    return runtimeSourceRoot(server);
  }
  server.originalRoot = resolved;
  server.rootDir = resolved;
  return resolved;
}

function readStaleMarker(runtimeRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimeRoot, STALE_MARKER), 'utf8'));
  } catch {
    return null;
  }
}

function isRuntimeStale(server) {
  if (server?.runtimeStale === true) return true;
  const root = runtimeRootOf(server);
  if (!root) return false;
  return Boolean(readStaleMarker(root));
}

function markRuntimeStale(server, reason = 'source updated') {
  const root = runtimeRootOf(server);
  if (!root) return false;
  // 已删除/未生成的目录不要为了写标记重新创建一棵空树。
  try {
    if (!fs.statSync(root).isDirectory()) return false;
  } catch {
    return false;
  }
  server.runtimeStale = true;
  server.runtimeStaleReason = String(reason || 'source updated').slice(0, 300);
  try {
    fs.mkdirSync(root, { recursive: true });
    const marker = path.join(root, STALE_MARKER);
    const tmp = `${marker}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ stale: true, reason: server.runtimeStaleReason, at: new Date().toISOString() }),
      'utf8'
    );
    // Windows rename 不覆盖已有标记；先删旧标记。标记只是可重建的提示文件。
    try { fs.rmSync(marker, { force: true }); } catch {}
    fs.renameSync(tmp, marker);
    return true;
  } catch {
    // 配置里的内存/持久化标记仍然有效；目录不可写时下次更新还会再尝试。
    return true;
  }
}

async function clearRuntimeStale(server) {
  if (!server) return;
  const root = runtimeRootOf(server);
  if (root) await fsp.rm(path.join(root, STALE_MARKER), { force: true }).catch(() => {});
  // 先删磁盘标记再清内存，避免删除失败时内存被清掉、本次运行却不再刷新。
  delete server.runtimeStale;
  delete server.runtimeStaleReason;
}

/**
 * 真实客户端更新/修复后，把由它生成的其它运行时标为待刷新。
 * updatedServer 自己不能被标记；独立安装、没有源目录关系的客户端也不动。
 */
function markOtherRuntimesStale(game, updatedServer, reason = 'source updated', updatedRootOverride = '') {
  if (!game || !updatedServer) return 0;
  const updatedRoot = path.resolve(String(updatedRootOverride || updatedServer.root || updatedServer.originalRoot || ''));
  if (!updatedRoot) return 0;
  let marked = 0;
  for (const server of game.servers || []) {
    if (!server || server.id === updatedServer.id || server === updatedServer) continue;
    const runtimeRoot = runtimeRootOf(server);
    if (!runtimeRoot || norm(runtimeRoot) === norm(updatedRoot)) continue;
    const source = runtimeSourceRoot(server);
    // 兼容旧数据：没有 originalRoot/rootDir 时，只有明确的运行时标记才可按
    // 同游戏关系标记；有记忆源时则必须精确匹配本次更新的真实目录。
    if (source) {
      if (norm(source) !== norm(updatedRoot)) continue;
    } else if (server.runtimeLinked !== true) {
      continue;
    }
    if (norm(runtimeRoot) === norm(updatedRoot)) continue;
    if (markRuntimeStale(server, reason)) marked += 1;
  }
  return marked;
}

/**
 * 为渠道生成/刷新寻找真实安装目录。
 * 顺序：本行 originalRoot/rootDir → 其它同渠道族行的真实 root → 其它行的记忆源。
 * 只做存在性和主程序校验，不根据目录名猜渠道；调用方仍负责渠道包/清单校验。
 */
function findInstallSource(game, server, { executable = '', channels = null, exclude = [] } = {}) {
  if (!game || !server) return '';
  const allowed = Array.isArray(channels) ? new Set(channels.map(String)) : null;
  const excluded = new Set((Array.isArray(exclude) ? exclude : [exclude]).filter(Boolean).map(norm));
  const ownRuntime = runtimeRootOf(server);
  const rows = game.servers || [];
  const knownRuntimeDirs = new Set(
    rows
      .filter((item) => item && item.runtimeLinked === true)
      .map((item) => norm(item.root))
      .filter(Boolean)
  );
  const usable = (raw) => {
    const root = String(raw || '').trim();
    if (!root) return '';
    const resolved = path.resolve(root);
    if (norm(resolved) === norm(ownRuntime) || knownRuntimeDirs.has(norm(resolved)) || excluded.has(norm(resolved))) return '';
    try {
      if (!fs.statSync(resolved).isDirectory()) return '';
      if (executable && !fs.statSync(path.join(resolved, ...String(executable).split(/[\\/]/))).isFile()) return '';
      return resolved;
    } catch {
      return '';
    }
  };

  const own = usable(runtimeSourceRoot(server));
  if (own) return own;

  const rank = (item) => {
    const channel = String(item.channel || '');
    return channel === 'official' ? 0 : channel === 'bilibili' ? 1 : 2;
  };
  const candidates = rows
    .filter((item) => item && item.id !== server.id && item !== server)
    .filter((item) => !allowed || allowed.has(String(item.channel || '')))
    .sort((a, b) => rank(a) - rank(b));

  for (const item of candidates) {
    const found = usable(item.root) || usable(runtimeSourceRoot(item));
    if (found) return found;
  }
  return '';
}

module.exports = {
  STALE_MARKER,
  findInstallSource,
  isInside,
  runtimeRootOf,
  runtimeSourceRoot,
  rememberRuntimeSource,
  readStaleMarker,
  isRuntimeStale,
  markRuntimeStale,
  clearRuntimeStale,
  markOtherRuntimesStale,
};
