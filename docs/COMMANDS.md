# コマンドリファレンス

有馬記念分析システムのコマンド完全リファレンスです。

## 目次

- [Claude Code スキル](#claude-code-スキル)
- [CLIコマンド](#cliコマンド)
  - [学習データ収集](#学習データ収集)
  - [データ取得・抽出](#データ取得抽出)
  - [データインポート](#データインポート)
  - [一覧表示](#一覧表示)
  - [分析・予測](#分析予測)

---

## Claude Code スキル

Claude Code を使用すると、対話形式で簡単に操作できます。

スキルは `.claude/skills/<スキル名>/SKILL.md` に定義されており、
スラッシュコマンドではなく自然言語の依頼で発動します。

| スキル | 説明 |
|--------|------|
| fetch-data | JRA公式サイトから出馬表を取得してデータ抽出 |
| race-list | 登録済みレースを一覧表示し、予想を実行 |
| score-calc | 指定レースのスコアリングを実行 |
| horse-list | 登録済み馬の一覧を血統情報付きで表示 |
| pedigree-analysis | 種牡馬別の成績統計を表示 |
| course-analysis | 会場別コース適性分析（省略時は全会場） |
| db-import | 抽出済みJSONをデータベースにインポート |
| help | 使い方を表示 |

### スキルの使用例

```
# JRA出馬表からデータを取得（fetch-data スキル）
データ取得 https://www.jra.go.jp/JRADB/accessD.html?CNAME=pw01sde1012024122206

# 登録済みレースから予想したいレースを選択（race-list スキル）
レース一覧を見せて

# 特定レースのスコアを計算（score-calc スキル）
スコア計算 1
```

---

## CLIコマンド

CLIから直接実行する場合は、以下のコマンドを使用します。

```bash
# ビルド後
bun start <コマンド>

# 開発モード
bun dev <コマンド>
```

---

### データの棚卸し・再集計

#### `data-status`

蓄積データの棚卸しを表示します（ML設計の Step 0）。

```bash
bun start data-status
```

表示内容: レース数 / 出走行数 / 結果あり行数 / 登録馬・騎手・競馬場数 / 期間 /
芝ダ別・格付別の内訳 / 主要特徴量のnull率 / ML適合度

予想するレースは `fetch-jra` → `extract-html-only` → `import-url`（`fetch-data` /
`db-import` スキル）で入れます。MLの学習に使う過去の結果は
`fetch-results` → `import-results` で入れます。

#### `rebuild-stats`

保存済みレース結果から馬場別・コース別成績を全件再計算して置き換え、
`race_entries.win_odds` に結果由来の確定オッズが混入した状態をクリアします。

```bash
bun start rebuild-stats
```

---

### データ取得・抽出

#### `fetch-jra <url>`

JRA公式サイトの出馬表ページからHTMLを取得します。

```bash
bun start fetch-jra https://www.jra.go.jp/JRADB/accessD.html?CNAME=pw01sde1012024122206
```

**オプション:**
| オプション | 説明 | デフォルト |
|-----------|------|-----------|
| `-o, --output <file>` | 出力ファイルパス | `data/jra-page.html` |

---

#### `extract-html <file>`

HTMLファイルから馬データを抽出し、データベースに登録します。

```bash
bun start extract-html data/jra-page.html
```

---

#### `extract-html-only <file>`

HTMLファイルから馬データを抽出し、JSONファイルに保存します（DB登録なし）。

```bash
bun start extract-html-only data/jra-page.html
```

**オプション:**
| オプション | 説明 | デフォルト |
|-----------|------|-----------|
| `-f, --format <format>` | 出力形式（detailed/summary/csv） | `detailed` |

---

#### `fetch-and-extract <url>`

JRA URLからHTMLを取得し、データを自動抽出します（一括処理）。

```bash
bun start fetch-and-extract https://www.jra.go.jp/JRADB/accessD.html?CNAME=pw01sde1012024122206
```

**オプション:**
| オプション | 説明 | デフォルト |
|-----------|------|-----------|
| `-o, --html-output <file>` | 取得したHTMLの保存先 | `data/jra-page.html` |
| `-f, --format <format>` | 出力形式（detailed/summary/csv） | `detailed` |

抽出したデータは `data/horse-extracted-data.json` に保存します。

---

#### `fetch-results <YYYY-MM>`

指定した月のレース結果ページ（1開催日・1会場で1ページ）を取得し、`data/results/` に保存します。
MLの学習には、全頭の着順・着差・走破タイムが載ったこのページが必要です。

```bash
bun start fetch-results 2026-12
bun start fetch-results 2026-12 --limit 10
```

**オプション:**
| オプション | 説明 | デフォルト |
|-----------|------|-----------|
| `--limit <n>` | この実行で送るリクエストの上限（1日の残り件数より大きくはできない） | 1日の残り件数 |

JRAのサイトの迷惑にならないよう、次の決まりをコードで守ります。

| 決まり | 内容 |
|--------|------|
| 間隔 | 1件ずつ、10秒以上あける。続けて実行しても同じ。`robots.txt` がより長い間隔を求めていれば従う |
| 件数 | 1日の合計で30件まで（一覧ページなども数える）。達したら、続きは翌日以降に取得する |
| 時間帯 | 土日と開催日の9時から18時まで（日本時間）は取得しない |
| 取り直し | 保存済みのページは取得しない。続きは次の実行で取る |
| 対象 | 前日までの開催日だけ（当日は結果が出そろっていないため） |
| 停止 | 制限・拒否の応答や通信エラーが返ったら、再試行せずその場で終わる |
| 同時実行 | 同時に1つだけ動く。別の実行が動いている間は、1件も送らず失敗で終わる |

間隔と件数は、`data/results/.fetch-log.json` に残す送信の記録で、実行をまたいで守ります。
このファイルは消さないでください。
同時に動いていないことは `data/results.lock.sqlite` のロックで確かめます。
実行後もファイルは残りますが、次の実行の妨げにはなりません。

保存したページはJRAの著作物です。手元での分析だけに使い、公開・再配布しないでください
（`data/results/` は Git の対象外です）。

---

### データインポート

#### `import-results <path>`

保存済みのレース結果ページを取り込みます。`<path>` にはHTMLファイルか、それが並ぶディレクトリを指定します。

```bash
bun start import-results data/results
```

- 同じページを何度取り込んでも、レースや結果は重複しません。
- 登録済みのデータと結果ページが食い違うときは、結果ページを正として直します。
  - 同じ日・同じ会場の別のレースに入っていた馬は、正しいレースへ移します。オッズや通算成績など、出馬表にしかない値は引き継ぎます。
  - 出走していない馬に結果が付いていれば、その出走を結果とスコアごと消します。
  - 出走馬がいなくなったレースは消します。
- 出走馬を1頭も読めないレースは取り込まず、件数と理由を表示します。
- 取り込み後、馬場別・コース別の成績を再集計します。

---

#### `import-json <file>`

JSONファイルからデータをインポートします。

```bash
bun start import-json data/sample_horses.json
```

---

#### `import-url <file>`

抽出済みJSONファイルをデータベースにインポートします。

```bash
bun start import-url data/horse-extracted-data.json
```

---

#### `add-horse <data>`

馬を手動で登録します。

引数はJSON文字列です（`ImportData.addSingleHorse` が `JSON.parse` します）。

```bash
bun start add-horse '{"name":"馬名","birthYear":2020,"sex":"牡","sire":"父名","mare":"母名","maresSire":"母父名","trainer":"調教師名"}'
```

**例:**
```bash
bun start add-horse '{"name":"テスト馬","birthYear":2020,"sex":"牡","sire":"ディープインパクト","mare":"母馬名","maresSire":"キングカメハメハ","trainer":"調教師名"}'
```

---

### 一覧表示

#### `horses`

登録済み馬の一覧を表示します。手動入力のガイドも表示されます。

```bash
bun start horses
```

**出力例:**
```
ID | 馬名           | 生年 | 性別 | 父            | 調教師
---+---------------+------+------+---------------+-------
1  | アーモンドアイ  | 2015 | 牝   | ロードカナロア | 国枝栄
2  | コントレイル   | 2017 | 牡   | ディープインパクト | 矢作芳人
```

---

#### `jockeys`

登録済み騎手の一覧を表示します。

```bash
bun start jockeys
```

---

#### `show-horses`

登録済み馬の一覧を血統情報付きで表示します。

```bash
bun start show-horses
```

---

#### `show-sires`

種牡馬別の成績統計を表示します。

```bash
bun start show-sires
```

---

### 分析・予測

#### `performance [horse_name]`

馬の過去戦績を分析します。馬名を指定しない場合は全馬を分析します。

```bash
# 全馬の戦績
bun start performance

# 特定の馬
bun start performance アーモンドアイ
```

**分析内容:**
- 直近5戦の成績
- 総勝率・連対率・複勝率
- 馬場別適性

---

#### `track-analysis`

馬場状態別の成績分析を実行します。

```bash
bun start track-analysis
```

**分析内容:**
- 良・稍重・重・不良の各馬場での成績
- パフォーマンス評価（優秀/良好/普通/要注意）
- 最適馬場の判定

---

#### `course-analysis [venue]`

会場別コース適性分析を実行します。会場を省略した場合は全会場の成績を表示します。

```bash
# 特定会場の分析
bun start course-analysis 中山

# 全会場の分析
bun start course-analysis
```

**分析内容:**
- 指定会場での過去成績
- 芝レース適性
- 適性スコア（上位10頭をランキング表示）

---

#### `score`

10要素スコアリングモデルで総合評価を算出します。

```bash
bun start score
```

**オプション:**
| オプション | 説明 |
|-----------|------|
| `-r, --race <id>` | レースIDを指定 |
| `-l, --list` | 登録済みレース一覧を表示 |

**スコア構成（10要素）:**
- 直近成績（22%）
- コース適性（15%）
- 距離適性（12%）
- 上がり3F能力（10%）
- G1実績（5%）
- ローテ適性（10%）
- 馬場適性（5%）
- 騎手能力（8%）
- 調教師（8%）
- 枠順効果（5%）

---

#### `predict`

1レースの予測を、確率の表と買い目の判定で表示します。予測の方式は `ml` と同じです。

```bash
bun start predict --race <レースID>
```

**予測内容:**
- 馬ごとの最終の単勝確率・複勝確率と、ML順位・人気・判定（MLと人気の見方が合っているか）
- 上位3頭について、MLが評価した点（評価を上げた点と下げた点）
- 本命候補（最終の単勝確率の上位3頭）
- 市場より高く評価している馬
- 買い目の判定（買い／見送り／判定なし）。買いのときだけ、複勝◎とワイド◎-○を挙げる（[判定の条件](MODELS.md#買い目の判定)）
- 穴馬候補（6番人気以下で、人気の割に評価が高い馬。印と買い目には使わない）

結果がまだ登録されておらず、全頭の人気が分かるレースでは、穴馬候補の評価を記録します。
もう一度実行すると、その時点で登録されている人気での評価に置き換わります。穴馬候補が当たっているかは [`longshots`](#longshots) で確かめられます。

---

#### `longshots`

穴馬候補が当たっているかを確かめます。

```bash
bun start longshots
```

1. 結果ページを取り込み済みで、まだ記録の無いレースを評価し、記録に足します。
2. 候補と候補以外について、頭数・勝率・回収率を並べて表示します。候補以外は、記録したレースの6番人気以下で、候補にならなかった馬です。

- 週に1回ほど、`bun start import-results data/results` で結果を取り込んだあとに実行すると、記録がたまっていきます。`predict` を実行しなかったレースも記録されます。
- 評価にはそのレースの開催日より前の結果だけを使います。結果を取り込んだあとに実行しても、その結果は評価に混ざりません。
- 結果を取り込んだレースの記録は、あとから書き換えません。
- 結果ページから着順か人気を読み取れない馬がいたレースは、成績に入れません。取り込み直して全頭を読み取れると、成績に入ります。
- 記録するのは2026年12月21日以降のレースだけです（`predict` も同じ）。それより前のレースは選び方を決めるのに使ったので、数えると成績が良く見えすぎます。

選び方と成績の読み方は [MODELS.md](MODELS.md#穴馬候補) を参照してください。

---

#### `ml`

機械学習モデルで予測を実行します。

```bash
bun start ml
```

**オプション:**
| オプション | 説明 |
|-----------|------|
| `-r, --race <id>` | レースIDを指定 |
| `-t, --train` | モデルを訓練のみ実行 |
| `-c, --cross-check` | スコアリング結果とクロスチェック |
| `-V, --validate` | walk-forward 検証と採用ゲート判定を実行 |
| `-b, --blocks <number>` | walk-forward の分割数（既定 5） |
| `-m, --min-train <number>` | 検証ブロックを開始するのに必要な最小学習レース数（既定 150） |

**アルゴリズム:**
- ML評価: 人気・オッズを使わない条件付きロジット（レース単位の softmax 尤度）
- 最終の単勝確率: ML評価と市場の確率を4対6で混ぜる（人気もオッズも無いレースはML評価のまま）
- 複勝: 最終の単勝確率から Harville 式で計算
- walk-forward 検証（詳細は [MODELS.md](MODELS.md)）
- L2強度 λ は **学習データの内側分割** で自動選択（`--train` / `--race` / `--validate` で共通。検証ブロックは使わない）

```bash
bun start ml --validate                  # 既定（5ブロック / 最小学習150レース）
bun start ml --validate --min-train 0    # 学習が少ないブロックも評価に含める
```

> `--min-train` を下回るブロックはスキップされ、総合指標・較正テーブルからも除外される。
> スキップしたブロックは理由つきで一覧表示される。

---

## コマンド一覧表

| コマンド | 説明 | 実装状態 |
|---------|------|---------|
| `data-status` | 蓄積データの棚卸し | 実装済み |
| `rebuild-stats` | 馬場別・コース別成績の再構築 | 実装済み |
| `fetch-jra` | JRA URLからHTML取得 | 実装済み |
| `extract-html` | HTMLからデータ抽出（DB登録） | 実装済み |
| `extract-html-only` | HTMLからデータ抽出（JSON保存） | 実装済み |
| `fetch-and-extract` | 取得＋抽出の一括処理 | 実装済み |
| `fetch-results` | レース結果ページを月単位で取得 | 実装済み |
| `import-results` | レース結果ページをDBにインポート | 実装済み |
| `import-json` | JSONインポート | 実装済み |
| `import-url` | 抽出JSONをDBにインポート | 実装済み |
| `add-horse` | 馬の手動登録 | 実装済み |
| `horses` | 馬一覧表示 | 実装済み |
| `jockeys` | 騎手一覧表示 | 実装済み |
| `show-horses` | 馬一覧（血統付き） | 実装済み |
| `show-sires` | 種牡馬統計表示 | 実装済み |
| `performance` | 戦績分析 | 実装済み |
| `track-analysis` | 馬場分析 | 実装済み |
| `course-analysis` | コース分析 | 実装済み |
| `score` | スコアリング | 実装済み |
| `predict` | 1レースの予測と買い目の判定 | 実装済み |
| `longshots` | 穴馬候補の記録と成績の表示 | 実装済み |
| `ml` | 機械学習予測 | 実装済み |
| `backtest` | 過去レースでの予測精度検証 | 実装済み |
| `optimize-weights` | 過去データからの重み最適化 | 実装済み |
