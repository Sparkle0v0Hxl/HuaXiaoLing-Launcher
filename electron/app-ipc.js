'use strict';

const { ipcMain, app, shell, dialog } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const updater = require('./updater');
const fs = require('node:fs');

const { loadSecret, saveSecret } = require('./secret-store');


/**
 * 应用级操作（信息 / 缩放 / 数据目录 / 更新包 / 管理员重启 / 退出）。
 *
 * 从 main.js 的 installIpc() 里整段搬出来（那个函数一度有 11300 多行、
 * 两百多个 IPC）。搬运时逻辑未改，外层依赖通过 ctx 注入。
 */

function installAppIpc(ctx) {
  const { snapshot, normalizeUiScale, applyUiScale, win, updateTempBase, APP_VERSION, describeRunningProcesses, setQuitting, ensureDownloadsDir, updateLogDirs, currentElevation, relaunchElevated, getStore, probeElevation } = ctx;

  /* quitting 是 main.js 的模块级 let，只能通过 setter 改（按值解构是 const，赋值会抛 TypeError） */
  const markQuitting = () => {
    if (typeof setQuitting === 'function') setQuitting(true);
    else console.warn('[app-ipc] 缺少 setQuitting，退出标记未生效');
  };

    ipcMain.handle('app:info', () => snapshot().app);

    /* ---------------- 文件管理：分类统计 + 按类清理 ---------------- */

    /*
     * 只统计 userData 里明确列出的目录（见 file-manager.js 的 GROUPS），
     * 不扫游戏本体、不碰存档。bundleCovers 传给清理逻辑，是为了让「随包内置的封面」
     * 永远进不了待删列表。
     */
    const storageOptions = () => ({
      bundleCovers: path.join(app.getAppPath(), 'data', 'covers'),
    });

    ipcMain.handle('app:ui-scale', (_event, value) => {
      const scale = normalizeUiScale(value);
      getStore().data.settings.uiScale = scale;
      applyUiScale(scale);
      getStore().saveNow().catch(() => {});
      return scale;
    });

    ipcMain.handle('app:install-update', async () => {
      const result = await dialog.showOpenDialog(win, {
        title: '选择花筱灵启动器更新包',
        properties: ['openFile'],
        filters: [{ name: '便携版 ZIP', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
      const zipPath = result.filePaths[0];
      const tempBase = updateTempBase();
      await fsp.mkdir(tempBase, { recursive: true }).catch(() => {});
      // 解压到启动器旁边的临时目录，覆盖程序文件后自动重新打开（数据目录不动）
      const staged = await updater.stage({ zipPath, tempBase });
      const conflict = updater.describeApplyProblem({ staged, currentVersion: APP_VERSION });
      if (conflict) return { ok: false, message: conflict };
      const busy = describeRunningProcesses(staged.locks);
      if (busy.length) {
        return { ok: false, message: `这些程序还开着，关掉之后再导入一次：${busy.join('、')}` };
      }
      await updater.apply({
        staged,
        onReadyToQuit: () => {
          setTimeout(() => {
            markQuitting();
            app.quit();
          }, 250);
        },
      });
      return { ok: true, restarting: true, version: staged.version };
    });

    ipcMain.handle('app:open-data-folder', async () => {
      await fsp.mkdir(app.getPath('userData'), { recursive: true });
      await shell.openPath(app.getPath('userData'));
    });

    ipcMain.handle('app:open-download-folder', async () => {
      try {
        const dir = await ensureDownloadsDir();
        const error = await shell.openPath(dir);
        // 静默失败最糟：用户点了没反应，还以为下载丢了自己去找
        if (error) return { ok: false, path: dir, error };
        return { ok: true, path: dir, error: '' };
      } catch (error) {
        console.warn('打开下载文件夹失败：', error && error.message);
        return { ok: false, path: '', error: (error && error.message) || String(error) };
      }
    });

    ipcMain.handle('app:open-update-log', async () => {
      const candidates = ['update-log.txt', 'self-heal.log', 'last-update.json', 'update-error.json'];
      for (const dir of updateLogDirs()) {
        for (const name of candidates) {
          const target = path.join(dir, name);
          if (fs.existsSync(target)) {
            await shell.openPath(target);
            return { ok: true, path: target, opened: true };
          }
        }
      }
      const dir = updateLogDirs()[0];
      await fsp.mkdir(dir, { recursive: true }).catch(() => {});
      await shell.openPath(dir);
      return { ok: true, path: dir, opened: false };
    });

    ipcMain.handle('app:read-update-log', async () => {
      const dirs = updateLogDirs();
      const read = async (name) => {
        for (const dir of dirs) {
          try {
            const text = await fsp.readFile(path.join(dir, name), 'utf8');
            return text.replace(/^\uFEFF/, '').trim();
          } catch {
            /* 换下一个目录 */
          }
        }
        return '';
      };
      return {
        dir: dirs[0],
        log: await read('update-log.txt'),
        selfHeal: await read('self-heal.log'),
        error: await read('update-error.json'),
      };
    });

    /* ---------------- 报错日志（设置页「社区」分组，2026-12-01 补齐后端） ---------------- */

    /*
     * 用户报问题时经常被要求「把日志发回来」，但日志散在几个地方：
     * userData 下的 launch.log / crash.log，以及覆盖安装用的 data\tmp 里的自愈日志。
     *
     * 这里和「更新日志」是两回事（那是 update-log.txt / self-heal.log），
     * 所以单独给一条链路。默认定位 launch.log —— 每次启动都会写、必有内容；
     * 空的 crash.log 不参与默认选中。
     *
     * 用 shell.showItemInFolder() 而不是 openPath()：后者会用记事本打开单个文件，
     * 前者在资源管理器里定位并选中，同目录的 crash.log 一眼可见、方便直接拖进 issue。
     */
    const errorLogDirs = () => {
      const dirs = [app.getPath('userData')];
      for (const dir of updateLogDirs()) {
        if (dir && !dirs.includes(dir)) dirs.push(dir);
      }
      return dirs;
    };

    /* 只认这三个名字，不接受任意路径 —— 渲染层指哪份就指哪份，路径由主进程算 */
    const ERROR_LOG_NAMES = ['launch.log', 'crash.log', 'self-heal.log'];

    const errorLogFiles = () => {
      const out = [];
      for (const dir of errorLogDirs()) {
        for (const name of ERROR_LOG_NAMES) {
          const full = path.join(dir, name);
          try {
            const stat = fs.statSync(full);
            if (!stat.isFile()) continue;
            out.push({ name, path: full, dir, size: stat.size, mtime: stat.mtimeMs });
          } catch {
            /* 不存在就跳过 */
          }
        }
      }
      return out;
    };

    ipcMain.handle('app:log-list', async () => {
      const files = errorLogFiles();
      /* 默认首选 launch.log（每次启动都写），其次任何有内容的日志 */
      const preferred =
        files.find((item) => item.name === 'launch.log') ||
        files.filter((item) => item.size > 0).sort((a, b) => b.mtime - a.mtime)[0] ||
        files[0] ||
        null;
      return { dir: errorLogDirs()[0], files, preferred: preferred ? preferred.name : '' };
    });

    ipcMain.handle('app:open-error-log', async (_event, name) => {
      const wanted = ERROR_LOG_NAMES.includes(String(name || '')) ? String(name) : '';
      const files = errorLogFiles();
      let target = wanted ? files.find((item) => item.name === wanted) : null;
      /* 没指定或指定的那份不存在：回落到 launch.log，再回落到任何一份 */
      if (!target) target = files.find((item) => item.name === 'launch.log') || files[0] || null;

      if (target) {
        shell.showItemInFolder(target.path);
        return { ok: true, path: target.path, name: target.name, revealed: true };
      }

      /* 一份日志都没有（极罕见：全新安装且从未启动过）—— 打开目录，别让按钮没反应 */
      const dir = errorLogDirs()[0];
      try {
        await fsp.mkdir(dir, { recursive: true });
        const error = await shell.openPath(dir);
        return { ok: !error, path: dir, name: '', revealed: false, error: error || '' };
      } catch (error) {
        return { ok: false, path: dir, name: '', revealed: false, error: (error && error.message) || String(error) };
      }
    });

    ipcMain.handle('app:read-error-log', async (_event, name) => {
      const wanted = ERROR_LOG_NAMES.includes(String(name || '')) ? String(name) : '';
      const files = errorLogFiles();
      let target = wanted ? files.find((item) => item.name === wanted) : null;
      if (!target) target = files.find((item) => item.name === 'launch.log') || files.find((item) => item.size > 0) || null;
      if (!target) {
        return { ok: false, error: '还没有生成日志文件，先运行一次启动器', text: '' };
      }

      /* 每份日志只读尾部 20000 字：日志可能几十 MB，整份读进来会卡住渲染层 */
      const LIMIT = 20000;
      let body = '';
      try {
        const stat = await fsp.stat(target.path);
        const size = Number(stat.size) || 0;
        if (size <= LIMIT * 4) {
          body = await fsp.readFile(target.path, 'utf8');
        } else {
          /* 大文件只读最后一小段，按字节切，避免把一个多字节字符劈开 */
          const fd = await fsp.open(target.path, 'r');
          try {
            const start = Math.max(0, size - LIMIT * 4);
            const buffer = Buffer.alloc(size - start);
            await fd.read(buffer, 0, buffer.length, start);
            body = buffer.toString('utf8');
          } finally {
            await fd.close();
          }
        }
      } catch (error) {
        return { ok: false, error: (error && error.message) || String(error), text: '' };
      }

      body = body.replace(/^\uFEFF/, '');
      const trimmed = body.length > LIMIT ? `…（已截断，只保留最后 ${LIMIT} 字）\n${body.slice(-LIMIT)}` : body;

      /*
       * 头部带上版本与系统：用户把日志贴进 issue 时，维护者第一眼要这几项，
       * 否则还得追问一轮。这些都不含 cookie / token。
       */
      let header = '';
      try {
        const info = snapshot().app;
        header =
          `# 花筱灵启动器 ${info.version || '未知版本'}\n` +
          `# Electron ${info.electron || process.versions.electron || '未知'}\n` +
          `# 系统 ${process.platform} ${process.arch} ${require('node:os').release()}\n` +
          `# 数据目录 ${target.dir}\n` +
          `# 日志文件 ${target.name}\n\n`;
      } catch {
        header = `# 日志文件 ${target.name}\n\n`;
      }

      return { ok: true, name: target.name, path: target.path, dir: target.dir, text: header + trimmed };
    });

    ipcMain.handle('app:create-desktop-shortcut', async () => {
      if (process.platform !== 'win32') {
        throw new Error('当前系统不支持创建 Windows 桌面快捷方式');
      }
      const desktop = app.getPath('desktop');
      await fsp.mkdir(desktop, { recursive: true });
      const shortcutPath = path.join(desktop, '花筱灵启动器.lnk');
      const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE;
      const target =
        portableTarget && fs.existsSync(portableTarget) ? portableTarget : process.execPath;
      const existed = fs.existsSync(shortcutPath);
      const packagedIcon = path.join(process.resourcesPath || '', 'app-icon.ico');
      const rootIcon = path.join(path.dirname(target), 'app-icon.ico');
      const devIcon = path.join(app.getAppPath(), 'build', 'icon.ico');
      const iconPath = app.isPackaged
        ? (fs.existsSync(packagedIcon) ? packagedIcon : (fs.existsSync(rootIcon) ? rootIcon : target))
        : (fs.existsSync(devIcon) ? devIcon : target);
      const options = {
        target,
        cwd: app.isPackaged ? path.dirname(target) : app.getAppPath(),
        args: app.isPackaged ? '' : `"${app.getAppPath()}"`,
        description: '花筱灵启动器',
        icon: iconPath,
        iconIndex: 0,
        appUserModelId: 'com.huaxiaoling.launcher.x2',
      };
      const ok = shell.writeShortcutLink(shortcutPath, existed ? 'replace' : 'create', options);
      if (!ok) throw new Error('系统未能创建桌面快捷方式');
      return { ok: true, path: shortcutPath, existed };
    });

    /*
     * 当前进程到底是不是管理员，给设置页显示用。
     *
     * 为什么单开一个接口：用户反复报「明明给了权限，界面还是说没提权」。
     * 界面上如果只是一句静态提示，用户根本没法判断到底是「启动器没探到」
     * 还是「自己其实点了否」。这里把探测来源（integrity/compat-layer/
     * powershell/unknown）也一起返回，出问题时看这一个字段就够了。
     *
     * probeElevation 每次真探（不走 elevatedCache），因为可能刚被 UAC 提升过。
     */
    ipcMain.handle('app:elevation', () => {
      try {
        const probe = typeof probeElevation === 'function' ? probeElevation() : { elevated: currentElevation(), via: 'cached' };
        return {
          elevated: probe.elevated, // true / false / null（null = 没得出结论）
          via: probe.via,
          alwaysAdmin: Boolean(getStore().data.settings.alwaysAdmin),
          declinedAt: Number(getStore().data.settings.elevationDeclinedAt || 0),
        };
      } catch (error) {
        return { elevated: null, via: 'error', error: error.message };
      }
    });

    ipcMain.handle('app:relaunch-admin', async (_event, input) => {
      if (!app.isPackaged) return { ok: false, error: '开发模式下请直接用管理员终端运行' };
      /*
       * 带上「重启后要开哪个游戏」：界面上点的是「以管理员重启」，用户的本意是
       * 「把游戏打开」「别再问权限」，重启完必须接着开，不能让他再点一次。
       */
      const gameId = String(input?.launchGameId || '');
      if (gameId) {
        getStore().data.settings.pendingLaunchGameId = gameId;
        await getStore().saveNow().catch(() => {});
      }
      /*
       * 「更新到一半被权限挡住 → 以管理员重启 → 接着更新」这条链。
       * 和开游戏那条分开存：游戏目录权限不够和开游戏提权不是一回事，
       * 用户可能只是想更新，不想一开机就把游戏拉起来。
       */
      const updateGameId = String(input?.updateGameId || '');
      if (updateGameId) {
        getStore().data.settings.pendingUpdateGameId = updateGameId;
        getStore().data.settings.pendingUpdateServerId = String(input?.updateServerId || '');
        await getStore().saveNow().catch(() => {});
      }
      if (currentElevation()) return { ok: true, already: true };
      /*
       * 必须走 relaunchElevated()：它确认提权脚本进程真的起来了才退当前实例。
       * 以前这里直接 spawn + app.quit()——powershell 被安全软件拦掉时脚本没跑、
       * 老实例已经退了，用户看到的就是「点了重启，启动器消失，权限还是普通」，
       * 也就是「管理员权限功能根本无效」。
       */
      if (await relaunchElevated()) return { ok: true };
      return {
        ok: false,
        error: '无法调度提权重启（PowerShell 可能被安全软件拦截）。请右键启动器选「以管理员身份运行」',
      };
    });

    ipcMain.handle('app:quit', () => {
      markQuitting();
      app.quit();
    });
}

module.exports = { installAppIpc };
