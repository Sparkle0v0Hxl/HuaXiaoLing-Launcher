'use strict';

/*
 * 图鉴 IPC：codex:* 通道 + 版本化落盘。
 *
 * ══ 设计约束（沿用设计文档）════════════════════════════════════════
 * 2026-12-21 用户要求去掉设置页的游戏页开关、游戏页默认显示：
 *   这些通道无条件注册、无条件可用，不再看任何 codex.enabled 开关。
 *
 * §11.1 第 4 条：数据目录隔离到 `userData/codex/`，不碰 GameFile.db、
 *   不改 launcher-data 既有键。
 *
 * §8.7 统一约定：所有通道返回 `{ ok, ... }`，异常在主进程消化成
 *   `ok:false` + 可展示文案，**不抛异常到渲染进程**。
 *
 * ══ 落盘 ══════════════════════════════════════════════════════════
 *   userData/codex/<game>.json         图鉴索引（含 chars + version + updatedAt）
 *   userData/codex/meta.json           各游戏的数据版本与更新时间索引
 *
 * 为什么索引落盘、详情不落盘：
 *   索引是一次拉全量（原神 138 条），不落盘每次进图鉴都要等网络；
 *   详情是单角色、用户点才看，缓存它会把目录撑到几十 MB，收益不成正比。
 *   详情只在内存里按会话缓存（见 codex-sources 的 hsrCached）。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { ipcMain, app } = require('electron');

const sources = require('./codex-sources');
/* 绝区零中文名映射：Enka 源无中文字段，固化一份 id→中文名（2026-12-18） */
const { applyZzzNames } = require('./codex-zzz-names');

/*
 * 官方角色数据（米游社 / HoYoLAB 登录态）。
 *
 * 2026-12-08 用户质问「你数据源怎么还拉别人家的」后加：
 *   启动器本来就有 roster.js —— 用登录态走官方接口拿角色的
 *   等级/命座/武器/圣遗物/技能/面板，三款游戏全覆盖。
 *   我一开始绕过它去抓 yatta / Enka，是白费功夫，而且数据还不如官方的全。
 *
 * 这两个 require 放在这里而不是 installCodexIpc 里，
 * 是因为 installCodexIpc 可能被调用多次（主进程重启/开关切换），
 * 每次 require 会重复解析模块。
 */
const roster = require('./roster');
const miyousheModule = require('./miyoushe-login');

/** 图鉴数据目录。 */
function codexDir() {
  return path.join(app.getPath('userData'), 'codex');
}

/** 某款游戏的索引文件路径。 */
function indexPath(game) {
  return path.join(codexDir(), `${String(game).replace(/[^\w-]/g, '')}.json`);
}

/**
 * 异环旧缓存兼容升级：将 `*_Normal.png` 全身立绘拆分为 `icon: *_Icon.png`（256×256 正脸头像）
 * 与 `splash/portrait: *_Normal.png`（全身立绘），无需用户手动清缓存即可立即生效。
 */
function upgradeNevernessArt(ch) {
  if (!ch || typeof ch !== 'object') return ch;
  const rawIcon = String(ch.icon || '');
  const rawSplash = String(ch.splash || ch.portrait || '');
  const m = /\/([^/]+_normal\.png)(?:\/|$)/i.exec(rawIcon);
  if (!m) return ch;
  const normalFile = decodeURIComponent(m[1]).replace(/ /g, '_');
  const iconFile = normalFile.replace(/_normal\.png$/i, '_Icon.png');
  const h = require('node:crypto').createHash('md5').update(iconFile).digest('hex');
  const headIcon = `https://www.ntestation.com/images/${h[0]}/${h.slice(0, 2)}/${encodeURIComponent(iconFile)}`;
  return {
    ...ch,
    icon: headIcon,
    splash: rawSplash || rawIcon,
    portrait: String(ch.portrait || '') || rawSplash || rawIcon,
  };
}

const NTE_ZERO_ART = {
  female: {
    icon: 'https://www.ntestation.com/images/e/eb/ZeroFemale_Icon.png',
    splash: 'https://www.ntestation.com/images/thumb/6/66/ZeroFemale_Normal.png/600px-ZeroFemale_Normal.png.webp',
    portrait: 'https://www.ntestation.com/images/thumb/6/66/ZeroFemale_Normal.png/600px-ZeroFemale_Normal.png.webp',
  },
  male: {
    icon: 'https://www.ntestation.com/images/7/75/ZeroMale_Icon.png',
    splash: 'https://www.ntestation.com/images/thumb/8/89/ZeroMale_Normal.png/600px-ZeroMale_Normal.png.webp',
    portrait: 'https://www.ntestation.com/images/thumb/8/89/ZeroMale_Normal.png/600px-ZeroMale_Normal.png.webp',
  },
};

function isNevernessMc(ch) {
  if (!ch || typeof ch !== 'object') return false;
  const name = String(ch.name || '').trim();
  const key = String(ch.key || '').trim();
  const id = String(ch.id || '').trim();
  return name === '异能者·零' || key === 'neverness:14' || id === '14' || id === '1051';
}

function applyNevernessMcGender(ch, mcGender) {
  if (!ch || (mcGender !== 'female' && mcGender !== 'male')) return ch;
  if (!isNevernessMc(ch)) return ch;
  return {
    ...ch,
    ...NTE_ZERO_ART[mcGender],
    mcGender,
  };
}

function upgradeNevernessList(list, mcGender = '') {
  return Array.isArray(list) ? list.map((item) => applyNevernessMcGender(upgradeNevernessArt(item), mcGender)) : [];
}

function upgradeGenshinList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((c) => {
    if (!c) return c;
    const id = String(c.id || '');
    if (id === '10000005') {
      return { ...c, mcGroup: 'traveler', gender: 'male', genderLabel: '空', altGenderKey: 'genshin:10000007', displayName: '旅行者·空' };
    }
    if (id === '10000007') {
      return { ...c, mcGroup: 'traveler', gender: 'female', genderLabel: '荧', altGenderKey: 'genshin:10000005', displayName: '旅行者·荧' };
    }
    return c;
  });
}

