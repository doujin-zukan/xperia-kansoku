// Xperia買取＆販売価格観測所 静的生成器
// Galaxy観測所 generate_site.mjs（最新標準仕様）を流用しXperia適応したもの。
// 構成は applesama.com の TTP 仕様（ttp-applesama.md）に準拠し、
// 実装の流儀は既存トレカ観測所（シャドバ等）と同型の自前実装。
// 文言・デザインは自作。
// 入力: data/kansoku.db / data/release_dates.json
// 出力: site-build/dist/
import { DatabaseSync} from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath} from "node:url";
import { createHash} from "node:crypto";
import { CPU_SPECS } from "./cpu_specs.mjs";

const BASE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(BASE, "site-build", "dist");
const SITE = "Xperia買取＆販売価格観測所";
const ORIGIN = "https://xperia.kurousagi-investor.com";
const INDEXNOW_KEY = "76c5462cc0aa98c651c1b4c5838c818a"; // IndexNow（Bing系への即時通知）用キー。<key>.txt として公開配信する前提の値で秘密情報ではない。

// AdSense差し込み口: 既定値はユニット「rabuka-top」（ラブカと共用）。
// 環境変数 ADSENSE_CODE（head内）/ ADSENSE_SLOT_HTML（main冒頭）で
// 上書き可能。"none" で無効化できる。
const DEFAULT_ADSENSE_CODE =
  `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9549524315892885" crossorigin="anonymous"></script>`;
const DEFAULT_ADSENSE_SLOT_HTML =
  `<!-- rabuka-top -->\n<ins class="adsbygoogle" style="display:block" data-ad-client="ca-pub-9549524315892885" data-ad-slot="9533069498" data-ad-format="auto" data-full-width-responsive="true"></ins>\n<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>`;
function adsenseEnv(name, fallback) {
const v = process.env[name];
if (v === "none") return "";
return v || fallback;
}
const ADSENSE_CODE = adsenseEnv("ADSENSE_CODE", DEFAULT_ADSENSE_CODE);
const ADSENSE_SLOT_HTML =
  adsenseEnv("ADSENSE_SLOT_HTML", DEFAULT_ADSENSE_SLOT_HTML);

// 広告枠3枠化（2026-12-11 社長指示）: main冒頭に加え、コンテンツ中盤と
// ページ下部にも同じユニットを置く。追従型は使わない（ページ内固定枠のみ）。
function adSlotDiv(pos) {
  if (!ADSENSE_SLOT_HTML) return "";
  const html = ADSENSE_SLOT_HTML.replace(/<!--[^>]*-->/, `<!-- observatory-${pos} -->`);
  return `<div class="ad-slot ad-slot-${pos}">${html}</div>\n`;
}
function bodyWithMidAd(body) {
  if (!ADSENSE_SLOT_HTML) return body;
  const scriptRanges = [...body.matchAll(/<script[\s>][\s\S]*?<\/script>/g)]
    .map((m) => [m.index, m.index + m[0].length]);
  const idx = [...body.matchAll(/<h2[\s>]/g)].map((m) => m.index)
    .filter((i) => !scriptRanges.some(([a, b]) => i >= a && i < b));
  if (idx.length < 2) return body;
  const target = body.length * 0.45;
  let pick = idx[1];
  for (const i of idx.slice(1)) {
    if (Math.abs(i - target) < Math.abs(pick - target)) pick = i;
  }
  return body.slice(0, pick) + adSlotDiv("mid") + body.slice(pick);
}



// ---------- 販売出典（2026-12-11 社長指示で追加） ----------
const SALE_SOURCES = [
  { key: "furima", name: "Yahoo!フリマ", url: "https://paypayfleamarket.yahoo.co.jp/" },
  { key: "nicosuma", name: "にこスマ", url: "https://www.nicosuma.com/" },
  { key: "rakuma", name: "楽天ラクマ", url: "https://fril.jp/" },
  { key: "yahooauc", name: "ヤフオク（即決）", url: "https://auctions.yahoo.co.jp/" },
];

// ---------- 買取業者 ----------
// prices.source は {key}=新品/未開封/未使用の上限、{key}_used=中古の上限。
// source名はフェーズ1 collect_buy.py と整合させる想定（モトローラ/Pixelと同名）。
// 表示名マップはここが正。DBに未知のsourceがあっても落ちず、後段で
// 動的に業者として追加する（価格を黙って落とさないため）。
const SHOPS = [
{ key: "guestmobile", name: "ゲストモバイル", url: "https://guestmobile.jp/"},
{ key: "keitaispace", name: "携帯空間", url: "https://www.keitaispace.co.jp/"},
{ key: "mobileone", name: "ドラゴンモバイル", url: "https://mobileone.co.jp/"},
{ key: "linxas", name: "リンクサス", url: "https://linx-as.co.jp/"},
{ key: "rudeya", name: "買取ルデヤ", url: "https://kaitori-rudeya.com/"},
{ key: "twinkle", name: "トゥインクルモバイル", url: "https://twinkle-mobile.com/"},
];
const SHOP_BY_KEY = new Map(SHOPS.map((s) => [s.key, s]));
const CONDS = [
{ key: "new", label: "新品・未開封・未使用"},
{ key: "used", label: "中古"},
];

// ---------- データ読み込み ----------
const db = new DatabaseSync(path.join(BASE, "data", "kansoku.db"),
{ readOnly: true});
// 表が未作成のDB（フェーズ1構築途中）でも生成が落ちないよう空配列で受ける
function tableRows(sql) {
try { return db.prepare(sql).all();} catch (e) { return [];}
}
const cards = tableRows("SELECT * FROM cards ORDER BY code");
const priceRows = tableRows(
"SELECT * FROM prices ORDER BY code, source, date");
const furimaRows = tableRows(
"SELECT * FROM furima_stats ORDER BY code, date");
let saleRows = [];
try {
  saleRows = db.prepare("SELECT * FROM sale_stats ORDER BY code, source, date").all();
} catch (e) { saleRows = []; }
const runs = tableRows("SELECT * FROM runs ORDER BY date");
// DBに表示名マップ未登録のsourceがあっても落ちない・価格を落とさない。
// 未知sourceは業者として動的追加し、表示名はsource名そのまま使う
// （フェーズ1とのsource名整合が取れればこの分岐は通らない）。
for (const p of priceRows) {
const base = String(p.source || "").replace(/_used$/, "");
if (!base || base === "furima" || SHOP_BY_KEY.has(base)) continue;
const shop = { key: base, name: base, url: ""};
SHOPS.push(shop);
SHOP_BY_KEY.set(base, shop);
console.warn(`[警告] 未知のsource "${base}" を業者として追加しました（表示名マップ要確認）`);
}
const MODEL_SPECS = {};
try {
  for (const r of db.prepare("SELECT * FROM model_specs").all()) {
    MODEL_SPECS[r.model_key] = {
      name: r.model_name, battery: r.battery,
      weight: r.weight_g ? `${r.weight_g}g` : "",
      display: r.display_inch ? `${r.display_inch}インチ` : "",
    };
  }
} catch (e) { /* スペック表が無いDBでも生成できるようにする */ }
// release_dates.json が無くても生成できる（発売日は空欄表示になる）
const RELEASE = (() => {
try {
return JSON.parse(fs.readFileSync(
path.join(BASE, "data", "release_dates.json"), "utf8"));
} catch (e) { return {};}
})();

const today = new Date(Date.now() + 9 * 3600 * 1000)
.toISOString().slice(0, 10);
const firstDate = runs.length? runs[0].date: today;
const latestDataDate = priceRows.length
? priceRows.reduce((a, p) => (p.date > a? p.date: a), ""): today;

// ---------- 汎用ヘルパー ----------
function esc(s) {
return String(s?? "").replace(/[&<>\"']/g,
(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;",
"'": "&#39;"}[c]));
}
function yen(n) {
return n == null? "": "¥" + n.toLocaleString("ja-JP");
}
function daysBetween(a, b) {
return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}
function addDays(date, n) {
const d = new Date(Date.parse(date) + n * 86400000);
return d.toISOString().slice(0, 10);
}
function dateRange(a, b) {
const out = [];
for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
return out;
}
function median(nums) {
if (!nums.length) return null;
const s = [...nums].sort((a, b) => a - b);
const m = Math.floor(s.length / 2);
return s.length % 2? s[m]: Math.round((s[m - 1] + s[m]) / 2);
}

// ---------- 機種の同定（フェーズ1 collect.py の model_key と整合させる） ----------
// research-sources.md の機種範囲（ラクウル本体344 JAN・約30機種）から実装した。
// collect.py 側の model_key() と下記 modelKey() の出力文字列が一致しているか、
// 統合時に必ず照合すること。
// 対象範囲: Xperia 1（無印/II〜VIII、1 Pro、1 V Gaming Edition）、
// 5（無印/II〜V）、10（II〜VIII、III Lite、10 V Fun Edition）、
// Ace（無印/II/III）、8 / 8 Lite、XZ2（Compact/Premium含む）/ XZ3、PRO / PRO-I。
// 規則:
// - 世代はローマ数字で表し、小文字で持つ（例 "xperia 1 viii" / "xperia 10 iii lite"）。
// - 空白なし表記（Xperia1V / Xperia10IV / Xperia5III）と Mark表記
//   （Xperia1M6 = Xperia 1 VI）も同じキーに寄せる。
// - Gaming Edition / Fun Edition / Lite / Compact / Premium / Pro は
//   別機種として分離する（価格帯が本体と違うため）。
// - ラクウルの一部商品名にある "I_Count"（例 Xperia 1 I_Count、
//   Xperia 10I_Count Lite）は発売時期から III の表記崩れとみなし III に寄せる。
// - model_key 例: "xperia 1 viii" / "xperia 1" / "xperia 5 v" /
//   "xperia 10 iii lite" / "xperia ace iii" / "xperia 8 lite" /
//   "xperia xz2 compact" / "xperia pro-i" / "xperia pro"
const ROMAN_BY_MARK = { 1: "i", 2: "ii", 3: "iii", 4: "iv", 5: "v",
  6: "vi", 7: "vii", 8: "viii", 9: "ix", 10: "x", 11: "xi", 12: "xii" };
