'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');

/*
 * 渲染后端（DirectX 11 / 12）切换。
 *
 * 只保留「真正支持 DX11 / DX12 双后端且我方能直接传参生效」的游戏：
 *   · 绝区零（Unity，3.0+ 官方支持 DX12 光追/DLSS；注意客户端禁用原生 -force-d3d12，
 *     需传官方启动器同款参数 `-use-d3d12`）
 *   · 终末地（Unity，支持 DX11 / DX12）
 *   · 异环（UE5，默认 DX12，支持 `-dx11` / `-dx12`）
 *   · 鸣潮（UE4，官方自带 DX11 / DX12 切换，支持 `-dx11` / `-dx12`）
 *
 * 不提供切换的游戏（不渲染入口，避免假开关）：
 *   · 原神 / 崩坏：星穹铁道 / 崩坏3：PC 端仅 DX11，不支持 DX12
 *   · 明日方舟：2D 客户端
 *   · 白银之城 / 蓝色星原：经官方启动器托管启动，命令行参数不直达游戏本体
 */

const MODES = ['default', 'dx11', 'dx12'];

const UNITY = { dx11: ['-force-d3d11'], dx12: ['-force-d3d12'] };
const UNREAL = { dx11: ['-dx11'], dx12: ['-dx12'] };

const SUPPORT = {
  zzz: {
    label: '绝区零',
    engine: 'unity',
    modes: ['default', 'dx11', 'dx12'],
    /* 绝区零禁用 Unity 原生 -force-d3d12，官方启动器切 DX12 传 -use-d3d12 */
    args: { dx11: ['-force-d3d11'], dx12: ['-use-d3d12'] },
    hint: 'DX12 支持光追与 DLSS，需更新显卡驱动；若出现黑屏或卡顿切回「跟随游戏默认」或 DX11 即可。',
  },
  endfield: {
    label: '终末地',
    engine: 'unity',
    modes: ['default', 'dx11', 'dx12'],
    hint: '终末地支持 DX11 与 DX12；若 DX12 出现贴图或兼容异常，可切回 DX11 或跟随默认。',
  },
  neverness: {
    label: '异环',
    engine: 'unreal',
    modes: ['default', 'dx11', 'dx12'],
    hint: '异环是 UE5，默认走 DX12；切 DX11 适合老显卡或排查闪退兼容问题。',
  },
  wutheringwaves: {
    label: '鸣潮',
    engine: 'unreal',
    modes: ['default', 'dx11', 'dx12'],
    hint: '鸣潮支持 DX11 与 DX12；DX11 启动更快更稳，DX12 在多核 CPU 与光追场景表现更好。',
  },
};

const MODE_LABELS = {
  default: '跟随游戏默认',
  dx11: 'DirectX 11',
  dx12: 'DirectX 12',
};

/** 这个游戏是否提供渲染后端选项；没有就返回 null，界面据此隐藏整项。 */
function supportFor(gameKey) {
  return SUPPORT[String(gameKey || '')] || null;
}

/** 把任意输入收敛成合法值，脏数据（老存档、手改 json）一律当「跟随默认」。 */
function normalizeMode(value) {
  const text = String(value || '').toLowerCase();
  return MODES.includes(text) ? text : 'default';
}

/**
 * 启动参数。返回空数组表示「不额外加参数」，调用方直接拼在用户自定义参数前面。
 * 顺序上放在用户参数之前：用户如果自己写了冲突的参数，后写的覆盖前面的。
 */
function argsFor(gameKey, mode) {
  const entry = supportFor(gameKey);
  if (!entry) return [];
  const picked = normalizeMode(mode);
  if (picked === 'default') return [];
  const table = entry.args || (entry.engine === 'unreal' ? UNREAL : UNITY);
  return [...(table[picked] || [])];
}

function labelFor(gameKey, mode) {
  const entry = supportFor(gameKey);
  if (!entry) return '';
  const picked = normalizeMode(mode);
  return MODE_LABELS[picked] || MODE_LABELS.default;
}

/** 给界面用的清单：只列真的支持的游戏，附中文说明。 */
function listSupport() {
  const out = {};
  for (const [key, entry] of Object.entries(SUPPORT)) {
    out[key] = {
      label: entry.label,
      engine: entry.engine,
      modes: entry.modes.slice(),
      hint: entry.hint || '',
      labels: { ...MODE_LABELS },
    };
  }
  return out;
}

/**
 * 从游戏自己的日志里读「实际跑起来的图形后端」。
 *
 * 光把参数传过去不能证明它生效：客户端可能不认这个开关、也可能显卡不支持而静默回退。
 * Unity 会把真实后端写进 Player.log（`Direct3D: Version: Direct3D 11.0 [level 11.1]`
 * 这类行），读最后一次出现的那条就是本次运行用的版本。
 *
 * 读不到就返回空串，调用方不要据此做任何判断 —— 日志路径随渠道和系统语言变化，
 * 冷启动时也可能还没写出来。
 */
const LOG_PATHS = {
  zzz: [
    'AppData/LocalLow/miHoYo/绝区零/Player.log',
    'AppData/LocalLow/miHoYo/ZenlessZoneZero/Player.log',
  ],
};

async function readActualApi(gameKey, options = {}) {
  const list = LOG_PATHS[String(gameKey || '')];
  if (!list) return '';
  const home = options.home || process.env.USERPROFILE || '';
  if (!home) return '';
  const tailBytes = 256 * 1024;
  for (const relative of list) {
    const file = path.join(home, ...relative.split('/'));
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size <= 0) continue;
      const start = Math.max(0, stat.size - tailBytes);
      const handle = await fsp.open(file, 'r');
      let text = '';
      try {
        const buffer = Buffer.alloc(stat.size - start);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        text = buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
      const hits = [...text.matchAll(/Direct3D\s*(\d+)/gi)];
      if (!hits.length) continue;
      const version = hits[hits.length - 1][1];
      if (version === '12') return 'dx12';
      if (version === '11') return 'dx11';
    } catch {
      /* 换下一个路径 */
    }
  }
  return '';
}

module.exports = {
  MODES,
  MODE_LABELS,
  supportFor,
  normalizeMode,
  argsFor,
  labelFor,
  listSupport,
  readActualApi,
};
