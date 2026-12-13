#!/usr/bin/env python3
"""Xperia観測所：買取専門店6社からの買取価格収集（フェーズ1）。

出典（2026-12-10 実測、research-sources.md 参照）:
  guestmobile ゲストモバイル (guestmobile.jp)
              キャリア別価格表7ページの SONY/Xperia セクション。
              SIMフリー表はJAN列挙式、他は型番/機種名照合。
              未使用品/中古品の2価格。
  keitaispace 携帯空間 (keitaispace.co.jp)
              サイト内検索 product/?kw=Xperia。未開封価格＋中古上限。
              一部JAN明記、他は型番/機種名＋容量＋キャリア照合。
  twinkle     トゥインクルモバイル (twinkle-mobile.com)
              Xperiaカテゴリ(0/41/46)。JAN明記・未開封品価格のみ（薄い）。
  mobileone   ドラゴンモバイル (mobileone.co.jp)
              サイト内検索 words=Xperia（ページングあり）。
              JAN欄は型番のため型番＋機種名＋キャリア照合。新品/中古。
  linxas      リンクサス買取 (linx-as.co.jp)
              ブランドページ＋シリーズ別サブページ。新品単一値＋
              中古レンジ（上限採用）。機種名＋容量＋版で照合。
              mineo版・海外版は除外。キャリアを落とした集約はしない。
  rudeya      買取ルデヤ (kaitori-rudeya.com)
              SONYカテゴリ(248)。個別ページにJANと買取価格。
              価格0（未設定）は除外。
  rakuen      買取楽園は取得方式未確定のため見送り（STATUS参照）。
              明示指定時のみ runs に見送り理由を記録する。

価格の保存先は prices テーブル。状態の区別は source 名で分ける:
  {shop}        新品/未開封/未使用の上限買取価格
  {shop}_used   中古の上限買取価格
記録は change-only（直近価格と同額なら行を作らない）。
価格0・50万円超はガードで除外し、件数を runs の note に監査記録する。

各出典には打ち切りガード（Guard）を標準装備する。401/403・429・
例外が連続したらその出典を打ち切り、runs に ABORTED を記録して
他出典を続行する。既存の価格行は消さないため、前回データで
生成継続できる。
"""
import html as html_mod
import os
import re
import sqlite3
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from collect import (AbortSource, Guard, INTERVAL, carrier_of,  # noqa: E402
                     extract_type_code, is_target_model, model_key,
                     parse_storage_gb, record_run as _record_run,
                     save_price_change_only, storage_gb_for)
import db_io  # noqa: E402

TODAY = time.strftime("%Y-%m-%d")

# ---------- 未照合の監査記録（2026-12-13 型番パース失敗PDCA） ----------
# JAN/機種名がマスターに当たらなかった商品を無言で捨てず、出典ごとの
# runs note に件数と実例（JAN・商品名）を残す。
_AUDIT_MATCHER = [None]


def _set_audit_matcher(mt):
    _AUDIT_MATCHER[0] = mt


def record_run(conn, today, source, fetched, stored, note=""):
    mt = _AUDIT_MATCHER[0]
    if mt is not None:
        note = note + mt.unmatched_note()
    return _record_run(conn, today, source, fetched, stored, note)

OVERSEAS_RE = re.compile(
    r"グローバル版|海外版|韓国版|香港版|台湾版|米国版|dual[-\s]?sim"
    r"|mineo", re.I)


def unescape(s):
    return html_mod.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def yen(s):
    m = re.search(r"([0-9,]+)", s or "")
    v = int(m.group(1).replace(",", "")) if m else None
    return v if v else None  # 価格0は未掲載として除外


def norm_jan(j):
    return (j or "").strip().lstrip("0")