function modelKey(name) {
let t = " " + String(name || "").toLowerCase()
.replace(/　/g, " ").replace(/i_count/g, "iii")
.replace(/\s+/g, " ") + " ";
const ROMAN = "(xii|xi|ix|x|viii|vii|vi|iv|iii|ii|v|i)";
const rules = [
// PRO-I / PRO（"Xperia 1 Pro" は下の1系Proとして先に分離する）
[/xperia\s*1\s*pro\b/, () => "xperia 1 pro"],
[/xperia\s*pro[\s-]*i\b/, () => "xperia pro-i"],
[/xperia\s*pro\b/, () => "xperia pro"],
// Ace
[/xperia\s*ace\s*(xii|xi|ix|x|viii|vii|vi|iv|v|iii|ii|i)\b/, (m) => `xperia ace ${m[1]}`],
[/xperia\s*ace(?=[\s（()）]|$)/, () => "xperia ace"],
// XZ系
[/xperia\s*xz\s*(\d)\s*(compact|premium)\b/,
  (m) => `xperia xz${m[1]} ${m[2]}`],
[/xperia\s*xz\s*(\d)\b/, (m) => `xperia xz${m[1]}`],
[/xperia\s*xzs\b/, () => "xperia xzs"],
// 8系
[/xperia\s*8\s*lite\b/, () => "xperia 8 lite"],
[/xperia\s*8(?=[\s（()）]|$)/, () => "xperia 8"],
// Edition / Lite（本体より先に判定して分離する）
[new RegExp(`xperia\\s*(1|5|10)\\s*${ROMAN}\\s*(gaming|fun)\\s*edition\\b`),
  (m) => `xperia ${m[1]} ${m[2]} ${m[3]} edition`],
[new RegExp(`xperia\\s*(1|5|10)\\s*${ROMAN}\\s*lite\\b`),
  (m) => `xperia ${m[1]} ${m[2]} lite`],
// Mark表記（Xperia1M6 / Xperia10M6 等）
[/xperia\s*(1|5|10)\s*m\s*(\d+)\b/,
  (m) => `xperia ${m[1]} ${ROMAN_BY_MARK[m[2]] || m[2]}`],
// 1 / 5 / 10 系（ローマ数字世代。空白の有無を問わない）
[new RegExp(`xperia\\s*(1|5|10)\\s*${ROMAN}(?=[\\s/）)]|$)`),
  (m) => `xperia ${m[1]} ${m[2]}`],
// 世代なし（初代 Xperia 1 / 5）
[/xperia\s*(1|5|10)(?=[\s/）)]|$)/, (m) => `xperia ${m[1]}`],
];
for (const [pat, fn] of rules) {
const m = t.match(pat);
if (m) return fn(m);
}
return "xperia";
}
// シリーズ（トップ・機種一覧の見出し単位）は系統で分ける
function seriesOf(key) {
if (/^xperia 1\b/.test(key)) return ["xperia-1", "Xperia 1シリーズ"];
if (/^xperia 5\b/.test(key)) return ["xperia-5", "Xperia 5シリーズ"];
if (/^xperia 10\b/.test(key)) return ["xperia-10", "Xperia 10シリーズ"];
if (key.startsWith("xperia pro")) return ["xperia-pro", "Xperia PROシリーズ"];
if (key.startsWith("xperia ace")) return ["xperia-ace", "Xperia Aceシリーズ"];
if (/^xperia 8\b/.test(key)) return ["xperia-8", "Xperia 8シリーズ"];
if (/^xperia xz/.test(key)) return ["xperia-xz", "Xperia XZシリーズ"];
return ["xperia-other", "Xperia その他"];
}
const SERIES_FAMILY_ORDER = ["xperia-1", "xperia-5", "xperia-10",
"xperia-pro", "xperia-ace", "xperia-8", "xperia-xz", "xperia-other"];
function modelSlug(key) {
// URLは /xperia/1-viii/ 形式（xperia- の重複を避ける）
return key.replace(/^xperia /, "").replace(/\s+/g, "-");
}
function modelDisplay(key) {
if (MODEL_SPECS[key]?.name) return MODEL_SPECS[key].name;
const ROMAN = new Set(["i", "ii", "iii", "iv", "v", "vi", "vii", "viii",
  "ix", "x", "xi", "xii"]);
return key.split(" ").map((w) => {
  if (w === "xperia") return "Xperia";
  if (ROMAN.has(w)) return w.toUpperCase();
  if (w === "ace") return "Ace";
  if (w === "pro") return "Pro";
  if (w === "pro-i") return "PRO-I";
  if (/^xz\d$/.test(w)) return w.toUpperCase();
  if (w === "xzs") return "XZs";
  return w.charAt(0).toUpperCase() + w.slice(1);
}).join(" ");
}
// 商品名から抽出できるスペック（チップ・画面・RAM/ストレージ）
function extractFromName(name) {
const s = String(name || "");
let chip = "";
const ci = s.search(/Exynos|(?:Qualcomm\s+)?Snapdragon|MediaTek\s+(?:Dimensity|Helio)|Dimensity/);
if (ci >= 0) {
chip = s.slice(ci)
.split(/Mobile Platform|メモリ|\d+\.\d+インチ|型|\s{2,}/)[0]
.replace(/^Qualcomm\s+/, "").trim();
}
const disp = s.match(/(\d+\.\d+)(?:インチ|型)/);
const ram = s.match(/(?:メモリ\/ストレージ|RAM\/ROM)：\s*(\d+)\s*GB\/(\d+)(GB|TB)/)
  || s.match(/(\d+)GB\+(\d+)(GB|TB)/);
return {
chip,
displayInch: disp? disp[1]: "",
ramGb: ram? parseInt(ram[1], 10): null,
storage: ram? ram[2] + ram[3]: "",
};
}
function storageOf(card) {
if (card.variant) return card.variant;
const ex = extractFromName(card.name).storage;
if (ex) return ex;
// 商品名中の容量表記（例: "256GB" / "1TB"）から拾う。RAMと併記される
// 場合は大きい方をストレージとみなす（ストレージ≧RAMが通常のため）。
const caps = [...String(card.name || "").matchAll(/(\d+)\s*(GB|TB)\b/gi)]
.map((m) => ({ gb: m[2].toUpperCase() === "TB"
? parseInt(m[1], 10) * 1024: parseInt(m[1], 10),
label: m[1] + m[2].toUpperCase()}));
if (!caps.length) return "";
caps.sort((a, b) => b.gb - a.gb);
return caps[0].label;
}
function storageSlug(storage) {
if (!storage) return "default";
const m = /^(\d+)(GB|TB)$/.exec(storage);
if (!m) return storage.toLowerCase().replace(/[^a-z0-9]+/g, "-");
return m[2] === "TB"? `${parseInt(m[1], 10) * 1024}gb`: `${m[1]}gb`;
}
function storageSortKey(storage) {
if (!storage) return -1;
const m = /^(\d+)(GB|TB)$/.exec(storage);
if (!m) return 0;
return m[2] === "TB"? parseInt(m[1], 10) * 1024: parseInt(m[1], 10);
}
// 色・バリエーション名（商品名から機種名とスペック類を除いた残り）を
// JANページの見出し補助に使う。取れない場合は型番/JANで代替する。
function colorOf(card) {
let s = String(card.name || "").replace(/^]*】\s*/, "");
const disp = modelDisplay(modelKey(card.name));
const di = s.toLowerCase().indexOf(disp.toLowerCase());
if (di >= 0) s = s.slice(di + disp.length);
s = s.split(/Exynos|Snapdragon|MediaTek|Qualcomm|Dimensity/)[0]
.replace(/\b\d+\s*(GB|TB)\b/gi, " ")
.replace(/\b5G\b/gi, " ")
.replace(/\s{2,}.*$/, "").trim();
return s.length > 40? "": s;
}

// ---------- 価格履歴の束ね ----------
// jan: { card, modelKey, hist: Map source->[{date,price}], furima: 最新の統計 }
const jans = new Map();
for (const c of cards) {
  jans.set(c.code, {
    card: c,
    modelKey: modelKey(c.name),
    storage: storageOf(c),
    hist: new Map(),
    furima: null, furimaHist: [], sale: {},
  });
}
for (const p of priceRows) {
  const j = jans.get(p.code);
  if (!j || p.source === "furima") continue;
  if (!j.hist.has(p.source)) j.hist.set(p.source, []);
  j.hist.get(p.source).push(p);
}
for (const f of furimaRows) {
  const j = jans.get(f.code);
  if (!j) continue;
  j.furimaHist.push(f);
  // 在庫0（出品0件）は販売価格を収集せずNULL扱い。表示は直近の
  // 在庫があった時点の価格を記録日付きで出す（全観測所共通仕様）。
  if (f.count > 0 && f.min != null) j.furima = f;
}

for (const r of saleRows) {
  const j = jans.get(r.code);
  if (!j) continue;
  if (r.count > 0 && r.min != null) j.sale[r.source] = r;
}
// 業者×状態の最新行（鮮度は呼び出し側で判定）
function shopHist(jan, shopKey, cond) {
  return jan.hist.get(cond === "used" ? shopKey + "_used" : shopKey) || [];
}
function latestAtOrBefore(hist, date) {
  let out = null;
  for (const r of hist) {
    if (r.date <= date && r.price != null) out = r;
  }
  return out;
}
const FRESH_DAYS = 7;
// ある日付時点の「グループ最高値」。対象は その日以前の各業者の最新価格で、
// かつ その日から7日以内の取得分だけ（TTP仕様の鮮度定義）。
// jansInGroup: JANオブジェクトの配列。戻り値 {price, shopKey, shopCount, date}
function groupMaxAt(janList, cond, date) {
  let best = null;
  let count = 0;
  for (const shop of SHOPS) {
    let shopBest = null;
    for (const j of janList) {
      const r = latestAtOrBefore(shopHist(j, shop.key, cond), date);
      if (r && daysBetween(r.date, date) <= FRESH_DAYS) {
        if (!shopBest || r.price > shopBest.price) shopBest = r;
      }
    }
    if (shopBest) {
      count++;
      if (!best || shopBest.price > best.price) {
        best = { price: shopBest.price, shopKey: shop.key,
                 date: shopBest.date };
      }
    }
  }
  return best ? { ...best, shopCount: count } : null;
}
// 業者ごとのグループ価格（ランキング表用）。{shopKey, price, date}
function groupShopPrices(janList, cond, date) {
  const out = [];
  for (const shop of SHOPS) {
    let shopBest = null;
    for (const j of janList) {
      const r = latestAtOrBefore(shopHist(j, shop.key, cond), date);
      if (r && daysBetween(r.date, date) <= FRESH_DAYS) {
        if (!shopBest || r.price > shopBest.price) shopBest = r;
      }
    }
    if (shopBest) out.push({ shopKey: shop.key, ...shopBest });
  }
  return out.sort((a, b) => b.price - a.price);
}
// JAN単体の業者価格（JANページ用）
function janShopPrices(jan, cond, date) {
  const out = [];
  for (const shop of SHOPS) {
    const r = latestAtOrBefore(shopHist(jan, shop.key, cond), date);
    if (r) out.push({ shopKey: shop.key, price: r.price, date: r.date,
                       fresh: daysBetween(r.date, date) <= FRESH_DAYS });
  }
  return out.sort((a, b) => b.price - a.price);
}
// 前回取得日（latestDataDate より前の直近の記録日）
const allDates = [...new Set(priceRows.map((p) => p.date))].sort();
const prevDataDate = allDates.length >= 2
  ? allDates[allDates.length - 2] : null;
// グループの現在値＋前日比（定義は前回取得時との差。TTP仕様）
function groupNow(janList, cond) {
  const now = groupMaxAt(janList, cond, latestDataDate);
  if (!now) return null;
  let diff = null;
  if (prevDataDate) {
    const prev = groupMaxAt(janList, cond, prevDataDate);
    if (prev) diff = now.price - prev.price;
  }
  return { ...now, diff };
}
// 日次系列（その日以前の最新価格による最高値）。推移表示用
function groupDailySeries(janList, cond) {
  return dateRange(firstDate, latestDataDate).map((d) => ({
    date: d,
    max: groupMaxAt(janList, cond, d),
  }));
}
// グループのフリマ相場（JAN中央値の中央値、出品数は合計）
function groupFurima(janList) {
  const withF = janList.filter((j) => j.furima);
  if (!withF.length) return null;
  const med = median(withF.map((j) => j.furima.median));
  const mins = withF.map((j) => j.furima.min)
    .filter((v) => v != null && (med == null || v >= med * 0.35));
  return {
    median: med,
    mean: Math.round(withF.reduce((a, j) => a + (j.furima.mean || 0), 0)
      / withF.length),
    count: withF.reduce((a, j) => a + j.furima.count, 0),
    min: mins.length ? Math.min(...mins) : null,
    date: withF.reduce((a, j) => (j.furima.date > a ? j.furima.date : a), ""),
  };
}


// グループの販売価格（出典別。最安・中央値・件数・記録日・出典リンク）
function groupSale(janList) {
  const rows = [];
  for (const src of SALE_SOURCES) {
    const vals = [];
    for (const j of janList) {
      const r = src.key === "furima" ? j.furima : (j.sale || {})[src.key];
      if (r && r.count > 0 && r.min != null) vals.push(r);
    }
    if (!vals.length) continue;
    const med = median(vals.map((v) => v.median));
    const mins = vals.map((v) => v.min)
      .filter((v) => v != null && (med == null || v >= med * 0.35));
    rows.push({
      key: src.key, name: src.name,
      url: (vals.find((v) => v.url) || {}).url || src.url,
      min: mins.length ? Math.min(...mins) : null,
      median: med,
      count: Math.max(...vals.map((v) => v.count)),
      date: vals.reduce((a, v) => (v.date > a ? v.date : a), ""),
    });
  }
  return rows.sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity));
}
function saleBest(janList) {
  const rows = groupSale(janList).filter((r) => r.min != null);
  return rows.length ? rows[0] : null;
}
function saleTableHtml(janList) {
  const rows = groupSale(janList);
  if (!rows.length) return "";
  const trs = rows.map((r) => `<tr><td>${esc(r.name)}</td>`
    + `<td class="num"><b>${r.min != null ? yen(r.min) : ""}</b></td>`
    + `<td class="num">${r.median != null ? yen(r.median) : ""}</td>`
    + `<td class="num">${r.count}件</td><td>${esc(r.date)}</td>`
    + `<td><a href="${esc(r.url)}" rel="nofollow noopener" target="_blank">出典で見る</a></td></tr>`).join("");
  return `<h3>販売価格（出典別）</h3>
<table><tr><th>出典</th><th class="num">最安</th><th class="num">中央値</th><th class="num">件数</th><th>記録日</th><th></th></tr>${trs}</table>
<p class="small">販売価格は各出典の出品・在庫価格の集計です。状態・付属品で変わります。在庫が無い出典は直近の記録を記録日付きで表示します。</p>`;
}

// ---------- 機種・容量グループ ----------
const models = new Map(); // modelKey -> model
for (const j of jans.values()) {
  const key = j.modelKey;
  if (!models.has(key)) {
    const [series, seriesName] = seriesOf(key);
    models.set(key, {
      key, slug: modelSlug(key), name: modelDisplay(key),
      series, seriesName, jans: [],
      release: "", // 機種の発売日（JANの最古）
      spec: MODEL_SPECS[key] || {},
    });
  }
  const m = models.get(key);
  m.jans.push(j);
  const rel = RELEASE[j.card.code] || "";
  if (rel && (!m.release || rel < m.release)) m.release = rel;
}
for (const m of models.values()) {
  // 容量グループ
  const groups = new Map();
  for (const j of m.jans) {
    const gk = j.storage || "";
    if (!groups.has(gk)) groups.set(gk, { storage: gk, jans: [] });
    groups.get(gk).jans.push(j);
  }
  m.groups = [...groups.values()]
    .sort((a, b) => storageSortKey(b.storage) - storageSortKey(a.storage));
  for (const g of m.groups) {
    g.slug = storageSlug(g.storage);
    g.now = { new: groupNow(g.jans, "new"), used: groupNow(g.jans, "used") };
    g.furima = groupFurima(g.jans);
  }
  m.now = { new: groupNow(m.jans, "new"), used: groupNow(m.jans, "used") };
  m.furima = groupFurima(m.jans);
  // スペック（対応表優先、無ければ商品名から抽出）
  const ex = m.jans.map((j) => extractFromName(j.card.name))
    .find((x) => x.chip) || extractFromName(m.jans[0].card.name);
  const ramSet = [...new Set(m.jans.map((j) =>
    extractFromName(j.card.name).ramGb).filter((v) => v != null))];
  m.specView = {
    display: m.spec.display || (ex.displayInch ? `${ex.displayInch}インチ` : ""),
    chip: (CPU_SPECS[m.slug]?.chip) || m.spec.chip || ex.chip,
    cpu: CPU_SPECS[m.slug] || null,
    ram: ramSet.length ? ramSet.map((v) => `${v}GB`).join(" / ") : "",
    storage: [...new Set(m.jans.map((j) => j.storage).filter(Boolean))]
      .sort((a, b) => storageSortKey(a) - storageSortKey(b)).join(" / "),
    camera: m.spec.camera || "",
    battery: m.spec.battery || null,
    weight: m.spec.weight || "",
    ip: m.spec.ip || "",
    felica: m.spec.felica ?? null,
    fiveG: m.spec.fiveG?? (() => {
// 商品名に5G表記があれば対応とみなす。表記が無い機種は
// 誤って「非対応」と書かないよう不明（null）にする。
return m.jans.some((j) => /5G/i.test(j.card.name || ""))? true: null;
})(),
    launchPrice: m.spec.launchPrice ?? null,
  };
}
const modelList = [...models.values()].sort((a, b) => {
  // 新しい機種（発売日が新しい順）を先に、同日内は買取最高値が高い順
  const ra = a.release || "", rb = b.release || "";
  if (ra !== rb) return rb.localeCompare(ra);
  return (b.now.new?.price ?? 0) - (a.now.new?.price ?? 0);
});
const SERIES_ORDER = SERIES_FAMILY_ORDER
.filter((k) => modelList.some((m) => m.series === k));
const SERIES_LABEL = Object.fromEntries(modelList.map((m) =>
[m.series, m.seriesName]));
function buyRate(model, price) {
  const lp = model.specView.launchPrice;
  if (!lp || price == null) return null;
  return Math.round(price / lp * 1000) / 10;
}

