/*
 * ES Module 版（由 _tools/build-esm.js 从原经典脚本机械转换）。
 * 改动仅限：去 use strict、顶层声明加 export、加 import、
 * 跨模块赋值改 setter 调用。其余内容（含注释与格式）逐字保持原样。
 */
import { GITCODE_MANIFEST_URL, GITEE_MANIFEST_URL, __set_quickOpen, __set_sophonJobs, activeSophonJob, api, clearGameUpdate, closeFxPop, currentUiScale, editingId, fmtBytes, gameUpdateOf, humanError, maybeAskElevationForGame, normalizeUiScale, openAudioFxModal, openTaskDetail, quickOpen, setGameUpdate, setTaskState, sophonJobs, sophonUi, state } from '../app.js';
import { audioFxLabel, saveSoundSettings, setAudioFxPreset, syncVolumeUi, toggleSongMute } from '../services/audio-fx.js';
import { AUDIO_FX_PRESETS, AUDIO_FX_KEYS, AUDIO_FX_STORAGE } from '../services/audio-fx-const.js';
import { esc, icon } from '../services/helpers.js';
import { playUiSound } from '../services/ui-sound.js';
import { changelogMarkup, openUpdateModal, setUpdateProgress } from '../services/update.js';
import { openMusicAccountsModal, refreshMusicAccountsModal } from '../song-ui.js';
import { openAccountCenter } from './account-center.js';
import { locateCurrentPlaying } from './bindings.js';
import { MATERIAL_LABEL, MATERIAL_OPTIONS, applySettingLocally, applySettings, liveStartVideo, navigate, render, setStartNavOpen, toggleStartNavDrawerWidth, updateChrome } from './chrome.js';
import { openEndfieldPackModal, refreshChannelPackManager, renderNteCapture } from './downloads.js';
import { gachaEnsureSelection, gachaManualUrlModal, loadGacha, openGachaAkModal, openGachaImportModal, openGachaSyncMenu, openGachaTokenModal, runGachaSync } from './gacha.js';
import { bgCandidatesFor, closeStartServerMenu, currentBgPick, loadGameNotices, openServerSetupDialog, openServerSwitchGuide, openStartServerManager, pinnedBgMap, rememberStartVideoPaused, updateStartVideoToggle } from './home.js';
import { renderQuickPanel } from './library.js';
import { closeModal, confirmDialog, openDeepScanPicker, openDownloadModal, openGameDownloadModal, openGameModal, openGameUpdateModal, openLinkModal, openModal, openNewsModal, openServerModal, openSophonModal, openWeGameConvertModal, pruneSophonHistory, renderTaskDock, restoreTaskModal, uninstallDialog } from './modals.js';
import { openRosterModal, rosterLoad, rosterRender, rosterState } from './roster.js';
import { beginBusyToast, endfieldProgressText, openPredownloadModal, packBytesText, pdModalRepaint, pdModalStoryRepaint, predownloadApi, predownloadInfo, predownloadSizeText, refreshNtePanel, repaintServerRows, repairGameFlow, runPredownloadCheck, sharedRootWith, storyOverride, switchNteChannel, switchServerProfile } from './servers.js';
import { ACCENT_OPTIONS, AUDIO_LANGUAGE_LABELS, GACHA_BACKUP_PRESETS, SETTINGS_TABS, SKIN_OPTIONS, THEME_OPTIONS, __set_officialBgs, __set_storageUsage, audioLanguagesOf, expectSettingsEcho, gachaBackupFormPatch, gachaBackupState, invalidateMusicCacheStats, officialBgs, paintSwitch, paintSwitches, refreshStorageUsage, setProxyProbe, setUiScale, settingsTab, storageSize, storageUsage } from './settings.js';
import { addChartSongToQueue, addSongsToLocalPlaylist, addSongsToQueue, addToPicked, buildQueuedKeySet, changeSongQuality, createLocalPlaylist, ensurePlaza, hydratePlaylistsFromCache, invalidateAllPlaylists, loadAllPlaylists, openMyPlaylist, playPickedAt, playPlaylist, playPlaylistFromIndex, plazaMore, queueRawSongs, refreshMusicLogin, removeImportedPlaylist, runSongSearch, sameSongKey, saveLocalPlaylists, savePicked, setSongSearchMode, syncAllPlaylists, syncOnePlaylist, syncPlaylistsAfterLogin } from './song-playlist.js';
import { guessSongMetaFromUrl, importMusicSource, musicCustomSources, musicSourceFlags, openAddSongLinkModal, openImportPlaylistModal, openMusicSettingsModal, refreshLxScripts } from './song-view.js';
import { closeSongPops, connectLiveRoom, cyclePlayMode, disconnectBiliLive, disconnectLiveRoom, isMiniEnabled, playCurrentSong, playSongAt, randomSongIndex, refreshBiliAccount, repositionDockedMini, saveSongs, setMiniEnabled, setMiniExpanded, setPlayMode, updateSongChrome } from './song.js';
import { onState, toast } from './toasts.js';
import { RECORD_FEATURE_SET, RECORD_WEB_URL, TOOLS_NAV_TARGET, doHoyolabLogin, doHoyolabLogout, doHoyolabSwitch, doPassportLogin, doPassportLogout, doSklandLogin, doSklandLogout, doSklandSign, doSklandUseAccount, gfxOptionLabel, graphicsGameEntry, loadFeatures, loadGraphics, loadNoticeBoard, loadPlugins, loadScreenshots, noticeEntries, noticeFeaturePool, openPluginPermissionDialog, pickPluginId, pluginById, pluginRuntime, recordFeaturesOf, recordRolesOf, reloadRecord, startPlugin } from './tools.js';

/*
 * actions —— 第 15 批从 app.js 搬出（原 app.js 978–3757 行，2780 行逐行原样，逻辑零改动）。
 *
 * 内容只有两个函数：
 *   · toggleFavorite(id)：切换收藏（整份游戏字段回写一遍再翻转 favorite）；
 *   · handleAction(action, id, element, event = null)：全站 data-action 的唯一分发入口，
 *     一个巨型 switch（约 2700 行 case）—— 音乐 / 歌单 / 抽卡 / 工具 / 插件 / 设置 /
 *     窗口控制 / 更新 / 截图 / 直播间都从这里进。
 *
 * 跨文件：顶层只有函数声明，零顶层常量、零立即执行副作用；case 里调用的
 * openXxxModal / xxxView / 各 api.* 都在 app.js 与 views/* 里，运行时才解析。
 */

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

/**
 * 左栏（.song-app-side）是独立滚动容器，整页重绘会把它滚回顶部。
 * 左栏内部的操作（展开弹幕、切歌单平台、查看全部）重绘前后必须保住 scrollTop，
 * 否则用户点一下「展开」，界面立刻跳回最上面 —— 用户反馈的正是这个。
 */
export function renderKeepingSideScroll() {
  const side = document.querySelector('.song-app-side');
  const top = side ? side.scrollTop : 0;
  render({ preserveScroll: true });
  const next = document.querySelector('.song-app-side');
  if (next) next.scrollTop = top;
}

export async function toggleFavorite(id) {
  const game = state.games.find((g) => g.id === id);
  if (!game) return;
  await api.games.update(id, {
    name: game.name,
    subtitle: game.subtitle,
    description: game.description,
    version: game.version,
    tags: game.tags,
    target: game.target,
    args: game.args,
    // 局部更新也要带上：不带的话主进程会用默认值兜底（已做兼容，这里再显式一次更稳）
    renderApi: game.renderApi,
    workDir: game.workDir,
    cover: game.cover,
    accent: game.accent,
    favorite: !game.favorite,
  });
  toast(game.favorite ? '已取消收藏' : '已加入收藏', 'success');
}

/**
 * 文件管理：按分类清理，或一次清掉所有安全项。
 *
 * 清完必须重新统计 —— 主进程算的是「当前真实占用」，前端手里那份数字已经过期，
 * 不重拉的话用户会觉得「点了清理但大小没变」。
 */
export async function cleanStorageGroup(id) {
  if (!id) return;
  const all = id === 'all';
  const groups = storageUsage?.groups || [];
  const group = all ? null : groups.find((item) => item.id === id);
  if (!all && !group) return;
  const label = all ? '安全缓存' : group.label;
  const size = all ? storageUsage?.cleanableBytes : group.bytes;
  const detail = all
    ? '网页缓存、账号分区缓存、临时文件、过期封面残留与日志。'
    : group.note;
  const ok = await confirmDialog({
    title: `清理${label}`,
    message: `${detail}\n\n预计释放 ${storageSize(size || 0)}。清掉的内容都会自动重建，账号、设置、抽卡记录和你自己换的封面不会被删。`,
    confirmText: '清理',
  });
  if (!ok) return;
  try {
    const result = await api.storage.clean(id);
    if (result && result.ok === false) throw new Error(result.error || '清理失败');
    const freed = storageSize(result?.freed || 0);
    if (result && result.failed) {
      toast(`已释放 ${freed}，另有 ${result.failed} 处正在使用没删掉`, 'success');
    } else {
      toast(`已释放 ${freed}`, 'success');
    }
  } catch (error) {
    toast(`清理失败：${error.message}`, 'error');
  }
  __set_storageUsage(null);
  refreshStorageUsage(true);
}

/*
 * 释放渠道包空间，按游戏分开做。
 *
 * 两个分区各走自己的 scope，互不误删 —— 以前只有一个「释放渠道包空间」按钮、
 * scope 写死 'all'，为了省终末地的空间会把方舟那个 194 MB 的 B服包一起删掉。
 *
 * @param {'endfield'|'arknights'|'all'} scope 只删这一边、或两边一起删
 */
export async function releaseChannelPacks(scope) {
  const isAll = scope === 'all';
  const isArknights = scope === 'arknights';
  const gameName = isArknights ? '明日方舟' : '终末地';
  let usage = null;
  try {
    usage = await api.endfield.packUsage();
  } catch (error) {
    toast(`读不到渠道包占用：${error.message}`, 'error');
    return;
  }
  // 两个游戏分开记体积：合并成一个「释放」按钮之后，确认框里要让用户看清各删多少
  const bytesOf = (key) =>
    (usage.builtin?.[key]?.bytes || 0) + (usage.writable?.[key]?.bytes || 0);
  const endBytes = bytesOf('endfield');
  const arkBytes = bytesOf('arknights');
  const bytes = isAll ? endBytes + arkBytes : isArknights ? arkBytes : endBytes;
  if (!bytes) {
    toast(isAll ? '本机现在没有渠道包可释放' : `本机现在没有${gameName}渠道包可释放`, 'info');
    return;
  }
  const detail = isAll
    ? `终末地 ${packBytesText(endBytes)}（官服 / B服 / 国际服 / Play / Steam 五个渠道包）、\n` +
      `明日方舟 ${packBytesText(arkBytes)}（官服与 B服 两个渠道包）。\n` +
      '之后切到哪个服都会重新问你要不要下，下过一次就一直在；\n' +
      'Steam 渠道的清单接口取不到，删了只能从 XelLauncher 导入或手动放回。'
    : isArknights
      ? '官服与 B服 两个渠道包。之后切到另一个服时会重新问你要不要下（官服约 9 MB、B服约 194 MB）；\n' +
        '国际服 / 台服 是各自独立的完整客户端，不用渠道包，不受影响。'
      : '官服 / B服 / 国际服 / Play / Steam 五个渠道包。之后切到某个服时会重新问你要不要下；\n' +
        'Steam 渠道的清单接口取不到，删了只能从 XelLauncher 导入或手动放回。';
  const ok = await confirmDialog({
    title: isAll ? '释放全部渠道包空间' : `释放${gameName}渠道包空间`,
    message: `将删除${detail}\n\n合计约 ${packBytesText(bytes)}。`,
    confirmText: '释放空间',
  });
  if (!ok) return;
  try {
    const result = await api.endfield.deletePacks({ scope });
    toast(`已释放 ${packBytesText(result.freed)}，切服时会重新问你要不要下`, 'success');
  } catch (error) {
    toast(`释放失败：${error.message}`, 'error');
  }
}

/**
 * 局部切换「开始游戏」主按钮的启动中态（2026-11-23）。
 * 不整页重绘 —— start 页有背景 <video>，整页 render 会把它重启、闪一下静态图。
 * 游戏真正 running 后由 onState 的整页 render 重建整个 dock（切成运行计时态）。
 */
export function paintStartLaunching(id, launching) {
  const buttons = document.querySelectorAll('.start-dock-play[data-action="start-selected"]');
  for (const btn of buttons) {
    if (btn.dataset.id !== String(id)) continue;
    btn.disabled = !!launching;
    btn.classList.toggle('is-launching', !!launching);
    const label = btn.querySelector('span');
    if (label) label.textContent = launching ? '启动中…' : '开始游戏';
  }
}

/* ------------------------------------------------------------------ */
/* 动作实现体（P4 拆分，2026-12-02）                                     */
/* ------------------------------------------------------------------ */
/*
 * 下面这 346 个函数是从 handleAction 的巨型 switch 里逐字搬出来的。
 * 拆分前 handleAction 有 4492 行、357 个 case，几乎无法阅读；
 * 拆分后它只剩一张分派表，每个动作各有一处可读的实现。
 *
 * 为什么可以机械拆（已逐项量化验证）：
 *   · 带语句的 case 组末尾都以 break/return/throw 终止，组间没有跨组 fall-through；
 *   · case 组之间没有共享局部变量；
 *   · 同名变量（id / next / index 等 56 组）原本各自在 case 的 {} 块内，
 *     搬进独立函数后仍在 {} 内，语义不变。
 *
 * 多标签共用的组（如 mini-next / mini-prev / song-next / song-prev）保持共用：
 * 分派表里这些 label 指向同一个函数，与原 fall-through 行为一致。
 *
 * 唯一的文本级改动：每组末尾的 break 改成 return。其余（注释、模板字符串、
 * 格式）全部原样保留。
 */

/** roster-sort
 *  原 case 体（L164–L167），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_sort(action, id, element, event) {
  rosterState.sortBy = element.dataset.value || 'level';
        rosterRender();
        return;
}

/** roster-refresh
 *  原 case 体（L169–L173），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_refresh(action, id, element, event) {
  if (typeof rosterLoad === 'function') {
          await rosterLoad(rosterState.game, true);
        }
        return;
}

/** roster-rarity
 *  原 case 体（L175–L178），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_rarity(action, id, element, event) {
  rosterState.filterRarity = Number(element.dataset.value) || 0;
        rosterRender();
        return;
}

/** roster-pick
 *  原 case 体（L180–L185），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_pick(action, id, element, event) {
  if (typeof rosterState === 'object') {
          rosterState.picked = String(element.dataset.value || '');
          rosterRender();
        }
        return;
}

/** roster-open
 *  原 case 体（L187–L197），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_open(action, id, element, event) {
  if (typeof openRosterModal === 'function') {
          openRosterModal(element.dataset.value || '');
        } else {
          toast('这个版本没有带上角色图鉴', 'info');
        }
        return;
}

/** roster-game
 *  原 case 体（L199–L203），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_game(action, id, element, event) {
  if (typeof rosterLoad === 'function') {
          await rosterLoad(element.dataset.value || 'genshin', false);
        }
        return;
}

/** roster-element
 *  原 case 体（L205–L208），逐字搬出，仅末尾 break → return。 */
export async function __act_roster_element(action, id, element, event) {
  rosterState.filterElement = element.dataset.value || '';
        rosterRender();
        return;
}

/** gacha-sync-run
 *  原 case 体（L210–L212），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_sync_run(action, id, element, event) {
  await runGachaSync(element.dataset.value || 'cache');
        return;
}

/** gacha-manual-url
 *  原 case 体（L214–L216），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_manual_url(action, id, element, event) {
  gachaManualUrlModal();
        return;
}

/** gacha-ak-new
 *  原 case 体（L218–L220），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_ak_new(action, id, element, event) {
  if (typeof openGachaAkModal === 'function') openGachaAkModal();
        return;
}

/** music-accounts
 *  原 case 体（L222–L224），逐字搬出，仅末尾 break → return。 */
export async function __act_music_accounts(action, id, element, event) {
  openMusicAccountsModal(element.dataset.platform || '');
        return;
}

/** song-pop-toggle
 *  原 case 体（L225–L232），逐字搬出，仅末尾 break → return。 */
export async function __act_song_pop_toggle(action, id, element, event) {
  {
        const id = element.dataset.pop || '';
        const wrap = element.closest('.song-pop');
        const wasOpen = wrap ? wrap.classList.contains('is-open') : false;
        closeSongPops();
        if (wrap && !wasOpen) wrap.classList.add('is-open');
        return;
      }
}

/** song-pop-pick
 *  原 case 体（L233–L240），逐字搬出，仅末尾 break → return。 */
export async function __act_song_pop_pick(action, id, element, event) {
  {
        const id = element.dataset.pop || '';
        const value = element.dataset.value || '';
        closeSongPops();
        if (id.indexOf('mode') >= 0) setPlayMode(value);
        else changeSongQuality(value);
        return;
      }
}

/** song-tab
 *  原 case 体（L241–L274），逐字搬出，仅末尾 break → return。 */
export async function __act_song_tab(action, id, element, event) {
  {
        const next = element.dataset.value || 'queue';
        state.songTab = next;
        localStorage.setItem('vela:song-tab', next);
        /*
         * 离开承载钻取态的 tab 时退出钻取（再切回来应该看到列表，而不是上次那张歌单）。
         *
         * 广场（plaza）和「我的歌单」（mine）都各自带钻取态，
         * 所以「离开」要按来源判：从广场点开的歌单回到广场时仍是钻取态，
         * 切到别处才清。以前只写了 next !== 'mine'，从广场点开歌单后
         * 切到别的 tab 不会被清掉，于是广场一直停在旧详情上 ——
         * 用户看到的就是「点进歌单没反应 / 广场切了没变化」。
         */
        if (next !== 'mine' && next !== 'plaza') state.myPlaylists.detail = null;
        render({ preserveScroll: true });
        if (next === 'charts' && !(state.charts.list || []).length && !state.charts.loading) {
          handleAction('chart-platform', { dataset: { value: state.charts.platform || 'all' } });
        }
        if (next === 'mine') {
          // 「我的歌单」按平台分区显示所有已登录平台的歌单，不再只挑一个平台。
          // 已经有缓存就别重新拉：切走再切回还触发一次全量读取，卡顿又浪费。
          // 登录成功或手动点「同步全部」会自己重拉（见 syncPlaylistsAfterLogin / syncAllPlaylists）。
          if (!state.myPlaylists.groups?.length) {
            /*
             * 内存空有两种情况：第一次用（盘上也没缓存），或者 refreshMusicLogin 还没跑完
             * 把磁盘缓存灌进来。先问一次缓存，真没有才去拉四家平台。
             */
            hydratePlaylistsFromCache().then((filled) => {
              if (!filled) loadAllPlaylists();
            });
          }
        }
        return;
      }
}

/** music-account-login
 *  原 case 体（L275–L301），逐字搬出，仅末尾 break → return。 */
