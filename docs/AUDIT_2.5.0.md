# 公開前監査 2.5.0 — ここだ!! Close Button Finder

この文書は、GitHub での公開に向けて 2.5.0 のソースを確かめた記録です。「確かめたこと」と「確かめていないこと」を分けて書きます。安全を保証する文書ではありません。2.2.1 時点の以前の監査記録（非公開）は、現在のコードには当てはまりません。

**初回公開版 1.0.0 の拡張 ID 対策とファイル数は末尾の12.6節を参照してください。**

## 1. 対象と方法

| 項目 | 内容 |
| --- | --- |
| 対象 | 2.5.0（manifest.json・package.json とも 2.5.0、未リリース） |
| 実施日 | 2026-11-15 |
| コミット | 開始時 6f7d4d6。監査中に b30fc6d・0f7dadb（文書・画像・公開用の書き出しツールのみ）と b836678（この監査の第1段）へ進んだ。最終結果は b836678 に finding 4 の修正（content.js）と新しいテストを加えた作業ツリーのもの |
| 読んだもの | 配布 20 ファイルのうちコードと画面（manifest.json、background.js、shared.js、detector.js、content.js、chaos.js、options.html／js／css、host.css、styles.css、ui.css、chaos.css、privacy.html）、CURRENT_SPEC.md、README.md、SECURITY.md、release-files.json、tools/generate_icons.py |
| 実行したもの | 下の「9. テスト結果」の 7 コマンド、配布 ZIP の作成と展開、ページ側のスクリプトから見える情報を調べる試験（一時スクリプト、隔離プロファイル）、負荷の比較 |
| 環境 | Windows 11、Node.js 26.13.1、Playwright 1.62.1 同梱の Chromium 151（ヘッドレス） |

## 2. 権限と対象ページ

| 宣言 | 使っている場所 | 必要か |
| --- | --- | --- |
| `storage` | background.js（local・session の読み書き、`setAccessLevel`）、options.js（`storage.onChanged` で変更を知るだけ。直接は読まない） | 必要 |
| `contextMenus` | background.js（アイコンの右クリックメニュー 5 項目、`contexts: ['action']` のみ） | 必要 |
| content_scripts：`http://*/*`・`https://*/*`・`file:///*`、`all_frames`、`match_about_blank`、`document_idle` | 常駐の案内、子フレーム内の検出、about:blank の子フレーム。file は Chrome で「ファイルの URL へのアクセス」を許可した場合だけ | 方針どおり維持（変更しない決定済み） |
| web_accessible_resources：styles.css・ui.css・chaos.css、`<all_urls>` | content.js・chaos.js が Shadow DOM 内の `<link>` で読み込む | 装飾に使う。ただしページから拡張を見分ける手がかりになる（6 節） |
| CSP（拡張ページ） | `default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'` | options.html・privacy.html はインラインスクリプトなし、外部読み込みなし |
| `incognito: not_allowed`、`minimum_chrome_version: 123` | — | — |

- `tabs` 権限はない。`chrome.tabs.get`／`query`／`sendMessage`／`onUpdated` は権限なしで使える範囲だけを使い、URL・タイトルは読まない（`onUpdated` の `changeInfo.url` は権限がないため来ない）。
- `chrome.dom.openOrClosedShadowRoot` は権限の要らない content script 用 API。native modal の安全確認だけに使う。
- 権限・対象ページは変更していない。

## 3. 保存するデータと送信

### 3.1 chrome.storage

| キー | 領域 | 内容 | 書くとき | 消えるとき |
| --- | --- | --- | --- | --- |
| `enabled` | local | 全体 ON/OFF（真偽値） | 初回・移行時、設定変更時 | 「保存設定を削除して停止」で初期値（false）に、アンインストール |
| `manualLevel` | local | 手動 LEVEL 1〜3 | 同上 | 同上（初期値 3） |
| `commentsEnabled` | local | コメント弾幕 ON/OFF | 同上 | 同上 |
| `barrageAmount` | local | 演出量 0〜180 の整数 | 同上 | 同上 |
| `barrageMode` | local | `burst`／`continuous` | 同上 | 同上 |
| `detectionRate` | local | 1・2・5・10 | 同上 | 同上 |
| `pointerDetectionRate` | local | 0・2・4・8・16 | 同上 | 同上 |
| `excludedHosts` | local | 除外 hostname の配列（正規化・重複除去・並べ替え） | 右クリックの除外追加・設定画面での解除 | 個別解除、リセット（空配列に）、アンインストール |
| `settingsVersion` | local | 5 | 初回・移行時 | リセット後も 5 を書き直す |
| `tabState:<タブID>` | session | `documentToken`（文書ごとのランダム値）、`highlight`、`quiet`、`revision` | アイコン操作、状態配布、ページ読み込み開始（token を null に） | タブを閉じたとき、ブラウザーセッション終了。Service Worker の停止では残る |