// ---------- 姉妹サイト（メニュー内のみ。本文には置かない） ----------
const SISTER_SITES = [
  { key: "rabuka", name: "ラブカ買取＆販売価格観測所", url: "https://rabuka.kurousagi-investor.com/" },
  { key: "horoka", name: "ホロカ買取＆販売価格観測所", url: "https://horoka.kurousagi-investor.com/" },
  { key: "aikatsu", name: "アイカツカード買取＆相場観測所", url: "https://aikatsu.kurousagi-investor.com/" },
  { key: "aipri", name: "アイプリカード買取＆相場観測所", url: "https://aipri.kurousagi-investor.com/" },
  { key: "shadoba", name: "シャドバ買取＆相場観測所", url: "https://shadoba.kurousagi-investor.com/" },
  { key: "motorola", name: "モトローラ買取＆販売価格観測所", url: "https://motorola.kurousagi-investor.com/" },
  { key: "gundam", name: "ガンダムカード買取＆販売価格観測所", url: "https://gundam.kurousagi-investor.com/" },
   { key: "pixel", name: "Google Pixel買取＆販売価格観測所", url: "https://pixel.kurousagi-investor.com/" },
  { key: "digimon", name: "デジモンカード買取＆販売価格観測所", url: "https://digimon.kurousagi-investor.com/" },
  { key: "xperia", name: "Xperia買取＆販売価格観測所", url: "https://xperia.kurousagi-investor.com/" },
  { key: "honke", name: "黒うさぎの秘密のアトリエ", url: "https://kurousagi-investor.com/" },
  { key: "poikatsu", name: "ポイ活ラボ", url: "https://poikatsu-lab.blog/" },
];

// ---------- CSS ----------
const CSS = `
:root{--accent:#20265c;--accent-d:#161b42;--ink:#1f2937;--mut:#6b7280;
--line:#e5e7eb;--bg:#f8fafc;--up:#dc2626;--down:#2563eb;--flat:#6b7280}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;color:var(--ink);background:var(--bg);font-size:15px;line-height:1.6}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
header{background:#fff;border-bottom:1px solid var(--line)}
.header-inner{max-width:960px;margin:0 auto;padding:8px 12px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px}
.site-title{font-weight:700;font-size:17px}
.site-title a{color:var(--ink)}
.site-title .accent{color:var(--accent)}
.hero{max-width:1600px;margin:0 auto;line-height:0}
.hero img{width:100%;height:auto;display:block}
nav.main{display:flex;flex-wrap:wrap;gap:2px 4px;align-items:center}
nav.main a{color:var(--ink);padding:4px 8px;border-radius:6px;font-size:14px}
nav.main a.active{background:var(--accent);color:#fff}
nav.main .nav-sep{flex-basis:100%;border-top:1px solid var(--line);margin:4px 0}
nav.main .nav-subhead{flex-basis:100%;font-size:11px;font-weight:700;color:var(--mut);letter-spacing:.08em}
nav.main a.nav-text{font-size:13px;color:var(--accent)}
.menu-btn{display:none;margin-left:auto;background:#fff;border:1px solid var(--line);border-radius:10px;color:var(--ink);font-size:18px;line-height:1;padding:8px 13px;cursor:pointer;font-family:inherit}
@media(max-width:720px){
  nav.main{display:none}
  .menu-btn{display:inline-block}
  nav.main.open{display:flex;flex-basis:100%;flex-direction:column;align-items:stretch;gap:2px;padding-top:8px}
  nav.main.open .nav-sep,nav.main.open .nav-subhead{flex-basis:auto}
  nav.main.open a{border-radius:10px;padding:9px 12px}
}
main{max-width:960px;margin:0 auto;padding:12px 12px 96px}
footer .inner{max-width:960px;margin:0 auto;padding:8px 12px 88px;color:var(--mut);font-size:12px}
nav.bottom-nav{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--line);display:flex;z-index:20;padding-bottom:env(safe-area-inset-bottom)}
nav.bottom-nav a{flex:1;text-align:center;color:var(--ink);font-size:11px;padding:6px 0 8px}
nav.bottom-nav a .ico{display:block;font-size:17px;line-height:1.2}
nav.bottom-nav a.active{color:var(--accent);font-weight:700}
h1{font-size:21px;margin:8px 0 12px}
h2{font-size:17px;margin:24px 0 8px;border-left:4px solid var(--accent);padding-left:8px}
h3{font-size:15px;margin:16px 0 6px}
.crumbs{font-size:12px;color:var(--mut);margin:4px 0 8px}
.crumbs a{color:var(--mut)}
.updated{font-size:12px;color:var(--mut)}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0}
.model-card{display:flex;gap:12px;align-items:flex-start}
.model-card img{width:64px;height:64px;object-fit:contain;background:#fff;border:1px solid var(--line);border-radius:8px}
.model-main{flex:1;min-width:0}
.model-name{font-weight:700;font-size:16px}
.price-row{display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:2px 0;border-bottom:1px dashed var(--line)}
.price-row:last-child{border-bottom:none}
.price-row b{white-space:nowrap}
.hero-price{background:#fff;border:2px solid var(--accent);border-radius:12px;padding:12px 14px;margin:10px 0;line-height:1.6}
.hero-price .cond{font-size:12px;color:var(--mut)}
.hero-price .price{font-size:26px;font-weight:800}
.hero-price .shop{font-weight:700}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13px}
th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f1f5f9;white-space:nowrap}
td.num,th.num{text-align:right;white-space:nowrap}
.chg{font-weight:700;font-size:12px}
.chg.up{color:var(--up)}.chg.down{color:var(--down)}.chg.flat{color:var(--flat)}
.badge{display:inline-block;font-size:11px;font-weight:700;border-radius:4px;padding:1px 6px;background:#fef3c7;color:#92400e}
.badge.warn{background:#fee2e2;color:#991b1b}
.chip{display:inline-block;font-size:11px;background:#eef2f7;border-radius:10px;padding:1px 8px;margin:0 4px 4px 0;color:#374151}
.note{background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;font-size:13px;margin:10px 0}
.spark{display:block}
select{font-size:15px;padding:6px;max-width:100%}
.spec-win{color:var(--up);font-weight:700}
.small{font-size:12px;color:var(--mut)}
.kv{display:flex;gap:8px;flex-wrap:wrap}
.ad-slot{margin:8px 0}
.pf-btn{background:#fff;border:1px solid var(--accent);color:var(--accent);border-radius:8px;padding:4px 10px;font-size:13px;cursor:pointer;font-family:inherit}
.pf-btn.added{background:var(--accent);color:#fff}
.search-input{width:100%;font-size:16px;padding:10px;border:1px solid var(--line);border-radius:10px}
.pf-total{font-size:16px;font-weight:700}
.undo-bar{background:#1f2937;color:#fff;border-radius:10px;padding:10px 12px;margin:10px 0;display:flex;justify-content:space-between;gap:12px;align-items:center}
.undo-bar button{background:#fff;border:0;border-radius:8px;padding:6px 12px;cursor:pointer;font-family:inherit}
@media(max-width:720px){table{display:block;overflow-x:auto;-webkit-overflow-scrolling:touch}} /* 2026-12-10 文字バグ点検: スマホ幅で表が画面外へはみ出し文字が切れるのを防ぐ */
`;

// ---------- レイアウト ----------
function navHtml(active) {
  const items = [
    ["home", "/", "ホーム"],
    ["models", "/xperia/", "機種一覧"],
    ["ranking", "/ranking/", "ランキング"],
    ["compare", "/compare/", "2台比較"],
    ["search", "/search/", "検索"],
    ["mylist", "/mylist/", "ポートフォリオ"],
  ];
  // 姉妹サイトと案内はメニュー（サイドバー相当）へ集約し、本文には
  // 置かない（トレカ観測所の現行仕様に合わせる）。既存メニュー項目の
  // 配置は変えず、追加分は区切り線＋小見出し＋テキスト行で足す。
  const sisterGroup = `<div class="nav-sep"></div><div class="nav-subhead">姉妹サイト</div>`
    + SISTER_SITES.map((s) =>
        `<a class="nav-text" href="${s.url}">${s.name}</a>`).join("");
  const infoItems = [
    ["/about/", "このサイトについて"],
    ["/pr/", "PR表記"],
    ["/privacy/", "プライバシーポリシー"],
    ["/contact/", "お問い合わせ"],
  ];
  const infoGroup = `<div class="nav-sep"></div>`
    + infoItems.map(([href, label]) =>
        `<a class="nav-text" href="${href}">${label}</a>`).join("");
  const main = items.map(([k, href, label]) =>
    `<a href="${href}"${k === active ? ' class="active"' : ""}>${label}</a>`
  ).join("") + sisterGroup + infoGroup;
  const icons = { home: "⌂", models: "▦", ranking: "🏆", compare: "⇄", search: "⌕", mylist: "★" };
  const bottom = items.filter(([k]) => k !== "compare").map(([k, href, label]) =>
    `<a href="${href}"${k === active ? ' class="active"' : ""}><span class="ico">${icons[k]}</span>${label}</a>`
  ).join("");
  return { main, bottom };
}

const assetVer = (s) =>
  createHash("sha256").update(s).digest("hex").slice(0, 8);
