#!/usr/bin/env python3
"""Xperia観測所：機種スペック収集（フェーズ1）。

対象はマスター（cards）に実在する機種のみ。battery / weight_g /
display_inch を model_specs 表へ入れる（Galaxyと同スキーマ）。

出典の優先順位:
  1. ソニー公式JP https://www.sony.jp/xperia/assets_v2_spec/data.json
     （現行〜近世代17モデル。日本版の値。processor_memories の
     RAM/ROM は容量対応表の根拠として note に残す）
  2. GSMArena 機種ページ（slug事前用意）。バッテリー・画面・重さの
     補完のみに使う。容量（ストレージ/RAM）は日本版と異なる世代が
     あるため GSMArena からは取らない。
日本専用機種（Ace/Ace II/8/8 Lite/1 Pro 等）は GSMArena に
機種ページが無いため、ソニー公式に無い項目は NULL のままにし、
欠落を runs と標準出力に明示する（無理に埋めない）。
"""
import html as html_mod
import json
import os
import re
import sqlite3
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from collect import (AbortSource, Guard, INTERVAL, SCHEMA,  # noqa: E402
                     display_name, model_key, record_run)
import db_io  # noqa: E402

TODAY = time.strftime("%Y-%m-%d")
SONY_URL = "https://www.sony.jp/xperia/assets_v2_spec/data.json"

# GSMArena 機種ページ slug（2026-12-11 ブランドページ/検索で実測）。
# バッテリー・画面・重さの補完専用。
GSM_SLUGS = {
    "xperia 1": "sony_xperia_1-9543.php",
    "xperia 1 ii": "sony_xperia_1_ii-10096.php",
    "xperia 1 iii": "sony_xperia_1_iii-10712.php",
    "xperia 5": "sony_xperia_5-9840.php",
    "xperia 5 ii": "sony_xperia_5_ii-10396.php",
    "xperia 10 ii": "sony_xperia_10_ii-10095.php",
    "xperia 10 iii": "sony_xperia_10_iii-10698.php",
    "xperia 10 iii lite": "sony_xperia_10_iii_lite-11064.php",
    "xperia xz2": "sony_xperia_xz2-9081.php",
    "xperia xz2 compact": "sony_xperia_xz2_compact-9082.php",
    "xperia xz2 premium": "sony_xperia_xz2_premium-9166.php",
    "xperia xz3": "sony_xperia_xz3-9232.php",
    "xperia pro": "sony_xperia_pro-10707.php",
}


def to_text(h):
    t = re.sub(r"<script.*?</script>", " ", h, flags=re.S)
    t = re.sub(r"<style.*?</style>", " ", t, flags=re.S)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", html_mod.unescape(t))


def sony_specs(guard):
    """{model_key: (battery, weight, display, note)} を返す。"""
    h = guard.fetch(SONY_URL)
    time.sleep(INTERVAL)
    d = json.loads(h)
    out = {}
    for mid, v in (d.get("models") or {}).items():
        name = (v.get("model_info") or {}).get("name", "")
        key = model_key(name)
        if not key:
            continue  # Stream等の非スマホ
        general = v.get("general") or {}
        perf = v.get("performance") or {}
        battery = weight = disp = None
        m = re.search(r"(\d[\d,]*)\s*[mｍ]Ah",
                      perf.get("battery_capacity") or "")
        if m:
            battery = int(m.group(1).replace(",", ""))
        m = re.search(r"約?\s*(\d{2,3}(?:\.\d+)?)\s*g",
                      to_text(general.get("weight") or ""))
        if m:
            weight = float(m.group(1))
        m = re.search(r"約?\s*(\d(?:\.\d{1,2})?)\s*インチ",
                      to_text(general.get("display") or ""))
        if m:
            disp = float(m.group(1))
        note = "sony:%s" % mid
        mem = to_text(perf.get("processor_memories") or "")
        if mem:
            note += " RAM/ROM=%s" % mem
        if battery or weight or disp:
            out[key] = (battery, weight, disp, note)
    return out


