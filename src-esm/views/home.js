/*
 * ES Module 版（由 _tools/build-esm.js 从原经典脚本机械转换）。
 * 改动仅限：去 use strict、顶层声明加 export、加 import、
 * 跨模块赋值改 setter 调用。其余内容（含注释与格式）逐字保持原样。
 */
import { PAGE_META, api, cssUrl, dom, formatPlaytime, gameUpdateOf, homeMood, initial, relativeDate, state } from '../app.js';
import { esc, icon } from '../services/helpers.js';
import { liveStartVideo, render } from './chrome.js';
import { librarySectionMarkup } from './library.js';
import { RENDER_API_SUPPORT, closeModal, openGameDownloadModal, openModal, openServerModal, openSophonModal, openWeGameConvertModal } from './modals.js';
import { autoCheckPredownload, nteChannelMarkup, predownloadInfo, refreshNtePanel, serverBlockHint, serverChannelTag, serverRow, serverState, startDockPredownload } from './servers.js';
import { currentSongEntry } from './song.js';
import { toast } from './toasts.js';
import { noticeMeta } from './tools.js';

/**
 * 视图层：首页（home）与启动页（start）。
 *
 * 从 app.js 拆出 —— 「前后端分离」第 5 批。
 * 原本批次表把「服务器面板 + 切换引导」单列第 6 批，但它们在代码里本来就在
 * home 段内（startServerPanel / openServerSetupDialog / showServerSwitchGuideOnce
 * 全是启动页的一部分），硬切两段只会制造假边界，所以整段一起搬。
 *
 * 内容分布：
 *   · 首页卡片与动态：stageHero / recentRow / newsCard / homeNewsRow /
 *     loadGameNotices / homePlaytimeMarkup / launchedLabel / homeView
 *   · 启动页背景：bgCandidatesFor / pinnedBgMap / currentBgPick / closeBgPanel
 *   · 启动页主体：startView（服务器卡片墙 + 开始游戏 + 抽屉）
 *   · 启动页服务器面板：closeStartServerMenu / groupServersForDisplay /
 *     startDockDownloadActions / startServerPanel / openStartServerManager /
 *     openServerSetupDialog
 *   · 切服引导：serverSwitchGuideSeen / markServerSwitchGuideSeen /
 *     openServerSwitchGuide / showServerSwitchGuideOnce（+ 三个常量）
 *   · 启动页运行计时：syncStartRunningTimer / startStartRunningTimer / stopStartRunningTimer
 *   · 启动页视频状态记忆：restoreStartVideoState / updateStartVideoToggle /
 *     rememberStartVideoPaused / wasStartVideoPaused
 *   · 角色双人图：characterDuoMarkup
 *
 * 加载约定：普通 script，共享全局词法作用域，必须排在 app.js 之前。
 * 反向依赖（render / navigate / openModal / state / dom / api 等）在调用时解析。
 * 顶层只有函数声明与常量数据，无 DOM 立即求值。
 */

/* ------------------------------------------------------------------ */
/* home                                                                */
/* ------------------------------------------------------------------ */

export function stageHero(latest, mood) {
  let action = 'add-game';
  let actionLabel = '添加游戏';
  let actionIcon = 'plus';
  let actionId = '';
  if (latest) {
    action = latest.running
      ? 'stop-game'
      : latest.installed
        ? 'launch-game'
        : latest.builtin
          ? 'detect-game'
          : 'edit-game';
    actionLabel = latest.running
      ? '结束当前剧目'
      : latest.installed
        ? '继续上一幕'
        : latest.builtin
          ? '检测已安装的游戏'
          : '配置上一幕';
    actionIcon = latest.running ? 'stop' : latest.installed ? 'play' : latest.builtin ? 'refresh' : 'wrench';
    actionId = ` data-id="${esc(latest.id)}"`;
  }
  return `
    <section class="hero">
      <div class="hero-bg" style="background-image:${esc(cssUrl('hxl-art://character.png?builtin=1'))}"></div>
      <div class="hero-shade"></div>
      <div class="hero-sparxie" aria-hidden="true"><img src="hxl-art://sparkle-hero.png" alt="" draggable="false" /></div>
      <div class="hero-sparks" aria-hidden="true">
        <svg viewBox="0 0 260 260">
          <g fill="none" stroke="currentColor">
            <circle cx="130" cy="130" r="52" opacity=".5" />
            <circle cx="130" cy="130" r="88" opacity=".22" />
            <circle cx="130" cy="130" r="126" opacity=".1" />
            <path d="M130 6v248M6 130h248M42 42l176 176M218 42 42 218" opacity=".12" />
            <path d="M130 46c7 45 29 67 74 74-45 7-67 29-74 74-7-45-29-67-74-74 45-7 67-29 74-74Z" opacity=".32" />
          </g>
          <g fill="currentColor">
            <circle cx="130" cy="18" r="2.2" opacity=".8" />
            <circle cx="244" cy="130" r="1.6" opacity=".55" />
            <circle cx="130" cy="244" r="1.4" opacity=".4" />
            <circle cx="16" cy="130" r="1.8" opacity=".5" />
            <circle cx="198" cy="58" r="2.6" opacity=".7" />
            <circle cx="66" cy="198" r="1.8" opacity=".45" />
          </g>
        </svg>
      </div>
      <div class="hero-index">花</div>
      <div class="hero-content">
        <div class="hero-kicker">
          <span class="pill">${mood.kicker}</span>
          <span class="line"></span>
          <span>${latest ? '上一幕已就绪' : '第一幕'}</span>
        </div>
        <h2>${mood.title}</h2>
        <div class="hero-sub">
          <span>花筱灵的私人游戏舞台</span>
          <span class="dot"></span>
          <span>${state.games.length} 个剧目</span>
          ${latest && latest.running ? `<span class="hero-running"><span class="pulse"></span>演出中</span>` : ''}
        </div>
        <p class="hero-desc">${mood.desc}</p>
        <div class="hero-actions">
          <button class="btn btn-primary" data-action="${action}"${actionId}>
            ${icon(actionIcon)}${esc(actionLabel)}
          </button>
          ${
            /* 2.4.x：有游戏时直达该游戏的启动页（侧栏直达后主页转「快速通道」定位）；
               没有游戏时退回普通启动页入口。 */
            latest
              ? `<button class="btn btn-glass hero-start-btn" data-action="continue-game" data-id="${esc(latest.id)}">
            ${icon('play')}进入启动页
          </button>`
              : `<button class="btn btn-glass hero-start-btn" data-nav="start">
            ${icon('play')}启动页
          </button>`
          }
          <button class="btn btn-glass" data-action="scroll-library">${icon('library')}查看游戏库</button>
        </div>
      </div>
      <div class="hero-portrait" aria-hidden="true">
        <img src="hxl-art://character.png?builtin=1" alt="" draggable="false" />
      </div>
    </section>`;
}

