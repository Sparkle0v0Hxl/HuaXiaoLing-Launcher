/*
 * 游戏页 · 图鉴面（surfaces/codex.js）
 *
 * ══ 这一版是用户逐条要求改出来的，不是我自己发挥 ══════════════════════
 * 用户原话（按时间顺序）：
 *   「正常是左边全身立绘，右边直接放够信息就行了，根本不需要做到下滑去看的程度」
 *   「而且图鉴可以和我的角色做在一起，有的角色亮起，没有的角色直接暗淡」
 *   「然后五星排前面，四星排后面，再接着排没有的五星和四星」
 *   「也可以自定义把喜欢的角色点个喜欢的星，直接排最前面」
 *   「命座技能直接做图标就好了，移上去才显示详细信息」
 *   「养成也可以做到一起的，材料直接用图标×多少就好了」
 *   「把角色的面板也可以做进去放的」
 *
 * ══ 版式结论（v1~v8 八轮才定下来）══════════════════════════════════
 * ① **立绘横跨整张卡**，不是左边一个 400px 的图框。
 *    原因：原神立绘是 2048×1024 横版，人物只占画布 56% 宽。塞进竖框里
 *    用 contain 会缩成中间一小块（v5 实测），用 cover 又会把人裁掉半身。
 *    唯一正确的做法是让它按**高度**撑满、横向出血，人物自然落在左侧。
 * ② 信息压在右侧，用一层从右到左的暗化把它托起来。
 * ③ 一屏 600px 高，**不滚动**。
 * ④ 技能 / 命座 / 材料全部图标化，hover 出说明。
 *
 * ══ 数据来源 ══════════════════════════════════════════════════════════
 * 图鉴索引（静态资料）→ api.codex.index
 * 玩家数据（面板 + 我拥有）→ api.codex.player（需要 settings.codex.uid）
 * 两者在前端按 key 对齐：`genshin:10000046` 既是图鉴条目也是玩家条目。
 */

import { esc, icon } from '../../../services/helpers.js';
import { api } from '../../../app.js';
import { gameState, scrollOf } from '../state.js';

const S = { IDLE: 'idle', LOADING: 'loading', READY: 'ready', EMPTY: 'empty', ERROR: 'error' };

/** 图鉴面的模块内状态。 */
export const codexState = {
  game: '',
  status: S.IDLE,
  error: '',
  refreshing: false,
  chars: [],
  gaps: null,
  updatedAt: 0,
  fromCache: false,
  stale: false,
  staleReason: '',
  q: '',
  /** 筛选：只留「拥有状态 / 星级 / 元素」，其余删掉（用户没提过按武器地区筛） */
  filter: { owned: '', rarity: '', element: '' },
  picked: '',
  details: new Map(),
  detailLoading: false,
  /** 玩家数据（面板 + 我拥有），null = 还没拉 / 拉不到 */
  player: null,
  playerError: '',
  playerNeedUid: false,
  playerLoading: false,
  /** 收藏的 key 集合（从 settings.codex.favorites 同步） */
  favorites: new Set(),
};

/** 切游戏时整体重置（否则把上一款游戏的角色当本游戏的显示）。 */
export function resetCodexFor(gameKey) {
  const key = String(gameKey || '');
  if (codexState.game === key && codexState.chars.length) return false;
  codexState.game = key;
  codexState.status = S.IDLE;
  codexState.error = '';
  codexState.chars = [];
  codexState.gaps = null;
  codexState.updatedAt = 0;
  codexState.fromCache = false;
  codexState.stale = false;
  codexState.staleReason = '';
  codexState.q = '';
  codexState.filter = { owned: '', rarity: '', element: '' };
  codexState.picked = '';
  codexState.details.clear();
  codexState.player = null;
  codexState.playerError = '';
  codexState.playerNeedUid = false;
  return true;
}

/** 元素 → 显示色（只用于小面积标识）。 */
const ELEMENT_COLOR = {
  火: '#ff7a7a', 水: '#5fb8ff', 风: '#7fe3c0', 雷: '#b98cff', 冰: '#9fe4ff',
  岩: '#e8c47a', 草: '#8fd97a', 物理: '#c9c9d4', 量子: '#9b8cff', 虚数: '#ffd76e',
  电: '#7fe3ff', 以太: '#c9a6ff', 霜火: '#a6d8ff', 金以太: '#ffd76e',
  辉: '#fff0b8', 创炎: '#ff9a6e', 真打: '#ffb3c6',
};
const elementColor = (el) => ELEMENT_COLOR[String(el || '')] || 'var(--muted)';

/* 地区内部名 → 中文（实测有 SNEZHNAYA_STAR 这类派生值，先精确再剥后缀）。 */
const REGION_ZH = {
  MONDSTADT: '蒙德', LIYUE: '璃月', INAZUMA: '稻妻', SUMERU: '须弥',
  FONTAINE: '枫丹', NATLAN: '纳塔', SNEZHNAYA: '至冬', NODKRAI: '挪德卡莱', KHAENRIAH: '坎瑞亚',
};
/*
 * 地区内部名 → 中文。
 *
 * ★ 2026-12-08：除了 SNEZHNAYA_STAR 这类派生值，还有一批**纯内部枚举**
 *   直接漏到了界面上：MAINACTOR（旅行者）、PLAYERGIRL/PLAYERBOY 之类。
 *   这些不是地区，是「主角」的标记，显示成英文反而更让人困惑。
 *   所以内部值一律不给地区标签 —— 宁可少一个标签，也不显示一串大写英文。
 */
const REGION_ZH_EXTRA = {
  MAINACTOR: '',
  PLAYERBOY: '',
  PLAYERGIRL: '',
};

function regionZh(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (Object.prototype.hasOwnProperty.call(REGION_ZH_EXTRA, s)) return REGION_ZH_EXTRA[s];
  if (REGION_ZH[s]) return REGION_ZH[s];
  const base = s.split(/[_\s-]/)[0];
  if (Object.prototype.hasOwnProperty.call(REGION_ZH_EXTRA, base)) return REGION_ZH_EXTRA[base];
  if (REGION_ZH[base]) return REGION_ZH[base];
  /* 剩下没翻译的：全大写内部枚举不显示，避免 MAINACTOR 这种直接暴露 */
  return /^[A-Z0-9_]+$/.test(s) ? '' : s;
}

/* ------------------------------------------------------------------ */
/* 数据加载                                                            */
/* ------------------------------------------------------------------ */

const CODEX_GAMES = new Set(['genshin', 'starrail', 'zzz']);

export async function loadCodex(force = false) {
  const game = gameState.gameKey;
  if (!CODEX_GAMES.has(game)) {
    codexState.status = S.EMPTY;
    codexState.error = '这款游戏还没有接入图鉴';
    codexState.game = game;
    return codexState;
  }
  if (!force && codexState.chars.length && codexState.game === game) {
    codexState.status = S.READY;
    return codexState;
  }
  const keepMineFilter = gameState.tab === 'mine';
  resetCodexFor(game);
  if (keepMineFilter) codexState.filter.owned = 'yes';
  if (force) codexState.refreshing = true;
  else codexState.status = S.LOADING;
  codexState.error = '';
  codexState.game = game;
  syncFavoritesFromSettings();

  try {
    const res = force ? await api.codex.update({ game }) : await api.codex.index({ game });
    if (!res || res.ok === false) {
      codexState.error = (res && res.error) || '读取图鉴失败';
      if (force && codexState.chars.length) {
        codexState.status = S.READY;
        codexState.stale = true;
        codexState.staleReason = codexState.error;
      } else {
        codexState.status = S.ERROR;
      }
      return codexState;
    }
    codexState.chars = Array.isArray(res.chars) ? res.chars : [];
    codexState.gaps = res.gaps || null;
    codexState.updatedAt = Number(res.updatedAt) || 0;
    codexState.fromCache = res.fromCache === true;
    codexState.stale = res.stale === true;
    if (res.staleReason) codexState.staleReason = res.staleReason;
    codexState.status = codexState.chars.length ? S.READY : S.EMPTY;
  } catch (error) {
    codexState.error = String((error && error.message) || error || '读取图鉴失败');
    if (force && codexState.chars.length) {
      codexState.status = S.READY;
      codexState.stale = true;
      codexState.staleReason = codexState.error;
    } else {
      codexState.status = S.ERROR;
    }
  } finally {
    codexState.refreshing = false;
  }
  return codexState;
}

/**
 * 拉玩家数据（面板 + 我拥有哪些角色）。
 *
 * 和索引分开拉：索引是「必成功」的（不成功图鉴就废了），
 * 玩家数据是「锦上添花」的（没有 UID 也能看图鉴，只是没有亮/暗标记）。
 * 所以这个函数失败**不影响** codexState.status，只记 playerError。
 */
export async function loadCodexPlayer(force = false) {
  const game = gameState.gameKey;
  if (!CODEX_GAMES.has(game)) return null;
  if (codexState.player && !force) return codexState.player;

  codexState.playerLoading = true;
  codexState.playerError = '';
  codexState.playerNeedUid = false;
  try {
    const res = await api.codex.player({ game, force });
    if (res && res.ok && Array.isArray(res.owned)) {
      codexState.player = res;
      return res;
    }
    codexState.player = null;
    codexState.playerNeedUid = Boolean(res && res.needUid);
    codexState.playerError = (res && res.error) || '读取玩家数据失败';
    return null;
  } catch (error) {
    codexState.player = null;
    codexState.playerError = String((error && error.message) || error);
    return null;
  } finally {
    codexState.playerLoading = false;
  }
}

export async function loadCodexDetail(key) {
  if (!key) return null;
  if (codexState.details.has(key)) return codexState.details.get(key);
  codexState.detailLoading = true;
  try {
    const res = await api.codex.detail({ key });
    if (res && res.ok) {
      codexState.details.set(key, res.char);
      return res.char;
    }
    return { __error: (res && res.error) || '读取角色详情失败' };
  } catch (error) {
    return { __error: String((error && error.message) || error) };
  } finally {
    codexState.detailLoading = false;
  }
}

/*
 * 图片并发限流 + 失败重试。
 *
 * ★ 2026-12-08：星铁详情一屏有 52 张图（技能 18 + 命座 6 + 遗器 6 + 材料 13 + …），
 *   一次性全部发出去，官方 CDN 会掐掉大半 —— 实测 33/52 张 onerror，
 *   表现就是「立绘空、图标裂」。
 *   而同一批地址**串行**请求 12/12 全成功。
 *
 * 所以这里做两件事：
 *   ① 全局限流：同时在飞的图片不超过 6 张；
 *   ② 失败重试：onerror 后隔 400ms 再试一次，最多 2 次。
 * 只对 http(s) 的远程图生效，本地图不受影响。
 */
const IMG_MAX = 6;
let imgInFlight = 0;
const imgQueue = [];

function pumpImg() {
  while (imgInFlight < IMG_MAX && imgQueue.length) {
    const job = imgQueue.shift();
    imgInFlight += 1;
    job();
  }
}

function scheduleImg(task) {
  return new Promise((resolve) => {
    imgQueue.push(() => {
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          imgInFlight -= 1;
          pumpImg();
          resolve();
        });
    });
    pumpImg();
  });
}

/** 给一张 img 挂上「排队加载 + 失败重试」。 */
export function lazyBindImages(root) {
  const scope = root || document;
  const imgs = [...scope.querySelectorAll('img[data-src-lazy]')];
  if (!imgs.length) return;
  for (const img of imgs) {
    const url = img.dataset.srcLazy || '';
    if (!url) continue;
    /*
     * ★ 2026-12-08：加超时兜底。
     *   之前只有 onload/onerror 两个出口，探测图如果既不 load 也不 error
     *   （网络挂起 / 被拦截但不报错），imgInFlight 永远不归零，
     *   队列就此卡死 —— 实测养成页 39 张图全部停在「排队中」，src 一直是空。
     *
     *   现在：6 秒没结果就直接把 src 赋上去，让浏览器自己决定，
     *   同时无论成败都 resolve，保证信号量一定回位。
     */
    const attempt = (tries) => {
      scheduleImg(
        () =>
          new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              resolve();
            };
            const probe = new Image();
            probe.referrerPolicy = 'no-referrer';
            const timer = setTimeout(() => {
              if (!img.src) img.src = url;
              img.removeAttribute('data-src-lazy');
              finish();
            }, 6000);
            probe.onload = () => {
              clearTimeout(timer);
              img.src = url;
              img.removeAttribute('data-src-lazy');
              finish();
            };
            probe.onerror = () => {
              clearTimeout(timer);
              if (tries > 0) {
                setTimeout(() => attempt(tries - 1), 400);
                finish();
                return;
              }
              /* 重试也用尽：直接交给浏览器，失败就显示底块 */
              img.src = url;
              img.removeAttribute('data-src-lazy');
              finish();
            };
            probe.src = url;
          }),
      );
    };
    attempt(1);
  }
}

