'use strict';

/**
 * json-file —— 存档类 JSON 的原子读写。
 *
 * 2026-12-01 审计发现的问题（P0-4）：
 *   全项目的「写」大多做对了（临时名 + rename，断电不留半截），
 *   但「读」普遍是 `try { JSON.parse(...) } catch { return {} }` ——
 *   把「文件不存在」和「文件坏了」混为一谈。
 *
 *   后果是一条不可逆的链条：
 *     断电时正在写 → 留下坏 JSON → 下次启动读成空 → 界面显示"没数据"
 *     → 用户点一下任何按钮触发保存 → 空对象被写回 → 原文件永久蒸发。
 *
 *   写侧做原子、读侧却放开，等于只修了一半。
 *
 * 这里把两侧配成一对：
 *   · readJson()：ENOENT 才返回默认值；解析失败会先把坏文件另存成
 *     `<file>.corrupt-<时间戳>`，然后**抛出** —— 由调用方决定是提示用户还是
 *     降级只读，绝不允许「静默当空、继续往下走、再写回」。
 *   · writeJson()：临时名带 pid + 随机，写完 fsync 再 rename，
 *     并发写不会共用同一个临时文件句柄。
 *
 * 调用方拿到的错误带 `code`：
 *   · 'CORRUPT' —— 文件在、但内容不是合法 JSON（已另存备份）
 *   · 'ENOENT'  —— 文件不存在（readJson 不抛这个，返回默认值）
 *   · 其它      —— 真实 IO 错误（EACCES / EBUSY 等），同样向上抛
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** 坏文件另存，返回备份路径（失败返回空串，不影响主流程抛错）。 */
function quarantine(file) {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${file}.corrupt-${stamp}`;
    fs.copyFileSync(file, backup);
    return backup;
  } catch {
    return '';
  }
}

/**
 * 读一个 JSON 文件。
 * @param {string} file 绝对路径
 * @param {*} fallback 仅当文件不存在时返回它
 * @returns {*} 解析后的内容
 * @throws 内容损坏或 IO 失败时抛出，错误对象带 code / backupPath
 */
function readJson(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    /* 只有「真的不存在」才走默认值 */
    if (error && error.code === 'ENOENT') return fallback;
    throw error;
  }

  /* 空文件（0 字节）当损坏处理：原子写不会留下空文件，出现就是异常 */
  if (!raw.trim()) {
    const backupPath = quarantine(file);
    const error = new Error(`${path.basename(file)} 是空文件，可能上次写入被中断`);
    error.code = 'CORRUPT';
    error.backupPath = backupPath;
    throw error;
  }

  try {
    return JSON.parse(raw);
  } catch {
    const backupPath = quarantine(file);
    const error = new Error(`${path.basename(file)} 内容损坏，已备份为 ${backupPath || '(备份失败)'}`);
    error.code = 'CORRUPT';
    error.backupPath = backupPath;
    throw error;
  }
}

/**
 * 原子写一个 JSON 文件。
 * @param {string} file 绝对路径
 * @param {*} data 要写入的内容
 * @param {{ mode?: number, indent?: number }} [options]
 */
function writeJson(file, data, options = {}) {
  const indent = options.indent === undefined ? 2 : options.indent;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });

  /*
   * 临时名必须唯一：以前固定用 `<file>.tmp`，两个流程同一 tick 各自保存时
   * 会共用同一个临时文件，后一次 rename 把前一次写了一半的内容顶上去。
   */
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, indent);

  let fd = null;
  try {
    fd = fs.openSync(temp, 'w', options.mode || 0o644);
    fs.writeFileSync(fd, payload, 'utf8');
    /* 先落盘再改名：断电时要么是旧的完整文件，要么是新的完整文件 */
    try {
      fs.fsyncSync(fd);
    } catch {
      /* 某些文件系统不支持 fsync，忽略 */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, file);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
  return data;
}

module.exports = { readJson, writeJson };
