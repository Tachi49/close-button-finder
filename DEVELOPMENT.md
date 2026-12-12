# 開発・検証

## 方針

配布物はビルド不要、外部ライブラリなし。実行時コードはルートのJS/CSS/HTMLとiconsのみ。開発用依存はpackage.jsonとpackage-lock.jsonで固定する。秘密情報、バックアップ、ブラウザープロファイル、検証時の画像はコミットしない。

- Node.js 22以降。
- `npm ci --ignore-scripts`。任意のインストールスクリプトは実行しない。
- `npx playwright install chromium`。Linuxで必要なシステムライブラリはPlaywrightの公式手順に従う。
- `npm test`（Windowsでは `test.bat` も可）: 検出・状態管理・権限・送信元境界・配布ファイルと再現可能ZIP、公開用エクスポート（`tools/export-public.cjs`）の検査。
- `test:release:audit` と `test:shadow` は `tests/preview.html` を使うため、初回と拡張の変更後は先に `npm run test:browser` を実行する。
- `npm run test:release:audit`: 2026-10-25の公開前監査で追加した回帰。検出の実DOM、設定フォーカス、小画面、非表示範囲内の後発modal、実MV3の前面modal順序・削除・初期注入・iframe・fullscreenを検証する。前4本は実DOM＋API模擬、最後の `modal-order-regressions.cjs` は隔離プロファイルの実MV3。Chrome123実機・物理ツールバー・スクリーンリーダーの代替ではない。
- `npm run test:browser`: 主にAPIを模擬し、実DOMでクリック透過、選択、Undo、静音、4K相当等を確認。最後のアニメーション試験は隔離プロファイルで実MV3を読み込む。
- `npm run test:review:modal`: 実MV3でnative modal自身・祖先の非表示拒否、可視案内と元の閉じるボタン、内部だけの非表示、非modal dialog・role=dialogの非表示とUndoを確認。Chrome指定・出力先指定は下記の実拡張試験と同じ。結果を分けるため、出力先を指定する場合は試験ごとに別フォルダーを使う。
- `npm run test:review:extension`: 生成×の競合・非表示失敗・キーボード初期選択を、ローカルfixtureと隔離プロファイルの実MV3拡張で確認。`KOKODA_CHROME_PATH`で拡張デバッグCDP対応のChromeを指定できる。テスト専用プロセスの`--enable-unsafe-extension-debugging`と`Extensions.loadUnpacked`を使い、通常のユーザープロファイルや設定は変更しない。`KOKODA_TEST_OUTPUT`で結果・画像の保存先を指定し、試験後は専用プロファイルを削除する。API模擬テストとは分けて記録する。
- `npm run test:extension`: 隔離プロファイルへ実MV3拡張を読み込み、実storage、iframe、バッジ、設定、広告耐久ラボを確認。未読込は既定で失敗。明示的な `KOKODA_ALLOW_EXTENSION_SKIP=1` の場合だけSKIP可能で、SKIPを成功とは扱わない。
- `node tests/performance-preview.cjs`: 短時間のヘッドレス計測。体感性能や長時間耐久の保証ではない。
- `KOKODA_PERF_FOCUS=1 KOKODA_PERF_REPETITIONS=2 KOKODA_PERF_TAG=normal-levels-stability node tests/performance-extension.cjs`: OFF／通常／LEVEL 1／LEVEL 2を重点比較。各条件20回の位相をずらしたクリックとマウス移動、1/4/6倍、普通／1000候補、2巡目はモード順序を反転。平均占有率、フレーム間隔p95・最大、50ms以上のタスク、入力配送遅延と次rAFまでの遅延を記録。次rAFは描画完了やINPではない。PowerShellでは各変数を `$env:変数名='値'` で設定する。
- `node tests/lifecycle-endurance.cjs`: 実拡張で60周（各LEVEL 20周）の強調・生成×・非表示・Undo／全体OFF復元、未使用×の撤去とEscを確認。OFF状態で隔離worldへ計測ラッパーを追加し、タイマー・rAF・MutationObserver・長寿命対象のイベントリスナーを検査する。10周ごとにGC後のDOM・heapを記録。計測コードは配布しない。`KOKODA_ENDURANCE_ROUNDS`で6〜300周に変更可能。結果はscreenshots/lifecycle-<version>.json。性能比較とは同時実行しない。
- `node tests/performance-extension.cjs`: 実拡張でCPU速度1/4/6倍制限、通常ページと画面外1000候補、OFF／通常／カオス標準／祭りを比較。結果はscreenshots/performance-extension.json。`KOKODA_PERF_RATES=6`で6倍だけ、`KOKODA_PERF_RELIEF=1`でLEVEL 1／2・静音・動き軽減の比較を実行（performance-relief.json）。低性能GPUや少ないRAMは再現しない。計測の解釈は[2.2.1時点の性能確認](docs/reports/PERFORMANCE_REVIEW.md)を参照（過去の版の記録）。
- 2.3.0の数値設定の比較は `KOKODA_PERF_AMOUNTS=1`。OFF／通常／0・24・96・180件の36条件を実行する。`KOKODA_PERF_REVERSE=1`で順序を反転できる。`KOKODA_PERF_TAG=amounts`のようにタグを付けると、過去の結果を上書きせずscreenshots/performance-<version>-<tag>.jsonへ保存する。レポートに実際に読み込んだ拡張のバージョン・配布ファイル一式のSHA-256を記録する。配布ZIPを試す場合は新規ディレクトリへ展開し `KOKODA_EXTENSION_PATH` に指定する。
- `node tests/detection-cadence-e2e.cjs`: 現行の実MV3拡張＋実設定UIで通常・移動中・追加判定無効・低い移動中頻度を検証。隔離worldに計測カウンターだけ追加し、候補判定の間隔を測る。CPU 1倍／6倍、スクロール追従、遅延DOM、OFF後停止。結果はscreenshots/detection-cadence-results.json。低性能実機の代替ではない。
- `node tests/performance-breakdown.cjs`: **2.3.0専用の過去比較**。展開した2.3.0配布物をKOKODA_EXTENSION_PATHへ指定する。その配布物からdist/diagnostic-breakdown-*へ**計測用コピー**を作り、候補判定・配置計算・文言抽選・弾幕DOM生成の時間を記録。位置追従周期100ms／500msを順序反転で各2回比較する。`KOKODA_PROFILE_POINTER=1`で6倍制限・ポインター移動中の追加比較。元ソースとZIPを編集せず、計測用コピーは配布しない。計測値の内包関係・限界・結果は[負荷内訳の記録](docs/reports/PERFORMANCE_BREAKDOWN.md)を参照。
- `npm audit`: 開発依存の既知脆弱性照合。アプリ自身の安全性を証明するものではない。

