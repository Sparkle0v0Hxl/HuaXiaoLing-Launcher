'use strict';
/*
 * 提权流程回归（2026-12-16 对齐现行结构）：
 *   · 前端不再「每次开游戏都弹 UAC」，而是真正需要提权（返回 elevationRequired）时
 *     才用三选一弹窗问一次（开启 / 这次先不用 / 以后不再提醒）；
 *   · 主进程重启提权前记下 pendingLaunchGameId，重启回来由 game:autolaunch 续开；
 *   · 最近拒绝过 10 分钟内不再自动提权，但不是永久否决；已是管理员自动清掉拒绝记录。
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const mainSource = read('electron/main.js');
const appIpcSource = read('electron/app-ipc.js');
const settingsIpcSource = read('electron/settings-ipc.js');
const preloadSource = read('electron/preload.js');
const actionsSource = read('src-esm/views/actions.js');
const appSource = read('src-esm/app.js');
const settingsSource = read('src-esm/views/settings.js');

const results = [];
const ok = (name, pass) => results.push({ name, pass: Boolean(pass) });

ok('默认设置不预设管理员（alwaysAdmin: null）', /alwaysAdmin:\s*null,/.test(mainSource));
ok('默认未标记问过（elevationAsked: false）', /elevationAsked:\s*false,/.test(mainSource));
ok('默认未标记不再提醒（elevationDontAsk: false）', /elevationDontAsk:\s*false,/.test(mainSource));
ok(
  '提权相关字段进设置白名单',
  /'elevationAsked'/.test(settingsIpcSource) &&
    /'elevationDontAsk'/.test(settingsIpcSource) &&
    /'elevationDeclined'/.test(settingsIpcSource)
);
ok(
  '前端只在需要提权时才问一次（maybeAskElevationForGame）',
  /if \(state\.app && state\.app\.elevated\) return resolve\(true\);/.test(appSource) &&
    /if \(settings\.alwaysAdmin\) return resolve\(true\);/.test(appSource) &&
    /if \(settings\.elevationDontAsk\) return resolve\(false\);/.test(appSource)
);
ok(
  '点开始游戏返回 elevationRequired 才询问并带 launchGameId 重启',
  /const asked = await maybeAskElevationForGame\(\);[\s\S]{0,260}api\.relaunchAdmin\(\{ launchGameId: id \}\)/.test(
    actionsSource
  )
);
ok('询问框三个出口都在（开启 / 这次先不用 / 以后不再提醒）', /id="elev-yes"/.test(appSource) && /id="elev-later"/.test(appSource) && /id="elev-never"/.test(appSource));
ok(
  '「开启」写 alwaysAdmin 并清掉 dontAsk',
  /api\.updateSettings\(\{ alwaysAdmin: true, elevationAsked: true, elevationDontAsk: false \}\)/.test(appSource)
);
ok(
  '「这次先不用」只写 elevationAsked（下次还能再问）',
  /api\.updateSettings\(\{ elevationAsked: true \}\)/.test(appSource)
);
ok(
  '「以后不再提醒」写 elevationDontAsk 并同步内存 state.settings',
  /api\.updateSettings\(\{ elevationDontAsk: true, elevationAsked: true \}\)/.test(appSource) &&
    /state\.settings = \{ \.\.\.\(state\.settings \|\| \{\}\), elevationDontAsk: true, elevationAsked: true \}/.test(appSource)
);
ok('preload 把 relaunchAdmin 的入参透传下去', /relaunchAdmin: \(input\) => ipcRenderer\.invoke\('app:relaunch-admin', input\)/.test(preloadSource));
ok('preload 提供 game:autolaunch 订阅', /onGameAutolaunch: \(callback\) => subscribe\('game:autolaunch', callback\)/.test(preloadSource));
ok(
  '主进程重启提权前记下 pendingLaunchGameId',
  /String\(input\?\.launchGameId \|\| ''\)/.test(appIpcSource) && /pendingLaunchGameId = gameId/.test(appIpcSource)
);
ok(
  '提权重启必须确认新实例真的起来才返回成功',
  /if \(await relaunchElevated\(\)\) return \{ ok: true \};/.test(appIpcSource) &&
    /error: '无法调度提权重启/.test(appIpcSource)
);
ok('页面加载完后接着开游戏（resumePendingLaunch）', /setTimeout\(\(\) => resumePendingLaunch\(\), 1600\)/.test(mainSource));
ok(
  '重启续开通过 game:autolaunch 发给前端',
  /function resumePendingLaunch\(\)[\s\S]{0,500}send\('game:autolaunch', \{ gameId \}\)/.test(mainSource)
);
ok(
  '前端收到 game:autolaunch 后走同一条 launch-game 动作',
  /api\.onGameAutolaunch\([\s\S]{0,300}handleAction\('launch-game', gameId\)/.test(appSource)
);
ok('拒绝提权有 10 分钟冷却（不是永久否决）', /ELEVATION_DECLINE_COOLDOWN_MS = 10 \* 60 \* 1000/.test(mainSource) && /!recentlyDeclined/.test(mainSource));
ok('已是管理员时自动清掉拒绝记录', /if \(currentElevation\(\)\) \{[\s\S]{0,160}elevationDeclined = false/.test(mainSource));
ok('--no-elevate 重试会带上拒绝时间戳', /noElevateArg[\s\S]{0,200}elevationDeclinedAt = Date\.now\(\)/.test(mainSource));
ok('设置页写清「第一次点开始游戏时会问你一次」', /第一次点「开始游戏」时会问你一次/.test(settingsSource));
ok('不再有「记住并重启」的老文案', !/记住并重启/.test(actionsSource));

const failed = results.filter((item) => !item.pass);
for (const item of failed) console.log(`  FAIL ${item.name}`);
console.log(`\n启动权限流程：${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