- 旧キー（`level`、`barrageDensity`）と未知の local キーは、起動時の移行で削除する（`chrome.storage.local.remove`）。
- local・session とも `TRUSTED_CONTEXTS` に制限。content script からは読めない。
- hostname は除外に追加したときだけ local に残る。URL・タイトル・本文・入力値はどこにも保存しない（コードで確認）。

### 3.2 メッセージ

| 種類 | 送り手 → 受け手 | 検証 | 運ぶもの |
| --- | --- | --- | --- |
| `FRAME_READY` | content → Worker | 拡張 ID、タブ ID・フレーム ID が整数、token 1〜128 文字、トップは現在の token と一致 | 文書 token |
| `REQUEST_END_HIGHLIGHT`／`REQUEST_SET_QUIET` | トップの content → Worker | 上記＋フレーム 0＋現在の token、`quiet` は真偽値 | token、真偽値 |
| `CHAOS_FRAME_EVENT` | 子フレームの content → Worker | 上記＋種類 2 つ、トップ token・revision・LEVEL 3・非静音、5 秒間隔、最大 1024 件 | 固定の真偽値と 0〜5 の数だけをトップへ中継（本文・ラベルなし） |
| `GET_SETTINGS`・`SET_*`（8 種）・`REMOVE_EXCLUDED_HOST`・`RESET_SETTINGS` | 設定画面 → Worker | `sender.url` が options.html と完全一致、フレーム 0、値は型・範囲・列挙で検証、hostname は正規化 | 設定値 |
| `GET_DOCUMENT_INFO` | Worker → トップの content | content 側で拡張 ID と `sender.tab` なしを確認 | 応答：token と、http/https のときだけ `location.hostname` |
| `APPLY_STATE` | Worker → content | revision の巻き戻り、トップ token・フレーム token の一致 | モードと演出設定（除外リストや hostname は渡さない） |
| `START_PICKER`／`UNDO_MANUAL_HIDE`／`CHAOS_EVENT` | Worker → トップの content | 拡張 ID、`START_PICKER` は token 一致、`CHAOS_EVENT` は revision 一致 | なし／固定値 |

`SET_BARRAGE_DENSITY` は旧版の設定画面用に受け付けるだけで、今の設定画面は送らない。

### 3.3 ページから読むもの

- 検出（detector.js）：aria-label・title・alt と `data-*` 属性の名前・値、class・id、短い本文（1 要素あたり最大 32 ノード・100 文字）、`input[type=button|submit]` の `value` 属性（入力中の値 `.value` ではない）、大きさ・位置・計算済みスタイル。入力欄・textarea・select・contenteditable は対象外。
- 範囲選択（content.js `pickerLabel`）：選んだ要素の aria-label・title、なければ本文の先頭（最大 32 ノード・100 文字、表示は 48 文字）。選択パネルと生成×の読み上げラベル（32 文字）に表示するだけ。
- トップ文書の `location.hostname`（http/https のみ）を Worker へ返す。
- ポインター座標はメモリー上だけ。
- これらを Worker 以外へ送るコード、保存するコードはない。

### 3.4 文書との違いと直したところ

- privacy.html：選択範囲の短い名前を拡張の操作パネルに表示することが書かれていなかった（「ページ内容のコピーは作りません」とだけあった）→ 追記。about:blank フレームと、装飾 CSS 3 個がページから読めることも追記。更新日を 2026-11-15 に。
- CURRENT_SPEC.md：短い名前の表示の上限、テストコマンド、試験用ブラウザーの選び方、この監査への参照を追記。移動した文書（docs/reports/、docs/MANUAL_CHECK.md）へのリンクを修正。
- そのほかの記述（保存キー、session の中身、メッセージの境界、保存期間）はコードと一致した。

## 4. 外部通信・リモートコード

配布するコード（background.js、shared.js、detector.js、content.js、chaos.js、options.js、HTML 2 つ）を次の語で検索し、該当なし。

`fetch(`、`XMLHttpRequest`、`WebSocket`、`sendBeacon`、`EventSource`、`eval(`、`new Function`、文字列を渡す `setTimeout`／`setInterval`、`innerHTML`／`outerHTML`／`insertAdjacentHTML`／`document.write`、`postMessage`、`localStorage`／`sessionStorage`／`indexedDB`、`document.cookie`。