const APP_JS = `// モバイル用メニュー開閉（720px以下でのみボタンが表示される）
(function(){
  var btn = document.getElementById('menu-btn');
  var nav = document.getElementById('main-nav');
  if (!btn || !nav) return;
  btn.addEventListener('click', function(){
    var open = nav.classList.toggle('open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'メニューを閉じる' : 'メニューを開く');
    btn.textContent = open ? '✕' : '☰';
  });
})();
// ポートフォリオ（localStorage保存。保存キー xperia-mylist）
(function(){
  var KEY = 'xperia-mylist';
  function load(){ try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch(e){ return []; } }
  function save(list){ try { localStorage.setItem(KEY, JSON.stringify(list)); } catch(e){} }
  function yen(n){ return n == null ? '' : '¥' + Number(n).toLocaleString('ja-JP'); }
  function refreshButtons(){
    var codes = {};
    load().forEach(function(x){ codes[x.code] = 1; });
    document.querySelectorAll('.pf-btn').forEach(function(b){
      var added = !!codes[b.getAttribute('data-code')];
      b.classList.toggle('added', added);
      b.textContent = added ? 'ポートフォリオ登録済み（外す）' : 'ポートフォリオに追加';
    });
  }
  document.querySelectorAll('.pf-btn').forEach(function(b){
    b.addEventListener('click', function(){
      var code = b.getAttribute('data-code');
      var list = load();
      var i = list.findIndex(function(x){ return x.code === code; });
      if (i >= 0) list.splice(i, 1);
      else list.push({ code: code, name: b.getAttribute('data-name'),
        sell: b.getAttribute('data-sell') ? Number(b.getAttribute('data-sell')) : null,
        buy: b.getAttribute('data-buy') ? Number(b.getAttribute('data-buy')) : null,
        url: b.getAttribute('data-url') });
      save(list); refreshButtons();
      if (window.__pfRender) window.__pfRender();
    });
  });
  refreshButtons();
  var root = document.getElementById('pf-root');
  if (!root) return;
  var DATA = window.__PF_DATA || {};
  var params = new URLSearchParams(location.search);
  if (params.get('c')) {
    var imported = params.get('c').split(',').filter(Boolean)
      .map(function(code){ return DATA[code]; }).filter(Boolean);
    if (imported.length) save(imported);
  }
  var lastRemoved = null;
  window.__pfRender = function(){
    var list = load();
    // 最新価格で上書き（DATAにあれば）
    list = list.map(function(x){ return DATA[x.code] || x; });
    var sellTotal = 0, buyTotal = 0, sellN = 0, buyN = 0;
    var rows = list.map(function(x){
      if (x.sell != null) { sellTotal += x.sell; sellN++; }
      if (x.buy != null) { buyTotal += x.buy; buyN++; }
      return '<tr><td><a href="' + x.url + '">' + x.name + '</a></td>'
        + '<td class="num">' + yen(x.sell) + '</td>'
        + '<td class="num">' + yen(x.buy) + '</td>'
        + '<td><button type="button" class="pf-btn" data-remove="' + x.code + '">外す</button></td></tr>';
    }).join('');
    root.innerHTML =
      '<p class="pf-total">販売価格の合計 ' + yen(sellTotal) + '（' + sellN + '件）'
      + ' ／ 買取価格の合計 ' + yen(buyTotal) + '（' + buyN + '件）</p>'
      + (list.length
        ? '<table><tr><th>機種・商品</th><th class="num">販売価格（フリマ最安）</th><th class="num">買取価格（最高）</th><th></th></tr>' + rows + '</table>'
        : '<p>まだ登録がありません。機種ページや商品ページの「ポートフォリオに追加」から登録できます。</p>')
      + '<p><button type="button" class="pf-btn" id="pf-share">共有・引き継ぎ用URLをコピー</button></p>'
      + '<div id="pf-undo"></div>';
    root.querySelectorAll('[data-remove]').forEach(function(b){
      b.addEventListener('click', function(){
        var code = b.getAttribute('data-remove');
        var cur = load();
        var idx = cur.findIndex(function(x){ return x.code === code; });
        if (idx < 0) return;
        lastRemoved = { item: cur[idx], idx: idx };
        cur.splice(idx, 1); save(cur); refreshButtons(); window.__pfRender();
        var undo = document.getElementById('pf-undo');
        if (undo) {
          undo.innerHTML = '<div class="undo-bar"><span>外しました</span>'
            + '<button type="button" id="pf-undo-btn">元に戻す</button></div>';
          document.getElementById('pf-undo-btn').addEventListener('click', function(){
            if (!lastRemoved) return;
            var cur2 = load();
            cur2.splice(Math.min(lastRemoved.idx, cur2.length), 0, lastRemoved.item);
            lastRemoved = null; save(cur2); refreshButtons(); window.__pfRender();
          });
        }
      });
    });
    var share = document.getElementById('pf-share');
    if (share) share.addEventListener('click', function(){
      var url = location.origin + '/mylist/?c='
        + load().map(function(x){ return x.code; }).join(',');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function(){ share.textContent = 'コピーしました'; });
      } else { prompt('共有・引き継ぎ用URL', url); }
    });
  };
  window.__pfRender();
})();
`;
const CSS_V = assetVer(CSS);
const APP_V = assetVer(APP_JS);
const ICON_DIR_V = path.join(BASE, "assets", "icon");
const ICON_SRC_TEXT = fs.existsSync(ICON_DIR_V)
  ? fs.readdirSync(ICON_DIR_V).filter((f) => f.endsWith(".b64")).sort()
      .map((f) => fs.readFileSync(path.join(ICON_DIR_V, f), "utf8")).join("")
  : "";
const ICON_V = assetVer(ICON_SRC_TEXT);
const HAS_HEADER = fs.existsSync(path.join(BASE, "assets", "header.webp.b64"));
const HAS_ICON = ICON_SRC_TEXT.length > 0;

function layout({ title, desc, path: p, body, active = "" }) {
  const fullTitle = title ? `${title} | ${SITE}` : SITE;
  const nav = navHtml(active);
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${ORIGIN}${p}">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE)}">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"${esc(SITE)}","url":"${ORIGIN}/"}</script>
<link rel="preconnect" href="https://pagead2.googlesyndication.com" crossorigin>
<link rel="preload" as="image" href="/assets/header.webp" fetchpriority="high">
<link rel="stylesheet" href="/style.css?v=${CSS_V}">
${HAS_ICON ? `<link rel="icon" href="/favicon.ico?v=${ICON_V}" sizes="any">
<link rel="icon" type="image/png" href="/favicon.png?v=${ICON_V}">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=${ICON_V}">` : ""}
<link rel="manifest" href="/site.webmanifest?v=${ICON_V}">
<meta name="theme-color" content="#20265c">
${ADSENSE_CODE ? ADSENSE_CODE + "\n" : ""}</head>
<body>
<header>${HAS_HEADER ? `<div class="hero"><a href="/"><img src="/assets/header.webp" alt="${SITE}" fetchpriority="high" decoding="async"></a></div>` : ""}<div class="header-inner">
<div class="site-title"><a href="/">Xperia<span class="accent">買取＆販売価格</span>観測所</a></div>
<button class="menu-btn" id="menu-btn" type="button" aria-label="メニューを開く" aria-expanded="false" aria-controls="main-nav">☰</button>
<nav class="main" id="main-nav">${nav.main}</nav>
</div></header>
<main>
${adSlotDiv("top")}${bodyWithMidAd(body)}
${adSlotDiv("bottom")}</main>
<footer><div class="inner">
</div></footer>
<nav class="bottom-nav">${nav.bottom}</nav>
<script src="/assets/app.js?v=${APP_V}"></script>
</body>
</html>`;
}

// ---------- 表示ヘルパー ----------
function diffBadge(diff) {
  if (diff == null) return "";
  if (diff === 0) return ` <span class="chg flat">変動なし</span>`;
  const cls = diff > 0 ? "up" : "down";
  const arrow = diff > 0 ? "▲" : "▼";
  const sign = diff > 0 ? "+" : "−";
  return ` <span class="chg ${cls}">${arrow} ${sign}${yen(Math.abs(diff)).slice(1)}</span>`;
}
function sparkline(series, w = 200, h = 40) {
  // series: [{date, max:{price}|null}]
  const vals = series.map((s) => s.max?.price ?? null).filter((v) => v != null);
  if (vals.length < 2) {
    return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><line x1="2" y1="${h / 2}" x2="${w - 2}" y2="${h / 2}" stroke="#e7e5e4" stroke-width="2" stroke-dasharray="4 4"/></svg>`;
  }
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals.map((v, i) =>
    `${(2 + i / (vals.length - 1) * (w - 4)).toFixed(1)},${(h - 3 - (v - min) / span * (h - 6)).toFixed(1)}`);
  const up = vals[vals.length - 1] >= vals[0];
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts.join(" ")}" fill="none" stroke="${up ? "#dc2626" : "#2563eb"}" stroke-width="2"/></svg>`;
}
function shopName(key) { return SHOP_BY_KEY.get(key)?.name || key; }
function oneShopNote(now) {
  // 公開条件（TTP仕様の緩和版）: 2社以上で比較、1社のみは明記して表示
  return now && now.shopCount === 1
    ? ` <span class="badge">1社のみ掲載</span>` : "";
}
function crumbs(items) {
  return `<div class="crumbs">${items.map(([href, label]) =>
    href ? `<a href="${href}">${esc(label)}</a>` : esc(label))
    .join(" ＞ ")}</div>`;
}
function heroCard(model, group, cond) {
  const now = group ? group.now[cond] : model.now[cond];
  const label = CONDS.find((c) => c.key === cond).label;
  const scope = group
    ? `${model.name}${group.storage ? " " + group.storage : ""}`
    : model.name;
  if (!now) return "";
  const rate = cond === "new" ? buyRate(model, now.price) : null;
  return `<div class="hero-price"><div class="cond">${esc(scope)}・${label}</div>
<div><span class="shop">${esc(shopName(now.shopKey))}</span> が最高値${oneShopNote(now)}</div>
<div class="price">${yen(now.price)}${diffBadge(now.diff)}</div>
<div class="small">${now.shopCount}社を比較 ／ 取得 ${esc(now.date)}</div>
${rate != null ? `<div class="small">発売時価格 ${yen(model.specView.launchPrice)} ／ 買取率 ${rate}%</div>` : ""}
</div>`;
}
// フリマ相場と買取最高値の差額（販売側と買取側の両面表示）
function spreadHtml(furima, buyNow) {
  if (!furima || !buyNow) return "";
  const d = furima.median - buyNow.price;
  if (d < 0) {
    return `<div class="note">フリマ相場（${yen(furima.median)}）が買取最高値（${yen(buyNow.price)}）を ${yen(-d)} 下回っています。販売価格 ＜ 買取価格の逆転状態です。</div>`;
  }
  return `<div class="small">フリマ相場との差額：${yen(d)}（フリマ相場 ${yen(furima.median)} − 買取最高値 ${yen(buyNow.price)}）</div>`;
}
function furimaHtml(furima, buyNow) {
  if (!furima) return "";
  // ラブカ式に「販売価格（最安）」と「買取価格（最高）」を並べて出す
  const sell = furima.min != null
    ? `<div class="price-row"><span>販売価格（Yahoo!フリマ最安）</span><b>${yen(furima.min)}</b></div>`
    : `<div class="price-row"><span>Yahoo!フリマ相場（中央値）</span><b>${yen(furima.median)}</b></div>`;
  const buy = buyNow
    ? `<div class="price-row"><span>買取価格（最高・新品）</span><b>${yen(buyNow.price)}</b></div>`
    : "";
  return `${sell}${buy}
<div class="small">フリマ：中央値 ${yen(furima.median)} ／ 平均 ${yen(furima.mean)} ／ 出品 ${furima.count}件 ／ ${esc(furima.date)} 時点</div>`;
}

