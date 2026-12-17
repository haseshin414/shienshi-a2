# 午後ミニ段階化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 午後ミニを「本質→判別→事例」の3段階（分野×段階の進級管理つき）に組み直し、観点タップ・穴埋め/白紙・根拠タップ・grader判定入力を入れる（設計の P0〜P5 すべて）。

**Architecture:** 判定・選題・検査はすべて `js/logic.js`（DOM非依存の純関数、`globalThis.A2Logic`）に置き `dev/test-logic.js` で検査する。進級状態は保存せず、記録（sets の items）を時刻順に再生して毎回求める（単調、DB変更不要、grader判定が入れば自然に再計算）。画面は `js/app.js`。

**Tech Stack:** 素の HTML/CSS/JS、IndexedDB、Service Worker、Node（テストのみ）。

**Spec:** `docs/superpowers/specs/2026-12-17-afternoon-staging-design.md`（原文は依頼時の設計案）

## Global Constraints

- IndexedDB `version` は据え置き（1）。ストア追加なし。バックアップ `version` は 1。
- 既存記録の互換：`mode` 無し＝白紙、タップ正誤無し＝「確認つきではない○」。今の卒業状態（○○）と再出題の日程は引き継ぐ。
- `data/questions.json`（既存300問）は変更しない。`data/output.json` の既存30問は既存項目の値を変えず、項目の追加だけ。
- CSP（`index.html`）は変えない。style 属性・インラインスクリプトは使わない。
- `sw.js` の `VERSION` を `2026-12-17-2` にし、`SHELL` に必要なファイルがすべてあることを確かめる（新ファイルは作らない）。
- 対象分野 `STAGE_FIELDS = ['②','③','⑤']`。ほかの分野の問題も同じ規則で進級するが、新問の割り当ては対象分野を先に回す。
- 観点の語彙 `ASKS = ['原因','対策','理由','仕組み','被害・影響','確認方法']`。
- 作問はすべてオリジナル、根拠に自信のないものは作らない。機械検査を通して `active`。
- 字数：答案400字、`limit` 20〜60、`think` 80字以内、事例本文 計200〜400字・3〜8文。
- commit・push はしない（今回の依頼）。

## Review Focus

1. 古い記録だけの利用者（`mode`・`asksOk` 無し）→ ○○の問題は卒業のまま、期限は今と同じ。`outputStatus` のテストで固定（Task 2）。
2. 分野の今の段階に新問も期限の復習も無い → 行き止まりにせず、その段階の問題を古い順に「おさらい」で出す。`planOutput` のテストで固定（Task 4）。
3. grader が自己採点より低い判定を後から入れる → その○は卒業・進級に数えず、次回は3日後。分野で14日に2件で基準+1。`fieldProgress`・`outputStatus` のテストで固定（Task 3・2）。
4. 進級は再生で求めるので、直近の成績が落ちても段階は下がらない（grader判定で根拠の○が消えた場合だけ下がる）。`fieldProgress` のテストで固定（Task 3）。
5. バックアップの新項目が壊れている（`mode:'x'`、`evidencePick` 範囲外、`grader:'◎'`、`inject` が数値）→ 全体を断る。`sanitizeBackup` のテストで固定（Task 1）。

---

### Task 1 (P0+P1 データ): 問題データの項目・検査、記録項目とバックアップ

**Files:** Modify `js/logic.js`（`validateOutputQuestions`, `outputItem`, `sanitizeBackup`, `outputHistory`）、`dev/test-logic.js`

**Interfaces — Produces:**
- `OUTPUT_TYPES = ['本質説明','条件変更','誤答添削','事例']`、`ASKS`、`STAGE_FIELDS`、`STAGE_LABELS = {1:'本質',2:'判別',3:'事例'}`
- `stageOf(q) -> 1|2|3`（本質説明→1、条件変更・誤答添削→2、事例→3）
- `validateOutputQuestions` の追加検査：`field` は CATEGORIES のキー／`theme` 1〜30字、同じ theme が2分野にまたがらない／`asks` は ASKS の1〜2語・重複なし／`spans` は points と同数・各々 model の部分文字列・互いに重ならない／`think` 任意・80字以内／事例は `case` 3〜8文・計200〜400字・`evidence` は範囲内・重複なし・1個以上で全文ではない、事例以外に `case`・`evidence` があれば誤り／誤答添削は `tagHint` 必須／`status` は active・retired・draft。
- 記録 item の任意項目：`mode: 'cloze'|'blank'`、`asksOk: bool`、`causeOk: bool`、`evidencePick: int[]`（0〜7、最大8個）、`evidenceOk: bool`、`grader: '○'|'△'|'×'`。セットの任意項目：`inject: string`（20字以内）。
- `outputHistory` は上の項目を、記録に有るときだけ写す（無い項目は出力に出さない）。

