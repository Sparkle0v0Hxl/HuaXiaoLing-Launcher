/*
 * 反注入与安全防护拦截（electron/anti-inject.js）
 *
 * 定位：
 *   花筱灵启动器坚持「零注入、不修改游戏内存、不加载第三方游戏注入插件」原则。
 *   在启动游戏前对目标程序、启动参数、工作目录与子进程环境做只读安全校验：
 *     1. 拦截已知注入器 / 外挂 / 帧率解锁器 / 第三方 Mod 注入启动器；
 *     2. 拦截带 DLL 注入或外挂参数的启动命令；
 *     3. 识别游戏目录内明确的第三方劫持注入组合（如 3DMigoto 的 d3d11.dll+d3dx.ini、
 *        ReShade 的 dxgi.dll+ReShade.ini、Doorstop 注入等，不做模糊误杀，绝不删文件）；
 *     4. 清理子进程环境变量中的注入型变量，防止外部借启动器向游戏传递注入环境。
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 已知注入器 / 修改器 / 外挂启动器文件名特征（按小写匹配）。 */
const BLOCKED_EXE_PATTERNS = [
  /injector/i,
  /3dmigoto/i,
  /migoto/i,
  /fps[\s_-]*unlock/i,
  /unlock[\s_-]*fps/i,
  /cheat[\s_-]*engine/i,
  /x64dbg|x32dbg/i,
  /\bfrida\b/i,
  /process[\s_-]*hacker/i,
  /reshade/i,
  /bepinex/i,
  /melonloader/i,
  /korepi|akebi|minty|shika/i,
  /cultivation|grasscutter/i,
];

/** 危险启动参数特征（尝试通过命令行向游戏注入 DLL 或挂载插件）。 */
const BLOCKED_ARG_PATTERNS = [
  /--inject\b/i,
  /--dll\b/i,
  /(?:^|\s)[/-]dll(?:=|\s|$)/i,
  /loadlibrary/i,
  /3dmigoto|migoto/i,
  /fpsunlock/i,
  /korepi|akebi|minty/i,
  /--enable-inspector|--inspect-brk|--remote-debugging-port/i,
];

/**
 * 明确的第三方劫持注入文件组合（必须成对命中或命中明确外挂 DLL 名，避免误伤官方文件）。
 * 只做只读检测与报错拦截，绝不自动删除用户磁盘上的任何文件。
 */
const HIJACK_SIGNATURES = [
  { label: '3DMigoto 模型/着色器注入（d3d11.dll + d3dx.ini）', allOf: ['d3d11.dll', 'd3dx.ini'] },
  { label: 'ReShade 渲染劫持注入（dxgi.dll + ReShade.ini）', allOf: ['dxgi.dll', 'ReShade.ini'] },
  { label: 'Unity Doorstop 插件注入（winhttp.dll + doorstop_config.ini）', allOf: ['winhttp.dll', 'doorstop_config.ini'] },
  { label: 'Unity Doorstop 插件注入（version.dll + doorstop_config.ini）', allOf: ['version.dll', 'doorstop_config.ini'] },
  { label: '第三方游戏注入组件（korepi.dll）', allOf: ['korepi.dll'] },
  { label: '第三方游戏注入组件（akebi.dll）', allOf: ['akebi.dll'] },
  { label: '第三方游戏注入组件（minty.dll）', allOf: ['minty.dll'] },
];

/** 清理子进程环境中可能用于进程/运行时注入的危险变量。 */
const STRIP_ENV_KEYS = [
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
  'LD_PRELOAD',
  'DYLD_INSERT_LIBRARIES',
  'APPINIT_DLLS',
  'COR_ENABLE_PROFILING',
  'CORECLR_ENABLE_PROFILING',
  'DOTNET_STARTUP_HOOKS',
];

