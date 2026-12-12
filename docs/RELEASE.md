# リリース手順

配布はGitHubだけで行います（Chrome Web Storeには出しません）。GitHub にはソースと開発・検証用 ZIP を掲載します。信頼できる内容を確認した上で、開発環境で検証してください。

開発は非公開の作業用リポジトリで行い、公開リポジトリは `tools/export-public.cjs` で許可リスト（`public-files.json`）のファイルだけを書き出して作ります。公開リポジトリの履歴は作業用リポジトリの履歴を引き継ぎません。

**【要承認】** の付いた手順は、外部への公開や設定の変更を伴います。公開する人（リポジトリの持ち主）が承認してから行ってください。

## 1. 版番号を決めて付け替える

1. [VERSION_LOCATIONS.md](VERSION_LOCATIONS.md) の1章の表に沿って、`manifest.json`、`package.json`、`package-lock.json`、テストの版の検査、`CURRENT_SPEC.md`、`docs/MANUAL_CHECK.md`、`README.md`、`RELEASE_NOTES.md` を新しい版にそろえる。
2. `README.md`、`CURRENT_SPEC.md`、`RELEASE_NOTES.md` の対象版と日付を確認する。準備日と GitHub Releases の公開日は区別する。
3. VERSION_LOCATIONS.md の3章の手順で、古い版番号が残っていないことを確認する。

## 2. テストをすべて実行する

Node.js 22以降で、作業用リポジトリのルートから実行します。初回だけ `npm ci --ignore-scripts` と `npx playwright install chromium` が必要です。

```sh
npm test
npm run test:browser
npm run test:release:audit
npm run test:shadow
npm run test:review:modal
npm run test:review:extension
npm run test:extension
```

- Windowsでは `npm test` の代わりに `test.bat` も使えます。
- API模擬のテストと実拡張のテストの結果は分けて記録します。SKIPを成功として扱いません。
- 通常のChromeでの確認は [DEVELOPMENT.md](../DEVELOPMENT.md) の「公開前に実機で確認する操作」と [MANUAL_CHECK.md](MANUAL_CHECK.md) で行います。

## 3. 配布ZIPを作る

```sh
npm run package:extension
```

`dist/kokoda-close-button-finder-<版>.zip` と `dist/kokoda-close-button-finder-<版>.zip.sha256` ができます。同じ入力からは同じハッシュのZIPができます。ZIPを新しいフォルダーへ展開し、`chrome://extensions` で読み込んで表示される版を確認します。

## 4. 公開用のファイルを書き出す

作業用リポジトリの外にある、**まだ存在しないか空のフォルダー**を指定します。

```sh
node tools/export-public.cjs <公開用の新しいフォルダー>
```

- `public-files.json` の許可リストに載ったファイルだけをコピーし、コピーしたファイルの一覧を表示します。
- 次の場合は失敗します: 指定先が空でない／作業用リポジトリの中にある、`release-files.json` の配布ファイルが許可リストにない、`AGENTS.md`・`CLAUDE.md`・`REPORT.md`・`TASK.md`・`output/` などの内部ファイルが含まれる。
- コピー後、個人情報の検査（ローカルのユーザーパス、メールアドレスなど）を行い、見つかった場合はファイルと行を表示して失敗します。元のファイルを直し、書き出し先のフォルダーを削除してからやり直してください。
- 何を公開するかの判断は [PUBLISH_SCOPE.md](PUBLISH_SCOPE.md) にまとめています。

## 5. 公開用リポジトリを作ってコミットする

書き出したフォルダーで実行します。作者名は公開名 **Tachi**、メールアドレスはGitHubのnoreplyアドレスを使います（GitHub の「Settings → Emails」で確認する）。設定はこのリポジトリだけに保存し、グローバル設定は変えません。

```sh
git init -b main
git config user.name "Tachi"
git config user.email "<GitHubのnoreplyアドレス>"
git add -- .editorconfig .gitattributes .gitignore .github icons docs tests tools LICENSE *.md *.html *.css *.js *.json test.bat
git diff --cached --stat
git commit -m "Close Button Finder <版>"
git tag v<版>
git log --format="%an <%ae>"
```

最後のコマンドで、作者が Tachi とnoreplyアドレスだけであることを確認します。

## 6. GitHubへ公開する【要承認】

1. **【要承認】** GitHubに新しいリポジトリを作る（README・LICENSE・.gitignoreは自動生成しない空のリポジトリ）。
2. **【要承認】** `git remote add origin <リポジトリのURL>` の後、`git push -u origin main` と `git push origin v<版>` を実行する。
3. **【要承認】** 「Settings → Advanced Security」で Private vulnerability reporting を有効にし、[SECURITY.md](../SECURITY.md) に記した非公開の報告フォームを確認する。唯一の窓口なので、設定可能になり次第有効にし、受信通知と報告ボタンを確認できるまで Release の作成を保留する。[GitHub の設定手順](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository)を参照。
4. **【要承認】** リポジトリの「Settings → General → Social preview」に `docs/images/social-preview.png`（1280×640）を設定する。
5. **【要承認】** Releasesでタグ `v<版>` からReleaseを作り、手順3の `kokoda-close-button-finder-<版>.zip` と `.sha256` を添付する。本文には開発・検証用であること、権限、主な制約、ライセンス、プライバシー、削除方法、`RELEASE_NOTES.md` の該当版へのリンクと、SHA-256の確認方法（READMEの「開発用 ZIP を検証する」）を書く。

## 7. 公開後の確認

- 公開リポジトリのREADMEで、画像とリンクが表示されること。
- Releaseからダウンロードした実際のZIPのSHA-256が、添付した `.sha256` と一致すること（READMEのコマンドで確認）。
- そのZIPを新しいフォルダーへ展開して読み込み、表示される版が新しい版であること。

2回目以降のリリースで公開リポジトリへ変更を反映する方法は、初回公開の後に決めます（未決）。
