#!/usr/bin/env python3
"""Xperia観測所フェーズ1収集（マスター＋フリマ）。

出典（2026-12-10 実測、research-sources.md 参照）:
  - master: ソフマップ買取「ラクウル」(raku-uru.sofmap.com) の
    "Xperia" キーワード検索。JAN単位でマスター化する（Galaxy・
    モトローラと同方式）。Touch/Ear/ケース等の非スマホは除外。
    毎回ラクウルから再取得し data/raw/rakuuru_xperia_products.json へ
    保存する。取得失敗時のみ既存原典へフォールバックする
    （原典再利用のままだと新機種が永久に欠落するため・2026-12-13 PDCA）。
  - furima: Yahoo!フリマ (paypayfleamarket.yahoo.co.jp) の出品中相場。
    埋め込み JSON 正規表現で抽出する（既存観測所と同一手法）。
    アクセサリ混入が激しいため除外フィルタ＋最長一致帰属＋
    ジャンク下限外れ値処理を入れ、機種×容量グループで中央値を取る。

cards 表は Galaxy と同スキーマ。フィールドの意味:
  series = 機種キーslug（例 xperia-1-v）/ series_name = 機種名
  （例 Xperia 1 V）/ card_code = 型番（SO-51D, SOG10, XQ-DQ44 等）/
  part = キャリア / variant = 容量（例 256GB、取れない場合は空）/
  name = ラクウル商品名（色・キャリア表記を含む）
発売日は data/release_dates.json（JAN -> YYYY-MM-DD）。

容量は商品名に無い機種が多いため、型番→容量対応表
（TYPE_STORAGE / MODEL_SINGLE_STORAGE）で補完する。対応表の根拠は
日本版出典のみ: ソニー公式 data.json の processor_memories
（SIMフリー版RAM/ROM）、マスター商品名の明記、日本の買取店
（リンクサス/ドラゴンモバイル/ゲストモバイル等）の型番＋容量表記。
取れないものは空のままにし、件数を runs に明示する。

全出典に打ち切りガード（Guard）: 401/403 連続・429 連続・例外連続で
その出典を打ち切り、runs に ABORTED を記録する。既存データは消さない
ため、前回データで生成継続できる。価格は change-only 記録
（直近の前回価格と同額なら新しい prices 行を作らない）。
"""
import html as html_mod
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(BASE, "data", "kansoku.db")
RAW_DIR = os.path.join(BASE, "data", "raw")
MASTER_RAW = os.path.join(RAW_DIR, "rakuuru_xperia_products.json")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
INTERVAL = 1.2

SCHEMA = """
CREATE TABLE IF NOT EXISTS cards (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rarity TEXT,
  series TEXT,
  series_name TEXT,
  card_code TEXT,
  part TEXT,
  parallel INTEGER NOT NULL DEFAULT 0,
  variant TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  image_url TEXT
);
CREATE TABLE IF NOT EXISTS prices (
  code TEXT NOT NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  price INTEGER,
  stock INTEGER,
  PRIMARY KEY (code, source, date)
);
CREATE TABLE IF NOT EXISTS furima_stats (
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  mean INTEGER,
  median INTEGER,
  count INTEGER NOT NULL,
  min INTEGER,
  PRIMARY KEY (code, date)
);
CREATE TABLE IF NOT EXISTS runs (
  date TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched INTEGER NOT NULL,
  stored INTEGER NOT NULL,
  note TEXT,
  PRIMARY KEY (date, source)
);
CREATE TABLE IF NOT EXISTS model_specs (
  model_key TEXT PRIMARY KEY,
  model_name TEXT,
  battery INTEGER,
  weight_g REAL,
  display_inch REAL,
  source TEXT,
  note TEXT
);
"""


def fetch(url, timeout=40):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept-Language": "ja"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="ignore")


def record_run(conn, today, source, fetched, stored, note=""):
    conn.execute(
        "INSERT OR REPLACE INTO runs (date, source, fetched, stored, note)"
        " VALUES (?, ?, ?, ?, ?)", (today, source, fetched, stored, note))
    conn.commit()


class AbortSource(Exception):
    """出典単位の打ち切り（403・429・例外の連続）用。"""


class Guard:
    """出典単位の打ち切りガード（Galaxyと同一）。

    HTTP 401/403 が deny_limit 回連続、429 が rate_limit 回連続、
    または例外が err_limit 回連続したら AbortSource を投げ、
    その出典の収集を打ち切る（他出典・既存データには影響しない）。
    """

    def __init__(self, name, deny_limit=3, err_limit=5, rate_limit=3):
        self.name = name
        self.deny_limit = deny_limit
        self.err_limit = err_limit
        self.rate_limit = rate_limit
        self.deny = 0
        self.err = 0
        self.rate = 0

    def fetch(self, url, timeout=40):
        try:
            h = fetch(url, timeout=timeout)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                self.deny += 1
                self.err += 1
                print("%s: HTTP %d (deny=%d) %s"
                      % (self.name, e.code, self.deny, url), flush=True)
                if self.deny >= self.deny_limit:
                    raise AbortSource(
                        "%s: access denied x%d" % (self.name, self.deny))
                raise
            if e.code == 429:
                self.rate += 1
                self.err += 1
                print("%s: HTTP 429 (rate=%d) %s"
                      % (self.name, self.rate, url), flush=True)
                if self.rate >= self.rate_limit:
                    raise AbortSource(
                        "%s: rate limited x%d" % (self.name, self.rate))
                raise
            self.err += 1
            if self.err >= self.err_limit:
                raise AbortSource("%s: errors x%d" % (self.name, self.err))
            raise
        except AbortSource:
            raise
        except Exception:
            self.err += 1
            if self.err >= self.err_limit:
                raise AbortSource("%s: errors x%d" % (self.name, self.err))
            raise
        self.deny = 0
        self.err = 0
        self.rate = 0
        return h


def save_price_change_only(conn, code, source, today, price):
    """change-only で prices へ記録する。書いたら True。

    直近（today より前）の価格と同額なら行を作らない（同日に
    既存行があれば消す＝再収集で同額に戻った場合の整合）。
    価格0・50万円超はガードで除外する（呼び出し側でも監査記録）。
    """
    if not code or not price or price <= 0 or price > 500000:
        return False
    cur = conn.execute(
        "SELECT price FROM prices WHERE code=? AND source=? AND date=?",
        (code, source, today)).fetchone()
    if cur and cur[0] == price:
        return False  # 同日再収集で同額（change-only）
    row = conn.execute(
        "SELECT price FROM prices WHERE code=? AND source=? AND date<?"
        " ORDER BY date DESC LIMIT 1", (code, source, today)).fetchone()
    if row and row[0] == price:
        conn.execute(
            "DELETE FROM prices WHERE code=? AND source=? AND date=?",
            (code, source, today))
        return False
    conn.execute(
        "INSERT OR REPLACE INTO prices (code, source, date, price, stock)"
        " VALUES (?, ?, ?, ?, NULL)", (code, source, today, price))
    return True


