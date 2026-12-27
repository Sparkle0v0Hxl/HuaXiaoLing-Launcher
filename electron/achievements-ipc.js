'use strict';

/*
 * 星铁成就清单（2026-12-23）— 公开中文成就资料表 + 应用内可读浏览。
 *
 * 背景：用户问「成就页要导入才行吗？我们登录账号不能直接获取吗？」
 * 实测结论：米游社/HoYoLAB 官方战绩 API 没有成就接口；国服「养成建议」
 * 活动里的 achievement/list 端点用本机已登录 cookie 也返回 -100 请先登录。
 * 所以「达成状态」仍然只能来自 UIAF 导入（胡桃 / 椰羊等工具导出）。
 *
 * 但成就的「名字 + 描述」是公开资料：StarRailRes 的
 * index_min/cn/achievements.json 有全部 1993 条简体中文成就
 * （id / series_id / title / desc / hide_desc / hide）。
 * 以前「查看成就清单」是直接外链到 GitHub 原始 JSON，观感很差。
 * 现在由主进程拉这份表、规范化后缓存到 userData，渲染层用 IPC 取回，
 * 在成就页里按 9 个合集分组浏览 / 搜索 / 与本地 UIAF 对照。
 *
 * 通道：
 *   achv:meta({ force? }) →
 *     { ok:true, game:'starrail', list:[{id,series,title,desc,hideDesc,hide}],
 *       source, savedAt, stale:false, cached:boolean }
 *     或 { ok:true, ..., stale:true, error }（网络失败但手上有旧缓存）
 *     或 { ok:false, error }
 *
 * 规范：只读公开 JSON，不做任何账号登录 / 模拟请求；不写游戏目录。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { httpFetch } = require('./http-fetch');

const ACHV_GAME = 'starrail';
const ACHV_TTL_MS = 7 * 24 * 3600 * 1000;
const ACHV_TIMEOUT_MS = 20000;
const ACHV_SOURCE = 'StarRailRes';
const ACHV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) HuaXiaoLingLauncher';

const GI_ACHV_URL = 'https://gi.yatta.moe/api/v2/chs/achievement';
const GI_ACHV_SOURCE = 'gi.yatta.moe';
const HSR_STARDB_URL = 'https://stardb.gg/api/achievements?lang=zh-cn';
const ZZZ_STARDB_URL = 'https://stardb.gg/api/zzz/achievements?lang=zh-cn';
const STARDB_SOURCE = 'stardb.gg';

/** 与 electron/codex-sources.js 里 HSR_MIRRORS 同一组镜像，换成成就文件。 */
const ACHV_MIRRORS = [
  'https://cdn.jsdelivr.net/gh/Mar-7th/StarRailRes@master/index_min/cn/achievements.json',
  'https://ghproxy.net/https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/index_min/cn/achievements.json',
  'https://raw.githubusercontent.com/Mar-7th/StarRailRes/master/index_min/cn/achievements.json',
];

/**
 * 把原始 achievements.json（{ id: {id, series_id, title, desc, hide_desc, hide} }）
 * 归一化为数组；丢弃无效条目、去重、按 id 升序。
 * 单条字段做长度上限，避免异常数据把 IPC 载荷撑爆。
 */
function normalizeAchievements(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const arr = Array.isArray(raw) ? raw : Object.values(raw);
  const out = [];
  const seen = new Set();
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue;
    const id = Number(it.id);
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      // 原始表用 series_id，缓存里是 series；两种都要认（免得读回缓存时合集号归零）
      series: Number(it.series_id != null ? it.series_id : it.series) || 0,
      title: String(it.title || '').slice(0, 120),
      desc: String(it.desc || '').slice(0, 400),
      hideDesc: String(it.hide_desc != null ? it.hide_desc : (it.hideDesc || '')).slice(0, 400),
      hide: Boolean(it.hide),
    });
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}

/** 默认取数：Electron 主进程的 httpFetch（Chromium 栈优先，Node https 兜底）。 */
async function defaultFetchJson(url) {
  const response = await httpFetch(url, {
    headers: { 'user-agent': ACHV_UA },
    signal: AbortSignal.timeout(ACHV_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, url });
  }
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('返回的不是 JSON'), { url });
  }
}

function normalizeStardbAchievements(raw) {
  if (!Array.isArray(raw)) return { list: [], series: [] };
  const list = [];
  const seriesMap = new Map();
  const seen = new Set();
  let orderIdx = 0;
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const id = Number(a.id);
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const sId = Number(a.series) || 0;
    if (!seriesMap.has(sId)) {
      seriesMap.set(sId, [sId, String(a.series_name || `合集 ${sId}`).slice(0, 80), ++orderIdx]);
    }
    list.push({
      id,
      series: sId,
      title: String(a.name || a.title || '').slice(0, 120),
      desc: String(a.description || a.desc || '').slice(0, 400),
      reward: Number(a.currency) || 0,
      version: String(a.version || '').slice(0, 16),
      hide: Boolean(a.hidden || a.hide),
    });
  }
  list.sort((a, b) => a.id - b.id);
  return { list, series: [...seriesMap.values()] };
}

function readCache(cacheFile) {
  try {
    const obj = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.list)) return null;
    const list = normalizeAchievements(obj.list);
    if (!list.length) return null;
    return {
      list,
      series: Array.isArray(obj.series) ? obj.series : [],
      savedAt: Number(obj.savedAt) || 0,
      source: String(obj.source || ACHV_SOURCE),
    };
  } catch {
    return null;
  }
}

async function writeCache(cacheFile, data) {
  try {
    await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fsp.rename(tmp, cacheFile);
  } catch {
    /* 写缓存失败不影响本次结果 */
  }
}

/**
 * 取成就清单（可离线测试：注入 fetchJson / now / cacheFile）。
 * @param {{cacheFile:string, force?:boolean, now?:number, fetchJson?:Function, ttlMs?:number, mirrors?:string[]}} opts
 */