export function recentRow(game) {
  const action = game.running
    ? 'stop-game'
    : game.installed
      ? 'launch-game'
      : game.builtin
        ? 'detect-game'
        : 'edit-game';
  const actionIcon = game.running ? 'stop' : game.installed ? 'play' : game.builtin ? 'refresh' : 'wrench';
  const actionText = game.running ? '停止' : game.installed ? '启动' : game.builtin ? '检测安装' : '配置';
  return `
    <button class="recent-row" data-action="${action}" data-id="${esc(game.id)}" title="${actionText} ${esc(game.name)}">
      ${
        game.coverUrl
          ? `<img class="recent-cover" decoding="async" src="${esc(game.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover />`
          : `<span class="recent-cover" style="display:grid;place-items:center;color:var(--accent-text);font-weight:700">${esc(initial(game.name))}</span>`
      }
      <span class="recent-info">
        <span class="recent-name">${esc(game.name)}</span>
        <span class="recent-meta">
          ${game.running ? '<span class="pulse"></span>正在运行' : esc(relativeDate(game.lastPlayed))}
          ${game.builtin ? '<span>·</span><span>内置</span>' : game.demo ? '<span>·</span><span>示例</span>' : ''}
        </span>
      </span>
      <span class="recent-play">${icon(actionIcon)}</span>
    </button>`;
}

export function newsCard(post) {
  return `
    <button class="news-card" data-action="open-news" data-id="${esc(post.id)}">
      <span class="news-top">
        <span class="news-tag">${esc(post.tag)}</span>
        <span>${esc(post.readTime || '')}</span>
      </span>
      <h4>${esc(post.title)}</h4>
      <p>${esc(post.excerpt)}</p>
      <span class="news-more">阅读全文 ${icon('chevron-right')}</span>
    </button>`;
}

/* 主页专用的一行动态条：标题 + 日期 + 箭头，点击行为与 news-card 一致（open-news），
   只是把三张大卡换成单行列表，让主页不用为动态区滚一大屏。 */
export function homeNewsRow(post) {
  return `
    <button class="home-news-row" data-action="open-news" data-id="${esc(post.id)}">
      <span class="home-news-tag">${esc(post.tag)}</span>
      <span class="home-news-title">${esc(post.title)}</span>
      <span class="home-news-date">${esc(post.date || '')}</span>
      ${icon('chevron-right')}
    </button>`;
}


export async function loadGameNotices(gameId) {
  if (!gameId) return;
  state.noticesGameId = gameId;
  state.notices = [];
  state.noticesLoading = true;
  if (state.route === 'start') render({ preserveScroll: false });
  try {
    const notices = await api.gameNotices(gameId);
    if (state.noticesGameId !== gameId) return;
    state.notices = Array.isArray(notices) ? notices : [];
  } catch {
    if (state.noticesGameId !== gameId) return;
    state.notices = [];
  } finally {
    if (state.noticesGameId === gameId) {
      state.noticesLoading = false;
      if (state.route === 'start') render({ preserveScroll: false });
    }
  }
}

/* ---------- 启动页背景：多背景轮换 + 固定 ---------- */
/* 可用背景 = 静态封面图(cover) / 官方动态视频(video)。固定值存 localStorage，跨会话记住；不点就不换。 */
export function bgCandidatesFor(game) {
  if (!game) return [];
  const list = [];
  if (game.startCoverUrl || game.coverUrl) list.push('cover');
  if (game.backgroundVideo) list.push('video');
  return list;
}
export function pinnedBgMap() {
  try {
    return JSON.parse(localStorage.getItem('vela:pinned-bg') || '{}') || {};
  } catch {
    return {};
  }
}
/** 收起背景面板：点到工具区外、或再点一次触发键时用。 */
export function closeBgPanel() {
  state.bgPanelOpen = false;
  const panel = document.querySelector('#start-bg-panel');
  if (panel) panel.hidden = true;
  document.querySelector('.start-video-tools')?.classList.remove('is-open');
  document.querySelector('.start-bg-trigger')?.setAttribute('aria-expanded', 'false');
}
export function currentBgPick(game) {
  const cands = bgCandidatesFor(game);
  if (!cands.length) return 'cover';
  let pick = pinnedBgMap()[game.id] || (state.bgPick && state.bgPick[game.id]);
  if (!cands.includes(pick)) {
    /*
     * 显卡加速不可用（软件渲染）时默认退回静态图：视频背景每帧都要 CPU 解码 +
     * 软件合成，实测常驻吃掉一个核心。用户自己固定过背景就按固定的来，不再改写。
     */
    const software = Boolean(state.app && state.app.softwareRendering);
    pick = cands.includes('video') && !software ? 'video' : cands[0];
  }
  return pick;
}

export function startView() {
  if (!state.games.length) return homeView();
  const ordered = [...state.games].sort(
    (a, b) =>
      new Date(b.lastPlayed || b.createdAt || 0) - new Date(a.lastPlayed || a.createdAt || 0)
  );
  const selected =
    state.games.find((game) => game.id === state.startGameId) ||
    ordered.find((game) => game.installed) ||
    ordered[0];
  const activeServer = (selected.servers || []).find((server) => server.id === selected.activeServerId);
  // 优先用「去文字」版本作为背景，避免官方图上的标题和我们的游戏名打架
  const cover = selected.startCoverUrl || selected.coverUrl || cssUrl('hxl-art://character.png');
  const coverSrc = cover.replace(/^url\("|"\)$/g, '');
  // 背景候选：静态封面 / 官方动态视频。右上角可切换并固定（vela:pinned-bg）。
  const bgCands = bgCandidatesFor(selected);
  const bgPick = currentBgPick(selected);
  // 降级提示：显卡加速不可用时默认没播视频，得让用户知道为什么、以及怎么切回去
  const bgSoftwareHint =
    Boolean(state.app && state.app.softwareRendering) &&
    bgCands.includes('video') &&
    bgPick !== 'video';
  // 画面指纹：切服务器 / 开合面板时画面没变，就能复用同一层 DOM，
  // 视频既不重载也不跳进度，从根上消掉「先闪静态图」
  const artKey = [selected.id, coverSrc, bgPick === 'video' ? selected.backgroundVideo || '' : ''].join('|');

  // 有背景视频时，视频里也可能烧录了文字，叠加一层文字遮罩带
  const hasVideo = bgPick === 'video' && Boolean(selected.backgroundVideo);
  return `
    <div class="start-screen${selected.builtinKey === 'endfield' ? ' start-screen-endfield' : ''}" style="--start-cover:${cover}">
      <div class="start-art${selected.builtinKey === 'endfield' ? ' start-art-cinema' : ''}${selected.backgroundVideo ? '' : ' start-art-pan'}" data-art-key="${esc(artKey)}" style="background-image:${esc(cssUrl(coverSrc))}">
        <img src="${esc(coverSrc)}" alt="" referrerpolicy="no-referrer" loading="eager" data-cover />
        ${
          hasVideo
            ? `<video src="${esc(selected.backgroundVideo)}" autoplay muted loop playsinline preload="auto" data-start-video></video>`
            : ''
        }
      </div>
      <div class="start-shade"></div>
      ${hasVideo ? '<div class="start-text-veil" aria-hidden="true"></div>' : ''}
      <header class="start-top">
        <!-- 2.4.x：返回键换成「打开导航」——侧栏浮层直接去任何页面，
             回主页走浮层第一项或 Esc，不再单独占一个键。
             「菜单键固定」开着时，展开后这颗键由 body 下的 .start-nav-pin-btn
             在原位置接管（画面被裁掉，这颗按不到），图标是返回箭头。 -->
        <button class="chrome-btn chrome-menu" data-action="toggle-start-nav" title="打开侧栏（Esc 返回主界面）" aria-label="打开侧栏">${icon('menu')}</button>
        <div class="start-brand">
          <img class="start-brand-mark" src="hxl-art://character-face.png" alt="" aria-hidden="true" />
          <div class="start-brand-copy">
            <strong>花筱灵</strong>
            <small>HANABI STAGE</small>
          </div>
        </div>
        ${(() => {
          /*
           * 这个入口以前只在「有多个背景候选」或「有视频」时才渲染，于是官方
           * 素材拉取失败、或用户清过背景缓存之后，按钮会整个消失——看起来像
           * 功能被砍了（2026-11-02 崩坏3 就出现过一次）。入口本身不该依赖素材
           * 状态：没有视频时它至少还要能说明情况、并给一个重新获取的入口。
           */
          const pinnedNow = pinnedBgMap()[selected.id] === bgPick;
          const bgIndex = Math.max(0, bgCands.indexOf(bgPick));
          return `<div class="start-video-tools${state.bgPanelOpen ? ' is-open' : ''}">
          <button class="start-video-toggle start-bg-trigger${pinnedNow ? ' is-pinned' : ''}" data-action="toggle-bg-panel" title="${pinnedNow ? '背景已固定 · 点开调整' : '背景设置'}" aria-label="背景设置" aria-expanded="${state.bgPanelOpen ? 'true' : 'false'}">${pinnedNow ? icon('pin-fill') : icon('image')}</button>
          <div class="start-bg-panel" id="start-bg-panel" ${state.bgPanelOpen ? '' : 'hidden'}>
            ${
              bgCands.length > 1
                ? `<div class="start-bg-switch">
              <button class="start-bg-step" data-action="bg-cycle" data-dir="-1" title="上一个背景" aria-label="上一个背景">${icon('chevron-left')}</button>
              <span class="start-bg-name">背景 ${bgIndex + 1}/${bgCands.length}${pinnedNow ? ' · 已固定' : ''}</span>
              <button class="start-bg-step" data-action="bg-cycle" data-dir="1" title="下一个背景" aria-label="下一个背景">${icon('chevron-right')}</button>
            </div>
            <button class="start-bg-action${pinnedNow ? ' is-pinned' : ''}" data-action="bg-pin">${pinnedNow ? icon('pin-fill') : icon('pin')}<span>${pinnedNow ? '已固定，点击取消' : '固定这个背景'}</span></button>`
                : `<p class="start-bg-hint">当前只有静态主视觉，官方还没给到这款游戏的动态背景素材。网络恢复后可以点下面重新获取。</p>
            <button class="start-bg-action" data-action="refresh-start-art" title="重新从官方接口获取动态背景">${icon('refresh')}<span>重新获取动态背景</span></button>`
            }
            ${
              bgSoftwareHint
                ? `<p class="start-bg-hint">显卡加速在这台机器上不可用，动态背景会持续占用一个 CPU 核心，所以默认用了静态图。想看动态效果可以在上面切到「视频」。</p>`
                : ''
            }
            ${
              hasVideo
                ? `<button class="start-bg-action" data-action="toggle-start-video" title="暂停或播放动态背景">
              <svg class="icon" aria-hidden="true"><use id="start-video-use" href="#i-pause"></use></svg>
              <span>暂停 / 播放动态背景</span>
            </button>
            <button class="start-bg-action" data-action="export-start-video" title="把这个动态背景另存为视频文件">${icon('download')}<span>保存为视频</span></button>
            <button class="start-bg-action" data-action="refresh-start-art" title="重新从官方接口获取这款游戏的动态背景">${icon('refresh')}<span>重新获取动态背景</span></button>`
                : ''
            }
          </div>
        </div>`;
        })()}
        <div class="start-window-controls">
          <button class="chrome-btn" data-action="window-minimize" title="最小化" aria-label="最小化">${icon('minus')}</button>
          <button class="chrome-btn" data-action="window-maximize" title="最大化 / 还原" aria-label="最大化">${icon('maximize')}</button>
          <button class="chrome-btn chrome-close" data-action="window-close" title="关闭" aria-label="关闭">${icon('x')}</button>
        </div>
      </header>
      <div class="start-main">
        <div class="start-sparks" aria-hidden="true">
          <svg viewBox="0 0 260 260">
            <g fill="none" stroke="currentColor">
              <circle cx="130" cy="130" r="52" opacity=".5" />
              <circle cx="130" cy="130" r="88" opacity=".22" />
              <circle cx="130" cy="130" r="126" opacity=".1" />
              <path d="M130 6v248M6 130h248M42 42l176 176M218 42 42 218" opacity=".12" />
              <path d="M130 46c7 45 29 67 74 74-45 7-67 29-74 74-7-45-29-67-74-74 45-7 67-29 74-74Z" opacity=".32" />
            </g>
            <g fill="currentColor">
              <circle cx="130" cy="18" r="2.2" opacity=".8" />
              <circle cx="244" cy="130" r="1.6" opacity=".55" />
              <circle cx="130" cy="244" r="1.4" opacity=".4" />
              <circle cx="16" cy="130" r="1.8" opacity=".5" />
              <circle cx="198" cy="58" r="2.6" opacity=".7" />
              <circle cx="66" cy="198" r="1.8" opacity=".45" />
            </g>
          </svg>
        </div>
        <div class="start-kicker"><span class="line"></span>${esc(activeServer?.name || '未配置服务器')}</div>
        <div class="start-titlebox"><h1>${esc(selected.name)}</h1></div>
        <p class="start-sub">${esc(selected.subtitle || selected.description || '准备好继续了吗？')}</p>
        <div class="start-meta">
          ${selected.version ? `<span>v${esc(selected.version)}</span>` : ''}
          ${activeServer?.path ? `<span>${esc(activeServer.path.split(/[\\/]/).pop())}</span>` : '<span>等待配置客户端</span>'}
        </div>
        <details class="start-notices" open>
          <summary>
            <span>${icon('news')}游戏公告</span>
            <small>${state.noticesGameId === selected.id && state.notices.length ? `${state.notices.length} 条` : state.noticesLoading && state.noticesGameId === selected.id ? '加载中…' : '展开'}</small>
            ${icon('chevron-down', 'start-notices-chevron')}
          </summary>
          <div class="start-notice-list">
            ${
              state.noticesGameId === selected.id && state.notices.length
                ? state.notices
                    .slice(0, 4)
                    .map(
                      (notice) => `
                      <button class="start-notice" data-action="open-external" data-url="${esc(notice.link)}">
                        <span>${esc(notice.title)}</span>
                        <small>${esc(noticeMeta(notice))}</small>
                      </button>`
                    )
                    .join('')
                : state.noticesLoading && state.noticesGameId === selected.id
                  ? '<p class="start-notice-empty">正在读取官方公告…</p>'
                  : '<p class="start-notice-empty">暂无公告，或这个渠道没有开放公告接口。</p>'
            }
          </div>
        </details>
      </div>
      <div class="start-games">
        <div class="start-games-head">
          <strong>${icon('chevron-down', 'start-games-chevron')}选择游戏</strong>
          <span class="start-games-mini-slot" id="start-mini-slot" aria-hidden="true"></span>
          <span>${state.games.length} 款 · 悬停展开</span>
        </div>
        <div class="start-game-rail">
          <button class="start-game-nav is-prev" type="button" tabindex="-1" aria-label="往前翻游戏">${icon('chevron-down', 'start-games-nav-icon')}</button>
          <div class="start-game-list">
          ${ordered
            .map((game) => {
              /*
               * 状态点必须三种状态都给全：老代码只在「运行中 / 已安装」时挂 class，
               * 新加进来还没配客户端的游戏就是一颗没样式的裸元素，看着像没画出来。
               * 现在 运行中 / 已就绪 / 未配置 各有一档，鼠标悬停也能读到文字。
               */
              const dot = game.running
                ? { cls: 'is-running', text: '运行中' }
                : game.installed
                  ? { cls: 'is-ready', text: '已就绪' }
                  : { cls: 'is-missing', text: game.builtin ? '未检测到安装' : '未配置启动程序' };
              return `
              <button class="start-game-thumb ${game.id === selected.id ? 'active' : ''}" data-action="start-select" data-id="${esc(game.id)}" title="${esc(`${game.name} · ${dot.text}`)}">
                <span class="start-game-media">
                  ${(game.startCoverUrl || game.coverUrl) ? `<img src="${esc(game.startCoverUrl || game.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover />` : `<span class="start-game-initial">${esc(initial(game.name))}</span>`}
                </span>
                <span class="start-game-copy">
                  <strong>${esc(game.name)}</strong>
                  ${game.running ? '<small>运行中</small>' : ''}
                </span>
                <span class="start-game-state ${dot.cls}" aria-label="${esc(dot.text)}"></span>
              </button>`;
            })
            .join('')}
          </div>
          <button class="start-game-nav is-next" type="button" tabindex="-1" aria-label="往后翻游戏">${icon('chevron-down', 'start-games-nav-icon')}</button>
        </div>
      </div>
      <button class="start-menu-scrim" data-action="start-server-menu" aria-label="关闭服务器选择"></button>
      ${startServerPanel(selected)}
    </div>`;
}

/**
 * 启动页的服务器选择器：只保留「当前服务器」一行，点开才展开完整列表。
 * 列表里点某个服 = 只切换（不启动游戏）；要进游戏用 dock 底部的「开始游戏」。
 * 切换、检测、硬链接、管理都在弹层里完成。
 */
/* 服务器面板是纯 DOM 开合，离开/切换时要主动把类名摘掉，否则下次进来是展开态。 */
export function closeStartServerMenu() {
  state.startServerMenu = false;
  document.querySelector('.start-dock')?.classList.remove('is-menu-open');
  document.querySelector('.start-screen')?.classList.remove('dock-open');
}

/**
 * 服务器列表按 group 分组渲染（2.4.0 合并自对方分支）。
 * 明日方舟的国际服是 Yostar 发行的一组区域服（EN / JP / KR），
 * 它们平铺在一起会和「官服 / B服」混成六个平级条目，看不出层级关系。
 * 这里把同组的收进一个小标题下面，其余条目照原样平铺。
 */
export function groupServersForDisplay(servers) {
  const GROUP_LABELS = { global: '国际服 · 选择区域' };
  const groups = [];
  const seen = new Map();
  for (const server of servers) {
    const key = server.group || '';
    if (!key) {
      groups.push({ key: 'solo-' + server.id, label: '', items: [server] });
      continue;
    }
    if (!seen.has(key)) {
      const entry = { key, label: GROUP_LABELS[key] || key, items: [] };
      seen.set(key, entry);
      groups.push(entry);
    }
    seen.get(key).items.push(server);
  }
  return groups;
}

/*
 * 任务态的唯一入口：启动页 dock 最上面那一块内联进度面板。
 *
 * 用户 2026-11-11 的原话：「我的意思是，都统一用面板」「面板就不能做到在开始游戏的
 * 按钮的上方吗？」「然后那个面板，也是个按钮，点开就是你本来就有的那个详情的过程窗口嘛」。
 *
 * 所以这里只留一个空的挂载点，内容由 app.js 的 updateTaskPanel() 写进来：
 *   · 下载 / 硬链接生成 / 更新 / 渠道包 —— 各自有现成的详情弹窗，点这块就把它叫出来；
 *   · 没任务在跑时这块是空的（CSS :empty 收成 0 高度），按钮位置不会因此往下挪。
 *
 * 为什么不在渲染时就算好内容：进度事件每秒几十次，整页重绘会把背景 <video> 重启，
 * 表现为切界面闪一下静态图。留挂载点就只改这一个节点。
 */
export function startDockTaskPanel(game) {
  return `<div class="start-dock-task-host" id="start-dock-task-host" data-game="${esc(game.id)}"></div>`;
}

/**
 * 启动页 dock 的主按钮区。
 * 已安装：单个「开始游戏」，行为一字不变。
 * 未安装的内置游戏：换成【下载游戏】+【自动检测】+【路径选择】三个动作 ——
 *   - 下载游戏：米哈游三游 / 崩坏3官服 / 终末地 / 明日方舟官服走官方渠道一键下载；
 *     异环没有公开下载接口，点开弹窗会如实说明并附官网入口；
 *   - 自动检测：复用 games:detect，扫注册表和常见目录找已装好的客户端；
 *   - 路径选择：手动指定启动程序（复用服务器编辑弹窗）。
 * 非内置游戏保持原来的「配置游戏」。
 */
export function startDockDownloadActions(game) {
  if (game.installed) {
    // 有官方更新时主按钮让位给「更新游戏」，更新完自动变回「开始游戏」。
    // 状态来自 server.predownload（后台自动检测落盘），update = 本地落后正式版。
    /* 按游戏取更新状态：多款游戏可以同时更新，只看自己这条 */
    const updating = typeof gameUpdateOf === 'function' ? gameUpdateOf(game.id) : null;
    if (updating) {
      /*
       * 更新中：主按钮只留一句禁用状态的「更新中…」。
       *
       * 以前这里还有一根进度条（靠 --update-progress 变量驱动）+ 一行跟着进度变的
       * 文字，那是在「上方还没有统一面板」的时候唯一的进度出口。现在进度已经完整
       * 显示在按钮正上方那块面板里（百分比 / 覆盖率 / 速度 / 剩余时间都有），
       * 按钮再画一遍就是同一件事说两遍，用户点名要简化掉。
       */
      return `<button class="start-dock-play is-updating" disabled title="正在更新，完成后自动变回开始游戏">
          ${icon('refresh', 'sm')}
          <span class="start-dock-update-label">更新中…</span>
        </button>`;
    }
    // 启动中（还没真正拉起）：禁用按钮，防止在 await launch 期间重复点击。
    // 游戏真正 running 后 onState 会清掉 launchingGames，这里随即切成运行中计时态。
    if (Array.isArray(state.launchingGames) && state.launchingGames.includes(game.id)) {
      return `<button class="start-dock-play is-launching" disabled title="正在启动游戏，拉起后自动切换为运行计时">
          ${icon('play')}
          <span class="start-dock-update-label">启动中…</span>
        </button>`;
    }
    const servers = game.servers || [];
    const server = servers.find((item) => item.active) || servers[0];
    const info = predownloadInfo(server);
    if (info && info.state === 'update') {
      const target = String(info.latestVersion || info.targetVersion || '');
      /*
       * 异环只覆盖 NTELauncher 那部分资源，游戏本体不在这套清单里（本体走官方
       * 启动器的 Patcher）。写成「更新游戏」会让人以为点了就能把游戏升上去，
       * 结果版本没变，还以为是更新失败。
       */
      const launcherOnly = String(info.scope || '') === 'launcher';
      /*
       * 异环本体有正式更新（scope='official'）：这块我们一行都下不了 ——
       * 资源走登录态换的腾讯云 STS + PatcherXML0 私有加密清单 + .sig 验签。
       * 按钮只能把人送到官方启动页，绝不能接 start-update-game（那会调我们
       * 自己的下载器，异环本体走不通，点了只会报错）。
       */
      if (info.officialOnly) {
        const officialLabel = target ? `更新到 ${target}` : '去官方更新';
        return `<button class="start-dock-play is-update" data-action="open-nte-update" data-id="${esc(game.id)}" title="异环本体只能由官方启动器更新，点这里打开官方启动页">
          ${icon('download')}
          <span class="start-dock-update-label">${esc(officialLabel)}</span>
        </button>`;
      }
      const label = launcherOnly ? '更新启动器' : '更新游戏';
      const hint = launcherOnly
        ? '只更新异环的启动器资源，游戏本体请打开官方启动器更新'
        : target
          ? `下载并更新到 ${esc(target)}`
          : '下载并应用官方更新';
      return `<button class="start-dock-play is-update" data-action="start-update-game" data-id="${esc(game.id)}" title="${hint}">
          ${icon('download')}
          <span class="start-dock-update-label">${label}</span>
        </button>`;
    }
    if (game.builtinKey === 'silverpalace' && game.silverLauncherReady === false) {
      const channel = String(game.silverLauncherChannel || 'official');
      const label = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
      return `<div class="start-dock-dl-row">
        <button class="start-dock-play" data-action="pick-silver-launcher-start" data-id="${esc(game.id)}" data-channel="${esc(channel)}"
          title="没有找到${esc(label)}官方启动器。请选择版本目录里的 SilverPalaceLauncher${channel === 'global' ? 'Global' : 'CN'}.exe">
          ${icon('folder')}
          <span>定位官方启动器</span>
        </button>
        <button class="start-dock-secondary" data-action="silver-installer" data-game="${esc(game.id)}" data-server="${esc((server && server.id) || '')}"
          title="下载${esc(label)}官方安装包；安装后再回来定位">
          ${icon('download')}
          <span>下载安装包</span>
        </button>
      </div>`;
    }
    if (game.builtinKey === 'azurpromilia' && game.azurLauncherReady === false) {
      const channel = String(game.azurLauncherChannel || server?.channel || 'official').toLowerCase();
      const label = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
      const hint = '官服 / B服 / 国际服可共用任意一个官方 launcher.exe，启动前会自动写入当前渠道的 app_config.dat';
      return `<div class="start-dock-dl-row">
        <button class="start-dock-play" data-action="pick-azur-launcher-start" data-id="${esc(game.id)}" data-channel="${esc(channel)}"
          title="没有找到可用的${esc(label)}官方启动器。请选择官方启动器目录中的 launcher.exe。${esc(hint)}">
          ${icon('folder')}
          <span>定位官方启动器</span>
        </button>
        <button class="start-dock-secondary" data-action="open-external" data-url="https://azurpromilia.manjuu.com/"
          title="打开蓝色星原官网下载官方启动器；任意渠道的启动器都可以">
          ${icon('download')}
          <span>下载启动器</span>
        </button>
      </div>`;
    }
    const startButtons = game.builtinKey === 'azurpromilia'
      ? `<button class="start-dock-play" data-action="start-selected" data-id="${esc(game.id)}">
        ${icon('play')}
        <span>开始游戏</span>
      </button>
      <button class="start-dock-secondary start-dock-hosted" data-action="start-hosted" data-id="${esc(game.id)}"
        title="由官方启动器拉起，账号登录态由官方交接；需要本机装有蓝色星原官方启动器">
        ${icon('refresh', 'sm')}
        <span>启动器托管启动</span>
        <small>保持登录态</small>
      </button>`
      : `<button class="start-dock-play" data-action="start-selected" data-id="${esc(game.id)}">
        ${icon('play')}
        <span>开始游戏</span>
      </button>`;
    return startButtons;
  }
  if (!game.builtin) {
    return `<button class="start-dock-play" data-action="edit-game" data-id="${esc(game.id)}">
        ${icon('wrench')}
        <span>配置游戏</span>
      </button>`;
  }
  return `<div class="start-dock-dl-row">
      <button class="start-dock-play" data-action="download-game" data-id="${esc(game.id)}" title="从官方渠道下载并安装">
        ${icon('download')}
        <span>下载游戏</span>
      </button>
      <button class="start-dock-secondary" data-action="detect-game" data-id="${esc(game.id)}" title="扫描注册表和常见安装目录，找已经装好的客户端">
        ${icon('refresh')}
        <span>自动检测</span>
      </button>
      <button class="start-dock-secondary" data-action="start-pick-path" data-id="${esc(game.id)}" title="手动指定客户端启动程序">
        ${icon('folder')}
        <span>路径选择</span>
      </button>
    </div>`;
}

/*
 * 渲染后端的三段式短标签。
 * 弹窗里用完整名（「跟随游戏默认」/「DirectX 12」），dock 只有 296～424px 宽，
 * 三段并排必须压成 2～4 个字，否则换行或截断。
 */
export const RENDER_API_SHORT = { default: '默认', dx11: 'DX11', dx12: 'DX12' };

/**
 * 启动页「开始游戏」正下方的渲染后端快捷开关（2026-11-05 用户要求）。
 *
 * 原来这个开关只活在「编辑游戏」表单里，要找到它得先点游戏卡片进弹窗 ——
 * 用户实际根本不会去那儿翻。开关挪到主按钮下面，点一下就切，不必再进表单。
 *
 * 以 RENDER_API_SUPPORT 为唯一判据，表里有谁就给谁渲染（表定义在 views/modals.js
 * 的 RENDER_API_SUPPORT，这里只是读取）：原神 / 星铁 / 绝区零 / 终末地 / 异环 / 鸣潮
 * 六款，崩坏3 与明日方舟实测没有 D3D12 后端或压根不是 3D 渲染，表里没有就整行不出现，
 * 免得切了没反应还以为开关坏了。
 *
 * 另外两种情况也不显示：
 *   · 没装（这时候 dock 上是「下载游戏」那一排，参数改了也没对象可启动）；
 *   · 正在运行（参数只在启动那一刻生效，运行中摆个开关只会让人以为能热切）。
 */
export function startDockRenderApi(game) {
  const key = game && game.builtinKey ? String(game.builtinKey) : '';
  const entry = RENDER_API_SUPPORT[key];
  if (!entry || !game.installed || game.running) return '';
  const modes = entry.modes;
  // 存档来自老版本或手改过 json 时可能是脏值，一律按「默认」高亮
  const current = modes.includes(game.renderApi) ? game.renderApi : 'default';
  const seg = modes
    .map((mode) => {
      const on = mode === current;
      const title =
        mode === 'default'
          ? '交给游戏自己挑（通常就是 DX11），不传任何参数'
          : `强制用 DirectX ${mode === 'dx12' ? 12 : 11} 启动，下次启动生效`;
      return `<button class="start-dock-gfx-btn${on ? ' is-on' : ''}" data-action="start-render-api" data-id="${esc(game.id)}" data-mode="${esc(mode)}" title="${esc(title)}" aria-pressed="${on ? 'true' : 'false'}">${esc(RENDER_API_SHORT[mode] || mode)}</button>`;
    })
    .join('');
  return `<div class="start-dock-gfx">
      <span class="start-dock-gfx-label">渲染后端</span>
      <span class="start-dock-gfx-seg" role="group" aria-label="渲染后端">${seg}</span>
    </div>`;
}

export function startServerPanel(game) {
  const servers = game.servers || [];
  const active =
    servers.find((server) => server.id === game.activeServerId) || servers[0] || null;
  const status = active ? serverState(active) : null;
  const fileName = active && active.path ? active.path.split(/[\\/]/).pop() : '';
  const activeBlock = active ? serverBlockHint(active) : null;
  // 「x / y 可用」只数真的能直接启动的：终末地那些「能切但独立运行时还没生成」的
  // 行（needRuntime）不算，否则这一行永远写着全绿满额。
  const ready = servers.filter((server) => server.exists && !server.incomplete && !server.needsRuntime).length;
  const open = Boolean(state.startServerMenu);

  const itemMarkup = (server) => {
    const state_ = serverState(server);
    const file = server.path ? server.path.split(/[\\/]/).pop() : '';
    const tag = serverChannelTag(game, server);
    const block = serverBlockHint(server);
    // 右边这枚小标签是「一眼看出状态」的那一眼；就绪态不写字（点已经是绿的），
    // 留白比「已就绪」三个字更干净，也能把宽度让给渠道和文件名
    const badge = server.active ? '当前' : state_.label;
    // 2.4.5：下拉行不再显示 exe 文件名——只有「没有文件」时才写短状态
    // （未选 exe / 告警块），有文件的行只留 渠道 tag，行高更矮
    const sub = file ? '' : (block ? block.short : '') || '';
    // 没装好的行点下去不是「切过去」，而是问「怎么把它补上」（硬链接 / 选路径 / 扫描）
    // 终末地「能切但独立运行时还没生成」的行也算没装好：点下去要弹那个面板，
    // 而不是直接切服自愈。
    const usable = server.exists && !server.incomplete && !server.needsRuntime;
    return `
        <button class="start-server-item ${server.active ? 'is-active' : ''} ${
          usable ? '' : 'is-unavailable'
        } ${block ? 'is-broken sw-srv-unusable' : ''}"
          role="option" aria-selected="${server.active ? 'true' : 'false'}"
          data-action="${usable ? 'start-server-pick' : 'start-server-setup'}" data-game="${esc(game.id)}" data-server="${esc(server.id)}"
          title="${esc(block ? `${server.name} · ${block.text}` : server.path || server.packPath || server.name)}">
          <span class="start-server-item-dot ${state_.cls}"></span>
          <span class="start-server-item-copy">
            <strong>${esc(server.name)}${
              // 渠道跟在名字后面同一行：文件名会被截断，渠道不能跟着一起消失
              tag ? `<em class="sw-srv-tag">${esc(tag)}</em>` : ''
            }</strong>
            ${sub ? `<small>${esc(sub)}</small>` : ''}
          </span>
          ${badge ? `<em class="sw-srv-state ${state_.cls}">${esc(badge)}</em>` : ''}
          ${server.active ? `<span class="start-server-item-tick">${icon('check')}</span>` : ''}
          <span class="start-server-item-go" aria-hidden="true">${icon('chevron-right', 'xs')}</span>
        </button>`;
  };

  /*
   * 2.4.0 合并自对方分支：服务器列表按 group 分组渲染。
   * 明日方舟的国际服是 Yostar 发行的一组区域服（EN / JP / KR），
   * 它们平铺在一起会和「官服 / B服」混成六个平级条目，看不出层级关系。
   * 这里把同组的收进一个小标题下面，其余条目照原样平铺。
   */
  const items = groupServersForDisplay(servers)
    .map((group) => {
      const body = group.items.map(itemMarkup).join('');
      if (!group.label) return body;
      return `<div class="start-server-group">
          <div class="start-server-group-label">${esc(group.label)}</div>
          ${body}
        </div>`;
    })
    .join('');

  /*
   * 下拉里的「服务器列表」和「动作区」必须是两个兄弟节点。
   * 之前动作区用 position:sticky;bottom:0 钉在滚动区底部，实测直接把服务器行盖住了
   * （官服那行带告警块、比较高，B服/国际服被压在动作区下面，既看不见也点不到）。
   * 现在列表自己滚（.sw-srv-list），动作区在文档流里占固定高度。
   */
  return `
    <div class="start-dock${open ? ' is-menu-open' : ''}" style="background:#121016;border-radius:18px">
      <span class="start-dock-crest" aria-hidden="true"><img src="hxl-art://char-portrait.png" alt="" draggable="false" /></span>
      <span class="start-dock-charm" aria-hidden="true"><img src="hxl-art://charm-dock.png" alt="" draggable="false" /></span>
      <span class="start-dock-sparks" aria-hidden="true"><i></i><i></i><i></i></span>
      <div class="start-server-anchor">
        <div class="start-dock-server-head">
          <span class="start-dock-label">服务器 <em>${ready} / ${servers.length} 可用</em></span>
        </div>
        <button class="start-server-pick" data-action="start-server-menu" aria-expanded="${open ? 'true' : 'false'}" title="展开服务器列表">
          <span class="start-server-pick-dot ${status ? status.cls : 'missing'}"></span>
          <span class="start-server-pick-copy">
            <strong>${esc(active ? active.name : '未配置服务器')}</strong>
            <small>${
              activeBlock
                ? `<span class="sw-srv-pick-bad">${esc(activeBlock.short)}</span>`
                : `${
                    active && serverChannelTag(game, active)
                      ? `<em class="sw-srv-tag">${esc(serverChannelTag(game, active))}</em>`
                      : ''
                  }${fileName ? '' : esc(status ? status.label : '还没有可用客户端')}`
            }</small>
          </span>
          <span class="start-server-pick-caret">${icon('chevron-down')}</span>
        </button>
        <div class="start-server-menu" role="listbox" aria-label="服务器列表">
              <div class="sw-srv-actions">
                ${
                  // 全都认出来了就没必要再「重新扫描」——那个按钮只在还没找全的时候才有用
                  ready < servers.length
                    ? `<button class="sw-srv-action" data-action="start-detect" data-game="${esc(game.id)}" title="刚装完游戏或挪过文件夹时，让启动器重新找一遍">
                  <span class="sw-srv-action-icon">${icon('refresh')}</span>
                  <span class="sw-srv-action-copy"><strong>重新扫描</strong></span>
                </button>`
                    : ''
                }
                <button class="sw-srv-action" data-action="start-server-manage" data-game="${esc(game.id)}" title="切换、重建、编辑 exe 路径、硬链接去重都在这里">
                  <span class="sw-srv-action-icon">${icon('settings')}</span>
                  <span class="sw-srv-action-copy"><strong>服务器管理</strong></span>
                </button>
                ${
                  /*
                   * 终末地的「官方启动器路径」放在这里，和上面两个按钮同一排。
                   *
                   * 以前它只挂在「设置 → 行为」里，用户要配它得先离开启动页、进设置、
                   * 翻到那一行 —— 而它其实是「这个游戏的启动方式」的一部分，跟服务器
                   * 管理是一类东西：都在答「怎么把这个游戏拉起来」。放到启动页这一排，
                   * 用户不用去别处找。
                   *
                   * 非终末地不显示：官方托管只有终末地走这条链路。
                   */
                  game.builtinKey === 'endfield'
                    ? (() => {
                        const officialExe = String((state.settings || {}).endfieldOfficialGamesExe || '').trim();
                        const shortName = officialExe ? officialExe.split(/[\\/]/).pop() : '自动搜索';
                        return `<button class="sw-srv-action" data-action="start-pick-official-games" data-game="${esc(game.id)}"
                          title="${esc(officialExe || '自动搜索鹰角官方启动器（Games.exe）的位置；点这里可以手动指定')}">
                          <span class="sw-srv-action-icon">${icon(officialExe ? 'check' : 'search')}</span>
                          <span class="sw-srv-action-copy"><strong>官方启动器</strong><small>${esc(shortName)}</small></span>
                        </button>`;
                      })()
                    : game.builtinKey === 'azurpromilia'
                    ? (() => {
                        /* 蓝色星原同样必须走官方启动器（游戏校验父进程），也给一个入口 */
                        const officialExe = String((state.settings || {}).azurLauncherExe || '').trim();
                        const officialReady = game.azurLauncherReady === true;
                        const shortName = officialExe ? officialExe.split(/[\\/]/).pop() : (officialReady ? '自动搜索' : '未找到');
                        return `<button class="sw-srv-action" data-action="pick-azur-launcher" data-game="${esc(game.id)}"
                          title="${esc(officialExe || (officialReady ? '已找到官方启动器；点这里可以手动指定' : '未找到官方启动器，点这里定位 launcher.exe；任意渠道的启动器都可以'))}">
                          <span class="sw-srv-action-icon">${icon(officialReady || officialExe ? 'check' : 'search')}</span>
                          <span class="sw-srv-action-copy"><strong>官方启动器</strong><small>${esc(shortName)}</small></span>
                        </button>`;
                      })()
                    : ''
                }
              </div>
              <div class="sw-srv-list">${items || '<p class="start-server-empty">还没有服务器</p>'}</div>
        </div>
      </div>
      ${
        game.running
          ? `<div class="start-dock-running">
              <span class="start-dock-running-dot"></span>
              <span class="start-dock-running-copy">
                <strong>正在运行</strong>
                <small id="start-run-timer" data-since="${esc(String(game.runningSince || 0))}">00:00</small>
              </span>
              <button class="start-dock-stop" data-action="stop-game" data-id="${esc(game.id)}" title="结束游戏进程" aria-label="结束游戏进程">${icon('stop')}</button>
            </div>`
          : `${startDockTaskPanel(game)}${startDockPredownload(game)}${startDockDownloadActions(game)}${startDockRenderApi(game)}`
      }
    </div>`;
}

/** 完整的服务器管理面板：复用 servers 页的每一行操作。 */
export function openStartServerManager(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  if (!game) return;
  const servers = game.servers || [];
  openModal(`
    <div class="modal-backdrop" data-backdrop>
      <div class="modal modal-servers" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div class="ms-head">
            <h2>服务器 · ${esc(game.name)}</h2>
            <span class="ms-count"><strong>${servers.filter((server) => server.exists && !server.incomplete).length}</strong> 可用 · <strong>${servers.filter((server) => !server.exists || server.incomplete).length}</strong> 待处理</span>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          ${
            game.builtinKey === 'neverness'
              ? nteChannelMarkup(game, servers.find((item) => item.active) || servers[0])
              : ''
          }
          <div class="server-list" id="server-manager-list" data-game="${esc(game.id)}">${servers.map((server) => serverRow(game, server)).join('') || '<p class="gacha-empty-line">还没有服务器</p>'}</div>
          <div class="server-progress-slot" id="server-progress-slot" hidden></div>
        </div>
        <div class="modal-foot ms-foot">
          <div class="ms-actions">
            <button class="btn btn-ghost btn-sm" data-action="start-detect" data-game="${esc(game.id)}" title="重新扫描安装目录，找已经装好的客户端">${icon('refresh')}重新扫描</button>
            <button class="btn btn-ghost btn-sm" data-action="start-link" data-game="${esc(game.id)}" title="两个客户端里完全相同的文件只留一份，省下重复占的空间">${icon('link')}硬链接去重</button>
            <button class="btn btn-ghost btn-sm" data-action="start-server-guide" data-game="${esc(game.id)}" title="切换服务器会做什么、需要你准备什么">${icon('alert')}切换说明</button>
            ${game.builtin ? '' : `<button class="btn btn-ghost btn-sm" data-action="add-server" data-game="${esc(game.id)}">${icon('plus')}添加服务器</button>`}
          </div>
          <button class="btn btn-primary btn-sm" data-action="start-server-done" data-game="${esc(game.id)}">完成</button>
        </div>
      </div>
    </div>
  `);
  // 渠道和预下载状态都是外部读来的，弹窗建好后再补，不阻塞打开
  if (game.builtinKey === 'neverness') refreshNtePanel();
  autoCheckPredownload(game);
}

/* ------------------------------------------------------------------ */
/* 切换服务器的第一次引导                                              */
/* ------------------------------------------------------------------ */

/**
 * 没装过的那个服，点它先问一句「怎么补上这份客户端」。
 *
 * 原来的行为是一步到位：官方渠道直接进硬链接安装，其它渠道直接开「选路径」。
 * 问题是用户手里到底是「已经装了、只是没告诉启动器」还是「根本还没下」，
 * 启动器猜不出来 —— 猜错就是白等一个几十分钟的安装，或者对着文件选择框发愣。
 *
 * 三条路摊开写清楚代价：硬链接最省空间（但要有源）、选路径最快（已经装好了）、
 * 自动扫描不用记路径。选完才真正进各自动作，弹窗自己先关掉。
 */
export function openServerSetupDialog(gameId, serverId) {
  const game = state.games.find((item) => item.id === gameId);
  const server = game && (game.servers || []).find((item) => item.id === serverId);
  if (!game || !server) return;
  /*
   * 能当硬链接源的：别的渠道、文件真的还在。
   *
   * 2026-11-16 用户定规则（原话）：「这些硬链接，都可以互相为源，只要有一个服是全的，
   * 就可以随便硬链接别的服和官服」。以前这里排掉了 `global`，等于认定国际服永远不能
   * 当源 —— 那是我按「鸣潮国际服和国服差异 98%」的经验推的，推错了：复用率低不等于
   * 不能当源。buildCrossRuntime / prepareSophon 都是「按清单逐文件比 hash，相同才链接」，
   * 拿差异大的服当源最多是复用少、仍要从 CDN 下，结果依然正确。
   * 所以这里只留「这个服自己是不是完整客户端」这一条判据。
   */
  const bases = (game.servers || []).filter(
    (item) =>
      item.id !== server.id && item.exists && !item.incomplete && item.channel !== server.channel
  );
  const canLink = bases.length > 0;
  const baseNames = bases.map((item) => item.name).join(' / ');
  /*
   * 能不能「硬链接生成一份」：一律读后端算好的 server.caps.link。
   *
   * 2026-11-16 用户把规则一次说清：「原神是全都可以硬链接的，星铁也是全都可以，
   * 绝区零也是全都可以，崩坏三…应该也是全都可以的，终末地也是全都可以，
   * 明日方舟是官服B服可以硬链接，然后国际服的三个可以硬链接，鸣潮官服B服wegame
   * 都可以硬链接」。这张表统一放在 electron/game-channels.js，由 publicGame 挂到
   * 每个 server 上 —— 前端不再自己维护一份，避免「后端支持、界面没入口」。
   *
   * 以前的写法是按引擎手抄一份渠道数组（原神只放 global、星铁绝区零漏掉、
   * 鸣潮只放两个服），每次渠道有变化都要改这里，改漏就是用户看到的
   * 「这个服的按钮怎么没了」。server.caps 缺失时（老渲染层缓存）退回 true，
   * 宁可多显示一个入口，也不要让功能凭空消失。
   */
  const canLinkByEngine = server.caps ? server.caps.link === true : true;
  /* 只要引擎支持就显示「硬链接生成一份」，无源时置灰（canLink=false 走 disabled），
   * 不再整个隐藏 —— 用户反馈「别的服没有硬链接可以切换，为啥全亮着」：亮着但点了
   * 没用比置灰更迷惑，置灰并说明原因才对。 */
  const showLink = canLinkByEngine;
  /* 下载引擎表与 modals.js 的 DOWNLOAD_GAME_ENGINES 同源：
   * 有引擎的游戏可以直接进一键下载弹窗（真下载，不是 UI 摆设）。
   * 渠道是否能下再看 server.caps.download（崩坏3 官服 / 国际服有官方清单）。 */
  const DOWNLOAD_SETUP_ENGINES = {
    genshin: 'sophon',
    starrail: 'sophon',
    zzz: 'sophon',
    bh3: 'sophon',
    endfield: 'endfield',
    arknights: 'endfield',
    // 鸣潮：库洛官方 bundle 清单引擎（官服/B服/国际服都支持）。这里只判 truthy，
    // 真正的引擎分发在 modals.js 的 DOWNLOAD_GAME_ENGINES 里。
    wutheringwaves: 'kuro',
  };
  const canDownload =
    Boolean(DOWNLOAD_SETUP_ENGINES[game.builtinKey]) &&
    (server.caps ? server.caps.download === true : true);
  openModal(
    `<div class="modal-backdrop" data-backdrop>
      <div class="modal narrow modal-setup" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>${esc(server.name)}</h2>
            <p>${esc(game.name)} · 这个服还没有能启动的客户端</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <ul class="setup-pick">
            ${
              showLink
                ? `<li>
              <button class="setup-opt" data-setup="link" ${canLink ? '' : 'disabled'}>
                <span class="setup-opt-icon">${icon('link')}</span>
                <span class="setup-opt-copy">
                  <strong>硬链接生成一份</strong>
                  <small>${
                    canLink
                      ? `以「${esc(baseNames)}」为源，一样的文件直接复用，只下差异部分${
                          game.builtinKey === 'endfield' && server.channel === 'global'
                            ? '；国际服语音包与官服不通用，首次切过去要重下语音（官方清单按渠道校验，官服的复用不了）'
                            : ''
                        }`
                      : '本机还没有别的渠道客户端可以当源'
                  }</small>
                </span>
                <span class="setup-opt-go">${icon('chevron-right')}</span>
              </button>
            </li>`
                : ''
            }
            <li>
              <button class="setup-opt" data-setup="download" ${canDownload ? '' : 'disabled'}>
                <span class="setup-opt-icon">${icon('download')}</span>
                <span class="setup-opt-copy">
                  <strong>下载游戏</strong>
                  <small>${
                    canDownload
                      ? '直接从官方源下载这个服的完整客户端，进度在开始游戏上方那块面板里看'
                      : '这个游戏还没有接入一键下载'
                  }</small>
                </span>
                <span class="setup-opt-go">${icon('chevron-right')}</span>
              </button>
            </li>
            <li>
              <button class="setup-opt" data-setup="path">
                <span class="setup-opt-icon">${icon('folder-open')}</span>
                <span class="setup-opt-copy">
                  <strong>选择已经装好的客户端</strong>
                  <small>${esc(server.name)} 其实装过了，手动指到它的 exe</small>
                </span>
                <span class="setup-opt-go">${icon('chevron-right')}</span>
              </button>
            </li>
            <li>
              <button class="setup-opt" data-setup="scan">
                <span class="setup-opt-icon">${icon('refresh')}</span>
                <span class="setup-opt-copy">
                  <strong>自动扫描一遍</strong>
                  <small>在常见安装目录里找 ${esc(server.name)} 的客户端</small>
                </span>
                <span class="setup-opt-go">${icon('chevron-right')}</span>
              </button>
            </li>
            ${
              // WeGame 转换：只对鸣潮显示
              game.builtinKey === 'wutheringwaves'
                ? `<li>
              <button class="setup-opt" data-setup="wegame">
                <span class="setup-opt-icon">${icon('link')}</span>
                <span class="setup-opt-copy">
                  <strong>转换为 WeGame 版</strong>
                  <small>把已装好的官方版硬链接进 WeGame 的下载目录，WeGame 里补齐渠道件就能启动（不用重下 80G）</small>
                </span>
                <span class="setup-opt-go">${icon('chevron-right')}</span>
              </button>
            </li>`
                : ''
            }
          </ul>
        </div>
      </div>
    </div>`
  );
  dom.modalRoot.querySelectorAll('[data-setup]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const choice = btn.dataset.setup;
      closeModal();
      if (choice === 'link') {
        /*
         * 鸣潮不再走「直接 activate + 一条 toast」那条特判。
         *
         * 以前鸣潮在这一步是特例：点了只有一句「正在生成…」的 toast，然后几十秒
         * 什么反馈都没有，也没有空间估算、没有分阶段进度，面板也不会自己收起
         * （、
         * 「硬链接完成，内联面板不会自己收起来吗？」）。
         *
         * 现在和终末地 / 明日方舟 / 米哈游三游走同一套：openSophonModal 里
         * 有目标版本、可复用上限、目标盘剩余、空间判断、目标目录选择、
         * 五段阶段条与字节进度，完成后那一屏自己写回并收起。
         * 后端 servers:prepare-sophon 按引擎分发到 prepareKuroRuntimeJob。
         */
        openSophonModal(gameId, serverId, 'prepare');
        return;
      }
      if (choice === 'download') {
        // 真下载：复用一键下载弹窗（渠道选择 / 估算 / 进度 / 暂停全都在里面），
        // 关掉本弹窗交给它接管；不支持引擎的游戏按钮本来就是灰的。
        openGameDownloadModal(gameId);
        return;
      }
      if (choice === 'path') {
        openServerModal(gameId, serverId);
        return;
      }
      if (choice === 'wegame') {
        // WeGame 转换向导（检测 WeGame 目录 / 硬链接 / 教程提示都在这个弹窗里）
        if (typeof openWeGameConvertModal === 'function') {
          openWeGameConvertModal(gameId);
        } else {
          toast('WeGame 转换组件没有加载出来', 'error');
        }
        return;
      }
      const result =
        typeof api.games?.detectServer === 'function'
          ? await api.games.detectServer(gameId, serverId)
          : await api.games.detect(gameId);
      if (result && result.ok) {
        toast(`${server.name} 已找到，路径已填好`, 'success');
      } else {
        toast((result && result.error) || '没找到这个服的客户端，可以手动选路径', 'info');
      }
    });
  });
}


