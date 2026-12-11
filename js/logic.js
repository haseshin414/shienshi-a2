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
        };
      });
  }

  const CSV_HEADER = ['日時', '問題ID', '分類', '選んだ肢', '正誤', '秒数', '挑戦回数', 'セット状態', '復習として出題'];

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
      if (typeof a.seconds !== 'number' || !Number.isFinite(a.seconds) || a.seconds < 0 || a.seconds > 1e7) bad(w);
      out.seconds = a.seconds;
      if (a.id !== undefined) out.id = int(a.id, w, 1, Number.MAX_SAFE_INTEGER);
      if (a.mode !== undefined) { if (a.mode !== 'mock') bad(w); out.mode = 'mock'; }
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
      // 模試の項目（古いバックアップには無い）
      if (s.kind !== undefined) { if (s.kind !== 'mock') bad(w); out.kind = 'mock'; }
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

  function mockVerdict(score) {
    if (score >= 80) return { key: 'ready', label: '合格圏' };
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

  // 直近3回がすべて80点以上なら合格圏
  function mockReadiness(history) {
    const last = history.slice(-3);
    const hits = last.filter(h => h.score >= 80).length;
    const state = last.length < 3 ? 'few' : hits === 3 ? 'ready' : 'notyet';
    return { state, done: last.length, hits };
  }

  function remainingMs(deadlineIso, nowMs) {
    return Math.max(0, Date.parse(deadlineIso) - nowMs);
  }

  g.A2Logic = {
    MOCK_SIZE, MOCK_MINUTES, allocateByShare, selectMock, gradeMock, mockVerdict,
    mockHistory, mockSummary, mockReadiness, remainingMs,
    CATEGORIES, INTERVALS, REMOVE_AFTER_STREAK,
    today, addDays, categoryLabel, updateReview, selectSet, computeStats,
    buildLogRows, toCSV, fmtDateTime, fileStamp, shuffle, sanitizeBackup,
    daysUntil, studyStreak, dailyCounts, recentRate, coverage,
  };
})(typeof window !== 'undefined' ? window : globalThis);