async function fetchAchievementsMeta(opts = {}) {
  const cacheFile = String(opts.cacheFile || '');
  const force = Boolean(opts.force);
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : ACHV_TTL_MS;
  const fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : defaultFetchJson;
  const mirrors = Array.isArray(opts.mirrors) && opts.mirrors.length ? opts.mirrors : ACHV_MIRRORS;

  const cached = cacheFile ? readCache(cacheFile) : null;
  const hasTtl = Number.isFinite(opts.ttlMs);
  if (cached && !force && (!hasTtl || (cached.savedAt && now - cached.savedAt >= 0 && now - cached.savedAt < ttlMs))) {
    return {
      ok: true, game: ACHV_GAME, list: cached.list, series: cached.series || [], source: cached.source,
      savedAt: cached.savedAt, stale: false, cached: true,
    };
  }

  const errors = [];
  // 优先拉取 StarDB 星铁中文成就（含精确星琼奖励与版本号），失败回退 StarRailRes 三级镜像
  if (!Array.isArray(opts.mirrors)) {
    try {
      const rawStardb = await fetchJson(HSR_STARDB_URL);
      const { list, series } = normalizeStardbAchievements(rawStardb);
      if (list.length) {
        const savedAt = now;
        if (cacheFile) await writeCache(cacheFile, { savedAt, source: STARDB_SOURCE, list, series });
        return {
          ok: true, game: ACHV_GAME, list, series, source: STARDB_SOURCE,
          savedAt, stale: false, cached: false,
        };
      }
    } catch (err) {
      errors.push(`${hostOf(HSR_STARDB_URL)}：${(err && err.message) || err}`);
    }
  }
  for (const url of mirrors) {
    try {
      const raw = await fetchJson(url);
      const list = normalizeAchievements(raw);
      if (!list.length) {
        errors.push(`${new URL(url).host}：数据为空`);
        continue;
      }
      const savedAt = now;
      if (cacheFile) await writeCache(cacheFile, { savedAt, source: ACHV_SOURCE, list });
      return {
        ok: true, game: ACHV_GAME, list, source: ACHV_SOURCE,
        savedAt, stale: false, cached: false,
      };
    } catch (err) {
      errors.push(`${hostOf(url)}：${(err && err.message) || err}`);
    }
  }

  if (cached) {
    return {
      ok: true, game: ACHV_GAME, list: cached.list, source: cached.source,
      savedAt: cached.savedAt, stale: true, cached: true,
      error: `更新成就清单失败，显示的是 ${cached.savedAt ? new Date(cached.savedAt).toLocaleString('zh-CN') : '上次'} 的缓存（${errors.join('；')}）`,
    };
  }
  return { ok: false, game: ACHV_GAME, error: `获取成就清单失败：${errors.join('；') || '未知错误'}` };
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

function normalizeGenshinAchievements(raw) {
  const data = (raw && raw.data && typeof raw.data === 'object') ? raw.data : (raw && typeof raw === 'object' ? raw : {});
  const list = [];
  const series = [];
  const seen = new Set();
  for (const [gid, goal] of Object.entries(data)) {
    if (!goal || typeof goal !== 'object') continue;
    const sId = Number(goal.id != null ? goal.id : gid) || 0;
    const sName = String(goal.name || `合集 ${sId}`).slice(0, 80);
    const sOrder = Number(goal.order) || 0;
    series.push([sId, sName, sOrder]);
    const achMap = goal.achievementList && typeof goal.achievementList === 'object' ? goal.achievementList : {};
    for (const ach of Object.values(achMap)) {
      if (!ach || typeof ach !== 'object') continue;
      const details = Array.isArray(ach.details) && ach.details.length ? ach.details : [ach];
      const version = String(ach.version || '').slice(0, 16);
      for (const d of details) {
        if (!d || typeof d !== 'object') continue;
        const id = Number(d.id || ach.id);
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        const reward = Number(
          (d.rewards && d.rewards['201'] && d.rewards['201'].count) ||
          (d.finishReward && d.finishReward.count) ||
          0
        ) || 0;
        list.push({
          id,
          series: sId,
          title: String(d.title || ach.title || '').slice(0, 120),
          desc: String(d.description || ach.description || '').slice(0, 400),
          reward,
          version,
          hide: Boolean(d.isHidden || ach.isHidden),
        });
      }
    }
  }
  series.sort((a, b) => (a[2] - b[2]) || (a[0] - b[0]));
  list.sort((a, b) => a.id - b.id);
  return { list, series };
}

function readGenshinCache(cacheFile) {
  try {
    const obj = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.list) || !obj.list.length) return null;
    return {
      list: obj.list,
      series: Array.isArray(obj.series) ? obj.series : [],
      savedAt: Number(obj.savedAt) || 0,
      source: String(obj.source || GI_ACHV_SOURCE),
    };
  } catch {
    return null;
  }
}

async function fetchGenshinAchievementsMeta(opts = {}) {
  const cacheFile = String(opts.cacheFile || '');
  const force = Boolean(opts.force);
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : ACHV_TTL_MS;
  const fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : defaultFetchJson;

  const cached = cacheFile ? readGenshinCache(cacheFile) : null;
  const hasTtl = Number.isFinite(opts.ttlMs);
  if (cached && !force && (!hasTtl || (cached.savedAt && now - cached.savedAt >= 0 && now - cached.savedAt < ttlMs))) {
    return {
      ok: true, game: 'genshin', list: cached.list, series: cached.series,
      source: cached.source, savedAt: cached.savedAt, stale: false, cached: true,
    };
  }

  try {
    const raw = await fetchJson(GI_ACHV_URL);
    const { list, series } = normalizeGenshinAchievements(raw);
    if (!list.length) throw new Error('gi.yatta.moe 返回数据为空');
    const savedAt = now;
    if (cacheFile) await writeCache(cacheFile, { savedAt, source: GI_ACHV_SOURCE, list, series });
    return {
      ok: true, game: 'genshin', list, series,
      source: GI_ACHV_SOURCE, savedAt, stale: false, cached: false,
    };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    if (cached) {
      return {
        ok: true, game: 'genshin', list: cached.list, series: cached.series,
        source: cached.source, savedAt: cached.savedAt, stale: true, cached: true,
        error: `更新原神成就清单失败，显示本地缓存（${msg}）`,
      };
    }
    return { ok: false, game: 'genshin', error: `获取原神成就清单失败：${msg}` };
  }
}

