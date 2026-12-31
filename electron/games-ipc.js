'use strict';

const { ipcMain, app, shell, dialog } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const renderApi = require('./render-api');
const fs = require('node:fs');

const { loadSecret, saveSecret } = require('./secret-store');

const gameFeatures = require('./game-features');
const gameRegistry = require('./game-registry');
const clientChannel = require('./client-channel');
const silverDetect = require('./silver-detect');
const { createCancelSignal } = require('./cancel-signal');

/**
 * 写终末地自动模式的熔断计数（2026-11-25）。
 *
 * 为什么不复用 settings:update 那条 IPC：那是给渲染层用的，入口还要过白名单校验、
 * 还要回推快照。这里只是主进程内部记账，直接写 store 更直接，也不会因为
 * 白名单漏项而静默失败。
 */
/**
 * 修复完本体后，检查各渠道的硬链接运行时是否落后。
 *
 * 为什么要单独抽出来：原来只有米哈游四款的分支里调了 checkAllRuntimes，
 * 终末地 / 鸣潮 / 明日方舟的运行时（同样靠硬链接生成）从来没被检查过。
 * 用户 2026-11-25 追问「硬链接出来的服务器也会有这些问题吧」—— 确实会。
 *
 * @param {object} game
 * @param {string} gameKey
 * @param {Function} send IPC 推送（用来发提示）
 * @param {Function} writeLaunchLog
 */
async function auditRuntimesAfterRepair(game, gameKey, send, writeLaunchLog) {
  try {
    if (!runtimeCheck.KEY_FILES[gameKey]) return;
    const problems = runtimeCheck.checkAllRuntimes(game, writeLaunchLog).problems;
    if (!problems.length) return;
    const names = problems.map((p) => p.server).join('、');
    writeLaunchLog(
      `[runtime] ${gameKey}：${names} 的独立运行时与本体不一致，建议在对应服务器上点「重新生成」`
    );
    try {
      send('toast', {
        type: 'warning',
        message: `${game.name || ''}：${names} 的独立运行时里有文件落后于本体，建议点「重新生成」`,
      });
    } catch {
      /* 提示失败不影响修复结果 */
    }
  } catch {
    /* 一致性检查失败不影响修复结果 */
  }
}

async function bumpEndfieldAutoFail(getStore, patch) {
  const settings = getStore().data.settings;
  if (Object.prototype.hasOwnProperty.call(patch, 'endfieldAutoFailCount')) {
    settings.endfieldAutoFailCount = Math.max(0, parseInt(patch.endfieldAutoFailCount, 10) || 0);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'endfieldAutoFailReason')) {
    settings.endfieldAutoFailReason = String(patch.endfieldAutoFailReason || '').slice(0, 200);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'endfieldAutoFailAt')) {
    settings.endfieldAutoFailAt = Number(patch.endfieldAutoFailAt || 0);
  }
  await getStore().saveNow();
}
// 渠道能力表：哪个游戏在哪个渠道能修 / 能更新 / 能硬链接，全在 game-channels.js 里定，
// 这里的 handler 只查表，不再自己写死渠道数组。
const gameChannels = require('./game-channels');
// 终末地官方托管启动：真的跑官方 Games.exe，由它亲自 CreateProcess 拉起游戏。
const endfieldOfficial = require('./endfield-official');
const azurLauncher = require('./azur-launcher');
const gameHeat = require('./game-heat');
const runtimeCheck = require('./runtime-check');
/*
 * 白银之城（2026-12-13）：游戏本体是 asInvoker，但它的 ACE 反作弊服务必须先跑起来，
 * 否则游戏会在 11 秒后自行退出（详细取证见 silver-launch.js 开头）。
 * 服务空闲 45~60 秒会自行回收，所以这里只负责「起 + 等到 Running」，退出后不干预。
 */
const silverLaunch = require('./silver-launch');
// 2026-12-14：白银之城默认走官方启动器托管（官方自己完成共享内存/加密握手）。
const silverOfficialHost = require('./silver-official-host');

/**
 * 鸣潮客户端的「本体根」：主程序在 Client\Binaries\Win64 下（三层深），
 * 本体根由根目录的 launcherDownloadConfig.json 认定。老数据里 root 常被填成
 * exe 所在那一层，这里向上找回来（判据与 main.js 的 wuwaClientRootOf 一致）。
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

/*
 * 渠道体检（2026-11-16 报障）：只有这几款米哈游游戏的客户端目录里带 config.ini
 * （或者 exe 名本身能区分 YuanShen.exe / GenshinImpact.exe），判出来的渠道才可信。
 * 终末地 play/steam、方舟 global-en/global-jp/taiwan 这些渠道 key 与 ini 判定不同名，
 * 一律不参与体检，免得把正常的配置误报成「指错了目录」。
 *
 * 2026-12-02：星布谷地（hyg）与崩坏3 同构，config.ini 带 hyg_cn / hyg_global
 * （sophon.js:1229 的 biz 表），加入体检。原因同 servers-ipc.js 里那份注释：
 * 漏掉它，启动时不会拦「这一行标的渠道和目录里的客户端不一致」，账号会串服。
 */
const MIHOYO_CHANNEL_KEYS = gameRegistry.gamesWith('channelProbe');
const CHANNEL_PROBE_KEYS = ['official', 'bilibili', 'global'];

/**
 * 游戏增删改、封面、自动探测、启动停止、官网同步。
 *
 * 从 main.js 的 installIpc() 里整段搬出来（那个函数一度有 11300 多行、
 * 两百多个 IPC，改一处要在万字里找位置）。搬运时逻辑未改。
 *
 * 这些 handler 在原来的文件里被 servers / predownload / dialog 的 handler 穿插，
 * 所以是按名字逐个挑出来的，不是连续区间。
 */

/**
 * 终末地「官方托管启动」：真的跑官方 Games.exe，由它亲自拉起游戏。
 *
 * 为什么优先这条：官方客户端会校验「直接父进程是不是官方启动器」，只有真的由
 * 官方启动器拉起才通过。我们只替用户点了那颗按钮，别的什么都不做。
 *
 * 返回 {handled:true, result} 表示已经处理完（成功或明确失败都算）；
 * 返回 null 表示这条路不适用（没装官方启动器），调用方走普通启动方式。
 */
