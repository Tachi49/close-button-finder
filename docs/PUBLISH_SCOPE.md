# 公開する範囲

GitHubの公開リポジトリに何を載せるかの一覧です。公開リポジトリは、非公開の作業用リポジトリから `tools/export-public.cjs` で許可リスト（[public-files.json](../public-files.json)）のファイルだけを書き出して作ります。手順は [RELEASE.md](RELEASE.md)。

- **公開**: 公開リポジトリに入れる。
- **移動して公開**: 作業用リポジトリで場所を移してから公開する。
- **公開しない**: 作業用リポジトリには残すが、書き出さない。

配布ZIP（Releasesに添付する拡張本体）に入るのは、このうち `release-files.json` の18ファイルだけです。書き出しツールは、その18ファイルがすべて許可リストに含まれていることを確認します。

## ファイル・フォルダーごとの扱い

| ファイル・フォルダー | 扱い | 理由 |
| --- | --- | --- |
| `manifest.json`、`background.js`、`shared.js`、`detector.js`、`content.js`、`chaos.js` | 公開 | 拡張本体（配布ZIPにも入る） |
| `host.css`、`shadow-styles.js` | 公開 | 拡張本体（配布ZIPにも入る） |
| `options.html`、`options.js`、`options.css` | 公開 | 設定画面（配布ZIPにも入る） |
| `privacy.html` | 公開 | プライバシーポリシー（配布ZIPにも入る） |
| `icons/` | 公開 | アイコン4枚（配布ZIPにも入る） |
| `LICENSE` | 公開 | MIT License（配布ZIPにも入る） |
| `INSTALL.md` | 公開 | 配布ZIPに同梱する簡易説明 |
| `README.md` | 公開 | リポジトリの入口 |
| `SECURITY.md` | 公開 | 脆弱性は GitHub の Private vulnerability reporting で受け付ける |
| `CONTRIBUTING.md`、`DEVELOPMENT.md` | 公開 | 外部の貢献者向けの手順 |
| `CURRENT_SPEC.md` | 公開 | 現行版の実装仕様 |
| `RELEASE_NOTES.md` | 公開 | 更新履歴 |
| `release-files.json` | 公開 | 配布ZIPに入れるファイルの許可リスト。テストと `tools/package-extension.cjs` が使う |
| `public-files.json` | 公開 | 公開リポジトリに入れるファイルの許可リスト |
| `package.json`、`package-lock.json` | 公開 | 開発用依存（Playwright）の固定とテストのコマンド |
| `test.bat` | 公開 | Windows用のテスト実行 |
| `.editorconfig`、`.gitattributes`、`.gitignore` | 公開 | 改行コード（LF）の固定など。配布ZIPのハッシュを環境に依存させないために必要 |
| `.github/` | 公開 | Issueテンプレート |
| `test.html`、`test.js`、`test.css` | 公開 | 基本の×検出テストページ。テストと手動確認が参照する。配布ZIPには入れない |
| `ad-lab.html`、`ad-lab.js`、`ad-lab.css` | 公開 | 広告耐久ラボ。テストと手動確認が参照する。配布ZIPには入れない |
| `tests/` | 公開 | 自動テスト。生成物の `tests/preview.html` は除く |
| `tools/` | 公開 | ZIP作成、アイコン生成、README画像の作成、公開用の書き出し |
| `docs/VERSION_LOCATIONS.md` | 公開 | 版番号の置き場所の一覧。次回の更新時にも使う |
| `docs/AUDIT_2.5.0.md` | 公開 | 開発版2.5.0の公開前監査と再確認 |
| `docs/RELEASE.md`、`docs/PUBLISH_SCOPE.md`（この文書） | 公開 | リリース手順と公開範囲の記録 |
| `docs/images/` | 公開 | READMEのスクリーンショットとGitHubのソーシャルプレビュー画像 |
| `HOME_CHECK.md` → `docs/MANUAL_CHECK.md` | 移動して公開 | 手元のChromeでの手動確認。特定の人向けの書き方をやめ、誰でも使える「手動確認」にした |
| `PERFORMANCE_2.3.0.md`、`PERFORMANCE_BREAKDOWN.md`、`PERFORMANCE_REVIEW.md`、`STABILITY_2.4.0.md` → `docs/reports/` | 移動して公開 | 過去の版の測定記録。各文書の先頭に「過去の版の記録で、現行版の保証ではない」と明記した |
| `PUBLICATION_AUDIT.md`（2.2.1時点）、`REVIEW_2.1.1.md` | 公開しない | 古い版の内部の監査・レビューの記録。作業用リポジトリに残す（削除しない） |
| `AGENTS.md`、`CLAUDE.md` | 公開しない | 作業用の内部の指示。ローカルのパスを含む |
| `public-export.private.json` | 公開しない | 書き出し時の個人情報検査で使う、利用者固有の文字列の一覧。書き出しツールが常に除外する |
| `REPORT.md`、`TASK.md` | 公開しない | 作業メモ。Git対象外 |
| `dist/`、`screenshots/`、`output/`、`node_modules/` | 公開しない | 生成物と依存。Git対象外。配布ZIPはReleasesに添付する |
| Gitの履歴 | 公開しない | 公開リポジトリは新しい履歴（作者 Tachi の1コミット）で始める |

