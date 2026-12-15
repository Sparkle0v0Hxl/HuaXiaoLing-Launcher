/*
 * 游戏页 · 概览面（surfaces/overview.js）
 *
 * 设计依据：设计文档 §7.3（概览内容）、§6.2（四种不支持表达）、§7.12（视觉规范）。
 *
 * ── 这一版为什么这么排 ──────────────────────────────────────────────
 * 前两版的问题是**信息太少**，不是样式不对：
 *   第一版：一列满宽横条 → 像设置页；
 *   第二版：一排卡片 + 一条灰行 → 卡片只有 5 张，一眼看完，下面全是空的。
 * 用户说「简陋」，本质是「打开之后没什么好看的」。
 *
 * 所以这一版补的是**内容**，按设计文档 §7.3 与 §4.3「官方旅行工具八板块」：
 *   ① hero       —— 我在看哪款游戏（名字 + 版本/安装/时长）
 *   ② 数据总览   —— 六格小卡：游玩时长、启动次数、最近游玩、安装位置、版本、可用功能数
 *                    （能读到什么就显示什么，读不到的格子显示「—」而不是消失）
 *   ③ 功能卡     —— 可点的面（这里是真正要突出的）
 *   ④ 暂不支持   —— 小灰行，带原因
 *   ⑤ 相关功能   —— 跳既有页的胶囊
 *
 * ②是这次新增的重点：它把「概览」从「功能索引」变成「这款游戏的仪表盘」，
 * 也正是设计文档 §4.3 结论里说的「我的角色不是只有角色列表，官方做成了账号总览仪表盘」。
 */

import { esc, icon } from '../../../services/helpers.js';
import { gameState, STATUS, surfaceState } from '../state.js';
import { capsOf, crossPageLinksOf, gameMeta, recordFeatureOptionsOf } from '../caps.js';
import { noteAvailableFor, noteMarkup } from './note-live.js';
// Wiki 站点表复用工具页那份（跑过、验证过、带 desc/intro），不另写一份
import { GAME_WIKI_SITES } from '../../tools.js';

/** 状态徽标的文案。 */
const STATE_TEXT = { ok: '可用', partial: '部分可用', none: '不支持' };

/** 面 → 图标。用项目已有 symbol id，不新造图标来源。 */
const SURFACE_ICON = {
  overview: 'gamepad',
  records: 'star',
  codex: 'library',
  mine: 'user',
  bench: 'sparkle',
  achievements: 'check',
  note: 'file-text',
};

/** 面的一句话说明：写「能在这里看到什么」，不是复述面的名字。 */
const SURFACE_DESC = {
  overview: '这款游戏的全貌与可用功能',
  records: '深渊、虚构、末日这类本期战绩',
  codex: '角色、武器、圣遗物的静态资料',
  mine: '你账号下的角色面板与装备',
  bench: '算清养成还差多少材料',
  achievements: '成就进度与隐藏成就',
  note: '体力、委托这类每日状态',
};

/**
 * 取「看起来像版本号」的那个字段。
 *
 * 踩过的坑：终末地的 `versionName` 会被官方同步写成**活动名**
 * （实测值是「穿越甚大蘑境与你相逢」），直接显示就成了
 * 「版本 穿越甚大蘑境与你相…」。`version` 里则是干净的 `1.7`。
 *
 * 判据：只认「数字开头、长度不超过 12、不含空格」的串。
 * 两个都不像就不显示（宁可不显示，也不显示错的）。
 */
function versionText(game) {
  const cands = [game && game.version, game && game.versionName];
  for (const c of cands) {
    const text = String(c || '').trim();
    if (!text) continue;
    if (/^\d[\w.\-+]{0,11}$/.test(text)) return text;
  }
  return '';
}

