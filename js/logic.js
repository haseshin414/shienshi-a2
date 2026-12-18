// 画面やデータベースに依存しない計算処理（出題順・復習・成績・ログ書き出し）
(function (g) {
  'use strict';

  const CATEGORIES = [
    { key: '土台', label: '土台' },
    { key: '②', label: '②ネットワークの境界' },
    { key: '③', label: '③Web・アプリ' },
    { key: '④', label: '④端末・インシデント' },
    { key: '⑤', label: '⑤クラウド・ID連携' },
    { key: '⑥', label: '⑥管理' },
  ];

  // 間違えた問題を出し直すまでの日数（1回目, 2回目, 3回目以降）
  const INTERVALS = [1, 3, 7];
  // 復習で何回続けて正解したらキューから外すか
  const REMOVE_AFTER_STREAK = 3;

  function pad(n) { return String(n).padStart(2, '0'); }

  function fmtDate(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function today(now) { return fmtDate(now || new Date()); }

  function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return fmtDate(new Date(y, m - 1, d + n));
  }

  function categoryLabel(key) {
    const c = CATEGORIES.find(c => c.key === key);
    return c ? c.label : key;
  }

  // 復習キューの更新。entry は {qid, stage, due, streak} か null
  // 戻り値: {action:'put', entry} / {action:'delete', qid} / {action:'none'}
  function updateReview(qid, entry, correct, todayStr) {
    if (!correct) {
      return { action: 'put', entry: { qid, stage: 0, due: addDays(todayStr, INTERVALS[0]), streak: 0 } };
    }
    if (!entry) return { action: 'none' };
    // 期限前にたまたま出て正解した場合は、連続正解に数えない
    if (entry.due > todayStr) return { action: 'none' };
    const streak = (entry.streak || 0) + 1;
    if (streak >= REMOVE_AFTER_STREAK) return { action: 'delete', qid };
    const stage = Math.min((entry.stage || 0) + 1, INTERVALS.length - 1);
    return { action: 'put', entry: { qid, stage, due: addDays(todayStr, INTERVALS[stage]), streak } };
  }

  function shuffle(arr, rand) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // 出題する問題IDを選ぶ：①復習の期限が来た問題 → ②未出題 → ③それ以外をランダム
  function selectSet(allIds, reviews, answeredIds, todayStr, size, rand) {
    rand = rand || Math.random;
    const exists = new Set(allIds);
    const picked = [];
    const pickedSet = new Set();
    const add = id => {
      if (picked.length < size && exists.has(id) && !pickedSet.has(id)) { picked.push(id); pickedSet.add(id); }
    };

    reviews
      .filter(r => r.due <= todayStr)
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0))
      .forEach(r => add(r.qid));

    shuffle(allIds.filter(id => !answeredIds.has(id)), rand).forEach(add);

    // 復習待ち（期限前）の問題は、ほかに出せる問題がないときだけ使う
    const waiting = new Set(reviews.filter(r => r.due > todayStr).map(r => r.qid));
    shuffle(allIds.filter(id => !waiting.has(id)), rand).forEach(add);
    shuffle(allIds, rand).forEach(add);
    return picked;
  }

  // 分野別の成績。正答率の低い順（未解答の分野は最後）
  function computeStats(attempts) {
    const rows = CATEGORIES.map(c => ({ key: c.key, label: c.label, count: 0, correct: 0, rate: null, weak: false }));
    const byKey = new Map(rows.map(r => [r.key, r]));
    for (const a of attempts) {
      const r = byKey.get(a.category);
      if (!r) continue;
      r.count++;
      if (a.correct) r.correct++;
    }
    rows.forEach(r => { r.rate = r.count ? r.correct / r.count : null; });
    rows.sort((a, b) => {
      if (a.rate === null && b.rate === null) return 0;
      if (a.rate === null) return 1;
      if (b.rate === null) return -1;
      return a.rate - b.rate || b.count - a.count;
    });
    rows.filter(r => r.rate !== null && r.rate < 1).slice(0, 2).forEach(r => { r.weak = true; });
    return rows;
  }

  function fmtDateTime(iso) {
    const d = new Date(iso);
    return fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  const SET_STATUS_LABEL = { done: '完了', abandoned: '中断', active: '進行中' };

  // ---------- 弱点タグ・一言メモ ----------
  const TAGS = ['知識不足', '本質理解不足', '条件見落とし', '観点ズレ', '書き方', '選択ミス'];
  const TAGS_BY_KIND = {
    a2: TAGS.filter(t => t !== '観点ズレ' && t !== '書き方'),
    output: TAGS.filter(t => t !== '選択ミス'),
  };
  const MEMO_MAX = 60;
  const ANSWER_MAX = 400;
  const TAG_MAX_LEN = 20;
  const TAG_MAX_COUNT = 3;

  function tagsFor(kind) { return (TAGS_BY_KIND[kind] || []).slice(); }

  // 語彙にあるものだけ・重複なし・上限件数まで
  function cleanTags(tags, kind, max) {
    const allowed = TAGS_BY_KIND[kind] || [];
    const out = [];
    (Array.isArray(tags) ? tags : []).forEach(t => {
      if (allowed.includes(t) && !out.includes(t) && out.length < (max || TAG_MAX_COUNT)) out.push(t);
    });
    return out;
  }

  // A-2の記録に原因タグと一言メモを付ける（新しいオブジェクトを返す）
  function applyAttemptNote(attempt, note) {
    const out = Object.assign({}, attempt);
    if (note && note.tags !== undefined) {
      const tags = cleanTags(note.tags, 'a2');
      if (tags.length) out.tags = tags; else delete out.tags;
    }
    if (note && note.memo !== undefined) {
      const memo = [...String(note.memo ?? '').trim()].slice(0, MEMO_MAX).join('');
      if (memo) out.memo = memo; else delete out.memo;
    }
    return out;
  }

  // 原因別の件数。a2 は不正解、output は自己採点が○以外の記録だけ数える
  function tagCounts(records, kind) {
    const rows = tagsFor(kind).map(tag => ({ tag, count: 0 }));
    const byTag = new Map(rows.map(r => [r.tag, r]));
    records.forEach(r => {
      const miss = kind === 'output' ? r.self !== '○' : !r.correct;
      if (!miss || !Array.isArray(r.tags)) return;
      r.tags.forEach(t => { const row = byTag.get(t); if (row) row.count++; });
    });
    return rows;
  }

  // 書き出し用の解答ログ（1問1行）
  function buildLogRows(attempts, setStatusById) {
    return attempts
      .slice()
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : (a.id || 0) - (b.id || 0)))
      .map(a => {
        const st = setStatusById.get(a.setId) || 'done';
        return {
          datetime: fmtDateTime(a.ts),
          questionId: a.qid,
          category: a.category,
          chosen: a.chosen,
          correct: !!a.correct,
          seconds: a.seconds,
          attemptNo: a.attemptNo,
          setStatus: SET_STATUS_LABEL[st] || st,
          setAbandoned: st === 'abandoned',
          isReview: !!a.isReview,
          tags: Array.isArray(a.tags) ? a.tags.slice() : [],
          memo: typeof a.memo === 'string' ? a.memo : '',
        };
      });
  }

  const CSV_HEADER = ['日時', '問題ID', '分類', '選んだ肢', '正誤', '秒数', '挑戦回数', 'セット状態', '復習として出題', '原因タグ', '一言メモ'];

  function csvCell(v) {
    let s = String(v ?? '');
    // 表計算ソフトで開いたときに数式として実行されないようにする
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(rows) {
    const lines = [CSV_HEADER.join(',')];
    for (const r of rows) {
      lines.push([
        r.datetime, r.questionId, r.category, r.chosen, r.correct ? '正解' : '不正解',
        r.seconds, r.attemptNo, r.setStatus, r.isReview ? 'はい' : 'いいえ',
        (r.tags || []).join('/'), r.memo || '',
      ].map(csvCell).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  function fileStamp(now) {
    const d = now || new Date();
    return fmtDate(d).replace(/-/g, '') + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  // ---------- モチベーション管理 ----------
  function dayDiff(fromStr, toStr) {
    const [y1, m1, d1] = fromStr.split('-').map(Number);
    const [y2, m2, d2] = toStr.split('-').map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
  }

  // 試験日までの日数（試験日当日は0、過ぎたら負）
  function daysUntil(examDate, todayStr) {
    if (!examDate || !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) return null;
    return dayDiff(todayStr, examDate);
  }

  function localDayOf(iso) { return fmtDate(new Date(iso)); }

  // 連続学習日数。今日まだ解いていなければ、昨日までの連続を数える
  function studyStreak(attempts, todayStr) {
    const days = new Set(attempts.map(a => localDayOf(a.ts)));
    let d = days.has(todayStr) ? todayStr : addDays(todayStr, -1);
    let n = 0;
    while (days.has(d)) { n++; d = addDays(d, -1); }
    return { days: n, studiedToday: days.has(todayStr) };
  }

  // 直近 n 日の日ごとの解答数と正解数（古い日から順）
  function dailyCounts(attempts, todayStr, n) {
    const rows = [];
    const idx = new Map();
    for (let i = n - 1; i >= 0; i--) {
      const date = addDays(todayStr, -i);
      const r = { date, count: 0, correct: 0 };
      idx.set(date, r);
      rows.push(r);
    }
    for (const a of attempts) {
      const r = idx.get(localDayOf(a.ts));
      if (r) { r.count++; if (a.correct) r.correct++; }
    }
    return rows;
  }

  // 直近 n 問の正答率
  function recentRate(attempts, n) {
    const recent = attempts.slice().sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)).slice(-n);
    if (!recent.length) return { rate: null, count: 0 };
    return { rate: recent.filter(a => a.correct).length / recent.length, count: recent.length };
  }

  // 1回以上解いた問題の数（今の問題データにあるものだけ）
  function coverage(attempts, allIds) {
    const all = new Set(allIds);
    const seen = new Set(attempts.map(a => a.qid).filter(id => all.has(id)));
    return { seen: seen.size, total: all.size };
  }

  // ---------- バックアップの検査 ----------
  // 決まった形・型・長さのデータだけを通し、余計な項目は捨てる。1件でもおかしければ全体を断る
  const MAX_ROWS = 200000;

  function bad(where) { throw new Error('バックアップの中身が正しくありません（' + where + '）'); }
  function str(v, where, max) {
    if (typeof v !== 'string' || v.length > (max || 100)) bad(where);
    return v;
  }
  function optStr(v, where, max) { return v === undefined || v === null ? undefined : str(v, where, max); }
  function int(v, where, min, max) {
    if (!Number.isInteger(v) || v < min || v > max) bad(where);
    return v;
  }
  function bool(v, where) { if (typeof v !== 'boolean') bad(where); return v; }
  function isoTime(v, where) {
    str(v, where, 40);
    if (Number.isNaN(Date.parse(v))) bad(where);
    return v;
  }
  function arr(v, where) {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_ROWS) bad(where);
    return v;
  }
  function obj(v, where) { if (!v || typeof v !== 'object' || Array.isArray(v)) bad(where); return v; }

  const SET_STATUSES = ['active', 'done', 'abandoned'];
  const SELF_GRADES = ['○', '△', '×'];

  // 文字数（サロゲートペアは1字）で上限を見る
  function text(v, where, max) {
    if (typeof v !== 'string' || [...v].length > max) bad(where);
    return v;
  }
  function tagList(v, where) {
    if (!Array.isArray(v) || v.length > TAG_MAX_COUNT) bad(where);
    return v.map(t => text(t, where, TAG_MAX_LEN));
  }
  function seconds(v, where) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e7) bad(where);
    return v;
  }

  function outputItem(it, where) {
    obj(it, where);
    if (!Array.isArray(it.hits) || it.hits.length > 5) bad(where);
    const out = {
      oid: str(it.oid, where, 20), answer: text(it.answer, where, ANSWER_MAX),
      hits: it.hits.map(h => int(h, where, 0, 9)),
      self: SELF_GRADES.includes(it.self) ? it.self : bad(where),
      tags: it.tags === undefined ? [] : tagList(it.tags, where),
      seconds: seconds(it.seconds, where), ts: isoTime(it.ts, where),
    };
    if (it.flag !== undefined) out.flag = bool(it.flag, where);
    // 段階化の項目（古いバックアップには無い）
    if (it.mode !== undefined) { if (!OUTPUT_MODES.includes(it.mode)) bad(where); out.mode = it.mode; }
    ['asksOk', 'causeOk', 'evidenceOk'].forEach(k => { if (it[k] !== undefined) out[k] = bool(it[k], where); });
    if (it.evidencePick !== undefined) {
      if (!Array.isArray(it.evidencePick) || it.evidencePick.length > CASE_MAX_SENTENCES) bad(where);
      out.evidencePick = it.evidencePick.map(n => int(n, where, 0, CASE_MAX_SENTENCES - 1));
    }
    if (it.grader !== undefined) { if (!SELF_GRADES.includes(it.grader)) bad(where); out.grader = it.grader; }
    // 重問式の項目（古いバックアップには無い）
    ['choiceOk', 'pickOk', 'orderOk'].forEach(k => { if (it[k] !== undefined) out[k] = bool(it[k], where); });
    if (it.choicePick !== undefined) out.choicePick = int(it.choicePick, where, 0, 3);
    const intList = (v, maxLen, min, max) => {
      if (!Array.isArray(v) || v.length > maxLen) bad(where);
      return v.map(n => int(n, where, min, max));
    };
    if (it.narrowPick !== undefined) out.narrowPick = intList(it.narrowPick, CANDS_MAX, -1, FACTS_MAX - 1);
    if (it.orderPick !== undefined) out.orderPick = intList(it.orderPick, FRAGS_MAX, 0, FRAGS_MAX - 1);
    return out;
  }

  function sanitizeBackup(data) {
    obj(data, 'data');
    const attempts = arr(data.attempts, 'attempts').map((a, i) => {
      const w = 'attempts ' + (i + 1) + '件目';
      obj(a, w);
      const out = {
        ts: isoTime(a.ts, w), qid: str(a.qid, w), category: str(a.category, w, 20), chosen: str(a.chosen, w, 5),
        correct: bool(a.correct, w), attemptNo: int(a.attemptNo, w, 1, 1e6), setId: str(a.setId, w),
        isReview: a.isReview === undefined ? false : bool(a.isReview, w),
      };
      out.seconds = seconds(a.seconds, w);
      if (a.id !== undefined) out.id = int(a.id, w, 1, Number.MAX_SAFE_INTEGER);
      if (a.mode !== undefined) { if (a.mode !== 'mock') bad(w); out.mode = 'mock'; }
      // 原因タグ・一言メモ（古いバックアップには無い）
      if (a.tags !== undefined) out.tags = tagList(a.tags, w);
      if (a.memo !== undefined) out.memo = text(a.memo, w, MEMO_MAX);
      return out;
    });
    const sets = arr(data.sets, 'sets').map((s, i) => {
      const w = 'sets ' + (i + 1) + '件目';
      obj(s, w);
      const qids = arr(s.qids, w).map(q => str(q, w));
      if (qids.length > 1000) bad(w);
      if (!SET_STATUSES.includes(s.status)) bad(w);
      const out = {
        id: str(s.id, w), qids, index: int(s.index, w, 0, qids.length),
        results: arr(s.results, w).map(r => { obj(r, w); return { qid: str(r.qid, w), correct: bool(r.correct, w) }; }),
        startedAt: isoTime(s.startedAt, w), endedAt: s.endedAt === undefined ? undefined : isoTime(s.endedAt, w),
        status: s.status,
      };
      // 模試・午後ミニの項目（古いバックアップには無い）
      if (s.kind !== undefined) { if (s.kind !== 'mock' && s.kind !== 'output') bad(w); out.kind = s.kind; }
      if (out.kind === 'output') {
        if (!Array.isArray(s.items) || s.items.length > 1000) bad(w);
        out.items = s.items.map(it => outputItem(it, w));
        if (s.inject !== undefined) out.inject = str(s.inject, w, 20);
      }
      if (s.deadline !== undefined) out.deadline = isoTime(s.deadline, w);
      if (s.answers !== undefined) {
        const keys = Object.keys(obj(s.answers, w));
        if (keys.length > 1000) bad(w);
        out.answers = {};
        keys.forEach(k => { if (k === '__proto__') bad(w); out.answers[str(k, w)] = str(s.answers[k], w, 5); });
      }
      if (s.score !== undefined) out.score = int(s.score, w, 0, 100);
      if (s.correctCount !== undefined) out.correctCount = int(s.correctCount, w, 0, qids.length);
      // 模試なら、締切・回答欄・問題は必ずある
      if (out.kind === 'mock' && (!out.deadline || !out.answers || !qids.length)) bad(w);
      return out;
    });
    const review = arr(data.review, 'review').map((r, i) => {
      const w = 'review ' + (i + 1) + '件目';
      obj(r, w);
      if (typeof r.due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.due)) bad(w);
      return { qid: str(r.qid, w), stage: int(r.stage, w, 0, INTERVALS.length - 1), due: r.due, streak: int(r.streak, w, 0, REMOVE_AFTER_STREAK) };
    });
    const flags = arr(data.flags, 'flags').map((f, i) => {
      const w = 'flags ' + (i + 1) + '件目';
      obj(f, w);
      return { qid: str(f.qid, w), ts: isoTime(f.ts, w) };
    });
    const meta = arr(data.meta, 'meta').map((m, i) => {
      const w = 'meta ' + (i + 1) + '件目';
      obj(m, w);
      const v = m.value;
      if (!(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 1000))) bad(w);
      return { key: str(m.key, w), value: v };
    });
    sets.forEach(s => { if (s.endedAt === undefined) delete s.endedAt; });
    return { attempts, sets, review, flags, meta };
  }

  // ---------- 模試 ----------
  const MOCK_SIZE = 25;
  const MOCK_MINUTES = 40;

  // 収録数の比率で size 問を分野に配る（最大剰余法）。剰余が同じなら収録数の多い分野から
  function allocateByShare(counts, size) {
    const keys = Object.keys(counts);
    const total = keys.reduce((s, k) => s + counts[k], 0);
    const n = Math.min(size, total);
    const out = {};
    if (!n) { keys.forEach(k => { out[k] = 0; }); return out; }
    const rows = keys.map(k => {
      const exact = counts[k] * n / total;
      return { k, base: Math.min(Math.floor(exact), counts[k]), rem: exact - Math.floor(exact), cap: counts[k] };
    });
    let left = n - rows.reduce((s, r) => s + r.base, 0);
    rows.slice().sort((a, b) => b.rem - a.rem || b.cap - a.cap).forEach(r => {
      if (left > 0 && r.base < r.cap) { r.base++; left--; }
    });
    rows.forEach(r => { out[r.k] = r.base; });
    return out;
  }

  // 分野ごとに配分の数だけ、解いた回数の少ない順（同数はランダム）に選び、全体を混ぜる
  function selectMock(questions, timesById, size, rand) {
    rand = rand || Math.random;
    const byCat = new Map();
    questions.forEach(q => {
      if (!byCat.has(q.category)) byCat.set(q.category, []);
      byCat.get(q.category).push(q.id);
    });
    const counts = {};
    byCat.forEach((ids, c) => { counts[c] = ids.length; });
    const alloc = allocateByShare(counts, size);
    const picked = [];
    byCat.forEach((ids, c) => {
      const order = shuffle(ids, rand).sort((a, b) => (timesById.get(a) || 0) - (timesById.get(b) || 0));
      picked.push(...order.slice(0, alloc[c]));
    });
    return shuffle(picked, rand);
  }

  function gradeMock(qids, answers, qmap) {
    const results = qids.map(qid => {
      const q = qmap.get(qid);
      const chosen = answers && Object.prototype.hasOwnProperty.call(answers, qid) ? answers[qid] : null;
      return { qid, chosen, correct: !!(q && chosen !== null && chosen === q.answer) };
    });
    const correctCount = results.filter(r => r.correct).length;
    const byKey = new Map(CATEGORIES.map(c => [c.key, { key: c.key, label: c.label, correct: 0, total: 0 }]));
    results.forEach(r => {
      const q = qmap.get(r.qid);
      const row = q && byKey.get(q.category);
      if (!row) return;
      row.total++;
      if (r.correct) row.correct++;
    });
    return {
      correctCount,
      score: qids.length ? Math.round(correctCount / qids.length * 100) : 0,
      results,
      byCategory: [...byKey.values()].filter(r => r.total > 0),
    };
  }

  // 合格圏・維持モードの線（25問中18問）
  const PASS_SCORE = 72;

  function mockVerdict(score) {
    if (score >= PASS_SCORE) return { key: 'ready', label: '合格圏' };
    if (score >= 60) return { key: 'pass', label: '合格ライン' };
    return { key: 'short', label: 'あと一歩' };
  }

  function mockHistory(sets) {
    return sets
      .filter(s => s.kind === 'mock' && s.status === 'done' && typeof s.score === 'number')
      .sort((a, b) => (a.endedAt < b.endedAt ? -1 : a.endedAt > b.endedAt ? 1 : 0));
  }

  function mockSummary(history) {
    const scores = history.map(h => h.score);
    const count = scores.length;
    if (!count) return { count: 0, latest: null, best: null, prevBest: null, diff: null, isNewBest: false, scores };
    const latest = scores[count - 1];
    const prev = scores.slice(0, -1);
    const prevBest = prev.length ? Math.max(...prev) : null;
    return {
      count, latest,
      best: Math.max(...scores),
      prevBest,
      diff: prev.length ? latest - prev[prev.length - 1] : null,
      isNewBest: prevBest !== null && latest > prevBest,
      scores,
    };
  }

  // 直近3回がすべて72点以上なら合格圏
  function mockReadiness(history) {
    const last = history.slice(-3);
    const hits = last.filter(h => h.score >= PASS_SCORE).length;
    const state = last.length < 3 ? 'few' : hits === 3 ? 'ready' : 'notyet';
    return { state, done: last.length, hits };
  }

  // 合格圏が続いている間は維持モード（A-2の量を減らして科目Bへ回す）
  function maintenanceMode(history) {
    return mockReadiness(history).state === 'ready';
  }

  const MAINTENANCE_GOAL = 10;
  function dailyGoalFor(goal, maintenance) {
    return maintenance ? Math.min(goal, MAINTENANCE_GOAL) : goal;
  }

  // ---------- 出典 ----------
  function sourceShort(source) {
    if (!source) return '';
    const head = (source.year || '') + (source.season || '') + ' 午前Ⅱ';
    return source.no ? head + ' 問' + source.no : head;
  }

  function sourceFull(source) {
    return '出典：情報処理安全確保支援士試験 ' + sourceShort(source);
  }

  function remainingMs(deadlineIso, nowMs) {
    return Math.max(0, Date.parse(deadlineIso) - nowMs);
  }

  // ---------- 午後ミニ（短い記述のアウトプット） ----------
  const OUTPUT_TYPES = ['本質説明', '条件変更', '誤答添削', '事例', '絞り込み', '断片つなぎ'];
  const OUTPUT_STATUSES = ['active', 'retired', 'draft'];
  // 本質説明の梯子：選択穴埋め → 穴埋め → 部品つき → 白紙
  const OUTPUT_MODES = ['choice', 'cloze', 'bridge', 'blank'];
  // 優先度（重問の必解・準）。無ければ必
  const RANKS = ['必', '準'];
  function rankOf(q) { return q && q.rank === '準' ? '準' : '必'; }
  const CHOICE_TEXT_MAX = 40;
  const CHOICE_WHY_MAX = 60;
  const FACTS_MIN = 3, FACTS_MAX = 6, FACTS_MIN_CHARS = 100, FACTS_MAX_CHARS = 400;
  const CANDS_MIN = 3, CANDS_MAX = 5, CAND_MAX_CHARS = 40;
  const FRAGS_MIN = 4, FRAGS_MAX = 6, FRAG_MAX_CHARS = 60;
  const CARD_MAX = 80;
  // 観点タップの語彙
  const ASKS = ['原因', '対策', '理由', '仕組み', '被害・影響', '確認方法'];
  // 段階化の対象分野（新問はこの分野を先に回す）
  const STAGE_FIELDS = ['②', '③', '⑤'];
  const STAGE_LABELS = { 1: '本質', 2: '判別', 3: '事例' };
  const STAGE_OF_TYPE = { '本質説明': 1, '条件変更': 2, '誤答添削': 2, '事例': 3, '絞り込み': 3, '断片つなぎ': 3 };
  const THEME_MAX = 30;
  const THINK_MAX = 80;
  const CASE_MIN_CHARS = 200;
  const CASE_MAX_CHARS = 400;
  const CASE_MIN_SENTENCES = 3;
  const CASE_MAX_SENTENCES = 8;

  function stageOf(q) { return STAGE_OF_TYPE[q && q.type] || 1; }
  const OUTPUT_LIMIT_CHOICES = [3, 5, 8];
  const OUTPUT_DEFAULT_LIMIT = 5;
  const OUTPUT_WEEK_SECONDS = 3600;
  const OUTPUT_INTERVALS = { '×': 1, '△': 3, '○': 7 };
  const OUTPUT_LOG_FORMAT = 'shienshi-a2-output-log';

  function charCount(s) { return [...String(s ?? '')].length; }

  function nonEmpty(v) { return typeof v === 'string' && v.trim() !== ''; }

  // 問題データの検査。問題点の一覧を返す（空なら正常）
  function validateOutputQuestions(list) {
    if (!Array.isArray(list)) return ['問題データが配列ではありません'];
    const errs = [];
    const seen = new Set();
    const themeField = new Map();
    list.forEach((q, i) => {
      const w = (q && q.id) || (i + 1) + '件目';
      const e = msg => errs.push(w + '：' + msg);
      if (!q || typeof q !== 'object') { e('形が正しくありません'); return; }
      if (typeof q.id !== 'string' || !/^O-\d{4}$/.test(q.id)) e('ID は O-0000 形式');
      else if (seen.has(q.id)) e('ID が重複'); else seen.add(q.id);
      if (!OUTPUT_TYPES.includes(q.type)) e('type が不正');
      if (!nonEmpty(q.basedOn)) e('basedOn がない');
      if (!nonEmpty(q.prompt)) e('prompt がない');
      if (!Number.isInteger(q.limit) || q.limit < 20 || q.limit > 60) e('limit は20〜60');
      if (!nonEmpty(q.model)) e('model がない');
      else if (Number.isInteger(q.limit) && charCount(q.model) > q.limit) e('model が字数制限を超える');
      if (!Array.isArray(q.points) || q.points.length < 2 || q.points.length > 3 || !q.points.every(nonEmpty)) e('points は2〜3個');
      if (q.type === '誤答添削' && !nonEmpty(q.givenAnswer)) e('誤答添削には givenAnswer が必要');
      if (q.type === '誤答添削' && q.tagHint === undefined) e('誤答添削には tagHint が必要（失点理由タップの正解）');
      if (q.tagHint !== undefined && !TAGS_BY_KIND.output.includes(q.tagHint)) e('tagHint が午後ミニ用タグにない');
      if (!OUTPUT_STATUSES.includes(q.status)) e('status は active・retired・draft');
      // 段階化の項目
      if (!CATEGORIES.some(c => c.key === q.field)) e('field が分野のキーにない');
      if (!nonEmpty(q.theme) || charCount(q.theme) > THEME_MAX) e('theme は1〜' + THEME_MAX + '字');
      else if (CATEGORIES.some(c => c.key === q.field)) {
        if (themeField.has(q.theme) && themeField.get(q.theme) !== q.field) e('theme が別の分野でも使われている');
        else themeField.set(q.theme, q.field);
      }
      if (!Array.isArray(q.asks) || q.asks.length < 1 || q.asks.length > 2 || !q.asks.every(a => ASKS.includes(a)) || new Set(q.asks).size !== q.asks.length) {
        e('asks は観点の語彙から1〜2語');
      }
      if (nonEmpty(q.model) && Array.isArray(q.points) && spanErrors(q.model, q.spans, q.points.length)) e('spans は要点と同数で、模範答案の重ならない部分文字列');
      if (q.think !== undefined && (!nonEmpty(q.think) || charCount(q.think) > THINK_MAX)) e('think は' + THINK_MAX + '字以内');
      if (q.type === '事例') {
        const c = q.case;
        if (!Array.isArray(c) || c.length < CASE_MIN_SENTENCES || c.length > CASE_MAX_SENTENCES || !c.every(nonEmpty)) e('case は' + CASE_MIN_SENTENCES + '〜' + CASE_MAX_SENTENCES + '文');
        else {
          const total = c.reduce((s, x) => s + charCount(x), 0);
          if (total < CASE_MIN_CHARS || total > CASE_MAX_CHARS) e('case は計' + CASE_MIN_CHARS + '〜' + CASE_MAX_CHARS + '字（今' + total + '字）');
          const ev = q.evidence;
          if (!Array.isArray(ev) || !ev.length || ev.length >= c.length || new Set(ev).size !== ev.length || !ev.every(n => Number.isInteger(n) && n >= 0 && n < c.length)) {
            e('evidence は本文の文番号（重複なし、1個以上で全文ではない）');
          }
        }
      } else if (q.case !== undefined || q.evidence !== undefined) e('case・evidence は事例だけ');
      if (q.rank !== undefined && !RANKS.includes(q.rank)) e('rank は必・準');
      if (q.choice !== undefined) {
        if (q.type !== '本質説明') e('choice は本質説明だけ');
        else choiceErrors(q).forEach(e);
      }
      if (q.type === '絞り込み') narrowErrors(q).forEach(e);
      else if (q.facts !== undefined || q.candidates !== undefined) e('facts・candidates は絞り込みだけ');
      if (q.type === '断片つなぎ') {
        const f = q.fragments;
        if (!Array.isArray(f) || f.length < FRAGS_MIN || f.length > FRAGS_MAX || !f.every(s => nonEmpty(s) && charCount(s) <= FRAG_MAX_CHARS)) {
          e('fragments は' + FRAGS_MIN + '〜' + FRAGS_MAX + '個・各' + FRAG_MAX_CHARS + '字以内');
        }
      } else if (q.fragments !== undefined) e('fragments は断片つなぎだけ');
    });
    return errs;
  }

  // 選択穴埋め：span は模範答案の部分文字列、誤選択肢3つ（1つ以上は「正しいが問いに合わない」off）
  function choiceErrors(q) {
    const c = q.choice;
    const out = [];
    if (!c || typeof c !== 'object' || !nonEmpty(c.span) || !nonEmpty(q.model) || !q.model.includes(c.span)) return ['choice.span は模範答案の部分文字列'];
    const w = c.wrong;
    if (!Array.isArray(w) || w.length !== 3 || !w.every(x => x && nonEmpty(x.text) && charCount(x.text) <= CHOICE_TEXT_MAX && nonEmpty(x.why) && charCount(x.why) <= CHOICE_WHY_MAX && (x.off === undefined || typeof x.off === 'boolean'))) {
      return ['choice.wrong は3個（text ' + CHOICE_TEXT_MAX + '字・why ' + CHOICE_WHY_MAX + '字以内）'];
    }
    if (!w.some(x => x.off === true)) out.push('choice.wrong に「正しいが問いに合わない」（off）が1つ以上必要');
    const texts = [c.span].concat(w.map(x => x.text));
    if (new Set(texts).size !== texts.length) out.push('choice の選択肢が重複');
    return out;
  }

  // 絞り込み：事実と候補。答えの候補だけ cut が null、ほかは消せる根拠の事実番号
  function narrowErrors(q) {
    const f = q.facts;
    if (!Array.isArray(f) || f.length < FACTS_MIN || f.length > FACTS_MAX || !f.every(nonEmpty)) return ['facts は' + FACTS_MIN + '〜' + FACTS_MAX + '文'];
    const total = f.reduce((s, x) => s + charCount(x), 0);
    const out = [];
    if (total < FACTS_MIN_CHARS || total > FACTS_MAX_CHARS) out.push('facts は計' + FACTS_MIN_CHARS + '〜' + FACTS_MAX_CHARS + '字（今' + total + '字）');
    const c = q.candidates;
    if (!Array.isArray(c) || c.length < CANDS_MIN || c.length > CANDS_MAX) return out.concat('candidates は' + CANDS_MIN + '〜' + CANDS_MAX + '個');
    let answers = 0;
    c.forEach((x, i) => {
      if (!x || !nonEmpty(x.text) || charCount(x.text) > CAND_MAX_CHARS) { out.push('候補' + (i + 1) + 'の text'); return; }
      if (x.cut === null) { answers++; return; }
      if (!Array.isArray(x.cut) || !x.cut.length || new Set(x.cut).size !== x.cut.length || !x.cut.every(n => Number.isInteger(n) && n >= 0 && n < f.length)) out.push('候補' + (i + 1) + 'の cut は事実番号（重複なし・1個以上）か null');
    });
    if (answers !== 1) out.push('cut が null の候補（答え）はちょうど1つ');
    return out;
  }

  // 要項カード（穴→手口→恒久対策）。問題の theme・field と一致し、対象分野のテーマはすべてそろう
  function validateThemeCards(cards, questions) {
    if (!Array.isArray(cards)) return ['要項カードが配列ではありません'];
    const errs = [];
    const fieldOf = new Map();
    (questions || []).forEach(q => { if (q && nonEmpty(q.theme)) fieldOf.set(q.theme, q.field); });
    const seen = new Set();
    cards.forEach((c, i) => {
      const w = (c && c.theme) || (i + 1) + '枚目';
      const e = m => errs.push('要項 ' + w + '：' + m);
      if (!c || typeof c !== 'object') { e('形が正しくありません'); return; }
      if (!nonEmpty(c.theme) || charCount(c.theme) > THEME_MAX) e('theme は1〜' + THEME_MAX + '字');
      else if (seen.has(c.theme)) e('theme が重複'); else seen.add(c.theme);
      if (!CATEGORIES.some(x => x.key === c.field)) e('field が分野のキーにない');
      ['hole', 'attack', 'fix'].forEach(k => { if (!nonEmpty(c[k]) || charCount(c[k]) > CARD_MAX) e(k + ' は1〜' + CARD_MAX + '字'); });
      if (nonEmpty(c.theme)) {
        if (!fieldOf.has(c.theme)) e('このテーマの問題がない');
        else if (fieldOf.get(c.theme) !== c.field) e('問題の分野と違う');
      }
    });
    const need = new Set((questions || []).filter(q => q && q.status === 'active' && STAGE_FIELDS.includes(q.field)).map(q => q.theme));
    need.forEach(t => { if (!seen.has(t)) errs.push('要項 ' + t + '：カードがない'); });
    return errs;
  }

  // 要点ごとの部分文字列の位置。誤りがあれば null
  function spanPositions(model, spans, count) {
    if (!Array.isArray(spans) || spans.length !== count) return null;
    const pos = [];
    for (let i = 0; i < spans.length; i++) {
      if (!nonEmpty(spans[i])) return null;
      const at = model.indexOf(spans[i]);
      if (at < 0) return null;
      pos.push({ point: i, start: at, end: at + spans[i].length });
    }
    pos.sort((a, b) => a.start - b.start);
    for (let i = 1; i < pos.length; i++) if (pos[i].start < pos[i - 1].end) return null;
    return pos;
  }
  function spanErrors(model, spans, count) { return spanPositions(model, spans, count) === null; }

  function byTs(a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; }

  // 午後ミニの記録を1件1行に平らにする（時刻順）
  function outputHistory(sets) {
    const out = [];
    sets.forEach(s => {
      if (s.kind !== 'output' || !Array.isArray(s.items)) return;
      s.items.forEach(it => {
        const h = {
          setId: s.id, oid: it.oid, answer: it.answer, hits: (it.hits || []).slice(), self: it.self,
          tags: (it.tags || []).slice(), seconds: it.seconds, ts: it.ts, flag: !!it.flag,
        };
        // 段階化の項目は、記録に有るときだけ写す
        ['mode', 'asksOk', 'causeOk', 'evidenceOk', 'grader', 'choicePick', 'choiceOk', 'pickOk', 'orderOk'].forEach(k => { if (it[k] !== undefined) h[k] = it[k]; });
        ['evidencePick', 'narrowPick', 'orderPick'].forEach(k => { if (Array.isArray(it[k])) h[k] = it[k].slice(); });
        out.push(h);
      });
    });
    return out.sort(byTs);
  }

  function selfGrade(hitCount, pointCount) {
    if (hitCount >= pointCount && pointCount > 0) return '○';
    return hitCount > 0 ? '△' : '×';
  }

  // ---------- 段階化：タップの採点・穴埋め・実効判定 ----------
  const GRADE_RANK = { '×': 0, '△': 1, '○': 2 };
  const DOWNGRADE_INTERVAL = 3;

  function asksLabel(asks) { return (asks || []).join('＋'); }

  // 観点の4択：正解1つと、語彙から作った誤答3つを混ぜる
  function asksChoices(q, rand) {
    rand = rand || Math.random;
    const asks = q.asks || [];
    const right = asksLabel(asks);
    const others = ASKS.filter(a => !asks.includes(a));
    let wrong;
    if (asks.length === 2) {
      // 片方だけの答えは必ず入れる（両方を求める設問で、片方しか書かない失点を見つける）
      const swapped = [];
      others.forEach(o => { swapped.push(asksLabel([asks[0], o])); swapped.push(asksLabel([o, asks[1]])); });
      wrong = [asks[0], asks[1], shuffle(swapped, rand)[0]];
    } else {
      wrong = shuffle(others, rand).slice(0, 3);
    }
    return shuffle([right].concat(wrong), rand);
  }

  function causeCorrect(q, tag) { return !!q.tagHint && tag === q.tagHint; }

  function evidenceCorrect(q, picks) {
    const want = new Set(q.evidence || []);
    const got = new Set(picks || []);
    return want.size > 0 && want.size === got.size && [...want].every(n => got.has(n));
  }

  // 模範答案を要点部分とそれ以外に区切る（位置順）
  function modelSegments(model, spans) {
    const pos = spanPositions(model, spans, (spans || []).length) || [];
    const out = [];
    let at = 0;
    pos.forEach(p => {
      if (p.start > at) out.push({ text: model.slice(at, p.start), point: null });
      out.push({ text: model.slice(p.start, p.end), point: p.point });
      at = p.end;
    });
    if (at < model.length) out.push({ text: model.slice(at), point: null });
    return out;
  }

  function clozeAnswer(segments, fills) {
    return segments.map(s => (s.point === null ? s.text : String((fills || [])[s.point] ?? '').trim())).join('');
  }

  function effGrade(item) { return item.grader || item.self; }
  function isDowngrade(item) { return !!item.grader && GRADE_RANK[item.grader] < GRADE_RANK[item.self]; }
  // タップの正誤で「不正解」と記録されたものが無い（古い記録は正誤が無いので通す）
  function noTapMiss(item) { return item.asksOk !== false && item.causeOk !== false && item.evidenceOk !== false && item.pickOk !== false && item.orderOk !== false; }

  // 確認つきの○：実効判定が○で、その型で求めるタップがすべて正解
  function verifiedOk(item, q) {
    if (effGrade(item) !== '○' || item.asksOk !== true) return false;
    if (q && q.type === '誤答添削' && item.causeOk !== true) return false;
    if (q && q.type === '事例' && item.evidenceOk !== true) return false;
    if (q && q.type === '絞り込み' && item.pickOk !== true) return false;
    if (q && q.type === '断片つなぎ' && item.orderOk !== true) return false;
    return true;
  }

  // 本質説明の梯子。選択肢つきの問題は 選択穴埋め→穴埋め→部品つき→白紙、無ければ 穴埋め→白紙
  function modeLadder(q) { return q && q.choice ? ['choice', 'cloze', 'bridge', 'blank'] : ['cloze', 'blank']; }

  // 本質説明の解き方。直近の実効判定が×なら1段下げ、それ以外は1段上げる（mode 無しの古い記録は白紙）。差し込みは穴埋め
  function outputMode(q, history, forceCloze) {
    if (!q || q.type !== '本質説明') return null;
    if (forceCloze) return 'cloze';
    const ladder = modeLadder(q);
    const mine = history.filter(h => h.oid === q.id).sort(byTs);
    if (!mine.length) return ladder[0];
    const last = mine[mine.length - 1];
    const m = last.mode || 'blank';
    let i = ladder.indexOf(m);
    // 問題データが変わって梯子に無い段の記録：部品つきは白紙の1つ下、選択穴埋めは最下段の下
    if (i < 0) i = m === 'bridge' ? ladder.length - 2 : -1;
    const next = effGrade(last) === '×' ? i - 1 : i + 1;
    return ladder[Math.max(0, Math.min(ladder.length - 1, next))];
  }

  // 選択穴埋め：0番が正解（span）、1〜3番が誤選択肢
  function choiceOptions(q) { return [q.choice.span].concat(q.choice.wrong.map(w => w.text)); }
  function choiceParts(q) {
    const at = q.model.indexOf(q.choice.span);
    return { before: q.model.slice(0, at), after: q.model.slice(at + q.choice.span.length) };
  }
  function choiceAnswer(q, i) { const p = choiceParts(q); return p.before + choiceOptions(q)[i] + p.after; }

  // 絞り込み：答えの候補は残す（-1）、ほかは cut のどれかの事実で消す
  function narrowRowOk(cand, pick) { return cand.cut === null ? pick === -1 : Array.isArray(cand.cut) && cand.cut.includes(pick); }
  function narrowCorrect(q, picks) {
    const c = q.candidates || [];
    return Array.isArray(picks) && picks.length === c.length && c.every((x, i) => narrowRowOk(x, picks[i]));
  }
  // 断片つなぎ：正しい順（0,1,2…）と完全一致
  function orderCorrect(q, picks) {
    const n = (q.fragments || []).length;
    return Array.isArray(picks) && picks.length === n && picks.every((p, i) => p === i);
  }
  // 表示順。正しい順のままにはしない
  function orderShuffle(n, rand) {
    const base = Array.from({ length: n }, (_, i) => i);
    const s = shuffle(base, rand || Math.random);
    if (n > 1 && s.every((v, i) => v === i)) s.push(s.shift());
    return s;
  }

  // そのテーマの問題を解いたことがあるか（要項カードを先に出すかどうか）
  function themeSeen(theme, history, qmap) { return history.some(h => { const q = qmap.get(h.oid); return !!q && q.theme === theme; }); }

  // 卒業に数える記録：白紙（mode 無しを含む）で、実効判定○、タップの不正解なし
  function countsForMastery(h) { return effGrade(h) === '○' && (!h.mode || h.mode === 'blank') && noTapMiss(h); }

  // 1問の再出題の状態。卒業に数える記録が2回続いたら出さない
  function outputStatus(oid, history, todayStr) {
    const mine = history.filter(h => h.oid === oid).sort(byTs);
    if (!mine.length) return { state: 'new', due: null };
    const last = mine[mine.length - 1];
    if (mine.length >= 2 && countsForMastery(last) && countsForMastery(mine[mine.length - 2])) return { state: 'mastered', due: null };
    // 選択穴埋め・部品つきは梯子を上がるための段なので、翌日にまた出す
    const step = (last.mode === 'choice' || last.mode === 'bridge') && effGrade(last) !== '×';
    const days = isDowngrade(last) ? DOWNGRADE_INTERVAL : step ? 1 : (OUTPUT_INTERVALS[effGrade(last)] || 1);
    const due = addDays(localDayOf(last.ts), days);
    return { state: due <= todayStr ? 'due' : 'waiting', due };
  }

  // ---------- 段階化：分野×段階の進級 ----------
  const PROMOTE = {
    themes: 3, asksWindow: 10, asksMin: 5, asksRate: 0.8,
    judgeWindow: 6, judgeOk: 4, judgeMastered: 2,
    caseWindow: 5, caseEvidenceRate: 0.8, caseOk: 3,
    stallCount: 10, stallMisses: 3, penaltyDays: 14, penaltyCount: 2,
  };

  function isMastered(oid, items) { return outputStatus(oid, items, '9999-12-31').state === 'mastered'; }

  // ある時点（dayStr）での、各段階の基準の状況
  function stageCheck(active, qmap, items, dayStr) {
    const from = addDays(dayStr, -(PROMOTE.penaltyDays - 1));
    const downs = items.filter(h => { const d = localDayOf(h.ts); return isDowngrade(h) && d >= from && d <= dayStr; }).length;
    const penalty = downs >= PROMOTE.penaltyCount ? 1 : 0;
    const qOf = h => qmap.get(h.oid);
    const ofStage = s => active.filter(q => stageOf(q) === s);

    const s1 = ofStage(1);
    const isMust = q => rankOf(q) === '必';
    // 卒業テーマは「必」のテーマ（必の本質説明を含むテーマ）だけを数える
    const themeList = [...new Set(s1.filter(isMust).map(q => q.theme))];
    const doneThemes = themeList.filter(t => s1.some(q => q.theme === t && isMastered(q.id, items))).length;
    const asksRec = items.filter(h => typeof h.asksOk === 'boolean').slice(-PROMOTE.asksWindow);
    const asksRate = asksRec.length ? asksRec.filter(h => h.asksOk).length / asksRec.length : null;
    const themes = { done: doneThemes, total: themeList.length, need: Math.min(themeList.length, Math.min(PROMOTE.themes, themeList.length) + penalty) };
    const asks = { rate: asksRate, count: asksRec.length };

    const j = items.filter(h => qOf(h) && stageOf(qOf(h)) === 2).slice(-PROMOTE.judgeWindow);
    const mustJudge = ofStage(2).filter(isMust);
    const judge = {
      ok: j.filter(h => verifiedOk(h, qOf(h))).length, count: j.length, need: PROMOTE.judgeOk + penalty,
      mastered: mustJudge.filter(q => isMastered(q.id, items)).length,
      needMastered: Math.min(PROMOTE.judgeMastered, mustJudge.length),
    };

    const c = items.filter(h => qOf(h) && stageOf(qOf(h)) === 3).slice(-PROMOTE.caseWindow);
    // 事例段の「根拠」：事例の根拠・絞り込み・並べ替えのどれかが正解
    const caseTapOk = h => h.evidenceOk === true || h.pickOk === true || h.orderOk === true;
    const cases = {
      ok: c.filter(h => verifiedOk(h, qOf(h))).length, count: c.length, need: PROMOTE.caseOk + penalty,
      min: Math.min(PROMOTE.caseWindow, ofStage(3).length),
      evidenceRate: c.length ? c.filter(caseTapOk).length / c.length : null,
    };

    const pass = {
      1: themes.done >= themes.need && asks.count >= PROMOTE.asksMin && asks.rate >= PROMOTE.asksRate,
      2: judge.ok >= judge.need && judge.mastered >= judge.needMastered,
      3: cases.count >= cases.min && cases.evidenceRate !== null && cases.evidenceRate >= PROMOTE.caseEvidenceRate && cases.ok >= cases.need,
    };
    return { penalty, themes, asks, judge, cases, pass };
  }

  // 分野の今の段階。記録を時刻順に再生し、各記録のあと（と今日）に基準を満たせば上げる（下げない）
  function fieldProgress(field, questions, history, todayStr) {
    const qmap = new Map(questions.map(q => [q.id, q]));
    const active = questions.filter(q => q.field === field && q.status === 'active');
    const has = s => active.some(q => stageOf(q) === s);
    const nextStage = s => { while (s <= 3 && !has(s)) s++; return s; };
    const items = history.filter(h => { const q = qmap.get(h.oid); return q && q.field === field; }).sort(byTs);
    let stage = nextStage(1);
    let start = 0;
    const climb = (upto, dayStr, at) => {
      while (stage <= 3 && stageCheck(active, qmap, upto, dayStr).pass[stage]) { stage = nextStage(stage + 1); start = at; }
    };
    items.forEach((h, i) => climb(items.slice(0, i + 1), localDayOf(h.ts), i + 1));
    climb(items, todayStr, items.length);

    const now = stageCheck(active, qmap, items, todayStr);
    const desk = stage > 3;
    const since = items.slice(start);
    const sinceStage = since.filter(h => h.asksOk !== undefined).length;
    const tail = since.slice(-PROMOTE.stallMisses);
    const stalled = !desk && (sinceStage >= PROMOTE.stallCount || (tail.length === PROMOTE.stallMisses && tail.every(h => effGrade(h) === '×')));
    return {
      field, label: categoryLabel(field), stage: Math.min(stage, 3), desk, stalled, penalty: now.penalty, sinceStage,
      themes: now.themes, asks: now.asks, judge: now.judge, cases: now.cases,
    };
  }

  function weekStart(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return addDays(dateStr, -((new Date(y, m - 1, d).getDay() + 6) % 7));
  }

  // 今日の件数と今週（月曜始まり）の分数
  // 段0（字句、L-）の記録は今日の件数（1日の上限）には数えず、週の分数には数える
  function outputUsage(history, todayStr, limit) {
    const from = weekStart(todayStr);
    let doneToday = 0;
    let weekSeconds = 0;
    history.forEach(h => {
      const day = localDayOf(h.ts);
      if (day === todayStr && !isLexId(h.oid)) doneToday++;
      if (day >= from && day <= todayStr) weekSeconds += h.seconds || 0;
    });
    const capped = weekSeconds >= OUTPUT_WEEK_SECONDS;
    return { doneToday, weekSeconds, remaining: capped ? 0 : Math.max(0, limit - doneToday), capped };
  }

  // 出題：①期限の来た復習（解放済みの段階、最大3枠）②停滞した分野への差し込み（1日1問）
  // ③各分野の今の段階の新問（対象分野を先に、最近解いていない分野から1問ずつ）④余った枠に残りの復習
  const DUE_SLOTS = 3;
  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  function planOutput(questions, history, todayStr, n, opts) {
    opts = opts || {};
    const rand = opts.rand || Math.random;
    n = Math.max(0, n);
    const qmap = new Map(questions.map(q => [q.id, q]));
    const active = questions.filter(q => q.status === 'active');
    const sortedHist = history.slice().sort(byTs);
    const todays = sortedHist.filter(h => localDayOf(h.ts) === todayStr);
    const doneToday = new Set(todays.map(h => h.oid));
    const themes = new Set(todays.map(h => qmap.get(h.oid)).filter(Boolean).map(q => q.theme));
    const lastTs = new Map();
    const fieldLast = new Map();
    const lastInField = new Map();
    sortedHist.forEach(h => {
      lastTs.set(h.oid, h.ts);
      const q = qmap.get(h.oid);
      if (q) { fieldLast.set(q.field, h.ts); lastInField.set(q.field, q); }
    });
    const fields = [...new Set(active.map(q => q.field))];
    const progress = new Map(fields.map(f => [f, fieldProgress(f, questions, history, todayStr)]));
    const status = new Map(active.map(q => [q.id, outputStatus(q.id, history, todayStr)]));
    const unlocked = q => { const p = progress.get(q.field); return p.desk || stageOf(q) <= p.stage; };
    const picked = [];
    let inject = null;
    const ok = q => !doneToday.has(q.id) && !picked.includes(q.id) && !themes.has(q.theme);
    const add = q => { picked.push(q.id); themes.add(q.theme); };
    const byLast = (a, b) => cmpStr(lastTs.get(a.id) || '', lastTs.get(b.id) || '') || cmpStr(a.id, b.id);

    // ① 期限の来た復習
    const due = active.filter(q => unlocked(q) && status.get(q.id).state === 'due')
      .sort((a, b) => cmpStr(status.get(a.id).due, status.get(b.id).due) || cmpStr(a.id, b.id));
    const restDue = [];
    due.forEach(q => { if (picked.length < Math.min(n, DUE_SLOTS) && ok(q)) add(q); else restDue.push(q); });

    const isTarget = f => STAGE_FIELDS.includes(f);
    const catIdx = f => CATEGORIES.findIndex(c => c.key === f);
    const order = fields.slice().sort((a, b) => (isTarget(b) - isTarget(a)) || cmpStr(fieldLast.get(a) || '', fieldLast.get(b) || '') || catIdx(a) - catIdx(b));

    // 「必だけ」のときは、新問・おさらい・差し込みを必に限る（期限の来た復習はそのまま出す）
    const inScope = q => !opts.mustOnly || rankOf(q) === '必';
    const byRank = (a, b) => (rankOf(a) === '準') - (rankOf(b) === '準');

    // ② 停滞した分野へ、直近と同じテーマの本質を1問（穴埋めで出す）
    if (!opts.injectedToday && picked.length < n) {
      for (const f of order) {
        if (!progress.get(f).stalled) continue;
        const lastTheme = lastInField.has(f) ? lastInField.get(f).theme : null;
        const cands = active.filter(q => q.field === f && stageOf(q) === 1 && inScope(q) && ok(q))
          .sort((a, b) => ((b.theme === lastTheme) - (a.theme === lastTheme)) || byLast(a, b));
        if (cands.length) { add(cands[0]); inject = cands[0].id; break; }
      }
    }

    // ③ 分野ごとの待ち行列
    const queues = new Map(order.map(f => {
      const p = progress.get(f);
      const fq = active.filter(q => q.field === f && inScope(q));
      const st = q => status.get(q.id).state;
      // 新問は必を先に（同じ優先度の中は混ぜた順）
      if (p.desk) return [f, shuffle(fq.filter(q => st(q) === 'new'), rand).sort((a, b) => stageOf(b) - stageOf(a) || byRank(a, b))];
      const cur = shuffle(fq.filter(q => stageOf(q) === p.stage && st(q) === 'new'), rand).sort(byRank);
      const lower = shuffle(fq.filter(q => stageOf(q) < p.stage && st(q) === 'new'), rand).sort((a, b) => stageOf(b) - stageOf(a) || byRank(a, b));
      let list = cur.concat(lower);
      // 今の段階に新問も期限の復習も無ければ、解いた問題を古い順におさらい（行き止まりにしない）
      if (!cur.length && !fq.some(q => stageOf(q) === p.stage && st(q) === 'due')) {
        list = list.concat(fq.filter(q => stageOf(q) === p.stage && st(q) !== 'new' && st(q) !== 'due').sort(byLast));
      }
      return [f, list];
    }));
    const roundRobin = fs => {
      let moved = true;
      while (picked.length < n && moved) {
        moved = false;
        for (const f of fs) {
          if (picked.length >= n) break;
          const list = queues.get(f);
          while (list.length) {
            const q = list.shift();
            if (ok(q)) { add(q); moved = true; break; }
          }
        }
      }
    };
    roundRobin(order.filter(isTarget));
    roundRobin(order.filter(f => !isTarget(f)));

    // ④ 余った枠に残りの復習
    restDue.forEach(q => { if (picked.length < n && ok(q)) add(q); });
    return { ids: picked, inject };
  }

  function selectOutput(questions, history, todayStr, n, rand) {
    return planOutput(questions, history, todayStr, n, { rand }).ids;
  }

  // 今日始めた午後ミニで、もう差し込みをしたか
  function injectedOn(sets, todayStr) {
    return sets.some(s => s && s.kind === 'output' && !!s.inject && localDayOf(s.startedAt) === todayStr);
  }

  // 前日以前に始めて終わっていないセット
  function staleOutputSet(set, todayStr) {
    return !!set && set.kind === 'output' && set.status === 'active' && localDayOf(set.startedAt) !== todayStr;
  }

  // 各問題の直近の記録に「あやしい」印があるもの
  function outputFlagged(history) {
    const last = new Map();
    history.slice().sort(byTs).forEach(h => last.set(h.oid, h));
    const out = new Set();
    last.forEach((h, oid) => { if (h.flag) out.add(oid); });
    return out;
  }

  // lexMap（任意）：段0の問題。段0の記録は種別 lex・段階0の行にする
  function buildOutputRows(history, omap, lexMap) {
    return history.slice().sort(byTs).map(h => {
      if (isLexId(h.oid)) {
        const x = lexMap ? lexMap.get(h.oid) : null;
        return {
          datetime: fmtDateTime(h.ts), kind: 'lex', questionId: h.oid,
          type: x ? '字句・' + x.kind : '字句', basedOn: x ? x.theme : '',
          self: h.self, tags: (h.tags || []).slice(), seconds: h.seconds, flagged: !!h.flag,
          field: x ? x.field : '', stage: 0, mode: h.mode || '', verified: false, grader: '', rank: '',
        };
      }
      const q = omap.get(h.oid);
      return {
        datetime: fmtDateTime(h.ts), kind: 'mini', questionId: h.oid,
        type: q ? q.type : '', basedOn: q ? q.basedOn : '',
        self: h.self, tags: (h.tags || []).slice(), seconds: h.seconds, flagged: !!h.flag,
        field: q ? q.field : '', stage: q ? stageOf(q) : null, mode: h.mode || '',
        verified: !!q && verifiedOk(h, q), grader: h.grader || '', rank: q ? rankOf(q) : '',
      };
    });
  }

  const OUTPUT_CSV_HEADER = ['日時', '種別', '問題ID', 'type', 'basedOn', '自己採点', 'タグ', '秒数', '印', '分野', '段階', 'モード', '確認つき', 'grader', '優先度'];
  const MODE_LABELS = { choice: '選択穴埋め', cloze: '穴埋め', bridge: '部品つき', blank: '白紙' };

  function outputToCSV(rows) {
    const lines = [OUTPUT_CSV_HEADER.join(',')];
    rows.forEach(r => lines.push([
      r.datetime, r.kind, r.questionId, r.type, r.basedOn, r.self, (r.tags || []).join('/'), r.seconds, r.flagged ? 'あり' : 'なし',
      r.field || '', r.stage === 0 ? '字句' : r.stage ? STAGE_LABELS[r.stage] : '', (r.kind === 'lex' ? LEX_MODE_LABELS[r.mode] : MODE_LABELS[r.mode]) || '', r.verified ? 'はい' : 'いいえ', r.grader || '', r.rank || '',
    ].map(csvCell).join(',')));
    return lines.join('\r\n') + '\r\n';
  }

  // grader に渡す答案：since 以降で判定がまだのもの。進級の根拠になる確認つき○を優先し、△×を足す（時刻順）
  const GRADER_MAX = 10;
  function pickForGrader(history, sinceStr, qmap, max) {
    const cap = max === undefined ? GRADER_MAX : Math.max(0, max);
    // 選択穴埋めと段0（字句）は自動判定なので出さない
    const recent = history.filter(h => localDayOf(h.ts) >= sinceStr && !h.grader && h.mode !== 'choice' && !isLexId(h.oid)).sort(byTs).reverse();
    const oks = recent.filter(h => verifiedOk(h, qmap.get(h.oid)) && qmap.has(h.oid));
    const misses = recent.filter(h => h.self !== '○');
    return oks.concat(misses).slice(0, cap).sort(byTs);
  }

  // 1問の grader 判定を付ける（grade が null なら外す）。新しいセットを返す
  function applyGrader(set, ts, grade) {
    const items = (set.items || []).map(it => {
      if (it.ts !== ts) return it;
      const out = Object.assign({}, it);
      if (grade === null) delete out.grader;
      else if (SELF_GRADES.includes(grade)) out.grader = grade;
      return out;
    });
    return Object.assign({}, set, { items });
  }

  // grader の判定を入れる一覧：since 以降（判定済みも含む）を新しい順に max 件
  const GRADER_INPUT_DAYS = 14;
  const GRADER_INPUT_MAX = 30;
  function graderInputs(history, sinceStr, max) {
    const cap = max === undefined ? GRADER_INPUT_MAX : Math.max(0, max);
    // 段0（字句）は自動判定なので判定を入れる対象にしない
    return history.filter(h => localDayOf(h.ts) >= sinceStr && !isLexId(h.oid)).sort(byTs).reverse().slice(0, cap);
  }

  // 1問の手順：（初めてのテーマ）要項 → 観点 →（誤答添削）失点理由 →（事例）根拠 →（絞り込み）絞り込み →（断片つなぎ）並べ替え
  // →（選択肢なしの本質の初回の穴埋め）worked example → 記述（選択穴埋めは選択が記述の代わり）
  function outputSteps(q, mode, firstTime, withCard) {
    const steps = withCard ? ['card', 'asks'] : ['asks'];
    if (q.type === '誤答添削') steps.push('cause');
    if (q.type === '事例') steps.push('evidence');
    if (q.type === '絞り込み') steps.push('narrow');
    if (q.type === '断片つなぎ') steps.push('order');
    if (q.type === '本質説明' && mode === 'choice') { steps.push('choice'); return steps; }
    if (q.type === '本質説明' && mode === 'cloze' && firstTime && !q.choice) steps.push('example');
    steps.push('write');
    return steps;
  }

  const GRADER_LEAD ='短い記述答案の第二意見です。要点との照合と観点ズレの有無を見てください。';

  function graderMarkdown(items, omap) {
    const out = [GRADER_LEAD];
    items.forEach((h, i) => {
      const q = omap.get(h.oid);
      out.push('', '## ' + (i + 1) + '. ' + h.oid + '（' + (q ? q.type : '問題データなし') + '）');
      if (q) {
        out.push('問題文：' + q.prompt);
        if (q.givenAnswer) out.push('直す対象：' + q.givenAnswer);
        out.push('字数制限：' + q.limit + '字');
      }
      if (q && q.type === '事例' && Array.isArray(q.case)) {
        out.push('事例：');
        q.case.forEach((s, j) => out.push('（' + (j + 1) + '）' + s));
        if (Array.isArray(h.evidencePick)) {
          const nums = a => a.slice().sort((x, y) => x - y).map(n => n + 1).join('・');
          out.push('根拠：選んだ文 ' + nums(h.evidencePick) + '／正しい文 ' + nums(q.evidence) + '（' + (h.evidenceOk ? '正解' : '不正解') + '）');
        }
      }
      if (q && q.type === '絞り込み' && Array.isArray(q.facts)) {
        out.push('事実：');
        q.facts.forEach((s, j) => out.push('（' + (j + 1) + '）' + s));
        out.push('候補：');
        q.candidates.forEach(c => out.push('- ' + c.text + '（' + (c.cut === null ? '答え' : '消す根拠 ' + c.cut.map(n => n + 1).join('・')) + '）'));
        if (typeof h.pickOk === 'boolean') out.push('絞り込み：' + (h.pickOk ? '正解' : '不正解'));
      }
      if (q && q.type === '断片つなぎ' && Array.isArray(q.fragments)) {
        out.push('断片（正しい順）：');
        q.fragments.forEach((s, j) => out.push('（' + (j + 1) + '）' + s));
        if (Array.isArray(h.orderPick)) out.push('並べ替え：選んだ順 ' + h.orderPick.map(n => n + 1).join('→') + '（' + (h.orderOk ? '正解' : '不正解') + '）');
      }
      if (q && q.type === '本質説明' && MODE_LABELS[h.mode]) out.push('解き方：' + MODE_LABELS[h.mode]);
      if (typeof h.asksOk === 'boolean') out.push('観点タップ：' + (h.asksOk ? '正解' : '不正解'));
      if (typeof h.causeOk === 'boolean') out.push('失点理由タップ：' + (h.causeOk ? '正解' : '不正解'));
      out.push('自分の答案：' + h.answer);
      if (q) { out.push('模範の要点：'); q.points.forEach(p => out.push('- ' + p)); }
      out.push('自己採点：' + h.self, 'タグ：' + ((h.tags && h.tags.length) ? h.tags.join('、') : 'なし'));
    });
    return out.join('\n') + '\n';
  }

  // ---------- 段0：字句（要項カードにぶら下げる穴埋め） ----------
  // 問題データは data/lexical.json（ID は L-0000）。記録は午後ミニと同じ sets(kind:'output') の items に、
  // 既存の項目（mode: choice＝選択／cloze＝記入、choicePick、choiceOk、hits、self…）だけで入れる
  const LEX_KINDS = ['定義', '文脈', '対策', 'ログ', '観点', '対比'];
  const LEX_MODES = ['choice', 'cloze'];
  const LEX_MODE_LABELS = { choice: '選択', cloze: '記入' };
  const LEX_SET_SIZE = 6;
  const LEX_DAILY = 12;
  const LEX_MARKS = ['①', '②'];
  const LEX_TEXT_MAX = 120, LEX_TERM_MAX = 30, LEX_WHY_MAX = 60, LEX_EXPLAIN_MAX = 120, LEX_NEIGHBOR_MAX = 60;
  const LEX_CONTEXT_LINES = 6, LEX_CONTEXT_MAX = 100;

  function isLexId(id) { return typeof id === 'string' && /^L-\d{4}$/.test(id); }
  // 空欄の数：対比だけ①②の2つ、ほかは1つ
  function lexBlankCount(x) { return x && x.kind === '対比' ? 2 : 1; }

  // 文を空欄の前後に分ける。【①】→ blank 0、【②】→ blank 1
  function lexSegments(text) {
    const out = [];
    const re = /【([①②])】/g;
    let at = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > at) out.push({ text: text.slice(at, m.index), blank: null });
      out.push({ text: '', blank: LEX_MARKS.indexOf(m[1]) });
      at = m.index + m[0].length;
    }
    if (at < text.length) out.push({ text: text.slice(at), blank: null });
    return out;
  }

  // 記入の照合用に表記をそろえる（全角半角・大小文字・空白・中黒・かぎ括弧）
  function normTerm(s) { return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s・「」『』"'、。]/g, ''); }
  function lexTermOk(blank, input) {
    const v = normTerm(input);
    return !!blank && v !== '' && [blank.answer].concat(blank.accept || []).some(a => normTerm(a) === v);
  }

  function validateLexItems(list, outputs) {
    if (!Array.isArray(list)) return ['段0の問題データが配列ではありません'];
    const errs = [];
    const seen = new Set();
    const fieldOf = new Map();
    (outputs || []).forEach(q => { if (q && nonEmpty(q.theme)) fieldOf.set(q.theme, q.field); });
    const term = s => nonEmpty(s) && charCount(s) <= LEX_TERM_MAX;
    list.forEach((x, i) => {
      const w = (x && x.id) || (i + 1) + '件目';
      const e = m => errs.push(w + '：' + m);
      if (!x || typeof x !== 'object') { e('形が正しくありません'); return; }
      if (!isLexId(x.id)) e('ID は L-0000 形式');
      else if (seen.has(x.id)) e('ID が重複'); else seen.add(x.id);
      if (!LEX_KINDS.includes(x.kind)) e('kind が不正');
      if (!nonEmpty(x.theme) || !fieldOf.has(x.theme)) e('theme が午後ミニの問題にない');
      else if (fieldOf.get(x.theme) !== x.field) e('field が午後ミニの問題と違う');
      const n = lexBlankCount(x);
      if (!nonEmpty(x.text) || charCount(x.text) > LEX_TEXT_MAX) e('text は1〜' + LEX_TEXT_MAX + '字');
      else {
        const marks = x.text.match(/【[^】]*】/g) || [];
        const want = LEX_MARKS.slice(0, n).map(m => '【' + m + '】');
        if (marks.length !== n || want.some(m => !marks.includes(m))) e('空欄は' + want.join('と') + 'をちょうど1つずつ');
        // 空欄のある文は1文だけ（句点は末尾の1つまで）
        const stops = (x.text.match(/[。？！]/g) || []).length;
        if (stops > 1 || (stops === 1 && !/[。？！]$/.test(x.text))) e('text は1文（句点は末尾だけ）');
      }
      if (x.context !== undefined && (!Array.isArray(x.context) || x.context.length < 1 || x.context.length > LEX_CONTEXT_LINES
        || !x.context.every(s => nonEmpty(s) && charCount(s) <= LEX_CONTEXT_MAX && !s.includes('【')))) {
        e('context は1〜' + LEX_CONTEXT_LINES + '行・各' + LEX_CONTEXT_MAX + '字以内で空欄なし');
      }
      const b = x.blanks;
      const blanksOk = Array.isArray(b) && b.length === n && b.every(y => y && term(y.answer) && (y.accept === undefined || (Array.isArray(y.accept) && y.accept.every(term))));
      if (!blanksOk) e('blanks は空欄と同数（answer・accept は各' + LEX_TERM_MAX + '字以内）');
      const wr = x.wrong;
      const wrongOk = Array.isArray(wr) && wr.length === 3 && wr.every(y => y && Array.isArray(y.fill) && y.fill.length === n && y.fill.every(term) && nonEmpty(y.why) && charCount(y.why) <= LEX_WHY_MAX);
      if (!wrongOk) e('wrong は3個（fill は空欄と同数・各' + LEX_TERM_MAX + '字、why ' + LEX_WHY_MAX + '字以内）');
      if (blanksOk && wrongOk) {
        const keys = wr.map(y => y.fill.map(normTerm).join('|'));
        if (new Set(keys).size !== keys.length) e('誤答肢が重複');
        // 誤答肢が全部の空欄で正解（表記ゆれを含む）に当たると、記入で正解になってしまう
        if (wr.some(y => y.fill.every((t, k) => lexTermOk(b[k], t)))) e('誤答肢が正解と同じ');
      }
      if (!nonEmpty(x.explain) || charCount(x.explain) > LEX_EXPLAIN_MAX) e('explain は1〜' + LEX_EXPLAIN_MAX + '字');
      if (!nonEmpty(x.neighbor) || charCount(x.neighbor) > LEX_NEIGHBOR_MAX || /\n/.test(x.neighbor)) e('neighbor は1行・' + LEX_NEIGHBOR_MAX + '字以内');
    });
    return errs;
  }

  // 選択肢：0番が正解。各肢は空欄ごとの語の配列
  function lexOptions(x) { return [x.blanks.map(b => b.answer)].concat(x.wrong.map(w => w.fill.slice())); }
  function lexOptionLabel(fill) { return fill.length === 1 ? fill[0] : fill.map((t, i) => LEX_MARKS[i] + t).join('／'); }

  // 記入の採点：合った空欄の番号と判定（全部○、一部△、なし×）
  function lexGrade(x, fills) {
    const hits = [];
    x.blanks.forEach((b, i) => { if (lexTermOk(b, (fills || [])[i])) hits.push(i); });
    return { hits, self: selfGrade(hits.length, x.blanks.length) };
  }

  // 記録に残す答案：空欄に語を入れた文
  function lexAnswerText(x, fills) {
    return lexSegments(x.text).map(s => (s.blank === null ? s.text : '【' + String((fills || [])[s.blank] ?? '').trim() + '】')).join('');
  }

  // 解き方：初回は選択。直近が×なら1段下げ、それ以外は1段上げる（選択→記入）
  function lexMode(x, history) {
    const mine = history.filter(h => h.oid === x.id).sort(byTs);
    if (!mine.length) return LEX_MODES[0];
    const last = mine[mine.length - 1];
    const i = Math.max(0, LEX_MODES.indexOf(last.mode));
    const next = effGrade(last) === '×' ? i - 1 : i + 1;
    return LEX_MODES[Math.max(0, Math.min(LEX_MODES.length - 1, next))];
  }

  // 再出題：記入の○が2回続いたら卒業。選択は翌日、記入は午後ミニと同じ間隔
  function lexStatus(id, history, todayStr) {
    const mine = history.filter(h => h.oid === id).sort(byTs);
    if (!mine.length) return { state: 'new', due: null };
    const last = mine[mine.length - 1];
    const ok = h => h.mode === 'cloze' && effGrade(h) === '○';
    if (mine.length >= 2 && ok(last) && ok(mine[mine.length - 2])) return { state: 'mastered', due: null };
    const days = last.mode === 'choice' ? 1 : (OUTPUT_INTERVALS[effGrade(last)] || 1);
    const due = addDays(localDayOf(last.ts), days);
    return { state: due <= todayStr ? 'due' : 'waiting', due };
  }

  // 段0の今日の件数と残り。週の分数は午後ミニと共有（週60分に達したら段0も止まる）
  function lexUsage(history, todayStr) {
    const u = outputUsage(history, todayStr, 0);
    const doneToday = history.filter(h => isLexId(h.oid) && localDayOf(h.ts) === todayStr).length;
    return { doneToday, weekSeconds: u.weekSeconds, capped: u.capped, remaining: u.capped ? 0 : Math.max(0, LEX_DAILY - doneToday) };
  }

  // 出題：期限の来た復習（期限の古い順）→ 新問（データの順＝テーマごと）。今日解いた問題は出さない
  function planLex(items, history, todayStr, n) {
    const done = new Set(history.filter(h => localDayOf(h.ts) === todayStr).map(h => h.oid));
    const st = new Map(items.map(x => [x.id, lexStatus(x.id, history, todayStr)]));
    const due = items.filter(x => st.get(x.id).state === 'due' && !done.has(x.id))
      .sort((a, b) => cmpStr(st.get(a.id).due, st.get(b.id).due) || cmpStr(a.id, b.id));
    const fresh = items.filter(x => st.get(x.id).state === 'new');
    return due.concat(fresh).slice(0, Math.max(0, n)).map(x => x.id);
  }

  // テーマごとの段0の問題数と卒業数
  function lexThemeProgress(items, history) {
    const out = new Map();
    items.forEach(x => {
      if (!out.has(x.theme)) out.set(x.theme, { total: 0, mastered: 0 });
      const r = out.get(x.theme);
      r.total++;
      if (lexStatus(x.id, history, '9999-12-31').state === 'mastered') r.mastered++;
    });
    return out;
  }

  g.A2Logic = {
    LEX_KINDS, LEX_MODES, LEX_MODE_LABELS, LEX_SET_SIZE, LEX_DAILY, LEX_MARKS, isLexId, lexBlankCount, lexSegments, normTerm, lexTermOk,
    validateLexItems, lexOptions, lexOptionLabel, lexGrade, lexAnswerText, lexMode, lexStatus, lexUsage, planLex, lexThemeProgress,
    MOCK_SIZE, MOCK_MINUTES, allocateByShare, selectMock, gradeMock, mockVerdict,
    mockHistory, mockSummary, mockReadiness, remainingMs,
    TAGS, tagsFor, MEMO_MAX, ANSWER_MAX, TAG_MAX_LEN, TAG_MAX_COUNT, applyAttemptNote, tagCounts,
    RANKS, rankOf, validateThemeCards, modeLadder, choiceOptions, choiceParts, choiceAnswer,
    narrowRowOk, narrowCorrect, orderCorrect, orderShuffle, themeSeen,
    ASKS, STAGE_FIELDS, STAGE_LABELS, stageOf, asksLabel, asksChoices, causeCorrect, evidenceCorrect,
    modelSegments, clozeAnswer, effGrade, isDowngrade, verifiedOk, outputMode, PROMOTE, fieldProgress, planOutput, injectedOn, GRADER_MAX, applyGrader,
    GRADER_INPUT_DAYS, GRADER_INPUT_MAX, graderInputs, outputSteps, MODE_LABELS,
    OUTPUT_TYPES, OUTPUT_LIMIT_CHOICES, OUTPUT_DEFAULT_LIMIT, OUTPUT_WEEK_SECONDS, OUTPUT_INTERVALS, OUTPUT_LOG_FORMAT,
    charCount, validateOutputQuestions, outputHistory, selfGrade, outputStatus, outputUsage, selectOutput,
    staleOutputSet, outputFlagged, buildOutputRows, outputToCSV, pickForGrader, graderMarkdown, localDayOf,
    PASS_SCORE, maintenanceMode, dailyGoalFor, sourceShort, sourceFull,
    CATEGORIES, INTERVALS, REMOVE_AFTER_STREAK,
    today, addDays, categoryLabel, updateReview, selectSet, computeStats,
    buildLogRows, toCSV, fmtDateTime, fileStamp, shuffle, sanitizeBackup,
    daysUntil, studyStreak, dailyCounts, recentRate, coverage,
  };
})(typeof window !== 'undefined' ? window : globalThis);
