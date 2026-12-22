"""
刷新白银之城的版本快照（electron/silver-packages.js 里的 KNOWN）。

用法（需要管理员权限，因为官方启动器 manifest 是 requireAdministrator）：

    # 直接在「管理员」终端里跑：
    python scripts/silver/refresh-snapshot.py                # 默认官服，只打印
    python scripts/silver/refresh-snapshot.py --write        # 官服，抓到就写回源码

    # 渠道启动器（只打印，不允许 --write，避免把渠道快照写进 KNOWN）：
    python scripts/silver/refresh-snapshot.py --channel bilibili
    python scripts/silver/refresh-snapshot.py --channel global

    # 也可直接指定 exe（优先级最高）：
    python scripts/silver/refresh-snapshot.py --exe "D:\\Path\\SilverPalaceLauncherGlobal.exe"

    # 附带的清单比对：把抓到的清单和官服 cn_release 那份逐字节 + md5 比一遍
    python scripts/silver/refresh-snapshot.py --channel bilibili --compare-official

原理：官方启动器启动时会用 Lys 加密通道请求 getGameDataV7，响应里有
      version.current / fullPackageManifest / fileListManifest。
      我们用 Frida 在它的解密函数上挂一下，把解出来的 JSON 接住，
      然后从中抽三个值（官服时）写回 KNOWN。

只读不写启动器的任何文件，也不碰账号。
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

import frida

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(BASE))

FRIDA_JS = os.path.join(BASE, 'snapshot-hook.js')
SRC = os.path.join(ROOT, 'electron', 'silver-packages.js')

# 官服的三个等价节点（与 electron/silver-packages.js 的 CDN_NODES 一致）。
CDN_NODES = [
    'https://sppkgprod.happyelement.com.cn/',
    'https://sppkgob.leyuansu.com/',
    'https://sppkgob.happyelement.cn/',
]
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')

# 三个渠道的启动器根目录。真正的 exe 在 `<root>\<version>\` 子目录里，
# 由 resolve_exe() 现找，不写死版本号。
CHANNELS = {
    'cn': {
        'title': '官服',
        'root': r'H:\SilverPalaceLauncherCN',
        'exe': 'SilverPalaceLauncherCN.exe',
    },
    'bilibili': {
        'title': 'B服',
        'root': r'H:\SilverPalaceLauncherBilibili',
        # B服的包沿用 CN 的文件名
        'exe': 'SilverPalaceLauncherCN.exe',
    },
    'global': {
        'title': '国际服',
        'root': r'H:\SilverPalaceLauncherGlobal',
        'exe': 'SilverPalaceLauncherGlobal.exe',
    },
}

# 清单路径：region 与 zip_manifest 的序号都不写死。
# 官服是 cn_release + 44，B服实测是 cn_release + 38（构建批次也更旧），国际服待抓。
MANIFEST_RE = re.compile(
    r'(?P<region>[A-Za-z0-9_]+)/Win64/Release/(?P<fullVersion>[^/]+)/'
    r'(?P<build>[^/]+)/files/zip_manifest_(?P<index>\d+)_encrypt\.json'
)

# 官服 KNOWN 对应的清单序号（zip_manifest_44 = 1337 条逐文件记录）。
OFFICIAL_MANIFEST_INDEX = '44'

# 版本目录：形如 1.2.8.2373
VERSION_DIR_RE = re.compile(r'^\d+(?:\.\d+)+$')

HOOK_APPID_LINE = '''if (!/"appId"\\s*:\\s*"silver"/.test(s)) continue;'''


class _Tee:
    def __init__(self, *streams):
        self._streams = [s for s in streams if s]

    def write(self, data):
        for s in self._streams:
            try:
                s.write(data)
                s.flush()
            except Exception:
                pass
        return len(data)

    def flush(self):
        for s in self._streams:
            try:
                s.flush()
            except Exception:
                pass


def tee_stdout(channel):
    """提权（Start-Process -Verb RunAs）时不能重定向标准输出，所以自己 tee 一份到文件。

    按渠道分文件，避免多次抓取互相覆盖。
    """
    path = os.path.join(BASE, 'snap-out-%s.txt' % channel)
    fh = open(path, 'w', encoding='utf-8')
    sys.stdout = _Tee(sys.stdout, fh)
    sys.stderr = _Tee(sys.stderr, fh)
    return path


def resolve_exe(channel, override=''):
    """找出渠道真正的启动器 exe：优先 --exe，其次 <root>\\<最高版本>\\<exe 文件名>。"""
    if override:
        path = os.path.abspath(override)
        if not os.path.isfile(path):
            raise SystemExit('--exe 指向的文件不存在：%s' % path)
        return path

    cfg = CHANNELS[channel]
    root = cfg['root']
    if not os.path.isdir(root):
        raise SystemExit('启动器目录不存在：%s' % root)

    versions = sorted(
        (d for d in os.listdir(root)
         if VERSION_DIR_RE.match(d) and os.path.isdir(os.path.join(root, d))),
        key=lambda v: [int(x) for x in v.split('.')],
    )
    direct = os.path.join(root, cfg['exe'])
    candidates = []
    for ver in reversed(versions):
        candidates.append(os.path.join(root, ver, cfg['exe']))
    candidates.append(direct)
    for path in candidates:
        if os.path.isfile(path):
            return path
    raise SystemExit(
        '在 %s 里没找到 %s（版本目录：%s）' % (root, cfg['exe'], ', '.join(versions) or '无')
    )


def extract(raw_json):
    """从 getGameDataV7 响应里抽出快照三要素（region 也一并返回）。"""
    data = json.loads(raw_json)
    version = (data.get('version') or {}).get('current') or ''
    file_list = data.get('fileListManifest') or {}
    md5 = file_list.get('manifestFileMd5') or ''
    url = file_list.get('manifestFileUrl') or ''
    m = MANIFEST_RE.search(url)
    if not (version and md5 and m):
        raise SystemExit(
            '响应里没找到需要的字段：version=%r md5=%r url=%r' % (version, md5, url)
        )
    return {
        'version': version,
        'build': m.group('build'),
        'fileManifestMd5': md5,
        'fullVersion': m.group('fullVersion'),
        'index': m.group('index'),
        'region': m.group('region') or (data.get('region') or ''),
        'url': url,
        'appId': data.get('appId') or '',
        'cdnNodes': data.get('mainPackageCdnNodes') or [],
    }


def load_hook(channel):
    """读 hook 脚本；非官服渠道放宽 appId 过滤（各渠道 appId 不同）。

    只改内存里的脚本文本，不动 snapshot-hook.js 文件。
    """
    src = open(FRIDA_JS, encoding='utf-8').read()
    if channel == 'cn':
        return src
    if HOOK_APPID_LINE not in src:
        raise SystemExit('snapshot-hook.js 里的 appId 过滤行变了，没法按渠道放宽，请先人工确认')
    return src.replace(
        HOOK_APPID_LINE,
        'if (!/"fileListManifest"\\s*:/.test(s)) continue;',
    )


def run_once(exe, channel, timeout=75, raw_out=''):
    image = os.path.basename(exe)
    subprocess.run(['taskkill', '/F', '/IM', image], capture_output=True)
    dev = frida.get_local_device()
    pid = dev.spawn([exe], cwd=os.path.dirname(exe))
    print('已启动 %s pid=%d' % (image, pid), flush=True)
    session = dev.attach(pid)
    script = session.create_script(load_hook(channel))

    got = {'snapshot': None}

    def on_message(msg, data):
        if msg['type'] == 'send':
            p = msg['payload']
            if isinstance(p, dict) and isinstance(p.get('snapshot'), str):
                got['snapshot'] = p['snapshot']
            elif isinstance(p, dict) and p.get('log'):
                print('  ' + str(p['log']), flush=True)
        elif msg['type'] == 'error':
            print('FRIDA-ERR ' + str(msg), flush=True)

    script.on('message', on_message)
    script.load()
    dev.resume(pid)

    deadline = time.time() + timeout
    while time.time() < deadline and not got['snapshot']:
        time.sleep(1)

    subprocess.run(['taskkill', '/F', '/IM', image], capture_output=True)
    if not got['snapshot']:
        raise SystemExit('超时（%ds）：没抓到 getGameDataV7 的响应' % timeout)
    if raw_out:
        with open(raw_out, 'w', encoding='utf-8') as f:
            f.write(got['snapshot'])
        print('响应明文已存：%s' % raw_out)
    return got['snapshot']


def http_get(url, timeout=30):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def compare_with_official(snap):
    """把渠道清单与官服 cn_release 那份做逐字节 + md5 比对。"""
    print('\n=== 与官服 cn_release 清单比对 ===')
    known = read_known()
    if not known:
        print('  读不到源码里的 KNOWN，无法定位官服清单')
        return
    official_rel = (
        'cn_release/Win64/Release/%s/%s/files/zip_manifest_%s_encrypt.json'
        % (known.get('version', ''), known.get('build', ''), OFFICIAL_MANIFEST_INDEX)
    )
    if snap['index'] != OFFICIAL_MANIFEST_INDEX:
        print('  注意：渠道下发的是 zip_manifest_%s，官服是 zip_manifest_%s（序号不同）'
              % (snap['index'], OFFICIAL_MANIFEST_INDEX))
    if snap['build'] != known.get('build'):
        print('  注意：渠道 build=%s，官服 build=%s（构建批次不同）'
              % (snap['build'], known.get('build')))

    official = None
    for node in CDN_NODES:
        try:
            status, body = http_get(node + official_rel)
            official = (node + official_rel, status, body)
            break
        except Exception as err:
            print('  官服节点失败 %s %s' % (node, err))
    if not official:
        print('  官服清单下载失败，无法比对（不做任何推测结论）')
        return

    nodes = [n if n.endswith('/') else n + '/' for n in (snap.get('cdnNodes') or [])]
    if not nodes:
        nodes = CDN_NODES
    ch = None
    for node in nodes:
        try:
            status, body = http_get(node + snap['url'].lstrip('/'))
            ch = (node + snap['url'].lstrip('/'), status, body)
            break
        except Exception as err:
            print('  渠道节点失败 %s %s' % (node, err))
    if not ch:
        print('  渠道清单下载失败，无法比对（不做任何推测结论）')
        return

    o_url, o_status, o_body = official
    c_url, c_status, c_body = ch
    print('  官服 %s  HTTP %s  %d 字节  md5=%s'
          % (o_url, o_status, len(o_body), hashlib.md5(o_body).hexdigest()))
    print('  渠道 %s  HTTP %s  %d 字节  md5=%s'
          % (c_url, c_status, len(c_body), hashlib.md5(c_body).hexdigest()))
    same_bytes = o_body == c_body
    print('  逐字节一致：%s' % ('是' if same_bytes else '否'))
    if not same_bytes:
        diff = sum(1 for a, b in zip(o_body, c_body) if a != b)
        print('  长度差 %d 字节，前 %d 字节中有 %d 处不同'
              % (abs(len(o_body) - len(c_body)), min(len(o_body), len(c_body)), diff))
    print('  接口下发的 md5：%s  %s'
          % (snap['fileManifestMd5'],
             '与下载一致' if snap['fileManifestMd5'] == hashlib.md5(c_body).hexdigest() else '与下载不一致'))


def read_known():
    try:
        text = open(SRC, encoding='utf-8').read()
    except OSError:
        return {}
    m = re.search(r"const KNOWN = \{.*?\n\};", text, re.S)
    if not m:
        return {}
    out = {}
    for key in ('version', 'build', 'fileManifestMd5'):
        mm = re.search(r"%s:\s*'([^']*)'" % key, m.group(0))
        out[key] = mm.group(1) if mm else ''
    return out


def write_back(snap):
    """把三个值写回源码里的 KNOWN（只允许官服）。"""
    text = open(SRC, encoding='utf-8').read()
    new_block = (
        "const KNOWN = {\n"
        "  version: '%s',\n"
        "  build: '%s',\n"
        "  /** zip_manifest_44 的 md5，用来判断 CDN 上的清单是否被重新打包。 */\n"
        "  fileManifestMd5: '%s',\n"
        "};" % (snap['version'], snap['build'], snap['fileManifestMd5'])
    )
    pattern = re.compile(r"const KNOWN = \{.*?\n\};", re.S)
    if not pattern.search(text):
        raise SystemExit('没在 silver-packages.js 里找到 KNOWN 块')
    updated = pattern.sub(new_block, text, count=1)
    open(SRC, 'w', encoding='utf-8').write(updated)
    print('已写回 %s' % SRC)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--channel', default='cn', choices=sorted(CHANNELS),
                    help='渠道：cn（默认）/ bilibili / global')
    ap.add_argument('--exe', default='', help='直接指定启动器 exe（覆盖渠道默认定位）')
    ap.add_argument('--timeout', type=int, default=75, help='等待 getGameDataV7 的秒数（默认 75）')
    ap.add_argument('--raw-out', default='', help='把抓到的响应明文（JSON）存到这个文件')
    ap.add_argument('--raw-in', default='',
                    help='不启动启动器，直接解析已有的响应明文（配合 --compare-official 复算）')
    ap.add_argument('--compare-official', action='store_true',
                    help='下载抓到的清单，与官服 cn_release 那份做逐字节 + md5 比对')
    ap.add_argument('--write', action='store_true', help='抓到后写回源码（仅官服）')
    args = ap.parse_args()

    if args.write and args.channel != 'cn':
        raise SystemExit('--write 只允许官服（%s 的快照不能写进 KNOWN）' % args.channel)

    cfg = CHANNELS[args.channel]
    print('渠道：%s（%s）' % (args.channel, cfg['title']))
    if args.raw_in:
        raw = open(args.raw_in, encoding='utf-8').read()
        print('复用响应明文：%s（未启动启动器）' % args.raw_in)
    else:
        log_path = tee_stdout(args.channel)
        exe = resolve_exe(args.channel, args.exe)
        print('启动器：%s' % exe)
        print('日志：%s' % log_path)
        raw = run_once(exe, args.channel, args.timeout, args.raw_out)
    snap = extract(raw)
    print('\n抓到快照：')
    print('  region          %s' % snap['region'])
    print('  appId           %s' % snap['appId'])
    for k in ('version', 'build', 'fileManifestMd5', 'fullVersion', 'index'):
        print('  %-16s %s' % (k, snap[k]))
    print('  清单路径        %s' % snap['url'])
    if snap['cdnNodes']:
        print('  接口下发 CDN    %s' % ', '.join(snap['cdnNodes']))

    if args.channel == 'cn':
        old = read_known()
        print('\n当前源码：')
        for k in ('version', 'build', 'fileManifestMd5'):
            same = old.get(k) == snap[k]
            print('  %-16s %s  %s' % (k, old.get(k), '（一致）' if same else '← 变了'))
        if args.write:
            write_back(snap)
            print('\n下一步：node --check electron/silver-packages.js，然后同步 asar。')
        else:
            print('\n（未写文件。确认无误后加 --write 再跑一次，或手动改 KNOWN。）')

    if args.compare_official:
        compare_with_official(snap)


if __name__ == '__main__':
    main()
