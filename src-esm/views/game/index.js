/*
 * 游戏页 · 外壳（views/game/index.js）
 *
 * 设计依据：设计文档 §7.2（骨架）、§8.5（四个容器、禁止整页重绘）、
 * §8.6（事件命名空间）、§5.1（方案 B：一页 + rail，不是每游戏一个侧栏项）。
 *
 * 三个必须守住的点：
 *
 * 1. **事件不注册进 actions.js 的 switch。**
 *    actions.js 的 `default: break` 会静默忽略未注册 action。
 *    所以游戏页的 data-action 全部用 `game-` 前缀，由本文件在容器上委托一次。
 *    好处：老页面零改动、零冲突；哪天删掉游戏页，删文件就干净了。
 *
 * 2. **四个容器分别 patch，不整页重绘。**
 *    chrome.js 的 render() 是整页重建（任何 state:changed 都会触发）。
 *    滚动位置、输入焦点、当前 Tab 全靠「只替换指定容器」来抵抗。
 *
 * 3. **切游戏 / 切面要作废在飞的请求。**
 *    用 state.js 的 reqSeq 令牌，不用 AbortController（§8.3 有理由）。
 *
 * ── 2026-12-07 视觉改版 ──────────────────────────────────────────────
 * 第一版 rail 是「圆点 + 名字 + N 项」的纯文字竖列表，占 178px 宽却只有文字，
 * 用户的原话是「左边的游戏名占那么多位置，你还不如放游戏图标」。
 * 现在改成**图标 + 小字**的窄版（96px）：
 *   · 上面一个 40×40 的游戏封面（复用 game.coverUrl，内置 SVG / 官方图都行，
 *     加载失败有文字首字兜底）；
 *   · 下面一行 10.5px 的名字，超长省略；
 *   · 名字下面一行极小的能力计数。
 * 宽度砍掉一半，横向空间让给内容；认出游戏靠图不靠字，扫视更快。
 */

import { esc, icon } from '../../services/helpers.js';
import { api, state } from '../../app.js';
import { toast } from '../toasts.js';
// 插件面复用 tools.js 的加载与渲染，不重写
import { loadPlugins } from '../tools.js';
import {
  capsOf,
  gameIconUrl,
  gameMeta,
  gamesMeta,
  recordFeatureOptionsOf,
  SURFACE_EYEBROW,
  SURFACE_LABEL,
  surfacesOf,
} from './caps.js';
import {
  gameState,
  rememberScroll,
  restorePick,
  scrollOf,
  setGame,
  setTab,
} from './state.js';
import { overviewMarkup } from './surfaces/overview.js';
import { pluginsSurfaceMarkup } from './surfaces/plugins-surface.js';
import {
  codexCardHtml,
  codexMarkup,
  codexState,
  filteredChars,
  groupedChars,
  groupsMarkup,
  isFaved,
  loadCodex,
  afterRenderCodexDetail,
  lazyBindImages,
  loadCodexDetail,
  loadCodexPlayer,
  resetCodexFor,
  toggleFavorite,
} from './surfaces/codex.js';
import { clearNoteCache, fetchNote, noteAvailableFor } from './surfaces/note-live.js';
import { bindGrowthImages, growthMarkup, growthState, loadGrowth, resetGrowthFor, setGrowthPool } from './surfaces/growth.js';

/** 各面的渲染函数。 */
const SURFACE_RENDER = {
  overview: overviewMarkup,
  bench: growthMarkup,
  // 插件面复用 tools.js 的 pluginsView（bodyOnly），不重写
  plugins: pluginsSurfaceMarkup,
  // 图鉴自己管加载与状态（异步），渲染函数只吃自己的模块内状态
  codex: codexMarkup,
};

/** 占位面的说明文案（P1/P2 落地时逐个替换掉）。 */
const SURFACE_PLACEHOLDER = {
  records: ['战绩', '战绩数据在「战绩」页已有完整实现。接入本页时会复用同一套渲染，不重写。'],
  codex: ['图鉴', '图鉴需要先下载静态元数据（P1）。这一版先把壳和入口做到位。'],
  mine: ['我的角色', '读取账号角色面板（P2）。需要登录；绝区零的音擎与驱动盘官方未开放接口。'],
  bench: ['养成', '养成规划（P5）。会做「智能计算 + 自定义计算」双模式。'],
  achievements: ['成就', '成就追踪。星铁已有 1993 条中文成就数据可用。'],
  note: ['便签', '每日便签：体力 / 委托 / 派遣等实时状态。'],
};

/* ------------------------------------------------------------------ */
/* 对外：整页壳                                                         */
/* ------------------------------------------------------------------ */

/**
 * 游戏页入口（chrome.js 的 render() 会调它）。
 *
 * 只产出**壳**：rail + tabbar + 内容容器。具体面内容由 afterRenderGame() 填，
 * 这样整页重绘时壳可以便宜地重建，而面内容能按需重新挂载。
 */
export function gameView() {
  ensurePicked();

  const railGames = gamesMeta();
  const currentMeta = gameMeta(gameState.gameKey);

  return `
    <section class="game-page" id="game-page" data-game="${esc(gameState.gameKey)}">
      ${gameHeadActionsMarkup()}
      <header class="game-head">
        <div class="game-head-copy">
          <span class="game-eyebrow">${esc(SURFACE_EYEBROW.overview)}</span>
          <h1 class="game-title">游戏</h1>
        </div>
      </header>

      <div class="game-body">
        <nav class="game-rail" id="game-rail" aria-label="游戏列表">
          ${railGames.map((g) => railItemMarkup(g)).join('')}
        </nav>

        <div class="game-main-col">
          <div class="game-tabbar" id="game-tabbar" role="tablist"></div>
          <div class="game-main" id="game-main"></div>
        </div>
      </div>
    </section>`;
}

