# バージョン番号の置き場所一覧

現在の版は **1.0.0**。GitHub の初回配布用に版番号を付け直した。以前の 2.x は開発中の版番号で、公開後の更新を示すものではない。

## 1. 版を更新するときに変える場所

### 1.1 現行の値

`manifest.json` と npm の版は同じ `x.y.z` 形式を使う。更新時は表の項目を検索し、現行版を指す箇所だけを変更する。

| ファイル | 対象 | 現在の文言・値 |
| --- | --- | --- |
| `manifest.json` | version | `1.0.0` |
| `package.json` | version | `1.0.0` |
| `package-lock.json` | version と packages[""].version の2か所 | `1.0.0` |
| `tests/run-tests.cjs` | manifest.version の期待値 | `1.0.0` |
| `tests/review-real-extension.cjs` | report.runtime.version の期待値 | `1.0.0` |
| `CURRENT_SPEC.md` | 対象バージョン、冒頭の説明、配布ZIP、更新後の版確認、仕様確認日 | 1.0.0、`dist/kokoda-close-button-finder-1.0.0.zip` |
| `docs/MANUAL_CHECK.md` | 見出し、用意するZIP、手順1の更新元と表示確認 | 1.0.0、`kokoda-close-button-finder-1.0.0.zip` |
| `README.md` | 冒頭の版と説明 | 1.0.0 / Chrome 123以降 / Manifest V3 |
| `RELEASE_NOTES.md` | 先頭の版、日付、変更点、配布名。次回は新しい節を追加する | 1.0.0、準備日 2026-12-12、`kokoda-close-button-finder-1.0.0.zip` |
| この文書 | 現在の版とこの表 | 1.0.0 |

### 1.2 自動で変わる場所

`tools/package-extension.cjs` は manifest から ZIP 名と照合ファイル名を決める。配布検査は package と manifest の一致を検査する。耐久・性能・判定頻度の試験とモーダルの回帰試験は manifest や実行中の拡張から記録用の版を取得する。

## 2. 変えない場所

- `shared.js` の設定スキーマ番号（5）、Chrome の最小バージョン、ロックファイル内の依存パッケージの版は、拡張の版番号とは別に管理する。
- `docs/AUDIT_2.5.0.md` は開発版 2.5.0 の監査と再確認の記録。ファイル名、本文、README・仕様書・セキュリティ方針・リリースノート・公開範囲からの参照は維持する。`tests/animation-compositing-regressions.cjs` の 2.5.0 は比較元の描画を記録した版で、実行中の拡張の期待値ではない。
- 開発版 2.4.2 の ZIP 名・ハッシュと過去の試験記録、2.4.2 のレビューを含む変更履歴、過去の「未リリース」の節、`docs/reports/` の測定値と対象版は残す。2.3.0 専用の `tests/performance-breakdown.cjs` も変更しない。
- `dist/`、`screenshots/`、`output/` の生成物は公開用のソースに含めない。新しい版の配布ファイルは別名で生成する。

## 3. 付け替えたあとの確認

1. `git grep -n -F '2.5.0'` と `git grep -n -F '2.4.2'` で、開発版の番号が現行の値として残っていないことを上の区分に沿って確認する。次の更新では更新前の版も検索する。
2. [リリース手順](RELEASE.md) の全試験を順に実行する。Windows では `test.bat` で単体・配布検査を実行できる。`npm run test:review:extension` の実行時バージョン検査は別途必要。
3. `npm run package:extension` を実行し、ZIP と同名の `.sha256` ができることを確認する。ZIP を新しいフォルダーに展開し、manifest とファイル一覧を確認する。
4. [手動確認](MANUAL_CHECK.md) の手順1に従って通常の Chrome に展開先を読み込み、表示される版を確認する。
