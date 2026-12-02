'use strict';

/*
 * 绝区零：国际服运行时补齐 ZenlessZoneZero_Data\Persistent 层。
 *
 * ══ 为什么需要这个模块 ═══════════════════════════════════════════════
 *
 * 绝区零的资源分两层放：
 *   · ZenlessZoneZero_Data\StreamingAssets\Blocks、Video  —— 安装包自带的基础层（只读）
 *   · ZenlessZoneZero_Data\Persistent\Blocks、Video、Audio —— 游戏按**当前渠道的版本清单**
 *     核对后自己落位的运行时层（可写）
 *
 * 「生成一份」原来只做按路径硬链接：把源渠道的文件原样铺到目标目录。
 * 问题是官服自己的 Persistent 层本来就只有 247 个 Blocks / 60 个 Video，
 * 铺过去也还是那点东西；游戏启动后按国际服清单核对，发现 Persistent 层缺 20 多 G，
 * 就自己再下一遍 —— 表现为「硬链接时下了 13G，进游戏又下 20 多 G」。
 *
 * ══ 数据来源（2026-12-02 实测）══════════════════════════════════════
 *
 * 用户手动下完国际服后，拿它的完整目录当基线统计整个 Persistent 层：
 *   总文件 2,159 个 / 23.76 GB
 *   官服能找到同名同大小的   1,888 个 / 22.49 GB   ← 可以直接拷贝复用
 *   官服没有、游戏会自己补的    271 个 /  1.27 GB
 *
 * 也就是说：铺好这一层，用户切服后只需要游戏自己补 1.27 GB，而不是 23.76 GB。
 * 清单固化在 resources/zzz-global/persistent-baseline.json（每条 rel/size/md5 + 官服候选路径）。
 *
 * ══ 为什么必须拷贝、不能硬链接 ══════════════════════════════════════
 *
 * Persistent 是游戏运行时**会写**的目录（实测 964 个 .blk 的时间戳全是游戏启动后写入的）。
 * 硬链接到官服 StreamingAssets 里的只读资源，游戏写国际服那一份就会顺着同一个 inode
 * 改坏官服本体 —— 这正是之前踩过的坑。所以这一层一律拷贝，写前还要先断链兜底。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const STAMP = '.hxl-zzz-persistent.json';
const DATA_FILE = 'persistent-baseline.json';

/** 基线清单缓存（同一进程只解一次）。 */
let baselineCache = null;

function loadBaseline() {
  if (baselineCache) return baselineCache;
  const roots = [];
  try {
    if (process.resourcesPath) roots.push(process.resourcesPath);
  } catch {
    /* 非 Electron 环境 */
  }
  roots.push(path.join(__dirname, '..', 'resources'));
  for (const root of roots) {
    const file = path.join(root, 'zzz-global', DATA_FILE);
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed.files) || !parsed.files.length) continue;
      baselineCache = parsed;
      return baselineCache;
    } catch {
      /* 换下一个根目录 */
    }
  }
  return null;
}

function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function readStamp(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, STAMP), 'utf8'));
  } catch {
    return null;
  }
}

function writeStamp(root, data) {
  try {
    fs.writeFileSync(path.join(root, STAMP), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    /* 写不进去只是下次会重新校验 */
  }
}

/**
 * 原子替换一个文件（先断链再落位）。
 *
 * 目标可能是硬链接（虽然这一层正常不该有，但历史运行时里可能有），
 * 直接 open('w') 会顺着 inode 写穿到官服。
 */
async function placeFile(dest, data) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.hxl-new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await fsp.writeFile(tmp, data);
  const parked = `${dest}.hxl-old-${Date.now()}`;
  let parkedOk = false;
  try {
    await fsp.rename(dest, parked);
    parkedOk = true;
  } catch {
    /* 目标不存在 */
  }
  await fsp.rename(tmp, dest);
  if (parkedOk) await fsp.rm(parked, { force: true }).catch(() => {});
}

/**
 * 给国际服运行时补齐 Persistent 层。
 *
 * @param {object} opts
 * @param {string} opts.targetRoot   渠道运行时根目录
 * @param {string} opts.baseRoot     基础客户端（官服/B服）根目录，用于找同内容文件
 * @param {string[]} [opts.linkSources] 其它渠道客户端根目录（同为候选来源）
 * @param {(msg:string)=>void} [opts.onLog]
 * @param {(p:object)=>void} [opts.onProgress]
 * @param {object} [opts.signal]
 * @returns {Promise<{ok:boolean, skipped?:boolean, copied?:number, copiedBytes?:number,
 *                    missing?:number, missingBytes?:number, errors?:string[], note?:string}>}
 */