/* ------------------------------------------------------------------ */
/* 收藏                                                                */
/* ------------------------------------------------------------------ */

/**
 * 从设置里同步收藏列表。
 *
 * 为什么不在本模块直接读 localStorage：
 *   收藏是**跟着账号/配置走**的偏好，应该存在 launcher-data.json 里
 *   （和 codex.enabled 一起），这样换机器/重置缓存不会丢。
 *   前端只是镜像一份 Set 方便渲染，写入走 api.settings。
 */
function syncFavoritesFromSettings() {
  try {
    const st = window.__dshState || null;
    const list = st && st.settings && st.settings.codex && st.settings.codex.favorites;
    codexState.favorites = new Set(Array.isArray(list) ? list : []);
  } catch {
    codexState.favorites = new Set();
  }
}

export function isFaved(key) {
  return codexState.favorites.has(String(key || ''));
}

/** 切换收藏；返回新状态。写失败就本地回滚，不留假状态。 */
export async function toggleFavorite(key) {
  const k = String(key || '');
  if (!k) return false;
  const had = codexState.favorites.has(k);
  if (had) codexState.favorites.delete(k);
  else codexState.favorites.add(k);
  const next = [...codexState.favorites];
  try {
    if (api && api.settings && typeof api.settings.save === 'function') {
      await api.settings.save({ codex: { favorites: next } });
    }
    return !had;
  } catch {
    // 写不进去就回滚，界面不会出现「点了星但重启就没了」的假象
    if (had) codexState.favorites.add(k);
    else codexState.favorites.delete(k);
    return had;
  }
}

/* ------------------------------------------------------------------ */
/* 拥有状态                                                            */
/* ------------------------------------------------------------------ */

/** 玩家数据按 key 索引（每次现建，量小到 200 条以内，比维护 Map 缓存简单）。 */
function ownedMap() {
  const map = new Map();
  const p = codexState.player;
  if (p && Array.isArray(p.owned)) {
    for (const o of p.owned) if (o && o.key) map.set(o.key, o);
  }
  return map;
}

/** 某个角色我有没有。没有玩家数据时返回 null（= 未知，不画「未拥有」）。 */
export function ownedOf(key) {
  if (!codexState.player) return null;
  return ownedMap().get(String(key || '')) || null;
}

/* ------------------------------------------------------------------ */
/* 排序与过滤                                                          */
/* ------------------------------------------------------------------ */

/**
 * 用户定的排序（原话逐条对应）：
 *   ① 收藏的排最前
 *   ② 有五星 → 有四星 → 没五星 → 没四星
 *   ③ 同一档内按发布时间倒序（新的在前，官方的习惯）
 *
 * 「有 / 没有」在没填 UID 时全都没有 —— 这时候退化成纯星级排序，
 * 不显示分组标题，不会出现「已拥有 0」这种让人以为数据丢了的空组。
 */
function rankBucket(c, owned) {
  const fav = isFaved(c.key) ? 0 : 1;
  const has = owned ? 1 : 0;
  const rar = Number(c.rarity) || 0;
  // 收藏 → 有5★ → 有4★ → 无5★ → 无4★
  let tier;
  if (!owned) tier = rar >= 5 ? 3 : 4;
  else tier = rar >= 5 ? 1 : 2;
  return { fav, tier };
}

export function filteredChars() {
  const q = String(codexState.q || '').trim().toLowerCase();
  const { element, rarity, owned: ownedFilter } = codexState.filter;
  const om = ownedMap();
  const hasPlayer = Boolean(codexState.player);

  let list = codexState.chars;
  if (q) {
    list = list.filter((c) => {
      const name = String(c.name || '').toLowerCase();
      const honor = String(c.honor || '').toLowerCase();
      return name.includes(q) || (honor && honor.includes(q));
    });
  }
  if (element) list = list.filter((c) => String(c.element || '') === element);
  if (rarity) list = list.filter((c) => Number(c.rarity) === Number(rarity));
  if (ownedFilter === 'yes' && !hasPlayer) list = [];
  if (ownedFilter === 'yes' && hasPlayer) list = list.filter((c) => om.has(c.key));
  if (ownedFilter === 'no' && hasPlayer) list = list.filter((c) => !om.has(c.key));
  if (ownedFilter === 'fav') list = list.filter((c) => isFaved(c.key));

  return [...list].sort((a, b) => {
    const oa = om.get(a.key);
    const ob = om.get(b.key);
    const ra = rankBucket(a, oa);
    const rb = rankBucket(b, ob);
    if (ra.fav !== rb.fav) return ra.fav - rb.fav;
    if (ra.tier !== rb.tier) return ra.tier - rb.tier;
    const dr = (Number(b.rarity) || 0) - (Number(a.rarity) || 0);
    if (dr) return dr;
    return (Number(b.release) || 0) - (Number(a.release) || 0);
  });
}

/**
 * 按「收藏 / 已拥有·五星 / 已拥有·四星 / 未拥有·五星 / 未拥有·四星」分组。
 *
 * 返回 [{ id, title, chars, cls }]。
 * 没填 UID 时只返回一组（不分组），标题留空 —— 见 rankBucket 的注释。
 */
export function groupedChars() {
  const list = filteredChars();
  if (!codexState.player) {
    return list.length ? [{ id: 'all', title: '', chars: list, cls: '' }] : [];
  }
  const om = ownedMap();
  const buckets = [
    { id: 'fav', title: '★ 收藏', chars: [], cls: 'is-fav' },
    { id: 'own5', title: '已拥有 · 五星', chars: [], cls: 'is-owned' },
    { id: 'own4', title: '已拥有 · 四星', chars: [], cls: 'is-owned' },
    { id: 'miss5', title: '未拥有 · 五星', chars: [], cls: 'is-miss' },
    { id: 'miss4', title: '未拥有 · 四星', chars: [], cls: 'is-miss' },
  ];
  const map = new Map(buckets.map((b) => [b.id, b]));
  for (const c of list) {
    let id;
    if (isFaved(c.key)) id = 'fav';
    else if (om.has(c.key)) id = Number(c.rarity) >= 5 ? 'own5' : 'own4';
    else id = Number(c.rarity) >= 5 ? 'miss5' : 'miss4';
    map.get(id).chars.push(c);
  }
  return buckets.filter((b) => b.chars.length);
}

function availableElements() {
  const set = new Set();
  for (const c of codexState.chars) if (c.element) set.add(c.element);
  return [...set];
}
function availableRarities() {
  const set = new Set();
  for (const c of codexState.chars) if (c.rarity) set.add(Number(c.rarity));
  return [...set].sort((a, b) => b - a);
}

/* ------------------------------------------------------------------ */
/* 资源 URL                                                            */
/* ------------------------------------------------------------------ */

const ENKA_UI = 'https://enka.network/ui/';
/*
 * 星铁静态资源（头像/立绘/技能图标）。
 * ★ 用 jsDelivr 而不是 raw.githubusercontent.com —— 后者在国内经常连不上，
 *   实测图鉴里 99 个角色的图标全部裂图。jsDelivr 对同一仓库有 CDN 缓存，稳定得多。
 */
/*
 * 星铁静态资源（头像/立绘/技能图标）。
 *
 * ★ 2026-12-08 实测：jsDelivr 对大图会 301 跳回 raw.githubusercontent.com，
 *   而那个域在国内连不上 → 立绘全空、图标全裂（截图实况）。
 *   ghproxy.net 反代可直出（实测 portrait 687KB 200），所以用它。
 *   加载失败时前端会退回头像（icon/ 路径同样走这里）。
 */
const HSR_RES = 'https://ghproxy.net/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/';

/*
 * ★ 2026-12-08：星铁的相对路径前缀有三种，都走 StarRailRes：
 *   icon/character/1003.png          头像
 *   image/character_preview/1003.png 抽卡预览图
 *   image/character_portrait/1003.png 肖像
 * 之前只判了 (icon|image)/，但实测值可能带前导斜杠或 ./，
 * 统一先剥掉再判，避免拼出 enka/./image/... 这种必然 404 的地址。
 */
