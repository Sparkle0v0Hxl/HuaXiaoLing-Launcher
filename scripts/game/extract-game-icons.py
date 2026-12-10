"""
从 Windows PE（.exe）里直接解析出嵌入的图标，取**最大的那一档**，存成 PNG。

━━ 为什么自己解析 PE ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
游戏 exe 里嵌着官方 app icon（玩家在桌面/任务栏看到的那个），
一档通常有 16/32/48/256 多个尺寸。要 256 给 40px 显示用。

几条走不通的路（都试过，记下来免得后面的人再踩）：
  · app.getFileIcon() 需要跑在 Electron 主进程里，而用启动器 exe 执行脚本时
    它跑的是启动器自己的 main.js（会看到「封面seed」日志），脚本根本不执行；
  · System.Drawing.Icon.ExtractAssociatedIcon 只给 32×32，且这台机器上
    GDI+ 不可靠（交接文档踩坑第 3 条：Graphics.FromImage 会静默产出全黑）；
  · 直接读 .ico 不行：图标是**嵌在 exe 的 PE 资源节里**，不是独立文件。

所以自己解析：PE → 资源目录 → RT_GROUP_ICON(14) 分组 → RT_ICON(3) 图像数据。
图标图像是「BITMAPINFOHEADER + 像素 + AND 掩码」，DIB 需要手工解成 RGBA。
"""

import os
import struct
import json

# ---------------------------------------------------------------- PE 基础解析


class PE:
    def __init__(self, path):
        with open(path, "rb") as f:
            self.data = f.read()
        d = self.data
        if d[:2] != b"MZ":
            raise ValueError("不是 PE 文件（缺 MZ）")
        e_lfanew = struct.unpack_from("<I", d, 0x3C)[0]
        if d[e_lfanew:e_lfanew + 4] != b"PE\0\0":
            raise ValueError("不是 PE 文件（缺 PE 签名）")
        coff = e_lfanew + 4
        self.num_sections = struct.unpack_from("<H", d, coff + 2)[0]
        opt_size = struct.unpack_from("<H", d, coff + 16)[0]
        opt = coff + 20
        magic = struct.unpack_from("<H", d, opt)[0]
        self.is_pe32_plus = magic == 0x20B
        # 数据目录：PE32 在 opt+96，PE32+ 在 opt+112
        dd_off = opt + (112 if self.is_pe32_plus else 96)
        rsrc_rva = struct.unpack_from("<I", d, dd_off + 2 * 8)[0]
        # 节表
        sect_off = opt + opt_size
        self.sections = []
        for i in range(self.num_sections):
            base = sect_off + i * 40
            name = d[base:base + 8].rstrip(b"\0").decode("latin1", "replace")
            vsize, vaddr, rsize, raddr = struct.unpack_from("<IIII", d, base + 8)
            self.sections.append({
                "name": name, "vsize": vsize, "vaddr": vaddr,
                "rsize": rsize, "raddr": raddr,
            })
        self.rsrc = self._rva_to_off(rsrc_rva) if rsrc_rva else None

    def _rva_to_off(self, rva):
        for s in self.sections:
            if s["vaddr"] <= rva < s["vaddr"] + max(s["vsize"], s["rsize"]):
                return s["raddr"] + (rva - s["vaddr"])
        return None

    # ------------------------------------------------------------ 资源目录

    def _read_dir(self, off):
        """读一个 IMAGE_RESOURCE_DIRECTORY，返回 [(id_or_name, child_off, is_dir_off)]。"""
        d = self.data
        named, ids = struct.unpack_from("<HH", d, off + 12)
        entries = []
        base = off + 16
        total = named + ids
        for i in range(total):
            e = base + i * 8
            name_field, offset_field = struct.unpack_from("<II", d, e)
            # 高位为 1 表示「名字是偏移」「子项是目录」
            name_is_str = bool(name_field & 0x80000000)
            child_is_dir = bool(offset_field & 0x80000000)
            name = name_field & 0x7FFFFFFF
            if name_is_str:
                name = "<str>"
            child = self.rsrc + (offset_field & 0x7FFFFFFF)
            entries.append((name, child, child_is_dir))
        return entries

    def icons(self):
        """返回 [(尺寸, 宽, 高, DIB字节)]，按面积降序。"""
        if not self.rsrc:
            return []
        # 第一层找类型 14（RT_GROUP_ICON）与 3（RT_ICON）
        groups, images = [], {}
        for rtype, rchild, risdir in self._read_dir(self.rsrc):
            if not risdir:
                continue
            if rtype not in (3, 14):
                continue
            for rid, ichild, iisdir in self._read_dir(rchild):
                if not iisdir:
                    continue
                # 第三层是语言，取第一个
                for _lang, dchild, disdir in self._read_dir(ichild):
                    if disdir:
                        continue
                    # dchild 指向 IMAGE_RESOURCE_DATA_ENTRY
                    rva, size, _cp, _res = struct.unpack_from("<IIII", self.data, dchild)
                    off = self._rva_to_off(rva)
                    if off is None:
                        continue
                    blob = self.data[off:off + size]
                    if rtype == 14:
                        groups.append(blob)
                    else:
                        images[rid] = blob
                    break

        out = []
        for g in groups:
            if len(g) < 6:
                continue
            _reserved, gtype, count = struct.unpack_from("<HHH", g, 0)
            for i in range(count):
                e = 6 + i * 14
                if e + 14 > len(g):
                    break
                w, h, _cc, _res, _planes, _bpp, nbytes, nid = struct.unpack_from("<BBBBHHIH", g, e)
                iw, ih = (w or 256), (h or 256)
                if nid in images:
                    out.append({"w": iw, "h": ih, "data": images[nid], "area": iw * ih})
        out.sort(key=lambda x: x["area"], reverse=True)
        return out