export async function __act_music_account_login(action, id, element, event) {
  {
        const platform = element.dataset.platform || 'qq';
        // 兜底不写「酷狗」：酷狗已从音源与账号入口整条移除，
        // 真有未知平台走到这里就只显示「音乐」，别给用户一个不存在的入口名。
        const label =
          platform === 'qq' ? 'QQ 音乐' : platform === 'kuwo' ? '酷我' : platform === 'netease' ? '网易云' : '音乐';
        closeModal();
        toast(`${label} 登录窗口已打开，扫码后会自动保存`, 'info');
        try {
          const result = await api.musicLogin(platform);
          if (!result || result.cancelled) return;
          if (!result.ok) {
            toast(
              result.error ? `${label} 登录没有完成：${result.error}` : `${label} 登录没有完成`,
              result.error ? 'error' : 'info'
            );
            return;
          }
          await refreshMusicLogin();
          toast(`${label} 登录成功`, 'success');
          if (state.route === 'song') render({ preserveScroll: true });
          await syncPlaylistsAfterLogin(platform);
        } catch (error) {
          toast(`${label} 登录失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** music-account-logout
 *  原 case 体（L302–L317），逐字搬出，仅末尾 break → return。 */
export async function __act_music_account_logout(action, id, element, event) {
  {
        const platform = element.dataset.platform || 'qq';
        const label = platform === 'netease' ? '网易云' : platform === 'qq' ? 'QQ 音乐' : platform === 'kuwo' ? '酷我' : '音乐';
        try {
          await api.musicLogout(platform);
          await refreshMusicLogin();
          invalidateAllPlaylists();
          toast(`已退出 ${label}`, 'success');
          if (state.route === 'song') render({ preserveScroll: true });
          // 账号弹窗还开着的话，把它刷回最新状态（否则那一行还写着「已登录」）
          refreshMusicAccountsModal();
        } catch (error) {
          toast(humanError(error), 'error');
        }
        return;
      }
}

/** netease-login
 *  原 case 体（L318–L320），逐字搬出，仅末尾 break → return。 */
export async function __act_netease_login(action, id, element, event) {
  openMusicAccountsModal('netease');
        return;
}

/** import-playlist-link
 *  原 case 体（L321–L326），逐字搬出，仅末尾 break → return。 */
export async function __act_import_playlist_link(action, id, element, event) {
  {
        // 从别的弹窗（比如音乐账号那条兜底说明）点进来时，先把那层收掉，别叠两个
        if (document.body.classList.contains('modal-open')) closeModal();
        openImportPlaylistModal();
        return;
      }
}

/** add-song-file
 *  原 case 体（L327–L350），逐字搬出，仅末尾 break → return。 */
export async function __act_add_song_file(action, id, element, event) {
  {
        // 从「添加歌曲」弹窗里点进来的，先把弹窗收掉，别让选文件对话框和弹窗叠在一起
        if (document.body.classList.contains('modal-open')) closeModal();
        const source = await api.pick.audio();
        if (!source) return;
        const url = await api.mediaUrl(source);
        const fileName = source.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
        /*
         * 和直链一样走 playSongAt，让它触发 hydrateSong 去搜歌词。
         * 文件名里带「歌手 - 歌名」的顺手拆开，没有就只用歌名。
         */
        const meta = guessSongMetaFromUrl(url) || { title: fileName, artist: '' };
        const index = state.songs.length;
        state.songs.push({
          title: meta.title || fileName,
          artist: meta.artist || '',
          url,
        });
        state.songIndex = index;
        saveSongs();
        addToPicked(state.songs[index]);
        await playSongAt(index, { preserveScroll: true });
        return;
      }
}

/** add-song-link
 *  原 case 体（L351–L354），逐字搬出，仅末尾 break → return。 */
export async function __act_add_song_link(action, id, element, event) {
  {
        openAddSongLinkModal();
        return;
      }
}

/** my-playlist-open
 *  原 case 体（L355–L358），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_open(action, id, element, event) {
  {
        await openMyPlaylist(element.dataset.platform || '', element.dataset.id || '');
        return;
      }
}

/** my-playlist-tab
 *  原 case 体（L359–L363），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_tab(action, id, element, event) {
  {
        state.myPlaylists.activeTab = element.dataset.value || '';
        render({ preserveScroll: true });
        return;
      }
}

/** my-playlist-play
 *  原 case 体（L364–L367），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_play(action, id, element, event) {
  {
        await playPlaylist(element.dataset.platform || '', element.dataset.id || '');
        return;
      }
}

/** my-playlist-show-all
 *  原 case 体（L368–L377），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_show_all(action, id, element, event) {
  {
        // 歌单详情默认只渲染前 200 首（防大歌单撑崩渲染进程），这里按需展开全部
        const platform = element.dataset.platform || '';
        const id = element.dataset.id || '';
        if (!platform || !id) return;
        if (!state.myPlaylists.detailExpanded) state.myPlaylists.detailExpanded = {};
        state.myPlaylists.detailExpanded[`${platform}:${id}`] = true;
        render({ preserveScroll: true });
        return;
      }
}

/** my-playlist-close
 *  原 case 体（L378–L382），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_close(action, id, element, event) {
  {
        state.myPlaylists.detail = null;
        render({ preserveScroll: true });
        return;
      }
}

/** my-playlist-remove
 *  原 case 体（L383–L402），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_remove(action, id, element, event) {
  {
        /*
         * 移除链接导入的歌单。二次确认是必须的：按钮就在封面上，
         * 鼠标划过去时和「播放」挨得很近，误点一下歌单就没了。
         */
        const removePlatform = element.dataset.platform || '';
        const removeId = element.dataset.id || '';
        if (!removePlatform || !removeId) return;
        const removeName = element.dataset.name || '这张歌单';
        const confirmed = await confirmDialog({
          title: '移除歌单',
          message: `「${removeName}」会从启动器的我的歌单里移除，只删本地记录，不会动网易云 / QQ 音乐账号里的原歌单。以后想要的话，重新粘贴一次歌单链接就能导入回来。`,
          confirmText: '移除',
          danger: true,
        });
        if (!confirmed) return;
        const removed = await removeImportedPlaylist(removePlatform, removeId);
        if (removed) toast('已从我的歌单移除', 'success');
        return;
      }
}

/** my-playlist-song
 *  原 case 体（L403–L429），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_song(action, id, element, event) {
  {
        // 点一行 = 点歌：这首立刻开播，后面按歌单顺序接着放（以前只入队、不出声）
        const index = Number(element.dataset.index) || 0;
        if (state.detailSelectMode) {
          /*
           * 批量选择模式：点行只切换勾选。
           * 改成局部更新，不再整页 render ——
           * 之前每点一下都重绘整页，视觉上就是「闪一下才选中」。
           */
          const selected = new Set(state.detailSelected || []);
          if (selected.has(index)) selected.delete(index);
          else selected.add(index);
          state.detailSelected = [...selected].sort((a, b) => a - b);
          const row = element.closest('.kr-detail-row');
          if (row) row.classList.toggle('is-brush-selected', selected.has(index));
          const countNode = document.querySelector('.song-queue-brush b');
          if (countNode) countNode.textContent = String(selected.size);
          const addBtn = document.querySelector('[data-action="detail-select-add"]');
          if (addBtn) addBtn.disabled = !selected.size;
          return;
        }
        const detail = state.myPlaylists.detail;
        const song = (detail?.songs || [])[index];
        if (!song || !detail) return;
        await playPlaylistFromIndex(element.dataset.platform || detail.platform || '', detail.id, index);
        return;
      }
}

/** my-playlist-song-add
 *  原 case 体（L430–L456），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_song_add(action, id, element, event) {
  {
        // 歌单详情里单首「+」：只把这一首追加到队列末尾，不打断正在播放的歌
        const index = Number(element.dataset.index) || 0;
        const detail = state.myPlaylists.detail;
        const song = (detail?.songs || [])[index];
        if (!song) return;
        const added = queueRawSongs([song], {
          platform: element.dataset.platform || detail?.platform || '',
          origin: 'pick',
        });
        // 手动加的歌也进「我的队列」，点歌单播放不会冲掉它
        addToPicked({
          title: song.title,
          artist: song.artist,
          cover: song.cover,
          album: song.album,
          source: song.platform || element.dataset.platform || detail?.platform || '',
          hash: song.hash,
          mid: song.mid,
          neteaseId: song.neteaseId,
        });
        toast(
          added ? `已加入队列：${song.title || '这一首'}` : '这首歌已经在队列里了',
          added ? 'success' : 'info'
        );
        return;
      }
}

/** my-playlist-import
 *  原 case 体（L457–L477），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_import(action, id, element, event) {
  {
        const groupPlatform = element.dataset.platform || '';
        const songs = state.myPlaylists.detail?.songs || [];
        if (!songs.length) return;
        /*
         * 整张入队改成「只写元数据」。
         * 以前是逐首解析完再插，1900 首要跑十几分钟；现在瞬间入队，
         * 播放到哪首才解析哪首（playSongAt 懒解析 + 后 10 首预取）。
         */
        const added = queueRawSongs(songs, {
          platform: groupPlatform,
          origin: 'playlist',
          from: state.myPlaylists.detail?.name || '歌单',
        });
        toast(
          added ? `已加入 ${added} 首（播放时逐首解析）` : '这些曲目已经在队列里了',
          added ? 'success' : 'info'
        );
        if (added) render({ preserveScroll: true });
        return;
      }
}

/** toggle-audio-language
 *  原 case 体（L479–L498），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_audio_language(action, id, element, event) {
  {
        const lang = String(element?.dataset?.value || '').toLowerCase();
        if (!lang) return;
        const on = audioLanguagesOf();
        let next;
        if (on.includes(lang)) {
          if (on.length === 1) {
            toast('至少要留一种语音包', 'info');
            return;
          }
          next = on.filter((item) => item !== lang);
        } else {
          // 按固定顺序排回去，免得数组顺序随点击变、界面上按钮跳来跳去
          next = AUDIO_LANGUAGE_LABELS.map(([key]) => key).filter((key) => key === lang || on.includes(key));
        }
        state.settings.audioLanguages = next;
        await api.updateSettings({ audioLanguages: next });
        if (state.route === 'settings') render({ preserveScroll: true });
        return;
      }
}

/** toggle-music-source
 *  原 case 体（L501–L518），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_music_source(action, id, element, event) {
  {
        const sourceKey = String(id || '');
        const next = Object.assign({}, musicSourceFlags());
        next[sourceKey] = !next[sourceKey];
        await applySettingLocally({ musicSources: next });
        if (state.route === 'song') render({ preserveScroll: true });
        // 这两张表定义在 views/song-view.js，通过 window 取（classic script 的 const 不共享）
        const features = window.MUSIC_SOURCE_FEATURES || [];
        const feature = features.find((item) => item[0] === sourceKey);
        if (feature) {
          toast(next[sourceKey] ? `已开启 ${feature[1]}` : `已关闭 ${feature[1]}`, 'success');
          return;
        }
        const labels = window.MUSIC_SOURCE_LABELS || [];
        const label = (labels.find((item) => item[0] === sourceKey) || [sourceKey, sourceKey])[1];
        toast(next[sourceKey] ? `已启用 ${label} 音源` : `已停用 ${label} 音源`, 'success');
        return;
      }
}

/** toggle-music-custom
 *  原 case 体（L519–L527），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_music_custom(action, id, element, event) {
  {
        const customId = String(id || '');
        const list = musicCustomSources().map((def) =>
          def.id === customId ? { ...def, enabled: def.enabled === false } : def
        );
        await applySettingLocally({ musicCustomSources: list });
        if (state.route === 'song') render({ preserveScroll: true });
        return;
      }
}

/** music-source-remove
 *  原 case 体（L528–L535），逐字搬出，仅末尾 break → return。 */
export async function __act_music_source_remove(action, id, element, event) {
  {
        const removeId = String(id || '');
        const list = musicCustomSources().filter((def) => def.id !== removeId);
        await applySettingLocally({ musicCustomSources: list });
        if (state.route === 'song') render({ preserveScroll: true });
        toast('已删除这个音源', 'success');
        return;
      }
}

/** music-lx-remove
 *  原 case 体（L536–L549），逐字搬出，仅末尾 break → return。 */
export async function __act_music_lx_remove(action, id, element, event) {
  {
        const name = String(element.dataset.name || '');
        if (!name) return;
        const result = await api.musicLxRemove(name).catch(() => null);
        if (!result?.ok) {
          toast(result?.reason || '删除失败', 'error');
          return;
        }
        await refreshLxScripts();
        render({ preserveScroll: true });
        if (document.querySelector('#music-settings-body')) openMusicSettingsModal();
        toast('已删除这个音源脚本', 'success');
        return;
      }
}

/** music-source-pick
 *  原 case 体（L550–L555），逐字搬出，仅末尾 break → return。 */
export async function __act_music_source_pick(action, id, element, event) {
  {
        const picker = document.querySelector('#music-source-file');
        if (picker) picker.click();
        else toast('找不到文件选择框，刷新一下音乐页', 'error');
        return;
      }
}

/** music-source-subscribe
 *  原 case 体（L556–L563），逐字搬出，仅末尾 break → return。 */
export async function __act_music_source_subscribe(action, id, element, event) {
  {
        const row = document.querySelector('#song-source-url-row');
        if (!row) return;
        row.hidden = false;
        const field = row.querySelector('#music-source-url');
        if (field) field.focus();
        return;
      }
}

/** music-source-url-go
 *  原 case 体（L564–L573），逐字搬出，仅末尾 break → return。 */
export async function __act_music_source_url_go(action, id, element, event) {
  {
        const field = document.querySelector('#music-source-url');
        const url = String(field?.value || '').trim();
        if (!url) {
          toast('先填在线音源地址', 'info');
          return;
        }
        await importMusicSource({ url });
        return;
      }
}

/** toggle-auto-resume
 *  原 case 体（L574–L590），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_auto_resume(action, id, element, event) {
  {
        state.autoResumeSong = !state.autoResumeSong;
        try {
          localStorage.setItem('vela:auto-resume-song', state.autoResumeSong ? '1' : '0');
        } catch {
          /* 可选记忆 */
        }
        // 就地切状态：整页重绘会让滑块直接从终点出现，看不到位移过程
        paintSwitches('toggle-auto-resume', state.autoResumeSong);
        toast(
          state.autoResumeSong
            ? '已开启：打开启动器会自动继续上次的音乐'
            : '已关闭：需要手动点播放才会继续',
          'success'
        );
        return;
      }
}

/** my-playlists-reload
 *  原 case 体（L591–L595），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlists_reload(action, id, element, event) {
  {
        // 老按钮走同一条路：一次请求拉全部平台，不再只刷某一个
        await syncAllPlaylists();
        return;
      }
}

/** music-sync-one
 *  原 case 体（L596–L600），逐字搬出，仅末尾 break → return。 */
export async function __act_music_sync_one(action, id, element, event) {
  {
        // 只同步按钮所在的那一个平台，其它平台的数据一动不动
        await syncOnePlaylist(element.dataset.platform || '');
        return;
      }
}

/** music-sync-all
 *  原 case 体（L601–L604），逐字搬出，仅末尾 break → return。 */
export async function __act_music_sync_all(action, id, element, event) {
  {
        await syncAllPlaylists();
        return;
      }
}

/** plaza-platform
 *  原 case 体（L605–L621），逐字搬出，仅末尾 break → return。 */
export async function __act_plaza_platform(action, id, element, event) {
  {
        /*
         * 修「切几下平台就没反应」：
         *
         * ensurePlaza() 在「这个平台已经加载过」时会直接 return（它内部只在
         * 真正发起请求的前后才 render），于是切回加载过的平台时 ——
         * 标签高亮不换、内容不换，界面**一点动静都没有**。
         * 用户看到的就是「切几下以后点哪都没反应」。
         *
         * 所以这里先按新平台重绘一次（标签立刻高亮、已缓存的列表立刻显示），
         * 再交给 ensurePlaza 去补未加载的平台。
         */
        state.myPlaylists.plazaPlatform = element.dataset.value || 'netease';
        if (state.route === 'song') render({ preserveScroll: true });
        await ensurePlaza(state.myPlaylists.plazaPlatform);
        return;
      }
}

/** plaza-more
 *  原 case 体（L622–L628），逐字搬出，仅末尾 break → return。 */
export async function __act_plaza_more(action, id, element, event) {
  {
        /* 同上：plazaMore 在 loading/done 时也会静默 return，先重绘保证有反馈 */
        const morePlatform = element.dataset.platform || state.myPlaylists.plazaPlatform || 'netease';
        await plazaMore(morePlatform);
        if (state.route === 'song') render({ preserveScroll: true });
        return;
      }
}

/** plaza-retry
 *  原 case 体（L629–L634），逐字搬出，仅末尾 break → return。 */
export async function __act_plaza_retry(action, id, element, event) {
  {
        const retryPlatform = element.dataset.platform || state.myPlaylists.plazaPlatform || 'netease';
        await ensurePlaza(retryPlatform, true);
        if (state.route === 'song') render({ preserveScroll: true });
        return;
      }
}

/** chart-platform
 *  原 case 体（L635–L660），逐字搬出，仅末尾 break → return。 */
export async function __act_chart_platform(action, id, element, event) {
  {
        const platform = element.dataset.value || 'all';
        const apiBase = localStorage.getItem('vela:netease-api') || 'http://127.0.0.1:3100';
        state.charts = { platform, loading: true, list: [], detail: null, error: '', counts: null };
        render({ preserveScroll: true });
        try {
          await api.netease.startService(apiBase).catch(() => {});
          const payload = await api.musicCharts({ platform, apiBase });
          // 合并模式返回 { charts, counts }；单平台是数组
          if (Array.isArray(payload)) {
            state.charts.list = payload;
          } else if (payload && Array.isArray(payload.charts)) {
            state.charts.list = payload.charts;
            state.charts.counts = payload.counts || null;
          } else {
            state.charts.list = [];
          }
          if (!state.charts.list.length) state.charts.error = '没有读取到榜单';
        } catch (error) {
          state.charts.error = humanError(error);
        } finally {
          state.charts.loading = false;
          if (state.route === 'song') render({ preserveScroll: true });
        }
        return;
      }
}

/** chart-open
 *  原 case 体（L661–L693），逐字搬出，仅末尾 break → return。 */
export async function __act_chart_open(action, id, element, event) {
  {
        const chartId = element.dataset.id || '';
        if (!chartId) return;
        const chart = (state.charts.list || []).find((item) => item.id === chartId);
        if (!chart) return;
        const apiBase = localStorage.getItem('vela:netease-api') || 'http://127.0.0.1:3100';
        state.charts.loading = true;
        state.charts.error = '';
        render({ preserveScroll: true });
        /*
         * 请求序号：榜单页允许「点热歌榜不等返回就点新歌榜」，
         * 而这里是无序号 await，谁后回来谁覆盖 detail。于是标题是新歌榜、
         * 曲目却是热歌榜的，接着点「加入队列」会加到错误的一批歌里。
         */
        const chartToken = (state.charts.seq = (Number(state.charts.seq) || 0) + 1);
        try {
          const detail = await api.musicChartSongs({ chart, apiBase, limit: 20 });
          /* 已经被更新的点击取代：丢弃，别覆盖用户正在看的那张榜 */
          if (chartToken !== state.charts.seq) return;
          state.charts.detail = { id: chartId, ...detail };
        } catch (error) {
          if (chartToken !== state.charts.seq) return;
          // 不要把整片列表清空，只在弹窗里提示这一条读不到
          state.charts.error = humanError(error);
        } finally {
          /* loading 也只由最新那次负责复位，否则旧请求会把新请求的转圈提前关掉 */
          if (chartToken === state.charts.seq) {
            state.charts.loading = false;
            if (state.route === 'song') render({ preserveScroll: true });
          }
        }
        return;
      }
}

/** chart-to-netease
 *  原 case 体（L694–L740），逐字搬出，仅末尾 break → return。 */
export async function __act_chart_to_netease(action, id, element, event) {
  {
        const chartPlatform = state.charts.platform && state.charts.platform !== 'all' ? state.charts.platform : (state.charts.detail?.platform || element.dataset.platform || '');
        const index = Number(element.dataset.index) || 0;
        const chartSongs = state.charts.detail?.songs || [];
        const song = chartSongs[index];
        if (!song) return;
        // 点榜单里的一首 = 从这首开始，把榜单剩下的歌一起排进队列：
        // 这样播完一首会自动接下一首（原来只加被点的那一首，播完就停）。
        const rest = chartSongs.slice(index);
        /*
         * 去重之后下标不能再用「点之前队列有多长」推算：中间被跳过几首，
         * 那个值就不再指向被点的这一首。改成记住第一条真正落位的 entry，
         * 播之前用 indexOf 现算下标；整条榜单都已在队列里时也照样跳到它。
         */
        const seen = buildQueuedKeySet();
        let added = 0;
        let firstEntry = null;
        for (const item of rest) {
          const beforeLength = state.songs.length;
          const entry = await addChartSongToQueue(item, {
            silent: true,
            platform: item.platform || chartPlatform,
            seenSet: seen,
          });
          if (!entry) continue;
          if (!firstEntry) firstEntry = entry;
          // 长度变长才是真新插进去的；命中已有条目时长度不变，不计入「连播 N 首」
          if (state.songs.length > beforeLength) added += 1;
        }
        if (firstEntry) {
          const at = state.songs.indexOf(firstEntry);
          state.songIndex = at >= 0 ? at : 0;
          render({ preserveScroll: true });
          playCurrentSong();
          toast(
            added > 1
              ? `已从「${song.title || '这首'}」开始连播 ${added} 首`
              : added === 1
                ? `已加入：${song.title || '这首'}`
                : `队列里已有这首，直接播放：${song.title || '这首'}`,
            'success'
          );
        } else {
          toast(`「${song.title || '这首'}」暂时找不到可播放版本`, 'info');
        }
        return;
      }
}

/** chart-import
 *  原 case 体（L741–L747），逐字搬出，仅末尾 break → return。 */
export async function __act_chart_import(action, id, element, event) {
  {
        const songs = state.charts.detail?.songs || [];
        if (!songs.length) return;
        const added = await addSongsToQueue(songs, { label: '转成网易云曲目' });
        toast(added ? `已加入 ${added} 首（其余在网易云没有可播版本）` : '这些曲目在网易云没有可播版本', added ? 'success' : 'info');
        return;
      }
}

/** live-connect
 *  原 case 体（L748–L757），逐字搬出，仅末尾 break → return。 */
export async function __act_live_connect(action, id, element, event) {
  {
        // 历史芯片自带 data-url（点击直接重连）；普通「连接」按钮读输入框
        const url = element.dataset.url || document.querySelector('#live-room-input')?.value?.trim() || '';
        if (!url) {
          toast('先粘贴直播间链接或房间号（B站 / 斗鱼 / 虎牙 / 抖音 / 快手等）', 'info');
          return;
        }
        await connectLiveRoom(url);
        return;
      }
}

/** live-disconnect
 *  原 case 体（L758–L761），逐字搬出，仅末尾 break → return。 */
export async function __act_live_disconnect(action, id, element, event) {
  disconnectLiveRoom(id);
        return;
}

/** bili-login
 *  原 case 体（L762–L774），逐字搬出，仅末尾 break → return。 */
export async function __act_bili_login(action, id, element, event) {
  {
        // B站登录窗口：登录 cookie 落在主会话里，弹幕鉴权马上能用；成功后重连即可
        const loginResult = await api.live.biliLogin().catch((error) => ({ ok: false, reason: humanError(error) }));
        if (loginResult?.ok) {
          toast('B站账号已登录，重新连接直播间即可', 'success');
          // 登录态刷新：卡片头部的「未登录」要立刻变成「已登录 · 昵称」
          await refreshBiliAccount(true);
        } else if (loginResult?.reason && loginResult.reason !== '窗口已关闭') {
          toast(loginResult.reason, 'info');
        }
        if (state.route === 'song') render({ preserveScroll: true });
        return;
      }
}

/** local-playlist-new
 *  原 case 体（L775–L813），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_new(action, id, element, event) {
  {
        openModal(`
          <div class="modal-backdrop" data-backdrop>
            <div class="modal kr-imp-modal is-narrow" role="dialog" aria-modal="true">
              <div class="modal-head">
                <div><h2>新建歌单</h2><p>只保存在本地，不影响任何音乐账号。</p></div>
                <button class="icon-btn" data-close>${icon('x')}</button>
              </div>
              <form class="modal-body kr-imp-body" id="local-pl-form">
                <label class="kr-imp-field">
                  <span class="kr-imp-field-label">歌单名称</span>
                  <input class="text-input" name="name" placeholder="例如：深夜循环" maxlength="40" autofocus />
                </label>
                <div class="modal-actions">
                  <button type="button" class="btn btn-ghost" data-close>取消</button>
                  <button class="btn btn-primary" type="submit">创建</button>
                </div>
              </form>
            </div>
          </div>
        `);
        const form = document.querySelector('#local-pl-form');
        if (form) {
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            const name = String(form.querySelector('[name="name"]')?.value || '').trim();
            const created = createLocalPlaylist(name);
            closeModal();
            if (!created) {
              toast('歌单名称不能为空', 'info');
              return;
            }
            state.localDetailId = created.id;
            render({ preserveScroll: true });
            toast(`已创建「${created.name}」`, 'success');
          });
        }
        return;
      }
}

/** local-playlist-open
 *  原 case 体（L814–L821），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_open(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        if (!id) return;
        state.localDetailId = id;
        state.myPlaylists.detail = null;
        render({ preserveScroll: true });
        return;
      }
}

/** local-playlist-close
 *  原 case 体（L822–L826），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_close(action, id, element, event) {
  {
        state.localDetailId = '';
        render({ preserveScroll: true });
        return;
      }
}

/** local-playlist-import
 *  原 case 体（L827–L833），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_import(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        const added = addSongsToLocalPlaylist(id, state.pickedSongs || []);
        render({ preserveScroll: true });
        toast(added ? `已导入 ${added} 首到本地歌单` : '队列里的歌都已经在这个歌单里了', added ? 'success' : 'info');
        return;
      }
}

/** local-playlist-play
 *  原 case 体（L834–L843），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_play(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        const pl = (state.localPlaylists || []).find((item) => item.id === id);
        if (!pl || !pl.songs?.length) return;
        state.songs = pl.songs.map((song) => ({ ...song }));
        state.songIndex = 0;
        saveSongs();
        await playSongAt(0, { preserveScroll: true });
        return;
      }
}

/** local-playlist-song
 *  原 case 体（L844–L854），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_song(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        const index = Number(element.dataset.index) || 0;
        const pl = (state.localPlaylists || []).find((item) => item.id === id);
        if (!pl || !pl.songs?.[index]) return;
        state.songs = pl.songs.map((song) => ({ ...song }));
        state.songIndex = index;
        saveSongs();
        await playSongAt(index, { preserveScroll: true });
        return;
      }
}

/** local-playlist-song-remove
 *  原 case 体（L855–L864），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_song_remove(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        const index = Number(element.dataset.index) || 0;
        const pl = (state.localPlaylists || []).find((item) => item.id === id);
        if (!pl || !pl.songs?.[index]) return;
        pl.songs.splice(index, 1);
        saveLocalPlaylists();
        render({ preserveScroll: true });
        return;
      }
}

/** local-playlist-remove
 *  原 case 体（L865–L881），逐字搬出，仅末尾 break → return。 */
export async function __act_local_playlist_remove(action, id, element, event) {
  {
        const id = element.dataset.id || '';
        const name = element.dataset.name || '这个歌单';
        const ok = await confirmDialog({
          title: '删除本地歌单',
          message: `「${name}」会从启动器里删除，只删本地，不影响任何音乐账号。`,
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        state.localPlaylists = (state.localPlaylists || []).filter((item) => item.id !== id);
        if (state.localDetailId === id) state.localDetailId = '';
        saveLocalPlaylists();
        render({ preserveScroll: true });
        toast('已删除本地歌单', 'success');
        return;
      }
}

/** my-playlist-song-remove
 *  原 case 体（L882–L901），逐字搬出，仅末尾 break → return。 */
export async function __act_my_playlist_song_remove(action, id, element, event) {
  {
        /*
         * 歌单行的「×」= 从「我的队列」移除这一首。
         * 账号歌单本身不会被改动（那是云端数据，我们只读不写）。
         */
        const index = Number(element.dataset.index) || 0;
        const detail = state.myPlaylists.detail;
        const song = (detail?.songs || [])[index];
        if (!song) return;
        const before = (state.pickedSongs || []).length;
        state.pickedSongs = (state.pickedSongs || []).filter((item) => !sameSongKey(item, song));
        const removed = before - state.pickedSongs.length;
        savePicked();
        render({ preserveScroll: true });
        toast(
          removed ? `已从我的队列移除「${song.title || '这一首'}」` : '这首不在我的队列里（账号歌单本身不会被改动）',
          removed ? 'success' : 'info'
        );
        return;
      }
}

/** detail-select-mode
 *  原 case 体（L902–L907），逐字搬出，仅末尾 break → return。 */
export async function __act_detail_select_mode(action, id, element, event) {
  {
        state.detailSelectMode = !state.detailSelectMode;
        if (!state.detailSelectMode) state.detailSelected = [];
        render({ preserveScroll: true });
        return;
      }
}

/** detail-select-add
 *  原 case 体（L908–L955），逐字搬出，仅末尾 break → return。 */
export async function __act_detail_select_add(action, id, element, event) {
  {
        const detail = state.myPlaylists.detail;
        const songs = detail?.songs || [];
        const chosen = (state.detailSelected || [])
          .slice()
          .sort((a, b) => a - b)
          .map((index) => songs[index])
          .filter(Boolean);
        if (!chosen.length) return;
        /*
         * 批量选择的去处可选 —— 我的队列，或用户自己新建的本地歌单。
         */
        const target =
          element.closest('.song-queue-brush')?.querySelector('[data-detail-target]')?.value || 'queue';
        if (target !== 'queue') {
          const addedLocal = addSongsToLocalPlaylist(target, chosen);
          state.detailSelectMode = false;
          state.detailSelected = [];
          render({ preserveScroll: true });
          toast(
            addedLocal ? `已加入「${(state.localPlaylists || []).find((p) => p.id === target)?.name || '本地歌单'}」 ${addedLocal} 首` : '这些歌已经在那个歌单里了',
            addedLocal ? 'success' : 'info'
          );
          return;
        }
        let added = 0;
        for (const song of chosen) {
          if (
            addToPicked({
              title: song.title,
              artist: song.artist,
              cover: song.cover,
              album: song.album,
              source: song.platform || detail?.platform || '',
              hash: song.hash,
              mid: song.mid,
              neteaseId: song.neteaseId,
            })
          ) {
            added += 1;
          }
        }
        state.detailSelectMode = false;
        state.detailSelected = [];
        render({ preserveScroll: true });
        toast(added ? `已加入我的队列 ${added} 首` : '这些歌已经在队列里了', added ? 'success' : 'info');
        return;
      }
}

/** detail-select-remove
 *  原 case 体（L956–L979），逐字搬出，仅末尾 break → return。 */
export async function __act_detail_select_remove(action, id, element, event) {
  {
        const detail = state.myPlaylists.detail;
        const songs = detail?.songs || [];
        const chosen = (state.detailSelected || [])
          .slice()
          .sort((a, b) => a - b)
          .map((index) => songs[index])
          .filter(Boolean);
        if (!chosen.length) return;
        const before = (state.pickedSongs || []).length;
        state.pickedSongs = (state.pickedSongs || []).filter(
          (item) => !chosen.some((song) => sameSongKey(item, song))
        );
        const removed = before - state.pickedSongs.length;
        savePicked();
        state.detailSelectMode = false;
        state.detailSelected = [];
        render({ preserveScroll: true });
        toast(
          removed ? `已从我的队列移除 ${removed} 首（账号歌单不受影响）` : '选中的歌都不在我的队列里',
          removed ? 'success' : 'info'
        );
        return;
      }
}

/** queue-select-mode
 *  原 case 体（L980–L986），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_select_mode(action, id, element, event) {
  {
        // 进入/退出批量选择（2026-11-18）
        state.queueSelectMode = !state.queueSelectMode;
        if (!state.queueSelectMode) state.queueSelected = [];
        render({ preserveScroll: true });
        return;
      }
}

/** queue-select-play
 *  原 case 体（L987–L1004），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_select_play(action, id, element, event) {
  {
        const picked = state.pickedSongs || [];
        const chosen = (state.queueSelected || [])
          .slice()
          .sort((a, b) => a - b)
          .map((index) => picked[index])
          .filter(Boolean)
          .map((item) => ({ ...item }));
        if (!chosen.length) return;
        state.songs = chosen;
        state.songIndex = 0;
        state.queueSelectMode = false;
        state.queueSelected = [];
        saveSongs();
        await playSongAt(0, { preserveScroll: true });
        toast(`正在播放选中的 ${chosen.length} 首`, 'success');
        return;
      }
}

/** queue-select-remove
 *  原 case 体（L1005–L1016），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_select_remove(action, id, element, event) {
  {
        const removeSet = new Set(state.queueSelected || []);
        if (!removeSet.size) return;
        const count = removeSet.size;
        state.pickedSongs = (state.pickedSongs || []).filter((_item, index) => !removeSet.has(index));
        savePicked();
        state.queueSelectMode = false;
        state.queueSelected = [];
        render({ preserveScroll: true });
        toast(`已从队列移除 ${count} 首（只删本地，不影响音乐账号）`, 'success');
        return;
      }
}

/** side-pl-more
 *  原 case 体（L1017–L1022），逐字搬出，仅末尾 break → return。 */
export async function __act_side_pl_more(action, id, element, event) {
  {
        // 左栏「查看全部歌单」展开/收起（2026-11-18）
        state.myPlaylists.sideShowAll = !state.myPlaylists.sideShowAll;
        renderKeepingSideScroll();
        return;
      }
}

/** side-pl-platform
 *  原 case 体（L1023–L1034），逐字搬出，仅末尾 break → return。 */
export async function __act_side_pl_platform(action, id, element, event) {
  {
        // 左栏「我的歌单」按平台筛选（2026-11-18），选择结果落盘，重启后保留
        const value = element.dataset.value || 'all';
        state.myPlaylists.sidePlatform = value;
        try {
          localStorage.setItem('vela:side-platform', value);
        } catch {
          /* 存储失败只是不记忆，不影响切换 */
        }
        renderKeepingSideScroll();
        return;
      }
}

/** live-panel-toggle
 *  原 case 体（L1035–L1041），逐字搬出，仅末尾 break → return。 */
export async function __act_live_panel_toggle(action, id, element, event) {
  {
        // 弹幕点歌折叠条展开/收起（2026-11-18）：重绘后保住左栏滚动位置，否则会跳回顶部
        const current = state.livePanelOpen == null ? state.liveRooms.length > 0 : Boolean(state.livePanelOpen);
        state.livePanelOpen = !current;
        renderKeepingSideScroll();
        return;
      }
}

/** live-disconnect-all
 *  原 case 体（L1042–L1044），逐字搬出，仅末尾 break → return。 */
export async function __act_live_disconnect_all(action, id, element, event) {
  disconnectBiliLive();
        return;
}

/** live-song-mode
 *  原 case 体（L1045–L1049），逐字搬出，仅末尾 break → return。 */
export async function __act_live_song_mode(action, id, element, event) {
  localStorage.setItem('vela:live-song-mode', id === 'now' ? 'now' : 'next');
        toast(`观众点歌将${id === 'now' ? '立即切过去播放' : '排在当前歌曲后面当下一个放'}`, 'info');
        render({ preserveScroll: true });
        return;
}

/** mini-expand
 *  原 case 体（L1050–L1052），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_expand(action, id, element, event) {
  setMiniExpanded(true);
        return;
}

/** mini-collapse
 *  原 case 体（L1053–L1055），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_collapse(action, id, element, event) {
  setMiniExpanded(false);
        return;
}

/** mini-open
 *  原 case 体（L1056–L1058），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_open(action, id, element, event) {
  navigate('song');
        return;
}

/** mini-toggle
 *  原 case 体（L1059–L1061），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_toggle(action, id, element, event) {
  playCurrentSong(true);
        return;
}

/** mini-mute / song-search-run
 *  原 case 体（L1063–L1066），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_mute(action, id, element, event) {
  {
        await runSongSearch();
        return;
      }
}

/** song-search-mode
 *  原 case 体（L1074–L1077），逐字搬出，仅末尾 break → return。 */
export async function __act_song_search_mode(action, id, element, event) {
  {
        setSongSearchMode(element.dataset.mode);
        return;
      }
}

/** song-search-add
 *  原 case 体（L1078–L1106），逐字搬出，仅末尾 break → return。 */
export async function __act_song_search_add(action, id, element, event) {
  {
        const item = state.songSearch.list?.[Number(element.dataset.index)];
        if (!item) return;
        /*
         * 忙锁不能再用 element.disabled：被禁用的按钮第二次 click 根本不派发，
         * 浏览器也就拼不出 dblclick —— 双击播放这条路会被自己堵死。
         * 改成 class 忙锁：只做一个「正在解析」的标记 + 防重入，按钮照常派发事件。
         */
        if (element.classList.contains('is-busy')) return;
        element.classList.add('is-busy');
        const lengthBefore = state.songs.length;
        try {
          const entry = await addChartSongToQueue(item, { silent: true });
          if (!entry) {
            toast(`「${item.title}」暂时找不到可播放版本`, 'info');
          } else if (state.songs.length > lengthBefore) {
            toast(`已加入：${item.title}`, 'success');
          } else {
            /*
             * 判重命中返回的是队列里已有的那条：说清楚是「已经有了」，
             * 别让用户以为又加了一首（顺便告诉他双击能直接放）。
             */
            toast(`队列里已有这首：${item.title}（双击那一行可直接播放）`, 'info');
          }
        } finally {
          element.classList.remove('is-busy');
        }
        return;
      }
}

/** song-mute
 *  原 case 体（L1107–L1109），逐字搬出，仅末尾 break → return。 */
export async function __act_song_mute(action, id, element, event) {
  toggleSongMute();
        return;
}

/** open-audio-fx
 *  原 case 体（L1110–L1112），逐字搬出，仅末尾 break → return。 */
export async function __act_open_audio_fx(action, id, element, event) {
  openAudioFxModal();
        return;
}

/** music-settings
 *  原 case 体（L1113–L1115），逐字搬出，仅末尾 break → return。 */
export async function __act_music_settings(action, id, element, event) {
  openMusicSettingsModal();
        return;
}

/** plaza-scroll
 *  原 case 体（L1116–L1120），逐字搬出，仅末尾 break → return。 */
export async function __act_plaza_scroll(action, id, element, event) {
  {
        // 「我的歌单」底部的引导条：把歌单广场滚进视野，不用自己一路滑
        document.querySelector('.song-app-scroll .plaza-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
}

/** fx-preset
 *  原 case 体（L1121–L1135），逐字搬出，仅末尾 break → return。 */
export async function __act_fx_preset(action, id, element, event) {
  {
        const next = setAudioFxPreset(element.dataset.value || 'off');
        // 小窗口里只换胶囊的选中态，窗口不关（方便连着试几个）
        document.querySelectorAll('#fx-pop .fx-chip').forEach((chip) => {
          chip.classList.toggle('active', chip.dataset.value === next);
        });
        const headLabel = document.querySelector('#fx-pop .fx-pop-head small');
        if (headLabel) headLabel.textContent = audioFxLabel();
        // 播放条上的音效按钮文字跟着变（弹窗开着时主界面不重绘，手动同步）
        // 注意：同步函数在 services/audio-fx.js 里叫 syncVolumeUi（连音量图标一起刷），
        // 以前这里写成 syncAudioFxUi()，一选预设就抛 ReferenceError，后面的重绘也不执行。
        syncVolumeUi();
        if (state.route === 'settings') render({ preserveScroll: true });
        return;
      }
}

/** close-fx-pop
 *  原 case 体（L1136–L1138），逐字搬出，仅末尾 break → return。 */
export async function __act_close_fx_pop(action, id, element, event) {
  closeFxPop();
        return;
}

/** mini-close
 *  原 case 体（L1139–L1154），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_close(action, id, element, event) {
  {
        const audio = document.querySelector('#song-audio');
        if (audio) {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
          audio.dataset.songKey = '';
          updateSongChrome();
        }
        // 关掉就等于关掉总开关：不然切一趟点歌台再回来，它又会自己冒出来
        setMiniEnabled(false);
        // 总开关被关了，界面上的小播放器开关也要跟着回到关位
        paintSwitches('toggle-mini-player', false);
        toast('小播放器已关闭，可在「设置 → 声音」或音乐页重新打开', 'info');
        return;
      }
}

/** toggle-mini-player
 *  原 case 体（L1155–L1162），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_mini_player(action, id, element, event) {
  {
        const next = !isMiniEnabled();
        setMiniEnabled(next);
        // 就地切状态：整页重绘会让滑块直接从终点出现，看不到位移过程
        paintSwitches('toggle-mini-player', next);
        toast(next ? '小播放器已打开' : '小播放器已关闭', next ? 'success' : 'info');
        return;
      }
}

/** mini-list
 *  原 case 体（L1163–L1168），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_list(action, id, element, event) {
  navigate('song');
        setTimeout(() => {
          document.querySelector('#song-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 120);
        return;
}

/** dock-list-toggle
 *  原 case 体（L1169–L1180），逐字搬出，仅末尾 break → return。 */
export async function __act_dock_list_toggle(action, id, element, event) {
  {
        // 底部播放条上方的播放列表浮层：再点一次收起
        state.dockListOpen = !state.dockListOpen;
        render({ preserveScroll: true });
        if (state.dockListOpen) {
          // 展开后把当前曲目滚到可见区（队列长的时候默认停在顶部看不到"正在播放"）
          setTimeout(() => {
            document.querySelector('#song-dock-queue .dock-queue-row.is-active')?.scrollIntoView({ block: 'center' });
          }, 40);
        }
        return;
      }
}

/** locate-current
 *  原 case 体（L1181–L1184），逐字搬出，仅末尾 break → return。 */
export async function __act_locate_current(action, id, element, event) {
  {
        locateCurrentPlaying();
        return;
      }
}

/** dock-open-list
 *  原 case 体（L1185–L1194），逐字搬出，仅末尾 break → return。 */
export async function __act_dock_open_list(action, id, element, event) {
  if ((state.songTab || 'queue') !== 'queue') {
          state.songTab = 'queue';
          localStorage.setItem('vela:song-tab', 'queue');
          render({ preserveScroll: true });
        }
        setTimeout(() => {
          document.querySelector('#song-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
        return;
}

/** song-select
 *  原 case 体（L1195–L1220），逐字搬出，仅末尾 break → return。 */
export async function __act_song_select(action, id, element, event) {
  {
        const selectIndex = Number(element.dataset.index) || 0;
        if (element.dataset.queue === 'picked') {
          if (state.queueSelectMode) {
            // 批量选择模式：点行只切换勾选，不播放
            const selected = new Set(state.queueSelected || []);
            if (selected.has(selectIndex)) selected.delete(selectIndex);
            else selected.add(selectIndex);
            state.queueSelected = [...selected].sort((a, b) => a - b);
            render({ preserveScroll: true });
            return;
          }
          // 「我的队列」里的行：先把队列装进播放列表，再播这一首
          await playPickedAt(selectIndex);
        } else {
          // 统一走 playSongAt：它会先给没有 url 的曲目补解析（懒解析），再播放
          await playSongAt(selectIndex, { preserveScroll: true });
        }
        // 从底部播放列表里点的：重绘后把新的「正在播放」行滚回视野中间
        if (state.dockListOpen) {
          setTimeout(() => {
            document.querySelector('#song-dock-queue .dock-queue-row.is-active')?.scrollIntoView({ block: 'center' });
          }, 40);
        }
        return;
      }
}

/** recent-play
 *  原 case 体（L1221–L1231），逐字搬出，仅末尾 break → return。 */
export async function __act_recent_play(action, id, element, event) {
  {
        // 左栏「最近播放」：点一下把这首重新放进队列并立即播放
        const index = Number(element.dataset.index) || 0;
        const song = (state.recentSongs || [])[index];
        if (!song) return;
        queueRawSongs([song], { origin: 'pick' });
        addToPicked(song);
        const position = state.songs.findIndex((entry) => sameSongKey(song, entry));
        if (position >= 0) await playSongAt(position, { preserveScroll: true });
        return;
      }
}

/** queue-restore
 *  原 case 体（L1232–L1243），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_restore(action, id, element, event) {
  {
        // 把被「整张播放」替换掉的队列装回来（2026-11-18）
        const backup = state.queueBackup;
        if (!backup || !backup.songs?.length) return;
        state.songs = backup.songs;
        state.songIndex = Math.max(0, Math.min(Number(backup.index) || 0, state.songs.length - 1));
        state.queueBackup = null;
        saveSongs();
        render({ preserveScroll: true });
        toast(`已恢复上一个队列（${state.songs.length} 首）`, 'success');
        return;
      }
}

/** queue-seg-toggle
 *  原 case 体（L1244–L1252），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_seg_toggle(action, id, element, event) {
  {
        // 队列按来源分段的展开/收起（2026-11-18 恢复）：长歌单段默认只露当前播放附近
        const seg = element.dataset.seg || '';
        if (!seg) return;
        if (!state.queueExpanded) state.queueExpanded = {};
        state.queueExpanded[seg] = !state.queueExpanded[seg];
        render({ preserveScroll: true });
        return;
      }
}

/** queue-filter-clear
 *  原 case 体（L1254–L1258），逐字搬出，仅末尾 break → return。 */
export async function __act_queue_filter_clear(action, id, element, event) {
  {
        state.queueFilter = '';
        render({ preserveScroll: true });
        return;
      }
}

/** song-play
 *  原 case 体（L1259–L1262），逐字搬出，仅末尾 break → return。 */
export async function __act_song_play(action, id, element, event) {
  {
        playCurrentSong(true);
        return;
      }
}

/** mini-next / mini-prev / song-next / song-prev
 *  原 case 体（L1266–L1278），逐字搬出，仅末尾 break → return。 */
export async function __act_mini_next(action, id, element, event) {
  {
        if (!state.songs.length) return;
        const forward = action === 'song-next' || action === 'mini-next';
        const options = { skipRender: state.route !== 'song' };
        if (forward && state.playMode === 'shuffle') {
          await playSongAt(randomSongIndex(), options);
          return;
        }
        const step = forward ? 1 : -1;
        const next = (state.songIndex + step + state.songs.length) % state.songs.length;
        await playSongAt(next, options);
        return;
      }
}

/** cycle-play-mode
 *  原 case 体（L1279–L1281），逐字搬出，仅末尾 break → return。 */
export async function __act_cycle_play_mode(action, id, element, event) {
  cyclePlayMode();
        return;
}

/** song-remove
 *  原 case 体（L1282–L1300），逐字搬出，仅末尾 break → return。 */
export async function __act_song_remove(action, id, element, event) {
  {
        const index = Number(element.dataset.index) || 0;
        if (element.dataset.queue === 'picked') {
          // 队列页的行来自「我的队列」，删的是 pickedSongs，不是当前播放列表
          const picked = state.pickedSongs || [];
          if (index < 0 || index >= picked.length) return;
          picked.splice(index, 1);
          savePicked();
          // 选择下标会整体前移，直接清空避免删错
          state.queueSelected = [];
          render({ preserveScroll: true });
          return;
        }
        state.songs.splice(index, 1);
        state.songIndex = Math.max(0, Math.min(state.songIndex, state.songs.length - 1));
        saveSongs();
        render({ preserveScroll: true });
        return;
      }
}

/** song-clear
 *  原 case 体（L1301–L1317），逐字搬出，仅末尾 break → return。 */
export async function __act_song_clear(action, id, element, event) {
  {
        /*
         * 队列页的「清空」清的是「我的队列」（pickedSongs），
         * 以前只清 state.songs，界面上看着像点了没反应。
         * 同时停掉当前播放列表，避免头歌词还挂着已删的歌。
         */
        state.pickedSongs = [];
        savePicked();
        state.songs = [];
        state.songIndex = 0;
        state.queueSelected = [];
        state.queueSelectMode = false;
        saveSongs();
        render({ preserveScroll: true });
        toast('队列已清空（只删本地，不影响音乐账号）', 'success');
        return;
      }
}

/** start-select
 *  原 case 体（L1318–L1324），逐字搬出，仅末尾 break → return。 */
export async function __act_start_select(action, id, element, event) {
  {
        state.startGameId = id;
        localStorage.setItem('vela:start-game', id);
        render({ preserveScroll: false });
        loadGameNotices(id);
        return;
      }
}

/** start-selected
 *  原 case 体（L1325–L1423），逐字搬出，仅末尾 break → return。 */
export async function __act_start_selected(action, id, element, event, via = '') {
  {
        let game = state.games.find((item) => item.id === id);
        if (!game) return;
        if (!game.installed) {
          // 渲染层的状态可能比主进程旧（比如刚切过服务器 / 盘符刚接上）：
          // 先跟主进程核对一次，别动不动就把好好的游戏当成「没装」。
          try {
            const fresh = await api.getState();
            if (fresh) {
              state.games = fresh.games || state.games;
              state.settings = fresh.settings || state.settings;
              state.stats = fresh.stats || state.stats;
              applySettings();
              updateChrome();
              render({ preserveScroll: true });
              game = state.games.find((item) => item.id === id);
            }
          } catch {
            /* 取不到就按原来的判断走 */
          }
          if (!game) return;
        }
        if (!game.installed) {
          if (game.builtin) await handleAction('detect-game', id, element);
          else openGameModal(id);
          return;
        }
        /*
         * 启动中状态机（2026-11-23 用户要求）：点下去立刻置「启动中…」并禁用按钮，
         * 防止 await launch 期间重复点击又拉起一个进程；游戏真正 running 后由
         * onState 清掉 launchingGames，界面才切成运行计时态。
         * 这段是同步的：两次快速点击到这里，先到的 push、后到的 includes 命中直接 break。
         */
        if (!Array.isArray(state.launchingGames)) state.launchingGames = [];
        if (state.launchingGames.includes(id)) return;
        state.launchingGames.push(id);
        paintStartLaunching(id, true);
        let result;
        try {
          result = await api.games.launch(id, via ? { via } : undefined);
        } catch (error) {
          // launch 抛异常也要解锁，否则按钮永久禁用
          state.launchingGames = state.launchingGames.filter((x) => x !== id);
          paintStartLaunching(id, false);
          throw error;
        }
        if (result.ok) {
          playUiSound('launch');
          /*
           * 兜底：15 秒内主进程没推 running（进程识别慢 / 压根没起来）就解锁，
           * 免得「启动中…」永远转下去。正常路径下 onState 会更早清掉。
           */
          setTimeout(() => {
            if (!state.launchingGames.includes(id)) return;
            const stillGame = state.games.find((x) => x.id === id);
            if (stillGame && stillGame.running) return;
            state.launchingGames = state.launchingGames.filter((x) => x !== id);
            paintStartLaunching(id, false);
          }, 15000);
        } else {
          // 提权重启 / 失败：先解锁（提权后是另一个进程实例，锁本来就带不过去）
          state.launchingGames = state.launchingGames.filter((x) => x !== id);
          paintStartLaunching(id, false);
          if (result.elevationRequired) {
            /*
             * 终末地的 740 是官方客户端硬限制（非提权创建进程直接 failed to create
             * game process 740），绕不过去。
             *
             * 2026-11-25 改造：这里原来直接 confirmDialog 问「要不要以管理员重启」，
             * 用户的原话是「不要是我一点启动游戏，右下角就一堆提示了」——
             * 一个确认框 + 一条错误 toast + 可能的第二条 toast，三样一起来。
             *
             * 现在改成：只有「没开过开关 + 没点过不再提醒 + 确实不是管理员」时，
             * 才用那个三选一的询问框问一次；问过了/被叫停了就直接按普通权限继续
             * （普通权限下终末地会退到「把官方启动器打开，你自己点一下」）。
             * 全程最多一条提示，不再堆叠。
             */
            const asked = await maybeAskElevationForGame();
            if (asked) {
              const relaunched = await api.relaunchAdmin({ launchGameId: id });
              if (relaunched && relaunched.ok === false && relaunched.error) {
                toast(relaunched.error, 'error');
              }
              return;
            }
            /* 用户选择暂不提权：按普通权限再试一次，走「手动打开官方启动器」兜底 */
            try {
              const retry = await api.games.launch(id, via ? { via } : undefined);
              if (!retry.ok && retry.error) toast(retry.error, 'error');
              else if (retry.ok) playUiSound('launch');
            } catch (e) {
              toast((e && e.message) || '启动失败', 'error');
            }
          } else if (result.code === 'LAUNCHER_NOT_FOUND' && game.builtinKey === 'azurpromilia') {
            const picked = await api.pick.executable();
            if (picked && pathBasename(String(picked).trim()).toLowerCase() === 'launcher.exe') {
              await saveAzurLauncherPath(String(picked).trim());
              toast('路径已保存，请再点一次「启动器托管启动」', 'success');
              render();
            } else if (picked) {
              toast(`请选择官方启动器目录里的 launcher.exe，而不是 ${picked}`, 'error');
            }
          } else if (result.code === 'LAUNCHER_NOT_FOUND' && game.builtinKey === 'silverpalace') {
            const servers = Array.isArray(game.servers) ? game.servers : [];
            const active = servers.find((s) => s.id === game.activeServerId) || servers[0] || null;
            const channel = String((active && active.channel) || 'official');
            const channelLabel = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
            const choice = await confirmDialog({
              title: `缺少白银之城${channelLabel}启动器`,
              message: `${result.error}\n\n没有对应渠道的官方启动器就无法完成登录握手，不能用其它渠道启动器代替。\n已经装在其它目录？选「指定已有启动器」；还没装就下载官方安装包。`,
              confirmText: '下载安装包',
              thirdText: '指定已有启动器',
              cancelText: '稍后处理',
              danger: false,
            });
            if (choice === 'third') {
              const picked = await api.pick.executable();
              const expected = channel === 'global' ? 'SilverPalaceLauncherGlobal.exe' : 'SilverPalaceLauncherCN.exe';
              if (picked && pathBasename(String(picked).trim()).toLowerCase() === expected.toLowerCase()) {
                await saveSilverLauncherSetting({ [`silverLauncherExe_${channel}`]: String(picked).trim() });
                toast('路径已保存，请再点一次开始游戏', 'success');
              } else if (picked) {
                toast(`请选择 ${expected}，而不是 ${picked}`, 'error');
              }
            } else if (choice === true && api.silver && typeof api.silver.downloadInstaller === 'function') {
              const dl = await api.silver.downloadInstaller(channel).catch((e) => ({ ok: false, error: e?.message }));
              if (dl && dl.ok) toast('官方安装包已开始下载，进度看「下载」页；装好后再点开始游戏', 'success');
              else toast((dl && dl.error) || '下载失败，请稍后从游戏页的安装包按钮重试', 'error');
            }
          } else {
            toast(result.error, 'error');
          }
        }
        return;
      }
}

/** start-render-api
 *  原 case 体（L1424–L1451），逐字搬出，仅末尾 break → return。 */
export async function __act_start_render_api(action, id, element, event) {
  {
        /*
         * 启动页「开始游戏」正下方的渲染后端开关（DX11 / DX12 / 默认）。
         *
         * 走专用通道 games:render-api，只改 renderApi 一个键。不用 games:update：
         * 那个接口要整份表单（缺 name 直接报错，字段补齐又可能把用户改过的名字、
         * 启动参数覆盖成默认值），为切一个开关冒这个风险不值得。
         */
        const game = state.games.find((item) => item.id === id);
        if (!game) return;
        const mode = String((element && element.dataset && element.dataset.mode) || 'default');
        if ((game.renderApi || 'default') === mode) return;
        try {
          const updated = await api.games.setRenderApi(id, mode);
          if (updated && typeof updated === 'object') Object.assign(game, updated);
          else game.renderApi = mode;
          render({ preserveScroll: true });
          toast(
            mode === 'default'
              ? '已改回跟随游戏默认，下次启动生效'
              : `下次启动用 DirectX ${mode === 'dx12' ? 12 : 11}`,
            'success'
          );
        } catch (error) {
          toast((error && error.message) || '切换渲染后端失败', 'error');
        }
        return;
      }
}

/** start-server
 *  原 case 体（L1452–L1455），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server(action, id, element, event) {
  await switchServerProfile(element.dataset.game, element.dataset.server, { launch: true });
        return;
}

/** open-nte-update
 *  原 case 体（L1456–L1477），逐字搬出，仅末尾 break → return。 */
export async function __act_open_nte_update(action, id, element, event) {
  {
        /*
         * 异环本体正式更新：资源只有官方启动器下得动，我们只负责把官方启动页拉起来。
         * purpose='update' 让主进程：不自动点「预下载」（那是下一版）、也不点「开始游戏」，
         * 官方启动页自己会先检测并下载本体资源。
         */
        const game = state.games.find((item) => item.id === id);
        if (!game) return;
        const result = await api.games.launch(id, { purpose: 'update' });
        if (result && result.ok) {
          playUiSound('launch');
          toast(
            result.reused
              ? '官方启动页已经开着，切过去它会先更新本体'
              : '已打开官方启动页，它会先检查并更新本体资源',
            'success'
          );
        } else {
          toast((result && result.error) || '打开官方启动页失败', 'error');
        }
        return;
      }
}

/** open-nte-predownload
 *  原 case 体（L1478–L1501），逐字搬出，仅末尾 break → return。 */
export async function __act_open_nte_predownload(action, id, element, event) {
  {
        /*
         * 异环本体预下载：资源只有官方启动器下得动（登录态换腾讯云 STS + PatcherXML0
         * 私有加密清单 + .sig 验签），我们只负责把官方启动页拉起来。
         *
         * purpose='predownload' 让主进程：不自动点「开始游戏」（那是直接进游戏）、
         * 不刷新最近游玩、也绝不杀掉已经开着的官方启动器 —— 用户可能正靠它下载。
         */
        const game = state.games.find((item) => item.id === id);
        if (!game) return;
        const result = await api.games.launch(id, { purpose: 'predownload' });
        if (result && result.ok) {
          playUiSound('launch');
          toast(
            result.reused
              ? '官方启动页已经开着，切过去点「预下载」就行'
              : '已打开官方启动页，在页面里点「预下载」开始下载',
            'success'
          );
        } else {
          toast((result && result.error) || '打开官方启动页失败', 'error');
        }
        return;
      }
}

/** start-update-game
 *  原 case 体（L1502–L1598），逐字搬出，仅末尾 break → return。 */
export async function __act_start_update_game(action, id, element, event) {
  {
        // dock 主按钮的「更新游戏」：直接应用官方更新，完成/失败后按钮都会变回去。
        // 进度显示靠全局 onPredownloadProgress 订阅直接改按钮文字，不整页重绘。
        const game = state.games.find((item) => item.id === id);
        if (!game) return;
        /*
         * 只挡「这一款游戏自己」正在更新的情况，不再全局互斥。
         * 以前是 `if (state.gameUpdate)` 一个槽，终末地更新时方舟就点不动，
         * 提示「已经有更新在进行中了」—— 两款游戏其实互不相干。
         */
        if (typeof gameUpdateOf === 'function' && gameUpdateOf(game.id)) {
          toast(`${game.name} 正在更新，等它跑完再点`, 'info');
          return;
        }
        const server = (game.servers || []).find((item) => item.active) || (game.servers || [])[0];
        if (!server) return;
        const jobId = `dock-update-${game.id}-${Date.now()}`;
        if (typeof setGameUpdate === 'function') {
          setGameUpdate(game.id, { jobId, label: '正在准备更新…', percent: 0, minimized: false });
        }
        /*
         * 统一面板也跟着起：从这一刻起，启动页「开始游戏」上方就有一块进度。
         * 没这一句的话，下载真正开始前那段（校验清单、算差异）用户看到的还是空面板。
         */
        if (typeof setTaskState === 'function') {
          setTaskState({
            gameId: game.id,
            kind: 'update',
            jobId,
            gameName: game.name || '',
            serverName: server.name || '',
            label: '正在准备更新…',
            percent: 0,
            stats: '',
          });
        }
        render({ preserveScroll: true });
        try {
          /*
           * 终末地的「更新游戏」必须走后端那条复合入口（有 Diffs 就用预下载包，没有就走
           * 逐文件校验）。之前统一丢给 predownload.apply，没预下载过的人点下去只会收到
           * 「预下载内容不完整，请先把预下载跑完」——而预下载包官方这次可能压根没发，
           * 等于把唯一能更新的路堵死了。方舟同理，走自己的整包清单。
           */
          const result =
            game.builtinKey === 'arknights'
              ? await api.endfield.updateArknightsGame({ jobId })
              : game.builtinKey === 'endfield'
                ? await api.endfield.updateGame({ jobId })
                : await api.predownload.apply({ gameId: game.id, serverId: server.id, jobId });
          if (result && result.cancelled) toast('更新已取消', 'info');
          else if (result && result.code === 'NEED_ELEVATION') {
            /*
             * 权限预检没过：这是「动不了文件」，不是「文件被占用」。下载还没开始，
             * 这时候弹 UAC 是代价最小的时候。用户点了才重启，不点就什么都不做。
             */
            const go = await confirmDialog({
              title: '需要管理员权限',
              message: `${result.reason || '这个游戏目录当前不允许普通权限写入。'} 可以让启动器以管理员身份重新打开，然后接着更新吗？（会弹一次系统的用户账户控制提示）`,
              confirmText: '以管理员身份重启',
              danger: false,
            });
            if (go) {
              if (typeof clearGameUpdate === 'function') clearGameUpdate(game.id);
              render({ preserveScroll: true });
              await api.relaunchAdmin({ updateGameId: game.id, updateServerId: server.id });
              return;
            }
            toast('已取消更新：这个目录需要管理员权限才能写入', 'info');
          } else if (result && result.ok === false) toast('更新没有完成，部分文件校验失败', 'error');
          else {
            const version = String(result?.tag || result?.version || '');
            /*
             * 异环这条只更 NTELauncher 那层资源，版本号也不是游戏版本。先说「已更新到
             * 1.0.7.1029，可以开始游戏了」，用户会以为游戏本体升了级，接着发现版本没动。
             */
            if (game.builtinKey === 'neverness') {
              toast(
                version
                  ? `启动器资源已更新到 ${version}；游戏本体如有新版本，打开异环启动器时会自动补`
                  : '启动器资源已更新；游戏本体如有新版本，打开异环启动器时会自动补',
                'info'
              );
            } else {
              toast(version ? `已更新到 ${version}，可以开始游戏了` : '更新完成，可以开始游戏了', 'success');
            }
          }
        } catch (error) {
          toast(`更新失败：${humanError(error)}`, 'error');
        } finally {
          if (typeof clearGameUpdate === 'function') clearGameUpdate(game.id);
          // 面板跟着收：更新结束（成功/失败/取消）后启动页不该再挂着一条进度。
          if (typeof setTaskState === 'function') setTaskState(null);
          render({ preserveScroll: true });
        }
        return;
      }
}

/** bg-cycle / bg-pin
 *  原 case 体（L1600–L1638），逐字搬出，仅末尾 break → return。 */
export async function __act_bg_cycle(action, id, element, event) {
  {
        const game =
          state.games.find((item) => item.id === state.startGameId) ||
          state.games.find((item) => item.installed) ||
          state.games[0];
        if (!game) return;
        const cands = bgCandidatesFor(game);
        if (cands.length < 2) return;
        let notice = '';
        let noticeType = 'success';
        if (action === 'bg-pin') {
          const map = pinnedBgMap();
          const cur = currentBgPick(game);
          const willPin = map[game.id] !== cur;
          if (willPin) map[game.id] = cur;
          else delete map[game.id];
          try {
            localStorage.setItem('vela:pinned-bg', JSON.stringify(map));
          } catch {
            /* 本地存储不可用就只在本次会话生效 */
          }
          notice = willPin ? '已固定当前背景，之后就用这张' : '已取消固定，下次自动换背景';
          noticeType = willPin ? 'success' : 'info';
        } else {
          const dirSource = element && element.dataset ? element.dataset.dir : '1';
          const dir = Number(dirSource) >= 0 ? 1 : -1;
          const cur = currentBgPick(game);
          let idx = cands.indexOf(cur);
          if (idx < 0) idx = 0;
          idx = (idx + dir + cands.length) % cands.length;
          state.bgPick = state.bgPick || {};
          state.bgPick[game.id] = cands[idx];
        }
        // 从面板里操作的，重绘后保持面板打开，方便连续切换 / 取消固定
        state.bgPanelOpen = true;
        render({ preserveScroll: true });
        if (notice) toast(notice, noticeType);
        return;
      }
}

/** toggle-bg-panel
 *  原 case 体（L1639–L1649），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_bg_panel(action, id, element, event) {
  {
        // 只切 DOM、不重绘：重绘会重建 <video>，会先闪一下静态图
        const panel = document.querySelector('#start-bg-panel');
        if (!panel) return;
        const open = panel.hidden;
        panel.hidden = !open;
        state.bgPanelOpen = open;
        document.querySelector('.start-video-tools')?.classList.toggle('is-open', open);
        element?.setAttribute('aria-expanded', open ? 'true' : 'false');
        return;
      }
}

/** refresh-start-art
 *  原 case 体（L1650–L1684），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_start_art(action, id, element, event) {
  {
        /*
         * 手动重抓启动页动态背景。自动预取只在启动后跑（失败最多补三次），
         * 网络恢复后用户没办法自己触发；清过背景缓存的人也会看到「只有静态图」。
         * 这里按当前游戏单独抓一次，成功后主进程会 pushState 重绘。
         */
        const game =
          state.games.find((item) => item.id === state.startGameId) ||
          state.games.find((item) => item.installed) ||
          state.games[0];
        if (!game) return;
        if (!api.refreshStartArt) {
          toast('当前版本不支持重新获取动态背景', 'info');
          return;
        }
        const label = element.querySelector('span');
        const originalLabel = label ? label.textContent : '';
        if (label) label.textContent = '获取中…';
        element.disabled = true;
        try {
          const result = await api.refreshStartArt(game.id);
          if (result && result.video) {
            toast('动态背景已就绪，正在切换', 'success');
          } else {
            toast(result && result.reason ? result.reason : '没取到官方动态背景，稍后再试', 'info');
          }
        } catch (error) {
          toast(humanError(error), 'error');
        } finally {
          if (label) label.textContent = originalLabel || '重新获取动态背景';
          element.disabled = false;
          state.bgPanelOpen = true;
        }
        return;
      }
}

/** start-server-menu
 *  原 case 体（L1685–L1702），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_menu(action, id, element, event) {
  {
        /*
         * 面板开合只切 DOM 类名，不再整页重绘：
         * 之前每展开一次就重建 .start-art，<video> 从零加载，
         * 于是先闪一下静态版本图，看起来像重新打开启动页。
         */
        const dock = document.querySelector('.start-dock');
        if (!dock) return;
        const screen = document.querySelector('.start-screen');
        const next = !dock.classList.contains('is-menu-open');
        state.startServerMenu = next;
        dock.classList.toggle('is-menu-open', next);
        screen?.classList.toggle('dock-open', next);
        dock
          .querySelector('.start-server-pick')
          ?.setAttribute('aria-expanded', next ? 'true' : 'false');
        return;
      }
}

/** start-server-pick
 *  原 case 体（L1703–L1706），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_pick(action, id, element, event) {
  await switchServerProfile(element.dataset.game, element.dataset.server, { launch: false });
        return;
}

/** start-server-setup
 *  原 case 体（L1707–L1711），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_setup(action, id, element, event) {
  closeStartServerMenu();
        openServerSetupDialog(element.dataset.game, element.dataset.server);
        return;
}

/** start-server-guide
 *  原 case 体（L1712–L1715），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_guide(action, id, element, event) {
  openServerSwitchGuide({ returnToManager: element.dataset.game || '' });
        return;
}

/** start-server-manage
 *  原 case 体（L1716–L1719），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_manage(action, id, element, event) {
  closeStartServerMenu();
        openStartServerManager(element.dataset.game);
        return;
}

/** export-start-video
 *  原 case 体（L1720–L1742），逐字搬出，仅末尾 break → return。 */
export async function __act_export_start_video(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === (state.startGameId || ''));
        const target = game || state.games.find((item) => item.backgroundVideo);
        if (!target) {
          toast('这个游戏还没有动态背景', 'info');
          return;
        }
        const label = element.querySelector('span');
        const originalLabel = label ? label.textContent : '';
        if (label) label.textContent = '保存中…';
        element.disabled = true;
        try {
          const result = await api.exportStartVideo(target.id);
          if (!result || result.cancelled) return;
          toast(`动图已保存（${fmtBytes(result.bytes || 0)}）`, 'success');
        } catch (error) {
          toast(humanError(error), 'error');
        } finally {
          if (label) label.textContent = originalLabel || '保存动图';
          element.disabled = false;
        }
        return;
      }
}

/** toggle-start-video
 *  原 case 体（L1743–L1758），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_start_video(action, id, element, event) {
  {
        const video = liveStartVideo();
        if (!video) return;
        if (video.paused) {
          // 用户主动恢复播放
          video.dataset.userPaused = '0';
          video.play().catch(() => {});
        } else {
          // 用户主动暂停：打标记，才允许被记住
          video.dataset.userPaused = '1';
          video.pause();
        }
        updateStartVideoToggle(video.paused);
        rememberStartVideoPaused(state.startGameId || '', video.paused);
        return;
      }
}

/** start-server-done
 *  原 case 体（L1759–L1761），逐字搬出，仅末尾 break → return。 */
export async function __act_start_server_done(action, id, element, event) {
  closeModal();
        return;
}

/** start-detect
 *  原 case 体（L1762–L1769），逐字搬出，仅末尾 break → return。 */
export async function __act_start_detect(action, id, element, event) {
  {
        // 从启动页进来时先收起菜单：检测完页面会重绘，菜单留着会挡住新的服务器列表
        closeStartServerMenu();
        const result = await api.games.detect(element.dataset.game || undefined);
        if (result.ok) toast('检测完成，服务器路径已更新', 'success');
        else toast(result.error || '没有检测到新的客户端', 'info');
        return;
      }
}

/** start-link
 *  原 case 体（L1770–L1776），逐字搬出，仅末尾 break → return。 */
export async function __act_start_link(action, id, element, event) {
  {
        const gameId = element.dataset.game;
        if (!gameId) return;
        closeStartServerMenu();
        openLinkModal(gameId);
        return;
      }
}

/** wegame-convert
 *  原 case 体（L1777–L1785），逐字搬出，仅末尾 break → return。 */
export async function __act_wegame_convert(action, id, element, event) {
  {
        // 鸣潮 WeGame 版转换：
        // 把官方启动器版客户端硬链接进 WeGame 的 downloading\2002137\，
        // 之后在 WeGame 里点「继续下载」补齐渠道件（TPS 登录件那 <1GB）即可启动。
        // 这条链路只写 WeGame 自己的目录，绝不碰官方版本体。
        closeStartServerMenu();
        openWeGameConvertModal(element.dataset.game);
        return;
      }
}

/** back-home
 *  原 case 体（L1786–L1788），逐字搬出，仅末尾 break → return。 */
export async function __act_back_home(action, id, element, event) {
  navigate('home');
        return;
}

/** toggle-start-nav
 *  原 case 体（L1790–L1797），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_start_nav(action, id, element, event) {
  setStartNavOpen(!document.body.classList.contains('start-nav-open')).catch(() => {});
        return;
}

/** close-start-nav
 *  原 case 体（L1798–L1800），逐字搬出，仅末尾 break → return。 */
export async function __act_close_start_nav(action, id, element, event) {
  setStartNavOpen(false).catch(() => {});
        return;
}

/** continue-game
 *  原 case 体（L1802–L1805），逐字搬出，仅末尾 break → return。 */
export async function __act_continue_game(action, id, element, event) {
  state.startGameId = id;
        navigate('start');
        return;
}

/** minimize-window
 *  原 case 体（L1806–L1808），逐字搬出，仅末尾 break → return。 */
export async function __act_minimize_window(action, id, element, event) {
  await api.minimizeWindow();
        return;
}

/** window-minimize
 *  原 case 体（L1809–L1811），逐字搬出，仅末尾 break → return。 */
export async function __act_window_minimize(action, id, element, event) {
  await api.minimizeWindow();
        return;
}

/** window-maximize
 *  原 case 体（L1812–L1816），逐字搬出，仅末尾 break → return。 */
export async function __act_window_maximize(action, id, element, event) {
  if (state.startNavExpanded) await setStartNavOpen(false, { instant: true }).catch(() => {});
        await api.toggleMaximize();
        return;
}

/** window-close
 *  原 case 体（L1817–L1819），逐字搬出，仅末尾 break → return。 */
export async function __act_window_close(action, id, element, event) {
  await api.closeWindow();
        return;
}

/** scroll-library
 *  原 case 体（L1820–L1832），逐字搬出，仅末尾 break → return。 */
export async function __act_scroll_library(action, id, element, event) {
  {
        const scroll = () => {
          const section = document.querySelector('#home-library');
          if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
        if (state.route !== 'home') {
          navigate('home', { silent: true });
          window.setTimeout(scroll, 80);
        } else {
          scroll();
        }
        return;
      }
}

/** add-game
 *  原 case 体（L1833–L1835），逐字搬出，仅末尾 break → return。 */
export async function __act_add_game(action, id, element, event) {
  openGameModal();
        return;
}

/** create-desktop-shortcut
 *  原 case 体（L1836–L1844），逐字搬出，仅末尾 break → return。 */
export async function __act_create_desktop_shortcut(action, id, element, event) {
  {
        try {
          const result = await api.createDesktopShortcut();
          toast(result.existed ? '桌面快捷方式已更新' : '桌面快捷方式已创建', 'success');
        } catch (error) {
          toast(`创建快捷方式失败：${error.message}`, 'error');
        }
        return;
      }
}

/** edit-game
 *  原 case 体（L1845–L1847），逐字搬出，仅末尾 break → return。 */
export async function __act_edit_game(action, id, element, event) {
  openGameModal(id);
        return;
}

/** detect-game
 *  原 case 体（L1848–L1867），逐字搬出，仅末尾 break → return。 */
export async function __act_detect_game(action, id, element, event) {
  {
        const game = state.games.find((g) => g.id === id);
        const result = await api.games.detect(id);
        if (result.ok) {
          toast(`已找到 ${game ? game.name : '游戏'} 的安装位置`, 'success');
        } else {
          /*
           * 快速路径（注册表 + 固定目录）没找到，再做一次全盘扫描兜底：
           * 扫到的客户端列成选择界面，让用户勾选要添加的
           * （2026-11-30，参考 Starward 的全盘扫描 + MD5 表匹配）。
           */
          if (typeof openDeepScanPicker === 'function') {
            openDeepScanPicker(id);
          } else {
            toast(`${result.error || '没有自动检测到'}，可以手动选择启动程序`, 'info');
            if (game) openGameModal(id);
          }
        }
        return;
      }
}

/** download-game
 *  原 case 体（L1869–L1872），逐字搬出，仅末尾 break → return。 */
export async function __act_download_game(action, id, element, event) {
  closeStartServerMenu();
        openGameDownloadModal(id);
        return;
}

/** start-pick-path
 *  原 case 体（L1874–L1882），逐字搬出，仅末尾 break → return。 */
export async function __act_start_pick_path(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === id);
        const servers = (game && game.servers) || [];
        const server = servers.find((item) => item.id === game.activeServerId) || servers[0];
        if (!game || !server) return;
        closeStartServerMenu();
        openServerModal(game.id, server.id);
        return;
      }
}

/** detect-all
 *  原 case 体（L1883–L1894），逐字搬出，仅末尾 break → return。 */
export async function __act_detect_all(action, id, element, event) {
  {
        const result = await api.games.detect();
        if (result.ok) {
          toast(`检测完成，${result.updated.length} 个游戏已就绪`, 'success');
        } else if (typeof openDeepScanPicker === 'function') {
          // 一个都没扫到时，用全盘扫描兜底，弹出选择界面
          openDeepScanPicker();
        } else {
          toast(result.error, 'info');
        }
        return;
      }
}

/** sync-official
 *  原 case 体（L1895–L1909），逐字搬出，仅末尾 break → return。 */
export async function __act_sync_official(action, id, element, event) {
  {
        toast('正在从官网同步版本与封面…', 'info');
        const results = await api.games.syncOfficial();
        const ok = results.filter((item) => item.ok);
        if (ok.length) {
          const versions = ok
            .filter((item) => item.version || item.versionName)
            .map((item) => `${item.name} ${item.version || item.versionName}`)
            .join(' · ');
          toast(`官网同步完成${versions ? `：${versions}` : ''}`, 'success');
        } else {
          toast('暂时没有获取到新的版本信息，请检查网络后重试', 'error');
        }
        return;
      }
}

/** open-gacha-token
 *  原 case 体（L1910–L1914），逐字搬出，仅末尾 break → return。 */
export async function __act_open_gacha_token(action, id, element, event) {
  {
        if (typeof openGachaTokenModal === 'function') openGachaTokenModal();
        else toast('这个版本没有带上抽卡账号模块', 'info');
        return;
      }
}

/** open-account-center
 *  原 case 体（L1915–L1919），逐字搬出，仅末尾 break → return。 */
export async function __act_open_account_center(action, id, element, event) {
  {
        if (typeof openAccountCenter === 'function') openAccountCenter();
        else navigate('settings');
        return;
      }
}

/** gacha-source
 *  原 case 体（L1920–L1934），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_source(action, id, element, event) {
  {
        const source = element.dataset.value;
        if (source === 'endfield') {
          /* 空态里「终末地同步」也走同一个四项菜单，不再用旧下拉弹窗 */
          state.gachaGameKey = 'endfield';
          openGachaSyncMenu();
        } else if (source && source !== 'all') {
          // 从具体游戏的「+」芯片进来，直接预选该游戏，导入教程立即可见
          state.gachaGameKey = source;
          openGachaImportModal(source);
        } else {
          openGachaImportModal();
        }
        return;
      }
}

/** sync-gacha
 *  原 case 体（L1935–L1942），逐字搬出，仅末尾 break → return。 */
export async function __act_sync_gacha(action, id, element, event) {
  openGachaSyncMenu();
        return;
}

/** import-gacha
 *  原 case 体（L1943–L1945），逐字搬出，仅末尾 break → return。 */
export async function __act_import_gacha(action, id, element, event) {
  openGachaImportModal();
        return;
}

/** gacha-stoken
 *  原 case 体（L1946–L1954），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_stoken(action, id, element, event) {
  {
        // SToken 登录入口已收进左下角「账号中心」浮层：
        // 不再往抽卡页底部挂那个默认收起的折叠面板（用户明确说它很糟）。
        // gachaStokenCtx.panel 始终为 null，chrome.js 的 gachaStokenRestore() 会直接 return，
        // 因此 C 自研的 gachaStoken* 系列虽留在文件里，不会再被挂载出来。
        if (typeof openAccountCenter === 'function') openAccountCenter();
        else navigate('settings');
        return;
      }
}

/** nte-folder
 *  原 case 体（L1955–L1963），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_folder(action, id, element, event) {
  {
        try {
          const dir = await api.gacha.nteFolder();
          toast(`导出目录：${dir}`, 'info');
        } catch (error) {
          toast(error.message || '打不开导出目录', 'error');
        }
        return;
      }
}

/** nte-refresh
 *  原 case 体（L1964–L1976），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_refresh(action, id, element, event) {
  {
        try {
          const result = await api.gacha.nteRefresh();
          if (result?.account) {
            state.nteAccount = result.account;
          }
          await loadGacha(true);
          toast(result?.imported ? `已导入 ${result.imported} 条异环记录` : '已检查，没有新的导出文件', 'info');
        } catch (error) {
          toast(error.message || '检查失败', 'error');
        }
        return;
      }
}

/** nte-capture
 *  原 case 体（L1977–L2001），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_capture(action, id, element, event) {
  {
        if (state.nteCapture?.running) {
          toast('正在抓取中，请先在游戏里打开抽卡记录', 'info');
          return;
        }
        try {
          state.nteCapture = { running: true, phase: 'progress', message: '正在准备抓取组件…' };
          renderNteCapture();
          const result = await api.gacha.nteCaptureStart(state.nteAutoPage !== false);
          state.nteCapture = {
            running: true,
            phase: 'capturing',
            message: state.nteAutoPage !== false
              ? '请在游戏里按 F3 打开抽卡记录，工具会自动翻页'
              : '请在游戏里按 F3 打开抽卡记录',
            jsonPath: result?.jsonPath || '',
          };
          renderNteCapture();
        } catch (error) {
          state.nteCapture = { running: false, phase: 'error', message: error.message || '抓取启动失败' };
          renderNteCapture();
          toast(error.message || '抓取启动失败', 'error');
        }
        return;
      }
}

/** nte-capture-stop
 *  原 case 体（L2002–L2012），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_capture_stop(action, id, element, event) {
  {
        try {
          const result = await api.gacha.nteCaptureStop();
          state.nteCapture = { running: false, phase: 'stopped', message: result?.message || '' };
          renderNteCapture();
          toast(result?.stopped ? '已结束抓取' : result?.message || '抓取已结束', 'info');
        } catch (error) {
          toast(error.message || '结束抓取失败', 'error');
        }
        return;
      }
}

/** nte-capture-auto-page
 *  原 case 体（L2013–L2022），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_capture_auto_page(action, id, element, event) {
  {
        state.nteAutoPage = !(state.nteAutoPage !== false);
        try {
          localStorage.setItem('vela:nte-auto-page', state.nteAutoPage ? '1' : '0');
        } catch {
          /* ignore */
        }
        render();
        return;
      }
}

/** refresh-gacha
 *  原 case 体（L2023–L2025），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_gacha(action, id, element, event) {
  await loadGacha(true);
        return;
}

/** refresh-gacha-meta
 *  原 case 体（L2026–L2036），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_gacha_meta(action, id, element, event) {
  {
        toast('正在从官网拉取最新角色与武器图鉴…', 'info');
        try {
          await api.gacha.refreshMeta();
          await loadGacha(true);
          toast('图鉴已更新，新版本角色会自动出现在列表里', 'success');
        } catch (error) {
          toast(`图鉴更新失败：${error.message}`, 'error');
        }
        return;
      }
}

/** gacha-expired-dismiss
 *  原 case 体（L2037–L2042），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_expired_dismiss(action, id, element, event) {
  {
        // 「知道了」只是用户不想再看到横幅；下次自动同步再失败还会重新挂上
        state.gachaLinkExpired = null;
        render({ preserveScroll: true });
        return;
      }
}

/** gacha-game
 *  原 case 体（L2043–L2049），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_game(action, id, element, event) {
  state.gachaGameKey = element.dataset.value;
        state.gachaUid = '';
        state.gachaScope = 'all';
        gachaEnsureSelection();
        render({ preserveScroll: true });
        return;
}

/** gacha-scope
 *  原 case 体（L2050–L2053），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_scope(action, id, element, event) {
  state.gachaScope = element.dataset.value || 'all';
        render({ preserveScroll: true });
        return;
}

/** gacha-pool-tab
 *  原 case 体（L2054–L2070），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_pool_tab(action, id, element, event) {
  {
        // 池子卡片里的 5★/4★ 切换是纯本地显隐，不动全局状态、不重渲染
        const card = element.closest('.gacha-pool-card');
        if (card) {
          const tier = element.dataset.tier;
          card.querySelectorAll('.gacha-pool-tab').forEach((tab) => tab.classList.toggle('active', tab === element));
          card.querySelectorAll('.gacha-pool-rows').forEach((list) => list.classList.toggle('is-on', list.dataset.tier === tier));
          /*
           * 「展开全部」只在 5★ 那一栏有意义（4★ 是按次数聚合的短列表，永远不溢出）。
           * 切到 4★ 时把按钮藏起来，切回 5★ 再按是否溢出决定显示 —— 与上面的显隐同一帧完成，
           * 否则用户会看到按钮悬在一个没有溢出的列表旁边。
           */
          const moreBtn = card.querySelector('.gacha-pool-more');
          if (moreBtn) moreBtn.hidden = tier !== '5' || !moreBtn.dataset.overflow;
        }
        return;
      }
}

/** gacha-pool-more
 *  原 case 体（L2071–L2096），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_pool_more(action, id, element, event) {
  {
        /*
         * 超长五星列表的展开 / 收起（2026-11-29 那批只落进了样式，逻辑一直缺着，
         * 按钮点了没反应）。和上面的 5★/4★ 切换一样是纯本地显隐：
         * 只改这一个卡片里那个滚动框的 class，不碰 state、不重渲染，
         * 这样展开后滚动位置也不会因为整页重绘而跳掉。
         *
         * 样式约定（见 styles.css）：带 is-clipped = 收成 8 行、框内滚动、底部淡出；
         * 去掉 is-clipped = max-height:none 整段铺开。
         */
        const card = element.closest('.gacha-pool-card');
        const scroller = card && card.querySelector('.gacha-prow-scroll');
        if (!scroller) return;
        const open = !scroller.classList.contains('is-clipped');
        /* 当前是展开态 → 这次点就是收起 */
        const nextOpen = !open;
        scroller.classList.toggle('is-clipped', !nextOpen);
        element.classList.toggle('is-open', nextOpen);
        element.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        const label = element.querySelector('.gacha-pool-more-label');
        if (label) {
          /* 「展开全部 42 条」→ 展开后变「收起」；再点回去恢复原文案（含条数） */
          label.textContent = nextOpen ? '收起' : (element.dataset.expandLabel || '展开全部');
        }
        return;
      }
}

/** choose-gacha-db
 *  原 case 体（L2097–L2104），逐字搬出，仅末尾 break → return。 */
export async function __act_choose_gacha_db(action, id, element, event) {
  {
        const dbPath = await api.gacha.pickDatabase();
        if (dbPath) {
          state.gacha = null;
          await loadGacha(true);
        }
        return;
      }
}

/** add-server
 *  原 case 体（L2105–L2107），逐字搬出，仅末尾 break → return。 */
export async function __act_add_server(action, id, element, event) {
  openServerModal(element.dataset.game);
        return;
}

/** edit-server
 *  原 case 体（L2108–L2110），逐字搬出，仅末尾 break → return。 */
export async function __act_edit_server(action, id, element, event) {
  openServerModal(element.dataset.game, element.dataset.server);
        return;
}

/** rebuild-server
 *  原 case 体（L2111–L2138），逐字搬出，仅末尾 break → return。 */
export async function __act_rebuild_server(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === element.dataset.game);
        const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
        if (!game || !server) return;
        /*
         * 终末地不再单独走「直接 prepare-endfield」那条闷头路径。
         * 那条路径只有一条不会动的 toast、没有空间估算、没有分阶段进度，
         * 和别的游戏点「重建」弹出面板（硬链接生成一份 / 下载游戏 / 选路径 / 扫描）
         * 的手感完全不一样。统一进 openServerSetupDialog —— 里面的「硬链接生成一份」
         * 对终末地本来就走 openSophonModal（servers:prepare-sophon 按引擎分发到
         * prepareEndfieldRuntimeJob，有 estimate + sophon:progress 字节进度）。
         * 生成完 pushState → runtimeLinked=true → needsRuntime 归零 → 这一行变绿可切。
         */
        openServerSetupDialog(game.id, server.id);
        return;
      }
}

/** activate-server
 *  原 case 体（L2139–L2143），逐字搬出，仅末尾 break → return。 */
export async function __act_activate_server(action, id, element, event) {
  await switchServerProfile(element.dataset.game, element.dataset.server, { launch: false });
        return;
}

/** open-server-setup
 *  原 case 体（L2144–L2148），逐字搬出，仅末尾 break → return。 */
export async function __act_open_server_setup(action, id, element, event) {
  openServerSetupDialog(element.dataset.game, element.dataset.server);
        return;
}

/** prepare-endfield
 *  原 case 体（L2149–L2176），逐字搬出，仅末尾 break → return。 */
export async function __act_prepare_endfield(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === element.dataset.game);
        const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
        // 和「切换服务器」用同一条提示：进度可见，别让人对着一条不会动的 toast 等几十秒
        const busy = beginBusyToast(`正在为 ${server ? server.name : '渠道'}铺渠道文件…`);
        const offProgress =
          typeof api.onEndfieldProgress === 'function'
            ? api.onEndfieldProgress((progress) => {
                if (!progress) return;
                busy.update(endfieldProgressText({ ...progress, serverName: progress.serverName || server?.name }));
              })
            : null;
        try {
          const result = await api.servers.prepareEndfield({
            gameId: element.dataset.game,
            serverId: element.dataset.server,
          });
          busy.done(
            `「${server ? server.name : '新服务器'}」渠道文件已就绪：复用 ${result.linked} 个文件，覆盖 ${result.overlay} 个差异文件`,
            'success'
          );
        } catch (error) {
          busy.done(humanError(error), 'error');
        } finally {
          if (offProgress) offProgress();
        }
        return;
      }
}

/** prepare-sophon
 *  原 case 体（L2177–L2179），逐字搬出，仅末尾 break → return。 */
export async function __act_prepare_sophon(action, id, element, event) {
  openSophonModal(element.dataset.game, element.dataset.server, 'prepare');
        return;
}

/** update-sophon
 *  原 case 体（L2180–L2182），逐字搬出，仅末尾 break → return。 */
/** azur-check：蓝色星原检查更新（版本读缓存 + 清单解密 + 差异统计，全部本地） */
export async function __act_azur_check(action, id, element, event) {
  const gameId = element.dataset.game;
  const serverId = element.dataset.server;
  const game = state.games.find((item) => item.id === gameId);
  if (!game) {
    toast('没有找到这个游戏', 'error');
    return;
  }
  if (game.running) {
    toast('蓝色星原正在运行，先关掉游戏再检查更新', 'info');
    return;
  }
  const bridge = predownloadApi();
  if (!bridge) {
    toast('这个版本没有接入预下载接口', 'error');
    return;
  }
  element.classList.add('is-locked');
  try {
    toast('正在检查蓝色星原更新…', 'info');
    const info = await bridge.check({ gameId, serverId });
    if (info && (info.state === 'available' || info.state === 'update' || info.state === 'done')) {
      openPredownloadModal(gameId, serverId);
      return;
    }
    toast((info && info.reason) || '已经是最新版本', 'success');
    repaintServerRows();
  } catch (error) {
    toast(humanError(error), 'error');
  } finally {
    element.classList.remove('is-locked');
  }
}

/**
 * silver-check：白银之城按渠道清单检查更新 / 完整性。
 * 后端按 server.channel 取渠道快照（官服 44 / B服 38 / 国际服 61），
 * 不拿官服的 build 去拼渠道地址；结果只有三种：
 *   none  —— 校验通过或没装；
 *   ready —— 有缺失/不符，可以点旁边的扳手修复；
 *   stale —— 内置快照在 CDN 上已经不在了（官方发了新版本），提示走官方启动器。
 */
export async function __act_silver_check(action, id, element, event) {
  const gameId = element.dataset.game;
  const serverId = element.dataset.server;
  const game = state.games.find((item) => item.id === gameId);
  if (!game) {
    toast('没有找到这个游戏', 'error');
    return;
  }
  if (game.running) {
    toast('白银之城正在运行，先关掉游戏再检查', 'info');
    return;
  }
  const server = (game.servers || []).find((item) => item.id === serverId);
  const bridge = predownloadApi();
  if (!bridge) {
    toast('这个版本没有接入检查更新接口', 'error');
    return;
  }
  element.classList.add('is-locked');
  try {
    toast(`正在按${(server && server.name) || '该渠道'}的清单检查…`, 'info');
    const info = await bridge.check({ gameId, serverId });
    const reason = (info && info.reason) || '检查完成';
    if (info && info.state === 'ready') toast(reason, 'info');
    else if (info && info.state === 'stale') toast(reason, 'info');
    else toast(reason, 'success');
    repaintServerRows();
  } catch (error) {
    toast(humanError(error), 'error');
  } finally {
    element.classList.remove('is-locked');
  }
}

export async function __act_update_sophon(action, id, element, event) {
  openSophonModal(element.dataset.game, element.dataset.server, 'update');
        return;
}

/** open-predownload
 *  原 case 体（L2184–L2193），逐字搬出，仅末尾 break → return。 */
export async function __act_open_predownload(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === id);
        const server = game && (game.servers || []).find((item) => item.id === game.activeServerId);
        if (!game || !server) {
          toast('这个游戏还没有可用的服务器', 'info');
          return;
        }
        openPredownloadModal(game.id, server.id);
        return;
      }
}

/** predownload-open
 *  原 case 体（L2194–L2196），逐字搬出，仅末尾 break → return。 */
export async function __act_predownload_open(action, id, element, event) {
  openPredownloadModal(element.dataset.game, element.dataset.server);
        return;
}

/** predownload-check
 *  原 case 体（L2197–L2199），逐字搬出，仅末尾 break → return。 */
export async function __act_predownload_check(action, id, element, event) {
  await runPredownloadCheck(element.dataset.game, element.dataset.server);
        return;
}

/** predownload-clear
 *  原 case 体（L2200–L2224），逐字搬出，仅末尾 break → return。 */
export async function __act_predownload_clear(action, id, element, event) {
  {
        const gameId = element.dataset.game;
        const serverId = element.dataset.server;
        const game = state.games.find((item) => item.id === gameId);
        const server = game && (game.servers || []).find((item) => item.id === serverId);
        if (!game || !server) return;
        const ok = await confirmDialog({
          title: '清除预下载内容',
          message: `会删掉「${server.name}」已经下好的预下载内容（${predownloadSizeText(predownloadInfo(server)) || '预下载目录'}），游戏文件不受影响。清掉后要重新下载。`,
          confirmText: '清除',
          danger: true,
        });
        if (!ok) return;
        try {
          await predownloadApi().clear({ gameId, serverId });
          toast('预下载内容已清除', 'success');
        } catch (error) {
          toast(humanError(error), 'error');
        }
        // 清完立刻重查：不然状态停在「未查询」，用户还得再点一次才知道现在能不能下
        await runPredownloadCheck(gameId, serverId);
        repaintServerRows();
        if (pdModalRepaint) pdModalRepaint();
        return;
      }
}

/** toggle-pd-story
 *  原 case 体（L2230–L2258），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_pd_story(action, id, element, event) {
  {
        const gameId = element.dataset.game;
        const serverId = element.dataset.server;
        const game = state.games.find((item) => item.id === gameId);
        const server = game && (game.servers || []).find((item) => item.id === serverId);
        if (!game || !server) return;
        const override = storyOverride(server);
        const on = override === null ? state.settings.includeStoryResources === true : override;
        const next = !on;
        paintSwitch(element, next);
        try {
          await predownloadApi().setStoryResources({ gameId, serverId, enabled: next });
        } catch (error) {
          paintSwitch(element, on);
          toast(humanError(error), 'error');
          return;
        }
        // 标签和「跟随全局」按钮就地显隐，不重建开关节点
        const story = element.closest('.pd-story');
        const tag = story ? story.querySelector('.pd-story-tag') : null;
        if (tag) {
          tag.textContent = '已单独设置';
          tag.classList.add('is-over');
        }
        const reset = story ? story.querySelector('[data-action="reset-pd-story"]') : null;
        if (reset) reset.hidden = false;
        if (pdModalRepaint) pdModalRepaint();
        return;
      }
}

/** reset-pd-story
 *  原 case 体（L2259–L2273），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_pd_story(action, id, element, event) {
  {
        const gameId = element.dataset.game;
        const serverId = element.dataset.server;
        try {
          await predownloadApi().setStoryResources({ gameId, serverId, enabled: null });
          toast('已改回跟随全局设置', 'info');
        } catch (error) {
          toast(humanError(error), 'error');
          return;
        }
        // 点的是按钮不是开关，这里整块重建没问题；重建后开关落在终态，下次点仍有动画
        if (pdModalStoryRepaint) pdModalStoryRepaint();
        if (pdModalRepaint) pdModalRepaint();
        return;
      }
}

/** nte-set-channel
 *  原 case 体（L2277–L2295），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_set_channel(action, id, element, event) {
  {
        const gameId = element.dataset.game;
        const serverId = element.dataset.server;
        const channel = element.dataset.channel || 'official';
        const game = state.games.find((item) => item.id === gameId);
        const server = game && (game.servers || []).find((item) => item.id === serverId);
        if (!server) return;
        /*
         * 异环的「渠道卡片」和「服务器行的切换」是同一件事：改 Config.ini 之后还要把
         * activeServerId 指过去、路径跟着走。以前这里只调 set-channel，于是点完卡片
         * 渠道变了、当前服务器还停在原来那行，和点服务器行切换的结果不一样。
         * 现在统一交给 switchServerProfile。
         */
        const target = (game.servers || []).find((item) => item.channel === channel);
        if (target) await switchServerProfile(gameId, target.id, { launch: false });
        else await switchNteChannel(game, server, channel);
        refreshNtePanel();
        return;
      }
}

/** focus-task
 *  原 case 体（L2296–L2311），逐字搬出，仅末尾 break → return。 */
export async function __act_focus_task(action, id, element, event) {
  {
        /*
         * 启动页那块统一进度面板点开的动作。
         *
         * 面板本身就是按钮，点它等于「把正在跑的那件事的详情窗口叫出来」：
         * 更新 → 更新面板、硬链接生成 → 硬链接弹窗、下载 → 下载弹窗。
         * 判断逻辑全在 app.js 的 openTaskDetail() 里，这里只负责转发，
         * 免得两边各写一套 kind→弹窗 的映射，以后加一种任务要改两处。
         */
        if (typeof openTaskDetail === 'function') {
          openTaskDetail();
        } else if (state.task && state.task.gameId) {
          handleAction('start-update-game', state.task.gameId).catch((error) => toast(humanError(error), 'error'));
        }
        return;
      }
}

/** focus-sophon
 *  原 case 体（L2312–L2363），逐字搬出，仅末尾 break → return。 */
export async function __act_focus_sophon(action, id, element, event) {
  {
        /*
         * 保留下来的老动作（任务坞时代的入口）：带 data-id 时按任务找；
         * 不带 id 时先看「更新游戏」那几条里有没有被收起来的
         * （状态在 state.gameUpdates[gameId].minimized），
         * 再看硬链接 / 下载那条（DOM 收在 hiddenTaskModal 里）。
         */
        const jobId = element.dataset.id || (activeSophonJob ? activeSophonJob.id : '');
        if (!jobId) {
          /* 按游戏找「收起来了」的更新；多款并行时优先找最近开始的那条 */
          const updates = state.gameUpdates || {};
          const minimizedId = Object.keys(updates).find((key) => updates[key] && updates[key].minimized);
          if (minimizedId) {
            setGameUpdate(minimizedId, { minimized: false });
            if (typeof openGameUpdateModal === 'function') openGameUpdateModal(minimizedId);
            return;
          }
          if (restoreTaskModal()) return;
          if (sophonUi && typeof sophonUi.restore === 'function') sophonUi.restore();
          return;
        }
        const job = sophonJobs.find((item) => item.id === jobId);
        if (!job) return;
        // 启动器自更新：把「发现新版本」那个弹窗重新立起来，进度条就在里面
        if (job.mode === 'launcher') {
          if (state.update) openUpdateModal({ ...state.update, percent: state.update.percent || 0 });
          else toast('启动器正在后台更新，进度看任务条上这一行', 'info');
          return;
        }
        if (job.status === 'queued') {
          toast(`「${job.serverName}」还在排队，前面的任务结束后会自动开始`, 'info');
          return;
        }
        if (job.status === 'starting' || job.status === 'running') {
          // 收起来过：原样挂回去（进度条、阶段条、监听都还在）
          if (restoreTaskModal()) return;
          // 没收起说明弹窗就在眼前；真找不到 DOM 才提示一句
          if (!document.querySelector('#sophon-progress, #dl-stages')) {
            toast('任务正在后台进行，先看任务条上的进度', 'info');
          }
          return;
        }
        // 结束态：重新打开这个界面，让用户还能回来看结果或再操作一次
        if (sophonJobs.some((item) => ['starting', 'running'].includes(item.status))) {
          toast('还有任务在跑，等它结束再打开这个界面', 'info');
          return;
        }
        // 下载任务走下载界面，硬链接 / 更新走硬链接界面，别把两种界面串了
        if (job.mode === 'download') openGameDownloadModal(job.gameId);
        else openSophonModal(job.gameId, job.serverId, job.mode);
        return;
      }
}

/** dismiss-sophon-job
 *  原 case 体（L2364–L2369），逐字搬出，仅末尾 break → return。 */
export async function __act_dismiss_sophon_job(action, id, element, event) {
  {
        const jobId = element.dataset.id;
        __set_sophonJobs(sophonJobs.filter((item) => item.id !== jobId));
        renderTaskDock();
        return;
      }
}

/** restore-sophon
 *  原 case 体（L2370–L2372），逐字搬出，仅末尾 break → return。 */
export async function __act_restore_sophon(action, id, element, event) {
  if (!restoreTaskModal() && sophonUi) sophonUi.restore();
        return;
}

/** cancel-sophon-dock
 *  原 case 体（L2373–L2391），逐字搬出，仅末尾 break → return。 */
export async function __act_cancel_sophon_dock(action, id, element, event) {
  {
        if (sophonUi) {
          sophonUi.cancel();
          return;
        }
        /*
         * 弹窗还开在前台时 sophonUi 是空的，以前点任务条上的 ✕ 完全没反应。
         * 这里兜底：直接按 jobId 取消，并把这一条收进「已停止」。
         */
        const jobId = element.dataset.id;
        const job = sophonJobs.find((item) => item.id === jobId);
        if (!job) return;
        api.servers.cancelSophon(jobId).catch(() => {});
        job.status = 'cancelled';
        pruneSophonHistory();
        renderTaskDock();
        toast('已停止任务', 'info');
        return;
      }
}

/** remove-sophon-queue
 *  原 case 体（L2392–L2398），逐字搬出，仅末尾 break → return。 */
export async function __act_remove_sophon_queue(action, id, element, event) {
  {
        const queueId = element.dataset.id;
        __set_sophonJobs(sophonJobs.filter((job) => job.id !== queueId));
        renderTaskDock();
        toast('已移出硬链接队列', 'info');
        return;
      }
}

/** clear-server-path
 *  原 case 体（L2399–L2426），逐字搬出，仅末尾 break → return。 */
export async function __act_clear_server_path(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === element.dataset.game);
        const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
        if (!game || !server) return;
        /*
         * 用户点这个垃圾桶，多半是想「把 B服 删掉」。
         * 但官服和 B服 常常共用同一个安装目录 —— 他转头去资源管理器删文件夹，
         * 官服就一起没了。所以只要存在共用关系，就先把这层说破。
         */
        const shared = sharedRootWith(game, server);
        const message = shared
          ? `只会清除「${server.name}」的路径记录，不会删除任何文件，也不会移除这张服务器卡片。\n\n注意：「${shared.name}」用的是同一个安装目录（${server.root}）。如果你想彻底卸载这个渠道，删掉这个文件夹会连「${shared.name}」一起失效 —— 要删文件请先确认另一个渠道换到了别的目录。`
          : `只会清除「${server.name}」的路径记录，不会删除客户端文件，也不会移除这张服务器卡片。`;
        const ok = await confirmDialog({
          title: '清除服务器路径',
          message,
          confirmText: '清除路径',
          danger: true,
        });
        if (ok) {
          await api.servers.clearPath({
            gameId: element.dataset.game,
            serverId: element.dataset.server,
          });
          toast('路径已清除，服务器卡片保留', 'success');
        }
        return;
      }
}

/** remove-server
 *  原 case 体（L2427–L2442），逐字搬出，仅末尾 break → return。 */
export async function __act_remove_server(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === element.dataset.game);
        const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
        if (!server) return;
        const ok = await confirmDialog({
          title: '移除服务器配置',
          message: `确定要移除「${server.name}」吗？只会删除启动器中的路径记录，不会删除客户端文件。`,
          confirmText: '移除配置',
          danger: true,
        });
        if (ok) {
          await api.servers.remove({ gameId: element.dataset.game, serverId: element.dataset.server });
          toast('服务器配置已移除', 'success');
        }
        return;
      }
}

/** uninstall-server
 *  原 case 体（L2443–L2553），逐字搬出，仅末尾 break → return。 */
export async function __act_uninstall_server(action, id, element, event) {
  {
        const game = state.games.find((item) => item.id === element.dataset.game);
        const server =
          game && (game.servers || []).find((item) => item.id === element.dataset.server);
        if (!game || !server) return;
        // 老版本主进程没有这两个方法：这里先拦住，别让它变成一句看不懂的英文报错
        if (typeof api.servers?.uninstall !== 'function') {
          toast('启动器本体和界面版本不一致，重启一次启动器再试', 'error');
          return;
        }
        // 游戏开着的时候文件被占着，问了也白问：先给一句能照着做的话
        if (game.running) {
          toast('游戏正在运行，先关掉游戏再卸载客户端', 'error');
          return;
        }
        /*
         * 卸载 = 真删文件，和「清除路径」是两件事，所以先问主进程能不能删：
         * 共用同一目录的（官服 / B服 常见）、盘符根目录、游戏正开着，都会被挡回来。
         */
        let plan;
        try {
          plan = await api.servers.uninstallPlan({ gameId: game.id, serverId: server.id });
        } catch (error) {
          toast(error?.message || '读不到这个服务器的安装目录', 'error');
          return;
        }
        if (!plan?.ok) {
          /*
           * 共用目录是最常见的拦路虎：官服/B服、异环官服/B服 很多时候压根就是同一个
           * 文件夹，删谁都是两边一起没。不能硬来，但也不能只丢一句「删不了」就完事 ——
           * 用户真实的诉求往往是「让这个服从列表里消失」，那就把这条路给出来。
           */
          if (plan?.shared?.length) {
            const removeOnly = await confirmDialog({
              title: '这个目录和别的服共用',
              message: `「${server.name}」和「${plan.shared.join(
                '」「'
              )}」用的是同一个文件夹：\n\n${plan.root}\n\n删掉它，这几边会一起失效，所以卸载被拦下来了。\n\n可以只把「${server.name}」从列表里去掉（客户端文件一个都不动）；想让两边都能删，得先去服务器管理里给它们各指一个独立目录。`,
              confirmText: '只移出列表',
            });
            if (removeOnly) {
              await api.servers.remove({ gameId: game.id, serverId: server.id });
              toast(`「${server.name}」已移出列表，客户端文件没有动`, 'success');
              repaintServerRows();
            }
            return;
          }
          toast(plan?.reason || '这个服务器暂时不能卸载', 'error');
          return;
        }
        if (plan.running) {
          toast('游戏还开着，先关掉游戏再卸载', 'error');
          return;
        }
        const choice = await uninstallDialog({
          title: `卸载「${server.name}」`,
          message: plan.exists
            ? `会把下面这个文件夹整个删掉，只动这一个目录，其它服务器的客户端不受影响。启动器里的「${server.name}」卡片会留着，之后可以重新下载。${
                plan.runtimeLinked
                  ? '\n\n注意：这一份是「硬链接生成一份」出来的运行时，里面绝大部分文件是和官服本体共用的同一份数据，删掉它只省得掉真正独占的那几个渠道件，磁盘空间不会按目录体积掉下来，官服本体也不会受影响。'
                  : ''
              }`
            : `「${server.name}」记录的目录已经不在了，这一步只会清掉启动器里的路径记录。`,
          root: plan.exists ? plan.root : '',
          exists: Boolean(plan.exists),
        });
        if (!choice) return;
        /*
         * 主进程现在返回结果对象而不是抛异常：失败原因分得清（占用 / 回收站不可用 /
         * 其它），文案也是中文的。选了回收站但系统不给用，再问一次要不要改成永久删除。
         */
        const runUninstall = async (force) => {
          try {
            return await api.servers.uninstall({
              gameId: game.id,
              serverId: server.id,
              force: force === true,
            });
          } catch (error) {
            return { ok: false, code: 'OTHER', reason: humanError(error) };
          }
        };
        let result = await runUninstall(choice === 'force');
        if (!result?.ok && result?.code === 'TRASH') {
          const forceIt = await confirmDialog({
            title: '回收站用不了',
            message: `系统不让把文件挪进回收站：${result.reason || ''}\n\n改成「永久删除」吗？这一步删掉就找不回来了。`,
            confirmText: '永久删除',
            danger: true,
          });
          if (!forceIt) {
            toast('已取消，文件没有动', 'info');
            return;
          }
          result = await runUninstall(true);
        }
        if (!result?.ok) {
          toast(result?.reason || '卸载没成功', 'error');
          return;
        }
        toast(
          plan.exists
            ? result.forced || choice === 'force'
              ? '客户端已永久删除'
              : '客户端已移到回收站'
            : '路径记录已清除',
          'success'
        );
        repaintServerRows();
        return;
      }
}

/** open-server-folder
 *  原 case 体（L2554–L2559），逐字搬出，仅末尾 break → return。 */
export async function __act_open_server_folder(action, id, element, event) {
  await api.servers.openFolder({
          gameId: element.dataset.game,
          serverId: element.dataset.server,
        });
        return;
}

/** link-servers
 *  原 case 体（L2560–L2562），逐字搬出，仅末尾 break → return。 */
export async function __act_link_servers(action, id, element, event) {
  openLinkModal(element.dataset.game);
        return;
}

/** toggle-fav
 *  原 case 体（L2563–L2565），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_fav(action, id, element, event) {
  await toggleFavorite(id);
        return;
}

/** duo-game
 *  原 case 体（L2566–L2593），逐字搬出，仅末尾 break → return。 */
export async function __act_duo_game(action, id, element, event) {
  {
        // 左卡（游戏快启）：直接开「最近在玩」那一场
        const target = state.games.find((item) => item.id === element.dataset.game);
        if (!target) {
          toast('还没有开场记录，先在游戏库里挑一个吧', 'info');
          navigate('home');
          return;
        }
        const started = await api.games.launch(target.id);
        if (started.ok) {
          playUiSound('launch');
          if (!target.demo) toast(`正在启动 ${target.name}`, 'info');
        } else if (started.elevationRequired) {
          /* 统一走「只问一次」的询问框（见 maybeAskElevationForGame 的说明） */
          const asked = await maybeAskElevationForGame();
          if (asked) {
            const relaunched = await api.relaunchAdmin({ launchGameId: target.id });
            if (relaunched && relaunched.ok === false && relaunched.error) toast(relaunched.error, 'error');
          } else {
            const retry = await api.games.launch(target.id);
            if (retry && retry.ok) playUiSound('launch');
            else if (retry && retry.error) toast(retry.error, 'error');
          }
        } else {
          toast(started.error, 'error');
        }
        return;
      }
}

/** duo-song
 *  原 case 体（L2594–L2597），逐字搬出，仅末尾 break → return。 */
export async function __act_duo_song(action, id, element, event) {
  navigate('song');
        return;
}

/** duo-toggle
 *  原 case 体（L2598–L2601），逐字搬出，仅末尾 break → return。 */
export async function __act_duo_toggle(action, id, element, event) {
  playCurrentSong(true);
        return;
}

/** duo-next / duo-prev
 *  原 case 体（L2603–L2616），逐字搬出，仅末尾 break → return。 */
export async function __act_duo_next(action, id, element, event) {
  {
        // 右卡上的上一首/下一首：复用点歌台的切歌逻辑，但不整页重绘
        if (!state.songs.length) return;
        const forward = action === 'duo-next';
        const options = { skipRender: state.route !== 'song' };
        if (forward && state.playMode === 'shuffle') {
          await playSongAt(randomSongIndex(), options);
          return;
        }
        const step = forward ? 1 : -1;
        const next = (state.songIndex + step + state.songs.length) % state.songs.length;
        await playSongAt(next, options);
        return;
      }
}

/** launch-game
 *  原 case 体（L2617–L2644），逐字搬出，仅末尾 break → return。 */
export async function __act_launch_game(action, id, element, event) {
  {
        const game = state.games.find((g) => g.id === id);
        const result = await api.games.launch(id);
        if (result.ok) playUiSound('launch');
        if (!result.ok) {
          if (result.elevationRequired) {
            /*
             * 终末地的 740 是官方客户端的硬限制（实测：非提权创建进程直接
             * failed to create game process 740），绕不过去。
             * 2026-11-25 统一改成「只问一次」的询问框，不再弹出确认框 + 错误提示两条。
             */
            const asked = await maybeAskElevationForGame();
            if (asked) {
              const relaunched = await api.relaunchAdmin({ launchGameId: id });
              if (relaunched && relaunched.ok === false && relaunched.error) toast(relaunched.error, 'error');
            } else {
              const retry = await api.games.launch(id);
              if (retry && retry.ok) playUiSound('launch');
              else if (retry && retry.error) toast(retry.error, 'error');
            }
          } else {
            toast(result.error, 'error');
          }
        } else if (game && !game.demo) {
          toast(`正在启动 ${game.name}`, 'info');
        }
        return;
      }
}

/** stop-game
 *  原 case 体（L2645–L2659），逐字搬出，仅末尾 break → return。 */
export async function __act_stop_game(action, id, element, event) {
  {
        const game = state.games.find((g) => g.id === id);
        const ok = await confirmDialog({
          title: '结束游戏进程',
          message: `确定要结束「${game ? game.name : '这个游戏'}」吗？未保存的进度可能会丢失。`,
          confirmText: '结束进程',
          danger: true,
        });
        if (ok) {
          const result = await api.games.stop(id);
          if (!result.ok) toast(result.error, 'error');
          else toast('已结束游戏进程', 'info');
        }
        return;
      }
}

/** delete-game
 *  原 case 体（L2660–L2683），逐字搬出，仅末尾 break → return。 */
export async function __act_delete_game(action, id, element, event) {
  {
        const game = state.games.find((g) => g.id === id);
        if (!game) return;
        const ok = await confirmDialog({
          title: '从库中移除',
          message: `确定要移除「${game.name}」吗？这只会删除启动器中的条目，不会删除游戏文件。`,
          confirmText: '移除',
          danger: true,
        });
        if (ok) {
          const removed = await api.games.remove(id);
          if (!removed) {
            toast('这个条目已经不在游戏库里了', 'info');
            return;
          }
          state.games = state.games.filter((item) => item.id !== id);
          closeModal();
          render({ preserveScroll: true });
          toast('已从游戏库移除', 'success');
        } else if (editingId) {
          openGameModal(id);
        }
        return;
      }
}

/** clear-demo
 *  原 case 体（L2684–L2697），逐字搬出，仅末尾 break → return。 */
export async function __act_clear_demo(action, id, element, event) {
  {
        const count = state.games.filter((g) => g.demo).length;
        const ok = await confirmDialog({
          title: '清空示例条目',
          message: `将移除 ${count} 个示例条目。你添加的游戏不会受影响。`,
          confirmText: '清空示例',
          danger: true,
        });
        if (ok) {
          await api.games.clearDemo();
          toast('示例条目已清空', 'success');
        }
        return;
      }
}

/** set-filter
 *  原 case 体（L2698–L2701），逐字搬出，仅末尾 break → return。 */
export async function __act_set_filter(action, id, element, event) {
  state.filter = element.dataset.value || 'all';
        render({ preserveScroll: true });
        return;
}

/** clear-search
 *  原 case 体（L2702–L2705），逐字搬出，仅末尾 break → return。 */
export async function __act_clear_search(action, id, element, event) {
  state.search = '';
        render({ preserveScroll: true });
        return;
}

/** clear-filters
 *  原 case 体（L2706–L2711），逐字搬出，仅末尾 break → return。 */
export async function __act_clear_filters(action, id, element, event) {
  state.filter = 'all';
        state.search = '';
        state.sort = 'recent';
        render({ preserveScroll: true });
        return;
}

/** add-download
 *  原 case 体（L2712–L2714），逐字搬出，仅末尾 break → return。 */
export async function __act_add_download(action, id, element, event) {
  openDownloadModal();
        return;
}

/** pause-download
 *  原 case 体（L2715–L2717），逐字搬出，仅末尾 break → return。 */
export async function __act_pause_download(action, id, element, event) {
  await api.downloads.pause(id);
        return;
}

/** pause-all-downloads
 *  原 case 体（L2718–L2725），逐字搬出，仅末尾 break → return。 */
export async function __act_pause_all_downloads(action, id, element, event) {
  await Promise.all(
          state.downloads
            .filter((item) => item.status === 'downloading' || item.status === 'queued')
            .map((item) => api.downloads.pause(item.id))
        );
        toast('已暂停当前下载', 'info');
        return;
}

/** resume-all-downloads
 *  原 case 体（L2726–L2733），逐字搬出，仅末尾 break → return。 */
export async function __act_resume_all_downloads(action, id, element, event) {
  await Promise.all(
          state.downloads
            .filter((item) => item.status === 'paused' || item.status === 'error')
            .map((item) => api.downloads.resume(item.id))
        );
        toast('已继续暂停的下载', 'info');
        return;
}

/** resume-download
 *  原 case 体（L2734–L2736），逐字搬出，仅末尾 break → return。 */
export async function __act_resume_download(action, id, element, event) {
  await api.downloads.resume(id);
        return;
}

/** cancel-download
 *  原 case 体（L2737–L2746），逐字搬出，仅末尾 break → return。 */
export async function __act_cancel_download(action, id, element, event) {
  {
        const ok = await confirmDialog({
          title: '取消下载',
          message: '已经下载的片段会被清理，确定要取消吗？',
          confirmText: '取消下载',
          danger: true,
        });
        if (ok) await api.downloads.cancel(id);
        return;
      }
}

/** remove-download
 *  原 case 体（L2747–L2749），逐字搬出，仅末尾 break → return。 */
export async function __act_remove_download(action, id, element, event) {
  await api.downloads.remove(id);
        return;
}

/** open-download
 *  原 case 体（L2750–L2752），逐字搬出，仅末尾 break → return。 */
export async function __act_open_download(action, id, element, event) {
  await api.downloads.open(id);
        return;
}

/** open-download-folder
 *  原 case 体（L2753–L2756），逐字搬出，仅末尾 break → return。 */
export async function __act_open_download_folder(action, id, element, event) {
  if (id) await api.downloads.openFolder(id);
        else await api.openDownloadFolder();
        return;
}

/** toggle-quick
 *  原 case 体（L2757–L2763），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_quick(action, id, element, event) {
  __set_quickOpen(!quickOpen);
        if (!quickOpen && state.settings.quickPanelPinned) {
          await api.updateSettings({ quickPanelPinned: false });
        }
        renderQuickPanel();
        return;
}

/** toggle-quick-pin
 *  原 case 体（L2764–L2771），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_quick_pin(action, id, element, event) {
  {
        const pinned = !(state.settings.quickPanelPinned === true);
        state.settings.quickPanelPinned = pinned;
        __set_quickOpen(pinned ? true : quickOpen);
        await api.updateSettings({ quickPanelPinned: pinned });
        renderQuickPanel();
        return;
      }
}

/** quick-launch
 *  原 case 体（L2772–L2781），逐字搬出，仅末尾 break → return。 */
export async function __act_quick_launch(action, id, element, event) {
  {
        // 快捷面板的语义是「一键进游戏」：切换 + 启动，走和别处同一条切换流程
        const gameId = element.dataset.game;
        const serverId = element.dataset.server;
        const switched = await switchServerProfile(gameId, serverId, { launch: true });
        // 用户在确认框里点了取消：面板留着，让他接着选
        if (!switched.cancelled && !state.settings.quickPanelPinned) __set_quickOpen(false);
        renderQuickPanel();
        return;
      }
}

/** toggle-sidebar
 *  原 case 体（L2782–L2813），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_sidebar(action, id, element, event) {
  {
        /*
         * 启动页抽屉开着时：
         *   · 「启动页菜单键固定」开着 → 底部键只切侧栏自己的宽度（238 ↔ 72），不关抽屉；
         *   · 固定关着 → 回到改动前的老逻辑：这颗键就是收起抽屉（配合遮罩点画面收起）。
         */
        if (state.startNavOpen) {
          if (state.settings?.startNavPinMenu === true) {
            toggleStartNavDrawerWidth();
          } else {
            setStartNavOpen(false).catch(() => {});
          }
          return;
        }
        /*
         * 启动页、抽屉关着：这颗 chevron 的含义是「展开大侧栏」。
         * 之前这里直接落到下面的全局分支，变成把小侧栏再收一格 ——
         * 大侧栏永远出不来。启动页没有「收成 72px 图标条」这个语义，
         * 开关都归抽屉管。
         */
        if (state.route === 'start') {
          setStartNavOpen(true).catch(() => {});
          return;
        }
        const collapsed = !(state.settings.sidebarCollapsed === true);
        state.settings.sidebarCollapsed = collapsed;
        applySettings();
        updateChrome();
        repositionDockedMini();
        await api.updateSettings({ sidebarCollapsed: collapsed });
        return;
      }
}

/** open-data-folder
 *  原 case 体（L2814–L2816），逐字搬出，仅末尾 break → return。 */
export async function __act_open_data_folder(action, id, element, event) {
  await api.openDataFolder();
        return;
}

/** export-settings
 *  原 case 体（L2818–L2827），逐字搬出，仅末尾 break → return。 */
export async function __act_export_settings(action, id, element, event) {
  {
        const result = await api.exportSettings().catch((error) => ({ ok: false, error: error.message }));
        if (result?.cancelled) return;
        if (!result?.ok) {
          toast(result?.error || '导出失败', 'error');
          return;
        }
        toast('设置已导出', 'success');
        return;
      }
}

/** import-settings
 *  原 case 体（L2828–L2845），逐字搬出，仅末尾 break → return。 */
export async function __act_import_settings(action, id, element, event) {
  {
        const confirmed = await confirmDialog({
          title: '导入启动器设置',
          message: '会从选中的 JSON 文件读回设置，按字段合并到当前配置（本地已有的键不会被覆盖）。\n\n现在开始？',
          confirmText: '导入',
        });
        if (!confirmed) return;
        const result = await api.importSettings().catch((error) => ({ ok: false, error: error.message }));
        if (result?.cancelled) return;
        if (!result?.ok) {
          toast(result?.error || '导入失败', 'error');
          return;
        }
        // 某些键影响界面（主题 / 缩放 / 托盘等）：跟主进程核对一次再全量重绘
        await api.getState().then(onState);
        toast('设置已导入', 'success');
        return;
      }
}

/** open-update-log
 *  原 case 体（L2852–L2854），逐字搬出，仅末尾 break → return。 */
export async function __act_open_update_log(action, id, element, event) {
  await api.openUpdateLog();
        return;
}

/** view-update-log
 *  原 case 体（L2855–L2894），逐字搬出，仅末尾 break → return。 */
export async function __act_view_update_log(action, id, element, event) {
  {
        let payload = null;
        try {
          payload = await api.readUpdateLog();
        } catch (error) {
          toast(`读取更新日志失败：${humanError(error)}`, 'error');
          return;
        }
        const sections = [
          ['update-log.txt', payload?.log],
          ['self-heal.log', payload?.selfHeal],
          ['update-error.json', payload?.error],
        ].filter(([, text]) => String(text || '').trim());
        const logBody = sections.length
          ? sections
              .map(
                ([name, text]) =>
                  `<section class="ulog-block"><h3>${esc(name)}</h3><pre class="ulog-pre">${esc(String(text).trim())}</pre></section>`
              )
              .join('')
          : '<p class="ulog-empty">还没有日志。只有真正跑过一次自更新（检查到新版本并覆盖过程序文件）才会有内容。</p>';
        openModal(`
          <div class="modal-backdrop" data-backdrop>
            <div class="modal ulog-modal" role="dialog" aria-modal="true">
              <div class="modal-head">
                <div>
                  <h2>更新日志</h2>
                  <p class="ulog-path" title="${esc(payload?.dir || '')}">${esc(payload?.dir || '')}</p>
                </div>
                <button class="modal-close" data-close title="关闭">${icon('x')}</button>
              </div>
              <div class="modal-body ulog-body">${logBody}</div>
              <div class="modal-foot">
                <button class="btn btn-ghost" data-action="open-update-log">${icon('folder')}打开所在文件夹</button>
                <button class="btn btn-primary" data-close>关闭</button>
              </div>
            </div>
          </div>`);
        return;
      }
}

/** open-error-log
 *  原 case 体（L2902–L2914），逐字搬出，仅末尾 break → return。 */
export async function __act_open_error_log(action, id, element, event) {
  {
        try {
          const result = await api.openErrorLog(element.dataset.logName || '');
          if (!result || result.ok === false) {
            toast(`打开日志位置失败：${(result && result.error) || '未知原因'}`, 'error');
          } else if (!result.name) {
            toast('还没有生成日志文件，已打开数据目录', 'info');
          }
        } catch (error) {
          toast(`打开日志位置失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** copy-error-log
 *  原 case 体（L2915–L2943），逐字搬出，仅末尾 break → return。 */
export async function __act_copy_error_log(action, id, element, event) {
  {
        let payload = null;
        try {
          payload = await api.readErrorLog(element.dataset.logName || '');
        } catch (error) {
          toast(`读取日志失败：${humanError(error)}`, 'error');
          return;
        }
        if (!payload || payload.ok === false) {
          toast((payload && payload.error) || '读取日志失败', 'error');
          return;
        }
        try {
          await navigator.clipboard.writeText(payload.text || '');
          toast(`已把 ${payload.name || '日志'} 复制到剪贴板`, 'success');
        } catch {
          /*
           * 剪贴板在某些环境下会被拒（远程桌面、组策略、窗口未聚焦）。
           * 这时不能让用户没着落：退回「打开日志位置」，让他手动复制。
           */
          toast('写入剪贴板被系统拒绝，已打开日志位置，可手动复制', 'info');
          try {
            await api.openErrorLog(payload.name || '');
          } catch {
            /* 打开也失败就到此为止，上面的 toast 已经交代过 */
          }
        }
        return;
      }
}

/** check-update
 *  原 case 体（L2944–L2959），逐字搬出，仅末尾 break → return。 */
export async function __act_check_update(action, id, element, event) {
  {
        try {
          toast('正在检查更新…', 'info');
          const result = await api.checkUpdate();
          if (result && result.hasUpdate) {
            openUpdateModal(result);
          } else if (result && result.ok) {
            toast('已经是最新版本', 'success');
          } else {
            toast(result && result.error ? `检查失败：${result.error}` : '检查失败', 'error');
          }
        } catch (error) {
          toast(`检查失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** apply-update
 *  原 case 体（L2960–L3023），逐字搬出，仅末尾 break → return。 */
export async function __act_apply_update(action, id, element, event) {
  {
        const info = state.update || {};
        const ok = await confirmDialog({
          title: `更新到 v${info.latest || ''}`,
          message: '会关闭启动器、用更新包覆盖程序文件，然后自动重新打开。\n\n游戏、账号、抽卡记录、歌单和设置都在数据目录里，不会被覆盖。',
          confirmText: '开始更新',
        });
        if (!ok) return;
        /*
         * 确认框是用 openModal 顶掉「发现新版本」那个弹窗的，确认之后 modalRoot 会被清空。
         * 结果就是：整个下载（完整包 188 MB）期间界面上既没有进度条也没有别的反馈，
         * 只有一个开场 toast，用户看到的就是「点了没反应、也不知道在下什么」。
         * 所以这里把更新弹窗重新立起来，进度区立刻可见，后面的 onUpdateProgress 才有地方落。
         */
        openUpdateModal({ ...info, percent: 0 });
        setUpdateProgress(0, '正在准备下载…');
        const busyBtn = document.querySelector('.update-modal [data-action="apply-update"]');
        if (busyBtn) {
          busyBtn.disabled = true;
          busyBtn.textContent = '正在下载…';
        }
        /*
         * 进度同时进左下角任务坞。
         *
         * 弹窗只在「点立即更新」那一下存在：切到别的页面、或者手滑关掉弹窗，
         * 两百多 MB 的下载就一点反馈都没有了（「总得给个
         * 看到下载过程的东西吧」）。坞是全局的，和游戏预下载走同一套显示——
         * 阶段文字、进度条、已下 / 总量、速度都在那一行里。
         */
        const updateJob = {
          id: `launcher-update-${Date.now()}`,
          mode: 'launcher',
          serverName: '启动器',
          gameName: info.latest ? `v${info.latest}` : '',
          status: 'running',
          percent: 0,
          phase: '正在准备下载…',
          stats: '',
        };
        __set_sophonJobs(sophonJobs.filter((item) => item.mode !== 'launcher'));
        sophonJobs.push(updateJob);
        renderTaskDock();
        try {
          toast('开始下载更新包，进度在左下角「进行中的任务」里', 'info');
          const result = await api.applyUpdate();
          if (result && result.ok) {
            closeModal();
            toast('正在覆盖更新，启动器即将重新打开…', 'success');
          } else if (result && result.message) {
            toast(result.message, 'info');
          }
        } catch (error) {
          toast(`更新失败：${humanError(error)}`, 'error');
        } finally {
          /*
           * 成功时启动器马上就重启，这一条其实看不到；失败或用户放弃时必须收走，
           * 否则坞里会一直挂着一条永远不动的「正在准备下载…」——就是预下载当初
           * 「下完了坞里还显示还在」那个毛病。
           */
          __set_sophonJobs(sophonJobs.filter((item) => item !== updateJob));
          renderTaskDock();
        }
        return;
      }
}

/** save-proxy-rules
 *  原 case 体（L3024–L3045），逐字搬出，仅末尾 break → return。 */
export async function __act_save_proxy_rules(action, id, element, event) {
  {
        const input = document.querySelector('#proxy-rules');
        const raw = (input ? input.value : '').trim();
        // 前端先挡一道，免得用户填完发现「保存了但没生效」
        if (raw && !/^(https?|socks5h?):\/\/[^\s/]+/i.test(raw)) {
          toast('地址要以 http:// 、https:// 或 socks5:// 开头', 'error');
          return;
        }
        await api.updateSettings({ proxyRules: raw });
        state.settings.proxyRules = raw;
        toast(raw ? '代理已生效，正在重新检查更新…' : '已改回直连', 'success');
        if (raw) {
          try {
            const result = await api.checkUpdate();
            if (result && result.hasUpdate) openUpdateModal(result);
          } catch (error) {
            toast(`走代理后检查失败：${humanError(error)}`, 'error');
          }
        }
        render();
        return;
      }
}

/** import-system-proxy
 *  原 case 体（L3047–L3066），逐字搬出，仅末尾 break → return。 */
export async function __act_import_system_proxy(action, id, element, event) {
  {
        try {
          const info = await api.proxy.system();
          if (!info || !info.ok) {
            toast((info && info.detail) || '读不到系统代理', 'error');
            return;
          }
          if (!info.rules) {
            toast('系统当前是直连，没有可以导入的代理', 'info');
            return;
          }
          const input = document.querySelector('#proxy-rules');
          if (input) input.value = info.rules;
          // 只填不保存：万一读出来的是别的软件的代理，用户还得有机会改
          toast(`${info.detail}，已填进输入框，点「保存」生效`, 'success');
        } catch (error) {
          toast(`读取系统代理失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** test-proxy
 *  原 case 体（L3068–L3098），逐字搬出，仅末尾 break → return。 */
export async function __act_test_proxy(action, id, element, event) {
  {
        const input = document.querySelector('#proxy-rules');
        const raw = (input ? input.value : '').trim();
        if (raw && !/^(https?|socks5h?):\/\/[^\s/]+/i.test(raw)) {
          toast('地址要以 http:// 、https:// 或 socks5:// 开头', 'error');
          return;
        }
        // 测的是输入框里当下的值，不是已保存的值——改完不用先保存就能验
        setProxyProbe({ state: 'running', ok: false, text: '' });
        try {
          const result = await api.proxy.test(raw);
          const detail = (result.results || [])
            .map((item) => {
              if (item.ok) return `${item.name} 通（${(item.ms / 1000).toFixed(1)} 秒）`;
              const why = item.error || (item.status ? `HTTP ${item.status}` : '无响应');
              return `${item.name} 不通（${why}）`;
            })
            .join(' · ');
          const text = detail || result.error || '没有拿到测试结果';
          setProxyProbe({
            state: 'done',
            ok: Boolean(result.ok),
            text: `${result.ok ? '可以连通' : '连不上'}：${text}`,
          });
          if (!result.ok) toast('这条路走不通，换个地址或直接留空直连', 'error');
        } catch (error) {
          setProxyProbe({ state: 'done', ok: false, text: `测试失败：${humanError(error)}` });
          toast(`测试失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** export-diagnostics
 *  原 case 体（L3100–L3114），逐字搬出，仅末尾 break → return。 */
export async function __act_export_diagnostics(action, id, element, event) {
  {
        toast('正在收集诊断信息…', 'info');
        try {
          const result = await api.exportDiagnostics();
          if (!result || !result.ok) {
            toast(`导出失败：${(result && result.error) || '未知原因'}`, 'error');
            return;
          }
          const name = String(result.path || '').split(/[\\/]/).pop();
          toast(`已导出到桌面：${name}（含 ${result.requests || 0} 条网络记录）`, 'success');
        } catch (error) {
          toast(`导出失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** save-update-source-mode
 *  原 case 体（L3116–L3136），逐字搬出，仅末尾 break → return。 */
export async function __act_save_update_source_mode(action, id, element, event) {
  {
        const select = document.querySelector('#update-source-mode');
        const mode = (select ? select.value : 'auto') || 'auto';
        await api.updateSettings({ updateSourceMode: mode });
        state.settings.updateSourceMode = mode;
        /*
         * 模式改了必须立刻验一次：用户选「Gitee 镜像」就是想确认这条路通不通，
         * 保存完什么都不发生的话，他只能自己去点「检查更新」猜。
         */
        toast('更新源已保存，正在检查…', 'success');
        try {
          const result = await api.checkUpdate();
          if (result && result.hasUpdate) openUpdateModal(result);
          else if (result && result.ok) toast('已经是最新版本', 'success');
          else toast((result && result.error) || '检查失败', 'error');
        } catch (error) {
          toast(`检查失败：${humanError(error)}`, 'error');
        }
        render();
        return;
      }
}

/** save-update-source
 *  原 case 体（L3137–L3160），逐字搬出，仅末尾 break → return。 */
export async function __act_save_update_source(action, id, element, event) {
  {
        const input = document.querySelector('#update-manifest');
        const value = (input ? input.value : '').trim();
        await api.updateSettings({ updateManifest: value });
        toast(value ? '更新源已保存，正在检查…' : '已改回内置的官方源', 'success');
        if (value) {
          try {
            const result = await api.checkUpdate();
            if (result && result.hasUpdate) openUpdateModal(result);
          } catch (error) {
            toast(`检查失败：${humanError(error)}`, 'error');
          }
        } else {
          try {
            const result = await api.checkUpdate();
            if (result && result.hasUpdate) openUpdateModal(result);
          } catch {
            /* 内置源读不到时不打扰用户 */
          }
        }
        state.settings.updateManifest = value;
        render();
        return;
      }
}

/** fill-gitcode-source
 *  原 case 体（L3161–L3176），逐字搬出，仅末尾 break → return。 */
export async function __act_fill_gitcode_source(action, id, element, event) {
  {
        const input = document.querySelector('#update-manifest');
        if (input) input.value = GITCODE_MANIFEST_URL;
        await api.updateSettings({ updateManifest: GITCODE_MANIFEST_URL });
        toast('已换成 GitCode 更新源，正在检查…', 'success');
        try {
          const result = await api.checkUpdate();
          if (result && result.hasUpdate) openUpdateModal(result);
          else if (result && result.ok) toast('已经是最新版本', 'success');
          else toast((result && result.error) || '检查失败', 'error');
        } catch (error) {
          toast(`检查失败：${humanError(error)}`, 'error');
        }
        render();
        return;
      }
}

/** fill-mirror-source
 *  原 case 体（L3177–L3192），逐字搬出，仅末尾 break → return。 */
export async function __act_fill_mirror_source(action, id, element, event) {
  {
        const input = document.querySelector('#update-manifest');
        if (input) input.value = GITEE_MANIFEST_URL;
        await api.updateSettings({ updateManifest: GITEE_MANIFEST_URL });
        toast('已换成国内镜像源，正在检查…', 'success');
        try {
          const result = await api.checkUpdate();
          if (result && result.hasUpdate) openUpdateModal(result);
          else if (result && result.ok) toast('已经是最新版本', 'success');
          else toast((result && result.error) || '检查失败', 'error');
        } catch (error) {
          toast(`检查失败：${humanError(error)}`, 'error');
        }
        render();
        return;
      }
}

/** rollback-update
 *  原 case 体（L3193–L3210），逐字搬出，仅末尾 break → return。 */
export async function __act_rollback_update(action, id, element, event) {
  {
        const backup = state.update && state.update.backup;
        const target = backup && backup.version ? `v${backup.version}` : '上一个版本';
        const ok = await confirmDialog({
          title: '回到上一个版本',
          message: `会把程序文件还原到升级前的 ${target}，游戏、账号、抽卡记录和设置都不受影响。还原完成后自动重启。`,
          confirmText: '还原并重启',
        });
        if (!ok) return;
        try {
          const result = await api.rollbackUpdate();
          if (result && result.ok) toast('正在还原并重启…', 'success');
          else toast((result && result.message) || '没有找到可回滚的备份', 'error');
        } catch (error) {
          toast(`回滚失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** open-changelog
 *  原 case 体（L3211–L3214），逐字搬出，仅末尾 break → return。 */
export async function __act_open_changelog(action, id, element, event) {
  {
        navigate('news');
        return;
      }
}

/** open-changelog-file
 *  原 case 体（L3215–L3245），逐字搬出，仅末尾 break → return。 */
export async function __act_open_changelog_file(action, id, element, event) {
  {
        // 完整更新说明（更新说明.md，打包进来的那份）
        let text = '';
        try {
          text = await api.readChangelog();
        } catch (error) {
          toast(`读取更新说明失败：${humanError(error)}`, 'error');
          return;
        }
        if (!String(text || '').trim()) {
          toast('这个版本里没有带更新说明文件', 'error');
          return;
        }
        openModal(`
          <div class="modal-backdrop" data-backdrop>
            <div class="modal chg-modal" role="dialog" aria-modal="true">
              <div class="modal-head">
                <div>
                  <h2>完整更新说明</h2>
                  <p class="chg-path">更新说明.md</p>
                </div>
                <button class="modal-close" data-close title="关闭">${icon('x')}</button>
              </div>
              <div class="modal-body chg-body">${changelogMarkup(text)}</div>
              <div class="modal-foot">
                <button class="btn btn-primary" data-close>关闭</button>
              </div>
            </div>
          </div>`);
        return;
      }
}

/** pick-update-source
 *  原 case 体（L3247–L3259），逐字搬出，仅末尾 break → return。 */
export async function __act_pick_update_source(action, id, element, event) {
  {
        try {
          const result = await api.pickUpdateSource();
          if (!result || result.cancelled) return;
          const status = result.status || {};
          toast(status.hasUpdate ? `发现新版本 v${status.latest}` : '更新源已设置', 'success');
          if (status.hasUpdate) openUpdateModal(status);
          render();
        } catch (error) {
          toast(`选择失败：${humanError(error)}`, 'error');
        }
        return;
      }
}

/** install-update
 *  原 case 体（L3260–L3275），逐字搬出，仅末尾 break → return。 */
export async function __act_install_update(action, id, element, event) {
  {
        const ok = await confirmDialog({
          title: '导入启动器更新包',
          message:
            '会关闭启动器，用 ZIP 中的文件覆盖程序目录，然后重新打开。\n\n游戏、账号、设置和封面数据保存在独立的数据目录，不会被覆盖。',
          confirmText: '覆盖并重启',
        });
        if (!ok) return;
        try {
          const result = await api.installUpdate();
          if (result?.ok) toast('正在覆盖更新，启动器即将重新打开…', 'success');
        } catch (error) {
          toast(`更新失败：${error.message}`, 'error');
        }
        return;
      }
}

/** relaunch-admin
 *  原 case 体（L3276–L3287），逐字搬出，仅末尾 break → return。 */
export async function __act_relaunch_admin(action, id, element, event) {
  {
        const ok = await confirmDialog({
          title: '以管理员身份重启',
          message: 'Windows 会弹出 UAC 确认。重启后当前页面会关闭，请重新打开启动器。',
          confirmText: '重启',
        });
        if (ok) {
          const result = await api.relaunchAdmin();
          if (!result.ok) toast(result.error, 'error');
        }
        return;
      }
}

/** change-download-dir
 *  原 case 体（L3288–L3295），逐字搬出，仅末尾 break → return。 */
export async function __act_change_download_dir(action, id, element, event) {
  {
        const dir = await api.pick.directory();
        if (dir) {
          await api.updateSettings({ downloadDir: dir });
          toast('下载文件夹已更新', 'success');
        }
        return;
      }
}

/** update-endfield-packs
 *  原 case 体（L3296–L3313），逐字搬出，仅末尾 break → return。 */
export async function __act_update_endfield_packs(action, id, element, event) {
  {
        toast('正在检查终末地官方渠道包…', 'info');
        try {
          const result = await api.endfield.updateOfficial();
          const updated = (result.results || []).filter((item) => !item.skipped && item.updated);
          const failed = (result.results || []).filter((item) => item.error);
          if (failed.length) {
            toast(`渠道包下载失败：${failed.map((item) => item.iconName).join('、')}`, 'error');
          } else if (updated.length) {
            toast(`渠道包已备齐：${updated.map((item) => item.iconName).join('、')}`, 'success');
          } else {
            toast('官方渠道包已是最新版本', 'success');
          }
        } catch (error) {
          toast(`官方渠道包更新失败：${error.message}`, 'error');
        }
        return;
      }
}

/** update-endfield-packs-all
 *  原 case 体（L3314–L3327），逐字搬出，仅末尾 break → return。 */
export async function __act_update_endfield_packs_all(action, id, element, event) {
  {
        toast('正在下载全部终末地渠道包（约 400MB）…', 'info');
        try {
          const result = await api.endfield.updateOfficial({ all: true });
          const updated = (result.results || []).filter((item) => !item.skipped && item.updated);
          toast(
            updated.length ? `已备齐 ${updated.length} 个渠道包` : '官方渠道包已是最新版本',
            'success'
          );
        } catch (error) {
          toast(`下载失败：${error.message}`, 'error');
        }
        return;
      }
}

/** update-arknights-packs
 *  原 case 体（L3328–L3346），逐字搬出，仅末尾 break → return。 */
export async function __act_update_arknights_packs(action, id, element, event) {
  {
        toast('正在获取明日方舟渠道包…', 'info');
        try {
          const result = await api.endfield.updateArknights();
          const updated = (result.results || []).filter((item) => item.updated);
          const failed = (result.results || []).filter((item) => item.error);
          if (failed.length) {
            toast(
              `没取到：${failed.map((item) => item.error).join('；')}`,
              'error'
            );
          } else {
            toast(`明日方舟渠道包已备齐：${updated.map((item) => item.iconName).join('、')}`, 'success');
          }
        } catch (error) {
          toast(`明日方舟渠道包下载失败：${error.message}`, 'error');
        }
        return;
      }
}

/** update-arknights-game
 *  原 case 体（L3347–L3386），逐字搬出，仅末尾 break → return。 */
export async function __act_update_arknights_game(action, id, element, event) {
  {
        const game = (state.games || []).find((item) => item.builtinKey === 'arknights');
        const server = game?.servers.find((item) => item.active);
        if (!game || !server?.exists) {
          toast('先配置明日方舟客户端路径', 'error');
          return;
        }
        const isYostar = ['global-en', 'global-jp', 'global-kr'].includes(server.channel);
        const ok = await confirmDialog({
          title: '更新明日方舟游戏本体',
          message: isYostar
            ? `将从 Yostar 官方接口按 CRC64 清单逐文件校验，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n更新期间请勿启动游戏。`
            : `将从官方接口对比完整游戏清单，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n首次对比可能读取大量文件，更新期间请勿启动游戏。`,
          confirmText: '开始更新',
        });
        if (!ok) return;
        toast('正在检查明日方舟游戏版本…', 'info');
        try {
          const result = await api.endfield.updateArknightsGame();
          // 国服清单链路给 updated + skipped；Yostar 三区给 downloaded（没有 skipped），
          // 按渠道分开读字段，别让「已更新到 X：undefined 个文件」出现在成功提示里。
          const changed = isYostar ? Number(result.downloaded) : Number(result.updated);
          // 国服清单链路用 skipped 表示「没动文件」；Yostar 三区返回体没有这个字段，
          // 用「本次下载文件数为 0」判断，别把已是最新说成「已更新到 X：0 个文件」。
          const noChange = isYostar ? changed === 0 : Boolean(result.skipped);
          toast(
            noChange
              ? `明日方舟已是最新版本（${result.version}）`
              : `明日方舟已更新到 ${result.version}：${changed || 0} 个文件`,
            'success'
          );
          await api.getState().then(onState);
        } catch (error) {
          toast(`明日方舟本体更新失败：${error.message}`, 'error');
        } finally {
          // 同终末地：方舟这条也不带 jobId、后端不发 done，面板得自己收。
          if (typeof setTaskState === 'function') setTaskState(null);
        }
        return;
      }
}

/** nte-open-launcher
 *  原 case 体（L3387–L3395），逐字搬出，仅末尾 break → return。 */
export async function __act_nte_open_launcher(action, id, element, event) {
  {
        try {
          await api.neverness.openLauncher();
          toast('官方启动器已打开，游戏本体更新交给它处理', 'success');
        } catch (error) {
          toast(humanError(error), 'error');
        }
        return;
      }
}

/** repair-endfield-game
 *  原 case 体（L3396–L3400），逐字搬出，仅末尾 break → return。 */
export async function __act_repair_endfield_game(action, id, element, event) {
  {
        const game = (state.games || []).find((item) => item.builtinKey === 'endfield');
        await repairGameFlow(game);
        return;
      }
}

/** repair-arknights-game
 *  原 case 体（L3401–L3405），逐字搬出，仅末尾 break → return。 */
export async function __act_repair_arknights_game(action, id, element, event) {
  {
        const game = (state.games || []).find((item) => item.builtinKey === 'arknights');
        await repairGameFlow(game);
        return;
      }
}

/** repair-game
 *  原 case 体（L3406–L3410），逐字搬出，仅末尾 break → return。 */
export async function __act_repair_game(action, id, element, event) {
  {
        const game = (state.games || []).find((item) => item.id === (element?.dataset?.game || id));
        await repairGameFlow(game, element?.dataset?.server);
        return;
      }
}

/**
 * silver-installer
 *
 * 白银之城的官服 / B服 / 国际服 三条渠道各自只有一个官方安装包，没有公开的整包清单
 * （游戏本体走官方启动器私有接口，全程 Lys 加密）。所以这一行没装的时候，
 * 给的是「下载官方安装包」—— 官网那颗按钮做的事，我们只是把它接到任务队列里，
 * 顺带带上断点续传、限速和进度。
 *
 * 下完之后安装包在「下载」页，点开就是官方安装器；装完再用「自动检测」把客户端指进来。
 */
export async function __act_silver_installer(action, id, element, event) {
  const game = (state.games || []).find((item) => item.id === (element?.dataset?.game || id));
  const server = ((game && game.servers) || []).find((item) => item.id === (element?.dataset?.server || ''));
  const channel = String((server && server.channel) || 'official');
  const label = (server && server.name) || (game && game.name) || '白银之城';
  if (!api.silver || typeof api.silver.downloadInstaller !== 'function') {
    toast('这个版本的启动器还没接安装包下载，请先去官网手动下载', 'error');
    return;
  }
  element?.classList.add('is-busy');
  try {
    const result = await api.silver.downloadInstaller(channel);
    if (!result || !result.ok) {
      toast((result && result.error) || '下载安装包失败', 'error');
      /* 链接失效时把官网入口直接给出去，不让人卡在一句报错上 */
      const site = result && result.site;
      if (site && api.openExternal) {
        try {
          await api.openExternal(site);
        } catch {
          /* 打不开官网也不影响这句提示 */
        }
      }
      return;
    }
    const total = result.probe && result.probe.size ? fmtBytes(result.probe.size) : '';
    if (result.reused) {
      toast(label + '的安装包已经在下载队列里了' + (total ? '（' + total + '）' : ''), 'success');
    } else {
      toast('已开始下载' + label + '官方安装包' + (total ? '（' + total + '）' : '') + '，进度看「下载」页', 'success');
    }
  } catch (error) {
    toast((error && error.message) || '下载安装包失败', 'error');
  } finally {
    element?.classList.remove('is-busy');
  }
}

/** release-endfield-packs
 *  原 case 体（L3411–L3413），逐字搬出，仅末尾 break → return。 */
export async function __act_release_endfield_packs(action, id, element, event) {
  await releaseChannelPacks('endfield');
        return;
}

/** release-arknights-packs
 *  原 case 体（L3414–L3416），逐字搬出，仅末尾 break → return。 */
export async function __act_release_arknights_packs(action, id, element, event) {
  await releaseChannelPacks('arknights');
        return;
}

/** release-channel-packs
 *  原 case 体（L3418–L3420），逐字搬出，仅末尾 break → return。 */
export async function __act_release_channel_packs(action, id, element, event) {
  await releaseChannelPacks('all');
        return;
}

/** refresh-storage
 *  原 case 体（L3422–L3425），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_storage(action, id, element, event) {
  __set_storageUsage(null);
        refreshStorageUsage(true);
        return;
}

/** clean-storage
 *  原 case 体（L3426–L3428），逐字搬出，仅末尾 break → return。 */
export async function __act_clean_storage(action, id, element, event) {
  await cleanStorageGroup(element?.dataset?.id || '');
        return;
}

/** clean-storage-all
 *  原 case 体（L3429–L3431），逐字搬出，仅末尾 break → return。 */
export async function __act_clean_storage_all(action, id, element, event) {
  await cleanStorageGroup('all');
        return;
}

/** music-cache-clear
 *  原 case 体（L3433–L3457），逐字搬出，仅末尾 break → return。 */
export async function __act_music_cache_clear(action, id, element, event) {
  {
        const ok = await confirmDialog({
          title: '清空音乐缓存',
          message: '会删掉本机已经缓存的全部音频文件。不影响账号、设置和抽卡记录；下次播放这些歌会重新下载一次。',
          confirmText: '清空',
        });
        if (!ok) return;
        try {
          // 先记下清空前的占用，clear() 返回的 stats 已经是空目录了
          let before = 0;
          try {
            const prev = await api.musicCacheStats();
            before = Number(prev?.bytes || 0);
          } catch {
            /* 取不到就只报「已清空」 */
          }
          await api.musicCacheClear();
          if (typeof invalidateMusicCacheStats === 'function') invalidateMusicCacheStats();
          if (typeof refreshStorageUsage === 'function') refreshStorageUsage(true);
          toast(before ? `缓存已清空，释放 ${storageSize(before)}` : '缓存已清空', 'success');
        } catch (error) {
          toast(`清空缓存失败：${error.message}`, 'error');
        }
        return;
      }
}

/** music-cache-open
 *  原 case 体（L3458–L3460），逐字搬出，仅末尾 break → return。 */
export async function __act_music_cache_open(action, id, element, event) {
  await api.musicCacheOpen().catch((error) => toast(`打开失败：${error.message}`, 'error'));
        return;
}

/** toggle-gacha-backup
 *  原 case 体（L3467–L3484），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_gacha_backup(action, id, element, event) {
  {
        const next = !gachaBackupState().enabled;
        const result = await api.gacha.backupSave({ ...(gachaBackupFormPatch() || {}), enabled: next });
        if (!result || result.ok === false) {
          toast(result?.error || '保存失败', 'error');
          return;
        }
        state.gachaBackup = result.backup;
        paintSwitch(element, next);
        toast(
          next
            ? `已开启：填好网盘信息和应用密码后，启动约 2 分钟会传第一次，之后每 ${Number(state.gachaBackup?.intervalDays) || 7} 天一次`
            : '已关闭云备份，云端已有的备份不会删',
          next ? 'success' : 'info'
        );
        render({ preserveScroll: true });
        return;
      }
}

/** gacha-backup-preset
 *  原 case 体（L3486–L3502），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_backup_preset(action, id, element, event) {
  {
        const key = element?.dataset?.value || 'custom';
        const preset = GACHA_BACKUP_PRESETS.find(([id]) => id === key);
        if (!preset) return;
        const input = document.getElementById('gacha-backup-url');
        if (input && preset[2]) {
          input.value = preset[2];
          input.focus();
        }
        document.querySelectorAll('[data-action="gacha-backup-preset"]').forEach((node) => {
          node.classList.toggle('active', node.dataset.value === key);
        });
        const row = element.closest('.setting-row');
        const hint = row ? row.querySelector('.setting-copy > span') : null;
        if (hint) hint.textContent = preset[3];
        return;
      }
}

/** save-gacha-backup
 *  原 case 体（L3503–L3527），逐字搬出，仅末尾 break → return。 */
export async function __act_save_gacha_backup(action, id, element, event) {
  {
        const form = gachaBackupFormPatch();
        if (!form) return;
        if (!form.url) {
          toast('先把网盘地址填上', 'error');
          return;
        }
        if (!form.username) {
          toast('网盘账号也要填', 'error');
          return;
        }
        if (!form.password && !gachaBackupState().hasPassword) {
          toast('应用密码还没填，备份跑不起来', 'error');
          return;
        }
        const result = await api.gacha.backupSave(form);
        if (!result || result.ok === false) {
          toast(result?.error || '保存失败', 'error');
          return;
        }
        state.gachaBackup = result.backup;
        toast('已保存', 'success');
        render({ preserveScroll: true });
        return;
      }
}

/** test-gacha-backup
 *  原 case 体（L3528–L3544），逐字搬出，仅末尾 break → return。 */
export async function __act_test_gacha_backup(action, id, element, event) {
  {
        const form = gachaBackupFormPatch();
        if (!form) return;
        // 先存再测：不然测的是上一次的旧地址，用户改完地址会以为没生效
        const saved = await api.gacha.backupSave(form).catch(() => null);
        if (saved?.backup) state.gachaBackup = saved.backup;
        if (saved && saved.ok === false) {
          toast(saved.error || '保存失败', 'error');
          return;
        }
        toast('正在连网盘…', 'info');
        const result = await api.gacha.backupTest().catch((error) => ({ ok: false, error: error.message }));
        if (result?.ok) toast(result.text || '连接正常', 'success');
        else toast(result?.error || '连不上网盘', 'error');
        render({ preserveScroll: true });
        return;
      }
}

/** gacha-backup-restore
 *  原 case 体（L3545–L3563），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_backup_restore(action, id, element, event) {
  {
        const confirmed = await confirmDialog({
          title: '从云端恢复抽卡记录',
          message:
            '会拉云端最新一份备份，按记录 Id 去重合并进本地。只增不删，现在电脑上的记录一条都不会被覆盖。\n\n现在开始？',
          confirmText: '开始恢复',
        });
        if (!confirmed) return;
        const result = await api.gacha.backupRestore('').catch((error) => ({ ok: false, error: error.message }));
        if (!result?.ok) {
          toast(result?.error || '恢复失败', 'error');
          return;
        }
        // 抽卡页下次进去会自己重新加载（和导入后同一套机制）
        state.gacha = null;
        toast(result.text || '已从云端恢复', 'success');
        render({ preserveScroll: true });
        return;
      }
}

/** gacha-backup-now
 *  原 case 体（L3564–L3582），逐字搬出，仅末尾 break → return。 */
export async function __act_gacha_backup_now(action, id, element, event) {
  {
        const state2 = gachaBackupState();
        if (!state2.enabled) {
          toast('先把云备份开关打开', 'error');
          return;
        }
        // 先落表单再备份：用户刚改完地址没点保存也能直接备份
        const form = gachaBackupFormPatch();
        if (form) await api.gacha.backupSave(form).catch(() => null);
        toast('正在备份…', 'info');
        const result = await api.gacha.backupNow().catch((error) => ({ ok: false, error: error.message }));
        if (result?.ok) toast(result.text || '备份成功', 'success');
        else toast(result?.error || '备份失败', 'error');
        // runGachaBackup 会 pushState，这里重拉一次状态让界面刷新
        const fresh = await api.gacha.backupStatus().catch(() => null);
        if (fresh) state.gachaBackup = fresh;
        render({ preserveScroll: true });
        return;
      }
}

/** channel-pack-download
 *  原 case 体（L3584–L3595），逐字搬出，仅末尾 break → return。 */
export async function __act_channel_pack_download(action, id, element, event) {
  {
        const game = element?.dataset?.game || '';
        const channel = element?.dataset?.channel || '';
        try {
          await api.endfield.packDownload({ game, channel });
          toast('渠道包已就绪', 'success');
        } catch (error) {
          toast(`渠道包下载失败：${error.message}`, 'error');
        }
        await refreshChannelPackManager();
        return;
      }
}

/** channel-pack-release
 *  原 case 体（L3596–L3615），逐字搬出，仅末尾 break → return。 */
export async function __act_channel_pack_release(action, id, element, event) {
  {
        const directory = element?.dataset?.directory || '';
        const label = element?.dataset?.label || directory;
        const ok = await confirmDialog({
          title: `释放${label}渠道包`,
          message:
            '只删这一个渠道包，其他渠道不受影响。\n\n' +
            '之后切到这个服时会重新问你要不要下；直接点「启动」不会问，所以释放后第一次还是走切服补回来。',
          confirmText: '释放',
        });
        if (!ok) return;
        try {
          const result = await api.endfield.deletePacks({ directories: [directory] });
          toast(`已释放 ${packBytesText(result.freed)}`, 'success');
        } catch (error) {
          toast(`释放失败：${error.message}`, 'error');
        }
        await refreshChannelPackManager();
        return;
      }
}

/** channel-pack-download-all
 *  原 case 体（L3616–L3627），逐字搬出，仅末尾 break → return。 */
export async function __act_channel_pack_download_all(action, id, element, event) {
  {
        toast('正在下载全部渠道包…', 'info');
        try {
          await api.endfield.updateOfficial({ all: true });
          await api.endfield.updateArknights();
          toast('渠道包已备齐', 'success');
        } catch (error) {
          toast(`下载失败：${error.message}`, 'error');
        }
        await refreshChannelPackManager();
        return;
      }
}

/** manage-endfield-packs
 *  原 case 体（L3628–L3630），逐字搬出，仅末尾 break → return。 */
export async function __act_manage_endfield_packs(action, id, element, event) {
  openEndfieldPackModal();
        return;
}

/** update-endfield-game
 *  原 case 体（L3631–L3665），逐字搬出，仅末尾 break → return。 */
export async function __act_update_endfield_game(action, id, element, event) {
  {
        const game = (state.games || []).find((item) => item.builtinKey === 'endfield');
        const server = game?.servers.find((item) => item.active);
        if (!game || !server?.exists) {
          toast('先配置终末地客户端路径', 'error');
          return;
        }
        const ok = await confirmDialog({
          title: '更新终末地游戏本体',
          message: `将从官方接口对比完整游戏清单，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n首次对比可能读取大量文件，更新期间请勿启动游戏。`,
          confirmText: '开始更新',
        });
        if (!ok) return;
        toast('正在检查终末地游戏版本…', 'info');
        try {
          const result = await api.endfield.updateGame();
          toast(
            result.skipped
              ? `终末地已是最新版本（${result.version}）`
              : `终末地已更新到 ${result.version}：${result.updated} 个文件`,
            'success'
          );
          await api.getState().then(onState);
        } catch (error) {
          toast(`终末地本体更新失败：${error.message}`, 'error');
        } finally {
          /*
           * 服务器面板这条路不带 jobId，进度走 endfield:progress，而终末地后端从来不发
           * phase:'done'（全文件只有 download），光靠事件收不掉启动页那块统一面板。
           * 这里自己收一次，免得更新完面板一直挂着。
           */
          if (typeof setTaskState === 'function') setTaskState(null);
        }
        return;
      }
}

/** sync-endfield-packs
 *  原 case 体（L3666–L3677），逐字搬出，仅末尾 break → return。 */
export async function __act_sync_endfield_packs(action, id, element, event) {
  {
        const result = await api.endfield.syncPacks();
        if (result?.ok) {
          toast(
            result.updated.length
              ? `渠道包已更新：${result.updated.join('、')}`
              : '渠道包已是最新版本',
            'success'
          );
        }
        return;
      }
}

/** import-endfield-packs
 *  原 case 体（L3678–L3684），逐字搬出，仅末尾 break → return。 */
export async function __act_import_endfield_packs(action, id, element, event) {
  {
        const result = await api.endfield.importPacks();
        if (result?.ok) {
          toast(`已导入 ${result.imported.length} 个渠道包，之后不再需要 XelLauncher`, 'success');
        }
        return;
      }
}

/** change-endfield-pack-root
 *  原 case 体（L3685–L3692），逐字搬出，仅末尾 break → return。 */
export async function __act_change_endfield_pack_root(action, id, element, event) {
  {
        const dir = await api.pick.directory();
        if (dir) {
          await api.updateSettings({ endfieldPackRoot: dir });
          toast('终末地渠道包目录已更新', 'success');
        }
        return;
      }
}

/** pick-endfield-official-games / start-pick-official-games
 *  原 case 体（L3694–L3719），逐字搬出，仅末尾 break → return。 */
export async function __act_pick_endfield_official_games(action, id, element, event) {
  {
        /*
         * 两个入口共用这一段：设置页那一行（pick-endfield-official-games）和
         * 启动页服务器菜单同一排的那个按钮（start-pick-official-games）。
         * 逻辑一模一样，只是入口不同，所以合并成一个 case 分支。
         */
        const picked = await api.pick.executable();
        if (!picked) return;
        /*
         * 官方启动器有两个常见可执行文件：
         *   · <根目录>\Launcher.exe（用户最容易点到的那个）
         *   · <根目录>\<版本号>\Games.exe（真正拉起游戏的那个，带 requireAdministrator）
         * 所以不能只认 Games.exe 文件名 —— 交给主进程去它周围找真正能用的。
         */
        const result = await api.endfield
          .resolveOfficialGamesExe(picked)
          .catch((error) => ({ ok: false, reason: error && error.message ? error.message : '' }));
        if (!result || !result.ok) {
          toast((result && result.reason) || `没在这个位置找到 Games.exe：${picked}`, 'error');
          return;
        }
        await api.updateSettings({ endfieldOfficialGamesExe: result.exe });
        toast(`终末地官方启动器已设置：${result.exe}`, 'success');
        render();
        return;
      }
}

/** reset-endfield-official-games
 *  原 case 体（L3720–L3725），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_endfield_official_games(action, id, element, event) {
  {
        await api.updateSettings({ endfieldOfficialGamesExe: '' });
        toast('已恢复自动搜索官方启动器', 'success');
        render();
        return;
      }
}

/** 保存蓝原启动器路径并立刻应用主进程返回的最新快照。 */
async function saveAzurLauncherPath(value) {
  const snapshot = await api.updateSettings({ azurLauncherExe: value });
  if (snapshot && Array.isArray(snapshot.games)) onState(snapshot);
  return snapshot;
}

/** pick-azur-launcher / pick-azur-launcher-start
 *  官服、B服、国际服的 launcher.exe 都可以；真正渠道由启动前写入的
 *  res/app_config.dat 决定。保存后立即应用返回快照，避免按钮状态慢一拍。
 */
export async function __act_pick_azur_launcher(action, id, element, event) {
  {
        const picked = await api.pick.executable();
        if (!picked) return;
        const value = String(picked).trim();
        if (pathBasename(value).toLowerCase() !== 'launcher.exe') {
          toast(`请选择官方启动器目录里的 launcher.exe，而不是：${value}`, 'error');
          return;
        }
        const snapshot = await saveAzurLauncherPath(value);
        const game = snapshot && Array.isArray(snapshot.games)
          ? snapshot.games.find((item) => item.id === id)
          : null;
        if (game && game.azurLauncherReady === false) {
          toast('已保存路径，但无法读取这个启动器；请选择包含 resources\\app.asar 和 res\\app_config.dat 的完整官方目录', 'error');
        } else {
          toast(`蓝色星原官方启动器已设置：${value}`, 'success');
        }
        render();
        return;
      }
}

/** reset-azur-launcher
 *  原 case 体（L3743–L3748），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_azur_launcher(action, id, element, event) {
  {
        const snapshot = await api.updateSettings({ azurLauncherExe: '' });
        if (snapshot && Array.isArray(snapshot.games)) onState(snapshot);
        toast('已恢复自动搜索蓝色星原官方启动器', 'success');
        render();
        return;
      }
}

/** pick-silver-launcher / reset-silver-launcher
 *  白银之城三渠道各自指定官方启动器；只接受该渠道对应文件名。 */
export async function __act_pick_silver_launcher(action, id, element, event) {
  const channel = String(element?.dataset?.channel || 'official').toLowerCase();
  const expected = channel === 'global' ? 'SilverPalaceLauncherGlobal.exe' : 'SilverPalaceLauncherCN.exe';
  const label = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
  const picked = await api.pick.executable();
  if (!picked) return;
  if (pathBasename(String(picked).trim()).toLowerCase() !== expected.toLowerCase()) {
    toast(`请选择 ${expected}（白银之城${label}官方启动器），而不是：${picked}`, 'error');
    return;
  }
  await saveSilverLauncherSetting({ [`silverLauncherExe_${channel}`]: String(picked).trim() });
  toast(`白银之城${label}启动器已设置：${picked}`, 'success');
  render();
}

export async function __act_reset_silver_launcher(action, id, element, event) {
  const channel = String(element?.dataset?.channel || 'official').toLowerCase();
  const label = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
  await saveSilverLauncherSetting({ [`silverLauncherExe_${channel}`]: '' });
  toast(`已恢复自动搜索白银之城${label}启动器`, 'success');
  render();
}

/** 启动页主按钮：定位当前渠道的官方启动器。 */
export async function __act_pick_silver_launcher_start(action, id, element, event) {
  const channel = String(element?.dataset?.channel || 'official').toLowerCase();
  const expected = channel === 'global' ? 'SilverPalaceLauncherGlobal.exe' : 'SilverPalaceLauncherCN.exe';
  const label = channel === 'global' ? '国际服' : channel === 'bilibili' ? 'B服' : '官服';
  const picked = await api.pick.executable();
  if (!picked) return;
  if (pathBasename(String(picked).trim()).toLowerCase() !== expected.toLowerCase()) {
    toast(`请选择 ${expected}（白银之城${label}官方启动器，通常在版本号子目录里）`, 'error');
    return;
  }
  await saveSilverLauncherSetting({ [`silverLauncherExe_${channel}`]: String(picked).trim() });
  toast('已定位官方启动器，现在可以点「开始游戏」', 'success');
  render();
}

function pathBasename(value) {
  return String(value).split(/[\\/]/).pop() || '';
}

/**
 * 保存白银启动器路径并立即应用主进程返回的完整快照。
 * 不能只 await updateSettings 后 render：状态推送与 IPC 返回是两条消息，
 * 偶发会出现 render 时 state.games 里的 silverLauncherReady 还是 false，
 * 主按钮因此仍显示「定位官方启动器」。返回快照直接喂给 onState 可消除这个时序窗。
 */
async function saveSilverLauncherSetting(patch) {
  const snapshot = await api.updateSettings(patch);
  if (snapshot && Array.isArray(snapshot.games)) onState(snapshot);
  return snapshot;
}

/** change-runtime-root
 *  原 case 体（L3749–L3756），逐字搬出，仅末尾 break → return。 */
export async function __act_change_runtime_root(action, id, element, event) {
  {
        const dir = await api.pick.directory();
        if (dir) {
          await api.updateSettings({ runtimeRoot: dir });
          toast('运行时目录已更新', 'success');
        }
        return;
      }
}

/** reset-runtime-root
 *  原 case 体（L3757–L3761），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_runtime_root(action, id, element, event) {
  {
        await api.updateSettings({ runtimeRoot: '' });
        toast('已恢复默认运行时目录', 'success');
        return;
      }
}

/** settings-tab
 *  原 case 体（L3762–L3774），逐字搬出，仅末尾 break → return。 */
export async function __act_settings_tab(action, id, element, event) {
  {
        const key = element.dataset.value;
        if (!key || !SETTINGS_TABS.some(([id]) => id === key)) return;
        if (key === settingsTab()) return;
        state.settingsTab = key;
        try {
          localStorage.setItem('vela:settings-tab', key);
        } catch (error) {
          /* 本地存储不可用时只在本次会话生效 */
        }
        render();
        return;
      }
}

/** set-theme
 *  原 case 体（L3775–L3781），逐字搬出，仅末尾 break → return。 */
export async function __act_set_theme(action, id, element, event) {
  {
        const theme = element.dataset.value;
        if (!theme || !THEME_OPTIONS.some(([key]) => key === theme)) return;
        await applySettingLocally({ theme });
        render({ preserveScroll: true });
        return;
      }
}

/** set-skin
 *  原 case 体（L3782–L3788），逐字搬出，仅末尾 break → return。 */
export async function __act_set_skin(action, id, element, event) {
  {
        const skin = element.dataset.value;
        if (!skin || !SKIN_OPTIONS.some(([key]) => key === skin)) return;
        await applySettingLocally({ skin });
        render({ preserveScroll: true });
        return;
      }
}

/** set-accent
 *  原 case 体（L3789–L3795），逐字搬出，仅末尾 break → return。 */
export async function __act_set_accent(action, id, element, event) {
  {
        const accent = element.dataset.value;
        if (!accent || !ACCENT_OPTIONS.some(([key]) => key === accent)) return;
        await applySettingLocally({ accent });
        render({ preserveScroll: true });
        return;
      }
}

/** set-endfield-launch-mode
 *  原 case 体（L3801–L3819），逐字搬出，仅末尾 break → return。 */
export async function __act_set_endfield_launch_mode(action, id, element, event) {
  {
        /*
         * 终末地启动方式：全自动 / 手动。
         * 手动模式不碰调试口 —— 万一哪天官方开始查启动链路，这是退路。
         * 切换时会顺便清掉熔断计数（settings-ipc 里统一处理），给自动模式重新开始的机会。
         */
        const mode = element.dataset.value === 'manual' ? 'manual' : 'full';
        if ((state.settings || {}).endfieldLaunchMode === mode) return;
        await api.updateSettings({ endfieldLaunchMode: mode });
        state.settings = { ...(state.settings || {}), endfieldLaunchMode: mode };
        render({ preserveScroll: true });
        toast(
          mode === 'manual'
            ? '已改为手动：点开始游戏后，在官方启动器里自己点一次「开始游戏」，进去后它会被自动关掉。'
            : '已改为全自动：点一下就进游戏，官方启动器会自动最小化并在进游戏后关掉。',
          'success'
        );
        return;
      }
}

/** set-theme-pack
 *  原 case 体（L3820–L3831），逐字搬出，仅末尾 break → return。 */
export async function __act_set_theme_pack(action, id, element, event) {
  {
        const id = element.dataset.value;
        if (!id) return;
        const result = await api.theme.apply(id);
        if (!result || !result.ok) {
          toast((result && result.error) || '切换主题包失败', 'warn');
          return;
        }
        await api.getState().then(onState).catch(() => {});
        render({ preserveScroll: false });
        return;
      }
}

/** open-theme-pack-dir
 *  原 case 体（L3832–L3836），逐字搬出，仅末尾 break → return。 */
export async function __act_open_theme_pack_dir(action, id, element, event) {
  {
        const result = await api.theme.open();
        if (!result || !result.ok) toast((result && result.error) || '打不开主题包文件夹', 'warn');
        return;
      }
}

/** refresh-theme-packs
 *  原 case 体（L3837–L3849），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_theme_packs(action, id, element, event) {
  {
        const result = await api.theme.refresh();
        if (!result || !result.ok) {
          toast((result && result.error) || '重新扫描失败', 'warn');
          return;
        }
        state.themePacks = result.packs || [];
        state.themeFlat = result.flat || [];
        await api.getState().then(onState).catch(() => {});
        render({ preserveScroll: true });
        toast(`已扫描到 ${state.themePacks.length} 个主题包`, 'info');
        return;
      }
}

/** theme-asset-pick
 *  原 case 体（L3854–L3872），逐字搬出，仅末尾 break → return。 */
export async function __act_theme_asset_pick(action, id, element, event) {
  {
        const name = element.dataset.value;
        if (!name) return;
        // 内置包也能换：主进程会把图写到用户目录的平铺层，覆盖内置图但不改安装包
        const picked = await api.theme.pickAsset(name);
        if (!picked || !picked.ok) {
          if (!(picked && picked.canceled)) toast((picked && picked.error) || '换图失败', 'warn');
          return;
        }
        state.themeAssetStamp = Date.now();
        const listed = await api.theme.refresh();
        if (listed && listed.ok) {
          state.themePacks = listed.packs || [];
          state.themeFlat = listed.flat || [];
        }
        render({ preserveScroll: true });
        toast('已替换素材：' + name, 'success');
        return;
      }
}

/** theme-asset-clear
 *  原 case 体（L3873–L3890），逐字搬出，仅末尾 break → return。 */
export async function __act_theme_asset_clear(action, id, element, event) {
  {
        const name = element.dataset.value;
        if (!name) return;
        const cleared = await api.theme.clearAsset(name);
        if (!cleared || !cleared.ok) {
          toast((cleared && cleared.error) || '还原失败', 'warn');
          return;
        }
        state.themeAssetStamp = Date.now();
        const listed = await api.theme.refresh();
        if (listed && listed.ok) {
          state.themePacks = listed.packs || [];
          state.themeFlat = listed.flat || [];
        }
        render({ preserveScroll: true });
        toast('已还原：' + name, 'success');
        return;
      }
}

/** theme-pack-create / theme-pack-duplicate
 *  原 case 体（L3892–L3913），逐字搬出，仅末尾 break → return。 */
export async function __act_theme_pack_create(action, id, element, event) {
  {
        const input = document.getElementById('theme-pack-new-name');
        const name = input ? String(input.value || '').trim() : '';
        const copyFrom = action === 'theme-pack-duplicate' ? state.settings.themePack : '';
        const created = await api.theme.createPack({ name, copyFrom });
        if (!created || !created.ok) {
          toast((created && created.error) || '新建主题包失败', 'warn');
          return;
        }
        const listed = await api.theme.refresh();
        if (listed && listed.ok) state.themePacks = listed.packs || [];
        const applied = await api.theme.apply(created.id);
        if (!applied || !applied.ok) {
          toast((applied && applied.error) || '新包已建好，但切换失败', 'warn');
          return;
        }
        state.themeAssetStamp = Date.now();
        await api.getState().then(onState).catch(() => {});
        render({ preserveScroll: false });
        toast('已新建并切换到：' + created.name, 'success');
        return;
      }
}

/** set-material
 *  原 case 体（L3914–L3938），逐字搬出，仅末尾 break → return。 */
export async function __act_set_material(action, id, element, event) {
  {
        const material = element.dataset.value || 'none';
        if (!MATERIAL_OPTIONS.includes(material)) return;
        // 先动窗口（主进程控制透明度 + DWM 材质），再存设置。
        const applied = await window.launcher.windowMaterial.apply(material);
        if (!applied?.ok) {
          // 系统不支持这个材质时不要在界面上假装生效，否则用户会以为点了有效
          toast(applied?.reason || '这个材质在当前系统上不可用', 'error');
          return;
        }

        // 关键：必须在 applySettings 之前写好本地 settings。
        // updateSettings 会经 state:patch → applySettings 重跑一遍，那时如果
        // state.settings.material 还是旧值，就会把 data-material 覆盖回 none，
        // 表现为「点了按钮没反应」。
        await applySettingLocally({ material });
        render({ preserveScroll: true });

        if (material !== 'none' && applied.transparency === false) {
          toast('系统的「透明效果」是关闭的，材质不会显示。在 设置 → 个性化 → 颜色 里打开它。', 'info');
        } else if (material !== 'none') {
          toast(`已切换到${MATERIAL_LABEL[material] || material}材质`, 'success');
        }
        return;
      }
}

/** pick-background
 *  原 case 体（L3939–L3950），逐字搬出，仅末尾 break → return。 */
export async function __act_pick_background(action, id, element, event) {
  {
        const source = await api.pick.image();
        if (!source) return;
        try {
          const imported = await window.launcher.importBackground(source);
          await api.updateSettings({ customBackground: imported });
          toast('背景已更新', 'success');
        } catch (error) {
          toast(humanError(error), 'error');
        }
        return;
      }
}

/** reset-background
 *  原 case 体（L3951–L3954），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_background(action, id, element, event) {
  await api.updateSettings({ customBackground: '' });
        toast('已恢复纯色背景', 'success');
        return;
}

/** sync-official-bg
 *  原 case 体（L3955–L3987），逐字搬出，仅末尾 break → return。 */
export async function __act_sync_official_bg(action, id, element, event) {
  {
        const button = document.querySelector('#sync-official-bg');
        if (button) {
          button.disabled = true;
          button.textContent = '同步中…';
        }
        try {
          const result = await api.syncOfficialBackground();
          if (result && result.busy) {
            toast('官方背景正在同步中，稍等一下', 'info');
          } else if (result && result.ok) {
            toast(
              result.added > 0
                ? `同步完成：新增 ${result.added} 张官方背景`
                : '官方背景已是最新（这一期没有新增）',
              'success'
            );
          } else {
            toast(`官方背景同步失败：${(result && result.error) || '未知错误'}`, 'error');
          }
        } catch (error) {
          toast(humanError(error), 'error');
        } finally {
          if (button) {
            button.disabled = false;
            button.textContent = '同步官方背景';
          }
        }
        // 无论成败都重拉一次列表：主进程启动时的静默同步可能已经落了图
        __set_officialBgs(null);
        render({ preserveScroll: true });
        return;
      }
}

/** pick-official-bg
 *  原 case 体（L3988–L3998），逐字搬出，仅末尾 break → return。 */
export async function __act_pick_official_bg(action, id, element, event) {
  {
        const relative = element.dataset.relative;
        if (!relative) return;
        try {
          await api.updateSettings({ customBackground: relative });
          toast('已设为背景', 'success');
        } catch (error) {
          toast(humanError(error), 'error');
        }
        return;
      }
}

/** set-ui-scale
 *  原 case 体（L3999–L4004），逐字搬出，仅末尾 break → return。 */
export async function __act_set_ui_scale(action, id, element, event) {
  {
        const scale = normalizeUiScale(element.dataset.value);
        if (scale === currentUiScale()) return;
        await setUiScale(scale);
        return;
      }
}

/** toggle-sound
 *  原 case 体（L4005–L4024），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_sound(action, id, element, event) {
  {
        const key = element.dataset.key;
        if (!key || !(key in state.sound)) return;
        state.sound[key] = !state.sound[key];
        saveSoundSettings();
        // 就地切状态：整页重绘出来的按钮一出生就是终态，滑块看不到位移过程
        paintSwitch(element, state.sound[key]);
        // 总开关关掉后「试听」三个按钮要一起置灰，同样只改这几个节点
        if (key === 'enabled') {
          document.querySelectorAll('[data-action="preview-sound"]').forEach((button) => {
            button.disabled = !state.sound.enabled;
          });
        }
        if (key === 'enabled' && state.sound.enabled) {
          // 总开关是在「音效还关着」的状态下按下的，按下那一刻没有声音，这里补一声
          playUiSound('toggle', true);
        }
        // 其余开关：pointerdown 已经出过 toggle 音，这里不再补第二声
        return;
      }
}

/** preview-sound
 *  原 case 体（L4025–L4032），逐字搬出，仅末尾 break → return。 */
export async function __act_preview_sound(action, id, element, event) {
  {
        if (!state.sound.enabled) {
          toast('先开启界面音效再试听', 'info');
          return;
        }
        playUiSound(element.dataset.value || 'click', true);
        return;
      }
}

/** set-salutation
 *  原 case 体（L4033–L4036），逐字搬出，仅末尾 break → return。 */
export async function __act_set_salutation(action, id, element, event) {
  await api.updateSettings({ profileName: element.dataset.value });
        toast(`称呼已改为「${element.dataset.value}」`, 'success');
        return;
}

/** set-starrail-fps
 *  原 case 体（L4037–L4048），逐字搬出，仅末尾 break → return。 */
export async function __act_set_starrail_fps(action, id, element, event) {
  {
        const fps = Number(element.dataset.value) || 60;
        try {
          const result = await api.starrail.setFps(fps);
          state.starrailFps = result.fps;
          render({ preserveScroll: true });
          toast(`星穹铁道帧率已设为 ${result.fps} FPS，启动游戏后生效`, 'success');
        } catch (error) {
          toast(`写入星铁帧率失败：${error.message}`, 'error');
        }
        return;
      }
}

/** change-cover
 *  原 case 体（L4049–L4056），逐字搬出，仅末尾 break → return。 */
export async function __act_change_cover(action, id, element, event) {
  {
        const source = await api.pick.image();
        if (!source) return;
        const imported = await api.importCover(source);
        await api.games.setCover(id, imported);
        toast('游戏封面已更新', 'success');
        return;
      }
}

/** change-avatar
 *  原 case 体（L4057–L4064），逐字搬出，仅末尾 break → return。 */
export async function __act_change_avatar(action, id, element, event) {
  {
        const source = await api.pick.image();
        if (!source) return;
        const imported = await api.importAvatar(source);
        await api.updateSettings({ avatar: imported });
        toast('头像已更新', 'success');
        return;
      }
}

/** reset-avatar
 *  原 case 体（L4065–L4068），逐字搬出，仅末尾 break → return。 */
export async function __act_reset_avatar(action, id, element, event) {
  await api.updateSettings({ avatar: '' });
        toast('已恢复默认头像', 'success');
        return;
}

/** toggle-setting
 *  原 case 体（L4069–L4104），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_setting(action, id, element, event) {
  {
        const key = element.dataset.key;
        if (!key) return;
        const next = !state.settings[key];
        /*
         * 关闭按钮的行为要两个键一起写：closeToTray 只负责设置页开关的显示，
         * closeAction 才是主进程真正执行的那个值。只写一个的话，
         * 开关看着变了、点 ✕ 还是老行为（也见过反过来：行为变了，开关弹回去）。
         */
        if (key === 'closeToTray') {
          const patch = { closeToTray: next, closeAction: next ? 'tray' : 'quit' };
          state.settings = { ...state.settings, ...patch };
          paintSwitch(element, next);
          expectSettingsEcho(state.settings);
          await api.updateSettings(patch);
          toast(next ? '关闭按钮：收进托盘' : '关闭按钮：直接退出启动器', 'info');
          return;
        }
        state.settings = { ...state.settings, [key]: next };
        /*
         * 先就地切状态，再记下这份设置的指纹。主进程随后回推的同内容设置
         * 就不整页重绘了——重绘会把刚跑起来的滑块动画掐断（新节点一出生就是终态）。
         */
        paintSwitch(element, next);
        expectSettingsEcho(state.settings);
        await api.updateSettings({ [key]: next });
        // 背景相关的开关不用等下一次重绘：就地重算一次背景层，松手就能看到效果
        if (key === 'backgroundMotion' || key === 'backgroundRotate') applySettings();
        if (key === 'autoUpdateEndfieldPacks' && !next) {
          toast('已关闭终末地渠道包的后台自动更新；手动更新、切换服务器和启动游戏仍然可用', 'info');
        }
        if (key === 'autoUpdateArknightsPacks' && !next) {
          toast('已关闭明日方舟渠道包的后台自动更新；手动更新、切换服务器和启动游戏仍然可用', 'info');
        }
        return;
      }
}

/**
 * toggle-codex —— 设置页那个「游戏页（资料与图鉴）」开关。
 *
 * 为什么单独一个 action 而不复用 toggle-setting：
 *   toggle-setting 的语义是「扁平布尔键」，写的是 state.settings[key] 和
 *   updateSettings({[key]: next})；而游戏页开关在 settings.codex 这个**嵌套对象**里。
 *   拿扁平键去写会凭空多出一个 settings.codexEnabled，主进程白名单里没有它，
 *   于是回推快照时又把 codex.enabled 刷回旧值 —— 用户看到的就是「点了自己弹回去」。
 *
 * 顺手做两件事：
 *   · 打开时如果当前路由是别的页，不强制跳转（用户可能只是想先打开开关）：
 *     但**关闭时**如果正站在游戏页，必须打回启动页，否则会停在一个已被关掉的页面；
 *   · 关掉时清掉侧栏的 codex-on 状态由 applySettings 统一处理，这里不重复。
 */
export async function __act_toggle_codex(action, id, element, event) {
  const current = state.settings && state.settings.codex ? state.settings.codex : {};
  const next = !(current.enabled === true);

  paintSwitch(element, next);
  const nextCodex = { ...current, enabled: next };
  expectSettingsEcho({ ...state.settings, codex: nextCodex });
  await applySettingLocally({ codex: nextCodex }).catch(() => {});

  if (next) {
    toast('游戏页已开启，侧栏「启动页」下面多了一项「游戏」', 'success');
  } else {
    toast('游戏页已关闭，侧栏入口已隐藏', 'info');
    // 正站在游戏页上就撤出去：留在被关掉的页面上会看到一片空
    if (state.route === 'game') {
      navigate('start').catch(() => {});
    }
  }
  return;
}

/**
 * save-codex-uid —— 保存图鉴的三个 UID。
 *
 * 为什么要单独一个 action：settings.codex.uid 是**嵌套对象**，
 * 用扁平 toggle-setting 会写到 settings['codex.uid'] 这种不存在的键上。
 *
 * 校验只做「纯数字」：米游社 UID 是 9~10 位数字，但国际服也有 8 位，
 * 所以不锁位数，只挡掉明显的错填（带空格、带 #、抄了昵称）。
 * 留空是合法状态 —— 表示「跟着登录账号自动取」。
 */
export async function __act_save_codex_uid(action, id, element, event) {
  const games = ['genshin', 'starrail', 'zzz'];
  const next = {};
  for (const g of games) {
    const input = document.querySelector(`#codex-uid-${g}`);
    const raw = String((input && input.value) || '').trim();
    if (raw && !/^\d{6,12}$/.test(raw)) {
      toast(`${g === 'genshin' ? '原神' : g === 'starrail' ? '星铁' : '绝区零'}的 UID 要填纯数字`, 'error');
      return;
    }
    next[g] = raw;
  }
  const current = (state.settings && state.settings.codex) || {};
  const merged = { ...current, uid: next };
  await api.updateSettings({ codex: merged });
  if (state.settings) state.settings.codex = merged;
  toast('UID 已保存，重新进图鉴就会按这个号拉取', 'success');
  return;
}

/** toggle-charms
 *  原 case 体（L4105–L4112），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_charms(action, id, element, event) {
  {        const next = !(state.settings.charms !== false);
        paintSwitch(element, next);
        expectSettingsEcho({ ...state.settings, charms: next });
        await applySettingLocally({ charms: next });
        toast(next ? '装饰挂饰已开启' : '装饰挂饰已关闭', next ? 'success' : 'info');
        return;
      }
}

/** toggle-charbg
 *  原 case 体（L4113–L4120），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_charbg(action, id, element, event) {
  {
        const next = !(state.settings.charBg !== false);
        paintSwitch(element, next);
        expectSettingsEcho({ ...state.settings, charBg: next });
        await applySettingLocally({ charBg: next });
        toast(next ? '角色背景水印已开启' : '角色背景水印已关闭', next ? 'success' : 'info');
        return;
      }
}

/** toggle-start-nav-pin
 *  原 case 体（L4121–L4131），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_start_nav_pin(action, id, element, event) {
  {
        const next = !(state.settings.startNavPinMenu === true);
        paintSwitch(element, next);
        expectSettingsEcho({ ...state.settings, startNavPinMenu: next });
        await applySettingLocally({ startNavPinMenu: next });
        toast(
          next ? '启动页菜单键已固定：点开侧栏后原键变返回箭头' : '启动页菜单键改回跟随画面收起',
          next ? 'success' : 'info'
        );
        return;
      }
}

/** toggle-sidebar-char
 *  原 case 体（L4132–L4139），逐字搬出，仅末尾 break → return。 */
export async function __act_toggle_sidebar_char(action, id, element, event) {
  {
        const next = !(state.settings.sidebarChar !== false);
        paintSwitch(element, next);
        expectSettingsEcho({ ...state.settings, sidebarChar: next });
        await applySettingLocally({ sidebarChar: next });
        toast(next ? '侧栏立绘已开启' : '侧栏立绘已关闭', next ? 'success' : 'info');
        return;
      }
}

/** news-tab
 *  原 case 体（L4140–L4147），逐字搬出，仅末尾 break → return。 */
export async function __act_news_tab(action, id, element, event) {
  {
        const next = element.dataset.value || 'all';
        if (next !== state.newsFilter) {
          state.newsFilter = next;
          render({ preserveScroll: false });
        }
        return;
      }
}

/** news-feature-prev / news-feature-next
 *  原 case 体（L4149–L4158），逐字搬出，仅末尾 break → return。 */
export async function __act_news_feature_prev(action, id, element, event) {
  {
        // 循环翻页：到尾再点回到第一条，按钮永远有响应
        const total = noticeFeaturePool(noticeEntries()).length;
        if (total < 2) return;
        const cur = Math.min(Math.max(state.newsFeatureIndex || 0, 0), total - 1);
        const delta = element.dataset.action === 'news-feature-next' ? 1 : -1;
        state.newsFeatureIndex = (cur + delta + total) % total;
        render({ preserveScroll: true });
        return;
      }
}

/** news-toggle-releases
 *  原 case 体（L4159–L4163），逐字搬出，仅末尾 break → return。 */
export async function __act_news_toggle_releases(action, id, element, event) {
  {
        state.newsReleasesExpanded = !state.newsReleasesExpanded;
        render({ preserveScroll: true });
        return;
      }
}

/** open-news
 *  原 case 体（L4164–L4166），逐字搬出，仅末尾 break → return。 */
export async function __act_open_news(action, id, element, event) {
  openNewsModal(id);
        return;
}

/** open-external
 *  原 case 体（L4167–L4169），逐字搬出，仅末尾 break → return。 */
export async function __act_open_external(action, id, element, event) {
  if (element.dataset.url) await api.openExternal(element.dataset.url);
        return;
}

/** refresh-notices
 *  原 case 体（L4170–L4172），逐字搬出，仅末尾 break → return。 */
export async function __act_refresh_notices(action, id, element, event) {
  await loadNoticeBoard(true);
        return;
}

/** record-refresh
 *  原 case 体（L4173–L4175），逐字搬出，仅末尾 break → return。 */
export async function __act_record_refresh(action, id, element, event) {
  await reloadRecord();
        return;
}

/** record-game
 *  原 case 体（L4176–L4192），逐字搬出，仅末尾 break → return。 */
export async function __act_record_game(action, id, element, event) {
  {
        const next = element.dataset.value || '';
        if (!next || next === state.record.game) return;
        state.record.game = next;
        // 换游戏时回本期：上期切换只对深渊类功能有意义，换了游戏容易迷路
        state.record.schedule = 1;
        /*
         * 换到的游戏不一定有当前这个功能（星铁没有深境螺旋、崩3没有忘却之庭），
         * 停在一个不存在的组合上只会看到空页，落到它自己的第一个战绩功能。
         */
        const supported = recordFeaturesOf(next);
        if (supported.length && !supported.includes(state.record.feature)) {
          state.record.feature = supported[0];
        }
        await reloadRecord();
        return;
      }
}

/** record-feature
 *  原 case 体（L4193–L4201），逐字搬出，仅末尾 break → return。 */
export async function __act_record_feature(action, id, element, event) {
  {
        const next = element.dataset.value || '';
        // 只有 13 个战绩功能能进这里；别的键一律忽略
        if (!next || next === state.record.feature || !RECORD_FEATURE_SET.has(next)) return;
        state.record.feature = next;
        state.record.schedule = 1;
        await reloadRecord();
        return;
      }
}

/** record-schedule
 *  原 case 体（L4202–L4208），逐字搬出，仅末尾 break → return。 */
export async function __act_record_schedule(action, id, element, event) {
  {
        const next = Number(element.dataset.value) === 2 ? 2 : 1;
        if (next === state.record.schedule) return;
        state.record.schedule = next;
        await reloadRecord();
        return;
      }
}

/** record-role
 *  原 case 体（L4214–L4231），逐字搬出，仅末尾 break → return。 */
export async function __act_record_role(action, id, element, event) {
  {
        const uid = element.dataset.value || '';
        if (!uid) return;
        const game = state.record.game;
        const role = recordRolesOf(game).find((item) => String(item.uid) === String(uid));
        if (!role) return;
        state.record.role[game] = {
          game,
          uid: role.uid,
          region: role.region,
          nickname: role.nickname,
          level: role.level,
          regionName: role.regionName,
        };
        state.record.cache = {};
        await reloadRecord();
        return;
      }
}

/** record-account
 *  原 case 体（L4233–L4235），逐字搬出，仅末尾 break → return。 */
export async function __act_record_account(action, id, element, event) {
  await doHoyolabSwitch('miyoushe', element.dataset.value || '');
        return;
}

/** record-open-web
 *  原 case 体（L4240–L4246），逐字搬出，仅末尾 break → return。 */
export async function __act_record_open_web(action, id, element, event) {
  if (!window.launcher?.openExternal) {
          toast('当前版本不能打开外部链接', 'error');
          return;
        }
        await window.launcher.openExternal(RECORD_WEB_URL);
        return;
}

/** tools-refresh
 *  原 case 体（L4247–L4250），逐字搬出，仅末尾 break → return。 */
export async function __act_tools_refresh(action, id, element, event) {
  await loadFeatures(true);
        if (!state.features?.error) toast('功能列表已刷新');
        return;
}

/** tools-wiki
 *  原 case 体（L4252–L4264），逐字搬出，仅末尾 break → return。 */
export async function __act_tools_wiki(action, id, element, event) {
  {
        const url = String(element.dataset.url || '');
        if (!/^https:\/\//i.test(url)) {
          toast('这个 Wiki 地址不可用', 'error');
          return;
        }
        if (!window.launcher?.openExternal) {
          toast('当前环境打不开外部浏览器', 'error');
          return;
        }
        await window.launcher.openExternal(url);
        return;
      }
}

/** tools-open
 *  原 case 体（L4265–L4294），逐字搬出，仅末尾 break → return。 */
export async function __act_tools_open(action, id, element, event) {
  {
        const key = element.dataset.feature || '';
        /*
         * 功能 → 现有页面的映射统一放在 TOOLS_NAV_TARGET（侧栏也用同一张表），
         * 避免出现「侧栏能跳、工具页点不动」这种两处不一致。
         */
        const target = TOOLS_NAV_TARGET[key];
        if (!target) {
          toast('这个能力需要在游戏里或官方平台查看', 'info');
          return;
        }
        /*
         * 所有跳转都带上 fromTools：目标二级页的 page-head 之前会渲染
         * 「返回工具页」条，用户不用再回侧栏找「工具」。
         */
        if (target === 'record') {
          /*
           * 战绩页要知道具体看哪个功能；看哪款游戏由 navigate 里按登录态自动挑。
           * 工具页「按游戏查看」点进来时带了 data-game，就按那个游戏开，
           * 否则按游戏分别收起的分组点了也没用，还是会跳回上次的游戏。
           */
          const picked = element?.dataset?.game || '';
          navigate('record', picked ? { feature: key, game: picked, fromTools: true } : { feature: key, fromTools: true });
          return;
        }
        navigate(target, { fromTools: true });
        if (target === 'screenshots') loadScreenshots(false);
        if (target === 'graphics') loadGraphics(state.graphicsGame);
        return;
      }
}

/** nav-tools
 *  原 case 体（L4296–L4298），逐字搬出，仅末尾 break → return。 */
export async function __act_nav_tools(action, id, element, event) {
  navigate('tools');
        return;
}

/** install-open-miyoushe
 *  原 case 体（L4299–L4303），逐字搬出，仅末尾 break → return。 */
export async function __act_install_open_miyoushe(action, id, element, event) {
  {
        const result = await window.launcher.install.open({ what: 'miyoushe' });
        if (!result?.ok) toast(result?.reason || '打开失败');
        return;
      }
}

/** shots-refresh
 *  原 case 体（L4304–L4306），逐字搬出，仅末尾 break → return。 */
export async function __act_shots_refresh(action, id, element, event) {
  await loadScreenshots(true);
        return;
}

/** hoyolab-login
 *  原 case 体（L4307–L4313），逐字搬出，仅末尾 break → return。 */
export async function __act_hoyolab_login(action, id, element, event) {
  await doHoyolabLogin(
          element.dataset.value || 'miyoushe',
          'genshin',
          element.dataset.mode === 'add'
        );
        return;
}

/** hoyolab-switch
 *  原 case 体（L4314–L4316），逐字搬出，仅末尾 break → return。 */
export async function __act_hoyolab_switch(action, id, element, event) {
  await doHoyolabSwitch('miyoushe', element.dataset.value || '');
        return;
}

/** hoyolab-remove
 *  原 case 体（L4317–L4319），逐字搬出，仅末尾 break → return。 */
export async function __act_hoyolab_remove(action, id, element, event) {
  await doHoyolabLogout('miyoushe', element.dataset.value || '');
        return;
}

/** hoyolab-logout
 *  原 case 体（L4320–L4322），逐字搬出，仅末尾 break → return。 */
export async function __act_hoyolab_logout(action, id, element, event) {
  await doHoyolabLogout(element.dataset.value || 'miyoushe');
        return;
}

/** passport-login
 *  原 case 体（L4323–L4325），逐字搬出，仅末尾 break → return。 */
export async function __act_passport_login(action, id, element, event) {
  await doPassportLogin(element.dataset.value || '');
        return;
}

/** passport-logout
 *  原 case 体（L4326–L4328），逐字搬出，仅末尾 break → return。 */
export async function __act_passport_logout(action, id, element, event) {
  await doPassportLogout(element.dataset.value || '');
        return;
}

/** skland-login
 *  原 case 体（L4330–L4332），逐字搬出，仅末尾 break → return。 */
export async function __act_skland_login(action, id, element, event) {
  await doSklandLogin(element.dataset.value || '');
        return;
}

/** skland-logout
 *  原 case 体（L4333–L4335），逐字搬出，仅末尾 break → return。 */
export async function __act_skland_logout(action, id, element, event) {
  await doSklandLogout();
        return;
}

/** skland-use
 *  原 case 体（L4336–L4338），逐字搬出，仅末尾 break → return。 */
export async function __act_skland_use(action, id, element, event) {
  await doSklandUseAccount(element.dataset.value || '');
        return;
}

/** skland-sign
 *  原 case 体（L4339–L4341），逐字搬出，仅末尾 break → return。 */
export async function __act_skland_sign(action, id, element, event) {
  await doSklandSign();
        return;
}

/** copy-text
 *  原 case 体（L4346–L4357），逐字搬出，仅末尾 break → return。 */
export async function __act_copy_text(action, id, element, event) {
  {
        const text = String(element.dataset.value || '').trim();
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          toast(`已复制：${text}`, 'success');
        } catch {
          /* 剪贴板被拒（非安全上下文 / 用户拒绝）时至少把号码显示出来，别静默 */
          toast(`复制失败，请手动记下：${text}`, 'error');
        }
        return;
      }
}

/** shots-game
 *  原 case 体（L4358–L4361），逐字搬出，仅末尾 break → return。 */
export async function __act_shots_game(action, id, element, event) {
  state.shotsGame = element.dataset.value || '';
        render({ preserveScroll: true });
        return;
}

/** shots-open
 *  原 case 体（L4362–L4366），逐字搬出，仅末尾 break → return。 */
export async function __act_shots_open(action, id, element, event) {
  {
        const target = element.dataset.path || '';
        if (target) await api.screenshots.open(target);
        return;
      }
}

/** shots-reveal
 *  原 case 体（L4367–L4373），逐字搬出，仅末尾 break → return。 */
export async function __act_shots_reveal(action, id, element, event) {
  {
        // 缩略图本身也带 data-action，点「显示在文件夹」时不要连带打开图片
        if (event) event.stopPropagation();
        const target = element.dataset.path || '';
        if (target) await api.screenshots.reveal(target);
        return;
      }
}

/** graphics-set
 *  原 case 体（L4382–L4481），逐字搬出，仅末尾 break → return。 */
export async function __act_graphics_set(action, id, element, event) {
  {
        const game = element.dataset.game || state.graphicsGame;
        const entry = element.dataset.entry || '';
        const field = element.dataset.field || '';
        // 下拉框选完新值后，DOM 上的 value 变了但 data-value 还是渲染时的旧值，
        // 所以 SELECT 必须读 element.value，其余控件才读 data-value。
        const raw = element.tagName === 'SELECT' ? element.value : element.dataset.value;
        if (!entry || !field) return;
        /*
         * 兜底：按钮是上一款游戏渲染出来的，而页面已经切到别的游戏了。
         * 这条路径曾经把原神的注册表项名写进终末地的注册表项里 —— 卡片还留在 DOM 上
         * （比如异步刷新回来晚了一拍），用户点下去就会跨游戏误写，必须直接拦掉。
         */
        if (element.dataset.game && element.dataset.game !== state.graphicsGame) {
          toast('页面已切换，请重新点击', 'info');
          return;
        }
        if (raw === undefined || raw === null || raw === '') {
          toast('没有读到要写入的值，请重试', 'error');
          return;
        }

        let value = raw;
        if (element.tagName === 'SELECT') {
          // 下拉的 option.value 是字符串，按字段原本的类型还原成数字 / 布尔
          value = raw;
          if (/^-?\d+(\.\d+)?$/.test(raw)) value = Number(raw);
          else if (raw === 'true') value = true;
          else if (raw === 'false') value = false;
        } else if (element.type === 'number') {
          const typed = Number(element.value);
          if (!Number.isFinite(typed)) {
            toast('这一项要填数字', 'error');
            return;
          }
          value = typed;
        } else if (raw === 'true') {
          value = true;
        } else if (raw === 'false') {
          value = false;
        }

        // 给人看的名字：单值项时 field 就是注册表值名，JSON 项要翻成中文
        const hit = (() => {
          const groups = state.graphics && Array.isArray(state.graphics.fields) ? state.graphics.fields : [];
          const group = groups.find((item) => item.name === entry);
          return (group?.fields || []).find((item) => item.key === field) || null;
        })();
        const shown = hit?.label || field;
        // 提示里说中文档位名，不说注册表原始数字（「超分方式 已设为 DLSS」而不是「已设为 3000」）
        const spoken = hit ? gfxOptionLabel(hit, value) : String(value);

        /*
         * 下拉框不能在这里立刻 render。
         *
         * change 事件是在用户点完选项、原生下拉刚要收起的瞬间触发的，
         * 此时同步 render 会把整个 DOM 换掉，下拉被销毁 → 看起来「一点开就关掉」；
         * 更糟的是写入的 await 回来后状态已被重绘覆盖。
         * 所以先把「正在写入」的标记记下来，写入与重读都完成后再统一重画一次。
         */
        state.graphicsPending = { name: field, value };
        // 只给当前这一行挂个「写入中」的样式，不重建 DOM（重建会把下拉/焦点全弄没）
        const pendingRow = element.closest('.gfx-row');
        if (pendingRow) pendingRow.classList.add('is-pending');
        try {
          // 与读取同源：把游戏对象一起传过去，主进程才知道该往哪个注册表项写
          // （trait 里没写 key 的游戏要靠 path 自动探测；探测不到主进程会拒绝写）
          const target = graphicsGameEntry(game);
          const result = await api.graphics.write({
            gameKey: target.gameKey,
            name: target.name,
            path: target.path,
            exe: target.exe,
            entry,
            field,
            value,
          });
          if (!result || result.ok === false) throw new Error(result?.reason || '写入失败');
          if (result.unchanged) {
            toast(`${shown} 已经是「${spoken}」了`, 'info');
          } else {
            toast(`${shown} 已设为 ${spoken}，启动游戏后生效`, 'success');
          }
        } catch (error) {
          toast(`写入失败：${error.message}`, 'error');
        } finally {
          state.graphicsPending = null;
          if (pendingRow) pendingRow.classList.remove('is-pending');
          /*
           * 重新读一遍注册表，界面上显示的就是游戏里真实的当前值。
           *
           * 必须 force：写入成功后缓存里的那份就是旧值，而它在 60 秒新鲜期内
           * 会被 loadGraphics 直接复用 —— 用户会看到「刚点完的开关自己弹回去了」。
           * force 路径在 loadGraphics 里走的是「保留旧画面、不置 loading、读完再按
           * 签名比对决定要不要重画」，所以这里既拿得到新值，也不会闪「正在读取注册表」。
           */
          if (state.route === 'graphics') await loadGraphics(game, { force: true });
        }
        return;
      }
}

/** plugin-refresh
 *  原 case 体（L4490–L4493），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_refresh(action, id, element, event) {
  await loadPlugins(true);
        if (!state.plugins.error) toast('插件列表已刷新');
        return;
}

/** plugin-open-dir
 *  原 case 体（L4494–L4497），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_open_dir(action, id, element, event) {
  await api.openDataFolder();
        return;
}

/** plugin-doc
 *  原 case 体（L4498–L4506），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_doc(action, id, element, event) {
  {
        const result = await api.plugins.openDoc();
        // 系统里没关联 .md 的打开方式时会失败，这时退回打开插件目录，别让用户卡住
        if (!result || !result.ok) {
          toast('系统没有关联 .md 文件，已帮你打开插件目录', 'info');
          await api.openDataFolder();
        }
        return;
      }
}

/** plugin-select
 *  原 case 体（L4507–L4515），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_select(action, id, element, event) {
  {
        const target = element?.dataset?.id || '';
        if (!target) return;
        state.plugins.active = target;
        delete state.plugins.errors[target];
        render({ preserveScroll: true });
        await startPlugin(pluginById(target) || { id: target, permissions: [] });
        return;
      }
}

/** plugin-reload
 *  原 case 体（L4516–L4528），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_reload(action, id, element, event) {
  {
        const target = element?.dataset?.id || state.plugins.active;
        const plugin = pluginById(target);
        if (!plugin) return;
        const runtime = pluginRuntime();
        if (runtime) runtime.Host.stop(target);
        delete state.plugins.errors[target];
        delete state.plugins.views[target];
        state.plugins.running[target] = false;
        render({ preserveScroll: true });
        await startPlugin(plugin);
        return;
      }
}

/** plugin-import
 *  原 case 体（L4529–L4551），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_import(action, id, element, event) {
  {
        let result;
        try {
          result = await window.launcher.plugins.importFile();
        } catch (error) {
          toast(humanError(error) || '导入失败', 'error');
          return;
        }
        // 用户自己点了取消，不算出错，也不用提示
        if (!result || (result.ok === false && result.cancelled)) return;
        if (!result.ok) {
          toast(result.error || '导入失败', 'error');
          return;
        }
        state.plugins.pending = result.id || result.file || '';
        await loadPlugins(true);
        const imported =
          pluginById(result.id) ||
          (state.plugins.list?.plugins || []).find((plugin) => plugin.file === result.file) ||
          { id: '', file: result.file, name: result.name, permissions: [] };
        openPluginPermissionDialog(imported);
        return;
      }
}

/** plugin-confirm-install
 *  原 case 体（L4552–L4566），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_confirm_install(action, id, element, event) {
  {
        state.plugins.pending = '';
        closeModal();
        const activeNow = state.plugins.active;
        await loadPlugins(true);
        state.plugins.active = activeNow;
        const plugin = pluginById(activeNow) || pluginById(pickPluginId());
        if (plugin) {
          state.plugins.active = plugin.id;
          await startPlugin(plugin);
          toast(`「${plugin.name || plugin.id}」已启用`, 'success');
        }
        if (state.route === 'plugins') render({ preserveScroll: true });
        return;
      }
}

/** plugin-cancel-install
 *  原 case 体（L4567–L4588），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_cancel_install(action, id, element, event) {
  {
        // 取消 = 撤销这次导入：文件刚写进插件目录，还没被允许运行，删掉最干净
        const target = state.plugins.pending || '';
        state.plugins.pending = '';
        closeModal();
        if (!target) return;
        const plugin = (state.plugins.list?.plugins || []).find(
          (item) => item.id === target || item.file === target
        );
        try {
          if (plugin?.id) {
            await window.launcher.plugins.remove(plugin.id);
          } else if (plugin?.file) {
            await window.launcher.plugins.remove(plugin.file);
          }
          toast('已撤销导入');
        } catch (error) {
          toast(humanError(error) || '撤销导入失败', 'error');
        }
        await loadPlugins(true);
        return;
      }
}

/** plugin-remove
 *  原 case 体（L4589–L4616），逐字搬出，仅末尾 break → return。 */
export async function __act_plugin_remove(action, id, element, event) {
  {
        const pluginId = element?.dataset?.id || '';
        const fileName = element?.dataset?.file || '';
        const target = pluginId || fileName;
        if (!target) return;
        const ok = await confirmDialog({
          title: '删除这个插件？',
          message: '插件文件会从插件目录里删掉，它保存的配置也会一起清空，这一步不能撤销。',
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const result = await window.launcher.plugins.remove(target);
          if (!result || result.ok === false) throw new Error(result?.error || '删除失败');
          const runtime = pluginRuntime();
          if (runtime) runtime.Host.stop(pluginId || target);
          delete state.plugins.running[pluginId];
          delete state.plugins.views[pluginId];
          delete state.plugins.errors[pluginId];
          if (state.plugins.active === pluginId) state.plugins.active = '';
          toast('插件已删除');
        } catch (error) {
          toast(humanError(error) || '删除失败', 'error');
        }
        await loadPlugins(true);
        return;
      }
}

/** nav-plugins
 *  原 case 体（L4619–L4621），逐字搬出，仅末尾 break → return。 */
export async function __act_nav_plugins(action, id, element, event) {
  navigate('plugins');
        return;
}

/** tools-game-pick / tools-game-toggle
 *  原 case 体（L4628–L4635），逐字搬出，仅末尾 break → return。 */
export async function __act_tools_game_pick(action, id, element, event) {
  {
        // tools-game-toggle 是旧卡片墙的 action 名，留着兼容没重载的旧 DOM
        const key = element.dataset.value || '';
        if (!key) return;
        state.toolsGame = key;
        render({ preserveScroll: true });
        return;
      }
}

/** graphics-refresh
 *  原 case 体（L4637–L4639），逐字搬出，仅末尾 break → return。 */
export async function __act_graphics_refresh(action, id, element, event) {
  await loadGraphics(state.graphicsGame);
        return;
}

/** graphics-game
 *  原 case 体（L4640–L4643），逐字搬出，仅末尾 break → return。 */
export async function __act_graphics_game(action, id, element, event) {
  state.graphicsGame = element.dataset.value || 'starrail';
        await loadGraphics(state.graphicsGame);
        return;
}

/** quit-app
 *  原 case 体（L4644–L4646），逐字搬出，仅末尾 break → return。 */
export async function __act_quit_app(action, id, element, event) {
  await api.quit();
        return;
}

/** close-modal
 *  原 case 体（L4647–L4649），逐字搬出，仅末尾 break → return。 */
export async function __act_close_modal(action, id, element, event) {
  closeModal();
        return;
}

export async function handleAction(action, id, element, event = null) {
  switch (action) {
    case "roster-sort":
      return __act_roster_sort(action, id, element, event);
    case "roster-refresh":
      return __act_roster_refresh(action, id, element, event);
    case "roster-rarity":
      return __act_roster_rarity(action, id, element, event);
    case "roster-pick":
      return __act_roster_pick(action, id, element, event);
    case "roster-open":
      return __act_roster_open(action, id, element, event);
    case "roster-game":
      return __act_roster_game(action, id, element, event);
    case "roster-element":
      return __act_roster_element(action, id, element, event);
    case "gacha-sync-run":
      return __act_gacha_sync_run(action, id, element, event);
    case "gacha-manual-url":
      return __act_gacha_manual_url(action, id, element, event);
    case "gacha-ak-new":
      return __act_gacha_ak_new(action, id, element, event);
    case "music-accounts":
      return __act_music_accounts(action, id, element, event);
    case "song-pop-toggle":
      return __act_song_pop_toggle(action, id, element, event);
    case "song-pop-pick":
      return __act_song_pop_pick(action, id, element, event);
    case "song-tab":
      return __act_song_tab(action, id, element, event);
    case "music-account-login":
      return __act_music_account_login(action, id, element, event);
    case "music-account-logout":
      return __act_music_account_logout(action, id, element, event);
    case "netease-login":
      return __act_netease_login(action, id, element, event);
    case "import-playlist-link":
      return __act_import_playlist_link(action, id, element, event);
    case "add-song-file":
      return __act_add_song_file(action, id, element, event);
    case "add-song-link":
      return __act_add_song_link(action, id, element, event);
    case "my-playlist-open":
      return __act_my_playlist_open(action, id, element, event);
    case "my-playlist-tab":
      return __act_my_playlist_tab(action, id, element, event);
    case "my-playlist-play":
      return __act_my_playlist_play(action, id, element, event);
    case "my-playlist-show-all":
      return __act_my_playlist_show_all(action, id, element, event);
    case "my-playlist-close":
      return __act_my_playlist_close(action, id, element, event);
    case "my-playlist-remove":
      return __act_my_playlist_remove(action, id, element, event);
    case "my-playlist-song":
      return __act_my_playlist_song(action, id, element, event);
    case "my-playlist-song-add":
      return __act_my_playlist_song_add(action, id, element, event);
    case "my-playlist-import":
      return __act_my_playlist_import(action, id, element, event);
    case "toggle-audio-language":
      return __act_toggle_audio_language(action, id, element, event);
    case "toggle-music-source":
      return __act_toggle_music_source(action, id, element, event);
    case "toggle-music-custom":
      return __act_toggle_music_custom(action, id, element, event);
    case "music-source-remove":
      return __act_music_source_remove(action, id, element, event);
    case "music-lx-remove":
      return __act_music_lx_remove(action, id, element, event);
    case "music-source-pick":
      return __act_music_source_pick(action, id, element, event);
    case "music-source-subscribe":
      return __act_music_source_subscribe(action, id, element, event);
    case "music-source-url-go":
      return __act_music_source_url_go(action, id, element, event);
    case "toggle-auto-resume":
      return __act_toggle_auto_resume(action, id, element, event);
    case "my-playlists-reload":
      return __act_my_playlists_reload(action, id, element, event);
    case "music-sync-one":
      return __act_music_sync_one(action, id, element, event);
    case "music-sync-all":
      return __act_music_sync_all(action, id, element, event);
    case "plaza-platform":
      return __act_plaza_platform(action, id, element, event);
    case "plaza-more":
      return __act_plaza_more(action, id, element, event);
    case "plaza-retry":
      return __act_plaza_retry(action, id, element, event);
    case "chart-platform":
      return __act_chart_platform(action, id, element, event);
    case "chart-open":
      return __act_chart_open(action, id, element, event);
    case "chart-to-netease":
      return __act_chart_to_netease(action, id, element, event);
    case "chart-import":
      return __act_chart_import(action, id, element, event);
    case "live-connect":
      return __act_live_connect(action, id, element, event);
    case "live-disconnect":
      return __act_live_disconnect(action, id, element, event);
    case "bili-login":
      return __act_bili_login(action, id, element, event);
    case "local-playlist-new":
      return __act_local_playlist_new(action, id, element, event);
    case "local-playlist-open":
      return __act_local_playlist_open(action, id, element, event);
    case "local-playlist-close":
      return __act_local_playlist_close(action, id, element, event);
    case "local-playlist-import":
      return __act_local_playlist_import(action, id, element, event);
    case "local-playlist-play":
      return __act_local_playlist_play(action, id, element, event);
    case "local-playlist-song":
      return __act_local_playlist_song(action, id, element, event);
    case "local-playlist-song-remove":
      return __act_local_playlist_song_remove(action, id, element, event);
    case "local-playlist-remove":
      return __act_local_playlist_remove(action, id, element, event);
    case "my-playlist-song-remove":
      return __act_my_playlist_song_remove(action, id, element, event);
    case "detail-select-mode":
      return __act_detail_select_mode(action, id, element, event);
    case "detail-select-add":
      return __act_detail_select_add(action, id, element, event);
    case "detail-select-remove":
      return __act_detail_select_remove(action, id, element, event);
    case "queue-select-mode":
      return __act_queue_select_mode(action, id, element, event);
    case "queue-select-play":
      return __act_queue_select_play(action, id, element, event);
    case "queue-select-remove":
      return __act_queue_select_remove(action, id, element, event);
    case "side-pl-more":
      return __act_side_pl_more(action, id, element, event);
    case "side-pl-platform":
      return __act_side_pl_platform(action, id, element, event);
    case "live-panel-toggle":
      return __act_live_panel_toggle(action, id, element, event);
    case "live-disconnect-all":
      return __act_live_disconnect_all(action, id, element, event);
    case "live-song-mode":
      return __act_live_song_mode(action, id, element, event);
    case "mini-expand":
      return __act_mini_expand(action, id, element, event);
    case "mini-collapse":
      return __act_mini_collapse(action, id, element, event);
    case "mini-open":
      return __act_mini_open(action, id, element, event);
    case "mini-toggle":
      return __act_mini_toggle(action, id, element, event);
    case "mini-mute":
      return __act_mini_mute(action, id, element, event);
    case "song-search-run":
      return __act_mini_mute(action, id, element, event);
    case "song-search-mode":
      return __act_song_search_mode(action, id, element, event);
    case "song-search-add":
      return __act_song_search_add(action, id, element, event);
    case "song-mute":
      return __act_song_mute(action, id, element, event);
    case "open-audio-fx":
      return __act_open_audio_fx(action, id, element, event);
    case "music-settings":
      return __act_music_settings(action, id, element, event);
    case "plaza-scroll":
      return __act_plaza_scroll(action, id, element, event);
    case "fx-preset":
      return __act_fx_preset(action, id, element, event);
    case "close-fx-pop":
      return __act_close_fx_pop(action, id, element, event);
    case "mini-close":
      return __act_mini_close(action, id, element, event);
    case "toggle-mini-player":
      return __act_toggle_mini_player(action, id, element, event);
    case "mini-list":
      return __act_mini_list(action, id, element, event);
    case "dock-list-toggle":
      return __act_dock_list_toggle(action, id, element, event);
    case "locate-current":
      return __act_locate_current(action, id, element, event);
    case "dock-open-list":
      return __act_dock_open_list(action, id, element, event);
    case "song-select":
      return __act_song_select(action, id, element, event);
    case "recent-play":
      return __act_recent_play(action, id, element, event);
    case "queue-restore":
      return __act_queue_restore(action, id, element, event);
    case "queue-seg-toggle":
      return __act_queue_seg_toggle(action, id, element, event);
    case "queue-filter-clear":
      return __act_queue_filter_clear(action, id, element, event);
    case "song-play":
      return __act_song_play(action, id, element, event);
    case "mini-next":
      return __act_mini_next(action, id, element, event);
    case "mini-prev":
      return __act_mini_next(action, id, element, event);
    case "song-next":
      return __act_mini_next(action, id, element, event);
    case "song-prev":
      return __act_mini_next(action, id, element, event);
    case "cycle-play-mode":
      return __act_cycle_play_mode(action, id, element, event);
    case "song-remove":
      return __act_song_remove(action, id, element, event);
    case "song-clear":
      return __act_song_clear(action, id, element, event);
    case "start-select":
      return __act_start_select(action, id, element, event);
    case "start-selected":
      return __act_start_selected(action, id, element, event);
    case "start-hosted":
      return __act_start_selected(action, id, element, event, 'launcher');
    case "start-render-api":
      return __act_start_render_api(action, id, element, event);
    case "start-server":
      return __act_start_server(action, id, element, event);
    case "open-nte-update":
      return __act_open_nte_update(action, id, element, event);
    case "open-nte-predownload":
      return __act_open_nte_predownload(action, id, element, event);
    case "start-update-game":
      return __act_start_update_game(action, id, element, event);
    case "bg-cycle":
      return __act_bg_cycle(action, id, element, event);
    case "bg-pin":
      return __act_bg_cycle(action, id, element, event);
    case "toggle-bg-panel":
      return __act_toggle_bg_panel(action, id, element, event);
    case "refresh-start-art":
      return __act_refresh_start_art(action, id, element, event);
    case "start-server-menu":
      return __act_start_server_menu(action, id, element, event);
    case "start-server-pick":
      return __act_start_server_pick(action, id, element, event);
    case "start-server-setup":
      return __act_start_server_setup(action, id, element, event);
    case "start-server-guide":
      return __act_start_server_guide(action, id, element, event);
    case "start-server-manage":
      return __act_start_server_manage(action, id, element, event);
    case "export-start-video":
      return __act_export_start_video(action, id, element, event);
    case "toggle-start-video":
      return __act_toggle_start_video(action, id, element, event);
    case "start-server-done":
      return __act_start_server_done(action, id, element, event);
    case "start-detect":
      return __act_start_detect(action, id, element, event);
    case "start-link":
      return __act_start_link(action, id, element, event);
    case "wegame-convert":
      return __act_wegame_convert(action, id, element, event);
    case "back-home":
      return __act_back_home(action, id, element, event);
    case "toggle-start-nav":
      return __act_toggle_start_nav(action, id, element, event);
    case "close-start-nav":
      return __act_close_start_nav(action, id, element, event);
    case "continue-game":
      return __act_continue_game(action, id, element, event);
    case "minimize-window":
      return __act_minimize_window(action, id, element, event);
    case "window-minimize":
      return __act_window_minimize(action, id, element, event);
    case "window-maximize":
      return __act_window_maximize(action, id, element, event);
    case "window-close":
      return __act_window_close(action, id, element, event);
    case "scroll-library":
      return __act_scroll_library(action, id, element, event);
    case "add-game":
      return __act_add_game(action, id, element, event);
    case "create-desktop-shortcut":
      return __act_create_desktop_shortcut(action, id, element, event);
    case "edit-game":
      return __act_edit_game(action, id, element, event);
    case "detect-game":
      return __act_detect_game(action, id, element, event);
    case "download-game":
      return __act_download_game(action, id, element, event);
    case "start-pick-path":
      return __act_start_pick_path(action, id, element, event);
    case "detect-all":
      return __act_detect_all(action, id, element, event);
    case "sync-official":
      return __act_sync_official(action, id, element, event);
    case "open-gacha-token":
      return __act_open_gacha_token(action, id, element, event);
    case "open-account-center":
      return __act_open_account_center(action, id, element, event);
    case "gacha-source":
      return __act_gacha_source(action, id, element, event);
    case "sync-gacha":
      return __act_sync_gacha(action, id, element, event);
    case "import-gacha":
      return __act_import_gacha(action, id, element, event);
    case "gacha-stoken":
      return __act_gacha_stoken(action, id, element, event);
    case "nte-folder":
      return __act_nte_folder(action, id, element, event);
    case "nte-refresh":
      return __act_nte_refresh(action, id, element, event);
    case "nte-capture":
      return __act_nte_capture(action, id, element, event);
    case "nte-capture-stop":
      return __act_nte_capture_stop(action, id, element, event);
    case "nte-capture-auto-page":
      return __act_nte_capture_auto_page(action, id, element, event);
    case "refresh-gacha":
      return __act_refresh_gacha(action, id, element, event);
    case "refresh-gacha-meta":
      return __act_refresh_gacha_meta(action, id, element, event);
    case "gacha-expired-dismiss":
      return __act_gacha_expired_dismiss(action, id, element, event);
    case "gacha-game":
      return __act_gacha_game(action, id, element, event);
    case "gacha-scope":
      return __act_gacha_scope(action, id, element, event);
    case "gacha-pool-tab":
      return __act_gacha_pool_tab(action, id, element, event);
    case "gacha-pool-more":
      return __act_gacha_pool_more(action, id, element, event);
    case "choose-gacha-db":
      return __act_choose_gacha_db(action, id, element, event);
    case "add-server":
      return __act_add_server(action, id, element, event);
    case "edit-server":
      return __act_edit_server(action, id, element, event);
    case "rebuild-server":
      return __act_rebuild_server(action, id, element, event);
    case "activate-server":
      return __act_activate_server(action, id, element, event);
    case "open-server-setup":
      return __act_open_server_setup(action, id, element, event);
    case "prepare-endfield":
      return __act_prepare_endfield(action, id, element, event);
    case "prepare-sophon":
      return __act_prepare_sophon(action, id, element, event);
    case "update-sophon":
      return __act_update_sophon(action, id, element, event);
    case "azur-check":
      return __act_azur_check(action, id, element, event);
    case "silver-check":
      return __act_silver_check(action, id, element, event);
    case "open-predownload":
      return __act_open_predownload(action, id, element, event);
    case "predownload-open":
      return __act_predownload_open(action, id, element, event);
    case "predownload-check":
      return __act_predownload_check(action, id, element, event);
    case "predownload-clear":
      return __act_predownload_clear(action, id, element, event);
    case "toggle-pd-story":
      return __act_toggle_pd_story(action, id, element, event);
    case "reset-pd-story":
      return __act_reset_pd_story(action, id, element, event);
    case "nte-set-channel":
      return __act_nte_set_channel(action, id, element, event);
    case "focus-task":
      return __act_focus_task(action, id, element, event);
    case "focus-sophon":
      return __act_focus_sophon(action, id, element, event);
    case "dismiss-sophon-job":
      return __act_dismiss_sophon_job(action, id, element, event);
    case "restore-sophon":
      return __act_restore_sophon(action, id, element, event);
    case "cancel-sophon-dock":
      return __act_cancel_sophon_dock(action, id, element, event);
    case "remove-sophon-queue":
      return __act_remove_sophon_queue(action, id, element, event);
    case "clear-server-path":
      return __act_clear_server_path(action, id, element, event);
    case "remove-server":
      return __act_remove_server(action, id, element, event);
    case "uninstall-server":
      return __act_uninstall_server(action, id, element, event);
    case "open-server-folder":
      return __act_open_server_folder(action, id, element, event);
    case "link-servers":
      return __act_link_servers(action, id, element, event);
    case "toggle-fav":
      return __act_toggle_fav(action, id, element, event);
    case "duo-game":
      return __act_duo_game(action, id, element, event);
    case "duo-song":
      return __act_duo_song(action, id, element, event);
    case "duo-toggle":
      return __act_duo_toggle(action, id, element, event);
    case "duo-next":
      return __act_duo_next(action, id, element, event);
    case "duo-prev":
      return __act_duo_next(action, id, element, event);
    case "launch-game":
      return __act_launch_game(action, id, element, event);
    case "stop-game":
      return __act_stop_game(action, id, element, event);
    case "delete-game":
      return __act_delete_game(action, id, element, event);
    case "clear-demo":
      return __act_clear_demo(action, id, element, event);
    case "set-filter":
      return __act_set_filter(action, id, element, event);
    case "clear-search":
      return __act_clear_search(action, id, element, event);
    case "clear-filters":
      return __act_clear_filters(action, id, element, event);
    case "add-download":
      return __act_add_download(action, id, element, event);
    case "pause-download":
      return __act_pause_download(action, id, element, event);
    case "pause-all-downloads":
      return __act_pause_all_downloads(action, id, element, event);
    case "resume-all-downloads":
      return __act_resume_all_downloads(action, id, element, event);
    case "resume-download":
      return __act_resume_download(action, id, element, event);
    case "cancel-download":
      return __act_cancel_download(action, id, element, event);
    case "remove-download":
      return __act_remove_download(action, id, element, event);
    case "open-download":
      return __act_open_download(action, id, element, event);
    case "open-download-folder":
      return __act_open_download_folder(action, id, element, event);
    case "toggle-quick":
      return __act_toggle_quick(action, id, element, event);
    case "toggle-quick-pin":
      return __act_toggle_quick_pin(action, id, element, event);
    case "quick-launch":
      return __act_quick_launch(action, id, element, event);
    case "toggle-sidebar":
      return __act_toggle_sidebar(action, id, element, event);
    case "open-data-folder":
      return __act_open_data_folder(action, id, element, event);
    case "export-settings":
      return __act_export_settings(action, id, element, event);
    case "import-settings":
      return __act_import_settings(action, id, element, event);
    case "open-update-log":
      return __act_open_update_log(action, id, element, event);
    case "view-update-log":
      return __act_view_update_log(action, id, element, event);
    case "open-error-log":
      return __act_open_error_log(action, id, element, event);
    case "copy-error-log":
      return __act_copy_error_log(action, id, element, event);
    case "check-update":
      return __act_check_update(action, id, element, event);
    case "apply-update":
      return __act_apply_update(action, id, element, event);
    case "save-proxy-rules":
      return __act_save_proxy_rules(action, id, element, event);
    case "import-system-proxy":
      return __act_import_system_proxy(action, id, element, event);
    case "test-proxy":
      return __act_test_proxy(action, id, element, event);
    case "export-diagnostics":
      return __act_export_diagnostics(action, id, element, event);
    case "save-update-source-mode":
      return __act_save_update_source_mode(action, id, element, event);
    case "save-update-source":
      return __act_save_update_source(action, id, element, event);
    case "fill-gitcode-source":
      return __act_fill_gitcode_source(action, id, element, event);
    case "fill-mirror-source":
      return __act_fill_mirror_source(action, id, element, event);
    case "rollback-update":
      return __act_rollback_update(action, id, element, event);
    case "open-changelog":
      return __act_open_changelog(action, id, element, event);
    case "open-changelog-file":
      return __act_open_changelog_file(action, id, element, event);
    case "pick-update-source":
      return __act_pick_update_source(action, id, element, event);
    case "install-update":
      return __act_install_update(action, id, element, event);
    case "relaunch-admin":
      return __act_relaunch_admin(action, id, element, event);
    case "change-download-dir":
      return __act_change_download_dir(action, id, element, event);
    case "update-endfield-packs":
      return __act_update_endfield_packs(action, id, element, event);
    case "update-endfield-packs-all":
      return __act_update_endfield_packs_all(action, id, element, event);
    case "update-arknights-packs":
      return __act_update_arknights_packs(action, id, element, event);
    case "update-arknights-game":
      return __act_update_arknights_game(action, id, element, event);
    case "nte-open-launcher":
      return __act_nte_open_launcher(action, id, element, event);
    case "repair-endfield-game":
      return __act_repair_endfield_game(action, id, element, event);
    case "repair-arknights-game":
      return __act_repair_arknights_game(action, id, element, event);
    case "repair-game":
      return __act_repair_game(action, id, element, event);
    case "silver-installer":
      return __act_silver_installer(action, id, element, event);
    case "release-endfield-packs":
      return __act_release_endfield_packs(action, id, element, event);
    case "release-arknights-packs":
      return __act_release_arknights_packs(action, id, element, event);
    case "release-channel-packs":
      return __act_release_channel_packs(action, id, element, event);
    case "refresh-storage":
      return __act_refresh_storage(action, id, element, event);
    case "clean-storage":
      return __act_clean_storage(action, id, element, event);
    case "clean-storage-all":
      return __act_clean_storage_all(action, id, element, event);
    case "music-cache-clear":
      return __act_music_cache_clear(action, id, element, event);
    case "music-cache-open":
      return __act_music_cache_open(action, id, element, event);
    case "toggle-gacha-backup":
      return __act_toggle_gacha_backup(action, id, element, event);
    case "gacha-backup-preset":
      return __act_gacha_backup_preset(action, id, element, event);
    case "save-gacha-backup":
      return __act_save_gacha_backup(action, id, element, event);
    case "test-gacha-backup":
      return __act_test_gacha_backup(action, id, element, event);
    case "gacha-backup-restore":
      return __act_gacha_backup_restore(action, id, element, event);
    case "gacha-backup-now":
      return __act_gacha_backup_now(action, id, element, event);
    case "channel-pack-download":
      return __act_channel_pack_download(action, id, element, event);
    case "channel-pack-release":
      return __act_channel_pack_release(action, id, element, event);
    case "channel-pack-download-all":
      return __act_channel_pack_download_all(action, id, element, event);
    case "manage-endfield-packs":
      return __act_manage_endfield_packs(action, id, element, event);
    case "update-endfield-game":
      return __act_update_endfield_game(action, id, element, event);
    case "sync-endfield-packs":
      return __act_sync_endfield_packs(action, id, element, event);
    case "import-endfield-packs":
      return __act_import_endfield_packs(action, id, element, event);
    case "change-endfield-pack-root":
      return __act_change_endfield_pack_root(action, id, element, event);
    case "pick-endfield-official-games":
      return __act_pick_endfield_official_games(action, id, element, event);
    case "start-pick-official-games":
      return __act_pick_endfield_official_games(action, id, element, event);
    case "reset-endfield-official-games":
      return __act_reset_endfield_official_games(action, id, element, event);
    case "pick-azur-launcher":
    case "pick-azur-launcher-start":
      return __act_pick_azur_launcher(action, id, element, event);
    case "reset-azur-launcher":
      return __act_reset_azur_launcher(action, id, element, event);
    case "pick-silver-launcher":
      return __act_pick_silver_launcher(action, id, element, event);
    case "pick-silver-launcher-start":
      return __act_pick_silver_launcher_start(action, id, element, event);
    case "reset-silver-launcher":
      return __act_reset_silver_launcher(action, id, element, event);
    case "change-runtime-root":
      return __act_change_runtime_root(action, id, element, event);
    case "reset-runtime-root":
      return __act_reset_runtime_root(action, id, element, event);
    case "settings-tab":
      return __act_settings_tab(action, id, element, event);
    case "set-theme":
      return __act_set_theme(action, id, element, event);
    case "set-skin":
      return __act_set_skin(action, id, element, event);
    case "set-accent":
      return __act_set_accent(action, id, element, event);
    case "set-endfield-launch-mode":
      return __act_set_endfield_launch_mode(action, id, element, event);
    case "set-theme-pack":
      return __act_set_theme_pack(action, id, element, event);
    case "open-theme-pack-dir":
      return __act_open_theme_pack_dir(action, id, element, event);
    case "refresh-theme-packs":
      return __act_refresh_theme_packs(action, id, element, event);
    case "theme-asset-pick":
      return __act_theme_asset_pick(action, id, element, event);
    case "theme-asset-clear":
      return __act_theme_asset_clear(action, id, element, event);
    case "theme-pack-create":
      return __act_theme_pack_create(action, id, element, event);
    case "theme-pack-duplicate":
      return __act_theme_pack_create(action, id, element, event);
    case "set-material":
      return __act_set_material(action, id, element, event);
    case "pick-background":
      return __act_pick_background(action, id, element, event);
    case "reset-background":
      return __act_reset_background(action, id, element, event);
    case "sync-official-bg":
      return __act_sync_official_bg(action, id, element, event);
    case "pick-official-bg":
      return __act_pick_official_bg(action, id, element, event);
    case "set-ui-scale":
      return __act_set_ui_scale(action, id, element, event);
    case "toggle-sound":
      return __act_toggle_sound(action, id, element, event);
    case "preview-sound":
      return __act_preview_sound(action, id, element, event);
    case "set-salutation":
      return __act_set_salutation(action, id, element, event);
    case "set-starrail-fps":
      return __act_set_starrail_fps(action, id, element, event);
    case "change-cover":
      return __act_change_cover(action, id, element, event);
    case "change-avatar":
      return __act_change_avatar(action, id, element, event);
    case "reset-avatar":
      return __act_reset_avatar(action, id, element, event);
    case "toggle-setting":
      return __act_toggle_setting(action, id, element, event);
    case "toggle-codex":
      return __act_toggle_codex(action, id, element, event);
    case "save-codex-uid":
      return __act_save_codex_uid(action, id, element, event);
    case "toggle-charms":
      return __act_toggle_charms(action, id, element, event);
    case "toggle-charbg":
      return __act_toggle_charbg(action, id, element, event);
    case "toggle-start-nav-pin":
      return __act_toggle_start_nav_pin(action, id, element, event);
    case "toggle-sidebar-char":
      return __act_toggle_sidebar_char(action, id, element, event);
    case "news-tab":
      return __act_news_tab(action, id, element, event);
    case "news-feature-prev":
      return __act_news_feature_prev(action, id, element, event);
    case "news-feature-next":
      return __act_news_feature_prev(action, id, element, event);
    case "news-toggle-releases":
      return __act_news_toggle_releases(action, id, element, event);
    case "open-news":
      return __act_open_news(action, id, element, event);
    case "open-external":
      return __act_open_external(action, id, element, event);
    case "refresh-notices":
      return __act_refresh_notices(action, id, element, event);
    case "record-refresh":
      return __act_record_refresh(action, id, element, event);
    case "record-game":
      return __act_record_game(action, id, element, event);
    case "record-feature":
      return __act_record_feature(action, id, element, event);
    case "record-schedule":
      return __act_record_schedule(action, id, element, event);
    case "record-role":
      return __act_record_role(action, id, element, event);
    case "record-account":
      return __act_record_account(action, id, element, event);
    case "record-open-web":
      return __act_record_open_web(action, id, element, event);
    case "tools-refresh":
      return __act_tools_refresh(action, id, element, event);
    case "tools-wiki":
      return __act_tools_wiki(action, id, element, event);
    case "tools-open":
      return __act_tools_open(action, id, element, event);
    case "nav-tools":
      return __act_nav_tools(action, id, element, event);
    case "install-open-miyoushe":
      return __act_install_open_miyoushe(action, id, element, event);
    case "shots-refresh":
      return __act_shots_refresh(action, id, element, event);
    case "hoyolab-login":
      return __act_hoyolab_login(action, id, element, event);
    case "hoyolab-switch":
      return __act_hoyolab_switch(action, id, element, event);
    case "hoyolab-remove":
      return __act_hoyolab_remove(action, id, element, event);
    case "hoyolab-logout":
      return __act_hoyolab_logout(action, id, element, event);
    case "passport-login":
      return __act_passport_login(action, id, element, event);
    case "passport-logout":
      return __act_passport_logout(action, id, element, event);
    case "skland-login":
      return __act_skland_login(action, id, element, event);
    case "skland-logout":
      return __act_skland_logout(action, id, element, event);
    case "skland-use":
      return __act_skland_use(action, id, element, event);
    case "skland-sign":
      return __act_skland_sign(action, id, element, event);
    case "copy-text":
      return __act_copy_text(action, id, element, event);
    case "shots-game":
      return __act_shots_game(action, id, element, event);
    case "shots-open":
      return __act_shots_open(action, id, element, event);
    case "shots-reveal":
      return __act_shots_reveal(action, id, element, event);
    case "graphics-set":
      return __act_graphics_set(action, id, element, event);
    case "plugin-refresh":
      return __act_plugin_refresh(action, id, element, event);
    case "plugin-open-dir":
      return __act_plugin_open_dir(action, id, element, event);
    case "plugin-doc":
      return __act_plugin_doc(action, id, element, event);
    case "plugin-select":
      return __act_plugin_select(action, id, element, event);
    case "plugin-reload":
      return __act_plugin_reload(action, id, element, event);
    case "plugin-import":
      return __act_plugin_import(action, id, element, event);
    case "plugin-confirm-install":
      return __act_plugin_confirm_install(action, id, element, event);
    case "plugin-cancel-install":
      return __act_plugin_cancel_install(action, id, element, event);
    case "plugin-remove":
      return __act_plugin_remove(action, id, element, event);
    case "nav-plugins":
      return __act_nav_plugins(action, id, element, event);
    case "tools-game-pick":
      return __act_tools_game_pick(action, id, element, event);
    case "tools-game-toggle":
      return __act_tools_game_pick(action, id, element, event);
    case "graphics-refresh":
      return __act_graphics_refresh(action, id, element, event);
    case "graphics-game":
      return __act_graphics_game(action, id, element, event);
    case "quit-app":
      return __act_quit_app(action, id, element, event);
    case "close-modal":
      return __act_close_modal(action, id, element, event);
    default:
      break;
  }
}