def gsm_specs(key, guard):
    slug = GSM_SLUGS.get(key)
    if not slug:
        return None, None, None, None
    url = "https://www.gsmarena.com/" + slug
    h = guard.fetch(url)
    time.sleep(INTERVAL)
    txt = to_text(h)
    battery = weight = disp = None
    m = re.search(r"Weight\s+(\d{2,3}(?:\.\d+)?)\s*g", txt)
    if m:
        weight = float(m.group(1))
    m = re.search(r"Size\s+(\d(?:\.\d{1,2})?)\s*inches", txt)
    if m:
        disp = float(m.group(1))
    m = re.search(r"Li-(?:Ion|Po)\s+(\d[\d,]*)\s*mAh", txt)
    if m:
        battery = int(m.group(1).replace(",", ""))
    if battery or weight or disp:
        return battery, weight, disp, "gsmarena:%s(グローバル版値)" % slug
    return None, None, None, None


def main():
    conn = sqlite3.connect(db_io.DB_PATH)
    conn.executescript(SCHEMA)
    keys = sorted({model_key(name) for (name,) in
                   conn.execute("SELECT name FROM cards") if model_key(name)})
    print("specs: %d models" % len(keys), flush=True)
    sony_guard = Guard("sony")
    gsm_guard = Guard("gsmarena")
    sony = {}
    sony_aborted = gsm_aborted = None
    try:
        sony = sony_specs(sony_guard)
        print("sony: %d models" % len(sony), flush=True)
    except AbortSource as e:
        sony_aborted = str(e)
        print("sony ABORTED %s" % e, flush=True)
    except Exception as e:
        sony_aborted = repr(e)
        print("sony ERROR %r" % e, flush=True)
    stored = full = 0
    missing = []
    for key in keys:
        battery = weight = disp = None
        sources, notes = [], []
        if key in sony:
            battery, weight, disp, note = sony[key]
            sources.append("sony")
            notes.append(note)
        if not (battery and weight and disp) and not gsm_aborted:
            try:
                b, w, d, note = gsm_specs(key, gsm_guard)
                if b or w or d:
                    battery = battery or b
                    weight = weight or w
                    disp = disp or d
                    sources.append("gsmarena")
                    notes.append(note)
            except AbortSource as e:
                gsm_aborted = str(e)
                print("gsmarena ABORTED %s" % e, flush=True)
            except Exception as e:
                print("gsmarena %s FAILED %r" % (key, e), flush=True)
        lack = [n for n, v in (("battery", battery), ("weight", weight),
                               ("display", disp)) if not v]
        if battery or weight or disp:
            conn.execute(
                "INSERT OR REPLACE INTO model_specs"
                " (model_key, model_name, battery, weight_g,"
                "  display_inch, source, note)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (key, display_name(key), battery, weight, disp,
                 "+".join(sources),
                 "; ".join(notes + (["欠落:" + ",".join(lack)]
                                    if lack else []))))
            stored += 1
            if not lack:
                full += 1
            else:
                missing.append("%s(%s)" % (key, ",".join(lack)))
        else:
            missing.append("%s(all)" % key)
        print("%s: battery=%s weight=%s display=%s (%s)%s"
              % (key, battery, weight, disp, "+".join(sources) or "-",
                 " 欠落:" + ",".join(lack) if lack else ""), flush=True)
        conn.commit()
    note = ("充足 %d/%d機種(全項目 %d)。欠落: %s"
            % (stored, len(keys), full, ",".join(missing)))
    if sony_aborted:
        note = "sony ABORTED %s / " % sony_aborted + note
    if gsm_aborted:
        note = "gsmarena ABORTED %s / " % gsm_aborted + note
    record_run(conn, TODAY, "specs", len(keys), stored, note)
    conn.close()
    print("specs stored=%d full=%d missing=%s" % (stored, full, missing),
          flush=True)


if __name__ == "__main__":
    main()