# ---------- 照合ヘルパ ----------
class Matcher:
    """JAN直接照合を優先し、次に型番、最後に機種名＋容量＋キャリア。

    マスター側は容量表記が無い JAN が多い（524件中303件）。
    容量指定の照合では、容量一致の候補が無くても「容量不明の候補」
    だけが残り、かつ同機種・同キャリアで既知の容量が指定容量と
    矛盾しない場合に限り容量不明候補へ割り当てる。既知容量が
    複数ある機種の容量不明 JAN には割り当てない（誤対応防止）。
    """

    def __init__(self, conn):
        self.reset_audit()
        self.by_jan = {}
        self.key_by_code = {}
        self.cards = []
        for code, name, card_code, part, variant in conn.execute(
                "SELECT code, name, card_code, part, variant FROM cards"):
            self.by_jan[norm_jan(code)] = code
            self.key_by_code[code] = model_key(name)
            self.cards.append({
                "code": code, "name": name, "type": card_code or "",
                "part": part or "", "variant": variant or "",
                "key": model_key(name)})

    def reset_audit(self):
        self._unmatched_jans = set()
        self._unmatched_names = set()
        self._ambiguous_names = set()

    def unmatched_note(self):
        note = (" unmatched_jan=%d [%s] unmatched_name=%d [%s] "
                "ambiguous_name=%d [%s]"
                % (len(self._unmatched_jans),
                   ",".join(sorted(self._unmatched_jans)[:20]),
                   len(self._unmatched_names),
                   ";".join(sorted(self._unmatched_names)[:10]),
                   len(self._ambiguous_names),
                   ";".join(sorted(self._ambiguous_names)[:10])))
        if self._unmatched_jans or self._unmatched_names:
            print("WARN unmatched:%s" % note, file=sys.stderr, flush=True)
        self.reset_audit()
        return note

    def jan(self, jan, audit=True):
        code = self.by_jan.get(norm_jan(jan))
        if not code and audit:
            self._unmatched_jans.add(str(jan))
        return code

    def _storage_filter(self, cands, storage_gb):
        """(codes, ambiguous)。容量で候補を絞る。"""
        if storage_gb:
            exact = [c for c in cands
                     if parse_storage_gb(c["variant"]) == storage_gb]
            if exact:
                return [c["code"] for c in exact], False
            unknown = [c for c in cands if not c["variant"]]
            known = {c["variant"] for c in cands if c["variant"]}
            if unknown and not known:
                return [c["code"] for c in unknown], False
            if unknown and known:
                # 既知容量と矛盾する指定容量 → 容量不明へは付けない
                return [], True
            return [], False
        known = {c["variant"] for c in cands if c["variant"]}
        if len(known) > 1:
            return [], True
        return [c["code"] for c in cands], False

    def by_type(self, type_code, storage_gb=None):
        if not type_code:
            return [], False
        cands = [c for c in self.cards if c["type"] == type_code.upper()]
        if not cands:
            return [], False
        return self._storage_filter(cands, storage_gb)

    def by_name(self, shop_name, *args, **kwargs):
        codes, amb = self._by_name(shop_name, *args, **kwargs)
        if amb:
            self._ambiguous_names.add(str(shop_name)[:80])
        elif not codes:
            self._unmatched_names.add(str(shop_name)[:80])
        return codes, amb

    def _by_name(self, shop_name, carrier=None, storage_gb=None):
        key = model_key(shop_name)
        if not key or not is_target_model(key):
            return [], False
        # 型番が商品名にあれば型番照合を優先（容量も併せて絞る）
        tc = extract_type_code(shop_name)
        if tc:
            codes, amb = self.by_type(tc, storage_gb)
            if codes or amb:
                # 型番候補の機種が名前と食い違う場合は使わない
                if codes:
                    keys = {c["key"] for c in self.cards
                            if c["code"] in set(codes)}
                    if keys and key not in keys:
                        return [], True
                return codes, amb
        cands = [c for c in self.cards if c["key"] == key]
        if carrier:
            exact = [c for c in cands if c["part"] == carrier]
            if exact:
                cands = exact
            else:
                unknown = [c for c in cands if not c["part"]]
                if unknown:
                    cands = unknown
                else:
                    return [], False
        return self._storage_filter(cands, storage_gb)


def storage_of(name):
    return parse_storage_gb((name or "").upper())


def shop_storage(text):
    """店表記から容量GB。明記が無ければ型番/キャリア対応表で補う。"""
    gb = storage_of(text)
    if gb:
        return gb
    key = model_key(text)
    if key:
        gb, _src = storage_gb_for(text, extract_type_code(text), key,
                                  shop_carrier(text) or "")
    return gb


def shop_carrier(name):
    """買取店の版表記（docomo版SIMフリー/国内版等）→ part。

    「docomo版SIMフリー」のようにキャリア版＋SIMフリーが併記される
    店が多いため、キャリア版表記を SIMフリー より先に判定する
    （carrier_of がその順序で判定する）。キャリアを落とした
    集約はしない。
    """
    n = name or ""
    if re.search(r"全キャリア", n):
        return None
    if re.search(r"量販版|国内版", n):
        return "SIMフリー"
    c = carrier_of(n)
    return c or None