/**
 * 页头右上角那排操作按钮。
 *
 * ── 为什么放这里 ────────────────────────────────────────────────
 * 用户 2026-12-07：「之前插件接口在工具页的位置，挪过来，也放同样的位置」。
 * 工具页原来那排按钮就是 `plugin-actions`（导入插件 / 打开插件目录 / 刷新 / 开发说明），
 * 挂在页头右上角。现在工具页收窄成画质页，这排按钮跟着插件一起挪到游戏页，
 * **位置保持不变**（页头右上角），用户不用重新找。
 *
 * ── 什么时候显形 ────────────────────────────────────────────────
 * 只在「插件」面出现。理由：这排按钮全是插件专属动作，
 * 摆在图鉴/战绩页头上没有意义，反而让每个面的页头都变吵。
 * 这也是把插件做成面（而不是塞进侧栏）的好处：
 * 按钮跟着面走，进哪个面就看到哪个面的操作。
 */
function gameHeadActionsMarkup() {
  if (gameState.tab !== 'plugins') return '';
  return `
    <div class="game-head-actions">
      <button class="btn btn-primary btn-sm" data-action="plugin-import">${icon('plus', 'xs')}导入插件</button>
      <button class="btn btn-ghost btn-sm" data-action="plugin-open-dir">${icon('folder', 'xs')}打开插件目录</button>
      <button class="btn btn-ghost btn-sm" data-action="plugin-refresh">${icon('refresh', 'xs')}刷新</button>
      <button class="btn btn-ghost btn-sm" data-action="plugin-doc" title="打开插件开发说明">${icon('info', 'xs')}开发说明</button>
    </div>`;
}

/**
 * rail 一项：官方游戏图标在上、**完整游戏名**在下。
 *
 * 形态演进（都是实测截图后改的，别再退回）：
 *   ① 纯文字竖列 → 占 178px 宽却只有字；
 *   ② 图标 44px + 名字 + 能力计数各占一行 → 每项 85px，10 款 850px > 701px，要滚；
 *   ③ 图标 36px + 名字横排 → 每项 50px 不滚了，但名字只分到 **42px**，
 *      「星穹铁道 / 星布谷地 / 明日方舟 / 蓝色星原」4 个全被截成省略号（用户指出来了）；
 *   ④ 现在：图标 32px 在上、名字在下一行居中。每项约 56px，10 款 560px < 701px 仍不滚，
 *      名字独占整条 90px 宽 —— 最长 5 个汉字（「崩坏：星穹铁道」显示为「星穹铁道」）完整放得下。
 *
 * 名字用的是 meta.name 原名，不再走 shortName() 缩写表：
 * 竖排下宽度够，没必要为了「塞进 42px」去砍别人的游戏名 ——
 * 那是横排时代的补丁，前提已经不存在了。
 *
 * 能力计数已彻底删掉：挤在名字旁时小字号看着像字母 S（用户原话），
 * 而它想回答的「功能多不多」，概览的数据总览里有「可用功能」一格。
 *
 * 图标是 gameIconUrl() 给的 256×256 PNG —— 从游戏 exe 提取的官方 app icon。
 */
function railItemMarkup(meta) {
  const active = meta.key === gameState.gameKey;
  const iconUrl = gameIconUrl(meta.key);
  const first = initial(meta.name);
  // 「崩坏：星穹铁道」这类带前缀的长名，竖排也只显示主体，避免两行折行
  const label = railLabel(meta.name);

  return `
    <button class="game-rail-item${active ? ' is-active' : ''}" data-action="game-pick" data-game="${esc(meta.key)}"
      role="tab" aria-selected="${active ? 'true' : 'false'}" title="${esc(meta.name)}">
      <span class="game-rail-thumb"${meta.accent ? ` style="--gc-thumb:${esc(meta.accent)}"` : ''}>
        ${
          iconUrl
            ? `<img src="${esc(iconUrl)}" alt="" loading="lazy" decoding="async" draggable="false" data-rail-icon data-first="${esc(first)}" />`
            : `<span class="game-rail-initial">${esc(first)}</span>`
        }
      </span>
      <span class="game-rail-name">${esc(label)}</span>
    </button>`;
}

/**
 * rail 上显示的名字。
 *
 * 带冒号的全名要压缩，但**取哪一半是因游戏而异的**，不能一律按冒号切：
 *   · 「崩坏：星穹铁道」→ 取后半「星穹铁道」（「崩坏」是系列前缀，玩家不这么说）
 *   · 「明日方舟：终末地」→ 取后半「终末地」（同理）
 *   · 「蓝色星原：旅谣」→ 取前半「蓝色星原」（**「旅谣」是副标题**，用户 2026-12-07 指出）
 *
 * 所以判据不是位置，而是「哪个是主体名」。这张表只列需要压缩的那几个，
 * 其余游戏用原名 —— 不新造一套通用规则去猜，猜错就是把别人的游戏名写错。
 *
 * 之前一版用「冒号后一律取后半」，把「蓝色星原：旅谣」显示成了「旅谣」，
 * 那是事实错误：这款游戏叫蓝色星原，旅谣是它后面的那半句。
 */
const RAIL_SHORT = {
  '崩坏：星穹铁道': '星穹铁道',
  '明日方舟：终末地': '终末地',
  '蓝色星原：旅谣': '蓝色星原',
};

function railLabel(name) {
  const text = String(name || '').trim();
  return RAIL_SHORT[text] || text;
}

/** 文字首字兜底（和 home.js 的 initial() 同义，但那边没导出，这里自带一份）。 */
function initial(name) {
  const text = String(name || '').trim();
  return text ? text.slice(0, 1) : '?';
}