export const SERVER_SWITCH_GUIDE_KEY = 'vela:server-switch-guide';

/** 切换说明的每一条：都是「换之前要知道的」，一句一件事。 */
/* 三步讲清「怎么换」：顺序就是用户真正要做的顺序，别的都算补充说明 */
export const SERVER_SWITCH_GUIDE_STEPS = [
  {
    title: '先把游戏关掉',
    text: '开着的时候切换会被拦下来：客户端文件正被占用，切过去也起不来。',
  },
  {
    title: '点一下要换到的服务器',
    text: '只列已经装好的。灰掉的那些点进去是去做准备，不会开始下载。',
  },
  {
    title: '看到「当前」跳过去就好了',
    text: '再点开始游戏，启动的就是它的客户端。第一次进游戏要重新登录。',
  },
];

/* 容易误会的事：三条，一条一句，扫一眼能看完。
   渠道包原本分「要不要下」和「删了怎么办」两条，两个游戏都一样，合成一条讲完。 */
export const SERVER_SWITCH_GUIDE_POINTS = [
  '各渠道的账号、存档、更新包互不相通，换过去要重新登录。',
  '同一个客户端文件夹别被两行同时占：删掉它，两边一起失效。',
  '终末地、明日方舟（官服 / B服）要渠道包：第一次切到那个服会先问你要下多少，点了才下（能取消、下次接着下）；删了也能玩，但更新本体前要先切一次服把包补回来——直接点「开始游戏」不会问你要包。',
  '终末地国际服 / Play / Steam 是海外发行版，连游戏本体二进制都和国服不同，第一次切过去要把整个差异包下完（官服、B服那些只是渠道 SDK，小得多）。',
];

