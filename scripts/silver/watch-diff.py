"""
白银之城 · 下载/更新/补丁链监视器（只读）

做什么：
  1. 用 asInvoker 副本 + Frida 抓一次各渠道的 getGameDataV7 响应；
  2. 把响应原文存到 scripts/silver/records/<channel>/<时间戳>.json；
  3. 抽出「下载链 / 更新链 / 补丁链」的关键字段，和上次记录比；
  4. 有变化就写一份 changes/<时间戳>-<channel>.md；`diffManifest` 从 null 变成
     非 null（官方第一次放补丁）会被单独标红。

不做什么：不下载任何游戏文件、不改启动器安装目录、不写 KNOWN。

用法（工作区的便携 Python）：
  python scripts/silver/watch-diff.py                  # 三渠道各抓一次
  python scripts/silver/watch-diff.py --channel cn     # 只抓官服
  python scripts/silver/watch-diff.py --timeout 45
  python scripts/silver/watch-diff.py --direct         # 不做 asInvoker 副本（需管理员）

前置：Python + frida；副本由 scripts/silver/make-asinvoker-copy.js 生成到
      .tmp/silver-launcher-copies/<channel>/<版本>/，占用与安装目录等大（真复制）。
"""

import argparse
import json
import os
import subprocess
import sys
import time

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(BASE))
sys.path.insert(0, BASE)

# 文件名带连字符（refresh-snapshot.py），不能直接 import，按路径加载。
import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location(
    'refresh_snapshot', os.path.join(BASE, 'refresh-snapshot.py')
)
rs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rs)

RECORDS = os.path.join(BASE, 'records')
COPIES = os.path.join(ROOT, '.tmp', 'silver-launcher-copies')
MAKE_COPY = os.path.join(BASE, 'make-asinvoker-copy.js')

CHANNEL_TITLES = {'cn': '官服', 'bilibili': 'B服', 'global': '国际服'}


def stamp():
    return time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())


def ensure_copy(channel, version_dir, exe_name):
    """在工作区准备一份 asInvoker 副本；已存在就直接复用。"""
    ver = os.path.basename(version_dir.rstrip('\\/'))
    dst = os.path.join(COPIES, channel, ver)
    dst_exe = os.path.join(dst, exe_name)
    if os.path.isfile(dst_exe):
        return dst_exe
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    node = subprocess.run(
        ['node', MAKE_COPY, version_dir, dst],
        capture_output=True, text=True, encoding='utf-8', errors='replace'
    )
    if node.returncode != 0 or not os.path.isfile(dst_exe):
        raise SystemExit('生成 asInvoker 副本失败：%s %s' % (node.stdout, node.stderr))
    return dst_exe


def signature(raw):
    data = json.loads(raw)
    snap = rs.extract(raw)
    strategy = data.get('updateStrategy') or {}
    diff = data.get('diffManifest')
    return {
        'region': snap['region'],
        'version': snap['version'],
        'build': snap['build'],
        'fullVersion': snap['fullVersion'],
        'fileListIndex': snap['index'],
        'fileListMd5': snap['fileManifestMd5'],
        'fullPackageManifest': data.get('fullPackageManifest') or {},
        'fileListManifest': data.get('fileListManifest') or {},
        'updateStrategy': strategy,
        'diffManifest': diff,
        'requiredDiskSpace': data.get('requiredDiskSpace'),
        'cdnNodes': data.get('mainPackageCdnNodes') or [],
        'cdnAuthMap': data.get('cdnAuthMap') or {},
        'launchGameParams': data.get('launchGameParams') or {},
        'versionNode': data.get('version') or {},
    }


def compare(old, new):
    """返回变化项列表；每一项是 (字段, 旧值, 新值)。"""
    out = []
    for key in ('region', 'version', 'build', 'fileListIndex', 'fileListMd5',
                'fullPackageManifest', 'fileListManifest', 'updateStrategy',
                'diffManifest', 'requiredDiskSpace', 'launchGameParams', 'cdnNodes'):
        a = (old or {}).get(key)
        b = new.get(key)
        if a != b:
            out.append((key, a, b))
    return out