MAX_BUY_PRICE = 500000  # 店側の桁ミス（例: 2,100,500円）を弾く上限
AUDIT = {}  # source -> {"over_cap": n, "zero": n, "unchanged": n}


def save_prices(conn, rows, source):
    """change-only で保存し、実際に書いた行数を返す。"""
    audit = AUDIT.setdefault(source, {"over_cap": 0, "zero": 0,
                                      "unchanged": 0})
    seen = {}
    for code, price in rows:
        if not code:
            continue
        if not price or price <= 0:
            audit["zero"] += 1
            continue
        if price > MAX_BUY_PRICE:
            audit["over_cap"] += 1
            print("%s: price %d over cap, skipped (code=%s)"
                  % (source, price, code), flush=True)
            continue
        # 同一JANに複数行が当たった場合は最高値（上限買取）を残す
        if code not in seen or price > seen[code]:
            seen[code] = price
    n = 0
    for code, price in seen.items():
        if save_price_change_only(conn, code, source, TODAY, price):
            n += 1
        else:
            audit["unchanged"] += 1
    conn.commit()
    return n


def audit_note(source):
    a = AUDIT.get(source, {})
    parts = ["%s=%d" % (k, v) for k, v in a.items() if v]
    return (" 監査[" + ",".join(parts) + "]") if parts else ""


# ---------- ゲストモバイル ----------
GUEST_PAGES = [
    "https://www.guestmobile.jp/simフリー買取価格/",
    "https://www.guestmobile.jp/simフリー買取価格旧機種/",
    "https://www.guestmobile.jp/au買取価格/",
    "https://www.guestmobile.jp/au-uq買取価格旧機種/",
    "https://www.guestmobile.jp/docomo買取価格/",
    "https://www.guestmobile.jp/nttdocomo買取価格旧機種/",
    "https://www.guestmobile.jp/sb買取価格/",
]


def collect_guestmobile(conn, mt):
    guard = Guard("guestmobile")
    pages = [urllib.parse.quote(u, safe=":/") for u in GUEST_PAGES]
    new_rows, used_rows = [], []
    fetched = amb = 0
    jan_mismatch = []
    for url in pages:
        h = guard.fetch(url)
        time.sleep(INTERVAL)
        secs = re.split(r'<th[^>]*colspan="2"[^>]*>', h)
        for sec in secs:
            head = unescape(sec[:200])
            if not re.search(r"sony|xperia", head, re.I):
                continue
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", sec, re.S):
                cells = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
                if len(cells) < 4:
                    continue
                name = unescape(cells[0])
                detail = unescape(cells[1])
                if OVERSEAS_RE.search(name + detail):
                    continue
                newp = yen(unescape(cells[2]))
                usedp = yen(unescape(cells[3]))
                if not newp and not usedp:
                    continue
                key = model_key(name)
                if not key or not is_target_model(key):
                    continue  # View等の非スマホ・対象外機種
                fetched += 1
                codes = []
                jans = re.findall(r"(\d{12,13})", detail)
                for jan in jans:
                    code = mt.jan(jan)
                    # JANの機種と行の機種名が食い違う行は使わない
                    # （店側のJAN誤記対策。例: View行のJAN流用）
                    if code and mt.key_by_code.get(code) == key:
                        codes.append(code)
                    elif code:
                        jan_mismatch.append((name, jan))
                if not codes:
                    # 旧機種ページ: 型番＋容量＋機種名で照合
                    text = name + " " + detail
                    codes, is_amb = mt.by_name(
                        text, carrier=shop_carrier(text),
                        storage_gb=shop_storage(text))
                    if is_amb:
                        amb += 1
                        continue
                for code in codes:
                    if newp:
                        new_rows.append((code, newp))
                    if usedp:
                        used_rows.append((code, usedp))
    stored = save_prices(conn, new_rows, "guestmobile")
    stored += save_prices(conn, used_rows, "guestmobile_used")
    record_run(conn, TODAY, "guestmobile", fetched, stored,
               "SONY/Xperiaセクション。JAN直接照合優先（機種不一致JAN"
               " %d件除外）、他は型番/機種名照合。未使用品/中古品。"
               "対象ページ %d件・曖昧 %d件%s"
               % (len(jan_mismatch), len(pages), amb,
                  audit_note("guestmobile")
                  + audit_note("guestmobile_used")))
    return fetched, stored


