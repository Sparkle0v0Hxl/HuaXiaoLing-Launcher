"""抓取官方启动器 -> 游戏的共享内存 payload。

原理：hook CreateFileMappingW / MapViewOfFile / FlushViewOfFile，
在启动器写入 Ticket / IpcPipeName 等字段时，把映射内存整块读出来。
只读内存，不修改启动器，不伪造 token。

用法（必须和官方启动器同权限，管理员）：
    python dump-launch-payload.py
输出：
    scripts/silver/records/launch-payload-<pid>-<n>.bin   原始内存
    scripts/silver/records/launch-payloads.jsonl         解析出的 JSON（每行一条，敏感值打码前的原文仅存本地）
    scripts/silver/payload-hook-out-cn.txt                运行日志
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime

import frida

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = r'H:\SilverPalaceLauncherCN'
VERSION_RE = re.compile(r'^\d+(?:\.\d+)+$')
RECORD_DIR = os.path.join(BASE, 'records')
os.makedirs(RECORD_DIR, exist_ok=True)

LOG_PATH = os.path.join(BASE, 'payload-hook-out-cn.txt')
_log_fh = open(LOG_PATH, 'w', encoding='utf-8')


def log(*a):
    line = ' '.join(str(x) for x in a)
    print(line, flush=True)
    _log_fh.write(line + '\n')
    _log_fh.flush()


def resolve_exe() -> str:
    if len(sys.argv) > 1 and os.path.isfile(os.path.abspath(sys.argv[1])):
        return os.path.abspath(sys.argv[1])
    override = os.environ.get('HXL_LAUNCHER_EXE', '')
    if override and os.path.isfile(override):
        return override
    versions = []
    for name in os.listdir(ROOT):
        p = os.path.join(ROOT, name)
        if VERSION_RE.match(name) and os.path.isdir(p):
            versions.append(name)
    versions.sort(key=lambda v: [int(x) for x in v.split('.')])
    for v in reversed(versions):
        exe = os.path.join(ROOT, v, 'SilverPalaceLauncherCN.exe')
        if os.path.isfile(exe):
            return exe
    raise SystemExit('未找到启动器 exe：' + ROOT)


JS = r'''
var maps = {};       // handle -> {name, size, bases, sends}
var baseToHandle = {};

function exp(name) {
  try { if (Module.getGlobalExportByName) return Module.getGlobalExportByName(name); } catch (e) {}
  try { return Module.findExportByName(null, name); } catch (e) {}
  return null;
}
function readW(p) {
  try { return p.isNull() ? null : p.readUtf16String(); } catch (e) { return null; }
}
function u32(p) { try { return p.toInt32() >>> 0; } catch (e) { return 0; } }

function hook(name, callbacks) {
  var a = exp(name);
  if (!a) { send({ ev: 'miss', name: name }); return; }
  try {
    Interceptor.attach(a, callbacks);
    send({ ev: 'hooked', name: name });
  } catch (e) { send({ ev: 'hook-fail', name: name, err: '' + e }); }
}

hook('CreateFileMappingW', {
  onEnter: function (a) {
    this.name = readW(a[5]);
    this.sizeHi = u32(a[3]);
    this.sizeLo = u32(a[4]);
  },
  onLeave: function (ret) {
    if (ret.isNull()) return;
    var h = ret.toString();
    var size = this.sizeLo || (this.sizeHi ? this.sizeHi * 0x100000000 : 0);
    maps[h] = { name: this.name, size: size, bases: [], sends: 0 };
    send({ ev: 'CreateFileMappingW', handle: h, name: this.name, size: size });
  }
});

hook('OpenFileMappingW', {
  onEnter: function (a) { this.name = readW(a[2]); },
  onLeave: function (ret) {
    if (ret.isNull()) return;
    var h = ret.toString();
    if (!maps[h]) maps[h] = { name: this.name, size: 0, bases: [], sends: 0 };
    send({ ev: 'OpenFileMappingW', handle: h, name: this.name });
  }
});

function onMap(ret, handle, extra) {
  if (ret.isNull()) return;
  var h = handle.toString();
  if (!maps[h]) maps[h] = { name: null, size: 0, bases: [], sends: 0 };
  var m = maps[h];
  var key = ret.toString();
  if (m.bases.indexOf(key) < 0) m.bases.push(key);
  baseToHandle[key] = h;
  send({ ev: 'MapViewOfFile', handle: h, name: m.name, base: key, extra: extra || 0 });
}

hook('MapViewOfFile', {
  onEnter: function (a) { this.h = a[0]; this.n = u32(a[4]); },
  onLeave: function (r) { onMap(r, this.h, this.n); }
});
hook('MapViewOfFileEx', {
  onEnter: function (a) { this.h = a[0]; this.n = u32(a[4]); },
  onLeave: function (r) { onMap(r, this.h, this.n); }
});

function dumpBase(h, base, why) {
  var m = maps[h];
  if (!m) return;
  var b = ptr(base);
  var rangeSize = 0;
  try {
    var r = Process.findRangeByAddress(b);
    if (r) rangeSize = r.size;
  } catch (e) {}
  var want = m.size || 0x10000;
  if (want <= 0 || want > 0x40000) want = 0x40000;
  if (rangeSize && rangeSize < want) want = rangeSize;
  if (want < 16) want = 4096;
  try {
    var bytes = b.readByteArray(want);
    if (!bytes) return;
    m.sends++;
    send({ ev: 'dump', handle: h, name: m.name, base: base, why: why,
           size: want, seq: m.sends }, bytes);
  } catch (e) {
    send({ ev: 'dump-fail', name: m.name, err: '' + e });
  }
}

hook('FlushViewOfFile', {
  onEnter: function (a) {
    var base = a[0].toString();
    var h = baseToHandle[base];
    if (h) dumpBase(h, base, 'flush');
  }
});
hook('UnmapViewOfFile', {
  onEnter: function (a) {
    var base = a[0].toString();
    var h = baseToHandle[base];
    if (h) dumpBase(h, base, 'unmap');
  }
});

// 兜底：定时扫所有已映射视图。payload 在点开始前就写好，等 flush 可能错过。
var ticks = 0;
setInterval(function () {
  ticks++;
  if (ticks > 180) return; // 180s
  Object.keys(maps).forEach(function (h) {
    var m = maps[h];
    if (!m.bases.length) return;
    if (m.sends >= 12) return;
    m.bases.forEach(function (base) {
      // 只dump名字像 HeSDK / Silver / Launcher 的，或还不知道名字的
      var n = (m.name || '');
      if (n && !/silver|hesdk|launch|hxl|game/i.test(n)) return;
      dumpBase(h, base, 'tick');
    });
  });
}, 1200);

// 启动参数 / 环境变量
hook('SetEnvironmentVariableW', {
  onEnter: function (a) {
    try {
      var k = a[0].isNull() ? '' : a[0].readUtf16String();
      if (/HESDK|SILVER|LAUNCH/i.test(k || '')) {
        var v = a[1].isNull() ? '' : a[1].readUtf16String();
        send({ ev: 'env', key: k, value: v });
      }
    } catch (e) {}
  }
});

hook('CreateProcessW', {
  onEnter: function (a) {
    try {
      var app = a[0].isNull() ? '' : a[0].readUtf16String();
      var cmd = a[1].isNull() ? '' : a[1].readUtf16String();
      if (/SilverPalace|Client|Shipping/i.test((app || '') + ' ' + (cmd || ''))) {
        send({ ev: 'CreateProcessW', app: app, cmd: cmd });
      }
    } catch (e) {}
  }
});

hook('ShellExecuteExW', {
  onEnter: function (a) {
    try {
      var s = a[0];
      var verb = s.add(16).readPointer();
      var file = s.add(24).readPointer();
      var args = s.add(32).readPointer();
      var v = verb.isNull() ? '' : verb.readUtf16String();
      var f = file.isNull() ? '' : file.readUtf16String();
      var p = args.isNull() ? '' : args.readUtf16String();
      if (/SilverPalace|Client|Shipping/i.test((f || '') + ' ' + (p || ''))) {
        send({ ev: 'ShellExecuteExW', verb: v, file: f, params: p });
      }
    } catch (e) {}
  }
});

send({ ev: 'ready', pid: Process.id });
'''

SENSITIVE = re.compile(r'(ticket|token|sign|secret|session|credential|key)', re.I)


def mask(obj):
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if SENSITIVE.search(str(k)) and isinstance(v, str) and len(v) > 8:
                out[k] = v[:4] + '...<len=%d>' % len(v)
            else:
                out[k] = mask(v)
        return out
    if isinstance(obj, list):
        return [mask(x) for x in obj]
    return obj


def extract_json(raw: bytes):
    candidates = []
    for enc in ('utf-8', 'utf-16-le'):
        try:
            text = raw.decode(enc, errors='ignore')
        except Exception:
            continue
        for i, ch in enumerate(text):
            if ch != '{':
                continue
            try:
                obj, end = json.JSONDecoder().raw_decode(text[i:])
            except Exception:
                continue
            if isinstance(obj, dict):
                keys = set(obj.keys())
                if keys & {'Ticket', 'IpcPipeName', 'InstallDir', 'ClickId', 'env', 'heEpicEnv'}:
                    candidates.append(obj)
    return candidates


def main():
    exe = resolve_exe()
    log('启动器：', exe)
    device = frida.get_local_device()
    pid = device.spawn([exe], cwd=os.path.dirname(exe))
    log('spawn pid=', pid)
    session = device.attach(pid)
    script = session.create_script(JS)

    seen_hash = set()
    dump_count = 0
    payload_count = 0
    found_payload = False
    started = time.time()

    def on_message(msg, data):
        nonlocal dump_count, payload_count, found_payload
        if msg.get('type') != 'send':
            log('[frida-error]', msg)
            return
        p = msg.get('payload') or {}
        ev = p.get('ev')
        if ev == 'dump':
            if not data:
                return
            import hashlib
            h = hashlib.sha256(data).hexdigest()[:16]
            if h in seen_hash:
                return
            seen_hash.add(h)
            dump_count += 1
            fn = os.path.join(RECORD_DIR, 'launch-payload-%d-%03d.bin' % (pid, dump_count))
            with open(fn, 'wb') as f:
                f.write(data)
            objs = extract_json(data)
            log('[dump #%d] name=%r why=%s size=%d -> %s; json候选=%d'
                % (dump_count, p.get('name'), p.get('why'), len(data), os.path.basename(fn), len(objs)))
            for obj in objs:
                payload_count += 1
                found_payload = True
                jl = os.path.join(RECORD_DIR, 'launch-payloads.jsonl')
                with open(jl, 'a', encoding='utf-8') as f:
                    f.write(json.dumps({'ts': datetime.now().isoformat(), 'pid': pid,
                                        'mapping': p.get('name'), 'payload': obj},
                                       ensure_ascii=False) + '\n')
                log('=== PAYLOAD JSON（控制台打码，原文存 launch-payloads.jsonl）===')
                log(json.dumps(mask(obj), ensure_ascii=False, indent=2))
        else:
            log('[%s]' % ev, {k: v for k, v in p.items() if k != 'ev'})

    script.on('message', on_message)
    script.load()
    device.resume(pid)
    log('已恢复运行，等待你在启动器里点「开始游戏」（最长 300 秒）...')

    try:
        while time.time() - started < 300:
            time.sleep(1)
            if found_payload and time.time() - started > 8:
                # 抓到后再留 8 秒看是否有后续改写，然后结束（不杀启动器）
                break
    except KeyboardInterrupt:
        pass
    finally:
        log('结束：dump=%d payload=%d' % (dump_count, payload_count))
        try:
            session.detach()
        except Exception:
            pass
        _log_fh.close()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        import traceback
        tb = traceback.format_exc()
        try:
            log('[FATAL]\n' + tb)
        except Exception:
            print(tb, flush=True)
        try:
            _log_fh.close()
        except Exception:
            pass
        raise
