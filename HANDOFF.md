# HANDOFF.md — シフト申し送り（毎回上書き）
最終更新: 2026-12-29 / Claude

## 現在作業中の機能と背景
- 作業中の機能はない。直近は「NFL TACTICS（戦術辞典）を Fan Hub の `/tactics/` で公開」を完了した。

## このシフトで完了したこと
- Tactics（別リポジトリ `Tomohiro9140/nfl-play-tactics`）のデザインを Fan Hub に寄せ、https://nfl-fanhub.onrender.com/tactics/ で公開。メニューに「TACTICS」を追加。
- 配信は `server/tacticsSite.ts`、ファイルは `tactics-site/`、入れ替えは `pnpm tactics:update`（手順は `AGENTS.md` の「NFL TACTICS の更新手順」）。今入っている版は Tactics の `c75f2aa`。
- ユーザーの判断: トップページの「今日の用語」カードは入れない（Fan Hub の PR #21 はマージせずに閉じた）。

## 次のシフトでやること
- 急ぎの追加作業はない。ユーザーの新しい依頼を優先する。
- 提案済み・返事待ち: `client/index.html` の canonical と SNS共有用の画像が、使っていない `nfl-fanhub-japan.com` を指している。直すなら今の住所（`nfl-fanhub.onrender.com`）にし、`client/src/index.html.audit.test.ts` も合わせる。画像（`/manus-storage/...`）が今の住所で開けるかも確かめる。
- 新しく作られたAI要約の質をユーザーと確認し、必要なら `server/geminiSummary.ts` の `buildSummaryPrompt` を調整する。
- **2027年1月中旬（ワイルドカード週）**: 進出チームのトップページに次の試合（WILD CARD など）が出るか、試合後に結果とハイライトが出るかを確認する（表示の対応は 2026-12-08 に実装済み）。
  - 敗退したチームは、翌シーズンの日程が入るまで最後の試合を「LAST GAME」で表示する（仕様）。1位シードのワイルドカード週は、相手が決まるまで Week 18 の試合が出る。
- **2027年6月中**: `docs/season-operations.md` の「6月中」の作業。

## 注意点
- **今のHPの住所は https://nfl-fanhub.onrender.com 。** `nfl-fanhub-japan.com` は使っていない（開けなくても問題ではない）。
- Tactics を main に入れただけでは `/tactics/` は更新されない。`tactics-site/` は直接直さない。
- 既存の失敗テストは34件（8ファイル）。新しい失敗を増やさない。
- AI要約は記事を押したときに別の通信で届く。一覧のデータ（`officialFeed.byTeam`）には要約が入っていない。
- 外部ページの形式を調べるときは、作業ブランチへの push でだけ動く一時的な Actions を使い、調査後に削除する。