- `importScripts('shared.js')` は同梱ファイルだけ。
- `http://` が出るのは manifest の対象ページと、shared.js の hostname 検証（`new URL('http://' + host)`、通信しない）だけ。
- 画面の文字はすべて `textContent`・属性で入れる。ページ由来の文字を HTML として解釈する箇所はない。
- `npm test` の配布物検査（`noExternalCodeOrNetworkAPI: true`）でも同じことを確認。

## 5. ページへの操作（自動クリックなし）

- `.click()`、`dispatchEvent`、合成の `MouseEvent`／`KeyboardEvent`／`PointerEvent`、`dialog.close()`、`requestClose`、`submit()` はない。
- `remove()` はすべて拡張自身が作った要素（装飾・操作 UI・弾幕・紙吹雪・ホスト要素）に対してだけ。ページの要素を消すコードはない。
- ページの要素に対して行うのは、`data-kokoda-cbf-hidden` 属性の付け外し（host.css の `display: none !important`）だけ。Undo・全体 OFF・自動復元は、自分が付けたトークンと一致するときだけ外す。
- 範囲選択中は、ページへのクリック・ポインター・Enter/Space を止める（`preventDefault`）。ページに入力を送ることはしない。
- 拡張の UI は `event.isTrusted` のクリックだけで動く（`onUserClick`）。ページの `element.click()` では動かない。
- `focus()` は拡張の UI、選択開始前に利用者がいた要素、modal を自動復元したときの前面 dialog（フォーカスが body にある場合だけ）に対して行う。
- 本物の閉じるボタンは利用者が押すだけで、拡張は押した後に閉じたかを最大 1.2 秒見て演出するだけ。

## 6. Shadow DOM と拡張 ID（既知の制約として記載）

動作は変更していない。以下は実際に確かめた事実（隔離プロファイルの Chromium 151、ページ側のスクリプトとして実行）。

| 確認 | 結果 |
| --- | --- |
| (a) Shadow root は open か、拡張の URL・ID が見えるか | 3 つのホスト要素とも `attachShadow({ mode: 'open' })`（content.js 99・371 行、chaos.js 68 行）。ページのスクリプトから `document.querySelector('kokoda-finder-overlay').shadowRoot.querySelector('link').href` で `chrome-extension://<ID>/styles.css` を読めた。 |
| (b) ホスト要素はいつ作られるか | 通常モードでは、モーダル等の文脈がある候補が見つかったページだけ（`kokoda-finder-overlay`）。候補のないページでは作られなかった。操作バーの `kokoda-finder-ui` は手動強調・範囲選択のときだけ、`kokoda-finder-chaos` は手動 LEVEL 3 のトップ文書だけ。 |
| (c) web_accessible_resources だけで見分けられるか | ID を知っていれば、どのページからでも `fetch('chrome-extension://<ID>/styles.css')` が成功した（manifest.json・content.js は拒否）。ID を知らなければ、この方法だけでは調べられない。 |
| (d) ほかの手がかり | host.css は manifest で宣言しているため、全対象ページに常に注入される（OFF・除外中も。試したのは通常モードのページだけ）。ページが `<kokoda-finder-chaos>` 要素を作ると `z-index: 2147483647`、`data-kokoda-cbf-hidden` 属性を付けると `display: none` になり、ID がなくても拡張が入っていることは分かった。 |

リスクの大きさ（見積もり）：

- パッケージ化されていない拡張の ID は、読み込んだフォルダーのパスから決まる。同じ人が同じフォルダーから使う限り、すべてのサイトで同じ値になる。人によってパスが違えば ID も違うことが多い。
- そのため、(a) で ID を読んだサイトや広告スクリプトは、Cookie を消しても変わらない「サイトをまたいで同じ値」を得られる。通常モードでもモーダル・広告の閉じるボタンがあるページでは自動で読める状態になる。ページ側の Shadow DOM を閉じても、(d) の方法で「入っていること」自体は分かる。
- 実害の大きさは、この拡張の利用者数と、ID を集めるスクリプトがあるかに左右される。ID そのものから名前やパスは逆算できない（ハッシュ値）。中〜小と見積もるが、測ってはいない。

対応の選択肢：既知の制約としてプライバシーポリシーと README に書く／Shadow root を closed にして `<link>` の代わりにスタイルを埋め込む（ID は隠せるが、(c)(d) は残る）など。

