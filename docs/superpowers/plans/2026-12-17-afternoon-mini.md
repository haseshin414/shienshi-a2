# 午後ミニ・維持モード・弱点タグ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 設計書の段階0〜3（不具合修正・維持モード・弱点タグ・午後ミニ）を、既存の記録を壊さずに入れる。

**Architecture:** 計算はすべて `js/logic.js`（DOM非依存、`globalThis.A2Logic`）に置き、Node の素のスクリプト `dev/test-logic.js` で検査する。画面は `js/app.js`、保存は `js/db.js`（version 1 のまま、ストア追加なし）。午後ミニの記録は `sets` に `kind:'output'`、問題は `data/output.json`。

**Tech Stack:** 素の HTML/CSS/JS、IndexedDB、Service Worker、Node 24（テストのみ、依存なし）。

**Spec:** `docs/superpowers/specs/2026-12-17-afternoon-mini-design.md`（原文は依頼時の設計書）

## Global Constraints

- IndexedDB `version` は 1 のまま。新しいストアを作らない。
- 午後ミニの記録は `sets` に `kind:'output'`。`attempts` / `review` / `flags` に入れない。
- 古いバックアップ（tags・memo・kind:'output' が無いもの）がそのまま復元できる。バックアップ `version` は 1。
- 既存の問題IDと問題文（`data/questions.json`）は変更しない。
- CSP（`index.html` の meta）は変えない。style 属性・インラインスクリプトは使わない。
- `sw.js` の `SHELL` に `data/output.json` を足し、`VERSION` を `2026-12-17-1` にする。
- 答案400字、タグ1件20字・最大3件、一言メモ60字。
- 午後ミニの字数制限は20〜60字、要点は2〜3個、ID は `O-` + 4桁。
- 合格圏・維持モードの線は 72 点（18/25）。80 点の線は表示から消す。
- タグ語彙：`知識不足 / 本質理解不足 / 条件見落とし / 観点ズレ / 書き方 / 選択ミス`。A-2用は `知識不足 / 本質理解不足 / 条件見落とし / 選択ミス`、午後ミニ用は `知識不足 / 本質理解不足 / 条件見落とし / 観点ズレ / 書き方`。
- 1日の問題数の初期値は 10（保存済みの `dailyGoal` は上書きしない）。午後ミニ上限は 3/5/8（初期5）、週60分。
- コミット・プッシュはしない（今回の依頼の指示）。

## Review Focus

1. 午後ミニのセットを途中でやめて翌日開く → 古いセットは `abandoned` にして新しく選び直す（前日の残りを今日の上限に数えない）。`staleOutputSet` のテストで固定。
2. 週の境目（月曜始まり）と日付の境目で、今日の件数・週の分数が正しく切り替わる。`outputUsage` のテストで固定。
3. 問題データから消えた／`retired` になった問題IDの記録 → 再出題しないが、書き出しでは行として残る。`selectOutput` と `buildOutputRows` のテストで固定。
4. 模試の確認UIが開いている間に時間切れ → 採点は一度だけ。画面が描き替わったら確認UIは閉じて「いいえ」扱い（app.js、手動確認項目）。
5. バックアップに `kind:'output'` で `items` が壊れている／`__proto__` 等 → 全体を断る。`sanitizeBackup` のテストで固定。

---

### Task 1: テスト土台・出典表示・72点の合格圏と維持モード

**Files:**
- Create: `dev/test-logic.js`
- Modify: `js/logic.js`（`mockVerdict`, `mockReadiness` と新関数）

**Interfaces:**
- Produces:
  - `PASS_SCORE = 72`
  - `sourceShort(source) -> string` 例 `{year:'令和元年度',season:'秋期',no:1}` → `'令和元年度秋期 午前Ⅱ 問1'`、`'10月'` → `'令和2年度10月 午前Ⅱ 問5'`
  - `sourceFull(source) -> string` → `'出典：情報処理安全確保支援士試験 令和元年度秋期 午前Ⅱ 問1'`
  - `mockVerdict(score)`：72以上 `ready/合格圏`、60以上 `pass/合格ライン`
  - `mockReadiness(history)`：直近3回すべて72以上で `ready`
  - `maintenanceMode(history) -> boolean`（＝ `mockReadiness(history).state === 'ready'`）
  - `dailyGoalFor(goal, maintenance) -> number`（維持モードなら `Math.min(goal, 10)`）
- テスト土台：`dev/test-logic.js` は `require('../js/logic.js')` 後 `globalThis.A2Logic` を使う。`eq(actual, expected, name)` は JSON 比較、失敗数を数えて最後に `process.exit(fail ? 1 : 0)`。

