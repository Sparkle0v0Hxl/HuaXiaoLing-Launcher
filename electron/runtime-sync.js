'use strict';

/**
 * 更新后运行时同步执行器（通用底层）。
 *
 * 调用方提供：
 *   · manifest：目标渠道官方清单 [{ rel, size, md5 }]（文件名 + 大小 + 哈希为真值）
 *   · downloadFile(entry, tempPath, { signal })：目标渠道官方下载回调
 *   · sourceRoots：可复用的其它渠道/基础客户端目录
 *
 * 行为：
 *   1. 清单内、允许共享且与官方哈希相同的文件：优先与同内容源硬链接；
 *   2. 差异或缺失文件：走目标渠道官方 downloadFile 下载到临时文件，校验后原子替换；
 *   3. 清单外文件：移入备份目录并写入备份清单（中断后可重新执行续跑）；
 *   4. 可写/渠道态/登录态文件：永不跨渠道共享，也永不跨渠道覆盖。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { mustCopyNotLink, walkFiles } = require('./runtime');
const { replaceWithLink, sameInode } = require('./link');

function cleanRel(rel) {
  return String(rel || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function normKey(rel) {
  return cleanRel(rel).toLowerCase();
}

/** 可写 / 渠道态 / 账号 / 日志文件：绝不参与跨渠道共享或覆盖。 */
function isProtectedPath(rel) {
  const clean = cleanRel(rel);
  if (!clean) return true;
  if (mustCopyNotLink(clean)) return true;
  const base = clean.split('/').pop().toLowerCase();
  return /\.(log|tmp|ini|cfg|lock|pid)$/.test(base);
}

function normalizeManifest(manifest) {
  const byRel = new Map();
  const list = Array.isArray(manifest) ? manifest : Array.from(manifest || []);
  for (const item of list) {
    if (!item) continue;
    const rel = cleanRel(item.rel || item.path || item.file || '');
    if (!rel) continue;
    const sizeValue = item.size == null || item.size === '' ? null : Number(item.size);
    const md5 = String(item.md5 || item.hash || '').toLowerCase();
    byRel.set(normKey(rel), {
      ...item,
      rel,
      size: Number.isFinite(sizeValue) ? sizeValue : null,
      md5,
    });
  }
  return byRel;
}

function md5File(file) {
  return new Promise((resolve) => {
    try {
      const hash = crypto.createHash('md5');
      const stream = fs.createReadStream(file);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(''));
    } catch {
      resolve('');
    }
  });
}

async function fileMatches(file, entry, verifyFile) {
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) return false;
    if (entry.size != null && stat.size !== entry.size) return false;
    if (typeof verifyFile === 'function') return Boolean(await verifyFile(file, entry));
    if (entry.md5) return (await md5File(file)) === entry.md5;
    return true;
  } catch {
    return false;
  }
}