**決定（2026-11-15、利用者）：** 2.5.0 では動作を変えず、既知の制約として privacy.html（送信・共有・セキュリティ）、SECURITY.md、README.md（対応範囲と制約）、CURRENT_SPEC.md（10節の表）に記載した。closed Shadow DOM・`use_dynamic_url` への変更は、Chrome 123 を含む実機での確認ができていないため見送った。

## 7. 素材とライセンス

- アイコン 4 枚：tools/generate_icons.py（Python 標準ライブラリの `struct`・`zlib`・`pathlib` だけ、外部の画像・フォントなし）で作った図形。一時フォルダーで生成し直し、4 枚ともリポジトリのファイルとバイト単位で一致した。PNG は IHDR・IDAT・IEND だけでメタデータなし。
- フォント：同梱なし。CSS は端末のフォント名（Arial Black、Meiryo、Yu Gothic 等）を指定するだけ。絵文字は端末のフォントで表示される。
- 配布 20 ファイルに第三者のコード・画像・フォントはない。セリフ・弾幕の文言は同梱の自作文言。
- 開発依存は Playwright 1.62.1（Apache-2.0）だけで、配布 ZIP には入らない。
- ライセンスは MIT、Copyright (c) 2026 Tachi。

## 8. 個人情報の検索

検索した語（大文字小文字を区別しない）：利用者固有の語（作業用リポジトリだけにある public-export.private.json の 5 語。この文書には書かない）と、一般的な語（Windows のユーザーフォルダー、アプリのプロファイルフォルダー、Gmail・メールアドレス — tools/export-public.cjs の GENERIC パターン）。補助として、作業用ドライブのフォルダー名、macOS・Linux のホームフォルダー、Documents・Desktop・Downloads・OneDrive、PC 名、`file:///`、提供者名も `git grep` で調べた。

件数（2026-11-15、HEAD 0f7dadb＋作業ツリー）：AGENTS.md・CLAUDE.md で利用者固有の語 4 行・ユーザーフォルダー 1 行。public-export.private.json 自体で利用者固有の語 3 行（パターンの定義。tools/export-public.cjs が公開対象から必ず外す）。それ以外の Git 管理下のファイルと docs/AUDIT_2.5.0.md は 0 行。

| 範囲 | 結果 |
| --- | --- |
| Git 管理下の全ファイル（AGENTS.md・CLAUDE.md を除く） | 実在の個人情報・ローカルパスはなし。該当したのは、偽のテスト値 `user@example.com`（hostname 検証の拒否テスト）、`file:///C:/test.html` と `file:///test.html`（テスト用の架空パス）、manifest の `file:///*`、検査用の正規表現（release-tests.cjs）、提供者名 `Tachi` だけ |
| AGENTS.md・CLAUDE.md（公開しない内部文書） | 作業用ドライブのローカルパス、利用者の呼び名、ユーザーフォルダーの例示が含まれる。公開対象から外すこと（public-files.json に含まれていないことを確認） |
| 配布 ZIP（`npm run package:extension` で作成、20 ファイルを展開して検索） | 該当なし（manifest の `http://*/*` 等と shared.js の `http://` だけ） |
| Git のコミット情報 | 全コミットの作成者・コミッターが、提供者名 Tachi ではなく利用者の別の呼び名とローカル用のメールアドレスになっている。履歴ごと公開するとこれが出る（ファイルの中身ではないため上表とは別） |

## 9. テスト結果

3 回実行した（試験起動の修正直後、文書の修正後、finding 4 の修正後）。どれも全コマンドが成功した。ログは output/audit-logs/（Git 管理外）。

追加した `node tests/modal-scan-regressions.cjs`（4 件）は、最後の版で成功（走査 0 回・9 回・手動強調 10 回）。作成途中の版では 11 回中 3 回、拡張の表示が出るのを 5 秒待つところで時間切れになった（ほかの試験と同時に動いていた可能性がある）。待ち時間を 10 秒にした後は続けて成功している。npm のスクリプトにはまだ入っていない（package.json は今回の担当外）。

| コマンド | 結果 | 要約 |
| --- | --- | --- |
| `npm test`（= `.\test.bat`） | 成功 | 「30 tests passed.」「20 background tests passed.」、配布物検査（20 ファイル、構文、外部通信 API なし、再現可能な ZIP）、公開用書き出しの検査（`exportPublic: passed`、90 ファイル） |
| `npm run test:browser` | 成功 | 実 DOM＋API 模擬の UI・選択・演出・設定画面。console 警告・pageerror 0 |
| `npm run test:extension` | 成功 | 実 MV3（隔離プロファイル）、広告ラボ、判定頻度（`PASS actual MV3 cadence caps …`） |
| `npm run test:release:audit` | 成功（修正後） | 各試験 `status: passed`。修正前は modal-order が `Extensions.loadUnpacked` なしで失敗 |
| `npm run test:shadow` | 成功（修正後） | 3 本とも `status: passed` |
| `npm run test:review:extension` | 成功 | `status: passed` |
| `npm run test:review:modal` | 成功（修正後） | `status: guard-passed`（不具合が再現しないことを確かめる試験の成功表示） |