// ---------- ページ出力 ----------
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });
const sitemapUrls = [];
function writePage(relPath, content) {
  const full = path.join(DIST, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}
function page(relPath, urlPath, title, desc, body, opts = {}) {
  writePage(relPath, layout({ title, desc, path: urlPath, body, ...opts }));
  sitemapUrls.push(urlPath);
}

function pfButton(code, name, sell, buy, url) {
  return `<button type="button" class="pf-btn" data-code="${esc(code)}" data-name="${esc(name)}" data-sell="${sell ?? ""}" data-buy="${buy ?? ""}" data-url="${esc(url)}">ポートフォリオに追加</button>`;
}


// ---------- 機種画像の自前配信 (2026-12-13) ----------
// assets/model-img/<JAN>.webp (collect.py selfhost_all が Actions で
// 取得・commit) があれば優先し、無ければ検証済み外部URLへ倒す。
// 検証: URLファイル名 stem が自分のJAN、または stem のJANの機種
// (modelKey) が自分の機種と一致する場合のみ。別機種・同定不能な
// 画像は載せない (実測で別機種画像の混入があったため)。
const MODEL_IMG_SRC = path.join(BASE, "assets", "model-img");
const MODEL_IMG_FILES = new Set();
try {
  for (const fn of fs.readdirSync(MODEL_IMG_SRC)) {
    if (fn.endsWith(".webp")) MODEL_IMG_FILES.add(fn.slice(0, -5));
    else if (fn.endsWith(".webp.b64")) MODEL_IMG_FILES.add(fn.slice(0, -9));
  }
} catch (e) { /* 未取得の間は外部URLフォールバックのみ */ }
const CARD_BY_CODE = new Map(cards.map((c) => [c.code, c]));
function validatedExternalImg(card) {
  const url = card?.image_url;
  if (!url || !String(url).startsWith("http")) return null;
  const fn = String(url).split("?")[0].replace(/\/+$/, "").split("/").pop() || "";
  const stem = fn.includes(".") ? fn.slice(0, fn.lastIndexOf(".")) : fn;
  if (stem === card.code || stem.startsWith(card.code + "_")) return url;
  const src = CARD_BY_CODE.get(stem);
  if (src && modelKey(src.name) === modelKey(card.name)) return url;
  return null;
}
function imgSrcFor(card) {
  if (!card) return null;
  if (MODEL_IMG_FILES.has(String(card.code)))
    return `/assets/model-img/${card.code}.webp`;
  return validatedExternalImg(card);
}
function modelImgSrc(model) {
  // 自前画像を持つJANを優先し、次に検証済み外部URLのJANを使う
  for (const j of model.jans)
    if (MODEL_IMG_FILES.has(String(j.card.code)))
      return `/assets/model-img/${j.card.code}.webp`;
  for (const j of model.jans) {
    const u = validatedExternalImg(j.card);
    if (u) return u;
  }
  return null;
}

// ---------- トップページ ----------
{
  const sections = SERIES_ORDER.map((sk) => {
    const ms = modelList.filter((m) => m.series === sk);
    if (!ms.length) return "";
    const cardsHtml = ms.map((m) => {
      const img = modelImgSrc(m);
      // ラブカ式に「販売価格」と「買取価格」の2行ペアへ統一（2026-12-10 社長指示）。
      // 買取価格は機種全体の最高値（新品・未開封・未使用）。容量グループ別の
      // 内訳と中古買取は機種ページ側で出すため、トップカードには載せない。
      // フリマ最安が無い機種は中央値を「販売価格（フリマ中央値）」として同じ
      // 行位置に出し、ペアの形を崩さない。フリマ自体が無い機種は販売行なし。
      const sb = saleBest(m.jans);
      const sell = sb
        ? `<div class="price-row"><span>販売価格（${esc(sb.name)}最安）</span><b>${yen(sb.min)}</b></div>`
        : "";
      const buy = m.now.new
        ? `<div class="price-row"><span>買取価格（最高）</span><b>${yen(m.now.new.price)}</b></div>`
        : "";
      // 在庫0等でフリマ価格が最新の記録日でない場合は、直近の在庫あり
      // 価格であることと記録日を明示する（未取得ラベルは出さない）
      const sellDate = m.furima && m.furima.date && m.furima.date < latestDataDate
        ? `<div class="small">フリマ価格は直近の在庫あり記録（${esc(m.furima.date)}）</div>`
        : "";
      return `<div class="card model-card">
${img ? `<img src="${esc(img)}" alt="${esc(m.name)} 画像" loading="lazy" decoding="async" width="64" height="64">` : ""}
<div class="model-main">
<div class="model-name"><a href="/xperia/${m.slug}/">${esc(m.name)}</a></div>
${sell}${buy}${sellDate}
<div class="small"><a href="/xperia/${m.slug}/">買取比較 →</a></div>
<div>${pfButton(m.slug, m.name, m.furima?.min ?? null, m.now.new?.price ?? null, `/xperia/${m.slug}/`)}</div>
</div></div>`;
    }).join("");
    return `<h2>${esc(SERIES_LABEL[sk])}（${ms.length}機種）</h2>${cardsHtml}`;
  }).join("");
  const pricedModels = modelList.filter((m) => m.now.new).length;
  page("index.html", "/", "",
    `日本で販売されたXperia端末の買取価格とフリマ相場を毎日記録する観測所。${pricedModels}機種の買取最高値を${SHOPS.length}社で比較。`,
    `<h1>Xperia 買取価格比較</h1>
<p>日本で販売されたXperiaのスマートフォンについて、買取業者が公表している上限買取価格と、Yahoo!フリマの相場を毎日記録しています。</p>
<p class="updated">最新の記録日：${latestDataDate} ／ 対象 ${modelList.length}機種・${cards.length}商品（JAN単位） ／ 買取掲載 ${SHOPS.length}社</p>
${sections}
<h2>買取最高値ランキング（新品）</h2>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">買取最高値</th><th class="num">販売価格（フリマ最安）</th></tr>
${modelList.filter((m) => m.now.new)
  .sort((a, b) => b.now.new.price - a.now.new.price).slice(0, 10)
  .map((m, i) => `<tr><td class="num">${i + 1}</td><td><a href="/xperia/${m.slug}/">${esc(m.name)}</a></td><td class="num"><b>${yen(m.now.new.price)}</b></td><td class="num">${m.furima && m.furima.min != null ? yen(m.furima.min) : ""}</td></tr>`).join("")}
</table>
<p><a href="/ranking/">ランキングをもっと見る（逆転・性能・バッテリー容量など）→</a></p>
<h2>このサイトについて</h2>
<p>掲載価格は各業者が公表している「上限」買取価格で、実際の査定額は状態により下がります。最高値の定義や集計方法は<a href="/about/">このサイトについて</a>にまとめています。2台の機種を比べたいときは<a href="/compare/">2台比較</a>をご覧ください。</p>`,
    { active: "home" });
}

// ---------- ハブ /xperia/ ----------
{
  const sections = SERIES_ORDER.map((sk) => {
    const ms = modelList.filter((m) => m.series === sk);
    if (!ms.length) return "";
    const rows = ms.map((m) => {
      const n = m.now.new, u = m.now.used;
      return `<tr><td><a href="/xperia/${m.slug}/">${esc(m.name)}</a></td>
<td class="num">${n ? yen(n.price) : ""}</td>
<td class="num">${u ? yen(u.price) : ""}</td>
<td class="num">${m.furima && m.furima.min != null ? yen(m.furima.min) : ""}</td>
<td>${m.release ? esc(m.release.replaceAll("-", "/")) : ""}</td></tr>`;
    }).join("");
    return `<h2 id="series-${sk}">${esc(SERIES_LABEL[sk])}</h2>
<table><tr><th>機種</th><th class="num">買取最高値（新品・未使用）</th><th class="num">買取最高値（中古）</th><th class="num">フリマ最安値</th><th>発売日</th></tr>${rows}</table>`;
  }).join("");
  const shopRows = SHOPS.map((s) => {
    const cnt = new Set(priceRows.filter((p) =>
      p.source === s.key || p.source === s.key + "_used")
      .map((p) => p.code)).size;
    return `<tr><td><a href="/shop/${s.key}/">${s.name}</a></td><td class="num">${cnt}</td><td>${s.url? `<a href="${s.url}" rel="nofollow noopener" target="_blank">公式サイト</a>`: ""}</td></tr>`;
  }).join("");
  page("xperia/index.html", "/xperia/", "機種一覧",
    "Xperia全機種の買取最高値・フリマ相場の一覧。",
    `${crumbs([[null, "TOP"], [null, "機種一覧"]])}
<h1>Xperia 買取価格比較・機種一覧</h1>
${sections}
<h2>買取業者</h2>
<table><tr><th>業者</th><th class="num">取扱商品数（JAN）</th><th>公式サイト</th></tr>${shopRows}</table>
<p class="small">取扱商品数は当サイトが価格を記録できた商品の数です。各業者の条件は<a href="/shops/">買取業者一覧</a>をご覧ください。</p>
<h2>高く売るために</h2>
<p>買取価格は「上限」価格です。付属品（箱・ケーブル・未使用の付属品）をそろえ、本体の汚れを落としてから査定に出すと、上限に近い額になりやすくなります。キャリア版は、ネットワーク利用制限（○△×）の状態やSIMロック解除の有無で査定が変わることがあります。売る前に、端末の初期化とアカウントのサインアウトを忘れずに行ってください。</p>`,
    { active: "models" });
}

// ---------- 機種ページ・容量ページ・JANページ ----------
function specTable(m) {
  const sv = m.specView;
  const rows = [];
  const add = (label, val) => { if (val) rows.push(`<tr><th>${label}</th><td>${esc(val)}</td></tr>`); };
  add("発売日", m.release ? m.release.replaceAll("-", "/") : "");
  add("発売時価格", sv.launchPrice ? `${yen(sv.launchPrice)}（メーカー公式ストア等）` : "");
  add("画面", sv.display);
  add("チップ", sv.chip);
  add("CPU性能（Geekbench 6）", sv.cpu?.gbMulti ? `シングル ${sv.cpu.gbSingle.toLocaleString("ja-JP")} / マルチ ${sv.cpu.gbMulti.toLocaleString("ja-JP")}（SoC平均・NanoReview）` : "");
  add("モデム", sv.cpu?.modem ? sv.cpu.modem + (sv.cpu.downGbps ? `（理論最大下り ${sv.cpu.downGbps}Gbps）` : "") : "");
  add("メモリ（RAM）", sv.ram);
  add("ストレージ", sv.storage);
  add("カメラ", sv.camera);
  add("バッテリー", sv.battery ? `${sv.battery.toLocaleString("ja-JP")}mAh` : "");
  add("重さ", sv.weight);
  add("防水・防塵", sv.ip);
  if (sv.felica != null) rows.push(`<tr><th>おサイフケータイ</th><td>${sv.felica ? "対応" : "非対応"}</td></tr>`);
  if (sv.fiveG != null) rows.push(`<tr><th>5G</th><td>${sv.fiveG ? "対応" : "非対応"}</td></tr>`);
  return rows.length ? `<h2>スペック</h2><table>${rows.join("")}</table>` : "";
}
function rankingTable(janList, cond, caption, captionHref) {
  const rows = groupShopPrices(janList, cond, latestDataDate);
  if (!rows.length) return "";
  const trs = rows.map((r, i) => {
    const diff = i === 0 ? "" : yen(rows[0].price - r.price);
    return `<tr><td class="num">${i + 1}</td><td><a href="/shop/${r.shopKey}/">${esc(shopName(r.shopKey))}</a></td><td class="num"><b>${yen(r.price)}</b></td><td class="num">${diff}</td><td>${esc(r.date)}</td></tr>`;
  }).join("");
  return `<h3>${captionHref ? `<a href="${captionHref}">${esc(caption)}</a>` : esc(caption)}</h3>
<table><tr><th class="num">順位</th><th>業者</th><th class="num">買取価格（上限）</th><th class="num">1位との差</th><th>取得日</th></tr>${trs}</table>`;
}
// 比較グラフは最後の記録価格を今日まで延長する（全観測所共通仕様）
function extendSeriesToToday(series) {
  const withMax = series.filter((s) => s.max);
  if (!withMax.length) return series;
  const last = withMax[withMax.length - 1];
  if (last.date >= today) return series;
  return [...series, { date: today, max: last.max }];
}
function trendSummary(janList, cond) {
  const series = groupDailySeries(janList, cond)
    .filter((s) => s.max);
  if (!series.length) return "";
  const prices = series.map((s) => s.max.price);
  const hi = Math.max(...prices), lo = Math.min(...prices);
  const hiD = series.find((s) => s.max.price === hi).date;
  const loD = series.find((s) => s.max.price === lo).date;
  const first = series[0], last = series[series.length - 1];
  const chg = last.max.price - first.max.price;
  const chgPct = first.max.price
    ? Math.round(chg / first.max.price * 1000) / 10 : 0;
  return `<div class="card">
<div>高値 ${yen(hi)}（${hiD}）／安値 ${yen(lo)}（${loD}）</div>
<div>期間の変化：${yen(first.max.price)} → ${yen(last.max.price)}（${chg > 0 ? "+" : ""}${chg.toLocaleString("ja-JP")}円 ／ ${chgPct}%）／記録 ${series.length}日</div>
${sparkline(extendSeriesToToday(groupDailySeries(janList, cond)), 300, 48)}
</div>`;
}
function janRows(janList, model) {
  const rows = janList.map((j) => {
    const n = janShopPrices(j, "new", latestDataDate)
      .filter((r) => r.fresh)[0];
    const u = janShopPrices(j, "used", latestDataDate)
      .filter((r) => r.fresh)[0];
    const label = j.card.card_code || j.card.code;
    const color = colorOf(j.card);
    return `<tr><td><a href="/xperia/${model.slug}/${j.card.code}/">${esc(label)}</a>${color ? `<br><span class="small">${esc(color)}</span>` : ""}</td>
<td>${esc(j.card.part || "")}</td>
<td class="num">${n ? yen(n.price) : ""}</td>
<td class="num">${u ? yen(u.price) : ""}</td>
<td class="num">${j.furima && j.furima.min != null ? yen(j.furima.min) : ""}</td></tr>`;
  }).join("");
  return `<table><tr><th>型番（JAN）</th><th>版</th><th class="num">買取最高値（新品・未使用）</th><th class="num">買取最高値（中古）</th><th class="num">フリマ最安値</th></tr>${rows}</table>`;
}

for (const m of modelList) {
  const shopCount = m.now.new?.shopCount ?? m.now.used?.shopCount ?? 0;
  // ---- 機種ページ ----
  {
    const heroes = m.groups.map((g) =>
      heroCard(m, g, "new") + heroCard(m, g, "used")).join("");
    const body = `${crumbs([["/", "TOP"], ["/xperia/", "機種一覧"], [null, m.name]])}
<h1>${esc(m.name)} 買取価格比較${shopCount ? `（${shopCount}社・新品/中古）` : ""}</h1>
${heroes}
<p>${pfButton(m.slug, m.name, m.furima?.min ?? null, m.now.new?.price ?? null, `/xperia/${m.slug}/`)}</p>
<div class="note">掲載価格は各業者が公表している上限買取価格です。実際の査定額は、本体の状態や付属品の有無で下がります。</div>
<h2>販売価格と買取価格</h2>
${furimaHtml(m.furima, m.now.new)}
${saleTableHtml(m.jans)}
${spreadHtml(m.furima, m.now.new)}
<h2>業者別ランキング</h2>
${m.groups.map((g) => rankingTable(g.jans, "new",
    `${m.name}${g.storage ? " " + g.storage : ""}・新品・未開封・未使用`,
    `/xperia/${m.slug}/${g.slug}/`)).join("")}
${m.groups.map((g) => rankingTable(g.jans, "used",
    `${m.name}${g.storage ? " " + g.storage : ""}・中古`,
    `/xperia/${m.slug}/${g.slug}/`)).join("")}
<h2>買取価格の推移（記録分）</h2>
<h3>新品・未開封・未使用</h3>
${trendSummary(m.jans, "new") || ""}
<h3>中古</h3>
${trendSummary(m.jans, "used") || ""}
<h2>型番・カラー別</h2>
${janRows(m.jans, m)}
${specTable(m)}
<h2>他の機種と比べる</h2>
<p><a href="/compare/?a=${m.slug}">${esc(m.name)} と他の機種を2台比較する</a></p>
<h2>他の機種の買取比較</h2>
<p>${modelList.filter((x) => x.series === m.series && x.key !== m.key)
    .map((x) => `<a href="/xperia/${x.slug}/">${esc(x.name)}</a>`)
    .join(" ／ ")}</p>`;
    page(`xperia/${m.slug}/index.html`, `/xperia/${m.slug}/`,
      `${m.name} 買取価格比較`,
      `${m.name}の買取最高値${m.now.new ? yen(m.now.new.price) : ""}を${SHOPS.length}社で比較。フリマ相場とスペックも掲載。`,
      body, { active: "models" });
  }
  // ---- 容量ページ ----
  for (const g of m.groups) {
    const heroes = heroCard(m, g, "new") + heroCard(m, g, "used");
    const daily = groupDailySeries(g.jans, "new").filter((s) => s.max);
    // 日ごとの最高値（同じ価格が続く期間はまとめる）
    const periods = [];
    for (const s of daily) {
      const lastP = periods[periods.length - 1];
      if (lastP && lastP.price === s.max.price) lastP.to = s.date;
      else periods.push({ from: s.date, to: s.date, price: s.max.price });
    }
    const periodRows = periods.reverse().map((p, i) => {
      const next = periods[i + 1];
      const chg = next ? p.price - next.price : null;
      return `<tr><td>${p.from === p.to ? p.from : `${p.from} 〜 ${p.to}`}</td><td class="num">${yen(p.price)}</td><td class="num">${chg == null ? "" : (chg > 0 ? "+" : "") + chg.toLocaleString("ja-JP")}</td></tr>`;
    }).join("");
    const body = `${crumbs([["/", "TOP"], ["/xperia/", "機種一覧"], [`/xperia/${m.slug}/`, m.name], [null, g.storage || "標準"]])}
<h1>${esc(m.name)}${g.storage ? " " + esc(g.storage) : ""} 買取価格</h1>
${heroes}
<h2>販売価格と買取価格</h2>
${furimaHtml(g.furima, g.now.new)}
${saleTableHtml(g.jans)}
${spreadHtml(g.furima, g.now.new)}
<h2>業者別ランキング</h2>
${rankingTable(g.jans, "new", "新品・未開封・未使用")}
${rankingTable(g.jans, "used", "中古")}
<h2>日ごとの最高値（新品・未開封・未使用）</h2>
${periodRows ? `<table><tr><th>期間</th><th class="num">最高値</th><th class="num">前の期間との差</th></tr>${periodRows}</table>` : ""}
<h2>型番・カラー別</h2>
${janRows(g.jans, m)}
<p class="small"><a href="/xperia/${m.slug}/">${esc(m.name)} の機種ページへ</a></p>`;
    page(`xperia/${m.slug}/${g.slug}/index.html`,
      `/xperia/${m.slug}/${g.slug}/`,
      `${m.name}${g.storage ? " " + g.storage : ""} 買取価格`,
      `${m.name}${g.storage ? " " + g.storage : ""}の買取最高値と業者別ランキング、日ごとの推移。`,
      body, { active: "models" });
  }
  // ---- JAN（型番）ページ ----
  for (const j of m.jans) {
    const c = j.card;
    const label = c.card_code || c.code;
    const color = colorOf(c);
    const shopRows = (cond) => janShopPrices(j, cond, latestDataDate)
      .map((r) => `<tr><td><a href="/shop/${r.shopKey}/">${esc(shopName(r.shopKey))}</a></td><td class="num"><b>${yen(r.price)}</b></td><td>${esc(r.date)}${r.fresh ? "" : "（確認中）"}</td></tr>`)
      .join("");
    const newRows = shopRows("new"), usedRows = shopRows("used");
    const body = `${crumbs([["/", "TOP"], ["/xperia/", "機種一覧"], [`/xperia/${m.slug}/`, m.name], [`/xperia/${m.slug}/${storageSlug(j.storage)}/`, j.storage || "標準"], [null, label]])}
<h1>${esc(m.name)} ${esc(label)}</h1>
<p>${c.part ? `<span class="chip">${esc(c.part)}</span>` : ""}${j.storage ? `<span class="chip">${esc(j.storage)}</span>` : ""}${color ? `<span class="chip">${esc(color)}</span>` : ""}<span class="chip">JAN ${esc(c.code)}</span>${RELEASE[c.code] ? `<span class="chip">発売日 ${esc(RELEASE[c.code].replaceAll("-", "/"))}</span>` : ""}</p>
${(() => { const src = imgSrcFor(c) || modelImgSrc(m); return src ? `<p><img src="${esc(src)}" alt="${esc(m.name)} ${esc(label)} 画像" width="120" height="120" style="object-fit:contain" loading="lazy" decoding="async"></p>` : ""; })()}
<p>${pfButton(c.code, `${m.name} ${label}`, j.furima?.min ?? null, janShopPrices(j, "new", latestDataDate).filter((r) => r.fresh)[0]?.price ?? null, `/xperia/${m.slug}/${c.code}/`)}</p>
<h2>買取価格（新品・未開封・未使用）</h2>
${newRows ? `<table><tr><th>業者</th><th class="num">買取価格（上限）</th><th>取得日</th></tr>${newRows}</table>` : ""}
<h2>買取価格（中古）</h2>
${usedRows ? `<table><tr><th>業者</th><th class="num">買取価格（上限）</th><th>取得日</th></tr>${usedRows}</table>` : ""}
<h2>販売価格と買取価格</h2>
${furimaHtml(j.furima ? groupFurima([j]) : null,
  janShopPrices(j, "new", latestDataDate).filter((r) => r.fresh)[0] || null) || ""}
${saleTableHtml([j])}
<p class="small">商品名（出典）：${esc(c.name)}</p>
<p><a href="/xperia/${m.slug}/">${esc(m.name)} の機種ページへ</a> ／ <a href="/compare/?a=${m.slug}">${esc(m.name)} を2台比較に入れる</a></p>`;
    page(`xperia/${m.slug}/${c.code}/index.html`,
      `/xperia/${m.slug}/${c.code}/`,
      `${m.name} ${label} 買取価格`,
      `${m.name}（${label}）の業者別買取価格とフリマ相場。`,
      body, { active: "models" });
  }
}

// ---------- 業者一覧・業者ページ ----------
{
  const cardsHtml = SHOPS.map((s) => {
    const codes = new Set(priceRows.filter((p) =>
      p.source === s.key || p.source === s.key + "_used")
      .map((p) => p.code));
    const modelsCovered = new Set([...codes].map((code) =>
      jans.get(code)?.modelKey)).size;
    return `<div class="card"><div class="model-name"><a href="/shop/${s.key}/">${s.name}</a></div>
<div class="small">取扱い ${modelsCovered}機種・${codes.size}商品（JAN）${s.url? ` ／ <a href="${s.url}" rel="nofollow noopener" target="_blank">公式サイト</a>`: ""}</div></div>`;
  }).join("");
  page("shops/index.html", "/shops/", "買取業者一覧",
    "Xperiaの買取価格を掲載している業者一覧。",
    `${crumbs([["/", "TOP"], [null, "買取業者一覧"]])}
<h1>買取業者一覧</h1>
<p>当サイトが買取価格を記録している業者です。掲載順は価格とは関係ありません。</p>
${cardsHtml}`,
    { active: "models" });
}
for (const s of SHOPS) {
  const rowsFor = (cond) => modelList.map((m) => {
    const src = cond === "used" ? s.key + "_used" : s.key;
    let best = null, bestJan = null;
    for (const j of m.jans) {
      const r = latestAtOrBefore(j.hist.get(src) || [], latestDataDate);
      if (r && daysBetween(r.date, latestDataDate) <= FRESH_DAYS
          && (!best || r.price > best.price)) { best = r; bestJan = j; }
    }
    if (!best) return "";
    const top = groupMaxAt(m.jans, cond, latestDataDate);
    const gap = top ? top.price - best.price : null;
    return `<tr><td><a href="/xperia/${m.slug}/">${esc(m.name)}</a></td><td class="num"><b>${yen(best.price)}</b></td><td class="num">${gap ? `最高値まで ${yen(gap)}` : "最高値"}</td><td>${esc(best.date)}</td></tr>`;
  }).join("");
  const newRows = rowsFor("new"), usedRows = rowsFor("used");
  page(`shop/${s.key}/index.html`, `/shop/${s.key}/`, `${s.name}の買取価格`,
    `${s.name}が公表しているXperia端末の買取価格一覧。`,
    `${crumbs([["/", "TOP"], ["/shops/", "買取業者一覧"], [null, s.name]])}
<h1>${s.name}のXperia買取価格</h1>
${s.url? `<p><a href="${s.url}" rel="nofollow noopener" target="_blank">${s.name} 公式サイト</a></p>`: ""}
<h2>新品・未開封・未使用</h2>
${newRows ? `<table><tr><th>機種</th><th class="num">買取価格（上限）</th><th class="num">最高値との差</th><th>取得日</th></tr>${newRows}</table>` : ""}
<h2>中古</h2>
${usedRows ? `<table><tr><th>機種</th><th class="num">買取価格（上限）</th><th class="num">最高値との差</th><th>取得日</th></tr>${usedRows}</table>` : ""}
<p class="small">価格は当サイトが記録した公表上限価格です。最新の価格と査定条件は公式サイトでご確認ください。</p>`,
    { active: "models" });
}


// ---------- ランキング ----------
function rankRows(items) {
  return items.map((r, i) =>
    `<tr><td class="num">${i + 1}</td>${r}</tr>`).join("");
}
{
  const priced = modelList.filter((m) => m.now.new);
  const byNew = [...priced].sort((a, b) => b.now.new.price - a.now.new.price);
  const byUsed = modelList.filter((m) => m.now.used)
    .sort((a, b) => b.now.used.price - a.now.used.price);
  const inversion = modelList
    .filter((m) => m.now.new && m.furima && m.now.new.price > m.furima.median)
    .map((m) => ({ m, diff: m.now.new.price - m.furima.median }))
    .sort((a, b) => b.diff - a.diff);
  const byBattery = modelList.filter((m) => m.specView.battery)
    .sort((a, b) => b.specView.battery - a.specView.battery);
  const grams = (m) => {
    const v = parseInt(String(m.specView.weight || "").replace(/[^0-9]/g, ""), 10);
    return Number.isFinite(v) ? v : null;
  };
  const byWeight = modelList.filter((m) => grams(m) != null)
    .sort((a, b) => grams(a) - grams(b));
  const inches = (m) => {
    const v = parseFloat(String(m.specView.display || ""));
    return Number.isFinite(v) ? v : null;
  };
  const byDisplay = modelList.filter((m) => inches(m) != null)
    .sort((a, b) => inches(b) - inches(a));
  const modelLink = (m) => `<a href="/xperia/${m.slug}/">${esc(m.name)}</a>`;
  const buyCell = (m) => m.now.new ? yen(m.now.new.price) : "—";
  const sections = [];
  sections.push(`<h2>買取最高値ランキング（新品・未開封・未使用）</h2>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">買取最高値</th><th>最高値の業者</th><th class="num">フリマ最安</th></tr>
${rankRows(byNew.slice(0, 20).map((m) =>
  `<td>${modelLink(m)}</td><td class="num"><b>${yen(m.now.new.price)}</b></td><td>${esc(shopName(m.now.new.shopKey))}</td><td class="num">${m.furima && m.furima.min != null ? yen(m.furima.min) : ""}</td>`))}
</table>`);
  sections.push(`<h2>買取最高値ランキング（中古）</h2>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">買取最高値（中古）</th><th>最高値の業者</th></tr>
${rankRows(byUsed.slice(0, 20).map((m) =>
  `<td>${modelLink(m)}</td><td class="num"><b>${yen(m.now.used.price)}</b></td><td>${esc(shopName(m.now.used.shopKey))}</td>`))}
</table>`);
  if (inversion.length) {
    sections.push(`<h2>逆転ランキング（買取最高値がフリマ相場より高い機種）</h2>
<p>買取最高値がYahoo!フリマ相場（中央値）を上回っている機種です。フリマで売るより、買取店に出す方が高くなる可能性があります。</p>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">買取最高値</th><th class="num">フリマ中央値</th><th class="num">差額</th></tr>
${rankRows(inversion.slice(0, 15).map(({ m, diff }) =>
  `<td>${modelLink(m)}</td><td class="num"><b>${yen(m.now.new.price)}</b></td><td class="num">${yen(m.furima.median)}</td><td class="num">${yen(diff)}</td>`))}
</table>`);
  }
  const byCpu = modelList.filter((m) => m.specView.cpu?.gbMulti)
    .sort((a, b) => b.specView.cpu.gbMulti - a.specView.cpu.gbMulti);
  sections.push(`<h2>性能ランキング</h2>
<h3>CPU性能（Geekbench 6 マルチコア順）</h3>
<table><tr><th class="num">順位</th><th>機種</th><th>搭載SoC（CPU）</th><th class="num">Geekbench 6<br>シングル / マルチ</th><th>モデム</th><th class="num">理論最大下り</th><th class="num">買取最高値</th></tr>
${rankRows(byCpu.map((m) =>
  `<td>${modelLink(m)}</td><td>${esc(m.specView.chip)}</td><td class="num">${m.specView.cpu.gbSingle.toLocaleString("ja-JP")} / <b>${m.specView.cpu.gbMulti.toLocaleString("ja-JP")}</b></td><td>${esc(m.specView.cpu.modem || "")}</td><td class="num">${m.specView.cpu.downGbps ? m.specView.cpu.downGbps + "Gbps" : ""}</td><td class="num">${buyCell(m)}</td>`))}
</table>
<p class="small">CPU性能は搭載SoCのGeekbench 6平均スコア（出典：<a href="https://nanoreview.net/en/soc-list/rating" rel="nofollow noopener" target="_blank">NanoReview Smartphone Processors Ranking</a>、2026-12-12取得）で並べています。同じSoCでも機種・冷却・ファームウェアで実測は前後します。モデムの理論最大下り速度はSoCベンダーの公表値で、対応バンド・実速度はキャリアモデルと回線条件で変わります（バンド一覧は公式仕様をご確認ください）。スコア出典の無い機種はこの表に入れていません（収録 ${byCpu.length}機種）。</p>
<h3>バッテリー容量</h3>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">バッテリー容量</th><th class="num">買取最高値</th></tr>
${rankRows(byBattery.slice(0, 20).map((m) =>
  `<td>${modelLink(m)}</td><td class="num"><b>${m.specView.battery.toLocaleString("ja-JP")}mAh</b></td><td class="num">${buyCell(m)}</td>`))}
</table>
<p class="small">バッテリー容量はメーカー公表値です。収録 ${byBattery.length}機種。</p>`);
  if (byWeight.length >= 5) {
    sections.push(`<h3>軽い順</h3>
<table><tr><th class="num">順位</th><th>機種</th><th class="num">重さ</th><th class="num">買取最高値</th></tr>
${rankRows(byWeight.slice(0, 20).map((m) =>
  `<td>${modelLink(m)}</td><td class="num"><b>${esc(m.specView.weight)}</b></td><td class="num">${buyCell(m)}</td>`))}
</table>`);
  }
  if (byDisplay.length >= 5) {
    sections.push(`<h3>画面サイズ</h3>
<table><tr><th class="num">順位</th><th>機種</th><th>画面</th><th class="num">買取最高値</th></tr>
${rankRows(byDisplay.slice(0, 20).map((m) =>
  `<td>${modelLink(m)}</td><td><b>${esc(m.specView.display)}</b></td><td class="num">${buyCell(m)}</td>`))}
</table>`);
  }
  page("ranking/index.html", "/ranking/", "ランキング",
    "Xperia端末の買取最高値・逆転・性能・バッテリー容量などのランキング。",
    `${crumbs([[null, "TOP"], [null, "ランキング"]])}
<h1>Xperia ランキング</h1>
<p class="updated">最新の記録日：${latestDataDate}。価格は毎日記録しています。</p>
${sections.join("\n")}`,
    { active: "ranking" });
}

// ---------- 2台比較 ----------
// クライアント用データ（スペック＋価格＋推移）を埋め込む
const compareData = {};
for (const m of modelList) {
  compareData[m.slug] = {
    name: m.name,
    release: m.release ? m.release.replaceAll("-", "/") : "",
    launchPrice: m.specView.launchPrice,
    display: m.specView.display,
    chip: m.specView.chip,
    gbSingle: m.specView.cpu?.gbSingle ?? null,
    gbMulti: m.specView.cpu?.gbMulti ?? null,
    modem: m.specView.cpu?.modem || "",
    downGbps: m.specView.cpu?.downGbps ?? null,
    ram: m.specView.ram,
    storage: m.specView.storage,
    camera: m.specView.camera,
    battery: m.specView.battery,
    weight: m.specView.weight,
    weightG: parseFloat(String(m.specView.weight || "").replace(/[^0-9.]/g, "")) || null,
    ip: m.specView.ip,
    felica: m.specView.felica,
    fiveG: m.specView.fiveG,
    buyNew: m.now.new?.price ?? null,
    buyUsed: m.now.used?.price ?? null,
    buyShops: m.now.new?.shopCount ?? 0,
    furima: m.furima?.median ?? null,
    rate: buyRate(m, m.now.new?.price ?? null),
    series: (() => {
      const pts = groupDailySeries(m.jans, "new")
        .map((s) => [s.date, s.max?.price ?? null]);
      const lastPriced = [...pts].reverse().find((p) => p[1] != null);
      if (lastPriced && lastPriced[0] < today) pts.push([today, lastPriced[1]]);
      return pts;
    })(),
  };
}
{
  const options = modelList.map((m) =>
    `<option value="${m.slug}">${esc(m.name)}</option>`).join("");
  const dataJson = JSON.stringify(compareData).replace(/</g, "\\u003c");
  const body = `<h1>2台スペック比較</h1>
<p>Xperiaの2機種を選び、スペックと買取価格・フリマ相場・価格推移を並べて比較できます。</p>
<div class="kv">
<label>機種A <select id="sel-a">${options}</select></label>
<label>機種B <select id="sel-b">${options}</select></label>
</div>
<div id="cmp-out"></div>
<script>
var DATA = ${dataJson};
var selA = document.getElementById("sel-a");
var selB = document.getElementById("sel-b");
function yen(n){ return n == null ? "—" : "¥" + n.toLocaleString("ja-JP"); }
function row(label, a, b){
  if ((a == null || a === "") && (b == null || b === "")) return "";
  return "<tr><th>" + label + "</th><td>" + (a == null || a === "" ? "—" : a) + "</td><td>" + (b == null || b === "" ? "—" : b) + "</td></tr>";
}
function rowNum(label, av, bv, fmt, higherWins){
  if (av == null && bv == null) return "";
  var ca = "", cb = "";
  if (av != null && bv != null && av !== bv) {
    var aWin = higherWins ? av > bv : av < bv;
    if (aWin) ca = "spec-win"; else cb = "spec-win";
  }
  var as = av == null ? "—" : fmt(av), bs = bv == null ? "—" : fmt(bv);
  return "<tr><th>" + label + "</th><td class='" + ca + "'>" + as + "</td><td class='" + cb + "'>" + bs + "</td></tr>";
}
function maxGb(s){ var m = String(s || "").match(/[0-9.]+/g); if (!m) return null; var v = Math.max.apply(null, m.map(Number)); return v >= 1000 ? v / 1000 : v; }
function rowMaxGb(label, a, b){
  if (!a && !b) return "";
  var av = maxGb(a), bv = maxGb(b), ca = "", cb = "";
  if (av != null && bv != null && av !== bv) { if (av > bv) ca = "spec-win"; else cb = "spec-win"; }
  return "<tr><th>" + label + "</th><td class='" + ca + "'>" + (a || "—") + "</td><td class='" + cb + "'>" + (b || "—") + "</td></tr>";
}
function render(){
  var a = DATA[selA.value], b = DATA[selB.value];
  if (!a || !b) return;
  var html = "<h2>スペックの比較</h2><p class='small'>" + a.name + " vs " + b.name + "（優れている側を強調表示。空欄は未確認）</p><table>";
  html += "<tr><th></th><th><a href='/xperia/" + selA.value + "/'>" + a.name + "</a></th><th><a href='/xperia/" + selB.value + "/'>" + b.name + "</a></th></tr>";
  html += rowNum("重さ", a.weightG, b.weightG, function(v){ return "約" + v + "g"; }, false);
  html += rowNum("バッテリー容量", a.battery, b.battery, function(v){ return v.toLocaleString("ja-JP") + "mAh"; }, true);
  html += rowNum("バッテリー容量／重さ", (a.battery && a.weightG) ? Math.round(a.battery / a.weightG * 10) / 10 : null, (b.battery && b.weightG) ? Math.round(b.battery / b.weightG * 10) / 10 : null, function(v){ return v + "mAh/g"; }, true);
  html += row("CPU（SoC）", a.chip, b.chip);
  html += rowNum("CPU性能 Geekbench 6 シングル（SoC平均）", a.gbSingle, b.gbSingle, function(v){ return v.toLocaleString("ja-JP"); }, true);
  html += rowNum("CPU性能 Geekbench 6 マルチ（SoC平均）", a.gbMulti, b.gbMulti, function(v){ return v.toLocaleString("ja-JP"); }, true);
  html += row("画面", a.display, b.display);
  html += rowMaxGb("メモリ（RAM）", a.ram, b.ram);
  html += rowMaxGb("ストレージ", a.storage, b.storage);
  html += row("カメラ", a.camera, b.camera);
  html += row("防水・防塵", a.ip, b.ip);
  html += row("おサイフケータイ", a.felica == null ? null : (a.felica ? "対応" : "非対応"), b.felica == null ? null : (b.felica ? "対応" : "非対応"));
  html += row("5G", a.fiveG == null ? null : (a.fiveG ? "対応" : "非対応"), b.fiveG == null ? null : (b.fiveG ? "対応" : "非対応"));
  html += row("モデム", a.modem, b.modem);
  html += rowNum("モデム理論最大下り", a.downGbps, b.downGbps, function(v){ return v + "Gbps"; }, true);
  html += row("発売日", a.release, b.release);
  html += rowNum("発売時価格", a.launchPrice, b.launchPrice, yen, false);
  html += "</table><h2>価格の比較</h2><table>";
  html += "<tr><th></th><th>" + a.name + "</th><th>" + b.name + "</th></tr>";
  html += rowNum("買取最高値（新品・未使用）", a.buyNew, b.buyNew, yen, true);
  html += rowNum("買取最高値（中古）", a.buyUsed, b.buyUsed, yen, true);
  html += rowNum("フリマ相場（中央値）", a.furima, b.furima, yen, true);
  html += rowNum("買取率", a.rate, b.rate, function(v){ return v + "%"; }, true);
  html += "</table>";
  if (a.buyNew != null && b.buyNew != null) {
    var d = a.buyNew - b.buyNew;
    html += "<p>買取最高値（新品・未使用）の差は " + yen(Math.abs(d)) + "（" + (d >= 0 ? a.name : b.name) + " が高い）です。</p>";
  }
  html += "<h2>買取最高値の推移</h2><div id='cmp-chart'></div>";
  document.getElementById("cmp-out").innerHTML = html;
  drawChart(a, b);
  try {
    var url = "/compare/?a=" + selA.value + "&b=" + selB.value;
    history.replaceState(null, "", url);
  } catch (e) {}
}
function drawChart(a, b){
  var dates = [];
  var seen = {};
  [a, b].forEach(function(m){ m.series.forEach(function(p){ if (!seen[p[0]]) { seen[p[0]] = 1; dates.push(p[0]); } }); });
  dates.sort();
  function val(m, d){ var v = null; m.series.forEach(function(p){ if (p[0] <= d && p[1] != null) v = p[1]; }); return v; }
  var vals = [];
  dates.forEach(function(d){ [val(a, d), val(b, d)].forEach(function(v){ if (v != null) vals.push(v); }); });
  var el = document.getElementById("cmp-chart");
  if (vals.length < 2 || dates.length < 2) { el.innerHTML = "<p class='small'>推移を表示できる記録がまだ十分にありません。</p>"; return; }
  var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals), span = (max - min) || 1;
  var W = 320, H = 120;
  function line(m, color){
    var pts = [];
    dates.forEach(function(d, i){
      var v = val(m, d);
      if (v == null) return;
      pts.push((4 + i / (dates.length - 1) * (W - 8)).toFixed(1) + "," + (H - 14 - (v - min) / span * (H - 24)).toFixed(1));
    });
    return pts.length ? "<polyline points='" + pts.join(" ") + "' fill='none' stroke='" + color + "' stroke-width='2'/>" : "";
  }
  el.innerHTML = "<svg width='" + W + "' height='" + H + "' viewBox='0 0 " + W + " " + H + "'>" + line(a, "#dc2626") + line(b, "#2563eb") + "</svg>"
    + "<div class='small'><span style='color:#dc2626'>■</span> " + a.name + " ／ <span style='color:#2563eb'>■</span> " + b.name + "</div>";
}
var params = new URLSearchParams(location.search);
if (params.get("a") && DATA[params.get("a")]) selA.value = params.get("a");
if (params.get("b") && DATA[params.get("b")]) selB.value = params.get("b");
if (selA.value === selB.value && modelListSecond()) selB.value = modelListSecond();
function modelListSecond(){ var keys = Object.keys(DATA); return keys.length > 1 ? keys[1] : null; }
selA.addEventListener("change", render);
selB.addEventListener("change", render);
render();
</script>`;
  const bySlug = Object.fromEntries(modelList.map((m) => [m.slug, m]));
  const pairs = [["1-viii","1-vii"],["10-vii","10-vi"],["1-vii","1-vi"],["10-vi","10-v"],["5-v","5-iv"],["ace-iii","ace-ii"],["1-viii","10-vii"],["1-vi","5-v"]]
    .filter(([a,b]) => bySlug[a] && bySlug[b]);
  const popular = `<h2>人気の2台比較</h2><p>重さ・バッテリー容量・CPU性能・画面・カメラ・防水と、買取最高値・フリマ相場を並べて比べられます。</p><ul>` +
    pairs.map(([a,b]) => `<li><a href="/compare/?a=${a}&amp;b=${b}">${esc(bySlug[a].name)} と ${esc(bySlug[b].name)} のスペック・価格比較</a>（<a href="/xperia/${a}/">${esc(bySlug[a].name)}の買取価格</a>／<a href="/xperia/${b}/">${esc(bySlug[b].name)}の買取価格</a>）</li>`).join("") +
    `</ul><h2>機種別の買取価格も確認する</h2><p>気になる機種は<a href="/ranking/">買取・性能ランキング</a>と各機種ページで、業者別の買取最高値と販売価格を確認できます。</p>`;
  page("compare/index.html", "/compare/", "2台スペック比較",
    "Xperiaの2機種を重さ・バッテリー・CPU性能などのスペックと買取価格・フリマ相場で比較。",
    body + popular, { active: "compare" });
}


// ---------- 検索 ----------
{
  const items = [];
  for (const m of modelList) {
    items.push({ name: m.name, sub: "機種", url: `/xperia/${m.slug}/`,
      buy: m.now.new?.price ?? null, sell: m.furima?.min ?? null,
      kw: (m.name + " " + m.slug).toLowerCase() });
    for (const j of m.jans) {
      items.push({ name: `${m.name} ${j.card.card_code || j.card.code}`,
        sub: [j.storage, j.card.part].filter(Boolean).join(" / "),
        url: `/xperia/${m.slug}/${j.card.code}/`,
        buy: janShopPrices(j, "new", latestDataDate).filter((r) => r.fresh)[0]?.price ?? null,
        sell: j.furima?.min ?? null,
        kw: (m.name + " " + j.card.name + " " + j.card.code + " " + (j.card.card_code || "")).toLowerCase() });
    }
  }
  const dataJson = JSON.stringify(items).replace(/</g, "\\u003c");
  const body = `<h1>検索</h1>
<p><input class="search-input" id="q" type="search" placeholder="機種名・型番・JANで検索" autocomplete="off"></p>
<div id="results"></div>
<script>
var ITEMS = ${dataJson};
var q = document.getElementById("q");
var out = document.getElementById("results");
function yen(n){ return n == null ? "" : "¥" + n.toLocaleString("ja-JP"); }
function render(){
  var t = q.value.trim().toLowerCase();
  var hits = t ? ITEMS.filter(function(x){ return x.kw.indexOf(t) >= 0; }) : ITEMS.slice(0, 60);
  out.innerHTML = hits.slice(0, 200).map(function(x){
    return '<div class="card"><div class="model-name"><a href="' + x.url + '">' + x.name + '</a></div>'
      + '<div class="small">' + x.sub + '</div>'
      + (x.sell != null ? '<div class="price-row"><span>販売価格（フリマ最安）</span><b>' + yen(x.sell) + '</b></div>' : '')
      + (x.buy != null ? '<div class="price-row"><span>買取価格（最高）</span><b>' + yen(x.buy) + '</b></div>' : '')
      + '</div>';
  }).join("") || "<p>該当する機種・商品がありません。</p>";
}
q.addEventListener("input", render);
render();
</script>`;
  page("search/index.html", "/search/", "検索",
    "Xperiaの機種名・型番・JANで買取価格とフリマ相場を検索。",
    body, { active: "search" });
}

// ---------- ポートフォリオ ----------
{
  const data = {};
  for (const m of modelList) {
    data[m.slug] = { code: m.slug, name: m.name,
      sell: m.furima?.min ?? null, buy: m.now.new?.price ?? null,
      url: `/xperia/${m.slug}/` };
    for (const j of m.jans) {
      data[j.card.code] = { code: j.card.code,
        name: `${m.name} ${j.card.card_code || j.card.code}`,
        sell: j.furima?.min ?? null,
        buy: janShopPrices(j, "new", latestDataDate).filter((r) => r.fresh)[0]?.price ?? null,
        url: `/xperia/${m.slug}/${j.card.code}/` };
    }
  }
  const dataJson = JSON.stringify(data).replace(/</g, "\\u003c");
  const body = `<h1>ポートフォリオ</h1>
<p>登録した機種・商品の販売価格（フリマ最安）と買取価格（最高）の合計を表示します。登録内容はこのブラウザに保存されます。共有・引き継ぎ用URLを使うと、別のブラウザへ移せます。</p>
<div id="pf-root"></div>
<script>window.__PF_DATA = ${dataJson};</script>`;
  page("mylist/index.html", "/mylist/", "ポートフォリオ",
    "登録したXperiaの販売価格と買取価格の合計。",
    body, { active: "mylist" });
}

// ---------- 固定ページ ----------
page("about/index.html", "/about/", "このサイトについて",
  `${SITE}の集計方法・価格の定義について。`,
  `<h1>このサイトについて</h1>
<h2>このサイトについて</h2>
<p>${SITE}は、日本で販売されたXperiaのスマートフォンを対象に、買取業者が公表している買取価格と、Yahoo!フリマの相場を毎日記録する非公式の観測サイトです。ソニーおよび各買取業者とは関係ありません。</p>
<h2>掲載価格の定義</h2>
<p>買取価格は、各業者が自社サイトで公表している「上限」買取価格です。実際の査定額は、本体の状態・付属品の有無・ネットワーク利用制限の状態などで下がります。</p>
<p>状態は「新品・未開封・未使用」と「中古」の2区分にそろえて記録しています。業者ごとに段の呼び名が違うため、各業者が公表する区分のうち、新品・未開封・未使用にあたる上限価格と、中古の上限価格を採用しています。</p>
<h2>最高値の決め方</h2>
<p>最高買取価格は、取得から7日以内の公表価格だけを対象に、その中で最も高い価格です。取得が古くなった価格は「確認中」として扱い、最高値の集計から外します。</p>
<p>同じ機種・容量・状態の価格が2社以上そろった場合は「比較」として表示し、1社だけの場合は「1社のみ掲載」と明記して表示します。</p>
<p>「前日比」は、前回取得した時点の最高値との差です。毎日記録しているため、通常は前日の最高値との差になります。</p>
<h2>買取率</h2>
<p>買取率は「買取最高値 ÷ 発売時価格」です。発売時価格はメーカー公式ストア等が発売時に公表した価格（SIMフリー版・税込）を使います。発売時価格を確認できない機種では買取率を表示しません。</p>
<h2>フリマ相場</h2>
<p>Yahoo!フリマの相場は、機種名で検索した出品のうち本体と判断できるものの価格の中央値です。買取価格（業者の上限価格）とは性質が違うため、並べて表示する際は差額として示しています。フリマ相場が買取最高値を下回る場合は、その旨を明示します。</p>
<h2>取得方法</h2>
<p>価格は各業者の公開ページから1日1回取得しています。取得先の負荷に配慮し、リクエスト間隔を空けて取得します。</p>
<p><a href="/">トップへ戻る</a></p>`);

page("privacy/index.html", "/privacy/", "プライバシーポリシー",
  `${SITE}のプライバシーポリシー。`,
  `<h1>プライバシーポリシー</h1>
<h2>アクセス解析と広告について</h2>
<p>当サイトでは、第三者配信の広告サービス（Google AdSense）を利用する場合があります。広告配信事業者は、ユーザーの興味に応じた広告を表示するためにCookieを使用することがあります。Cookieを無効にする方法や広告設定については、Googleの広告設定ページをご確認ください。</p>
<h2>個人情報の取り扱い</h2>
<p>当サイトは、氏名・住所などの個人情報を収集する機能を持ちません。お問い合わせでいただいたメールアドレスは、返信以外の目的では使用しません。</p>
<h2>免責事項</h2>
<p>当サイトに掲載する価格情報は、出典元の公開価格を記録したもので、正確性・最新性を保証するものではありません。当サイトの情報を利用して生じた損害について、運営者は責任を負いかねます。</p>
<h2>著作権について</h2>
<p>当サイトは非公式サイトであり、ソニーおよび各買取業者とは関係ありません。製品名・商品名などの権利は各権利者に帰属します。製品画像は出典元の掲載画像を参照表示しており、画像の権利も各権利者に帰属します。</p>`);

page("contact/index.html", "/contact/", "お問い合わせ",
  `${SITE}へのお問い合わせ。`,
  `<h1>お問い合わせ</h1>
<p>お問い合わせ：<a href="mailto:a84@muse.ai">a84@muse.ai</a></p>
<p>価格データの誤り・掲載内容に関するご指摘は、出典元の価格と照合のうえ、次回以降の記録で修正します。価格は1日1回の記録のため、現在の価格と異なる場合があります。あらかじめご了承ください。</p>
<p>権利者様からの掲載に関するご連絡がありましたら、内容を確認のうえ速やかに対応いたします。</p>
<p><a href="/about/">このサイトについて</a>／<a href="/">トップへ戻る</a></p>`);

page("pr/index.html", "/pr/", "PR表記",
  `${SITE}の広告・アフィリエイトプログラムに関する表記。`,
  `<h1>PR表記</h1>
<h2>広告について</h2>
<p>当サイトでは、第三者配信の広告サービス（Google AdSense）を利用しています。広告配信事業者は、ユーザーの興味に応じた広告を表示するためにCookieを使用することがあります。Cookieを無効にする方法や広告設定については、Googleの広告設定ページをご確認ください。</p>
<h2>価格データとの関係</h2>
<p>広告の掲載や収益の有無が、当サイトが記録する価格データに影響することはありません。価格は出典元の公開価格をそのまま記録し、掲載順は価格で決めています。</p>`);

// ---------- その他ファイル ----------
// IndexNow キーファイルを dist ルートへ配置する（Bing系検索エンジンへの即時通知用）。
writePage(`${INDEXNOW_KEY}.txt`, INDEXNOW_KEY);
writePage("site.webmanifest", JSON.stringify({
  name: SITE,
  short_name: "Xperia観測所",
  start_url: "/",
  display: "standalone",
  background_color: "#f8fafc",
  theme_color: "#20265c",
  icons: HAS_ICON ? [
    { src: `/icon-192.png?v=${ICON_V}`, sizes: "192x192", type: "image/png" },
    { src: `/icon-512.png?v=${ICON_V}`, sizes: "512x512", type: "image/png" },
    { src: `/icon-maskable-512.png?v=${ICON_V}`, sizes: "512x512", type: "image/png",
      purpose: "maskable" },
  ] : [],
}, null, 2) + "\n");
writePage("style.css", CSS);
fs.mkdirSync(path.join(DIST, "assets"), { recursive: true });
writePage("assets/app.js", APP_JS);
// サイトアイコン（assets/icon/*.b64 があれば dist ルートへ配置する。
// アイコン未作成の間はスキップする）
// ヘッダーバナー（やらおん式のキャラ絵ヘッダー、2026-12-09 社長指示）を
// dist/assets/header.webp へ配置する。
const HEADER_B64 = path.join(BASE, "assets", "header.webp.b64");
if (fs.existsSync(HEADER_B64)) {
  const dst = path.join(DIST, "assets");
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, "header.webp"),
    Buffer.from(fs.readFileSync(HEADER_B64, "utf8").replace(/\s+/g, ""), "base64"));
}
const ICON_SRC = path.join(BASE, "assets", "icon");
if (fs.existsSync(ICON_SRC)) {
  for (const fn of fs.readdirSync(ICON_SRC)) {
    if (fn.endsWith(".b64")) {
      fs.writeFileSync(path.join(DIST, fn.slice(0, -4)),
        Buffer.from(fs.readFileSync(path.join(ICON_SRC, fn), "utf8")
          .replace(/\s+/g, ""), "base64"));
    }
  }
}

