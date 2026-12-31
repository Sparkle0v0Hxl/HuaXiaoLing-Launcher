'use strict';

/**
 * 白银之城：找出本机各渠道已经装好的客户端目录。
 *
 * 为什么不用「盘符 × 固定目录名」硬扫：
 *   三个渠道的启动器各自用自己的安装根，游戏本体在
 *     <启动器根>\Game\<渠道自己的目录名>\SilverPalaceClient.exe
 *   B服的是 `Silver Palace BiliBili`，国际服是 `Silver Palace Global`，
 *   目录名随渠道变，写死就会漏。
 *
 * 做法：
 *   1. 从卸载注册表找启动器安装根（键名统一带 SilverPalaceLauncher）；
 *   2. 每个根下扫 Game\*\SilverPalaceClient.exe；
 *   3. 读同目录 SDKGamedata\Version\game.conf.dat 判渠道 ——
 *      这个文件是官方启动器自己写的，字段 gamePackagePlatform / gamePackageRegion
 *      就是它认的渠道（B服实测 platform=bilibili, region=cn_release）。
 *
 * 只读，不写任何东西；找不到就返回空数组，由上层决定要不要提示。
 */

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UNINSTALL_ROOTS = [
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

const KEY_FILTER = 'SilverPalaceLauncher';
const GAME_CONF = path.join('SDKGamedata', 'Version', 'game.conf.dat');
const CLIENT_EXE = 'SilverPalaceClient.exe';

function regQuery(args) {
  try {
    return execFileSync('reg.exe', args, {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
}

/** reg query 值行：4 空格 + 名称 + REG_XXX + 数据。 */
function pickValue(text, name) {
  const line = String(text || '')
    .split(/\r?\n/)
    .find((l) => new RegExp(`\\s${name}\\s+REG_`, 'i').test(l));
  return line ? line.trim().replace(/^.*\sREG_[A-Z_]+\s+/, '').trim() : '';
}

/** game.conf.dat 是 [{k:v},{k:v}] 这种「每项一个键」的数组，摊平成对象。 */
function readGameConf(gameRoot) {
  const file = path.join(gameRoot, GAME_CONF);
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    /*
     * 这个文件不是纯 JSON：数组后面还跟一行 sha256（官方用来校验自己的配置），
     * 直接 JSON.parse 会报 Unexpected non-whitespace character after JSON。
     * 截到最后一个 ] 为止即可。
     */
    const end = raw.lastIndexOf(']');
    const body = end >= 0 ? raw.slice(0, end + 1) : raw;
    const list = JSON.parse(body);
    const conf = {};
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item === 'object') Object.assign(conf, item);
      }
    } else if (list && typeof list === 'object') {
      Object.assign(conf, list);
    }
    return conf;
  } catch {
    return {};
  }
}

function channelOf(conf, launcherRoot) {
  const platform = String(conf.gamePackagePlatform || '').toLowerCase();
  const region = String(conf.gamePackageRegion || '').toLowerCase();
  if (platform.includes('bili')) return 'bilibili';
  if (region.startsWith('glb') || region.includes('global') || region.includes('intl')) return 'global';
  if (/global/i.test(path.basename(String(launcherRoot || '')))) return 'global';
  return 'official';
}

/**
 * 渠道专属 ACE 指纹（2026-12-14 实测）。
 *
 * 为什么不能只看 game.conf.dat：
 *   B服硬链接运行时是从官服目录生成的，那份 conf 仍写 platform=official；
 *   国际服首次运行前甚至没有这个文件。ACE-Base64.dll 随渠道 SDK 不同，
 *   且位于发布清单内，官服 / B服 / 国际服三份实测 MD5 稳定可区分。
 *
 * 注意：游戏大版本更新可能改变哈希。命中才作为权威判据；未命中返回 ''，
 * 调用方再回退到 conf / 目录名，不能把未知版本直接误判成官服。
 */
const ACE_BASE64_MD5 = {
  '056c14cf4b079359ca178a6477848edd': 'official',
  '8b01fe6e756328fbeec6fbf78adaa4c3': 'bilibili',
  '65b4812b577af696eda7e8d22b3bbf2e': 'global',
};

function aceBase64Path(gameRoot) {
  return path.join(
    gameRoot,
    'SilverPalace', 'Binaries', 'Win64', 'AntiCheatExpert', 'ACE-Base64.dll'
  );
}

function detectChannelByAce(gameRoot) {
  const file = aceBase64Path(gameRoot);
  try {
    const hash = crypto.createHash('md5');
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(1024 * 1024);
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (!n) break;
        hash.update(buf.subarray(0, n));
      }
    } finally {
      fs.closeSync(fd);
    }
    const md5 = hash.digest('hex');
    return { channel: ACE_BASE64_MD5[md5] || '', md5, file };
  } catch {
    return { channel: '', md5: '', file };
  }
}

/**
 * 综合识别客户端渠道。
 * @returns {{channel:string, confidence:'ace'|'conf'|'path'|'unknown', md5?:string}}
 */