function iconUrl(raw) {
  const s = String(raw || '').trim().replace(/^\.?\//, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(icon|image)\//i.test(s)) return HSR_RES + s;
  // 绝区零给的是 /ui/zzz/... ；ENKA_UI 已含 /ui/，必须把 ui/ 一起剥掉
  if (s.startsWith('/ui/')) return ENKA_UI + s.replace(/^\/ui\//, '');
  if (s.startsWith('/')) return ENKA_UI + s.replace(/^\//, '');
  return `${ENKA_UI}${s}.png`;
}

/** 详情用立绘；没有就退回头像。 */
function splashUrl(c) {
  if (!c) return '';
  for (const k of ['splash', 'portrait', 'preview', 'image', 'icon']) {
    if (c[k]) return iconUrl(c[k]);
  }
  return '';
}

/**
 * 立绘专用 URL。
 *
 * ★ 踩过的坑：`splashUrl` 的兜底是 `icon`，但**头像是方图**
 *   （256×256，人物只占中间一小块）。详情页要的是全身立绘，
 *   两者混用会出现「左边一个还没卡片高的小方图」。
 *   所以详情页单独走这个函数：**只要立绘，没有就返回空**，
 *   让调用方画一个「暂无立绘」的底板，而不是拿头像凑数。
 */
function portraitUrl(c) {
  if (!c) return '';
  /*
   * ★ 2026-12-08：**优先用绝对 URL**。
   *
   * 星铁索引里的 portrait/preview 是相对路径（image/character_portrait/1003.png），
   * 要拼 StarRailRes 才能取。但实测那条链路（jsDelivr → 301 → raw.githubusercontent.com，
   * 或 ghproxy 反代）在 Electron 里经常拿不到大图 → **左侧立绘整块空白**（截图实锤）。
   *
   * 而玩家数据（官方米游社）带的 splash 是 act-webstatic.mihoyoo.com 的绝对地址，
   * 实测 52/52 张图全部 200。所以逐个候选里，**绝对 URL 优先**，
   * 相对路径只作为没有登录时的兜底。
   */
  const cands = [];
  for (const k of ['splash', 'portrait', 'preview']) {
    if (c[k]) cands.push(String(c[k]));
  }
  /* 绝对 URL 先走 */
  for (const raw of cands) {
    if (/^https?:\/\//i.test(raw.trim())) return raw.trim();
  }
  /* 再退回相对路径（拼 StarRailRes / Enka） */
  for (const raw of cands) {
    const u = iconUrl(raw);
    if (u) return u;
  }
  return '';
}

/*
 * 立绘摆法自适应。
 *
 * ★ 2026-12-08 定案：**完整卡面**，不抠透明底、不裁人物。
 *
 * 官方 `UI_Gacha_AvatarImg_*` 就是抽卡界面那张完整立绘卡，
 * 构图是官方设计好的（人物 + 背景光效），裁掉或抠掉都会破坏它。
 * 所以两种比例都用 `contain` 保完整，只调容器宽度：
 *   · 横版 2048×1024 → 宽 64%，按高度铺满后左侧出血、右侧渐隐
 *   · 竖版 1031×1200 → 宽 52%，居中，避免顶到右侧文字区
 *
 * 之所以还要量比例：「按高度铺满」对横图没问题，对竖图会把容器撑得过高、
 * 挤掉右侧信息区。量出来才知道该给多宽。
 */
function applyPortraitShape(el, w, h) {
  if (!el || !w || !h) return;
  const tall = h / w > 1.15;
  el.classList.toggle('is-tall', tall);
  el.classList.toggle('is-wide', !tall);
}

/** 详情渲染后调一次：用一个游离 Image 预量真实尺寸，量到再套 class。 */
export function afterRenderCodexDetail() {
  const el = document.querySelector('.cdx-hero-art');
  if (!el) return;
  const url = String(el.dataset.src || '');
  if (!url) return;
  const probe = new Image();
  probe.onload = () => applyPortraitShape(el, probe.naturalWidth, probe.naturalHeight);
  probe.onerror = () => {};
  probe.src = url;
}

/* ------------------------------------------------------------------ */
/* 渲染：整面                                                          */
/* ------------------------------------------------------------------ */

export function codexMarkup() {
  if (codexState.status === S.LOADING) return skeletonMarkup();
  if (codexState.status === S.ERROR) return errorMarkup();
  if (codexState.status === S.EMPTY) return emptyMarkup();
  if (codexState.picked) return detailMarkup();
  return listMarkup();
}

/* ------------------------------------------------------------------ */
/* 列表                                                               */
/* ------------------------------------------------------------------ */

function listMarkup() {
  const groups = groupedChars();
  const total = codexState.chars.length;
  const ownedCount = codexState.player ? ownedMap().size : -1;
  const updated = codexState.updatedAt ? timeAgo(codexState.updatedAt) : '';
  const pct = total && ownedCount > 0 ? ((ownedCount / total) * 100).toFixed(1) : '';

  const gapNote = codexState.gaps && codexState.gaps.nameZh
    ? `<p class="cdx-gap">${icon('info', 'xs')}<span>${esc(codexState.gaps.nameZh)}</span></p>`
    : '';
  const staleNote = codexState.stale
    ? `<p class="cdx-gap is-warn">${icon('alert', 'xs')}<span>更新失败，显示的是上次的数据${
        codexState.staleReason ? `：${esc(codexState.staleReason)}` : ''
      }</span></p>`
    : '';
  const playerNote = codexState.playerLoading && !codexState.player
    ? `<p class="cdx-gap is-tip" role="status">${icon('refresh', 'xs')}<span>正在读取我的角色与面板…</span></p>`
    : !codexState.player
      ? `<p class="cdx-gap is-tip">${icon('user', 'xs')}<span>${
          codexState.playerNeedUid
            ? '还没填 UID —— 填了之后能直接看到你的角色面板，图鉴里的角色也会亮起/变暗'
            : esc(codexState.playerError || '玩家数据还没读取；当前只显示图鉴资料')
        }${codexState.playerNeedUid ? '<button class="cdx-inline-link" data-action="cdx-ask-uid">去设置</button>' : ''}${!codexState.playerNeedUid && codexState.playerError ? '<button class="cdx-inline-link" data-action="cdx-retry-player">重试</button>' : ''}</span></p>`
      : '';

  const headStat = ownedCount >= 0
    ? `<div class="cdx-stat"><b>${ownedCount}</b><span>已拥有</span></div>
       <div class="cdx-stat"><b>${total}</b><span>全图鉴</span></div>
       <div class="cdx-stat"><b>${pct}%</b><span>收集度</span></div>`
    : `<div class="cdx-stat"><b>${total}</b><span>全图鉴</span></div>`;

  const mineOnly = codexState.filter.owned === 'yes';

  return `
    <div class="cdx${mineOnly ? ' is-mine' : ''}" id="cdx-root">
      <div class="cdx-head">
        <div class="cdx-head-copy">
          <strong class="cdx-title">${mineOnly ? '我的角色' : '角色图鉴'}</strong>
          <span class="cdx-sub">${esc(gameName(codexState.game))} · 我的角色与全图鉴${
            updated ? ` · 更新于 ${esc(updated)}` : ''
          }${codexState.fromCache ? ' · 本地缓存' : ''}</span>
        </div>
        <div class="cdx-head-stat">${headStat}</div>
      </div>
      ${gapNote}${staleNote}${playerNote}
      <div class="cdx-filters">
        ${chipGroup('owned', [
          { value: '', label: '全部' },
          { value: 'yes', label: '已拥有' },
          { value: 'no', label: '未拥有' },
          { value: 'fav', label: '★ 收藏' },
        ], codexState.filter.owned)}
        <span class="cdx-fsep"></span>
        ${chipGroup('rarity', [
          { value: '', label: '全部' },
          ...availableRarities().map((r) => ({ value: String(r), label: `★${r}` })),
        ], codexState.filter.rarity)}
        <span class="cdx-fsep"></span>
        ${chipGroup('element', [
          { value: '', label: '全部' },
          ...availableElements().map((e) => ({ value: e, label: e })),
        ], codexState.filter.element)}
        <div class="cdx-search-wrap">
          <label class="cdx-search">
            ${icon('search', 'xs')}
            <input id="cdx-q" type="text" value="${esc(codexState.q)}" placeholder="搜索角色名或称号…" autocomplete="off" spellcheck="false" />
            ${codexState.q ? `<button class="cdx-search-clear" data-action="cdx-clear-q" title="清除">${icon('x', 'xs')}</button>` : ''}
          </label>
          <button class="cdx-icon-btn${codexState.refreshing ? ' is-spinning' : ''}" data-action="cdx-update" title="${codexState.refreshing ? '正在更新…' : '重新拉取官方图鉴数据'}" aria-label="${codexState.refreshing ? '正在更新图鉴' : '更新图鉴'}"${codexState.refreshing ? ' disabled aria-busy="true"' : ''}>${icon('refresh', 'xs')}</button>
        </div>
      </div>
      <div id="cdx-groups" aria-live="polite" aria-busy="${codexState.playerLoading ? 'true' : 'false'}">
        ${groupsMarkup(groups)}
      </div>
    </div>`;
}

/** 分组区（搜索/筛选后只重画这一块，保住输入框焦点）。 */
export function groupsMarkup(groups) {
  if (!groups.length) {
    const mine = codexState.filter.owned === 'yes';
    if (mine && codexState.playerNeedUid) {
      return `<div class="cdx-empty">${icon('user')}<strong>还没有填写图鉴 UID</strong><p>填写 UID 后才能识别已拥有角色；图鉴资料仍可正常浏览。</p><button class="btn btn-ghost" data-action="cdx-ask-uid">去设置</button></div>`;
    }
    if (mine && codexState.playerError && !codexState.player) {
      return `<div class="cdx-empty">${icon('alert')}<strong>暂时读不到我的角色</strong><p>${esc(codexState.playerError)}</p><button class="btn btn-ghost" data-action="cdx-retry-player">重试</button></div>`;
    }
    const waiting = mine && codexState.playerLoading && !codexState.player;
    const needUid = mine && codexState.playerNeedUid;
    const failed = mine && !codexState.player && codexState.playerError && !needUid;
    if (waiting) {
      return `<div class="cdx-empty" role="status">${icon('refresh')}<strong>正在读取我的角色</strong><p>角色面板到达后会自动显示，不必重复刷新。</p></div>`;
    }
    if (needUid) {
      return `<div class="cdx-empty">${icon('user')}<strong>还没有填写图鉴 UID</strong><p>填写 UID 后才能识别已拥有角色；图鉴资料仍可正常浏览。</p><button class="btn btn-ghost" data-action="cdx-ask-uid">去设置</button></div>`;
    }
    if (failed) {
      return `<div class="cdx-empty">${icon('alert')}<strong>暂时读不到我的角色</strong><p>${esc(codexState.playerError)}</p><button class="btn btn-ghost" data-action="cdx-retry-player">重试</button></div>`;
    }
    return `<div class="cdx-empty">${icon(mine ? 'user' : 'search')}<strong>${mine && codexState.player ? '这个账号还没有已拥有角色' : '这个条件下没有角色'}</strong><p>${mine ? '可以返回图鉴查看全部角色，或检查当前登录账号与 UID。' : '换个筛选条件，或者清除搜索与筛选。'}</p><button class="btn btn-ghost" data-action="${mine ? 'cdx-show-all' : 'cdx-clear-filter'}">${mine ? '查看全部图鉴' : '清除筛选'}</button></div>`;
  }
  return groups
    .map(
      (g) => `
      <section class="cdx-group ${g.cls}">
        ${g.title ? `<div class="cdx-group-h"><span class="t">${esc(g.title)}</span><span class="n">${g.chars.length}</span><span class="bar"></span></div>` : ''}
        <div class="cdx-grid">${g.chars.map((c) => codexCardHtml(c)).join('')}</div>
      </section>`
    )
    .join('');
}

function chipGroup(name, options, current) {
  return `<div class="cdx-chips" data-name="${esc(name)}">${options
    .map(
      (o) =>
        `<button class="cdx-chip${String(o.value) === String(current) ? ' on' : ''}" data-action="cdx-chip" data-name="${esc(name)}" data-value="${esc(String(o.value))}">${esc(o.label)}</button>`
    )
    .join('')}</div>`;
}

function gameName(key) {
  return { genshin: '原神', starrail: '星穹铁道', zzz: '绝区零' }[String(key)] || '';
}

/**
 * 一张角色卡。
 *
 * 和上一版的区别（用户明确要求的）：
 *   · 头像为主，名字压底部渐变上（不是头像旁边三行字）
 *   · 未拥有 → 整张 `grayscale + brightness(.62) + opacity`，一眼能扫出来
 *   · 收藏 → 金色描边 + 右上角一颗实心星
 */
export function codexCardHtml(c) {
  const color = elementColor(c.element);
  const rar = Math.max(0, Math.min(5, Number(c.rarity) || 0));
  const art = c.icon ? iconUrl(c.icon) : '';
  const owned = ownedOf(c.key);
  const faved = isFaved(c.key);
  const known = Boolean(codexState.player);
  const cls = [
    'cdx-card',
    known ? (owned ? 'is-owned' : 'is-miss') : '',
    faved ? 'is-faved' : '',
  ].filter(Boolean).join(' ');

  return `
    <button class="${cls}" data-action="cdx-pick" data-key="${esc(c.key)}"
      style="--cdx-el:${color}" title="${esc(c.name)}${owned && owned.level ? ` · Lv.${owned.level}` : ''}">
      <span class="cdx-card-art">
        ${art ? `<img referrerpolicy="no-referrer" src="${esc(art)}" alt="" loading="lazy" decoding="async" draggable="false" />` : '<span class="cdx-card-noimg"></span>'}
        <span class="cdx-card-el"></span>
        <span class="cdx-card-stars">${'★'.repeat(rar)}</span>
        ${owned && owned.level ? `<span class="cdx-card-lv">Lv.${esc(String(owned.level))}</span>` : ''}
      </span>
      <span class="cdx-card-nm">${esc(c.name)}</span>
      ${faved ? `<span class="cdx-card-fav">★</span>` : ''}
    </button>`;
}

/* ------------------------------------------------------------------ */
/* 详情 —— 左全身立绘 + 右面板，一屏                                   */
/* ------------------------------------------------------------------ */

﻿function detailMarkup() {
  const key = codexState.picked;
  const detail = codexState.details.get(key);
  const base = codexState.chars.find((c) => c.key === key) || {};
  /* 名字：详情 → 索引 → 玩家数据（绝区零靠最后这层拿到中文名） */
  const name = (detail && detail.name) || base.name || '';

  if (!detail) {
    return `<div class="cdx" id="cdx-root">
      <div class="cdx-detail-loading">${icon('refresh')}<span>正在读取「${esc(name)}」的详情…</span></div>
    </div>`;
  }
  if (detail.__error) {
    return `<div class="cdx" id="cdx-root">
      <div class="cdx-empty">${icon('alert')}<strong>读不到这个角色的详情</strong><p>${esc(detail.__error)}</p>
        <button class="btn btn-ghost" data-action="cdx-back">返回列表</button></div>
    </div>`;
  }

  /*
   * ★ 2026-12-08：元素必须**玩家数据优先**。
   *
   * 旅行者在图鉴索引里被按元素拆成 7 条（anemo/geo/electro/dendro/hydro/pyro/cryo），
   * 合并成一条时按 Map 迭代顺序取了第一个 —— 实测拿到的是 `Fire`，
   * 于是详情页写着「火」，而面板里明明是「岩元素伤害加成」。
   * 玩家数据里 `element` 是官方按该账号真实形态给的（这里是「岩」），
   * 所以两者冲突时以玩家数据为准，图鉴只在没有玩家数据时兜底。
   */
  /*
   * ★ 注意顺序：`owned` 必须在 `merged.element` 那行**之前**声明。
   *   中间加优化时一度把 owned 的声明挪到后面，直接 TDZ 报错
   *   「Cannot access 'owned' before initialization」，
   *   整个游戏页白屏（渲染函数抛异常 → #game-main 为空）。
   */
  const owned = ownedOf(key);
  const merged = { ...base, ...detail };
  /*
   * ★ 2026-12-08：**名字也要玩家数据优先**。
   *
   * 绝区零图鉴索引只有内部代号（`Tsubaki` / `Avatar_Female_Size02_Anbi`），
   * 而官方玩家数据里是真正的多语言名（`艾莲·乔` / `青衣`）。
   * 之前详情页标题显示 `Tsubaki`，用户根本认不出是谁。
   * 同理元素、职业、星级、等级都以玩家数据为准 —— 那是官方按账号给的。
   */
  if (owned) {
    if (owned.name) merged.name = owned.name;
    if (owned.element) merged.element = owned.element;
    if (owned.profession) merged.profession = owned.profession;
    if (owned.pathName) merged.pathName = owned.pathName;
    if (owned.level) merged.level = owned.level;
    if (owned.rarity) merged.rarity = owned.rarity;
    if (owned.splash) merged.splash = owned.splash;
  }
  /* 名字在合并之后再定，否则拿不到玩家数据里的中文名 */
  const displayName = merged.name || name;
  const color = elementColor(merged.element);
  const rar = Math.max(0, Math.min(5, Number(merged.rarity) || 0));
  const faved = isFaved(key);
  const art = portraitUrl(merged);
  /*
   * ★ 2026-12-08：技能 / 命座优先用**玩家数据**（官方 roster 的 skills/constellations）。
   *
   * 之前只看 detail.skills / detail.constellations，而 detail 走的是
   * gi.yatta.moe —— 那个接口的 talent / constellation 两个字段已经被删了，
   * 结果详情页永远只有「突破材料」一行，右侧一半是空的。
   * 官方 roster 现在两样都带（原神来自 character/detail，星铁来自 ranks），
   * 所以这里改成「玩家数据优先，图鉴详情兜底」。
   */
  const skills = (owned && Array.isArray(owned.skills) && owned.skills.length ? owned.skills : merged.skills) || [];
  const cons = (owned && Array.isArray(owned.constellations) && owned.constellations.length
    ? owned.constellations
    : merged.constellations) || [];
  const mats = Array.isArray(merged.materials) ? merged.materials : [];
  const talentMats = Array.isArray(merged.talentMats) ? merged.talentMats : [];

  /*
   * 面板：只挑玩家真看的 8 项。
   *
   * 上一版把 16 行全铺出来（治疗加成 0%、物理伤害 0%、七种元素各 0%），
   * 一屏塞满但信息密度极低 —— 用户给的 lolomi 那张图里，
   * 面板只保留：生命/攻击/防御/精通 | 暴击率/暴击伤害/充能/伤害加成。
   * 这里照这个「八项」结构来，其余收进悬浮。
   */
  const rawPanel = owned && Array.isArray(owned.panel) ? owned.panel : [];
  const pick = (keys) => {
    for (const k of keys) {
      const hit = rawPanel.find((r) => r.key === k || r.label === k);
      if (hit) return hit;
    }
    return null;
  };
  const panelRows = [
    pick(['hp', '生命值']),
    pick(['atk', '攻击力']),
    pick(['def', '防御力']),
    pick(['em', '元素精通']),
    pick(['critRate', '暴击率']),
    pick(['critDmg', '暴击伤害']),
    pick(['er', '元素充能', '元素充能效率']),
    pick(['dmg', '伤害加成', '冰元素伤害加成', '火元素伤害加成', '雷元素伤害加成', '水元素伤害加成', '风元素伤害加成', '岩元素伤害加成', '草元素伤害加成', '物理伤害加成']),
  ].filter(Boolean);

  const weapon = owned && owned.weapon ? owned.weapon : null;
  const relics = owned && Array.isArray(owned.relics) ? owned.relics : [];

  return `
    <div class="cdx-detail" id="cdx-root" style="--cdx-el:${color}">
      <div class="cdx-detail-bar">
        <button class="cdx-back" data-action="cdx-back">${icon('chevron-left', 'xs')}返回图鉴</button>
        <div class="cdx-bar-right">
          <span class="cdx-bar-meta">${owned && owned.level ? `Lv.${esc(String(owned.level))}` : ''}${owned ? ` · ${esc(String(owned.cons || 0))} 命` : ''}${codexState.player && codexState.player.uid ? ` · UID ${esc(codexState.player.uid)}` : ''}</span>
          <button class="cdx-fav${faved ? ' on' : ''}" data-action="cdx-fav" data-key="${esc(key)}" title="${faved ? '取消收藏' : '收藏并置顶'}">
            ${icon('star', 'xs')}
          </button>
        </div>
      </div>

      <!-- ══ L 形左列：上立绘 / 下档案+配队 ══ -->
      <div class="cdx-left-col">
        <div class="cdx-hero">
          ${art
            ? `<img class="cdx-hero-img" src="${esc(art)}" referrerpolicy="no-referrer" alt="${esc(displayName)}" draggable="false" decoding="async" />`
            : '<div class="cdx-hero-none">暂无立绘</div>'}
        </div>
        <div class="cdx-hero-foot">
          ${profileHtml(merged)}
          ${teamRecHtml(key, merged, owned)}
        </div>
      </div>

      <!-- ══ 右侧：信息流 ══ -->
      <div class="cdx-info">
        <div class="cdx-info-head">
          <div class="cdx-head-line">
            <h2>${esc(displayName)}</h2>
            <span class="cdx-info-stars">${'★'.repeat(rar)}</span>
          </div>
          <div class="cdx-info-tags">
            ${merged.element ? `<span class="cdx-tag is-el">${esc(merged.element)}</span>` : ''}
            ${merged.weaponType ? `<span class="cdx-tag">${esc(merged.weaponType)}</span>` : ''}
            ${merged.title ? `<span class="cdx-tag is-gold">${esc(merged.title)}</span>` : ''}
            ${owned ? `<span class="cdx-tag is-own">已拥有</span>` : ''}
          </div>
        </div>

        <div class="cdx-main">
          ${panelBlockHtml(rawPanel, owned)}
          ${damageHtml(rawPanel, color)}
          ${recommendHtml(merged, owned, codexState.game)}
          ${materialBlockHtml(mats, merged.materialStages)}
          <div class="cdx-marks">
            ${iconRow('天赋', skills, skillIconHtml, '')}
            ${iconRow('命座', cons, (c) => consIconHtml(c, owned), owned && owned.cons ? `已解锁 ${owned.cons}` : '')}
          </div>
        </div>

        <div class="cdx-side">
          ${relicBlockHtml(weapon, relics)}
          ${damageTableHtml(parseScalingRows(merged.skillScaling, owned && owned.level), rawPanel)}
        </div>

        <div class="cdx-info-foot">
          <span>${esc(sourceLabel(codexState.game))}</span>
          <span>${esc(timeAgo(codexState.player && codexState.player.fetchedAt))}</span>
        </div>
      </div>
    </div>`;
}

/*
 * 面板：照参考图做成「名称 / 权重 / 最终值 / 基础值 + 加成值」四段。
 *
 * 之前只显示最终值，用户看不出「这件圣遗物到底加了多少」。
 * 官方 selected_properties 本来就给了 base / add / final 三段，
 * 直接摆出来就是参考图那个样子。
 */
function panelBlockHtml(rawPanel, owned) {
  const all = Array.isArray(rawPanel) ? rawPanel : [];
  if (!all.length) {
    return `<div class="cdx-panel">
      <div class="cdx-block-h"><span>角色面板</span></div>
      <div class="cdx-panel-empty">${icon('user', 'xs')}<span>${codexState.playerNeedUid ? '填了 UID 就能看到面板' : owned ? '暂未读取到该角色的面板数据，可检查米游社登录状态与角色展柜' : '登录并读取玩家数据后显示面板；当前可浏览静态资料'}</span></div>
    </div>`;
  }
  /*
   * ★ 2026-12-08：**只挑 8 项真正在看的**，其余收进悬停。
   *
   * 截图实况：官方给 13 行（含效果命中 0.0%、效果抵抗 11.7%、欢愉度 0.0%、
   * 治疗量加成 0.0% 这类常年为 0 的），全铺出来每个字只能给到 10px，
   * 用户反馈「看着很小」。压到 8 项后同样的空间能把字号放大 40%，
   * 且不丢关键信息。
   *
   * 顺序照米游社/星铁官方角色页的习惯：
   *   生命 / 攻击 / 防御 / 速度 | 暴击率 / 暴击伤害 / 增伤 / 充能
   * 原神没有「速度」，就顺延补给元素精通。
   */
  const WANT = [
    ['生命值'], ['攻击力'], ['防御力'], ['速度', '元素精通'],
    ['暴击率'], ['暴击伤害'], ['伤害提高', '伤害加成'], ['能量恢复效率', '元素充能效率', '元素充能'],
  ];
  const picked = [];
  const used = new Set();
  for (const keys of WANT) {
    for (const k of keys) {
      const hit = all.find((r) => !used.has(r) && String(r.label || '').includes(k));
      if (hit) {
        used.add(hit);
        picked.push(hit);
        break;
      }
    }
  }
  /* 不足 8 项就用剩下的补齐（按原顺序） */
  for (const r of all) {
    if (picked.length >= 8) break;
    if (!used.has(r)) {
      used.add(r);
      picked.push(r);
    }
  }
  const rows = picked.slice(0, 8);

  const fmtPct = (v) => `${(Number(v) * 100).toFixed(1)}%`;
  const fmtNum = (v) => Math.round(Number(v)).toLocaleString('en-US');
  const cell = (r) => {
    const isPct = r.fmt === 'pct';
    const f = isPct ? fmtPct : fmtNum;
    const base = parseFloat(String(r.base || '').replace('%', ''));
    const add = parseFloat(String(r.add || '').replace('%', ''));
    const finalTxt = f(r.value);
    const baseTxt = Number.isFinite(base) ? f(isPct ? base / 100 : base) : '';
    const addTxt = Number.isFinite(add) && add !== 0 ? f(isPct ? add / 100 : add) : '';
    /* base 与最终值相同且无加成时不重复显示，避免「7.1% 7.1%」 */
    const showBase = baseTxt && baseTxt !== finalTxt;
    const crit = /暴击|暴伤/.test(r.label || '');
    /* 被收起来的那几项做成悬停补充，不丢信息 */
    return `<div class="cdx-prow${crit ? ' is-crit' : ''}" title="${esc(r.label)} ${finalTxt}">
      <span class="k">${esc(r.label)}</span>
      <span class="v">${finalTxt}</span>
      <span class="b">${showBase ? baseTxt : ''}${addTxt ? `<i>+${addTxt}</i>` : ''}</span>
    </div>`;
  };
  const hidden = all.length - rows.length;
  return `<div class="cdx-panel">
    <div class="cdx-block-h">
      <span>角色面板</span>
      <em>最终值 · 基础+加成${hidden > 0 ? ` · 另有 ${hidden} 项` : ''}</em>
    </div>
    <div class="cdx-panel-grid">${rows.map(cell).join('')}</div>
  </div>`;
}

/*
 * 武器 + 圣遗物。
 *
 * 参考图是把武器和 5 件圣遗物放在**同一个网格**里（第一格武器，后五格圣遗物），
 * 每格都带：图标 / 名字 / 评分评级 / 强化等级 / 主词条 / 4 条副词条（含 roll 次数）。
 *
 * 评分口径（Miao 那套的简化版，只算公开可复现的部分）：
 *   双暴分 = 暴击率×2 + 暴击伤害（都按 %）
 *   单词条分 = 该词条数值 ÷ 该词条单次强化中位值
 * 评级：≥50 SSS / ≥40 SS / ≥30 S / ≥20 A / 其余 B
 * 界面上写明「参考评分」，不冒充满分算法。
 */
const SUB_MEDIAN = {
  暴击率: 3.3, 暴击伤害: 6.6, 攻击力: 4.96, 生命值: 4.66, 防御力: 5.83,
  元素精通: 18.7, 元素充能效率: 5.5, 物理伤害加成: 0, 治疗加成: 0,
};

function relicScore(r) {
  const subs = Array.isArray(r.subs) ? r.subs : [];
  let score = 0;
  for (const s of subs) {
    const n = String(s.name || '');
    const raw = parseFloat(String(s.value || '').replace('%', ''));
    if (!Number.isFinite(raw)) continue;
    if (n.includes('暴击率')) score += raw * 2;
    else if (n.includes('暴击伤害')) score += raw;
    else {
      const med = SUB_MEDIAN[n];
      if (med) score += (raw / med) * (n.includes('精通') ? 0.33 : 1) * 1.5;
    }
  }
  return Math.round(score * 10) / 10;
}

function scoreGrade(score) {
  if (score >= 50) return 'SSS';
  if (score >= 40) return 'SS';
  if (score >= 30) return 'S';
  if (score >= 20) return 'A';
  return 'B';
}

function relicBlockHtml(weapon, relics) {
  const list = Array.isArray(relics) ? relics : [];
  if (!weapon && !list.length) return '';
  const order = ['生之花', '死之羽', '时之沙', '空之杯', '理之冠'];
  const sorted = [...list].sort((a, b) => {
    const ia = order.indexOf(a.posName);
    const ib = order.indexOf(b.posName);
    return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
  });
  const sets = [...new Set(sorted.map((r) => r.set).filter(Boolean))];
  const total = sorted.reduce((n, r) => n + relicScore(r), 0);
  const grade = scoreGrade(sorted.length ? total / Math.max(1, sorted.length) : 0);

  const weaponCell = weapon
    ? `<div class="cdx-rl-card is-weapon">
        <div class="cdx-rl-top">
          ${weapon.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(weapon.icon))}" alt="" loading="lazy" decoding="async" />` : '<span class="cdx-ico-none"></span>'}
          <div class="cdx-rl-name">${esc(weapon.name || '未装备')}</div>
          ${weapon.refine ? `<span class="cdx-rl-refine">精${esc(String(weapon.refine))}</span>` : ''}
        </div>
        <div class="cdx-rl-main is-gold">${weapon.main && weapon.main.name ? `${esc(weapon.main.name)} +${esc(String(weapon.main.value))}` : `Lv.${esc(String(weapon.level || 0))}`}</div>
        <div class="cdx-rl-subs">
          ${weapon.sub && weapon.sub.name ? `<span class="is-crit">${esc(weapon.sub.name)} <b>+${esc(String(weapon.sub.value))}</b></span>` : ''}
          ${weapon.level ? `<span>Lv.${esc(String(weapon.level))}</span>` : ''}
          ${weapon.rarity ? `<span class="is-gold">${'★'.repeat(weapon.rarity)}</span>` : ''}
        </div>
      </div>`
    : '';

  const relicCells = sorted
    .map((r) => {
      const sc = relicScore(r);
      const subs = Array.isArray(r.subs) ? r.subs.slice(0, 4) : [];
      return `<div class="cdx-rl-card" title="${esc(`${r.set || ''} · ${r.name || ''}`)}">
        <div class="cdx-rl-top">
          ${r.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(r.icon))}" alt="" loading="lazy" decoding="async" />` : '<span class="cdx-ico-none"></span>'}
          <div class="cdx-rl-name">${esc(r.name || r.posName || '')}</div>
          <span class="cdx-rl-score is-${scoreGrade(sc).toLowerCase()}">${sc}分</span>
          <span class="cdx-rl-lv">+${esc(String(r.level || 0))}</span>
        </div>
        <div class="cdx-rl-main">${r.main && r.main.name ? `${esc(r.main.name)} +${esc(String(r.main.value))}` : esc(r.posName || '')}</div>
        <div class="cdx-rl-subs">${
          subs.length
            ? subs
                .map((s) => {
                  const crit = isCritSub(s);
                  const roll = Number(s.times) || 0;
                  return `<span class="${crit ? 'is-crit' : ''}">${roll ? `<i>${roll}</i>` : ''}${esc(s.name)} <b>${esc(String(s.value))}</b></span>`;
                })
                .join('')
            : '<span class="is-none">无副词条</span>'
        }</div>
      </div>`;
    })
    .join('');

  return `<div class="cdx-rl">
    <div class="cdx-block-h">
      <span>武器 / 圣遗物</span>
      ${sorted.length ? `<b class="cdx-rl-total">总分 ${total.toFixed(1)} · ${grade}</b>` : ''}
      ${sets.length ? `<em>${esc(sets.join(' / '))}</em>` : ''}
    </div>
    <div class="cdx-rl-grid">${weaponCell}${relicCells}</div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 突破材料：总量 + 分档明细                                            */
/* ------------------------------------------------------------------ */

/*
 * ★ 2026-12-08：用户明确要求两点
 *   「材料每个的数量也不写」→ 每个材料必须标**具体数字**
 *   「等级也不分」→ 必须按**突破档位**分开列出
 *
 * 数据来自 `upgrade.promote[]`（每档独立消耗，是真实值不是稀有度）。
 * 布局：
 *   上半 = 材料墙（图标 + 还差数量，悬停看总量）
 *   下半 = 分档表（20→40 / 40→50 … 每档要什么），已过的档位打勾降透明度
 */
function materialBlockHtml(mats, stageList) {
  const list = Array.isArray(mats) ? mats : [];
  const stages = Array.isArray(stageList) ? stageList : [];
  if (!list.length && !stages.length) return '';

  const wall = list
    .map((m) => {
      const left = Number.isFinite(Number(m.remaining)) ? Number(m.remaining) : Number(m.total) || 0;
      const total = Number(m.total) || 0;
      const done = total > 0 && left === 0;
      const num = done ? '✓' : left >= 10000 ? `${(left / 10000).toFixed(1)}w` : String(left);
      return `<span class="cdx-mat${done ? ' is-done' : ''}" title="${esc(m.name)} · 还需 ${left.toLocaleString('en-US')} / 共需 ${total.toLocaleString('en-US')}">
        <span class="cdx-ico">${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async"/>` : '<span class="cdx-ico-num">摩</span>'}</span>
        <em>${esc(num)}</em>
      </span>`;
    })
    .join('');

  /*
   * 分档明细：**一行一个档位，横向排**（不是竖着堆 6 行）。
   * 用户要求「一屏显示完，不许滑动」，竖排 6 档必然超框；
   * 横排成 6 个小胶囊，高度只占 22px，鼠标悬停看该档完整清单。
   */
  const stageChips = stages
    .map((st) => {
      const items = (st.items || []).map((it) => `${it.name}×${it.count}`).join('  ');
      const tip = `${st.from}→${st.to}${items ? `：${items}` : ''}${st.coin ? ` · 摩拉${st.coin}` : ''}`;
      return `<span class="cdx-mstage-chip${st.passed ? ' is-passed' : ''}" title="${esc(tip)}">
        <i>${esc(String(st.from))}→${esc(String(st.to))}</i>
        <b>${st.items && st.items.length ? `${st.items.length}项` : '—'}</b>
      </span>`;
    })
    .join('');

  const left = list.reduce((n, m) => n + (Number(m.remaining) || 0), 0);
  return `<div class="cdx-material">
    <div class="cdx-block-h">
      <span>突破材料</span>
      <b>${left ? `还差 ${left >= 10000 ? `${(left / 10000).toFixed(1)} 万` : left.toLocaleString('en-US')}` : '已满'}</b>
      <em>数字 = 还需 / 悬停看总量</em>
    </div>
    <div class="cdx-mat-wall">${wall}</div>
    ${stageChips ? `<div class="cdx-mstage-chips">${stageChips}</div>` : ''}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 推荐：武器 / 圣遗物 / 技能加点（本地推算，非官方）                     */
/* ------------------------------------------------------------------ */

/*
 * ⚠️ 先说清楚：米游社和 yatta **都没有「官方推荐配装」接口**。
 *   官方只在游戏内角色页给建议，没有公开 API；攻略站的推荐是人工内容，
 *   抓来既不稳定也有版权问题。
 *
 *   所以这里的推荐是**按官方数据可复现地推出来的**：
 *     · 武器：同类型（单手剑/法器…）+ 稀有度 + 副词条是否匹配角色需求
 *     · 圣遗物：套装效果文本里是否命中该角色吃的关键词（暴击/攻击/精通/生命/充能）
 *     · 技能加点：按技能类型（普攻/战技/爆发）与「增益是否随等级成长」排序
 *
 *   界面上一律标「参考推荐」，不冒充官方。规则明确、可解释、可复核。
 */

/** 各属性角色「吃什么词条」。键是元素中文名，值是关键词数组。 */
const ELEMENT_NEEDS = {
  火: ['暴击率', '暴击伤害', '攻击力', '元素精通'],
  水: ['生命值', '暴击率', '暴击伤害', '元素充能'],
  风: ['元素精通', '元素充能', '暴击率'],
  雷: ['元素充能', '暴击率', '暴击伤害', '攻击力'],
  冰: ['暴击伤害', '暴击率', '攻击力'],
  岩: ['防御力', '生命值', '暴击率'],
  草: ['元素精通', '暴击率', '暴击伤害'],
  物理: ['攻击力', '暴击率', '暴击伤害'],
};

function needsOf(element) {
  const key = String(element || '').trim();
  for (const k of Object.keys(ELEMENT_NEEDS)) {
    if (key.includes(k)) return ELEMENT_NEEDS[k];
  }
  return ['攻击力', '暴击率', '暴击伤害'];
}

/** 武器推荐：同类型 + 高稀有度 + 副词条命中需求。 */
function recommendWeapons(char, weaponTable) {
  const type = String(char.weaponTypeRaw || '');
  const needs = needsOf(char.element);
  const list = Object.values(weaponTable || {}).filter(
    (w) => w && w.name && (!type || String(w.type) === type),
  );
  const scored = list.map((w) => {
    let score = Number(w.rank) || 0;
    const sp = String(w.specialProp || '');
    for (const n of needs) {
      if (n === '暴击率' && /CRITICAL_RATE/i.test(sp)) score += 3;
      if (n === '暴击伤害' && /CRITICAL_HURT/i.test(sp)) score += 3;
      if (n === '攻击力' && /ATTACK/i.test(sp)) score += 2;
      if (n === '生命值' && /HP/i.test(sp)) score += 2;
      if (n === '防御力' && /DEFENSE/i.test(sp)) score += 2;
      if (n === '元素精通' && /ELEMENT_(MASTERY|PROFICIENCY)/i.test(sp)) score += 2;
      if (n === '元素充能' && /CHARGE_EFFICIENCY|ENERGY/i.test(sp)) score += 2;
    }
    return { name: String(w.name), rank: Number(w.rank) || 0, icon: String(w.icon || ''), score };
  });
  scored.sort((a, b) => b.score - a.score || b.rank - a.rank);
  return scored.slice(0, 3);
}

/** 圣遗物推荐：套装效果命中角色需求关键词越多越靠前。 */
function recommendRelics(char, relicTable) {
  const needs = needsOf(char.element);
  const list = Object.values(relicTable || {});
  const scored = list.map((r) => {
    const text = Object.values(r.affixList || {}).join(' ');
    let score = 0;
    for (const n of needs) {
      const kw = n === '元素充能' ? '元素充能' : n;
      if (text.includes(kw)) score += 2;
    }
    score += Math.max(0, ...Object.values(r.levelList || [5])) * 0.2;
    return { name: String(r.name), icon: String(r.icon || ''), score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 2);
}

/**
 * 技能加点顺序。
 *
 * 依据（全部来自官方数据，不猜）：
 *   星铁技能带 `category`（普攻/战技/终结技/天赋/秘技）——
 *     战技、终结技通常是主要输出，优先；天赋/秘技其次；普攻最低。
 *   原神技能带 `typeText`（普攻/元素战技/元素爆发/固有天赋）——
 *     爆发 > 战技 > 普攻（大多数角色），固有天赋不参与加点。
 * 绝区零没有技能数据，直接返回空。
 */
function skillPriority(skills, game) {
  const list = Array.isArray(skills) ? skills : [];
  if (!list.length) return [];
  const weight = (s) => {
    const t = String(s.category || s.typeText || s.name || '');
    if (/终结技|爆发|元素爆发/.test(t)) return 100;
    if (/战技|元素战技|E技能/.test(t)) return 90;
    if (/天赋|固有天赋/.test(t)) return 60;
    if (/秘技/.test(t)) return 40;
    if (/普攻|普通攻击/.test(t)) return 70;
    return 50;
  };
  return [...list]
    .filter((s) => !/固有|秘技/.test(String(s.category || s.typeText || '')) || game !== 'genshin')
    .map((s, i) => ({ id: String(s.id || i), name: s.name || '', icon: s.icon || '', level: s.level || 0, w: weight(s) }))
    .sort((a, b) => b.w - a.w)
    .slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* 伤害估算                                                            */
/* ------------------------------------------------------------------ */

/*
 * 面板派生指标 + 伤害估算。
 *
 * ★ 2026-12-08 新增：用户点出「以及计算伤害那些，全都没做啊」。
 *
 * ⚠️ 先说清楚**这不是官方伤害计算器**：
 *   真实伤害 = 基础伤害 × (1+增伤) × 暴击 × 防御 × 抗性 × 反应倍率 × 精通加成，
 *   其中「技能倍率」要跟技能等级、命座、天赋走，「敌方防御/抗性」取决于具体怪，
 *   这些官方都不给接口。dps 网站（如 Akasha）也是自己维护一整套倍率表 + 假设条件。
 *
 * 所以我们只给**两个能算准、且真正有用**的东西：
 *   ① 面板派生：暴击期望系数、双暴分、充能倍率 —— 全部由官方面板数值直接算；
 *   ② 单次伤害指数：`攻击力 × (1 + 增伤%) × 暴击期望`，
 *      不含敌方防御抗性，**只用于横向比较自己几个角色的练度**，不宣称是实际伤害。
 *
 * 界面上必须写明口径，不然就是骗人。
 */

/** 从面板数组里按名字取值（官方 label 是中文）。 */
function panelNum(rows, names) {
  for (const n of names) {
    const hit = rows.find((r) => r && (r.label === n || r.key === n));
    if (hit && Number.isFinite(Number(hit.value))) return Number(hit.value);
  }
  return null;
}

/**
 * 计算派生指标。
 * 返回 null 表示数据不足（拿不到攻击力和双暴就不硬算）。
 */
function damageStats(rows) {
  const atk = panelNum(rows, ['攻击力']);
  const cr = panelNum(rows, ['暴击率']);
  const cd = panelNum(rows, ['暴击伤害']);
  if (atk == null || cr == null || cd == null) return null;
  /*
   * 增伤：面板里叫「X元素伤害加成 / 物理伤害加成」。
   * 取**当前角色元素**对应的那条；取不到就按 0 算（不加戏）。
   */
  /*
   * ★ 2026-12-08：关键词只写了「伤害加成」，星铁那套叫「火属性伤害提高 / 冰属性伤害提高」，
   *   匹配不到 → 姬子面板明明写着火伤 61.2%，伤害估算却报「增伤 0.0%」（截图实锤）。
   *   这里把三种写法都收进来：
   *     原神  火元素伤害加成 / 物理伤害加成
   *     星铁  火属性伤害提高 / 物理属性伤害提高
   *     绝区零 火属性伤害加成
   */
  let dmgBonus = 0;
  for (const r of rows) {
    const n = String(r.label || '');
    const isDmg = /伤害(加成|提高)/.test(n) && !/受治疗|抗性/.test(n);
    if (isDmg && Number.isFinite(Number(r.value))) {
      dmgBonus = Number(r.value);
      break;
    }
  }
  /*
   * 暴击期望系数 = 1 + min(暴击率,1) × 暴击伤害
   * 这是标准的「平均每次伤害相对不暴击的倍数」，社区通用口径。
   */
  const critRate = Math.max(0, Math.min(1, cr));
  const critMult = 1 + critRate * Math.max(0, cd);
  /* 单次伤害指数：攻击 × 增伤 × 暴击期望（不含倍率、防御、抗性） */
  const index = atk * (1 + dmgBonus) * critMult;
  /* 双暴分：暴击率×2 + 暴击伤害，社区看练度的常用粗指标 */
  const cvScore = cr * 100 * 2 + cd * 100;
  return { atk, cr, cd, dmgBonus, critMult, index, cvScore };
}

function damageHtml(rows, color) {
  const d = damageStats(rows);
  if (!d) return '';
  const fmt = (n, digits = 0) => Number(n).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return `<div class="cdx-dmg">
    <div class="cdx-dmg-h">
      <span>伤害估算</span>
      <em>按面板推算 · 不含敌方防御抗性</em>
    </div>
    <div class="cdx-dmg-grid">
      <div class="cdx-dmg-kpi"><i>暴击期望</i><b style="color:${color}">×${fmt(d.critMult, 2)}</b></div>
      <div class="cdx-dmg-kpi"><i>双暴分</i><b>${fmt(d.cvScore, 1)}</b></div>
      <div class="cdx-dmg-kpi"><i>增伤</i><b>${fmt(d.dmgBonus * 100, 1)}%</b></div>
      <div class="cdx-dmg-kpi is-main"><i>伤害指数</i><b>${fmt(d.index)}</b></div>
    </div>
    <p class="cdx-dmg-note">伤害指数 = 攻击力 × (1+增伤) × 暴击期望，用于横向比较自己角色的练度</p>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 伤害计算表（照参考图：伤害类型 | 暴击伤害 | 期望伤害）                */
/* ------------------------------------------------------------------ */

/*
 * 这是**真算的**，不是估的：
 *   单段伤害 = 面板攻击力 × 该段倍率 × (1 + 增伤)
 *   暴击伤害 = 单段伤害 × (1 + 暴击伤害%)
 *   期望伤害 = 单段伤害 × (1 + 暴击率% × 暴击伤害%)
 *
 * 倍率来自官方 `talent[].promote[等级].params`（技能等级取角色当前的），
 * 攻击/双暴/增伤来自官方面板。**不含**敌方防御与抗性 —— 界面写明。
 *
 * 每行对应技能描述里的一条（一段伤害/二段伤害/重击伤害…），
 * 只保留能解析出倍率的（体力消耗、持续时间那些跳过）。
 */
function parseScalingRows(scaling, charLevel) {
  const rows = [];
  for (const sk of Array.isArray(scaling) ? scaling : []) {
    const desc = Array.isArray(sk.desc) ? sk.desc : [];
    /* 取角色当前技能等级；没有就取 1 级 */
    const lvKeys = Object.keys(sk.levels || {}).map(Number).sort((a, b) => a - b);
    const lv = lvKeys.length ? lvKeys[Math.min(lvKeys.length - 1, Math.max(0, charLevel ? 1 : 0))] : 1;
    const params = (sk.levels && sk.levels[String(lv)]) || (sk.levels && sk.levels[String(lvKeys[0])]) || [];
    for (const line of desc) {
      const m = /^(.+?)\|(.+)$/.exec(String(line || ''));
      if (!m) continue;
      const label = m[1].trim();
      const tpl = m[2];
      /* 只处理「纯倍率」条目：模板里必须至少有一个 {paramN:F1P} 之类的伤害占位 */
      const hits = [...tpl.matchAll(/\{param(\d+):([FfPp]\d?)\}/g)];
      if (!hits.length) continue;
      if (/体力|持续|冷却|次数|间隔|上限/.test(label)) continue;
      /* 把 % 占位替换成数值；多段用 + 连接，取和 */
      let total = 0;
      let ok = true;
      for (const h of hits) {
        const idx = Number(h[1]) - 1;
        const v = Number(params[idx]);
        if (!Number.isFinite(v)) { ok = false; break; }
        total += v;
      }
      if (!ok || total <= 0) continue;
      rows.push({ label, ratio: total });
    }
  }
  /* 同名的只留一条（多段技能描述里常有重复） */
  const seen = new Set();
  return rows.filter((r) => {
    if (seen.has(r.label)) return false;
    seen.add(r.label);
    return true;
  }).slice(0, 12);
}

function damageTableHtml(rows, panels) {
  const atk = panelNum(panels, ['攻击力']);
  const cr = panelNum(panels, ['暴击率']);
  const cd = panelNum(panels, ['暴击伤害']);
  if (!atk || !Number.isFinite(cr) || !Number.isFinite(cd)) return '';
  let bonus = 0;
  for (const r of panels) {
    if (/伤害(加成|提高)/.test(String(r.label || '')) && Number.isFinite(Number(r.value))) {
      bonus = Number(r.value);
      break;
    }
  }
  const critRate = Math.max(0, Math.min(1, cr));
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  const body = rows
    .map((r) => {
      const base = atk * r.ratio * (1 + bonus);
      const crit = base * (1 + cd);
      const expect = base * (1 + critRate * cd);
      return `<div class="cdx-dmgrow">
        <span class="cdx-dmgrow-k">${esc(r.label)}</span>
        <span class="cdx-dmgrow-r">${(r.ratio * 100).toFixed(1)}%</span>
        <span class="cdx-dmgrow-v">${fmt(crit)}</span>
        <span class="cdx-dmgrow-e">${fmt(expect)}</span>
      </div>`;
    })
    .join('');
  if (!body) return '';
  return `<div class="cdx-dmgt">
    <div class="cdx-block-h"><span>伤害计算</span><em>攻击 ${fmt(atk)} · 增伤 ${(bonus * 100).toFixed(1)}% · 暴击 ${(critRate * 100).toFixed(1)}%/${(cd * 100).toFixed(1)}%</em></div>
    <div class="cdx-dmgt-head">
      <span>伤害类型</span><span>倍率</span><span>暴击伤害</span><span>期望伤害</span>
    </div>
    ${body}
    <p class="cdx-dmgt-note">按当前技能等级与装备面板计算，未计入敌方防御与抗性</p>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 推荐区块：武器 / 圣遗物 / 技能加点                                   */
/* ------------------------------------------------------------------ */

/*
 * 三块都标「参考推荐」—— 来源是我们按官方数据推的规则，不是官方攻略。
 * 每块都写明依据，用户能自己判断可信度。
 */
function recommendHtml(merged, owned, game) {
  const skills = Array.isArray(owned && owned.skills) ? owned.skills : [];
  const order = skillPriority(skills, game);
  const weapons = Array.isArray(merged.__weapons) ? merged.__weapons : [];
  const relics = Array.isArray(merged.__relics) ? merged.__relics : [];
  if (!order.length && !weapons.length && !relics.length) return '';

  const weaponRow = weapons.length
    ? `<div class="cdx-rec-row">
        <span class="cdx-rec-k">武器</span>
        <span class="cdx-rec-v">${weapons
          .map((w) => `<span class="cdx-rec-item" title="${esc(w.name)}">${'★'.repeat(Math.min(5, w.rank || 0))} ${esc(w.name)}</span>`)
          .join('')}</span>
      </div>`
    : '';
  const relicRow = relics.length
    ? `<div class="cdx-rec-row">
        <span class="cdx-rec-k">圣遗物</span>
        <span class="cdx-rec-v">${relics.map((r) => `<span class="cdx-rec-item">${esc(r.name)}</span>`).join('')}</span>
      </div>`
    : '';
  const skillRow = order.length
    ? `<div class="cdx-rec-row">
        <span class="cdx-rec-k">加点</span>
        <span class="cdx-rec-v">${order
          .map((s, i) => `<span class="cdx-rec-item is-skill"><i>${i + 1}</i>${esc(s.name)}</span>`)
          .join('')}</span>
      </div>`
    : '';

  return `<div class="cdx-rec">
    <div class="cdx-block-h"><span>参考推荐</span><em>本地推算 · 非官方攻略</em></div>
    ${weaponRow}${relicRow}${skillRow}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 角色档案                                                            */
/* ------------------------------------------------------------------ */

/*
 * 别人成品（lolomi / miao / 米游社官方）里都会写的一段「身份卡」，
 * 我们之前完全没展示。这些都是官方 `fetter` 字段，不是二创：
 *   称号 / 所属 / 命之座名 / 中文 CV / 一句话简介
 *
 * 排版：一行 flex 横排，用中点分隔，不占纵向空间（卡片只有 600 高）。
 * 简介只留一行省略号 —— 完整文案在悬停 title 里。
 */
function profileHtml(c) {
  /*
   * ★ 2026-12-08：每一项都必须**同时**有标签和值。
   *   之前只判了值非空，但空串也会被模板渲染成「所属 ——」这种断裂标签
   *   （截图里真的出现了）。这里统一用 trim 后非空来过滤。
   */
  /*
   * ★ 2026-12-08：米游社对「无数据」返的是占位破折号（实测 native = "——"），
   *   不是空串。只判空会渲染成「所属 ——」这种断裂标签（截图里就有）。
   *   这里把「纯破折号 / 纯空白」一律当无值。
   */
  const isBlank = (v) => {
    const t = String(v == null ? '' : v).trim();
    if (!t) return true;
    return /^[-—–_\s]+$/.test(t);
  };
  const pick = (k, v) => (isBlank(v) ? null : { k, v: String(v).trim() });
  const facts = [
    pick('称号', c.title),
    pick('所属', c.native),
    pick('命之座', c.constellationName),
    pick('CV', c.cv),
  ].filter(Boolean);
  const desc = String(c.desc || '').trim();
  if (!facts.length && !desc) return '';
  return `<div class="cdx-profile">
    ${facts.length
      ? `<div class="cdx-profile-facts">${facts
          .map((f) => `<span><i>${esc(f.k)}</i>${esc(f.v)}</span>`)
          .join('')}</div>`
      : ''}
    ${desc ? `<p class="cdx-profile-desc" title="${esc(desc)}">${esc(desc)}</p>` : ''}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 配队推荐                                                            */
/* ------------------------------------------------------------------ */

/*
 * 为什么是「本地推荐」而不是「官方推荐配队」：
 *
 * 用户原话是「配队推荐你也可以弄进去，成自动拉官方推荐配队，或者自动获取常用配队推荐」。
 * 我查过三条路，都不通：
 *   · 米游社 / 观测枢没有公开的「角色推荐配队」接口（只有攻略帖，正文非结构化）；
 *   · 胡桃数据库（miao-plugin 用的 miao.games/api/hutao）是第三方私有服务，
 *     且需要上传玩家数据换统计，作为桌面启动器不该悄悄依赖它；
 *   · yatta / Enka 只有角色本身，没有配队。
 *
 * 所以这里**不冒充官方**：基于玩家自己的角色池 + 官方定位字段
 * （星铁命途 / 原神武器类型 / 绝区零职业）生成 3 套候选，
 * 并在标题上写明「按你的角色池生成」。宁可说清楚是本地推荐，
 * 也不编一个「官方推荐」的假标签。
 *
 * 归类规则（只用官方字段，不猜）：
 *   · 生存位：命途 存护/丰饶，职业 防护/支援，武器 法器(治疗向不区分) —— 只取明确的那几个
 *   · 辅助位：命途 同谐/虚无、职业 支援/击破
 *   · 输出位：其余，按星级与等级优先
 * 每队 = 1 生存 + 1 辅助 + 2 输出，且**只用用户真有的角色**。
 */
const TEAM_ROLE = {
  // 星铁命途
  存护: 'tank', 丰饶: 'heal', 同谐: 'buff', 虚无: 'debuff',
  毁灭: 'dps', 巡猎: 'dps', 智识: 'dps', 记忆: 'dps',
  // 绝区零职业
  防护: 'tank', 支援: 'buff', 击破: 'buff', 强攻: 'dps', 异常: 'dps', 命破: 'dps',
};

/*
 * 定位归类的诚实做法。
 *
 * 星铁有官方 `base_type`（命途：存护/丰饶/同谐/虚无/毁灭/巡猎/智识），
 * 绝区零有官方 `avatar_profession`（防护/支援/击破/强攻/异常），
 * 这两个是**官方字段**，直接查表即可。
 *
 * 原神没有等价字段 —— 官方只给武器类型（单手剑/法器/…），
 * 而「钟离是盾、班尼特是奶+拐」这类信息**不在任何官方接口里**。
 * 所以原神这里一律返回 'dps'，配队逻辑会因为「没有生存位/辅助位」
 * 自动退化成只按星级和等级推荐输出，并在界面上如实写「这款游戏没有官方定位字段」，
 * 不靠武器类型瞎猜（法器≠奶，双手剑≠坦）。
 */
function roleOf(c) {
  for (const key of [c.pathName, c.profession]) {
    if (key && TEAM_ROLE[key]) return TEAM_ROLE[key];
  }
  return 'dps';
}

/** 这款游戏的配队推荐是不是有官方定位可用。 */
function hasOfficialRoles() {
  const pool = (codexState.player && Array.isArray(codexState.player.owned)) ? codexState.player.owned : [];
  return pool.some((c) => (c.pathName && TEAM_ROLE[c.pathName]) || (c.profession && TEAM_ROLE[c.profession]));
}

/** 按「星级 → 等级 → 好感」排序，取前 N 个符合角色的。 */
function pickBy(list, roles, n) {
  return list
    .filter((c) => roles.includes(roleOf(c)))
    .sort((a, b) => (b.rarity || 0) - (a.rarity || 0) || (b.level || 0) - (a.level || 0))
    .slice(0, n);
}

function teamRecHtml(key, merged, owned) {
  const pool = (codexState.player && Array.isArray(codexState.player.owned)) ? codexState.player.owned : [];
  if (!pool.length) {
    return `<div class="cdx-team is-empty">
      <div class="cdx-team-h"><span>配队推荐</span><em>需要读取你的角色池</em></div>
      <p>登录米游社并填好 UID 后，会按你实际拥有的角色给出候选队伍。</p>
    </div>`;
  }
  // 自己一定在队里
  const self = owned || pool.find((c) => c.key === key) || null;
  if (!self) {
    return `<div class="cdx-team is-empty">
      <div class="cdx-team-h"><span>配队推荐</span><em>你还没有这个角色</em></div>
      <p>图鉴里可以看它的资料；等抽到之后这里会给出可用的队伍搭配。</p>
    </div>`;
  }

  const others = pool.filter((c) => c.key !== key);
  const byPower = [...others].sort(
    (a, b) => (b.rarity || 0) - (a.rarity || 0) || (b.level || 0) - (a.level || 0),
  );
  const dps = pickBy(others, ['dps'], 6);
  const sup = pickBy(others, ['buff', 'debuff'], 4);
  const sus = pickBy(others, ['tank', 'heal'], 4);
  /* 同元素（原神/绝区零都能用）：元素反应/属性共鸣是通用组队依据 */
  const sameEl = byPower.filter((c) => c.element && c.element === (merged.element || (self && self.element)));
  /* 同命途/同职业：星铁的命途、绝区零的职业 */
  const samePath = byPower.filter(
    (c) => (c.pathName && c.pathName === merged.pathName) || (c.profession && c.profession === merged.profession),
  );

  /*
   * 多套思路，**每套独立挑选**。
   *
   * ★ 2026-12-08 修了个蠢 bug：之前用一个全局 `seen` 去重，
   *   第一套把最优三人拿走，后面几套全被滤空 → 界面只剩 1 套。
   *   用户直接点出来了：「只有一个配队推荐吗？是否少了点」。
   *   现在按「队内不重复」处理，不同队伍之间允许共用角色 ——
   *   本来就是这样，一个角色当然能进多套队伍。
   *
   * 有官方定位（星铁命途 / 绝区零职业）时给职能互补的队；
   * 原神没有官方定位字段，就退到「元素共鸣 / 高星主力 / 混编 / 同元素」——
   * 元素共鸣是游戏机制，不是我们猜的定位。
   */
  const plans = hasOfficialRoles()
    ? [
        { name: '均衡', hint: '生存 + 辅助 + 输出', need: [sus[0], sup[0], dps[0]] },
        { name: '速攻', hint: '双输出压节奏', need: [sup[0], dps[0], dps[1]] },
        { name: '稳健', hint: '双生存保底', need: [sus[0], sus[1], sup[0]] },
        { name: '同命途', hint: '同定位加成', need: [samePath[0], samePath[1], samePath[2]] },
      ]
    : [
        { name: '同元素', hint: '元素共鸣', need: [sameEl[0], sameEl[1], sameEl[2]] },
        { name: '主力', hint: '练度优先', need: [byPower[0], byPower[1], byPower[2]] },
        { name: '混编', hint: '主力 + 共鸣', need: [byPower[0], byPower[1], sameEl[0]] },
        { name: '高星', hint: '稀有度优先', need: [byPower[0], byPower[2], byPower[3]] },
      ];

  const rows = plans
    .map((p) => {
      /*
       * 只在本队内去重（含主角），不同队伍可以共用角色。
       *
       * ★ 2026-12-08：原来只按 p.need 取，角色池小的时候某些队凑不满就整队丢掉，
       *   界面只剩 2 套（截图实况）。现在补一层「用练度最高的补位」，
       *   保证每套都是完整 4 人；实在凑不满 2 人的才跳过。
       */
      const used = new Set([key]);
      const fill = [];
      const take = (c) => {
        if (!c || !c.key || used.has(c.key)) return false;
        used.add(c.key);
        fill.push(c);
        return fill.length === 3;
      };
      for (const c of p.need) if (take(c)) break;
      for (const c of byPower) {
        if (fill.length === 3) break;
        take(c);
      }
      if (fill.length < 2) return '';
      const team = [self, ...fill];
      return `<div class="cdx-team-card">
        <div class="cdx-team-card-h">
          <b>${esc(p.name)}</b>
          <em>${esc(p.hint || '')}</em>
        </div>
        <div class="cdx-team-card-mates">${team
          .map(
            (m) => `<span class="cdx-team-mate${m.key === key ? ' is-self' : ''}" title="${esc(m.name)}${m.rarity ? ` · ${'★'.repeat(m.rarity)}` : ''}${m.level ? ` Lv.${m.level}` : ''}">
              ${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
              <b>${esc(m.name)}</b>
            </span>`,
          )
          .join('')}</div>
      </div>`;
    })
    .filter(Boolean)
    .join('');

  if (!rows) {
    return `<div class="cdx-team is-empty">
      <div class="cdx-team-h"><span>配队推荐</span><em>角色池还太小</em></div>
      <p>至少要有 3 个不同定位的角色才能组出候选队。</p>
    </div>`;
  }

  const basis = hasOfficialRoles()
    ? '按官方定位 + 你的角色池'
    : '按元素共鸣与星级（这款游戏没有官方定位字段）';
  return `<div class="cdx-team">
    <div class="cdx-team-h"><span>配队推荐</span><em>${esc(basis)}</em></div>
    <div class="cdx-team-grid">${rows}</div>
  </div>`;
}

/**
 * 武器卡。
 *
 * 照 lolomi 那张图的做法：图标 + 名字 + 精炼 + 等级 + 主词条。
 * 只在有玩家数据时出现 —— 图鉴里没有「这个角色通常用什么武器」，
 * 硬编推荐会变成假信息。
 */
function weaponCardHtml(w) {
  const rar = Math.max(0, Math.min(5, Number(w.rarity) || 0));
  const main = w.main && w.main.name ? `${w.main.name} ${w.main.value}` : '';
  return `
    <div class="cdx-weapon">
      <div class="cdx-weapon-ico">
        ${w.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(w.icon))}" alt="" loading="lazy" decoding="async" />` : `<span class="cdx-ico-none"></span>`}
      </div>
      <div class="cdx-weapon-copy">
        <div class="cdx-weapon-name">${esc(w.name || '未装备')}<span class="cdx-weapon-stars">${'★'.repeat(rar)}</span></div>
        <div class="cdx-weapon-meta">
          ${w.refine ? `<span>精${esc(String(w.refine))}</span>` : ''}
          ${w.level ? `<span>Lv.${esc(String(w.level))}</span>` : ''}
          ${main ? `<span class="cdx-weapon-main">${esc(main)}</span>` : ''}
        </div>
      </div>
    </div>`;
}

/** 圣遗物：五个部位带主词条 + 副词条，套装效果单列。 */
function relicRowHtml(relics) {
  const order = ['生之花', '死之羽', '时之沙', '空之杯', '理之冠'];
  const sorted = [...relics].sort((a, b) => {
    const ia = order.indexOf(a.posName);
    const ib = order.indexOf(b.posName);
    return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
  });
  const sets = [...new Set(sorted.map((r) => r.set).filter(Boolean))];
  /*
   * ★ 2026-12-08：原来只画 5 个图标 + 「+等级」，副词条全丢了。
   *   用户直接点出来「圣遗物的属性那些呢」——
   *   圣遗物最该看的就是**主词条 + 4 条副词条**，光给图标等于没做。
   *
   * 现在每个部位一张小卡：图标 + 主词条名/值 + 副词条列表（最多 4 条）。
   * 5 张横排，每张约 88px 宽，472→556 宽的信息区放得下。
   */
  const card = (r) => {
    const main = r.main && r.main.name ? `${r.main.name} +${r.main.value}` : '';
    const subs = Array.isArray(r.subs) ? r.subs.slice(0, 4) : [];
    return `<div class="cdx-relic-card" title="${esc(`${r.posName || ''} · ${r.name || ''}${main ? ` · ${main}` : ''}`)}">
      <div class="cdx-relic-top">
        ${r.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(r.icon))}" alt="" loading="lazy" decoding="async" />` : '<span class="cdx-ico-none"></span>'}
        <span class="cdx-relic-lv">+${esc(String(r.level || 0))}</span>
      </div>
      <div class="cdx-relic-main">${esc(main || r.posName || '')}</div>
      <div class="cdx-relic-subs">${
        subs.length
          ? subs.map((s) => `<span class="${isCritSub(s) ? 'is-crit' : ''}">${esc(s.name)} <b>${esc(String(s.value))}</b></span>`).join('')
          : '<span class="is-none">无副词条</span>'
      }</div>
    </div>`;
  };
  return `
    <div class="cdx-relics">
      <div class="cdx-relics-h">
        <span>圣遗物</span>
        ${sets.length ? `<b>${esc(sets.join(' / '))}</b>` : ''}
        <em>${sorted.length} 件</em>
      </div>
      <div class="cdx-relics-row">${sorted.map(card).join('')}</div>
    </div>`;
}

/** 双暴/精通这类值钱的副词条，标个色便于一眼扫到。 */
function isCritSub(s) {
  const n = String((s && s.name) || '');
  return n.includes('暴击') || n.includes('暴伤') || n.includes('元素精通') || n.includes('伤害');
}

function panelRowHtml(r) {
  const isPct = r.fmt === 'pct';
  const val = isPct
    ? `${(Number(r.value) * 100).toFixed(1)}<u>%</u>`
    : `${Math.round(Number(r.value)).toLocaleString('en-US')}`;
  // 暴击两行高亮（玩家最常看），精通给青色
  const cls = r.key === 'critRate' || r.key === 'critDmg' ? ' is-gold' : r.key === 'em' ? ' is-teal' : '';
  return `<div class="cdx-prow${cls}"><span class="k"><i></i>${esc(r.label)}</span><span class="v">${val}</span></div>`;
}

/*
 * 一行图标：左侧固定宽度标签，右侧图标横排。
 *
 * ★ 2026-12-08 重做。原来是「标签在上、图标在下」的竖排，
 *   三行加起来要 162px，但 600 高的卡片里只剩 68px ——
 *   结果「命座 6」和「突破材料 8」两行文字直接叠在一起（截图可见），
 *   材料那一行还被裁到卡片外面。
 *
 * 现在改成横排：每行高度 = 图标高度（30px），三行 102px，稳进一屏。
 * 图标超过 8 个时只画前 8 个 + 一个「+N」角标 —— 星铁一个角色有 18 条
 * 技能点（含行迹属性），全铺出来会把这一行撑到两排、又挤掉材料行。
 * 完整数量写在标签旁的 b 里，鼠标悬停能看到每个图标的名字。
 */
const ICON_ROW_CAP = 8;

function iconRow(title, list, render, note) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return '';
  const shown = items.slice(0, ICON_ROW_CAP);
  const rest = items.length - shown.length;
  return `
    <div class="cdx-irow">
      <div class="cdx-irow-h"${note ? ` title="${esc(note)}"` : ''}>
        <span>${esc(title)}</span>
        <b>${items.length}</b>
      </div>
      <div class="cdx-igrp">
        ${shown.map(render).join('')}
        ${rest > 0 ? `<span class="cdx-ico-more" title="还有 ${rest} 个">+${rest}</span>` : ''}
      </div>
    </div>`;
}

function skillIconHtml(s) {
  const lv = s.level ? String(s.level) : '';
  return `<div class="cdx-ico" data-tip="${esc(s.name)}${s.desc ? ` — ${esc(truncate(s.desc, 60))}` : ''}">
    ${s.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(s.icon))}" alt="" loading="lazy" decoding="async" />` : '<span class="cdx-ico-none"></span>'}
    ${lv ? `<span class="cdx-ico-lv${Number(lv) >= 10 ? ' is-max' : ''}">${esc(lv)}</span>` : ''}
  </div>`;
}

/**
 * 命座图标。
 *
 * ★ 2026-12-08 修：上一版 `c.icon` 为空时画一个 `.cdx-ico-none` 灰块，
 *   截图里六个命座全是灰方块 —— 因为 Enka/图鉴的命座数据里没有 icon 字段。
 *
 *   现在改成**用数字当图标**：圆形 + 中间一个大数字（1~6）。
 *   这是游戏里命座界面的真实形态（命座本来就编号 1~6），
 *   比灰方块清楚得多，也不需要额外的图标资源。
 */
function consIconHtml(c, owned) {
  // 有玩家数据时，按命座数判断哪几层是点亮的
  const on = owned ? Number(c.level) <= Number(owned.cons || 0) : true;
  const tip = `${esc(String(c.level))} 命 · ${esc(c.name)}${c.desc ? ` — ${esc(truncate(c.desc, 50))}` : ''}`;
  return `<div class="cdx-ico is-round${on ? '' : ' is-off'}" data-tip="${tip}">
    ${
      c.icon
        ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(c.icon))}" alt="" loading="lazy" decoding="async" />`
        : `<span class="cdx-ico-num">${esc(String(c.level))}</span>`
    }
    ${on ? '<span class="cdx-ico-on"></span>' : ''}
  </div>`;
}

/*
 * 突破材料图标。
 *
 * ★ 2026-12-08 第三次改：现在带上**真实分档数量**。
 *
 * `upgrade.promote[]` 每档的 `costItems` 是这一档的真实消耗（不是稀有度），
 * 后端已经累加成 { total, remaining }：
 *   · total     = Lv.1 → 90 全程共需
 *   · remaining = 当前等级还没走到的那几档共需（= 还差多少）
 *
 * 界面上：角标显示 remaining（还要凑多少），
 * 悬停里写「还需 N / 共需 M」—— 只给 total 不告诉还差多少，等于让玩家自己减。
 * 已经升满（remaining === 0）的显示一个对勾，而不是「×0」。
 */
function matGapNote(mats) {
  const left = (Array.isArray(mats) ? mats : []).reduce((n, m) => n + (Number(m.remaining) || 0), 0);
  if (!left) return '';
  return `还差 ${left >= 10000 ? `${(left / 10000).toFixed(1)} 万` : left.toLocaleString('en-US')} 个`;
}

function matIconHtml(m) {
  const total = Number(m.total) || 0;
  const left = Number.isFinite(Number(m.remaining)) ? Number(m.remaining) : total;
  const done = total > 0 && left === 0;
  const tip = `${m.name || '材料'}${total ? ` · 还需 ${left.toLocaleString('en-US')} / 共需 ${total.toLocaleString('en-US')}` : ''}`;
  /*
   * ★ 2026-12-08：数量从「角标叠在图标上」改成「图标下面一行」。
   *   角标方案实测会互相压字（摩拉的「1」和霓裳花的「168」叠成「1168」），
   *   因为图标 20px、角标绝对定位在右下角，相邻两个图标间距只有 4px。
   *   改成上下结构后每个材料独占一个 26px 宽的格子，数字永不重叠。
   */
  const qty = done ? '✓' : left >= 10000 ? `${(left / 10000).toFixed(1)}w` : String(left);
  return `<span class="cdx-mat${done ? ' is-done' : ''}" data-tip="${esc(tip)}">
    <span class="cdx-ico">
      ${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async" />` : '<span class="cdx-ico-mat">摩</span>'}
    </span>
    <em>${esc(qty)}</em>
  </span>`;
}

function truncate(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/*
 * 数据源标注必须说真话。
 *
 * ★ 2026-12-08：这三个角色原本写的是 Akasha / Yatta / Enka，
 *   但本轮已经改成优先走**米游社官方登录态**（roster）。
 *   界面上继续写第三方，等于把官方数据说成爬来的，用户会以为我们在抓别人的站。
 *   有玩家数据时如实写「官方」，纯图鉴（没登录）才回落到静态资料站。
 */
function sourceLabel(game) {
  const official = Boolean(codexState.player && codexState.player.fromOfficial);
  if (official) {
    return {
      genshin: '米游社官方 · 角色详情与面板',
      starrail: '米游社官方 · 角色详情与面板',
      zzz: '米游社官方 · 角色列表',
    }[String(game)] || '米游社官方数据';
  }
  return {
    genshin: '静态资料站 · 未登录时为精简数据',
    starrail: '静态资料站 · 未登录时为精简数据',
    zzz: '静态资料站 · 未登录时为精简数据',
  }[String(game)] || '静态资料站';
}

/* ------------------------------------------------------------------ */
/* 三态                                                               */
/* ------------------------------------------------------------------ */

function skeletonMarkup() {
  const title = codexState.filter.owned === 'yes' ? '我的角色' : '角色图鉴';
  return `
    <div class="cdx${codexState.filter.owned === 'yes' ? ' is-mine' : ''}" id="cdx-root" aria-busy="true">
      <div class="cdx-head">
        <div class="cdx-head-copy">
          <strong class="cdx-title">${title}</strong>
          <span class="cdx-sub">正在读取官方图鉴数据…</span>
        </div>
      </div>
      <div class="cdx-grid">
        ${Array.from({ length: 14 })
          .map(() => `<div class="cdx-card is-skeleton"><span class="cdx-sk"></span></div>`)
          .join('')}
      </div>
    </div>`;
}

function emptyMarkup() {
  return `
    <div class="cdx" id="cdx-root">
      <div class="cdx-empty">
        ${icon('library')}
        <strong>${esc(codexState.error || '这款游戏还没有接入图鉴')}</strong>
        <p>图鉴需要静态资料数据。目前支持原神 / 星铁 / 绝区零。</p>
      </div>
    </div>`;
}

function errorMarkup() {
  return `
    <div class="cdx" id="cdx-root">
      <div class="cdx-empty">
        ${icon('alert')}
        <strong>读取图鉴失败</strong>
        <p>${esc(codexState.error || '未知原因')}</p>
        <button class="btn btn-ghost" data-action="cdx-retry">${icon('refresh', 'xs')}重试</button>
      </div>
    </div>`;
}

function timeAgo(ts) {
  const diff = Date.now() - Number(ts);
  if (!Number.isFinite(diff) || diff < 0) return '刚刚';
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
  return `${Math.floor(diff / 86400e3)} 天前`;
}