/* ------------------------------------------------------------------ */
/* 对外：外壳挂载后                                                      */
/* ------------------------------------------------------------------ */

/** afterRender 钩子：绑事件 + 渲染 tabbar + 挂当前面。幂等，可重复调。 */
export function afterRenderGame() {
  const page = document.querySelector('#game-page');
  if (!page) return;

  if (page.dataset.bound !== '1') {
    page.addEventListener('click', onPageClick);
    page.dataset.bound = '1';
  }
  // 图标加载失败：换成文字首字，别留一个破图方块
  page.querySelectorAll('[data-rail-icon]').forEach((img) => {
    img.addEventListener(
      'error',
      () => {
        const box = img.parentElement;
        if (!box) return;
        const first = img.dataset.first || '?';
        img.remove();
        const span = document.createElement('span');
        span.className = 'game-rail-initial';
        span.textContent = first;
        box.appendChild(span);
      },
      { once: true }
    );
  });

  renderTabbar();
  renderActiveSurface();
  // 整页重绘后页头按钮区也要按当前面补齐（壳里已带一份，这里保证幂等）
  syncHeadActions();
}

/** 整页事件委托：所有 game-* 动作在这里分流。 */
function onPageClick(event) {
  const hit = event.target.closest('[data-action]');
  if (!hit) return;
  const action = hit.dataset.action;
  if (!action) return;

  /*
   * 图鉴的点击类动作（cdx-*）。
   * 前缀区分开，是因为图鉴的交互比游戏页其它面细碎得多
   * （搜索/筛选/翻页/返回/更新），混进 game-* 里会让那段变得很长。
   */
  if (action.startsWith('cdx-')) {
    onCodexClick(action, hit);
    return;
  }

  /* 养成面的点击（gr-*） */
  if (action.startsWith('gr-')) {
    onGrowthClick(action, hit);
    return;
  }

  if (!action.startsWith('game-')) return;

  if (action === 'game-pick') {
    const key = hit.dataset.game || '';
    if (!key || key === gameState.gameKey) return;
    rememberScroll(gameState.tab, currentScrollTop());
    if (setGame(key)) {
      renderTabbar();
      renderActiveSurface();
      syncRailActive();
    }
    return;
  }

  if (action === 'game-tab') {
    const tab = hit.dataset.tab || '';
    if (!tab) return;
    if (tab === 'mine') {
      codexState.filter.owned = 'yes';
      codexState.picked = '';
    } else if (tab === 'codex' && gameState.tab === 'mine' && codexState.filter.owned === 'yes') {
      codexState.filter.owned = '';
    }
    if (tab === gameState.tab) {
      if (tab === 'mine') renderActiveSurface();
      return;
    }
    rememberScroll(gameState.tab, currentScrollTop());
    if (setTab(tab)) {
      renderTabbar();
      renderActiveSurface();
      /*
       * 页头右上角那排按钮**跟着面变**（插件面才有导入/目录/刷新/开发说明）。
       * 切面时如果只重画 tabbar 与 #game-main，页头还停在上一个面的样子 ——
       * 实测进插件面后那排按钮是空的，用户根本点不到「导入插件」。
       * 所以这里同步替换页头按钮区。
       */
      syncHeadActions();
    }
    return;
  }

  if (action === 'game-goto') {
    /*
     * 两种跳转共用这个 action：
     *   · data-route → 项目内部页面（抽卡 / 截图 / 下载…），走侧栏导航按钮；
     *   · data-url   → 外部资料站，走系统浏览器（项目既有 openExternal 通道）。
     * 不新开两个 action：它们对用户都是「去别处看看」，语义相同。
     */
    const url = hit.dataset.url || '';
    if (url) {
      if (window.launcher && typeof window.launcher.openExternal === 'function') {
        window.launcher.openExternal(url).catch(() => {});
      }
      return;
    }
    const route = hit.dataset.route || '';
    if (!route) return;
    const navBtn = document.querySelector(`[data-nav="${route}"]`);
    if (navBtn) navBtn.click();
    return;
  }

  if (action === 'game-note-refresh') {
    if (hit.disabled) return;
    /*
     * 强制重取便笺。三件事：
     *   ① 清缓存（否则 fetchNote 会直接命中 30 分钟缓存，点刷新没反应）；
     *   ② 先渲染成「读取中」，让用户看到点击有反馈；
     *   ③ 取回来再整体重绘概览。
     */
    const key = gameState.gameKey;
    clearNoteCache(key);
    noteCache.delete(key);
    const host = document.querySelector('#game-main');
    if (host && gameState.tab === 'overview') {
      host.innerHTML = overviewMarkup({
        game: currentGame(),
        noteState: { status: 'loading', items: [] },
      });
    }
    const seq = ++noteSeq;
    fetchNote(key, { force: true })
      .then((state) => {
        if (seq !== noteSeq) return;
        noteCache.set(key, state);
        const box = document.querySelector('#game-main');
        if (!box || gameState.gameKey !== key || gameState.tab !== 'overview') return;
        box.innerHTML = overviewMarkup({ game: currentGame(), noteState: state });
      })
      .catch(() => {});
    return;
  }

  if (action === 'game-note-login') {
    /*
     * 去登录。按 hint 分流：
     *   · miyoushe → 账号中心（那里有米游社扫码）；
     *   · skland   → 也在账号中心（鹰角那条链）。
     * 不在这里自己弹登录窗：登录态与凭据都在账号中心统一管，
     * 游戏页另开一个登录入口会变成两套。
     */
    const hint = hit.dataset.hint || 'miyoushe';
    const acctBtn = document.querySelector('[data-action="open-account-center"]');
    if (acctBtn) {
      acctBtn.click();
    } else {
      // 兜底：账号中心入口在左下角头像
      const profile = document.querySelector('#profile-btn');
      if (profile) profile.click();
    }
    if (typeof toast === 'function') {
      toast(hint === 'skland' ? '在账号中心里登录森空岛（鹰角）' : '在账号中心里登录米游社', 'info');
    }
    return;
  }
}