export function serverSwitchGuideSeen() {
  try {
    return localStorage.getItem(SERVER_SWITCH_GUIDE_KEY) === '1';
  } catch {
    // 隐私模式读不到存储，就当没看过——多弹一次比一次不弹好
    return false;
  }
}

export function markServerSwitchGuideSeen() {
  try {
    localStorage.setItem(SERVER_SWITCH_GUIDE_KEY, '1');
  } catch {
    /* 写不进去就算了，大不了下次再弹一遍 */
  }
}

/**
 * 「切换服务器是怎么回事」的说明卡。
 * 第一次在启动页切换成功后自动弹一次；以后想看，从「服务器管理」里的
 * 「切换说明」进，关掉后回到管理面板，不把人晾在原地。
 */
export function openServerSwitchGuide({ returnToManager = '' } = {}) {
  openModal(
    `<div class="modal-backdrop" data-backdrop>
      <div class="modal narrow" role="dialog" aria-modal="true" aria-labelledby="server-guide-title">
        <div class="modal-head">
          <div>
            <h2 id="server-guide-title">怎么换服务器</h2>
            <p>以后想再看，在「服务器管理」里点「切换说明」。</p>
          </div>
          <button class="modal-close" data-close title="关闭">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <ol class="switch-guide-steps">
            ${SERVER_SWITCH_GUIDE_STEPS.map(
              (step, index) => `
              <li class="switch-guide-step">
                <span class="switch-guide-num">${index + 1}</span>
                <div class="switch-guide-copy">
                  <strong>${esc(step.title)}</strong>
                  <p>${esc(step.text)}</p>
                </div>
              </li>`
            ).join('')}
          </ol>
          <ul class="switch-guide-notes">
            ${SERVER_SWITCH_GUIDE_POINTS.map((text) => `<li>${esc(text)}</li>`).join('')}
          </ul>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" data-close>知道了</button>
        </div>
      </div>
    </div>`,
    {
      onClose: () => {
        if (returnToManager) openStartServerManager(returnToManager);
      },
    }
  );
}

