'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const STALE_FILE = '.hxl-runtime-stale.json';

function runtimeMetaPath(runtimeRoot) {
  return path.join(String(runtimeRoot || ''), STALE_FILE);
}

async function readRuntimeState(runtimeRoot) {
  try {
    const raw = await fsp.readFile(runtimeMetaPath(runtimeRoot), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function isRuntimeStale(runtimeRoot) {
  if (!runtimeRoot) return false;
  try {
    return fs.existsSync(runtimeMetaPath(runtimeRoot));
  } catch {
    return false;
  }
}

async function markRuntimeStale(runtimeRoot, info = {}) {
  const next = {
    ...(await readRuntimeState(runtimeRoot)),
    stale: true,
    staleAt: new Date().toISOString(),
    ...info,
  };
  await fsp.mkdir(runtimeRoot, { recursive: true });
  await fsp.writeFile(runtimeMetaPath(runtimeRoot), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function clearRuntimeStale(runtimeRoot) {
  try {
    await fsp.rm(runtimeMetaPath(runtimeRoot), { force: true });
  } catch {
    /* ignore */
  }
}

module.exports = {
  STALE_FILE,
  runtimeMetaPath,
  readRuntimeState,
  isRuntimeStale,
  markRuntimeStale,
  clearRuntimeStale,
};
