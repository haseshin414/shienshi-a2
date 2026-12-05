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
    const s = String(v ?? '');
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

  g.A2Logic = {
    CATEGORIES, INTERVALS, REMOVE_AFTER_STREAK,
    today, addDays, categoryLabel, updateReview, selectSet, computeStats,
    buildLogRows, toCSV, fmtDateTime, fileStamp, shuffle,
  };
})(typeof window !== 'undefined' ? window : globalThis);
