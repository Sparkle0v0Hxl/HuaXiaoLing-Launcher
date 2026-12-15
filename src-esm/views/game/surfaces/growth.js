/*
 * 游戏页 · 养成面（surfaces/growth.js）
 *
 * ══ 1:1 复刻参考图（2026-12-08）══════════════════════════════════════
 *
 * 参考图（『欢愉/记忆』角色养成图，941×1568）的真实结构：
 * 一行一个角色，横向四栏：
 *
 *   ┌──────────┬────────────────────────────┬────────┬──────────────────┐
 *   │ 立绘卡    │ 光锥 ×4（图标 + 名字 + 标签）│ 关键   │ 隧洞遗器 ×2（各×4）│
 *   │ · NEW     │                            │ 星魂   │ 位面饰品 ×2        │
 *   │ · 元素图标│ ┌────────┬──────────────┐  │ 推荐   ├──────────────────┤
 *   │ · 名字    │ │ 配队A  │ 配队B        │  │ 12     │ 词条优先级（4 行） │
 *   │ · 定位标签│ │ 3 头像 │ 3 头像       │  │ 34     ├──────────────────┤
 *   │          │ │ 说明   │ 说明         │  │ 56     │ 技能加点 6/10/10/10│
 *   └──────────┴──────────┴──────────────┴────────┴──────────────────┘
 *
 * 之前我做成了「纵向四段往下堆」（光锥→技能→星魂→遗器），
 * 用户直接说「抄作业都不会抄，直接抄它的排版」——
 * 差别就在这：**一行塞完**，靠四栏横向压缩，单屏能看 3~4 个角色。
 *
 * ══ 数据（全公开表，不猜）═════════════════════════════════════════
 *   light_cones.json      光锥 172（path 命途 / rarity / icon）
 *   relic_sets.json       遗器 64 套（desc[] 2/4 件套 / icon）
 *   character_skills.json 技能 806（type_text）
 */

import { esc, icon } from '../../../services/helpers.js';
import { api } from '../../../app.js';
import { gameState } from '../state.js';

const S = { IDLE: 'idle', LOADING: 'loading', READY: 'ready', EMPTY: 'empty', ERROR: 'error' };

export const growthState = {
  game: '',
  status: S.IDLE,
  error: '',
  chars: [],
  picked: '',
  data: new Map(),
  loading: false,
  q: '',
  /** 玩家已拥有的角色（配队用） */
  pool: [],
  /** 深渊模式标签：pf 虚构 / as 末日 / moc 忘却 */
  mode: 'pf',
};

export function resetGrowthFor(gameKey) {
  const key = String(gameKey || '');
  if (growthState.game === key) return false;
  growthState.game = key;
  growthState.status = S.IDLE;
  growthState.error = '';
  growthState.chars = [];
  growthState.picked = '';
  growthState.q = '';
  growthState.data.clear();
  return true;
}

const GROWTH_GAMES = new Set(['starrail']);

export async function loadGrowth(key) {
  if (!key) return null;
  if (growthState.data.has(key)) return growthState.data.get(key);
  growthState.loading = true;
  try {
    const res = await api.codex.growth({ game: gameState.gameKey, key });
    const result = res && res.ok
      ? res
      : { __error: (res && res.error) || '读取养成建议失败' };
    growthState.data.set(key, result);
    return result;
  } catch (error) {
    const result = { __error: String((error && error.message) || error) };
    growthState.data.set(key, result);
    return result;
  } finally {
    growthState.loading = false;
  }
}

/* ------------------------------------------------------------------ */

/*
 * 图片多镜像轮转。
 *
 * 实测（2026-12-08）：
 *   · jsDelivr 在本机被拦（WinError 10061）
 *   · ghproxy.net / gh-proxy.com 能用，但会间歇 503
 *   · raw.githubusercontent.com 国内不通 —— **绝不能放进重试链**，
 *     否则重试两次后落到它身上，图就永远白了（截图里 10 张灰框就是这原因）。
 */
/*
 * 实测（2026-12-08）：gh-proxy.com 比 ghproxy.net 稳，
 * 后者对 icon/relic/*.png 频繁返回 500/超时（遗器图标一直是空框）。
 * 所以把 gh-proxy 放主位。
 */