async function downloadToDest(entry, dest, downloadFile, signal, verifyFile) {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${dest}.hxl-sync-${stamp}.tmp`;
  const backup = `${dest}.hxl-sync-${stamp}.old`;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await downloadFile(entry, tmp, { signal });
    const stat = await fsp.stat(tmp);
    if (!stat.isFile()) throw new Error('下载器没有生成临时文件');
    if (entry.size != null && stat.size !== entry.size) {
      throw new Error(`下载文件大小不符：期望 ${entry.size}，实际 ${stat.size}`);
    }
    if (entry.md5) {
      const actual = await md5File(tmp);
      if (actual !== entry.md5) throw new Error('下载文件 MD5 校验失败');
    } else if (typeof verifyFile === 'function' && !(await verifyFile(tmp, entry))) {
      throw new Error('下载文件哈希校验失败');
    }
    let backedUp = false;
    try {
      await fsp.rename(dest, backup);
      backedUp = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    try {
      await fsp.rename(tmp, dest);
    } catch (error) {
      if (backedUp) {
        try {
          await fsp.rename(backup, dest);
          backedUp = false;
        } catch {
          /* 保留 backup */
        }
      }
      throw error;
    }
    if (backedUp) {
      try { await fsp.rm(backup, { force: true }); } catch { /* ignore */ }
    }
  } catch (error) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

/**
 * 把 runtimeRoot 对齐到官方清单。
 * @returns {Promise<{ok:boolean, kept:number, linked:number, downloaded:number,
 *   deleted:number, protectedKept:number, failed:Array<{rel:string,message:string}>,
 *   backupDir:string, backupManifest:string}>}
 */
async function syncRuntimeTree({
  runtimeRoot,
  manifest,
  downloadFile,
  sourceRoots = [],
  backupDir = '',
  isProtected = isProtectedPath,
  verifyFile = null,
  onProgress = () => {},
  signal,
} = {}) {
  if (!runtimeRoot) throw new Error('syncRuntimeTree 需要 runtimeRoot');
  const isProtectedFn = typeof isProtected === 'function' ? isProtected : isProtectedPath;
  const entries = normalizeManifest(manifest);
  const result = {
    ok: true,
    kept: 0,
    linked: 0,
    downloaded: 0,
    deleted: 0,
    protectedKept: 0,
    failed: [],
    backupDir: '',
    backupManifest: '',
  };
  await fsp.mkdir(runtimeRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const resolvedBackupDir = backupDir
    || path.join(path.dirname(runtimeRoot), '.hxl-sync-backup', path.basename(runtimeRoot), stamp);
  const backupManifestPath = path.join(resolvedBackupDir, 'backup-manifest.json');

  const total = entries.size;
  let processed = 0;
  for (const entry of entries.values()) {
    if (signal && signal.cancelled) break;
    processed += 1;
    const dest = path.join(runtimeRoot, ...entry.rel.split('/'));
    let destStat = null;
    try {
      destStat = await fsp.stat(dest);
    } catch {
      destStat = null;
    }
    const destExists = Boolean(destStat && destStat.isFile());

    if (isProtectedFn(entry.rel)) {
      if (destExists) {
        result.protectedKept += 1;
        onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'protected' });
        continue;
      }
      if (typeof downloadFile === 'function') {
        try {
          await downloadToDest(entry, dest, downloadFile, signal, verifyFile);
          result.downloaded += 1;
          onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'download-protected' });
        } catch (error) {
          result.failed.push({ rel: entry.rel, message: error.message });
        }
      } else {
        result.failed.push({ rel: entry.rel, message: '缺少受保护文件且没有下载器' });
      }
      continue;
    }

    let sourceCandidate = '';
    let alreadyLinked = false;
    /*
     * 先判「目标是否已经和某个源同 inode」：同 inode 只核一份内容就够，
     * 不必对目标和源各算一次 MD5（大清单 / 大文件时是两倍读盘）。
     */
    for (const root of sourceRoots || []) {
      if (!root) continue;
      const candidate = path.join(root, ...entry.rel.split('/'));
      if (path.resolve(candidate).toLowerCase() === path.resolve(dest).toLowerCase()) continue;
      if (destExists && (await sameInode(candidate, dest))) {
        if (await fileMatches(candidate, entry, verifyFile)) alreadyLinked = true;
        continue;
      }
      if (!(await fileMatches(candidate, entry, verifyFile))) continue;
      sourceCandidate = candidate;
      break;
    }
    if (alreadyLinked) {
      result.kept += 1;
      onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'kept' });
      continue;
    }

    if (sourceCandidate) {
      try {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await replaceWithLink(sourceCandidate, dest);
        result.linked += 1;
        onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'link' });
        continue;
      } catch (error) {
        /* 链接失败：本地目标若已是官方内容就先保留，否则记为失败 */
        if (destExists && (await fileMatches(dest, entry, verifyFile))) {
          result.kept += 1;
          onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'kept' });
          continue;
        }
        result.failed.push({ rel: entry.rel, message: error.message });
        continue;
      }
    }

    if (destExists && (await fileMatches(dest, entry, verifyFile))) {
      result.kept += 1;
      onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'kept' });
      continue;
    }

    if (typeof downloadFile === 'function') {
      try {
        await downloadToDest(entry, dest, downloadFile, signal, verifyFile);
        result.downloaded += 1;
        onProgress({ phase: 'sync', processed, total, current: entry.rel, action: 'download' });
      } catch (error) {
        result.failed.push({ rel: entry.rel, message: error.message });
      }
      continue;
    }

    result.failed.push({ rel: entry.rel, message: '缺少下载器且找不到同内容源' });
  }

  // 清单外文件：移入备份目录并更新备份清单；受保护文件永不删除。
  const files = await walkFiles(runtimeRoot, signal);
  const manifestKeys = new Set(entries.keys());
  const moved = [];
  let backupReady = false;
  const ensureBackupManifest = async () => {
    if (backupReady) return;
    await fsp.mkdir(resolvedBackupDir, { recursive: true });
    await fsp.writeFile(
      backupManifestPath,
      JSON.stringify({ createdAt: new Date().toISOString(), runtimeRoot, files: moved }, null, 2),
      'utf8'
    );
    backupReady = true;
    result.backupDir = resolvedBackupDir;
    result.backupManifest = backupManifestPath;
  };

  for (const file of files) {
    if (signal && signal.cancelled) break;
    const rel = cleanRel(file.rel);
    if (!rel) continue;
    const base = rel.split('/').pop();
    if (base.startsWith('.hxl-')) continue;
    const key = normKey(rel);
    if (manifestKeys.has(key)) continue;
    if (isProtectedFn(rel)) {
      result.protectedKept += 1;
      continue;
    }
    const dest = path.join(runtimeRoot, ...rel.split('/'));
    try {
      const stat = await fsp.stat(dest);
      if (!stat.isFile()) continue;
      await ensureBackupManifest();
      const backupFile = path.join(resolvedBackupDir, ...rel.split('/'));
      await fsp.mkdir(path.dirname(backupFile), { recursive: true });
      await fsp.rename(dest, backupFile);
      moved.push({ rel, backupRel: rel, size: stat.size, movedAt: new Date().toISOString() });
      await fsp.writeFile(
        backupManifestPath,
        JSON.stringify({ createdAt: new Date().toISOString(), runtimeRoot, files: moved }, null, 2),
        'utf8'
      );
      result.deleted += 1;
      onProgress({ phase: 'cleanup', current: rel, deleted: result.deleted });
    } catch (error) {
      result.failed.push({ rel, message: error.message });
    }
  }

  result.ok = result.failed.length === 0;
  onProgress({ phase: 'done', ...result });
  return result;
}

module.exports = {
  isProtectedPath,
  normalizeManifest,
  md5File,
  syncRuntimeTree,
};
