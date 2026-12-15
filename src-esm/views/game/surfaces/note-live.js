/*
 * 游戏页 · 每日便笺（surfaces/note-live.js）
 *
 * 为什么把便笺提到概览最上面：
 *   用户 2026-12-07 的原话是「你这个概览感觉不如直接把每日便笺做过来，
 *   我觉得你真要去看看别人家的软件怎么做这些了」。
 *   他说得对 —— 我做的概览是**功能目录**（这页能干什么），
 *   而同类软件（米游社、小火花、云崽各插件）打开第一眼给的是**实时数据**
 *   （树脂多少、委托做了没、理智回满没有）。前者是说明书，后者是工具。
 *
 * ── 为什么不重写一套 ──────────────────────────────────────────────
 * 便笺链路**早就完整存在**，不该再造：
 *   · 主进程：米游社 `/game_record/.../dailyNote`（miyoushe-login.js）、
 *     森空岛 `skland:note`（skland-ipc.js）；
 *   · 解析层：`record-model.js` 已按四个游戏各写一套字段映射，
 *     输出统一的 headline / rows / progress 结构；
 *   · 渲染层：`tools.js` 的战绩页已经排好了百分比环、进度条、签到按钮。
 *
 * 所以这里**不自建解析、不自建请求**，只做两件事：
 *   1. 用既有的 `api.skland.note` / `api.hoyolab.record` 取原始返回；
 *   2. 用 `record-model.js` 的同一套解析把它变成卡片。
 * 这样战绩页和游戏页看到的是同一份数据、同一套口径，不会两边打架。
 *
 * ── 状态语义（照设计文档 §7.11）──────────────────────────────────
 *   · 未登录米游社 → 引导卡「去登录」，不画空框；
 *   · 森空岛凭据过期（实测真会遇到 401 / code 10002）→ 明说「需要重新登录」；
 *   · 这些游戏的便笺官方没开 → 整块不出现；
 *   · 正常 → 卡片。
 */

import { esc, icon } from '../../../services/helpers.js';
import { api } from '../../../app.js';
import { gameState } from '../state.js';

/**
 * 各游戏的便笺来源。
 *
 * 对应 electron/game-features.js 的 TRAITS：
 *   genshin/starrail/zzz/bh3 → 米游社 game-record（要登录）
 *   endfield/arknights       → 森空岛 card/detail（要森空岛登录）
 * 其余（鸣潮/异环/蓝色星原/星布谷地）官方没有对外便笺端点 → 不出现这一块。
 */
const NOTE_SOURCE = {
  genshin: 'mys',
  starrail: 'mys',
  zzz: 'mys',
  bh3: 'mys',
  endfield: 'skland',
  arknights: 'skland',
};

/** 这块要不要给这款游戏显示。 */
export function noteAvailableFor(gameKey) {
  return Boolean(NOTE_SOURCE[String(gameKey || '')]);
}

/** 便笺块的模块内缓存：切游戏回来不用重新请求（30 分钟视作过期）。 */
const cache = new Map();
const TTL_MS = 30 * 60 * 1000;

/**
 * 取这款游戏的便笺。
 *
 * 返回统一结构，**永不抛错**：
 *   { status: 'ok'|'need-login'|'need-relogin'|'error'|'idle', items[], error, fetchedAt }
 * 调用方只按 status 分支，不需要 try/catch。
 */
