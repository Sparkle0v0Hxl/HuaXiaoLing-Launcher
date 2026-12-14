/*
 * 游戏页 · 状态单例（state.js）
 *
 * 设计依据：设计文档 §8.3「状态与竞态」。
 *
 * ★ 为什么必须独立成模块内单例、不挂到全局 state 上：
 *   主进程每发一次 state:changed，全局 state 会被**整体替换**
 *   （app.js 的 keepRendererSettings 就是为此打的补丁）。
 *   游戏页若把当前游戏、当前 Tab、滚动位置写进全局 state，
 *   任何一次启动器状态广播都会把它们清掉 —— 用户正在看鸣潮的图鉴，
 *   后台同步了一下封面，页面自己跳回原神概览。
 *
 * 所以这里是一个普通对象，只在本模块内被读写；
 * 需要持久化的少量偏好（上次选的游戏、上次的 Tab）单独走 localStorage，
 * 且**读不到就用默认值**，绝不因为存储异常让整页挂掉。
 */

const LS_KEY = 'hxl:game:lastPicked';

/** 面内状态机：idle → loading → ready / empty / error / partial。 */
export const STATUS = {
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  EMPTY: 'empty',
  ERROR: 'error',
  PARTIAL: 'partial',
};

/**
 * 面级初始状态。
 *
 * P0 只有概览真正有内容；其余面先占位，但状态字段现在就定好形状，
 * 免得 P1/P2 加数据时到处补字段。
 */
function emptySurface() {
  return { status: STATUS.IDLE, error: '', scroll: 0 };
}

export const gameState = {
  /** 当前游戏 key（如 'genshin'）；空串表示还没选。 */
  gameKey: '',
  /** 当前面（SURFACE_ORDER 里的 id）。 */
  tab: 'overview',
  /**
   * 各面的状态。键是面 id。
   *
   * codex / mine 额外带数据字段，P0 不用但先声明，避免 P1 时改结构。
   */
  surfaces: {
    overview: emptySurface(),
    records: emptySurface(),
    codex: { ...emptySurface(), list: [], detail: null, q: '', filter: {}, version: '', updatedAt: 0 },
    mine: { ...emptySurface(), list: [], detail: null, picked: '', source: '', fetchedAt: 0 },
    bench: emptySurface(),
    achievements: emptySurface(),
    note: emptySurface(),
  },
  /**
   * 竞态令牌。请求前 ++，回来对不上就丢掉结果。
   *
   * 设计文档 §8.3：禁止用 AbortController 依赖 IPC 取消 —— 请求已经发到主进程，
   * 前端「取消」并不能省掉主进程那部分工作，用序号丢弃结果更简单可靠。
   */
  reqSeq: { codex: 0, mine: 0, records: 0 },
};

/** 取某个面的状态对象（不存在就就地补一个，避免调用方到处判空）。 */
export function surfaceState(id) {
  if (!gameState.surfaces[id]) gameState.surfaces[id] = emptySurface();
  return gameState.surfaces[id];
}

/** 切换当前游戏；切游戏必须把各面状态重置，否则会串台。 */
export function setGame(gameKey) {
  const key = String(gameKey || '');
  if (gameState.gameKey === key) return false;
  gameState.gameKey = key;
  // 逐面回 idle，并清掉数据字段（保留结构）
  for (const id of Object.keys(gameState.surfaces)) {
    const prev = gameState.surfaces[id];
    gameState.surfaces[id] = { ...emptySurface(), ...(id === 'codex' || id === 'mine' ? { list: [], detail: null, picked: '' } : {}) };
    // 滚动位置也一起清：换游戏后停在别人的位置没意义
    if (prev && typeof prev === 'object') prev.scroll = 0;
  }
  // 竞态令牌自增：让所有在飞的请求结果作废
  for (const k of Object.keys(gameState.reqSeq)) gameState.reqSeq[k] += 1;
  persistPick();
  return true;
}

/** 切换面；返回是否真的变了（没变就别重绘）。 */
export function setTab(id) {
  const next = String(id || '');
  if (!next || gameState.tab === next) return false;
  gameState.tab = next;
  persistPick();
  return true;
}

/** 记一个面的滚动位置，切回来时还原（设计文档 §8.4）。 */
export function rememberScroll(id, top) {
  const s = surfaceState(id);
  s.scroll = Math.max(0, Number(top) || 0);
}

/** 取回滚动位置。 */
export function scrollOf(id) {
  return surfaceState(id).scroll || 0;
}

/* ------------------------------------------------------------------ */
/* 少量持久化偏好                                                       */
/* ------------------------------------------------------------------ */

/**
 * 记住「上次选的是哪款游戏 / 哪个面」。
 *
 * 只存这两个，且**所有读写都包 try** —— localStorage 在隐私模式、
 * 磁盘满、被策略禁用时会抛异常；为了记个偏好让整页白屏不值得。
 */
export function persistPick() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ gameKey: gameState.gameKey, tab: gameState.tab }));
  } catch {
    /* 记不住就算了，不影响使用 */
  }
}

export function restorePick() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      gameKey: typeof parsed.gameKey === 'string' ? parsed.gameKey : '',
      tab: typeof parsed.tab === 'string' ? parsed.tab : '',
    };
  } catch {
    return null;
  }
}