# ---------- 携帯空間 ----------
def collect_keitaispace(conn, mt):
    guard = Guard("keitaispace")
    new_rows, used_rows = [], []
    fetched = amb = seen_cards = 0
    seen_names = set()
    for page in range(1, 21):
        url = ("https://www.keitaispace.co.jp/product/?kw=Xperia&p=%d"
               % page)
        try:
            h = guard.fetch(url)
        except AbortSource:
            raise
        except Exception as e:
            print("keitaispace: page %d FAILED %s" % (page, e), flush=True)
            break
        time.sleep(INTERVAL)
        page_new = 0
        for m in re.finditer(
                r'<div class="product-card">(.*?)<div class="product-actions">',
                h, re.S):
            seg = m.group(1)
            nm = re.search(r'product-name">(.*?)</div>', seg, re.S)
            if not nm:
                continue
            name = unescape(nm.group(1))
            if name in seen_names:
                continue
            seen_names.add(name)
            page_new += 1
            seen_cards += 1
            key = model_key(name)
            if not key or not is_target_model(key) \
                    or OVERSEAS_RE.search(name):
                continue
            fetched += 1
            codes, is_amb = [], False
            for jan in re.findall(r"(\d{13})", name):
                code = mt.jan(jan)
                if code and mt.key_by_code.get(code) == key:
                    codes = [code]
                    break
            if not codes:
                codes, is_amb = mt.by_name(
                    name, carrier=shop_carrier(name),
                    storage_gb=shop_storage(name))
            if is_amb:
                amb += 1
                continue
            if not codes:
                continue
            newm = re.search(
                r'price_pro_news">.*?<span[^>]*>([0-9,]+)円', seg, re.S)
            usedm = re.search(
                r'price_pro_old">.*?<span[^>]*>～?([0-9,]+)円', seg, re.S)
            for code in codes:
                if newm and yen(newm.group(1)):
                    new_rows.append((code, yen(newm.group(1))))
                if usedm and yen(usedm.group(1)):
                    used_rows.append((code, yen(usedm.group(1))))
        print("keitaispace: page %d new=%d" % (page, page_new), flush=True)
        if page_new == 0:
            break
    stored = save_prices(conn, new_rows, "keitaispace")
    stored += save_prices(conn, used_rows, "keitaispace_used")
    record_run(conn, TODAY, "keitaispace", fetched, stored,
               "検索kw=Xperia 全%dカード中スマホ%d件。JAN直接優先・"
               "型番/機種名+容量+キャリア照合。曖昧 %d件は除外%s"
               % (seen_cards, fetched, amb,
                  audit_note("keitaispace")
                  + audit_note("keitaispace_used")))
    return fetched, stored


# ---------- トゥインクルモバイル ----------
def collect_twinkle(conn, mt):
    guard = Guard("twinkle")
    base = ("https://twinkle-mobile.com/shop/products/category/0/41/46"
            "?page=%d&pageSize=24")
    rows, fetched, seen = [], 0, set()
    for page in range(1, 8):
        h = guard.fetch(base % page)
        time.sleep(INTERVAL)
        page_rows = 0
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", h, re.S):
            jm = re.search(r">(\d{13})</div>", tr)
            pm = re.search(r"font-bold[^>]*>([0-9,]+)<!-- -->円", tr)
            if jm and pm:
                jan = jm.group(1)
                if jan in seen:
                    continue
                seen.add(jan)
                page_rows += 1
                code = mt.jan(jan)
                if code and yen(pm.group(1)):
                    rows.append((code, yen(pm.group(1))))
        fetched += page_rows
        if page_rows == 0:
            break
    stored = save_prices(conn, rows, "twinkle")
    record_run(conn, TODAY, "twinkle", fetched, stored,
               "カテゴリ0/41/46。JAN直接照合。新品(未開封品)買取価格"
               + audit_note("twinkle"))
    return fetched, stored


# ---------- ドラゴンモバイル ----------
MOBILEONE_WORDS = ["Xperia"]