async function tryOfficialLaunch(game, target, cwd, args, deps) {
  const { writeLaunchLog, getLaunching, currentElevation, markLaunched, trackGameProcess, send, getOfficialGamesExe, getStore } = deps;
  const id = game.id;
  const launching = getLaunching();

  // 官方启动器认的安装目录：优先官方日志里自己写的，其次服务器记录的原始目录。
  const gameRoot =
    (typeof endfieldOfficial.readGameInstallPath === 'function' && endfieldOfficial.readGameInstallPath()) ||
    String((game.servers || []).find((s) => s.id === game.activeServerId)?.originalRoot || '').trim() ||
    String(cwd || '').trim();
  if (!gameRoot) return null;

  // 用户在「设置 → 行为」里手填的 Games.exe 优先（自动发现找不到时的兜底）
  const customExe = typeof getOfficialGamesExe === 'function' ? String(getOfficialGamesExe() || '').trim() : '';
  const found = endfieldOfficial.findOfficialGames(customExe);
  if (!found.ok) {
    /*
     * 识别不到官方启动器：不再像以前那样一声不吭退回旧链路 —— 那会让用户
     * 完全不知道官方托管为什么没生效（旧链路也过不了官方父进程校验）。
     * 这里给一条明确中文提示，告诉用户去装官方启动器 / 手填路径；
     * 但仍保留 return null 让调用方退回旧链路做最后兜底。
     */
    writeLaunchLog(`launch ${id}: 没找到鹰角官方启动器，退回旧链路（手填路径=${customExe || '未设置'}）`);
    try {
      if (typeof send === 'function') {
        send('toast', {
          type: 'warning',
          message: customExe
            ? '手填的官方启动器路径无效（要指向 Games.exe），自动搜索也没找到。请在「设置 → 行为」里重新指定鹰角官方启动器的位置。'
            : '没找到鹰角官方启动器（Games.exe）。终末地必须由官方启动器拉起，请在「设置 → 行为」里指定 Games.exe 的位置，或先装好鹰角官方启动器。',
        });
      }
    } catch {
      /* 提示失败不影响启动 */
    }
    return null;
  }

  const runRoot = String(cwd || path.dirname(target)).trim();
  const elevated = typeof currentElevation === 'function' ? Boolean(currentElevation()) : false;
  /*
   * 官方托管启动前的知情提示（2026-11-26 二改）。
   *
   * 这条链路要求本机装了鹰角官方启动器，Games.exe 要管理员权限（首次弹 UAC），
   * 杀软首次可能拦一次要放行。但提示只在**真正的第一次**说一遍：
   *   · 以前只记在进程内，重启启动器又会说一次，和文案里的「之后不会再提示」不符；
   *   · 现在放在确认官方启动器存在之后，且当前已提权时不提示 —— 提权启动不会弹 UAC，
   *     找不到 Games.exe 时另有失败提示，不该再叠一条；
   *   · 已经用这个游戏跑过（launchCount / lastPlayed 有值）的老用户直接记为已提示，
   *     不补弹 —— 他们早就见过，再弹一次只是噪音。
   * 「已提示」落到 settings，只有换机器或重装才会再说。
   */
  try {
    const settings = getStore().data.settings || {};
    if (settings.endfieldOfficialHintShown !== true) {
      const everLaunched = Number(game.launchCount) > 0 || Boolean(game.lastPlayed);
      settings.endfieldOfficialHintShown = true;
      getStore().saveNow().catch(() => {});
      if (!everLaunched && !elevated && typeof send === 'function') {
        send('toast', {
          type: 'info',
          message: '首次用官方托管启动终末地会弹一次 UAC（需管理员权限），杀软可能要放行一次。之后不会再提示。',
        });
      }
    }
  } catch {
    /* 提示失败不影响启动 */
  }
  launching.set(id, Date.now());
  writeLaunchLog(
    `launch ${id}: 官方托管启动 gameRoot=${gameRoot} runRoot=${runRoot} elevated=${elevated ? 1 : 0}`
  );
  /*
   * 启动方式：默认全自动（full），可在设置里切成手动（manual）。
   * 手动模式不碰调试口 —— 是「万一官方开始查启动链路」时的退路。
   */
  const settings = (getStore().data.settings || {});
  const launchMode = settings.endfieldLaunchMode === 'manual' ? 'manual' : 'full';
  /** 自动模式连续失败次数；达到阈值就自动退回手动，避免用户一直卡着 */
  const AUTO_FAIL_LIMIT = 3;
  /** 熔断只在短时间内有效：超过 10 分钟视为上一次的偶发失败已过去，重新给自动模式机会 */
  const AUTO_FAIL_TTL = 10 * 60 * 1000;
  const autoFailAt = Number(settings.endfieldAutoFailAt || 0);
  const storedFailReason = String(settings.endfieldAutoFailReason || '');
  /*
   * 旧版把「已帮你打开官方启动器，请手动点开始游戏」这种兜底也计成自动失败，
   * 累积 3 次后永久降级成手动模式 —— 而手动模式又会把启动器窗口反复最小化，
   * 用户既等不到自动点击又点不到开始游戏。这类历史脏计数直接清零，不算连续失败。
   */
  const legacyFallbackReason = /已帮你打开官方启动器|手动点|点「开始游戏」/.test(storedFailReason);
  const autoFailFresh = autoFailAt > 0 && Date.now() - autoFailAt < AUTO_FAIL_TTL;
  const autoFailCount =
    legacyFallbackReason || !autoFailFresh ? 0 : Number(settings.endfieldAutoFailCount || 0);
  if (Number(settings.endfieldAutoFailCount || 0) > 0 && autoFailCount === 0) {
    try {
      await bumpEndfieldAutoFail(getStore, {
        endfieldAutoFailCount: 0,
        endfieldAutoFailReason: '',
        endfieldAutoFailAt: 0,
      });
    } catch {
      /* 清理历史计数失败不影响本次启动 */
    }
  }
  const effectiveMode = launchMode === 'full' && autoFailCount >= AUTO_FAIL_LIMIT ? 'manual' : launchMode;
  if (effectiveMode !== launchMode) {
    writeLaunchLog(
      `launch ${id}: 自动模式已连续失败 ${autoFailCount} 次，本次自动退回手动模式（原因：${storedFailReason || '未记录'}）`
    );
  }
  writeLaunchLog(`launch ${id}: 启动方式 mode=${effectiveMode}（设置值 ${launchMode}）`);

  let result;
  try {
    result = await endfieldOfficial.launchViaOfficial({
      gameRoot,
      runRoot,
      elevated,
      customExe,
      launchMode: effectiveMode,
      onProgress: (msg) => writeLaunchLog(`launch ${id}: [官方托管] ${msg}`),
      onLog: (msg) => writeLaunchLog(`launch ${id}: ${msg}`),
    });
  } catch (error) {
    result = { ok: false, error: '官方托管启动异常：' + error.message };
  }

  if (result && result.ok) {
    /*
     * 成功了就把熔断计数清零 —— 那几次失败可能只是当时 UAC 被拒 / 启动器没起来，
     * 不该让它累积到把后面的启动全降级成手动。
     */
    if (Number(settings.endfieldAutoFailCount || 0) > 0) {
      try {
        await bumpEndfieldAutoFail(getStore, { endfieldAutoFailCount: 0, endfieldAutoFailReason: '', endfieldAutoFailAt: 0 });
      } catch { /* 清理失败不影响启动 */ }
    }
    try {
      await markLaunched(game);
      trackGameProcess(id, path.basename(target), Date.now()).catch(() => {});
    } catch {
      /* 记账失败不影响已经起来的游戏 */
    }
    writeLaunchLog(`launch ${id}: 官方托管启动成功 pid=${result.pid || 0} state=${result.state || ''}`);
    return { handled: true, result: { ok: true, pid: result.pid, official: true, elevated, managed: true } };
  }

  launching.delete(id);
  const message = (result && result.error) || '官方托管启动失败';
  writeLaunchLog(`launch ${id}: 官方托管启动失败：${message}`);

  /*
   * 熔断计数：只统计「自动模式下的技术性失败」。
   * 更新态 / 用户拒绝提权 / 已经开着一个启动器，这些都不是我们的链路坏了，
   * 计进去会误判成「自动模式不可用」而白白降级。
   */
  if (
    effectiveMode === 'full' &&
    result &&
    !result.ok &&
    result.reason !== 'update' &&
    result.reason !== 'not-startable' &&
    result.reason !== 'already-running' &&
    // 「已把官方启动器打开、请用户自己点开始游戏」属于兜底路径，不是自动模式坏了，
    // 计进去只会把用户永久踢进手动模式
    result.reason !== 'need-elevation' &&
    result.reason !== 'manual-required'
  ) {
    const next = Number(settings.endfieldAutoFailCount || 0) + 1;
    try {
      await bumpEndfieldAutoFail(getStore, {
        endfieldAutoFailCount: next,
        endfieldAutoFailReason: String(message).slice(0, 200),
        endfieldAutoFailAt: Date.now(),
      });
      if (next >= AUTO_FAIL_LIMIT) {
        writeLaunchLog(
          `launch ${id}: 自动模式已连续失败 ${next} 次，下次启动自动改用手动模式` +
            `（可在设置 → 行为 → 终末地启动方式 里手动切回全自动）`
        );
      }
    } catch {
      /* 记账失败不影响本次结果 */
    }
  }
  /*
   * 更新态 / 不可启动态属于「官方启动器说了现在不能点」，这是明确结论，
   * 不该再退回旧链路白试一次（旧链路也过不了官方校验，只会多弹一次 UAC）。
   * 其它失败（调试口没开、进程没起来）退回旧链路兜底。
   */
  if (result && (result.reason === 'update' || result.reason === 'not-startable')) {
    return { handled: true, result: { ok: false, error: message, endfieldUpdate: result.reason === 'update' } };
  }
  /*
   * ★ 已经帮用户把官方启动器拉出来了，就到此为止（2026-11-25 加）。
   *
   * 这两种失败（没拿到管理员权限 / 官方启动器页面渲染不出来）里，endfield-official
   * 已经把 Games.exe 正常打开并让用户自己点「开始游戏」。此时如果继续 return null
   * 退回旧链路，会再起一次游戏进程 —— 又一个过不了官方校验的失败 + 一次多余的动作，
   * 用户看到的是「启动器打开了、又报一次错」。
   * 所以这里直接当「已处理」返回，把提示原样交给界面。
   */
  if (result && (result.reason === 'need-elevation' || result.reason === 'manual-required')) {
    return {
      handled: true,
      result: {
        ok: false,
        manualOpened: Boolean(result.manualOpened),
        reason: result.reason,
        error: message,
      },
    };
  }
  /*
   * 第三步：其它失败按原因给一条能看懂的中文提示，别让日志里那串英文/内部术语
   * 直接砸到用户脸上。分类只看 message 里已经有的关键措辞，不改动失败判定本身。
   * 仍保留 return null 退回旧链路兜底（回归脚本也断言这个分支存在）。
   */
  try {
    if (typeof send === 'function') {
      let hint = `终末地启动失败：${message}`;
      if (result && (result.reason === 'need-elevation' || result.reason === 'manual-required')) {
        hint = message; // 这条已经是给人看的完整说明（含「请在官方启动器上点开始游戏」）
      } else
      if (/安全软件|白名单|环境变量注入|调试口/.test(message)) {
        hint = '官方启动器起来了，但没能接管它（调试接口没打开）。常见原因是安全软件拦了环境变量注入，把鹰角官方启动器加入杀软白名单后重试；也可以在「设置 → 行为」里手动指定 Games.exe 的位置。';
      } else if (/管理员|UAC|RunAs|拒绝/.test(message)) {
        hint = '没有拿到管理员权限（UAC 被拒绝或提权失败）。请在弹 UAC 时点「是」，或以管理员身份运行启动器。';
      } else if (/已经在运行/.test(message)) {
        hint = '终末地已经在运行了，不用重复启动。';
      } else if (/安装目录/.test(message)) {
        hint = '没拿到终末地的安装目录，请先在设置里检测一次游戏路径。';
      }
      send('toast', { type: 'error', message: hint });
    }
  } catch {
    /* 提示失败不影响退回旧链路 */
  }
  return null;
}

