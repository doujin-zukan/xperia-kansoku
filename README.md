# Xperia買取＆販売価格観測所

https://xperia.kurousagi-investor.com/

日本で販売されたソニー Xperia スマートフォン（Xperia 1／5／10系・Ace・8・
XZ2／XZ3・PRO／PRO-I、約35機種・344商品見込み）について、買取業者が公表している
上限買取価格と、Yahoo!フリマの相場（販売価格）を毎日記録する価格観測サイト。
Galaxy観測所・Pixel観測所・モトローラ観測所と同型の構成。

## 構成

- `scripts/collect.py` — マスター（ラクウル）＋フリマ相場の収集（フェーズ1）
- `scripts/collect_buy.py` — 買取6出典（ゲストモバイル／携帯空間／
  ドラゴンモバイル／リンクサス／買取ルデヤ／トゥインクルモバイル）の収集。
  買取楽園は取得方式未確定のため含めない（research-sources.md 参照）
- `scripts/collect_specs.py` — スペック収集。日次では回さず、新機種追加時に手動実行する
- `scripts/generate_site.mjs` — サイト生成（`site-build/dist/` へ出力）。
  Galaxy観測所の生成器を流用しXperia適応。機種同定 `modelKey()` は
  collect.py の model_key と出力文字列を一致させること
  （世代はローマ数字小文字、例 `xperia 1 viii` / `xperia 10 iii lite` /
  `xperia ace iii` / `xperia pro-i`。空白なし表記 Xperia1V と
  Mark表記 Xperia1M6 も同じキーに寄せる）
- `scripts/verify_site.mjs` — 生成後の検証（広告スロット・リンク切れ・
  sticky 0件・姉妹サイト一覧・表スクロールCSS・ads.txt・sitemap一致など）
- `scripts/deploy_ftp.py` — FTP差分同期デプロイ
- `scripts/db_io.py` — DBのSQLダンプ入出力（リポジトリには `data/kansoku.sql` を持つ）
- `assets/icon/*.b64` / `assets/header.webp.b64` — 生成器が dist へ配置する画像。
  無い間は自動でスキップされ、生成・検証は通る
- `data/kansoku.sql` — 価格DBのダンプ（Actionsが restore → 収集・生成 → dump して
  コミットし直す）
- `data/release_dates.json` — 発売日データ（無い場合も生成可）

手動広告スロット（9533069498 / ca-pub-9549524315892885、auto＋全幅レスポンシブ）は
生成器の既定値として全ページ main 冒頭（div.ad-slot）に入る。
`ADSENSE_CODE` / `ADSENSE_SLOT_HTML` があればそちらが優先されるが、Secrets未登録でも
既定スロットが出る。ヘッダーは非追従、下部固定ナビあり、姉妹サイト・法務・連絡先は
サイドバー（メニュー）内のみ。ads.txt も生成器が出力する。

在庫0（フリマ出品0）の販売価格はNULL扱いで、表示は直近の在庫あり価格＋記録日。
フリマ最安は中央値の35%未満を小物・ジャンクとして除外する。
比較グラフは最後の記録価格を今日まで延長する。

## 日次更新

GitHub Actions `daily-update` が毎日07:00 JSTに
収集→生成→検証→FTPデプロイ→IndexNow通知→DBコミットを実行する。
手動実行（workflow_dispatch）も可能。timeout 120分、permissions contents:write。

必要なSecrets: `FTP_HOST` / `FTP_USER` / `FTP_PASSWORD`
（`ADSENSE_CODE` / `ADSENSE_SLOT_HTML` は任意）。

## ローカルでの生成・検証

```sh
python3 scripts/db_io.py restore   # kansoku.db が無い場合のみ
node scripts/generate_site.mjs
node scripts/verify_site.mjs
```

検証後は `site-build/dist/` を削除すること（再生成可能な生成物を残さない）。

## 申し送り

- 機種範囲・出典の実測は `research-sources.md`、経緯・状態は `STATUS.md` を参照。
- 容量表記が商品名に無い商品は名前照合系出典で価格が付かない場合がある。
  Xperiaはキャリア型番ごとに容量が固定される機種が多いため、容量は
  型番→スペック出典で補完する設計がフェーズ1側に必要。
- 機種カードの商品画像は出典の外部URLを参照している（自前配信は未実施）。