/** 真切换成功之后才调：没看过就弹一次，顺手记下已经看过。 */
export function showServerSwitchGuideOnce() {
  if (serverSwitchGuideSeen()) return;
  markServerSwitchGuideSeen();
  openServerSwitchGuide();
}

/** 让暂停按钮的图标和文案跟着视频状态走。 */
/**
 * 开始页的运行计时：游戏跑起来后，开始按钮的位置改显示「已运行 时:分:秒」，
 * 跟 Starward 一样让人一眼看到这局跑了多久。
 */
export function syncStartRunningTimer() {
  const el = document.querySelector('#start-run-timer');
  if (!el) return false;
  const since = Number(el.dataset.since || 0);
  if (!since) return false;
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const pad = (value) => String(value).padStart(2, '0');
  el.textContent = hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
  return true;
}

export let startRunTimerId = null;

export function stopStartRunningTimer() {
  if (startRunTimerId) clearInterval(startRunTimerId);
  startRunTimerId = null;
}

export function startStartRunningTimer() {
  stopStartRunningTimer();
  if (!syncStartRunningTimer()) return;
  startRunTimerId = setInterval(() => {
    if (!syncStartRunningTimer()) stopStartRunningTimer();
  }, 1000);
}

export function restoreStartVideoState() {
  const video = liveStartVideo();
  if (!video) return;
  const gameId = state.startGameId || (state.games[0] && state.games[0].id) || '';
  const paused = wasStartVideoPaused(gameId);

  // 只有用户主动暂停过才保持暂停；
  // 因为离开启动页（DOM 重建 / 页面切走）浏览器也会触发 pause，
  // 那种情况不算「用户暂停」，回来时要继续播放。
  if (paused) {
    video.pause();
    updateStartVideoToggle(true);
  } else {
    video.play().catch(() => {});
    updateStartVideoToggle(false);
  }

  if (video.dataset.pauseBound !== '1') {
    video.dataset.pauseBound = '1';
    video.addEventListener('pause', () => {
      updateStartVideoToggle(true);
      // 只有用户点击过暂停按钮，才记为「手动暂停」
      if (video.dataset.userPaused === '1') {
        rememberStartVideoPaused(state.startGameId || '', true);
      }
    });
    video.addEventListener('play', () => {
      video.dataset.userPaused = '0';
      updateStartVideoToggle(false);
      rememberStartVideoPaused(state.startGameId || '', false);
    });
  }
}