async function applyGlobalPersistent({
  targetRoot,
  baseRoot,
  linkSources = [],
  onLog = () => {},
  onProgress = () => {},
  signal,
} = {}) {
  const dir = path.resolve(String(targetRoot || ''));
  if (!dir || !fs.existsSync(dir)) {
    return { ok: false, errors: [`目标目录不存在：${dir}`], copied: 0, copiedBytes: 0 };
  }

  const baseline = loadBaseline();
  if (!baseline) {
    return {
      ok: false,
      errors: [`缺少绝区零国际服基线清单 ${DATA_FILE}（resources/zzz-global 下）`],
      copied: 0,
      copiedBytes: 0,
    };
  }

  /* 已应用过且清单版本一致：跳过（避免每次启动都全量核一遍） */
  const stamp = readStamp(dir);
  if (stamp && stamp.baselineAt === baseline.generatedAt) {
    return { ok: true, skipped: true, note: 'Persistent 层已补齐' };
  }

  /* 候选来源：基础客户端优先，其次其它渠道客户端 */
  const roots = [baseRoot, ...linkSources]
    .map((r) => (r ? path.resolve(String(r)) : ''))
    .filter((r, i, arr) => r && fs.existsSync(r) && arr.indexOf(r) === i);

  const total = baseline.files.length;
  let copied = 0;
  let copiedBytes = 0;
  let present = 0;
  let missing = 0;
  let missingBytes = 0;
  const errors = [];
  let index = 0;

  for (const item of baseline.files) {
    if (signal && signal.cancelled) {
      return { ok: false, cancelled: true, copied, copiedBytes, missing, missingBytes, errors };
    }
    index += 1;
    if (index % 100 === 0) {
      onProgress({
        phase: 'persistent',
        processed: index,
        total,
        current: `补齐绝区零国际服资源层 ${index}/${total}`,
      });
    }

    const dest = path.join(dir, item.rel);

    /* 目标已经对了：只比 size 就够（同一份清单，size 一致且是我们写的） */
    try {
      const st = await fsp.stat(dest);
      if (st.size === item.size) {
        present += 1;
        continue;
      }
    } catch {
      /* 不存在，往下找来源 */
    }

    /* 找不到官服候选（mirror 为空）：留给游戏自己补，不阻塞 */
    if (!item.mirror) {
      missing += 1;
      missingBytes += item.size;
      continue;
    }

    /* 依次在各来源根目录里找那个 mirror 路径 */
    let sourceFile = '';
    for (const root of roots) {
      const cand = path.join(root, item.mirror);
      try {
        const st = await fsp.stat(cand);
        if (st.isFile() && st.size === item.size) {
          sourceFile = cand;
          break;
        }
      } catch {
        /* 换下一个来源 */
      }
    }
    if (!sourceFile) {
      missing += 1;
      missingBytes += item.size;
      continue;
    }

    try {
      const buf = await fsp.readFile(sourceFile);
      const md5 = crypto.createHash('md5').update(buf).digest('hex');
      if (md5 !== item.md5) {
        /* 同名同大小但内容不同：宁可不放，让游戏自己补，也不要放错文件 */
        missing += 1;
        missingBytes += item.size;
        onLog(`[zzz] 跳过内容不一致的 ${item.rel}`);
        continue;
      }
      await placeFile(dest, buf);
      copied += 1;
      copiedBytes += item.size;
    } catch (error) {
      errors.push(`${item.rel}: ${String((error && error.message) || error)}`);
    }
  }

  if (!errors.length) {
    writeStamp(dir, {
      baselineAt: baseline.generatedAt,
      at: new Date().toISOString(),
      copied,
      present,
      missing,
    });
  }

  const gb = (n) => (n / 1024 ** 3).toFixed(2) + ' GB';
  onLog(
    `[zzz] 国际服资源层：复用 ${copied} 个（${gb(copiedBytes)}）/ 已就绪 ${present} 个` +
      ` / 留给游戏自补 ${missing} 个（${gb(missingBytes)}）/ 失败 ${errors.length}`
  );
  return { ok: errors.length === 0, copied, copiedBytes, present, missing, missingBytes, errors, total };
}

/** 判断某次生成/启动是否需要补这一层。 */
function neededFor({ gameKey, channel }) {
  return String(gameKey) === 'zzz' && String(channel) === 'global';
}

/**
 * 只看标记判断是否已补齐（给启动路径用，不做全量 stat）。
 * 没有标记就返回 false，调用方再决定要不要跑一次完整补齐。
 */
function isApplied(targetRoot) {
  const stamp = readStamp(path.resolve(String(targetRoot || '')));
  const baseline = loadBaseline();
  if (!stamp || !baseline) return false;
  return stamp.baselineAt === baseline.generatedAt;
}

module.exports = {
  applyGlobalPersistent,
  neededFor,
  isApplied,
  STAMP,
};