反復試験で各周の強調を一定時間表示する場合は `KOKODA_ENDURANCE_DWELL_MS=2500` を追加する（0〜10000ms）。その場合は `lifecycle-<version>-settled.json` へ保存し、高速反復の記録を上書きしない。単発の遅いフレームを再確認するときは性能試験の `KOKODA_PERF_MODES=manual-level-1`、`KOKODA_PERF_ORDINARY_ONLY=1`、`KOKODA_PERF_RATES=4,6` 等で条件を絞れる。2.4.0時点の結果・単発停止とヒープ計測の限界は [2.4.0安定性確認](docs/reports/STABILITY_2.4.0.md) を参照（過去の版の記録）。

既存ブラウザーを使う場合、プレビューは `KOKODA_BROWSER_PATH`、実拡張は `KOKODA_CHROME_PATH` に実行ファイルを指定する。通常Chrome/Edgeの版によってはCLIの拡張読み込みが使えないため、既定はPlaywright同梱Chromium。PC固有パスはコードに書かない。

必要なら `PLAYWRIGHT_BROWSERS_PATH` でダウンロード先を変更できる。生成物はscreenshots/とdist/に出力し、Git対象外。API模擬と実拡張の結果は区別する。

## 配布物

`npm run package:extension` は release-files.json の許可リストだけをコピーし、dist/に展開済みフォルダー、ZIP、SHA-256を出力する。展開フォルダーは毎回新規作成し、既存フォルダーを削除しない。同じ入力のZIPは日時に依存せず同じハッシュになる。圧縮はせず、ZIP32のCRCとディレクトリを生成する。大容量ファイルの汎用アーカイバーではない。

