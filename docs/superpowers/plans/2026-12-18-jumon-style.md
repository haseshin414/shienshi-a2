# 午後ミニ 重問式 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 午後ミニに、選択穴埋めから始まる本質説明の梯子、テーマ単位の要項カード、必/準、絞り込み型・断片つなぎ型（作問つき）を足す。

**Architecture:** 判定・選題・検査は `js/logic.js`（DOM非依存、`globalThis.A2Logic`）に置き `dev/test-logic.js` で検査。進級は今どおり記録の再生で求める。画面は `js/app.js`、カードは新ファイル `data/themes.json`。

**Tech Stack:** 素の HTML/CSS/JS、IndexedDB、Service Worker、Node（テストのみ）。

**Spec:** `docs/superpowers/specs/2026-12-18-jumon-style-design.md`

## Global Constraints

- IndexedDB version・ストア据え置き。バックアップ version 1。古い記録・古いバックアップはそのまま読める。
- `data/questions.json` は変えない。`data/output.json` の既存52問は既存項目の値を変えず `rank`・`choice` の追加だけ。新問は O-0053〜O-0058。
- CSP を変えない（style 属性・インラインスクリプト禁止）。
- `sw.js`：VERSION を `2026-12-18-1`、SHELL に `data/themes.json`。
- rank 無し＝「必」。梯子：choice あり `['choice','cloze','bridge','blank']`、なし `['cloze','blank']`。× で1段下げ、ほかは1段上げ。mode 無し＝blank。
- 作問はオリジナル、根拠に自信のないものは作らない、対象は②③⑤。
- commit・push しない（今回の依頼）。

## Review Focus

1. 古い記録（mode・rank 無し）だけの利用者 → 段階・卒業・期限が今と同じ。既存テストを全部そのまま通すことで固定（各 Task）。
2. 問題データが更新されて、記録の mode が今の梯子に無い（choice の記録があるのに choice が消えた／bridge の記録で梯子が2段）→ 落ちずに下の段から。`outputMode` のテスト（Task 2）。
3. themes.json が読めない・壊れている → 午後ミニは動き、カードだけ出ない。`validateThemeCards` がエラー一覧を返すことをテスト（Task 1）、app は state.cardError で握りつぶす（Task 5）。
4. 「必だけ」で今の段階に必の新問が無い → 準を出さず、必のおさらいへ（行き止まりにしない）。`planOutput` のテスト（Task 3）。
5. バックアップの新項目が壊れている（choicePick 4、narrowPick に -2、orderPick 7個、pickOk が文字列、mode 'x'）→ 全体を断る。`sanitizeBackup` のテスト（Task 1）。

---

### Task 1: データ検査・記録項目・バックアップ

**Files:** Modify `js/logic.js`, `dev/test-logic.js`

**Interfaces — Produces:**
- `OUTPUT_TYPES` に `'絞り込み','断片つなぎ'`（段階3）。`OUTPUT_MODES = ['choice','cloze','bridge','blank']`。`RANKS = ['必','準']`、`rankOf(q) -> '必'|'準'`（無ければ必）。
- `validateOutputQuestions`：rank は RANKS／choice は本質説明だけ・span は model の部分文字列・wrong は3個 `{text(1〜40字), why(1〜60字), off?: bool}`・off が1個以上・text は重複せず span と違う／絞り込みは facts 3〜6文・計100〜400字、candidates 3〜5個 `{text 1〜40字, cut: null | 事実番号の配列(1個以上・重複なし・範囲内)}`・cut null がちょうど1個／断片つなぎは fragments 4〜6個・各1〜60字／それぞれ自分の型以外に項目があれば誤り。
- `validateThemeCards(cards, questions) -> string[]`：配列、theme 1〜30字・重複なし、field は CATEGORIES、hole/attack/fix 1〜80字、問題の theme の分野と一致、問題に無いテーマは誤り、STAGE_FIELDS の active な問題のテーマにカードが無ければ誤り。
- item 任意項目：`choicePick` int 0〜3、`choiceOk`、`narrowPick` int[] 最大5・各 -1〜5、`pickOk`、`orderPick` int[] 最大6・各 0〜5、`orderOk`。`outputHistory` は有るときだけ写す。

- [ ] Step 1: テスト：新項目つきの正しい問題（choice つき本質、絞り込み、断片つなぎ、rank 準）が通る／rank '優'、choice の off なし、wrong 2個、span が部分文字列でない、条件変更に choice、cut null が0個・2個、cut 範囲外、facts 2文、fragments 3個・61字、事例に fragments → 検出。カード：正しい組が通る／分野違い・テーマ欠け・余分なテーマ・hole 81字 → 検出。バックアップ：新項目が通る・Review Focus 5 で断る。
- [ ] Step 2: `node dev/test-logic.js` → FAIL
- [ ] Step 3: 実装
- [ ] Step 4: `node dev/test-logic.js` → 全 PASS