export function updateStartVideoToggle(paused) {
  const use = document.querySelector('#start-video-use');
  if (use) use.setAttribute('href', paused ? '#i-play' : '#i-pause');
  const button = document.querySelector('[data-action="toggle-start-video"]');
  if (button) {
    button.classList.toggle('is-paused', Boolean(paused));
    button.title = paused ? '继续播放动态背景' : '暂停动态背景';
  }
}

/** 启动页背景视频的暂停状态记忆（每个游戏独立）。 */
export const START_VIDEO_PAUSED_KEY = 'vela:start-video-paused';

export function rememberStartVideoPaused(gameId, paused) {
  try {
    const raw = JSON.parse(localStorage.getItem(START_VIDEO_PAUSED_KEY) || '{}');
    const map = raw && typeof raw === 'object' ? raw : {};
    map[gameId] = Boolean(paused);
    localStorage.setItem(START_VIDEO_PAUSED_KEY, JSON.stringify(map));
  } catch {
    /* 可选记忆 */
  }
}

export function wasStartVideoPaused(gameId) {
  try {
    const map = JSON.parse(localStorage.getItem(START_VIDEO_PAUSED_KEY) || '{}');
    return Boolean(map && map[gameId]);
  } catch {
    return false;
  }
}

/**
 * 后台双人卡（主题角色立绘，图案随当前主题包变化），摆在主页。
 *
 * 这两张卡不是纯摆设：
 *   左卡 = 游戏快启：显示最近游玩的封面和名字，点一下直接开那个游戏；
 *   右卡 = 音乐遥控：显示正在播的歌，卡上自带 上一首/播放暂停/下一首 三个键，
 *          连了直播点歌还会亮牌子；点卡身其它位置进点歌台。
 * 数据都取自本机现有状态，播放键图标由 updateSongChrome() 在 play/pause 事件里同步。
 */
