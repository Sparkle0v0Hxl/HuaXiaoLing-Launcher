'use strict';

/**
 * 加密凭据存取模块（electron/secret-store.js）。
 *
 * 保护机制：
 *   1. 写操作串行队列（opQueue）：所有 saveSecret 严格排队执行，loadSecret 先等在途写完成，
 *      彻底杜绝开机多模块并发写 sessions.enc.json 互相覆盖或读到半截空文件。
 *   2. 原子写 + 滚动备份（sessions.enc.json.bak）：写唯一临时文件 → fsync → 备份旧有效文件 →
 *      rename 替换（带 Windows EPERM/EBUSY 短重试），断电/强杀不留空文件。
 *   3. 损坏保护：区分 ENOENT（真无文件）与损坏/空文件，损坏时自动回退 .bak 或内存最近有效副本，
 *      绝不静默当成 {} 覆盖清掉其它账号凭据。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, safeStorage } = require('electron');

const fsp = fs.promises;

let opQueue = Promise.resolve();
let lastGoodSecrets = null;

function secretFile() {
  return path.join(app.getPath('userData'), 'sessions.enc.json');
}

function backupFile(target) {
  return `${target}.bak`;
}

async function parseSecretFile(filePath) {
  let raw;
  try {
    raw = await fsp.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { status: 'missing', data: {} };
    return { status: 'error', data: null, error };
  }
  if (!raw || !raw.trim()) return { status: 'corrupt', data: null };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'corrupt', data: null };
    }
    return { status: 'ok', data: parsed };
  } catch {
    return { status: 'corrupt', data: null };
  }
}

async function quarantineCorrupt(filePath) {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.copyFile(filePath, `${filePath}.corrupt-${stamp}`);
  } catch {
    /* ignore */
  }
}

async function readSecretsSafe() {
  const target = secretFile();
  const primary = await parseSecretFile(target);
  if (primary.status === 'ok') {
    lastGoodSecrets = { ...primary.data };
    return { ...primary.data };
  }

  const bak = await parseSecretFile(backupFile(target));
  if (bak.status === 'ok') {
    console.warn('[secret-store] sessions.enc.json 异常，已从 .bak 自动恢复凭据');
    lastGoodSecrets = { ...bak.data };
    return { ...bak.data };
  }

  if (lastGoodSecrets && typeof lastGoodSecrets === 'object') {
    console.warn('[secret-store] sessions.enc.json 暂时不可读，已回退内存有效副本');
    return { ...lastGoodSecrets };
  }

  if (primary.status === 'missing' && bak.status === 'missing') {
    return {};
  }

  await quarantineCorrupt(target);
  throw new Error('sessions.enc.json 损坏且无有效备份，已拒绝以空对象覆盖');
}

async function renameWithRetry(from, to) {
  const retryCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
  let lastErr = null;
  for (let i = 0; i < 6; i += 1) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (error) {
      lastErr = error;
      if (!error || !retryCodes.has(error.code) || i === 5) break;
      await new Promise((r) => setTimeout(r, 40 * (i + 1)));
    }
  }
  throw lastErr;
}

async function atomicWriteSecrets(secrets) {
  const target = secretFile();
  const dir = path.dirname(target);
  await fsp.mkdir(dir, { recursive: true });

  const payload = JSON.stringify(secrets);
  const temp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;

  let handle = null;
  try {
    handle = await fsp.open(temp, 'w', 0o600);
    await handle.writeFile(payload, 'utf8');
    try {
      await handle.sync();
    } catch {
      /* 某些文件系统不支持 fsync，忽略 */
    }
    await handle.close();
    handle = null;

    // 滚动备份：仅当现有主文件合法时才更新 .bak，避免坏文件盖掉好备份
    const cur = await parseSecretFile(target);
    if (cur.status === 'ok') {
      await fsp.copyFile(target, backupFile(target)).catch(() => {});
    }

    await renameWithRetry(temp, target);
    lastGoodSecrets = { ...secrets };
  } catch (error) {
    if (handle) {
      try { await handle.close(); } catch { /* ignore */ }
    }
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

function enqueue(task) {
  const next = opQueue.catch(() => {}).then(task);
  opQueue = next.catch(() => {});
  return next;
}

async function loadSecret(name) {
  if (!safeStorage.isEncryptionAvailable()) return '';
  await opQueue.catch(() => {});
  let secrets;
  try {
    secrets = await readSecretsSafe();
  } catch (error) {
    console.warn('[secret-store] 读取凭据失败：', error && error.message);
    return '';
  }
  const encoded = secrets[name];
  if (!encoded) return '';
  try {
    return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
  } catch {
    return '';
  }
}

async function saveSecret(name, value) {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return enqueue(async () => {
    try {
      const secrets = await readSecretsSafe();
      if (value) secrets[name] = safeStorage.encryptString(String(value)).toString('base64');
      else delete secrets[name];
      await atomicWriteSecrets(secrets);
      return true;
    } catch (error) {
      console.warn('[secret-store] 保存凭据失败：', name, error && error.message);
      return false;
    }
  });
}

module.exports = { loadSecret, saveSecret, secretFile };
