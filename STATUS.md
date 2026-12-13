# Xperia観測所 STATUS

- 2026-12-10 12:52 調査開始。前例 motorola-kansoku/research-sources.md と ttp-applesama.md を読了。
- 調査方針: 全て通常HTTP(curl/urllib, ブラウザUA, 間隔1秒以上)。ブラウザ巡回なし。
- 項目: 1)機種マスター(ラクウル) 2)買取7社+403店 3)Yahoo!フリマ 4)スペック出典
- チェックポイントは本ファイルに節目ごとに追記する（最終報告に一極集中させない）。
- 2026-12-10 12:55 追加指示（ディスク満パン防止）受領。調査開始前チェックとして `df -h` を実測: /home/hatch は 150G中73G使用・**空き77G（49%）**。目安の空き30GBを大きく上回るため調査を継続可と判定。xperia-kansoku フォルダ自体は調査開始時点で 8.0K。
- 規律: 生データ(raw)・生成物・一時コピーは検証後にその場で削除する。保持はマスター/価格DB・画像原本など明示されたものだけ。research-sources.md に使用量見込み（画像総量・DBサイズ概算）を必ず記載する。
- 2026-12-10 12:52〜 ラクウル "Xperia" 系キーワード検索の実測スクリプト（scripts/probe_rakuuru.py）を実行中。
- 2026-12-10 13:00頃 マスター実測完了: ラクウル "Xperia" で347 JAN、本体344 JAN（モトローラ127の約2.7倍）。Z系・XZ1以前は0件。詳細ページは500エラーのため一覧情報でマスター化する方針を記録。
- 2026-12-10 13:05頃 買取7社＋403群の実測完了: 採用可6社（ゲストモバイル/携帯空間/ドラゴンモバイル/リンクサス/買取ルデヤ/トゥインクル※薄い）、買取楽園は取得方式未確定で要追加調査。イオシス・ゲオは403継続、じゃんぱらはメンテナンス継続。
- 2026-12-10 13:10頃 フリマ実測完了: 既存方式の埋め込みJSON抽出が無改造で動作。主要4機種でフィルタ後の中央値が成立。アクセサリ混入はモトローラより激しい旨を記録。
- 2026-12-10 13:15頃 スペック出典実測完了: ソニー公式 data.json（現行17モデル分を1ファイルで取得可）＋ GSMArena機種ページ直URLが採用可。容量は日本版出典必須の注意を記録。
- 2026-12-10 調査完了。成果物 research-sources.md に使用量見込み（画像約5MB/価格DB年間約30〜50MB推定/合計100MB未満）を含む全結果を記録。フォルダ使用量は128KB（保持はマスターJSON原典91KB・スクリプト・本書・STATUSのみ。生HTMLは保存なし）。