def collect_mobileone(conn, mt):
    guard = Guard("mobileone")
    new_rows, used_rows = [], []
    fetched = amb = 0
    seen = set()
    pat = re.compile(
        r'<div class="splist">\s*JAN: ([^<]+)</div>\s*'
        r'<div class="splist1">\s*([^<]+)</div>.*?'
        r'新品</font>\s*¥([0-9,]+).*?中古</font>\s*¥([0-9,]+)', re.S)
    for word in MOBILEONE_WORDS:
     for page in range(1, 11):
        h = guard.fetch(
            "https://mobileone.co.jp/sell.html?cat1=140&words=%s&page=%d"
            % (urllib.parse.quote(word), page))
        time.sleep(INTERVAL)
        page_new = 0
        for m in pat.finditer(h):
            jan_kw = re.sub(r"\s+", "", m.group(1))
            name = re.sub(r"\s+", " ", m.group(2)).strip()
            newp, usedp = yen(m.group(3)), yen(m.group(4))
            key = (jan_kw, name, newp, usedp)
            if key in seen:
                continue
            seen.add(key)
            page_new += 1
            mk = model_key(name)
            if not mk or not is_target_model(mk) \
                    or OVERSEAS_RE.search(name):
                continue
            fetched += 1
            codes = []
            if re.fullmatch(r"\d{12,13}", jan_kw) and mt.jan(jan_kw, audit=False):
                codes = [mt.jan(jan_kw)]
            else:
                # JAN欄に型番が入っている商品が多い
                text = name + " " + jan_kw
                codes, is_amb = mt.by_name(
                    text, carrier=shop_carrier(text),
                    storage_gb=shop_storage(text))
                if is_amb:
                    amb += 1
                    continue
            for code in codes:
                if newp:
                    new_rows.append((code, newp))
                if usedp:
                    used_rows.append((code, usedp))
        print("mobileone: page %d new=%d" % (page, page_new),
              flush=True)
        if page_new == 0:
            break
    stored = save_prices(conn, new_rows, "mobileone")
    stored += save_prices(conn, used_rows, "mobileone_used")
    record_run(conn, TODAY, "mobileone", fetched, stored,
               "サイト内検索words=Xperia（ページング）。JAN優先・"
               "型番+容量+キャリア照合。価格0除外。曖昧 %d件%s"
               % (amb, audit_note("mobileone")
                  + audit_note("mobileone_used")))
    return fetched, stored


# ---------- リンクサス買取 ----------
LINXAS_BRAND = "https://linx-as.co.jp/services/brand/xperia"


def collect_linxas(conn, mt):
    guard = Guard("linxas")
    brand = guard.fetch(LINXAS_BRAND)
    time.sleep(INTERVAL)
    subs = sorted(set(re.findall(
        r'href="(?:https://linx-as\.co\.jp)?(/services/brand/xperia/'
        r'[a-z0-9_-]+)"', brand)))
    pages = [LINXAS_BRAND] + ["https://linx-as.co.jp" + s for s in subs]
    print("linxas: %d pages" % len(pages), flush=True)
    new_rows, used_rows = [], []
    fetched = amb = skip = 0
    seen_types = set()
    for url in pages:
        h = brand if url == LINXAS_BRAND else None
        if h is None:
            try:
                h = guard.fetch(url)
            except AbortSource:
                raise
            except Exception as e:
                print("linxas: %s FAILED %s" % (url, e), flush=True)
                continue
            time.sleep(INTERVAL)
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", h, re.S):
            tm = re.search(r'class="type">(.*?)</div>', tr, re.S)
            if not tm:
                continue
            typ = unescape(tm.group(1))
            sm = re.search(r'class="store">(.*?)</div>', tr, re.S)
            store = unescape(sm.group(1)) if sm else ""
            newm = re.search(r'semantic-new-price-cell.*?class="big">'
                             r"([0-9,]+)", tr, re.S)
            oldm = re.search(r'semantic-old-price-cell(.*?)</td>', tr, re.S)
            key = (store, typ)
            if key in seen_types:
                continue
            seen_types.add(key)
            fetched += 1
            if OVERSEAS_RE.search(typ):
                skip += 1
                continue
            mk = model_key(typ)
            if not mk or not is_target_model(mk):
                skip += 1
                continue
            carrier = shop_carrier(typ)
            if "全キャリア" in store:
                carrier = None
            codes, is_amb = mt.by_name(
                typ, carrier=carrier, storage_gb=shop_storage(typ))
            if is_amb:
                amb += 1
                continue
            if not codes:
                continue
            nums = []
            if newm and yen(newm.group(1)):
                nums.append(yen(newm.group(1)))
            if oldm:
                old_txt = unescape(oldm.group(1)).split("ジャンク")[0]
                nums += [int(x.replace(",", "")) for x in
                         re.findall(r"([0-9,]+)\s*円", old_txt)
                         if int(x.replace(",", "")) > 0]
            if not nums:
                continue
            for code in codes:
                new_rows.append((code, nums[0]))
                if len(nums) > 1:
                    used_rows.append((code, max(nums[1:])))
    stored = save_prices(conn, new_rows, "linxas")
    stored += save_prices(conn, used_rows, "linxas_used")
    record_run(conn, TODAY, "linxas", fetched, stored,
               "ブランド+サブページ%d件。機種名+容量+版で照合"
               "（キャリア保持）。曖昧 %d件・対象外(mineo/海外版等) "
               "%d件を除外%s"
               % (len(pages), amb, skip,
                  audit_note("linxas") + audit_note("linxas_used")))
    return fetched, stored