async function fetchZzzAchievementsMeta(opts = {}) {
  const cacheFile = String(opts.cacheFile || '');
  const force = Boolean(opts.force);
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : ACHV_TTL_MS;
  const fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : defaultFetchJson;

  const cached = cacheFile ? readGenshinCache(cacheFile) : null;
  const hasTtl = Number.isFinite(opts.ttlMs);
  if (cached && !force && (!hasTtl || (cached.savedAt && now - cached.savedAt >= 0 && now - cached.savedAt < ttlMs))) {
    return {
      ok: true, game: 'zzz', list: cached.list, series: cached.series,
      source: cached.source, savedAt: cached.savedAt, stale: false, cached: true,
    };
  }

  try {
    const raw = await fetchJson(ZZZ_STARDB_URL);
    const { list, series } = normalizeStardbAchievements(raw);
    if (!list.length) throw new Error('stardb.gg 返回绝区零成就为空');
    const savedAt = now;
    if (cacheFile) await writeCache(cacheFile, { savedAt, source: STARDB_SOURCE, list, series });
    return {
      ok: true, game: 'zzz', list, series,
      source: STARDB_SOURCE, savedAt, stale: false, cached: false,
    };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    if (cached) {
      return {
        ok: true, game: 'zzz', list: cached.list, series: cached.series,
        source: cached.source, savedAt: cached.savedAt, stale: true, cached: true,
        error: `更新绝区零成就清单失败，显示本地缓存（${msg}）`,
      };
    }
    return { ok: false, game: 'zzz', error: `获取绝区零成就清单失败：${msg}` };
  }
}

let inflight = null;
let giInflight = null;
let zzzInflight = null;
let scannerWin = null;
let scannerUrl = '';
const SCANNER_TARGETS = {
  genshin: { url: 'https://cocogoat.work/frames/achievement-scanner', title: '椰羊 OCR 成就扫描器 · 零注入' },
  starrail: { url: 'https://stardb.gg/zh/achievement-tracker', title: '星穹铁道成就同步工具 · StarDB' },
  zzz: { url: 'https://stardb.gg/zh/zzz/achievement-tracker', title: '绝区零成就同步工具 · StarDB' },
};

function installAchievementsIpc(ctx = {}) {
  const electron = require('electron');
  const ipcMain = electron.ipcMain;
  const userData = typeof ctx.userData === 'function'
    ? ctx.userData()
    : (electron.app && electron.app.getPath ? electron.app.getPath('userData') : '');
  const cacheFile = path.join(String(userData || ''), 'achievements-cache.json');
  const giCacheFile = path.join(String(userData || ''), 'achievements-genshin-cache.json');
  const zzzCacheFile = path.join(String(userData || ''), 'achievements-zzz-cache.json');

  ipcMain.handle('achv:meta', async (_event, input = {}) => {
    try {
      const game = String((input && input.game) || 'starrail');
      const force = Boolean(input && input.force);
      if (game === 'genshin') {
        if (giInflight) return await giInflight;
        const p = fetchGenshinAchievementsMeta({ cacheFile: giCacheFile, force }).finally(() => {
          if (giInflight === p) giInflight = null;
        });
        giInflight = p;
        return await p;
      }
      if (game === 'zzz') {
        if (zzzInflight) return await zzzInflight;
        const p = fetchZzzAchievementsMeta({ cacheFile: zzzCacheFile, force }).finally(() => {
          if (zzzInflight === p) zzzInflight = null;
        });
        zzzInflight = p;
        return await p;
      }
      // 同一个请求并发时共享一次网络往返；force 请求等当前那次结束后再决定
      if (inflight) return await inflight;
      const p = fetchAchievementsMeta({ cacheFile, force }).finally(() => {
        if (inflight === p) inflight = null;
      });
      inflight = p;
      return await p;
    } catch (err) {
      return { ok: false, game: String((input && input.game) || ACHV_GAME), error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('achv:clear-cache', async (_event, input = {}) => {
    try {
      const game = String((input && input.game) || 'all');
      const targets = game === 'genshin'
        ? [giCacheFile]
        : (game === 'starrail' ? [cacheFile] : (game === 'zzz' ? [zzzCacheFile] : [cacheFile, giCacheFile, zzzCacheFile]));
      await Promise.all(targets.map((f) => fsp.unlink(f).catch(() => {})));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

function normAchText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000·•.,，。!！?？:：;；"'“”‘’()（）【】[\]《》<>—\-_…~`]/g, '');
}

/**
 * 调用 Windows 10/11 原生离线中文 OCR（Windows.Media.Ocr.OcrEngine），零联网零代理。
 */
function runWinOcr(pngPath) {
  return new Promise((resolve, reject) => {
    const ps = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await-WinRT($op, $resType) {
  $t = $asTaskGeneric.MakeGenericMethod($resType).Invoke($null, @($op))
  $t.Wait()
  return $t.Result
}
$file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:HXL_OCR_IMG)) ([Windows.Storage.StorageFile])
$stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$lang = New-Object Windows.Globalization.Language('zh-Hans-CN')
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) { throw '当前 Windows 未安装中文 OCR 语言包' }
$res = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @($res.Lines | ForEach-Object { $_.Text })
$stream.Dispose()
[Console]::Out.Write((ConvertTo-Json -InputObject $lines -Compress))
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      {
        env: { ...process.env, HXL_OCR_IMG: pngPath },
        timeout: 25000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message || 'Windows OCR 调用失败').trim()));
        try {
          const parsed = JSON.parse(String(stdout || '[]').trim() || '[]');
          resolve(Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : []);
        } catch {
          resolve(String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean));
        }
      }
    );
  });
}