配布 ZIP（`npm run package:extension`）：20 ファイル、SHA-256 `f984a8e041e7dd5236deed6c8c971186c55de8541aa96e2b28b8caca24dd3bf8`（finding 4 の修正と、finding 5 の既知の制約を privacy.html に書いた後の値。finding 4 の修正直後は `8fc68da4…296f`）。

## 10. 見つけた問題と対応

| # | 問題 | 状態 |
| --- | --- | --- |
| 1 | 実 MV3 拡張を読み込む 5 本（modal-order、closed-slot-modal、review-modal、review-real-extension、shadow-modal）が `browserOptions` を使わず、`KOKODA_CHROME_PATH` がないとヘッドレス専用の shell が起動し `Extensions.loadUnpacked` がなく失敗した | 修正。tests/browser.cjs の `browserOptions(true)` を使う（`KOKODA_CHROME_PATH` の上書きは維持） |
| 2 | privacy.html に、選択範囲の短い名前を拡張の UI に表示すること、about:blank フレーム、ページから読める装飾 CSS が書かれていなかった | 修正（文書のみ） |
| 3 | CURRENT_SPEC.md・RELEASE_NOTES.md のリンクが、移動した文書（docs/reports/STABILITY_2.4.0.md、docs/MANUAL_CHECK.md）を指していなかった | 修正 |
| 4 | **通常モードの負荷増**：10/25 の変更で、`activeModal()` が 250ms ごと、さらにページの DOM が変わるたびに（文字だけの変更でも）、文書全体（最大 10,000 要素・12ms）を Shadow DOM 込みでたどっていた。候補がなくても判定のたびに走っていた | 修正（content.js）。(C) `selectCandidates()` は候補を先に判定し、表示できる候補が 1 件以上あるときだけ `activeModal()` を呼んで modal の内側に絞る。(D) modal の記録を捨て直すのは、ページの要素（Element）が追加・削除されたときと `open` 属性が変わったときだけにした。文字の変更・Text ノードだけの追加削除・ほかの属性では捨てない。Shadow DOM 内の監視も同じ条件。後から付いた Shadow root のための 250ms ごとの再走査は残す。手動強調にも適用。表示結果は変えていない。回帰テスト tests/modal-scan-regressions.cjs（4 件）を追加 |
| 5 | Shadow root が open で拡張 ID がページから読める（6 節） | 利用者の判断で、動作は変えず既知の制約として文書に記載（privacy.html・SECURITY.md・README・CURRENT_SPEC） |
| 6 | 隠した範囲の安全確認は、全範囲の合計 10,000 要素・12ms の上限を超えると、確認できなかった範囲を自動で戻す。大きな範囲を 2 つ隠すと古いほうが戻る、遅い端末では時間切れで戻ることがあり得る。範囲がある間は 250ms ごとに走査が続く | 仕様どおり（CURRENT_SPEC の 10/25 追加仕様）。不具合とはしない。既知の制約として記録 |
| 7 | コミットの作成者名・メールアドレスが提供者名と異なる（8 節） | 作業用リポジトリの履歴は公開しない。公開用は許可リストで書き出した新しいリポジトリを、提供者名で作る（docs/RELEASE.md、docs/PUBLISH_SCOPE.md） |

10/25 の追加仕様（複数 modal の前面判定、隠した範囲内の modal の自動復元、Shadow DOM 内の modal の安全確認、検出根拠の上限、小画面、フォーカスの復元）はコードを読んで確かめた。4 の負荷以外に、仕様と食い違う動作は見つけていない。

### 10.1 finding 4 の測定（修正前後）

20,000 要素で 50ms ごとに文字が変わる合成ページ、通常モード。主スレッドの占有率（CDP の TaskDuration の増分 ÷ 実時間、6 秒）。ヘッドレスの Chromium 151、同じ PC。ほかの試験と同時に動いた可能性があり、ばらつきがある。

| ページ | 拡張なし | 2.5.0 修正前 | 修正後 |
| --- | --- | --- | --- |
| 候補なし | 4.5〜6.9% | 17.7〜20.6%（4 回） | 6.1〜6.4%（4 回中 3 回。1 回だけ 12.5%） |
| 文脈のある候補が 1 件 | 4.9〜7.2% | 19.1〜19.7%（2 回） | 10.5〜12.0%（4 回） |

