'use strict';

/*
 * 跨客户端硬链接复用。
 *
 * 场景：同一台机器上装了两份同一款游戏（官服 + 国际服、官服 + B服），
 * 其中一份已经更新到目标版本，另一份要更新。两份客户端的资源包有大量文件
 * 内容完全一样（官方同一个构建产物），没必要再下一遍 —— 直接把已经存在
 * 的那份硬链接过来，秒完成、不占额外空间。
 *
 * 这里只负责「找候选路径 + 建链接」，命中判定交给调用方：
 * sophon 与预下载各自有分块清单，校验口径必须和它们「本地文件算不算已就位」
 * 的判定完全一致，不能另起一套，否则会出现「这里说命中、那边又重新下」。
 */

const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

/*
 * 数据目录名的国服 / 国际服差异。原神是唯一需要交叉的：
 * 国服 YuanShen_Data，国际服 GenshinImpact_Data（连 exe 名也不同）。
 * 星铁 / 绝区零 两边同名，不需要映射。
 */
const DATA_DIR_ALIASES = {
  genshin: [['YuanShen_Data', 'GenshinImpact_Data']],
};

/** 路径归一化：比较用，Windows 不区分大小写，顺带吃掉尾部斜杠。 */
function norm(value) {
  return String(path.resolve(String(value || '')).replace(/[\\/]+$/, '')).toLowerCase();
}

