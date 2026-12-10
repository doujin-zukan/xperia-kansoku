#!/usr/bin/env python3
"""Xperia観測所 サイトアイコンの生成スクリプト。

モチーフ: フロストパープルの少女（白いX髪飾り＋縦3連レンズ）。
社長が A案を選択して確定（2026-12-11）。

手順:
  1. 生成画像（1600x1600）からクロップする。通常版は顔＋X＋レンズが
     大きく入る構図、maskable 版は全面を80%に縮小して紫背景に載せ、
     顔がセーフゾーン（中央80%）に収まるようにする。
  2. 角丸マスクは OS 側が付けるので、画像は正方形いっぱいに描く。

出力: assets/icon/ に base64 形式 (*.b64) で置く。
再生成: python3 scripts/make_icon.py
"""
import base64
import io
import os

from PIL import Image

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(BASE, "assets", "icon")
SRC_DIR = os.path.join(BASE, "icon-candidates")
SRC_WEBP = os.path.join(SRC_DIR, "candidate-a-purple-girl.webp")
SRC_B64 = os.path.join(SRC_DIR, "icon-source-a.webp.b64")

# クロップ範囲（素材 1600x1600 座標、目視実測）。
# レンズは x 290-430 / y 480-850、Xは x 920-1360 / y 220-640、
# 目は y 750-980、口は y 約1090。
CROP_NORMAL = (110, 30, 1490, 1410)   # 顔中心。X・レンズ・目・口が入る

L = 1024  # 論理サイズ


def load_source():
    if os.path.exists(SRC_WEBP):
        return Image.open(SRC_WEBP).convert("RGB")
    with open(SRC_B64) as f:
        raw = base64.decodebytes(f.read().encode("ascii"))
    return Image.open(io.BytesIO(raw)).convert("RGB")


def render_normal(src_im):
    return src_im.crop(CROP_NORMAL).resize((L, L), Image.LANCZOS)


def render_maskable(src_im):
    # 素材の背景色（左上隅）で全面を塗り、素材を80%に縮小して中央配置
    bg_color = src_im.getpixel((10, 10))
    canvas = Image.new("RGB", (L, L), bg_color)
    side = round(L * 0.8)
    small = src_im.resize((side, side), Image.LANCZOS)
    off = (L - side) // 2
    canvas.paste(small, (off, off))
    return canvas


def save_b64(img, name, size=None, fmt="PNG"):
    if size is not None:
        img = img.resize((size, size), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    b64 = base64.encodebytes(buf.getvalue()).decode("ascii")
    with open(os.path.join(OUT_DIR, name + ".b64"), "w") as f:
        f.write(b64)
    return len(buf.getvalue())


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    src = load_source()

    if os.path.exists(SRC_WEBP) and not os.path.exists(SRC_B64):
        with open(SRC_WEBP, "rb") as f:
            raw = f.read()
        with open(SRC_B64, "w") as f:
            f.write(base64.encodebytes(raw).decode("ascii"))
        print(f"source archived: {SRC_B64}")

    normal = render_normal(src)
    maskable = render_maskable(src)

    preview = os.path.join(SRC_DIR, "icon-preview-512.png")
    normal.resize((512, 512), Image.LANCZOS).save(preview)
    normal.resize((48, 48), Image.LANCZOS).save(
        os.path.join(SRC_DIR, "icon-preview-48.png"))

    total = 0
    total += save_b64(normal, "favicon.png", 512)
    total += save_b64(normal, "apple-touch-icon.png", 180)
    total += save_b64(normal, "icon-192.png", 192)
    total += save_b64(normal, "icon-512.png", 512)
    total += save_b64(maskable, "icon-maskable-512.png", 512)

    ico_buf = io.BytesIO()
    normal.resize((256, 256), Image.LANCZOS).save(
        ico_buf, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])
    with open(os.path.join(OUT_DIR, "favicon.ico.b64"), "w") as f:
        f.write(base64.encodebytes(ico_buf.getvalue()).decode("ascii"))
    total += len(ico_buf.getvalue())

    print(f"icons written to {OUT_DIR} (raw total {total} bytes)")
    print(f"preview: {preview}")


if __name__ == "__main__":
    main()
