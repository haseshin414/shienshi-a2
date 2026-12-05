// 画面の表示と操作
(function () {
  'use strict';

  const L = window.A2Logic;
  const params = new URLSearchParams(location.search);
  const TEST_MODE = params.has('db');
  const db = new window.A2DB(params.get('db') || 'shienshi-a2');
  const SET_SIZE = 10;
  const app = document.getElementById('app');

  const state = {
    questions: [],
    qmap: new Map(),
    set: null,
    q: null,
    isReview: false,
    last: null,
    persisted: null,
    files: null,
  };

  // ---------- 共通 ----------
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function sourceText(q) {
    const s = q.source || {};
    return [s.year, s.season, s.no != null && s.no !== '' ? '問' + s.no : ''].filter(Boolean).join(' ');
  }

  function render(html, screen) {
    app.innerHTML = html;
    app.dataset.screen = screen;
    window.scrollTo(0, 0);
  }

  function backBar(right) {
    return `<div class="bar"><button class="back" data-act="home">‹ ホーム</button><span class="count">${right || ''}</span></div>`;
  }

  function percent(rate) { return rate === null ? '—' : Math.round(rate * 100) + '%'; }

  // 解答時間：アプリが裏に回っている間は数えない
  const timer = { active: false, running: false, start: 0, acc: 0 };
  function timerStart() {
    timer.active = true; timer.acc = 0;
    timer.running = !document.hidden;
    timer.start = performance.now();
  }
  function timerStop() {
    let ms = timer.acc;
    if (timer.running) ms += performance.now() - timer.start;
    timer.active = false; timer.running = false;
    return Math.round(ms / 100) / 10;
  }
  document.addEventListener('visibilitychange', () => {
    if (!timer.active) return;
    if (document.hidden && timer.running) { timer.acc += performance.now() - timer.start; timer.running = false; }
    if (!document.hidden && !timer.running) { timer.start = performance.now(); timer.running = true; }
  });

  async function getActiveSet() {
    const id = await db.getMeta('activeSetId');
    if (!id) return null;
    const set = await db.get('sets', id);
    if (!set || set.status !== 'active' || set.index >= set.qids.length) return null;
    return set;
  }

  // ---------- ホーム ----------
  async function showHome() {
    const today = L.today();
    const [reviews, active] = await Promise.all([db.getAll('review'), getActiveSet()]);
    const due = reviews.filter(r => r.due <= today && state.qmap.has(r.qid)).length;
    render(`
      <h1>支援士 科目A-2</h1>
      <p class="sub">収録 ${state.questions.length}問</p>
      <div class="card review-card">今日の復習 <strong class="big" data-id="due">${due}</strong> 件</div>
      ${active ? `<button class="btn primary" data-act="resume">続きから（${active.index + 1}問目 / ${active.qids.length}問）</button>` : ''}
      <button class="btn ${active ? '' : 'primary'}" data-act="start">${SET_SIZE}問はじめる</button>
      <div class="menu">
        <button class="btn" data-act="stats">分野別の成績</button>
        <button class="btn" data-act="flags">フラグを付けた問題</button>
        <button class="btn" data-act="data">データ（書き出し・バックアップ）</button>
      </div>
    `, 'home');
  }

  async function startNewSet() {
    const active = await getActiveSet();
    if (active) {
      const ok = confirm(`中断中のセット（${active.index}/${active.qids.length}問 解答済み）を終了して、新しく${SET_SIZE}問はじめますか？\n解答済みの記録は残ります。`);
      if (!ok) return;
      active.status = 'abandoned';
      active.endedAt = new Date().toISOString();
    }
    const today = L.today();
    const [reviews, attempts] = await Promise.all([db.getAll('review'), db.getAll('attempts')]);
    const answered = new Set(attempts.map(a => a.qid));
    const qids = L.selectSet(state.questions.map(q => q.id), reviews, answered, today, SET_SIZE);
    if (!qids.length) { alert('問題データがありません。'); return; }
    const set = { id: 'S' + Date.now(), qids, index: 0, results: [], startedAt: new Date().toISOString(), status: 'active' };
    await db.startSet(set, active);
    state.set = set;
    showQuestion();
  }

  async function resumeSet() {
    const set = await getActiveSet();
    if (!set) { showHome(); return; }
    state.set = set;
    showQuestion();
  }

  // ---------- 出題 ----------
  async function showQuestion() {
    const set = state.set;
    // 問題データの更新で消えた問題は飛ばす
    while (set.index < set.qids.length && !state.qmap.has(set.qids[set.index])) set.index++;
    if (set.index >= set.qids.length) {
      set.status = 'done';
      set.endedAt = new Date().toISOString();
      await db.put('sets', set);
      await db.delete('meta', 'activeSetId');
      showResult();
      return;
    }
    const q = state.qmap.get(set.qids[set.index]);
    const rv = await db.get('review', q.id);
    state.q = q;
    state.isReview = !!(rv && rv.due <= L.today());
    render(`
      ${backBar(`${set.index + 1} / ${set.qids.length}`)}
      <p class="meta">${esc(sourceText(q))}・${esc(L.categoryLabel(q.category))}${state.isReview ? ' <span class="badge">復習</span>' : ''}</p>
      <div class="qtext">${esc(q.question)}</div>
      ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      <div class="choices">
        ${Object.entries(q.choices).map(([k, v]) => `
          <button class="choice" data-choice="${esc(k)}"><span class="lab">${esc(k)}</span><span class="ctext">${esc(v)}</span></button>
        `).join('')}
      </div>
    `, 'quiz');
    app.dataset.qid = q.id;
    timerStart();
  }

  let answering = false;
  async function answer(choice) {
    if (answering) return;
    answering = true;
    app.querySelectorAll('.choice').forEach(b => { b.disabled = true; });
    try {
      const seconds = timerStop();
      const q = state.q;
      const set = state.set;
      const today = L.today();
      const correct = choice === q.answer;
      const [prevCount, entry] = await Promise.all([db.countAttempts(q.id), db.get('review', q.id)]);
      const reviewUpdate = L.updateReview(q.id, entry, correct, today);
      const attempt = {
        ts: new Date().toISOString(),
        qid: q.id,
        category: q.category,
        chosen: choice,
        correct,
        seconds,
        attemptNo: prevCount + 1,
        setId: set.id,
        isReview: state.isReview,
      };
      set.index++;
      set.results.push({ qid: q.id, correct });
      const finished = set.index >= set.qids.length;
      if (finished) { set.status = 'done'; set.endedAt = attempt.ts; }
      await db.recordAnswer(attempt, set, reviewUpdate, finished);
      state.last = { q, choice, correct, finished };
      await showExplanation(q, choice, correct, finished);
    } catch (e) {
      alert('保存に失敗しました：' + e.message);
      showHome();
    } finally {
      answering = false;
    }
  }

  // ---------- 解説 ----------
  function explanationBody(q, choice) {
    const ex = q.explanation || {};
    const others = ex.others || {};
    return `
      ${q.needsCheck ? '<p class="warn">この解説は要確認です（作成者の自信が低い）</p>' : ''}
      <h2>正解の理由</h2>
      <p>${esc(ex.correct)}</p>
      <h2>選択肢ごとの説明</h2>
      ${Object.entries(q.choices).map(([k, v]) => {
        const isAns = k === q.answer;
        const isPicked = k === choice;
        const cls = isAns ? 'is-answer' : (isPicked ? 'is-wrong' : '');
        const tags = (isAns ? '<span class="tag ok">正解</span>' : '') + (isPicked ? '<span class="tag pick">あなたの答え</span>' : '');
        return `<div class="opt ${cls}">
          <div><strong>${esc(k)}</strong> ${tags}</div>
          <div class="otext">${esc(v)}</div>
          ${isAns ? '' : `<div class="reason">${esc(others[k] || '（説明なし）')}</div>`}
        </div>`;
      }).join('')}
      <p class="meta">出典：${esc(sourceText(q))}（問題ID ${esc(q.id)}）</p>
    `;
  }

  async function flagButton(qid) {
    const f = await db.get('flags', qid);
    return `<button class="btn flag" data-act="flag" data-qid="${esc(qid)}" aria-pressed="${f ? 'true' : 'false'}">${f ? '⚑ 解説が怪しい（フラグ中）' : '⚐ 解説が怪しい'}</button>`;
  }

  async function showExplanation(q, choice, correct, finished) {
    render(`
      ${backBar(`${state.set.index} / ${state.set.qids.length}`)}
      <div class="result ${correct ? 'ok' : 'ng'}">${correct ? '○ 正解' : '× 不正解'}</div>
      <p class="answer-line">あなたの答え：<strong>${esc(choice)}</strong>　正解：<strong>${esc(q.answer)}</strong></p>
      <div class="qtext small">${esc(q.question)}</div>
      ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      ${explanationBody(q, choice)}
      ${await flagButton(q.id)}
      <button class="btn primary" data-act="next">${finished ? '結果を見る' : '次の問題へ'}</button>
    `, 'explain');
    app.dataset.qid = q.id;
  }

  async function toggleFlag(btn) {
    const qid = btn.dataset.qid;
    const f = await db.get('flags', qid);
    if (f) await db.delete('flags', qid);
    else await db.put('flags', { qid, ts: new Date().toISOString() });
    btn.outerHTML = await flagButton(qid);
  }

  // ---------- セットの結果 ----------
  function showResult() {
    const set = state.set;
    const ok = set.results.filter(r => r.correct).length;
    render(`
      <h1>おつかれさまでした</h1>
      <div class="card center"><span class="big" data-id="score">${ok} / ${set.results.length}</span><br>正解</div>
      <ul class="result-list">
        ${set.results.map((r, i) => {
          const q = state.qmap.get(r.qid);
          return `<li><span class="${r.correct ? 'okc' : 'ngc'}">${r.correct ? '○' : '×'}</span> ${i + 1}. ${esc(q ? sourceText(q) : r.qid)}</li>`;
        }).join('')}
      </ul>
      <button class="btn primary" data-act="home">ホームへ</button>
    `, 'result');
  }

  // ---------- 分野別の成績 ----------
  async function showStats() {
    const attempts = await db.getAll('attempts');
    const rows = L.computeStats(attempts);
    const weak = rows.filter(r => r.weak);
    const total = attempts.length;
    const ok = attempts.filter(a => a.correct).length;
    render(`
      ${backBar()}
      <h1>分野別の成績</h1>
      <div class="card">全体：${total ? `正答率 <strong>${percent(ok / total)}</strong>（${total}問中 ${ok}問正解）` : 'まだ解答がありません'}</div>
      ${weak.length ? `<div class="card weak"><strong>弱点</strong><br>${weak.map(r => `${esc(r.label)}（${percent(r.rate)}）`).join('<br>')}</div>` : ''}
      <p class="note">正答率の低い順</p>
      ${rows.map(r => `
        <div class="stat ${r.weak ? 'is-weak' : ''}">
          <div class="stat-head"><strong>${esc(r.label)}</strong>${r.weak ? '<span class="tag ng">弱点</span>' : ''}</div>
          <div>正答率 <strong>${percent(r.rate)}</strong>　解いた数 ${r.count}問</div>
          <div class="track"><div class="fill" data-w="${r.rate === null ? 0 : Math.round(r.rate * 100)}"></div></div>
        </div>
      `).join('')}
    `, 'stats');
    // CSPでstyle属性を禁止しているので、棒の長さはJSで設定する
    app.querySelectorAll('.fill[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
  }

  // ---------- フラグ一覧 ----------
  async function showFlags() {
    const flags = (await db.getAll('flags')).sort((a, b) => (a.ts < b.ts ? 1 : -1));
    render(`
      ${backBar()}
      <h1>フラグを付けた問題</h1>
      ${flags.length ? '' : '<p>フラグを付けた問題はありません。</p>'}
      ${flags.map(f => {
        const q = state.qmap.get(f.qid);
        return `<button class="btn listitem" data-act="flagdetail" data-qid="${esc(f.qid)}">
          <span class="li-src">${esc(q ? sourceText(q) : f.qid)}</span>
          <span class="li-text">${esc(q ? q.question.slice(0, 50) : '（この問題はデータにありません）')}${q && q.question.length > 50 ? '…' : ''}</span>
        </button>`;
      }).join('')}
    `, 'flags');
  }

  async function showFlagDetail(qid) {
    const q = state.qmap.get(qid);
    if (!q) { showFlags(); return; }
    render(`
      <div class="bar"><button class="back" data-act="flags">‹ 一覧へ</button><span></span></div>
      <p class="meta">${esc(sourceText(q))}・${esc(L.categoryLabel(q.category))}</p>
      <div class="qtext">${esc(q.question)}</div>
      ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      ${explanationBody(q, null)}
      ${await flagButton(q.id)}
    `, 'flagdetail');
  }

  // ---------- データ ----------
  // iPhoneの共有シートはタップ直後に呼ぶ必要があるので、ファイルは画面を開いた時点で作っておく
  async function buildFiles() {
    const data = await db.exportAll();
    const now = new Date();
    const stamp = L.fileStamp(now);
    const setStatus = new Map(data.sets.map(s => [s.id, s.status]));
    const rows = L.buildLogRows(data.attempts, setStatus);
    const logJson = {
      format: 'shienshi-a2-log',
      exportedAt: now.toISOString(),
      fields: {
        datetime: '解答した日時', questionId: '問題ID', category: '分類', chosen: '選んだ肢', correct: '正解ならtrue',
        seconds: '解答にかかった秒数', attemptNo: 'その問題の何回目の挑戦か', setStatus: 'セットの状態（完了／中断／進行中）',
        setAbandoned: 'セットを途中でやめたならtrue', isReview: '復習として出題されたならtrue',
      },
      rows,
    };
    const backup = { format: 'shienshi-a2-backup', version: 1, exportedAt: now.toISOString(), data };
    state.files = {
      count: rows.length,
      log: [
        new File(['﻿' + L.toCSV(rows)], `a2-log-${stamp}.csv`, { type: 'text/csv' }),
        new File([JSON.stringify(logJson, null, 2)], `a2-log-${stamp}.json`, { type: 'application/json' }),
      ],
      backup: new File([JSON.stringify(backup)], `a2-backup-${stamp}.json`, { type: 'application/json' }),
    };
    return data;
  }

  async function shareFiles(files) {
    if (navigator.canShare && navigator.canShare({ files })) {
      try {
        await navigator.share({ files });
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    // 共有シートが使えないときはダウンロード
    for (const f of files) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f);
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  }

  async function showData(message) {
    const data = await buildFiles();
    const persistText = state.persisted === true ? '有効（自動では消されません）'
      : state.persisted === false ? '無効（ホーム画面から起動すると有効になりやすくなります）' : '確認できません';
    render(`
      ${backBar()}
      <h1>データ</h1>
      ${message ? `<p class="card notice">${esc(message)}</p>` : ''}
      <div class="card">
        解答の記録 <strong>${data.attempts.length}</strong> 件<br>
        復習待ち ${data.review.length} 件・フラグ ${data.flags.length} 件<br>
        <span class="note">保存の保護：${persistText}</span>
      </div>
      <h2>ログを書き出す</h2>
      <p class="note">全解答の記録を CSV と JSON で保存します。Claudeに渡して分析する用です。</p>
      <button class="btn primary" data-act="exportlog" ${data.attempts.length ? '' : 'disabled'}>ログを書き出す</button>
      <h2>バックアップ</h2>
      <p class="note">記録・フラグ・設定をすべて1つのファイルに保存します。「ファイル」アプリなどに保存してください。</p>
      <button class="btn" data-act="backup">バックアップを保存</button>
      <h2>復元</h2>
      <p class="note">バックアップファイルを読み込みます。今のデータは置き換わります。</p>
      <label class="btn filebtn">バックアップから復元<input type="file" accept=".json,application/json" data-act="restore" hidden></label>
    `, 'data');
  }

  const MAX_BACKUP_BYTES = 30 * 1024 * 1024;

  async function restoreFromText(text, skipConfirm) {
    if (text.length > MAX_BACKUP_BYTES) throw new Error('ファイルが大きすぎます');
    let parsed;
    try { parsed = JSON.parse(text); } catch (e) { throw new Error('ファイルを読み込めませんでした（JSONではありません）'); }
    if (!parsed || parsed.format !== 'shienshi-a2-backup' || !parsed.data) {
      throw new Error('このアプリのバックアップファイルではありません');
    }
    // 中身を1件ずつ検査し、決まった項目だけを取り出す（不正なデータは丸ごと断る）
    const d = L.sanitizeBackup(parsed.data);
    const n = d.attempts.length;
    const when = parsed.exportedAt ? L.fmtDateTime(parsed.exportedAt) : '日時不明';
    if (!skipConfirm && !confirm(`${when} のバックアップ（解答 ${n} 件）で、今のデータを置き換えます。よろしいですか？`)) return false;
    await db.replaceAll(d);
    return true;
  }

  async function onRestoreFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('ファイルが大きすぎます');
      const done = await restoreFromText(await file.text());
      if (done) await showData('復元しました。');
    } catch (e) {
      alert(e.message);
    }
  }

  // ---------- 操作の受け付け ----------
  app.addEventListener('click', e => {
    const choiceBtn = e.target.closest('[data-choice]');
    if (choiceBtn) { answer(choiceBtn.dataset.choice); return; }
    const el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'INPUT') return;
    const act = el.dataset.act;
    if (act === 'reload') location.reload();
    else if (act === 'home') showHome();
    else if (act === 'start') startNewSet();
    else if (act === 'resume') resumeSet();
    else if (act === 'next') (state.last && state.last.finished ? showResult() : showQuestion());
    else if (act === 'flag') toggleFlag(el);
    else if (act === 'stats') showStats();
    else if (act === 'flags') showFlags();
    else if (act === 'flagdetail') showFlagDetail(el.dataset.qid);
    else if (act === 'data') showData();
    else if (act === 'exportlog' && state.files) shareFiles(state.files.log);
    else if (act === 'backup' && state.files) shareFiles([state.files.backup]);
  });
  app.addEventListener('change', e => {
    if (e.target.dataset.act === 'restore') onRestoreFile(e.target);
  });

  // ---------- 起動 ----------
  async function init() {
    try {
      if (navigator.storage && navigator.storage.persist) state.persisted = await navigator.storage.persist();
    } catch (e) { state.persisted = null; }
    try {
      await db.open();
      const res = await fetch('data/questions.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('問題データを読み込めませんでした（' + res.status + '）');
      state.questions = await res.json();
      state.qmap = new Map(state.questions.map(q => [q.id, q]));
    } catch (e) {
      render(`<h1>起動できませんでした</h1><p>${esc(e.message)}</p><button class="btn" data-act="reload">再読み込み</button>`, 'error');
      return;
    }
    await showHome();
    if ('serviceWorker' in navigator && !TEST_MODE) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  if (TEST_MODE) window.__a2 = { state, db, restoreFromText, buildFiles };

  // 他のサイトに埋め込まれて操作されるのを防ぐ（確認用の画面だけは例外。別のデータベースを使う）
  if (window.top !== window.self && !TEST_MODE) {
    app.textContent = 'このアプリは埋め込み表示では使えません。';
    return;
  }
  init();
})();