# ---------- 機種同定 ----------
# model_key は正規化表示名の小文字（例 "xperia 1 v"）。最長一致で
# PRO-I / XZ2 Compact / 10 III Lite 等を分離する。対象は日本発売の
# Xperia スマホ本体のみ（ラクウルマスター実在機種）。Touch/Ear/
# View/Stream 等の非スマホ・Z系以前は対象外。
ROMAN = {"": "", "i": "", "ii": "ii", "iii": "iii", "iv": "iv",
         "v": "v", "vi": "vi", "vii": "vii", "viii": "viii",
         "ix": "ix", "x": "x", "xi": "xi", "xii": "xii"}
MARK_ROMAN = {"2": "ii", "3": "iii", "4": "iv", "5": "v", "6": "vi",
              "7": "vii", "8": "viii", "9": "ix", "10": "x",
              "11": "xi", "12": "xii"}
_UNICODE_ROMAN = {"Ⅰ": "I", "Ⅱ": "II", "Ⅲ": "III", "Ⅳ": "IV",
                  "Ⅴ": "V", "Ⅵ": "VI", "Ⅶ": "VII", "Ⅷ": "VIII",
                  "Ⅸ": "IX", "Ⅹ": "X", "Ⅺ": "XI", "Ⅻ": "XII"}


def _compact(name):
    """機種判定用の正規化。空白境界を保ちつつ表記ゆれを吸収する。"""
    s = name or ""
    for k, v in _UNICODE_ROMAN.items():
        s = s.replace(k, v)
    # 型番の直前に空白を入れる（"Xperia1VSO-51D" 型の連結対策）
    s = re.sub(r"(?<=[A-Za-z0-9])(SO-\d|SOG\d|SOV\d|XQ-|A\d{3}SO)",
               r" \1", s)
    s = s.lower().replace("　", " ").replace("エクスペリア", "xperia")
    # ラクウル原典の表記ゆれ "Xperia 1 I_Count" / "10I_Count Lite" は
    # III の崩れ（発売日・型番で確認）。III として読む。
    s = s.replace("i_count", "iii")
    s = re.sub(r"pro\s*-\s*i\b", "proi", s)
    s = re.sub(r"xperia(?=[0-9a-z])", "xperia ", s)
    # 数字とローマ数字の連結（1vii / 10iv / 5iii）を分ける
    s = re.sub(r"\b(10|1|5)(xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii)(?![a-z])",
               r"\1 \2", s)
    s = re.sub(r"\bace(xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii)(?![a-z])",
               r"ace \1", s)
    s = re.sub(r"\s+", " ", s)
    return " " + s + " "


def model_key(name):
    """商品名から機種キーを返す。対象外は None。"""
    s = _compact(name)
    if "xperia" not in s:
        return None
    # 非スマホ（Touch/Ear/View/Stream）を先に弾く
    if re.search(r"xperia (touch|ear|view|stream)", s):
        return None
    m = re.search(r"xperia xz ?2 ?(compact|premium)", s)
    if m:
        return "xperia xz2 " + m.group(1)
    m = re.search(r"xperia xz ?(\d+)(?![0-9a-z])", s)
    if m:
        return "xperia xz" + m.group(1)
    if re.search(r"xperia 1 pro(fessional)?(?![a-z])", s):
        return "xperia 1 pro"
    if re.search(r"xperia proi(?![a-z])", s):
        return "xperia pro-i"
    if re.search(r"xperia pro(?![a-z])", s):
        return "xperia pro"
    m = re.search(r"xperia ace ?(xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii|i"
                  r"|[1-9]|1[0-2])(?![0-9a-z])", s)
    if m:
        r = MARK_ROMAN.get(m.group(1),
                           ROMAN.get(m.group(1), ""))
        if m.group(1) == "1":
            r = ""
        return ("xperia ace " + r).strip()
    if re.search(r"xperia ace(?![0-9a-z])", s):
        return "xperia ace"
    # 10系（III Lite を先に）
    if re.search(r"xperia 10 iii lite", s):
        return "xperia 10 iii lite"
    m = re.search(r"xperia 10 (xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii|i)"
                  r"(?![a-z])", s)
    if m:
        return ("xperia 10 " + ROMAN[m.group(1)]).strip()
    m = re.search(r"xperia 10m(1[0-2]|[2-9])(?![0-9])", s)
    if m:
        return "xperia 10 " + MARK_ROMAN[m.group(1)]
    m = re.search(r"xperia 10 (1[0-2]|[2-9])(?![0-9])", s)
    if m:
        return "xperia 10 " + MARK_ROMAN[m.group(1)]
    if re.search(r"xperia 10(?![0-9a-z])", s):
        return "xperia 10"
    # 1系 / 5系
    for base in ("1", "5"):
        m = re.search(r"xperia %s (xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii|i)"
                      r"(?![a-z])" % base, s)
        if m:
            return ("xperia %s " % base + ROMAN[m.group(1)]).strip()
        m = re.search(r"xperia %sm(1[0-2]|[2-9])(?![0-9])" % base, s)
        if m:
            return "xperia %s %s" % (base, MARK_ROMAN[m.group(1)])
        m = re.search(r"xperia %s (1[0-2]|[2-9])(?![0-9])" % base, s)
        if m:
            return "xperia %s %s" % (base, MARK_ROMAN[m.group(1)])
        if re.search(r"xperia %s(?![0-9a-z])" % base, s):
            return "xperia " + base
    if re.search(r"xperia 8 lite", s):
        return "xperia 8 lite"
    if re.search(r"xperia 8(?![0-9])", s):
        return "xperia 8"
    return None


TARGET_MODELS = {
    "xperia 1", "xperia 1 ii", "xperia 1 iii", "xperia 1 iv",
    "xperia 1 v", "xperia 1 vi", "xperia 1 vii", "xperia 1 viii",
    "xperia 1 pro", "xperia pro", "xperia pro-i",
    "xperia 5", "xperia 5 ii", "xperia 5 iii", "xperia 5 iv",
    "xperia 5 v",
    "xperia 10", "xperia 10 ii", "xperia 10 iii", "xperia 10 iii lite",
    "xperia 10 iv", "xperia 10 v", "xperia 10 vi", "xperia 10 vii",
    "xperia 10 viii",
    "xperia ace", "xperia ace ii", "xperia ace iii",
    "xperia 8", "xperia 8 lite",
    "xperia xz2", "xperia xz2 compact", "xperia xz2 premium",
    "xperia xz3",
}


