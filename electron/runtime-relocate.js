'use strict';

/**
 * 运行时目录「搬家自愈」：用户手动把硬链接生成的运行时文件夹改名 / 移动到同盘其它位置后，
 * launcher-data.json 里记的绝对路径就失效了，更新 / 启动都会指向不存在的路径。
 *
 * ══ 为什么能修 ══════════════════════════════════════════════════════════
 * 同盘 rename / move 只改目录项，**不改变文件 inode**。NTFS 的 FileId 就是 inode 编号，
 * 所以「搬家前记下的 FileId」在搬家后仍然能反查到新路径：
 *
 *   fsutil file queryFileNameById <盘符> 0x<fileId>
 *     → A random link name to this file is \\?\G:\新位置\Endfield.exe
 *
 * ══ 为什么用「标记文件」而不是 exe ═════════════════════════════════════
 * 硬链接运行时里的 exe 和基础客户端是**同一个 inode**（硬链接），
 * `queryFileNameById` 对多链接文件只随便返回一个名字 —— 可能指回基础客户端，
 * 拿它当新路径会把「运行时」错认成「官服本体」（正是 2026-11-08 那次事故的形状）。
 *
 * 而运行时目录里的 `.hxl-endfield-runtime-v2` 是**独立文件**（writeEndfieldRuntimeMarker
 * 写之前先 rmSync 断链），一个 inode 只对应一个路径 → 反查结果唯一且可靠。
 * 并且它本身是 JSON，里面带 channel，能自证「这个目录属于哪条渠道」。
 *
 * ══ 保守原则 ══════════════════════════════════════════════════════════
 *   · 只在「原路径已失效」时尝试，绝不主动改有效路径；
 *   · 反查结果必须：同盘、存在、含标记文件、标记里的 channel 与预期一致；
 *   · 任何一步不确定就返回 null，由调用方保持原状（宁可让用户手动指一次，
 *     也绝不把渠道 A 的目录当成渠道 B 的）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { decodeWindowsOutput } = require('./path-probe');

/** 反查一次 FileId 对应的路径。失败返回 ''。 */
function pathOfFileId(drive, fileIdHex) {
  const d = String(drive || '').trim();
  const hex = String(fileIdHex || '').trim().replace(/^0x/i, '');
  if (!d || !hex) return '';
  try {
    const raw = execFileSync('fsutil', ['file', 'queryFileNameById', d, `0x${hex}`], {
      encoding: 'buffer',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const out = decodeWindowsOutput(raw);
    /*
     * 输出（中文/英文系统一致的部分是 \\?\ 前缀）：
     *   A random link name to this file is \\?\G:\path\to\file
     * 取 \\?\ 之后到行尾，去掉可能的尾部 CR。
     */
    const m = /\\\\\?\\+(.+?)\s*$/m.exec(String(out));
    if (!m) return '';
    return path.normalize(m[1].trim());
  } catch {
    return '';
  }
}

/** 读一个运行时目录里的标记（JSON）。没有 / 坏了返回 null。 */
function readMarker(dir, markerName) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, markerName), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 尝试把一个「已失效的运行时路径」重定位到搬家后的新位置。
 *
 * @param {object} opts
 * @param {string} opts.stalePath      已失效的旧路径（exe 或目录）
 * @param {string} opts.markerName     运行时标记文件名（如 '.hxl-endfield-runtime-v2'）
 * @param {string} opts.expectChannel  期望的渠道（标记里 channel 必须一致才认）
 * @param {string} [opts.expectGame]   期望的 gameKey（标记里有 game 时校验）
 * @param {string} [opts.exeName]      宽松模式：反查到目录后，若目录里没有这个 exe 也拒绝
 * @returns {{root:string, exe:string, marker:object}|null}
 */
function relocateRuntime({ stalePath, markerName, expectChannel, expectGame, exeName }) {
  const stale = String(stalePath || '').trim();
  if (!stale || !markerName) return null;
  const marker = String(markerName);

  /* 旧路径还活着就别动 —— 本函数只处理「已失效」。 */
  try {
    if (fs.existsSync(stale)) return null;
  } catch {
    /* 不能判断存在性，按失效处理继续尝试 */
  }

  const drive = path.parse(path.normalize(stale)).root;
  if (!drive) return null;

  /*
   * 关键：FileId 从哪来？
   * 旧路径已经不存在，读不到它的 FileId。所以调用方必须**先**从记账库
   * （GameFile.db 里记的 Path → FileIdLow/High）拿到这个运行时目录里
   * 标记文件的 FileId，再传进来。这里直接接受 fileId 更清晰。
   */
  return null;
}

/**
 * 由 FileId 反查 → 校验 → 得出可用的运行时根目录。
 *
 * @param {object} opts
 * @param {number|string} opts.fileIdLow
 * @param {number|string} opts.fileIdHigh
 * @param {string} opts.stalePath
 * @param {string} opts.markerName
 * @param {string} opts.expectChannel
 * @param {string} [opts.expectGame]
 * @param {string} [opts.exeName]
 * @returns {{root:string, exe:string, marker:object}|null}
 */
function relocateByFileId({ fileIdLow, fileIdHigh, stalePath, markerName, expectChannel, expectGame, exeName }) {
  const stale = String(stalePath || '').trim();
  if (!stale) return null;
  /*
   * 旧路径还活着就什么都不做。
   * 本函数只处理「路径已失效」的场景；把这条闸门放在函数内部而不是只交给调用方，
   * 是为了让「误把有效路径传进来也不会被改写」成为函数自身的保证（实测踩过：
   * 少了这一条，传有效路径时会返回一个等价结果，调用方若照写就是把渠道重置一遍）。
   */
  try {
    if (fs.existsSync(stale)) return null;
  } catch {
    /* 判断不了存在性就按失效处理，继续走下面严格校验 */
  }
  const drive = path.parse(path.normalize(stale)).root;
  if (!drive) return null;

  const low = BigInt(Number(fileIdLow) || 0);
  const high = BigInt(Number(fileIdHigh) || 0);
  /* 重建 128 位 FileId 的十六进制（高低各 64 位）。低 0 高 0 说明没记过，不可用。 */
  if (low === 0n && high === 0n) return null;
  const hex = high.toString(16).padStart(16, '0') + low.toString(16).padStart(16, '0');

  const located = pathOfFileId(drive, hex);
  if (!located) return null;

  /* 反查到的必须是「标记文件」本身，取其所在目录作为运行时根。 */
  if (path.basename(located).toLowerCase() !== markerName.toLowerCase()) {
    /*
     * 少数系统会把 \\?\ 前缀路径规范化得不一样；用「父目录里有同名标记」兜一层。
     */
    const parent = path.dirname(located);
    if (!fs.existsSync(path.join(parent, markerName))) return null;
    return finish(parent);
  }
  return finish(path.dirname(located));

  function finish(root) {
    if (!root) return null;
    /* 同盘校验：搬家必须在同一块盘上，跨盘 rename 会变成复制（inode 就变了）。 */
    if (path.parse(root).root.toLowerCase() !== drive.toLowerCase()) return null;
    const marker = readMarker(root, markerName);
    if (!marker) return null;
    /* 渠道自证：标记里的 channel 必须与期望一致，否则宁可不动。 */
    const chan = String(marker.channel || '').trim();
    if (expectChannel && chan && chan !== String(expectChannel)) return null;
    if (expectGame && marker.game && String(marker.game) !== String(expectGame)) return null;
    let exe = '';
    if (exeName) {
      const candidate = path.join(root, exeName);
      if (!fs.existsSync(candidate)) return null;
      exe = candidate;
    }
    return { root, exe, marker };
  }
}

/** 这个路径是不是「在运行时根目录下」的形态（用于决定要不要尝试搬家自愈）。 */
function looksLikeRuntimePath(p, runtimeSegments) {
  const value = String(p || '').replace(/\//g, '\\').toLowerCase();
  if (!value) return false;
  return runtimeSegments.some((seg) => value.includes(seg.toLowerCase()));
}

/**
 * 兜底定位：同盘限深扫描「运行时标记文件」，用标记内容 + 调用方校验函数认领。
 *
 * 为什么还要这一条（FileId 反查之外的兜底）：
 *   GameFile.db 把 FileId 的高低 64 位存成 SQLite INTEGER（JS number），
 *   低位可能超过 2^53（实测库里就有 9007199254740992 以上的一条）—— 超出后
 *   精度已丢，重建出的 hex 反查不到。这条路径完全不依赖记的数值，只依赖
 *   磁盘上的事实：目录里有没有标记文件、标记说的 channel 对不对。
 *
 * 严格性：
 *   · 只在同盘找（跨盘 rename 是复制，inode 已变，语义也不同）；
 *   · 深度上限 maxDepth（防止扫穿整块盘）；
 *   · 目录数 / 时间双上限，超了就放弃（返回 null，保持原状）；
 *   · 命中必须**唯一**：多个候选一律放弃（宁可让用户手动指一次，也不猜）。
 *
 * @param {object} opts
 * @param {string} opts.drive          盘符根（'G:\\'）
 * @param {string} opts.markerName     标记文件名
 * @param {string} [opts.expectChannel]
 * @param {string} [opts.expectGame]
 * @param {string} [opts.exeName]
 * @param {Function} [opts.validate]   额外校验 (root, marker) => boolean
 * @param {number} [opts.maxDepth]     目录深度上限（默认 4）
 * @param {number} [opts.maxDirs]      最多访问目录数（默认 20000）
 * @param {number} [opts.maxMs]        时间上限毫秒（默认 12000）
 * @returns {{root:string, exe:string, marker:object}|null}
 */
function findRuntimeByScan({ drive, markerName, expectChannel, expectGame, exeName, validate, maxDepth = 4, maxDirs = 20000, maxMs = 12000 }) {
  const d = String(drive || '').trim();
  const marker = String(markerName || '').trim();
  const exe = String(exeName || '').trim();
  /*
   * 两种定位模式：
   *   · 有 markerName → 靠标记文件定位（最可靠，标记是独立文件，反查/扫描都唯一）；
   *   · 无 markerName → 靠 exeName + validate 定位（米哈游/鸣潮/方舟/蓝原这些没有标记的运行时）。
   * 两者至少要有一个，否则无从下手。
   */
  if (!d) return null;
  if (!marker && !exe) return null;
  if (!fs.existsSync(d)) return null;

  const startedAt = Date.now();
  let visited = 0;
  const hits = [];

  const walk = (dir, depth) => {
    if (hits.length > 1) return; // 已经不止一个，后面没必要再找
    if (depth > maxDepth) return;
    if (visited >= maxDirs || Date.now() - startedAt > maxMs) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    visited += 1;
    /*
     * 定位判定：
     *   · 有 marker 时，先看这一层有没有标记文件，有就是候选运行时根；
     *   · 无 marker（或这层没标记）时，看这一层有没有目标 exe，有就交给 validate 判。
     * 两条都走同一套渠道 / 额外校验，最后统一按「唯一命中」返回。
     */
    const hasMarker = marker
      ? entries.some((e) => e.isFile() && e.name.toLowerCase() === marker.toLowerCase())
      : false;
    const hasExe = exe
      ? entries.some((e) => e.isFile() && e.name.toLowerCase() === exe.toLowerCase())
      : false;

    if (hasMarker || hasExe) {
      const m = hasMarker ? readMarker(dir, marker) : null;
      /* 有标记但读不出来：不可信，跳过（宁可漏认，不能误认） */
      if (!hasMarker || m) {
        const chan = String((m && m.channel) || '').trim();
        const game = String((m && m.game) || '').trim();
        const chanOk = !expectChannel || !chan || chan === String(expectChannel);
        const gameOk = !expectGame || !game || game === String(expectGame);
        let extraOk = true;
        try {
          extraOk = typeof validate === 'function' ? Boolean(validate(dir, m)) : true;
        } catch {
          extraOk = false;
        }
        if (chanOk && gameOk && extraOk) {
          let foundExe = '';
          let exeOk = true;
          if (exeName) {
            const candidate = path.join(dir, exeName);
            exeOk = fs.existsSync(candidate);
            foundExe = exeOk ? candidate : '';
          }
          if (exeOk) {
            hits.push({ root: dir, exe: foundExe, marker: m });
            if (hits.length > 1) return;
          }
        }
      }
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      /* 跳过系统 / 隐藏目录，避免扫进 System Volume Information 之类 */
      if (entry.name.startsWith('$') || entry.name === 'System Volume Information') continue;
      walk(path.join(dir, entry.name), depth + 1);
      if (hits.length > 1) return;
    }
  };

  walk(path.normalize(d), 0);
  return hits.length === 1 ? hits[0] : null;
}

module.exports = {
  pathOfFileId,
  readMarker,
  relocateByFileId,
  findRuntimeByScan,
  looksLikeRuntimePath,
  relocateRuntime,
};