## フェーズ2 生成器・ワークフロー・検証（2026-12-11 07:28 JST開始）
- 手本 galaxy-kansoku（generate_site.mjs 1608行・verify_site.mjs・deploy_ftp.py・daily.yml・README）を流用しXperia適応。DBスキーマはGalaxy同一（cards/prices/furima_stats/runs/model_specs）、データレーン並行構築中のため検証はGalaxy kansoku.db代用（ステージングで機種名をXperiaへ置換）、最終統合は親。
- IndexNowキー（新規生成・32桁hex）: 76c5462cc0aa98c651c1b4c5838c818a （生成器が dist ルートへ <key>.txt として出す。公開前提の値で秘密情報ではない）
- 買取6社: ゲストモバイル/携帯空間/ドラゴンモバイル/リンクサス/買取ルデヤ/トゥインクル（買取楽園は出典未確定のため入れない。未知sourceは動的追加で価格を落とさない）。
- daily は 07:00 JST開始（cron `0 22 * * *`）、収集→生成→検証→FTP→IndexNow→DBコミット。
- 2026-12-11 フェーズ1構築開始。Galaxy scripts/db_io.py・スキーマ（cards/prices/furima_stats/runs/model_specs）を手本に、series=機種キーslug・series_name=機種名・part=キャリア・variant=容量・card_code=型番・name=ラクウル商品名（色含む）で格納する設計。買取楽園はWP REST検索・推測カテゴリ2件を再実測したが商品0件／フォールバック同一長のため見送り（取得方式未確定）。
- 2026-12-11 07:3x フェーズ2 実装完了（Galaxy生成器流用・Xperia適応）。
  - `scripts/generate_site.mjs`（1642行）: サイト名「Xperia買取＆販売価格観測所」、ORIGIN https://xperia.kurousagi-investor.com、IndexNowキー 76c5462cc0aa98c651c1b4c5838c818a をdistルートへ `<key>.txt` 出力。トップ機種カードは販売最安＋買取最高の2行ペア、機種ページ `/xperia/<slug>/`（例 1-viii / 10-iii-lite / ace-iii / pro-i）、容量グループ、JANページ、ランキング、ポートフォリオ `/mylist/`（localStorage `xperia-mylist`、合計・外す→元に戻す・共有URL）、検索 `/search/`、2台比較、業者6社ページ＋一覧、固定ページ（about/privacy/contact/pr）。
  - 機種同定 `modelKey()`: 世代はローマ数字小文字（`xperia 1 viii` 等）、空白なし表記（Xperia1V）とMark表記（Xperia1M6→1 vi）を同キーへ寄せ、Gaming/Fun Edition・Lite・Compact・Premium・Pro・PRO-Iを分離。ラクウル実名347件で検証し本体344件全て同定・35機種、同定不能は非スマホ3件（Xperia Touch/Ear/ケース）のみ。単体ケース26件PASS。**フェーズ1 collect.py の model_key と出力文字列の照合が統合時の必須確認**（関数冒頭コメントにも明記）。`I_Count` 表記（Xperia 1 I_Count等）は発売時期からIIIとみなして寄せている。
  - 買取6社の表示名マップ（guestmobile=ゲストモバイル/keitaispace=携帯空間/mobileone=ドラゴンモバイル/linxas=リンクサス/rudeya=買取ルデヤ/twinkle=トゥインクルモバイル）。DBに未知sourceがあっても落ちず業者として動的追加し警告を出す（価格を黙って落とさない）。表・release_dates.json が無くても生成可。容量・RAM抽出は Xperia表記（RAM/ROM・16GB+512GB・6.1型）に対応。
  - 手動広告スロット9533069498（ca-pub-9549524315892885、auto＋全幅レスポンシブ、main冒頭 div.ad-slot）を既定値で全ページ出力（Secrets非依存）。ads.txt（google.com, pub-9549524315892885, DIRECT, f08c47fec0942fa0）生成。ヘッダー非追従（position:sticky 0件）・下部固定ナビ・姉妹サイト（ラブカ/ホロカ/アイカツ/アイプリ/シャドバ/MTG/モトローラ/ガンダム/Pixel/Galaxy/デジモン/Xperia＋本家＋ポイ活ラボ）と法務/連絡先はサイドバー（☰）内のみでトップ本文に出さない。.hero-price分離＋line-height明示、表は720px以下で横スクロール。在庫0は販売NULL・直近在庫あり価格＋記録日表示（トップカードにも記録日明示）、フリマ最安は中央値35%未満除外、未取得ラベルなし空欄、比較・推移グラフは最後の記録価格を今日まで延長。PWAマニフェスト/sitemap/robots出力。assets/icon/*.b64・header.webp.b64 は有る場合のみ組み込む自動切替（有り/無し両方で生成・検証PASSを実証）。
  - `scripts/verify_site.mjs`（155行）: リンク切れ0、広告スロット全ページ、position:sticky 0件、姉妹サイト全14件＋トップ本文に姉妹リンクなし＋サイドバー法務/連絡先、表スクロールCSS、ads.txt内容、sitemap一致、下部ナビ/マニフェスト/検索/ポートフォリオ全ページ、インラインJS構文、業者6社ページ＋一覧、xperia-mylistキー。
  - `.github/workflows/daily.yml`: cron `0 22 * * *`（07:00 JST）、workflow_dispatch、permissions contents:write、timeout 120分、収集→生成→**検証**→FTP→IndexNow→DBコミット。collect_specs.py は日次で回さない。
  - `scripts/deploy_ftp.py`（Galaxy流用）、`README.md`。
  - 検証: Galaxy kansoku.db をコピー代用し、機種名はXperiaマスター実名344件・価格/フリマ/スペックはGalaxy値（買取楽園行は除外し6社化、在庫0ケースを1機種に合成）でステージング生成 **458ページ（35機種・344JAN・業者6社）・verify ALL PASS・リンク切れ0**。スマホ幅390px実レンダリング目視（トップ／Xperia 1 VIII機種ページ／ランキング）で文字重なりなし・表はみ出しなし・機種カード2行ペア表示OK（価格の組み合わせは代用DB由来で実勢ではない。機種画像は外部URL参照でヘッドレス撮影時は未表示）。ステージング一式・検証用distは削除済み。**実DBでの統合検証は親が後で実施**（data/には触れていない）。
- 2026-12-11 マスター構築: ラクウル原典347件→本体344 JAN・33機種（1 Pro含む）、除外3件（Touch/Ear/ケース）。容量は商品名107件＋型番表162件＋キャリア表58件＋Gaming Edition2件＋単一容量機種7件＝336/344件、未取得8件は全てXperia 1 VIIIキャリア版（SO-51G/SOG17/SB、容量の日本版出典未確認のため空欄）。画像URL 311/344件。
- 2026-12-11 買取6社収集完了: ゲストモバイル98行→564価格行（282 JAN×新品/中古）、携帯空間56カード→298行、トゥインクル6 JAN→6行、ドラゴンモバイル62商品→351行、リンクサス187行→538行（mineo/海外版等50件・曖昧2件除外）、ルデヤ19件→19行。買取価格付き331/344 JAN。価格0・50万円超のガード除外は0件（最高242,000円=1 VIII 1TB）。キャリア別価格が分離保持されることを1 Vで確認（docomo/au/SB/SIMフリーで異なる価格）。change-only記録を実装。
- 2026-12-11 フリマ収集完了: 49グループ（機種×容量）・生出品2,231件、除外はアクセサリ422/小額73/機種不明76/容量曖昧65/海外版24/他容量22/ジャンク下限外れ値1。相場成立46グループ→334 JANに中央値、空3グループ（Xperia 1 Pro 128GB・Xperia PRO 512GB・Xperia 1 VIII容量不明）。例: 1 V 256GB中央値50,000円（77件）、10 V 128GB 23,500円（82件）、Ace III 13,000円（74件）。
- 2026-12-11 スペック収集完了: ソニー公式data.json 15機種＋GSMArena補完13機種＝28/33機種がバッテリー・重さ・画面の全項目充足。欠落5機種（Xperia 1 Pro/8/8 Lite/Ace/Ace II）は日本専用でGSMArenaに機種ページ無し・ソニー公式にも無しのためNULL（無理に埋めていない）。容量はGSMArenaから取っていない。
- 2026-12-11 フェーズ1完了・検証: cards 344（33機種）/ prices 2,110行 / furima_stats 344 / runs 10 / model_specs 28。価格付き340/344 JAN（98.8%）、買取のみ331/344、フリマのみ334/344。価格なし4 JAN（1 VIIIソフトバンク版3件・1 Pro 1件）。スキーマはGalaxyと完全一致を確認。db_io dump→DB削除→restoreで全表件数一致を検証。change-onlyはトゥインクル再収集で stored=0・監査unchanged=6 を確認。全収集器に打ち切りガード（403/429/例外連続）実装済み。rawはマスター原典JSONのみ保持、一時ファイル削除済み。フォルダ使用量約1.5MB。
- 残課題: (1) Xperia 1 VIIIキャリア版8 JANの容量（日本版出典が取れればTYPE_STORAGEへ追加） (2) 買取楽園の取得方式 (3) スペック欠落5機種の日本版出典 (4) トゥインクルは6 JANのみで薄い（他カテゴリ未特定）。

- 2026-12-11 統合検証（実DB）：生成447ページ（35機種・344JAN・業者6社）verify ALL PASS（リンク切れ0、広告スロット全ページ、sticky 0件、ads.txt内容一致、姉妹14件サイドバー内のみ）。生成器は機種名から35機種に正規化（1 V Gaming Edition・10 V Fun Editionを分離。DB seriesは33機種、model_specsキーは生成器modelKeyと一致28機種分）。トップ2行ペア（販売フリマ最安＋買取最高）表示確認。検証用site-build削除済み。アイコン候補3案（icon-candidates/）作成済み。残る社長作業はアイコン選択とFTPパスワード入力のみ。

## フェーズ3 アイコン・ヘッダー組込（2026-12-11、社長がA案を選択）
- アイコンA案（フロストパープルの少女、白いX髪飾り＋縦3連レンズ）を社長が選択。`scripts/make_icon.py`（Pixel方式流用）で assets/icon/ に favicon.ico／favicon.png／apple-touch-icon.png／icon-192.png／icon-512.png／icon-maskable-512.png の .b64 一式を作成（通常版は顔＋X＋レンズのクロップ、maskableは全面80%縮小＋紫背景でセーフゾーン確保）。素材原本は icon-candidates/icon-source-a.webp.b64 に保管。プレビュー icon-candidates/icon-preview-512.png／icon-preview-48.png。
- ヘッダーバナー `scripts/make_header.py`（Pixel/Galaxy方式、2240x1120、キャラ左＋「Xperia／買取＆販売価格観測所」右、深紫グラデーション）で assets/header.webp.b64 作成（webp 112,654バイト）。プレビュー icon-candidates/header-preview.png（社長確認用）。
- 生成器は assets/icon/*.b64・assets/header.webp.b64 の自動切替組込済みのため生成器本体の変更なし。ads.txt出力（google.com, pub-9549524315892885, DIRECT, f08c47fec0942fa0）を再確認。
- 再生成447ページ（35機種・344JAN・業者6社）、verify_site.mjs **ALL PASS**（リンク切れ0、広告スロット9533069498全ページ、position:sticky 0件、ads.txt内容一致、姉妹14件サイドバー内のみ等）。distルートにアイコン一式、dist/assets/header.webp 配置を確認。
- スマホ幅390px実レンダリング目視（トップ／Xperia 1 VIII機種ページ／ランキング）：ヘッダーバナー表示OK、文字重なりなし、表のはみ出しなし、機種カード2行ペア表示OK。検証用site-build・一時スクショは削除済み。
- アップロード対象（リポジトリ投入用、22件・合計1,866,399バイト＝約1.78MiB、STATUS.md追記前実測）:
  .github/workflows/daily.yml（毎日07:00 JST開始＝cron `0 22 * * *`、workflow_dispatch付き。App権限の都合でブラウザ作成が確実）、
  README.md、STATUS.md、data/kansoku.sql、data/release_dates.json、
  scripts/collect.py、scripts/collect_buy.py、scripts/collect_specs.py、
  scripts/db_io.py、scripts/deploy_ftp.py、scripts/generate_site.mjs、
  scripts/verify_site.mjs、scripts/make_icon.py、scripts/make_header.py、
  assets/header.webp.b64、assets/icon/apple-touch-icon.png.b64、
  assets/icon/favicon.ico.b64、assets/icon/favicon.png.b64、
  assets/icon/icon-192.png.b64、assets/icon/icon-512.png.b64、
  assets/icon/icon-maskable-512.png.b64、
  icon-candidates/icon-source-a.webp.b64。
  除外: data/kansoku.db（daily.ymlがkansoku.sqlから復元）、data/raw/、
  research-sources.md、scripts/probe_*.py、icon-candidates/ の候補webp・プレビューpng。
- 残（親が実施）: リポジトリ作成・ファイル投入、サブドメイン
  xperia.kurousagi-investor.com 追加・無料SSL、FTPアカウント、
  Secrets（FTP_HOST/FTP_USERは親、FTP_PASSWORDは社長入力）登録、
  daily-update初回実行、本番で広告タグ＋配信＋ads.txt 200確認、
  Search Consoleサイトマップ送信・登録リクエスト、
  既存観測所の姉妹サイトへXperia追加、日報対象へ追加。
- 2026-12-11 リポジトリ投入: doujin-zukan/xperia-kansoku へ daily.yml を除く21件（1,865,468バイト）を push_files 一括投入、commit d3c927d1322fbf7bce17cee39ceb1c2da35432f3。リポジトリ一覧で21件・サイズ一致を確認。git直接はSSH接続不可・gh未認証のためコネクタ経路。daily.yml はブラウザ作成待ち（親手配）。

- 2026-12-11：存在しないURLが404でなく500になる欠陥の横展開修正。404.html生成が無かったため生成を追加し、生成器に `writePage(".htaccess", "ErrorDocument 404 /404.html\n")` をads.txt出力直後へ追加（node --check OK）。本番反映はdaily-update実行後。

## 2026-12-11 広告枠3枠化
- 社長指示（PVを下回る表示回数のサイトは広告数を増やし本家並みに近づける）を受け、生成器のlayoutに中盤枠（本文のh2区切り・約45%地点）と下部枠（フッター直前）を追加。main冒頭枠と合わせて1ページ3枠。ユニットは既存9533069498を再利用、追従型は使わない。ホロカのカードページ下部枠9754032555は維持し重複させない。ラブカは表示回数が本家並み（約3.9回/ページ）のため対象外。

## 2026-12-11 verify欠陥横展開修正（デジモンdaily #2失敗の横展開）
- verify_site.mjs: ad-slot正規表現を /class="ad-slot[ "]/ へ（3枠化の ad-slot-top 等に一致）、sitemap判定をページ数-1（404除く）へ。generate_site.mjs: 中盤広告がcompareページのscript内h2へ挿入されJSを壊していたため、script範囲内のh2を除外。ローカル生成＋verify ALL PASS確認後 push 62c900c。
- daily.yml の manifest git add 分離（存在時のみ追加）はローカル修正済みだが、コネクタにworkflows権限が無く未push（ブラウザ編集が必要）。リモートに data/deploy-manifest.json は存在するため現状のgit addは失敗しない。

## 2026-12-11 販売価格の出典追加（社長指示「販売が圧倒的に弱い」）
- 販売出典がYahoo!フリマのみだったため、にこスマ／楽天ラクマ／ヤフオク（即決・固定価格のみ）を
  scripts/collect_sale.py として追加。collect.py all から自動実行（ワークフロー変更なし）。
  通常HTTPのみ、403/429で出典打ち切り、SOLD・ジャンク・アクセサリ除外。
- 表示：機種・容量・JANページに「販売価格（出典別）」表（最安・中央値・件数・記録日・出典リンク）、
  トップの販売価格は全出典の最安＋出典名。sale_statsテーブル新設。
- 取得不可：イオシス403、じゃんぱら停止中、ゲオ403、メルカリ静的取得不可、
  ハードオフはrobotsで検索禁止、ブックオフはスマホ本体取扱なし。

## 2026-12-12 daily-update失敗の修正
- 失敗原因：姉妹サイト一覧からMTGを削除（231c729）した際、verify_site.mjs の SISTER_DOMAINS に "mtg" が残り、検証FAILでデプロイ前に停止していた。収集はOKでDBコミット（f99b0bc）は成功、本番は前日版のまま表示されていた。
- 修正：verify_site.mjs の SISTER_DOMAINS から "mtg" を除去。ローカル生成449ページ＋verify ALL PASS確認後push。

## 2026-12-12 CPU・モデム比較（社長指示）
- 性能ランキングに「CPU性能（Geekbench 6 マルチコア順）」表を追加。搭載SoC（日本国内モデル仕様の対応表 scripts/cpu_specs.mjs）・Geekbench 6シングル/マルチ（NanoReview SoC平均、2026-12-12取得、出典リンク明記）・モデム名・理論最大下り速度（SoCベンダー公表値）・買取最高値を表示。CPUランキング29機種（全35機種中、Xperia 1 ProはSoC裏取りできず空欄、他5機種はスコア出典なしで表外）。
- 2台比較と機種ページのスペック表にもCPUスコア・モデムを追加。対応バンドはキャリアモデルで変わるため一覧は載せず、公式仕様確認の注記を付けた。推測値は入れず、出典の無い項目は空欄。
- ローカル生成＋検証（verify ALL PASS、モトローラは生成器のリンク/ヒーローガード異常0）確認後push。本番反映はdaily-update手動実行が必要。

## 2026-12-12 フリマ・値動きランキング削除（社長指示）
- ランキングページから「フリマ最安ランキング」と「値動きランキング（買取最高値・前日比）」の2セクションを削除。トップの案内文とランキングページのメタ説明も「逆転・性能・バッテリー容量など」に更新。逆転ランキング・性能ランキング（CPU・モデム比較）は維持。
- ローカル生成＋verify ALL PASS、生成HTMLに削除対象見出し0件を実測。生成物は削除済み。本番反映はdaily-update手動実行が必要。

## 2026-12-13 機種画像の自前化（スマホ系3サイト、Xperia優先）
- 本番トップ外部画像35件（image.sofmap.com）を実測。カード系方式に準拠し、collect.py selfhost_all（collect.py all から実行）と生成器の自前優先・検証済み外部URLフォールバックを実装。保存は assets/model-img/<JAN>.webp、WebP q88・解像度維持（巨大原画のみ長辺1200px上限）、Actions実行時に取得してその場でcommit/pushする設計（ワークフロー変更なし）。
- 複合キー同定：JAN＝機種名+型番+キャリア+色/容量。取得元URLのstemが自分のJAN、またはstemのJANの機種（model_key）が一致する場合のみ採用。別機種33件（例 Xperia 1 VIIIに1 VII画像30件＋同定不能3件）は載せず未取得に倒した。altは「機種名 画像」「機種名 型番 画像」。
- ローカル実測：278件自前化（合計約1.1MB、ほぼ250x250）、生成449ページ・外部画像参照0・alt空欄0・画像リンク切れ0・verify ALL PASS。トップは35機種中32機種に自前画像、未取得3機種（Xperia 1 Pro／10 III Lite／8）は画像なし表示。
- 本番反映はdaily-update手動実行（dispatch）が必要。初回実行でActionsが278件取得・commitし、生成・FTPまで同runで反映される想定。

## 2026-12-13 型番パース失敗・収録漏れ横展開チェック（ラブカBP8 LLE欠落のPDCA）
- 実測: ラクウル現行347件→本体344件（33機種）＝DB344件、差分0件。除外3件はTouch（プロジェクター）・Ear・ケースで欠落なし。
- 見つけた同型リスク: ①Xperia 1 IXが「Xperia 1」に、Ace IVが「Ace」に誤合流（合成テストで再現。欠落より悪い）②5 VI/10 IX/XZ4/無印10が対象外除外 ③原典JSON再利用が本線で、原典が残る環境では新機種が永久欠落 ④除外が理由別件数のみ ⑤買取未照合・販売除外が無記録。
- 修正: ローマ数字ix〜xii・Mark9〜12・Ace IV以降・XZ4以降・無印10を同定／将来世代自動収録＋new_models警告（生成器も）、マスターは毎回再取得し失敗時のみ原典フォールバック、除外詳細・parse_dropped・truncated・fallback_rawをrunsへ、買取Matcher未照合記録、販売除外集計。生成448ページ・35機種（生成器）・344JAN・verify ALL PASS、site-build削除済み。