/** 所在磁盘卷。硬链接的硬限制：两个路径必须同一卷。 */
function driveOf(value) {
  try {
    return path.parse(path.resolve(String(value || ''))).root.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 一个清单里的相对路径，在某客户端根目录下对应的所有候选绝对路径。
 * 顺序：先同相对路径，再数据目录交叉命名的等价路径。
 */
function candidatesUnder(root, relative, gameKey) {
  const rel = String(relative || '').replace(/\\/g, '/');
  if (!rel) return [];
  const join = (value) => path.join(root, ...value.split('/'));
  const out = [join(rel)];
  for (const [a, b] of DATA_DIR_ALIASES[gameKey] || []) {
    if (rel === a) out.push(join(b));
    else if (rel.startsWith(`${a}/`)) out.push(join(`${b}${rel.slice(a.length)}`));
    else if (rel === b) out.push(join(a));
    else if (rel.startsWith(`${b}/`)) out.push(join(`${a}${rel.slice(b.length)}`));
  }
  return out;
}

/**
 * 挑出真正能当源的客户端目录。
 *
 * 跨卷的直接丢掉：跨卷既不能硬链接，退化成复制又要读一遍 + 写一遍（双份 IO），
 * 还不如老老实实按分块下载 —— 那份 IO 开销只会让更新更慢。
 */
function usableSources(sources, { targetRoot, excludeRoots = [] } = {}) {
  const targetDrive = driveOf(targetRoot);
  const blocked = new Set([norm(targetRoot), ...excludeRoots.map((item) => norm(item))]);
  const seen = new Set();
  const out = [];
  for (const raw of sources || []) {
    if (!raw) continue;
    const root = path.resolve(String(raw));
    const key = norm(root);
    if (!key || key === norm('')) continue;
    if (blocked.has(key) || seen.has(key)) continue;
    // 只有两边都在同一卷上才可能建硬链接
    if (!targetDrive || driveOf(root) !== targetDrive) continue;
    let stat;
    try {
      stat = fs.statSync(root);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

/**
 * 把已经校验过的源文件安全放到 target。
 *
 * 先在目标同目录建临时硬链接 / 临时副本，再把旧目标改名让出路径，最后 rename
 * 提交。旧实现先 unlink(target) 且忽略失败，随后 link 可能因 EEXIST 失败并退化
 * 成 copyFile；copyFile 会截断已存在的旧硬链接，把共享同一 inode 的另一个客户端
 * 一起改写。这里在删除/改名失败时绝不原地写，失败会把旧路径还原。
 */
async function placeReusedFile(candidate, target, { allowCopy = false, forceCopy = false } = {}) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${target}.hxl-reuse-${stamp}`;
  const backup = `${target}.hxl-old-${stamp}`;
  let made = false;
  let linked = false;
  try {
    try {
      if (forceCopy) {
        await fsp.copyFile(candidate, tmp);
      } else {
        await fsp.link(candidate, tmp);
        linked = true;
      }
    } catch (error) {
      if (!allowCopy && !forceCopy) throw error;
      if (!forceCopy) await fsp.copyFile(candidate, tmp);
    }
    made = true;

    let oldMoved = false;
    try {
      await fsp.rename(target, backup);
      oldMoved = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    try {
      await fsp.rename(tmp, target);
    } catch (error) {
      if (oldMoved) await fsp.rename(backup, target).catch(() => {});
      throw error;
    }

    if (oldMoved) {
      await fsp.rm(backup, { force: true, maxRetries: 3, retryDelay: 100 }).catch((error) => {
        console.warn(`[link-source] 旧文件清理失败：${backup}（${error?.message || error}）`);
      });
    }
    return { linked };
  } finally {
    if (made) await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

/**
 * 尝试从别的客户端目录复用同一个文件。
 *
 * match(candidatePath) 由调用方给（sophon 是 quickFileMatches，预下载是它自己那份），
 * 命中就 unlink 目标再 link 源。unlink 不会影响源：目标之前可能是别的硬链接，
 * 断开的是那一条路径，源文件的数据仍然完好。
 */
async function reuseFromSources({ file, target, gameKey, sources, match }) {
  if (!file || !target || !Array.isArray(sources) || !sources.length) return { ok: false };
  /*
   * 清单项里的相对路径字段各游戏叫法不同：米哈游叫 file，终末地叫 path。
   * 这里兜一下，免得调用方少写一层映射就静默失效（表现为「明明有源还是全量下载」，
   * 而且不报错，极难查）。
   */
  const relative = String(file.file || file.path || '');
  if (!relative) return { ok: false };
  const targetKey = norm(target);
  for (const root of sources) {
    for (const candidate of candidatesUnder(root, relative, gameKey)) {
      if (norm(candidate) === targetKey) continue;
      let hit = false;
      try {
        hit = Boolean(await match(candidate));
      } catch {
        hit = false;
      }
      if (!hit) continue;
      try {
        return { ok: true, source: candidate, ...(await placeReusedFile(candidate, target)) };
      } catch {
        /*
         * 同卷建链失败时允许退化为复制，但复制也必须经过临时文件与断链替换，
         * 不能直接 copyFile 到已存在的目标（会写穿旧硬链接）。
         */
        try {
          return { ok: true, source: candidate, ...(await placeReusedFile(candidate, target, { allowCopy: true })) };
        } catch {
          /* 换下一个候选 */
        }
      }
    }
  }
  return { ok: false };
}

/**
 * 按「固定名字」在别的客户端目录下复用同一个文件。
 *
 * 与 reuseFromSources 的区别：那边处理的是「游戏清单里的相对路径」，这边处理的是
 * 「我们自己的暂存目录」（预下载的 chunk/、ldiff/、终末地的 Diffs/）。
 * 这些目录里的文件名是内容寻址的（chunk id、补丁包 id、分包名），两个客户端
 * 只要指向同一个官方构建，文件名就一样、内容也一样，所以可以按名字直接找。
 *
 * 命中判定仍由调用方给（自带 size + md5/hash 校验），这里只负责定位与建链接。
 * 同卷用硬链接，跨卷退复制 —— 预下载本来就是「要从网上拉一份」，本地复制一遍
 * 无论如何都比走网络快，所以这边**不**像 usableSources 那样按卷过滤。
 */
async function reuseNamedFile({ target, roots, subdir = '', name, match }) {
  if (!target || !Array.isArray(roots) || !roots.length || !name) return { ok: false };
  const parts = String(name).replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return { ok: false };
  const subParts = String(subdir || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const targetKey = norm(target);
  for (const root of roots) {
    if (!root) continue;
    const candidate = path.join(path.resolve(String(root)), ...subParts, ...parts);
    if (norm(candidate) === targetKey) continue;
    let hit = false;
    try {
      hit = Boolean(await match(candidate));
    } catch {
      hit = false;
    }
    if (!hit) continue;
    try {
      return { ok: true, source: candidate, ...(await placeReusedFile(candidate, target)) };
    } catch {
      try {
        return { ok: true, source: candidate, ...(await placeReusedFile(candidate, target, { allowCopy: true })) };
      } catch {
        /* 换下一个源 */
      }
    }
  }
  return { ok: false };
}

module.exports = {
  candidatesUnder,
  usableSources,
  reuseFromSources,
  reuseNamedFile,
  placeReusedFile,
  driveOf,
  DATA_DIR_ALIASES,
};