function matchOcrLinesToAchievements(lines, achList) {
  const normLines = lines.map((raw) => ({ raw, norm: normAchText(raw) })).filter((x) => x.norm.length >= 2);
  if (!normLines.length || !Array.isArray(achList) || !achList.length) return [];

  const matched = [];
  const seen = new Set();
  const DONE_RE = /已达成|已完成|已领取|领取|202\d[./-]\d{1,2}[./-]\d{1,2}/;

  for (const ach of achList) {
    if (!ach || !ach.id || !ach.title || seen.has(ach.id)) continue;
    const nt = normAchText(ach.title);
    if (nt.length < 2) continue;

    let hitIdx = -1;
    for (let i = 0; i < normLines.length; i++) {
      const ln = normLines[i].norm;
      if (ln === nt || (nt.length >= 3 && ln.includes(nt))) {
        hitIdx = i;
        break;
      }
      if (nt.length >= 4 && Math.abs(ln.length - nt.length) <= 3) {
        let common = 0;
        for (const ch of nt) if (ln.includes(ch)) common++;
        if (common / nt.length >= 0.8) {
          hitIdx = i;
          break;
        }
      }
    }
    if (hitIdx >= 0) {
      seen.add(ach.id);
      const ctx = [
        normLines[hitIdx - 1] && normLines[hitIdx - 1].raw,
        normLines[hitIdx].raw,
        normLines[hitIdx + 1] && normLines[hitIdx + 1].raw,
        normLines[hitIdx + 2] && normLines[hitIdx + 2].raw,
      ].filter(Boolean).join(' ');
      matched.push({
        id: ach.id,
        title: ach.title,
        desc: ach.desc || '',
        reward: Number(ach.reward) || 0,
        doneHint: DONE_RE.test(ctx),
      });
    }
  }
  return matched;
}

  ipcMain.handle('achv:ocr-sources', async () => {
    try {
      const { desktopCapturer } = electron;
      const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 240, height: 135 } });
      const GAME_RE = /崩坏：星穹铁道|星穹铁道|StarRail|绝区零|Zenless|原神|Genshin|YuanShen/i;
      const list = sources
        .filter((s) => s && s.id && s.name && !/花筱灵启动器|OCR 成就识别/.test(s.name))
        .map((s) => ({
          id: s.id,
          name: s.name,
          isGame: GAME_RE.test(s.name),
          isScreen: String(s.id).startsWith('screen:'),
        }))
        .sort((a, b) => (Number(b.isGame) - Number(a.isGame)) || (Number(b.isScreen) - Number(a.isScreen)));
      return { ok: true, sources: list };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('achv:ocr-scan', async (_event, input = {}) => {
    const game = String((input && input.game) || 'starrail');
    const sourceId = String((input && input.sourceId) || '');
    const imageDataUrl = String((input && input.imageDataUrl) || '');
    const tmpPng = path.join(os.tmpdir(), `hxl-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`);
    try {
      if (imageDataUrl && /^data:image\/[a-z+]+;base64,/i.test(imageDataUrl)) {
        const b64 = imageDataUrl.replace(/^data:image\/[a-z+]+;base64,/i, '');
        await fsp.writeFile(tmpPng, Buffer.from(b64, 'base64'));
      } else {
        const { desktopCapturer } = electron;
        const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 1920, height: 1080 } });
        const chosen =
          (sourceId && sources.find((s) => s.id === sourceId)) ||
          sources.find((s) => /崩坏：星穹铁道|星穹铁道|StarRail|绝区零|Zenless|原神|Genshin|YuanShen/i.test(String(s.name || ''))) ||
          sources.find((s) => String(s.id || '').startsWith('screen:')) ||
          sources[0];
        if (!chosen || !chosen.thumbnail || chosen.thumbnail.isEmpty()) {
          return { ok: false, error: '未捕获到有效画面，请确认游戏窗口未最小化' };
        }
        await fsp.writeFile(tmpPng, chosen.thumbnail.toPNG());
      }

      const lines = await runWinOcr(tmpPng);
      const meta = game === 'genshin'
        ? await fetchGenshinAchievementsMeta({ cacheFile: giCacheFile, force: false })
        : (game === 'zzz'
          ? await fetchZzzAchievementsMeta({ cacheFile: zzzCacheFile, force: false })
          : await fetchAchievementsMeta({ cacheFile, force: false }));
      const list = (meta && Array.isArray(meta.list)) ? meta.list : [];
      const matched = matchOcrLinesToAchievements(lines, list);
      return { ok: true, lines, matched, totalMeta: list.length };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    } finally {
      fsp.unlink(tmpPng).catch(() => {});
    }
  });

  ipcMain.handle('achv:ocr-commit', async (_event, input = {}) => {
    try {
      const game = String((input && input.game) || 'starrail');
      const ids = Array.isArray(input && input.ids) ? input.ids.map((x) => Number(x) || 0).filter((x) => x > 0) : [];
      if (!ids.length) return { ok: false, error: '没有可导入的成就条目' };
      const { BrowserWindow } = electron;
      for (const win of BrowserWindow.getAllWindows()) {
        if (win && !win.isDestroyed() && win !== scannerWin) {
          win.webContents.send('achv:ocr-imported', { game, ids });
        }
      }
      return { ok: true, count: ids.length };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('achievements:open-scanner', async (_event, input = {}) => {
    try {
      const game = String((input && input.game) || 'genshin');
      const isLocalOcr = game !== 'genshin';
      const localHtml = path.join(__dirname, '..', 'src', 'ocr-scanner.html');
      const target = isLocalOcr
        ? { url: `local-ocr:${game}`, title: `${game === 'zzz' ? '绝区零' : '崩坏：星穹铁道'} · 本地离线 OCR 成就识别` }
        : (SCANNER_TARGETS[game] || SCANNER_TARGETS.genshin);

      if (scannerWin && !scannerWin.isDestroyed()) {
        if (scannerWin.isMinimized()) scannerWin.restore();
        if (scannerUrl !== target.url) {
          scannerWin.close();
          scannerWin = null;
        } else {
          scannerWin.focus();
          return { ok: true, reused: true };
        }
      }
      const { BrowserWindow, desktopCapturer } = electron;
      scannerUrl = target.url;
      scannerWin = new BrowserWindow({
        width: isLocalOcr ? 760 : 980,
        height: isLocalOcr ? 640 : 700,
        minWidth: 640,
        minHeight: 500,
        autoHideMenuBar: true,
        backgroundColor: '#181b24',
        title: target.title,
        webPreferences: isLocalOcr
          ? {
              preload: path.join(__dirname, 'preload.js'),
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: false,
            }
          : {
              partition: 'persist:cocogoat-scanner',
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
      });
      scannerWin.setMenuBarVisibility(false);
      if (!isLocalOcr) {
        const ses = scannerWin.webContents.session;
        ses.setPermissionRequestHandler((_wc, perm, cb) => {
          cb(
            perm === 'media' ||
            perm === 'display-capture' ||
            perm === 'clipboard-read' ||
            perm === 'clipboard-sanitized-write'
          );
        });
        if (typeof ses.setDisplayMediaRequestHandler === 'function' && desktopCapturer) {
          ses.setDisplayMediaRequestHandler(async (_req, cb) => {
            try {
              const sources = await desktopCapturer.getSources({ types: ['window', 'screen'] });
              const chosen =
                sources.find((s) => /原神|Genshin|YuanShen/i.test(String(s.name || ''))) ||
                sources.find((s) => String(s.id || '').startsWith('screen:')) ||
                sources[0];
              cb(chosen ? { video: chosen } : {});
            } catch {
              cb({});
            }
          });
        }
      }
      scannerWin.on('closed', () => {
        scannerWin = null;
        scannerUrl = '';
      });
      if (isLocalOcr) {
        await scannerWin.loadFile(localHtml, { query: { game } });
      } else {
        await scannerWin.loadURL(target.url);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /*
   * 米游社 / HoYoLAB 星铁「成就攻略」一键同步（2026-12-26）
   * 关键步骤：
   *   1) POST /common/badge/v1/login/account 换取角色级 e_hk4e_token Cookie；
   *   2) GET /event/rpgcultivate/achievement/list?game=hkrpg&...&need_all=true
   *      带上原登录 Cookie + e_hk4e_token，拿到账号全部成就及 finished 状态。
   */
  function extractCookieValueFromSetCookies(setCookies, name) {
    const list = Array.isArray(setCookies) ? setCookies : [];
    const re = new RegExp(`(?:^|[;,\\s])${name}=([^;\\s]+)`);
    for (const raw of list) {
      const m = String(raw || '').match(re);
      if (m && m[1]) return m[1];
    }
    return '';
  }

  function readSetCookiesFromHeaders(headers) {
    if (!headers) return [];
    if (typeof headers.getSetCookie === 'function') {
      try {
        const arr = headers.getSetCookie();
        if (Array.isArray(arr) && arr.length) return arr;
      } catch { /* ignore */ }
    }
    const single = typeof headers.get === 'function' ? headers.get('set-cookie') : '';
    if (!single) return [];
    return String(single).split(/,(?=[^;]+=)/);
  }

  const MYS_RECORD_UA =
    'Mozilla/5.0 (Linux; Android 13; Pixel 5 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 Mobile Safari/537.36 miHoYoBBS/2.90.1';

  function stripCookieKey(cookieStr, keyName) {
    const target = String(keyName || '').toLowerCase();
    return String(cookieStr || '')
      .split(';')
      .map((s) => s.trim())
      .filter((part) => {
        if (!part) return false;
        const eq = part.indexOf('=');
        const k = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
        return k !== target;
      })
      .join('; ');
  }

  function requestWithNodeHttps(method, urlStr, headers, bodyStr = '', timeoutMs = 15000) {
    const https = require('node:https');
    return new Promise((resolve, reject) => {
      const u = new URL(urlStr);
      const reqHeaders = { ...headers };
      if (bodyStr) {
        reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr, 'utf8');
      }
      const req = https.request({
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const setCookies = Array.isArray(res.headers['set-cookie'])
            ? res.headers['set-cookie']
            : (res.headers['set-cookie'] ? [res.headers['set-cookie']] : []);
          resolve({ status: res.statusCode || 0, text, setCookies });
        });
      });
      req.on('timeout', () => { req.destroy(new Error('请求超时')); });
      req.on('error', reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  ipcMain.handle('achv:sync-miyoushe', async (_event, input = {}) => {
    try {
      const game = String((input && input.game) || 'starrail');
      if (game !== 'starrail') {
        return { ok: false, error: '当前仅崩坏：星穹铁道支持米游社「成就攻略」在线同步。' };
      }
      const readHoyolabStore = ctx.readHoyolabStore;
      const pickHoyolabAccount = ctx.pickHoyolabAccount;
      if (typeof readHoyolabStore !== 'function') {
        return { ok: false, error: '未接入米游社账号存储，请重启启动器后再试。' };
      }

      const miyousheModule = require('./miyoushe-login');
      const requestedId = String((input && input.accountId) || '').trim();

      const findAccountAndRole = async (sourceName) => {
        const store = await readHoyolabStore(sourceName).catch(() => null);
        if (!store || !Array.isArray(store.accounts) || !store.accounts.length) return null;
        const acc = typeof pickHoyolabAccount === 'function'
          ? pickHoyolabAccount(store, requestedId || undefined)
          : (store.accounts.find((a) => String(a && a.id) === requestedId) || store.accounts[0]);
        if (!acc) return null;
        const cookieHeader = String(acc.cookie || acc.cookieHeader || '').trim();
        if (!cookieHeader) return null;
        let roles = Array.isArray(acc.roles) ? acc.roles : [];
        let role = roles.find((r) => r && (r.game === 'starrail' || r.gameBiz === 'hkrpg_cn' || r.gameBiz === 'hkrpg_global' || r.game_biz === 'hkrpg_cn' || r.game_biz === 'hkrpg_global'));
        if (!role && miyousheModule && typeof miyousheModule.fetchAllRoles === 'function') {
          try {
            const fetched = await miyousheModule.fetchAllRoles(cookieHeader, sourceName);
            if (Array.isArray(fetched) && fetched.length) {
              roles = fetched;
              role = roles.find((r) => r && (r.game === 'starrail' || r.gameBiz === 'hkrpg_cn' || r.gameBiz === 'hkrpg_global' || r.game_biz === 'hkrpg_cn' || r.game_biz === 'hkrpg_global'));
            }
          } catch { /* ignore */ }
        }
        if (!role) return { source: sourceName, acc, cookieHeader, role: null };
        return { source: sourceName, acc, cookieHeader, role };
      };

      let found = await findAccountAndRole('miyoushe');
      if (!found || !found.role) {
        const globalFound = await findAccountAndRole('hoyolab');
        if (globalFound && globalFound.role) found = globalFound;
      }
      if (!found) {
        return { ok: false, error: '尚未登录米游社 / HoYoLAB 账号，请先在左下角登录米游社账号后再同步。' };
      }
      if (!found.role) {
        return { ok: false, error: '当前米游社账号下未找到《崩坏：星穹铁道》角色，请确认已绑定星铁角色或切换对应账号。' };
      }

      const { source, acc, cookieHeader, role } = found;
      const isGlobal = source === 'hoyolab' || String(role.gameBiz || role.game_biz || '') === 'hkrpg_global';
      const uid = String(role.uid || role.game_uid || '').trim();
      const region = String(role.region || (isGlobal ? 'prod_official_asia' : 'prod_gf_cn')).trim();
      const gameBiz = String(role.gameBiz || role.game_biz || (isGlobal ? 'hkrpg_global' : 'hkrpg_cn')).trim();
      const nickname = String(role.nickname || acc.label || uid).trim();
      if (!uid) {
        return { ok: false, error: '未能读取星铁角色 UID，请重新登录米游社账号后再试。' };
      }

      const badgeHost = isGlobal ? 'https://sg-public-api.hoyolab.com' : 'https://api-takumi.mihoyo.com';
      // 国服「成就攻略 / 养成建议」活动接口位于 act-api-takumi.mihoyo.com（国际服与 badge 同域）
      const listHosts = isGlobal
        ? ['https://sg-public-api.hoyolab.com']
        : ['https://act-api-takumi.mihoyo.com', 'https://api-takumi.mihoyo.com'];
      const origin = isGlobal ? 'https://act.hoyolab.com' : 'https://act.mihoyo.com';
      const referer = `${origin}/`;
      const devId = (miyousheModule && typeof miyousheModule.deviceId === 'function')
        ? miyousheModule.deviceId()
        : require('node:crypto').createHash('md5').update(String(uid)).digest('hex');
      const baseHeaders = {
        'Accept': 'application/json, text/plain, */*',
        'Origin': origin,
        'Referer': referer,
        'User-Agent': MYS_RECORD_UA,
        'x-rpc-app_version': '2.90.1',
        'x-rpc-client_type': '5',
        'x-rpc-device_id': devId,
      };

      // 解析所有同名 cookie 候选（filterCookies 可能保留多个子域的同名 cookie_token_v2），
      // 逐份组合去重后的干净 Cookie 尝试换取 e_hk4e_token，避免某子域旧值抢先命中导致 -100。
      const parseCookiePairs = (str) => String(str || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const eq = part.indexOf('=');
          if (eq <= 0) return null;
          return [part.slice(0, eq).trim(), part.slice(eq + 1).trim()];
        })
        .filter((p) => p && p[0] && p[1]);

      const pairs = parseCookiePairs(cookieHeader);
      const makeDedupCookie = (preferLast) => {
        const map = new Map();
        for (const [k, v] of pairs) {
          if (preferLast || !map.has(k)) map.set(k, v);
        }
        return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      };

      const cookieCandidates = [];
      const addCand = (c) => {
        const s = String(c || '').trim();
        if (s && !cookieCandidates.includes(s)) cookieCandidates.push(s);
      };
      addCand(makeDedupCookie(true));
      addCand(makeDedupCookie(false));
      addCand(cookieHeader);

      // 如果 stoken-sync 里存有该账号较新的 cookieToken，也加入候选兜底
      try {
        const stokenSync = require('./stoken-sync');
        if (stokenSync && typeof stokenSync.readStore === 'function') {
          const stStore = stokenSync.readStore(userData());
          const accIdStr = String(acc.id || '').trim();
          const stAcc = (stStore && Array.isArray(stStore.accounts) ? stStore.accounts : [])
            .find((a) => a && (String(a.id) === accIdStr || String(a.ltuid) === accIdStr));
          if (stAcc && stAcc.cookieToken) {
            const ct = String(stAcc.cookieToken).trim();
            const isV2Ct = /^v2_/.test(ct);
            const extras = isV2Ct
              ? `cookie_token_v2=${ct}; account_id_v2=${stAcc.ltuid || accIdStr}${stAcc.mid ? `; account_mid_v2=${stAcc.mid}` : ''}`
              : `cookie_token=${ct}; account_id=${stAcc.ltuid || accIdStr}`;
            const stripped = stripCookieKey(stripCookieKey(makeDedupCookie(true), 'cookie_token_v2'), 'cookie_token');
            addCand(`${extras}${stripped ? `; ${stripped}` : ''}`);
          }
        }
      } catch { /* ignore */ }

  function parseSetCookiePairs(setCookies) {
    const list = Array.isArray(setCookies) ? setCookies : [];
    const map = new Map();
    for (const raw of list) {
      const str = String(raw || '');
      // 跳过服务端用于清除旧域名的过期/空 Set-Cookie（Max-Age=0 或 Expires=1970）
      if (/(?:^|;\s*)max-age\s*=\s*-?0+(?:\s*;|\s*$)/i.test(str)) continue;
      if (/(?:^|;\s*)expires\s*=[^;]*1970/i.test(str)) continue;
      const firstPart = str.split(';')[0].trim();
      const eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      let value = firstPart.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1).trim();
      }
      if (!name || !value || value.toLowerCase() === 'deleted') continue;
      // 同名多次下发时保留后面最新的有效值（而不是锁死第一条）
      map.set(name.toLowerCase(), [name, value]);
    }
    return [...map.values()];
  }

  function requestWithElectronNet(method, urlStr, headers, bodyStr = '', timeoutMs = 15000) {
    const net = electron && electron.net;
    if (!net || typeof net.request !== 'function') {
      return Promise.reject(new Error('electron.net.request unavailable'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const req = net.request({
        method,
        url: urlStr,
        useSessionCookies: false,
      });
      const timer = setTimeout(() => {
        try { req.abort(); } catch { /* ignore */ }
        done(reject, new Error('请求超时'));
      }, timeoutMs);
      for (const [k, v] of Object.entries(headers || {})) {
        if (v !== undefined && v !== null) req.setHeader(k, String(v));
      }
      req.on('response', (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const rawSc = res.headers && res.headers['set-cookie'];
          const setCookies = Array.isArray(rawSc) ? rawSc : (rawSc ? [rawSc] : []);
          done(resolve, { status: res.statusCode || 0, text, setCookies, via: 'electron.net' });
        });
        res.on('error', (err) => done(reject, err));
      });
      req.on('error', (err) => done(reject, err));
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  async function requestRawWithSetCookies(method, urlStr, headers, bodyStr = '', timeoutMs = 15000) {
    try {
      const r = await requestWithNodeHttps(method, urlStr, headers, bodyStr, timeoutMs);
      return { ...r, via: 'node:https' };
    } catch {
      return requestWithElectronNet(method, urlStr, headers, bodyStr, timeoutMs);
    }
  }

      // 第 1 步：用登录 Cookie 换取角色级凭证（完整保留响应头 Set-Cookie 中的全部字段，避免写死单一键名或被 Fetch 过滤）
      const badgeUrl = `${badgeHost}/common/badge/v1/login/account`;
      const badgeBody = JSON.stringify({ uid, game_biz: gameBiz, lang: 'zh-cn', region });

      let badgeCookies = [];
      let badgeJson = null;
      let badgeVia = '';
      let badgeOk = false;
      let activeCookie = cookieCandidates[0] || cookieHeader;

      for (const candCookie of cookieCandidates) {
        const badgeHeaders = {
          ...baseHeaders,
          'Content-Type': 'application/json',
          'Cookie': candCookie,
        };
        const res = await requestRawWithSetCookies('POST', badgeUrl, badgeHeaders, badgeBody, ACHV_TIMEOUT_MS);
        badgeVia = res.via || '';
        let parsed = null;
        try { parsed = JSON.parse(res.text); } catch { parsed = null; }
        badgeJson = parsed;
        const scPairs = parseSetCookiePairs(res.setCookies);
        const rc = parsed && Number(parsed.retcode);
        if (rc === 0) {
          badgeOk = true;
          badgeCookies = scPairs;
          activeCookie = candCookie;
          if (scPairs.length > 0) break;
        }
      }

      if (!badgeOk) {
        const retcode = badgeJson && Number(badgeJson.retcode);
        const msg = (badgeJson && badgeJson.message) ? String(badgeJson.message) : '';
        const presentKeys = [...new Set(pairs.map(([k]) => k))]
          .filter((k) => /^(cookie_token|account_id|account_mid|ltoken|ltuid|ltmid)/i.test(k));
        const keyHint = presentKeys.length ? `（当前凭据含：${presentKeys.join(', ')}）` : '';
        if (retcode === -100) {
          return {
            ok: false,
            error: `米游社 cookie_token 已过期（-100）。战绩接口使用长期 ltoken 因此仍可用，但星铁「成就攻略」需要新鲜的 cookie_token，请在左下角重新登录一次米游社账号后再点同步${keyHint}。`,
          };
        }
        return {
          ok: false,
          error: `换取米游社角色凭证失败${retcode !== undefined && !Number.isNaN(retcode) ? `（${retcode}${msg ? `: ${msg}` : ''}）` : (msg ? `（${msg}）` : '')}，请重新登录米游社后再试${keyHint}。`,
        };
      }

      // 第 2 步：拉取「成就攻略」全量成就状态
      // 参考米游社养成工具（cultivate）实测：act-api-takumi 校验角色级 badge token（如 e_hkrpg_token）+ 设备指纹，
      // 且 H5 网页接口不带 x-rpc-client_type:5；依次尝试最干净的组合并在首次 retcode===0 时立即返回。
      let mergedCookie = activeCookie;
      for (const [k] of badgeCookies) {
        mergedCookie = stripCookieKey(mergedCookie, k);
      }
      const badgeCookiePrefix = badgeCookies.map(([k, v]) => `${k}=${v}`).join('; ');
      const mergedFullCookie = badgeCookiePrefix
        ? `${badgeCookiePrefix}${mergedCookie ? `; ${mergedCookie}` : ''}`
        : mergedCookie;

      const matchedDevId = (miyousheModule && typeof miyousheModule.cookieValue === 'function'
        && miyousheModule.cookieValue(activeCookie, '_MHYUUID')) || devId;
      let deviceFp = '';
      if (!isGlobal && miyousheModule && typeof miyousheModule.ensureDeviceFp === 'function') {
        try { deviceFp = String(await miyousheModule.ensureDeviceFp(activeCookie) || '').trim(); } catch { /* ignore */ }
      }
      const webUa = (miyousheModule && miyousheModule.UA)
        || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
      const webHeaders = {
        'Accept': 'application/json, text/plain, */*',
        'Origin': origin,
        'Referer': referer,
        'User-Agent': webUa,
        'x-rpc-device_id': matchedDevId,
        ...(deviceFp ? { 'x-rpc-device_fp': deviceFp } : {}),
      };
      const bbsHeaders = {
        ...baseHeaders,
        'x-rpc-device_id': matchedDevId,
        ...(deviceFp ? { 'x-rpc-device_fp': deviceFp } : {}),
      };

      const hkrpgEntry = badgeCookies.find(([k]) => k.toLowerCase() === 'e_hkrpg_token');
      const aliasCookie = hkrpgEntry
        ? `e_hk4e_token=${hkrpgEntry[1]}; ${badgeCookiePrefix}`
        : badgeCookiePrefix;

      const listQuery = `/event/rpgcultivate/achievement/list`
        + `?game=hkrpg`
        + `&game_biz=${encodeURIComponent(gameBiz)}`
        + `&badge_region=${encodeURIComponent(region)}`
        + `&badge_uid=${encodeURIComponent(uid)}`
        + `&show_hide=false&need_all=true`;

      const primaryHost = listHosts[0];
      const secondaryHost = listHosts[1] || '';
      const attempts = [
        { tag: 'act-web-badge', host: primaryHost, headers: { ...webHeaders, Cookie: badgeCookiePrefix || mergedFullCookie } },
        { tag: 'act-web-full', host: primaryHost, headers: { ...webHeaders, Cookie: mergedFullCookie } },
        ...(secondaryHost ? [
          { tag: 'api-web-badge', host: secondaryHost, headers: { ...webHeaders, Cookie: badgeCookiePrefix || mergedFullCookie } },
          { tag: 'api-web-full', host: secondaryHost, headers: { ...webHeaders, Cookie: mergedFullCookie } },
        ] : []),
        ...(hkrpgEntry ? [
          { tag: 'act-web-alias', host: primaryHost, headers: { ...webHeaders, Cookie: aliasCookie } },
        ] : []),
        { tag: 'act-bbs-badge', host: primaryHost, headers: { ...bbsHeaders, Cookie: badgeCookiePrefix || mergedFullCookie } },
      ];

      let listStatus = 0;
      let listJson = null;
      let lastHost = primaryHost;
      const attemptLogs = [];
      for (const att of attempts) {
        lastHost = att.host;
        const listUrl = `${att.host}${listQuery}`;
        const listRes = await requestRawWithSetCookies('GET', listUrl, att.headers, '', ACHV_TIMEOUT_MS);
        listStatus = listRes.status;
        try { listJson = JSON.parse(listRes.text); } catch { listJson = null; }
        const rc = listJson && listJson.retcode !== undefined ? listJson.retcode : `http${listStatus}`;
        attemptLogs.push(`${att.tag}:${rc}`);
        if (listStatus === 200 && listJson && Number(listJson.retcode) === 0) break;
      }

      // 若直连均返回 -100（如国服需要浏览器完整 Cookie Jar + act.mihoyo.com 官方页上下文），
      // 启用一次性隐藏 BrowserWindow 加载官方养成工具页并在同源内以 credentials:'include' 拉取。
      let browserDiag = '';
      if (!listJson || Number(listJson.retcode) !== 0) {
        try {
          const { BrowserWindow, session } = electron;
          if (BrowserWindow && session) {
            const tmpPartition = `hxl-achv-sync-${Date.now()}`;
            const tmpSes = session.fromPartition(tmpPartition, { cache: false });
            const persistSes = session.fromPartition(`persist:hoyolab-${isGlobal ? 'hoyolab' : 'miyoushe'}`);
            const targetBaseUrl = origin;
            const targetDomain = isGlobal ? '.hoyolab.com' : '.mihoyo.com';
            const setCookieSafe = async (name, value) => {
              if (!name || !value) return;
              try {
                await tmpSes.cookies.set({
                  url: targetBaseUrl,
                  domain: targetDomain,
                  path: '/',
                  name: String(name),
                  value: String(value),
                  secure: true,
                  sameSite: 'no_restriction',
                });
              } catch { /* ignore */ }
            };

            try {
              const pCookies = await persistSes.cookies.get({});
              for (const c of pCookies || []) {
                const d = String(c.domain || '').toLowerCase();
                const match = isGlobal
                  ? d.endsWith('hoyolab.com')
                  : (d.endsWith('mihoyo.com') || d.endsWith('miyoushe.com'));
                if (match && c.name && c.value) {
                  await setCookieSafe(c.name, c.value);
                }
              }
            } catch { /* ignore */ }
            for (const [k, v] of parseCookiePairs(activeCookie)) {
              await setCookieSafe(k, v);
            }
            for (const [k, v] of badgeCookies) {
              await setCookieSafe(k, v);
            }

            let hiddenWin = null;
            try {
              hiddenWin = new BrowserWindow({
                show: false,
                width: 1080,
                height: 760,
                webPreferences: {
                  session: tmpSes,
                  contextIsolation: true,
                  nodeIntegration: false,
                  sandbox: true,
                },
              });
              hiddenWin.webContents.setAudioMuted(true);
              const pageUrl = `${origin}/sr/event/cultivation-tool/index.html`;
              await Promise.race([
                hiddenWin.loadURL(pageUrl),
                new Promise((_, rej) => setTimeout(() => rej(new Error('页面加载超时')), 14000)),
              ]);
              await new Promise((r) => setTimeout(r, 1200));

              const jsArgs = JSON.stringify({
                badgeHost,
                listHosts,
                listQuery,
                uid,
                gameBiz,
                region,
              });
              const brRes = await Promise.race([
                hiddenWin.webContents.executeJavaScript(`(async () => {
                  const cfg = ${jsArgs};
                  const getJson = async (url, init) => {
                    const r = await fetch(url, { credentials: 'include', ...(init || {}) });
                    let j = null;
                    try { j = await r.json(); } catch {}
                    return { status: r.status, json: j };
                  };
                  const infoUrl = cfg.badgeHost + '/common/badge/v1/login/info?game_biz=' + encodeURIComponent(cfg.gameBiz) + '&lang=zh-cn&ts=' + Date.now();
                  let info = await getJson(infoUrl);
                  let accRc = null;
                  if (!info.json || Number(info.json.retcode) !== 0) {
                    const acc = await getJson(cfg.badgeHost + '/common/badge/v1/login/account', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ uid: cfg.uid, game_biz: cfg.gameBiz, lang: 'zh-cn', region: cfg.region }),
                    });
                    accRc = acc.json ? acc.json.retcode : ('http' + acc.status);
                    info = await getJson(infoUrl);
                  }
                  const infoRc = info.json ? info.json.retcode : ('http' + info.status);
                  let finalRes = null;
                  const listRcs = [];
                  for (const h of cfg.listHosts) {
                    const lr = await getJson(h + cfg.listQuery);
                    const rc = lr.json ? lr.json.retcode : ('http' + lr.status);
                    listRcs.push(rc);
                    finalRes = lr;
                    if (lr.status === 200 && lr.json && Number(lr.json.retcode) === 0) break;
                  }
                  return { accRc, infoRc, listRcs, finalRes };
                })()`, true),
                new Promise((_, rej) => setTimeout(() => rej(new Error('页面拉取超时')), 12000)),
              ]);
              if (brRes && brRes.finalRes && brRes.finalRes.json && Number(brRes.finalRes.json.retcode) === 0) {
                listStatus = brRes.finalRes.status || 200;
                listJson = brRes.finalRes.json;
              } else if (brRes) {
                browserDiag = `；网页兜底：acc=${brRes.accRc}, info=${brRes.infoRc}, list=${(brRes.listRcs || []).join('/')}`;
              }
            } finally {
              try { if (hiddenWin && !hiddenWin.isDestroyed()) hiddenWin.destroy(); } catch {}
              try { await tmpSes.clearStorageData(); } catch {}
            }
          }
        } catch (brErr) {
          browserDiag = `；网页兜底异常：${String((brErr && brErr.message) || brErr)}`;
        }
      }

      if (listStatus < 200 || listStatus >= 300) {
        return { ok: false, error: `米游社成就接口返回 HTTP ${listStatus}（${new URL(lastHost).hostname}；${attemptLogs.join(', ')}${browserDiag}）` };
      }
      if (!listJson || Number(listJson.retcode) !== 0) {
        let loginInfoTag = '';
        try {
          const infoUrl = `${badgeHost}/common/badge/v1/login/info?game_biz=${encodeURIComponent(gameBiz)}&lang=zh-cn&ts=${Date.now()}`;
          const infoRes = await requestRawWithSetCookies('GET', infoUrl, { ...webHeaders, Cookie: badgeCookiePrefix || mergedFullCookie }, '', ACHV_TIMEOUT_MS);
          const infoJson = JSON.parse(infoRes.text);
          loginInfoTag = `；login/info=${infoJson && infoJson.retcode}`;
        } catch { /* ignore */ }
        const rc = listJson && listJson.retcode;
        const msg = (listJson && listJson.message) || '未知错误';
        const scHint = badgeCookies.length ? badgeCookies.map(([k, v]) => `${k}(len=${String(v || '').length})`).join(', ') : '无';
        return {
          ok: false,
          error: `米游社成就接口返回异常（${rc}: ${msg}；凭证下发：${scHint}；探测：${attemptLogs.join(', ')}${loginInfoTag}${browserDiag}）`,
        };
      }
      const rawList = Array.isArray(listJson.data && listJson.data.achievement_list)
        ? listJson.data.achievement_list
        : [];
      const finishedIds = [];
      const seen = new Set();
      for (const item of rawList) {
        if (!item || !item.finished) continue;
        const id = Number(item.id);
        if (Number.isFinite(id) && id > 0 && !seen.has(id)) {
          seen.add(id);
          finishedIds.push(id);
        }
      }
      return {
        ok: true,
        source,
        uid,
        nickname,
        region,
        total: rawList.length,
        finishedCount: finishedIds.length,
        finishedIds,
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
}

module.exports = { installAchievementsIpc, _internal: { normalizeAchievements, fetchAchievementsMeta, readCache, ACHV_MIRRORS, ACHV_TTL_MS } };