候補があるページで残る増分は、250ms ごとの再走査（1 回最大 12ms）による。修正前に走査そのものを外した一時コピーは候補なしで 5.5% だった。

走査回数（tests/modal-scan-regressions.cjs。拡張の隔離された実行環境で `chrome.dom.openOrClosedShadowRoot(document.documentElement)` の呼び出しを数える。試験のときだけの計測で、配布コードは変えない）：

| 条件 | 修正前 | 修正後 |
| --- | --- | --- |
| 通常・候補なし・文字を 20ms ごとに変更（2.5 秒） | 23 回（失敗） | 0 回 |
| 通常・候補 1 件・同上（3 秒） | 28 回（失敗） | 9 回 |
| 手動強調・同上（3 秒） | 44 回（失敗） | 10 回 |
| 後から現れた候補を Shadow DOM の modal の内側に絞る／手動強調で後から開いた Shadow DOM の modal へ操作バーが移り、隠した範囲が戻る | 成功 | 成功 |

細かい違い（表示には影響しないと判断）：候補が 1 件もない間は Shadow DOM 内の `open` 監視を作らないため、その間に開いた Shadow DOM の modal は「開いた順」の記録を持たない。前面の判定は先に画面上の hit-test とフォーカスで決まり、開いた順はそれでも決まらない場合の最後の手がかりにだけ使う。

### 10.2 監査の後の変更（2026-11-15、性能）

監査の後、アイコンを押した後の負荷を下げる変更を入れた（RELEASE_NOTES の 2.5.0）。リングの光彩を別要素の不透明度の明滅に変更、見出しの出現と消失を別要素に分割、初回の弾幕を約0.3秒に分けて出す、モーダル走査で `chrome.dom.openOrClosedShadowRoot` を呼ぶ要素を Shadow root を持てる要素に限定。権限・保存するデータ・メッセージ・外部通信・ページへの操作（自動クリックなし）は変えていない。この変更の後に 9 節の7コマンドをすべて実行し、成功した。配布 ZIP の SHA-256 は変更後の値になる（`npm run package:extension` で生成時に確認）。

## 11. 確かめていないこと

- Chrome 123 の実機（試験はすべて Chromium 151 のヘッドレス）。dialog の toggle イベントがない環境での動作は、コードを読んだだけ。
- 利用者がふだん使う Chrome のプロファイル、物理ツールバーのアイコン操作、実際の BFCache。
- 実在のサイト（広告の多いサイト、Shadow DOM を多く使うサイト）での動作と負荷。4 の負荷は合成ページで、低性能の実機・GPU では測っていない。
- スクリーンリーダーの実機、ブラウザーの拡大率を変えた表示。
- 6 節のリスクの実際の悪用例、ページが拡張リソースの読み込みを他の方法（リソースタイミング等）で観測できるか。
- `use_dynamic_url` など、manifest を変える対策の効果（manifest は変更していない）。

## 12. 初回公開に向けた再監査（2026-12-12）

対象は開発版 2.5.0 と、次の修正を施したソース。配布対象 20 ファイルの宣言、JS、HTML、CSS を確認し、README・プライバシーポリシー・仕様書の記述と照合した。試験には Windows、Node.js 26.13.1、Playwright 1.62.1、隔離した Chromium 151 を使用した。

### 12.1 検出とプライバシー

入力欄にボタンの役割を示す `role="button"` が付くと、テキスト・パスワード・メールの各欄も操作ボタンとして扱われ、静的な `value` 属性が候補判定に使われていた。架空のラベルを置いた実 DOM で各欄が誤検出され、属性を各1回読んだ。入力中の値を返すプロパティへのアクセスはなく、保存・外部送信する処理も見つからなかった。

`detector.js` で input の判定を type が button または submit のときに限定した。修正後は同じ3種類の入力欄で属性の読み取りが各0回、候補も0件。操作ボタン2種類はどちらも検出できた。属性の読み取りを検査する単体試験と実 DOM の回帰試験を追加し、[仕様書](../CURRENT_SPEC.md) に条件を明記した。