# ---------------------------------------------------------------- DIB → RGBA


def dib_to_rgba(blob, w, h):
    """
    图标图像有两种载体，必须都认：

    A. **纯 PNG**（Vista 之后的常见写法，花筱灵这边星布谷地 / 异环都是）
       RT_ICON 的数据**本身就是一整段 PNG**，从第 0 字节起就是 PNG 签名，
       前面没有 BITMAPINFOHEADER。实测 hyg 的 blob[0:8] = 89 50 4e 47 0d 0a 1a 08。

    B. **DIB + AND 掩码**（老写法）
       BITMAPINFOHEADER + 调色板(可选) + 像素(自下而上) + AND 掩码。
       32 位直接 BGRA；24 位 BGR；8/4 位查调色板。
       biCompression 也可能是 BI_PNG(65536)，此时 PNG 从 biSize 之后开始。

    早先只判了「compression==0 才走 DIB」，遇到纯 PNG 会拿 PNG 的前 4 字节
    当 biSize 读出一个天文数字，然后报「不支持的压缩方式 65536」——
    那不是图标坏了，是从一开始就没在 PNG 格式上分支。
    """
    from PIL import Image
    import io

    # ── A. 整块就是 PNG：先看签名，最可靠
    if blob[:8] == b"\x89PNG\r\n\x1a\n":
        img = Image.open(io.BytesIO(blob)).convert("RGBA")
        if img.size != (w, h):
            img = img.resize((w, h), Image.LANCZOS)
        return img.tobytes()

    hdr_size = struct.unpack_from("<I", blob, 0)[0]
    bit_count = struct.unpack_from("<H", blob, 14)[0]
    compression = struct.unpack_from("<I", blob, 16)[0]

    # ── B1. DIB 头 + BI_PNG：PNG 从 biSize 之后开始
    if compression == 65536:
        img = Image.open(io.BytesIO(blob[hdr_size:])).convert("RGBA")
        if img.size != (w, h):
            img = img.resize((w, h), Image.LANCZOS)
        return img.tobytes()

    if compression != 0:
        raise ValueError(f"不支持的压缩方式 {compression}")
    colors_used = struct.unpack_from("<I", blob, 32)[0]

    palette_off = hdr_size
    if bit_count <= 8:
        n = colors_used or (1 << bit_count)
        palette = []
        for i in range(n):
            b_, g_, r_, _a = struct.unpack_from("<BBBB", blob, palette_off + i * 4)
            palette.append((r_, g_, b_))
        pix_off = palette_off + n * 4
    else:
        palette = []
        pix_off = palette_off

    # 像素行按 4 字节对齐，且**自下而上**
    if bit_count == 32:
        row_bytes = w * 4
    elif bit_count == 24:
        row_bytes = ((w * 3 + 3) // 4) * 4
    elif bit_count == 8:
        row_bytes = ((w + 3) // 4) * 4
    elif bit_count == 4:
        row_bytes = (((w + 1) // 2 + 3) // 4) * 4
    else:
        raise ValueError(f"不支持的位深 {bit_count}")

    rgba = bytearray(w * h * 4)
    has_alpha = False
    for y in range(h):
        src_row = pix_off + (h - 1 - y) * row_bytes
        for x in range(w):
            if bit_count == 32:
                b_, g_, r_, a_ = struct.unpack_from("<BBBB", blob, src_row + x * 4)
                if a_:
                    has_alpha = True
            elif bit_count == 24:
                b_, g_, r_ = struct.unpack_from("<BBB", blob, src_row + x * 3)
                a_ = 255
            elif bit_count == 8:
                idx = blob[src_row + x]
                r_, g_, b_ = palette[idx] if idx < len(palette) else (0, 0, 0)
                a_ = 255
            else:  # 4bpp
                byte = blob[src_row + x // 2]
                idx = (byte >> 4) if (x % 2 == 0) else (byte & 0x0F)
                r_, g_, b_ = palette[idx] if idx < len(palette) else (0, 0, 0)
                a_ = 255
            o = (y * w + x) * 4
            rgba[o:o + 4] = bytes((r_, g_, b_, a_))

    # 没有 alpha 通道的图标：用 AND 掩码补出透明
    if not has_alpha and bit_count <= 24:
        mask_off = pix_off + row_bytes * h
        mask_row = ((w + 31) // 32) * 4
        for y in range(h):
            src_row = mask_off + (h - 1 - y) * mask_row
            for x in range(w):
                byte = blob[src_row + x // 8] if (src_row + x // 8) < len(blob) else 0
                if byte & (0x80 >> (x % 8)):
                    rgba[(y * w + x) * 4 + 3] = 0

    return bytes(rgba)


def main():
    from PIL import Image

    LIST = r"H:\花筱灵启动器-源码\.tmp\game-exe-list.json"
    OUT = r"H:\花筱灵启动器-源码\src-esm\assets\game-icons"
    SHEET = r"H:\deepseek-harness\default-workspace\_hxl_icons_sheet.png"
    os.makedirs(OUT, exist_ok=True)

    items = json.load(open(LIST, encoding="utf-8"))
    report, thumbs = [], []

    for item in items:
        key, exe = item["key"], item.get("exe") or ""
        rec = {"key": key, "exe": exe}
        if not exe or not os.path.exists(exe):
            rec["ok"] = False
            rec["reason"] = "exe 不存在"
            report.append(rec)
            continue
        try:
            pe = PE(exe)
            icons = pe.icons()
            if not icons:
                rec["ok"] = False
                rec["reason"] = "PE 里没有图标资源"
                report.append(rec)
                continue
            rec["available"] = [f'{i["w"]}x{i["h"]}' for i in icons]

            # 取最大那档；太大也压到 256（有些游戏塞 512）
            chosen = icons[0]
            w, h = chosen["w"], chosen["h"]
            rgba = dib_to_rgba(chosen["data"], w, h)
            img = Image.frombytes("RGBA", (w, h), rgba)

            # 统一 256，透明底保留（前端放在卡片底上）
            img = img.resize((256, 256), Image.LANCZOS)
            out_path = os.path.join(OUT, f"{key}.png")
            img.save(out_path, "PNG", optimize=True)

            # 回读校验：必须非全黑，且有不透明像素
            back = Image.open(out_path).convert("RGBA")
            small = back.resize((24, 24), Image.LANCZOS)
            px = list(small.getdata())
            vis = [p for p in px if p[3] > 24]
            lum = (sum((p[0] * 0.299 + p[1] * 0.587 + p[2] * 0.114) for p in vis) / len(vis)) if vis else 0
            cov = len(vis) / len(px)

            rec.update({
                "ok": bool(vis) and lum > 6 and cov > 0.05,
                "srcSize": f"{w}x{h}",
                "outSize": "256x256",
                "bytes": os.path.getsize(out_path),
                "avgLuma": round(lum, 1),
                "coverage": round(cov, 3),
            })
            report.append(rec)
            thumbs.append((key, back.copy()))
        except Exception as e:
            rec["ok"] = False
            rec["reason"] = f"{type(e).__name__}: {e}"
            report.append(rec)

    json.dump(report, open(os.path.join(OUT, "_icon-report.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    # 联系表：上行 128、下行 40 最近邻放大
    if thumbs:
        cols = 5
        cell = 152
        sheet = Image.new("RGB", (cols * cell + 12, 2 * (cell + 26) + 20), (18, 18, 24))
        from PIL import ImageDraw, ImageFont
        d = ImageDraw.Draw(sheet)
        try:
            f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 13)
        except Exception:
            f = ImageFont.load_default()

        for idx, (key, img) in enumerate(thumbs):
            cx = 8 + (idx % cols) * cell
            cy = 8 + (idx // cols) * (cell + 26)
            tile = Image.new("RGBA", (128, 128), (30, 30, 38, 255))
            im = img.resize((128, 128), Image.LANCZOS)
            tile.alpha_composite(im)
            sheet.paste(tile.convert("RGB"), (cx, cy))
            d.text((cx, cy + 132), key, font=f, fill=(220, 220, 232))

        for idx, (key, img) in enumerate(thumbs):
            cx = 8 + (idx % cols) * cell
            cy = 8 + (cell + 26) + 4 + (idx // cols) * (cell + 26)
            s40 = img.resize((40, 40), Image.LANCZOS)
            tile = Image.new("RGBA", (40, 40), (30, 30, 38, 255))
            tile.alpha_composite(s40)
            sheet.paste(tile.convert("RGB").resize((120, 120), Image.NEAREST), (cx, cy))
            d.text((cx, cy + 122), f"{key} @40", font=f, fill=(200, 200, 212))

        sheet.save(SHEET, "PNG")

    ok = [r for r in report if r.get("ok")]
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"\n成功 {len(ok)} / {len(report)}")
    print("联系表：" + SHEET)


if __name__ == "__main__":
    main()
