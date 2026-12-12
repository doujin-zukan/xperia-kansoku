// CPU・モデム比較データ（2026-12-12 社長指示で追加）
// 搭載SoCは日本国内モデルの公表仕様に基づく対応表。裏取りできない機種は入れない（空欄）。
// Geekbench 6 スコアは NanoReview「Smartphone Processors Ranking」のSoC平均値
// （シングル/マルチ、2026-12-12取得 https://nanoreview.net/en/soc-list/rating ）。
// 機種・冷却・ファームウェアで実測は前後する。出典に無いSoCはスコア空欄。
// モデム名・理論最大下り速度はSoCベンダーの公表仕様。対応バンド・実速度は
// キャリアモデルと回線条件で変わるため、バンド一覧は載せない。
export const CPU_SPECS = {
 "1": {
  "chip": "Snapdragon 855",
  "gbSingle": 968,
  "gbMulti": 2731,
  "modem": "LTE（5Gは外付けモデム機のみ）",
  "fiveG": false,
  "downGbps": null
 },
 "5": {
  "chip": "Snapdragon 855",
  "gbSingle": 968,
  "gbMulti": 2731,
  "modem": "LTE（5Gは外付けモデム機のみ）",
  "fiveG": false,
  "downGbps": null
 },
 "8": {
  "chip": "Snapdragon 630",
  "gbSingle": null,
  "gbMulti": null,
  "modem": "LTE",
  "fiveG": false,
  "downGbps": null
 },
 "10-viii": {
  "chip": "Snapdragon 6 Gen 3",
  "gbSingle": 1013,
  "gbMulti": 3000,
  "modem": "5Gモデム内蔵",
  "fiveG": true,
  "downGbps": null
 },
 "1-viii": {
  "chip": "Snapdragon 8 Elite Gen 5",
  "gbSingle": 3639,
  "gbMulti": 11047,
  "modem": "Snapdragon X85 5G",
  "fiveG": true,
  "downGbps": 12.5
 },
 "10-vii": {
  "chip": "Snapdragon 6 Gen 3",
  "gbSingle": 1013,
  "gbMulti": 3000,
  "modem": "5Gモデム内蔵",
  "fiveG": true,
  "downGbps": null
 },
 "1-vii": {
  "chip": "Snapdragon 8 Elite",
  "gbSingle": 3013,
  "gbMulti": 9287,
  "modem": "Snapdragon X80 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "10-vi": {
  "chip": "Snapdragon 6 Gen 1",
  "gbSingle": 930,
  "gbMulti": 2700,
  "modem": "Snapdragon X62 5G",
  "fiveG": true,
  "downGbps": 2.9
 },
 "1-vi": {
  "chip": "Snapdragon 8 Gen 3",
  "gbSingle": 2203,
  "gbMulti": 6511,
  "modem": "Snapdragon X75 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "10-v-fun-edition": {
  "chip": "Snapdragon 695",
  "gbSingle": 905,
  "gbMulti": 2101,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "5-v": {
  "chip": "Snapdragon 8 Gen 2",
  "gbSingle": 2004,
  "gbMulti": 5311,
  "modem": "Snapdragon X70 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "10-v": {
  "chip": "Snapdragon 695",
  "gbSingle": 905,
  "gbMulti": 2101,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "1-v": {
  "chip": "Snapdragon 8 Gen 2",
  "gbSingle": 2004,
  "gbMulti": 5311,
  "modem": "Snapdragon X70 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "1-v-gaming-edition": {
  "chip": "Snapdragon 8 Gen 2",
  "gbSingle": 2004,
  "gbMulti": 5311,
  "modem": "Snapdragon X70 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "5-iv": {
  "chip": "Snapdragon 8 Gen 1",
  "gbSingle": 1662,
  "gbMulti": 4188,
  "modem": "Snapdragon X65 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "10-iv": {
  "chip": "Snapdragon 695",
  "gbSingle": 905,
  "gbMulti": 2101,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "ace-iii": {
  "chip": "Snapdragon 480",
  "gbSingle": 689,
  "gbMulti": 1597,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "1-iv": {
  "chip": "Snapdragon 8 Gen 1",
  "gbSingle": 1662,
  "gbMulti": 4188,
  "modem": "Snapdragon X65 5G",
  "fiveG": true,
  "downGbps": 10
 },
 "pro-i": {
  "chip": "Snapdragon 888",
  "gbSingle": 1500,
  "gbMulti": 3537,
  "modem": "Snapdragon X60 5G",
  "fiveG": true,
  "downGbps": 7.5
 },
 "5-iii": {
  "chip": "Snapdragon 888",
  "gbSingle": 1500,
  "gbMulti": 3537,
  "modem": "Snapdragon X60 5G",
  "fiveG": true,
  "downGbps": 7.5
 },
 "10-iii-lite": {
  "chip": "Snapdragon 690",
  "gbSingle": 780,
  "gbMulti": 1897,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "1-iii": {
  "chip": "Snapdragon 888",
  "gbSingle": 1500,
  "gbMulti": 3537,
  "modem": "Snapdragon X60 5G",
  "fiveG": true,
  "downGbps": 7.5
 },
 "10-iii": {
  "chip": "Snapdragon 690",
  "gbSingle": 780,
  "gbMulti": 1897,
  "modem": "Snapdragon X51 5G",
  "fiveG": true,
  "downGbps": 2.5
 },
 "ace-ii": {
  "chip": "MediaTek Helio P35",
  "gbSingle": null,
  "gbMulti": null,
  "modem": "LTE",
  "fiveG": false,
  "downGbps": null
 },
 "pro": {
  "chip": "Snapdragon 865",
  "gbSingle": 1169,
  "gbMulti": 3191,
  "modem": "Snapdragon X55 5G（外付け）",
  "fiveG": true,
  "downGbps": 7.5
 },
 "5-ii": {
  "chip": "Snapdragon 865",
  "gbSingle": 1169,
  "gbMulti": 3191,
  "modem": "Snapdragon X55 5G（外付け）",
  "fiveG": true,
  "downGbps": 7.5
 },
 "8-lite": {
  "chip": "Snapdragon 630",
  "gbSingle": null,
  "gbMulti": null,
  "modem": "LTE",
  "fiveG": false,
  "downGbps": null
 },
 "10-ii": {
  "chip": "Snapdragon 665",
  "gbSingle": null,
  "gbMulti": null,
  "modem": "LTE",
  "fiveG": false,
  "downGbps": null
 },
 "1-ii": {
  "chip": "Snapdragon 865",
  "gbSingle": 1169,
  "gbMulti": 3191,
  "modem": "Snapdragon X55 5G（外付け）",
  "fiveG": true,
  "downGbps": 7.5
 },
 "ace": {
  "chip": "Snapdragon 630",
  "gbSingle": null,
  "gbMulti": null,
  "modem": "LTE",
  "fiveG": false,
  "downGbps": null
 },
 "xz3": {
  "chip": "Snapdragon 845",
  "gbSingle": 566,
  "gbMulti": 2130,
  "modem": "Snapdragon X20 LTE",
  "fiveG": false,
  "downGbps": 1.2
 },
 "xz2-premium": {
  "chip": "Snapdragon 845",
  "gbSingle": 566,
  "gbMulti": 2130,
  "modem": "Snapdragon X20 LTE",
  "fiveG": false,
  "downGbps": 1.2
 },
 "xz2-compact": {
  "chip": "Snapdragon 845",
  "gbSingle": 566,
  "gbMulti": 2130,
  "modem": "Snapdragon X20 LTE",
  "fiveG": false,
  "downGbps": 1.2
 },
 "xz2": {
  "chip": "Snapdragon 845",
  "gbSingle": 566,
  "gbMulti": 2130,
  "modem": "Snapdragon X20 LTE",
  "fiveG": false,
  "downGbps": 1.2
 }
};