export function characterDuoMarkup() {
  const recent =
    [...state.games]
      .filter((game) => game.lastPlayed)
      .sort((a, b) => new Date(b.lastPlayed || 0) - new Date(a.lastPlayed || 0))[0] ||
    state.games[0] ||
    null;
  const totalSeconds = state.games.reduce((sum, game) => sum + (game.playSeconds || 0), 0);
  const song = currentSongEntry();
  const songTitle = song ? String(song.title || song.name || '') : '';
  const songArtist = song ? String(song.artist || song.singer || '') : '';
  // 这里必须自己取一次 audio：它只是别处函数里的局部变量，
  // 直接写 audio.src 会在渲染主页时抛 "audio is not defined"，整个主页都切不过去。
  const audio = document.querySelector('#song-audio');
  const playing = Boolean(song) && Boolean(audio && audio.src) && Boolean(audio && !audio.paused);
  /*
   * 这里统计的是「当前播放列表」（state.songs），不是「我的队列」（state.pickedSongs）。
   * 2.11.x 音乐页重构把两者拆开了：「队列」一词专指用户手动加的 pickedSongs（上限 500 首），
   * 播放列表才是点歌单铺进来的这一串。文案按后者写，别再叫「队列」——
   * 否则点一张两千多首的歌单，首页会显示「队列 2164 首」，和队列页对不上。
   */
  const queue = state.songs.length;
  const liveCount = Array.isArray(state.liveRooms) ? state.liveRooms.length : 0;

  const gameSub = recent
    ? `累计 ${formatPlaytime(totalSeconds)} · 点一下接着演`
    : '在游戏库里挑一个开场吧';
  const songSub = song
    ? `${playing ? '正在播放' : '已暂停'}${songArtist ? ' · ' + songArtist : ''} · 播放列表 ${queue} 首`
    : `播放列表 ${queue} 首 · 点一下去点歌`;

  const gameBody = recent
    ? `<span class="duo-game">
        ${
          recent.coverUrl
            ? `<img class="duo-game-cover" src="${esc(recent.coverUrl)}" alt="" referrerpolicy="no-referrer" />`
            : `<span class="duo-game-cover is-initial">${esc(initial(recent.name))}</span>`
        }
        <span class="duo-game-name">${esc(recent.name)}</span>
        ${recent.running ? '<span class="duo-live is-running">运行中</span>' : ''}
      </span>
      <small class="duo-note">累计 ${formatPlaytime(totalSeconds)} · 点击直接启动</small>`
    : '<small class="duo-note">先去游戏库添加一款游戏</small>';

  const songBody = `
    <span class="duo-song-line" id="duo-song-title">${esc(song ? songTitle || '未知曲目' : '队列空着，去点歌')}</span>
    <span class="duo-controls">
      <span class="duo-ctrl" data-action="duo-prev" title="上一首">${icon('chevron-left', 'xs')}</span>
      <span class="duo-ctrl is-main" data-action="duo-toggle" title="${playing ? '暂停' : '播放'}">
        <span class="duo-ic" data-when="play"${playing ? ' hidden' : ''}>${icon('play')}</span>
        <span class="duo-ic" data-when="pause"${playing ? '' : ' hidden'}>${icon('pause')}</span>
      </span>
      <span class="duo-ctrl" data-action="duo-next" title="下一首">${icon('chevron-right', 'xs')}</span>
      ${liveCount ? `<span class="duo-live">${icon('mic', 'xs')}直播点歌 × ${liveCount}</span>` : ''}
    </span>
    <small class="duo-note">${songArtist ? esc(songArtist) + ' · ' : ''}播放列表 ${queue} 首</small>`;

  return `
    <div class="char-duo">
      <button type="button" class="char-duo-card is-sparkle" data-action="duo-game" title="${esc(gameSub)}"${
        recent ? ` data-game="${esc(recent.id)}"` : ''
      }>
        <img src="hxl-art://char-sweet.png?builtin=1" alt="游戏快启" />
        <span class="char-duo-copy">
          <strong>游戏快启 <i class="duo-tag">最近在玩</i></strong>
          <span class="char-duo-stat">${gameBody}</span>
        </span>
      </button>
      <button type="button" class="char-duo-card is-sparxie" data-action="duo-song" title="${esc(songSub)}">
        <img src="hxl-art://char-cool.png?builtin=1" alt="音乐遥控" />
        <span class="char-duo-copy">
          <strong>音乐遥控 <i class="duo-tag">正在播放</i></strong>
          <span class="char-duo-stat">${songBody}</span>
        </span>
      </button>
    </div>
  `;
}