function detectClientChannel(gameRoot) {
  const root = String(gameRoot || '');
  const ace = detectChannelByAce(root);
  if (ace.channel) return { channel: ace.channel, confidence: 'ace', md5: ace.md5 };

  const conf = readGameConf(root);
  const platform = String(conf.gamePackagePlatform || '').toLowerCase();
  const region = String(conf.gamePackageRegion || '').toLowerCase();
  if (platform.includes('bili')) return { channel: 'bilibili', confidence: 'conf' };
  if (region.startsWith('glb') || region.includes('global') || region.includes('intl')) {
    return { channel: 'global', confidence: 'conf' };
  }
  // conf 明确写了 official 时才采信；空 conf 不能默认官服（国际服可能还没生成）。
  if (platform === 'official' && region === 'cn_release') {
    return { channel: 'official', confidence: 'conf' };
  }
  if (/bilibili|bili/i.test(root)) return { channel: 'bilibili', confidence: 'path' };
  if (/global|oversea/i.test(root)) return { channel: 'global', confidence: 'path' };
  return { channel: '', confidence: 'unknown' };
}

function clientsUnder(launcherRoot) {
  const out = [];
  const gameParent = path.join(launcherRoot, 'Game');
  let dirs = [];
  try {
    dirs = fs
      .readdirSync(gameParent, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(gameParent, d.name));
  } catch {
    return out;
  }
  for (const root of dirs) {
    const exe = path.join(root, CLIENT_EXE);
    if (!fs.existsSync(exe)) continue;
    const conf = readGameConf(root);
    out.push({
      channel: channelOf(conf, launcherRoot),
      root,
      exe,
      launcherRoot,
      region: String(conf.gamePackageRegion || ''),
      version: String(conf.gamePackageVersion || ''),
      platform: String(conf.gamePackagePlatform || ''),
    });
  }
  return out;
}

function launcherRoots() {
  const roots = [];
  const push = (dir) => {
    const clean = String(dir || '').replace(/^"|"$/g, '').trim();
    if (!clean) return;
    if (!roots.some((x) => x.toLowerCase() === clean.toLowerCase())) roots.push(clean);
  };
  // 优先走 UTF-8 PowerShell 注册表扫描（中文路径不会像 reg.exe GBK 输出那样乱码）
  try {
    const host = require('./silver-official-host');
    if (typeof host.registryLauncherHints === 'function') {
      for (const hint of host.registryLauncherHints()) {
        if (/\.exe$/i.test(hint)) {
          push(host.launcherRootOfExe ? host.launcherRootOfExe(hint) : path.dirname(hint));
        } else {
          push(hint);
        }
      }
    }
  } catch {
    /* 退回 reg.exe */
  }
  for (const base of UNINSTALL_ROOTS) {
    const text = regQuery(['query', base, '/s', '/f', KEY_FILTER, '/k']);
    const keyLines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^HKEY_/.test(l) && /SilverPalaceLauncher/i.test(l));
    for (const keyPath of keyLines) {
      const vals = regQuery(['query', keyPath]);
      const loc = pickValue(vals, 'InstallLocation');
      const icon = pickValue(vals, 'DisplayIcon').replace(/^"|"$/g, '');
      const dir = loc || (icon ? path.dirname(icon) : '');
      if (dir) push(dir);
    }
  }
  return roots;
}

/** @returns {Array<{channel:string, root:string, exe:string, launcherRoot:string, region:string, version:string, platform:string}>} */
function detectSilverClients() {
  const seen = new Set();
  const out = [];
  for (const launcherRoot of launcherRoots()) {
    for (const client of clientsUnder(launcherRoot)) {
      const key = client.root.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(client);
    }
  }
  return out;
}

const CHANNEL_LABELS = { official: '官服', bilibili: 'B服', global: '国际服' };

/**
 * 从 SilverPalaceClient.exe / Shipping.exe / 任意上层目录找回游戏根。
 * 白银之城的引导器固定在根目录；自动扫描有时只拿到 Binaries\Win64 下的
 * Shipping.exe，直接 path.dirname 会让 ACE 指纹和 game.conf.dat 都找不到。
 */