/** 概览面 HTML。 */
export function overviewMarkup(ctx) {
  const gameKey = gameState.gameKey;
  const meta = gameMeta(gameKey) || {};
  const caps = capsOf(gameKey);
  const links = crossPageLinksOf(gameKey);
  const st = surfaceState('overview');
  const game = (ctx && ctx.game) || null;

  const usable = caps.filter((c) => c.surface !== 'overview' && c.surface !== 'records' && c.state !== 'none');
  const blocked = caps.filter((c) => c.state === 'none' && c.surface !== 'note');

  /*
   * 便笺放在 hero 之后、功能卡之前 —— 这是整页里第一块「真实数据」。
   *
   * 用户 2026-12-07：「你这个概览感觉不如直接把每日便笺做过来」。
   * 之前的概览全是「这页能干什么」的目录，没有一条实时数据，
   * 打开就像在看说明书。便笺（树脂 / 理智 / 委托）才是每天开启动器想看的。
   *
   * 数据由 renderActiveSurface 里的异步流程灌进 ctx.noteState，
   * 这里只负责排版；没登录 / 凭据过期由 noteMarkup 自己出引导卡。
   */
  const noteHtml =
    ctx && ctx.noteState && noteAvailableFor(gameKey)
      ? noteMarkup(ctx.noteState, gameKey)
      : '';

  return `
    <div class="gc-overview" id="game-overview-body">
      ${heroMarkup(meta, game, caps)}
      ${noteHtml}
      ${dashMarkup(game, caps)}
      ${usableMarkup(usable)}
      ${recordLinksMarkup(gameKey)}
      ${blockedMarkup(blocked)}
      ${crossLinksMarkup(links)}
      ${wikiMarkup(gameKey)}
      ${recentPlaysMarkup(game)}
      ${st.status === STATUS.ERROR ? errorMarkup(st.error) : ''}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* ① hero                                                              */
/* ------------------------------------------------------------------ */

function heroMarkup(meta, game, caps) {
  const installed = Boolean(game && game.installed);
  const version = versionText(game);
  const running = Boolean(game && game.running);

  const facts = [];
  if (version) facts.push(`版本 ${esc(version)}`);
  facts.push(installed ? (running ? '运行中' : '已安装') : '未安装');

  const accent = meta.accent || '';
  const iconUrl = meta.key ? `assets/game-icons/${meta.key}.png` : '';

  return `
    <header class="gc-hero"${accent ? ` style="--gc-accent:${esc(accent)}"` : ''}>
      ${
        iconUrl
          ? `<span class="gc-hero-icon"><img src="${esc(iconUrl)}" alt="" loading="lazy" decoding="async" draggable="false" /></span>`
          : ''
      }
      <div class="gc-hero-copy">
        <h2 class="gc-hero-name">${esc(meta.name || (game && game.name) || '未选择游戏')}</h2>
        ${meta.subtitle ? `<p class="gc-hero-sub">${esc(meta.subtitle)}</p>` : ''}
      </div>
      <div class="gc-hero-side">
        <div class="gc-hero-facts">
          ${facts.map((f) => `<span class="gc-fact">${f}</span>`).join('')}
        </div>
      </div>
    </header>`;
}

/* ------------------------------------------------------------------ */
/* ② 数据总览（把概览从「功能索引」变成「仪表盘」）                       */
/* ------------------------------------------------------------------ */

/**
 * 六格数据总览。
 *
 * 设计取舍：**每格都要显示**，读不到就写「—」并给一句 hint。
 * 不做「读不到就整格消失」—— 那样每次进来格子数量都不一样，看着像坏了。
 * 这是 §6.2「四种不支持表达」里「面在但缺字段 → 写清缺什么，不画空框」的落地。
 */
function dashMarkup(game, caps) {
  const g = game || {};
  const playSeconds = Number(g.playSeconds || g.playtime || 0);
  const launchCount = Number(g.launchCount || 0);
  const lastPlayed = g.lastPlayed ? shortAgo(g.lastPlayed) : '';
  const workDir = String(g.workDir || (g.servers || []).find((s) => s && s.root)?.root || '');
  const version = versionText(g);
  const okCount = caps.filter((c) => c.surface !== 'overview' && c.state === 'ok').length;
  const partialCount = caps.filter((c) => c.state === 'partial').length;

  const cells = [
    { k: '游玩时长', v: playSeconds > 0 ? hoursText(playSeconds) : '—', hint: playSeconds > 0 ? '' : '还没启动过' },
    { k: '启动次数', v: launchCount > 0 ? `${launchCount} 次` : '—', hint: launchCount > 0 ? '' : '还没启动过' },
    { k: '最近游玩', v: lastPlayed || '—', hint: lastPlayed ? '' : '还没有记录' },
    { k: '当前版本', v: version || '—', hint: version ? '' : '未检测到' },
    {
      k: '可用功能',
      v: `${okCount}${partialCount ? ` + ${partialCount} 部分` : ''}`,
      hint: '',
    },
    {
      k: '安装位置',
      v: workDir ? shortenPath(workDir) : '—',
      hint: workDir ? '' : '尚未配置路径',
      title: workDir,
      wide: true,
    },
  ];

  return `
    <section class="gc-block">
      <div class="gc-dash">
        ${cells
          .map(
            (c) => `
          <div class="gc-dash-cell${c.wide ? ' is-wide' : ''}"${c.title ? ` title="${esc(c.title)}"` : ''}>
            <span class="gc-dash-k">${esc(c.k)}</span>
            <span class="gc-dash-v${c.v === '—' ? ' is-empty' : ''}">${esc(c.v)}</span>
            ${c.hint ? `<span class="gc-dash-hint">${esc(c.hint)}</span>` : ''}
          </div>`
          )
          .join('')}
      </div>
    </section>`;
}

function hoursText(sec) {
  const h = sec / 3600;
  if (h >= 100) return `${Math.round(h)} 小时`;
  if (h >= 1) return `${h.toFixed(1)} 小时`;
  return `${Math.max(1, Math.round(sec / 60))} 分钟`;
}

function shortAgo(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
  if (diff < 2 * 86400e3) return '昨天';
  return `${Math.floor(diff / 86400e3)} 天前`;
}

/** 路径太长会把格子撑破：保留盘符与最后两级。 */
function shortenPath(p) {
  const text = String(p || '');
  const parts = text.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return text;
  return `${parts[0]}…${parts.slice(-2).join('\\')}`;
}

/* ------------------------------------------------------------------ */
/* ③ 功能卡                                                            */
/* ------------------------------------------------------------------ */

function usableMarkup(list) {
  if (!list.length) {
    return `
      <section class="gc-block">
        <h3 class="gc-block-title">功能</h3>
        <div class="gc-empty">
          <strong>这款游戏暂时没有可用的功能页</strong>
          <p>能力矩阵里它只有基础能力（游玩时长、截图这些），可以在下面的「相关功能」里找到。</p>
        </div>
      </section>`;
  }
  return `
    <section class="gc-block">
      <h3 class="gc-block-title">功能 <span class="gc-block-count">${list.length}</span></h3>
      <div class="gc-grid">
        ${list.map((cap) => cardMarkup(cap)).join('')}
      </div>
    </section>`;
}

function cardMarkup(cap) {
  const partial = cap.state === 'partial';
  const iconName = SURFACE_ICON[cap.surface] || 'gamepad';
  const desc = partial && cap.reason ? cap.reason : SURFACE_DESC[cap.surface] || '';
  return `
    <button class="gc-card${partial ? ' is-partial' : ''}" data-action="game-tab" data-tab="${esc(cap.surface)}"
      title="${esc(cap.label)}${partial ? `（${esc(cap.reason || '部分可用')}）` : ''}">
      <span class="gc-card-icon" aria-hidden="true">${icon(iconName)}</span>
      <span class="gc-card-main">
        <span class="gc-card-top">
          <strong>${esc(cap.label)}</strong>
          ${partial ? `<span class="gc-card-flag">部分</span>` : ''}
        </span>
        <small>${esc(desc)}</small>
      </span>
      <span class="gc-card-go" aria-hidden="true">${icon('chevron-right', 'xs')}</span>
    </button>`;
}

/* ------------------------------------------------------------------ */
/* ③-b 战绩：复用现有战绩页，不在游戏页复制一套实现                       */
/* ------------------------------------------------------------------ */

function recordLinksMarkup(gameKey) {
  const features = recordFeatureOptionsOf(gameKey);
  if (!features.length) return '';
  return `
    <section class="gc-block gc-record-links">
      <h3 class="gc-block-title">战绩</h3>
      <p class="gc-block-hint">在完整战绩页查看本期与上期数据。</p>
      <div class="gc-chips">
        ${features.map((f) => `<button class="gc-chip" data-action="tools-open" data-feature="${esc(f.key)}" data-game="${esc(gameKey)}">${icon('star', 'xs')}<span>${esc(f.label)}</span>${icon('external', 'xs')}</button>`).join('')}
      </div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* ④ 暂不支持                                                          */
/* ------------------------------------------------------------------ */

function blockedMarkup(list) {
  if (!list.length) return '';
  return `
    <section class="gc-block">
      <h3 class="gc-block-title">暂不支持 <span class="gc-block-count">${list.length}</span></h3>
      <ul class="gc-muted">
        ${list
          .map(
            (cap) => `
          <li class="gc-muted-row">
            <span class="gc-muted-name">${esc(cap.label)}</span>
            <span class="gc-muted-why">${esc(cap.reason || '暂不支持')}</span>
          </li>`
          )
          .join('')}
      </ul>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* ⑤ 相关功能                                                          */
/* ------------------------------------------------------------------ */

function crossLinksMarkup(links) {
  if (!links.length) return '';
  return `
    <section class="gc-block">
      <h3 class="gc-block-title">相关功能</h3>
      <p class="gc-block-hint">这些在别的页面里已经有完整实现，这里只给入口。</p>
      <div class="gc-chips">
        ${links
          .map(
            (l) =>
              `<button class="gc-chip" data-action="game-goto" data-route="${esc(l.route)}">${icon('external', 'xs')}<span>${esc(l.label)}</span></button>`
          )
          .join('')}
      </div>
    </section>`;
}

function errorMarkup(msg) {
  return `
    <div class="gc-error">
      <strong>出错了</strong>
      <p>${esc(msg || '未知原因')}</p>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* ⑥ 资料站（本游戏最全的那个 Wiki）                                    */
/* ------------------------------------------------------------------ */

/*
 * ★ 2026-12-07：**不再自己维护一份 Wiki 表**。
 *
 * 我第一版硬写了一张 WIKI_SITES，结果四处 URL 都是错的：
 *   原神  我写 act.hoyolab.com/...      实际是 baike.mihoyo.com/ys/obc/
 *   星铁  我写 act.hoyolab.com/...      实际是 bbs.mihoyo.com/sr/wiki/
 *   绝区零 我写 act.hoyolab.com/...      实际是 baike.mihoyo.com/zzz/wiki/
 *   终末地 我写 prts.wiki/              实际是 prts.wiki/w/明日方舟：终末地
 * 而工具页那份 `GAME_WIKI_SITES`（tools.js 导出）是**跑过、验证过**的，
 * 还带 desc / intro / official 标记，甚至支持备选站。
 *
 * 这正是这个项目反复踩的「同一份名单散在多处」——我不该再开第二份。
 * 所以这里直接复用 tools.js 导出的那张表，只负责排版。
 */
function wikiSiteOf(gameKey) {
  const key = String(gameKey || '');
  const site = GAME_WIKI_SITES[key];
  if (!site) return null;
  // 统一成「站点列表」：表里给的是单个站点对象，备选站放在 alts
  const list = [{ name: site.name, url: site.url, desc: site.desc || '', official: site.official === true }];
  for (const alt of site.alts || []) {
    if (alt && alt.url) list.push({ name: alt.name || '备选站点', url: alt.url, desc: alt.desc || '', official: false });
  }
  return list;
}

function wikiMarkup(gameKey) {
  const sites = wikiSiteOf(gameKey);
  if (!sites || !sites.length) {
    return `
      <section class="gc-block">
        <h3 class="gc-block-title">资料站</h3>
        <p class="gc-block-hint">这款游戏暂时没有可用的中文资料站。</p>
      </section>`;
  }
  return `
    <section class="gc-block">
      <h3 class="gc-block-title">资料站</h3>
      <p class="gc-block-hint">查角色、材料、攻略去这里。</p>
      <div class="gc-wiki-list">
        ${sites
          .map(
            (site) => `
          <button class="gc-wiki" data-action="game-goto" data-url="${esc(site.url)}">
            <span class="gc-wiki-icon" aria-hidden="true">${icon('external')}</span>
            <span class="gc-wiki-main">
              <strong>${esc(site.name)}${site.official ? '<span class="gc-wiki-badge">官方</span>' : ''}</strong>
              <small>${esc(site.desc || site.url)}</small>
            </span>
            <span class="gc-wiki-go" aria-hidden="true">${icon('chevron-right', 'xs')}</span>
          </button>`
          )
          .join('')}
      </div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* ⑦ 最近游玩（只对本机真启动过的游戏有内容）                            */
/* ------------------------------------------------------------------ */

/**
 * 最近几次启动记录（来自 main 进程的 stats.playLog）。
 *
 * 为什么放这里：概览只有 5 张功能卡 + 一条灰行时，下半屏是空的。
 * 「最近游玩」是真实数据、有信息量、且天然只在该游戏有记录时出现 ——
 * 这是最合适填这块空间的内容，不是硬凑。
 *
 * 没有记录就**整块不出现**（不是画个空框），符合 §6.2。
 */
function recentPlaysMarkup(game) {
  const logs = Array.isArray(game && game.playLog) ? game.playLog : [];
  if (!logs.length) return '';
  const recent = logs.slice(-5).reverse();
  return `
    <section class="gc-block">
      <h3 class="gc-block-title">最近游玩 <span class="gc-block-count">${logs.length}</span></h3>
      <ul class="gc-plays">
        ${recent
          .map(
            (r) => `
          <li class="gc-play-row">
            <span class="gc-play-when">${esc(playWhen(r.start))}</span>
            <span class="gc-play-dur">${esc(playDur(r.seconds))}</span>
          </li>`
          )
          .join('')}
      </ul>
    </section>`;
}

function playWhen(ts) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '—';
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function playDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s >= 3600) return `${(s / 3600).toFixed(1)} 小时`;
  return `${Math.max(1, Math.round(s / 60))} 分钟`;
}
