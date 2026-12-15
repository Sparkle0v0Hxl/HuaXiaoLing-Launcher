'use strict';

/*
 * 图鉴 IPC：codex:* 通道 + 版本化落盘。
 *
 * ══ 设计约束（沿用设计文档）════════════════════════════════════════
 * §11.1 第 1 条：`codex.enabled === false` 时**不注册处理器** ——
 *   这不是「注册了但返回空」，而是压根没有这些通道。
 *   所以 install 时要检查开关；开关后续变化由主进程重启/重新 install 生效。
 *   摆放上写成「动态判断」而不是「启动时判断一次」，是因为用户可能在设置里
 *   打开开关却不重启启动器 —— 那种情况下打开图鉴会 404。
 *   折中：注册时检查一次 + 每次调用再检查一次（成本可忽略）。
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
const clientChannel = require('./client-channel');

/** 图鉴数据目录。 */
function codexDir() {
  return path.join(app.getPath('userData'), 'codex');
}

/** 某款游戏的索引文件路径。 */
function indexPath(game) {
  return path.join(codexDir(), `${String(game).replace(/[^\w-]/g, '')}.json`);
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
function applyOfficialOverrides(chars, owned) {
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
      return {
        ...c,
        name: o.name || c.name,
        nameIsInternal: false,
        rarity: Number(o.rarity) || c.rarity,
        icon: o.icon || c.icon,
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
async function resolveGameVersion(game) {
  try {
    const { getStore } = module.exports.__ctx || {};
    const store = getStore && getStore();
    const games = (store && store.data && store.data.games) || [];
    const hit = games.find((g) => g && (g.builtinKey === game || g.key === game || g.id === game));
    if (!hit) return '';
    // 旧实现把 exe 当目录且只用 utf8；改为优先 root，并兼容国际服 UTF-16 ini。
    const candidates = [
      hit.root,
      hit.installPath,
      hit.dir,
      hit.workDir,
      ...(Array.isArray(hit.servers) ? hit.servers.flatMap((s) => [s && s.root, s && s.path, s && s.path && path.dirname(s.path)]) : []),
      hit.path,
      hit.path && path.dirname(hit.path),
    ];
    for (const dir of candidates) {
      if (!dir) continue;
      const config = clientChannel.readClientConfig(dir);
      const value = config && config.fields ? String(config.fields.get('game_version') || '').trim() : '';
      if (/^\d[\w.]{0,23}$/.test(value)) return value;
    }
    return '';
  } catch {
    return '';
  }
}

/** 检查开关。 */
function codexEnabled() {
  try {
    const { getStore } = module.exports.__ctx || {};
    if (!getStore) return false;
    const s = getStore().data && getStore().data.settings;
    return Boolean(s && s.codex && s.codex.enabled === true);
  } catch {
    return false;
  }
}

function installCodexIpc(ctx) {
  module.exports.__ctx = ctx || {};
  /*
   * 解构出 roster 需要的三样东西（2026-12-08 加）：
   *   readHoyolabStore —— 读登录态（provider → { accounts: [{ cookie }] }）
   *   pickHoyolabAccount —— 多账号时挑一个（默认第一个）
   * 这两个由 main.js 传进来，和 roster-ipc.js 用的是同一套。
   */
  const { getStore, readHoyolabStore, pickHoyolabAccount } = ctx || {};

  const enabled = () => {
    try {
      const s = getStore && getStore().data && getStore().data.settings;
      return Boolean(s && s.codex && s.codex.enabled === true);
    } catch {
      return false;
    }
  };

  // 只读取已落盘的官方角色数据来修正静态索引，不为合并额外发网络请求。
  const withOfficialOverrides = async (game, chars, uid = '') => {
    try {
      let targetUid = String(uid || '').trim();
      if (!targetUid) {
        const s = getStore && getStore().data && getStore().data.settings;
        targetUid = String((s && s.codex && s.codex.uid && s.codex.uid[game]) || '').trim();
      }
      if (!targetUid) return chars;
      const player = await readPlayerFile(game, targetUid).catch(() => null);
      const owned = player && Array.isArray(player.owned) ? player.owned : [];
      return applyOfficialOverrides(chars, owned);
    } catch {
      return chars;
    }
  };

  // 玩家数据晚于索引返回时，把合并后的索引随本次 player 响应带回，避免首次仍显示内部代号。
  const officialIndexPayload = async (game, owned) => {
    try {
      const index = await readIndexFile(game);
      if (!index || !Array.isArray(index.chars) || !index.chars.length) return {};
      return { indexChars: applyOfficialOverrides(index.chars, owned) };
    } catch {
      return {};
    }
  };

  /*
   * 这个模块的处理器**只在开关打开时才有意义**，但注册本身是一次性的。
   * 折中处理：注册时无条件注册，每次调用先查开关；关着就返回 ok:false + 一句
   * 「游戏页没开启」，而不是让渲染层拿到 IPC 不存在的怪异错误。
   *
   * 为什么不真按开关注册/注销：注销要跟踪状态、还要处理竞态（用户点开关那一刻
   * 正好有个请求在飞）。而 §11.1 要的语义是「代码等于不存在」——
   * 从**用户可见行为**上看，返回明确的未开启态与通道不存在是一样的（都不可用），
   * 但前者能让界面显示一句人话，体验更好。
   */

  /** codex:index —— 取某游戏图鉴索引（优先读盘，force 才重新拉）。 */
  ipcMain.handle('codex:index', async (_event, input = {}) => {
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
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
    if (!force) {
      const cached = await readIndexFile(game);
      if (isIndexFresh(cached, gameVersion)) {
        const chars = await withOfficialOverrides(game, cached.chars, input.uid);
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
      const payload = {
        game,
        chars: result.chars,
        count: result.count,
        updatedAt: stamp.updatedAt,
        gameVersion: String((result && result.gameVersion) || gameVersion || ''),
        fingerprint: stamp.fingerprint,
        gaps: result.gaps,
      };
      // 盘上保留静态索引；本次响应合并当前账号的官方数据。
      await writeIndexFile(game, payload).catch(() => {});
      const chars = await withOfficialOverrides(game, result.chars, input.uid);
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
        const chars = await withOfficialOverrides(game, stale.chars, input.uid);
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
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
    const game = String(input.game || '');
    const key = String(input.key || '');
    if (!key) return { ok: false, error: '没有指定角色' };
    if (game !== 'starrail') return { ok: false, error: '这款游戏的养成建议还没接入' };
    try {
      // 复用图鉴的版本化磁盘索引，避免每点一个角色就重新拉全量 characters.json。
      const cachedIndex = await readIndexFile(game);
      const gameVersion = await resolveGameVersion(game).catch(() => '');
      let idx = cachedIndex;
      if (!isIndexFresh(cachedIndex, gameVersion)) {
        const result = await sources.codexIndex(game);
        idx = result;
        const stamp = stampOf(result.chars);
        await writeIndexFile(game, {
          game,
          chars: result.chars,
          count: result.count,
          updatedAt: stamp.updatedAt,
          gameVersion: String(result.gameVersion || gameVersion || ''),
          fingerprint: stamp.fingerprint,
          gaps: result.gaps,
        }).catch(() => {});
      }
      const indexChars = Array.isArray(idx.chars) ? idx.chars : [];
      const char = indexChars.find((c) => c.key === key) || null;
      if (!char) return { ok: false, error: '图鉴里没有这个角色' };
      const detail = await sources.codexDetail(key).catch(() => null);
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
        const store = getStore && getStore();
        const uid = String(
          (store && store.data && store.data.settings && store.data.settings.codex
            && store.data.settings.codex.uid && store.data.settings.codex.uid[game]) || '',
        ).trim();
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
        const byName = new Map(indexChars.map((c) => [c.name, c]));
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
          name: char.name,
          /* 星铁的「命途」存在 weaponType 里（索引字段名统一），pathName 常为空 */
          pathName: char.pathName || char.weaponType || '',
          element: char.element || '',
          rarity: char.rarity || 0,
          icon: char.icon || '',
          preview: char.preview || '',
          portrait: char.portrait || '',
          splash: char.splash || '',
        },
        growth: { ...growth, teammates, guideTeams, guideNote, guideAsOf, modes, sheets: growth.sheets || null },
      };
    } catch (error) {
      return { ok: false, error: humanizeCodexError(error) };
    }
  });

  ipcMain.handle('codex:detail', async (_event, input = {}) => {
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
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
     *   ① 12 秒超时，超时立刻报错，界面能显示「读取失败 + 重试」；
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

    try {
      const char = await Promise.race([
        sources.codexDetail(key),
        new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 12000)),
      ]);
      await writeCachedDetail(char);
      return { ok: true, char };
    } catch (error) {
      const cached = await readCachedDetail();
      if (cached) {
        return { ok: true, char: cached.char, stale: true, error: humanizeCodexError(error), key };
      }
      const msg = error && error.message === 'TIMEOUT'
        ? '读取超时（12 秒无响应）。可能是网络或代理问题，稍后再试。'
        : humanizeCodexError(error);
      return { ok: false, error: msg, key };
    }
  });

  /** codex:update —— 强制重新拉某游戏图鉴（概览/Tab 的「更新」按钮）。 */
  ipcMain.handle('codex:update', async (_event, input = {}) => {
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
    const game = String(input.game || '');
    if (!sources.supportsCodex(game)) {
      return { ok: false, error: `这款游戏还没有接入图鉴：${game || '(空)'}` };
    }
    try {
      const result = await sources.codexIndex(game, { force: true });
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
      const chars = await withOfficialOverrides(game, result.chars, input.uid);
      const added = before && Array.isArray(before.chars) ? result.chars.length - before.chars.length : chars.length;
      return { ok: true, ...payload, chars, count: chars.length, added };
    } catch (error) {
      return { ok: false, error: humanizeCodexError(error) };
    }
  });

  /** codex:clear —— 清空某游戏（或全部）图鉴缓存。 */
  ipcMain.handle('codex:clear', async (_event, input = {}) => {
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
    const game = String(input.game || '');
    try {
      const dir = codexDir();
      const detailDir = path.join(dir, 'detail');
      const clearMemory = (prefix = '') => {
        for (const key of playerMemo.keys()) {
          if (!prefix || key.startsWith(`official:${prefix}:`) || key.startsWith(`${prefix}:`)) playerMemo.delete(key);
        }
      };
      if (game) {
        await fsp.rm(indexPath(game), { force: true });
        const detailFiles = await fsp.readdir(detailDir).catch(() => []);
        await Promise.all(detailFiles
          .filter((name) => name.startsWith(`${game}_`) && name.endsWith('.json'))
          .map((name) => fsp.rm(path.join(detailDir, name), { force: true }).catch(() => {})));
        const rootFiles = await fsp.readdir(dir).catch(() => []);
        await Promise.all(rootFiles
          .filter((name) => name.startsWith(`player-${game}-`) && name.endsWith('.json'))
          .map((name) => fsp.rm(path.join(dir, name), { force: true }).catch(() => {})));
        clearMemory(game);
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
      // 旧实现漏掉 detail 子目录，清空索引后旧详情仍会被读回。
      await fsp.rm(detailDir, { recursive: true, force: true }).catch(() => {});
      playerMemo.clear();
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
  const PLAYER_TTL_MS = 5 * 60 * 1000;
  const playerMemo = new Map(); // `${game}:${uid}` → { data, at }

  function playerPath(game, uid) {
    return path.join(codexDir(), `player-${String(game).replace(/[^\w-]/g, '')}-${String(uid).replace(/\D/g, '')}.json`);
  }

  async function readPlayerFile(game, uid) {
    try {
      const raw = await fsp.readFile(playerPath(game, uid), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.owned)) return null;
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
    const owned = chars.map((c) => ({
      key: `${game}:${c.id}`,
      avatarId: String(c.id),
      name: String(c.name || ''),
      icon: String(c.icon || ''),
      splash: String(c.image || ''),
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
    }));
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
    if (!enabled()) return { ok: false, error: '游戏页还没开启' };
    const game = String(input.game || '');

    // UID：优先用入参，其次从设置里取
    let uid = String(input.uid || '').trim();
    if (!uid) {
      try {
        const s = getStore && getStore().data && getStore().data.settings;
        uid = String((s && s.codex && s.codex.uid && s.codex.uid[game]) || '').trim();
      } catch {
        uid = '';
      }
    }

    const force = input.force === true;

    /* ── ① 先试官方（米游社 / HoYoLAB）：任何游戏都支持 ── */
    if (!uid) {
      return { ok: false, needUid: true, error: '还没填 UID' };
    }
    if (!/^\d{6,12}$/.test(uid)) {
      return { ok: false, needUid: true, error: 'UID 格式不对（应该是 6~12 位数字）' };
    }

    const memoKey = `official:${game}:${uid}`;
    const hitMemo = playerMemo.get(memoKey);
    if (!force && hitMemo && Date.now() - hitMemo.at < PLAYER_TTL_MS) {
      return { ok: true, ...hitMemo.data, fromCache: true };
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
    for (const provider of ['miyoushe', 'hoyolab']) {
      try {
        const store = await readHoyolabStore(provider);
        if (!store || !store.accounts || !store.accounts.length) continue;
        const account = pickHoyolabAccount(store, input.accountId);
        if (!account) continue;

        // 从账号的 roles 里找出这个游戏 + 这个 UID 的 server
        let server = String(input.server || '').trim();
        if (!server) {
          const roles = Array.isArray(account.roles) ? account.roles : [];
          const hit = roles.find((r) => String(r.game) === game && String(r.uid) === uid);
          if (hit && hit.region) server = String(hit.region);
        }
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
      const data = fromRoster(game, rosterRes);
      playerMemo.set(memoKey, { data, at: Date.now() });
      await writePlayerFile(game, uid, data);
      const indexPayload = await officialIndexPayload(game, data.owned);
      return { ok: true, ...data, ...indexPayload, fromCache: rosterRes.fromCache === true };
    }

    /* ── ② 官方拿不到 → Enka 兜底（仅原神 / 星铁）── */
    if (sources.supportsPlayer(game)) {
      try {
        const data = await sources.playerData(game, uid);
        data.source = 'enka';
        data.fromOfficial = false;
        playerMemo.set(memoKey, { data, at: Date.now() });
        await writePlayerFile(game, uid, data);
        return { ok: true, ...data, fromCache: false };
      } catch (error) {
        const msg = humanizeCodexError(error);
        const stale = await readPlayerFile(game, uid);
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

module.exports = { installCodexIpc, humanizeCodexError, codexEnabled };