- [ ] Step 1: テストを書く
```js
eq(L.sourceFull({ year: '令和元年度', season: '秋期', no: 1 }), '出典：情報処理安全確保支援士試験 令和元年度秋期 午前Ⅱ 問1', '出典の正式表示');
eq(L.sourceShort({ year: '令和2年度', season: '10月', no: 5 }), '令和2年度10月 午前Ⅱ 問5', '出典の短い表示');
eq(L.mockVerdict(72).key, 'ready', '72点で合格圏'); eq(L.mockVerdict(71).key, 'pass', '71点は合格ライン');
eq(L.maintenanceMode([h(72), h(80), h(76)]), true, '直近3回すべて72以上で維持モード');
eq(L.maintenanceMode([h(90), h(90), h(90), h(68)]), false, '直近で割ったら通常へ');
eq(L.maintenanceMode([h(80), h(80)]), false, '3回未満は通常');
eq(L.dailyGoalFor(30, true), 10, '維持モードは1日10問'); eq(L.dailyGoalFor(30, false), 30, '通常は設定どおり');
```
- [ ] Step 2: `node dev/test-logic.js` → 未定義関数で FAIL
- [ ] Step 3: 実装（`sourceShort`: `year + season + ' 午前Ⅱ ' + '問' + no`。`no` が無ければ問の部分を省く）
- [ ] Step 4: `node dev/test-logic.js` → 全 PASS

### Task 2: 弱点タグ・一言メモ（A-2）とログ書き出し

**Files:** Modify `js/logic.js`（`buildLogRows`, `CSV_HEADER`, `toCSV`）、Test `dev/test-logic.js`

**Interfaces:**
- Produces:
  - `TAGS`（6語、上の順）、`tagsFor(kind: 'a2'|'output') -> string[]`
  - `MEMO_MAX = 60`, `ANSWER_MAX = 400`, `TAG_MAX_LEN = 20`, `TAG_MAX_COUNT = 3`
  - `applyAttemptNote(attempt, {tags?, memo?}) -> attempt`：新しいオブジェクトを返す。tags は `tagsFor('a2')` に含まれるものだけ・重複なし・最大3件、空なら項目ごと消す。memo は trim・60字で切る・空なら消す。
  - `buildLogRows` の各行に `tags: string[]`, `memo: string` を追加。
  - `CSV_HEADER` の末尾に `'原因タグ', '一言メモ'`。CSVではタグを `/` で連結。
  - `tagCounts(attempts, kind) -> [{tag, count}]`：`tagsFor(kind)` の順、不正解（a2）の記録だけ数える。

- [ ] Step 1: テスト
```js
const a0 = { ts: '2026-12-17T01:00:00.000Z', qid: 'R01A-01', correct: false };
eq(L.applyAttemptNote(a0, { tags: ['条件見落とし', '書き方', '条件見落とし'], memo: '  否定形を読み落とした ' }).tags, ['条件見落とし'], 'A-2では書き方を捨て重複も消す');
eq('tags' in L.applyAttemptNote({ ...a0, tags: ['知識不足'] }, { tags: [] }), false, 'タグを外すと項目ごと消える');
eq(L.applyAttemptNote(a0, { memo: 'あ'.repeat(80) }).memo.length, 60, 'メモは60字まで');
// CSV: ヘッダ末尾2列と、行に「知識不足/選択ミス」「メモ」が入る。タグなしの古い記録は空欄
eq(L.tagCounts([{ ...a0, tags: ['選択ミス'] }, { ...a0, correct: true, tags: ['選択ミス'] }], 'a2').find(r => r.tag === '選択ミス').count, 1, '原因別件数は不正解だけ');
```
- [ ] Step 2: FAIL を確認 → Step 3: 実装 → Step 4: PASS

### Task 3: `sanitizeBackup` の拡張

**Files:** Modify `js/logic.js:244-307`、Test `dev/test-logic.js`

**Interfaces:**
- Produces: `sanitizeBackup` が次を受け付ける（ほかは今までどおり）
  - attempts の任意 `tags`（文字列20字以内×最大3）と任意 `memo`（60字以内）
  - sets の `kind: 'output'`。このとき `items` 必須（配列、最大1000件）。各 item：`oid`(str≤20) `answer`(str≤400) `hits`(0〜9の整数、最大5件) `self`(`'○'|'△'|'×'`) `tags`(上と同じ、省略時 `[]`) `seconds`(0〜1e7の数) `ts`(ISO) `flag`(任意 bool)。余計な項目は捨てる。