## 書き出しツールの安全確認

`tools/export-public.cjs` は次の場合に失敗します。

- 書き出し先が空でない、または作業用リポジトリの中にある。
- `release-files.json` の配布ファイルが許可リストに含まれていない。
- `AGENTS.md`、`CLAUDE.md`、`REPORT.md`、`TASK.md`、`output/`、`public-export.private.json`、`PUBLICATION_AUDIT.md`、`REVIEW_2.1.1.md` などが書き出し対象に入っている。
- 書き出したファイルに、ローカルのユーザーパス、Windowsのアプリ用プロファイルフォルダーのパス、Gmailのアドレス、プレースホルダー（`example.com` など）以外のメールアドレス、または `public-export.private.json` に書いた利用者固有の文字列が含まれる。

利用者固有の文字列は公開するファイルに書かないよう、ツール本体とテストには一般的なパターンだけを置き、固有の文字列は作業用リポジトリにだけある `public-export.private.json` から読みます。このファイルがないと、コマンドとしての書き出しは実行されません。

## 相談した内容と採用

公開の範囲、Gitの履歴、権限について、別のAIに相談したうえで次のように決めました。

| 項目 | 決めたこと |
| --- | --- |
| 公開する範囲 | 配布ファイル、文書、テスト、ツール、ラボとテストページを公開する（ラボとテストページは配布ZIPには入れない） |
| 過去の測定記録 | `docs/reports/` へ移して公開し、先頭に過去の版の記録である旨を書く |
| 手動確認の手順 | `docs/MANUAL_CHECK.md` へ移し、誰でも使える書き方にする |
| 古い監査・レビュー | `PUBLICATION_AUDIT.md` と `REVIEW_2.1.1.md` は公開しない（作業用リポジトリには残す） |
| 内部の指示 | `AGENTS.md` と `CLAUDE.md` は公開しない |
| Gitの履歴 | 公開リポジトリは新しい履歴で始める。作業用リポジトリは非公開のまま |
| 権限と対象ページ | 変更しない |
| 脆弱性の連絡先 | GitHub の Private vulnerability reporting のみ。メールアドレスは掲載しない |
| README画像 | `docs/images/` に置く |

採用しなかった案: `VERSION_LOCATIONS.md` の内容を `DEVELOPMENT.md` の中に入れる案。1.0へ付け替えるときに見つけやすいよう、独立した文書のままにしました。

履歴を新しくする理由の一つは、作業用リポジトリのコミット作者に、公開名以外の名前とローカルのメールアドレスが含まれていることです。公開リポジトリのコミットは、作者を Tachi とGitHubのnoreplyアドレスにします。