# TARGET_MODELS 未収載でも将来世代（1 IX / 10 IX / Ace IV / 5 VI /
# XZ4 等）は収録する。固定リストだけで弾くと新機種が無言で欠落する
# （ラブカ LL! 同型・2026-12-13 PDCA）。新規機種は collect_master が
# runs note と stderr 警告に明示する。
_FUTURE_MODEL_RE = re.compile(
    r"^xperia (?:(?:1|5|10) (?:ix|x|xi|xii)|5 (?:vi|vii|viii)"
    r"|ace (?:iv|v|vi|vii|viii|ix|x|xi|xii)|xz[4-9])$")


def is_target_model(key):
    return key in TARGET_MODELS or bool(
        key and _FUTURE_MODEL_RE.match(key))


DISPLAY = {
    "xperia pro-i": "Xperia PRO-I",
    "xperia pro": "Xperia PRO",
    "xperia 1 pro": "Xperia 1 Pro",
}


def display_name(key):
    if key in DISPLAY:
        return DISPLAY[key]
    parts = []
    for w in key.split():
        if re.fullmatch(r"(i{1,3}|iv|v|vi{1,3}|ix|x|xi|xii)", w):
            parts.append(w.upper())
        elif w in ("ace", "lite", "compact", "premium"):
            parts.append(w.title())
        elif w == "xperia":
            parts.append("Xperia")
        elif w.startswith("xz"):
            parts.append(w.upper())
        else:
            parts.append(w)
    return " ".join(parts)


def series_of(key):
    """cards.series / series_name（機種キーslug / 機種名）。"""
    return key.replace(" ", "-"), display_name(key)


def family_of(key):
    """系統（生成器の見出し単位の参考）。"""
    if re.match(r"xperia (1|pro)", key):
        return "xperia-1", "Xperia 1シリーズ"
    if key.startswith("xperia 5"):
        return "xperia-5", "Xperia 5シリーズ"
    if key.startswith("xperia 10"):
        return "xperia-10", "Xperia 10シリーズ"
    if key.startswith("xperia ace"):
        return "xperia-ace", "Xperia Aceシリーズ"
    if key.startswith("xperia 8"):
        return "xperia-8", "Xperia 8シリーズ"
    if key.startswith("xperia xz"):
        return "xperia-xz", "Xperia XZシリーズ"
    return "xperia", "Xperia"


NON_PHONE_WORDS = (
    "ケース", "カバー", "フィルム", "充電器", "イヤホン", "ストラップ",
    "ホルダー", "レンズ", "スピーカー", "スタンド", "プロジェクター",
)


def parse_storage_gb(text):
    """ストレージ容量を GB 数で返す。取れなければ None。"""
    if not text:
        return None
    m = re.search(r"(?:メモリ/ストレージ|ram/rom)[：:\s]*\d+\s*gb\s*/\s*"
                  r"(\d+)\s*(gb|tb)", text, re.I)
    if m:
        return int(m.group(1)) * (1024 if m.group(2).lower() == "tb" else 1)
    # RAM/ストレージ併記（12GB/256GB, 16GB+1TB）は後ろがストレージ
    m = re.search(r"(\d+)\s*gb\s*[/+]\s*(\d+)\s*(gb|tb)", text, re.I)
    if m:
        return int(m.group(2)) * (1024 if m.group(3).lower() == "tb" else 1)
    cands = []
    for m in re.finditer(r"(\d+)\s*(gb|tb)\b", text, re.I):
        v = int(m.group(1)) * (1024 if m.group(2).lower() == "tb" else 1)
        if v >= 32:
            cands.append(v)
    if not cands:
        return None
    return cands[-1]