# ---------- 買取楽園（見送り） ----------
def collect_rakuen(conn, mt):
    """買取楽園は取得方式未確定のため見送り。

    2026-12-10調査＋2026-12-11再実測: サイト内検索は商品タイトル
    0件、WP REST検索は空、推測カテゴリURLはフォールバック同一長
    ページが返り実カテゴリと判別できない。方式が確定したら実装する。
    """
    record_run(conn, TODAY, "rakuen", 0, 0,
               "SKIPPED 取得方式未確定（検索0件・WP REST空・"
               "推測カテゴリはフォールバック）")
    return 0, 0


# ---------- 買取ルデヤ ----------
RUDEYA_CAT = 248  # SONY


def collect_rudeya(conn, mt):
    guard = Guard("rudeya")
    rows, fetched, zero = [], 0, 0
    ids = []
    for page in range(1, 11):
        url = ("https://kaitori-rudeya.com/category/detail/%d" % RUDEYA_CAT
               if page == 1 else
               "https://kaitori-rudeya.com/category/detail/%d?page=%d"
               % (RUDEYA_CAT, page))
        h = guard.fetch(url)
        time.sleep(INTERVAL)
        found = re.findall(r"/product/item/(\d+)", h)
        new_ids = [i for i in dict.fromkeys(found) if i not in ids]
        if not new_ids:
            break
        ids += new_ids
    for iid in ids:
        h = guard.fetch("https://kaitori-rudeya.com/product/item/%s" % iid)
        time.sleep(INTERVAL)
        fetched += 1
        jm = re.search(r"JANコード\D{0,30}(\d{12,13})", unescape(h))
        pm = None
        lm = re.search(r'product-price-label">買取価格', h)
        if lm:
            pm = re.search(r"¥\s*([0-9,]+)",
                           unescape(h[lm.start():lm.start() + 800]))
        if not jm or not pm:
            continue
        price = yen(pm.group(1))
        if not price:
            zero += 1
            continue
        code = mt.jan(jm.group(1))
        if code:
            rows.append((code, price))
    stored = save_prices(conn, rows, "rudeya")
    record_run(conn, TODAY, "rudeya", fetched, stored,
               "SONYカテゴリ248。JAN直接照合。価格0(未設定) %d件は除外%s"
               % (zero, audit_note("rudeya")))
    return fetched, stored


COLLECTORS = [
    ("guestmobile", collect_guestmobile),
    ("keitaispace", collect_keitaispace),
    ("twinkle", collect_twinkle),
    ("mobileone", collect_mobileone),
    ("linxas", collect_linxas),
    ("rudeya", collect_rudeya),
    # rakuen は取得方式未確定のため既定では回さない（明示指定時のみ）
    ("rakuen", collect_rakuen),
]
DEFAULT_TARGETS = [n for n, _ in COLLECTORS if n != "rakuen"]


def main():
    targets = sys.argv[1:] or DEFAULT_TARGETS
    conn = sqlite3.connect(db_io.DB_PATH)
    mt = Matcher(conn)
    _set_audit_matcher(mt)
    print("matcher: %d cards" % len(mt.cards), flush=True)
    for name, fn in COLLECTORS:
        if name not in targets:
            continue
        mt.reset_audit()
        try:
            fetched, stored = fn(conn, mt)
            print("%s: fetched=%d stored=%d" % (name, fetched, stored),
                  flush=True)
        except AbortSource as e:
            print("%s: ABORTED %s" % (name, e), flush=True)
            record_run(conn, TODAY, name, 0, 0, "ABORTED: %s" % e)
        except Exception as e:
            print("%s: ERROR %r" % (name, e), flush=True)
            record_run(conn, TODAY, name, 0, 0, "ERROR: %r" % e)
    conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