- [ ] Step 1: テスト：正しい問題（各型・事例を含む）は検査を通る／`spans` が部分文字列でない・数が違う・重なる、`asks` が語彙外・3語、事例の字数199・401、文が2・9、`evidence` 範囲外・重複・空、事例以外の `case`、誤答添削の `tagHint` 無し、theme が2分野 → それぞれ検出。`draft` は通る。新項目つき item のバックアップが通る／上の Review Focus 5 の壊れ方で断る／古い形は前と同じ結果。
- [ ] Step 2: `node dev/test-logic.js` → 新テストが FAIL
- [ ] Step 3: 実装
- [ ] Step 4: `node dev/test-logic.js` → 全 PASS

### Task 2 (P1+P2 判定): 観点・失点理由・根拠の採点、穴埋め、卒業・期限

**Files:** Modify `js/logic.js`、`dev/test-logic.js`

**Interfaces — Produces:**
- `asksLabel(asks) -> string`（`asks.join('＋')`）
- `asksChoices(q, rand) -> string[4]`：正解ラベル1つ＋誤答3つを混ぜたもの。1語なら他の語。2語 [A,B] なら A 単独・B 単独・片方を他の語に替えた組から。
- `causeCorrect(q, tag) -> bool`（`tag === q.tagHint`）、`evidenceCorrect(q, picks) -> bool`（集合として完全一致）
- `modelSegments(model, spans) -> [{text, point: number|null}]`（位置順、連結すると model）
- `clozeAnswer(segments, fills) -> string`（要点部分を fills[point] に置き換えて連結）
- `outputMode(q, history, forceCloze) -> 'cloze'|'blank'|null`：本質説明以外は null。forceCloze・記録なし・直近の実効判定が× → cloze、それ以外 blank。
- `effGrade(item)`（`grader || self`）、`isDowngrade(item)`（grader が self より低い）
- `verifiedOk(item, q) -> bool`：実効判定○ かつ `asksOk === true`、誤答添削は `causeOk === true`、事例は `evidenceOk === true`。
- `outputStatus(oid, history, today)` の変更：卒業＝直近2件が実効○・`mode !== 'cloze'`・タップ正誤が false でない。期限は実効判定の間隔、下げられた記録は3日。

- [ ] Step 1: テスト：`asksChoices` は4つ・重複なし・正解を含む（1語・2語）。`modelSegments` の連結が model、要点番号が正しい（spans が points と逆順でも）。`clozeAnswer`。`outputMode`：初回 cloze／cloze○の次 blank／blank×の次 cloze／強制 cloze／条件変更は null。卒業：古い○○は卒業、cloze○→blank○は未卒業、blank○(asksOk:false)は未卒業、grader△の○は未卒業で期限3日後。`verifiedOk`：古い○は false、誤答添削で causeOk 無しは false。
- [ ] Step 2: FAIL を確認
- [ ] Step 3: 実装
- [ ] Step 4: 全 PASS

### Task 3 (P3 進級): 分野×段階の進級管理

**Files:** Modify `js/logic.js`、`dev/test-logic.js`

**Interfaces — Produces:**
- `fieldProgress(field, questions, history, today) -> { field, label, stage: 1|2|3, desk: bool, stalled: bool, penalty: 0|1, sinceStage: number, themes: {done,total,need}, asks: {rate,count}, judge: {ok,count,need,mastered}, cases: {ok,count,need,evidenceRate} }`
  - 記録を時刻順に再生し、各記録のあとで今の段階の基準を満たせば段階を上げる（連続して満たせば続けて上げる）。問題の無い段階は飛ばす。3段階を越えたら `desk: true`（stage は 3）。
  - 本質：卒業したテーマ（そのテーマの本質説明が1問でも卒業）≥ min(3, テーマ数)+penalty（テーマ数で頭打ち）、かつ観点タップの記録がある直近10件で5件以上・正答率0.8以上。
  - 判別：判別の直近6件で `verifiedOk` ≥ 4+penalty、かつ卒業した判別問題 ≥ 2。
  - 事例：事例の直近5件が min(5, 事例数) 件以上、根拠正答率 ≥ 0.8、`verifiedOk` ≥ 3+penalty。
  - penalty：その時点から14日以内（その日を含む）の、その分野の `isDowngrade` 記録が2件以上なら1。
  - stalled：今の段階に入ってから新形式（`asksOk` が有る）記録が10件以上、または分野の直近3件の実効判定がすべて×。desk なら false。

- [ ] Step 1: テスト：初期は段階1／3テーマ卒業＋観点80%で段階2／観点70%では上がらない／テーマ2つの分野は2つで上がる／判別6件中4件確認つき○＋卒業2問で段階3／事例で desk／段階2のあと×が続いても段階2のまま／grader で根拠の○を下げると段階1に戻る／14日内2件の下げで基準+1（3→4テーマ必要）／10件で停滞・×3連続で停滞。
- [ ] Step 2: FAIL を確認
- [ ] Step 3: 実装
- [ ] Step 4: 全 PASS

