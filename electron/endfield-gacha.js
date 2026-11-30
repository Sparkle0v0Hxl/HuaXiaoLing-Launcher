'use strict';

/**
 * endfield-gacha.js —— 终末地抽卡入口（门面）
 * ================================================
 *
 * 真正的逻辑已拆到 endfield/ 目录下，按职责分层：
 *   endfield/config.js   池列表、appCode、接口地址（会变的东西）
 *   endfield/account.js  凭据获取（日志 / 鹰角账号）
 *   endfield/gacha.js    同步编排、字段映射、分页
 *
 * 本文件只做转发，保持调用方（gacha-ipc.js）的 require 路径和导出接口不变，
 * 这样拆分内部实现时，调用方零改动。
 */

module.exports = require('./endfield/gacha');