### Task 2: 梯子・自動判定・卒業・期限

**Files:** Modify `js/logic.js`, `dev/test-logic.js`

**Interfaces — Produces:**
- `modeLadder(q) -> string[]`、`outputMode(q, history, forceCloze)`（上の規則。forceCloze は今どおり 'cloze'）。
- `choiceOptions(q) -> string[4]`（0が正解）、`choiceAnswer(q, i) -> string`（model の span を選択肢で置換）、`choiceParts(q) -> {before, after}`。
- `narrowCorrect(q, picks) -> bool`、`narrowRowOk(cand, pick) -> bool`、`orderCorrect(q, picks) -> bool`、`orderShuffle(n, rand) -> int[]`（恒等でない並び）。
- `countsForMastery`：mode が無いか blank だけ。`noTapMiss` に pickOk・orderOk。`verifiedOk`：絞り込みは pickOk、断片つなぎは orderOk が必要。
- `outputStatus`：mode が choice・bridge で実効 × 以外なら1日後。
- `outputSteps(q, mode, firstTime, withCard)`：withCard なら先頭 'card'。本質 choice → `[…,'asks','choice']`、絞り込み `'narrow'`、断片つなぎ `'order'`。example は cloze かつ初回かつ choice なしのときだけ。
- `MODE_LABELS = {choice:'選択穴埋め', cloze:'穴埋め', bridge:'部品つき', blank:'白紙'}`。
- `themeSeen(theme, history, qmap) -> bool`。

- [ ] Step 1: テスト：梯子（choice 初回→choice、choice ○→cloze、choice ×→choice、cloze △→bridge、bridge ×→cloze、blank ×→bridge、mode 無し △→blank、choice 記録だが choice の無い問題→cloze、bridge 記録で2段梯子→cloze）、選択肢・置換、絞り込み・並べ替えの判定、恒等でない shuffle、卒業（choice・bridge は数えない）、期限（choice ○→翌日、bridge △→翌日、choice ×→翌日、cloze ○→7日）、手順、確認つき○。既存テストはそのまま。
- [ ] Step 2: FAIL を確認
- [ ] Step 3: 実装
- [ ] Step 4: 全 PASS

### Task 3: 必/準を進級と出題へ

**Files:** Modify `js/logic.js`, `dev/test-logic.js`

**Interfaces:**
- `stageCheck`：themes は必のテーマだけ（need = min(3, 必テーマ数)+penalty、上限は必テーマ数）、judge に `needMastered = min(2, 必の判別数)`、mastered は必の判別だけ。cases.evidenceRate は evidenceOk・pickOk・orderOk のいずれか true の率。
- `planOutput(..., opts.mustOnly)`：新問の並びは必が先（安定）。mustOnly なら新問・おさらい・差し込みを必に限る。
- `buildOutputRows` に `rank`、CSV 末尾に `優先度`。`pickForGrader` は mode choice を除く。`graderMarkdown` に絞り込み・並べ替えの行。

- [ ] Step 1: テスト：準のテーマだけ卒業しても段階1のまま、必3テーマで段階2、準の判別の卒業は数えない、必の新問が先、mustOnly で準の新問が出ない・必が無ければおさらい（Review Focus 4）、絞り込み正解が事例段の根拠率に入る、CSV 末尾列、grader から choice を除く。
- [ ] Step 2: FAIL を確認 → Step 3: 実装 → Step 4: 全 PASS

### Task 4: 作問（data/output.json・data/themes.json）

**Files:** Modify `data/output.json`; Create `data/themes.json`; Modify `dev/test-logic.js`

- 全58問に rank。②③⑤ の本質説明15問に choice。O-0053〜58（絞り込み：③CSRF・⑤SSRF・メタデータ・②メール認証、断片つなぎ：②DNS・③XSS・⑤OAuth・OIDC）。カード18枚。
- [ ] Step 1: データテストを更新：58問、ID 連番、検査が空、カード検査が空、②③⑤ の本質説明すべてに choice、各分野に必の本質テーマ3以上・必の判別2以上、絞り込み・断片つなぎ各3問、既存52問の既存項目は前と同じ（git の旧版と比較はしない。初回30問の種別内訳と事例12問のテストを残す）。
- [ ] Step 2: FAIL → Step 3: 作問 → Step 4: 全 PASS

### Task 5: 画面・CSS・sw.js

**Files:** Modify `js/app.js`, `css/style.css`, `sw.js`

- カード読込（失敗は state.cardError）、手順 card/choice/narrow/order、bridge の部品表示、答え合わせ（choice は自動採点、要項を見る）、記録の新項目、必/準バッジ、要項カード一覧画面、設定「出題範囲」（meta `outputMustOnly` 0/1）、段階欄の文言。
- [ ] Step 1: `node --check js/app.js`、テスト全 PASS。
- [ ] Step 2: 可能ならヘッドレスで起動確認（無ければ未検証として報告）。