export function homePlaytimeMarkup() {
  const ordered = [...state.games].sort(
    (a, b) =>
      (b.playSeconds || 0) - (a.playSeconds || 0) ||
      new Date(b.lastPlayed || b.createdAt || 0) - new Date(a.lastPlayed || a.createdAt || 0)
  );
  const total = ordered.reduce((sum, game) => sum + (game.playSeconds || 0), 0);
  const launches = ordered.reduce((sum, game) => sum + (game.launchCount || 0), 0);
  const playedCount = ordered.filter((game) => (game.playSeconds || 0) > 0).length;
  const maxSeconds = Math.max(1, ...ordered.map((game) => game.playSeconds || 0));
  /*
   * 主页紧凑化：整个统计区改成 <details> 折叠条，默认收起只留一行摘要，
   * 数字全部内联在摘要里；展开后仍是原来的 KPI 卡和逐款明细，数据一点不丢。
   */
  return `
    <details class="home-stats" id="home-stats">
      <summary class="home-stats-summary">
        <span class="home-stats-title">游玩统计</span>
        <span class="home-stats-brief">累计 <strong>${formatPlaytime(total)}</strong> · ${launchedLabel(launches)} · ${ordered.length} 款游戏${total ? ` · 已游玩 ${playedCount} 款` : ''}</span>
        <span class="home-stats-hint">点开看明细</span>
      </summary>
      <div class="playtime-summary">
        <div class="playtime-total">
          <span>累计游玩</span>
          <strong>${formatPlaytime(total)}</strong>
          <small>${launchedLabel(launches)} · ${ordered.length} 款游戏</small>
        </div>
        <div class="playtime-kpi"><strong>${launches}</strong><span>总启动次数</span></div>
        <div class="playtime-kpi"><strong>${playedCount}</strong><span>已游玩游戏</span></div>
      </div>
      ${homePlaytimeTrendMarkup()}
      <div class="playtime-list">
        ${ordered
          .map((game) => {
            const seconds = game.playSeconds || 0;
            const percent = Math.max(0, Math.min(100, (seconds / maxSeconds) * 100));
            return `
              <article class="playtime-row ${game.running ? 'is-running' : ''}">
                <span class="playtime-cover" data-initial="${esc(initial(game.name))}">
                  ${game.coverUrl ? `<img src="${esc(game.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover />` : esc(initial(game.name))}
                </span>
                <div class="playtime-main">
                  <div class="playtime-name"><strong>${esc(game.name)}</strong>${game.running ? '<span class="playtime-running"><i></i>运行中</span>' : ''}</div>
                  <small>${esc(relativeDate(game.lastPlayed))} · ${game.launchCount || 0} 次启动</small>
                  <span class="playtime-bar"><i style="width:${percent}%"></i></span>
                </div>
                <div class="playtime-value">
                  <strong>${formatPlaytime(seconds)}</strong>
                  <small>${seconds ? `占比 ${Math.round((seconds / total) * 100)}%` : '未游玩'}</small>
                </div>
              </article>`;
          })
          .join('')}
      </div>
    </details>`;
}

/*
 * 近 30 天每日游玩时长趋势图（柱状）。
 * 数据来自 store.data.stats.playLog（finishGame 写的最近 60 段会话，每段带 start/seconds），
 * 按「开始日期」归到最近 30 天（含今天）的桶里。纯聚合 + 渲染，不写任何持久化。
 * playLog 不足 60 段时，更早的日期自然空缺显示为 0 高度。
 */
export function homePlaytimeTrend(days = 30) {
  const playLog = (state.stats && Array.isArray(state.stats.playLog)) ? state.stats.playLog : [];
  const now = new Date();
  // 今天 0 点（本地时区），作为第 days-1 天
  const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86400000;
  const buckets = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = today0 - i * DAY;
    const d = new Date(dayStart);
    buckets.push({
      start: dayStart,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      isToday: i === 0,
      seconds: 0,
    });
  }
  const firstStart = buckets[0].start;
  for (const entry of playLog) {
    const t = Number(entry.start) || 0;
    if (t < firstStart) continue;
    const idx = Math.floor((t - firstStart) / DAY);
    if (idx >= 0 && idx < buckets.length) buckets[idx].seconds += Number(entry.seconds) || 0;
  }
  const sum = buckets.reduce((s, b) => s + b.seconds, 0);
  const maxSeconds = Math.max(1, ...buckets.map((b) => b.seconds));
  return { buckets, sum, maxSeconds };
}

export function homePlaytimeTrendMarkup() {
  const { buckets, sum, maxSeconds } = homePlaytimeTrend(30);
  const activeDays = buckets.filter((b) => b.seconds > 0).length;
  const bars = buckets
    .map((b) => {
      const height = Math.round((b.seconds / maxSeconds) * 100);
      const tip = b.seconds ? `${b.label}：${formatPlaytime(b.seconds)}` : `${b.label}：未游玩`;
      return `
        <div class="trend-bar ${b.isToday ? 'is-today' : ''}" title="${esc(tip)}">
          <span class="trend-bar-fill" style="height:${height}%"></span>
        </div>`;
    })
    .join('');
  return `
    <div class="playtime-trend">
      <div class="playtime-trend-head">
        <span class="playtime-trend-title">近 30 天每日游玩时长</span>
        <small>${activeDays} 天有记录 · 合计 ${formatPlaytime(sum)}</small>
      </div>
      <div class="playtime-trend-bars">${bars}</div>
    </div>`;
}

export function launchedLabel(count) {
  return count ? `${count} 次启动` : '还没有启动记录';
}

export function homeView() {
  const name = state.settings.profileName || '大小姐';
  const mood = homeMood();
  const recent = [...state.games]
    .sort((a, b) => new Date(b.lastPlayed || b.createdAt || 0) - new Date(a.lastPlayed || a.createdAt || 0))
    .slice(0, 3);
  const demoCount = state.games.filter((game) => game.demo).length;
  const installedCount = state.games.filter((game) => game.installed).length;
  const favoriteCount = state.games.filter((game) => game.favorite).length;
  const playSeconds = state.games.reduce((sum, game) => sum + (game.playSeconds || 0), 0);
  const ratio = state.games.length ? Math.round((installedCount / state.games.length) * 100) : 0;

  const head = `
    <div class="page-head">
      <div>
        <div class="eyebrow">${PAGE_META.home.eyebrow}</div>
        <h1>${mood.greeting}，${esc(name)}</h1>
        <p class="sub">${mood.sub}</p>
      </div>
      <div class="page-head-actions">
        <!-- 2026-11-18：「添加游戏」只保留游戏库头部那一个，页头这里不重复 -->
        <button class="btn btn-ghost" data-action="create-desktop-shortcut" title="在桌面创建花筱灵启动器快捷方式">${icon('monitor')}创建桌面快捷</button>
      </div>
    </div>`;

  if (!state.games.length) {
    return `
      <div class="page home-page">
        ${head}
        <div class="empty">
          <div class="empty-char" aria-hidden="true"><img src="hxl-art://character-face.png" alt="" /></div>
          <div class="empty-icon">${icon('gamepad')}</div>
          <h3>把第一款游戏放进来</h3>
          <p>选择游戏的启动程序，挑一张封面，剩下的交给花筱灵。游戏资料、游玩时长和设置都只保存在这台电脑上。</p>
          <button class="btn btn-primary" data-action="add-game">${icon('plus')}添加我的第一款游戏</button>
        </div>
        ${
          state.news.length
            ? `<div class="section-head"><div><h3>最新动态</h3><p>使用指南与更新记录</p></div><button class="link-btn" data-nav="news">全部动态 ${icon('chevron-right')}</button></div>
               <div class="news-grid">${state.news.slice(0, 3).map(newsCard).join('')}</div>`
            : ''
        }
      </div>`;
  }

  return `
    <div class="page home-page">
      ${head}
      ${stageHero(recent[0], mood)}
      ${
        demoCount
          ? `<div class="notice">
              ${icon('sparkle')}
              <span>库中还有 <strong>${demoCount}</strong> 个示例条目，它们不会真的启动。添加你自己的游戏，或者清空示例重新开始。</span>
              <span class="notice-actions">
                <button class="link-btn" data-action="clear-demo">清空示例</button>
                <button class="link-btn" data-action="add-game" style="color:var(--accent-text)">添加游戏 ${icon('chevron-right')}</button>
              </span>
            </div>`
          : ''
      }
      ${librarySectionMarkup()}
      ${homePlaytimeMarkup()}
      <div class="section-head home-news-head">
        <div><h3>最新动态</h3></div>
        <button class="link-btn" data-nav="news">全部动态 ${icon('chevron-right')}</button>
      </div>
      <div class="home-news-list">${state.news.slice(0, 3).map(homeNewsRow).join('')}</div>
      ${characterDuoMarkup()}
    </div>`;
}
