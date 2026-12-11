// Xperia観測所 ステージング検証（生成後に実行する）
// 使い方: node scripts/generate_site.mjs && node scripts/verify_site.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(BASE, "site-build", "dist");
const htmlFiles = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".html")) htmlFiles.push(p);
  }
};
walk(DIST);

let fail = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${extra ? " " + extra : ""}`);
  if (!cond) fail++;
};
const count = (re) => htmlFiles.filter((f) =>
  re.test(fs.readFileSync(f, "utf8"))).length;
const n = htmlFiles.length;

check("生成ページ数", n > 0, `${n}ページ`);
check("手動広告スロット（div.ad-slot）全ページ", count(/class="ad-slot[ "]/) === n);
check("スロットID 9533069498 全ページ", count(/data-ad-slot="9533069498"/) === n);
check("発行者 ca-pub-9549524315892885 全ページ",
  count(/ca-pub-9549524315892885/) === n);
check("auto+全幅レスポンシブ 全ページ",
  count(/data-ad-format="auto" data-full-width-responsive="true"/) === n);
check("ヘッダー追従なし（position:sticky 0件）",
  count(/position:\s*sticky/) === 0);
check("下部固定ナビ 全ページ", count(/class="bottom-nav"/) === n);
check("PWAマニフェスト参照 全ページ", count(/site\.webmanifest/) === n);
check("検索リンク 全ページ", count(/href="\/search\/"/) === n);
check("ポートフォリオリンク 全ページ", count(/href="\/mylist\/"/) === n);
check("未取得ラベルなし",
  count(/価格未取得|掲載中の価格はありません|現在、掲載中の買取価格/) === 0);
for (const f of ["site.webmanifest", "robots.txt", "sitemap.xml", "style.css",
  "assets/app.js", "search/index.html", "mylist/index.html",
  "ranking/index.html", "compare/index.html", "xperia/index.html"]) {
  check(`存在 ${f}`, fs.existsSync(path.join(DIST, f)));
}
const keyFiles = fs.readdirSync(DIST)
  .filter((f) => /^[0-9a-f]{32}\.txt$/.test(f));
check("IndexNowキーファイル", keyFiles.length === 1, keyFiles.join(","));
if (keyFiles.length === 1) {
  const body = fs.readFileSync(path.join(DIST, keyFiles[0]), "utf8").trim();
  check("IndexNowキー内容一致", body === keyFiles[0].replace(".txt", ""));
}
const sitemap = fs.readFileSync(path.join(DIST, "sitemap.xml"), "utf8");
// 404.html は sitemap に載せないため、ページ数-1 と一致するのが正常。
const sitemapN = (sitemap.match(/<url>/g) || []).length;
check("sitemap URL数=ページ数-1（404除く）", sitemapN === n - 1,
  `${sitemapN}/${n}`);
// インラインJSの構文チェック（検索・ポートフォリオ・比較）
for (const rel of ["search/index.html", "mylist/index.html", "compare/index.html"]) {
  const html = fs.readFileSync(path.join(DIST, rel), "utf8");
  let ok = true;
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    try { new Function(m[1]); } catch (e) { ok = false; console.log(e.message); }
  }
  check(`インラインJS構文 ${rel}`, ok);
}
try {
  new Function(fs.readFileSync(path.join(DIST, "assets/app.js"), "utf8"));
  check("app.js構文", true);
} catch (e) { check("app.js構文", false, e.message); }


// Xperia追加チェック
check("姉妹サイトにXperia（サイドバー内）全ページ",
  count(/xperia\.kurousagi-investor\.com/) === n);
check("姉妹サイトにGalaxy 全ページ",
  count(/galaxy\.kurousagi-investor\.com/) === n);
check("姉妹サイトにPixel 全ページ",
  count(/pixel\.kurousagi-investor\.com/) === n);
check("姉妹サイトにデジモン 全ページ",
  count(/digimon\.kurousagi-investor\.com/) === n);
const SISTER_DOMAINS = ["rabuka", "horoka", "aikatsu", "aipri", "shadoba",
  "mtg", "motorola", "gundam", "pixel", "galaxy", "digimon", "xperia"];
for (const d of SISTER_DOMAINS) {
  check(`姉妹サイト ${d} 全ページ`,
    count(new RegExp(d + "\\.kurousagi-investor\\.com")) === n);
}
check("姉妹サイトに本家 全ページ",
  count(/href="https:\/\/kurousagi-investor\.com\//) === n);
check("姉妹サイトにポイ活ラボ 全ページ",
  count(/poikatsu-lab\.blog/) === n);
// 姉妹サイト・法務・連絡先はサイドバー（メニュー）内のみで、
// トップ本文（<main>内）に出さない
{
  const index = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
  const main = index.slice(index.indexOf("<main>"), index.indexOf("</main>"));
  check("トップ本文に姉妹サイトリンクなし",
    !/kurousagi-investor\.com|poikatsu-lab\.blog/.test(main));
  const nav = index.slice(index.indexOf('id="main-nav"'),
    index.indexOf("</nav>"));
  check("サイドバーに法務・連絡先（about/pr/privacy/contact）",
    ["/about/", "/pr/", "/privacy/", "/contact/"]
      .every((h) => nav.includes(`href="${h}"`)));
}
const css = fs.readFileSync(path.join(DIST, "style.css"), "utf8");
check("CSS position:sticky 0件", !/position:\s*sticky/.test(css));
check("表スマホ横スクロールCSS（720px以下）",
  /@media\(max-width:720px\)\{table\{display:block;overflow-x:auto/.test(css));
check(".hero-price line-height明示（.hero衝突回避）",
  /\.hero-price\{[^}]*line-height:/.test(css));
const appJs = fs.readFileSync(path.join(DIST, "assets/app.js"), "utf8");
check("ポートフォリオ保存キー xperia-mylist", appJs.includes("xperia-mylist"));
check("sitemap ORIGIN xperia",
  sitemap.includes("https://xperia.kurousagi-investor.com/"));
// ads.txt
check("存在 ads.txt", fs.existsSync(path.join(DIST, "ads.txt")));
if (fs.existsSync(path.join(DIST, "ads.txt"))) {
  check("ads.txt内容",
    fs.readFileSync(path.join(DIST, "ads.txt"), "utf8").trim() ===
    "google.com, pub-9549524315892885, DIRECT, f08c47fec0942fa0");
}
// 業者6社ページ＋一覧
for (const shop of ["guestmobile", "keitaispace", "mobileone", "linxas",
    "rudeya", "twinkle"]) {
  check(`業者ページ /shop/${shop}/`,
    fs.existsSync(path.join(DIST, "shop", shop, "index.html")));
}
check("業者一覧 /shops/", fs.existsSync(path.join(DIST, "shops/index.html")));
// 内部リンク切れ0
{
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
  const dead = new Map();
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
      if (m[1].startsWith("//")) continue;
      if (!resolveInternal(m[1])) dead.set(m[1], (dead.get(m[1]) || 0) + 1);
    }
  }
  check("内部リンク切れ0", dead.size === 0,
    [...dead.entries()].map(([h, c]) => `${h}(${c})`).join(","));
}

console.log(fail ? `\n${fail}件 FAIL` : "\nALL PASS");
process.exit(fail ? 1 : 0);