/** 读盘上的索引（没有就 null）。 */
async function readIndexFile(game) {
  try {
    const raw = await fsp.readFile(indexPath(game), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.chars)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 写盘（原子：先写 .tmp 再 rename）。 */
async function writeIndexFile(game, payload) {
  const dir = codexDir();
  await fsp.mkdir(dir, { recursive: true });
  const target = indexPath(game);
  const tmp = `${target}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(payload), 'utf8');
  await fsp.rename(tmp, target);
}

/**
 * 归档数据版本。
 *
 * ★ 2026-12-08 重做：以前只有「拉取时间」，导致**游戏更新了，图鉴还是老数据**。
 *   用户原话：「配队推荐要随版本更新获取，角色突破、材料需求也要随着更新的」。
 *
 * 现在除了时间，再记一个 `gameVersion`（游戏版本号）。
 * 判断逻辑（见 isIndexFresh）：
 *   · 缓存里没有 gameVersion   → 老缓存，直接认为过期（升级后自动重拉一次）
 *   · 有版本号且和当前检测到的一致 → 新鲜
 *   · 版本号不一致（游戏更新了）   → 过期，重拉
 *
 * 版本号从哪来：`stampOf` 只负责打指纹；
 * 真正的版本由调用方传（sources.codexIndex 会带 gameVersion）。
 */
function stampOf(chars) {
  return {
    updatedAt: Date.now(),
    count: Array.isArray(chars) ? chars.length : 0,
    // 内容指纹：条目数 + 首尾 key，用于判断「是不是同一份」
    fingerprint: Array.isArray(chars) && chars.length
      ? `${chars.length}:${chars[0].key}:${chars[chars.length - 1].key}`
      : 'empty',
  };
}

/**
 * 缓存是否还新鲜。
 *
 * @param {object|null} cached  盘上的索引
 * @param {string} gameVersion  本次检测到的游戏版本（拿不到就传空）
 *
 * ★ 2026-12-10 修复：以前第一条是 `if (!cached.gameVersion) return false`，
 *   而 codexIndex() 根本不返回 gameVersion、resolveGameVersion() 读 config.ini
 *   又常读到空 —— 结果盘上三份缓存的 gameVersion 全是空串，被永久判过期，
 *   每次进图鉴都重拉（用户原话「图鉴每次进都重新读取，300M 缓存没用上」）。
 *
 *   现在分两种口径：
 *     · 两边都有版本号 → 按版本判断，版本变了才重拉（游戏更新场景）；
 *     · 任一边读不到版本 → 退化成时间 TTL，不再因为"没有版本信息"就当过期。
 *   读不到版本是常态（不是错误），不该让它变成"每次都重拉"的开关。
 */
const INDEX_TTL = 7 * 24 * 60 * 60 * 1000; // 静态资料 7 天有效，够长又不太旧

function isIndexFresh(cached, gameVersion) {
  if (!cached || !Array.isArray(cached.chars) || !cached.chars.length) return false;
  const cachedVer = String(cached.gameVersion || '');
  const nowVer = String(gameVersion || '');
  // 两边都读得到版本：版本不同才重拉
  if (cachedVer && nowVer) return cachedVer === nowVer;
  // 至少一边读不到版本：退化成时间 TTL
  const age = Date.now() - (Number(cached.updatedAt) || 0);
  return age >= 0 && age < INDEX_TTL;
}

/**
 * 用官方登录态修正图鉴索引里的「名字 / 星级 / 图标」。
 *
 * ★ 2026-12-08：绝区零这块问题最重，用户原话
 *   「绝区零的角色图标和中文名呢？怎么用的4星和3三星？」
 *
 * 根因：Enka 的 avatars.json 里 `Rarity` 只有 3 / 4 两档（实测分布 13:52），
 * 完全没有 S 级（官方是 S/A 两档，S 对应 5 星）；
 * 名字也只有内部代号（`Avatar_Female_Size02_Anbi` → `Anbi`）。
 *
 * 而官方玩家数据（米游社）里是 `rarity: 5`、`name: 艾莲·乔`、以及
 * `role_square_avatar_1191.png` 这种真图标。所以：
 *   **凡是官方给过的角色，一律以官方为准**（名字/星级/图标/立绘）。
 * 没练/没抽到的角色保持索引原样，并在界面上如实标注「非官方译名」。
 */
function applyOfficialOverrides(chars, owned, game) {
  if (!Array.isArray(chars) || !chars.length) return chars;
  if (!Array.isArray(owned) || !owned.length) return chars;
  try {
    const byId = new Map();
    for (const o of owned) {
      if (o && o.avatarId) byId.set(String(o.avatarId), o);
    }
    return chars.map((c) => {
      const o = byId.get(String(c.id));
      if (!o) return c;
      const keepFormName = game === 'starrail' && (c.mcGroup === 'trailblazer' || c.mcGroup === 'march7th' || /^开拓者·|^三月七·/.test(String(c.name || '')));
      return {
        ...c,
        name: keepFormName ? c.name : (o.name || c.name),
        nameIsInternal: false,
        rarity: Number(o.rarity) || c.rarity,
        // 绝区零图鉴/养成统一保留圆框大头头像（IconRoleCircle），避免被米游社方形头像覆盖成混搭
        icon: game === 'zzz' ? (c.icon || o.icon) : (o.icon || c.icon),
        splash: o.splash || c.splash,
        element: o.element || c.element,
        weaponType: o.profession || c.weaponType,
      };
    });
  } catch {
    return chars;
  }
}

/**
 * 图鉴索引返回前的最终加工，三条路径（缓存 / 新拉 / stale）共用同一口径。
 *
 * 顺序：先官方覆盖（已拥有角色用米游社按账号给的准确译名），再绝区零中文名
 * 映射（只补 nameIsInternal 的未拥有角色，不会覆盖官方名）。
 */
function enrichCodexChars(game, baseChars, owned) {
  const official = applyOfficialOverrides(baseChars, owned, game);
  const named = game === 'zzz' ? applyZzzNames(official) : official;
  if (!Array.isArray(named)) return named;
  if (game === 'zzz') return named.map(applyZzzArt);
  if (game === 'arknights') return named.map(applyArknightsArt);
  return named;
}

/**
 * 绝区零立绘回填：盘上旧索引缓存或官方覆盖后可能缺 portrait（或被 Enka 头像覆盖），
 * 读出时按 ID 统一补齐 BWIKI 全身立绘，旧缓存无需等 TTL 过期即可正常显示。
 */
function applyZzzArt(char) {
  if (!char || typeof char !== 'object' || !char.id) return char;
  let art = '';
  try { art = sources.zzzArtOf(char.id); } catch { art = ''; }
  if (!art) return char;
  return (char.portrait === art && char.splash === art) ? char : { ...char, portrait: art, splash: art };
}

/**
 * ★ 2026-12-23 明日方舟立绘升级：skin/ 高清图（4★及以上精二 _2b，1~3★ 精一 _1b）。
 *   盘上旧索引/详情缓存里还留着 portrait/ 的 180×360 小图 URL，
 *   读出来时按 id + 星级重新推导 —— 老缓存不必等 TTL 过期就能看到大图。
 */
function applyArknightsArt(char) {
  if (!char || typeof char !== 'object' || !char.id) return char;
  let splash = '';
  try { splash = sources.akSkin(char.id, char.rarity); } catch { splash = ''; }
  return splash && splash !== char.splash ? { ...char, splash } : char;
}

/**
 * 2026-12-24：终末地旧详情缓存里存着 Markdown 转义（`\-`、`\[` 等）。
 * 解析器 efQuoteText 已修好，但断网走缓存时盘上还是旧文本；读出来时把残留的
 * 反斜杠转义抹掉，至少不再让用户看到 `\-` 这种源码符号。
 */
function applyEndfieldCacheText(char) {
  if (!char || typeof char !== 'object') return char;
  const unescape = (v) => String(v).replace(/\\([\\`*_{}\[\]()#+\-.!~>|])/g, '$1');
  const fix = (list) => (Array.isArray(list) ? list.map((it) => (
    it && typeof it.desc === 'string' && it.desc.includes('\\') ? { ...it, desc: unescape(it.desc) } : it
  )) : list);
  if (!Array.isArray(char.skills) && !Array.isArray(char.talents)) return char;
  return { ...char, skills: fix(char.skills), talents: fix(char.talents) };
}

/**
 * 读出本机安装的游戏版本号。
 *
 * 为什么要它：用户明确要求「配队推荐要随版本更新获取，角色突破、材料需求也要随着更新的」。
 * 光靠时间 TTL 不够 —— 版本一更新，材料表、新角色、配队全都变了，
 * 但 TTL 可能还没到，用户看到的就是旧版本的数据。
 *
 * 版本号来源（按可靠性排序，都读本地文件，不额外联网）：
 *   原神   <game>/config.ini        里的 game_version=
 *   星铁   <game>/config.ini        里的 game_version=
 *   绝区零 <game>/ZZZ_Data/*.json   或 config.ini
 *
 * 读不到就返回空串 —— 调用方（isIndexFresh）会退化成「只按有无判断」，
 * 不会因为版本为空就每次强制重拉。
 */
function resolveGameVersion(game) {
  try {
    const { getStore } = module.exports.__ctx || {};
    const store = getStore && getStore();
    const games = (store && store.data && store.data.games) || [];
    /*
     * 内置游戏的 id 是 `builtin-genshin`，游戏键在 builtinKey 上；
     * 只比 g.key / g.id 永远找不到（版本号恒为空 → 版本感知失效）。
     */
    const hit = games.find(
      (g) => g && (g.builtinKey === game || g.key === game || g.id === game || g.id === `builtin-${game}`)
    );
    if (!hit) return Promise.resolve('');
    /*
     * path 是 exe 完整路径，不是安装目录；优先用 workDir / 当前服务器的 root，
     * 找不到再退回 exe 所在目录与其它历史字段。
     */
    const server =
      (Array.isArray(hit.servers) ? hit.servers.find((s) => s && s.id === hit.activeServerId) : null) ||
      (Array.isArray(hit.servers) ? hit.servers.find((s) => s && s.root) : null) ||
      null;
    const rawPath = String(hit.path || '');
    const dirs = [];
    const pushDir = (value) => {
      const dir = String(value || '').trim();
      if (dir && !dirs.some((d) => d.toLowerCase() === dir.toLowerCase())) dirs.push(dir);
    };
    pushDir(hit.workDir);
    pushDir(server && server.root);
    if (/\.exe$/i.test(rawPath)) pushDir(path.dirname(rawPath));
    else pushDir(rawPath);
    pushDir(hit.installPath);
    pushDir(hit.dir);
    if (!dirs.length) return Promise.resolve('');

    const readOne = async (dir) => {
      try {
        const raw = await fsp.readFile(path.join(dir, 'config.ini'), 'utf8');
        const m = /^\s*game_version\s*=\s*(\S+)/im.exec(raw);
        const v = m ? m[1] : '';
        /*
         * 只认「数字开头、≤24 字符、无空格」的版本号。
         * 实测有些渠道把活动名写进 versionName（「穿越甚大蘑境与你相逢」），
         * 拿它当版本会让缓存天天失效。
         */
        return /^\d[\w.]{0,23}$/.test(v) ? v : '';
      } catch {
        return '';
      }
    };
    return (async () => {
      for (const dir of dirs) {
        const version = await readOne(dir);
        if (version) return version;
      }
      return '';
    })();
  } catch {
    return Promise.resolve('');
  }
}

function installCodexIpc(ctx) {
  module.exports.__ctx = ctx || {};
  // 星铁等资料表落盘缓存到 userData/codex/sources，重启后养成页不再每次重拉全量 JSON
  try {
    if (typeof sources.setCacheDir === 'function') {
      sources.setCacheDir(path.join(codexDir(), 'sources'));
    }
  } catch {
    /* 缓存目录不可用不影响图鉴 */
  }
  /*
   * 解构出 roster 需要的三样东西（2026-12-08 加）：
   *   readHoyolabStore —— 读登录态（provider → { accounts: [{ cookie }] }）
   *   pickHoyolabAccount —— 多账号时挑一个（默认第一个）
   * 这两个由 main.js 传进来，和 roster-ipc.js 用的是同一套。
   */
  const { getStore, readHoyolabStore, pickHoyolabAccount, sklandBridge, kuroBridge, tajiduoBridge } = ctx || {};

  /**
   * 取「这个游戏现在该读哪个 UID」。
   *
   * 顺序与 codex:player 保持一致（2026-12-18）：
   *   ① 绑定账号 roles 里该游戏的 uid；
   *   ② 设置里手填的 settings.codex.uid[game]。
   *
   * 单独抽出来是因为 officialOwnedOf / 配队池这两处也要用同一个口径，
   * 否则换了账号之后图鉴索引合并、配队池还是按旧 UID 读缓存，两处数据打架。
   */
  const uidOfGame = async (game) => {
    try {
      const s = getStore && getStore().data && getStore().data.settings;
      const b = s && s.codex && s.codex.account && s.codex.account[game];
      if (b && b.accountId) {
        const provider = b.provider === 'hoyolab' ? 'hoyolab' : 'miyoushe';
        const store = await readHoyolabStore(provider);
        const account = store && Array.isArray(store.accounts)
          ? store.accounts.find((x) => String(x.id) === String(b.accountId))
          : null;
        const roles = account && Array.isArray(account.roles) ? account.roles : [];
        const hit = roles.find((r) => String(r && r.game) === game && r.uid);
        if (hit) return String(hit.uid);
      }
    } catch {
      /* 落到手填 UID */
    }
    try {
      const s = getStore && getStore().data && getStore().data.settings;
      return String((s && s.codex && s.codex.uid && s.codex.uid[game]) || '').trim();
    } catch {
      return '';
    }
  };

  /**
   * 用官方账号数据合并图鉴索引（名字 / 星级 / 图标以官方为准）。
   * 需要用户在设置里填过 UID 且本地有官方角色缓存；拿不到就原样返回。
   */
  const officialOwnedOf = async (game) => {
    try {
      const uid = await uidOfGame(game);
      if (!uid) return [];
      const pf = await readPlayerFile(game, uid);
      if (pf && pf.fromOfficial === true && Array.isArray(pf.owned)) return pf.owned;
    } catch {
      /* 合并失败不影响图鉴本体 */
    }
    return [];
  };

  /** codex:index —— 取某游戏图鉴索引（优先读盘，force 才重新拉）。 */
  ipcMain.handle('codex:index', async (_event, input = {}) => {
    const game = String(input.game || '');
    if (!sources.supportsCodex(game)) {
      return { ok: false, error: `这款游戏还没有接入图鉴：${game || '(空)'}` };
    }

    const force = input.force === true;
    /*
     * 版本感知的新鲜度：不只是「盘上有没有」，还要「是不是这个版本的」。
     * 游戏更新后 gameVersion 变了 → isIndexFresh 返回 false → 自动重拉，
     * 不用等用户手点「重新拉取」，也不用等 TTL 过期。
     */
    const gameVersion = await resolveGameVersion(game).catch(() => '');
    const nteMcGender = (game === 'neverness' && tajiduoBridge && typeof tajiduoBridge.getPlayerGender === 'function')
      ? await tajiduoBridge.getPlayerGender().catch(() => '')
      : '';
    if (!force) {
      const cached = await readIndexFile(game);
      const needsMultiFormRefresh = cached && Array.isArray(cached.chars) && (
        (game === 'starrail' && !cached.chars.some((c) => c && /^80\d\d$/.test(String(c.id || ''))))
        || (game === 'arknights' && !cached.chars.some((c) => c && String(c.id || '') === 'char_1001_amiya2'))
      );
      if (isIndexFresh(cached, gameVersion) && !needsMultiFormRefresh) {
        // ★ 2026-12-18：缓存里的老数据没有 nameCard/新角色，读盘后也补一遍胡桃元数据
        const chars = enrichCodexChars(
          game,
          game === 'genshin' ? upgradeGenshinList(sources.applySnapMeta(cached.chars)) : (game === 'neverness' ? upgradeNevernessList(cached.chars, nteMcGender) : cached.chars),
          await officialOwnedOf(game),
        );
        return {
          ok: true,
          game,
          chars,
          count: chars.length,
          updatedAt: Number(cached.updatedAt) || 0,
          gameVersion: String(cached.gameVersion || ''),
          fromCache: true,
          gaps: cached.gaps || sources.KNOWN_GAPS[game] || null,
        };
      }
    }

    try {
      const result = await sources.codexIndex(game);
      const stamp = stampOf(result.chars);
      const enriched = game === 'genshin' ? sources.applySnapMeta(result.chars) : result.chars;
      const payload = {
        game,
        chars: enriched,
        count: enriched.length,
        updatedAt: stamp.updatedAt,
        gameVersion: String((result && result.gameVersion) || gameVersion || ''),
        fingerprint: stamp.fingerprint,
        gaps: result.gaps,
      };
      // 落盘失败不影响本次返回（只是下次还得重拉）
      await writeIndexFile(game, payload).catch(() => {});
      const chars = enrichCodexChars(
        game,
        game === 'neverness' ? upgradeNevernessList(payload.chars, nteMcGender) : payload.chars,
        await officialOwnedOf(game),
      );
      return { ok: true, ...payload, chars, count: chars.length, fromCache: false };
    } catch (error) {
      /*
       * 拉取失败：**先看看盘上有没有旧数据**。
       * 设计文档 §11.1 第 3 条「一次失败不覆盖旧缓存」——
       * 所以失败时优先返回旧数据 + 一个 stale 标记，而不是让用户的图鉴突然空了。
       */
      const stale = await readIndexFile(game);
      const msg = humanizeCodexError(error);
      if (stale && Array.isArray(stale.chars) && stale.chars.length) {
        const chars = enrichCodexChars(
          game,
          game === 'genshin' ? sources.applySnapMeta(stale.chars) : (game === 'neverness' ? upgradeNevernessList(stale.chars, nteMcGender) : stale.chars),
          await officialOwnedOf(game),
        );
        return {
          ok: true,
          game,
          chars,
          count: chars.length,
          updatedAt: Number(stale.updatedAt) || 0,
          fromCache: true,
          stale: true,
          staleReason: msg,
          gaps: stale.gaps || null,
        };
      }
      return { ok: false, error: msg };
    }
  });

  /** codex:detail —— 取单个角色详情。 */
  /**
   * codex:growth —— 养成建议（光锥 / 遗器 / 技能加点）。
   *
   * 只看「资料表」，不需要玩家登录；独立成接口，
   * 图鉴详情不用它，养成页单独拉。
   */
  ipcMain.handle('codex:growth', async (_event, input = {}) => {
    const game = String(input.game || '');
    const key = String(input.key || '');
    if (!key) return { ok: false, error: '没有指定角色' };
    if (game === 'zzz') {
      try {
        const [detail, icons] = await Promise.all([
          sources.codexDetail(key).catch(() => null),
          sources.zzzGrowthIcons().catch(() => null),
        ]);
        return {
          ok: true,
          game: 'zzz',
          key,
          constellations: (detail && Array.isArray(detail.constellations)) ? detail.constellations : [],
          skills: (detail && Array.isArray(detail.skills)) ? detail.skills : [],
          skillIcons: (icons && icons.skillIcons) || {},
          engineIcons: (icons && icons.engineIcons) || {},
          discIcons: (icons && icons.discIcons) || {},
          matIcons: (icons && icons.matIcons) || {},
        };
      } catch (error) {
        return { ok: false, error: humanizeCodexError(error) };
      }
    }
    if (game !== 'starrail') return { ok: false, error: '这款游戏的养成建议还没接入' };
    try {
      const idx = await sources.codexIndex(game);
      let char = (idx.chars || []).find((c) => c.key === key) || null;
      const detail = await sources.codexDetail(key).catch(() => null);
      if (!char && detail) char = detail;
      if (!char) return { ok: false, error: '图鉴里没有这个角色' };
      const merged = { ...char, ...(detail || {}) };
      const growth = await sources.hsrGrowth(merged);
      /*
       * ★ 2026-12-08：必须把立绘字段一起带出去。
       *   之前只传 { name, pathName, element, rarity }，
       *   前端拿不到 icon/preview/portrait → 立绘区整块黑（截图实锤）。
       */
      /* 配队：从玩家角色池里挑同命途的，自己排第一 */
      let teammates = [];
      let guideTeams = [];
      let modes = null;
      let guideNote = '';
      let guideAsOf = '';
      try {
        const uid = await uidOfGame(game);
        /* 直接读已落盘的玩家缓存，不重新联网（养成页不该为了配队再打一次官方接口） */
        const cachedPlayer = uid ? await readPlayerFile(game, uid).catch(() => null) : null;
        const pool = ((cachedPlayer && Array.isArray(cachedPlayer.owned) ? cachedPlayer.owned : []) || []).filter(
          (o) => o.key !== key,
        );
        /*
         * ══ 配队思路：按**职能互补**，不是同命途 ══
         *
         * ★ 2026-12-08 修正：之前 `pathName === char.pathName` 加 10 分，
         *   等于优先挑「同命途」的角色 —— 姬子（智识）配出来一队全是输出，不能玩。
         *
         * 星铁组队常识（官方命途本身就把职能写清楚了）：
         *   输出：毁灭/巡猎/智识/记忆   增益：同谐   减益：虚无
         *   生存：存护（盾）/丰饶（奶）
         * 一队 4 人 = 主C + 增益/减益 + 生存 + 补位，缺哪个补哪个。
         */
        const ROLE = {
          Warrior: 'dps', Rogue: 'dps', Mage: 'dps', Memory: 'dps',
          Shaman: 'buff', Warlock: 'debuff',
          Knight: 'tank', Priest: 'heal',
        };
        const PATH_EN = {
          毁灭: 'Warrior', 巡猎: 'Rogue', 智识: 'Mage', 记忆: 'Memory',
          同谐: 'Shaman', 虚无: 'Warlock', 存护: 'Knight', 丰饶: 'Priest',
        };
        const roleOf = (o) => ROLE[PATH_EN[o.pathName]] || 'dps';
        const selfRole = roleOf({ pathName: char.pathName || char.weaponType });

        const byPower = (a, b) =>
          (Number(b.rarity) || 0) - (Number(a.rarity) || 0) ||
          (Number(b.level) || 0) - (Number(a.level) || 0);

        /* 第一队：自己 + 按缺口补职能 */
        const wantA =
          selfRole === 'dps' ? ['buff', 'tank', 'heal', 'debuff'] : ['dps', 'dps', 'buff', 'tank'];
        const pickedA = [];
        const usedA = new Set();
        for (const need of wantA) {
          if (pickedA.length >= 3) break;
          const hit = pool.filter((o) => !usedA.has(o.key) && roleOf(o) === need).sort(byPower)[0];
          if (hit) {
            usedA.add(hit.key);
            pickedA.push(hit);
          }
        }
        for (const o of [...pool].sort(byPower)) {
          if (pickedA.length >= 3) break;
          if (usedA.has(o.key)) continue;
          usedA.add(o.key);
          pickedA.push(o);
        }

        /*
         * 第二队：**同样按职能补位**，但优先同元素（星铁里元素共鸣是真实收益）。
         * ★ 之前只按同元素挑，第二队三个全是输出（截图实锤）。
         *   现在先补「同元素的辅助/生存」，再补其他职能，最后才用练度填。
         */
        const pickedB = [];
        const usedB = new Set();
        const takeB = (o) => {
          if (!o || usedB.has(o.key) || usedA.has(o.key) || pickedB.length >= 3) return;
          usedB.add(o.key);
          pickedB.push(o);
        };
        /* ① 同元素的增益/生存优先 */
        pool
          .filter((o) => o.element === char.element && /^(buff|tank|heal|debuff)$/.test(roleOf(o)))
          .sort(byPower)
          .forEach(takeB);
        /* ② 不同元素的增益/生存 */
        pool
          .filter((o) => /^(buff|tank|heal|debuff)$/.test(roleOf(o)))
          .sort(byPower)
          .forEach(takeB);
        /* ③ 还缺才补输出 */
        pool
          .filter((o) => roleOf(o) === 'dps')
          .sort(byPower)
          .forEach(takeB);

        const mapMate = (o) => ({
          name: o.name,
          icon: o.icon,
          pathName: o.pathName || o.profession || '',
          element: o.element,
          role: roleOf(o),
        });
        teammates = [...pickedA.map(mapMate), ...pickedB.map(mapMate)];

        /*
         * 攻略站配队：名字 → 索引里的头像，并标出玩家有没有这个角色。
         * 攻略配队优先展示，本地推算只作为「你的池子能怎么凑」的补充。
         */
        const byName = new Map(((idx.chars || []) || []).map((c) => [c.name, c]));
        const ownedNames = new Set(pool.map((o) => o.name));
        if (growth && growth.guide && Array.isArray(growth.guide.teams)) {
          guideTeams = growth.guide.teams.map((t) => ({
            label: String(t.label || ''),
            members: (t.members || []).map((m) => {
              const c = byName.get(m.name) || {};
              return {
                name: m.name,
                why: m.why || '',
                icon: c.icon || '',
                pathName: c.weaponType || c.pathName || '',
                element: c.element || '',
                owned: ownedNames.has(m.name),
              };
            }),
          }));
        }
        guideNote = growth && growth.guide ? String(growth.guide.note || '') : '';
        guideAsOf = growth && growth.guide ? String(growth.guide.asOf || '') : '';

        /* 三个深渊模式的当期队伍：成员同样补头像与「已有/未拥有」 */
        if (growth && growth.modes) {
          modes = {};
          for (const [k, m] of Object.entries(growth.modes)) {
            modes[k] = {
              key: m.key || k,
              label: String(m.label || ''),
              asOf: String(m.asOf || ''),
              source: String(m.source || ''),
              cross: String(m.cross || ''),
              teams: (m.teams || []).map((t) => ({
                name: String(t.name || ''),
                tier: String(t.tier || ''),
                by: String(t.by || ''),
                note: String(t.note || ''),
                members: (t.members || []).map((raw) => {
                  /* 「长夜月/记忆主」= 主选 + 替换位 */
                  const parts = String(raw).split('/').map((x) => x.trim()).filter(Boolean);
                  const name = parts[0] || String(raw);
                  const c = byName.get(name) || {};
                  return {
                    name,
                    alt: parts.slice(1).map((n) => {
                      const a = byName.get(n) || {};
                      return { name: n, icon: a.icon || '', owned: ownedNames.has(n) };
                    }),
                    icon: c.icon || '',
                    element: c.element || '',
                    pathName: c.weaponType || c.pathName || '',
                    owned: ownedNames.has(name),
                  };
                }),
              })),
            };
          }
        }
      } catch {
        teammates = [];
      }
      return {
        ok: true,
        game,
        key,
        char: {
          key: char.key || key,
          id: char.id || String(key).split(':')[1] || '',
          name: char.name,
          /* 星铁的「命途」存在 weaponType 里（索引字段名统一），pathName 常为空 */
          pathName: char.pathName || char.weaponType || '',
          element: char.element || '',
          rarity: char.rarity || 0,
          icon: char.icon || '',
          preview: char.preview || '',
          portrait: char.portrait || '',
          splash: char.splash || '',
          ...(char.mcGroup ? { mcGroup: char.mcGroup } : {}),
          ...(char.gender ? { gender: char.gender, genderLabel: char.genderLabel, altGenderKey: char.altGenderKey } : {}),
          ...(Array.isArray(char.variants) && char.variants.length ? { variants: char.variants } : {}),
        },
        growth: { ...growth, teammates, guideTeams, guideNote, guideAsOf, modes, sheets: growth.sheets || null },
      };
    } catch (error) {
      return { ok: false, error: humanizeCodexError(error) };
    }
  });

  ipcMain.handle('codex:detail', async (_event, input = {}) => {
    const key = String(input.key || '');
    if (!key) return { ok: false, error: '没有指定角色' };

    /*
     * ★ 2026-12-08：加超时 + 落盘缓存。
     *
     * 线上实测：网络抖动（或本地代理指向失效端口）时，
     * sources.codexDetail 会一直挂着不返回，前端停在「正在读取角色详情…」，
     * 用户看到的是永久 loading、也点不了返回。
     *
     * 现在：
     *   ① 30 秒超时（2026-12-23 从 12 秒放宽：明日方舟首次要拉两张公开表），超时立刻报错，界面能显示「读取失败 + 重试」；
     *   ② 成功的详情写进 codex/detail/<game>-<id>.json，
     *      下次网络不通时直接拿缓存的（标 stale），至少能看图鉴。
     */
    const detailPath = path.join(codexDir(), 'detail', `${String(key).replace(/[^\w-]/g, '_')}.json`);
    const readCachedDetail = async () => {
      try {
        const raw = await fsp.readFile(detailPath, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && parsed.char ? parsed : null;
      } catch {
        return null;
      }
    };
    const writeCachedDetail = async (char) => {
      try {
        await fsp.mkdir(path.dirname(detailPath), { recursive: true });
        const tmp = `${detailPath}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify({ char, savedAt: Date.now() }), 'utf8');
        await fsp.rename(tmp, detailPath);
      } catch {
        /* 落盘失败不影响本次返回 */
      }
    };

    const nteMcGender = (key.startsWith('neverness:') && tajiduoBridge && typeof tajiduoBridge.getPlayerGender === 'function')
      ? await tajiduoBridge.getPlayerGender().catch(() => '')
      : '';
    try {
      const rawChar = await Promise.race([
        sources.codexDetail(key),
        new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 30000)),
      ]);
      await writeCachedDetail(rawChar);
      const char = key.startsWith('neverness:')
        ? applyNevernessMcGender(upgradeNevernessArt(rawChar), nteMcGender)
        : rawChar;
      return { ok: true, char };
    } catch (error) {
      const cached = await readCachedDetail();
      if (cached) {
        const char = key.startsWith('arknights:') ? applyArknightsArt(cached.char)
          : key.startsWith('zzz:') ? applyZzzArt(cached.char)
            : key.startsWith('endfield:') ? applyEndfieldCacheText(cached.char)
              : key.startsWith('neverness:') ? applyNevernessMcGender(upgradeNevernessArt(cached.char), nteMcGender)
                : cached.char;
        return { ok: true, char, stale: true, error: humanizeCodexError(error), key };
      }
      const msg = error && error.message === 'TIMEOUT'
        ? '读取超时（30 秒无响应）。可能是网络或代理问题，稍后再试。'
        : humanizeCodexError(error);
      return { ok: false, error: msg, key };
    }
  });

  /** codex:update —— 强制重新拉某游戏图鉴（概览/Tab 的「更新」按钮）。 */
  ipcMain.handle('codex:update', async (_event, input = {}) => {
    const game = String(input.game || '');
    if (!sources.supportsCodex(game)) {
      return { ok: false, error: `这款游戏还没有接入图鉴：${game || '(空)'}` };
    }
    try {
      const result = await sources.codexIndex(game);
      const before = await readIndexFile(game);
      /*
       * gameVersion 要和 codex:index 的写入口径一致：读得到就记，读不到就是空串。
       * 以前这里整个字段漏掉，手动"更新"一次反而把缓存写回无版本状态，
       * 配合旧的 isIndexFresh 空版本判定，等于更新完下次还是重拉（2026-12-10 修）。
       */
      const gameVersion = await resolveGameVersion(game).catch(() => '');
      const payload = {
        game,
        chars: result.chars,
        count: result.count,
        updatedAt: Date.now(),
        gameVersion: String((result && result.gameVersion) || gameVersion || ''),
        fingerprint: stampOf(result.chars).fingerprint,
        gaps: result.gaps,
      };
      await writeIndexFile(game, payload);
      const added = before && Array.isArray(before.chars) ? result.chars.length - before.chars.length : result.chars.length;
      return { ok: true, ...payload, added };
    } catch (error) {
      return { ok: false, error: humanizeCodexError(error) };
    }
  });

  /** 绑定变更后只清除对应游戏的玩家缓存，保留官方角色资料索引。 */
  ipcMain.handle('codex:clear-players', async (_event, input = {}) => {
    const allowed = ['genshin', 'starrail', 'zzz', 'endfield', 'wutheringwaves'];
    const games = Array.isArray(input.games) ? input.games.filter((g) => allowed.includes(g)) : [];
    try {
      for (const game of games) {
        // playerMemo 的键形如 official:<game>:<uid>|<accountKey>，按 :<game>: 匹配。
        const tail = ':' + game + ':';
        for (const key of Array.from(playerMemo.keys())) {
          if (String(key).includes(tail)) playerMemo.delete(key);
        }
        for (const name of await fsp.readdir(codexDir())) {
          if (name.startsWith('player-' + game + '-') && name.endsWith('.json')) {
            await fsp.rm(path.join(codexDir(), name), { force: true });
          }
        }
      }
      return { ok: true, cleared: games };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  });

  /** codex:clear —— 清空某游戏（或全部）图鉴缓存。 */
  ipcMain.handle('codex:clear', async (_event, input = {}) => {
    const game = String(input.game || '');
    try {
      const dir = codexDir();
      const detailDir = path.join(dir, 'detail');
      if (game) {
        await fsp.rm(indexPath(game), { force: true });
        // 详情缓存文件名为 <game>_<id>.json，按前缀一并清理，避免清完索引还命中旧详情
        const detailFiles = await fsp.readdir(detailDir).catch(() => []);
        for (const f of detailFiles) {
          if (f.startsWith(`${game}_`)) {
            await fsp.rm(path.join(detailDir, f), { force: true }).catch(() => {});
          }
        }
        return { ok: true, cleared: [game] };
      }
      const files = await fsp.readdir(dir).catch(() => []);
      const cleared = [];
      for (const f of files) {
        if (f.endsWith('.json')) {
          await fsp.rm(path.join(dir, f), { force: true }).catch(() => {});
          cleared.push(f.replace(/\.json$/, ''));
        }
      }
      await fsp.rm(detailDir, { recursive: true, force: true }).catch(() => {});
      return { ok: true, cleared };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  });

  /* ────────────────────────────────────────────────────────────────
   * codex:player —— 玩家账号数据（角色面板 + 我拥有哪些角色）
   *
   * ══ 数据源优先级（2026-12-08 用户质问「你数据源怎么还拉别人家的」后改）══
   *   ① **米游社 / HoYoLAB（官方）** —— 走 roster.js，用登录态 cookie。
   *      三款游戏全支持，字段最全：等级/命座/武器/圣遗物/技能/面板。
   *   ② Enka（社区）—— 只在没登录米游社时兜底，且只支持原神/星铁。
   *   ③ 都没有 → 返回 needUid / needLogin，界面提示去登录。
   *
   * 为什么官方优先：用户明确反对「拉别人家的」。而且官方数据本来就是
   * 用户自己的账号，不存在「看到别人数据」的隐私问题。
   * ──────────────────────────────────────────────────────────────── */
  const PLAYER_TTL_MS = 3 * 60 * 1000;
  const playerMemo = new Map(); // `official:${game}:${uid}|${accountKey}` → { data, at }

  function playerPath(game, uid) {
    return path.join(codexDir(), `player-${String(game).replace(/[^\w-]/g, '')}-${String(uid).replace(/\D/g, '')}.json`);
  }

  /** 当前某个游戏绑定的账号身份；未绑定返回 default。供所有玩家缓存读取点统一隔离。 */
  function boundKeyOf(game) {
    try {
      const s = getStore && getStore().data && getStore().data.settings;
      const b = s && s.codex && s.codex.account && s.codex.account[game];
      return b && b.accountId
        ? (b.provider === 'hoyolab' ? 'hoyolab' : 'miyoushe') + ':' + String(b.accountId)
        : 'default';
    } catch {
      return 'default';
    }
  }

  async function readPlayerFile(game, uid, expectedAccountKey) {
    // 未显式传账号身份时，按该游戏的绑定推导；这样配队池/图标合并也不会读到别的账号缓存。
    const wantKey = expectedAccountKey === undefined ? boundKeyOf(game) : expectedAccountKey;
    try {
      const raw = await fsp.readFile(playerPath(game, uid), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.owned)) return null;
      // 落盘文件按 uid 命名，但不同米游社账号可能读到不同角色；按绑定身份校验，串号即视为未命中。
      if (wantKey && parsed.accountKey && parsed.accountKey !== wantKey) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function writePlayerFile(game, uid, payload) {
    try {
      const dir = codexDir();
      await fsp.mkdir(dir, { recursive: true });
      const target = playerPath(game, uid);
      const tmp = `${target}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(payload), 'utf8');
      await fsp.rename(tmp, target);
    } catch {
      /* 落盘失败不影响本次返回 */
    }
  }

  /**
   * 按 UID 首位推断服务器分区（米游社 game_record 接口的 server 参数）。
   * 规则来自米游社公开约定，多年稳定：
   *   原神：1/2→cn_gf01（官服天空岛），5→cn_qd01（B服世界树），6/7/8/9→os_asia/eur/usa/tw,hk,mo
   *   星铁：1/2→cn_gf01，5→cn_qd01，6/7/8/9→os_asia/eur/usa/tw,hk,mo
   *   绝区零：1/2→cn_gf01，5→cn_qd01，6/7/8/9→os_asia/eur/usa/tw,hk,mo
   * 注意：国际服按首位细分需要更精确的规则，这里给出保守可用值，
   * 官方接口若返回 region 错误会自然失败并回落 Enka，不会串数据。
   */
  function inferServerFromUid(game, uid) {
    const u = String(uid || '').trim();
    if (!/^\d{6,12}$/.test(u)) return '';
    const first = u[0];
    if (game === 'genshin') {
      if (first === '1' || first === '2') return 'cn_gf01';
      if (first === '5') return 'cn_qd01';
      if (first === '6') return 'os_asia';
      if (first === '7') return 'os_eur';
      if (first === '8') return 'os_usa';
      if (first === '9') return 'os_tw';
      return '';
    }
    // 星铁 / 绝区零：国服同样 1/2、5，海外首位语义一致
    if (game === 'starrail' || game === 'zzz') {
      if (first === '1' || first === '2') return 'cn_gf01';
      if (first === '5') return 'cn_qd01';
      if (first === '6') return 'os_asia';
      if (first === '7') return 'os_eur';
      if (first === '8') return 'os_usa';
      if (first === '9') return 'os_tw';
      return '';
    }
    return '';
  }

  /**
   * 把 roster.js 的输出转成 codex 要的 owned 结构。
   *
   * roster 给的是 { characters: [...] }，每条已经是归一化过的：
   *   { id, name, icon, image, rarity, level, elementName, rank(命座),
   *     weapon:{name,icon,rarity,level,refine}, relics:[...],
   *     properties:[{name,value}], skills:[{name,level,icon}] }
   *
   * 这里的好处是**连角色名和立绘都有了**（Enka 的原神接口只有 id），
   * 所以详情页不需要再去索引里补名字。
   */
  function fromRoster(game, payload) {
    const chars = Array.isArray(payload.characters) ? payload.characters : [];
    const owned = chars.map((c) => {
      const zzzArt = game === 'zzz' ? sources.zzzArtOf(c.id) : '';
      return {
      key: `${game}:${c.id}`,
      avatarId: String(c.id),
      name: String(c.name || ''),
      icon: String(c.icon || ''),
      portrait: zzzArt || String(c.portrait || ''),
      splash: zzzArt || String(c.image || ''),
      /*
       * ★ 2026-12-18：名片背景（胡桃元数据 NameCard.PicturePrefix）。
       * 角色详情主卡按它拼 api.snaphutaorp.org 的名片图，对齐用户要的
       * 「这个地方背景按角色名片显示」。没有的角色留空，前端回退渐变。
       */
      nameCard: game === 'genshin' ? sources.nameCardOf(c.id) : '',
      rarity: Number(c.rarity) || 0,
      level: Number(c.level) || 0,
      element: String(c.elementName || c.element || ''),
      /* 官方定位（星铁=命途，原神=武器类型，绝区零=职业）。配队推荐要按它归类 */
      pathName: String(c.pathName || ''),
      profession: String(c.profession || ''),
      weaponType: String((c.weapon && c.weapon.typeName) || c.weaponType || ''),
      cons: Number(c.rank) || 0,
      fetter: Number(c.fetter) || 0,
      weapon: c.weapon || null,
      relics: Array.isArray(c.relics) ? c.relics : [],
      skills: Array.isArray(c.skills) ? c.skills : [],
      /*
       * 命座：官方 roster 现在会带 constellations（原神来自
       * character/detail 的 constellations[]，星铁来自 ranks{}）。
       * 之前这个字段完全没透出去，前端读 owned.constellations 恒空，
       * 于是「命座」那一行永远不出现 —— 用户看到的是一整块空白。
       */
      constellations: Array.isArray(c.constellations) ? c.constellations : [],
      /*
       * properties → panel：roster 已经把「最终值」算好了
       * （final 就是面板显示值，字符串带 % 或数字）。
       * 这里不重新算，只做格式归一，避免和官方面板对不上。
       */
      panel: (Array.isArray(c.properties) ? c.properties : []).map((p) => {
        const raw = String(p.value == null ? '' : p.value);
        const isPct = raw.includes('%');
        const num = parseFloat(raw);
        return {
          key: String(p.name || ''),
          label: String(p.name || ''),
          fmt: isPct ? 'pct' : 'int',
          value: Number.isFinite(num) ? (isPct ? num / 100 : num) : 0,
          /* 「基础 + 加成」两段，前端照 lolomi 那种排版做 83 + 20,067 */
          base: String(p.base || ''),
          add: String(p.add || ''),
        };
      }),
      };
    });
    return {
      uid: String(payload.uid || ''),
      game,
      nickname: '',
      level: 0,
      owned,
      count: owned.length,
      source: 'miyoushe',
      fromOfficial: true,
      fetchedAt: Date.now(),
    };
  }

  ipcMain.handle('codex:player', async (_event, input = {}) => {
    const game = String(input.game || '');

    /*
     * 按游戏绑定的米游社账号（2026-12-18）：前端传 account={provider,accountId}。
     * 这个值要参与 UID 的解析，所以先算出来。
     */
    const bound = input.account && typeof input.account === 'object'
      ? { provider: input.account.provider === 'hoyolab' ? 'hoyolab' : 'miyoushe', accountId: String(input.account.accountId || '') }
      : null;
    if (bound && !bound.accountId) return { ok: false, error: '图鉴绑定配置无效，请在设置中重新选择米游社账号' };

    /*
     * UID 的解析顺序（2026-12-18 修）：
     *   ① 绑定账号自己的 roles 里该游戏的 uid —— **最权威**；
     *   ② 入参显式传的 uid；
     *   ③ 设置里手填的 settings.codex.uid[game]。
     *
     * ①排第一是因为「绑定账号」就是用户在图鉴上明确选的那个号，
     * 它的 roles 里带着真实 uid，没有第二种正确答案。原来只有②③，
     * 于是用户在概览上把账号从 A 切到 B 之后，账号换了、UID 还停在 A 的，
     * 变成「拿 B 的 cookie 查 A 的 UID」，接口当然查不到，
     * 图鉴就一直停在旧号的数据上 —— 也就是用户说的「切了没生效」。
     *
     * 手填 UID（③）只在没绑账号时兜底：绑了号还用手填的，必然串号。
     */
    let uid = '';
    if (bound) {
      try {
        const store = await readHoyolabStore(bound.provider);
        const account = store && Array.isArray(store.accounts)
          ? store.accounts.find((x) => String(x.id) === bound.accountId)
          : null;
        const roles = account && Array.isArray(account.roles) ? account.roles : [];
        const hit = roles.find((r) => String(r && r.game) === game && r.uid);
        if (hit) uid = String(hit.uid);
      } catch {
        /* 读不到就继续走下面的兜底，不因为这里失败把整次请求打死 */
      }
    }
    if (!uid) uid = String(input.uid || '').trim();
    if (!uid) {
      try {
        const s = getStore && getStore().data && getStore().data.settings;
        uid = String((s && s.codex && s.codex.uid && s.codex.uid[game]) || '').trim();
      } catch {
        uid = '';
      }
    }

    const force = input.force === true;

    /* ── 明日方舟：终末地（森空岛官方干员与装备档案）── */
    if (game === 'endfield') {
      const accountId = String((bound && bound.accountId) || input.accountId || '').trim();
      const liveMemoKey = `skland:endfield|${accountId || 'active'}`;
      const liveHit = playerMemo.get(liveMemoKey);
      if (!force && liveHit && Date.now() - liveHit.at < PLAYER_TTL_MS) {
        return { ok: true, ...liveHit.data, fromCache: true };
      }
      if (!sklandBridge || typeof sklandBridge.fetchEndfieldCard !== 'function') {
        return { ok: false, needLogin: true, error: '森空岛模块未就绪，请重启启动器后再试' };
      }
      try {
        const res = await sklandBridge.fetchEndfieldCard({ accountId });
        if (!res || !res.ok || !res.data) {
          return {
            ok: false,
            needLogin: Boolean(res && res.needLogin),
            error: (res && res.error) || '请先登录鹰角/森空岛账号，即可读取终末地干员与装备面板',
          };
        }
        let codexChars = [];
        try {
          const idxCached = await readIndexFile('endfield');
          if (idxCached && Array.isArray(idxCached.chars) && idxCached.chars.length) {
            codexChars = idxCached.chars;
          } else {
            const freshIdx = await sources.codexIndex('endfield');
            codexChars = Array.isArray(freshIdx && freshIdx.chars) ? freshIdx.chars : [];
          }
        } catch { /* ignore */ }
        const data = fromEndfieldCard(res.data, codexChars, res.role);
        data.accountKey = `skland:${res.accountId || accountId || 'active'}`;
        playerMemo.set(liveMemoKey, { data, at: Date.now() });
        const roleKey = String((res.role && (res.role.roleId || res.role.uid)) || (res.data.base && res.data.base.roleId) || '0');
        await writePlayerFile('endfield', roleKey, data);
        return { ok: true, ...data, fromCache: false };
      } catch (error) {
        return { ok: false, error: humanizeCodexError(error) };
      }
    }

    /* ── 鸣潮（库街区官方共鸣者列表）── */
    if (game === 'wutheringwaves') {
      const accountId = String((bound && bound.accountId) || input.accountId || '').trim();
      const liveMemoKey = `kuro:wutheringwaves|${accountId || 'active'}`;
      const liveHit = playerMemo.get(liveMemoKey);
      if (!force && liveHit && Date.now() - liveHit.at < PLAYER_TTL_MS) {
        return { ok: true, ...liveHit.data, fromCache: true };
      }
      if (!kuroBridge || typeof kuroBridge.fetchWuwaRoleList !== 'function') {
        return { ok: false, needLogin: true, error: '库街区模块未就绪，请重启启动器后再试' };
      }
      try {
        const res = await kuroBridge.fetchWuwaRoleList({ accountId });
        if (!res || !res.ok || !res.data) {
          return {
            ok: false,
            needLogin: Boolean(res && res.needLogin),
            error: (res && res.error) || '请先登录库街区账号，即可读取鸣潮共鸣者面板与声骸数据',
          };
        }
        let codexChars = [];
        try {
          const idxCached = await readIndexFile('wutheringwaves');
          if (idxCached && Array.isArray(idxCached.chars) && idxCached.chars.length) {
            codexChars = idxCached.chars;
          } else {
            const freshIdx = await sources.codexIndex('wutheringwaves');
            codexChars = Array.isArray(freshIdx && freshIdx.chars) ? freshIdx.chars : [];
          }
        } catch { /* ignore */ }
        const data = fromWuwaRoleList(res.data, codexChars, res.role);
        data.accountKey = `kuro:${res.accountId || accountId || 'active'}`;
        playerMemo.set(liveMemoKey, { data, at: Date.now() });
        const roleKey = String((res.role && (res.role.roleId || res.role.uid)) || '0');
        await writePlayerFile('wutheringwaves', roleKey, data);
        return { ok: true, ...data, fromCache: false };
      } catch (error) {
        return { ok: false, error: humanizeCodexError(error) };
      }
    }

    /* ── 异环（塔吉多官方异能者列表与面板）── */
    if (game === 'neverness') {
      const accountId = String((bound && bound.accountId) || input.accountId || '').trim();
      const liveMemoKey = `tajiduo:neverness|${accountId || 'active'}`;
      const liveHit = playerMemo.get(liveMemoKey);
      if (!force && liveHit && Date.now() - liveHit.at < PLAYER_TTL_MS) {
        return { ok: true, ...liveHit.data, fromCache: true };
      }
      if (!tajiduoBridge || typeof tajiduoBridge.fetchNteRoleList !== 'function') {
        return { ok: false, needLogin: true, error: '塔吉多模块未就绪，请重启启动器后再试' };
      }
      try {
        const res = await tajiduoBridge.fetchNteRoleList({ accountId });
        if (!res || !res.ok || !Array.isArray(res.data)) {
          return {
            ok: false,
            needLogin: Boolean(res && res.needLogin),
            error: (res && res.error) || '请先登录塔吉多账号，即可读取异环异能者面板、弧盘与卡带数据',
          };
        }
        let codexChars = [];
        try {
          const idxCached = await readIndexFile('neverness');
          if (idxCached && Array.isArray(idxCached.chars) && idxCached.chars.length) {
            codexChars = idxCached.chars;
          } else {
            const freshIdx = await sources.codexIndex('neverness');
            codexChars = Array.isArray(freshIdx && freshIdx.chars) ? freshIdx.chars : [];
          }
        } catch { /* ignore */ }
        const mcGender = String(res.gender || '').trim();
        const byName = new Map();
        for (const rawCh of codexChars) {
          const ch = applyNevernessMcGender(upgradeNevernessArt(rawCh), mcGender);
          if (ch && ch.name) byName.set(String(ch.name).trim(), ch);
        }
        const elemMap = { 1: '光', 2: '灵', 3: '咒', 4: '混沌', 5: '冽', 6: '幸' };
        const owned = res.data.map((ch) => {
          const name = String((ch && ch.name) || '').trim();
          const meta = byName.get(name) || null;
          const id = String((ch && ch.id) || (meta && meta.id) || name);
          const key = String((meta && meta.key) || id);
          const fork = (ch && ch.fork && typeof ch.fork === 'object' && ch.fork.name) ? ch.fork : null;
          const suit = (ch && ch.suit && typeof ch.suit === 'object') ? ch.suit : null;
          const suitItems = [
            ...(Array.isArray(suit && suit.core) ? suit.core.map((x) => ({ ...x, slotName: '核心卡带' })) : []),
            ...(Array.isArray(suit && suit.pie) ? suit.pie.map((x) => ({ ...x, slotName: '切片卡带' })) : []),
          ];
          const qualityNum = Number(ch && ch.quality) || 0;
          const rarity = (meta && meta.rarity) || (qualityNum >= 4 ? 5 : 4);
          const item = {
            id,
            key,
            name,
            level: Number(ch && ch.alev) || 1,
            cons: Number(ch && ch.awakenLev) || 0,
            slev: Number(ch && ch.slev) || 0,
            element: (meta && meta.element) || elemMap[Number(ch && ch.elementType)] || String((ch && ch.elementType) || ''),
            weaponType: (meta && meta.weaponType) || String((ch && ch.groupType) || ''),
            rarity,
            icon: (meta && meta.icon) || String((ch && (ch.icon || ch.avatar || ch.headImg || ch.pic)) || ''),
            portrait: (meta && (meta.portrait || meta.splash || meta.icon)) || String((ch && (ch.portrait || ch.pic || ch.icon || ch.avatar)) || ''),
            weapon: fork ? {
              id: String(fork.id || ''),
              name: String(fork.name || ''),
              level: Number(fork.alev) || 1,
              refine: Number(fork.slev) || 1,
              buffName: String(fork.buffName || ''),
              properties: Array.isArray(fork.properties) ? fork.properties : [],
            } : null,
            suit: suit ? {
              name: String(suit.name || ''),
              des2: String(suit.des2 || ''),
              des4: String(suit.des4 || ''),
              activeNum: Number(suit.suitActivateNum) || 0,
              items: suitItems,
            } : null,
            properties: Array.isArray(ch && ch.properties) ? ch.properties : [],
            skills: Array.isArray(ch && ch.skills) ? ch.skills : [],
            citySkills: Array.isArray(ch && ch.citySkills) ? ch.citySkills : [],
          };
          const chRawGender = ch && (ch.gender ?? ch.sex);
          const itemGender = (String(chRawGender ?? '') === '2' || /^f|女/i.test(String(chRawGender ?? '')))
            ? 'female'
            : (String(chRawGender ?? '') === '1' || /^m|男/i.test(String(chRawGender ?? '')))
              ? 'male'
              : mcGender;
          return applyNevernessMcGender(item, itemGender);
        });
        const role = res.role || {};
        const data = {
          uid: String(role.roleId || role.uid || ''),
          nickname: String(role.roleName || ''),
          level: Number(role.roleLevel) || 0,
          playerGender: mcGender,
          source: 'tajiduo',
          owned,
          accountKey: `tajiduo:${res.accountId || accountId || 'active'}`,
          updatedAt: Date.now(),
        };
        playerMemo.set(liveMemoKey, { data, at: Date.now() });
        const roleKey = String(data.uid || '0');
        await writePlayerFile('neverness', roleKey, data);
        return { ok: true, ...data, fromCache: false };
      } catch (error) {
        return { ok: false, error: humanizeCodexError(error) };
      }
    }

    /* 2026-12-23：目前只有原神 / 星铁 / 绝区零 / 崩坏3 / 终末地 / 鸣潮 / 异环有玩家数据接口；其余游戏先如实说明，避免前端误显示「正在读取」。 */
    if (!['genshin', 'starrail', 'zzz', 'bh3'].includes(game)) {
      return { ok: false, error: '这款游戏暂不支持读取玩家数据（官方没有开放对外接口）' };
    }

    /* ── ① 先试官方（米游社 / HoYoLAB）：任何游戏都支持 ── */
    if (!uid) {
      return { ok: false, needUid: true, error: '还没填 UID' };
    }
    if (!/^\d{6,12}$/.test(uid)) {
      return { ok: false, needUid: true, error: 'UID 格式不对（应该是 6~12 位数字）' };
    }

    const memoKey = `official:${game}:${uid}`;
    // 内存命中必须按实际读取账号计算，见下方的 liveMemoKey。
    const boundKey = bound ? bound.provider + ':' + bound.accountId : 'default';
    const liveMemoKey = memoKey + '|' + boundKey;
    const liveHit = playerMemo.get(liveMemoKey);
    if (!force && liveHit && Date.now() - liveHit.at < PLAYER_TTL_MS) {
      return { ok: true, ...liveHit.data, fromCache: true };
    }

    /*
     * roster 需要登录态。两个 provider 都试：
     *   国内用户 → miyoushe；国际用户 → hoyolab。
     * 哪个有账号用哪个，都有就先 miyoushe（用户大概率是国内号）。
     *
     * ★ server 参数不能靠手填（2026-12-08 踩坑）：
     *   米游社接口对 server 校验很严，传空会直接返回
     *   `param server error: value length must be at least 1 runes`。
     *   正确做法是从**登录状态里的 roles** 里按 uid 反查 region：
     *   用户登录过，roles 里就有 { game, uid, region }。
     */
    let rosterRes = null;
    let lastRosterErr = '';
    /* 按游戏绑定的账号（2026-12-18）：前端传 account={provider,accountId} 时只用它指定的账号，
       原神/崩铁各用各的不串号；没传就退回两 provider 都试、用全局激活账号。 */
    const providers = bound ? [bound.provider] : ['miyoushe', 'hoyolab'];
    for (const provider of providers) {
      try {
        const store = await readHoyolabStore(provider);
        if (!store || !store.accounts || !store.accounts.length) continue;
        const account = bound
          ? store.accounts.find((x) => String(x.id) === bound.accountId)
          : pickHoyolabAccount(store, input.accountId);
        if (!account) {
          if (bound) return { ok: false, error: '图鉴绑定的米游社账号未登录或已移除，请在设置里重新选择这个游戏的读取账号' };
          continue;
        }

        // 从账号的 roles 里找出这个游戏 + 这个 UID 的 server
        let server = String(input.server || '').trim();
        if (!server) {
          const roles = Array.isArray(account.roles) ? account.roles : [];
          const hit = roles.find((r) => String(r.game) === game && String(r.uid) === uid);
          if (hit && hit.region) server = String(hit.region);
        }
        /*
         * server 兜底（2026-12-18：用户图鉴只显示展柜 12 个角色）：
         *   roles 里往往只有米游社账号自己的 UID，跟游戏 UID 对不上，
         *   导致这里 continue 跳过官方接口，直接回落 Enka（只有展柜角色）。
         *   原神/星铁/绝区零的区服能按 UID 首位可靠推断，用它兜底，
         *   让 /character/list 这类全量接口有机会走通（Enka 只有展柜，拿不到全角色）。
         */
        if (!server) server = inferServerFromUid(game, uid);
        if (!server) {
          lastRosterErr = '没找到这个 UID 对应的服务器分区，请在账号中心确认角色已同步';
          continue;
        }

        const res = await roster.loadRoster(miyousheModule, {
          userData: app.getPath('userData'),
          game,
          uid,
          server,
          providerId: provider,
          accountId: String(account.id || ''),
          cookie: account.cookie,
          force,
        });
        if (res && res.ok && Array.isArray(res.characters) && res.characters.length) {
          rosterRes = res;
          break;
        }
        if (res && res.error) lastRosterErr = String(res.error);
      } catch (error) {
        lastRosterErr = String((error && error.message) || error);
      }
    }

    if (rosterRes) {
      const data = { ...fromRoster(game, rosterRes), accountKey: boundKey };
      playerMemo.set(liveMemoKey, { data, at: Date.now() });
      await writePlayerFile(game, uid, data);
      return { ok: true, ...data, fromCache: rosterRes.fromCache === true };
    }

    /* ── ② 官方拿不到 → Enka 兜底（仅原神 / 星铁）── */
    if (bound) {
      return { ok: false, error: '绑定账号没有读到官方角色数据' + (lastRosterErr ? '：' + lastRosterErr : '。请确认该账号已经开放角色展示，并重新进入图鉴'), uid };
    }
    if (sources.supportsPlayer(game)) {
      try {
        const data = await sources.playerData(game, uid);
        data.source = 'enka';
        data.fromOfficial = false;
        /*
         * Enka 只能读到玩家在游戏里公开的「角色展柜」角色，不是全账号角色。
         * 打上标记，前端据此提示"仅展柜角色"，避免用户误以为这是全部。
         * 要读全量角色必须在账号中心登录米游社（走官方 /character/list）。
         */
        data.showcaseOnly = true;
        playerMemo.set(liveMemoKey, { data, at: Date.now() });
        await writePlayerFile(game, uid, data);
        return { ok: true, ...data, fromCache: false };
      } catch (error) {
        const msg = humanizeCodexError(error);
        const stale = await readPlayerFile(game, uid, boundKey);
        if (stale && Array.isArray(stale.owned) && stale.owned.length) {
          return { ok: true, ...stale, fromCache: true, stale: true, staleReason: msg };
        }
        return {
          ok: false,
          error: msg,
          uid,
          hint: lastRosterErr
            ? `官方接口也没读到：${lastRosterErr}`
            : '在启动器左下角登录米游社，就能读到官方的完整角色数据',
        };
      }
    }

    /* ── ③ 绝区零：只能靠官方，官方没登录就明说 ── */
    return {
      ok: false,
      needLogin: true,
      error:
        game === 'zzz'
          ? '绝区零的角色数据只有米游社官方接口有，先在启动器左下角登录米游社'
          : `这款游戏还不支持读取玩家数据：${game || '(空)'}`,
      hint: lastRosterErr || '登录米游社后可以读到官方完整的角色面板、武器与圣遗物',
    };
  });

  /* ── 鸣潮单共鸣者详细面板（武器 / 5 声骸 / 属性 / 共鸣链 / 技能），按需读取并落盘缓存 ── */
  const wuwaDetailMemo = new Map();
  ipcMain.handle('codex:wuwa-detail', async (_event, input = {}) => {
    const charId = String(input.charId || '').trim();
    const accountId = String(input.accountId || '').trim();
    const force = input.force === true;
    if (!charId) return { ok: false, error: '缺少共鸣者 ID' };
    if (!kuroBridge || typeof kuroBridge.fetchWuwaRoleDetail !== 'function') {
      return { ok: false, needLogin: true, error: '库街区模块未就绪' };
    }
    const memoKey = `${accountId || 'active'}:${charId}`;
    const hit = wuwaDetailMemo.get(memoKey);
    if (!force && hit && Date.now() - hit.at < 10 * 60 * 1000) {
      return { ok: true, data: hit.data, fromCache: true };
    }
    try {
      const res = await kuroBridge.fetchWuwaRoleDetail({ accountId, charId });
      if (!res || !res.ok || !res.data) {
        return { ok: false, needLogin: Boolean(res && res.needLogin), error: (res && res.error) || '读取共鸣者详情失败' };
      }
      const normData = fromWuwaRoleDetail(res.data);
      wuwaDetailMemo.set(memoKey, { data: normData, at: Date.now() });
      try {
        const roleId = String((res.role && (res.role.roleId || res.role.uid)) || '0');
        const dir = path.join(codexDir(), 'wuwa-detail');
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(path.join(dir, `${roleId}_${charId}.json`), JSON.stringify({ data: normData, savedAt: Date.now() }), 'utf8');
      } catch { /* ignore */ }
      return { ok: true, data: normData, fromCache: false };
    } catch (error) {
      return { ok: false, error: humanizeCodexError(error) };
    }
  });
}

/**
 * 把底层的英文错误翻成用户能懂的话。
 *
 * 这一层的必要性：图鉴是唯一「直接打第三方公开接口」的功能，
 * 错误几乎都是网络类（HTTP 404 / 超时 / DNS），原样抛给界面就是
 * 一句 "HTTP 404"，用户不知道该怎么办。
 */
function humanizeCodexError(error) {
  const raw = String((error && error.message) || error || '');
  if (/HTTP 404|HTTP 403/.test(raw)) {
    return '图鉴数据源暂时取不到这个内容（接口返回 404/403）。可能是数据源改了路径，等下次更新或反馈给我们。';
  }
  if (/HTTP 5\d\d/.test(raw)) {
    return '图鉴数据源那边出错了（服务端错误），过一会儿再试。';
  }
  if (/TIMEOUT|timeout|AbortError/i.test(raw)) {
    return '读取图鉴超时了。检查一下网络（或代理），再点一次「更新」。';
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(raw)) {
    return '连不上图鉴数据源（域名解析失败）。可能是网络问题或该数据源已停用。';
  }
  if (/ECONNRESET|socket hang up/i.test(raw)) {
    return '连接被中途断开。挂代理的话试试换节点或关掉直连再试。';
  }
  if (/非 JSON|不是 JSON/.test(raw)) {
    return '图鉴数据源返回了非 JSON 内容（可能被拦截或改版），拿不到数据。';
  }
  return raw || '读取图鉴失败';
}

/**
 * 格式化终末地森空岛富文本（插值 {key:0%} / {key:0} 并剥离 <@...> / <#...> / </> 标签）。
 */
function formatEfRichText(raw, params) {
  let s = String(raw || '');
  if (!s) return '';
  const p = (params && typeof params === 'object') ? params : {};
  s = s.replace(/\{([a-zA-Z0-9_]+)(?::([^}]*))?\}/g, (_, k, fmt) => {
    if (p[k] === undefined || p[k] === null || p[k] === '') return '';
    const rawVal = p[k];
    const num = Number(rawVal);
    if (Number.isFinite(num)) {
      if (fmt && fmt.includes('%')) {
        const pct = Math.round(num * 1000) / 10;
        return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
      }
      const rounded = Math.round(num * 100) / 100;
      return String(rounded);
    }
    return String(rawVal);
  });
  s = s.replace(/<\/?[a-zA-Z0-9_.#@-]+>/g, '').replace(/<\/>/g, '');
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 把森空岛 endfieldCard（card/detail）里的 chars[] 归一化为 codex:player 的 owned[] 结构。
 */
function fromEndfieldCard(detail, codexChars = [], role = null) {
  const d = (detail && typeof detail === 'object') ? detail : {};
  const base = (d.base && typeof d.base === 'object') ? d.base : {};
  const norm = (s) => String(s || '').trim().replace(/[·•・．.\s]/g, '');
  const byName = new Map();
  for (const ch of (Array.isArray(codexChars) ? codexChars : [])) {
    if (ch && ch.name) byName.set(norm(ch.name), ch);
  }
  const EQUIP_SLOTS = [
    ['bodyEquip', '护甲'],
    ['armEquip', '护手'],
    ['firstAccessory', '配件一'],
    ['secondAccessory', '配件二'],
    ['tacticalItem', '战术物品'],
  ];
  const rawChars = Array.isArray(d.chars) ? d.chars : [];
  const owned = rawChars.map((c) => {
    const cd = (c && c.charData) || {};
    const name = String(cd.name || '').trim();
    const matched = byName.get(norm(name)) || null;
    const userSkills = (c && c.userSkills && typeof c.userSkills === 'object') ? c.userSkills : {};
    const skills = (Array.isArray(cd.skills) ? cd.skills : []).map((sk) => {
      const u = userSkills[sk.id] || null;
      return {
        id: String(sk.id || ''),
        name: String(sk.name || ''),
        typeName: String((sk.type && sk.type.value) || ''),
        icon: String(sk.iconUrl || ''),
        level: Number(u && u.level) || 1,
        maxLevel: Number(u && u.maxLevel) || 12,
      };
    });
    const wRaw = c && c.weapon && c.weapon.weaponData ? c.weapon : null;
    const rawGem = wRaw && wRaw.gem && typeof wRaw.gem === 'object' ? wRaw.gem : null;
    const gemTerms = rawGem && Array.isArray(rawGem.terms)
      ? rawGem.terms
          .map((t) => ({ id: String((t && t.id) || ''), name: String((t && t.name) || '').trim(), cost: Number(t && t.cost) || 0 }))
          .filter((t) => t.name)
      : [];
    const gem = rawGem && ((rawGem.gemData && rawGem.gemData.name) || gemTerms.length)
      ? {
          name: String((rawGem.gemData && rawGem.gemData.name) || '武器基质'),
          icon: String((rawGem.gemData && rawGem.gemData.icon) || rawGem.icon || ''),
          terms: gemTerms,
        }
      : null;
    const weapon = wRaw
      ? {
          name: String(wRaw.weaponData.name || ''),
          icon: String(wRaw.weaponData.iconUrl || ''),
          rarity: Number(wRaw.weaponData.rarity && wRaw.weaponData.rarity.value) || 0,
          level: Number(wRaw.level) || 1,
          breakthrough: Number(wRaw.breakthroughLevel) || 0,
          refine: Number(wRaw.refineLevel) || 0,
          typeName: String((wRaw.weaponData.type && wRaw.weaponData.type.value) || ''),
          desc: formatEfRichText(wRaw.weaponData.description || ''),
          skills: (Array.isArray(wRaw.weaponData.skills) ? wRaw.weaponData.skills : [])
            .map((s) => String((s && s.value) || '').trim())
            .filter(Boolean),
          skillRows: (Array.isArray(wRaw.skills) ? wRaw.skills : [])
            .map((sk) => ({
              key: String((sk && sk.key) || ''),
              name: String((sk && sk.name) || '').trim(),
              level: Number(sk && sk.level) || 0,
              baseLevel: Number(sk && sk.currentBaseLevel) || 0,
              maxLevel: Number(sk && sk.currentMaxLevel) || 9,
              gemTermId: String((sk && sk.gemTermId) || ''),
            }))
            .filter((sk) => sk.name),
          gem,
        }
      : null;
    const relics = [];
    for (const [field, posName] of EQUIP_SLOTS) {
      const slot = c && c[field];
      const ed = slot && (slot.equipData || slot.tacticalItemData || slot.itemData);
      if (!ed || !ed.name) continue;
      const rarKey = String((ed.rarity && (ed.rarity.key || ed.rarity.value)) || '');
      const rarNum = Number((rarKey.match(/(\d+)/) || [])[1]) || 5;
      const isTactical = field === 'tacticalItem';
      relics.push({
        posName,
        isTactical,
        name: String(ed.name || ''),
        icon: String(ed.iconUrl || ''),
        rarity: rarNum,
        rarityLabel: String((ed.rarity && ed.rarity.value) || ''),
        level: Number((ed.level && ed.level.value) || slot.level || 0),
        baseAttrValue: Number(ed.baseAttrValue) || 0,
        set: String((ed.suit && ed.suit.name) || ''),
        suitDesc: ed.suit ? formatEfRichText(ed.suit.skillDesc || ed.suit.desc || '', ed.suit.skillDescParams) : '',
        properties: Array.isArray(ed.properties) ? ed.properties : [],
        enhance: (slot && slot.enhance && typeof slot.enhance === 'object') ? slot.enhance : {},
        canEnhance: Boolean(slot && (slot.canEnhance || ed.canEnhance)),
        activeDesc: isTactical ? formatEfRichText(ed.activeEffect || '', ed.activeEffectParams) : '',
        passiveDesc: isTactical ? formatEfRichText(ed.passiveEffect || '', ed.passiveEffectParams) : '',
      });
    }
    const tObj = (c && c.talent && typeof c.talent === 'object') ? c.talent : {};
    const unlockedIds = new Set([
      ...(Array.isArray(tObj.latestPassiveSkillNodes) ? tObj.latestPassiveSkillNodes : []),
      ...(Array.isArray(tObj.attrNodes) ? tObj.attrNodes : []),
      ...(Array.isArray(tObj.latestFactorySkillNodes) ? tObj.latestFactorySkillNodes : []),
      ...(Array.isArray(tObj.latestSpaceshipSkillNodes) ? tObj.latestSpaceshipSkillNodes : []),
    ].map((x) => String(x || '')).filter(Boolean));
    const talents = [];
    const seenTalent = new Set();
    const pushTalents = (arr, kind) => {
      for (const t of (Array.isArray(arr) ? arr : [])) {
        if (!t || !t.id || !unlockedIds.has(String(t.id))) continue;
        if (seenTalent.has(String(t.id))) continue;
        seenTalent.add(String(t.id));
        talents.push({
          id: String(t.id),
          name: String(t.name || ''),
          kind,
          icon: String(t.iconUrl || ''),
          desc: formatEfRichText(t.desc || '', t.descParams),
        });
      }
    };
    pushTalents(cd.combatTalents, 'combat');
    pushTalents(cd.abilityTalents, 'ability');
    pushTalents(cd.cultivationTalents, 'cultivation');

    const fullIllustration = String(cd.illustrationUrl || cd.avatarRtUrl || (matched && matched.splash) || '');
    return {
      key: matched ? matched.key : `endfield:${c.id || name}`,
      id: matched ? matched.id : String(c.id || name),
      avatarId: String(c.id || ''),
      uid: String((role && (role.roleId || role.uid)) || base.roleId || ''),
      name,
      rarity: Number(cd.rarity && cd.rarity.value) || (matched ? matched.rarity : 0),
      element: String((cd.property && cd.property.value) || (matched && matched.element) || ''),
      weaponType: String((cd.weaponType && cd.weaponType.value) || (matched && matched.weaponType) || ''),
      profession: String((cd.profession && cd.profession.value) || (matched && matched.className) || ''),
      tags: (Array.isArray(cd.tags) ? cd.tags : []).map((t) => String(t || '').trim()).filter(Boolean),
      level: Number(c.level) || 1,
      evolvePhase: Number(c.evolvePhase) || 0,
      cons: Number(c.potentialLevel) || 0,
      ownTs: Number(c.ownTs) || 0,
      icon: String(cd.avatarSqUrl || (matched && matched.icon) || ''),
      avatarRt: String(cd.avatarRtUrl || ''),
      splash: fullIllustration,
      portrait: fullIllustration,
      weapon,
      skills,
      talents,
      relics,
      panel: [],
    };
  });
  return {
    game: 'endfield',
    uid: String((role && (role.roleId || role.uid)) || base.roleId || ''),
    nickname: String(base.name || (role && role.nickname) || ''),
    level: Number(base.level) || 0,
    worldLevel: Number(base.worldLevel) || 0,
    owned,
    source: 'skland',
    fromOfficial: true,
    updatedAt: Date.now(),
  };
}

/**
 * 把库街区 roleData（aki/roleBox/akiBox/roleData）里的 roleList[] 归一化为 codex:player 的 owned[] 结构。
 */
const WUWA_ROVER_MALE_IDS = new Set(['1501', '1604', '1406', '1307']);
const WUWA_ROVER_FEMALE_IDS = new Set(['1502', '1605', '1408', '1308']);

function detectWuwaRoverGender(roleId, roleName) {
  const rid = String(roleId || '').trim();
  if (WUWA_ROVER_FEMALE_IDS.has(rid)) return 'female';
  if (WUWA_ROVER_MALE_IDS.has(rid)) return 'male';
  const nm = String(roleName || '');
  if (nm.includes('女')) return 'female';
  if (nm.includes('男')) return 'male';
  return '';
}

function fromWuwaRoleList(rawData, codexChars = [], role = null) {
  const d = (rawData && typeof rawData === 'object') ? rawData : {};
  const list = Array.isArray(d.roleList) ? d.roleList : (Array.isArray(rawData) ? rawData : []);
  const norm = (s) => String(s || '').trim().replace(/[·•・．.\s-]/g, '');
  const byName = new Map();
  for (const ch of (Array.isArray(codexChars) ? codexChars : [])) {
    if (ch && ch.name) byName.set(norm(ch.name), ch);
  }
  const uid = String((role && (role.roleId || role.uid)) || '');
  let playerGender = '';
  const owned = list.map((r) => {
    const name = String((r && r.roleName) || '').trim();
    const attrName = String((r && r.attributeName) || '').trim();
    const rid = String((r && r.roleId) || '');
    let matched = byName.get(norm(name)) || null;
    if (!matched && name.startsWith('漂泊者')) {
      const g = detectWuwaRoverGender(rid, name) || playerGender || 'female';
      if (g) playerGender = g;
      const gZh = g === 'male' ? '男' : '女';
      matched = byName.get(norm(`漂泊者-${gZh}-${attrName}`))
        || (Array.isArray(codexChars) ? codexChars.find((ch) => ch && String(ch.name || '').includes(`漂泊者-${gZh}`) && (!attrName || String(ch.element || '') === attrName)) : null)
        || null;
    } else if (name.startsWith('漂泊者')) {
      const g = detectWuwaRoverGender(rid, name);
      if (g) playerGender = g;
    }
    const skin = (r && r.roleSkin && typeof r.roleSkin === 'object') ? r.roleSkin : null;
    const pic = String((skin && skin.picUrl) || (r && r.rolePicUrl) || (matched && matched.splash) || '');
    const ico = String((skin && skin.skinIcon) || (r && r.roleIconUrl) || (matched && matched.icon) || '');
    return {
      key: matched ? matched.key : `wutheringwaves:${rid || name}`,
      id: matched ? matched.id : (rid || name),
      avatarId: rid,
      charId: rid,
      uid,
      name: matched ? matched.name : name,
      rarity: Number(r && r.starLevel) || (matched ? matched.rarity : 5),
      element: attrName || (matched && matched.element) || '',
      weaponType: String((r && r.weaponTypeName) || (matched && matched.weaponType) || ''),
      level: Number(r && r.level) || 1,
      breach: Number(r && r.breach) || 0,
      cons: Number(r && r.chainUnlockNum) || 0,
      totalSkillLevel: Number(r && r.totalSkillLevel) || 0,
      icon: ico,
      splash: pic,
      portrait: pic,
      weapon: null,
      skills: [],
      relics: [],
      panel: [],
    };
  });
  return {
    game: 'wutheringwaves',
    uid,
    nickname: String((role && (role.roleName || role.nickname)) || ''),
    level: Number(role && role.roleLevel) || 0,
    playerGender: playerGender || 'female',
    owned,
    source: 'kuro',
    fromOfficial: true,
    updatedAt: Date.now(),
  };
}

/**
 * 把库街区 getRoleDetail（aki/roleBox/akiBox/getRoleDetail）归一化为前端可直接渲染的详情结构。
 */
function fromWuwaRoleDetail(rawData) {
  const d = (rawData && typeof rawData === 'object') ? rawData : {};
  const attrList = Array.isArray(d.roleAttributeList) ? d.roleAttributeList : [];
  const panel = attrList
    .filter((a) => a && a.attributeName && a.attributeValue != null && String(a.attributeValue).trim() !== '')
    .map((a) => ({
      label: String(a.attributeName),
      value: String(a.attributeValue),
      icon: String(a.iconUrl || ''),
    }));

  const wd = d.weaponData && d.weaponData.weapon ? d.weaponData : null;
  const rawWProps = wd
    ? (Array.isArray(wd.weaponPropList) ? wd.weaponPropList
      : Array.isArray(wd.props) ? wd.props
      : Array.isArray(wd.weapon.propList) ? wd.weapon.propList : [])
    : [];
  const weapon = wd
    ? {
        id: String(wd.weapon.weaponId || ''),
        name: String(wd.weapon.weaponName || ''),
        icon: String(wd.weapon.weaponIcon || ''),
        rarity: Number(wd.weapon.weaponStarLevel) || 0,
        level: Number(wd.level) || 1,
        breach: Number(wd.breach) || 0,
        refine: Number(wd.resonLevel) || 1,
        effectName: String(wd.weapon.weaponEffectName || ''),
        effectDesc: String(wd.weapon.effectDescription || wd.weapon.weaponEffectDescription || wd.weapon.desc || ''),
        props: rawWProps
          .filter((x) => x && (x.attributeName || x.name))
          .map((x) => ({ name: String(x.attributeName || x.name), val: String(x.attributeValue ?? x.val ?? x.value ?? '') })),
      }
    : null;

  const CORE_SKILL_TYPES = ['常态攻击', '共鸣技能', '共鸣回路', '共鸣解放', '变奏技能'];
  const rawSkills = Array.isArray(d.skillList) ? d.skillList : [];
  const skills = [];
  const seenSkillType = new Set();
  for (const s of rawSkills) {
    const sk = s && s.skill;
    if (!sk || !sk.name) continue;
    const tp = String(sk.type || '').trim();
    if (CORE_SKILL_TYPES.length && tp && !CORE_SKILL_TYPES.includes(tp)) continue;
    if (tp && seenSkillType.has(tp)) continue;
    if (tp) seenSkillType.add(tp);
    skills.push({
      id: String(sk.id || ''),
      typeName: tp || sk.name,
      name: String(sk.name || ''),
      icon: String(sk.iconUrl || ''),
      level: Number(s.level) || 1,
      maxLevel: 10,
    });
  }

  const chains = (Array.isArray(d.chainList) ? d.chainList : []).map((c, idx) => ({
    order: Number(c && c.order) || (idx + 1),
    name: String((c && c.name) || `第 ${idx + 1} 链`),
    desc: String((c && c.description) || ''),
    icon: String((c && c.iconUrl) || ''),
    unlocked: Boolean(c && c.unlocked),
  }));

  const pd = d.phantomData && typeof d.phantomData === 'object' ? d.phantomData : {};
  const rawPhantoms = Array.isArray(pd.equipPhantomList) ? pd.equipPhantomList : [];
  const relics = rawPhantoms.filter(Boolean).map((p) => {
    const pp = p.phantomProp || {};
    const fd = p.fetterDetail || {};
    return {
      name: String(pp.name || '声骸'),
      icon: String(pp.iconUrl || ''),
      cost: Number(p.cost ?? pp.cost) || 0,
      quality: Number(p.quality ?? pp.quality) || 5,
      level: Number(p.level) || 0,
      set: String(fd.name || ''),
      setIcon: String(fd.iconUrl || ''),
      setDesc2: String(fd.firstDescription || ''),
      setDesc5: String(fd.secondDescription || ''),
      mainProps: (Array.isArray(p.mainProps) ? p.mainProps : [])
        .filter((x) => x && x.attributeName)
        .map((x) => ({ name: String(x.attributeName), val: String(x.attributeValue || '') })),
      subProps: (Array.isArray(p.subProps) ? p.subProps : [])
        .filter((x) => x && x.attributeName)
        .map((x) => ({ name: String(x.attributeName), val: String(x.attributeValue || '') })),
    };
  });

  return {
    level: Number(d.level || (d.role && d.role.level)) || 1,
    cons: chains.filter((c) => c.unlocked).length || Number(d.role && d.role.chainUnlockNum) || 0,
    totalCost: Number(pd.cost) || relics.reduce((sum, r) => sum + (Number(r.cost) || 0), 0),
    panel,
    weapon,
    skills,
    chains,
    relics,
  };
}

module.exports = {
  installCodexIpc,
  humanizeCodexError,
  fromEndfieldCard,
  fromWuwaRoleList,
  fromWuwaRoleDetail,
};