// 自前機種画像を dist/assets/model-img/ へ複写 (.webp / .webp.b64 両対応)
if (fs.existsSync(MODEL_IMG_SRC)) {
  const dst = path.join(DIST, "assets", "model-img");
  fs.mkdirSync(dst, { recursive: true });
  for (const fn of fs.readdirSync(MODEL_IMG_SRC)) {
    if (fn.endsWith(".webp")) {
      fs.copyFileSync(path.join(MODEL_IMG_SRC, fn), path.join(dst, fn));
    } else if (fn.endsWith(".webp.b64")) {
      fs.writeFileSync(path.join(dst, fn.slice(0, -4)),
        Buffer.from(fs.readFileSync(path.join(MODEL_IMG_SRC, fn), "utf8")
          .replace(/\s+/g, ""), "base64"));
    }
  }
}
writePage("ads.txt",
  "google.com, pub-9549524315892885, DIRECT, f08c47fec0942fa0\n");
// 存在しないURLが500になる問題の修正（2026-12-11品質チェックで発見、全サイト共通）。
// ルートに ErrorDocument が無いと Xserver 側で 500 になるため、生成した
// 404.html を明示的に紐付ける。
writePage(".htaccess", "ErrorDocument 404 /404.html\n" +
  "<IfModule mod_headers.c>\n" +
  "  <FilesMatch \"\\.webp$\">\n" +
  "    Header set Cache-Control \"public, max-age=604800\"\n" +
  "  </FilesMatch>\n" +
  "</IfModule>\n");
