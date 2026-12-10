#!/usr/bin/env python3
"""Xperia観測所 ヘッダーバナーの生成スクリプト。

Pixel/Galaxy観測所のヘッダー（2240x1120、キャラ左＋タイトル右）に倣い、
社長選択のアイコンA案（フロストパープルの少女）から合成する。
素材は紫背景のため、角丸カードに載せて深紫→紫の
グラデーション背景へ置く。

出力: assets/header.webp.b64（base64形式）
再生成: python3 scripts/make_header.py
"""
import base64
import io
import os
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_WEBP = os.path.join(BASE, "icon-candidates",
                        "candidate-a-purple-girl.webp")
SRC_B64 = os.path.join(BASE, "icon-candidates", "icon-source-a.webp.b64")
OUT = os.path.join(BASE, "assets", "header.webp.b64")
PREVIEW = os.path.join(BASE, "icon-candidates", "header-preview.png")

W, H = 2240, 1120
FONT_PATH = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"


def load_source():
    if os.path.exists(SRC_WEBP):
        return Image.open(SRC_WEBP).convert("RGB")
    with open(SRC_B64) as f:
        raw = base64.decodebytes(f.read().encode("ascii"))
    return Image.open(io.BytesIO(raw)).convert("RGB")


def gradient_bg():
    # 左上 #4a148c（深紫）→ 右下 #1a0533（ほぼ黒の紫）
    top = (74, 20, 140)
    bottom = (26, 5, 51)
    small = Image.new("RGB", (256, 256))
    px = small.load()
    for y in range(256):
        for x in range(256):
            t = (x + y) / 510
            px[x, y] = tuple(round(top[i] + (bottom[i] - top[i]) * t)
                             for i in range(3))
    return small.resize((W, H), Image.BILINEAR)


def main():
    src = load_source()
    img = gradient_bg()
    draw = ImageDraw.Draw(img, "RGBA")

    # 装飾: 淡い円と光の粒を散らす（右側中心）
    for cx, cy, r, a in [(1980, 180, 260, 26), (2150, 880, 340, 20),
                         (1500, 1020, 200, 18), (1080, 120, 150, 16)]:
        draw.ellipse([cx - r, cy - r, cx + r, cy + r],
                     fill=(255, 255, 255, a))
    rng = random.Random(20261211)
    for _ in range(90):
        x = rng.randint(980, W - 30)
        y = rng.randint(30, H - 30)
        r = rng.choice([2, 2, 3, 4])
        a = rng.randint(90, 220)
        draw.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, a))

    # 左: 角丸カード＋キャラ（素材の紫背景ごと載せる）
    card = (90, 70, 90 + 880, 70 + 980)
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle([card[0] + 14, card[1] + 20, card[2] + 14,
                          card[3] + 20], radius=64, fill=(0, 0, 0, 110))
    img = Image.alpha_composite(img.convert("RGBA"),
                                shadow.filter(ImageFilter.GaussianBlur(18)))
    draw = ImageDraw.Draw(img, "RGBA")

    # カード内にキャラを収める（顔中心クロップを角丸マスクで貼る）
    inner = (card[0] + 16, card[1] + 16, card[2] - 16, card[3] - 16)
    iw, ih = inner[2] - inner[0], inner[3] - inner[1]
    # 素材から縦長に切り出す（顔〜肩、Xとレンズが入る範囲）
    crop = src.crop((110, 30, 1490, 1550)).resize((iw, ih), Image.LANCZOS)
    mask = Image.new("L", (iw, ih), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, iw, ih], radius=52,
                                           fill=255)
    img.paste(crop, (inner[0], inner[1]), mask)
    draw.rounded_rectangle(card, radius=64, outline=(255, 255, 255, 200),
                           width=6)

    # 右: タイトル
    draw = ImageDraw.Draw(img, "RGBA")
    tx = 1080
    max_w = W - tx - 70

    def fit_font(text, size):
        while size > 40:
            f = ImageFont.truetype(FONT_PATH, size)
            if draw.textlength(text, font=f) <= max_w:
                return f
            size -= 5
        return ImageFont.truetype(FONT_PATH, size)

    f1 = fit_font("Xperia", 260)
    f2 = fit_font("買取＆販売価格観測所", 150)
    draw.text((tx, 280), "Xperia", font=f1, fill=(255, 255, 255),
              stroke_width=6, stroke_fill=(38, 10, 72))
    # アンダーライン（髪のフロストパープル）
    draw.rounded_rectangle([tx + 6, 600, tx + 1040, 630], radius=15,
                           fill=(179, 157, 219, 255))
    draw.text((tx, 675), "買取＆販売価格観測所", font=f2,
              fill=(255, 255, 255), stroke_width=5,
              stroke_fill=(38, 10, 72))

    out = img.convert("RGB")
    out.save(PREVIEW)
    buf = io.BytesIO()
    out.save(buf, format="WEBP", quality=88)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        f.write(base64.encodebytes(buf.getvalue()).decode("ascii"))
    print(f"header written: {OUT} (webp {len(buf.getvalue())} bytes)")
    print(f"preview: {PREVIEW}")


if __name__ == "__main__":
    main()
