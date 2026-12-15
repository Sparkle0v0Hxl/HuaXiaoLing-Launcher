'use strict';

const { ipcMain, app, shell, dialog } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');

const { loadSecret, saveSecret } = require('./secret-store');

const sophon = require('./sophon');
const installManager = require('./install-manager');
const predownload = require('./predownload');
const { createCancelSignal } = require('./cancel-signal');
// 渠道能力表：哪些游戏在哪些渠道支持 link/repair/update/predownload 全在这里定义，
// 不要在下面各 handler 里再写死渠道数组。
const gameChannels = require('./game-channels');
const gameRegistry = require('./game-registry');
const silverDetect = require('./silver-detect');
const runtimeState = require('./runtime-state');

/*
 * 渠道体检（2026-11-16 报障）：只有这几款米哈游游戏的客户端目录里带 config.ini
 * （或者 exe 名本身能区分 YuanShen.exe / GenshinImpact.exe），判出来的渠道才可信。
 * 终末地 play/steam、方舟 global-en/global-jp/taiwan 这些渠道 key 与 ini 判定不同名，
 * 一律不参与体检，免得把正常的配置误报成「指错了目录」。
 *
 * 2026-12-02：星布谷地（hyg）加进来。它和崩坏3 完全同构 ——
 * 硬链接生成的运行时里 config.ini 带 `game_biz=hyg_cn / hyg_global`
 * （见 sophon.js:1229 的 biz 表），classifyIni 的 /_cn\b/ 与 /_global\b/ 能直接命中。
 * 漏加会让它在切服 / 启动时完全不做渠道错配检查：用户把国际服 exe 放进官服那行，
 * 不会收到任何提示，账号串到另一个服也没人拦。
 *
 * 注意 hyg 只有 official / global 两个渠道（无 B服），CHANNEL_PROBE_KEYS 里的
 * bilibili 对它不会命中，不影响。
 */
const MIHOYO_CHANNEL_KEYS = gameRegistry.gamesWith('channelProbe');
const CHANNEL_PROBE_KEYS = ['official', 'bilibili', 'global'];

/**
 * 鸣潮客户端的「本体根」：主程序在 Client\Binaries\Win64 下（三层深），
 * 本体根由根目录的 launcherDownloadConfig.json 认定。老数据里 server.root
 * 常被填成 exe 所在那一层，所以这里向上找回来（和 main.js 的 wuwaClientRootOf
 * 同一判据；这里独立实现一份，避免 main.js 改动前就 ReferenceError）。
 */
function kuroClientRootOf(dirOrExe) {
  let dir = String(dirOrExe || '').trim();
  if (!dir) return '';
  if (path.extname(dir).toLowerCase() === '.exe') dir = path.dirname(dir);
  dir = path.normalize(dir);
  for (let depth = 0; depth < 5 && dir; depth += 1) {
    if (fs.existsSync(path.join(dir, 'launcherDownloadConfig.json'))) return dir;
    const next = path.dirname(dir);
    if (next === dir) break;
    dir = next;
  }
  return '';
}

/**
 * 服务器/渠道管理：增删改、硬链接、端末地运行时、渠道包、Sophon 增量。
 *
 * 从 main.js 的 installIpc() 里整段搬出来（那个函数一度有 11300 多行、
 * 两百多个 IPC，改一处要在万字里找位置）。搬运时逻辑未改。
 *
 * 这些 handler 在原来的文件里被 games / predownload / endfield 的 handler 穿插，
 * 所以是按名字逐个挑出来的，不是连续区间。
 */