/* ------------------------------------------------------------------ */
/* 渲染：tabbar / 面 / 同步选中态                                        */
/* ------------------------------------------------------------------ */

/** 按能力矩阵生成 Tab；none 的面不生成（§7.2）。 */
function renderTabbar() {
  const bar = document.querySelector('#game-tabbar');
  if (!bar) return;
  const surfaces = surfacesOf(gameState.gameKey);

  // 当前 Tab 不在可用面里（切到了一款没有该面的游戏）→ 回落概览
  if (!surfaces.some((s) => s.surface === gameState.tab)) {
    gameState.tab = 'overview';
  }

  bar.innerHTML = surfaces
    .map((cap) => {
      const active = cap.surface === gameState.tab;
      const partial = cap.state === 'partial';
      const title = partial && cap.reason ? `${cap.label}（${cap.reason}）` : cap.label;
      return `<button class="game-tab${active ? ' is-active' : ''}${partial ? ' is-partial' : ''}"
        role="tab" aria-selected="${active ? 'true' : 'false'}"
        data-action="game-tab" data-tab="${esc(cap.surface)}" title="${esc(title)}">
        <span>${esc(cap.label)}</span>${partial ? '<span class="game-tab-flag" aria-hidden="true">◐</span>' : ''}
      </button>`;
    })
    .join('');
}

/** 渲染当前面到 #game-main。 */
function renderActiveSurface() {
  const host = document.querySelector('#game-main');
  if (!host) return;

  const tab = gameState.tab;
  const render = tab === 'mine' ? SURFACE_RENDER.codex : SURFACE_RENDER[tab];

  if (tab === 'records') {
    host.innerHTML = recordsOverviewMarkup();
  } else if (tab === 'overview') {
    const noteState = noteCacheOf(gameState.gameKey) || (noteAvailableFor(gameState.gameKey) ? { status: 'loading', items: [] } : null);
    host.innerHTML = render({ game: currentGame(), noteState });
    // 便笺是异步的：先用缓存（可能为空，此时整块不出现）出首帧，再去取
    kickNoteFetch(gameState.gameKey);
  } else if (tab === 'codex' || tab === 'mine') {
    /*
     * 图鉴与我的角色共用同一份索引、拥有状态和详情；后者只是带拥有筛选的视图。
     *
     * 判据用「这份数据是不是当前游戏的」：图鉴数据是按游戏存的，
     * 切到星铁时如果 codexState.chars 还是原神的，先当加载中并在出帧前重置，
     * 否则会先闪一下原神的角色再换成星铁的（§8.3 竞态）。
     *
     * ★ 两条数据线是分开的（2026-12-08）：
     *   ① 图鉴索引（全量角色资料）—— 没有它整个面没法看，失败要报错；
     *   ② 玩家数据（我拥有 + 面板）—— 没有它只是少了亮/暗与数值，
     *      所以它失败**不影响**图鉴本身，也不该把整个面拖成错误态。
     *   并发拉，谁先回来都行，回来后各自重绘一次。
     */
    resetCodexFor(gameState.gameKey);
    if (tab === 'mine') codexState.filter.owned = 'yes';
    if (!codexState.chars.length) codexState.status = 'loading';
    host.innerHTML = render({ game: currentGame() });
    loadCodex()
      .then(() => {
        if (!['codex', 'mine'].includes(gameState.tab)) return;
        const box = document.querySelector('#game-main');
        if (!box) return;
        box.innerHTML = codexMarkup();
        bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
        /*
         * 索引到手后再拉玩家数据 —— 顺序很重要：
         * 玩家数据只带角色 id 和数值，没有名字，要靠索引补；
         * 但渲染层按 key 对齐、与顺序无关，所以这里不改顺序也行。
         * 先拉索引能让用户在玩家数据还没到时就看到完整图鉴。
         */
        return loadCodexPlayer();
      })
      .then(() => {
        if (!['codex', 'mine'].includes(gameState.tab) || codexState.picked) return;
        repaintCodexSurface();
      })
      .catch(() => {});
    bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
  } else if (tab === 'bench') {
    /*
     * 养成面：先拿图鉴索引当角色选择器（复用，不再单独拉一份），
     * 选角色后再按需拉该角色的养成建议。
     */
    resetGrowthFor(gameState.gameKey);
    growthState.status = 'loading';
    host.innerHTML = growthMarkup();
    /*
     * 直接用 api.codex.index 拿角色列表，不走 loadCodex()。
     * 原因：loadCodex() 开头会 resetCodexFor()，会把 codexState 清空重拉，
     * 和图鉴面互相干扰（实测切到养成面后 chars 恒为空）。
     * 这里只需要「名字 + 头像 + 命途」，索引本来就是这份数据。
     */
    api.codex
      .index({ game: gameState.gameKey })
      .then((res) => {
        if (gameState.tab !== 'bench') return;
        if (!res || res.ok === false) throw new Error((res && res.error) || '读取角色列表失败');
        growthState.chars = Array.isArray(res.chars) ? res.chars : [];
        growthState.status = growthState.chars.length ? 'ready' : 'empty';
        const box = document.querySelector('#game-main');
        if (box) { box.innerHTML = growthMarkup(); bindGrowthEvents(); bindGrowthImages(box); }
        /*
         * 配队要「玩家真有的角色」，所以顺手拉一次玩家数据当池子。
         * 失败不影响养成主体（只是配队区显示「角色池不足」）。
         */
        api.codex
          .player({ game: gameState.gameKey })
          .then((p) => {
            if (p && p.ok && Array.isArray(p.owned)) {
              setGrowthPool(p.owned);
              const b = document.querySelector('#game-main');
              if (b && gameState.tab === 'bench') { b.innerHTML = growthMarkup(); bindGrowthEvents(); }
            }
          })
          .catch(() => {});
      })
      .catch((error) => {
        if (gameState.tab !== 'bench') return;
        growthState.status = 'error';
        growthState.error = String((error && error.message) || error || '读取角色列表失败');
        const box = document.querySelector('#game-main');
        if (box) { box.innerHTML = growthMarkup(); bindGrowthEvents(); }
      });
  } else if (tab === 'plugins') {
    /*
     * 插件面：先出壳，再补数据。
     *
     * ★ 原来这条加载挂在 chrome.js 的 `if (route === 'plugins')` 上 ——
     * 插件挪进游戏页后走的是 tab，不再是 route，那条判断永远不成立，
     * 进来会一直停在「正在读取插件目录…」。所以搬到这里：
     * 没加载过就先拉一次，拉到后自己重绘（不整页 render，避免打断 rail/tabbar）。
     */
    host.innerHTML = render({ game: currentGame() });
    if (!state.plugins || !state.plugins.list) {
      loadPlugins()
        .then(() => {
          if (gameState.tab !== 'plugins') return;
          const box = document.querySelector('#game-main');
          if (box) box.innerHTML = pluginsSurfaceMarkup();
        })
        .catch(() => {});
    }
  } else if (render) {
    host.innerHTML = partialBannerMarkup(tab) + render({ game: currentGame() });
  } else {
    host.innerHTML = partialBannerMarkup(tab) + placeholderMarkup(tab);
  }

  const main = document.querySelector('.game-main');
  if (main) main.scrollTop = scrollOf(tab);
}

