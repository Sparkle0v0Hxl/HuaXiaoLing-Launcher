'use strict';
/*
 * 原神成就自动读取 IPC（2026-12-18 用户批准「加上吧」）。
 *
 * 方案：调用现成的 YaeAchievement.exe（`Yae --target 7` 导出 UIAF v1.1），
 * Electron 只负责「提权启动 → 轮询导出文件 → 读回 → 终止进程」。
 * 这是调研后工程量最小、且能自动适配游戏版本的路径：
 * exe 启动时会联网拉远程 metadata / RVA 表，游戏更新后作者更新配置即可，无需本地维护偏移。
 *
 * ══ 必须向用户明示的硬约束 ══
 *  1. exe 带 requireAdministrator manifest，必须管理员权限（这里用 PowerShell -Verb RunAs 提权，会弹 UAC）；
 *  2. exe 成功导出后不会自己退出（源码 SpinWait.SpinUntil(false)），拿到文件后必须 kill；
 *  3. 依赖作者 CDN（rin.holohat.work 等）与远程配置，断网/上游停服会失效；
 *  4. 这是 DLL 注入类工具，有反作弊检测 / 封号风险，属灰产范畴，用户需自行评估。
 *
 * ══ 通道 ══
 *   yae:probe                      → { ok, exePath, exeExists, elevated }
 *   yae:export-achievements(input) → { ok, uiaf:{info,list}, raw, file, elapsedMs, error }
 *     input: { gameExePath, timeoutMs?, force? }
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { ipcMain, app } = require('electron');

/** exe 相对名。 */
const EXE_NAME = 'YaeAchievement.exe';

function powershellExe() {
  return path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function psQuote(s) {
  return `'${String(s == null ? '' : s).replace(/'/g, "''")}'`;
}

/** 解析 exe 路径：优先用户数据目录（可自更新），其次打包 resources。 */
function yaeExePath(userData) {
  const candidates = [];
  if (userData) candidates.push(path.join(userData, 'yae', EXE_NAME));
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'yae', EXE_NAME));
  // 开发模式：源码根 resources/yae
  try { candidates.push(path.join(__dirname, '..', 'resources', 'yae', EXE_NAME)); } catch { /* ignore */ }
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return candidates[0] || '';
}

function yaeWorkDir(userData) {
  const d = path.join(userData || os.tmpdir(), 'yae-export');
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
  return d;
}