def write_change(channel, changes, raw_path):
    os.makedirs(os.path.join(RECORDS, 'changes'), exist_ok=True)
    path = os.path.join(RECORDS, 'changes', '%s-%s.md' % (stamp(), channel))
    lines = ['# %s（%s）变更记录' % (CHANNEL_TITLES.get(channel, channel), channel), '',
             '- 时间（UTC）：%s' % stamp(), '- 原始响应：%s' % raw_path, '']
    patch = False
    for key, a, b in changes:
        if key == 'diffManifest' and a is None and b is not None:
            patch = True
        lines.append('## %s' % key)
        lines.append('旧：`%s`' % json.dumps(a, ensure_ascii=False))
        lines.append('新：`%s`' % json.dumps(b, ensure_ascii=False))
        lines.append('')
    if patch:
        lines.insert(2, '> **官方第一次放出了 diffManifest（补丁链）**：'
                        '把它按 fileListManifest 同样的方式解密，就能拿到补丁文件清单。')
    open(path, 'w', encoding='utf-8').write('\n'.join(lines))
    return path


def run_channel(channel, timeout, direct):
    cfg = rs.CHANNELS[channel]
    exe = rs.resolve_exe(channel)
    version_dir = os.path.dirname(exe)
    if direct:
        target = exe
    else:
        target = ensure_copy(channel, version_dir, os.path.basename(exe))
    out_dir = os.path.join(RECORDS, channel)
    os.makedirs(out_dir, exist_ok=True)
    raw_path = os.path.join(out_dir, '%s.json' % stamp())
    raw = rs.run_once(target, channel, timeout, raw_path)
    sig = signature(raw)

    state_path = os.path.join(RECORDS, 'state.json')
    state = {}
    if os.path.isfile(state_path):
        try:
            state = json.load(open(state_path, encoding='utf-8'))
        except Exception:
            state = {}
    old = state.get(channel, {}).get('signature')
    changes = compare(old, sig) if old else []
    state[channel] = {'updatedAt': stamp(), 'signature': sig, 'raw': raw_path}
    os.makedirs(RECORDS, exist_ok=True)
    json.dump(state, open(state_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    result = {
        'channel': channel,
        'label': CHANNEL_TITLES.get(channel, channel),
        'version': sig['version'],
        'build': sig['build'],
        'fileListIndex': sig['fileListIndex'],
        'fileListMd5': sig['fileListMd5'],
        'updateStrategy': sig['updateStrategy'],
        'diffManifest': sig['diffManifest'],
        'changes': [c[0] for c in changes],
        'baseline': not old,
    }
    if changes:
        result['changeFile'] = write_change(channel, changes, raw_path)
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--channel', default='all', choices=['all', 'cn', 'bilibili', 'global'])
    ap.add_argument('--timeout', type=int, default=60)
    ap.add_argument('--direct', action='store_true', help='直接用安装目录（需要管理员）')
    args = ap.parse_args()

    channels = ['cn', 'bilibili', 'global'] if args.channel == 'all' else [args.channel]
    results = []
    for ch in channels:
        print('\n===== %s =====' % CHANNEL_TITLES.get(ch, ch), flush=True)
        try:
            results.append(run_channel(ch, args.timeout, args.direct))
        except SystemExit as err:
            results.append({'channel': ch, 'error': str(err)})
        except Exception as err:  # noqa: BLE001
            results.append({'channel': ch, 'error': '%s: %s' % (type(err).__name__, err)})

    print('\n===== 汇总 =====')
    for r in results:
        if 'error' in r:
            print('%-4s 失败：%s' % (r['channel'], r['error']))
            continue
        patch = 'PATCH!' if r['diffManifest'] else '-'
        print('%-9s %-8s %-24s 清单#%-3s %-6s 变化:%s %s' % (
            r['label'], r['version'], r['build'], r['fileListIndex'],
            patch, ','.join(r['changes']) or ('基线' if r['baseline'] else '无'),
            r.get('changeFile', '')))
    errs = [r for r in results if 'error' in r]
    return 1 if errs else 0


if __name__ == '__main__':
    raise SystemExit(main())
