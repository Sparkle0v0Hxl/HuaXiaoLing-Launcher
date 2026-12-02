'use strict';

/**
 * gacha-time —— 抽卡记录时间戳的归一。
 *
 * 2026-12-01 审计发现的问题（P2-5）：
 *   全项目此前用 `text.replace('T', ' ').replace(/Z$/, '')` 处理时间戳。
 *   砍掉 Z 等于把 UTC 当成北京时间 —— 整体早 8 小时。
 *
 *   这不只是显示难看：抽卡记录的排序、以及「已垫」取哪一池（activePity
 *   按最后抽卡时间取最近还在抽的那池）都依赖这个字符串比较。混入 8 小时偏移后，
 *   跨来源（网页抓取 / UIGF 导入）的同一批记录会互相插错位置，垫数算到错池子上。
 *
 * 这里统一成「北京时间字符串」`YYYY-MM-DD HH:mm:ss`，所有入口共用：
 *   · 纯数字 → 13 位按毫秒、10 位按秒，转东八区
 *   · 带 Z 或 ±hh:mm 偏移的 ISO 串 → 按真实时刻解析后转东八区
 *   · 已经是朴素日期时间（无 offset）→ 视为北京时间，原样保留
 *   · 解析不出来 → 原样返回（不猜，也不丢弃）
 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 把毫秒时间戳格式化成北京时间的 'YYYY-MM-DD HH:mm:ss'。 */
function formatBeijing(ms) {
  const d = new Date(ms + BEIJING_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return '';
  /* 用 toISOString 的 UTC 字段拼，因为已经手动加了偏移 */
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * 归一任意时间戳。
 * @param {*} value 数字 / 数字串 / ISO 串 / 'YYYY-MM-DD HH:mm:ss'
 * @returns {string} 'YYYY-MM-DD HH:mm:ss'（北京时间），无法解析时原样返回
 */
function normalizeGachaTime(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';

  /* 1. 纯数字：epoch（秒或毫秒）。少于 10 位的一律当秒，13 位及以上当毫秒 */
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    const ms = raw.length >= 13 ? n : n * 1000;
    const out = formatBeijing(ms);
    return out || raw;
  }

  /*
   * 2. 带明确时区标记的 ISO 串：末尾 Z 或 ±hh:mm / ±hhmm。
   *    这类必须按「真实时刻」解析 —— 以前直接砍掉 Z，把 UTC 当本地时间。
   */
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  if (hasOffset) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      const out = formatBeijing(parsed);
      if (out) return out;
    }
    /* 解析不了就退化成「去掉尾部时区标记」，至少格式统一 */
    return raw.replace('T', ' ').replace(/\s*(Z|[+-]\d{2}:?\d{2})$/i, '').slice(0, 19);
  }

  /*
   * 3. 朴素日期时间（'YYYY-MM-DD HH:mm:ss' 或 'YYYY-MM-DDTHH:mm:ss'）：
   *    这就是北京时间，只需把 T 换成空格并截到秒。
   */
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    return `${y}-${mo}-${d} ${h}:${mi}:${s || '00'}`;
  }

  /* 4. 其它形态（只有日期、中文格式等）：原样返回，不猜 */
  return raw;
}

module.exports = { normalizeGachaTime, formatBeijing, BEIJING_OFFSET_MS };
