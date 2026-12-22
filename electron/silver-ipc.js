'use strict';

/**
 * 白银之城 · 渠道安装包 IPC
 *
 * 只做两件事，都围绕「官方安装包」：
 *   · silver:installer-info      给界面一个渠道的安装包信息（地址 / 文件名 / 官网）
 *   · silver:download-installer  把安装包丢进下载队列（复用 DownloadManager：断点续传、
 *                                限速、进度、任务面板都在），下完用户自己点「打开」
 *
 * 为什么不接「一键下载游戏本体」：三条渠道的游戏本体都由官方启动器私有接口分发，
 * 全程 Lys 加密（见 docs/逆向-白银之城Lys加密-20261213.md），没有可用的公开整包清单。
 * 我们能做实的是「把官方安装包下下来」，这也是官网按钮本身在做的事。
 *
 * 注意：B服安装包 1.1GB、官服 / 国际服 233MB（2026-12-13 实测 content-range）。
 */

const fs = require('node:fs');
const path = require('node:path');

const installer = require('./silver-installer');

function installSilverIpc(ctx) {
  const { ipcMain } = require('electron');
  const { ensureDownloadsDir, safeFileName, uniquePath, pushState } = ctx;
  const getDownloads = () => {
    const dm = typeof ctx.getDownloads === 'function' ? ctx.getDownloads() : null;
    if (!dm) throw new Error('下载队列还没准备好，请稍后再试');
    return dm;
  };

  /* 只读：返回某渠道的安装包信息（含官网兜底链接）。不探活，保证点开即回。 */
  ipcMain.handle('silver:installer-info', async (_event, channel, force) => {
    try {
      return await installer.resolve(channel, Boolean(force));
    } catch (error) {
      return {
        ok: false,
        channel: String(channel || ''),
        label: '',
        site: '',
        url: '',
        mirror: '',
        fileName: '',
        note: '',
        error: (error && error.message) || '解析失败',
      };
    }
  });

  /* 只读：某渠道安装包链接是否真的能下（返回 PE 才算数）。界面上「检测下载源」用。 */
  ipcMain.handle('silver:installer-probe', async (_event, channel) => {
    const info = await installer.resolve(channel);
    if (!info.ok) return { ...info, probe: { ok: false, error: info.error } };
    const probe = await installer.probe(info.url);
    if (!probe.ok && info.mirror) {
      const mirrorProbe = await installer.probe(info.mirror);
      if (mirrorProbe.ok) return { ...info, probe: mirrorProbe, usedMirror: true };
    }
    return { ...info, probe };
  });

  /*
   * 把官方安装包加入下载队列。
   *
   * 先探一次（Range 0-63 判 MZ）：链接失效时当场说清楚，别让用户等进度条走到 0%
   * 才看到 404。主链接挂了自动退到镜像（B服才有镜像）。
   */
  ipcMain.handle('silver:download-installer', async (_event, channel) => {
    const info = await installer.resolve(channel);
    if (!info.ok) {
      return { ok: false, error: info.error || '拿不到安装包地址', site: info.site || '' };
    }
    let url = info.url;
    let probe = await installer.probe(url);
    if (!probe.ok && info.mirror) {
      const mirrorProbe = await installer.probe(info.mirror);
      if (mirrorProbe.ok) {
        url = info.mirror;
        probe = mirrorProbe;
      }
    }
    if (!probe.ok) {
      return {
        ok: false,
        error: `安装包地址暂时下不动（${probe.error || '未知原因'}），可以去官网手动下载。`,
        site: info.site || '',
      };
    }

    const downloads = getDownloads();
    /*
     * 同一份安装包已经在队列里（排队 / 下载中 / 已完成）就直接复用那条，
     * 不要每点一次就多一条 1.1GB 的任务。
     */
    const existing = downloads
      .list()
      .find((item) => String(item.url || '') === url && item.status !== 'failed');
    if (existing) {
      if (existing.status !== 'completed') downloads.start(existing.id);
      pushState(true);
      return { ok: true, reused: true, item: existing, info, probe };
    }

    const dir = await ensureDownloadsDir();
    const fileName = safeFileName(info.fileName || path.basename(new URL(url).pathname) || 'SilverPalace_Setup.exe');
    const finalPath = uniquePath(dir, fileName);
    const item = downloads.add({
      url,
      fileName: path.basename(finalPath),
      filePath: finalPath,
      dir,
      total: probe.size || 0,
      received: 0,
      status: 'queued',
      speed: 0,
      error: null,
      createdAt: Date.now(),
      // 让下载页能认出这是白银之城的安装包（纯展示用，不参与下载逻辑）
      gameKey: 'silverpalace',
      channel: info.channel,
    });
    downloads.start(item.id);
    pushState(true);
    return { ok: true, reused: false, item, info, probe };
  });

  /* 下完之后直接跑安装器（用户点「打开」走的是 downloads:open，这里给个直达入口）。 */
  ipcMain.handle('silver:run-installer', async (_event, downloadId) => {
    const downloads = getDownloads();
    const item = downloads.find(String(downloadId || ''));
    if (!item) return { ok: false, error: '找不到这条下载记录' };
    if (item.status !== 'completed') return { ok: false, error: '安装包还没下完' };
    if (!fs.existsSync(item.filePath)) return { ok: false, error: '安装包文件不见了，请重新下载' };
    const opened = await downloads.open(item.id);
    /* downloads.open / openFolder 返回的是 boolean（成功与否），不是 {ok} 对象 */
    if (opened === false) return { ok: false, error: '没打开起来，可以去下载页点「打开文件夹」自己双击' };
    return { ok: true };
  });

  /*
   * 定位官方启动器前先验渠道。
   *
   * 官服和 B服 的主程序**同名**（都是 SilverPalaceLauncherCN.exe），
   * 前端只能比文件名，根本挡不住「把 B服 填进官服那一栏」。
   * 这里读 exe 版本资源里的 ProductName 判真渠道，判错了就把原因
   * 回给界面（而不是让设置层静默丢掉、界面还弹「已定位」）。
   */
  ipcMain.handle('silver:verify-launcher-exe', async (_event, channel, exePath) => {
    const want = String(channel || 'official').toLowerCase();
    const cfg = require('./silver-official-host').CHANNELS[want]
      || require('./silver-official-host').CHANNELS.official;
    const label = want === 'global' ? '国际服' : want === 'bilibili' ? 'B服' : '官服';
    const resolved = String(exePath || '').trim();
    if (!resolved) return { ok: false, error: '没有选择文件' };
    if (path.basename(resolved).toLowerCase() !== cfg.exe.toLowerCase()) {
      return {
        ok: false,
        error: `请选择 ${cfg.exe}（白银之城${label}官方启动器，通常在版本号子目录里）`,
      };
    }
    if (!fs.existsSync(resolved)) return { ok: false, error: '这个文件不在了，请重新选择' };

    let actual = '';
    try {
      actual = require('./silver-official-host').channelOfExe(resolved);
    } catch {
      actual = '';
    }
    if (actual && actual !== want) {
      const actualLabel = actual === 'global' ? '国际服' : actual === 'bilibili' ? 'B服' : '官服';
      return {
        ok: false,
        error:
          `这个启动器是${actualLabel}的，不是${label}。` +
          '两个渠道的主程序同名，不能用错渠道的启动器代替。',
        actual,
      };
    }
    return { ok: true, actual: actual || want };
  });
}

module.exports = { installSilverIpc };