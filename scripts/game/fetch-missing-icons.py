"""
为「本机没装」的 3 款游戏取官方图标：鸣潮 / 明日方舟 / 崩坏3。

思路：这些游戏的官方启动器/官网都有 app icon（就是玩家桌面看到的那个）。
不复制游戏美术资产，只取「应用图标」——它本身是用于标识应用的。

先探测几个已知的官方静态资源路径。都是官方 CDN，不经过任何第三方图床。
"""
import os
import json
import urllib.request
import ssl

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"

# 候选：每款游戏若干官方图标 URL，逐个试，取第一个能解出方形图的
CANDIDATES = {
    "wutheringwaves": [
        # 库洛官方（鸣潮）站点图标
        "https://mc.kurogames.com/favicon.ico",
        "https://web-static.kurobbs.com/favicon.ico",
        "https://mc.kurogames.com/static/favicon.ico",
    ],
    "arknights": [
        # 鹰角官方
        "https://ak.hypergryph.com/favicon.ico",
        "https://web.hycdn.cn/arknights/favicon.ico",
        "https://ak.hypergryph.com/assets/favicon.ico",
    ],
    "bh3": [
        # 崩坏3 官网
        "https://bh3.mihoyo.com/favicon.ico",
        "https://webstatic.mihoyo.com/bh3/upload/op/favicon.ico",
        "https://bh3.mihoyo.com/favicon.png",
    ],
}

OUT = r"H:\花筱灵启动器-源码\src-esm\assets\game-icons"
os.makedirs(OUT, exist_ok=True)


def fetch(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        return r.read(), r.status, r.headers.get("content-type", "")


def main():
    from PIL import Image
    import io

    report = []
    for key, urls in CANDIDATES.items():
        got = None
        tried = []
        for url in urls:
            try:
                data, status, ctype = fetch(url)
                tried.append(f"{url} -> {status} {len(data)}B {ctype}")
                if status != 200 or len(data) < 200:
                    continue
                # .ico 可能含多档，Pillow 会取最大
                img = Image.open(io.BytesIO(data))
                # ico 多帧：挑最大的那一帧
                if getattr(img, "n_frames", 1) > 1:
                    best = None
                    for i in range(img.n_frames):
                        img.seek(i)
                        sz = img.size
                        if best is None or sz[0] * sz[1] > best[0]:
                            best = (sz[0] * sz[1], i, sz)
                    img.seek(best[1])
                img = img.convert("RGBA")
                # 太小的（<32）放大也糊，记下来但不直接否掉
                src = img.size
                if src[0] < 32:
                    tried.append(f"  尺寸太小 {src}")
                    continue
                got = (img, src, url, tried)
                break
            except Exception as e:
                tried.append(f"{url} -> {type(e).__name__}: {e}")
                continue

        if not got:
            report.append({"key": key, "ok": False, "tried": tried})
            continue

        img, src, url, _ = got
        img = img.resize((256, 256), Image.LANCZOS)
        path = os.path.join(OUT, f"{key}.png")
        img.save(path, "PNG", optimize=True)

        back = Image.open(path).convert("RGBA")
        px = list(back.resize((24, 24), Image.LANCZOS).getdata())
        vis = [p for p in px if p[3] > 24]
        lum = (sum((p[0] * 0.299 + p[1] * 0.587 + p[2] * 0.114) for p in vis) / len(vis)) if vis else 0
        report.append({
            "key": key, "ok": bool(vis) and lum > 6,
            "url": url, "srcSize": f"{src[0]}x{src[1]}",
            "bytes": os.path.getsize(path),
            "avgLuma": round(lum, 1),
            "coverage": round(len(vis) / len(px), 3),
            "tried": tried,
        })

    print(json.dumps(report, ensure_ascii=False, indent=2))
    ok = [r for r in report if r.get("ok")]
    print(f"\n成功 {len(ok)} / {len(report)}")


if __name__ == "__main__":
    main()