/* ------------------------------------------------------------------ */
/* 战绩入口：具体玩法交给既有战绩页，不复制战绩实现                       */
/* ------------------------------------------------------------------ */

function recordsOverviewMarkup() {
  const features = recordFeatureOptionsOf(gameState.gameKey);
  const meta = gameMeta(gameState.gameKey);
  return `
    <section class="gc-records-page">
      <div class="cdx-head">
        <div class="cdx-head-copy">
          <strong class="cdx-title">${esc(meta ? meta.name : '战绩')}</strong>
          <span class="cdx-sub">选择要在完整战绩页查看的玩法与期数</span>
        </div>
      </div>
      ${features.length ? `<div class="gc-record-feature-grid">${features.map((f) => `
        <button class="gc-card" data-action="tools-open" data-feature="${esc(f.key)}" data-game="${esc(gameState.gameKey)}">
          <span class="gc-card-icon" aria-hidden="true">${icon('star')}</span>
          <span class="gc-card-main"><span class="gc-card-top"><strong>${esc(f.label)}</strong></span><small>打开现有战绩页，查看本期 / 上期与详细数据</small></span>
          <span class="gc-card-go" aria-hidden="true">${icon('chevron-right', 'xs')}</span>
        </button>`).join('')}</div>` : `<div class="gc-empty"><strong>这款游戏暂无已接入的战绩玩法</strong><p>官方未开放稳定接口时不会显示空壳页面。</p></div>`}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* 每日便笺（概览首块真实数据）                                          */
/* ------------------------------------------------------------------ */

/**
 * 便笺的模块内快照。
 *
 * 为什么不放进 state.js 的 gameState：它是一次网络请求的结果，
 * 跟着面状态走会在切面时被 dispose 掉，切回来又要重新请求。
 * 单独一个小 Map 更直接，也只在这里读写。
 */
const noteCache = new Map();

function noteCacheOf(gameKey) {
  return noteCache.get(String(gameKey || '')) || null;
}

/**
 * 取便笺并重绘概览的那一块。
 *
 * 三个要点：
 *   1. 只在概览面才取（切到别的面不发请求）；
 *   2. 用令牌防空转：切游戏后旧请求回来不能覆盖新游戏的块；
 *   3. 失败不抛、不白屏 —— noteMarkup 对 need-login / error 都有对应界面。
 */
let noteSeq = 0;
function kickNoteFetch(gameKey) {
  const key = String(gameKey || '');
  if (!noteAvailableFor(key)) return;
  // 已有结果就先用着，不自动重取（用户点「刷新」才强刷）
  if (noteCache.has(key)) return;

  const seq = ++noteSeq;
  fetchNote(key)
    .then((state) => {
      // 令牌校验：切过游戏/切过面就不认
      if (seq !== noteSeq) return;
      noteCache.set(key, state);
      // 只在「还是当前游戏 + 还在概览」时重绘，避免打断别的面
      if (gameState.gameKey !== key || gameState.tab !== 'overview') return;
      const host = document.querySelector('#game-main');
      if (!host) return;
      host.innerHTML = overviewMarkup({ game: currentGame(), noteState: state });
    })
    .catch(() => {
      /* fetchNote 内部已经把错误变成 status，这里兜一层防未捕获 */
    });
}

/**
 * 部分可用的面（◐）顶部那条说明。
 *
 * 设计文档 §7.2：「◐ 的面照常出现，进入后顶部说明条写清缺什么」。
 * 这是「诚实表达」的落地点 —— 不能进去之后当作什么都没缺。
 */
function partialBannerMarkup(tab) {
  const cap = capsOf(gameState.gameKey).find((c) => c.surface === tab);
  if (!cap || cap.state !== 'partial' || !cap.reason) return '';
  return `<div class="game-banner"><strong>部分可用</strong><span>${esc(cap.reason)}</span></div>`;
}

function placeholderMarkup(tab) {
  const [title, desc] = SURFACE_PLACEHOLDER[tab] || [SURFACE_LABEL[tab] || tab, '这一面还没接入。'];
  const cap = capsOf(gameState.gameKey).find((c) => c.surface === tab);
  const reason = cap && cap.reason ? `<p class="game-empty-reason">${esc(cap.reason)}</p>` : '';
  return `
    <div class="game-placeholder">
      <span class="game-placeholder-badge">待接入</span>
      <h3>${esc(title)}</h3>
      <p>${esc(desc)}</p>
      ${reason}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 图鉴面交互                                                          */
/* ------------------------------------------------------------------ */

/**
 * 图鉴面的交互绑定。
 *
 * 为什么不用整页事件委托（像 game-* 那样）：图鉴里有两个**不能走委托**的东西 ——
 *   · 搜索框的 `input` 事件（click 委托收不到）；
 *   · `<select>` 的 `change` 事件（change 不冒泡成 click）。
 * 所以这里单独绑。其余点击类仍走 onPageClick 的 cdx-* 分支。
 *
 * 幂等：每次重绘后重新绑，用 dataset 标记避免重复叠加。
 */
function bindCodexEvents() {
  const root = document.querySelector('#cdx-root');
  if (!root) return;

  /*
   * 搜索：输入即筛（§7.4 要求「前端内存过滤，不打接口」）。
   * 关键：**只替换列表容器**，不重绘整面 ——
   * 否则输入框被重建、焦点丢失，打一个字就断（§8.4 的硬要求）。
   */
  const q = root.querySelector('#cdx-q');
  if (q && q.dataset.bound !== '1') {
    q.dataset.bound = '1';
    q.addEventListener('input', () => {
      codexState.q = q.value;
      repaintCodexGrid();
    });
  }

  const gq = document.querySelector('#gr-q');
  if (gq && gq.dataset.bound !== '1') {
    gq.dataset.bound = '1';
    gq.addEventListener('input', () => {
      growthState.q = gq.value;
      repaintGrowthGroups();
    });
  }

  /* 筛选下拉：change 不冒泡，必须单独绑 */
  root.querySelectorAll('select[data-action="cdx-filter"]').forEach((sel) => {
    if (sel.dataset.bound === '1') return;
    sel.dataset.bound = '1';
    sel.addEventListener('change', () => {
      const name = sel.dataset.name;
      if (name) codexState.filter[name] = sel.value;
      repaintCodexSurface();
    });
  });

  /*
   * 图表加载失败兜底（2026-12-08）。
   *
   * 图鉴的图全在第三方 CDN（enka.network / yatta.moe / githubusercontent）。
   * 实测国内直连有 5%~10% 的图会 404 或超时，表现为卡片上一个破图图标 ——
   * 比「空着」还难看。这里统一接管：加载失败就把 img 摘掉，
   * 留 `.cdx-card-noimg` 那个渐变底板，视觉上是一张「占位卡」而不是破图。
   *
   * 用 capture 是因为 img 的 error 事件不冒泡。
   */
  if (root.dataset.imgBound !== '1') {
    root.dataset.imgBound = '1';
    root.addEventListener(
      'error',
      (ev) => {
        const img = ev.target;
        if (!img || img.tagName !== 'IMG') return;
        const holder = img.parentElement;
        if (!holder) return;
        img.remove();
        if (!holder.querySelector('.cdx-card-noimg, .cdx-ico-none')) {
          const ph = document.createElement('span');
          ph.className = holder.classList.contains('cdx-ico') ? 'cdx-ico-none' : 'cdx-card-noimg';
          const card = img.closest('.cdx-card');
          const name = card && card.querySelector('.cdx-card-nm')?.textContent.trim();
          ph.textContent = name ? name.slice(0, 1) : '—';
          ph.setAttribute('aria-hidden', 'true');
          holder.insertBefore(ph, holder.firstChild);
        }
      },
      true
    );
  }
}

/** 只重画列表网格（保住搜索框焦点）。 */
function repaintCodexGrid() {
  repaintCodexGroups();
}

function bindGrowthEvents() {
  const input = document.querySelector('#gr-q');
  if (!input || input.dataset.bound === '1') return;
  input.dataset.bound = '1';
  input.addEventListener('input', () => {
    growthState.q = input.value;
    repaintGrowthGroups();
  });
}

function repaintGrowthGroups() {
  const box = document.querySelector('#gr-groups');
  if (!box) return;
  const all = Array.isArray(growthState.chars) ? growthState.chars : [];
  const q = String(growthState.q || '').trim().toLowerCase();
  const filtered = q ? all.filter((c) => String(c.name || '').toLowerCase().includes(q)) : all;
  const chip = (c) => `<button class="gr-chip${c.rarity >= 5 ? ' is-gold' : ''}" data-action="gr-pick" data-key="${esc(c.key)}" title="${esc(c.name)}">
      ${c.icon ? `<img referrerpolicy="no-referrer" src="${esc(growthIconUrl(c.icon))}" alt="" loading="lazy" decoding="async" />` : '<i></i>'}
      <b>${esc(c.name)}</b>
    </button>`;
  box.innerHTML = [5, 4].map((star) => {
    const group = filtered.filter((c) => Number(c.rarity) === star);
    if (!group.length) return '';
    return `<div class="gr-group"><div class="gr-group-h"><span>${star} 星</span><b>${group.length}</b><i></i></div><div class="gr-chips">${group.map(chip).join('')}</div></div>`;
  }).join('') + (!filtered.length ? `<div class="gr-empty gr-empty-search">${icon('search')}<strong>没有匹配的角色</strong><p>没有找到与「${esc(growthState.q)}」匹配的角色，换个名字或清除搜索。</p><button class="btn btn-ghost" data-action="gr-clear-q">清除搜索</button></div>` : '');
  bindGrowthImages(box);
}

function growthIconUrl(raw) {
  const s = String(raw || '').trim().replace(/^\.?\//, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const path = /^(icon|image)\//i.test(s) ? s : `${s}.png`;
  return `https://gh-proxy.com/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/${path}`;
}

/**
 * 只重画分组区（搜索/筛选时用）。
 *
 * 为什么不整面重绘：整面重绘会重建搜索框 → 焦点丢失 → 打一个字就断。
 * 这里只换 #cdx-groups 的 innerHTML，输入框一动不动。
 */
function repaintCodexGroups() {
  const box = document.querySelector('#cdx-groups');
  if (!box) {
    // 上次筛出 0 个（显示的是空态，没有 #cdx-groups）→ 这次可能有了，整面重绘
    repaintCodexSurface();
    return;
  }
  box.innerHTML = groupsMarkup(groupedChars());
}

/** 重画整个图鉴面，并尽量保住输入框焦点与光标。 */
function repaintCodexSurface() {
  const box = document.querySelector('#game-main');
  if (!box) return;
  const keep = document.querySelector('#cdx-q');
  const caret = keep ? keep.selectionStart : null;
  box.innerHTML = codexMarkup();
  bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
  if (caret != null) {
    const q = document.querySelector('#cdx-q');
    if (q) {
      q.focus();
      try { q.setSelectionRange(caret, caret); } catch { /* 某些输入类型不支持 */ }
    }
  }
}

/**
 * 养成面的点击。
 *
 * 交互只有三件事：选角色、返回列表、重试。
 * 养成建议是按角色拉的（一次一个），不做预加载 ——
 * 用户点开哪个才拉哪个，避免一次性打 99 个请求。
 */
function onGrowthClick(action, hit) {
  if (action === 'gr-pick') {
    const key = hit.dataset.key || '';
    if (!key) return;
    growthState.picked = key;
    const box = document.querySelector('#game-main');
    if (box) { box.innerHTML = growthMarkup(); bindGrowthImages(box); }
    loadGrowth(key).then(() => {
      if (growthState.picked !== key) return;
      const b = document.querySelector('#game-main');
      if (b) { b.innerHTML = growthMarkup(); bindGrowthImages(b); }
    });
    return;
  }
  if (action === 'gr-mode') {
    const mode = hit.dataset.mode || '';
    if (!mode) return;
    growthState.mode = mode;
    const box = document.querySelector('#game-main');
    if (box) { box.innerHTML = growthMarkup(); bindGrowthImages(box); }
    return;
  }
  if (action === 'gr-back') {
    growthState.picked = '';
    const box = document.querySelector('#game-main');
    if (box) { box.innerHTML = growthMarkup(); bindGrowthEvents(); }
    return;
  }
  if (action === 'gr-clear-q') {
    growthState.q = '';
    const input = document.querySelector('#gr-q');
    if (input) input.value = '';
    repaintGrowthGroups();
    if (input) input.focus();
    return;
  }
  if (action === 'gr-retry') {
    growthState.status = 'loading';
    const box = document.querySelector('#game-main');
    if (box) box.innerHTML = growthMarkup();
    api.codex
      .index({ game: gameState.gameKey })
      .then((res) => {
        growthState.chars = (res && Array.isArray(res.chars)) ? res.chars : [];
        growthState.status = growthState.chars.length ? 'ready' : 'empty';
        const b = document.querySelector('#game-main');
        if (b) { b.innerHTML = growthMarkup(); bindGrowthEvents(); }
      })
      .catch((error) => {
        growthState.status = 'error';
        growthState.error = String((error && error.message) || error);
        const b = document.querySelector('#game-main');
        if (b) b.innerHTML = growthMarkup();
      });
  }
}

/** 图鉴面的点击类动作。 */
function onCodexClick(action, hit) {
  if (action === 'cdx-pick') {
    const key = hit.dataset.key || '';
    if (!key) return;
    codexState.picked = key;
    // 先出「加载中」的详情壳，再补数据 —— 不让用户点了没反应
    const box = document.querySelector('#game-main');
    if (box) box.innerHTML = codexMarkup();
    loadCodexDetail(key).then(() => {
      if (codexState.picked !== key) return; // 用户已返回或点了别人
      const b = document.querySelector('#game-main');
      if (b) b.innerHTML = codexMarkup();
      bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
      afterRenderCodexDetail();
      lazyBindImages(document.querySelector('#game-main'));
    });
    return;
  }

  if (action === 'cdx-back') {
    codexState.picked = '';
    const box = document.querySelector('#game-main');
    if (box) box.innerHTML = codexMarkup();
    bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
    // 返回列表要恢复滚动位置（§8.4）
    const main = document.querySelector('.game-main');
    if (main) main.scrollTop = scrollOf('codex');
    return;
  }

  if (action === 'cdx-clear-q') {
    codexState.q = '';
    repaintCodexSurface();
    return;
  }

  if (action === 'cdx-clear-filter') {
    codexState.q = '';
    codexState.filter = { owned: '', rarity: '', element: '' };
    repaintCodexSurface();
    return;
  }

  if (action === 'cdx-show-all') {
    codexState.q = '';
    codexState.filter.owned = '';
    if (gameState.tab === 'mine') setTab('codex');
    renderTabbar();
    syncHeadActions();
    repaintCodexSurface();
    return;
  }

  if (action === 'cdx-retry-player') {
    if (codexState.playerLoading) return;
    codexState.playerLoading = true;
    repaintCodexSurface();
    loadCodexPlayer(true).then(() => {
      if (!['codex', 'mine'].includes(gameState.tab)) return;
      const box = document.querySelector('#game-main');
      if (box) box.innerHTML = codexMarkup();
      bindCodexEvents();
      lazyBindImages(box);
    });
    return;
  }

  /*
   * 筛选 chip（2026-12-08 改版：下拉换成 chip）。
   * 只重画分组区，不整面重绘 —— 保住搜索框焦点与滚动位置。
   */
  if (action === 'cdx-chip') {
    const name = hit.dataset.name || '';
    const value = hit.dataset.value || '';
    if (!name) return;
    codexState.filter[name] = value;
    // chip 的高亮要跟着变，这一步得重建筛选条，但只重建 chip 那几组
    document.querySelectorAll(`.cdx-chips[data-name="${name}"] .cdx-chip`).forEach((el) => {
      el.classList.toggle('on', String(el.dataset.value) === String(value));
    });
    repaintCodexGroups();
    return;
  }

  /* 收藏：点一下置顶/取消。重画整面（分组顺序会变）。 */
  if (action === 'cdx-fav') {
    const key = hit.dataset.key || '';
    if (!key) return;
    toggleFavorite(key).then(() => {
      const box = document.querySelector('#game-main');
      if (box) box.innerHTML = codexMarkup();
      bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
    });
    return;
  }

  /* 没填 UID 时那条提示上的「去设置」—— 跳到设置页的游戏分区 */
  if (action === 'cdx-ask-uid') {
    const nav = document.querySelector('[data-nav="settings"]');
    if (nav) nav.click();
    return;
  }

  if (action === 'cdx-retry' || action === 'cdx-update') {
    const force = action === 'cdx-update';
    if (force && codexState.refreshing) return;
    if (force) codexState.refreshing = true;
    if (!force) codexState.chars = []; // 重试就当没有缓存
    codexState.status = force && codexState.chars.length ? 'ready' : 'loading';
    const box = document.querySelector('#game-main');
    if (box) box.innerHTML = codexMarkup();
    loadCodex(force)
      .then(() => {
        if (!['codex', 'mine'].includes(gameState.tab)) return;
        const b = document.querySelector('#game-main');
        if (b) b.innerHTML = codexMarkup();
        bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
        // 手动更新时也顺手刷一次玩家数据（用户点「更新」就是想看最新的）
        return loadCodexPlayer(true);
      })
      .then(() => {
        if (!['codex', 'mine'].includes(gameState.tab) || codexState.picked) return;
        const b = document.querySelector('#game-main');
        if (b) b.innerHTML = codexMarkup();
        bindCodexEvents();
      lazyBindImages(document.querySelector('#game-main'));
      })
      .catch(() => {});
    return;
  }
}

function syncRailActive() {
  document.querySelectorAll('.game-rail-item').forEach((el) => {
    const on = el.dataset.game === gameState.gameKey;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

/**
 * 把右上角浮层按钮换成当前面该有的那一套。
 *
 * 注意锚点是 **.game-page**，不是 .game-head：
 * 这排按钮已经改成绝对定位浮层（贴在页面右上角，不占页头布局），
 * 所以它属于 .game-page 的直接子节点，页头里没有它了。
 */
function syncHeadActions() {
  const page = document.querySelector('#game-page') || document.querySelector('.game-page');
  if (!page) return;
  const old = page.querySelector('.game-head-actions');
  const html = gameHeadActionsMarkup();
  if (!html) {
    if (old) old.remove();
    return;
  }
  if (old) {
    old.outerHTML = html;
  } else {
    // 插到最前面：绝对定位不受顺序影响，但保持 DOM 结构和首帧一致
    page.insertAdjacentHTML('afterbegin', html);
  }
}

/* ------------------------------------------------------------------ */
/* 辅助                                                                 */
/* ------------------------------------------------------------------ */

function currentGame() {
  return (state.games || []).find((g) => g.builtinKey === gameState.gameKey) || null;
}

function currentScrollTop() {
  const main = document.querySelector('.game-main');
  return main ? main.scrollTop : 0;
}

/**
 * 首次进入时决定看哪款游戏。
 *
 * 优先级：上次选的那款 → 已安装的第一款 → 矩阵里的第一款。
 * 三档兜底是为了「无论用户机器上装了什么，进来都不空白」。
 */
function ensurePicked() {
  if (gameState.gameKey && gameMeta(gameState.gameKey)) return;

  const remembered = restorePick();
  const allMeta = gamesMeta();
  const known = new Set(allMeta.map((g) => g.key));

  if (remembered && remembered.gameKey && known.has(remembered.gameKey)) {
    gameState.gameKey = remembered.gameKey;
    /*
     * 恢复上次的 tab，但**必须校验这次面还可用**。
     * 踩过：上次停在「图鉴」，那款游戏能力变了之后恢复出来是个不存在的面 ——
     * tabbar 没高亮、内容空白，用户看到「游戏页打开是空的」。
     */
    const tab = remembered.tab;
    gameState.tab = tab && surfacesOf(gameState.gameKey).some((cap) => cap.surface === tab) ? tab : 'overview';
    return;
  }

  const installed = (state.games || []).find((g) => g.installed && known.has(g.builtinKey));
  gameState.gameKey = (installed && installed.builtinKey) || (allMeta[0] && allMeta[0].key) || '';
  gameState.tab = 'overview';
}

/**
 * 供外部跳转到游戏页并指定游戏/面。
 * 设计文档 §5.2：工具页那个「角色图鉴」按钮改成「在游戏页打开我的角色」。
 */
export function openGameAt(gameKey, tab) {
  if (gameKey && gameMeta(gameKey)) setGame(gameKey);
  if (tab && SURFACE_LABEL[tab]) setTab(tab);
}