function sanitizeLaunchEnv(baseEnv) {
  const out = { ...(baseEnv || process.env) };
  for (const key of Object.keys(out)) {
    if (STRIP_ENV_KEYS.includes(key.toUpperCase())) {
      delete out[key];
    }
  }
  return out;
}

function fileExistsCaseInsensitive(dir, filename) {
  try {
    if (!dir || !fs.existsSync(dir)) return false;
    if (fs.existsSync(path.join(dir, filename))) return true;
    const lower = filename.toLowerCase();
    const entries = fs.readdirSync(dir);
    return entries.some((name) => name.toLowerCase() === lower);
  } catch {
    return false;
  }
}

/**
 * 游戏启动前反注入安全检查。
 * @returns {{ ok: true } | { ok: false, blocked: true, code: string, error: string }}
 */
function guardGameLaunch({ target, args = [], cwd = '' } = {}) {
  const exePath = String(target || '').trim();
  const exeBase = path.basename(exePath);

  // 1. 检查启动目标是否为已知注入器/外挂程序
  for (const re of BLOCKED_EXE_PATTERNS) {
    if (re.test(exeBase)) {
      return {
        ok: false,
        blocked: true,
        code: 'INJECTOR_EXE',
        error: `安全拦截：检测到启动目标「${exeBase}」疑似第三方注入器或游戏修改程序。花筱灵启动器禁止通过注入/插件方式启动游戏，请改回官方游戏主程序。`,
      };
    }
  }

  // 2. 检查启动参数是否包含注入指令
  const argLine = Array.isArray(args) ? args.join(' ') : String(args || '');
  if (argLine) {
    for (const re of BLOCKED_ARG_PATTERNS) {
      if (re.test(argLine)) {
        return {
          ok: false,
          blocked: true,
          code: 'INJECTOR_ARGS',
          error: `安全拦截：检测到疑似注入或调试劫持启动参数（${argLine.slice(0, 80)}）。为保护游戏账号安全，已阻止本次启动，请清理自定义启动参数后重试。`,
        };
      }
    }
  }

  // 3. 只读扫描游戏可执行文件所在目录是否存在明确第三方劫持注入组合
  const scanDirs = new Set();
  if (exePath) scanDirs.add(path.dirname(exePath));
  if (cwd) scanDirs.add(cwd);

  for (const dir of scanDirs) {
    for (const sig of HIJACK_SIGNATURES) {
      const hit = sig.allOf.every((f) => fileExistsCaseInsensitive(dir, f));
      if (hit) {
        return {
          ok: false,
          blocked: true,
          code: 'HIJACK_DLL',
          error: `安全拦截：在游戏目录检测到 ${sig.label}。为防止第三方插件注入导致封号或崩溃，花筱灵启动器已阻止启动，请先移除相关注入文件后再试。`,
        };
      }
    }
  }

  return { ok: true };
}

/**
 * 启动器自身进程启动时的反注入/防调试自检（不阻塞正常开发，仅清理注入环境并记录拦截）。
 */
function guardLauncherProcess(logFn) {
  const stripped = [];
  for (const key of Object.keys(process.env)) {
    const up = key.toUpperCase();
    if (STRIP_ENV_KEYS.includes(up) && process.env[key]) {
      stripped.push(key);
      delete process.env[key];
    }
  }
  const badArgv = process.argv.filter((a) =>
    /^--(?:inspect|inspect-brk|remote-debugging-port|js-flags)=?/i.test(String(a || ''))
  );
  if (stripped.length && typeof logFn === 'function') {
    logFn(`anti-inject: 已清理注入环境变量 ${stripped.join(', ')}`);
  }
  if (badArgv.length && typeof logFn === 'function') {
    logFn(`anti-inject: 检测到外部调试/注入参数 ${badArgv.join(' ')}`);
  }
  return { stripped, badArgv };
}

module.exports = {
  guardGameLaunch,
  guardLauncherProcess,
  sanitizeLaunchEnv,
};
