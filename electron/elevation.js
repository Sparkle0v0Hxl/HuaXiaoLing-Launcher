'use strict';

/**
 * 权限探测与提权
 *
 * 当前进程是否管理员、通过 PowerShell 探测、以管理员身份重启自身
 *
 * 从 main.js 拆出（P3）。**实现逐字照搬，未改逻辑** ——
 * 这个项目有过「凭记忆重写导致语义悄悄变化」的教训（targetExists 只认文件
 * 被写成文件/目录都算，40 处调用受影响），所以搬运一律用源码切片。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { powershellExe } = require('./ps-path');

/* 由 main.js 注入（见 setDeps） */
let writeLaunchLog = null;
/** main.js 启动时注入外部依赖（避免循环 require）。 */
function setDeps(deps) {
  if (deps && typeof deps.writeLaunchLog === 'function') writeLaunchLog = deps.writeLaunchLog;
}


function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 三态探测：{ elevated: true | false | null, via: string }
 * elevated === null 表示这次探测本身没得出结论（≠ 不是管理员）。
 */
function probeElevation() {
  // ── 信号 A：兼容性标记 / 「以管理员身份运行」由系统写入
  const compat = String(process.env.__COMPAT_LAYER || '');
  if (/RUNASADMIN/i.test(compat)) return { elevated: true, via: 'compat-layer' };

  // ── 信号 B：令牌完整性级别（权威、不依赖 PowerShell）
  const integrity = readIntegrityLevel();
  if (integrity !== null) {
    return { elevated: integrity >= 0x3000, via: 'integrity-0x' + integrity.toString(16) };
  }

  // ── 信号 C：PowerShell 兜底
  const byPowershell = probeElevationByPowershell();
  if (byPowershell !== null) return { elevated: byPowershell, via: 'powershell' };

  return { elevated: null, via: 'unknown' };
}

/**
 * 读当前进程令牌的完整性级别（RID 数值：0x2000=中, 0x3000=高, 0x4000=系统）。
 * 拿不到返回 null —— 调用方必须把它和「确定不是管理员」区分开。
 */
function readIntegrityLevel() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const candidates = [
    // 32 位进程在 64 位系统上：System32 会被重定向到 SysWOW64，Sysnative 才是真的 64 位
    path.join(root, 'Sysnative', 'whoami.exe'),
    path.join(root, 'System32', 'whoami.exe'),
    'whoami.exe',
  ];
  let output = null;
  for (const exe of candidates) {
    if (exe !== 'whoami.exe' && !fs.existsSync(exe)) continue;
    try {
      output = execFileSync(exe, ['/groups', '/fo', 'csv', '/nh'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      break;
    } catch {
      /* 这条路不通，试下一个 */
    }
  }
  if (output === null) return null;
  const matches = String(output).match(/S-1-16-(\d+)/g) || [];
  let level = -1;
  for (const sid of matches) {
    const value = Number(sid.slice('S-1-16-'.length));
    if (Number.isFinite(value) && value > level) level = value;
  }
  return level >= 0 ? level : null;
}

/** 兜底：PowerShell 的 IsInRole。拿不到结论返回 null（不是 false）。 */
function probeElevationByPowershell() {
  try {
    const output = execFileSync(
      powershellExe(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    );
    const answer = String(output).trim();
    if (/^true$/i.test(answer)) return true;
    if (/^false$/i.test(answer)) return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * 以管理员身份重启自己。
 *
 * 有两个坑必须一起处理：
 *  1. 单实例锁：新进程一启动就去抢锁，旧进程还没退干净的话新进程会直接 quit，
 *     用户看到的就是「点了以管理员身份重启，然后什么都没有」。
 *     所以让提权进程先睡一会儿，等当前实例把锁放掉。
 *  2. 用户点了 UAC 的「否」：Start-Process -Verb RunAs 会抛异常，
 *     这时候旧进程已经退出了——启动器就这么消失了。
 *     所以捕获失败后用 --no-elevate 参数把非管理员实例拉回来，
 *     避免「取消一次授权 → 启动器没了 → 再打开又弹授权」的死循环。
 */
function spawnElevatedSelf() {
  /*
   * 优先用项目自带的 elevate.exe（resources/elevate.exe，Johannes Passing 的 Elevate）弹 UAC
   * 并以管理员拉起自身。关键：通过 argv 传路径（不是 PowerShell -Command 字符串），
   * 彻底规避「中文路径（H:\花筱灵启动器\）在 PowerShell -Command 里编码乱码 →
   * Start-Process 找不到 exe → 新实例起不来 → 旧实例已退 → 启动器消失」这个本机实锤的坑。
   * elevate.exe 不存在才退回 PowerShell RunAs（仅兜底，带中文路径风险）。
   */
  const elevateExe = [
    process.env.HXL_ELEVATE_EXE || '',
    process.resourcesPath ? path.join(process.resourcesPath, 'elevate.exe') : '',
    path.join(__dirname, '..', 'resources', 'elevate.exe'),
    process.execPath ? path.join(path.dirname(process.execPath), 'resources', 'elevate.exe') : '',
  ].filter(Boolean).find((p) => {
    try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
  }) || '';
  const selfExe = process.execPath;
  if (elevateExe) {
    writeLaunchLog(`alwaysAdmin: 用 elevate.exe 提权（${elevateExe}）`);
    return spawn(elevateExe, [selfExe, '--no-sandbox'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
  }
  writeLaunchLog('alwaysAdmin: elevate.exe 缺失，退回 PowerShell RunAs');
  const script = `Start-Process -FilePath ${psQuote(selfExe)} -Verb RunAs -ArgumentList '--no-elevate','--no-sandbox' -Wait`;
  return spawn(powershellExe(), ['-NoProfile', '-Command', script], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
}

function startWithShellExecute(target, args, cwd) {
  return new Promise((resolve) => {
    const argList = args.length ? ` -ArgumentList @(${args.map(psQuote).join(',')})` : '';
    const workDir = cwd ? ` -WorkingDirectory ${psQuote(cwd)}` : '';
    const script = [
      "$ErrorActionPreference='Stop'",
      `$p = Start-Process -FilePath ${psQuote(target)}${argList}${workDir} -PassThru`,
      'if ($p) { [Console]::Out.Write($p.Id) }',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20000 },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, error: String(stderr || error.message).trim() });
          return;
        }
        const parsed = Number(String(stdout).trim().split(/\s+/).pop());
        resolve({ ok: true, pid: Number.isFinite(parsed) && parsed > 0 ? parsed : null });
      }
    );
  });
}

module.exports = {
  probeElevation,
  readIntegrityLevel,
  probeElevationByPowershell,
  spawnElevatedSelf,
  startWithShellExecute,
  psQuote,
  setDeps,
};