- [ ] Step 1: テスト：①既存形式（tags等なし、模試あり）のバックアップが前と同じ結果になる、②tags/memo付き attempt と output セットが通り余計な項目が消える、③ `self:'◎'`、answer 401字、tags 4件、`kind:'output'` で items なし、`kind:'xyz'` がそれぞれ例外。
- [ ] Step 2: FAIL → Step 3: 実装 → Step 4: PASS

### Task 4: 午後ミニのロジック

**Files:** Modify `js/logic.js`、Test `dev/test-logic.js`

**Interfaces:**
- Produces（`history` は `outputHistory(sets)` の戻り値）:
  - `OUTPUT_TYPES = ['本質説明','条件変更','誤答添削']`, `OUTPUT_LIMIT_CHOICES = [3,5,8]`, `OUTPUT_DEFAULT_LIMIT = 5`, `OUTPUT_WEEK_SECONDS = 3600`, `OUTPUT_INTERVALS = {'×':1,'△':3,'○':7}`
  - `charCount(s) -> number`（`[...s].length`）
  - `validateOutputQuestions(list) -> string[]`（問題点の一覧。空なら正常）：ID形式と重複、type、limit 20〜60、`charCount(model) <= limit`、points 2〜3、誤答添削なら givenAnswer あり、status。
  - `outputHistory(sets) -> [{setId, oid, answer, hits, self, tags, seconds, ts, flag}]`（`kind:'output'` の items を ts 昇順に平らに）
  - `selfGrade(hitCount, pointCount) -> '○'|'△'|'×'`
  - `outputStatus(oid, history, todayStr) -> {state:'new'|'due'|'waiting'|'mastered', due}`：直近2件が○なら mastered。due = 直近の日付 + 間隔。
  - `outputUsage(history, todayStr, limit) -> {doneToday, weekSeconds, remaining, capped}`：週は月曜始まり。週3600秒以上なら remaining 0。
  - `selectOutput(questions, history, todayStr, n, rand) -> oid[]`：active かつ今日未出題の問題から、期限の来た復習（期限の古い順）→ 未出題（ランダム）。waiting / mastered / retired は出さない。
  - `staleOutputSet(set, todayStr) -> boolean`（active で startedAt の日付が今日でない）
  - `outputFlagged(history) -> Set<oid>`（各問題の直近の記録に flag）
  - `buildOutputRows(history, omap) -> rows`（`{datetime, kind:'mini', questionId, type, basedOn, self, tags, seconds, flagged}`。omap に無いIDは type/basedOn 空欄）
  - `outputToCSV(rows)`：ヘッダ `日時,種別,問題ID,type,basedOn,自己採点,タグ,秒数,印`
  - `OUTPUT_LOG_FORMAT = 'shienshi-a2-output-log'`
  - `pickForGrader(history, sinceStr, okCount, rand) -> items`（since 以降の△×すべて＋○からランダムに okCount 件、時刻順）
  - `graderMarkdown(items, omap) -> string`：先頭行 `短い記述答案の第二意見です。要点との照合と観点ズレの有無を見てください。`、1問ずつ `## n. ID（type）` と問題文・（誤答添削なら直す対象）・字数制限・自分の答案・模範の要点・自己採点・タグ。

- [ ] Step 1: テスト（主要な値）
```js
eq(L.outputStatus('O-0001', [it('O-0001', '×', '2026-12-10')], '2026-12-17'), { state: 'due', due: '2026-12-11' }, '×は翌日');
eq(L.outputStatus('O-0001', [it('O-0001', '△', '2026-12-16')], '2026-12-17').due, '2026-12-19', '△は3日後');
eq(L.outputStatus('O-0001', [it('O-0001', '○', '2026-12-16')], '2026-12-17'), { state: 'waiting', due: '2026-12-23' }, '○は7日後');
eq(L.outputStatus('O-0001', [it('O-0001','○','2026-12-01'), it('O-0001','○','2026-12-08')], '2026-12-17').state, 'mastered', '○2回連続で停止');
eq(L.outputStatus('O-0001', [it('O-0001','○','2026-12-01'), it('O-0001','△','2026-12-04'), it('O-0001','○','2026-12-08')], '2026-12-17').state, 'due', '間に△があれば連続ではない');
eq(L.outputUsage(five_today, '2026-12-17', 5).remaining, 0, '5問で今日は終わり');
eq(L.outputUsage(week_3600s, '2026-12-17', 5).capped, true, '週60分で終わり');
eq(L.outputUsage(last_sunday_items, '2026-12-14', 5).weekSeconds, 0, '月曜で週が切り替わる');
eq(L.selfGrade(2, 2), '○'); eq(L.selfGrade(1, 3), '△'); eq(L.selfGrade(0, 2), '×');
// selectOutput: retired・今日済・waiting は出ない、期限の古い復習が先頭
// graderMarkdown: 先頭行が固定文、「自己採点：△」「タグ：観点ズレ」を含む
// buildOutputRows / outputToCSV: kind 'mini'、印は「あり/なし」、消えた問題も行が残る
```
- [ ] Step 2: FAIL → Step 3: 実装 → Step 4: PASS

