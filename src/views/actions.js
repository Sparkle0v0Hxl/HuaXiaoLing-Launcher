'use strict';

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
function renderKeepingSideScroll() {
  const side = document.querySelector('.song-app-side');
  const top = side ? side.scrollTop : 0;
  render({ preserveScroll: true });
  const next = document.querySelector('.song-app-side');
  if (next) next.scrollTop = top;
}

async function toggleFavorite(id) {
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
async function cleanStorageGroup(id) {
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
  storageUsage = null;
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
async function releaseChannelPacks(scope) {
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
function paintStartLaunching(id, launching) {
  const buttons = document.querySelectorAll('.start-dock-play[data-action="start-selected"]');
  for (const btn of buttons) {
    if (btn.dataset.id !== String(id)) continue;
    btn.disabled = !!launching;
    btn.classList.toggle('is-launching', !!launching);
    const label = btn.querySelector('span');
    if (label) label.textContent = launching ? '启动中…' : '开始游戏';
  }
}

async function handleAction(action, id, element, event = null) {
  switch (action) {
    case 'roster-sort':
      rosterState.sortBy = element.dataset.value || 'level';
      rosterRender();
      break;

case 'roster-refresh':
      if (typeof rosterLoad === 'function') {
        await rosterLoad(rosterState.game, true);
      }
      break;

case 'roster-rarity':
      rosterState.filterRarity = Number(element.dataset.value) || 0;
      rosterRender();
      break;

case 'roster-pick':
      if (typeof rosterState === 'object') {
        rosterState.picked = String(element.dataset.value || '');
        rosterRender();
      }
      break;

case 'roster-open':
      /*
       * 角色图鉴只对米家三款有用（终末地的森空岛没有角色接口）。
       * 从工具页进来时带上当前选中的游戏，省得再点一次。
       */
      if (typeof openRosterModal === 'function') {
        openRosterModal(element.dataset.value || '');
      } else {
        toast('这个版本没有带上角色图鉴', 'info');
      }
      break;

case 'roster-game':
      if (typeof rosterLoad === 'function') {
        await rosterLoad(element.dataset.value || 'genshin', false);
      }
      break;

case 'roster-element':
      rosterState.filterElement = element.dataset.value || '';
      rosterRender();
      break;

case 'gacha-sync-run':
      await runGachaSync(element.dataset.value || 'cache');
      break;

case 'gacha-manual-url':
      gachaManualUrlModal();
      break;

case 'gacha-ak-new':
      if (typeof openGachaAkModal === 'function') openGachaAkModal();
      break;

case 'music-accounts':
      openMusicAccountsModal(element.dataset.platform || '');
      break;
    case 'song-pop-toggle': {
      const id = element.dataset.pop || '';
      const wrap = element.closest('.song-pop');
      const wasOpen = wrap ? wrap.classList.contains('is-open') : false;
      closeSongPops();
      if (wrap && !wasOpen) wrap.classList.add('is-open');
      break;
    }
    case 'song-pop-pick': {
      const id = element.dataset.pop || '';
      const value = element.dataset.value || '';
      closeSongPops();
      if (id.indexOf('mode') >= 0) setPlayMode(value);
      else changeSongQuality(value);
      break;
    }
    case 'song-tab': {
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
      break;
    }
    case 'music-account-login': {
      const platform = element.dataset.platform || 'qq';
      // 兜底不写「酷狗」：酷狗已从音源与账号入口整条移除，
      // 真有未知平台走到这里就只显示「音乐」，别给用户一个不存在的入口名。
      const label =
        platform === 'qq' ? 'QQ 音乐' : platform === 'kuwo' ? '酷我' : platform === 'netease' ? '网易云' : '音乐';
      closeModal();
      toast(`${label} 登录窗口已打开，扫码后会自动保存`, 'info');
      try {
        const result = await api.musicLogin(platform);
        if (!result || result.cancelled) break;
        if (!result.ok) {
          toast(
            result.error ? `${label} 登录没有完成：${result.error}` : `${label} 登录没有完成`,
            result.error ? 'error' : 'info'
          );
          break;
        }
        await refreshMusicLogin();
        toast(`${label} 登录成功`, 'success');
        if (state.route === 'song') render({ preserveScroll: true });
        await syncPlaylistsAfterLogin(platform);
      } catch (error) {
        toast(`${label} 登录失败：${humanError(error)}`, 'error');
      }
      break;
    }
    case 'music-account-logout': {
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
      break;
    }
    case 'netease-login':
      openMusicAccountsModal('netease');
      break;
    case 'import-playlist-link': {
      // 从别的弹窗（比如音乐账号那条兜底说明）点进来时，先把那层收掉，别叠两个
      if (document.body.classList.contains('modal-open')) closeModal();
      openImportPlaylistModal();
      break;
    }
    case 'add-song-file': {
      // 从「添加歌曲」弹窗里点进来的，先把弹窗收掉，别让选文件对话框和弹窗叠在一起
      if (document.body.classList.contains('modal-open')) closeModal();
      const source = await api.pick.audio();
      if (!source) break;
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
      break;
    }
    case 'add-song-link': {
      openAddSongLinkModal();
      break;
    }
    case 'my-playlist-open': {
      await openMyPlaylist(element.dataset.platform || '', element.dataset.id || '');
      break;
    }
    case 'my-playlist-tab': {
      state.myPlaylists.activeTab = element.dataset.value || '';
      render({ preserveScroll: true });
      break;
    }
    case 'my-playlist-play': {
      await playPlaylist(element.dataset.platform || '', element.dataset.id || '');
      break;
    }
    case 'my-playlist-show-all': {
      // 歌单详情默认只渲染前 200 首（防大歌单撑崩渲染进程），这里按需展开全部
      const platform = element.dataset.platform || '';
      const id = element.dataset.id || '';
      if (!platform || !id) break;
      if (!state.myPlaylists.detailExpanded) state.myPlaylists.detailExpanded = {};
      state.myPlaylists.detailExpanded[`${platform}:${id}`] = true;
      render({ preserveScroll: true });
      break;
    }
    case 'my-playlist-close': {
      state.myPlaylists.detail = null;
      render({ preserveScroll: true });
      break;
    }
    case 'my-playlist-remove': {
      /*
       * 移除链接导入的歌单。二次确认是必须的：按钮就在封面上，
       * 鼠标划过去时和「播放」挨得很近，误点一下歌单就没了。
       */
      const removePlatform = element.dataset.platform || '';
      const removeId = element.dataset.id || '';
      if (!removePlatform || !removeId) break;
      const removeName = element.dataset.name || '这张歌单';
      const confirmed = await confirmDialog({
        title: '移除歌单',
        message: `「${removeName}」会从启动器的我的歌单里移除，只删本地记录，不会动网易云 / QQ 音乐账号里的原歌单。以后想要的话，重新粘贴一次歌单链接就能导入回来。`,
        confirmText: '移除',
        danger: true,
      });
      if (!confirmed) break;
      const removed = await removeImportedPlaylist(removePlatform, removeId);
      if (removed) toast('已从我的歌单移除', 'success');
      break;
    }
    case 'my-playlist-song': {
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
        break;
      }
      const detail = state.myPlaylists.detail;
      const song = (detail?.songs || [])[index];
      if (!song || !detail) break;
      await playPlaylistFromIndex(element.dataset.platform || detail.platform || '', detail.id, index);
      break;
    }
    case 'my-playlist-song-add': {
      // 歌单详情里单首「+」：只把这一首追加到队列末尾，不打断正在播放的歌
      const index = Number(element.dataset.index) || 0;
      const detail = state.myPlaylists.detail;
      const song = (detail?.songs || [])[index];
      if (!song) break;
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
      break;
    }
    case 'my-playlist-import': {
      const groupPlatform = element.dataset.platform || '';
      const songs = state.myPlaylists.detail?.songs || [];
      if (!songs.length) break;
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
      break;
    }
    /* 语音包语言：多选，但至少留一种 —— 一种都不下游戏里就是哑的 */
    case 'toggle-audio-language': {
      const lang = String(element?.dataset?.value || '').toLowerCase();
      if (!lang) break;
      const on = audioLanguagesOf();
      let next;
      if (on.includes(lang)) {
        if (on.length === 1) {
          toast('至少要留一种语音包', 'info');
          break;
        }
        next = on.filter((item) => item !== lang);
      } else {
        // 按固定顺序排回去，免得数组顺序随点击变、界面上按钮跳来跳去
        next = AUDIO_LANGUAGE_LABELS.map(([key]) => key).filter((key) => key === lang || on.includes(key));
      }
      state.settings.audioLanguages = next;
      await api.updateSettings({ audioLanguages: next });
      if (state.route === 'settings') render({ preserveScroll: true });
      break;
    }
    /* 点歌台音源：内置音源开关 / 第三方音源启停与删除
     * 点击委托只把 data-action 和 data-id 解出来传进来，所以这里一律用 data-id。 */
    case 'toggle-music-source': {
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
        break;
      }
      const labels = window.MUSIC_SOURCE_LABELS || [];
      const label = (labels.find((item) => item[0] === sourceKey) || [sourceKey, sourceKey])[1];
      toast(next[sourceKey] ? `已启用 ${label} 音源` : `已停用 ${label} 音源`, 'success');
      break;
    }
    case 'toggle-music-custom': {
      const customId = String(id || '');
      const list = musicCustomSources().map((def) =>
        def.id === customId ? { ...def, enabled: def.enabled === false } : def
      );
      await applySettingLocally({ musicCustomSources: list });
      if (state.route === 'song') render({ preserveScroll: true });
      break;
    }
    case 'music-source-remove': {
      const removeId = String(id || '');
      const list = musicCustomSources().filter((def) => def.id !== removeId);
      await applySettingLocally({ musicCustomSources: list });
      if (state.route === 'song') render({ preserveScroll: true });
      toast('已删除这个音源', 'success');
      break;
    }
    case 'music-lx-remove': {
      const name = String(element.dataset.name || '');
      if (!name) break;
      const result = await api.musicLxRemove(name).catch(() => null);
      if (!result?.ok) {
        toast(result?.reason || '删除失败', 'error');
        break;
      }
      await refreshLxScripts();
      render({ preserveScroll: true });
      if (document.querySelector('#music-settings-body')) openMusicSettingsModal();
      toast('已删除这个音源脚本', 'success');
      break;
    }
    case 'music-source-pick': {
      const picker = document.querySelector('#music-source-file');
      if (picker) picker.click();
      else toast('找不到文件选择框，刷新一下音乐页', 'error');
      break;
    }
    case 'music-source-subscribe': {
      const row = document.querySelector('#song-source-url-row');
      if (!row) break;
      row.hidden = false;
      const field = row.querySelector('#music-source-url');
      if (field) field.focus();
      break;
    }
    case 'music-source-url-go': {
      const field = document.querySelector('#music-source-url');
      const url = String(field?.value || '').trim();
      if (!url) {
        toast('先填在线音源地址', 'info');
        break;
      }
      await importMusicSource({ url });
      break;
    }
    case 'toggle-auto-resume': {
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
      break;
    }
    case 'my-playlists-reload': {
      // 老按钮走同一条路：一次请求拉全部平台，不再只刷某一个
      await syncAllPlaylists();
      break;
    }
    case 'music-sync-one': {
      // 只同步按钮所在的那一个平台，其它平台的数据一动不动
      await syncOnePlaylist(element.dataset.platform || '');
      break;
    }
    case 'music-sync-all': {
      await syncAllPlaylists();
      break;
    }
    case 'plaza-platform': {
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
      break;
    }
    case 'plaza-more': {
      /* 同上：plazaMore 在 loading/done 时也会静默 return，先重绘保证有反馈 */
      const morePlatform = element.dataset.platform || state.myPlaylists.plazaPlatform || 'netease';
      await plazaMore(morePlatform);
      if (state.route === 'song') render({ preserveScroll: true });
      break;
    }
    case 'plaza-retry': {
      const retryPlatform = element.dataset.platform || state.myPlaylists.plazaPlatform || 'netease';
      await ensurePlaza(retryPlatform, true);
      if (state.route === 'song') render({ preserveScroll: true });
      break;
    }
    case 'chart-platform': {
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
      break;
    }
    case 'chart-open': {
      const chartId = element.dataset.id || '';
      if (!chartId) break;
      const chart = (state.charts.list || []).find((item) => item.id === chartId);
      if (!chart) break;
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
        if (chartToken !== state.charts.seq) break;
        state.charts.detail = { id: chartId, ...detail };
      } catch (error) {
        if (chartToken !== state.charts.seq) break;
        // 不要把整片列表清空，只在弹窗里提示这一条读不到
        state.charts.error = humanError(error);
      } finally {
        /* loading 也只由最新那次负责复位，否则旧请求会把新请求的转圈提前关掉 */
        if (chartToken === state.charts.seq) {
          state.charts.loading = false;
          if (state.route === 'song') render({ preserveScroll: true });
        }
      }
      break;
    }
    case 'chart-to-netease': {
      const chartPlatform = state.charts.platform && state.charts.platform !== 'all' ? state.charts.platform : (state.charts.detail?.platform || element.dataset.platform || '');
      const index = Number(element.dataset.index) || 0;
      const chartSongs = state.charts.detail?.songs || [];
      const song = chartSongs[index];
      if (!song) break;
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
      break;
    }
    case 'chart-import': {
      const songs = state.charts.detail?.songs || [];
      if (!songs.length) break;
      const added = await addSongsToQueue(songs, { label: '转成网易云曲目' });
      toast(added ? `已加入 ${added} 首（其余在网易云没有可播版本）` : '这些曲目在网易云没有可播版本', added ? 'success' : 'info');
      break;
    }
    case 'live-connect': {
      // 历史芯片自带 data-url（点击直接重连）；普通「连接」按钮读输入框
      const url = element.dataset.url || document.querySelector('#live-room-input')?.value?.trim() || '';
      if (!url) {
        toast('先粘贴直播间链接或房间号（B站 / 斗鱼 / 虎牙 / 抖音 / 快手等）', 'info');
        break;
      }
      await connectLiveRoom(url);
      break;
    }
    case 'live-disconnect':
      // 卡片上的「断开」：只关这一路（房间 id 放在 data-id 上）
      disconnectLiveRoom(id);
      break;
    case 'bili-login': {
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
      break;
    }
    case 'local-playlist-new': {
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
      break;
    }
    case 'local-playlist-open': {
      const id = element.dataset.id || '';
      if (!id) break;
      state.localDetailId = id;
      state.myPlaylists.detail = null;
      render({ preserveScroll: true });
      break;
    }
    case 'local-playlist-close': {
      state.localDetailId = '';
      render({ preserveScroll: true });
      break;
    }
    case 'local-playlist-import': {
      const id = element.dataset.id || '';
      const added = addSongsToLocalPlaylist(id, state.pickedSongs || []);
      render({ preserveScroll: true });
      toast(added ? `已导入 ${added} 首到本地歌单` : '队列里的歌都已经在这个歌单里了', added ? 'success' : 'info');
      break;
    }
    case 'local-playlist-play': {
      const id = element.dataset.id || '';
      const pl = (state.localPlaylists || []).find((item) => item.id === id);
      if (!pl || !pl.songs?.length) break;
      state.songs = pl.songs.map((song) => ({ ...song }));
      state.songIndex = 0;
      saveSongs();
      await playSongAt(0, { preserveScroll: true });
      break;
    }
    case 'local-playlist-song': {
      const id = element.dataset.id || '';
      const index = Number(element.dataset.index) || 0;
      const pl = (state.localPlaylists || []).find((item) => item.id === id);
      if (!pl || !pl.songs?.[index]) break;
      state.songs = pl.songs.map((song) => ({ ...song }));
      state.songIndex = index;
      saveSongs();
      await playSongAt(index, { preserveScroll: true });
      break;
    }
    case 'local-playlist-song-remove': {
      const id = element.dataset.id || '';
      const index = Number(element.dataset.index) || 0;
      const pl = (state.localPlaylists || []).find((item) => item.id === id);
      if (!pl || !pl.songs?.[index]) break;
      pl.songs.splice(index, 1);
      saveLocalPlaylists();
      render({ preserveScroll: true });
      break;
    }
    case 'local-playlist-remove': {
      const id = element.dataset.id || '';
      const name = element.dataset.name || '这个歌单';
      const ok = await confirmDialog({
        title: '删除本地歌单',
        message: `「${name}」会从启动器里删除，只删本地，不影响任何音乐账号。`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) break;
      state.localPlaylists = (state.localPlaylists || []).filter((item) => item.id !== id);
      if (state.localDetailId === id) state.localDetailId = '';
      saveLocalPlaylists();
      render({ preserveScroll: true });
      toast('已删除本地歌单', 'success');
      break;
    }
    case 'my-playlist-song-remove': {
      /*
       * 歌单行的「×」= 从「我的队列」移除这一首。
       * 账号歌单本身不会被改动（那是云端数据，我们只读不写）。
       */
      const index = Number(element.dataset.index) || 0;
      const detail = state.myPlaylists.detail;
      const song = (detail?.songs || [])[index];
      if (!song) break;
      const before = (state.pickedSongs || []).length;
      state.pickedSongs = (state.pickedSongs || []).filter((item) => !sameSongKey(item, song));
      const removed = before - state.pickedSongs.length;
      savePicked();
      render({ preserveScroll: true });
      toast(
        removed ? `已从我的队列移除「${song.title || '这一首'}」` : '这首不在我的队列里（账号歌单本身不会被改动）',
        removed ? 'success' : 'info'
      );
      break;
    }
    case 'detail-select-mode': {
      state.detailSelectMode = !state.detailSelectMode;
      if (!state.detailSelectMode) state.detailSelected = [];
      render({ preserveScroll: true });
      break;
    }
    case 'detail-select-add': {
      const detail = state.myPlaylists.detail;
      const songs = detail?.songs || [];
      const chosen = (state.detailSelected || [])
        .slice()
        .sort((a, b) => a - b)
        .map((index) => songs[index])
        .filter(Boolean);
      if (!chosen.length) break;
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
        break;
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
      break;
    }
    case 'detail-select-remove': {
      const detail = state.myPlaylists.detail;
      const songs = detail?.songs || [];
      const chosen = (state.detailSelected || [])
        .slice()
        .sort((a, b) => a - b)
        .map((index) => songs[index])
        .filter(Boolean);
      if (!chosen.length) break;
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
      break;
    }
    case 'queue-select-mode': {
      // 进入/退出批量选择（2026-11-18）
      state.queueSelectMode = !state.queueSelectMode;
      if (!state.queueSelectMode) state.queueSelected = [];
      render({ preserveScroll: true });
      break;
    }
    case 'queue-select-play': {
      const picked = state.pickedSongs || [];
      const chosen = (state.queueSelected || [])
        .slice()
        .sort((a, b) => a - b)
        .map((index) => picked[index])
        .filter(Boolean)
        .map((item) => ({ ...item }));
      if (!chosen.length) break;
      state.songs = chosen;
      state.songIndex = 0;
      state.queueSelectMode = false;
      state.queueSelected = [];
      saveSongs();
      await playSongAt(0, { preserveScroll: true });
      toast(`正在播放选中的 ${chosen.length} 首`, 'success');
      break;
    }
    case 'queue-select-remove': {
      const removeSet = new Set(state.queueSelected || []);
      if (!removeSet.size) break;
      const count = removeSet.size;
      state.pickedSongs = (state.pickedSongs || []).filter((_item, index) => !removeSet.has(index));
      savePicked();
      state.queueSelectMode = false;
      state.queueSelected = [];
      render({ preserveScroll: true });
      toast(`已从队列移除 ${count} 首（只删本地，不影响音乐账号）`, 'success');
      break;
    }
    case 'side-pl-more': {
      // 左栏「查看全部歌单」展开/收起（2026-11-18）
      state.myPlaylists.sideShowAll = !state.myPlaylists.sideShowAll;
      renderKeepingSideScroll();
      break;
    }
    case 'side-pl-platform': {
      // 左栏「我的歌单」按平台筛选（2026-11-18），选择结果落盘，重启后保留
      const value = element.dataset.value || 'all';
      state.myPlaylists.sidePlatform = value;
      try {
        localStorage.setItem('vela:side-platform', value);
      } catch {
        /* 存储失败只是不记忆，不影响切换 */
      }
      renderKeepingSideScroll();
      break;
    }
    case 'live-panel-toggle': {
      // 弹幕点歌折叠条展开/收起（2026-11-18）：重绘后保住左栏滚动位置，否则会跳回顶部
      const current = state.livePanelOpen == null ? state.liveRooms.length > 0 : Boolean(state.livePanelOpen);
      state.livePanelOpen = !current;
      renderKeepingSideScroll();
      break;
    }
    case 'live-disconnect-all':
      disconnectBiliLive();
      break;
    case 'live-song-mode':
      localStorage.setItem('vela:live-song-mode', id === 'now' ? 'now' : 'next');
      toast(`观众点歌将${id === 'now' ? '立即切过去播放' : '排在当前歌曲后面当下一个放'}`, 'info');
      render({ preserveScroll: true });
      break;
    case 'mini-expand':
      setMiniExpanded(true);
      break;
    case 'mini-collapse':
      setMiniExpanded(false);
      break;
    case 'mini-open':
      navigate('song');
      break;
    case 'mini-toggle':
      playCurrentSong(true);
      break;
    case 'mini-mute':
    case 'song-search-run': {
      await runSongSearch();
      break;
    }
    /*
     * 切「搜单曲 / 搜歌单」（2026-11-25）。切完保留关键词，不自动重搜：
     * 用户可能只是想先看看这个分类能搜出什么形态，而不是立刻打一发请求。
     *
     * 注意这里读 element.dataset.mode 而不是 id —— 分发器只解出
     * `{ action, id }`（`data-action` / `data-id`），data-mode 不在里面。
     */
    case 'song-search-mode': {
      setSongSearchMode(element.dataset.mode);
      break;
    }
    case 'song-search-add': {
      const item = state.songSearch.list?.[Number(element.dataset.index)];
      if (!item) break;
      /*
       * 忙锁不能再用 element.disabled：被禁用的按钮第二次 click 根本不派发，
       * 浏览器也就拼不出 dblclick —— 双击播放这条路会被自己堵死。
       * 改成 class 忙锁：只做一个「正在解析」的标记 + 防重入，按钮照常派发事件。
       */
      if (element.classList.contains('is-busy')) break;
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
      break;
    }
    case 'song-mute':
      toggleSongMute();
      break;
    case 'open-audio-fx':
      openAudioFxModal();
      break;
    case 'music-settings':
      openMusicSettingsModal();
      break;
    case 'plaza-scroll': {
      // 「我的歌单」底部的引导条：把歌单广场滚进视野，不用自己一路滑
      document.querySelector('.song-app-scroll .plaza-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      break;
    }
    case 'fx-preset': {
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
      break;
    }
    case 'close-fx-pop':
      closeFxPop();
      break;
    case 'mini-close': {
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
      break;
    }
    case 'toggle-mini-player': {
      const next = !isMiniEnabled();
      setMiniEnabled(next);
      // 就地切状态：整页重绘会让滑块直接从终点出现，看不到位移过程
      paintSwitches('toggle-mini-player', next);
      toast(next ? '小播放器已打开' : '小播放器已关闭', next ? 'success' : 'info');
      break;
    }
    case 'mini-list':
      navigate('song');
      setTimeout(() => {
        document.querySelector('#song-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
      break;
    case 'dock-list-toggle': {
      // 底部播放条上方的播放列表浮层：再点一次收起
      state.dockListOpen = !state.dockListOpen;
      render({ preserveScroll: true });
      if (state.dockListOpen) {
        // 展开后把当前曲目滚到可见区（队列长的时候默认停在顶部看不到"正在播放"）
        setTimeout(() => {
          document.querySelector('#song-dock-queue .dock-queue-row.is-active')?.scrollIntoView({ block: 'center' });
        }, 40);
      }
      break;
    }
    case 'locate-current': {
      locateCurrentPlaying();
      break;
    }
    case 'dock-open-list':
      if ((state.songTab || 'queue') !== 'queue') {
        state.songTab = 'queue';
        localStorage.setItem('vela:song-tab', 'queue');
        render({ preserveScroll: true });
      }
      setTimeout(() => {
        document.querySelector('#song-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
      break;
    case 'song-select': {
      const selectIndex = Number(element.dataset.index) || 0;
      if (element.dataset.queue === 'picked') {
        if (state.queueSelectMode) {
          // 批量选择模式：点行只切换勾选，不播放
          const selected = new Set(state.queueSelected || []);
          if (selected.has(selectIndex)) selected.delete(selectIndex);
          else selected.add(selectIndex);
          state.queueSelected = [...selected].sort((a, b) => a - b);
          render({ preserveScroll: true });
          break;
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
      break;
    }
    case 'recent-play': {
      // 左栏「最近播放」：点一下把这首重新放进队列并立即播放
      const index = Number(element.dataset.index) || 0;
      const song = (state.recentSongs || [])[index];
      if (!song) break;
      queueRawSongs([song], { origin: 'pick' });
      addToPicked(song);
      const position = state.songs.findIndex((entry) => sameSongKey(song, entry));
      if (position >= 0) await playSongAt(position, { preserveScroll: true });
      break;
    }
    case 'queue-restore': {
      // 把被「整张播放」替换掉的队列装回来（2026-11-18）
      const backup = state.queueBackup;
      if (!backup || !backup.songs?.length) break;
      state.songs = backup.songs;
      state.songIndex = Math.max(0, Math.min(Number(backup.index) || 0, state.songs.length - 1));
      state.queueBackup = null;
      saveSongs();
      render({ preserveScroll: true });
      toast(`已恢复上一个队列（${state.songs.length} 首）`, 'success');
      break;
    }
    case 'queue-seg-toggle': {
      // 队列按来源分段的展开/收起（2026-11-18 恢复）：长歌单段默认只露当前播放附近
      const seg = element.dataset.seg || '';
      if (!seg) break;
      if (!state.queueExpanded) state.queueExpanded = {};
      state.queueExpanded[seg] = !state.queueExpanded[seg];
      render({ preserveScroll: true });
      break;
    }
    /* queue-seg-toggle 已恢复：队列段的展开/收起重新启用 */
    case 'queue-filter-clear': {
      state.queueFilter = '';
      render({ preserveScroll: true });
      break;
    }
    case 'song-play': {
      playCurrentSong(true);
      break;
    }
    case 'mini-next':
    case 'mini-prev':
    case 'song-next':
    case 'song-prev': {
      if (!state.songs.length) break;
      const forward = action === 'song-next' || action === 'mini-next';
      const options = { skipRender: state.route !== 'song' };
      if (forward && state.playMode === 'shuffle') {
        await playSongAt(randomSongIndex(), options);
        break;
      }
      const step = forward ? 1 : -1;
      const next = (state.songIndex + step + state.songs.length) % state.songs.length;
      await playSongAt(next, options);
      break;
    }
    case 'cycle-play-mode':
      cyclePlayMode();
      break;
    case 'song-remove': {
      const index = Number(element.dataset.index) || 0;
      if (element.dataset.queue === 'picked') {
        // 队列页的行来自「我的队列」，删的是 pickedSongs，不是当前播放列表
        const picked = state.pickedSongs || [];
        if (index < 0 || index >= picked.length) break;
        picked.splice(index, 1);
        savePicked();
        // 选择下标会整体前移，直接清空避免删错
        state.queueSelected = [];
        render({ preserveScroll: true });
        break;
      }
      state.songs.splice(index, 1);
      state.songIndex = Math.max(0, Math.min(state.songIndex, state.songs.length - 1));
      saveSongs();
      render({ preserveScroll: true });
      break;
    }
    case 'song-clear': {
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
      break;
    }
    case 'start-select': {
      state.startGameId = id;
      localStorage.setItem('vela:start-game', id);
      render({ preserveScroll: false });
      loadGameNotices(id);
      break;
    }
    case 'start-selected': {
      let game = state.games.find((item) => item.id === id);
      if (!game) break;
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
        if (!game) break;
      }
      if (!game.installed) {
        if (game.builtin) await handleAction('detect-game', id, element);
        else openGameModal(id);
        break;
      }
      /*
       * 启动中状态机（2026-11-23 用户要求）：点下去立刻置「启动中…」并禁用按钮，
       * 防止 await launch 期间重复点击又拉起一个进程；游戏真正 running 后由
       * onState 清掉 launchingGames，界面才切成运行计时态。
       * 这段是同步的：两次快速点击到这里，先到的 push、后到的 includes 命中直接 break。
       */
      if (!Array.isArray(state.launchingGames)) state.launchingGames = [];
      if (state.launchingGames.includes(id)) break;
      state.launchingGames.push(id);
      paintStartLaunching(id, true);
      let result;
      try {
        result = await api.games.launch(id);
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
            break;
          }
          /* 用户选择暂不提权：按普通权限再试一次，走「手动打开官方启动器」兜底 */
          try {
            const retry = await api.games.launch(id);
            if (!retry.ok && retry.error) toast(retry.error, 'error');
            else if (retry.ok) playUiSound('launch');
          } catch (e) {
            toast((e && e.message) || '启动失败', 'error');
          }
        } else {
          toast(result.error, 'error');
        }
      }
      break;
    }
    case 'start-render-api': {
      /*
       * 启动页「开始游戏」正下方的渲染后端开关（DX11 / DX12 / 默认）。
       *
       * 走专用通道 games:render-api，只改 renderApi 一个键。不用 games:update：
       * 那个接口要整份表单（缺 name 直接报错，字段补齐又可能把用户改过的名字、
       * 启动参数覆盖成默认值），为切一个开关冒这个风险不值得。
       */
      const game = state.games.find((item) => item.id === id);
      if (!game) break;
      const mode = String((element && element.dataset && element.dataset.mode) || 'default');
      if ((game.renderApi || 'default') === mode) break;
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
      break;
    }
    case 'start-server':
      // 服务器胶囊：切换 + 直接启动（快速进游戏，和下拉里的「只切换」区分开）
      await switchServerProfile(element.dataset.game, element.dataset.server, { launch: true });
      break;
    case 'open-nte-update': {
      /*
       * 异环本体正式更新：资源只有官方启动器下得动，我们只负责把官方启动页拉起来。
       * purpose='update' 让主进程：不自动点「预下载」（那是下一版）、也不点「开始游戏」，
       * 官方启动页自己会先检测并下载本体资源。
       */
      const game = state.games.find((item) => item.id === id);
      if (!game) break;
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
      break;
    }
    case 'open-nte-predownload': {
      /*
       * 异环本体预下载：资源只有官方启动器下得动（登录态换腾讯云 STS + PatcherXML0
       * 私有加密清单 + .sig 验签），我们只负责把官方启动页拉起来。
       *
       * purpose='predownload' 让主进程：不自动点「开始游戏」（那是直接进游戏）、
       * 不刷新最近游玩、也绝不杀掉已经开着的官方启动器 —— 用户可能正靠它下载。
       */
      const game = state.games.find((item) => item.id === id);
      if (!game) break;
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
      break;
    }
    case 'start-update-game': {
      // dock 主按钮的「更新游戏」：直接应用官方更新，完成/失败后按钮都会变回去。
      // 进度显示靠全局 onPredownloadProgress 订阅直接改按钮文字，不整页重绘。
      const game = state.games.find((item) => item.id === id);
      if (!game) break;
      /*
       * 只挡「这一款游戏自己」正在更新的情况，不再全局互斥。
       * 以前是 `if (state.gameUpdate)` 一个槽，终末地更新时方舟就点不动，
       * 提示「已经有更新在进行中了」—— 两款游戏其实互不相干。
       */
      if (typeof gameUpdateOf === 'function' && gameUpdateOf(game.id)) {
        toast(`${game.name} 正在更新，等它跑完再点`, 'info');
        break;
      }
      const server = (game.servers || []).find((item) => item.active) || (game.servers || [])[0];
      if (!server) break;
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
      break;
    }
    case 'bg-cycle':
    case 'bg-pin': {
      const game =
        state.games.find((item) => item.id === state.startGameId) ||
        state.games.find((item) => item.installed) ||
        state.games[0];
      if (!game) break;
      const cands = bgCandidatesFor(game);
      if (cands.length < 2) break;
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
      break;
    }
    case 'toggle-bg-panel': {
      // 只切 DOM、不重绘：重绘会重建 <video>，会先闪一下静态图
      const panel = document.querySelector('#start-bg-panel');
      if (!panel) break;
      const open = panel.hidden;
      panel.hidden = !open;
      state.bgPanelOpen = open;
      document.querySelector('.start-video-tools')?.classList.toggle('is-open', open);
      element?.setAttribute('aria-expanded', open ? 'true' : 'false');
      break;
    }
    case 'refresh-start-art': {
      /*
       * 手动重抓启动页动态背景。自动预取只在启动后跑（失败最多补三次），
       * 网络恢复后用户没办法自己触发；清过背景缓存的人也会看到「只有静态图」。
       * 这里按当前游戏单独抓一次，成功后主进程会 pushState 重绘。
       */
      const game =
        state.games.find((item) => item.id === state.startGameId) ||
        state.games.find((item) => item.installed) ||
        state.games[0];
      if (!game) break;
      if (!api.refreshStartArt) {
        toast('当前版本不支持重新获取动态背景', 'info');
        break;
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
      break;
    }
    case 'start-server-menu': {
      /*
       * 面板开合只切 DOM 类名，不再整页重绘：
       * 之前每展开一次就重建 .start-art，<video> 从零加载，
       * 于是先闪一下静态版本图，看起来像重新打开启动页。
       */
      const dock = document.querySelector('.start-dock');
      if (!dock) break;
      const screen = document.querySelector('.start-screen');
      const next = !dock.classList.contains('is-menu-open');
      state.startServerMenu = next;
      dock.classList.toggle('is-menu-open', next);
      screen?.classList.toggle('dock-open', next);
      dock
        .querySelector('.start-server-pick')
        ?.setAttribute('aria-expanded', next ? 'true' : 'false');
      break;
    }
    case 'start-server-pick':
      // 下拉里点服务器 = 只切换（启动交给「开始游戏」，比「切完顺手把游戏拉起来」清楚）
      await switchServerProfile(element.dataset.game, element.dataset.server, { launch: false });
      break;
    case 'start-server-setup':
      // 这个服还没装好：先问「怎么补上」，别直接把人扔进一个几十分钟的安装
      closeStartServerMenu();
      openServerSetupDialog(element.dataset.game, element.dataset.server);
      break;
    case 'start-server-guide':
      // 从管理面板进来的：关掉说明卡后回到管理面板
      openServerSwitchGuide({ returnToManager: element.dataset.game || '' });
      break;
    case 'start-server-manage':
      closeStartServerMenu();
      openStartServerManager(element.dataset.game);
      break;
    case 'export-start-video': {
      const game = state.games.find((item) => item.id === (state.startGameId || ''));
      const target = game || state.games.find((item) => item.backgroundVideo);
      if (!target) {
        toast('这个游戏还没有动态背景', 'info');
        break;
      }
      const label = element.querySelector('span');
      const originalLabel = label ? label.textContent : '';
      if (label) label.textContent = '保存中…';
      element.disabled = true;
      try {
        const result = await api.exportStartVideo(target.id);
        if (!result || result.cancelled) break;
        toast(`动图已保存（${fmtBytes(result.bytes || 0)}）`, 'success');
      } catch (error) {
        toast(humanError(error), 'error');
      } finally {
        if (label) label.textContent = originalLabel || '保存动图';
        element.disabled = false;
      }
      break;
    }
    case 'toggle-start-video': {
      const video = liveStartVideo();
      if (!video) break;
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
      break;
    }
    case 'start-server-done':
      closeModal();
      break;
    case 'start-detect': {
      // 从启动页进来时先收起菜单：检测完页面会重绘，菜单留着会挡住新的服务器列表
      closeStartServerMenu();
      const result = await api.games.detect(element.dataset.game || undefined);
      if (result.ok) toast('检测完成，服务器路径已更新', 'success');
      else toast(result.error || '没有检测到新的客户端', 'info');
      break;
    }
    case 'start-link': {
      const gameId = element.dataset.game;
      if (!gameId) break;
      closeStartServerMenu();
      openLinkModal(gameId);
      break;
    }
    case 'wegame-convert': {
      // 鸣潮 WeGame 版转换：
      // 把官方启动器版客户端硬链接进 WeGame 的 downloading\2002137\，
      // 之后在 WeGame 里点「继续下载」补齐渠道件（TPS 登录件那 <1GB）即可启动。
      // 这条链路只写 WeGame 自己的目录，绝不碰官方版本体。
      closeStartServerMenu();
      openWeGameConvertModal(element.dataset.game);
      break;
    }
    case 'back-home':
      navigate('home');
      break;
    /* 启动页唤出原生侧栏：窗口态把窗口向左外扩一块放它，扩不出去就浮在上面 */
    case 'toggle-start-nav':
      /*
       * 以画面为准：只要抽屉现在看起来是开的，这颗键就是「收起」。
       * 不用 state.startNavOpen —— 一旦状态和画面错位，按状态取反会变成再开一次，
       * 表现就是「点箭头没反应」。
       */
      setStartNavOpen(!document.body.classList.contains('start-nav-open')).catch(() => {});
      break;
    case 'close-start-nav':
      setStartNavOpen(false).catch(() => {});
      break;
    /* 主页 hero「启动页」按钮升级：直接回到该游戏的启动页 */
    case 'continue-game':
      state.startGameId = id;
      navigate('start');
      break;
    case 'minimize-window':
      await api.minimizeWindow();
      break;
    case 'window-minimize':
      await api.minimizeWindow();
      break;
    case 'window-maximize':
      // 侧栏外扩着时最大化：先把窗口收回原宽，否则还原窗口会多留一条侧栏的宽度
      if (state.startNavExpanded) await setStartNavOpen(false, { instant: true }).catch(() => {});
      await api.toggleMaximize();
      break;
    case 'window-close':
      await api.closeWindow();
      break;
    case 'scroll-library': {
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
      break;
    }
    case 'add-game':
      openGameModal();
      break;
    case 'create-desktop-shortcut': {
      try {
        const result = await api.createDesktopShortcut();
        toast(result.existed ? '桌面快捷方式已更新' : '桌面快捷方式已创建', 'success');
      } catch (error) {
        toast(`创建快捷方式失败：${error.message}`, 'error');
      }
      break;
    }
    case 'edit-game':
      openGameModal(id);
      break;
    case 'detect-game': {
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
      break;
    }
    // 启动页「下载游戏」：打开一键下载弹窗（渠道 / 目录 / 空间预估 / 进度）
    case 'download-game':
      closeStartServerMenu();
      openGameDownloadModal(id);
      break;
    // 启动页「路径选择」：复用服务器编辑弹窗，给当前（或第一个）服务器指启动程序
    case 'start-pick-path': {
      const game = state.games.find((item) => item.id === id);
      const servers = (game && game.servers) || [];
      const server = servers.find((item) => item.id === game.activeServerId) || servers[0];
      if (!game || !server) break;
      closeStartServerMenu();
      openServerModal(game.id, server.id);
      break;
    }
    case 'detect-all': {
      const result = await api.games.detect();
      if (result.ok) {
        toast(`检测完成，${result.updated.length} 个游戏已就绪`, 'success');
      } else if (typeof openDeepScanPicker === 'function') {
        // 一个都没扫到时，用全盘扫描兜底，弹出选择界面
        openDeepScanPicker();
      } else {
        toast(result.error, 'info');
      }
      break;
    }
    case 'sync-official': {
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
      break;
    }
    case 'open-gacha-token': {
      if (typeof openGachaTokenModal === 'function') openGachaTokenModal();
      else toast('这个版本没有带上抽卡账号模块', 'info');
      break;
    }
    case 'open-account-center': {
      if (typeof openAccountCenter === 'function') openAccountCenter();
      else navigate('settings');
      break;
    }
    case 'gacha-source': {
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
      break;
    }
    case 'sync-gacha':
      /*
       * 点「同步」弹四项菜单（SToken / 网页缓存 / 全量 / 增量），按当前页面
       * 选中的游戏取数，不再弹旧的下拉选游戏弹窗。四项的函数、样式、后端
       * options 早已齐备，以前只是没接过来。
       */
      openGachaSyncMenu();
      break;
    case 'import-gacha':
      openGachaImportModal();
      break;
    case 'gacha-stoken': {
      // SToken 登录入口已收进左下角「账号中心」浮层：
      // 不再往抽卡页底部挂那个默认收起的折叠面板（用户明确说它很糟）。
      // gachaStokenCtx.panel 始终为 null，chrome.js 的 gachaStokenRestore() 会直接 return，
      // 因此 C 自研的 gachaStoken* 系列虽留在文件里，不会再被挂载出来。
      if (typeof openAccountCenter === 'function') openAccountCenter();
      else navigate('settings');
      break;
    }
    case 'nte-folder': {
      try {
        const dir = await api.gacha.nteFolder();
        toast(`导出目录：${dir}`, 'info');
      } catch (error) {
        toast(error.message || '打不开导出目录', 'error');
      }
      break;
    }
    case 'nte-refresh': {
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
      break;
    }
    case 'nte-capture': {
      if (state.nteCapture?.running) {
        toast('正在抓取中，请先在游戏里打开抽卡记录', 'info');
        break;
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
      break;
    }
    case 'nte-capture-stop': {
      try {
        const result = await api.gacha.nteCaptureStop();
        state.nteCapture = { running: false, phase: 'stopped', message: result?.message || '' };
        renderNteCapture();
        toast(result?.stopped ? '已结束抓取' : result?.message || '抓取已结束', 'info');
      } catch (error) {
        toast(error.message || '结束抓取失败', 'error');
      }
      break;
    }
    case 'nte-capture-auto-page': {
      state.nteAutoPage = !(state.nteAutoPage !== false);
      try {
        localStorage.setItem('vela:nte-auto-page', state.nteAutoPage ? '1' : '0');
      } catch {
        /* ignore */
      }
      render();
      break;
    }
    case 'refresh-gacha':
      await loadGacha(true);
      break;
    case 'refresh-gacha-meta': {
      toast('正在从官网拉取最新角色与武器图鉴…', 'info');
      try {
        await api.gacha.refreshMeta();
        await loadGacha(true);
        toast('图鉴已更新，新版本角色会自动出现在列表里', 'success');
      } catch (error) {
        toast(`图鉴更新失败：${error.message}`, 'error');
      }
      break;
    }
    case 'gacha-expired-dismiss': {
      // 「知道了」只是用户不想再看到横幅；下次自动同步再失败还会重新挂上
      state.gachaLinkExpired = null;
      render({ preserveScroll: true });
      break;
    }
    case 'gacha-game':
      state.gachaGameKey = element.dataset.value;
      state.gachaUid = '';
      state.gachaScope = 'all';
      gachaEnsureSelection();
      render({ preserveScroll: true });
      break;
    case 'gacha-scope':
      state.gachaScope = element.dataset.value || 'all';
      render({ preserveScroll: true });
      break;
    case 'gacha-pool-tab': {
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
      break;
    }
    case 'gacha-pool-more': {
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
      if (!scroller) break;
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
      break;
    }
    case 'choose-gacha-db': {
      const dbPath = await api.gacha.pickDatabase();
      if (dbPath) {
        state.gacha = null;
        await loadGacha(true);
      }
      break;
    }
    case 'add-server':
      openServerModal(element.dataset.game);
      break;
    case 'edit-server':
      openServerModal(element.dataset.game, element.dataset.server);
      break;
    case 'rebuild-server': {
      const game = state.games.find((item) => item.id === element.dataset.game);
      const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
      if (!game || !server) break;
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
      break;
    }
    /**
     * 同一游戏里，除了自己之外，还有没有别的渠道客户端（文件真的还在）可当硬链接基础。
     *
     * 这里必须用 exists 而不是「path 字符串非空」：B服 的目录被删掉之后
     * path 还留在配置里，按老写法会以为还有个可用基础，于是官服点「重建」
     * 直接进硬链接生成 —— 用户看到的就是「我明明有官服，怎么还让我重建」。
     */
    function hasOtherInstalledServer(game, server) {
      return (game.servers || []).some(
        (item) => item.id !== server.id && item.exists && item.channel !== server.channel
      );
    }
    case 'activate-server':
      // 服务器行上的「切换」= 只换服（切完按钮会变成「启动」）。以前这里点一下
      // 游戏自己就起来了，而启动页下拉里点同一行只切换，两处手感对不上。
      await switchServerProfile(element.dataset.game, element.dataset.server, { launch: false });
      break;
    case 'open-server-setup':
      // 卡片上的「生成 / 重新生成独立运行时」小按钮：和「重建」同一个面板，
      // 只是入口不同（终末地渠道专属，图标是链接）。
      openServerSetupDialog(element.dataset.game, element.dataset.server);
      break;
    case 'prepare-endfield': {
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
      break;
    }
    case 'prepare-sophon':
      openSophonModal(element.dataset.game, element.dataset.server, 'prepare');
      break;
    case 'update-sophon':
      openSophonModal(element.dataset.game, element.dataset.server, 'update');
      break;
    /* ── 预下载 ───────────────────────────────────────────────── */
    case 'open-predownload': {
      const game = state.games.find((item) => item.id === id);
      const server = game && (game.servers || []).find((item) => item.id === game.activeServerId);
      if (!game || !server) {
        toast('这个游戏还没有可用的服务器', 'info');
        break;
      }
      openPredownloadModal(game.id, server.id);
      break;
    }
    case 'predownload-open':
      openPredownloadModal(element.dataset.game, element.dataset.server);
      break;
    case 'predownload-check':
      await runPredownloadCheck(element.dataset.game, element.dataset.server);
      break;
    case 'predownload-clear': {
      const gameId = element.dataset.game;
      const serverId = element.dataset.server;
      const game = state.games.find((item) => item.id === gameId);
      const server = game && (game.servers || []).find((item) => item.id === serverId);
      if (!game || !server) break;
      const ok = await confirmDialog({
        title: '清除预下载内容',
        message: `会删掉「${server.name}」已经下好的预下载内容（${predownloadSizeText(predownloadInfo(server)) || '预下载目录'}），游戏文件不受影响。清掉后要重新下载。`,
        confirmText: '清除',
        danger: true,
      });
      if (!ok) break;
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
      break;
    }
    /*
     * 单个服务器覆盖「剧情分类资源包」。
     * 就地切开关（paintSwitch）而不是整页重绘：重绘出的按钮一出生就是终态，
     * 滑块没有起点，看着就像点了没反应。
     */
    case 'toggle-pd-story': {
      const gameId = element.dataset.game;
      const serverId = element.dataset.server;
      const game = state.games.find((item) => item.id === gameId);
      const server = game && (game.servers || []).find((item) => item.id === serverId);
      if (!game || !server) break;
      const override = storyOverride(server);
      const on = override === null ? state.settings.includeStoryResources === true : override;
      const next = !on;
      paintSwitch(element, next);
      try {
        await predownloadApi().setStoryResources({ gameId, serverId, enabled: next });
      } catch (error) {
        paintSwitch(element, on);
        toast(humanError(error), 'error');
        break;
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
      break;
    }
    case 'reset-pd-story': {
      const gameId = element.dataset.game;
      const serverId = element.dataset.server;
      try {
        await predownloadApi().setStoryResources({ gameId, serverId, enabled: null });
        toast('已改回跟随全局设置', 'info');
      } catch (error) {
        toast(humanError(error), 'error');
        break;
      }
      // 点的是按钮不是开关，这里整块重建没问题；重建后开关落在终态，下次点仍有动画
      if (pdModalStoryRepaint) pdModalStoryRepaint();
      if (pdModalRepaint) pdModalRepaint();
      break;
    }
    /*
     * 异环官服 / B服：切到 B服之前必须弹一次确认，把流程四步原样摆出来，不默默切。
     */
    case 'nte-set-channel': {
      const gameId = element.dataset.game;
      const serverId = element.dataset.server;
      const channel = element.dataset.channel || 'official';
      const game = state.games.find((item) => item.id === gameId);
      const server = game && (game.servers || []).find((item) => item.id === serverId);
      if (!server) break;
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
      break;
    }
    case 'focus-task': {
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
      break;
    }
    case 'focus-sophon': {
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
          break;
        }
        if (restoreTaskModal()) break;
        if (sophonUi && typeof sophonUi.restore === 'function') sophonUi.restore();
        break;
      }
      const job = sophonJobs.find((item) => item.id === jobId);
      if (!job) break;
      // 启动器自更新：把「发现新版本」那个弹窗重新立起来，进度条就在里面
      if (job.mode === 'launcher') {
        if (state.update) openUpdateModal({ ...state.update, percent: state.update.percent || 0 });
        else toast('启动器正在后台更新，进度看任务条上这一行', 'info');
        break;
      }
      if (job.status === 'queued') {
        toast(`「${job.serverName}」还在排队，前面的任务结束后会自动开始`, 'info');
        break;
      }
      if (job.status === 'starting' || job.status === 'running') {
        // 收起来过：原样挂回去（进度条、阶段条、监听都还在）
        if (restoreTaskModal()) break;
        // 没收起说明弹窗就在眼前；真找不到 DOM 才提示一句
        if (!document.querySelector('#sophon-progress, #dl-stages')) {
          toast('任务正在后台进行，先看任务条上的进度', 'info');
        }
        break;
      }
      // 结束态：重新打开这个界面，让用户还能回来看结果或再操作一次
      if (sophonJobs.some((item) => ['starting', 'running'].includes(item.status))) {
        toast('还有任务在跑，等它结束再打开这个界面', 'info');
        break;
      }
      // 下载任务走下载界面，硬链接 / 更新走硬链接界面，别把两种界面串了
      if (job.mode === 'download') openGameDownloadModal(job.gameId);
      else openSophonModal(job.gameId, job.serverId, job.mode);
      break;
    }
    case 'dismiss-sophon-job': {
      const jobId = element.dataset.id;
      sophonJobs = sophonJobs.filter((item) => item.id !== jobId);
      renderTaskDock();
      break;
    }
    case 'restore-sophon':
      if (!restoreTaskModal() && sophonUi) sophonUi.restore();
      break;
    case 'cancel-sophon-dock': {
      if (sophonUi) {
        sophonUi.cancel();
        break;
      }
      /*
       * 弹窗还开在前台时 sophonUi 是空的，以前点任务条上的 ✕ 完全没反应。
       * 这里兜底：直接按 jobId 取消，并把这一条收进「已停止」。
       */
      const jobId = element.dataset.id;
      const job = sophonJobs.find((item) => item.id === jobId);
      if (!job) break;
      api.servers.cancelSophon(jobId).catch(() => {});
      job.status = 'cancelled';
      pruneSophonHistory();
      renderTaskDock();
      toast('已停止任务', 'info');
      break;
    }
    case 'remove-sophon-queue': {
      const queueId = element.dataset.id;
      sophonJobs = sophonJobs.filter((job) => job.id !== queueId);
      renderTaskDock();
      toast('已移出硬链接队列', 'info');
      break;
    }
    case 'clear-server-path': {
      const game = state.games.find((item) => item.id === element.dataset.game);
      const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
      if (!game || !server) break;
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
      break;
    }
    case 'remove-server': {
      const game = state.games.find((item) => item.id === element.dataset.game);
      const server = game && (game.servers || []).find((item) => item.id === element.dataset.server);
      if (!server) break;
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
      break;
    }
    case 'uninstall-server': {
      const game = state.games.find((item) => item.id === element.dataset.game);
      const server =
        game && (game.servers || []).find((item) => item.id === element.dataset.server);
      if (!game || !server) break;
      // 老版本主进程没有这两个方法：这里先拦住，别让它变成一句看不懂的英文报错
      if (typeof api.servers?.uninstall !== 'function') {
        toast('启动器本体和界面版本不一致，重启一次启动器再试', 'error');
        break;
      }
      // 游戏开着的时候文件被占着，问了也白问：先给一句能照着做的话
      if (game.running) {
        toast('游戏正在运行，先关掉游戏再卸载客户端', 'error');
        break;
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
        break;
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
          break;
        }
        toast(plan?.reason || '这个服务器暂时不能卸载', 'error');
        break;
      }
      if (plan.running) {
        toast('游戏还开着，先关掉游戏再卸载', 'error');
        break;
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
      if (!choice) break;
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
          break;
        }
        result = await runUninstall(true);
      }
      if (!result?.ok) {
        toast(result?.reason || '卸载没成功', 'error');
        break;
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
      break;
    }
    case 'open-server-folder':
      await api.servers.openFolder({
        gameId: element.dataset.game,
        serverId: element.dataset.server,
      });
      break;
    case 'link-servers':
      openLinkModal(element.dataset.game);
      break;
    case 'toggle-fav':
      await toggleFavorite(id);
      break;
    case 'duo-game': {
      // 左卡（游戏快启）：直接开「最近在玩」那一场
      const target = state.games.find((item) => item.id === element.dataset.game);
      if (!target) {
        toast('还没有开场记录，先在游戏库里挑一个吧', 'info');
        navigate('home');
        break;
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
      break;
    }
    case 'duo-song':
      // 右卡（音乐遥控）：去点歌台
      navigate('song');
      break;
    case 'duo-toggle':
      // 右卡上的播放/暂停键：点击落在键上，不会再冒泡去开点歌台
      playCurrentSong(true);
      break;
    case 'duo-next':
    case 'duo-prev': {
      // 右卡上的上一首/下一首：复用点歌台的切歌逻辑，但不整页重绘
      if (!state.songs.length) break;
      const forward = action === 'duo-next';
      const options = { skipRender: state.route !== 'song' };
      if (forward && state.playMode === 'shuffle') {
        await playSongAt(randomSongIndex(), options);
        break;
      }
      const step = forward ? 1 : -1;
      const next = (state.songIndex + step + state.songs.length) % state.songs.length;
      await playSongAt(next, options);
      break;
    }
    case 'launch-game': {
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
      break;
    }
    case 'stop-game': {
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
      break;
    }
    case 'delete-game': {
      const game = state.games.find((g) => g.id === id);
      if (!game) break;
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
      break;
    }
    case 'clear-demo': {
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
      break;
    }
    case 'set-filter':
      state.filter = element.dataset.value || 'all';
      render({ preserveScroll: true });
      break;
    case 'clear-search':
      state.search = '';
      render({ preserveScroll: true });
      break;
    case 'clear-filters':
      state.filter = 'all';
      state.search = '';
      state.sort = 'recent';
      render({ preserveScroll: true });
      break;
    case 'add-download':
      openDownloadModal();
      break;
    case 'pause-download':
      await api.downloads.pause(id);
      break;
    case 'pause-all-downloads':
      await Promise.all(
        state.downloads
          .filter((item) => item.status === 'downloading' || item.status === 'queued')
          .map((item) => api.downloads.pause(item.id))
      );
      toast('已暂停当前下载', 'info');
      break;
    case 'resume-all-downloads':
      await Promise.all(
        state.downloads
          .filter((item) => item.status === 'paused' || item.status === 'error')
          .map((item) => api.downloads.resume(item.id))
      );
      toast('已继续暂停的下载', 'info');
      break;
    case 'resume-download':
      await api.downloads.resume(id);
      break;
    case 'cancel-download': {
      const ok = await confirmDialog({
        title: '取消下载',
        message: '已经下载的片段会被清理，确定要取消吗？',
        confirmText: '取消下载',
        danger: true,
      });
      if (ok) await api.downloads.cancel(id);
      break;
    }
    case 'remove-download':
      await api.downloads.remove(id);
      break;
    case 'open-download':
      await api.downloads.open(id);
      break;
    case 'open-download-folder':
      if (id) await api.downloads.openFolder(id);
      else await api.openDownloadFolder();
      break;
    case 'toggle-quick':
      quickOpen = !quickOpen;
      if (!quickOpen && state.settings.quickPanelPinned) {
        await api.updateSettings({ quickPanelPinned: false });
      }
      renderQuickPanel();
      break;
    case 'toggle-quick-pin': {
      const pinned = !(state.settings.quickPanelPinned === true);
      state.settings.quickPanelPinned = pinned;
      quickOpen = pinned ? true : quickOpen;
      await api.updateSettings({ quickPanelPinned: pinned });
      renderQuickPanel();
      break;
    }
    case 'quick-launch': {
      // 快捷面板的语义是「一键进游戏」：切换 + 启动，走和别处同一条切换流程
      const gameId = element.dataset.game;
      const serverId = element.dataset.server;
      const switched = await switchServerProfile(gameId, serverId, { launch: true });
      // 用户在确认框里点了取消：面板留着，让他接着选
      if (!switched.cancelled && !state.settings.quickPanelPinned) quickOpen = false;
      renderQuickPanel();
      break;
    }
    case 'toggle-sidebar': {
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
        break;
      }
      /*
       * 启动页、抽屉关着：这颗 chevron 的含义是「展开大侧栏」。
       * 之前这里直接落到下面的全局分支，变成把小侧栏再收一格 ——
       * 大侧栏永远出不来。启动页没有「收成 72px 图标条」这个语义，
       * 开关都归抽屉管。
       */
      if (state.route === 'start') {
        setStartNavOpen(true).catch(() => {});
        break;
      }
      const collapsed = !(state.settings.sidebarCollapsed === true);
      state.settings.sidebarCollapsed = collapsed;
      applySettings();
      updateChrome();
      repositionDockedMini();
      await api.updateSettings({ sidebarCollapsed: collapsed });
      break;
    }
    case 'open-data-folder':
      await api.openDataFolder();
      break;
    /* 启动器设置导出 / 导入：备份一份 launcher-data.json，或读回合并 */
    case 'export-settings': {
      const result = await api.exportSettings().catch((error) => ({ ok: false, error: error.message }));
      if (result?.cancelled) break;
      if (!result?.ok) {
        toast(result?.error || '导出失败', 'error');
        break;
      }
      toast('设置已导出', 'success');
      break;
    }
    case 'import-settings': {
      const confirmed = await confirmDialog({
        title: '导入启动器设置',
        message: '会从选中的 JSON 文件读回设置，按字段合并到当前配置（本地已有的键不会被覆盖）。\n\n现在开始？',
        confirmText: '导入',
      });
      if (!confirmed) break;
      const result = await api.importSettings().catch((error) => ({ ok: false, error: error.message }));
      if (result?.cancelled) break;
      if (!result?.ok) {
        toast(result?.error || '导入失败', 'error');
        break;
      }
      // 某些键影响界面（主题 / 缩放 / 托盘等）：跟主进程核对一次再全量重绘
      await api.getState().then(onState);
      toast('设置已导入', 'success');
      break;
    }
    /*
     * 「查看日志 / 打开文件」这两个按钮以前完全没有处理分支——
     * markup 里写了 data-action，switch 里没有 case，点下去一点反应都没有，
     * 而设置项文案还写着「把这里的日志发回来就能定位」，等于承诺了一个不存在的功能。
     * 主进程侧 app:open-update-log / app:read-update-log 早就写好了，缺的只是这一层接线。
     */
    case 'open-update-log':
      await api.openUpdateLog();
      break;
    case 'view-update-log': {
      let payload = null;
      try {
        payload = await api.readUpdateLog();
      } catch (error) {
        toast(`读取更新日志失败：${humanError(error)}`, 'error');
        break;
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
      break;
    }
    /*
     * 报错日志（设置页「社区」分组）。
     *
     * 和上面「更新日志」不是一回事：更新日志来自自更新流程，
     * 这里读的是 launch.log / crash.log —— 用户报「闪退 / 卡死 / 没反应」时要的那份现场。
     * 主进程用 showItemInFolder 定位并选中文件，同目录的 crash.log 一眼可见。
     */
    case 'open-error-log': {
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
      break;
    }
    case 'copy-error-log': {
      let payload = null;
      try {
        payload = await api.readErrorLog(element.dataset.logName || '');
      } catch (error) {
        toast(`读取日志失败：${humanError(error)}`, 'error');
        break;
      }
      if (!payload || payload.ok === false) {
        toast((payload && payload.error) || '读取日志失败', 'error');
        break;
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
      break;
    }
    case 'check-update': {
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
      break;
    }
    case 'apply-update': {
      const info = state.update || {};
      const ok = await confirmDialog({
        title: `更新到 v${info.latest || ''}`,
        message: '会关闭启动器、用更新包覆盖程序文件，然后自动重新打开。\n\n游戏、账号、抽卡记录、歌单和设置都在数据目录里，不会被覆盖。',
        confirmText: '开始更新',
      });
      if (!ok) break;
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
      sophonJobs = sophonJobs.filter((item) => item.mode !== 'launcher');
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
        sophonJobs = sophonJobs.filter((item) => item !== updateJob);
        renderTaskDock();
      }
      break;
    }
    case 'save-proxy-rules': {
      const input = document.querySelector('#proxy-rules');
      const raw = (input ? input.value : '').trim();
      // 前端先挡一道，免得用户填完发现「保存了但没生效」
      if (raw && !/^(https?|socks5h?):\/\/[^\s/]+/i.test(raw)) {
        toast('地址要以 http:// 、https:// 或 socks5:// 开头', 'error');
        break;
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
      break;
    }

    case 'import-system-proxy': {
      try {
        const info = await api.proxy.system();
        if (!info || !info.ok) {
          toast((info && info.detail) || '读不到系统代理', 'error');
          break;
        }
        if (!info.rules) {
          toast('系统当前是直连，没有可以导入的代理', 'info');
          break;
        }
        const input = document.querySelector('#proxy-rules');
        if (input) input.value = info.rules;
        // 只填不保存：万一读出来的是别的软件的代理，用户还得有机会改
        toast(`${info.detail}，已填进输入框，点「保存」生效`, 'success');
      } catch (error) {
        toast(`读取系统代理失败：${humanError(error)}`, 'error');
      }
      break;
    }

    case 'test-proxy': {
      const input = document.querySelector('#proxy-rules');
      const raw = (input ? input.value : '').trim();
      if (raw && !/^(https?|socks5h?):\/\/[^\s/]+/i.test(raw)) {
        toast('地址要以 http:// 、https:// 或 socks5:// 开头', 'error');
        break;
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
      break;
    }

    case 'export-diagnostics': {
      toast('正在收集诊断信息…', 'info');
      try {
        const result = await api.exportDiagnostics();
        if (!result || !result.ok) {
          toast(`导出失败：${(result && result.error) || '未知原因'}`, 'error');
          break;
        }
        const name = String(result.path || '').split(/[\\/]/).pop();
        toast(`已导出到桌面：${name}（含 ${result.requests || 0} 条网络记录）`, 'success');
      } catch (error) {
        toast(`导出失败：${humanError(error)}`, 'error');
      }
      break;
    }

    case 'save-update-source-mode': {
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
      break;
    }
    case 'save-update-source': {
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
      break;
    }
    case 'fill-gitcode-source': {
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
      break;
    }
    case 'fill-mirror-source': {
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
      break;
    }
    case 'rollback-update': {
      const backup = state.update && state.update.backup;
      const target = backup && backup.version ? `v${backup.version}` : '上一个版本';
      const ok = await confirmDialog({
        title: '回到上一个版本',
        message: `会把程序文件还原到升级前的 ${target}，游戏、账号、抽卡记录和设置都不受影响。还原完成后自动重启。`,
        confirmText: '还原并重启',
      });
      if (!ok) break;
      try {
        const result = await api.rollbackUpdate();
        if (result && result.ok) toast('正在还原并重启…', 'success');
        else toast((result && result.message) || '没有找到可回滚的备份', 'error');
      } catch (error) {
        toast(`回滚失败：${humanError(error)}`, 'error');
      }
      break;
    }
    case 'open-changelog': {
      navigate('news');
      break;
    }
    case 'open-changelog-file': {
      // 完整更新说明（更新说明.md，打包进来的那份）
      let text = '';
      try {
        text = await api.readChangelog();
      } catch (error) {
        toast(`读取更新说明失败：${humanError(error)}`, 'error');
        break;
      }
      if (!String(text || '').trim()) {
        toast('这个版本里没有带更新说明文件', 'error');
        break;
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
      break;
    }

    case 'pick-update-source': {
      try {
        const result = await api.pickUpdateSource();
        if (!result || result.cancelled) break;
        const status = result.status || {};
        toast(status.hasUpdate ? `发现新版本 v${status.latest}` : '更新源已设置', 'success');
        if (status.hasUpdate) openUpdateModal(status);
        render();
      } catch (error) {
        toast(`选择失败：${humanError(error)}`, 'error');
      }
      break;
    }
    case 'install-update': {
      const ok = await confirmDialog({
        title: '导入启动器更新包',
        message:
          '会关闭启动器，用 ZIP 中的文件覆盖程序目录，然后重新打开。\n\n游戏、账号、设置和封面数据保存在独立的数据目录，不会被覆盖。',
        confirmText: '覆盖并重启',
      });
      if (!ok) break;
      try {
        const result = await api.installUpdate();
        if (result?.ok) toast('正在覆盖更新，启动器即将重新打开…', 'success');
      } catch (error) {
        toast(`更新失败：${error.message}`, 'error');
      }
      break;
    }
    case 'relaunch-admin': {
      const ok = await confirmDialog({
        title: '以管理员身份重启',
        message: 'Windows 会弹出 UAC 确认。重启后当前页面会关闭，请重新打开启动器。',
        confirmText: '重启',
      });
      if (ok) {
        const result = await api.relaunchAdmin();
        if (!result.ok) toast(result.error, 'error');
      }
      break;
    }
    case 'change-download-dir': {
      const dir = await api.pick.directory();
      if (dir) {
        await api.updateSettings({ downloadDir: dir });
        toast('下载文件夹已更新', 'success');
      }
      break;
    }
    case 'update-endfield-packs': {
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
      break;
    }
    case 'update-endfield-packs-all': {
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
      break;
    }
    case 'update-arknights-packs': {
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
      break;
    }
    case 'update-arknights-game': {
      const game = (state.games || []).find((item) => item.builtinKey === 'arknights');
      const server = game?.servers.find((item) => item.active);
      if (!game || !server?.exists) {
        toast('先配置明日方舟客户端路径', 'error');
        break;
      }
      const isYostar = ['global-en', 'global-jp', 'global-kr'].includes(server.channel);
      const ok = await confirmDialog({
        title: '更新明日方舟游戏本体',
        message: isYostar
          ? `将从 Yostar 官方接口按 CRC64 清单逐文件校验，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n更新期间请勿启动游戏。`
          : `将从官方接口对比完整游戏清单，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n首次对比可能读取大量文件，更新期间请勿启动游戏。`,
        confirmText: '开始更新',
      });
      if (!ok) break;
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
      break;
    }
    case 'nte-open-launcher': {
      try {
        await api.neverness.openLauncher();
        toast('官方启动器已打开，游戏本体更新交给它处理', 'success');
      } catch (error) {
        toast(humanError(error), 'error');
      }
      break;
    }
    case 'repair-endfield-game': {
      const game = (state.games || []).find((item) => item.builtinKey === 'endfield');
      await repairGameFlow(game);
      break;
    }
    case 'repair-arknights-game': {
      const game = (state.games || []).find((item) => item.builtinKey === 'arknights');
      await repairGameFlow(game);
      break;
    }
    case 'repair-game': {
      const game = (state.games || []).find((item) => item.id === (element?.dataset?.game || id));
      await repairGameFlow(game, element?.dataset?.server);
      break;
    }
    case 'release-endfield-packs':
      await releaseChannelPacks('endfield');
      break;
    case 'release-arknights-packs':
      await releaseChannelPacks('arknights');
      break;
    /* 设置页把两行合并成一行之后，一个「释放」按钮管两个游戏 */
    case 'release-channel-packs':
      await releaseChannelPacks('all');
      break;
    /* ── 文件管理：分类占用与清理 ──────────────────────────────────── */
    case 'refresh-storage':
      storageUsage = null;
      refreshStorageUsage(true);
      break;
    case 'clean-storage':
      await cleanStorageGroup(element?.dataset?.id || '');
      break;
    case 'clean-storage-all':
      await cleanStorageGroup('all');
      break;
    /* ── 音乐缓存：清空 / 打开目录 ────────────────────────────────── */
    case 'music-cache-clear': {
      const ok = await confirmDialog({
        title: '清空音乐缓存',
        message: '会删掉本机已经缓存的全部音频文件。不影响账号、设置和抽卡记录；下次播放这些歌会重新下载一次。',
        confirmText: '清空',
      });
      if (!ok) break;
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
      break;
    }
    case 'music-cache-open':
      await api.musicCacheOpen().catch((error) => toast(`打开失败：${error.message}`, 'error'));
      break;
    /* ── 抽卡记录云备份 ──────────────────────────────────────────── */
    /*
     * 开关只管「开不开」，但会顺手把表单里已经改过的地址 / 账号 / 密码一起存掉：
     * 用户很自然的顺序是先填地址再开开关，只存 enabled 的话
     * 紧接着的那次重绘会把刚打的字清空。
     */
    case 'toggle-gacha-backup': {
      const next = !gachaBackupState().enabled;
      const result = await api.gacha.backupSave({ ...(gachaBackupFormPatch() || {}), enabled: next });
      if (!result || result.ok === false) {
        toast(result?.error || '保存失败', 'error');
        break;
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
      break;
    }
    /* 点预设只改输入框，不落盘：等用户点「保存」才算数 */
    case 'gacha-backup-preset': {
      const key = element?.dataset?.value || 'custom';
      const preset = GACHA_BACKUP_PRESETS.find(([id]) => id === key);
      if (!preset) break;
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
      break;
    }
    case 'save-gacha-backup': {
      const form = gachaBackupFormPatch();
      if (!form) break;
      if (!form.url) {
        toast('先把网盘地址填上', 'error');
        break;
      }
      if (!form.username) {
        toast('网盘账号也要填', 'error');
        break;
      }
      if (!form.password && !gachaBackupState().hasPassword) {
        toast('应用密码还没填，备份跑不起来', 'error');
        break;
      }
      const result = await api.gacha.backupSave(form);
      if (!result || result.ok === false) {
        toast(result?.error || '保存失败', 'error');
        break;
      }
      state.gachaBackup = result.backup;
      toast('已保存', 'success');
      render({ preserveScroll: true });
      break;
    }
    case 'test-gacha-backup': {
      const form = gachaBackupFormPatch();
      if (!form) break;
      // 先存再测：不然测的是上一次的旧地址，用户改完地址会以为没生效
      const saved = await api.gacha.backupSave(form).catch(() => null);
      if (saved?.backup) state.gachaBackup = saved.backup;
      if (saved && saved.ok === false) {
        toast(saved.error || '保存失败', 'error');
        break;
      }
      toast('正在连网盘…', 'info');
      const result = await api.gacha.backupTest().catch((error) => ({ ok: false, error: error.message }));
      if (result?.ok) toast(result.text || '连接正常', 'success');
      else toast(result?.error || '连不上网盘', 'error');
      render({ preserveScroll: true });
      break;
    }
    case 'gacha-backup-restore': {
      const confirmed = await confirmDialog({
        title: '从云端恢复抽卡记录',
        message:
          '会拉云端最新一份备份，按记录 Id 去重合并进本地。只增不删，现在电脑上的记录一条都不会被覆盖。\n\n现在开始？',
        confirmText: '开始恢复',
      });
      if (!confirmed) break;
      const result = await api.gacha.backupRestore('').catch((error) => ({ ok: false, error: error.message }));
      if (!result?.ok) {
        toast(result?.error || '恢复失败', 'error');
        break;
      }
      // 抽卡页下次进去会自己重新加载（和导入后同一套机制）
      state.gacha = null;
      toast(result.text || '已从云端恢复', 'success');
      render({ preserveScroll: true });
      break;
    }
    case 'gacha-backup-now': {
      const state2 = gachaBackupState();
      if (!state2.enabled) {
        toast('先把云备份开关打开', 'error');
        break;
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
      break;
    }
    /* ── 渠道包管理窗口里的单渠道动作 ──────────────────────────────── */
    case 'channel-pack-download': {
      const game = element?.dataset?.game || '';
      const channel = element?.dataset?.channel || '';
      try {
        await api.endfield.packDownload({ game, channel });
        toast('渠道包已就绪', 'success');
      } catch (error) {
        toast(`渠道包下载失败：${error.message}`, 'error');
      }
      await refreshChannelPackManager();
      break;
    }
    case 'channel-pack-release': {
      const directory = element?.dataset?.directory || '';
      const label = element?.dataset?.label || directory;
      const ok = await confirmDialog({
        title: `释放${label}渠道包`,
        message:
          '只删这一个渠道包，其他渠道不受影响。\n\n' +
          '之后切到这个服时会重新问你要不要下；直接点「启动」不会问，所以释放后第一次还是走切服补回来。',
        confirmText: '释放',
      });
      if (!ok) break;
      try {
        const result = await api.endfield.deletePacks({ directories: [directory] });
        toast(`已释放 ${packBytesText(result.freed)}`, 'success');
      } catch (error) {
        toast(`释放失败：${error.message}`, 'error');
      }
      await refreshChannelPackManager();
      break;
    }
    case 'channel-pack-download-all': {
      toast('正在下载全部渠道包…', 'info');
      try {
        await api.endfield.updateOfficial({ all: true });
        await api.endfield.updateArknights();
        toast('渠道包已备齐', 'success');
      } catch (error) {
        toast(`下载失败：${error.message}`, 'error');
      }
      await refreshChannelPackManager();
      break;
    }
    case 'manage-endfield-packs':
      openEndfieldPackModal();
      break;
    case 'update-endfield-game': {
      const game = (state.games || []).find((item) => item.builtinKey === 'endfield');
      const server = game?.servers.find((item) => item.active);
      if (!game || !server?.exists) {
        toast('先配置终末地客户端路径', 'error');
        break;
      }
      const ok = await confirmDialog({
        title: '更新终末地游戏本体',
        message: `将从官方接口对比完整游戏清单，只下载有差异的文件。\n\n当前客户端：${server.root || server.path}\n\n首次对比可能读取大量文件，更新期间请勿启动游戏。`,
        confirmText: '开始更新',
      });
      if (!ok) break;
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
      break;
    }
    case 'sync-endfield-packs': {
      const result = await api.endfield.syncPacks();
      if (result?.ok) {
        toast(
          result.updated.length
            ? `渠道包已更新：${result.updated.join('、')}`
            : '渠道包已是最新版本',
          'success'
        );
      }
      break;
    }
    case 'import-endfield-packs': {
      const result = await api.endfield.importPacks();
      if (result?.ok) {
        toast(`已导入 ${result.imported.length} 个渠道包，之后不再需要 XelLauncher`, 'success');
      }
      break;
    }
    case 'change-endfield-pack-root': {
      const dir = await api.pick.directory();
      if (dir) {
        await api.updateSettings({ endfieldPackRoot: dir });
        toast('终末地渠道包目录已更新', 'success');
      }
      break;
    }
    case 'pick-endfield-official-games':
    case 'start-pick-official-games': {
      /*
       * 两个入口共用这一段：设置页那一行（pick-endfield-official-games）和
       * 启动页服务器菜单同一排的那个按钮（start-pick-official-games）。
       * 逻辑一模一样，只是入口不同，所以合并成一个 case 分支。
       */
      const picked = await api.pick.executable();
      if (!picked) break;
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
        break;
      }
      await api.updateSettings({ endfieldOfficialGamesExe: result.exe });
      toast(`终末地官方启动器已设置：${result.exe}`, 'success');
      render();
      break;
    }
    case 'reset-endfield-official-games': {
      await api.updateSettings({ endfieldOfficialGamesExe: '' });
      toast('已恢复自动搜索官方启动器', 'success');
      render();
      break;
    }
    case 'pick-azur-launcher': {
      /*
       * 蓝色星原官方启动器（launcher.exe）。
       * 它和终末地不同：只有一个 launcher.exe，不像 Games.exe 藏在版本号子目录里，
       * 所以这里直接校验文件名就行，不需要主进程再解析一遍。
       */
      const picked = await api.pick.executable();
      if (!picked) break;
      if (!/launcher\.exe$/i.test(String(picked).trim())) {
        toast(`请选择 launcher.exe（蓝色星原官方启动器），而不是：${picked}`, 'error');
        break;
      }
      await api.updateSettings({ azurLauncherExe: String(picked).trim() });
      toast(`蓝色星原官方启动器已设置：${picked}`, 'success');
      render();
      break;
    }
    case 'reset-azur-launcher': {
      await api.updateSettings({ azurLauncherExe: '' });
      toast('已恢复自动搜索蓝色星原官方启动器', 'success');
      render();
      break;
    }
    case 'change-runtime-root': {
      const dir = await api.pick.directory();
      if (dir) {
        await api.updateSettings({ runtimeRoot: dir });
        toast('运行时目录已更新', 'success');
      }
      break;
    }
    case 'reset-runtime-root': {
      await api.updateSettings({ runtimeRoot: '' });
      toast('已恢复默认运行时目录', 'success');
      break;
    }
    case 'settings-tab': {
      const key = element.dataset.value;
      if (!key || !SETTINGS_TABS.some(([id]) => id === key)) break;
      if (key === settingsTab()) break;
      state.settingsTab = key;
      try {
        localStorage.setItem('vela:settings-tab', key);
      } catch (error) {
        /* 本地存储不可用时只在本次会话生效 */
      }
      render();
      break;
    }
    case 'set-theme': {
      const theme = element.dataset.value;
      if (!theme || !THEME_OPTIONS.some(([key]) => key === theme)) break;
      await applySettingLocally({ theme });
      render({ preserveScroll: true });
      break;
    }
    case 'set-skin': {
      const skin = element.dataset.value;
      if (!skin || !SKIN_OPTIONS.some(([key]) => key === skin)) break;
      await applySettingLocally({ skin });
      render({ preserveScroll: true });
      break;
    }
    case 'set-accent': {
      const accent = element.dataset.value;
      if (!accent || !ACCENT_OPTIONS.some(([key]) => key === accent)) break;
      await applySettingLocally({ accent });
      render({ preserveScroll: true });
      break;
    }
    /*
     * 主题包（2026-11-20）。换包换的是「所有 hxl-art:// 解析到哪」，图片靠协议回落，
     * 所以切完要整页无缓存重绘一次 —— 只 preserveScroll 的话浏览器会拿旧的图片缓存。
     * 配色由主进程写进 settings.themePackColors，回推后 applySettings() 统一注入。
     */
    case 'set-endfield-launch-mode': {
      /*
       * 终末地启动方式：全自动 / 手动。
       * 手动模式不碰调试口 —— 万一哪天官方开始查启动链路，这是退路。
       * 切换时会顺便清掉熔断计数（settings-ipc 里统一处理），给自动模式重新开始的机会。
       */
      const mode = element.dataset.value === 'manual' ? 'manual' : 'full';
      if ((state.settings || {}).endfieldLaunchMode === mode) break;
      await api.updateSettings({ endfieldLaunchMode: mode });
      state.settings = { ...(state.settings || {}), endfieldLaunchMode: mode };
      render({ preserveScroll: true });
      toast(
        mode === 'manual'
          ? '已改为手动：点开始游戏后，在官方启动器里自己点一次「开始游戏」，进去后它会被自动关掉。'
          : '已改为全自动：点一下就进游戏，官方启动器会自动最小化并在进游戏后关掉。',
        'success'
      );
      break;
    }
    case 'set-theme-pack': {
      const id = element.dataset.value;
      if (!id) break;
      const result = await api.theme.apply(id);
      if (!result || !result.ok) {
        toast((result && result.error) || '切换主题包失败', 'warn');
        break;
      }
      await api.getState().then(onState).catch(() => {});
      render({ preserveScroll: false });
      break;
    }
    case 'open-theme-pack-dir': {
      const result = await api.theme.open();
      if (!result || !result.ok) toast((result && result.error) || '打不开主题包文件夹', 'warn');
      break;
    }
    case 'refresh-theme-packs': {
      const result = await api.theme.refresh();
      if (!result || !result.ok) {
        toast((result && result.error) || '重新扫描失败', 'warn');
        break;
      }
      state.themePacks = result.packs || [];
      state.themeFlat = result.flat || [];
      await api.getState().then(onState).catch(() => {});
      render({ preserveScroll: true });
      toast(`已扫描到 ${state.themePacks.length} 个主题包`, 'info');
      break;
    }
    /*
     * 主题包素材编辑（2026-11-22）：换图后必须换一个 ?v=，否则 <img> 会吃旧缓存；
     * 换完顺手 refresh 一次，让包的「自定义张数」同步。
     */
    case 'theme-asset-pick': {
      const name = element.dataset.value;
      if (!name) break;
      // 内置包也能换：主进程会把图写到用户目录的平铺层，覆盖内置图但不改安装包
      const picked = await api.theme.pickAsset(name);
      if (!picked || !picked.ok) {
        if (!(picked && picked.canceled)) toast((picked && picked.error) || '换图失败', 'warn');
        break;
      }
      state.themeAssetStamp = Date.now();
      const listed = await api.theme.refresh();
      if (listed && listed.ok) {
        state.themePacks = listed.packs || [];
        state.themeFlat = listed.flat || [];
      }
      render({ preserveScroll: true });
      toast('已替换素材：' + name, 'success');
      break;
    }
    case 'theme-asset-clear': {
      const name = element.dataset.value;
      if (!name) break;
      const cleared = await api.theme.clearAsset(name);
      if (!cleared || !cleared.ok) {
        toast((cleared && cleared.error) || '还原失败', 'warn');
        break;
      }
      state.themeAssetStamp = Date.now();
      const listed = await api.theme.refresh();
      if (listed && listed.ok) {
        state.themePacks = listed.packs || [];
        state.themeFlat = listed.flat || [];
      }
      render({ preserveScroll: true });
      toast('已还原：' + name, 'success');
      break;
    }
    case 'theme-pack-create':
    case 'theme-pack-duplicate': {
      const input = document.getElementById('theme-pack-new-name');
      const name = input ? String(input.value || '').trim() : '';
      const copyFrom = action === 'theme-pack-duplicate' ? state.settings.themePack : '';
      const created = await api.theme.createPack({ name, copyFrom });
      if (!created || !created.ok) {
        toast((created && created.error) || '新建主题包失败', 'warn');
        break;
      }
      const listed = await api.theme.refresh();
      if (listed && listed.ok) state.themePacks = listed.packs || [];
      const applied = await api.theme.apply(created.id);
      if (!applied || !applied.ok) {
        toast((applied && applied.error) || '新包已建好，但切换失败', 'warn');
        break;
      }
      state.themeAssetStamp = Date.now();
      await api.getState().then(onState).catch(() => {});
      render({ preserveScroll: false });
      toast('已新建并切换到：' + created.name, 'success');
      break;
    }
    case 'set-material': {
      const material = element.dataset.value || 'none';
      if (!MATERIAL_OPTIONS.includes(material)) break;
      // 先动窗口（主进程控制透明度 + DWM 材质），再存设置。
      const applied = await window.launcher.windowMaterial.apply(material);
      if (!applied?.ok) {
        // 系统不支持这个材质时不要在界面上假装生效，否则用户会以为点了有效
        toast(applied?.reason || '这个材质在当前系统上不可用', 'error');
        break;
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
      break;
    }
    case 'pick-background': {
      const source = await api.pick.image();
      if (!source) break;
      try {
        const imported = await window.launcher.importBackground(source);
        await api.updateSettings({ customBackground: imported });
        toast('背景已更新', 'success');
      } catch (error) {
        toast(humanError(error), 'error');
      }
      break;
    }
    case 'reset-background':
      await api.updateSettings({ customBackground: '' });
      toast('已恢复纯色背景', 'success');
      break;
    case 'sync-official-bg': {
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
      officialBgs = null;
      render({ preserveScroll: true });
      break;
    }
    case 'pick-official-bg': {
      const relative = element.dataset.relative;
      if (!relative) break;
      try {
        await api.updateSettings({ customBackground: relative });
        toast('已设为背景', 'success');
      } catch (error) {
        toast(humanError(error), 'error');
      }
      break;
    }
    case 'set-ui-scale': {
      const scale = normalizeUiScale(element.dataset.value);
      if (scale === currentUiScale()) break;
      await setUiScale(scale);
      break;
    }
    case 'toggle-sound': {
      const key = element.dataset.key;
      if (!key || !(key in state.sound)) break;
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
      break;
    }
    case 'preview-sound': {
      if (!state.sound.enabled) {
        toast('先开启界面音效再试听', 'info');
        break;
      }
      playUiSound(element.dataset.value || 'click', true);
      break;
    }
    case 'set-salutation':
      await api.updateSettings({ profileName: element.dataset.value });
      toast(`称呼已改为「${element.dataset.value}」`, 'success');
      break;
    case 'set-starrail-fps': {
      const fps = Number(element.dataset.value) || 60;
      try {
        const result = await api.starrail.setFps(fps);
        state.starrailFps = result.fps;
        render({ preserveScroll: true });
        toast(`星穹铁道帧率已设为 ${result.fps} FPS，启动游戏后生效`, 'success');
      } catch (error) {
        toast(`写入星铁帧率失败：${error.message}`, 'error');
      }
      break;
    }
    case 'change-cover': {
      const source = await api.pick.image();
      if (!source) break;
      const imported = await api.importCover(source);
      await api.games.setCover(id, imported);
      toast('游戏封面已更新', 'success');
      break;
    }
    case 'change-avatar': {
      const source = await api.pick.image();
      if (!source) break;
      const imported = await api.importAvatar(source);
      await api.updateSettings({ avatar: imported });
      toast('头像已更新', 'success');
      break;
    }
    case 'reset-avatar':
      await api.updateSettings({ avatar: '' });
      toast('已恢复默认头像', 'success');
      break;
    case 'toggle-setting': {
      const key = element.dataset.key;
      if (!key) break;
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
        break;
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
      break;
    }
    case 'toggle-charms': {
      const next = !(state.settings.charms !== false);
      paintSwitch(element, next);
      expectSettingsEcho({ ...state.settings, charms: next });
      await applySettingLocally({ charms: next });
      toast(next ? '装饰挂饰已开启' : '装饰挂饰已关闭', next ? 'success' : 'info');
      break;
    }
    case 'toggle-charbg': {
      const next = !(state.settings.charBg !== false);
      paintSwitch(element, next);
      expectSettingsEcho({ ...state.settings, charBg: next });
      await applySettingLocally({ charBg: next });
      toast(next ? '角色背景水印已开启' : '角色背景水印已关闭', next ? 'success' : 'info');
      break;
    }
    case 'toggle-start-nav-pin': {
      const next = !(state.settings.startNavPinMenu === true);
      paintSwitch(element, next);
      expectSettingsEcho({ ...state.settings, startNavPinMenu: next });
      await applySettingLocally({ startNavPinMenu: next });
      toast(
        next ? '启动页菜单键已固定：点开侧栏后原键变返回箭头' : '启动页菜单键改回跟随画面收起',
        next ? 'success' : 'info'
      );
      break;
    }
    case 'toggle-sidebar-char': {
      const next = !(state.settings.sidebarChar !== false);
      paintSwitch(element, next);
      expectSettingsEcho({ ...state.settings, sidebarChar: next });
      await applySettingLocally({ sidebarChar: next });
      toast(next ? '侧栏立绘已开启' : '侧栏立绘已关闭', next ? 'success' : 'info');
      break;
    }
    case 'news-tab': {
      const next = element.dataset.value || 'all';
      if (next !== state.newsFilter) {
        state.newsFilter = next;
        render({ preserveScroll: false });
      }
      break;
    }
    case 'news-feature-prev':
    case 'news-feature-next': {
      // 循环翻页：到尾再点回到第一条，按钮永远有响应
      const total = noticeFeaturePool(noticeEntries()).length;
      if (total < 2) break;
      const cur = Math.min(Math.max(state.newsFeatureIndex || 0, 0), total - 1);
      const delta = element.dataset.action === 'news-feature-next' ? 1 : -1;
      state.newsFeatureIndex = (cur + delta + total) % total;
      render({ preserveScroll: true });
      break;
    }
    case 'news-toggle-releases': {
      state.newsReleasesExpanded = !state.newsReleasesExpanded;
      render({ preserveScroll: true });
      break;
    }
    case 'open-news':
      openNewsModal(id);
      break;
    case 'open-external':
      if (element.dataset.url) await api.openExternal(element.dataset.url);
      break;
    case 'refresh-notices':
      await loadNoticeBoard(true);
      break;
    case 'record-refresh':
      await reloadRecord();
      break;
    case 'record-game': {
      const next = element.dataset.value || '';
      if (!next || next === state.record.game) break;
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
      break;
    }
    case 'record-feature': {
      const next = element.dataset.value || '';
      // 只有 13 个战绩功能能进这里；别的键一律忽略
      if (!next || next === state.record.feature || !RECORD_FEATURE_SET.has(next)) break;
      state.record.feature = next;
      state.record.schedule = 1;
      await reloadRecord();
      break;
    }
    case 'record-schedule': {
      const next = Number(element.dataset.value) === 2 ? 2 : 1;
      if (next === state.record.schedule) break;
      state.record.schedule = next;
      await reloadRecord();
      break;
    }
    /*
     * 同一款游戏里换角色（uid）。
     * 崩3 一个账号经常挂着三台服务器，原神也有人一个通行证两个号 ——
     * 换 uid 等于换一整套数据，缓存必须一起作废。
     */
    case 'record-role': {
      const uid = element.dataset.value || '';
      if (!uid) break;
      const game = state.record.game;
      const role = recordRolesOf(game).find((item) => String(item.uid) === String(uid));
      if (!role) break;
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
      break;
    }
    /* 换通行证账号：交给 doHoyolabSwitch，它会同时刷新登录态和战绩。 */
    case 'record-account':
      await doHoyolabSwitch('miyoushe', element.dataset.value || '');
      break;
    /*
     * 接口一直报 1034/5003 时，官方网页往往还能打开 —— 让用户在网页里
     * 完成一次人机验证（米游社的风控是跟着账号走的），回来刷新就通了。
     */
    case 'record-open-web':
      if (!window.launcher?.openExternal) {
        toast('当前版本不能打开外部链接', 'error');
        break;
      }
      await window.launcher.openExternal(RECORD_WEB_URL);
      break;
    case 'tools-refresh':
      await loadFeatures(true);
      if (!state.features?.error) toast('功能列表已刷新');
      break;
    /* 2.4.0 合并自对方分支：游戏 Wiki 卡片点击，https 校验后走外部浏览器 */
    case 'tools-wiki': {
      const url = String(element.dataset.url || '');
      if (!/^https:\/\//i.test(url)) {
        toast('这个 Wiki 地址不可用', 'error');
        break;
      }
      if (!window.launcher?.openExternal) {
        toast('当前环境打不开外部浏览器', 'error');
        break;
      }
      await window.launcher.openExternal(url);
      break;
    }
    case 'tools-open': {
      const key = element.dataset.feature || '';
      /*
       * 功能 → 现有页面的映射统一放在 TOOLS_NAV_TARGET（侧栏也用同一张表），
       * 避免出现「侧栏能跳、工具页点不动」这种两处不一致。
       */
      const target = TOOLS_NAV_TARGET[key];
      if (!target) {
        toast('这个能力需要在游戏里或官方平台查看', 'info');
        break;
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
        break;
      }
      navigate(target, { fromTools: true });
      if (target === 'screenshots') loadScreenshots(false);
      if (target === 'graphics') loadGraphics(state.graphicsGame);
      break;
    }
    /* 二级页顶部「返回工具页」条的入口 */
    case 'nav-tools':
      navigate('tools');
      break;
    case 'install-open-miyoushe': {
      const result = await window.launcher.install.open({ what: 'miyoushe' });
      if (!result?.ok) toast(result?.reason || '打开失败');
      break;
    }
    case 'shots-refresh':
      await loadScreenshots(true);
      break;
    case 'hoyolab-login':
      await doHoyolabLogin(
        element.dataset.value || 'miyoushe',
        'genshin',
        element.dataset.mode === 'add'
      );
      break;
    case 'hoyolab-switch':
      await doHoyolabSwitch('miyoushe', element.dataset.value || '');
      break;
    case 'hoyolab-remove':
      await doHoyolabLogout('miyoushe', element.dataset.value || '');
      break;
    case 'hoyolab-logout':
      await doHoyolabLogout(element.dataset.value || 'miyoushe');
      break;
    case 'passport-login':
      await doPassportLogin(element.dataset.value || '');
      break;
    case 'passport-logout':
      await doPassportLogout(element.dataset.value || '');
      break;
    /* 森空岛：终末地的便笺与战绩都走这里，和米游社那套完全独立 */
    case 'skland-login':
      await doSklandLogin(element.dataset.value || '');
      break;
    case 'skland-logout':
      await doSklandLogout();
      break;
    case 'skland-use':
      await doSklandUseAccount(element.dataset.value || '');
      break;
    case 'skland-sign':
      await doSklandSign();
      break;
    /*
     * 复制一段文本。目前只有关于页的 Q 群号在用，
     * 但做成通用动作而不是写死一个按钮，以后别处要复制就不用再加一遍。
     */
    case 'copy-text': {
      const text = String(element.dataset.value || '').trim();
      if (!text) break;
      try {
        await navigator.clipboard.writeText(text);
        toast(`已复制：${text}`, 'success');
      } catch {
        /* 剪贴板被拒（非安全上下文 / 用户拒绝）时至少把号码显示出来，别静默 */
        toast(`复制失败，请手动记下：${text}`, 'error');
      }
      break;
    }
    case 'shots-game':
      state.shotsGame = element.dataset.value || '';
      render({ preserveScroll: true });
      break;
    case 'shots-open': {
      const target = element.dataset.path || '';
      if (target) await api.screenshots.open(target);
      break;
    }
    case 'shots-reveal': {
      // 缩略图本身也带 data-action，点「显示在文件夹」时不要连带打开图片
      if (event) event.stopPropagation();
      const target = element.dataset.path || '';
      if (target) await api.screenshots.reveal(target);
      break;
    }
    /*
     * 画质页改一项设置。
     *
     * 数据全在 data-* 里：data-entry 是注册表值名，data-field 是 JSON 里的字段名
     * （单值项时两者相同），data-value 是要写入的新值。
     * 布尔项是按钮（data-value="true"），下拉在 change 时触发，
     * 数字输入框先在本地记下（data-manual），按回车或离开输入框才写。
     */
    case 'graphics-set': {
      const game = element.dataset.game || state.graphicsGame;
      const entry = element.dataset.entry || '';
      const field = element.dataset.field || '';
      // 下拉框选完新值后，DOM 上的 value 变了但 data-value 还是渲染时的旧值，
      // 所以 SELECT 必须读 element.value，其余控件才读 data-value。
      const raw = element.tagName === 'SELECT' ? element.value : element.dataset.value;
      if (!entry || !field) break;
      /*
       * 兜底：按钮是上一款游戏渲染出来的，而页面已经切到别的游戏了。
       * 这条路径曾经把原神的注册表项名写进终末地的注册表项里 —— 卡片还留在 DOM 上
       * （比如异步刷新回来晚了一拍），用户点下去就会跨游戏误写，必须直接拦掉。
       */
      if (element.dataset.game && element.dataset.game !== state.graphicsGame) {
        toast('页面已切换，请重新点击', 'info');
        break;
      }
      if (raw === undefined || raw === null || raw === '') {
        toast('没有读到要写入的值，请重试', 'error');
        break;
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
          break;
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
      break;
    }

    /*
     * 插件页。
     *
     * 导入是个两步流程：主进程先弹系统选择框、把文件拷进插件目录，
     * 然后这里再弹一次权限确认；用户取消的话要把刚落盘的文件删掉，
     * 不能留下一份「已安装但从没被允许运行」的孤儿文件。
     */
    case 'plugin-refresh':
      await loadPlugins(true);
      if (!state.plugins.error) toast('插件列表已刷新');
      break;
    case 'plugin-open-dir':
      // 只读一层：没有 reveal(dir) 接口，先开数据目录，插件都在它的 plugins 子目录里
      await api.openDataFolder();
      break;
    case 'plugin-doc': {
      const result = await api.plugins.openDoc();
      // 系统里没关联 .md 的打开方式时会失败，这时退回打开插件目录，别让用户卡住
      if (!result || !result.ok) {
        toast('系统没有关联 .md 文件，已帮你打开插件目录', 'info');
        await api.openDataFolder();
      }
      break;
    }
    case 'plugin-select': {
      const target = element?.dataset?.id || '';
      if (!target) break;
      state.plugins.active = target;
      delete state.plugins.errors[target];
      render({ preserveScroll: true });
      await startPlugin(pluginById(target) || { id: target, permissions: [] });
      break;
    }
    case 'plugin-reload': {
      const target = element?.dataset?.id || state.plugins.active;
      const plugin = pluginById(target);
      if (!plugin) break;
      const runtime = pluginRuntime();
      if (runtime) runtime.Host.stop(target);
      delete state.plugins.errors[target];
      delete state.plugins.views[target];
      state.plugins.running[target] = false;
      render({ preserveScroll: true });
      await startPlugin(plugin);
      break;
    }
    case 'plugin-import': {
      let result;
      try {
        result = await window.launcher.plugins.importFile();
      } catch (error) {
        toast(humanError(error) || '导入失败', 'error');
        break;
      }
      // 用户自己点了取消，不算出错，也不用提示
      if (!result || (result.ok === false && result.cancelled)) break;
      if (!result.ok) {
        toast(result.error || '导入失败', 'error');
        break;
      }
      state.plugins.pending = result.id || result.file || '';
      await loadPlugins(true);
      const imported =
        pluginById(result.id) ||
        (state.plugins.list?.plugins || []).find((plugin) => plugin.file === result.file) ||
        { id: '', file: result.file, name: result.name, permissions: [] };
      openPluginPermissionDialog(imported);
      break;
    }
    case 'plugin-confirm-install': {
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
      break;
    }
    case 'plugin-cancel-install': {
      // 取消 = 撤销这次导入：文件刚写进插件目录，还没被允许运行，删掉最干净
      const target = state.plugins.pending || '';
      state.plugins.pending = '';
      closeModal();
      if (!target) break;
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
      break;
    }
    case 'plugin-remove': {
      const pluginId = element?.dataset?.id || '';
      const fileName = element?.dataset?.file || '';
      const target = pluginId || fileName;
      if (!target) break;
      const ok = await confirmDialog({
        title: '删除这个插件？',
        message: '插件文件会从插件目录里删掉，它保存的配置也会一起清空，这一步不能撤销。',
        confirmText: '删除',
        danger: true,
      });
      if (!ok) break;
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
      break;
    }

    /* 工具页里的「自定义插件」是独立页面，直接跳过去 */
    case 'nav-plugins':
      navigate('plugins');
      break;
    /*
     * 「按游戏查看」里点游戏名：默认全部收起，点谁展开谁，再点一次收回去。
     * 不用 <details> 是因为卡片结构里还有「其它已接入」列表，收起来时要连它一起收，
     * 状态放在 state 里才能在 render 后保留。
     */
    case 'tools-game-pick':
    case 'tools-game-toggle': {
      // tools-game-toggle 是旧卡片墙的 action 名，留着兼容没重载的旧 DOM
      const key = element.dataset.value || '';
      if (!key) break;
      state.toolsGame = key;
      render({ preserveScroll: true });
      break;
    }

    case 'graphics-refresh':
      await loadGraphics(state.graphicsGame);
      break;
    case 'graphics-game':
      state.graphicsGame = element.dataset.value || 'starrail';
      await loadGraphics(state.graphicsGame);
      break;
    case 'quit-app':
      await api.quit();
      break;
    case 'close-modal':
      closeModal();
      break;
    default:
      break;
  }
}