function installServersIpc(ctx) {
  const { getStore, getRunning, getLaunching, getLinkJobs, getLinkTrees, ENDFIELD_PACK_NAMES, applyHdiffPrepass, beginBackgroundTask, endBackgroundTask, buildEndfieldChannelRuntime, ensureEndfieldChannelRuntime, ensureArknightsRuntime, ensureKuroRuntime, channelPackNeededFor, channelPackStatus, clientChannel, currentElevation, detectGame, externalLinkSources, isEndfieldLegacyWorkRoot, isEndfieldRuntimeDir, endfieldClientReady, pushState, send, sendProgress, targetExists, writeLaunchLog, storyResourcesEnabled, syncOfficialGame } = ctx;
  /*
   * 下面这批是从 main.js 顶层直接传进来的（函数提升 / require 的常量）。
   * 之前它们没进 ctx，于是调用到这些 IPC 时就 ReferenceError —— 例如
   * servers:uninstall 会撞上 fsp 未定义，servers:link-* 会撞上 resolveLinkRoots。
   */
  const {
    fsp, ensureServers, publicGame, pruneStaleRunning, runtimePaths, sophonJobs,
    prepareSophon, prepareBilibiliRuntime, prepareGenshinPackRuntime,
    yostarPacks, kuroPacks, linkTrees, previewTrees, repairRuntimeLinks,
    findSevenZip, downloadAndExtractSplit, updateEndfieldGame,
    // 同一批漏掉的其余依赖
    resetServerState, refreshPredownloadAfterSwitch, resolveLinkRoots,
    prepareEndfieldRuntimeJob, prepareArknightsRuntimeJob, prepareKuroRuntimeJob, prepareAzurRuntimeJob,
    prepareSilverRuntimeJob, estimateRuntimeSpace,
    probeUpdateWritable, invalidateRuntimesAfterUpdate,
    serverForDownload, engineFor, estimateDownloadBytes,
    driveFreeBytes, assertDirWritable, downloadPackProfile,
    launching, repairStaleServerLinks,
    // 这两个在 main.js 里声明在 installIpc() 后半段，按值传会踩 TDZ，只能现取
    getDownloadableKeys, getUninstallPlan,
  } = ctx;

  /* 支持一键下载的内置游戏 → 下载引擎（声明在 main.js 后半段，getter 现取） */
  const DOWNLOADABLE_KEYS = () => (typeof getDownloadableKeys === 'function' ? getDownloadableKeys() || {} : {});
  const uninstallPlan = (...args) => {
    if (typeof getUninstallPlan === 'function') {
      const fn = getUninstallPlan();
      if (typeof fn === 'function') return fn(...args);
    }
    return null;
  };

  /*
   * 这一行能不能被「切过去」。
   *
   * 鸣潮的国际服与 WeGame 版不生成独立运行时（ensureKuroRuntime
   * 对这两个渠道直接 return false），所以它们必须自己已经有客户端目录，
   * 否则切过去 target 是空的 —— 界面显示绿灯、点启动启动不了，
   * 而且 active 落在空行上再也切不回官服。
   *
   * ★位置很重要：必须放在 installServersIpc 内部（targetExists 是从 ctx 解构的）。
   *   审查发现同名实现有两份：main.js:6124 用 targetExists、
   *   这里原来用 fs.existsSync —— server.path 指向目录时两份结论相反。
   *   现在统一用 targetExists 这一个语义，main.js 那份已挂进 ctx 作为唯一来源。
   */
  function kuroChannelSwitchable(game, server) {
    if (!game || !server) return false;
    if (game.builtinKey !== 'wutheringwaves') return true;
    const channel = String(server.channel || '');
    // 官服 / B服 能靠硬链接生成运行时，永远可以切
    if (!['global', 'wegame'].includes(channel)) return true;
    // 国际服 / WeGame：只有这一行自己指着一个真实存在的客户端才行
    if (server.path && targetExists(server.path)) return true;
    return false;
  }

    ipcMain.handle('servers:channel-pack-plan', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      const server = game && (game.servers || []).find((item) => item.id === input?.serverId);
      if (!game || !server) return { needed: false };
      const need = channelPackNeededFor(game, server);
      if (!need) return { needed: false };
      const status = await channelPackStatus(need.game, need.channel);
      if (status.ready) return { needed: false, ready: true };
      return { needed: true, ...status, serverName: server.name };
    });

    ipcMain.handle('servers:add', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      const serverPath = String(input?.path || '').trim();
      if (!serverPath || !targetExists(serverPath)) throw new Error('请选择一个存在的启动程序');
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(serverPath)) throw new Error('服务器配置需要一个本地启动程序');
      if (!Array.isArray(game.servers)) game.servers = [];
      const name = String(input?.name || '').trim().slice(0, 40) || `服务器 ${game.servers.length + 1}`;
      const serverRoot = String(input?.root || '').trim();
      if (serverRoot) {
        let rootStat;
        try { rootStat = fs.statSync(serverRoot); } catch {}
        if (!rootStat || !rootStat.isDirectory()) throw new Error('自定义根目录不存在，请重新选择');
      }

      /*
       * 白银之城新增服务器：不管从哪一行点“添加”，都按 ACE 指纹归位到
       * 真实渠道行。已有该渠道行时更新它并切过去，绝不新建一个渠道为
       * custom、实际却是 B服 的重复行。
       */
      if (game.builtinKey === 'silverpalace') {
        const routed = silverDetect.routeSelectedClient({ game, server: null, serverPath });
        ensureServers(game);
        await getStore().saveNow();
        writeLaunchLog(`silver channel add: -> ${routed.channel}, path=${serverPath}`);
        pushState(true);
        return {
          ...publicGame(game),
          warning: routed.warning,
          redirected: true,
          channel: routed.channel,
          confidence: routed.confidence,
          created: routed.created,
          serverId: routed.serverId,
          fromServerId: routed.fromServerId,
        };
      }

      const server = {
        id: crypto.randomUUID(),
        name,
        channel: 'custom',
        path: serverPath,
        root: serverRoot || path.dirname(serverPath),
        addedAt: new Date().toISOString(),
      };
      game.servers.push(server);
      if (!game.activeServerId) game.activeServerId = server.id;
      ensureServers(game);
      await getStore().saveNow();
      pushState(true);
      return publicGame(game);
    });

    ipcMain.handle('servers:update', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      const prevPath = server.path;
      const prevRoot = server.root;
      const prevServerName = server.name;
      server.name = String(input?.name || '').trim().slice(0, 40) || server.name;
      const serverPath = String(input?.path || '').trim();
      /*
       * 2026-12-07 修：warning 必须声明在 if (serverPath) 块**外面**。
       * 原来它用 `let` 声明在块内，而函数末尾 `return { ...publicGame(game), warning }`
       * 在块外引用 —— 块级作用域导致 ReferenceError: warning is not defined。
       * 要命的是存盘（saveNow）在 return 之前已经执行完，所以数据是存进去的，
       * 但 IPC 抛错让前端 catch 弹出红字，用户以为「保存失败」，点取消后发现
       * 其实早存好了 —— 正是用户报的那个诡异现象（识别好了、提示没修）。
       */
      let warning = '';
      if (serverPath) {
        if (!targetExists(serverPath)) throw new Error('这个启动程序不存在');

        /*
         * 白银之城：选路径时就把「哪个渠道的客户端」认清楚。
         * 用户在官服行选到 B服目录时，不把 B服路径写进官服行 —— 那会导致串号；
         * 而是自动写入 B服那一行并切过去。判据优先用 ACE-Base64.dll 的渠道指纹，
         * game.conf.dat / 目录名只作回退（硬链接运行时的 conf 可能仍写着官服）。
         */
        if (game.builtinKey === 'silverpalace') {
          const routed = silverDetect.routeSelectedClient({ game, server, serverPath, activate: true });
          if (routed.redirected || routed.switched) {
            // 名字是在识别前写入当前行的。只有路径归位到另一渠道时，
            // 这个表单里填的名字才不能顺手把原渠道行改掉；
            // 同渠道但只是从别的活动行切过来时，名字属于目标行，应保留。
            if (routed.redirected) server.name = prevServerName;
            ensureServers(game);
            await getStore().saveNow();
            pushState(true);
            writeLaunchLog(
              `silver channel redirect: ${server.channel || server.id} -> ${routed.channel}, path=${serverPath}`
            );
            return {
              ...publicGame(game),
              warning: routed.warning,
              redirected: routed.redirected,
              switched: routed.switched,
              channel: routed.channel,
              confidence: routed.confidence,
              created: routed.created,
              fromServerId: server.id,
              serverId: routed.serverId,
            };
          }
          // 同一渠道：以 exe 实际位置为准修正 root，再走普通保存流程（允许只改名字）。
          input = { ...input, root: routed.root };
        }

        /*
         * 2026-11-30：用户手选的启动程序，一律按用户的选择为准，不再拦截。
         *
         * 原来这里会读 config.ini 判渠道，和这一行不一致就 throw 拒绝。本意是防
         * 第三方切换器改 ini 导致串目录，但把「用户明确手选另一个 exe」也挡了：
         * 自动识别把服务器认错行，用户想手动纠正，却被一句「这是xx服的客户端」
         * 堵死 —— 认错了又不让改（2026-11-30 报障）。
         *
         * 现在：渠道标签以用户放置的这一行为准，记下 channelOverride 让后面的
         * 渠道体检 / repairServerChannels 不要再来「纠正」它；再给调用方一条
         * 警告（warning 字段，不抛错），前端可以提示「这个目录看起来是 xx 服」。
         */
        if (server.channel && server.channel !== 'custom' && game.builtinKey !== 'silverpalace') {
          const resolved = clientChannel.resolveChannelFromRoot(path.dirname(serverPath));
          if (resolved.channel && resolved.channel !== server.channel) {
            const other = (game.servers || []).find((item) => item.channel === resolved.channel);
            warning =
              `这个目录看起来是${other ? other.name : clientChannel.channelLabel(resolved.channel)}的客户端，` +
              `已按你的选择保存到「${server.name}」。`;
          }
          server.channelOverride = true;
        }
        server.path = serverPath;
        server.confirmed = true;
        // 用户手动指定了有效启动程序：它就是一个可用的客户端，不再视为「需要重建」。
        server.incomplete = false;
        server.unavailable = false;
        if (server.packPath === server.path) server.packPath = '';
        /*
         * 用户重新指定了路径 → 撤销「主动清除」标记，恢复自动检测。
         * 这个标记只用来挡「自动填回」，不该让一行永久退出识别体系：
         * 用户重新选过就该和正常配置的行一样被扫描/自愈照顾。
         */
        server.pathClearedByUser = false;
      }
      const serverRoot = String(input?.root || '').trim();
      if (serverRoot) {
        let rootStat;
        try { rootStat = fs.statSync(serverRoot); } catch {}
        if (!rootStat || !rootStat.isDirectory()) throw new Error('自定义根目录不存在，请重新选择');
        server.root = serverRoot;
      } else if (serverPath) {
        /*
         * 手动选的是 exe，本体根往往在上面几层（鸣潮靠根下的
         * launcherDownloadConfig.json 认）。一律按 dirname 填会把 root 指到
         * Binaries 层，后面「点更新」就会判「不是官方客户端」（2026-11-17 报障）。
         */
        const kuroRoot = game.builtinKey === 'wutheringwaves'
          ? predownload.kuroInstallRoot({ path: serverPath })
          : '';
        server.root = kuroRoot || path.dirname(serverPath);
      }
      if (game.activeServerId === server.id && server.path) {
        game.target = server.path;
        game.workDir = server.root;
      }
      // 换了安装目录/启动程序，旧渠道的预下载状态不能再挂到新目录上（切服假状态）。
      if (prevPath !== server.path || prevRoot !== server.root) server.predownload = null;
      ensureServers(game);
      await getStore().saveNow();
      pushState(true);
      return { ...publicGame(game), warning };
    });

    ipcMain.handle('servers:clear-path', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再修改服务器');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      /*
       * 2026-12-02 修：清除后必须同步清掉 game.target / workDir。
       *
       * resetServerState 只清 server 自己的字段（path / root / packPath…），
       * 但 game.target 是「这个游戏点开始游戏时启动哪个 exe」的独立副本，
       * 由 servers:update（见上面 222 行）和切服逻辑各自维护。
       *
       * 漏清它的后果：界面上路径已经空了，game.target 却还指着旧 exe，
       * 于是 publicGame / 启动页仍把这行当成「可用」，用户点「清除路径」
       * 看不到任何变化 —— 这正是用户报的「无法清除路径」。
       *
       * 清空后让其它仍可用的行接手（优选当前 active 之外的官服），
       * 一支都没有就置空，交给前端显示「还没有可用客户端」。
       */
      const clearedPath = String(server.path || '');
      resetServerState(server);

      if (game.activeServerId === server.id || (game.target && game.target === clearedPath)) {
        const fallback = (game.servers || []).find(
          (item) => item !== server && item.path && targetExists(item.path)
        );
        if (fallback) {
          game.activeServerId = fallback.id;
          game.target = fallback.path;
          game.workDir = fallback.root || path.dirname(fallback.path);
        } else {
          /* 没有别的可用行：目标一并置空，别再指向一个已经被清掉的路径 */
          game.target = '';
          game.workDir = '';
        }
      }

      ensureServers(game);
      await getStore().saveNow();
      pushState(true);
      return publicGame(game);
    });

    ipcMain.handle('servers:remove', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再修改服务器');
      const target = game.servers.find((item) => item.id === input?.serverId);
      if (target?.builtinServer || game.builtin) {
        if (!target) throw new Error('没有找到这个服务器');
        /* 同 clear-path：内置行只清状态不清卡片，game.target 也要一并处理 */
        const removedPath = String(target.path || '');
        resetServerState(target);
        if (game.activeServerId === target.id || (game.target && game.target === removedPath)) {
          const fallback = (game.servers || []).find(
            (item) => item !== target && item.path && targetExists(item.path)
          );
          if (fallback) {
            game.activeServerId = fallback.id;
            game.target = fallback.path;
            game.workDir = fallback.root || path.dirname(fallback.path);
          } else {
            game.target = '';
            game.workDir = '';
          }
        }
        await getStore().saveNow();
        pushState(true);
        return publicGame(game);
      }
      if (game.servers.length <= 1) throw new Error('至少保留一个服务器配置');
      game.servers = game.servers.filter((server) => server.id !== input?.serverId);
      if (!game.servers.some((server) => server.id === game.activeServerId)) {
        game.activeServerId = game.servers[0]?.id || null;
        /* 被移除的正是当前活跃行：target 跟着换到接任的那一行，别留悬空路径 */
        const next = game.servers[0];
        if (next && next.path && targetExists(next.path)) {
          game.target = next.path;
          game.workDir = next.root || path.dirname(next.path);
        } else {
          game.target = '';
          game.workDir = '';
        }
      }
      ensureServers(game);
      await getStore().saveNow();
      pushState(true);
      return publicGame(game);
    });

    ipcMain.handle('servers:activate', async (_event, input) => {
      const selectedGame = getStore().data.games.find(item => item.id === input?.gameId);
      return require('./azur-switch').withChannelAction(selectedGame, 'switch', async () => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再切换服务器');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      // 鸣潮：这个渠道还没配置启动程序时，允许先由 ensureKuroRuntime 生成一份硬链接
      // 运行时。
      const kuroCanGenerate =
        game.builtinKey === 'wutheringwaves' &&
        ['official', 'bilibili'].includes(String(server.channel || '')) &&
        !targetExists(server.path);
      // 方舟台服：没配目录也允许「先生成一份」（以国服客户端为源）
      const arknightsTaiwanCanGenerate =
        game.builtinKey === 'arknights' && server.channel === 'taiwan';
      /*
       * 鸣潮的国际服 / WeGame 版不生成独立运行时（ensureKuroRuntime
       * 对这两个渠道直接 return false）。以前这里只看 path 存不存在就放行，
       * 切过去以后 target 指向空路径 —— 界面显示绿灯、点启动启动不了，
       * 而且 active 落在空行上，再也切不回官服。
       * 所以这两个渠道必须自己已经指着一个真实存在的客户端。
       */
      if (!kuroChannelSwitchable(game, server)) {
        throw new Error(
          `「${server.name || '这一行'}」还没有自己的客户端目录。` +
            '鸣潮的国际服和 WeGame 版不能靠硬链接生成，' +
            '请先在官方启动器或 WeGame 里装好，然后用「编辑」把这一行的路径指到它。'
        );
      }
      if (server.incomplete && game.builtinKey !== 'endfield' && !kuroCanGenerate && !arknightsTaiwanCanGenerate) {
        throw new Error('这个目录是资源替换包，不是完整客户端；请点这一行的下载按钮生成国际服客户端');
      }
      if (!server.path || !targetExists(server.path)) {
        if (game.builtinKey !== 'endfield' && !kuroCanGenerate && !arknightsTaiwanCanGenerate) {
          throw new Error('这个服务器还没有配置启动程序，先点“编辑”选择客户端');
        }
      }
      if (game.builtinKey === 'genshin' && server.channel === 'global') {
        /*
         * 生成国际服运行时可能要搬几十 GB：以前这里不传 onProgress，用户点「切换」
         * 只看到一个不动的转圈。现在照终末地那条路把进度发到同一个频道，
         * 界面上现有的切换提示条就能显示「百分比 + 已处理/总量 + 速度」。
         */
        const prepared = await prepareGenshinPackRuntime(game, server, (progress) =>
          send('endfield:progress', { ...progress, serverName: server.name })
        );
        if (prepared) {
          server.path = prepared.executable;
          server.root = prepared.runtimeRoot;
          server.runtimeLinked = true;
        }
      }
      if (game.builtinKey === 'endfield') {
        // 有可用路径时保持“尽力而为”：渠道包/基础客户端缺失不阻断已就绪服务器的切换；
        // 没有任何路径时才把自动生成的错误抛给用户看。
        // 旧单 work 混合目录绝不能算「已就绪、可以静默沿用」：它正是 B服 6 秒崩
        // 的配方。即使迁移没覆盖到的历史数据残留了指向它的路径，这里也要当作
        // 没有可用路径，让重建失败显式报错，而不是被「尽力而为」吞掉又启动旧目录。
        const hadPath =
          server.path &&
          targetExists(server.path) &&
          !isEndfieldLegacyWorkRoot(path.dirname(server.path));
        // 切服是「官服删了」最常走的入口：只剩运行时可用时必须能建
        const prepared = await ensureEndfieldChannelRuntime(game, server, { allowRuntimeBase: true }).catch((error) => {
          if (hadPath) return null;
          throw error;
        });
        if (prepared) {
          server.path = prepared.launchPath;
          server.root = prepared.runtimeRoot;
          // 官服直启自己客户端、没有生成独立运行时时不贴「差异运行时」标签
          server.runtimeLinked = !prepared.directBase;
        } else if (hadPath) {
          /*
           * 「尽力而为」分支：已经有可用路径，重建过程中出错就被 catch 成了 null。
           *
           * 这时 server.runtimeLinked 会停在旧值 —— 如果它的旧值是 false（配置回滚、
           * 从旧版本升级上来、手工动过 launcher-data.json），界面就会显示「缺独立目录」，
           * 可目录明明好好的。用户反馈的「硬链接完了还说不完整」有一部分就是这里：
           * 切服时悄悄把字段留成了 false。
           *
           * 判据统一走 endfieldClientReady（唯一权威），不再自己拼条件。
           */
          try {
            if (endfieldClientReady(game, server).ready) {
              if (server.runtimeLinked !== true || server.incomplete) {
                server.runtimeLinked = true;
                server.incomplete = false;
                writeLaunchLog(
                  `activate ${game.id}: ${server.name || server.id} 客户端已就绪，补回 runtimeLinked / incomplete 标记（${server.root}）`
                );
              }
            }
          } catch {
            /* 兜底修正失败不影响切服 */
          }
        }
      }
      // 明日方舟（2.4.0 合并）：官服 / B服 在同一套安装目录里，按终末地那套运行时
      // 方案复制出独立目录，大文件硬链接、渠道 SDK 换成目标服的。缺 B服 载荷时直接抛错。
      if (game.builtinKey === 'arknights') {
        // 同上：方舟硬链接运行时也要报进度，否则切服时界面一动不动
        await ensureArknightsRuntime(game, server, {
          onProgress: (progress) => send('endfield:progress', { ...progress, serverName: server.name }),
        });
      }
      // 鸣潮：官服 ↔ B服 互为源硬链接切服（99.24% 内容相同，实测切服只下约 1.3GiB）。
      // 国际服渠道不做互切（与国服 pak 全不同），ensureKuroRuntime 里直接原样返回。
      if (game.builtinKey === 'wutheringwaves') {
        await ensureKuroRuntime(game, server, {
          onProgress: (progress) => send('endfield:progress', { ...progress, serverName: server.name }),
        });
      }
      if (gameRegistry.supports('sophonRuntime', game.builtinKey)) {
        try {
          const repaired = await repairStaleServerLinks(server, (progress) =>
            send('endfield:progress', { ...progress, serverName: server.name })
          );
          if (repaired) {
            writeLaunchLog(
              `activate ${game.id}: 链接校验已重连 ${repaired.linked} 个，` +
                `内容不同保留 ${repaired.different} 个，失败 ${repaired.errors.length} 个`
            );
            if (repaired.different > 0) {
              send('toast', {
                type: 'info',
                message: `${server.name || '该渠道'}有 ${repaired.different} 个文件与已更新源版本不同，已保留本渠道版本；如需对齐，请使用该渠道自己的“检查更新 / 修复”。`,
              });
            }
          }
        } catch (error) {
          writeLaunchLog(`activate ${game.id}: 更新后链接校验失败：${error.message}`);
        }
      }
      /*
       * 版本号跟着当前客户端走。以前它是「一个游戏一个」，官服更到 7.2 再切到还是 7.1
       * 的国际服，启动页仍写着 v7.2 —— 看着像切了个假服。以目标客户端 config.ini
       * 为准重读一次；读不出来（非米哈游客户端 / 没这份 ini）就保持原值不动。
       */
      const clientVersion = clientChannel.gameVersionFromPath(server.path);
      if (clientVersion) {
        game.version = clientVersion;
        game.versionName = clientVersion;
      }
      /*
       * 切服后的渠道体检（同一桩 2026-11-16 报障：原神 官服 ↔ 国际服）。
       *
       * 这一行声明的渠道 vs 目标客户端自己声明的渠道。不一致说明这一行的路径指到了
       * 另一个服的客户端：两边账号态不在同一处，切过去就会看到「上次登录退回到很久以前、
       * 还要重新登录」。不阻断切换（用户可能就是想把这一行改指向别的目录），
       * 但必须落日志 + 说明白，否则下次还是只能猜。
       *
       * 只体检米哈游四款、只认 official/bilibili/global 三个 key：
       * 其它游戏的渠道 key 与 ini/目录名判定不同名，硬比会误报。
       */
      try {
        const chosenChannel = String(server.channel || '');
        const iniChannel = clientChannel.configChannelFromPath(server.path) || '';
        const hintChannel = clientChannel.pathChannelHint(server.path) || '';
        /*
         * 鸣潮的渠道不在 config.ini 里，写在
         * ThirdParty\KrPcSdk_Mainland\KRSDKRes\KRSDKConfig.json 里（KR_ChannelId
         * 19=官服 / 46=B服），国际服则是 ThirdParty\KrPcSdk_Global 目录。
         * 以前体检名单只有米哈游四款 → 鸣潮切服永远 ini=- hint=-，
         * 错配了也不提示。鸣潮用 kuroPacks.detectChannelOfSync（读本体根）。
         */
        const kuroChannel =
          game.builtinKey === 'wutheringwaves'
            ? (kuroPacks.detectChannelOfSync(kuroClientRootOf(server.path) || '') || '')
            : '';
        /*
         * 米哈游四款不能只看 config.ini。
         * 第三方三服切换器会把官服目录的 ini 改成 cps=bilibili，纯 ini 判定会
         * 把官服目录认成 B服 → 真机 zzz 官服目录 ini=bilibili、实际=official，
         * 于是点切换必弹「那个目录里是B服客户端，账号会串到另一个服」。
         * resolveChannelFromRoot 会拿渠道 SDK 复核，把这种「ini 被改过但没渠道件」
         * 的情形判回官服（evidence=config-conflict）。
         */
        const resolvedMihoyo =
          MIHOYO_CHANNEL_KEYS.indexOf(game.builtinKey) >= 0
            ? clientChannel.resolveChannelFromRoot(path.dirname(server.path))
            : null;
        const actualChannel =
          (resolvedMihoyo && resolvedMihoyo.channel) || iniChannel || kuroChannel || hintChannel;
        const mismatch =
          (MIHOYO_CHANNEL_KEYS.indexOf(game.builtinKey) >= 0 ||
            game.builtinKey === 'wutheringwaves') &&
          CHANNEL_PROBE_KEYS.indexOf(chosenChannel) >= 0 &&
          Boolean(actualChannel) &&
          chosenChannel !== actualChannel;
        writeLaunchLog(
          `activate ${game.id}: ${server.name || server.id} chosen=${chosenChannel || '-'} ` +
            `ini=${iniChannel || '-'} hint=${hintChannel || '-'}` +
            (mismatch ? ` MISMATCH actual=${actualChannel}` : '')
        );
        if (mismatch) {
          send('toast', {
            type: 'error',
            message:
              `「${server.name || '这一行'}」标的是${clientChannel.channelLabel(chosenChannel)}，` +
              `但那个目录里是${clientChannel.channelLabel(actualChannel)}客户端 —— ` +
              '切过去账号会串到另一个服（表现为登录记录退回、要重新登录）。请点“编辑”重新选目录。',
          });
        }
      } catch {
        /* 体检不许影响切换 */
      }
      /*
       * 切成功了：记下「用过切服」，并在这个用户还没表过态（null）时把对应游戏的
       * 渠道包自动更新打开。两个游戏各一个开关：只切过终末地的人，不该被顺手打开
       * 明日方舟那条。手动关掉的（false）保持关着 —— 用户明确表过态就不替他改。
       */
      getStore().data.settings.hasSwitchedServer = true;
      if (game.builtinKey === 'arknights') {
        if (getStore().data.settings.autoUpdateArknightsPacks == null) {
          getStore().data.settings.autoUpdateArknightsPacks = true;
        }
      } else if (getStore().data.settings.autoUpdateEndfieldPacks == null) {
        getStore().data.settings.autoUpdateEndfieldPacks = true;
      }
      /*
       * 蓝色星原：切换渠道 = 换启动器的 res/app_config.dat（整份复制 192/368 字节）。
       *
       * 蓝原的渠道身份完全由这个文件决定，用户实测只换它就能进另一个渠道，
       * launcher.exe 和其余 79 个文件都不用动。
       *
       * 必须在「保存 activeServer 之前」做：切不过去就别把 activeServerId 改掉，
       * 否则界面显示切到了 B服、实际启动器还是官服，用户会看到「切了但进的是官服」。
       */
      if (game.builtinKey === 'azurpromilia') {
        const azurSwitch = require('./azur-switch');
        const launcher = azurSwitch.resolveLauncher(
          getStore().data.settings || {},
          String(server.channel || 'official')
        );
        if (!launcher.ok) throw new Error(launcher.error);
        const outcome = await azurSwitch.applyChannelToLauncher({
          userData: app.getPath('userData'),
          channel: String(server.channel || 'official'),
          launcherDir: launcher.dir,
          onLog: (msg) => writeLaunchLog(msg),
        });
        if (!outcome.ok) {
          throw new Error(
            `切换到「${server.name || server.channel}」失败：${outcome.error}` +
              '（这一步要改官方启动器的渠道配置，改不了就没法用这个渠道启动游戏）'
          );
        }
        writeLaunchLog(
          `[azur] 渠道已切到 ${outcome.channelCode}（${outcome.changed ? '已写入' : '本来就对'}，配置来源 ${outcome.source}）`
        );
      }
      game.activeServerId = server.id;
      game.target = server.path;
      game.workDir = server.root || path.dirname(server.path);
      await getStore().saveNow();
      pushState(true);
      /*
       * 切完再问一次这个渠道有没有更新（不阻塞返回，界面先切过去）。
       * 以前这一步要等 30 分钟的自动检查，切到落后的那个服时按钮不会变「更新游戏」。
       */
      setTimeout(() => {
        refreshPredownloadAfterSwitch(game).catch(() => {});
      }, 400);
      return publicGame(game);
      });
    });

    ipcMain.handle('servers:link', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再建立硬链接');

      // 检测与执行共用同一套根目录解析
      const { sourceRoot, targetRoot, sourceName, targetName } = resolveLinkRoots(game, input);

      const jobId = crypto.randomUUID();
      const signal = createCancelSignal();
      getLinkJobs().set(jobId, signal);
      send('link:progress', {
        jobId,
        gameId: game.id,
        phase: 'scan',
        processed: 0,
        total: 0,
        linked: 0,
        savedBytes: 0,
        skipped: 0,
        current: '正在扫描两个客户端…',
      });

      try {
        const skipFile = input?.sourceRoot || input?.targetRoot
          ? null
          : (rel) => {
              try { return require('./runtime').mustCopyNotLink(rel); } catch { return false; }
            };
        const result = await linkTrees({
          sourceRoot,
          targetRoot,
          mode: input?.mode === 'fast' ? 'fast' : 'full',
          skipFile,
          signal,
          onProgress: (progress) => {
            /*
             * 硬链接也走计量器（sendProgress）：这条链路以前只发 processed/total 文件数，
             * 面板三行里的「下载」行就拿不到字节量，只会在硬链接生成时显示一行干巴巴的文字。
             * link.js 现在已经按目标文件大小累加 bytesDone/totalBytes，这里补上速度与剩余时间。
             */
            sendProgress('link:progress', jobId, {
              gameId: game.id,
              ...progress,
              sourceName,
              targetName,
            });
          },
        });
        /*
         * 2026-11-26：给「运行时目录」补基本体记录。
         * 以前用「硬链接生成一份」把目标指到 VelaRuntimes\<游戏>\<渠道> 后，
         * originalRoot 是空的 —— 之后的一致性检查、预下载复用都找不到本体，
         * 只能静默跳过。这里在链接成功后补上源目录（只补空值，不覆盖用户已有记录）。
         */
        try {
          const target = (game.servers || []).find((s) => s.id === input?.targetId);
          const source = (game.servers || []).find((s) => s.id === input?.sourceId);
          const targetRoot = String(target?.root || '');
          if (
            target &&
            source &&
            source.root &&
            /[\\/]velaruntimes[\\/]/i.test(targetRoot) &&
            !String(target.originalRoot || '').trim()
          ) {
            target.originalRoot = source.root;
            target.runtimeLinked = true;
            await getStore().saveNow();
            pushState(true);
          }
        } catch {
          /* 记账失败不影响链接结果 */
        }
        send('link:done', { jobId, gameId: game.id, ...result });
        return { ok: true, jobId, ...result };
      } catch (error) {
        send('link:done', { jobId, gameId: game.id, ok: false, error: error.message });
        throw error;
      } finally {
        getLinkJobs().delete(jobId);
      }
    });

    ipcMain.handle('servers:link-preview', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再检测');
      const { sourceRoot, targetRoot, sourceName, targetName } = resolveLinkRoots(game, input);

      const jobId = crypto.randomUUID();
      const signal = createCancelSignal();
      getLinkJobs().set(jobId, signal);
      const sendPreview = (payload) => send('link:preview-progress', { jobId, gameId: game.id, sourceName, targetName, ...payload });

      try {
        const skipFile = input?.sourceRoot || input?.targetRoot
          ? null
          : (rel) => {
              try { return require('./runtime').mustCopyNotLink(rel); } catch { return false; }
            };
        const result = await previewTrees({
          sourceRoot,
          targetRoot,
          mode: input?.mode === 'fast' ? 'fast' : 'full',
          skipFile,
          signal,
          onProgress: sendPreview,
        });
        send('link:preview-done', { jobId, gameId: game.id, ...result });
        return { ok: true, jobId, ...result };
      } catch (error) {
        send('link:preview-done', { jobId, gameId: game.id, ok: false, error: error.message });
        throw error;
      } finally {
        getLinkJobs().delete(jobId);
      }
    });

    ipcMain.handle('servers:prepare-endfield', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game || game.builtinKey !== 'endfield') throw new Error('这个功能只用于明日方舟：终末地');
      if (await pruneStaleRunning()) pushState(true);
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再切换服务器');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      if (server.channel === 'official') throw new Error('官服请直接指定官服客户端');

      if (!ENDFIELD_PACK_NAMES[server.channel]) throw new Error('这个服务器没有对应的渠道差异包');

      // 渠道包缺失时会在 ensureEndfieldChannelRuntime 里现下（它自己调
      // ensureEndfieldPackFor），这里不再重复准备一遍。
      // 基础客户端的挑选、每渠道运行时目录的位置与重叠校验，也全部在那边统一做
      // —— 它本来就是「启动游戏」时走的那条路，两条路合一才不会慢慢走偏。
      /*
       * 手动「重新生成」传 forceRuntime:true，强制从最新官服本体整树重建该渠道的
       * 独立运行时；buildEndfieldChannelRuntime 会把旧目录的 Endfield_Data\Persistent
       * （用户下好的语音包 + 游戏自己维护的索引）整体搬到 staging 再就位，不会丢下载内容。
       */
      try {
        const result = await ensureEndfieldChannelRuntime(game, server, {
          runtimeRoot: input?.runtimeRoot,
          forceRuntime: true,
          allowRuntimeBase: true,
        });
        ensureServers(game);
        await getStore().saveNow();
        pushState(true);
        return {
          ok: true,
          runtimeRoot: result.runtimeRoot,
          path: result.launchPath,
          linked: result.linked || 0,
          overlay: result.overlay || 0,
          packDownloaded: result.packDownloaded || false,
        };
      } catch (error) {
        pushState(true);
        throw error;
      }
    });

    ipcMain.handle('servers:prepare-sophon', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (game.builtinKey === 'endfield') return prepareEndfieldRuntimeJob(game, input);
      if (game.builtinKey === 'arknights') return prepareArknightsRuntimeJob(game, input);
      /*
       * 鸣潮同样有自己的清单（库洛 index.json），走自己的硬链接生成，
       * 但对外的表现要和别的游戏一致：estimate 给空间判断，真跑走 sophon:progress，
       * 界面那一屏（openSophonModal）自己负责阶段条与完成后收起。
       */
      if (game.builtinKey === 'wutheringwaves') return prepareKuroRuntimeJob(game, input);
      /*
       * 蓝色星原：官方托管体系里唯一能做的「多服」能力就是本地硬链接。
       * 它没有可用的远端逐文件清单，所以只链相同文件、不补差异分块 ——
       * 差异文件留在原地，正好当成「哪些文件两渠道不一样」的清单。
       * 不加这一行的话，蓝原点「硬链接生成一份」会掉进下面那句
       * 「这个游戏没有接入 Sophon 清单」，界面只把按钮置灰。
       */
      if (game.builtinKey === 'azurpromilia') return prepareAzurRuntimeJob(game, input);
      /*
       * 白银之城：三渠道各有一份实测快照，但包体不是同一份（官服 12-09 全量 42.8GB /
       * B服 11-28 精简 1.19GB / 国际服 12-12 独立 CDN），所以走自己的 job，
       * 由它先比两边 build：相同才整树硬链接 + 按渠道清单补差异，不同直接拒绝并说明原因。
       */
      if (game.builtinKey === 'silverpalace') return prepareSilverRuntimeJob(game, input);
      /*
       * 崩坏3 也要能「生成差异客户端」：用户 2026-11-16 定的规则是崩坏3 的 link（硬链接）
       * 对 official / bilibili / global 三个渠道全开 —— 硬链接只是本地文件操作，
       * 不依赖官方远端清单，所以不必像 download/update 那样限死在官服。
       */
      /* 2026-12-02：星布谷地（hyg）同样走这套 Sophon 差异客户端链路 ——
       * 它官服 / 国际服都有官方清单，渠道闸由下面 gameChannels 的 link + download 把关。 */
      if (!gameRegistry.supports('sophonRuntime', game.builtinKey)) {
        throw new Error('这个游戏没有接入 Sophon 清单');
      }
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再准备服务器');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      /*
       * 渠道判据统一从 game-channels.js 的能力表拿，不再在这里写死 official/bilibili/global：
       * 用户 2026-11-16 定的规则里，「生成差异客户端」这件事其实同时要求两件事，缺一不可：
       *   1. link     —— 要把基础客户端里的同内容文件硬链接过去（本地文件操作，所以崩坏3 三渠道全开）；
       *   2. download —— 剩下的差异分块只能从**该渠道自己的**官方 CDN 清单拉，没有清单就下不到东西。
       * 只看 link 是不够的：崩坏3 的 link 三渠道全开，但官方 HoYoPlay 只给 bh3_cn 清单
       * （见 game-channels.js 里 bh3 的注释），B服 / 国际服的差异分块根本无处可下。
       * 不加 download 这一条的话，崩坏3 B服 会一路走到 prepareSophon 内部，
       * 再被 CHANNELS 守卫拦成一句「这个服务器没有 Sophon 清单」—— 对用户毫无指向性。
       * 两句用同一个错误文案，界面和文档都按这句话写过。
       */
      if (!gameChannels.can(game.builtinKey, server.channel, 'link')) {
        throw new Error('这个渠道暂时不支持生成差异客户端');
      }
      if (!gameChannels.can(game.builtinKey, server.channel, 'download')) {
        throw new Error('这个渠道暂时不支持生成差异客户端');
      }
      // 基础客户端优先取本行记住的真实安装目录，再取官服、B服和其它渠道。
      // 不能只看 item.path：生成成功后该行 root/path 会指向独立运行时，而
      // originalRoot/rootDir 才是下次生成、更新复用所需的真实源。
      const remembered = runtimeState.runtimeSourceRoot(server);
      const orderedRows = [
        ...game.servers.filter((item) => item.id !== server.id && item.channel === 'official'),
        ...game.servers.filter((item) => item.id !== server.id && item.channel === 'bilibili'),
        ...game.servers.filter((item) => item.id !== server.id && !['official', 'bilibili'].includes(item.channel)),
      ];
      const roots = [];
      if (remembered) roots.push(remembered);
      for (const item of orderedRows) {
        const source = runtimeState.runtimeSourceRoot(item);
        if (source) roots.push(source);
        if (item.root && item.runtimeLinked !== true && !/[\\/]velaruntimes[\\/]/i.test(item.root)) roots.push(item.root);
      }
      const baseRoot = [...new Set(roots.map((value) => path.resolve(value)))].find((root) => {
        try {
          return fs.statSync(root).isDirectory() && fs.readdirSync(root).some((name) => /\.exe$/i.test(name));
        } catch {
          return false;
        }
      });
      if (!baseRoot) {
        throw new Error(
          '没有找到可以当作基础的客户端。生成国际服 / B服 需要一份已安装的客户端当基础：请先在任意一服那一行点“编辑”选择已经装好的客户端（官服、国际服或 B服 都行）。'
        );
      }
      const base = { root: baseRoot, channel: orderedRows.find((item) => runtimeState.runtimeSourceRoot(item) === baseRoot)?.channel || '' };

      // 基础客户端和目标目录重合时，生成过程会把基础客户端本身清空，必须先拦住。
      const runtime = runtimePaths(base.root, game.builtinKey, server.channel, input?.runtimeRoot);
      if (!runtime.sameDrive) {
        throw new Error(`运行时目录必须和基础客户端在同一个磁盘（${runtime.baseDrive}），请在设置里修改“运行时目录”`);
      }
      const targetRoot = runtime.target;
      if (path.resolve(base.root).toLowerCase() === path.resolve(targetRoot).toLowerCase()) {
        throw new Error('运行时目录不能和基础客户端是同一个目录，请换个“运行时目录”再试');
      }

      /*
       * 只做预估，不真跑：界面里先告诉用户目标盘还剩多少、基础客户端有多大，
       * 免得跑到一半才发现空间不够。只读本地信息，不走网络。
       */
      if (input?.estimate) {
        return estimateRuntimeSpace(base.root, targetRoot);
      }

      const jobId = String(input?.jobId || crypto.randomUUID());
      const signal = createCancelSignal();
      sophonJobs.set(jobId, signal);
      beginBackgroundTask();
      send('sophon:progress', {
        jobId,
        phase: 'start',
        current: '正在读取官方清单…',
        processed: 0,
        total: 0,
      });
      try {
        /*
         * 崩坏3 不能走 prepareBilibiliRuntime：那条路最后要读 CHANNELS[gameKey].bilibili
         * 装渠道 SDK 并改写 config.ini，而 sophon.js 的 CHANNELS.bh3 只有 official 一项
         * （HoYoPlay 体系里没有崩坏3 B服），走进去就是 undefined.bilibili 直接崩。
         * 用户 2026-11-16 的规则是崩坏3 的 link（硬链接）三渠道全开，但 download/update
         * 只官服 —— 所以崩坏3 的 B服 / 国际服只做本地文件层面的生成，落到 prepareSophon 分支，
         * 由它自己的清单守卫给出明确报错，而不是在这里拼一个渠道 SDK 出来。
         */
        const result =
          server.channel === 'bilibili' && base.channel === 'official' && game.builtinKey !== 'bh3'
            ? await prepareBilibiliRuntime({
                gameKey: game.builtinKey,
                baseRoot: base.root,
                targetRoot,
                cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
                signal,
                onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
              })
            : await prepareSophon({
                gameKey: game.builtinKey,
                channel: server.channel,
                baseRoot: base.root,
                targetRoot,
                // 除了当基础的那份，其它渠道客户端里也有大量同内容文件，一并拿来硬链接
                linkSources: externalLinkSources(game, server, targetRoot),
                cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
                audioLanguages: getStore().data?.settings?.audioLanguages,
                // 绝区零那 111 份分类剧情资源（约 19.73GB）要不要一起装。默认不装。
                includeStoryResources: storyResourcesEnabled(game, server),
                signal,
                onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
              });
        if (signal.cancelled) return { ok: false, cancelled: true };
        if (!result.executable) throw new Error('清单安装完成，但没有找到游戏启动程序');
        server.path = result.executable;
        server.root = targetRoot;
        server.sophonVersion = result.tag;
        /*
         * 绝区零国际服：补 ZenlessZoneZero_Data\Persistent 层（2026-12-02）。
         *
         * 绝区零的资源分两层：StreamingAssets（安装包自带、只读）和 Persistent
         * （游戏按当前渠道清单自己落位的运行时层）。上面 prepareSophon 只按官方清单
         * 铺了第一层，Persistent 是空的 —— 游戏启动后会按国际服清单把 20 多 G
         * 重新下一遍到 Persistent。这就是「切服后进游戏还要下 20G」的根因。
         *
         * 用实测基线清单把这一层铺好：2,159 个文件里 1,888 个能从官服同名同大小复用
         * （22.49 GB），剩 271 个（1.27 GB）留给游戏自己补，不再阻塞。
         */
        try {
          const zzzPersist = require('./zzz-global-persistent');
          if (zzzPersist.neededFor({ gameKey: game.builtinKey, channel: server.channel })) {
            send('sophon:progress', {
              jobId,
              phase: 'persistent',
              processed: 0,
              total: 0,
              current: '正在补齐绝区零国际服资源层（避免进游戏重复下载）…',
            });
            const persist = await zzzPersist.applyGlobalPersistent({
              targetRoot,
              baseRoot: base.root,
              linkSources: externalLinkSources(game, server, targetRoot),
              onLog: (msg) => writeLaunchLog(msg),
              onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
              signal,
            });
            if (persist.ok) {
              writeLaunchLog(
                `[zzz] Persistent 层补齐：复用 ${persist.copied} 个 / 已就绪 ${persist.present || 0} 个` +
                  ` / 留给游戏自补 ${persist.missing} 个`
              );
            } else {
              writeLaunchLog(
                `[zzz] Persistent 层补齐未完全成功：${(persist.errors || []).slice(0, 3).join('；')}`
              );
            }
          }
        } catch (error) {
          /* 补齐失败不能把已经生成好的运行时判死：游戏自己也能补，只是要多下点 */
          writeLaunchLog(`[zzz] Persistent 层补齐异常：${error.message}`);
        }
        /*
         * 生成成功后必须把判据类的标记一并写干净，否则下一次 discoverBuiltinServers
         * 会用「上一次留下的坏标记」把刚生成好的这一行重新判成异常：
         *   - runtimeLinked：终末地 needsRuntime、以及米哈游渠道运行时的自证标记，
         *     生成出来的就是独立硬链接运行时，这里必须是 true；
         *   - unavailable：之前 exe 短暂不在时打上的「暂时不可用」，现在文件在了要清掉；
         *   - incomplete / packPath：同理会残留成「客户端不完整 / 需要重建」。
         * 用户实测：B服 生成完一直显示「目录已不在 / 客户端不完整」，就是这些标记没写。
         */
        runtimeState.rememberRuntimeSource(server, base.root, targetRoot);
        server.rootDir = base.root;
        server.originalRoot = server.originalRoot || base.root;
        server.runtimeLinked = true;
        server.incomplete = false;
        server.packPath = '';
        server.unavailable = false;
        await runtimeState.clearRuntimeStale(server);
        game.activeServerId = server.id;
        game.target = result.executable;
        game.workDir = targetRoot;
        ensureServers(game);
        await getStore().saveNow();
        pushState(true);
        send('sophon:progress', {
          jobId,
          phase: 'done',
          processed: result.files,
          total: result.files,
          linked: result.linked,
          downloaded: result.downloaded,
          bytesDone: result.totalBytes,
          totalBytes: result.totalBytes,
          current: '完成',
        });
        return { ok: true, ...result };
      } finally {
        endBackgroundTask();
        sophonJobs.delete(jobId);
      }
    });

    ipcMain.handle('servers:update-sophon', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game || !gameRegistry.supports('sophonRuntime', game.builtinKey)) {
        throw new Error('这个游戏没有接入 Sophon 更新');
      }
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再更新');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server || !server.root || !server.path || !targetExists(server.path)) {
        throw new Error('这个服务器还没有可更新的客户端');
      }
      /*
       * 渠道判据交给能力表的 update 能力，不再写死「bh3 只认 official」。
       * 用户 2026-11-16 定的规则：原神 / 星铁 / 绝区零三渠道都能更新（官方 HoYoPlay
       * 对 hk4e / hkrpg / nap 都发 *_global 清单，已实网验证）。
       * 崩坏3 2026-11-17 实测补上国际服（sg-hyp-api 的 bh3_global 本体
       * game_id=5TIVvvcwtM，launcher=VYTpXlbWo8，参考本机 Starward 源码
       * src/Starward.Core/HoYoPlay/GameId.cs:25-30），所以官服 / 国际服都能更新；
       * B服在三个 B服 launcher 下都查不到崩坏3，只有 B服会走到下面这句专属文案
       * （其它游戏给通用文案，方便用户直接看懂该去哪儿更新）。
       */
      if (server.channel && !gameChannels.can(game.builtinKey, server.channel, 'update')) {
        if (game.builtinKey === 'bh3') {
          throw new Error('崩坏3 本体更新支持官服 / 国际服，B服请使用 B 站官方启动器更新');
        }
        throw new Error(
          `${game.name || '这个游戏'}的${clientChannel.channelLabel(server.channel)}没有官方 Sophon 更新清单，请用对应官方启动器更新`
        );
      }
      /*
       * 动手之前先探一下「这个目录到底让不让我们写」。
       *
       * 不探的话，权限问题会在下载完几十 GB、开始替换文件的那一刻才爆出来，报错还被
       * Node 说成「文件被其它程序占用」，用户把所有程序都关掉也修不好（2026-11-11 报障）。
       * 预检只做只读探测（试建临时文件 + 试改名已有可执行文件再改回来），不删用户任何东西。
       *
       * 这里不自动提权：UAC 弹在开始之前是最佳时机，但由界面决定要不要弹 —— 主进程只把
       * 结论告诉界面，界面弹「以管理员身份重启并继续更新」，用户点了才走 app:relaunch-admin。
       */
      if (!currentElevation()) {
        const probe = await probeUpdateWritable(server.root);
        if (probe.blocked) {
          writeLaunchLog(`update ${game.id}: 写权限预检未过 → ${probe.reason}`);
          return {
            ok: false,
            code: 'NEED_ELEVATION',
            reason: probe.reason,
            root: server.root,
            gameId: game.id,
            serverId: server.id,
          };
        }
      }
      const jobId = String(input?.jobId || crypto.randomUUID());
      const signal = createCancelSignal();
      sophonJobs.set(jobId, signal);
      beginBackgroundTask();
      /*
       * 别的渠道客户端（官服 / B服 / 国际服）可以作为硬链接源：
       * 官方同一个构建产物的资源包逐字节相同，另一份已经更新过的话，
       * 这次更新只需要链接、不需要为同一份内容再下一次。
       */
      const linkSources = externalLinkSources(game, server, server.root);
      if (linkSources.length) {
        writeLaunchLog(`update ${game.id}: 可用复用源 ${linkSources.length} 份 → ${linkSources.join(' ; ')}`);
      }
      /*
       * 更新时以「客户端自己声明的渠道」为准，不跟着服务器行的标签走。
       *
       * 行的 channel 是启动器推断/用户手选的，可能错配（比如 B服 那一行挂着官服客户端）；
       * 而 prepareSophon 收尾会用这个 channel 整份重写 config.ini ——
       * 只要标签错一次，就会把玩家的官服客户端改写成 B服，之后每次登录都要先弹一次
       * 「二级地址解析失败」再回退。config.ini 里读不到渠道时才回退到行标签。
       *
       * 2026-11-26 补：只看 config.ini 会被第三方三服切换器的残留骗到 ——
       * 官服目录的 cps 被改成 bilibili、目录里却没有 B站渠道件（本机绝区零就是这个
       * 形状：ini=bilibili、无 BLPlatform64）。纯 ini 会把官服客户端当 B服，
       * 按 B服清单更新、收尾还把 config.ini 整份重写成 cps=bilibili，等于改坏官服。
       * 米哈游四款先走文件层复核（ini + 渠道 SDK），取不到再退回 ini / 行标签。
       */
      let actualChannel = '';
      if (server.channel !== 'custom') {
        const byFile = clientChannel.resolveChannelFromRoot(path.dirname(server.path));
        actualChannel = (byFile && byFile.channel) || clientChannel.configChannelFromPath(server.path) || '';
      }
      actualChannel = actualChannel || server.channel;
      if (actualChannel !== server.channel) {
        writeLaunchLog(
          `update ${game.id}: 行标签 ${server.channel} 与客户端实际渠道 ${actualChannel} 不一致，按客户端渠道更新`
        );
      }
      /*
       * 之前预下载过的话，产物就在这里吃掉：
       *   - 分块模式：chunk/ 里就是新版本的分块，命中的 0 流量，缺的才联网补；
       *   - 补丁模式：ldiff/ 里是官方给的差量补丁包，就地打比按块下省一半。
       * 两者都没有时两个判据都是 false，这里整段跳过，行为与原来完全一致。
       */
      if (
        predownload.hasCache({ gameKey: game.builtinKey, channel: actualChannel, installRoot: server.root }) ||
        predownload.hasPatchCache({ gameKey: game.builtinKey, channel: actualChannel, installRoot: server.root })
      ) {
        try {
          const appliedResult = await predownload.apply({
            gameKey: game.builtinKey,
            channel: actualChannel,
            installRoot: server.root,
            cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
            audioLanguages: getStore().data?.settings?.audioLanguages,
            includeCategory: storyResourcesEnabled(game, server),
            // 预下载产物 + 别的渠道客户端的同内容文件，两条路都能省掉下载
            linkSources,
            signal,
            onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
          });
          if (signal.cancelled) return { ok: false, cancelled: true };
          if (appliedResult?.ok) {
            server.predownload = null;
            game.version = appliedResult.tag;
            game.versionName = appliedResult.tag;
            game.lastOfficialSync = Date.now();
            if (game.activeServerId === server.id) {
              game.target = server.path;
              game.workDir = server.root;
            }
            await getStore().saveNow();
            pushState(true);
            syncOfficialGame(game, []).catch(() => {});
            send('sophon:progress', {
              jobId,
              phase: 'done',
              processed: appliedResult.files,
              total: appliedResult.files,
              linked: 0,
              downloaded: appliedResult.applied,
              skipped: appliedResult.skipped,
              current: `预下载内容已应用完成（复用分块 ${appliedResult.reusedChunks} 个）`,
            });
            // 预下载内容落进真实安装目录后，链接运行时要失效（与 predownload:apply 同一语义）
            invalidateRuntimesAfterUpdate(game, server, server.root);
            return { ok: true, ...appliedResult, patched: true, fromPredownload: true };
          }
        } catch (error) {
          writeLaunchLog(`update ${game.id}: predownload apply fallback: ${error.message}`);
        }
      }
      try {
        /*
         * ldiff 预修补：把「本地已有旧文件 + 官方给了本地版本补丁」的那批文件就地改成新内容。
         *
         * 它**不是**一次完整更新 —— 补丁清单只覆盖有差分的文件，没差分的文件不在清单里，
         * 所以绝不能像以前那样 patch 完就宣布更新完成（那会漏文件还报成功）。
         * 这里只当省钱预处理用，后面必须照常跑 prepareSophon 做最终校验：
         * 被这里改对的文件会走 quickFileMatches → skipped，其余走本地 chunk 复用 / 联网补下。
         *
         * 原神 7.0.0 → 7.1.0 实测：1151 个文件可修补；这些文件走 chunk 要下 37.26GB（压缩后、按
         * chunk id 去重），ldiff 补丁只要 9.32GB，省流 27.94GB（75.0%）。
         *
         * 判据与 Starward / Collapse 保持一致：**不看 enable_ldiff**。
         * 那两家一个只在 GameConfig 里声明了这个字段却从没读过（Starward），
         * 一个连字段都没解析（Collapse）；它们真正的判据是「补丁清单里有没有当前版本」，
         * 也就是下面 applyHdiffPrepass 内部按 diff_tags 判的那一步。
         * 官方配置说别用、但清单里确实给了你当前版本的补丁 —— 那这份补丁就是能用的。
         * 没给（崩坏3 这类真没补丁的）会在里面以 version-not-patchable 干净退出，
         * 不会白算一轮 md5：那一步在读完分支信息之后、扫盘之前。
         */
        let ldiff = null;
        try {
          const userEnabled = getStore().data?.settings?.enableLdiff !== false;
          if (userEnabled) {
            ldiff = await applyHdiffPrepass({
              gameKey: game.builtinKey,
              channel: actualChannel,
              installRoot: server.root,
              cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
              // 预下载时先存下的补丁包在这儿：命中就不用再下一遍
              patchRoot: path.join(server.root, 'ldiff'),
              audioLanguages: getStore().data?.settings?.audioLanguages,
              includeStory: storyResourcesEnabled(game, server),
              // 别的渠道已经更到目标版本时，这批文件直接硬链接，别去下增量补丁
              linkSources,
              signal,
              onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
            });
            if (ldiff?.ok && (ldiff.applied > 0 || ldiff.linked > 0)) {
              writeLaunchLog(
                `update ${game.id}: ldiff 修补 ${ldiff.applied} 个文件，` +
                  `硬链接复用 ${ldiff.linked || 0} 个，补丁 ${ldiff.patchBytes} 字节，省流 ${ldiff.saveBytes} 字节`
              );
            } else if (ldiff?.reason) {
              writeLaunchLog(`update ${game.id}: ldiff 跳过（${ldiff.reason}）`);
            }
          } else {
            writeLaunchLog(`update ${game.id}: 跳过 ldiff（用户在设置里关掉了），走纯 chunk`);
          }
        } catch (error) {
          writeLaunchLog(`update ${game.id}: ldiff 预处理失败，退回纯 chunk：${error.message}`);
        }
        if (signal.cancelled) return { ok: false, cancelled: true };
        const result = await prepareSophon({
          gameKey: game.builtinKey,
          // 同理：写回 config.ini 用的就是这个 channel，必须取客户端真实渠道
          channel: actualChannel,
          baseRoot: server.root,
          targetRoot: server.root,
          cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
          audioLanguages: getStore().data?.settings?.audioLanguages,
          // 必须和安装那条路径用同一个取值，否则会出现「安装时不装、一更新就补 19.73GB」
          includeStoryResources: storyResourcesEnabled(game, server),
          linkSources,
          signal,
          onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
        });
        if (signal.cancelled) return { ok: false, cancelled: true };
        if (result.externalLinked) {
          writeLaunchLog(
            `update ${game.id}: 从其它渠道客户端硬链接复用 ${result.externalLinked} 个文件（${(
              Number(result.externalBytes || 0) / 1024 ** 3
            ).toFixed(2)} GB），没走下载`
          );
        }
        if (game.activeServerId === server.id) {
          const exe = result.executable || server.path;
          game.target = exe;
          game.workDir = server.root;
          server.path = exe;
        }
        game.version = result.tag;
        game.versionName = result.tag;
        // 更新成功后同步服务器实际版本：以前只有「生成一份」会写这个字段，
        // 更新不写，本地更到 7.2 了服务器还挂着上次生成的 7.1.0
        server.sophonVersion = result.tag;
        game.lastOfficialSync = Date.now();
        await getStore().saveNow();
        pushState(true);
        // 本体文件被刷过：终末地清 base 签名；其它游戏精确标记关联运行时待校验。
        invalidateRuntimesAfterUpdate(game, server, server.root);
        syncOfficialGame(game, []).catch(() => {});
        // 把 ldiff 的战果带回去，界面上能显示「其中 N 个文件是本地补丁修好的，省流 X」。
        if (ldiff?.ok && ldiff.applied > 0) {
          return {
            ok: true,
            ...result,
            ldiff: {
              applied: ldiff.applied,
              failed: ldiff.failed,
              // 从别的渠道客户端硬链接过来的文件数：这批既没下补丁、也没走 chunk
              linked: ldiff.linked || 0,
              patchBytes: ldiff.patchBytes,
              saveBytes: ldiff.saveBytes,
              localVersion: ldiff.localVersion,
            },
          };
        }
        return { ok: true, ...result };
      } finally {
        endBackgroundTask();
        sophonJobs.delete(jobId);
      }
    });

    /*
     * 蓝色星原：检查更新 / 预下载 / 更新都交给官方启动器自己跑。
     *
     * 为什么不在我们这边实现（2026-12-12 核实过官方启动器 main.js）：
     *   版本信息在 /pc-launcher/client/gameversion/packageconfig，
     *   预下载在 /pc-launcher/client/gameversion/pre/check，
     *   请求头要 timestamp + sign，sign = cutils.extApi3(timestamp + querystr + utoken)。
     *   extApi3 是官方启动器自带的原生模块，utoken 是它的登录态 —— 我们自己算签名
     *   等于重写半个官方客户端，而且不登录必然 401。
     * 所以走和「启动游戏」同一条 CDP 通道：拉起官方启动器，用它的 r2m.* IPC 触发，
     * 让它自己校验 / 下载 / 安装，我们只把状态读回来做提示（进度在官方窗口里看）。
     */
    ipcMain.handle('servers:azur-task', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game || game.builtinKey !== 'azurpromilia') {
        throw new Error('这个游戏没有接入蓝色星原官方任务');
      }
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，请先关闭游戏再操作');
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) throw new Error('没有找到这个服务器');
      if (!server.channel) throw new Error('这个服务器还没有选渠道，无法确认该用哪一套官方启动器');
      if (!server.root && !server.path) {
        throw new Error('先给这个渠道选好安装目录（用来确认官方启动器在哪），再操作更新 / 预下载');
      }

      const azurSwitch = require('./azur-switch');
      const channelCode = azurSwitch.channelToCode(server.channel);
      if (!channelCode) throw new Error(`蓝色星原没有「${server.channel}」这个渠道`);

      const settings = getStore().data.settings || {};
      const manualDir = String(settings.azurLauncherDir || '').trim();
      const manualExe = String(settings.azurLauncherExe || '').trim() ||
        (manualDir ? path.join(manualDir, 'launcher.exe') : '');

      const task = String(input?.task || 'check');
      const result = await require('./azur-launcher').runLauncherTask({
        channelCode,
        customLauncher: manualExe,
        task,
        onLog: (msg) => writeLaunchLog(msg),
      });
      writeLaunchLog(
        `azur-task ${task} → ${JSON.stringify({
          ok: result.ok,
          reason: result.reason || '',
          btnState: result.btnState || '',
          preDownloadState: result.preDownloadState || '',
        })}`
      );
      return result;
    });

    ipcMain.handle('servers:pause-sophon', async (_event, input) => {
      const job = sophonJobs.get(String(input?.jobId));
      if (!job) return false;
      job.paused = input?.paused === true;
      return true;
    });

    ipcMain.handle('servers:cancel-sophon', async (_event, jobId) => {
      const job = sophonJobs.get(String(jobId));
      if (!job) return false;
      job.cancelled = true;
      return true;
    });

    ipcMain.handle('servers:download-estimate', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (!DOWNLOADABLE_KEYS()[game.builtinKey]) throw new Error('这款游戏暂不支持自动下载，请前往官网下载安装');
      const installDir = path.resolve(String(input?.installDir || '').trim());
      if (!installDir || installDir === path.parse(installDir).root) {
        throw new Error('请先选择一个安装目录');
      }
      const server = serverForDownload(game, String(input?.channel || ''));
      const engine = engineFor(game.builtinKey, server.channel);
      if (!engine) throw new Error('这个渠道暂不支持自动下载，请前往官网下载安装');
      const summary = await estimateDownloadBytes(game, server, engine, installDir);
      return {
        ok: true,
        engine,
        ...summary,
        freeBytes: await driveFreeBytes(installDir),
        installDir,
      };
    });

    ipcMain.handle('servers:download-game', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到这个游戏');
      if (!DOWNLOADABLE_KEYS()[game.builtinKey]) throw new Error('这款游戏暂不支持自动下载，请前往官网下载安装');
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再下载');
      const server = serverForDownload(game, String(input?.channel || ''));
      const engine = engineFor(game.builtinKey, server.channel);
      if (!engine) throw new Error('这个渠道暂不支持自动下载，请前往官网下载安装');
      const installDir = path.resolve(String(input?.installDir || '').trim());
      if (!installDir || installDir === path.parse(installDir).root) {
        throw new Error('请先选择一个安装目录');
      }
      await assertDirWritable(installDir);

      const jobId = String(input?.jobId || crypto.randomUUID());
      const signal = createCancelSignal();
      // 信号登记进 sophonJobs：现有的 servers:pause-sophon / servers:cancel-sophon 直接生效
      sophonJobs.set(jobId, signal);
      beginBackgroundTask();
      send('sophon:progress', { jobId, phase: 'start', current: '正在读取官方清单…', processed: 0, total: 0 });
      try {
        /*
         * 同盘空间校验：全新安装要下整个客户端，剩余空间必须盖得住清单总大小。
         * 清单请求有缓存（sophon-cache / 接口本身很轻），多读一次不亏。
         */
        const summary = await estimateDownloadBytes(game, server, engine, installDir);
        const freeBytes = await driveFreeBytes(installDir);
        const needBytes = Number(summary.totalBytes) || 0;
        if (needBytes > 0 && freeBytes > 0 && freeBytes < needBytes) {
          throw new Error(
            `目标盘剩余空间不足：客户端约 ${(needBytes / 1024 ** 3).toFixed(1)} GB，` +
              `该盘只剩 ${(freeBytes / 1024 ** 3).toFixed(1)} GB，请换个安装目录或先清理空间`
          );
        }
        let executable = '';
        let version = String(summary.version || '');
        if (engine === 'sophon') {
          /*
           * 全新安装：baseRoot = targetRoot = 安装目录（空目录）。
           * prepareSophon 在两者同路径时跳过本地分块索引，所有文件按清单逐 chunk
           * 下载写盘并做 md5 校验 —— 本地基线相当于空清单，即完整下载。
           */
          const result = await prepareSophon({
            gameKey: game.builtinKey,
            channel: server.channel,
            baseRoot: installDir,
            targetRoot: installDir,
            cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
            audioLanguages: getStore().data?.settings?.audioLanguages,
            // 必须和安装 / 更新那条路径用同一个取值，否则口径不一致
            includeStoryResources: storyResourcesEnabled(game, server),
            signal,
            onProgress: (progress) => sendProgress('sophon:progress', jobId, progress),
          });
          executable = result.executable || '';
        } else if (engine === 'yostar') {
          /*
           * 明日方舟 EN / JP / KR：Yostar 自己的逐文件清单（CRC64 校验）。
           * 秒传 / 断点续传 / 断硬链接都在 yostarPacks.installGame 里做完了，
           * 这里只负责把进度翻成界面认识的那套 phase 字段。
           */
          const result = await yostarPacks.installGame({
            profile: server.channel,
            installRoot: installDir,
            signal,
            onProgress: (progress) => {
              const phase =
                progress.phase === 'download' ? 'download' : progress.phase === 'install' ? 'install' : 'manifest';
              send('sophon:progress', {
                jobId,
                phase,
                current: progress.current || '',
                processed: progress.processed || 0,
                total: progress.total || 0,
                bytesDone: progress.processed && progress.total && summary.totalBytes
                  ? Math.round((Number(summary.totalBytes) || 0) * (progress.processed / progress.total))
                  : 0,
                totalBytes: Number(summary.totalBytes) || 0,
              });
            },
          });
          executable = path.join(installDir, result.executable || 'Arknights.exe');
          version = String(result.version || version || '');
        } else if (engine === 'kuro') {
          /*
           * 鸣潮三渠道：库洛官方 index.json 逐文件 md5 清单。
           * 断点续传 / md5 校验 / 断硬链接都在 kuroPacks.installGame 里做完了，
           * 这里只负责把进度翻成界面认识的那套 phase 字段（与 yostar 分支同构）。
           */
          const result = await kuroPacks.installGame({
            profile: server.channel,
            installRoot: installDir,
            signal,
            onProgress: (progress) => {
              const phase =
                progress.phase === 'download' ? 'download' : progress.phase === 'install' ? 'install' : 'manifest';
              send('sophon:progress', {
                jobId,
                phase,
                current: progress.current || '',
                processed: progress.processed || 0,
                total: progress.total || 0,
                bytesDone: progress.bytesDone || 0,
                totalBytes: progress.totalBytes || Number(summary.totalBytes) || 0,
              });
            },
          });
          /*
           * 鸣潮的主程序不在根目录，而在 Client\Binaries\Win64 下（根目录只有
           * Wuthering Waves.exe / ClearThirdParty.exe 两个启动壳）。以前这里直接
           * path.join(installDir, result.executable)，写回了一个不存在的路径，
           * 用户点「下载游戏」下完却打不开。现在按官方清单里的真实位置拼。
           */
          executable = path.join(installDir, 'Client', 'Binaries', 'Win64', result.executable || 'Client-Win64-Shipping.exe');
          if (!fs.existsSync(executable)) {
            // 兜底：清单版本偶尔把主程序放根目录，两种布局都认一下。
            const fallback = path.join(installDir, result.executable || 'Client-Win64-Shipping.exe');
            if (fs.existsSync(fallback)) executable = fallback;
          }
          version = String(result.version || version || '');
        } else {
          /*
           * 终末地 / 明日方舟：优先官方分卷整包 + 7z 解压（一卷连读 .002/.003）；
           * 没有 7-Zip 退回逐文件全量下载。渠道合法性在 downloadPackProfile 里先校验。
           */
          const packProfile = downloadPackProfile(game.builtinKey, server.channel);
          const packChannel =
            game.builtinKey === 'arknights'
              ? server.channel === 'taiwan'
                ? 'taiwan'
                : 'arknights'
              : server.channel;
          if (findSevenZip()) {
            await downloadAndExtractSplit({
              profile: packProfile,
              root: installDir,
              onProgress: (progress) => {
                if (progress.phase === 'download') {
                  // 分卷进度换算成和 sophon 一样的 processed/total 口径，前端进度条不用另写一套；
                  // 字节按整包体积线性折算，只为进度显示，不做精确承诺
                  const totalPacks = progress.total || 0;
                  const packIndex = progress.index || 0;
                  // 卷内进度（0~1）：几百 MB 的一卷要能看出在走，不能一卷一跳
                  const done = packIndex + (Number(progress.fraction) || 0);
                  send('sophon:progress', {
                    jobId,
                    phase: 'download',
                    processed: packIndex,
                    total: totalPacks,
                    bytesDone: totalPacks ? Math.round((Number(summary.totalBytes) || 0) * (done / totalPacks)) : 0,
                    totalBytes: Number(summary.totalBytes) || 0,
                    current: `下载分卷 ${packIndex} / ${totalPacks}`,
                  });
                } else if (progress.phase === 'extract') {
                  send('sophon:progress', {
                    jobId,
                    phase: 'install',
                    processed: 1,
                    total: 1,
                    bytesDone: 0,
                    totalBytes: 0,
                    current: '解压整包（7-Zip）…',
                  });
                }
              },
            });
          } else {
            send('sophon:progress', { jobId, phase: 'manifest', current: '没有找到 7-Zip，改用逐文件下载…' });
            await updateEndfieldGame({
              root: installDir,
              channel: packChannel,
              onProgress: (progress) =>
                send('sophon:progress', {
                  jobId,
                  phase: 'download',
                  processed: progress.processed || 0,
                  total: progress.total || 0,
                  bytesDone: progress.downloadedBytes || 0,
                  totalBytes: progress.totalBytes || 0,
                  current: progress.current || '',
                }),
            });
          }
          // 解压 / 下载完找启动程序；整包解出来的目录结构有出入时按检测注册表兜底
          const packExes =
            game.builtinKey === 'arknights'
              ? // 明日方舟整包根目录是 Arknights.exe，鹰角启动器子目录布局留给 detectGame 兜底
                ['Arknights.exe', path.join('games', 'Arknights Game', 'Arknights.exe')]
              : ['Endfield.exe', 'PlatformProcess.exe'];
          executable = packExes.map((name) => path.join(installDir, name)).find((file) => fs.existsSync(file)) || '';
          if (!executable) {
            const found = await detectGame(game.builtinKey);
            if (found) executable = found;
          }
        }
        if (signal.cancelled) return { ok: false, cancelled: true };
        if (!executable) throw new Error('下载完成，但没有找到游戏启动程序');
        // 写回服务器与游戏：收尾口径和 servers:prepare-sophon 保持一致
        server.path = executable;
        server.root = installDir;
        server.incomplete = false;
        server.unavailable = false;
        game.activeServerId = server.id;
        game.target = executable;
        game.workDir = installDir;
        if (version) {
          game.version = version;
          game.versionName = version;
          // 全新安装也要记服务器版本，否则这条服务器一直挂着空值
          if (engine === 'sophon') server.sophonVersion = version;
        }
        ensureServers(game);
        await getStore().saveNow();
        pushState(true);
        send('sophon:progress', {
          jobId,
          phase: 'done',
          processed: 1,
          total: 1,
          bytesDone: Number(summary.totalBytes) || 0,
          totalBytes: Number(summary.totalBytes) || 0,
          current: '下载完成',
        });
        return { ok: true, engine, version, path: executable, targetRoot: installDir };
      } finally {
        endBackgroundTask();
        sophonJobs.delete(jobId);
      }
    });

    ipcMain.handle('servers:cancel-link', async (_event, jobId) => {
      const job = getLinkJobs().get(jobId);
      if (!job) return false;
      job.cancelled = true;
      return true;
    });

    ipcMain.handle('servers:open-folder', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      const server = game?.servers.find((item) => item.id === input?.serverId);
      if (!server || !server.root) return false;
      await shell.openPath(server.root);
      return true;
    });

    ipcMain.handle('servers:uninstall-plan', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) return { ok: false, reason: '没有找到这个游戏' };
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) return { ok: false, reason: '没有找到这个服务器' };
      const plan = uninstallPlan(game, server);
      return { ...plan, running: getRunning().has(game.id) };
    });

    ipcMain.handle('servers:uninstall', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) return { ok: false, code: 'NOT_FOUND', reason: '没有找到这个游戏' };
      if (getRunning().has(game.id) || launching.has(game.id)) {
        return {
          ok: false,
          code: 'RUNNING',
          reason: '游戏正在运行，先关掉游戏再卸载客户端',
        };
      }
      const server = game.servers.find((item) => item.id === input?.serverId);
      if (!server) return { ok: false, code: 'NOT_FOUND', reason: '没有找到这个服务器' };
      const plan = uninstallPlan(game, server);
      if (!plan.ok) return { ok: false, code: plan.running ? 'RUNNING' : 'BLOCKED', reason: plan.reason };

      let moved = false;
      if (plan.exists) {
        if (input?.force === true) {
          // 二次确认过的永久删除：回收站用不了时的唯一出路
          try {
            await fsp.rm(plan.root, { recursive: true, force: true, maxRetries: 2 });
          } catch (error) {
            return {
              ok: false,
              code: 'OTHER',
              reason: `直接删除也没成功，可能有程序还占着这些文件：${String(
                error?.message || error || ''
              )}`,
              root: plan.root,
            };
          }
        } else {
          // 回收站而不是直接删：这一步之后用户还能在回收站里找回来
          try {
            await shell.trashItem(plan.root);
          } catch (error) {
            const raw = String(error?.message || error || '');
            if (/EBUSY|EPERM|EACCES|being used|正在使用|占用|locked/i.test(raw)) {
              return {
                ok: false,
                code: 'BUSY',
                // 别断言「被占用」：Windows 上「ACL 没给 DELETE 权限」和「文件被别的进程打开」
                // 在 Node 里都是 EPERM，靠错误码分不出来（2026-11-11 用户报障就是这个误判）。
                // 这里只把两种可能都摆出来，让用户按顺序排查。
                reason: `「${plan.root}」里的文件动不了：可能是游戏/更新器还开着（托盘里也退掉），也可能是这个目录的权限不够。完全退出后仍然不行，就用管理员身份重新打开启动器再试`,
                root: plan.root,
              };
            }
            /*
             * 剩下最常见的就是回收站本身用不了 —— 系统策略禁用、回收站损坏、
             * 或者目录在某个不支持回收站的卷上。这种情况允许改成永久删除。
             */
            return {
              ok: false,
              code: 'TRASH',
              reason: '系统回收站用不了，没法把文件挪进去（文件本身没动）',
              detail: raw,
              root: plan.root,
            };
          }
        }
        moved = true;
      }
      // 文件没了，路径记录也要跟着清：否则启动器还指着一个空目录
      resetServerState(server);
      ensureServers(game);
      await getStore().saveNow();
      pushState(true);
      return { ok: true, target: plan.root, moved, forced: input?.force === true };
    });
}

module.exports = { installServersIpc };