| 照合項目 | 結果 |
| --- | --- |
| 権限と対象ページ | storage、contextMenus の2権限。HTTP・HTTPS と許可されたローカルファイルの各フレームが対象。シークレットモードは無効。公開リソースは装飾 CSS 3点。6節の制約は残る |
| 設定と一時状態 | local は3.1節の9キー。session はタブ単位の文書識別子・強調・静音・更新番号。両領域を TRUSTED_CONTEXTS に制限。設定メッセージでは拡張 ID、設定画面の URL、最上位フレームを照合する。除外リストはページに渡さない |
| 操作と通信 | 生成×の処理は利用者のクリックを確認し、対象に専用属性を付ける。復元時はトークンを照合する。ページのボタンやダイアログを自動操作する呼び出し、外部への通信処理、解析コードは見つからなかった。拡張ページは `connect-src 'none'` を維持 |
| 配布と公開範囲 | README の配布内容にアイコン・導入手順・ポリシー・ライセンスを明記。公開対象94ファイルのパスと内容を一般パターンと非公開の検査語で照合し該当0件。補助検索の該当箇所は検査の説明、架空のパス、検査コードなど。画像4枚を目視し、アイコンを含む PNG 8枚にテキストや EXIF のチャンクがないことも確認 |

### 12.2 試験の再現性

- 小画面試験の既定の出力先が作業場の外にあり、初回の `test:release:audit` は書き込み時に EPERM で停止した。作業場内を指定して再実行し成功。既定値も `screenshots/audit-viewport/` へ直した。
- キーボード試験で範囲名の読み取り上限の検査が1回失敗した。500要素を追加した試験で、遅延実行される自動探索の読み取りもカウンターに加算されることを確認した。選択操作の前後の差を取り、読み取りが1〜64回であることと、入力欄の内容が表示されないことを検査する。
- バッチファイルだけ CRLF になる指定を外した。LF の `test.bat` を Windows で実行し、単体31件、背景処理20件、配布・書き出し検査の成功を確認した。
- `test:browser` は主に API 模擬で、最後のアニメーション検査は実 MV3。実 DOM での検出24件、祖先の CSS 切り替え2周、入力中の値の読み取り0回を確認した。実 MV3 では隔離プロファイルでモーダル、Shadow DOM、設定、広告ラボ、判定頻度を確認した。通常の Chrome プロファイルや物理ツールバーの確認は含まない。

### 12.3 初回配布候補の表示と負荷の再確認（2026-12-12）

- 表示と演出を変更した。拡張機能の起動方法、2権限、保存形式、0〜180件の設定値は維持。弾幕の種類や色は同梱の値だけを使う。ボタン周囲の切り抜きにはトップ文書ですでに取得済みの候補位置を使い、他のフレームや外部に座標を送らない。
- 設定の SVG 図形を開発用の Playwright で描画し、16・32・48・128px のアイコンを確認。README の案内画像は隔離した拡張機能でデモページを表示して撮影した。静止画で見やすいよう弾幕上限を10件にした。設定画面の画像は初期値の96件。
- 実 DOM の追加試験では180件を12件ずつ15回投入し、表示層への追加15回、見出しを含めタイマー16個、紙吹雪を追加して17個を確認。停止後のタイマーは0件。接近判定120回でコメントの矩形読み取りは0回。切り抜きの重なり、再投入時の退避、予約取り消しも確認。設定は320、375、680、1280px幅で横にはみ出さず、暗い配色とキーボード操作を確認。

#### 弾幕の短時間比較

同じ PC の Chromium 151.0.7922.34、隔離プロファイルの実 MV3、ヘッドレス、1440×900、CPU 低速化なし。変更前と変更後の配布 ZIP をそれぞれ展開し、`tests/performance-extension.cjs` の通常ページ（候補5個）で手動 LEVEL 3 の開始を含む約5秒間に5回クリックした。各条件3回の中央値で、前後で実行順を反転。主スレッド占有率は計測時間に対するページのメインスレッドのタスク時間の割合。

| 弾幕上限 | 変更前 | 変更後 | スタイル再計算時間の中央値 |
| --- | ---: | ---: | ---: |
| 0件 | 16.54% | 11.12% | 310.18 → 206.61 ms |
| 96件 | 24.92% | 16.15% | 485.59 → 338.65 ms |
| 180件 | 34.53% | 20.34% | 636.77 → 427.39 ms |

全試行で指定したピーク件数と5クリックを確認。各試行のフレーム間隔の95パーセンタイルは各条件の中央値で6.3msのまま。180件ではスクリプト実行時間の中央値が55.10msから64.47msへ増え、50msを超えたフレーム間隔は前後とも3回中合計1件あった。描画や位置処理を含む変更全体の差であり、個々の変更の寄与は分離していない。端末全体の CPU 使用率や GPU 負荷、実サイトでの長時間利用、通常の Chrome のツールバー操作はこの計測の対象外。

### 12.4 弾幕が途切れる時間と範囲選択の再確認（2026-12-12）