function installGamesIpc(ctx) {
  const { getStore, getRunning, getLaunching, pushState, send, detectServerExecutable, fetchAllGameNotices, syncAllOfficial, writeLaunchLog, targetExists, finishGame, killGame, markLaunched, updater, ensureServers, detectBuiltins, detectGame, deepScanAll, applyDeepScanResults, clearRegistryCache, currentElevation } = ctx;
  /*
   * 下面这批是从 main.js 顶层直接传进来的（函数提升 / require 的常量）。
   * 拆分时漏掉过，导致 games:launch / games:update / games:detect 一调用就 ReferenceError。
   */
  const {
    fetchGameNotices, updateEndfieldGame, externalLinkSources, invalidateRuntimesAfterUpdate,
    yostarPacks, ARKNIGHTS_CN_CHANNELS, predownload, prepareSophon, storyResourcesEnabled,
    nevernessChannels, normalizeGame, publicGame, repairServerChannels, detectionChannel,
    serverForDetected, pruneStaleRunning, isEndfieldLegacyWorkRoot, WEGAME_LAUNCH_URI,
    ensureEndfieldChannelRuntime, breakSharedPersistentState, launchPreflightNotice, findNteGame, findNteLauncher,
    listRunningImages, activateWindowByImage, clearNteLingeringLauncher, splitArgs,
    startWithShellExecute, spawn, trackGameProcess, autoClickNtePredownload, autoClickNteStart,
    wuwaLaunch,
  } = ctx;

    ipcMain.handle('game:notices', async (_event, gameId) => {
      const game = getStore().data.games.find((item) => item.id === gameId);
      if (!game?.builtinKey) return [];
      /*
       * 公告按「当前服务器行」的渠道取：白银之城官服 / B服 共用国服公告站，
       * 国际服走 elementagames.com 的四语接口，渠道传错就会抓到另一种语言的公告。
       * 其它游戏忽略这个参数。
       */
      const servers = Array.isArray(game.servers) ? game.servers : [];
      const active = servers.find((item) => item.id === game.activeServerId) || servers[0] || null;
      return fetchGameNotices(game.builtinKey, false, { channel: active ? active.channel : 'official' });
    });
    ipcMain.handle('games:notices', async (_event, force = false) => fetchAllGameNotices(Boolean(force)));
    /*
     * 更新弹窗的配图：读缓存，需要时刷新。
     * 登录态和战绩共用一份，没登录米游社就返回空表，前端退回官网美术图。
     */

    ipcMain.handle('games:repair-game', async (_event, input) => {
      const game = getStore().data.games.find((item) => item.id === input?.gameId);
      if (!game) throw new Error('没有找到该游戏');
      const server =
        game.servers.find((item) => item.id === input?.serverId) ||
        game.servers.find((item) => item.id === game.activeServerId) ||
        game.servers[0];
      if (!server?.root || !server.path || !targetExists(server.path)) {
        throw new Error('这个服务器还没有可修复的客户端');
      }
      if (getRunning().has(game.id)) throw new Error('游戏正在运行，先结束进程再修复');
      const key = game.builtinKey;
      /*
       * 蓝色星原：2026-12-12 起有官方逐文件清单了（清单密钥在 azur-packages.js），
       * 所以修复升级成「按清单算 md5，坏的文件从 CDN 重下到原位」；
       * 拿不到版本配置（官方启动器从没跑过 / 缓存被清）时退回原来的
       * 「从同机另一个渠道客户端补文件」，至少不会让按钮点了没反应。
       */
      if (key === 'azurpromilia') {
        try {
          const result = await predownload.repair({
            gameKey: key,
            channel: server.channel,
            installRoot: server.root,
            onProgress: (progress) => send('repair:progress', progress),
          });
          if (result?.ok) {
            /* 逐文件重写换了 inode，硬链接出来的运行时必须失效重建 */
            if (result.repaired > 0) await invalidateRuntimesAfterUpdate(game);
            writeLaunchLog(
              `repair azur: 校验 ${result.checked} 个，坏 ${result.broken} 个，修好 ${result.repaired} 个`
            );
            return result;
          }
        } catch (error) {
          writeLaunchLog(`repair azur 清单级修复失败，退回本地补文件：${error.message}`);
        }
        const result = await repairAzurGame({
          root: server.root,
          channel: server.channel,
          dryRun: Boolean(input?.dryRun),
          onProgress: (progress) => send('repair:progress', progress),
        });
        if (!result?.dryRun && result?.ok) {
          pushState(true);
        }
        return result;
      }
      if (key === 'endfield') {
        const result = await updateEndfieldGame({
          root: server.root,
          channel: server.channel,
          force: true,
          // 修复时整盘重扫，正是跨渠道复用收益最大的场景：同内容文件直接链，不用重下
          linkSources: externalLinkSources(game, server, server.root),
          onProgress: (progress) => send('repair:progress', progress),
        });
        // 逐文件 rm+rename 换了 inode，硬链接运行时镜像必须失效重建
        if (result?.ok && !result?.skipped) await invalidateRuntimesAfterUpdate(game);
        /* 修复完也要处理热更层：修的是基础包，IFix 补丁可能还是旧的 */
        if (result?.ok) await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
        return result;
        await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
      }
      if (key === 'arknights') {
        /*
         * 国际服（EN / JP / KR）：走 Yostar 自己的 updateGame 做全量校验补齐。
         * 那边没有「每个文件都能单独下」的公开接口 —— 官方只给整文件 CRC64 清单，
         * 所以修复就是「按清单对每个文件算 CRC64，不一致的重下」。allowDelete 传 false：
         * 修复的目的是补缺补坏，不该顺手删东西（删清单由「更新本体」那条链负责）。
         */
        if (yostarPacks.isYostarChannel(server.channel)) {
          const result = await yostarPacks.updateGame({
            profile: server.channel,
            installRoot: server.root,
            allowDelete: false,
            fullVerify: true,
            onProgress: (progress) => send('repair:progress', progress),
            /*
             * 修复时也复用同机别的方舟区（EN/JP/KR 三区互为源），
             * 同 CRC64 的文件硬链接过来，只下真缺的（2026-11-16 用户要求）。
             */
            linkSources: externalLinkSources(game, server, server.root),
          });
          if (result?.ok) {
            game.version = String(result.version || game.version || '');
            game.versionName = game.version;
            await getStore().saveNow();
            pushState(true);
            await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
            await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
          }
          return { ...result, repaired: true };
        }
        // 修复带 force:true 会整盘重扫、逐文件 in-place 覆盖；台服由第三个发行商发行、
        // 协议未验证，绝不能被国服全量清单刷坏。'arknights' 是国服清单专用哨兵值，保持原样不动。
        if (!ARKNIGHTS_CN_CHANNELS.includes(server.channel) && server.channel !== 'taiwan') {
          throw new Error('这个渠道暂不支持在此修复本体，请前往对应官网');
        }
        const result = await updateEndfieldGame({
          root: server.root,
          // 台服用自己的 Gryphline 清单
          channel: server.channel === 'taiwan' ? 'taiwan' : 'arknights',
          force: true,
          linkSources: externalLinkSources(game, server, server.root),
          onProgress: (progress) => send('repair:progress', progress),
        });
        if (result?.ok && !result?.skipped) await invalidateRuntimesAfterUpdate(game);
        if (result?.ok) await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
        if (result?.ok) await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
        return result;
      }
      if (key === 'wutheringwaves') {
        /*
         * 鸣潮修复＝按线上 bundle 全量清单逐文件 size+md5 校验，缺的/坏的重下。
         * 绝不能再走 kuroPacks.updateGame 的 legacy 3.7.1 清单：那会把官方已经
         * 更到 3.8.0 的文件重新覆盖回旧版（审计 P0）。allowDelete 也由 bundle
         * 链内部的「只删官方 deleteFiles 且全部下载成功后才删」代替。
         */
        const result = await predownload.updateKuroGame({
          gameKey: 'wutheringwaves',
          channel: server.channel,
          installRoot: predownload.kuroInstallRoot(server),
          signal: new AbortController().signal,
          onProgress: (progress) => send('repair:progress', progress),
          /*
           * 修复也复用同机别的鸣潮客户端（同内容文件硬链接过来，只下缺的），
           * 2026-11-16 。
           */
          linkSources: externalLinkSources(game, server, server.root),
        });
        if (result?.ok) {
          const tag = String(result.tag || result.version || '');
          if (tag) {
            game.version = tag;
            game.versionName = tag;
          }
          await invalidateRuntimesAfterUpdate(game);
          await getStore().saveNow();
          pushState(true);
          await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
          await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
        }
        return { ...result, repaired: true };
      }
      if (gameRegistry.supports('sophonRuntime', key)) {
        /*
         * 修复要重新拉官方清单校验分块，所以它跟「更新」一样受渠道限制，不能只看游戏。
         * 用户 2026-11-16 定的规则：原神 / 星铁 / 绝区零三渠道都能修（官方 HoYoPlay
         * 对 hk4e / hkrpg / nap 都发 *_global 清单）；崩坏3 2026-11-17 实测官服与
         * 国际服都有清单（国际服本体 game_id=5TIVvvcwtM，参考本机 Starward 源码），
         * B服查不到清单，所以 B服才会被下面这道闸拦下。
         * 硬链接（link）虽然三渠道全开，但那是本地文件操作，跟这里的远端校验不是一回事。
         *
         * 2026-12-02：星布谷地（hyg）加入同一分支。它的官服 / 国际服都有官方清单
         *（实测 2244 文件 / 13.204 GiB，getGameBranches 有 main 分支），
         * 走的就是下面这套 prepareSophon({ verifyAll: true })，
         * 渠道闸同样由 gameChannels.can(key, channel, 'repair') 把关 ——
         * game-channels.js 里 hyg 的 repair 只放了 official / global。
         */
        if (!gameChannels.can(key, server.channel, 'repair')) {
          const channelName = clientChannel.channelLabel(server.channel);
          throw new Error(
            `${game.name || '这个游戏'}的${channelName}没有官方修复清单，这个渠道不支持在启动器内修复，请用对应官方启动器`
          );
        }
        const signal = createCancelSignal();
        const result = await prepareSophon({
          gameKey: key,
          channel: server.channel,
          baseRoot: server.root,
          targetRoot: server.root,
          cacheDir: path.join(app.getPath('userData'), 'sophon-cache'),
          audioLanguages: getStore().data?.settings?.audioLanguages,
          includeStoryResources: storyResourcesEnabled(game, server),
          // 修复要查的是「中间分块坏掉」这类问题，只比首尾两块查不出来，必须整份校验
          verifyAll: true,
          signal,
          onProgress: (progress) => send('repair:progress', progress),
        });
        game.version = result.tag;
        game.versionName = result.tag;
        server.sophonVersion = result.tag;
        game.lastOfficialSync = Date.now();
        await getStore().saveNow();
        pushState(true);
        // 修复换了本体文件，链接运行时若有标记也应失效（排除刚刚修完的当前服）
        await invalidateRuntimesAfterUpdate(game, { excludeServerId: server.id, excludeRoot: server.root });
        /* 米哈游三款有内建版本自愈（archive:false），这里调用是安全的空操作；
           将来若要接管它们的热更层，只需改 HEAT_PROFILES 一处 */
        await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
        /*
         * 硬链接运行时一致性检查（2026-11-25 新增）。
         *
         * 每个渠道的「独立运行时」里大部分文件是硬链接，但生成时源校验没通过的
         * 会退化成独立副本 —— 那批文件本体更新后**不会跟着变**，用户切到那个渠道
         * 用的就是旧文件。本机实测：原神 50 个、星铁 243 个。
         *
         * 这里在修复后检查一遍，有落后/缺失就写日志并提示用户去「重新生成」。
         * 只检查关键文件（metadata / globalgamemanagers / config.ini），不扫全量，
         * 免得一次修复多花几分钟。
         */
        await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
        return { ok: true, version: result.tag, updated: result.files, root: server.root };
      }
      /*
       * 白银之城（2026-12-13）：自实现清单级修复。
       *
       * 能自己做的部分：官方 CDN 上的清单文件完全免签（接口原文 openCdnAuth:false，
       * 实测 GET 200 / Range 206）；清单内容 AES-192-CBC，key/iv 写在官方启动器里
       * （已移植到 electron/silver-packages.js）。解出来是 1337 条
       * {file_path,size,full_md5,url}，逐文件比 size+md5 就能查出坏文件，
       * 再按 url 从三节点轮换重下（Range 续传 + 下完校验）。
       *
       * 只校验「发布清单里有的东西」，SilverPalace/Saved/ 整段跳过 —— 那是存档、
       * 日志、下载缓存、patch 状态，运行时一直在变，拿发布清单去校验它必然一堆假阳性，
       * 而且覆盖它等于毁存档。
       *
       * 覆盖前会把旧文件复制到 <游戏根>/_hxl_backup/<时间戳>/ 下，出问题能还原；
       * 「清理备份」走 predownload.clear 的 silver 分支。
       */
      if (key === 'silverpalace') {
        if (!gameChannels.can(key, server.channel, 'repair')) {
          const channelName = clientChannel.channelLabel(server.channel);
          throw new Error(`${game.name || '白银之城'}的${channelName}没有可用的修复清单，请用对应官方启动器`)
        }
        const signal = createCancelSignal();
        const result = await require('./predownload').repair({
          gameKey: key,
          channel: server.channel,
          installRoot: server.root,
          signal,
          onProgress: (progress) => send('repair:progress', progress),
        });
        if (result?.ok) {
          /*
           * 版本号不要在这里改：白银之城的 version 是 Saved/Version/Version.txt 里的
           * patch 号（1.0.0.17），修复只是把文件恢复成清单里的内容，不改变版本。
           * 改了反而会让界面显示一个错的号。
           */
          await getStore().saveNow();
          pushState(true);
          await gameHeat.healAfterUpdate({ gameKey: key, root: server.root, onLog: writeLaunchLog });
          await auditRuntimesAfterRepair(game, key, send, writeLaunchLog);
        }
        return { ...result, repaired: true };
      }
      if (key === 'neverness') {
        const root = nevernessChannels.findConfigRoot(server?.root || server?.path || game.target || '');
        if (!root) throw new Error('没有找到异环安装目录，先在服务器设置里指好游戏路径');
        const launcher = path.join(root, 'NTELauncher.exe');
        if (!fs.existsSync(launcher)) throw new Error(`没有找到官方启动器：${launcher}`);
        const error = await shell.openPath(launcher);
        if (error) throw new Error(`官方启动器打开失败：${error}`);
        return { ok: true, official: true };
      }
      throw new Error('这个游戏暂不支持修复');
    });

    ipcMain.handle('games:add', async (_event, input) => {
      const game = normalizeGame(input);
      game.id = crypto.randomUUID();
      game.createdAt = new Date().toISOString();
      game.launchCount = 0;
      game.playSeconds = 0;
      game.lastPlayed = null;
      game.demo = false;
      ensureServers(game);
      getStore().data.games.unshift(game);
      await getStore().saveNow();
      pushState(true);
      return publicGame(game);
    });

    ipcMain.handle('games:update-cover', async (_event, id, cover) => {
      const game = getStore().data.games.find((item) => item.id === id);
      if (!game) throw new Error('没有找到这个游戏');
      const value = String(cover || '').trim();
      if (value && !fs.existsSync(path.join(app.getPath('userData'), value))) {
        throw new Error('封面文件不存在');
      }
      game.cover = value;
      await getStore().saveNow();
      pushState(true);
      return publicGame(game);
    });

    ipcMain.handle('games:update', async (_event, id, input) => {
      const index = getStore().data.games.findIndex((g) => g.id === id);
      if (index === -1) throw new Error('没有找到这个游戏');
      const current = getStore().data.games[index];
      const next = normalizeGame(input);
      /*
       * 调用方没提渲染后端就沿用原值。
       * 收藏、改名这些局部更新都会走这个 IPC，而 normalizeGame 对缺失字段给的是默认值，
       * 直接合并会把用户设好的 DX12 悄悄改回「跟随默认」——用户只会觉得「设了不生效」。
       */
      if (!input || input.renderApi === undefined) {
        next.renderApi = renderApi.normalizeMode(current.renderApi);
      }
      /*
       * 编辑游戏弹窗也会改启动程序。这条入口以前只写 game.target 和当前
       * server.path，绕过了 servers:update 的白银渠道识别：在官服资料里
       * 选 B服目录，B服路径就被写进官服行，启动时拿的仍是官服渠道。
       * 这里与服务器弹窗共用 routeSelectedClient，识别后直接切到真实渠道行。
       */
      let silverRouted = null;
      if (
        current.builtinKey === 'silverpalace' &&
        next.target &&
        next.target !== current.target
      ) {
        const active =
          (current.servers || []).find((server) => server.id === current.activeServerId) ||
          (current.servers || [])[0] ||
          null;
        silverRouted = silverDetect.routeSelectedClient({
          game: current,
          server: active,
          serverPath: next.target,
          // 编辑游戏保存启动程序是明确的“使用这个客户端”，同渠道也切过去。
          activate: true,
        });
        next.target = silverRouted.target.path;
        next.workDir = silverRouted.root;
        writeLaunchLog(
          `silver game target route: ${silverRouted.fromServerId || '(new)'} -> ` +
          `${silverRouted.channel}, redirected=${silverRouted.redirected}, path=${next.target}`
        );
      }
      const merged = {
        ...current,
        ...next,
        demo: current.demo && !next.target ? current.demo : false,
        id,
      };
      if (!silverRouted && next.target !== current.target) {
        const active =
          (merged.servers || []).find((server) => server.id === merged.activeServerId) ||
          (merged.servers || [])[0];
        if (active) {
          active.path = next.target || '';
          active.root = next.target ? path.dirname(next.target) : '';
        }
      }
      ensureServers(merged);
      getStore().data.games[index] = merged;
      await getStore().saveNow();
      pushState(true);
      const result = publicGame(merged);
      if (silverRouted) {
        return {
          ...result,
          warning: silverRouted.warning,
          redirected: silverRouted.redirected,
          switched: silverRouted.switched,
          channel: silverRouted.channel,
          confidence: silverRouted.confidence,
          created: silverRouted.created,
          fromServerId: silverRouted.fromServerId,
          serverId: silverRouted.serverId,
        };
      }
      return result;
    });

    ipcMain.handle('games:remove', async (_event, id) => {
      if (getRunning().has(id)) {
        await killGame(id);
      }
      const index = getStore().data.games.findIndex((g) => g.id === id);
      if (index === -1) return false;
      const [removed] = getStore().data.games.splice(index, 1);
      if (removed?.builtinKey) {
        getStore().data.hiddenBuiltins = Array.from(
          new Set([...(getStore().data.hiddenBuiltins || []), removed.builtinKey])
        );
      }
      if (removed && removed.cover && removed.cover.startsWith('covers/cover-')) {
        fsp.unlink(path.join(app.getPath('userData'), removed.cover)).catch(() => {});
      }
      await getStore().saveNow();
      pushState(true);
      return true;
    });

    ipcMain.handle('games:clear-demo', async () => {
      getStore().data.games = getStore().data.games.filter((g) => !g.demo);
      await getStore().saveNow();
      pushState(true);
      return true;
    });

    ipcMain.handle('games:detect', async (_event, id) => {
      const targets = id
        ? getStore().data.games.filter((game) => game.id === id)
        : getStore().data.games.filter((game) => game.builtin);
      if (!targets.length) {
        return { ok: false, error: '没有找到可以自动检测的游戏' };
      }
      /*
       * 先修历史错配，再检测。
       * 顺序很重要：老数据里「官服行 = 国际服客户端」时，先检测会把同一条路径
       * 也写进国际服行，两行指向同一个 exe，后面的修复就看不出该清哪一条了。
       * 先修能把路径搬回国际服行，检测再写一次也只是原地覆盖。
       */
      let repaired = await repairServerChannels();
      /*
       * 用户点「自动检测」= 明确要求重新扫一遍，先把注册表查询的进程内缓存清掉。
       * 不清的话上一次启动时没扫到（超时/游戏当时还没装）的负结果会一直挡着，
       * 用户会以为「检测按钮坏了」。启动路径上的 detectBuiltins 不清，那是省时间用的。
       */
      if (typeof clearRegistryCache === 'function') clearRegistryCache();
      const updated = [];
      for (const game of targets) {
        if (!game.builtinKey) continue;
        const found = await detectGame(game.builtinKey);
        if (found) {
          const active = (game.servers || []).find((server) => server.id === game.activeServerId);
          const activeHadPath = Boolean(active && active.path);
          // 同 detectBuiltins：写进真实渠道那一行，没有官服客户端时不再凭空占用官服行。
          const channel = await detectionChannel(game, found);
          // 留一行日志：以后用户再报「被识别成官服」，从 launch.log 就能看到判定结果与依据
          writeLaunchLog(`detect ${game.builtinKey}: ${channel || '未知'} ← ${found}`);
          const detected = serverForDetected(game, channel);
          if (detected) {
            /*
             * 审查：这里是第四条写 server.path 的路，也是唯一没有占用检查的一条
             * （另外三处 main.js 的 discoverBuiltinServers / detectBuiltins 和本文件的
             *  games:detect-server 都有）。「自动检测」按钮走的就是这里 —— 只要官服目录的
             * config.ini 被第三方三服切换器改成 cps=bilibili，就会把官服路径写进 B服 行，
             * 又变回「两个渠道共用一个目录」。
             *
             * 所以照 detectBuiltins 的做法补两道：
             *   ① 非官服行的目标目录如果已经被别的渠道占到，就不写这一行；
             *   ② root 用本体根（鸣潮主程序在三层深，用 exe 目录会落到 Client\Binaries\Win64）。
             */
            const foundRoot = game.builtinKey === 'silverpalace'
              ? silverDetect.resolveClientRoot(found)
              : (kuroClientRootOf(found) || path.dirname(found));
            const normTarget = String(foundRoot).replace(/[\\/]+$/, '').toLowerCase();
            const occupied = (game.servers || []).some((item) => {
              if (!item || item.id === detected.id || item.channel === detected.channel) return false;
              const other = String(item.root || '').replace(/[\\/]+$/, '').toLowerCase();
              if (!other) return false;
              return other === normTarget || other.startsWith(`${normTarget}\\`) || other.startsWith(`${normTarget}/`);
            });
            if (detected.channel !== 'official' && occupied) {
              writeLaunchLog(`detect ${game.builtinKey}: 扫到的目录已被别的渠道占用，不写入 ${detected.channel} 行 ← ${foundRoot}`);
            } else {
              detected.path = found;
              detected.root = foundRoot;
              detected.incomplete = false;
              detected.unavailable = false;
            }
          }
          if (detected && (!active || !activeHadPath)) {
            const activeRoot = game.builtinKey === 'silverpalace'
              ? silverDetect.resolveClientRoot(found)
              : path.dirname(found);
            game.activeServerId = detected.id;
            game.target = found;
            game.workDir = activeRoot;
          }
          updated.push(game.name);
        }
      }
      // 检测完再扫一遍：discover 类逻辑可能又把路径写回了旧行
      repaired += await repairServerChannels();
      if (updated.length || repaired) {
        await getStore().saveNow();
        pushState(true);
      }
      if (!updated.length) {
        return {
          ok: false,
          error: id
            ? '没有自动找到安装位置，可以手动选择启动程序，或前往官网下载。'
            : '没有自动找到已安装的游戏，可以手动添加或前往官网下载。',
        };
      }
      return {
        ok: true,
        updated,
        path: id ? targets[0].target : null,
      };
    });

    ipcMain.handle('games:detect-server', async (_event, id, serverId) => {
      const game = getStore().data.games.find((item) => item.id === id);
      if (!game) return { ok: false, error: '没有找到这个游戏' };
      const server = (game.servers || []).find((item) => item.id === serverId);
      if (!server) return { ok: false, error: '没有找到这个服务器' };
      const found = await detectServerExecutable(game, server);
      if (!found) {
        return {
          ok: false,
          error: `没扫到${server.name}的客户端。它可能还没下载，或者装在非常规目录里 —— 可以手动选路径。`,
        };
      }
      /*
       * 2026-11-17（）：
       * 非官服渠道不能和别的渠道共用同一个安装目录 —— 扫到的这个 exe 所在的目录
       * 如果已经被别的渠道行占了，就不写这一行，改成提示用户「硬链接生成一份」。
       *
       * 鸣潮要按「本体根」比：主程序在 Client\Binaries\Win64 下（三层深），
       * 本体根由根目录的 launcherDownloadConfig.json 认定。用 exe 目录比会
       * 把同一个本体根的两个渠道误判成「没占用」，也拦不住真冲突。
       */
      const foundRoot = game.builtinKey === 'silverpalace'
        ? silverDetect.resolveClientRoot(found)
        : (kuroClientRootOf(found) || path.dirname(found));
      const target = String(foundRoot).replace(/[\\/]+$/, '').toLowerCase();
      const shared = (game.servers || []).some((item) => {
        if (!item || item.id === server.id || item.channel === server.channel) return false;
        const other = String(item.root || '').replace(/[\\/]+$/, '').toLowerCase();
        if (!other) return false;
        return other === target || other.startsWith(`${target}\\`) || other.startsWith(`${target}/`);
      });
      if (server.channel !== 'official' && shared) {
        return {
          ok: false,
          error: `扫到的${server.name}客户端和别的渠道装在同一个目录里（${foundRoot}）。每个渠道要一份独立目录，请点「硬链接生成一份」。`,
        };
      }
      server.path = found;
      // 鸣潮的本体根不是 exe 目录（主程序在 Client\Binaries\Win64 下），
      // 靠根目录的 launcherDownloadConfig.json 认。填 exeDir 会让「点更新」
      // 判成「不是库洛官方客户端」（2026-11-17 报障）。
      server.root = foundRoot;
      server.incomplete = false;
      server.unavailable = false;
      await getStore().saveNow();
      pushState(true);
      return { ok: true, path: found, name: server.name };
    });

    ipcMain.handle('games:deep-scan', async () => {
      if (typeof deepScanAll !== 'function') {
        return { ok: false, error: '全盘扫描组件没有加载出来' };
      }
      try {
        const results = await deepScanAll();
        return { ok: true, results };
      } catch (error) {
        writeLaunchLog(`deep-scan failed: ${error && error.message}`);
        return { ok: false, error: (error && error.message) || '全盘扫描失败' };
      }
    });

    /*
     * 把用户在「全盘扫描结果」里勾选的客户端写进对应渠道行。
     */
    ipcMain.handle('games:apply-deep-scan', async (_event, items) => {
      if (typeof applyDeepScanResults !== 'function') {
        return { ok: false, error: '写入组件没有加载出来' };
      }
      try {
        return await applyDeepScanResults(items);
      } catch (error) {
        writeLaunchLog(`apply-deep-scan failed: ${error && error.message}`);
        return { ok: false, error: (error && error.message) || '写入失败' };
      }
    });

    ipcMain.handle('games:sync-official', async () => syncAllOfficial());

    ipcMain.handle('games:launch', async (_event, id, options) => {
      const selectedGame = getStore().data.games.find(item => item.id === id);
      return require('./azur-switch').withChannelAction(selectedGame, 'launch', async () => {
      const game = getStore().data.games.find((g) => g.id === id);
      if (!game) return { ok: false, error: '没有找到这个游戏' };
      /*
       * purpose 目前只有一个值：'predownload'（异环「打开官方预下载」）。
       * 这条路上的差别是：不刷新最近游玩、不自动点「开始游戏」，也绝不杀掉
       * 已经在跑的官方启动器（用户可能正靠它下载预下载资源）。
       */
      const purpose = options && typeof options === 'object' ? String(options.purpose || '') : '';
      // 先清掉已经不存在的进程，避免「点了没反应、只说游戏在运行」
      if (await pruneStaleRunning()) pushState(true);
      if (getRunning().has(id)) return { ok: false, error: '游戏已经在运行了' };
      if (getLaunching().has(id)) {
        return { ok: false, error: '正在启动中，请稍候…（如果弹出了管理员授权窗口，请点“是”）' };
      }

      let target = String(game.target || '').trim();
      let launchWorkDir = String(game.workDir || '').trim();
      const activeServer = (game.servers || []).find(
        (server) =>
          server.id === game.activeServerId &&
          server.path &&
          targetExists(server.path) &&
          // 旧单 work 混合目录绝不沿用：否则 allowPackDownload 会被关掉、
          // 重建失败又被「尽力而为」吞掉，最后静默启动那个 3~9 秒就崩的目录。
          !isEndfieldLegacyWorkRoot(path.dirname(server.path))
      );
      const selectedServer = (game.servers || []).find(server => server.id === game.activeServerId);
      const mihoyoB = selectedServer?.channel === 'bilibili' &&
        MIHOYO_CHANNEL_KEYS.includes(game.builtinKey);
      if (mihoyoB && !activeServer) {
        writeLaunchLog(`launch ${id}: B服启动路径不可用 ${selectedServer.path || '(空)'}`);
        return { ok: false, error: '当前选中 B 服，但它的启动程序不存在。请在服务器管理中重新选择 B 服目录里的游戏程序。' };
      }
      if (activeServer) {
        target = activeServer.path;
        launchWorkDir = mihoyoB ? path.dirname(target) : activeServer.root || path.dirname(target);
      }
      /*
       * stale 标记闭环（审计 B3）：更新本体后被自动同步标记的运行时，
       * 启动时读一下 `.hxl-runtime-stale.json`，给用户一个「运行时还没跟上本体」
       * 的提示，而不是让标记写完没人读、静默留在盘上。提示非阻断：
       * 同步可能已经跑完（标记被清除），也可能还在跑，都照常启动。
       */
      if (activeServer && activeServer.runtimeLinked && activeServer.root) {
        try {
          if (typeof runtimeState?.isRuntimeStale === 'function' &&
              runtimeState.isRuntimeStale(activeServer.root)) {
            writeLaunchLog(
              `launch ${id}: ${activeServer.name || ''} 运行时仍带 stale 标记（已落后本体，建议点「重建运行时」）`
            );
            send('toast', {
              type: 'warning',
              message: `${game.name || ''}：${activeServer.name || ''} 的运行时仍落后于本体，建议点「重建运行时」同步。`,
            });
          }
        } catch {
          /* 读取失败不影响启动 */
        }
      }
      /*
       * 鸣潮 WeGame 版不能用本地 exe 直接启动：缺 Rail 登录票据（rail_api64.dll
       * 的 FROM_WEGAME_LOGIN / railSessionTicket）与 ACE+TenProtect 环境，直接
       * spawn 会进不去游戏。必须走 URI 拉起 WeGame 客户端，由它完成票据注入
       * 再启动（_wegame-launch-research.md 一手结论）。server.path 仍存真实 exe
       * 供识别/状态判定用，这里只改启动目标；下面已有的 scheme 分支会接住它。
       */
      if (activeServer && activeServer.channel === 'wegame' && game.builtinKey === 'wutheringwaves') {
        target = WEGAME_LAUNCH_URI;
      }
      /*
       * 蓝色星原：直启 + 官方启动器托管两种方式（2026-12-04 用户定案）。
       *
       * 直启：spawn 游戏本体并补 -start=azurpromilia_launcher，跳过启动器界面；
       *   代价是不继承登录态（官方是用环境变量交接账号的，参数不带）。
       * 托管：提权起 launcher.exe → CDP 触发 r2m.gameEntry → 检到游戏后关启动器，
       *   登录态由官方自己交接。注意 2026-11-26 实测：直接 spawn 游戏曾触发 ACE
       *   「安全组件发生异常」，所以直启保留但仍需实测，托管是保底路径。
       */
      if (game.builtinKey === 'azurpromilia' && !getRunning().has(id)) {
        /*
         * 蓝色星原有两种启动方式（2026-12-04 用户定案）：
         *
         *   直启（默认）：spawn 游戏本体，补 -start=azurpromilia_launcher。
         *     这是服务端 launchParams 的原值，能跳过官方启动器界面直接进游戏。
         *     但它**不继承登录态** —— 官方启动器是在 spawn 前把 manjuu_user_info /
         *     manjuu_channel_info 写进环境变量才交接账号的，命令行参数不带这些。
         *     所以直启需要用户自己在游戏内登录一次。
         *
         *   托管（via='launcher'）：提权起 launcher.exe → CDP 触发 r2m.gameEntry
         *     → 检测到游戏 → 关掉启动器。登录态由官方启动器自己交接，这是唯一
         *     不需要碰用户凭据的带登录态路径。
         */
        const azurVia = options && typeof options === 'object' ? String(options.via || '') : '';
        if (azurVia === 'launcher') {
          const launching = getLaunching();
          launching.set(id, Date.now());
          let azurResult;
          try {
            const channel = selectedServer?.channel || 'official';
            const azurSwitch = require('./azur-switch');
            const code = azurSwitch.channelToCode(channel);
            if (!code) throw new Error('当前渠道不支持官方启动器托管');
            const found = azurSwitch.resolveLauncher(getStore().data.settings || {}, channel);
            if (!found.ok) {
              const error = new Error(found.error);
              error.code = found.code || 'LAUNCHER_NOT_FOUND';
              throw error;
            }
            if (found.channelCode !== code) {
              const switched = await azurSwitch.applyChannelToLauncher({
                userData: app.getPath('userData'), channel, launcherDir: found.dir,
                onLog: (msg) => writeLaunchLog(msg),
              });
              if (!switched.ok) throw new Error(switched.error);
            }
            /*
             * B服 / 国际服：源客户端是国服，硬链接铺过来后渠道身份仍是国服，
             * 必须把渠道差异文件独立出来（B服 86 条；国际服 8,430 条要下载 + 8,067 条要删）。
             * 官服不用做 —— 源就是官服。
             */
            if (channel === 'bilibili' || channel === 'global') {
              if (!activeServer) {
                throw new Error(
                  channel === 'global'
                    ? '请先配置有效的蓝色星原国际服游戏路径（或用「生成一份」以官服为源生成）'
                    : '请先配置有效的蓝色星原 B 服游戏路径'
                );
              }
              const healed = await require('./azur-channel-files').ensureChannelRuntime({
                root: path.dirname(activeServer.path),
                channel,
                onLog: (msg) => writeLaunchLog(msg),
                onProgress: (msg) => writeLaunchLog(`[azur] ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`),
              });
              if (!healed.ok) {
                throw new Error(
                  (healed.errors || []).slice(0, 3).join('，') ||
                    `蓝色星原${channel === 'global' ? '国际服' : 'B 服'}渠道文件准备失败`
                );
              }
            }
            azurResult = await azurLauncher.launchViaAzurLauncher({
              customLauncher: found.exe, channelCode: code,
              runtimeRoot: path.dirname(target),
              elevated: typeof currentElevation === 'function' && Boolean(currentElevation()),
              onProgress: (msg) => writeLaunchLog(msg), onLog: (msg) => writeLaunchLog(msg),
            });
          } catch (error) {
            azurResult = {
              ok: false,
              code: error.code || '',
              error: '蓝色星原启动失败：' + error.message,
            };
          }

          if (azurResult && azurResult.ok) {
            try {
              await markLaunched(game);
              trackGameProcess(id, path.basename(target), Date.now()).catch(() => {});
            } catch {
              /* 记账失败不影响已经起来的游戏 */
            }
            writeLaunchLog(`launch ${id}: 蓝色星原启动成功 pid=${azurResult.pid || 0}`);
            /*
             * 返回扁平结构（ok/error 直接在顶层），与终末地/鸣潮等其它分支一致。
             * 蓝色星原曾返回 `{ handled: true, result: {...} }` 的嵌套结构，
             * 而 preload 的 launch 直接透传、前端读的是 `result.ok / result.error`，
             * 于是 ok/error 全为 undefined，前端只能显示 toast 默认的「操作失败，请重试」
             * （2026-11-28 报障）。
             */
            return { ok: true, pid: azurResult.pid, official: true, managed: true };
          }

          launching.delete(id);
          const azurMsg = (azurResult && azurResult.error) || '蓝色星原启动失败';
          writeLaunchLog(`launch ${id}: 蓝色星原启动失败：${azurMsg}`);
          /* 已经替用户把官方启动器打开了，就到此为止，不要退回旧链路再起一次 */
          if (azurResult && (azurResult.reason === 'need-elevation' || azurResult.reason === 'manual-required')) {
            return { ok: false, manualOpened: true, reason: azurResult.reason, error: azurMsg };
          }
          return { ok: false, code: azurResult.code || '', error: azurMsg };
        }

        /*
         * 直启也要把渠道运行时文件补对：游戏进程读的是自己目录下的
         * mj_sdk/res/app_config.dat（以及 B服 / 国际服那一整套渠道 SDK），
         * 不是启动器目录里那份。不补会带着错误渠道身份进游戏。
         */
        {
          const channel = selectedServer?.channel || 'official';
          const azurSwitch = require('./azur-switch');
          const code = azurSwitch.channelToCode(channel);
          if (!code) return { ok: false, error: '当前渠道不支持蓝色星原直启' };
          if (channel !== 'official') {
            if (!activeServer) {
              return {
                ok: false,
                error:
                  channel === 'global'
                    ? '请先配置有效的蓝色星原国际服游戏路径（或用「生成一份」以官服为源生成）'
                    : '请先配置有效的蓝色星原 B 服游戏路径',
              };
            }
            const healed = await require('./azur-channel-files').ensureChannelRuntime({
              root: path.dirname(activeServer.path),
              channel,
              onLog: (msg) => writeLaunchLog(msg),
            });
            if (!healed.ok) {
              return {
                ok: false,
                error:
                  (healed.errors || []).slice(0, 3).join('，') ||
                  '蓝色星原渠道文件准备失败',
              };
            }
          }
          writeLaunchLog(
            'launch ' + id + ': 蓝色星原直启 channel=' + channel + '（不继承官方登录态，需在游戏内登录）'
          );
        }
      }
      if (game.builtinKey === 'endfield' && !getRunning().has(id)) {
        // 所有渠道统一先走自动生成：该渠道的独立运行时已建好且签名未变就只复用（很快），
        // 只有目录里连 Endfield.exe 都没有、或基础客户端更新过才会重建，并清掉 incomplete
        // 让启动页状态点变绿。
        const efServer = (game.servers || []).find((server) => server.id === game.activeServerId);
        if (efServer) {
          // 已经能直接启动时就不要再为了补渠道包让「开始游戏」等上一场下载
          const prepared = await ensureEndfieldChannelRuntime(game, efServer, {
            allowPackDownload: !(activeServer && targetExists(activeServer.path)),
            allowRuntimeBase: true,
          }).catch((error) => {
            // 已经有可用路径时尽力而为：重建失败不阻断启动；连路径都没有就只能报错。
            if (activeServer && targetExists(activeServer.path)) return null;
            return { ok: false, error: '自动生成' + efServer.name + '运行时失败：' + error.message };
          });
          if (prepared) writeLaunchLog(`launch ${id}: endfield runtime ok=${prepared.ok !== false} built=${prepared.built === true} root=${prepared.runtimeRoot || ''}`);
          if (prepared && prepared.ok === false) return prepared;
          if (prepared) {
            /*
             * 闪断更新前的保险（2026-11-22）：老版本建的运行时里，Persistent 的
             * index_main.json / pref_*.json / VFS\*.blc 可能还和别的渠道共用一个 inode。
             * 游戏热更是同 inode 原地写，一次更新会把所有渠道的索引一起写新，
             * 其他渠道没下对应 .chk，就会一直弹「文件缺失或损坏」。
             * 启动前先把这些仍共享的状态文件断链成独立拷贝；健康树这里是 0 次拷贝。
             */
            if (prepared.runtimeRoot) {
              try {
                const deshed = await breakSharedPersistentState(prepared.runtimeRoot);
                if (deshed.broke || deshed.failed) {
                  writeLaunchLog(
                    `launch ${id}: Persistent 状态断链 ${deshed.broke} 个（检查 ${deshed.checked}，失败 ${deshed.failed}，${(deshed.bytes / 1048576).toFixed(1)}MB）`
                  );
                }
              } catch (error) {
                writeLaunchLog(`launch ${id}: Persistent 状态断链异常 ${error.message}`);
              }
            }
            target = prepared.launchPath;
            launchWorkDir = prepared.runtimeRoot;
          }
        }
      }
      /*
       * 启动前轻量只读预检（边界①）：只读已落盘的 server.predownload 发个 toast，
       * 补掉「启动后 18 秒定时检查」的空窗。fire-and-forget：不联网、不下载、
       * 不阻断启动；异环打开官方预下载那条路不提示。异常一律吞掉。
       */
      if (purpose !== 'predownload' && activeServer) {
        try { launchPreflightNotice(game, activeServer); } catch {}
      }
      if (!target) {
        return { ok: false, error: '尚未配置启动程序，请先在「编辑游戏」中选择游戏主程序' };
      }

      try {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
          await shell.openExternal(target);
          await markLaunched(game);
          return { ok: true, external: true };
        }

        if (!path.isAbsolute(target)) {
          return { ok: false, error: '启动程序路径不完整，请在「编辑游戏」中重新选择' };
        }

        if (!fs.existsSync(target)) {
          return { ok: false, error: '找不到已配置的启动程序（可能被移动或卸载），请在「编辑游戏」中重新选择' };
        }

        const stat = fs.statSync(target);
        if (!stat.isFile()) return { ok: false, error: '所选启动路径不是可执行文件，请在「编辑游戏」中重新选择游戏主程序' };

        let nteDirectArgs = [];
        if (game.builtinKey === 'neverness' && getStore().data.settings.nevernessUseOfficialLauncher !== false) {
          /*
           * 官方启动链的中间环节 NTEGame.exe /launcher：自带资源校验，直达登录窗，
           * 跳过 NTELauncher 主界面（资讯/商城那些）——点花筱灵「启动」≈直接到登录。
           * NTEGame 不在时回落 NTELauncher.exe 完整链路。
           */
          const nteGame = findNteGame(target);
          if (nteGame) {
            writeLaunchLog(`launch ${id}: NTE direct game chain=${nteGame}`);
            target = nteGame;
            nteDirectArgs = ['/launcher'];
          } else {
            const launcher = findNteLauncher(target);
            if (launcher) {
              writeLaunchLog(`launch ${id}: NTE official launcher=${launcher}`);
              target = launcher;
            }
          }
          /*
           * 清掉官方启动器的托盘残留：它关窗只是缩托盘，进程不退。带着旧进程 spawn
           * 会触发它的单实例「唤醒旧实例→旧实例退出→新实例秒退」，点了等于没点。
           */
          if (/^nte(game|launcher)\.exe$/i.test(path.basename(target))) {
            if (purpose === 'predownload' || purpose === 'update') {
              /*
               * 预下载只借用官方启动页：它已经开着就直接拉到前台，绝不先杀掉。
               * 官方正在下载预下载资源时把它结束掉，等于把用户几十分钟的进度连进程一起收了。
               */
              const alive = await listRunningImages(['NTEGame.exe']);
              if (alive.length) {
                await activateWindowByImage('NTEGame.exe');
                writeLaunchLog(`launch ${id}: NTE official launcher already open, reused for predownload`);
                return { ok: true, reused: true, officialPage: true };
              }
            }
            const nteClear = await clearNteLingeringLauncher(id);
            if (nteClear.code === 'game-running') {
              return { ok: false, error: '异环已经在运行中，如需重启请先退出当前游戏。' };
            }
            if (nteClear.code === 'updater-running') {
              return { ok: false, error: '异环官方更新器正在自更新，请稍等十几秒后再试。' };
            }
          }
        }

        if (game.builtinKey === 'endfield') {
          /*
           * 「点了启动却弹出官方启动器」的根因：安装/更新/兜底链路会把 server.path
           * 存成 PlatformProcess.exe（平台进程）甚至 HypergryphLauncher.exe ——
           * 这两个直接跑起来就是官方平台/启动器界面，永远不会是游戏。
           * 启动前统一修正：同目录（或 workDir）有 Endfield.exe 就用它，
           * 按官方启动器托管布局再找一层（games\Endfield Game\Endfield.exe）；
           * 都没有就明确报错，绝不直接执行平台进程。
           */
          const baseName = path.basename(target).toLowerCase();
          if (baseName !== 'endfield.exe') {
            const rootDir =
              launchWorkDir && fs.existsSync(path.join(launchWorkDir, 'Endfield.exe'))
                ? launchWorkDir
                : path.dirname(target);
            const gameExe = [
              path.join(path.dirname(target), 'Endfield.exe'),
              path.join(rootDir, 'Endfield.exe'),
              path.join(path.dirname(target), 'games', 'Endfield Game', 'Endfield.exe'),
              path.join(rootDir, 'games', 'Endfield Game', 'Endfield.exe'),
            ].find((candidate) => fs.existsSync(candidate));
            if (gameExe) {
              writeLaunchLog(`launch ${id}: 终末地启动路径被修正 ${target} -> ${gameExe}`);
              target = gameExe;
              launchWorkDir = path.dirname(gameExe);
            } else if (/platformprocess|hypergryphlauncher/i.test(baseName)) {
              writeLaunchLog(`launch ${id}: 终末地路径指向平台进程且找不到游戏本体：${target}`);
              return {
                ok: false,
                error:
                  '这个服务器指向的是官方启动器的平台进程，不是游戏本体（Endfield.exe 缺失）。' +
                  '请在这个服务器上点「重建运行时」，或到服务器设置里把路径指到 Endfield.exe。',
              };
            }
          }
        }

        if (game.builtinKey === 'arknights') {
          /*
           * 明日方舟官服 / B服 的目录里同样躺着 PlatformProcess.exe（鹰角两家游戏
           * 共用同一套平台层，Xel-Launcher 的方舟渠道清单里就包含它）。扫描时我们
           * 只认 Arknights.exe 当入口，不会存成它；但用户手改过路径、或者数据是从
           * 更早的版本升上来的，server.path 有可能已经指向平台进程 —— 跑起来就是
           * 官方平台界面。这里同样修正到本体。
           */
          const baseName = path.basename(target).toLowerCase();
          if (baseName !== 'arknights.exe') {
            const rootDir =
              launchWorkDir && fs.existsSync(path.join(launchWorkDir, 'Arknights.exe'))
                ? launchWorkDir
                : path.dirname(target);
            const gameExe = [
              path.join(path.dirname(target), 'Arknights.exe'),
              path.join(rootDir, 'Arknights.exe'),
              path.join(path.dirname(target), 'games', 'Arknights Game', 'Arknights.exe'),
              path.join(rootDir, 'games', 'Arknights Game', 'Arknights.exe'),
            ].find((candidate) => fs.existsSync(candidate));
            if (gameExe) {
              writeLaunchLog(`launch ${id}: 明日方舟启动路径被修正 ${target} -> ${gameExe}`);
              target = gameExe;
              launchWorkDir = path.dirname(gameExe);
            } else if (/platformprocess|hypergryphlauncher/i.test(baseName)) {
              writeLaunchLog(`launch ${id}: 明日方舟路径指向平台进程且找不到游戏本体：${target}`);
              return {
                ok: false,
                error:
                  '这个服务器指向的是官方启动器的平台进程，不是游戏本体（Arknights.exe 缺失）。' +
                  '请在这个服务器上点「重建运行时」，或到服务器设置里把路径指到 Arknights.exe。',
              };
            }
          }
        }

        const lower = target.toLowerCase();
        let cwd = launchWorkDir && fs.existsSync(launchWorkDir) ? launchWorkDir : path.dirname(target);
        if (
          game.builtinKey === 'neverness' &&
          ['ntelauncher.exe', 'ntegame.exe'].includes(path.basename(target).toLowerCase())
        ) {
          cwd = path.dirname(target);
        }
        let args = splitArgs(game.args);
        /*
         * 渲染后端（DX11 / DX12）参数拼在最前面：用户自定义参数在后，
         * 万一两边写了冲突的开关，以用户手填的为准。
         */
        const renderArgs = renderApi.argsFor(game.builtinKey, game.renderApi);
        if (renderArgs.length) args = [...renderArgs, ...args];
        if (
          nteDirectArgs.length &&
          path.basename(target).toLowerCase() === 'ntegame.exe' &&
          !args.some((item) => /^\/?launcher$/i.test(item))
        ) {
          args = [...nteDirectArgs, ...args];
        }

        /*
         * 蓝色星原直启参数：-start=azurpromilia_launcher 是官方启动器从
         * launchParams 拿到的原值，传给游戏本体可跳过启动器界面。
         * 只补这一个；用户自定义参数里已经写了就不重复。
         */
        if (
          game.builtinKey === 'azurpromilia' &&
          path.basename(target).toLowerCase() === 'azurpromilia.exe' &&
          !args.some((item) => /^-start=/i.test(item))
        ) {
          args = ['-start=azurpromilia_launcher', ...args];
        }

        /*
         * 鸣潮：客户端启动后会做一条 UE4 断言
         *   Fatal error: [File:Unknown] [Line: 54] kuro: Use launcher to start game!
         * 缺了启动器给的上下文（画质档位 -krqlv=）就自杀，进程十几秒后自己退掉，
         * 表现就是「点了开始游戏，弹一下就没了」。
         *
         * 本机 A/B 实测（_wuwa-ab-test.ps1）：同一个父进程、同一个 exe，
         * 不带参数 → 退出；带 -krqlv=hd → 存活。客户端二进制里也没有读父进程路径的
         * API，所以它并不在乎父进程是谁，缺的是这个参数。
         * 画质档位取自本体根的 launcherDownloadConfig.json 的 bundles 键（官服/B服都是 HD）。
         */
        if (game.builtinKey === 'wutheringwaves' && !/^wegame:/i.test(target)) {
          // 如果用户误选了根目录转发器 Wuthering Waves.exe，自动切到真正的 UE4 主程序，确保 -krqlv= 参数直接生效
          if (path.basename(target).toLowerCase() === 'wuthering waves.exe') {
            const realExe = path.join(path.dirname(target), 'Client', 'Binaries', 'Win64', 'Client-Win64-Shipping.exe');
            if (fs.existsSync(realExe)) {
              writeLaunchLog(`launch ${id}: 鸣潮目标为根目录转发器，自动切换至主程序 ${realExe}`);
              target = realExe;
              if (!launchWorkDir || !fs.existsSync(launchWorkDir)) cwd = path.dirname(realExe);
            }
          }
          try {
            const wuwa = wuwaLaunch.resolveLaunchArgs(target, args);
            if (wuwa.args.length) {
              args = [...args, ...wuwa.args];
              writeLaunchLog(
                `launch ${id}: 鸣潮补启动参数 ${wuwa.args.join(' ')}（${wuwa.source}：${wuwa.note}）`
              );
            }
          } catch (error) {
            /* 算不出参数也不能挡住启动：客户端顶多自己断言退出，用户还能用官方启动器 */
            writeLaunchLog(`launch ${id}: 鸣潮启动参数计算失败 ${error.message}`);
          }
        }

        if (lower.endsWith('.lnk') || lower.endsWith('.url')) {
          /*
           * 终末地不支持快捷方式启动：快捷方式可能指向官方启动器（会多弹一次它的界面），
           * 也让启动路径无法确定。让用户把路径直接指到 Endfield.exe。
           */
          if (game.builtinKey === 'endfield') {
            return {
              ok: false,
              error: '终末地不能用快捷方式启动（可能指向官方启动器）。请在这个服务器上把路径直接指到 Endfield.exe。',
            };
          }
          const openError = await shell.openPath(target);
          if (openError) return { ok: false, error: openError };
          await markLaunched(game);
          return { ok: true, external: true };
        }

        if (!lower.endsWith('.exe') && !lower.endsWith('.bat') && !lower.endsWith('.cmd')) {
          const openError = await shell.openPath(target);
          if (openError) return { ok: false, error: openError };
          await markLaunched(game);
          return { ok: true, external: true };
        }

        /*
         * 终末地：不论 exe 叫什么名字（含用户改过名的 Endfield_cn.exe），一律走
         * 启动辅助路径 —— 落到下面的通用启动时，游戏拿不到它期望的进程上下文，会在
         * 进入登录界面之前就退出。指向平台进程的那种在上面已经被拦下。
         *
         * 明日方舟**不走**这条链路：它用普通启动即可。Xel-Launcher 里也是同一条界线
         * —— 它的父进程辅助只对 Endfield / BiliEndfield / GlobalEndfield /
         * PlayEndfield 四个渠道启用，Arknights 系一律普通启动。套上去只会让每次开
         * 方舟都白跑一次辅助进程，在没装终末地的机器上还会必然失败。
         */
        if (game.builtinKey === 'endfield') {
          /*
           * 首选「官方托管启动」（2026-11-21 起）：真的把官方 Games.exe 拉起来，
           * 由它自己用 CreateProcess 起游戏 —— 父进程就是真官方启动器，没有任何
           * 伪装，官方那套「必须由官方启动器打开」的校验天然通过。
           *
           * 原理：官方启动器界面是 Qt WebEngine 网页，用
           * QTWEBENGINE_REMOTE_DEBUGGING 开调试口后，发它自己的 bridge 事件
           * click_main_btn，等价于「替用户点了那颗开始游戏按钮」。
           * 跨渠道靠 junction 把安装目录指向对应渠道运行时（实测官方全盘接受），
           * 点完立刻换回来，所以更新永远落到官服目录上。
           */
          const officialLaunch = await tryOfficialLaunch(game, target, cwd, args, {
            writeLaunchLog,
            getLaunching,
            currentElevation,
            markLaunched,
            trackGameProcess,
            send,
            /* tryOfficialLaunch 内部要读 settings（启动方式/失败计数），以前没传进来，
               path 走到 191 行就 ReferenceError: getStore is not defined —— 终末地打不开的真因 */
            getStore,
            getOfficialGamesExe: () => {
              try {
                return String((getStore().data.settings || {}).endfieldOfficialGamesExe || '').trim();
              } catch {
                return '';
              }
            },
          });
          if (officialLaunch && officialLaunch.handled) return officialLaunch.result;
          /* 官方托管启动没成功（没装官方启动器 / 用户没指定它的位置）：如实报错。
           * 终末地要求父进程是官方启动器，普通方式拉起必然在登录界面之前退出，
           * 与其让用户对着黑屏猜，不如直接告诉他去装官方启动器。 */
          return {
            ok: false,
            error: '没找到鹰角官方启动器（Games.exe）。请先安装官方启动器，或在「设置 → 行为」里指定它的位置。',
          };
        }

        /*
         * 渠道体检（2026-11-16 报障：原神从国际服切回官服后，账号「上次登录」从 11-13
         * 变回 11-04 并要求重新登录）。
         *
         * 那次把 2.10.1 → 2.10.2 的改动面和所有会写游戏目录 / 注册表的代码都翻了一遍：
         * 启动器没有写过原神目录里的任何账号文件，也没有整项导入注册表的能力。所以最可能
         * 的成因是「选了官服那一行，实际拉起的却是国际服客户端」——两边的账号态不在同一处，
         * 表现就像账号被回滚了。以前 launch.log 只有 target= 一行，看不出这层错配。
         *
         * 这里补一条渠道对照：所选渠道 vs 客户端自己声明的渠道（config.ini 优先，
         * 其次 exe 名/目录名）。不一致就落日志 + 明确提示，用户至少知道该去改哪一行。
         * 体检失败一律吞掉 —— 它绝不能挡住启动。
         */
        try {
          const chosenChannel = String((activeServer && activeServer.channel) || '');
          /*
           * 这里原来只看 config.ini（configChannelFromPath）。
           * 但第三方三服切换器会把官服目录的 ini 改成 cps=bilibili，
           * 于是点启动必弹「那个目录里是B服客户端，账号会串到另一个服」——纯误报。
           *
           * resolveChannelFromRoot 会拿渠道 SDK（BLPlatform64 / PCGameSDK.dll）复核：
           * ini 说是 B服、目录里却没有渠道件 → 判成官服（evidence=config-conflict）。
           * ini 只用来落日志，最终判定以它为准。
           */
          const iniChannel = clientChannel.configChannelFromPath(target) || '';
          const hintChannel = clientChannel.pathChannelHint(target) || '';
          const resolved = clientChannel.resolveChannelFromRoot
            ? clientChannel.resolveChannelFromRoot(path.dirname(target))
            : null;
          const actualChannel = (resolved && resolved.channel) || iniChannel || hintChannel;
          const mismatch =
            MIHOYO_CHANNEL_KEYS.indexOf(game.builtinKey) >= 0 &&
            CHANNEL_PROBE_KEYS.indexOf(chosenChannel) >= 0 &&
            Boolean(actualChannel) &&
            chosenChannel !== actualChannel;
          writeLaunchLog(
            `launch ${id}: server=${(activeServer && activeServer.name) || '(未配置)'} ` +
              `chosen=${chosenChannel || '-'} ini=${iniChannel || '-'} hint=${hintChannel || '-'}` +
              (mismatch ? ` MISMATCH actual=${actualChannel}` : '')
          );
          if (mismatch) {
            send('toast', {
              type: 'error',
              message:
                `「${(activeServer && activeServer.name) || game.name || '这一行'}」标的是${clientChannel.channelLabel(chosenChannel)}，` +
                `但那个目录里是${clientChannel.channelLabel(actualChannel)}客户端 —— 账号会串到另一个服。` +
                '请点这一行的“编辑”重新选目录。',
            });
          }
        } catch {
          /* 体检只是体检，不许影响启动 */
        }

        /*
         * 白银之城：ACE 反作弊服务必须先跑起来，否则游戏 11 秒后自己退出。
         *
         * 为什么放在 spawn 前这一刻（而不是更早）：服务空闲 45~60 秒就自行回收，
         * 早于这个点会把空窗留出来。实测冷启动到 Running 约 0.7 秒，用户感知不到。
         *
         * 失败就不启动：那样拉起来也只是让用户看着黑屏 11 秒，不如把原因说清。
         *
         * ── 本分支只做两件事（2026-12-13 收敛后的最终形态）──────────────
         *   ① 把启动目标从三层深的 `-Win64-Shipping.exe` 换成游戏根下的
         *      `SilverPalaceClient.exe`（UE BootstrapPackagedGame）。这是真修正：
         *      官方启动器启动的就是那个引导器，再由它拉起 Shipping。
         *   ② 把 ACE 服务拉起来（普通权限即可，服务 DACL 给了 Everyone START）。
         *
         * ── 试过但撤掉的（都写下来，免得以后重踩）───────────────────
         *   · 提权启动（Start-Process -Verb RunAs）：实测仍在 22~25 秒退出，
         *     且每次多弹一次 UAC，收益为零 → 去掉；
         *   · 后台拉起官方启动器 + 设 HESDK_LAUNCHER_DIR：实测同样无效。
         *     官方启动器只在「点开始游戏」那一刻才建共享内存、写 token，
         *     光让它跑着并不能让游戏拿到登录态 → 去掉。
         *   对应实现保留在 silver-launch.js（startElevatedProcess /
         *   ensureLauncherRunning），仅作为以后备查，本流程不再调用。
         */
        if (game.builtinKey === 'silverpalace') {
          /*
           * 2026-12-14：改为「官方启动器托管」。
           *
           * 旧链路（ACE + 引导器直启）缺少官方在点击「开始游戏」时生成的
           * AES 加密共享内存 payload，游戏会在约 20 秒主动退出。协议虽已离线
           * 还原，但自造 payload 属于绕过官方启动链路，不适合作为默认分发方案。
           *
           * 托管只替用户点官方的「开始游戏」，不碰更新、不注入、不改文件。
           * 官方启动器保持运行（用户实测关闭它游戏也可继续，但保留更稳）。
           */
          const chosenChannel = String((activeServer && activeServer.channel) || 'official').toLowerCase();
          let customExe = '';
          try {
            const settings = (getStore().data.settings) || {};
            // 只认当前渠道自己的路径；通用旧字段仅允许官服使用，
            // 防止 B服/国际服被错误地拿官服启动器拉起（渠道 SDK / env 不同）。
            customExe = settings[`silverLauncherExe_${chosenChannel}`] || '';
            if (chosenChannel === 'official' && !customExe) {
              customExe = settings.silverLauncherExe || '';
            }
          } catch {
            /* 设置读不到就自动发现 */
          }

          const runtimeRoot = String((activeServer && (activeServer.root || activeServer.rootDir)) || launchWorkDir || '');
          const resolvedLauncher = silverOfficialHost.findLauncher(chosenChannel, customExe, {
            gameRoot: runtimeRoot,
            bypassCache: true,
          });
          if (!resolvedLauncher.ok) {
            writeLaunchLog(`launch ${id}: silver launcher unavailable -> ${resolvedLauncher.error}`);
            return {
              ok: false,
              code: resolvedLauncher.code || 'LAUNCHER_NOT_FOUND',
              error: resolvedLauncher.error,
            };
          }

          getLaunching().set(id, Date.now());
          try {
            /*
             * 启动前再补一次安装绑定。
             *
             * 传入已经解析出的 resolvedLauncher.exe（而不是可能为空的 customExe），
             * 这样走自动发现或自定义子目录（如 D:\Games\SilverPalaceLauncherBilibili）时，
             * 也能准确补写对应的 app.conf.dat 和 Game 目录 junction。
             */
            try {
              const silverBinding = require('./silver-binding');
              if (runtimeRoot) {
                const bound = silverBinding.ensureSilverInstallBinding(chosenChannel, runtimeRoot, {
                  launcherExe: resolvedLauncher.exe || customExe,
                  onLog: (line) => writeLaunchLog(`launch ${id}: ${line}`),
                });
                if (bound.touched) {
                  writeLaunchLog(`launch ${id}: 已补写白银安装绑定 ${bound.written.length} 份`);
                }
              }
            } catch (error) {
              writeLaunchLog(`launch ${id}: 补写白银安装绑定失败（继续启动）：${error.message}`);
            }

            const hosted = await silverOfficialHost.launch({
              channel: chosenChannel,
              customExe: resolvedLauncher.exe || customExe,
              gameRoot: runtimeRoot,
              elevated: typeof currentElevation === 'function' ? Boolean(currentElevation()) : false,
              onLog: (line) => writeLaunchLog(`launch ${id}: ${line}`),
              onProgress: (message) => {
                try { send('launch-progress', { id, message }); } catch { /* ignore */ }
              },
            });

            if (!hosted.ok) {
              getLaunching().delete(id);
              writeLaunchLog(`launch ${id}: silver host blocked -> ${hosted.error}`);
              return { ok: false, code: hosted.code, error: hosted.error, manual: Boolean(hosted.manual) };
            }

            await markLaunched(game);
            // 始终追踪真正的游戏主进程（Shipping.exe），不要盯短命的 UE 引导器（SilverPalaceClient.exe），
            // 否则引导器交接完自行退出会导致启动器误判游戏已关闭、提前停止计时。
            trackGameProcess(
              id,
              silverOfficialHost.GAME_SHIPPING,
              Date.now(),
              150
            ).catch(() => {});
            return { ok: true, pid: hosted.pid, hosted: true };
          } catch (error) {
            getLaunching().delete(id);
            writeLaunchLog(`launch ${id}: silver host exception -> ${error && error.message ? error.message : String(error)}`);
            return { ok: false, error: (error && error.message) || '白银之城托管启动失败' };
          }
        }

        /*
         * 旧的「ACE + 引导器直启」分支已于 2026-12-14 停用（见上方托管分支）。
         * silver-launch.js 保留 ACE 时序与引导器定位实现，供以后排查使用；
         * 不要在这里恢复直启——缺少官方共享内存 payload 时游戏会主动退出。
         */

        const antiInject = require('./anti-inject');
        const guardRes = antiInject.guardGameLaunch({ target, args, cwd });
        if (!guardRes.ok) {
          writeLaunchLog(`launch ${id}: blocked (${guardRes.code}) ${guardRes.error}`);
          return guardRes;
        }

        getLaunching().set(id, Date.now());
        writeLaunchLog(`launch ${id}: target=${target} args=${args.join(' ')} cwd=${cwd}`);

        let pid = null;
        let shellError = '';
        const needExplicitArgs = args.length > 0 || (launchWorkDir && fs.existsSync(launchWorkDir));
        if (needExplicitArgs) {
          const result = await startWithShellExecute(target, args, cwd);
          if (result.ok) pid = result.pid;
          else shellError = result.error;
        } else {
          const openError = await shell.openPath(target);
          if (openError) {
            const result = await startWithShellExecute(target, args, cwd);
            if (result.ok) pid = result.pid;
            else shellError = result.error;
          }
        }

        if (!pid && shellError) {
          // 最后再尝试一次 CreateProcess，部分绿色程序不接受 ShellExecute。
          try {
            const child = spawn(target, args, {
              cwd,
              env: antiInject.sanitizeLaunchEnv(process.env),
              detached: true,
              stdio: 'ignore',
              windowsHide: false,
            });
            if (child.pid) {
              pid = child.pid;
              getRunning().set(id, { pid, startedAt: Date.now() });
              child.once('error', () => {
                getRunning().delete(id);
                pushState(true);
              });
              child.once('exit', () => finishGame(id));
              child.unref();
            }
          } catch (error) {
            getLaunching().delete(id);
            writeLaunchLog(`launch ${id}: failed ${shellError}; ${error.message}`);
            return { ok: false, error: shellError || error.message };
          }
        }

        // 确认拉起成功后再回写内存里的目标路径，避免前置失败污染 store 状态
        if (activeServer && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
          game.target = activeServer.path;
          game.workDir = launchWorkDir || path.dirname(activeServer.path);
        }
        // 预下载 / 本体更新都只是去官方页面下资源，不算「玩过这个游戏」——别去动最近游玩时间
        if (purpose !== 'predownload' && purpose !== 'update') await markLaunched(game);

        if (lower.endsWith('.exe') && !getRunning().has(id)) {
          const isNeverness = game.builtinKey === 'neverness';
          const trackExe = isNeverness ? 'HTGame.exe' : path.basename(target);
          trackGameProcess(
            id,
            trackExe,
            isNeverness ? null : Date.now(),
            isNeverness ? 150 : 25
          ).catch(() => {});
          /*
           * 请求了渲染后端就核对一次结果。
           * 参数传过去不等于生效：客户端可能不认这个开关，也可能显卡不支持而静默回退。
           * 45 秒足够冷启动写完 Player.log，又不至于拖到用户已经进游戏几分钟。
           * 详情只进启动日志，不打扰界面 —— 读不到日志路径是常态，不该弹提示。
           */
          if (renderArgs.length) {
            const probe = setTimeout(async () => {
              try {
                const requested = renderApi.labelFor(game.builtinKey, game.renderApi);
                const actual = await renderApi.readActualApi(game.builtinKey);
                writeLaunchLog(
                  `launch ${id}: 渲染后端 请求=${requested} 实际=${actual || '未从游戏日志确认'}`
                );
              } catch {
                /* 日志读不到就算了，不影响游戏 */
              }
            }, 45000);
            probe.unref?.();
          }
          if (isNeverness && path.basename(target).toLowerCase() === 'ntegame.exe') {
            if (purpose === 'predownload') {
              // 只试着点官方页面上的「预下载」，绝不点「开始游戏」——那是直接进游戏
              autoClickNtePredownload(id);
            } else if (purpose === 'update') {
              /*
               * 本体正式更新：官方启动页自己会先检测并下载资源，这里一个键都不点。
               * 点「预下载」是错的（那是提前下下一版），点「开始游戏」也没意义
               * （资源没更完它会自己拦下来），多一次无谓点击只是噪音。
               */
            } else {
              // 异环直达登录窗后，帮忙把「开始游戏」也点了（UIA 找按钮，找不到就静默让人点）
              autoClickNteStart(id);
            }
          }
        } else {
          getLaunching().delete(id);
        }

        return { ok: true, pid: pid || null };
      } catch (error) {
        getLaunching().delete(id);
        writeLaunchLog(`launch ${id}: exception ${error.message}`);
        return { ok: false, error: error.message };
      }
      }).catch(error => ({ ok: false, error: error.message }));
    });

    ipcMain.handle('games:stop', async (_event, id) => {
      if (!getRunning().has(id)) return { ok: false, error: '这个游戏没有在运行' };
      await killGame(id);
      return { ok: true };
    });

    ipcMain.handle('games:reveal', async (_event, id) => {
      const game = getStore().data.games.find((g) => g.id === id);
      if (!game || !game.target) return false;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(game.target)) return false;
      try {
        if (fs.existsSync(game.target)) {
          shell.showItemInFolder(game.target);
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    });
}

module.exports = { installGamesIpc };