writePage("404.html", layout({
  title: "ページが見つかりません", desc: "お探しのページは見つかりませんでした。",
  path: "/404.html",
  body: `<h1>ページが見つかりません</h1><p><a href="/">トップへ戻る</a>／<a href="/ranking/">ランキング</a></p>`,
}));
writePage("robots.txt",
  `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
writePage("sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemapUrls.map((u) => `<url><loc>${ORIGIN}${u}</loc><lastmod>${today}</lastmod></url>`).join("\n") +
  `\n</urlset>\n`);

{
const unknown = cards.filter((c) => modelKey(c.name) === "xperia");
if (unknown.length) {
console.warn(`[警告] 機種同定できなかった商品 ${unknown.length}件: ` +
unknown.slice(0, 5).map((c) => c.name).join(" / "));
}
}
console.log(`generated: ${sitemapUrls.length} pages (models=${modelList.length}, jans=${cards.length}, shops=${SHOPS.length}) -> ${DIST}`);

// ---------- リンク整合性ガード（全観測所共通のPDCA） ----------
{
  const htmlFiles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".html")) htmlFiles.push(p);
    }
  };
  walk(DIST);
  const resolveInternal = (raw) => {
    const p = raw.split("#")[0].split("?")[0];
    if (!p) return true;
    if (p === "/") return fs.existsSync(path.join(DIST, "index.html"));
    const rel = p.replace(/^\//, "");
    if (p.endsWith("/")) return fs.existsSync(path.join(DIST, rel, "index.html"));
    if (rel.split("/").pop().includes("."))
      return fs.existsSync(path.join(DIST, rel));
    return fs.existsSync(path.join(DIST, rel, "index.html")) ||
      fs.existsSync(path.join(DIST, rel));
  };
  const deadLinks = new Map();
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
      const href = m[1];
      if (href.startsWith("//")) continue;
      if (!resolveInternal(href)) {
        deadLinks.set(href, (deadLinks.get(href) || 0) + 1);
      }
    }
  }
  console.log(`[リンクガード] 内部リンク総点検: 対象 ${htmlFiles.length} ページ / リンク切れ ${deadLinks.size} 件`);
  if (deadLinks.size) {
    const list = [...deadLinks.entries()]
      .map(([h, n]) => `${h}（${n}ページから参照）`).join(", ");
    console.warn(`⚠⚠⚠ [リンクガード] 内部リンク切れ ${deadLinks.size} 件: ${list}`);
  }
}