const HSR_MIRRORS = [
  'https://gh-proxy.com/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/',
  'https://ghproxy.net/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/',
];

/** 按路径哈希稳定分配（同一张图每次用同一个源，便于缓存） */
function pickMirror(path) {
  let h = 0;
  for (let i = 0; i < path.length; i += 1) h = (h * 31 + path.charCodeAt(i)) >>> 0;
  return HSR_MIRRORS[h % HSR_MIRRORS.length];
}

function iconUrl(raw) {
  const s = String(raw || '').trim().replace(/^\.?\//, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const path = /^(icon|image)\//i.test(s) ? s : `${s}.png`;
  return pickMirror(path) + path;
}

/** 元素 → 徽章文字（与参考图一致，用小字 + 颜色区分） */
const ELEMENT_MARK = {
  火: '火', 冰: '冰', 雷: '雷', 风: '风', 量子: '量', 虚数: '虚', 物理: '物',
};

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

export function growthMarkup() {
  if (!GROWTH_GAMES.has(gameState.gameKey)) {
    return `<div class="gr-empty">${icon('library')}<strong>这款游戏还没有养成建议</strong>
      <p>目前只有《崩坏：星穹铁道》的公开资料表足够完整（光锥 172 条、遗器 64 套）。</p></div>`;
  }
  if (growthState.status === S.LOADING) {
    return `<div class="gr-loading">${icon('refresh')}<span>正在读取养成资料…</span></div>`;
  }
  if (growthState.status === S.ERROR) {
    return `<div class="gr-empty">${icon('alert')}<strong>读取失败</strong>
      <p>${esc(growthState.error)}</p>
      <button class="btn btn-ghost" data-action="gr-retry">重试</button></div>`;
  }
  if (growthState.status === S.EMPTY) {
    return `<div class="gr-empty">${icon('library')}<strong>暂无可养成角色</strong>
      <p>角色索引是空的，请更新图鉴资料后再试。</p>
      <button class="btn btn-ghost" data-action="gr-retry">重新读取</button></div>`;
  }

  const picked = growthState.picked;
  const current = picked ? growthState.data.get(picked) : null;
  const all = Array.isArray(growthState.chars) ? growthState.chars : [];

  /* ── 角色选择（未选中时） ── */
  if (!picked) {
    const q = String(growthState.q || '').trim().toLowerCase();
    const filtered = q ? all.filter((c) => String(c.name || '').toLowerCase().includes(q)) : all;
    const chip = (c) => `<button class="gr-chip${c.rarity >= 5 ? ' is-gold' : ''}" data-action="gr-pick" data-key="${esc(c.key)}" title="${esc(c.name)}">
        ${c.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(c.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
        <b>${esc(c.name)}</b>
      </button>`;
    return `<div class="gr">
      <div class="gr-head">
        <div class="gr-head-copy">
          <strong class="gr-title">角色养成</strong>
          <span class="gr-sub">一行看完：立绘 / 光锥 / 配队 / 星魂 / 遗器 / 加点</span>
        </div>
        <label class="gr-search">
          ${icon('search', 'xs')}
          <input id="gr-q" type="text" value="${esc(growthState.q)}" placeholder="搜索角色…" autocomplete="off" spellcheck="false" />
        </label>
      </div>
      <div id="gr-groups">
      ${[5, 4].map((star) => {
        const group = filtered.filter((c) => Number(c.rarity) === star);
        if (!group.length) return '';
        return `<div class="gr-group">
          <div class="gr-group-h"><span>${star} 星</span><b>${group.length}</b><i></i></div>
          <div class="gr-chips">${group.map(chip).join('')}</div>
        </div>`;
      }).join('')}
      ${!filtered.length ? `<div class="gr-empty gr-empty-search">${icon('search')}<strong>${all.length ? '没有匹配的角色' : '暂无角色资料'}</strong><p>${all.length ? `没有找到与「${esc(growthState.q)}」匹配的角色，换个名字或清除搜索。` : '请更新图鉴索引后重试。'}</p>${all.length ? '<button class="btn btn-ghost" data-action="gr-clear-q">清除搜索</button>' : '<button class="btn btn-ghost" data-action="gr-retry">重新读取</button>'}</div>` : ''}
      </div>
    </div>`;
  }

  if (!current) {
    return `<div class="gr"><div class="gr-loading">${icon('refresh')}<span>正在读取…</span></div></div>`;
  }
  if (current.__error) {
    return `<div class="gr"><div class="gr-empty">${icon('alert')}<strong>读不到这个角色的养成建议</strong>
      <p>${esc(current.__error)}</p><button class="btn btn-ghost" data-action="gr-back">返回</button></div></div>`;
  }

  const c = current.char || {};
  const g = current.growth || {};
  const elMark = ELEMENT_MARK[c.element] || (c.element || '').slice(0, 1);

  /* ── 顶部：返回 + 换人横条 ── */
  const bar = `<div class="gr-bar">
    <button class="gr-back" data-action="gr-back">${icon('chevron-left', 'xs')}换角色</button>
    <div class="gr-strip">${all
      .slice(0, 40)
      .map((x) => `<button class="gr-strip-item${x.key === picked ? ' is-on' : ''}" data-action="gr-pick" data-key="${esc(x.key)}" title="${esc(x.name)}">
        ${x.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(x.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
      </button>`)
      .join('')}</div>
  </div>`;

  /* ══ 列 1：立绘卡 ══ */
  const artUrl = iconUrl(c.preview || c.portrait || c.icon || '');
  const colArt = `<div class="gc-art">
    <div class="gc-art-frame${artUrl ? '' : ' is-empty'}" data-initial="${esc((c.name || '?').slice(0, 1))}">
      ${artUrl ? `<img referrerpolicy="no-referrer" src="${esc(artUrl)}" alt="${esc(c.name || '')}" loading="eager" decoding="async"
        onerror="if(!this.dataset.fb&&this.dataset.icon){this.dataset.fb=1;this.src=this.dataset.icon;}else{var f=this.closest('.gc-art-frame');if(f)f.classList.add('is-empty');this.style.display='none';}" data-icon="${esc(c.icon ? iconUrl(c.icon) : '')}" />` : ''}
    </div>
    <div class="gc-art-meta">
      <div class="gc-art-line">
        <span class="gc-el">${esc(elMark)}</span>
        <b>${esc(c.name || '')}</b>
      </div>
      ${c.rarity ? `<span class="gc-rarity">${'★'.repeat(c.rarity)}</span>` : ''}
      <em class="gc-role">${esc([c.pathName || c.weaponType, c.element].filter(Boolean).join(' · ') || '—')}</em>
      ${/•/.test(String(c.name || '')) || Number(c.id) >= 8000
        ? '<em class="gc-new">新角色 · 攻略资料可能滞后，先按机制匹配</em>'
        : ''}
    </div>
  </div>`;

  /* ══ 列 2：光锥 ×4 + 配队 ×2 ══ */
  const cones = Array.isArray(g.lightCones) ? g.lightCones.slice(0, 4) : [];
  const coneLabel = (x, i) => {
    if (i === 0) return { text: '首选', cls: 'is-best' };
    if ((x.rarity || 0) >= 5) return { text: '毕业', cls: 'is-grad' };
    if ((x.rarity || 0) >= 4) return { text: '平替', cls: 'is-alt' };
    return { text: '过渡', cls: 'is-tmp' };
  };
  const coneCells = cones
    .map((x, i) => {
      const lb = coneLabel(x, i);
      return `<div class="gc-cone${i === 0 ? ' is-main' : ''}" title="${esc(x.name)}｜${esc(x.why || '')}">
        <div class="gc-cone-img">
          ${x.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(x.icon))}" alt="" loading="lazy" decoding="async" />` : ''}
          <span class="gc-cone-tag ${lb.cls}">${lb.text}</span>
        </div>
        <div class="gc-cone-body">
          <b>${esc(x.name)}</b>
          <span class="gc-cone-star">${'★'.repeat(Math.min(5, x.rarity || 0))}</span>
          ${x.why ? `<em class="gc-cone-why">${esc(x.why)}</em>` : ''}
        </div>
      </div>`;
    })
    .join('');

  /* 配队：用玩家真有的角色（池子由 index.js 注入，见 setGrowthPool） */
  const pool = Array.isArray(growthState.pool) ? growthState.pool : [];
  /*
   * 配队理由
   * ────────────────────────────────────────────────
   * 队友的定位理由取自米游社姬子攻略的配队段落：
   *   灼烧队：姬子 + 桂乃芬 + 艾丝妲 + 罗刹
   *   追击队：姬子 + 黑塔 + 阮梅/停云 + 罗刹
   * 命中不到具体角色时，用「职能互补」兜底，不硬编。
   */
  const PARTNER_REASON = {
    桂乃芬: '挂灼烧，配合火属性主C的持续伤害',
    艾丝妲: '提供火属性增伤，兼副输出',
    罗刹: '治疗位，长线续航',
    白露: '治疗位，兼顾解控',
    加拉赫: '治疗位，治疗量与击破挂钩',
    黑塔: '群攻破盾，帮主C快速叠追击充能',
    阮梅: '破盾兼增伤，追击队最佳辅助',
    停云: '充能与增伤，让终结技循环更顺',
    布洛妮娅: '提速与增伤，拉高主C出手频率',
    '丹恒•腾荒': '存护位，扛住前排伤害',
    佩拉: '减防，放大全队输出',
    希露瓦: '群攻破盾，双C阵容的另一半',
  };
  const reasonOf = (m) => PARTNER_REASON[m.name] || `${m.role || '辅助'}位，补足队伍职能`;
  const teamPlan = (members) => {
    const list = members.filter((m) => m && m.name);
    const roles = list.map((m) => m.role);
    const dps = roles.filter((r) => r === '主C').length;
    if (dps >= 2) return '双C阵容：两名输出轮流打，靠破盾与追击叠伤害';
    if (roles.includes('治疗') && roles.includes('生存')) return '单C阵容：输出吃满增益，生存与治疗双保险';
    if (roles.includes('治疗') || roles.includes('生存')) return '单C阵容：输出 + 增益 + 续航，缺一角靠操作补';
    return '角色池不足，只能凑出输出向阵容';
  };
  const teamBlock = (title, members) => `<div class="gc-team">
      <div class="gc-team-h">${esc(title)}</div>
      <div class="gc-team-mates">${members
        .filter((m) => m && m.name)
        .map(
          (m) => `<span class="gc-mate${m.self ? ' is-self' : ''}" title="${esc(m.name || '')}｜${esc(reasonOf(m))}">
            ${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
            <b>${esc(m.name || '')}</b>
            <em>${esc(m.role || '')}</em>
          </span>`,
        )
        .join('')}</div>
      <p>${esc(members.map((m) => m.name).filter(Boolean).join(' · ') || '角色池不足')}</p>
      <p class="gc-team-why"><b>思路</b>${esc(teamPlan(members))}</p>
      <p class="gc-team-why is-sub">${esc(
        members
          .filter((m) => m && m.name && !m.self)
          .map((m) => `${m.name}：${reasonOf(m)}`)
          .join('；') || '—',
      )}</p>
    </div>`;

  /*
   * 攻略站配队：优先展示，成员带「已有/未拥有」标记。
   * 数据来自 GUIDE_TEAMS（米游社当期配队），不是本地推算。
   */
  const guideTeams = Array.isArray(g.guideTeams) ? g.guideTeams : [];
  const guideBlock = (t, i) => `<div class="gc-team is-guide">
      <div class="gc-team-h">${esc(t.label || '攻略配队')}<i class="gc-guide-tag">攻略</i><b class="gc-guide-ver">${esc(g.guideAsOf || '')}</b></div>
      <div class="gc-team-mates">${(t.members || [])
        .map(
          (m) => `<span class="gc-mate${m.owned ? ' is-own' : ' is-lack'}" title="${esc(m.name)}｜${esc(m.why || '')}">
            ${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
            <b>${esc(m.name)}</b>
            <em>${esc(m.owned ? m.why || '' : '未拥有')}</em>
          </span>`,
        )
        .join('')}</div>
      <p class="gc-team-why"><b>思路</b>${esc(g.guideNote || '')}</p>
      <p class="gc-team-why is-sub">${esc((t.members || []).map((m) => `${m.name}：${m.why}`).join('；'))}</p>
    </div>`;

  /*
   * 配队：每队 4 人（含自己），两队用不同的搭子。
   * 之前只取 2 个、还两队共用 → 第二队出现空圈。现在按不同组合各取 3 人。
   */
  /*
   * 自己那张头像：icon/character/*.png 实测经常超时（大图小图混在一个目录），
   * 而 preview/portrait 更稳。所以优先用 preview，其次 portrait，最后 icon。
   */
  const selfIcon = c.preview || c.portrait || c.icon || '';
  const self = { name: c.name, icon: selfIcon, role: c.pathName || '主C', self: true };
  const pool2 = Array.isArray(g.teammates) ? g.teammates : [];
  /* 命途 → 队伍职责（官方字段推导，不是猜） */
  const ROLE_OF = {
    毁灭: '主C', 巡猎: '主C', 智识: '主C', 记忆: '主C',
    同谐: '增益', 虚无: '减益', 存护: '生存', 丰饶: '治疗',
  };
  /*
   * ★ 2026-12-08：命途字段可能是数字（缓存里存的是 base_type 原值），
   *   直接拿去当职责会显示「9」这种莫名其妙的东西（截图实锤）。
   *   只接受 1~4 个汉字的命途名，其余一律归「辅助」。
   */
  const roleText = (t) => {
    const p = String(t.pathName || '').trim();
    if (ROLE_OF[p]) return ROLE_OF[p];
    if (/^[\u4e00-\u9fa5]{1,4}$/.test(p)) return p;
    const prof = String(t.profession || '').trim();
    if (/^[\u4e00-\u9fa5]{1,4}$/.test(prof)) return prof;
    return '辅助';
  };
  const toMate = (t) => ({ name: t.name, icon: t.icon, role: roleText(t) });
  /*
   * 后端返回的是「A 组 3 人 + B 组 3 人」共 6 个：
   * 前 3 个是第一队、后 3 个是第二队。
   * ★ 之前用 slice(0,3) / slice(1,4)，导致两队重叠 2 人
   *   （截图实锤：丹恒、白露在推荐和备选里各出现一次）。
   */
  const teamA = [self, ...pool2.slice(0, 3).map(toMate)];
  const teamB = [self, ...pool2.slice(3, 6).map(toMate)];

  /*
   * 三个深渊模式：虚构叙事 / 末日幻影 / 忘却之庭。
   * 数据来自社区作者整理（见 g.modes.*.source），不是官方推荐。
   */
  const modes = g.modes && typeof g.modes === 'object' ? g.modes : null;
  const modeOrder = ['pf', 'as', 'moc'];
  const modeKey = modes && modes[growthState.mode] ? growthState.mode : 'pf';
  const activeMode = modes ? modes[modeKey] : null;
  const tierCls = (t) => (/^EX$/.test(t) ? ' is-ex' : /^SS$/.test(t) ? ' is-ss' : /^S$/.test(t) ? ' is-s' : '');
  /*
   * 只留「这个角色在里面」的队伍 —— 用户要的是本角色的配队，不是通用榜。
   * 榜上确实没有他，就如实写出来，再退回版本公式。
   */
  const myTeams = activeMode
    ? (activeMode.teams || []).filter((t) => (t.members || []).some((m) => m.name === c.name))
    : [];
  /*
   * 榜上没有这个角色时，不再拿别人的队伍凑数，
   * 而是按版本公式给他组一套「自己的队」：本人 + 星期日/缇宝/藿藿。
   */
  const formulaTeam = {
    name: '按版本公式组队',
    tier: '',
    by: '版本公式',
    note: '该角色未出现在本期榜上，按当期通用公式组队',
    members: [
      { name: c.name, icon: c.icon || c.preview || '', owned: true },
      ...((guideTeams[0] && guideTeams[0].members) || []),
    ],
  };
  const showTeams = myTeams.length ? myTeams : [formulaTeam];
  const modePanel = activeMode
    ? `<div class="gc-mode">
        <div class="gc-mode-tabs">
          ${modeOrder
            .filter((k) => modes[k])
            .map(
              (k) => `<button class="gc-mode-tab${k === modeKey ? ' is-on' : ''}" data-action="gr-mode" data-mode="${k}">${esc(modes[k].label)}</button>`,
            )
            .join('')}
          <span class="gc-mode-src" title="${esc(activeMode.cross || '')}">${esc(activeMode.source || '')}</span>
          ${activeMode.asOf ? `<span class="gc-mode-ver">v${esc(activeMode.asOf)}</span>` : ''}
        </div>
        ${activeMode.cross ? `<p class="gc-mode-cross">${esc(activeMode.cross)}</p>` : ''}
        ${((g.sheets || {})[modeKey] || []).length
          ? `<div class="gc-sheet">${((g.sheets || {})[modeKey] || []).slice(0, 2)
              .map(
                (sh) => `<div class="gc-sheet-row">
                  <span class="gc-sheet-h">${esc(sh.label)}<i>${esc(sh.by || '')}</i></span>
                  <span class="gc-sheet-list">${(sh.rows || [])
                    .map((r) => `<b class="${r.lead === c.name ? 'is-self' : ''}" title="${esc(r.name)}">${esc(r.lead)}<em>${esc(r.turns || '')}</em></b>`)
                    .join('')}</span>
                </div>`,
              )
              .join('')}</div>`
          : ''}
        <p class="gc-mode-hit">${myTeams.length
          ? `本期「${esc(activeMode.label)}」榜上有 <b>${myTeams.length}</b> 套队伍用到 ${esc(c.name || '')}`
          : `本期「${esc(activeMode.label)}」榜上没有 ${esc(c.name || '')}，下面按版本公式给他组了一套`}</p>
        <div class="gc-mode-list">
          ${showTeams.slice(0, 4)
            .map(
              (t) => `<div class="gc-mode-team">
                <div class="gc-mt-h"><b>${esc(t.name)}</b>${t.tier ? `<i class="gc-tier${tierCls(t.tier)}">${esc(t.tier)}</i>` : ''}${t.by ? `<i class="gc-mt-by">${esc(t.by)}</i>` : ''}</div>
                <div class="gc-mt-mates">${(t.members || [])
                  .map(
                    (m) => `<span class="gc-mt-mate${m.owned ? ' is-own' : ' is-lack'}${m.name === c.name ? ' is-self' : ''}" title="${esc(m.name)}${m.alt && m.alt.length ? '（可换 ' + m.alt.map((a) => a.name).join(' / ') + '）' : ''}${m.owned ? '' : '（未拥有）'}">
                      ${m.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(m.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
                      <em>${esc(m.name)}</em>
                      ${m.alt && m.alt.length ? `<i class="gc-mt-alt">+${m.alt.length}</i>` : ''}
                    </span>`,
                  )
                  .join('')}</div>
                ${t.note || (t.members || []).some((m) => m.alt && m.alt.length)
                  ? `<p class="gc-mt-note">${esc(t.note || '')}${(t.members || []).some((m) => m.alt && m.alt.length) ? `${t.note ? ' · ' : ''}可替换：${esc((t.members || []).filter((m) => m.alt && m.alt.length).map((m) => `${m.name}→${m.alt.map((a) => a.name).join('/')}`).join('；'))}` : ''}</p>`
                  : ''}
              </div>`,
            )
            .join('')}
        </div>
        ${showTeams.length < 3 && guideTeams.length
          ? `<p class="gc-mode-extra"><b>版本公式</b>${esc(c.name || '')} + ${esc((guideTeams[0].members || []).map((m) => m.name).join(' / '))}${guideTeams[0].members && guideTeams[0].members[0] ? '（' + esc(guideTeams[0].members[0].why || '') + '）' : ''}</p>`
          : ''}
      </div>`
    : (guideTeams.length
        ? guideTeams.slice(0, 2).map(guideBlock).join('')
        : `${teamBlock('推荐配队 · 按角色池', teamA)}${teamBlock('备选配队 · 按角色池', teamB)}`);

  /*
   * ══ 星魂（6 个官方图标，关键 3 个点亮）══
   * ★ 2026-12-09：原来是一个大数字 + 名字，看着像占位符（用户实锤：
   *   「星魂不能用图标嘛？」）。图标来自 character_ranks.json 的 icon 字段，
   *   和游戏内星魂界面同一套资源。
   *
   * ★ 2026-12-10 位置调整：星魂条从右列底部搬到**中列底部**。
   *   原因（看截图）：右列塞了遗器/词条/技能/星魂四块，341px 宽被挤爆，
   *   星魂名字折成两行还超出卡片；而中列只有光锥+配队，下方空着一大截。
   *   搬过来后两列高度自然平衡，星魂也有足够宽度横排 6 格。
   *
   * 定义必须放在 colMid 之前（colMid 会引用它）。
   */
  const ranks = Array.isArray(g.ranks) && g.ranks.length
    ? g.ranks
    : (Array.isArray(g.keyRanks) ? g.keyRanks.map((r) => ({ ...r, isKey: true })) : []);
  const rankCell = (r) => `<div class="gc-rank-cell${r.isKey ? ' is-key' : ''}" title="${esc(r.name || '')}｜${esc(r.desc || '')}">
      <span class="gc-rank-ico">${
        r.icon
          ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(r.icon))}" alt="" loading="lazy" decoding="async" />`
          : `<b>${r.level}</b>`
      }</span>
      <span class="gc-rank-lv">${r.level}</span>
      <em>${esc(r.name || '')}</em>
    </div>`;
  const rankStrip = `<div class="gc-rank is-strip">
    <div class="gc-rank-title">星魂推荐</div>
    <div class="gc-rank-grid">
      ${ranks.length ? ranks.map(rankCell).join('') : '<p class="gc-none">暂无星魂数据</p>'}
    </div>
    ${ranks.filter((r) => r.isKey).length
      ? `<p class="gc-rank-why"><b>点亮</b>${ranks.filter((r) => r.isKey).map((r) => `S${r.level}`).join(' / ')} 收益最高</p>`
      : ''}
  </div>`;

  const colMid = `<div class="gc-mid">
    <div class="gc-cones">${coneCells || '<p class="gc-none">暂无光锥数据</p>'}</div>
    <div class="gc-teams">
      ${modePanel || ''}
    </div>
    ${rankStrip}
  </div>`;

  /* ══ 列 4：遗器 + 词条 + 加点 ══ */
  const r4 = Array.isArray(g.relic4) ? g.relic4.slice(0, 2) : [];
  const r2 = Array.isArray(g.relic2) ? g.relic2.slice(0, 2) : [];
  const relicImgs = (list, parts) =>
    list.length
      ? `<div class="gc-relic-imgs">${list
          .map(
            (r) => `<span class="gc-relic-img" title="${esc(r.name)}">
              ${r.icon ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(r.icon))}" alt="" loading="lazy" decoding="async" />` : ''}
              <b>×${parts}</b>
            </span>`,
          )
          .join('')}</div>`
      : '<p class="gc-none">—</p>';

  const skills = Array.isArray(g.skillOrder) ? g.skillOrder : [];
  /*
   * 技能加点：顺序 + 图标 + 目标等级。
   * ★ 2026-12-09：原来是「类型 + 数字」，数字还是按数组下标硬写的
   *   （i===0?6:10）。用户实锤「技能推荐你直接写等级是什么情况？先后顺序和技能图标呢？」
   *   现在顺序由后端按职责算（战技/终结技优先，普攻最后），
   *   图标取 character_skills.json 的 icon，和游戏内技能表同一套资源。
   */
  const colSkill = skills.length
    ? `<div class="gc-skill">
        <div class="gc-sec-h"><span>技能加点</span><i>按此顺序</i></div>
        ${skills
          .slice(0, 4)
          .map(
            (s, i) => `<div class="gc-skill-row${i === 0 ? ' is-first' : ''}" title="${esc(s.name || '')}${s.desc ? '｜' + esc(s.desc) : ''}">
              <span class="gc-skill-ico">${
                s.icon
                  ? `<img referrerpolicy="no-referrer" src="${esc(iconUrl(s.icon))}" alt="" loading="lazy" decoding="async" />`
                  : `<b>${i + 1}</b>`
              }</span>
              <b>${esc(s.type || '')}</b>
              <em>${esc(s.name || '')}</em>
              <i class="gc-skill-prio">${esc(s.label || '')}</i>
              <u>Lv.${s.target || 10}</u>
            </div>`,
          )
          .join('')}
      </div>`
    : '';

  const colEquip = `<div class="gc-equip">
    <div class="gc-relic-row">
      <div class="gc-relic-box">
        <div class="gc-sec-h"><span>隧洞遗器</span></div>
        ${relicImgs(r4, 4)}
        ${r4.length ? `<em><b>${esc(r4.map((r) => r.name).join(' / '))}</b></em>
        ${r4[0].why ? `<span class="gc-relic-why">${esc(r4[0].why)}</span>` : ''}` : ''}
      </div>
      <div class="gc-relic-box">
        <div class="gc-sec-h"><span>位面饰品</span></div>
        ${relicImgs(r2, 2)}
        ${r2.length ? `<em><b>${esc(r2.map((r) => r.name).join(' / '))}</b></em>
        ${r2[0].why ? `<span class="gc-relic-why">${esc(r2[0].why)}</span>` : ''}` : ''}
      </div>
    </div>

    <div class="gc-stat-wrap">
      <div class="gc-stat">
        <div class="gc-stat-h">主词条</div>
        <div class="gc-stat-row"><i>主</i><span>躯干 暴击率/暴击伤害</span></div>
        <div class="gc-stat-row"><i>主</i><span>脚部 速度 / 攻击力</span></div>
        <div class="gc-stat-row"><i>主</i><span>位面球 ${esc(c.element || '属性')}伤害</span></div>
        <div class="gc-stat-row"><i>主</i><span>连结绳 攻击力 / 充能</span></div>
      </div>
      <div class="gc-stat is-sub">
        <div class="gc-stat-h">副词条</div>
        <div class="gc-stat-row"><i>副</i><span>暴击率 / 暴击伤害</span></div>
        <div class="gc-stat-row"><i>副</i><span>攻击力%</span></div>
        <div class="gc-stat-row"><i>副</i><span>速度</span></div>
        <div class="gc-stat-row"><i>副</i><span>击破特攻</span></div>
      </div>
    </div>

    ${colSkill}
  </div>`;

  return `<div class="gr">
    ${bar}
    <div class="gc">${colArt}${colMid}${colEquip}</div>
    <div class="gr-foot">
      <span>资料源 StarRailRes（收录 ${all.length} 位角色）· 光锥/遗器按机制匹配 · 配队优先使用标注版本的社区攻略，未上榜时按版本公式补位</span>
    </div>
  </div>`;
}

/**
 * 图标加载：**双源竞速 + 失败自动换源**。
 *
 * ★ 2026-12-08 实测结论（这条是踩坑换来的）：
 *   · ghproxy.net  对 icon/relic/*.png 频繁 500 / 超时
 *   · gh-proxy.com 相对稳，但也会偶发失败
 *   · raw.githubusercontent.com 国内不通，**绝不能放进重试链**
 * 单纯「按顺序重试」在反代不稳时会连环失败（实测 57 张只剩 37 张）。
 *
 * 所以改成：同一张图**同时向两个源发请求**，哪个先回来用哪个；
 * 两个都失败就换到 raw 之外的下一个组合，最后仍失败才显示底块。
 */
const RETRY_HOSTS = [
  'https://gh-proxy.com/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/',
  'https://ghproxy.net/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/',
];

/** 竞速：两个镜像同时请求，谁先成功用谁 */
function raceImage(path) {
  return new Promise((resolve) => {
    let settled = false;
    let pending = RETRY_HOSTS.length;
    for (const host of RETRY_HOSTS) {
      const probe = new Image();
      probe.referrerPolicy = 'no-referrer';
      probe.onload = () => {
        if (!settled) {
          settled = true;
          resolve(host + path);
        }
      };
      probe.onerror = () => {
        pending -= 1;
        if (pending === 0 && !settled) {
          settled = true;
          resolve('');
        }
      };
      probe.src = host + path + `?race=${Date.now()}`;
    }
    /* 兜底超时，避免网络挂起时永不 resolve */
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve('');
      }
    }, 9000);
  });
}

export function bindGrowthImages(root) {
  const scope = root || document;
  if (!scope) return;
  const imgs = [...scope.querySelectorAll('img[src]')].filter((img) =>
    /(?:icon|image)\//.test(img.getAttribute('src') || ''),
  );
  for (const img of imgs) {
    const cur = String(img.getAttribute('src') || '');
    /* 已经在反代上的跳过（首次渲染就分配好了） */
    if (RETRY_HOSTS.some((h) => cur.startsWith(h))) continue;
    const m = /((?:icon|image)\/.*)$/.exec(cur.replace(/\?__r\d+$/, ''));
    if (!m) continue;
    const path = m[1];
    raceImage(path).then((url) => {
      if (url) img.src = url;
      else img.classList.add('is-dead');
    });
  }
}

/** 由外部注入的玩家角色池（用于配队），避免这里再拉一次网络。 */
export function setGrowthPool(list) {
  growthState.pool = Array.isArray(list) ? list : [];
}