- 1280×800 の同じページで乱数を固定した比較では、旧版は開始約6秒で画面内のコメントが0件になった。その時点でも画面外のアニメーションが件数に含まれていた。初動の一部を後半に回し、通常時の投入間隔を調整した。標準の96件は同時上限で、画面内に見える件数は変動する。この比較では新しい初動の山が約74件、開始6秒で22件だった。
- 配布 ZIP を展開して隔離環境の Chromium 151.0.7922.34 に読み込み、トップ文書の候補1個で100ミリ秒ごとに画面と交差するコメントを数えた。開始2.8〜10秒の最小値は、標準の「発見時に全力」1280×800で13件、「ずっと全力」1440×900と390×700でともに12件。180件の「ずっと全力」1280×800では21件。4条件の計432回の観測で、候補とコメントの矩形の交差は0回。候補を移動させた後にも確認した。少量設定、候補が密集した場合、接近中や演出を抑えた場合などに最低件数は保証しない。
- この計測時点では弾幕の背景を不透明にし、ボタンの位置を避けて行を割り当てた。以下の値は縁取り文字と札を使う「クリア・ポップ」への変更前の記録。見出しと紙吹雪だけを切り抜く。12.3と同じ短時間の計測を別の時間帯に各3回実施し、主スレッド占有率の中央値は上限0・96・180件の順に11.03%、13.05%、13.43%。初動の同時表示数と投入時刻が変わっているため、描画処理のみの速度差は算出できない。
- 範囲選択後のタグ・名前・寸法は読み上げ用に残し、表示は操作ボタンと必要な警告に絞った。幅280〜1280pxの10条件でキャンセルを含む6ボタンが1行に収まり、横方向のはみ出しがないことを確認した。幅280px未満は3個ずつ2行に分ける。

### 12.5 初回公開候補の再確認（2026-12-12）

- この見出しより前の第1〜11節は開発版2.5.0の記録。1.0.0 のアイコンは第12.3節の方法で作成し、再描画した4枚と同じ内容であることを確認した。
- 案内機能の変更前後を混同しないよう、弾幕・範囲選択を修正した後の候補を対象にした。公開用の94ファイルと検証用の20ファイルを区別し、初回公開候補の履歴から生成した ZIP と照合した。
- 以下は今回の説明文の見直し前の検証。隔離した Chromium 151 で、手元のページ、設定、強調、生成×、元に戻す操作を含む試験を実施。Playwright で観測した要求はループバック7件とブラウザー内部34件で、外部宛ては0件。ブラウザー全体の通信監視や実サイトでの安全性検証は含まない。
- [Chrome の公式案内](https://developer.chrome.com/docs/extensions/how-to/distribute)に合わせ、展開した拡張を使う手順は信頼できるソースを開発環境で検証する場合に限定した。拡張IDが見える制約、候補の誤検出、サイト除外後に手動非表示を維持する際の確認、更新・削除方法を説明した。権限、保存形式、案内や非表示の動作は変えていない。

### 12.6 拡張 ID を含むスタイル参照の廃止（2026-12-12）

初回公開用 1.0.0 の追加変更。6節と12.5節までに記載した旧方式・ファイル数は変更前の記録である。現在は公開用92ファイル、開発・検証用 ZIP 18ファイル。

- 案内枠、操作バー、カオス演出でスタイルシートへのリンクを作らず、同梱の `shadow-styles.js` から Shadow DOM ごとに CSSStyleSheet を作って適用する。ページが読み込める拡張ファイルを指定する `web_accessible_resources` は削除した。追加の権限、外部ライブラリ、ビルド、外部通信はない。
- [Chrome の動的 URL](https://developer.chrome.com/docs/extensions/reference/manifest/web-accessible-resources) はセッション中に同じ ID が残る。今回は URL が不要な [ブラウザー標準の仕組み](https://web.dev/articles/constructable-stylesheets) を使った。
- Chromium 151 の隔離環境で実際の MV3 拡張を読み込み、通常表示と手動強調で、トップページと別オリジンの子フレームから確認した。操作部、案内、カオスの各スタイルが適用され、検査した Shadow DOM に拡張 URL や link 要素はなく、各シートの href は null。テストページのリソースタイミングにも拡張 URL の記録はなかった。従来のクリック拒否、選択、元に戻す操作、設定保存、除外も確認した。
- 対象は上記の露出経路。案内の要素や host.css から拡張の存在は推測できる。サイトが表示を変更する可能性もある。完全な匿名性、実サイト全般や Chrome 123 での挙動は確認していない。