### Task 5: 初回30問 `data/output.json`

**Files:** Create `data/output.json`、Test `dev/test-logic.js`（データ検査）

- 内訳：本質説明14・条件変更9・誤答添削7。分野は ③Web・アプリ 14、⑤ 6、② 4、土台 3、④ 2、⑥ 1。
- `basedOn` は `questions.json` の既存ID、またはトピック名（例 `OAuth 2.0 PKCE（RFC 7636）`）。
- すべてオリジナルの文。IPA の問題文を写さない。

- [ ] Step 1: テスト：`validateOutputQuestions(require('../data/output.json'))` が `[]`、件数30、`basedOn` が `R..` 形式なら `questions.json` に存在。
- [ ] Step 2: FAIL（ファイルなし）→ Step 3: 作問 → Step 4: PASS

### Task 6: 画面（段階0〜2）

**Files:** Modify `js/app.js`, `js/db.js`, `css/style.css`, `sw.js`

- `askConfirm(message, okLabel) -> Promise<boolean>`：`<div class="dialog-back"><div class="dialog" role="alertdialog">` を body に足す。`render()` が呼ばれたら開いている確認を false で閉じる。`confirm()` 呼び出しをすべて置き換える（模試の採点・中断、セットの途中終了、復元）。
- 試験日：`.date-input` に `appearance:none; min-width:0; max-width:100%` と `::-webkit-date-and-time-value{text-align:left}`、`.card{min-width:0}`。
- 出典：`sourceText` を `L.sourceShort` に、解説の出典行を `L.sourceFull` に。設定画面に「問題文の出典：IPA 情報処理安全確保支援士試験 午前Ⅱの過去問題。解説と午後ミニはこのアプリのオリジナルです。」
- `DEFAULT_SETTINGS.dailyGoal = 10`。
- 維持モード：ホームでボタンを「A-2 維持 10問」、今日の目標に `dailyGoalFor`、維持モードの説明を一行。模試カード・成績の線を72に。
- A-2誤答の解説画面に原因タグ（1タップ、もう一度で外す）と一言メモ（`maxlength=60`）。`db.recordAnswer` が attempt のキーを返すようにし、`db.patchAttempt(id, fn)` で即保存。
- 成績画面に「間違いの原因」件数。
- ログJSONの `fields` に tags / memo を足す。
- `sw.js`：VERSION と SHELL。
- 確認：`node dev/test-logic.js` PASS、`node --check js/*.js sw.js`。

### Task 7: 画面（段階3 午後ミニ）

**Files:** Modify `js/app.js`, `js/db.js`, `css/style.css`

- 起動時に `data/output.json` を読む（失敗しても起動は続け、午後ミニだけ使えない表示）。
- ホーム：`午後ミニ N問` ボタン、`今日 x/limit済`、`今週の午後ミニ m/60分`。上限到達なら `<p class="done-note">今日のアウトプットは終わり。机で科目Bへ</p>` だけ（ボタンなし）。出せる問題がなければその旨。途中のセットがあれば「午後ミニのつづき」。
- 出題：種別・basedOn・問題文・（誤答添削なら直す対象）・`<textarea maxlength=limit>` と `n/limit字` カウンタ。空欄では「答え合わせ」不可。
- 答え合わせ：自分の答案・模範解答・要点チェック（ボタン）→ 自己採点をその場で表示。△×のときだけタグ（午後ミニ用5語、最大2個）を出す。「あやしい」印。「記録して次へ」で `items` に1件足して保存（`db.saveOutput(set, finished)`）。
- 終了画面：○△×一覧。上限到達なら終わりの一言。
- 設定：午後ミニの1日上限 3/5/8。
- データ：「午後ミニ」区画に grader用Markdown（直近7日）と台帳用CSV/JSON。
- フラグ：「午後ミニ（あやしい印）」の一覧。
- 連続日数：`studyStreak` に午後ミニの item の ts も渡す。
- 確認：`node dev/test-logic.js` PASS、`node --check`。