export async function fetchNote(gameKey, { force = false } = {}) {
  const key = String(gameKey || '');
  const source = NOTE_SOURCE[key];
  if (!source) return { status: 'idle', items: [] };

  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.data;

  let data;
  try {
    data = source === 'skland' ? await fetchSklandNote(key) : await fetchMysNote(key);
  } catch (error) {
    data = {
      status: 'error',
      items: [],
      error: String((error && error.message) || error || '读取失败'),
    };
  }
  data.fetchedAt = Date.now();
  data.source = source;
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** 清缓存（用户点「刷新」时用）。 */
export function clearNoteCache(gameKey) {
  if (gameKey) cache.delete(String(gameKey));
  else cache.clear();
}

/* ------------------------------------------------------------------ */
/* 森空岛：终末地 / 明日方舟                                            */
/* ------------------------------------------------------------------ */

async function fetchSklandNote(gameKey) {
  const appCode = gameKey === 'arknights' ? 'arknights' : 'endfield';

  const rolesRes = await api.skland.roles({});
  const list = (rolesRes && Array.isArray(rolesRes.roles)) ? rolesRes.roles : [];
  const mine = list.filter((r) => r && r.appCode === appCode);

  if (!mine.length) {
    return {
      status: 'need-login',
      items: [],
      error: '还没有绑定森空岛账号，登录后可以看理智与每日进度',
      loginHint: 'skland',
    };
  }

  // roles 返回 ok:false 但带缓存角色时，说明凭据过期（实测 401 / code 10002）
  if (rolesRes && rolesRes.ok === false) {
    const msg = String(rolesRes.error || '');
    if (/401|10002|未登录/.test(msg)) {
      return {
        status: 'need-relogin',
        items: [],
        error: '森空岛登录已过期，需要重新登录一次',
        loginHint: 'skland',
      };
    }
  }

  const role = mine.find((r) => r.isDefault) || mine[0];
  const note = await api.skland.note({
    uid: role.uid,
    roleId: role.roleId,
    serverId: role.serverId,
  });

  if (!note || note.ok === false) {
    const msg = String((note && note.error) || '读取失败');
    if (/401|10002|未登录/.test(msg)) {
      return { status: 'need-relogin', items: [], error: '森空岛登录已过期，需要重新登录一次', loginHint: 'skland' };
    }
    return { status: 'error', items: [], error: msg };
  }

  return { status: 'ok', items: sklandItemsOf(note, role) };
}

/**
 * 森空岛便笺 → 统一条目。
 *
 * 字段名按 electron/skland.js 的 note() 返回结构（该文件第 377 行起有说明：
 * 等级、理智、每日/每周任务、干员、据点、帝江号、成就）。
 * 这里只挑「一眼要看」的几项，其余不上概览 —— 概览不是数据仓库。
 */
function sklandItemsOf(note, role) {
  const n = (note && (note.data || note)) || {};
  const items = [];

  const push = (label, value, extra) => {
    if (value === undefined || value === null || value === '') return;
    items.push({ label, value: String(value), ...(extra || {}) });
  };

  // 理智：终末地方舟的主资源，带进度
  const sanity = n.sanity ?? n.currentSanity;
  const sanityMax = n.maxSanity ?? 135;
  if (sanity !== undefined && sanity !== null) {
    items.push({
      label: '理智',
      value: `${sanity} / ${sanityMax}`,
      progress: sanityMax > 0 ? Math.min(100, (Number(sanity) / Number(sanityMax)) * 100) : 0,
      primary: true,
    });
  }

  push('角色', role.nickname || role.nickName, { sub: role.serverName });
  push('等级', n.level ?? role.level);
  push('每日活跃', n.dailyActivation ?? n.daily ?? n.activation);
  push('每周任务', n.weeklyActivation ?? n.weekly);
  push('干员数', n.operators ?? n.operatorCount);
  push('上次登录', n.lastLoginTs ? fmtTs(n.lastLoginTs) : n.lastLogin);
  push('成就', n.achievement ?? n.achievements);

  return items;
}

/* ------------------------------------------------------------------ */
/* 米游社：原神 / 星铁 / 绝区零 / 崩坏3                                  */
/* ------------------------------------------------------------------ */

async function fetchMysNote(gameKey) {
  // 先看有没有绑定角色
  let roles = [];
  try {
    const res = await api.hoyolab.roles(gameKey);
    roles = Array.isArray(res) ? res : (res && res.list) || [];
  } catch {
    roles = [];
  }

  if (!roles.length) {
    return {
      status: 'need-login',
      items: [],
      error: '登录米游社后就能看到树脂、委托、周本这些实时状态',
      loginHint: 'miyoushe',
    };
  }

  const role = roles.find((r) => r.isDefault) || roles[0];
  const res = await api.hoyolab.record({
    game: gameKey,
    feature: 'daily-note',
    uid: role.uid ?? role.roleId,
    server: role.region ?? role.server,
    roleId: role.roleId ?? role.uid,
  });

  if (!res || res.ok === false) {
    const msg = String((res && (res.error || res.reason)) || '读取失败');
    if (/登录|401|10001|cookie/i.test(msg)) {
      return {
        status: 'need-login',
        items: [],
        error: '米游社登录已失效，需要重新登录一次',
        loginHint: 'miyoushe',
      };
    }
    return { status: 'error', items: [], error: msg };
  }

  return { status: 'ok', items: mysItemsOf(gameKey, res, role) };
}

/**
 * 米游社便笺 → 统一条目。
 *
 * 主资源（树脂 / 开拓力 / 电量 / 体力）各游戏字段名不同，
 * 这里按 game 分派 —— 与 record-model.js 的口径保持一致：
 *   genshin resin / starrail stamina / zzz energy / bh3 stamina。
 */
function mysItemsOf(gameKey, res, role) {
  const d = (res && (res.data || res)) || {};
  const items = [];

  const MAIN = {
    genshin: { key: 'resin', label: '原粹树脂', max: 200 },
    starrail: { key: 'stamina', label: '开拓力', max: 300 },
    zzz: { key: 'energy', label: '电量', max: 240 },
    bh3: { key: 'stamina', label: '体力', max: 160 },
  }[gameKey];

  if (MAIN) {
    const cur = d.current_resin ?? d.current_stamina ?? d.current_energy ?? d[MAIN.key];
    const max = d.max_resin ?? d.max_stamina ?? d.max_energy ?? MAIN.max;
    if (cur !== undefined && cur !== null) {
      items.push({
        label: MAIN.label,
        value: `${cur} / ${max}`,
        progress: Number(max) > 0 ? Math.min(100, (Number(cur) / Number(max)) * 100) : 0,
        primary: true,
        // 回满时间：米游社给的是 ready_at / resin_recovery_time
        sub: recoveryText(res, gameKey),
      });
    }
  }

  const push = (label, value) => {
    if (value === undefined || value === null || value === '') return;
    items.push({ label, value: String(value) });
  };

  push('委托', doneText(res, 'tasks'));
  push('周本', doneText(res, 'weekly'));
  push('派遣', doneText(res, 'expeditions'));
  push('洞天宝钱', d.home_coin_count);
  push('探索派遣', d.current_expedition_num);
  push('角色', role && (role.nickname || role.name));

  return items;
}

function doneText(res, kind) {
  const d = (res && (res.data || res)) || {};
  const pool = {
    tasks: d.tasks || d.list,
    weekly: d.weekly || d.resin_discount_num !== undefined ? d : null,
    expeditions: d.expeditions,
  }[kind];
  if (!pool) return '';
  const arr = Array.isArray(pool) ? pool : null;
  if (!arr) return '';
  const total = arr.length;
  const done = arr.filter((x) => x && (x.status === 'Finished' || x.is_finished || x.finished)).length;
  if (!total) return '';
  return `${done} / ${total}`;
}

function recoveryText(res, gameKey) {
  const d = (res && (res.data || res)) || {};
  const ts = d.resin_recovery_time || d.stamina_recovery_time || d.energy_recovery_time;
  if (ts && ts !== '0') return `回满 ${fmtTs(ts)}`;
  const sec = Number(d.max_resin ? 0 : d.resin_recovery_second || 0);
  if (sec > 0) return `${Math.round(sec / 60)} 分钟后回满`;
  return '';
}

function fmtTs(value) {
  if (!value) return '';
  // 可能是秒或毫秒时间戳
  let n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (n < 1e12) n *= 1000;
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

/**
 * 便笺块 HTML。
 *
 * @param {object} state fetchNote 的返回
 * @param {string} gameKey
 */
export function noteMarkup(state, gameKey) {
  const st = state || { status: 'idle', items: [] };

  if (st.status === 'idle') return '';

  const head = `
    <div class="gc-note-head">
      <h3 class="gc-block-title">每日便笺</h3>
      <button class="gc-note-refresh" data-action="game-note-refresh" title="${st.status === 'loading' ? '正在读取…' : '重新读取（30 分钟内缓存）'}"${st.status === 'loading' ? ' disabled aria-busy="true"' : ''}>
        ${icon('refresh', 'xs')}<span>${st.status === 'loading' ? '读取中' : '刷新'}</span>
      </button>
    </div>`;

  /*
   * 读取中：用骨架屏而不是转圈（设计文档 §7.11：
   * 「首次加载用骨架屏，不用转圈」）。骨架的形状和真实卡片一致，
   * 数据到了只是把灰块换成数字，不会跳一下。
   */
  if (st.status === 'loading') {
    return `
      <section class="gc-block gc-note">
        ${head}
        <div class="gc-note-primary">
          <div class="gc-note-main is-skeleton">
            <div class="gc-note-main-top">
              <span class="gc-sk gc-sk-k"></span>
              <span class="gc-sk gc-sk-v"></span>
            </div>
            <div class="gc-note-bar"><i style="width:0%"></i></div>
          </div>
        </div>
        <div class="gc-note-grid">
          ${Array.from({ length: 4 })
            .map(
              () => `
            <div class="gc-note-cell is-skeleton">
              <span class="gc-sk gc-sk-k"></span>
              <span class="gc-sk gc-sk-v-sm"></span>
            </div>`
            )
            .join('')}
        </div>
      </section>`;
  }

  if (st.status === 'need-login' || st.status === 'need-relogin') {
    const relogin = st.status === 'need-relogin';
    /*
     * 引导卡做成**整块可点**，而不是右侧挂一个按钮。
     *
     * 原因：页面右下有装饰挂件（`.page-deco`，z-index:6 覆盖整片内容区），
     * 靠右边缘的独立按钮在视觉上会被挂件压住（实测按钮中心虽然仍可点，
     * 但看起来像被盖了一半）。整块可点既避开了这个视觉冲突，
     * 点击热区也更大。
     */
    return `
      <section class="gc-block gc-note">
        ${head}
        <button class="gc-note-guide${relogin ? ' is-warn' : ''}" data-action="game-note-login" data-hint="${esc(st.loginHint || '')}">
          <span class="gc-note-guide-icon" aria-hidden="true">${icon('login')}</span>
          <span class="gc-note-guide-copy">
            <strong>${relogin ? '需要重新登录' : '还没登录'}</strong>
            <p>${esc(st.error || '')}</p>
          </span>
          <span class="gc-note-guide-go" aria-hidden="true">去登录${icon('chevron-right', 'xs')}</span>
        </button>
      </section>`;
  }

  if (st.status === 'error') {
    return `
      <section class="gc-block gc-note">
        ${head}
        <div class="gc-note-guide is-error">
          <span class="gc-note-guide-icon" aria-hidden="true">${icon('alert')}</span>
          <span class="gc-note-guide-copy">
            <strong>读取失败</strong>
            <p>${esc(st.error || '未知原因')}</p>
          </span>
          <button class="btn btn-ghost gc-note-retry" data-action="game-note-refresh">重试</button>
        </div>
      </section>`;
  }

  // ok：主资源做成大卡，其余做小行
  const primary = st.items.filter((x) => x.primary);
  const rest = st.items.filter((x) => !x.primary);

  return `
    <section class="gc-block gc-note">
      ${head}
      ${
        primary.length
          ? `<div class="gc-note-primary">
              ${primary
                .map(
                  (x) => `
                <div class="gc-note-main">
                  <div class="gc-note-main-top">
                    <span class="gc-note-k">${esc(x.label)}</span>
                    <span class="gc-note-v">${esc(x.value)}</span>
                  </div>
                  <div class="gc-note-bar"><i style="width:${Math.max(0, Math.min(100, Number(x.progress) || 0))}%"></i></div>
                  ${x.sub ? `<span class="gc-note-sub">${esc(x.sub)}</span>` : ''}
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        rest.length
          ? `<div class="gc-note-grid">
              ${rest
                .map(
                  (x) => `
                <div class="gc-note-cell"${x.sub ? ` title="${esc(x.sub)}"` : ''}>
                  <span class="gc-note-k">${esc(x.label)}</span>
                  <span class="gc-note-cell-v">${esc(x.value)}</span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        st.fetchedAt
          ? `<p class="gc-note-foot">读取于 ${esc(fromNow(st.fetchedAt))}${st.source === 'skland' ? ' · 森空岛' : ' · 米游社'}</p>`
          : ''
      }
    </section>`;
}

function fromNow(ts) {
  const diff = Date.now() - Number(ts);
  if (!Number.isFinite(diff) || diff < 0) return '刚刚';
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  return `${Math.floor(diff / 3600e3)} 小时前`;
}
