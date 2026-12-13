#!/usr/bin/env python3
"""販売価格の出典追加（2026-12-11 社長指示「販売が圧倒的に弱い」）。

従来の販売出典は Yahoo!フリマ相場のみだったため、以下を追加する。
  nicosuma  にこスマ (www.nicosuma.com) 機種固定ページの在庫JSON
            （__NEXT_DATA__ collection.products。素の機種ページは
            robots許可、絞り込みパラメータは使わない）
  rakuma    楽天ラクマ (fril.jp) 検索SSR。クエリのみ・並び替えなし。
            SOLD OUT リボンの商品は除外する
  yahooauc  ヤフオク (auctions.yahoo.co.jp) 検索1ページ目の埋め込みJSON。
            即決価格または固定価格の出品だけを販売価格として使う
            （現在入札価格は落札価格ではないため使わない）

保存先は sale_stats（code, source, date, mean, median, count, min, url）。
在庫0・出品0のグループは行を作らない（表示は直近の記録＋記録日）。
各出典に Guard（403/429連続で打ち切り）を装備する。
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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import collect as C  # noqa: E402

INTERVAL = getattr(C, "INTERVAL", 1.2)
ACCESSORY_WORDS = getattr(C, "ACCESSORY_WORDS", ("ケース", "フィルム", "カバー"))

if not hasattr(C, "Guard"):
    # モトローラ collect.py には Guard が無いため同等品を補う
    import urllib.request as _ur

    class _AbortSource(Exception):
        pass

    class _Guard:
        def __init__(self, name, deny_limit=3, err_limit=5):
            self.name = name
            self.deny_limit = deny_limit
            self.err_limit = err_limit
            self.deny = 0
            self.err = 0

        def fetch(self, url, timeout=40):
            try:
                return C.fetch(url, timeout=timeout)
            except urllib.error.HTTPError as e:
                if e.code in (401, 403, 429):
                    self.deny += 1
                    if self.deny >= self.deny_limit:
                        raise _AbortSource(
                            "%s HTTP %d x%d" % (self.name, e.code, self.deny))
                raise
            except Exception:
                self.err += 1
                if self.err >= self.err_limit:
                    raise _AbortSource("%s errors x%d" % (self.name, self.err))
                raise

    C.AbortSource = _AbortSource
    C.Guard = _Guard

SCHEMA = """
CREATE TABLE IF NOT EXISTS sale_stats (
  code TEXT NOT NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  mean INTEGER,
  median INTEGER,
  count INTEGER NOT NULL,
  min INTEGER,
  url TEXT,
  PRIMARY KEY (code, source, date)
);
"""

SALE_SOURCES = {
    "nicosuma": ("にこスマ", "https://www.nicosuma.com/"),
    "rakuma": ("楽天ラクマ", "https://fril.jp/"),
    "yahooauc": ("ヤフオク（即決）", "https://auctions.yahoo.co.jp/"),
}


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def groups_of(conn):
    cards = conn.execute("SELECT code, name, variant FROM cards").fetchall()
    groups = {}
    unknown = []
    for code, name, variant in cards:
        key = C.model_key(name)
        if not key:
            unknown.append("%s:%s" % (code, name[:60]))
            continue
        groups.setdefault((key, variant or ""), []).append(code)
    if unknown:
        print("WARN sale: model_key unknown cards=%d [%s]"
              % (len(unknown), ";".join(unknown[:10])),
              file=sys.stderr, flush=True)
    return groups


def query_of(key, storage):
    if hasattr(C, "query_name"):
        return C.query_name(key, storage)
    return ("%s %s" % (key, storage)).strip()


def title_key_storage(title):
    if hasattr(C, "title_model_storage"):
        try:
            return C.title_model_storage(title)
        except TypeError:
            pass
    key = C.model_key(title)
    t = re.sub(r"[\s　]", "", title.lower())
    gb = None
    m = re.search(r"(\d+)(gb|tb)", t)
    if m:
        gb = int(m.group(1)) * (1024 if m.group(2) == "tb" else 1)
    return key, gb


def storage_gb(label):
    if hasattr(C, "parse_storage_gb"):
        return C.parse_storage_gb(label)
    m = re.search(r"(\d+)(gb|tb)", (label or "").lower())
    if not m:
        return None
    return int(m.group(1)) * (1024 if m.group(2) == "tb" else 1)


def assign(items, groups):
    """items: [(title, price)] -> ({(key,storage): [price]}, excl)

    除外理由を集計して返す（無言で捨てない・2026-12-13 PDCA）。
    """
    match_order = sorted(
        groups.keys(),
        key=lambda g: len(g[0].replace(" ", "")) + len(g[1]), reverse=True)
    out = {g: [] for g in groups}
    excl = {"small_price": 0, "accessory": 0, "junk": 0,
            "no_model": 0, "no_group": 0}
    for title, price in items:
        if price is None or price < 3000:
            excl["small_price"] += 1
            continue
        low = title.lower()
        if any(w in title or w in low for w in ACCESSORY_WORDS):
            excl["accessory"] += 1
            continue
        if any(w in title for w in ("ジャンク", "故障", "画面割れ", "部品取り",
                                     "空き箱", "モックアップ", "模型")):
            excl["junk"] += 1
            continue
        tkey, tgb = title_key_storage(title)
        if not tkey:
            excl["no_model"] += 1
            continue
        assigned = False
        for g in match_order:
            if g[0] != tkey:
                continue
            if g[1]:
                if tgb is None or storage_gb(g[1]) != tgb:
                    continue
            out[g].append(price)
            assigned = True
            break
        if not assigned:
            excl["no_group"] += 1
    return out, excl


def store(conn, today, source, group_prices, groups, url_of):
    stored = 0
    nonempty = 0
    for g, sel in group_prices.items():
        if not sel:
            continue
        nonempty += 1
        mean = round(statistics.mean(sel))
        median = int(statistics.median(sel))
        lowest = min(sel)
        for code in groups[g]:
            conn.execute(
                "INSERT OR REPLACE INTO sale_stats"
                " (code, source, date, mean, median, count, min, url)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (code, source, today, mean, median, len(sel), lowest,
                 url_of(g)))
            conn.execute(
                "INSERT OR REPLACE INTO prices"
                " (code, source, date, price, stock)"
                " VALUES (?, ?, ?, ?, NULL)",
                (code, "sale_" + source, today, median))
            stored += 1
    conn.commit()
    return stored, nonempty


def fetch_groups(guard, groups, url_of_query, parse_items):
    """グループごとに検索して全アイテムを集める（フリマと同方式）。"""
    all_items = {}
    failed = []
    aborted = None
    # クエリは機種単位（容量はタイトルから振り分ける）。グループ単位だと
    # クエリ数が容量分に膨らみ、出典への負荷と実行時間が増えるため。
    for key in sorted({g[0] for g in groups}):
        q = query_of(key, "")
        url = url_of_query(q)
        h = None
        try:
            h = guard.fetch(url)
        except C.AbortSource as e:
            aborted = str(e)
            break
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                aborted = "HTTP %d at %r" % (e.code, q)
                break
            failed.append(q)
        except Exception:
            failed.append(q)
        if h is not None:
            for iid, title, price in parse_items(h):
                all_items[iid] = (title, price)
        time.sleep(INTERVAL)
    return list(all_items.values()), failed, aborted


# ---------- 楽天ラクマ ----------
def parse_rakuma_items(h):
    sold_at = [m.start() for m in re.finditer(r"item-box__soldout_ribbon", h)]
    items = {}
    prev_end = 0
    for m in re.finditer(
            r'data-rat-item_name="([^"]+)"[^>]*data-rat-price="(\d+)"', h):
        title = html_mod.unescape(m.group(1))
        price = int(m.group(2))
        # 直前の商品名以降に SOLD OUT リボンがあれば売り切れ
        sold = any(prev_end < s < m.start() for s in sold_at)
        prev_end = m.end()
        if sold:
            continue
        items[(title, price)] = (title, price)
    return [(t + "|" + str(p), t, p) for t, p in items.values()]


def collect_rakuma(conn, today, groups):
    guard = C.Guard("rakuma", deny_limit=2, err_limit=5)
    items, failed, aborted = fetch_groups(
        guard, groups,
        lambda q: "https://fril.jp/s?query=" + urllib.parse.quote(q),
        parse_rakuma_items)
    gp, excl = assign(items, groups)
    stored, nonempty = store(
        conn, today, "rakuma", gp, groups,
        lambda g: "https://fril.jp/s?query="
        + urllib.parse.quote(query_of(g[0], g[1])))
    note = ("groups=%d nonempty=%d failed=%d excl=%s"
            % (len(groups), nonempty, len(failed), excl))
    if aborted:
        note = "ABORTED %s / " % aborted + note
    C.record_run(conn, today, "sale_rakuma", len(items), stored, note)
    print("rakuma: items=%d nonempty=%d stored_cards=%d %s"
          % (len(items), nonempty, stored, note), flush=True)


# ---------- ヤフオク ----------
def parse_yahooauc_items(h):
    m = re.search(
        r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',
        h, re.S)
    if not m:
        return []
    try:
        d = json.loads(m.group(1))
        lst = (d["props"]["pageProps"]["initialState"]["search"]["items"]
               ["listing"]["items"])
    except Exception:
        return []
    items = {}
    for it in lst:
        buy = it.get("buyNowPrice")
        if it.get("isFixedPrice"):
            price = it.get("price")
        elif buy:
            price = buy
        else:
            continue
        if not price:
            continue
        items[str(it.get("auctionId"))] = (it.get("title") or "", int(price))
    return [(i, t, p) for i, (t, p) in items.items()]


def collect_yahooauc(conn, today, groups):
    guard = C.Guard("yahooauc", deny_limit=2, err_limit=5)
    items, failed, aborted = fetch_groups(
        guard, groups,
        lambda q: "https://auctions.yahoo.co.jp/search/search?p="
        + urllib.parse.quote_plus(q),
        parse_yahooauc_items)
    gp, excl = assign(items, groups)
    stored, nonempty = store(
        conn, today, "yahooauc", gp, groups,
        lambda g: "https://auctions.yahoo.co.jp/search/search?p="
        + urllib.parse.quote_plus(query_of(g[0], g[1])))
    note = ("groups=%d nonempty=%d failed=%d excl=%s"
            % (len(groups), nonempty, len(failed), excl))
    if aborted:
        note = "ABORTED %s / " % aborted + note
    C.record_run(conn, today, "sale_yahooauc", len(items), stored, note)
    print("yahooauc: items=%d nonempty=%d stored_cards=%d %s"
          % (len(items), nonempty, stored, note), flush=True)


# ---------- にこスマ ----------
def _slug_norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def collect_nicosuma(conn, today, groups):
    guard = C.Guard("nicosuma", deny_limit=2, err_limit=5)
    # サイトマップから機種ページ一覧を取得（1回だけ）
    try:
        sm = guard.fetch("https://www.nicosuma.com/sitemap_collections.xml")
    except Exception as e:
        C.record_run(conn, today, "sale_nicosuma", 0, 0,
                     "ABORTED sitemap %s" % e)
        print("nicosuma: sitemap FAILED %s" % e, flush=True)
        return
    urls = re.findall(r"<loc>([^<]+)</loc>", sm)
    # /android/<brand>/<model> 形式の機種ページだけ（容量・グレード下層は除く）
    model_pages = {}
    for u in urls:
        m = re.match(r"https://www\.nicosuma\.com/android/[^/]+/([^/]+)$", u)
        if m:
            model_pages[_slug_norm(m.group(1))] = u
    # 対象機種キー -> ページURL
    keys = sorted({g[0] for g in groups})
    key_url = {}
    for key in keys:
        cand = _slug_norm(key)
        # galaxy/xperia/pixel/moto の接頭辞ゆれを吸収
        variants = {cand}
        for pre in ("google", "samsung", "sony", "motorola"):
            if cand.startswith(pre):
                variants.add(cand[len(pre):])
        for v in variants:
            if v in model_pages:
                key_url[key] = model_pages[v]
                break
    print("nicosuma: model pages=%d matched_keys=%d/%d"
          % (len(model_pages), len(key_url), len(keys)), flush=True)
    all_items = []
    failed = []
    aborted = None
    for key in sorted(key_url):
        try:
            h = guard.fetch(key_url[key])
        except C.AbortSource as e:
            aborted = str(e)
            break
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                aborted = "HTTP %d at %r" % (e.code, key)
                break
            failed.append(key)
            time.sleep(INTERVAL)
            continue
        except Exception:
            failed.append(key)
            time.sleep(INTERVAL)
            continue
        m = re.search(
            r'<script id="__NEXT_DATA__" type="application/json">'
            r"(.*?)</script>", h, re.S)
        if m:
            try:
                d = json.loads(m.group(1))
                prods = (d["props"]["pageProps"]["collection"]
                         .get("products") or [])
            except Exception:
                prods = []
            for p in prods:
                title = p.get("title") or ""
                price = p.get("price")
                if title and price:
                    all_items.append((title, int(price)))
        time.sleep(INTERVAL)
    gp, excl = assign(all_items, groups)
    stored, nonempty = store(
        conn, today, "nicosuma", gp, groups,
        lambda g: key_url.get(g[0], "https://www.nicosuma.com/"))
    note = ("keys=%d matched=%d nonempty=%d failed=%d excl=%s"
            % (len(keys), len(key_url), nonempty, len(failed), excl))
    if aborted:
        note = "ABORTED %s / " % aborted + note
    C.record_run(conn, today, "sale_nicosuma", len(all_items), stored, note)
    print("nicosuma: items=%d nonempty=%d stored_cards=%d %s"
          % (len(all_items), nonempty, stored, note), flush=True)


def collect_sale(conn, today, which="all"):
    ensure_schema(conn)
    groups = groups_of(conn)
    if which in ("all", "nicosuma"):
        collect_nicosuma(conn, today, groups)
    if which in ("all", "rakuma"):
        collect_rakuma(conn, today, groups)
    if which in ("all", "yahooauc"):
        collect_yahooauc(conn, today, groups)


def main():
    import sqlite3
    today = time.strftime("%Y-%m-%d")
    conn = sqlite3.connect(C.DB_PATH)
    conn.executescript(C.SCHEMA)
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    collect_sale(conn, today, which)
    conn.close()


if __name__ == "__main__":
    main()