### Task 4 (P3 出題): 分野×段階の出題

**Files:** Modify `js/logic.js`、`dev/test-logic.js`

**Interfaces — Produces:**
- `planOutput(questions, history, today, n, opts:{rand, injectedToday}) -> {ids: string[], inject: string|null}`
  1. 期限の来た復習（解放済み段階のみ、期限の古い順、最大3）
  2. 停滞した分野（対象分野が先）があり今日まだ差し込んでいなければ、その分野の本質説明から1問（直近の記録と同じテーマを優先、次に解いた時期の古いもの）。`inject` にそのID。
  3. 新問：分野ごとの待ち行列（今の段階の新問 → 下の段階の新問 → 今の段階に新問も期限も無ければ「おさらい」：今の段階の解いた問題を古い順）。desk の分野は全段階の新問だけ。分野の順は対象分野が先、その中は最後に解いた時刻の古い順。1周1問ずつ。
  4. 余りがあれば残りの期限の復習。
  - 共通：今日解いた問題・今日出したテーマ・未解放の段階・active 以外は出さない。
- `selectOutput(questions, history, today, n, rand) -> string[]`（`planOutput(...).ids`）
- `injectedOn(sets, today) -> bool`（今日始めた午後ミニに `inject` があるか）

- [ ] Step 1: テスト：既存の選題テストが（field/theme を足して）通る／段階1の分野に判別は出ない／復習は3枠まで・余れば残りも／同じ日に同じテーマは出ない／②③⑤を順に回す（最近解いた分野は後）／停滞で穴埋め差し込み・`injectedToday` なら差し込まない／おさらい／desk の分野。
- [ ] Step 2〜4: FAIL → 実装 → 全 PASS

### Task 5 (P5 grader): 書き出しの優先順位と判定入力、台帳の列

**Files:** Modify `js/logic.js`（`pickForGrader`, `graderMarkdown`, `buildOutputRows`, `outputToCSV`）、`dev/test-logic.js`

**Interfaces — Produces:**
- `pickForGrader(history, sinceStr, qmap, max=10) -> item[]`：since 以降で grader 未入力のもの。`verifiedOk` の○（新しい順）→ △×（新しい順）で max まで取り、時刻順に返す。
- `applyGrader(set, ts, grade|null) -> set`（新しいオブジェクト。同じ ts の item に `grader` を付ける／null なら外す）
- `graderMarkdown`：既存の行に加え、事例は本文（番号つき）と選んだ根拠、本質は `解き方：穴埋め／白紙`、`観点タップ：正解／不正解`。
- 台帳の行・CSV の末尾に `分野, 段階, モード, 確認つき, grader` を追加（JSON は `field, stage, mode, verified, grader`）。

- [ ] Step 1: テスト：優先順位と上限、grader 入力済みは除く、`applyGrader` の付け外しと元を変えない、Markdown に事例本文・選んだ根拠、CSV の列。
- [ ] Step 2〜4: FAIL → 実装 → 全 PASS

### Task 6 (P0+P4 作問): 既存30問の項目追加と新問

**Files:** Modify `data/output.json`、`dev/test-logic.js`

- 既存30問に `field / theme / asks / spans`。既存項目の値は変えない（`git show HEAD:data/output.json` と比べる検査スクリプトで確認）。
- 新問 O-0031〜：② 本質3テーマ（ファイアウォール・DMZ・メール認証）、判別4、事例4／⑤ 本質2テーマ（OAuth・OIDC・パスキー）、判別1、事例4／③ 事例4。すべて active。
- テスト：検査に通る／ID連番／既存30問の型の内訳は前と同じ（14/9/7）／対象3分野それぞれ本質テーマ4以上・判別6以上・事例4以上／事例は12問。

- [ ] Step 1: データテストを書く → FAIL
- [ ] Step 2: データを書く → 全 PASS、既存項目の不変を確認

### Task 7 (P1〜P5 画面): app.js・CSS・sw.js

**Files:** Modify `js/app.js`、`css/style.css`、`sw.js`

- 問題画面：観点4択 → （誤答添削）失点理由 → （事例）根拠の文タップ → （本質の初回）worked example → 白紙の textarea か穴埋め入力。各タップは押した時点で正誤を表示。
- 答え合わせ画面：観点・失点理由・根拠の結果、模範答案は要点ごとに色分け。記録 item に新項目。
- ホーム：対象分野ごとの段階と進み具合（`fieldProgress`）、desk なら「この分野は机へ」、停滞の表示。出題は `planOutput`、セットに `inject`。
- データ画面：grader 書き出しの説明を更新、「graderの判定を入れる」一覧（直近14日・新しい順・30件まで、○△×を1タップ、同じものをもう一度で外す）。
- `sw.js` VERSION を `2026-12-17-2`。
- 確認：`node --check js/app.js`、`node dev/test-logic.js`。ブラウザでの手動確認は未検証項目として報告。