def storage_label(gb):
    if gb is None:
        return ""
    if gb >= 1024 and gb % 1024 == 0:
        return "%dTB" % (gb // 1024)
    return "%dGB" % gb


TYPE_CODE_RE = re.compile(
    r"(?<![A-Z0-9])(SO-\d{2}[A-Z]|SOG\d{2}|SOV\d{2}|XQ-[A-Z]{2}\d{2}"
    r"|A\d{3}SO|SOS[A-Z]{2}\d|J\d{4}|\d{3}SO)(?![0-9])")


def extract_type_code(name):
    m = TYPE_CODE_RE.search((name or "").upper())
    return m.group(1) if m else ""


# 型番→容量（GB）。日本版出典のみ（冒頭コメント参照）。
# XQ-系（SIMフリー）は同一型番に複数容量がある機種が多いため、
# 単一容量の型番だけを載せる。キャリア型番は容量固定が原則。
TYPE_STORAGE = {
    # 1系キャリア版
    "SO-03L": 64, "SOV40": 64,                       # 1
    "SO-51A": 128, "SOG01": 128,                     # 1 II
    "SO-51B": 256, "SOG03": 256,                     # 1 III
    "SO-51C": 256, "SOG06": 256,                     # 1 IV
    "SO-51D": 256, "SOG10": 256,                     # 1 V
    "SO-51E": 256, "SOG13": 256,                     # 1 VI
    "SO-51F": 256, "SOG15": 256,                     # 1 VII
    # 1 VIII キャリア版（SO-51G/SOG17）は容量の日本版出典を
    # 確認できていないため載せない（空欄のまま件数を明示）。
    # 5系キャリア版
    "SO-01M": 64, "SOV41": 64,                       # 5
    "SO-52A": 128, "SOG02": 128,                     # 5 II
    "SO-53B": 128, "SOG05": 128,                     # 5 III
    "SO-54C": 128, "SOG09": 128, "A204SO": 128,     # 5 IV
    "SO-53D": 128,                                   # 5 V
    # 10系
    "SO-41A": 64, "SOV43": 64, "XQ-AU42": 128,       # 10 II
    "SO-52B": 128, "SOG04": 128,                     # 10 III
    "XQ-BT44": 64,                                   # 10 III Lite
    "SO-52C": 128, "SOG07": 128, "XQ-CC44": 128,     # 10 IV
    "SO-52D": 128, "SOG11": 128, "XQ-DC44": 128,     # 10 V
    "SO-52E": 128, "SOG14": 128,                      # 10 VI
    "SO-52F": 128, "SOG16": 128, "XQ-FE44": 128,     # 10 VII
    "SO-52G": 128, "SOG18": 128, "XQ-GH44": 128,     # 10 VIII
    # Ace / 8 / XZ（単一容量）
    "SO-02L": 64, "J3173": 64,                       # Ace
    "SO-41B": 64,                                    # Ace II
    "SO-53C": 64, "SOG08": 64,                       # Ace III
    "SOV42": 64, "902SO": 64,                        # 8
    "J3273": 64,                                     # 8 Lite
    "SO-03K": 64, "SOV37": 64,                       # XZ2
    "SO-05K": 64,                                    # XZ2 Compact
    "SO-04K": 64, "SOV38": 64,                       # XZ2 Premium
    "SO-01L": 64, "SOV39": 64,                       # XZ3
    "J9110": 128, "J9150": 128, "XQ-AQ52": 512,      # 1 SIM/1 Pro/PRO
}
# 機種×キャリアで容量が一意なもの（型番が商品名に無いJAN用）。
# ソフトバンク版は型番表記が店ごとに違う（SOSAZ3 / A303SO 等）ため
# キャリア単位で持つ。Gaming Edition（1 V SB）は512GBのため除外し、
# 商品名の "Gaming" で分ける。
CARRIER_STORAGE = {
    ("xperia 1", "ソフトバンク"): 64,
    ("xperia 5", "ソフトバンク"): 64,
    ("xperia 1 iii", "ソフトバンク"): 256,
    ("xperia 5 ii", "ソフトバンク"): 128,
    ("xperia 5 iii", "ソフトバンク"): 128,
    ("xperia 10 iv", "ソフトバンク"): 128,
    ("xperia 10 v", "ソフトバンク"): 128,
    ("xperia 10 vi", "ソフトバンク"): 128,
    ("xperia 10 vii", "ソフトバンク"): 128,
    ("xperia 10 viii", "ソフトバンク"): 128,
    ("xperia 1 v", "ソフトバンク"): 256,
    ("xperia 1 vi", "ソフトバンク"): 256,
    ("xperia 1 vii", "ソフトバンク"): 256,
    ("xperia 5 iv", "ソフトバンク"): 128,
    ("xperia 5 iv", "楽天モバイル"): 128,
    ("xperia 10 ii", "ワイモバイル"): 64,
    ("xperia 10 iii", "ワイモバイル"): 128,
    ("xperia ace iii", "ワイモバイル"): 64,
    ("xperia ace", "楽天モバイル"): 64,
    ("xperia 10 iii lite", "楽天モバイル"): 64,
    ("xperia 8", "UQモバイル"): 64,
    ("xperia 8 lite", "UQモバイル"): 64,
    ("xperia 10 iv", "楽天モバイル"): 128,
    ("xperia 10 v", "楽天モバイル"): 128,
}
# 日本版が単一容量の機種（全キャリア共通）。
MODEL_SINGLE_STORAGE = {
    "xperia xz2": 64, "xperia xz2 compact": 64,
    "xperia xz2 premium": 64, "xperia xz3": 64,
    "xperia ace": 64, "xperia ace ii": 64, "xperia ace iii": 64,
    "xperia 8": 64, "xperia 8 lite": 64,
    "xperia 10 iii lite": 64, "xperia 10 iv": 128,
    "xperia 10 v": 128, "xperia 10 vi": 128,
    "xperia 10 vii": 128, "xperia 10 viii": 128,
    "xperia pro": 512, "xperia pro-i": 512, "xperia 1 pro": 128,
}


def storage_gb_for(name, type_code, key, carrier):
    """(容量GB or None, 根拠) を返す。"""
    gb = parse_storage_gb(name)
    if gb:
        return gb, "name"
    if "gaming" in (name or "").lower() and key == "xperia 1 v":
        return 512, "gaming-edition"
    if type_code and type_code in TYPE_STORAGE:
        return TYPE_STORAGE[type_code], "type-table"
    if (key, carrier) in CARRIER_STORAGE:
        return CARRIER_STORAGE[(key, carrier)], "carrier-table"
    if key in MODEL_SINGLE_STORAGE:
        return MODEL_SINGLE_STORAGE[key], "model-single"
    return None, ""


def carrier_of(name, type_code="", maker=""):
    """商品名＋型番＋メーカー欄からキャリア（part）を判定する。

    SIMフリー long name には「ドコモ / au / ソフトバンクSIM対応」が
    含まれるため、楽天版/ワイモバイル/UQ → SIMフリー/国内版 の順に
    先に判定し、キャリア名はその後で見る。
    """
    n = name or ""
    if re.search(r"楽天版|楽天モバイル|rakuten", n, re.I):
        return "楽天モバイル"
    if re.search(r"ワイモバイル|y!mobile|ymobile", n, re.I):
        return "ワイモバイル"
    if re.search(r"(?<![A-Za-z])uq(?![A-Za-z])|uqmobile|uqモバイル",
                 n, re.I):
        return "UQモバイル"
    if re.search(r"docomo版|ドコモ版", n, re.I):
        return "NTTドコモ"
    if re.search(r"softbank版|ソフトバンク版", n, re.I):
        return "ソフトバンク"
    if re.search(r"(?<![A-Za-z])au版", n, re.I):
        return "au"
    if re.search(r"SIMフリー|国内版|量販版|メーカー版|simfree", n, re.I):
        # 型番がキャリア型番ならそちらを優先（例 SOG10 au の別JAN）
        tc = (type_code or extract_type_code(n)).upper()
        if re.match(r"SO-\d", tc):
            return "NTTドコモ"
        if re.match(r"(SOG|SOV)\d", tc):
            return "au"
        return "SIMフリー"
    if re.search(r"ドコモ|docomo", n, re.I):
        return "NTTドコモ"
    if re.search(r"ソフトバンク|softbank", n, re.I):
        return "ソフトバンク"
    if re.search(r"(?<![A-Za-z])au(?![A-Za-z])", n, re.I):
        return "au"
    tc = (type_code or extract_type_code(n)).upper()
    if re.match(r"SO-\d", tc):
        return "NTTドコモ"
    if re.match(r"(SOG|SOV)\d", tc):
        return "au"
    if tc.startswith("SOS") or re.match(r"A\d{3}SO", tc) \
            or re.match(r"\d{3}SO", tc):
        return "ソフトバンク"
    return {"SONY(ソニー)": "SIMフリー", "NTTドコモ": "NTTドコモ",
            "au": "au", "SoftBank": "ソフトバンク",
            "ワイモバイル": "ワイモバイル",
            "楽天モバイル": "楽天モバイル",
            "UQMOBILE": "UQモバイル"}.get(maker, "")


# ---------- ラクウル（マスター） ----------
RAKUURU_PART = ("https://raku-uru.sofmap.com/search/contents/"
                "product_list_part.aspx?gid=&pno=%d&keyword=%s"
                "&product_type=ALL&dispcnt=100"
                "&order_by=ORDERLY_DISPLAY_DESC&image=only")


def parse_rakuuru_page(h, stats=None):
    """商品ブロック [{jan, rsku, name, maker, release, image}] を返す。

    パース失敗は無言で捨てず stats["dropped"] に JAN を集計する。
    """
    out = []
    for m in re.finditer(
            r'product_detail\.aspx\?rsku=(\d+)&(?:amp;)?jan=(\d+)', h):
        rsku, jan = m.group(1), m.group(2)
        seg = h[m.start():m.start() + 2500]
        name_m = re.search(r'class="product_name">([^<]+)</h4>', seg)
        maker_m = re.search(r'class="result_maker">([^<]*)</p>', seg)
        date_m = re.search(r'発売日：([0-9/]+)', seg)
        img_m = re.search(r'src="(https?://[^"]*product/[^"]+)"', seg)
        name = html_mod.unescape(name_m.group(1)).strip() if name_m else ""
        name = name.replace("　", " ")
        out.append({
            "jan": jan, "rsku": rsku, "name": name,
            "maker": maker_m.group(1).strip() if maker_m else "",
            "release": date_m.group(1) if date_m else "",
            "image": img_m.group(1) if img_m else None,
        })
    seen = {}
    for p in out:
        if p["name"]:
            if len(p["jan"]) != 13 and stats is not None:
                stats.setdefault("bad_jan", []).append(p["jan"])
            seen[p["jan"]] = p
        elif stats is not None:
            stats.setdefault("dropped", []).append(p["jan"])
    return list(seen.values())


def classify_product(p):
    """(採用なら model_key, 除外なら理由文字列) を返す。"""
    low = " " + p["name"].lower() + " "
    key = model_key(p["name"])
    if key and is_target_model(key):
        # 本体名が取れてもケース等の非スマホ語が主なら除外
        if any(w in low for w in ("モバイルフォンケース", "スマホケース")):
            return None, "non_phone_word:ケース"
        return key, None
    for w in NON_PHONE_WORDS:
        if w in low:
            return None, "non_phone_word:%s" % w
    if key:
        return None, "non_target_model:%s" % key
    return None, "no_model_match"


def fetch_master_products():
    """ラクウルから毎回再取得する。失敗時のみ原典JSONへフォールバック。

    戻り値 (products, aborted, stats)。原典再利用を本線にすると
    新機種・新JANが永久に欠落するため（2026-12-13 PDCA）。
    """
    guard = Guard("rakuuru")
    products, aborted, stats = [], None, {}
    truncated = False
    for pno in range(1, 16):
        url = RAKUURU_PART % (pno, urllib.parse.quote("Xperia"))
        try:
            h = guard.fetch(url)
        except AbortSource as e:
            aborted = str(e)
            break
        except Exception as e:
            print("rakuuru: page %d FAILED %s" % (pno, e), flush=True)
            aborted = str(e)
            break
        page_products = parse_rakuuru_page(h, stats)
        print("rakuuru: page %d -> %d products"
              % (pno, len(page_products)), flush=True)
        if pno == 15 and len(page_products) >= 100:
            truncated = True
        if not page_products:
            break
        products.extend(page_products)
        time.sleep(INTERVAL)
        if len(page_products) < 100:
            break
    uniq = {p["jan"]: p for p in products}
    products = list(uniq.values())
    if truncated:
        stats["truncated"] = True
        print("WARN master: pagination truncated at page 15",
              file=sys.stderr, flush=True)
    if products and not aborted:
        os.makedirs(RAW_DIR, exist_ok=True)
        with open(MASTER_RAW, "w", encoding="utf-8") as f:
            json.dump(products, f, ensure_ascii=False, indent=1)
        return products, None, stats
    if os.path.exists(MASTER_RAW):
        with open(MASTER_RAW, encoding="utf-8") as f:
            cached = json.load(f)
        print("WARN master: fetch failed (%s), fallback to %s (%d)"
              % (aborted, MASTER_RAW, len(cached)),
              file=sys.stderr, flush=True)
        stats["fallback_raw"] = len(cached)
        return cached, aborted, stats
    return products, aborted, stats


def collect_master(conn, today):
    products, aborted, stats = fetch_master_products()
    phones, excluded, excluded_detail = [], {}, []
    for p in products:
        key, reason = classify_product(p)
        if key:
            p = dict(p, model_key=key)
            phones.append(p)
        else:
            excluded[reason] = excluded.get(reason, 0) + 1
            excluded_detail.append("%s:%s:%s"
                                   % (reason, p["jan"], p["name"][:60]))
    new_models = sorted({p["model_key"] for p in phones}
                        - TARGET_MODELS)
    if new_models:
        print("WARN master: new models not in TARGET_MODELS: %s"
              % ",".join(new_models), file=sys.stderr, flush=True)
    if aborted and not phones:
        record_run(conn, today, "master_rakuuru", len(products), 0,
                   "ABORTED %s / kept previous master" % aborted)
        print("master: ABORTED, kept previous (%s)" % aborted, flush=True)
        return []
    stored = 0
    storage_src = {}
    no_storage = []
    release_dates = {}
    rel_path = os.path.join(BASE, "data", "release_dates.json")
    if os.path.exists(rel_path):
        try:
            with open(rel_path, encoding="utf-8") as f:
                release_dates = json.load(f)
        except Exception:
            release_dates = {}
    for p in phones:
        type_code = extract_type_code(p["name"])
        carrier = carrier_of(p["name"], type_code, p.get("maker", ""))
        gb, src = storage_gb_for(p["name"], type_code, p["model_key"],
                                 carrier)
        storage_src[src or "none"] = storage_src.get(src or "none", 0) + 1
        if not gb:
            no_storage.append("%s %s %s" % (p["model_key"], type_code,
                                            carrier))
        series, series_name = series_of(p["model_key"])
        conn.execute(
            "INSERT INTO cards (code, name, rarity, series, series_name,"
            " card_code, part, parallel, variant, first_seen, last_seen,"
            " image_url) VALUES (?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?)"
            " ON CONFLICT(code) DO UPDATE SET name=excluded.name,"
            " series=excluded.series, series_name=excluded.series_name,"
            " card_code=excluded.card_code, part=excluded.part,"
            " variant=excluded.variant, last_seen=excluded.last_seen,"
            " image_url=excluded.image_url",
            (p["jan"], p["name"], series, series_name, type_code, carrier,
             storage_label(gb), today, today, p.get("image")))
        if p.get("release"):
            d = p["release"].replace("/", "-")
            parts = d.split("-")
            if len(parts) == 3:
                d = "%04d-%02d-%02d" % tuple(int(x) for x in parts)
            release_dates[p["jan"]] = d
        stored += 1
    conn.commit()
    with open(rel_path, "w", encoding="utf-8") as f:
        json.dump(release_dates, f, ensure_ascii=False, indent=1,
                  sort_keys=True)
    excl_note = "; ".join("%s=%d" % (k, v)
                          for k, v in sorted(excluded.items()))
    models = len({p["model_key"] for p in phones})
    note = ("phones=%d models=%d excluded=%d [%s] excluded_detail=[%s] "
            "new_models=[%s] parse_dropped=%d [%s] bad_jan=%d [%s] "
            "truncated=%s fallback_raw=%s storage_src=%s "
            "no_storage=%d [%s]"
            % (len(phones), models, sum(excluded.values()), excl_note,
               ";".join(excluded_detail[:20]), ",".join(new_models),
               len(stats.get("dropped", [])),
               ",".join(stats.get("dropped", [])[:20]),
               len(stats.get("bad_jan", [])),
               ",".join(stats.get("bad_jan", [])[:20]),
               bool(stats.get("truncated")),
               stats.get("fallback_raw", ""), storage_src,
               len(no_storage),
               ";".join(sorted(set(no_storage))[:20])))
    if aborted:
        note = "ABORTED %s / " % aborted + note
    record_run(conn, today, "master_rakuuru", len(products), stored, note)
    print("master: fetched=%d stored=%d models=%d excluded=%s "
          "storage_src=%s" % (len(products), stored, models, excluded,
                              storage_src), flush=True)
    return phones


# ---------- Yahoo!フリマ ----------
FURIMA_SEARCH = "https://paypayfleamarket.yahoo.co.jp/search/"
ACCESSORY_WORDS = ("ケース", "フィルム", "ガラス", "カバー", "充電器",
                   "ケーブル", "バンド", "ストラップ", "イヤホン", "保護",
                   "レンズ", "スタンド", "シール", "スキン", "アダプタ",
                   "ホルダー", "ポーチ", "リング", "ジャンク", "故障",
                   "画面割れ", "部品取り", "部品", "空き箱", "モックアップ",
                   "模型", "バンパー", "case", "スマホケース", "watch",
                   "view", "stream", "ear", "touch", "ロック", "赤ロム",
                   "利用制限", "simロック解除不可", "水没", "起動しない",
                   "電源入らない", "難あり", "訳あり")
OVERSEAS_WORDS = ("海外版", "韓国版", "グローバル版", "香港版", "台湾版",
                  "米国版", "dual sim", "dual-sim", "dualsim",
                  "シャッター音なし", "シャッター音無し", "sim2枚",
                  "esim+物理", "xq-", "xq－")
# 「ケース付き」本体をアクセサリ語で誤除外しないための前処理
BUNDLED_RE = re.compile(
    r"(ケース|カバー|フィルム|ガラスフィルム|充電器|ケーブル|ストラップ)"
    r"(付き|付|同梱|セット)")


def parse_furima_items(h):
    items = {}
    for im in re.finditer(
            r'\{"id":"(z\d+)","title":"((?:[^"\\]|\\.)*)","price":(\d+)',
            h):
        title = im.group(2)
        if "\\u" in title:
            title = re.sub(r"\\u([0-9a-fA-F]{4})",
                           lambda m: chr(int(m.group(1), 16)), title)
            title = title.replace('\\"', '"')
        items[im.group(1)] = (title, int(im.group(3)))
    return items


def query_name(key, storage):
    return ("%s %s" % (display_name(key), storage)).strip()


def title_model_storage(title, type_model=None):
    """フリマ出品タイトル → (model_key, storage_gb)。

    型番表記（SO-51D等）があれば型番→機種/容量の対応表で寄せる。
    """
    key = model_key(title)
    if key and not is_target_model(key):
        key = None
    tc = extract_type_code(title)
    gb = parse_storage_gb(title)
    if tc and type_model and tc in type_model:
        tkey, tgb = type_model[tc]
        if not key:
            key = tkey
        # 明記容量を優先する（同一型番に複数容量がある機種対策。
        # 例: XQ-CQ44 は楽天版128GB/国内版256GB）
        if key == tkey and tgb and not gb:
            return key, tgb
    if key and not gb:
        gb, _src = storage_gb_for(title, tc, key,
                                  carrier_of(title, tc))
        # carrier-table/model-single は本体タイトルでも有効。
        # ただし容量表記なし出品を単一容量機種へ寄せるのは正しい。
    return key, gb


def collect_furima(conn, today):
    guard = Guard("furima", deny_limit=3, err_limit=6, rate_limit=3)
    cards = conn.execute(
        "SELECT code, name, variant, card_code FROM cards").fetchall()
    groups = {}  # (model_key, storage_label) -> [code]
    type_model = {}
    for code, name, variant, card_code in cards:
        key = model_key(name)
        if not key:
            continue
        groups.setdefault((key, variant or ""), []).append(code)
        if card_code:
            gb = parse_storage_gb(variant)
            prev = type_model.get(card_code)
            if prev is None:
                type_model[card_code] = (key, gb)
            elif prev[0] == key and prev[1] is None and gb:
                type_model[card_code] = (key, gb)
            elif prev[0] == key and prev[1] and gb and prev[1] != gb:
                type_model[card_code] = (key, None)  # 複数容量型番
    group_keys = sorted(groups.keys())
    print("furima: %d groups" % len(group_keys), flush=True)
    all_items = {}
    queried = set()
    failed_queries = []
    aborted = None
    for key, storage in group_keys:
        q = query_name(key, storage)
        h = None
        try:
            h = guard.fetch(FURIMA_SEARCH + urllib.parse.quote(q))
        except AbortSource as e:
            aborted = str(e)
            break
        except urllib.error.HTTPError as e:
            if e.code == 429:
                print("furima: %r 429, backoff 40s" % q, flush=True)
                time.sleep(40)
                try:
                    h = guard.fetch(FURIMA_SEARCH + urllib.parse.quote(q))
                except AbortSource as e2:
                    aborted = str(e2)
                    break
                except Exception as e2:
                    print("furima: query %r FAILED %s" % (q, e2),
                          flush=True)
                    failed_queries.append(q)
            else:
                print("furima: query %r FAILED %s" % (q, e), flush=True)
                failed_queries.append(q)
        except Exception as e:
            print("furima: query %r FAILED %s" % (q, e), flush=True)
            failed_queries.append(q)
        if h is None:
            time.sleep(INTERVAL)
            continue
        queried.add((key, storage))
        found = parse_furima_items(h)
        for iid, tp in found.items():
            all_items[iid] = tp
        print("furima: %r -> %d items" % (q, len(found)), flush=True)
        time.sleep(INTERVAL)
    group_prices = {g: [] for g in group_keys}
    models_with_storage = {g[0] for g in group_keys if g[1]}
    excl = {"small_price": 0, "accessory": 0, "overseas": 0,
            "no_model": 0, "other_storage": 0, "ambiguous_storage": 0,
            "junk_outlier": 0}
    for _id, (title, price) in all_items.items():
        if price < 3000:
            excl["small_price"] += 1
            continue  # 本体ではあり得ない価格帯（小物・部品）を除外
        low = BUNDLED_RE.sub("", title).lower()
        # XQ-型番は国内SIMフリー版の正規型番なので海外除外にしない。
        # 海外版の明記がある場合だけ除外する。
        if any(w in low for w in OVERSEAS_WORDS if not w.startswith("xq")):
            excl["overseas"] += 1
            continue
        if any(w in low for w in ACCESSORY_WORDS):
            excl["accessory"] += 1
            continue
        tkey, tgb = title_model_storage(title, type_model)
        if not tkey:
            excl["no_model"] += 1
            continue
        owner = None
        if tgb is not None:
            g = (tkey, storage_label(tgb))
            if g in group_prices:
                owner = g
            elif tkey in models_with_storage:
                excl["other_storage"] += 1
                continue
            elif (tkey, "") in group_prices:
                owner = (tkey, "")
        else:
            specific = [g for g in group_keys if g[0] == tkey and g[1]]
            if (tkey, "") in group_prices and not specific:
                owner = (tkey, "")
            elif len(specific) == 1 and (tkey, "") not in group_prices:
                owner = specific[0]
            else:
                # 容量不明出品を複数容量機種へ寄せない（相場の汚染防止）
                excl["ambiguous_storage"] += 1
                continue
        if owner:
            group_prices[owner].append(price)
    stored_cards = 0
    empty_groups = []
    for g in group_keys:
        sel = sorted(group_prices[g])
        codes = groups[g]
        # ジャンク下限外れ値処理: 件数が十分あるグループで
        # 中央値の30%未満を下限外れ値として落とす（部品取り等）。
        if len(sel) >= 8:
            med0 = statistics.median(sel)
            kept = [p for p in sel if p >= max(3000, med0 * 0.3)]
            excl["junk_outlier"] += len(sel) - len(kept)
            sel = kept
        if not sel:
            if g in queried:
                empty_groups.append(query_name(g[0], g[1]))
                for code in codes:
                    conn.execute(
                        "INSERT OR REPLACE INTO furima_stats"
                        " (code, date, mean, median, count, min)"
                        " VALUES (?, ?, NULL, NULL, 0, NULL)",
                        (code, today))
                    conn.execute(
                        "DELETE FROM prices WHERE code=? AND source='furima'"
                        " AND date=?", (code, today))
            continue
        mean = round(statistics.mean(sel))
        median = int(statistics.median(sel))
        lowest = min(sel)
        for code in codes:
            conn.execute(
                "INSERT OR REPLACE INTO furima_stats"
                " (code, date, mean, median, count, min)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (code, today, mean, median, len(sel), lowest))
            if save_price_change_only(conn, code, "furima", today, median):
                stored_cards += 1
        print("furima: %s matched=%d median=%d -> %d cards"
              % (query_name(g[0], g[1]), len(sel), median, len(codes)),
              flush=True)
    conn.commit()
    note = ("groups=%d queried=%d empty=%d failed_queries=%d [%s] excl=%s"
            % (len(group_keys), len(queried), len(empty_groups),
               len(failed_queries), ",".join(failed_queries[:10]), excl))
    if aborted:
        note = "ABORTED %s / " % aborted + note
    record_run(conn, today, "furima", len(all_items), stored_cards, note)
    print("furima: items=%d stored_cards=%d empty=%d failed=%d excl=%s"
          % (len(all_items), stored_cards, len(empty_groups),
             len(failed_queries), excl), flush=True)


# ---------- 機種画像の自前配信 (selfhost_all, 2026-12-13) ----------
# カード系観測所の方式に準拠。複合キー同定: 保存名は JAN(code) で、
# JAN は機種名+型番(card_code)+キャリア+色/容量を一意に指す。
# 型番単独では扱わない。取得元 image_url はラクウル商品ブロックで
# 商品名と紐付けて保存されたものだけを使うが、実測で別機種の画像
# URL が混入していた (例 Xperia 1 VIII に 1 VII の画像) ため検証する:
#  - URL のファイル名 stem が自分の JAN (または JAN_枝番) なら一致。
#  - stem が別 JAN の場合は、その JAN の商品名から model_key() で
#    機種を同定し、自分の機種と一致する場合のみ採用 (キャリア違い等)。
#  - stem が DB に無い / 別機種の場合は載せず未取得に倒す。
#  - 同一画像が兄弟機種 (Pixel Pro/XL等) で共用されるのは出典の
#    正規仕様のため除外しない (件数のみ記録)。同定は上記stem検証。
# WebP quality=88・解像度維持 (巨大原画のみ長辺1200px上限)。
# 保存は assets/model-img/<JAN>.webp。DB の image_url は取得元として
# 残し、生成器が自前画像を優先・無ければ検証済み外部URLへ倒す。
# Actions では保存画像をその場で commit/push する (ワークフローの
# git add 対象外でも翌日消えないため。失敗しても収集は止めない)。

_MODEL_IMG_DIR = os.path.join(BASE, "assets", "model-img")
_GENERIC_MARKERS = ("coming-soon", "coming_soon", "noimage", "no-image",
                    "no_image", "placeholder")


def _ensure_pillow():
    try:
        from PIL import Image  # noqa: F401
        return True
    except ImportError:
        pass
    import subprocess
    try:
        subprocess.run([sys.executable, "-m", "pip", "install", "--quiet",
                        "pillow"], timeout=300, check=True)
        from PIL import Image  # noqa: F401
        return True
    except Exception as e:
        print("selfhost_all: Pillow unavailable (%s), skipped" % e,
              file=sys.stderr)
        return False


def _image_stem(url):
    fn = str(url or "").split("?")[0].rstrip("/").rsplit("/", 1)[-1]
    return fn.rsplit(".", 1)[0] if "." in fn else fn


def _validated_image_url(code, name, url, by_code):
    """取得元と機種が一致すると確認できた URL だけ返す。"""
    if not url or not str(url).startswith("http"):
        return None
    if any(m in str(url).lower() for m in _GENERIC_MARKERS):
        return None
    stem = _image_stem(url)
    if stem == code or stem.startswith(str(code) + "_"):
        return url
    src = by_code.get(stem)
    if src and model_key(src[1]) == model_key(name):
        return url
    return None


def _fetch_encode(task):
    code, name, url = task
    import hashlib
    import io
    try:
        req = urllib.request.Request(
            urllib.parse.quote(url, safe=":/?&=%#"),
            headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = resp.read()
    except Exception as e:
        return task, "unresolved", {"last": getattr(e, "code", None)
                                     or str(e)[:60]}
    try:
        from PIL import Image
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception:
        return task, "unresolved", {"last": "not-image"}
    w, h = im.size
    if w < 100 or h < 100 or not (0.4 <= w / h <= 2.5):
        return task, "unresolved", {"last": "bad-size %dx%d" % (w, h)}
    digest = hashlib.sha256(data).hexdigest()
    if im.format == "WEBP" and len(data) <= 130000:
        return task, "ok", {"data": data, "w": w, "h": h, "sha": digest}
    rgb = im.convert("RGB")
    if max(rgb.size) > 1200:
        r = 1200 / max(rgb.size)
        rgb = rgb.resize((int(rgb.width * r), int(rgb.height * r)),
                         Image.LANCZOS)
    buf = io.BytesIO()
    rgb.save(buf, "WEBP", quality=88, method=4)
    return task, "ok", {"data": buf.getvalue(), "w": w, "h": h,
                         "sha": digest}


def _git_commit_assets():
    if os.environ.get("GITHUB_ACTIONS") != "true":
        return
    if os.environ.get("SELFHOST_NO_GIT_COMMIT"):
        return
    import subprocess

    def run(*a):
        return subprocess.run(a, cwd=BASE, capture_output=True,
                              text=True, timeout=1800)
    try:
        run("git", "config", "user.name", "github-actions[bot]")
        run("git", "config", "user.email",
            "41898282+github-actions[bot]@users.noreply.github.com")
        run("git", "add", "assets/model-img")
        if run("git", "diff", "--cached", "--quiet").returncode == 0:
            return
        r = run("git", "commit", "-m", "selfhost model images (auto)")
        if r.returncode != 0:
            print("selfhost_all: git commit failed: %s"
                  % (r.stdout + r.stderr)[-500:], file=sys.stderr)
            return
        run("git", "pull", "--rebase", "origin", "main")
        r = run("git", "push", "origin", "HEAD:main")
        print("selfhost_all: git push assets rc=%d" % r.returncode,
              flush=True)
        if r.returncode != 0:
            print((r.stdout + r.stderr)[-500:], file=sys.stderr)
    except Exception as e:
        print("selfhost_all: git commit/push failed (%s)" % e,
              file=sys.stderr)


def selfhost_all(conn, today):
    if not _ensure_pillow():
        return 0
    rows = list(conn.execute(
        "SELECT code, name, image_url FROM cards ORDER BY code"))
    by_code = {r[0]: r for r in rows}
    tasks, kept, rejected = [], 0, []
    for code, name, url in rows:
        fn = os.path.join(_MODEL_IMG_DIR, str(code) + ".webp")
        if os.path.exists(fn) or os.path.exists(fn + ".b64"):
            kept += 1
            continue
        vurl = _validated_image_url(code, name, url, by_code)
        if not vurl:
            if url:
                rejected.append((code, name, url))
            continue
        tasks.append((code, name, vurl))
    print("selfhost_all: targets=%d kept=%d rejected=%d"
          % (len(tasks), kept, len(rejected)), flush=True)
    for code, name, url in rejected[:50]:
        print("selfhost_all: rejected(mismatch/unknown) %s %s %s"
              % (code, name, url), file=sys.stderr)
    os.makedirs(_MODEL_IMG_DIR, exist_ok=True)
    results, unresolved = [], []
    from concurrent.futures import ThreadPoolExecutor, as_completed
    workers = int(os.environ.get("SELFHOST_WORKERS") or 6)
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(_fetch_encode, t) for t in tasks]
        for fut in as_completed(futs):
            task, status, payload = fut.result()
            if status != "ok":
                unresolved.append((task[0], task[1], payload.get("last")))
            else:
                results.append((task, payload))
    # 同一バイト列が複数機種に跨る件数 (兄弟機種の共用は正規のため
    # 除外はしない。同定の根拠は stem 検証)
    hash_models = {}
    for (code, name, _url), payload in results:
        hash_models.setdefault(payload["sha"], set()).add(model_key(name))
    dup_hash = sum(1 for (code, name, _url), payload in results
                   if len(hash_models[payload["sha"]]) > 1)
    saved = 0
    for (code, name, _url), payload in results:
        path = os.path.join(_MODEL_IMG_DIR, str(code) + ".webp")
        with open(path, "wb") as f:
            f.write(payload["data"])
        saved += 1
    for code, name, why in unresolved[:50]:
        print("selfhost_all: unresolved %s %s (%s)" % (code, name, why),
              file=sys.stderr)
    note = ("saved=%d kept=%d unresolved=%d dup_hash=%d rejected=%d"
            % (saved, kept, len(unresolved), dup_hash, len(rejected)))
    try:
        conn.execute(
            """INSERT INTO runs (date, source, fetched, stored, note)
               VALUES (?, 'selfhost_all', ?, ?, ?)
               ON CONFLICT(date, source) DO UPDATE SET
                 fetched = excluded.fetched,
                 stored = excluded.stored, note = excluded.note""",
            (today, len(tasks), saved, note))
        conn.commit()
    except Exception:
        pass
    print("selfhost_all: " + note, flush=True)
    if saved:
        _git_commit_assets()
    return saved


def main():
    import sqlite3
    today = time.strftime("%Y-%m-%d")
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    if which in ("all", "master"):
        collect_master(conn, today)
    if which in ("all", "furima"):
        collect_furima(conn, today)
    if which in ("all", "sale"):
        # 販売出典追加（にこスマ／ラクマ／ヤフオク）。失敗しても本体は続行
        try:
            import collect_sale
            collect_sale.collect_sale(conn, today)
        except Exception as e:
            print("sale: FAILED %s" % e, flush=True)
    if which in ("all", "selfhost"):
        try:
            selfhost_all(conn, today)
        except Exception as e:
            print("selfhost_all: FAILED %s" % e, flush=True)
    n = conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]
    p = conn.execute(
        "SELECT COUNT(DISTINCT code) FROM prices").fetchone()[0]
    print("DB: cards=%d priced_cards=%d" % (n, p), flush=True)
    conn.close()


if __name__ == "__main__":
    main()