/** 轻量权限探测：能否写 System32 目录即近似管理员（与 elevation.js 同思路，避免循环依赖）。 */
function probeElevatedSync() {
  try {
    const probe = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', '.hxl-yae-probe');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 提权启动 YaeAchievement.exe（-Verb RunAs 弹 UAC）。
 * 返回 { ok, pid, error }。注意 -Verb RunAs 下 -PassThru 仍可拿到 PID。
 */
function spawnElevated(exe, args, cwd) {
  return new Promise((resolve) => {
    const argList = args.length ? ` -ArgumentList @(${args.map(psQuote).join(',')})` : '';
    const workDir = cwd ? ` -WorkingDirectory ${psQuote(cwd)}` : '';
    const script = [
      "$ErrorActionPreference='Stop'",
      `$p = Start-Process -FilePath ${psQuote(exe)}${argList}${workDir} -Verb RunAs -PassThru`,
      'if ($p) { [Console]::Out.Write($p.Id) }',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 25000 },
      (error, stdout, stderr) => {
        if (error) {
          const msg = String(stderr || error.message).trim();
          resolve({ ok: false, error: /cancel|取消|操作已取消/i.test(msg) ? '用户取消了 UAC 提权' : msg });
          return;
        }
        const parsed = Number(String(stdout).trim().split(/\s+/).pop());
        resolve({ ok: true, pid: Number.isFinite(parsed) && parsed > 0 ? parsed : null });
      }
    );
  });
}

function killPid(pid) {
  if (!pid) return;
  try {
    execFile(powershellExe(), ['-NoProfile', '-Command', `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`], { windowsHide: true, timeout: 8000 }, () => {});
  } catch { /* ignore */ }
}

/** 找 cwd 下最新的 uiaf-*.json（也兼容 uiaf.*.json）。 */
async function findLatestUiaf(dir, sinceMs) {
  let entries = [];
  try { entries = await fsp.readdir(dir); } catch { return null; }
  const hits = [];
  for (const name of entries) {
    if (!/^uiaf[-.].*\.json$/i.test(name)) continue;
    const p = path.join(dir, name);
    try {
      const st = await fsp.stat(p);
      if (st.size < 20) continue;
      if (sinceMs && st.mtimeMs + 2000 < sinceMs) continue; // 只要本次运行产生的
      hits.push({ path: p, mtime: st.mtimeMs, size: st.size });
    } catch { /* ignore */ }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits[0];
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 从 store.games 里找原神 exe 路径（builtinKey=genshin 的第一个非空 server.path）。 */
function findGenshinExe(store) {
  try {
    const games = (store && store.games) || [];
    for (const g of games) {
      if (!g || String(g.builtinKey || '') !== 'genshin') continue;
      const servers = Array.isArray(g.servers) ? g.servers : [];
      for (const s of servers) {
        const p = String((s && s.path) || '').trim();
        if (p && /\.(exe)$/i.test(p) && fs.existsSync(p)) return p;
      }
    }
  } catch { /* ignore */ }
  return '';
}

function installYaeIpc(ctx = {}) {
  const userData = typeof ctx.userData === 'function' ? ctx.userData() : (ctx.userData || (app ? app.getPath('userData') : ''));
  const writeLog = typeof ctx.writeLog === 'function' ? ctx.writeLog : () => {};
  const getStore = typeof ctx.getStore === 'function' ? ctx.getStore : () => null;

  ipcMain.handle('yae:probe', async () => {
    const exePath = yaeExePath(userData);
    return {
      ok: true,
      exePath,
      exeExists: Boolean(exePath && fs.existsSync(exePath)),
      gameExePath: findGenshinExe(getStore()),
      elevated: probeElevatedSync(),
    };
  });

  ipcMain.handle('yae:export-achievements', async (_event, input = {}) => {
    const started = Date.now();
    let gameExePath = String(input.gameExePath || '').trim();
    if (!gameExePath) gameExePath = findGenshinExe(getStore());
    const timeoutMs = Math.max(20000, Math.min(300000, Number(input.timeoutMs) || 120000));
    const exePath = yaeExePath(userData);

    if (!gameExePath || !fs.existsSync(gameExePath)) {
      return { ok: false, error: '没有找到原神游戏程序（YuanShen.exe / GenshinImpact.exe），请先在启动页选择游戏目录' };
    }
    if (!exePath || !fs.existsSync(exePath)) {
      return { ok: false, error: `没有找到 YaeAchievement.exe（应为 ${exePath || EXE_NAME}）` };
    }

    const work = yaeWorkDir(userData);
    const sinceMs = Date.now();
    // --target 7 = UIAF JSON（调研确认的插入顺序索引）
    const args = ['--game', gameExePath, '--target', '7'];
    writeLog(`[yae] export start: game=${gameExePath} exe=${exePath} cwd=${work}`);

    let spawned;
    try {
      spawned = await spawnElevated(exePath, args, work);
    } catch (e) {
      return { ok: false, error: `提权启动失败：${e && e.message}` };
    }
    if (!spawned.ok) {
      writeLog(`[yae] spawn failed: ${spawned.error}`);
      return { ok: false, error: spawned.error || '提权启动失败' };
    }
    writeLog(`[yae] spawned pid=${spawned.pid}`);

    try {
      let hit = null;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        hit = await findLatestUiaf(work, sinceMs);
        if (hit) break;
        await sleep(1000);
      }
      if (!hit) {
        killPid(spawned.pid);
        writeLog(`[yae] timeout ${timeoutMs}ms, no uiaf file, killed pid=${spawned.pid}`);
        return {
          ok: false,
          error: `等待 UIAF 导出超时（${Math.round(timeoutMs / 1000)} 秒）。请确认：已用管理员权限、原神能正常启动、Yae 能联网拉配置。`,
        };
      }

      let raw = '';
      let uiaf = null;
      try {
        raw = await fsp.readFile(hit.path, 'utf8');
        uiaf = JSON.parse(raw);
      } catch (e) {
        killPid(spawned.pid);
        return { ok: false, error: `读取 UIAF 文件失败：${e && e.message}` };
      }
      const list = Array.isArray(uiaf && uiaf.list) ? uiaf.list : [];
      killPid(spawned.pid);
      writeLog(`[yae] export ok: ${list.length} entries, file=${hit.path}, elapsed=${Date.now() - started}ms, killed pid=${spawned.pid}`);
      return {
        ok: true,
        uiaf,
        raw,
        file: hit.path,
        count: list.length,
        elapsedMs: Date.now() - started,
      };
    } catch (e) {
      killPid(spawned.pid);
      writeLog(`[yae] error: ${e && e.message}`);
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
}

module.exports = { installYaeIpc, yaeExePath, yaeWorkDir };
