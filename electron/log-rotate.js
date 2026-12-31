'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_LOG_ROTATE_MAX_BYTES = 2 * 1024 * 1024;
const logWriteCounts = new Map();

/**
 * 轻量日志轮转：首次写入 + 每 50 次写入检查一次文件体积，超过上限则归档为 `.old` 防止无限膨胀。
 */
function rotateLogIfOversized(file, maxBytes = DEFAULT_LOG_ROTATE_MAX_BYTES) {
  const count = logWriteCounts.get(file) || 0;
  logWriteCounts.set(file, count + 1);
  if (count % 50 !== 0) return false;
  try {
    const stat = fs.statSync(file);
    if (stat.size >= maxBytes) {
      const backup = `${file}.old`;
      try {
        fs.rmSync(backup, { force: true });
      } catch {
        /* ignore */
      }
      fs.renameSync(file, backup);
      return true;
    }
  } catch {
    /* file may not exist yet */
  }
  return false;
}

/**
 * 抽卡失效 authkey 签名持久化存储：
 * 同一份过期缓存只提示一次，避免重启启动器后反复用同一失效链接请求官方接口。
 */
function createExpiredGachaSigStore(getUserDataDir) {
  let cache = null;
  const sigFile = () => path.join(getUserDataDir(), 'gacha-expired-sigs.json');

  function read() {
    if (cache) return cache;
    try {
      const parsed = JSON.parse(fs.readFileSync(sigFile(), 'utf8'));
      cache = parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      cache = {};
    }
    return cache;
  }

  function save(key, signature) {
    const map = read();
    if (map[key] === signature) return false;
    map[key] = signature;
    try {
      fs.writeFileSync(sigFile(), JSON.stringify(map, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
    return true;
  }

  function clear(key) {
    const map = read();
    if (!(key in map)) return false;
    delete map[key];
    try {
      fs.writeFileSync(sigFile(), JSON.stringify(map, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
    return true;
  }

  return { read, save, clear, sigFile };
}

module.exports = {
  DEFAULT_LOG_ROTATE_MAX_BYTES,
  rotateLogIfOversized,
  createExpiredGachaSigStore,
};
