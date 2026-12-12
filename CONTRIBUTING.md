# 変更を提案する場合

不具合報告・改善の提案・プルリクエストを歓迎します。最初に次の文書を確認してください。

| 知りたいこと | 文書 |
| --- | --- |
| 導入と操作 | [README.md](README.md) |
| 実装仕様 | [CURRENT_SPEC.md](CURRENT_SPEC.md) |
| 開発環境とテスト | [DEVELOPMENT.md](DEVELOPMENT.md) |
| 手元のChromeでの手動確認 | [docs/MANUAL_CHECK.md](docs/MANUAL_CHECK.md) |
| データの扱い | [privacy.html](privacy.html) |
| 脆弱性の報告 | [SECURITY.md](SECURITY.md)（公開Issueに書かないでください） |

## Issue

不具合は「不具合報告」テンプレートを使い、拡張のバージョン、OS・Chromeのバージョン、再現手順、期待した結果と実際の結果を書いてください。可能なら同梱の `test.html` や `ad-lab.html` で再現してください。個人情報、認証情報、私的な閲覧URL、除外リストは含めないでください。

## プルリクエスト

- 変更理由、利用者から見た挙動、再現手順、実行したテストを説明してください。
- API模擬のテスト（`npm test`、`npm run test:browser`）と実拡張のテスト（`npm run test:extension` など）は分けて記載し、実行していない項目を成功として扱わないでください。
- 挙動を変えた場合は、再発を防ぐテストを追加し、[CURRENT_SPEC.md](CURRENT_SPEC.md) を合わせて更新してください。
- 関係のない大規模な書き換えは避けてください。
- 配布ZIPに含めるファイルを変える場合は、`release-files.json` と配布物の検査（`tests/release-tests.cjs`）も更新してください。

## 守ってほしい方針

- ページの自動クリック、自動で閉じる処理、認証・購入・同意の代行は目的に含めません。
- 外部通信、アクセス解析、ページ内容の保存、新しい権限、第三者のコード・素材を追加する提案では、必要性と、データの用途・保存・削除・ライセンスを明示してください。
- 配布物はビルド不要・実行時の依存なしを保ちます（HTML・CSS・JavaScriptをChromeがそのまま読み込む形）。