- ZIPにはテスト、ラボ、バックアップ、スクリーンショット、node_modules、開発メタデータを含めない。
- 配布前は実際のZIPを別フォルダーへ展開してテストする。ZIP形式とCRCを独立した展開ツールでも検査する。
- READMEの開発環境はソース公開向け。ZIPには簡潔なINSTALL.md、LICENSE、privacy.htmlを含める。
- 仕様変更時はmanifestとpackageのversion、CURRENT_SPEC、privacy.html、RELEASE_NOTESを照合する。
- バージョンタグ、Release、公開URLは実際に公開してから記載する。公開済み・審査済みと先に表記しない。
- 版番号の付け替えは [docs/VERSION_LOCATIONS.md](docs/VERSION_LOCATIONS.md)、公開の手順は [docs/RELEASE.md](docs/RELEASE.md)、公開するファイルの範囲は [docs/PUBLISH_SCOPE.md](docs/PUBLISH_SCOPE.md) を参照する。

## 責務

- background.js: 設定の読み書き・移行、受信元検証、タブごとの直列化、アイコン・メニュー・状態配布。
- shared.js: 値の正規化、hostname、設定初期値、モード優先順位。
- detector.js: DOM候補の根拠とスコア。入力欄を除外し、テキストを最大32ノード・100文字で評価。
- content.js: 文書単位の監視、装飾、選択・生成×・可逆非表示、Undo、状態適用。
- chaos.js: 同梱文言・アニメーションDOMと投入予算。ページ内容をコメントとして流用しない。
- options.js: 設定UI。全設定の変更はService Worker経由。

runtimeメッセージに新しいコマンドを足すときは、送信元・文書・入力型・保存の必要性を検討する。ページ側の合成イベントをユーザー操作として扱わない。ローカル保存にページ本文・URL・入力値を追加しない。エラーログに受信データやURLを含めない。

## 公開前に実機で確認する操作

自動テストでは代替できない、通常のChromeでの確認。短い見た目・操作の確認は [docs/MANUAL_CHECK.md](docs/MANUAL_CHECK.md) にまとめている。

1. 配布ZIPから通常Chromeへ読み込む。ツールバーに固定。
2. アイコンの実クリックと右クリックメニューで、強調・終了・除外・全体OFFを操作。
3. 別タブ・iframe・再読み込み・SPA遷移で状態の範囲を確認。
4. chrome://serviceworker-internals等で対象Workerの停止を確認し、再開後のバッジと表示を確認する。停止が観測できなかった試行を成功として扱わない。
5. ラボで全面広告・降下広告を生成×で隠す。複数Undo、全体OFF、設定削除で復元。
6. 200%/400%ズーム、画面端、キーボード、動き軽減、長時間利用を確認。
7. プライバシー文書と実際の保存項目・権限・外部送信の有無を再照合。

## 素材とライセンス

アプリコードと文書はMIT（Copyright 2026 Tachi）。同梱アイコンは設定画面の SVG と CSS から作成。更新時だけ `node tools/render-icons.cjs` で `screenshots/icons/` に描画し、16・32・48・128px の4枚を確認してから `icons/` に反映する。通常の読み込みや配布にはこの手順は不要。外部の写真・商標ロゴ・フォントファイルは同梱しない。絵文字は利用環境のフォントで表示する。

開発依存Playwright / playwright-coreはApache-2.0、任意のfseventsはMIT。配布物には入らない。依存の著作権表示は各パッケージに従い、依存を含む別の配布を始める場合は改めて確認する。

## Shadow DOM native modal の限定回帰

`npm run test:shadow` はローカルfixtureと新規隔離headless profileの実MV3、およびpreview APIを使うフォールバック試験。実MV3でclosed/open・入れ子、後付けroot、前面順、Undo・終了・除外・全体OFFを確認する。previewのdomアクセサはopen rootのみの模擬であり、API不在／失敗・走査上限・タイマー停止・detach/reinsert・persisted lifecycleイベントの確認用。合成pagehide/pageshowは実BFCacheの証明ではない。`KOKODA_TEST_OUTPUT`で各試験の出力先を分ける。通常Chromeのプロファイルを使わない。

安全監視の走査は保持対象を合計10,000要素／12msで制限し、要素ごとに時間を確認する。250msは再確認の要求間隔であり、復旧時間の保証ではない。本文・ラベル・入力値の探索と分離し、一般の検出／pickerをShadow DOMへ拡張しない。ホストのreset・viewport配置・backdropはui.css内の:hostでも保持する。

`node tests/closed-slot-modal-regressions.cjs` は実MV3・隔離headless環境でclosed-root slotと透明backdropの前面判定を確認する。自動／手動slot割当、入れ子／共通root、親子modal、Createの説明・フォーカス・native Close・Undo・終了を含む。root内のnative hit記録で実dialogを判定し、slotの一般探索やページAPI置換をしない。