function resolveClientRoot(exeOrRoot) {
  const raw = String(exeOrRoot || '').trim().replace(/^"|"$/g, '');
  if (!raw) return '';
  const isExe = /\.exe$/i.test(raw);
  const start = isExe ? path.dirname(raw) : raw;
  let dir = start;
  for (let depth = 0; depth < 6 && dir; depth += 1) {
    try {
      if (fs.statSync(path.join(dir, CLIENT_EXE)).isFile()) return dir;
    } catch {
      /* 当前层不是游戏根，继续向上 */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

/**
 * 把用户选择的白银之城客户端归位到它真实的渠道行。
 *
 * 这是纯内存操作：调用方负责 saveNow / pushState。这样 servers:update、
 * servers:add 和 games:update（编辑游戏弹窗）三条入口不会各写一套判定。
 *
 * @param {object} options
 * @param {object} options.game store 里的游戏对象
 * @param {object|null} options.server 当前编辑的服务器行；新增时为 null
 * @param {string} options.serverPath 用户选择的 SilverPalaceClient.exe
 * @param {boolean} [options.activate] 即使路径没变也强制切到目标渠道
 * @returns {{root:string, channel:string, confidence:string, target:object,
 *   created:boolean, redirected:boolean, switched:boolean, warning:string}}
 */
function routeSelectedClient({ game, server, serverPath, activate = false }) {
  if (!game || !Array.isArray(game.servers)) throw new Error('没有找到这个游戏的服务器列表');
  const exe = String(serverPath || '').trim();
  const baseName = path.basename(exe).toLowerCase();
  if (baseName === 'silverpalaceclient-win64-shipping.exe') {
    throw new Error(
      '请选择游戏根目录下的 SilverPalaceClient.exe（UE 引导器），' +
      '不要选 Binaries\\Win64 里的 SilverPalaceClient-Win64-Shipping.exe。'
    );
  }
  if (baseName !== CLIENT_EXE.toLowerCase()) {
    throw new Error('请选择白银之城游戏根目录下的 SilverPalaceClient.exe，而不是官方启动器或其它程序。');
  }
  let stat;
  try { stat = fs.statSync(exe); } catch {}
  if (!stat || !stat.isFile()) throw new Error('这个启动程序不存在');

  // 根目录必须由 exe 自身位置推导，不能采用表单里手改的“根目录”：
  // 否则路径选的是 B服、根目录却留着官服，识别就会拿错 ACE 文件。
  const root = resolveClientRoot(exe);
  const detected = detectClientChannel(root);
  const actualChannel = detected.channel;
  if (!actualChannel) {
    throw new Error(
      '无法识别这个白银之城客户端属于哪个渠道（ACE 指纹和 game.conf.dat 都没对上）。' +
      '请确认选的是完整游戏根目录；如果游戏刚更新，可能需要等启动器适配新的渠道指纹。'
    );
  }
  if (!CHANNEL_LABELS[actualChannel]) throw new Error('识别出的白银之城渠道不受支持');

  const fromServer = server || null;
  let target = fromServer && fromServer.channel === actualChannel
    ? fromServer
    : game.servers.find((item) => item && item.channel === actualChannel);
  let created = false;
  if (!target) {
    target = {
      id: crypto.randomUUID(),
      name: CHANNEL_LABELS[actualChannel],
      channel: actualChannel,
      addedAt: new Date().toISOString(),
    };
    game.servers.push(target);
    created = true;
  }

  const previousPath = target.path || '';
  const previousRoot = target.root || '';
  const redirected = !fromServer || target.id !== fromServer.id || created;
  const switched = activate && game.activeServerId !== target.id;

  target.path = exe;
  target.root = root;
  target.confirmed = true;
  target.incomplete = false;
  target.unavailable = false;
  target.pathClearedByUser = false;
  if (target.packPath === target.path) target.packPath = '';
  if (previousPath !== exe || previousRoot !== root) target.predownload = null;

  if (redirected || switched) {
    /*
     * 来源行原本就指向这份客户端（老版本把 B服路径错存进了官服行）时，
     * 归位后必须把来源行清空；否则同一个 B服目录仍挂在官服名下，
     * 下次切回官服又会串渠道。来源行原本是另一份官服客户端时则保留，
     * 因为用户只是拿这一行当“选择入口”，不是要删掉官服路径。
     */
    if (fromServer && fromServer.id !== target.id) {
      const norm = (value) => String(value || '').replace(/[\\/]+$/, '').toLowerCase();
      const sameExe = norm(fromServer.path) === norm(exe);
      const sameRoot = norm(fromServer.root) === norm(root);
      if (sameExe || sameRoot) {
        fromServer.path = '';
        fromServer.root = '';
        fromServer.confirmed = false;
        fromServer.incomplete = false;
        fromServer.unavailable = false;
        fromServer.runtimeLinked = false;
        fromServer.packPath = '';
        fromServer.predownload = null;
      }
    }
    game.activeServerId = target.id;
    game.target = target.path;
    game.workDir = target.root;
  } else if (game.activeServerId === target.id) {
    game.target = target.path;
    game.workDir = target.root;
  }

  const label = CHANNEL_LABELS[actualChannel];
  let warning = '';
  if (redirected) {
    warning = fromServer
      ? `已识别为${label}客户端，路径已保存到「${target.name || label}」并切换到该服，` +
        `没有写入原来的「${fromServer.name || fromServer.channel}」行。`
      : `已识别为${label}客户端，路径已保存到「${target.name || label}」并切换到该服。`;
  } else if (switched) {
    warning = `已确认这是${label}客户端，并切换到「${target.name || label}」。`;
  }
  return {
    root,
    channel: actualChannel,
    confidence: detected.confidence,
    target,
    created,
    redirected,
    switched,
    fromServerId: fromServer ? fromServer.id : '',
    serverId: target.id,
    warning,
  };
}

module.exports = {
  detectSilverClients,
  readGameConf,
  channelOf,
  detectClientChannel,
  detectChannelByAce,
  resolveClientRoot,
  routeSelectedClient,
  ACE_BASE64_MD5,
  CHANNEL_LABELS,
};
