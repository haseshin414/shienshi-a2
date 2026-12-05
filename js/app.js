// 画面の表示と操作
(function () {
  'use strict';

  const L = window.A2Logic;
  const params = new URLSearchParams(location.search);
  const TEST_MODE = params.has('db');
  const db = new window.A2DB(params.get('db') || 'shienshi-a2');
  const SET_SIZE = 10;
  const app = document.getElementById('app');

  const DEFAULT_SETTINGS = { examDate: '', targetRate: 0.6, dailyGoal: 20 };
  const TARGET_CHOICES = [0.6, 0.7, 0.8, 0.9];
  const GOAL_CHOICES = [10, 20, 30, 50];
  const WEEKDAYS = '日月火水木金土';

  const state = {
    questions: [],
    qmap: new Map(),
    set: null,
    q: null,
    isReview: false,
    last: null,
    persisted: null,
    files: null,
    settings: { ...DEFAULT_SETTINGS },
  };

  // ---------- 共通 ----------
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function sourceText(q) {
    const s = q.source || {};
    return [s.year, s.season, s.no != null && s.no !== '' ? '問' + s.no : ''].filter(Boolean).join(' ');
  }

  function percent(rate) { return rate === null ? '—' : Math.round(rate * 100) + '%'; }

  function dateLabel(str) {
    const [y, m, d] = str.split('-').map(Number);
    const wd = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    return `${y}年${m}月${d}日（${wd}）`;
  }

  // 下のタブ
  const ICONS = {
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    stats: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    flags: '<path d="M5 21V4h11l-2 4 2 4H5"/>',
    data: '<path d="M12 3v12M7 10l5 5 5-5M4 19h16"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  };
  const TABS = [['home', 'ホーム'], ['stats', '成績'], ['flags', 'フラグ'], ['data', 'データ'], ['settings', '設定']];
  const TAB_OF = { home: 'home', stats: 'stats', flags: 'flags', flagdetail: 'flags', data: 'data', settings: 'settings' };

  function tabBar(screen) {
    const cur = TAB_OF[screen];
    return `<nav class="tabbar" aria-label="メニュー">${TABS.map(([k, label]) => `
      <button class="tab ${cur === k ? 'is-current' : ''}" data-act="${k}" ${cur === k ? 'aria-current="page"' : ''}>
        <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg><span>${label}</span>
      </button>`).join('')}</nav>`;
  }

  function render(html, screen) {
    const withTabs = screen in TAB_OF;
    app.innerHTML = html + (withTabs ? tabBar(screen) : '');
    app.dataset.screen = screen;
    document.body.classList.toggle('has-tabs', withTabs);
    // CSPでstyle属性を禁止しているので、棒やグラフの大きさはJSで設定する
    app.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
    app.querySelectorAll('[data-h]').forEach(el => { el.style.height = el.dataset.h + '%'; });
    app.querySelectorAll('[data-left]').forEach(el => { el.style.left = el.dataset.left + '%'; });
    app.querySelectorAll('[data-p]').forEach(el => { el.style.setProperty('--p', el.dataset.p); });
    window.scrollTo(0, 0);
  }

  function pageHead(title) { return `<header class="pagehead"><h1>${esc(title)}</h1></header>`; }

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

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

  // ---------- 設定 ----------
  async function loadSettings() {
    const s = { ...DEFAULT_SETTINGS };
    const exam = await db.getMeta('examDate');
    const target = await db.getMeta('targetRate');
    const goal = await db.getMeta('dailyGoal');
    if (typeof exam === 'string') s.examDate = exam;
    if (TARGET_CHOICES.includes(target)) s.targetRate = target;
    if (GOAL_CHOICES.includes(goal)) s.dailyGoal = goal;
    state.settings = s;
  }

  async function saveSetting(key, value) {
    await db.setMeta(key, value);
    state.settings[key] = value;
    toast('保存しました');
  }

  function segmented(key, choices, current, fmt) {
    return `<div class="seg" role="group">${choices.map(v => `
      <button class="seg-btn ${v === current ? 'is-on' : ''}" data-act="setting" data-key="${key}" data-val="${v}" aria-pressed="${v === current}">${fmt(v)}</button>
    `).join('')}</div>`;
  }

  function showSettings() {
    const s = state.settings;
    render(`
      ${pageHead('設定')}
      <section class="card">
        <h2 class="card-title">試験日</h2>
        <p class="note">ホーム画面に「試験まであと何日」を表示します。</p>
        <input class="date-input" type="date" data-act="examDate" value="${esc(s.examDate)}" aria-label="試験日">
        ${s.examDate ? '<button class="btn ghost small" data-act="clearExam">試験日を消す</button>' : ''}
      </section>
      <section class="card">
        <h2 class="card-title">目標の正答率</h2>
        <p class="note">科目A-2の合格基準は60%です。余裕をもって高めに置くのがおすすめです。</p>
        ${segmented('targetRate', TARGET_CHOICES, s.targetRate, v => Math.round(v * 100) + '%')}
      </section>
      <section class="card">
        <h2 class="card-title">1日の目標問題数</h2>
        ${segmented('dailyGoal', GOAL_CHOICES, s.dailyGoal, v => v + '問')}
      </section>
      <p class="note center">収録 ${state.questions.length}問</p>
    `, 'settings');
  }

  // ---------- ホーム ----------
  function examBlock(today) {
    const n = L.daysUntil(state.settings.examDate, today);
    if (n === null) {
      return `<button class="hero-set" data-act="settings">試験日を設定すると、残り日数を表示します ›</button>`;
    }
    if (n > 0) {
      return `<div class="countdown"><span class="cd-label">試験まで あと</span><span class="cd-num" data-id="days">${n}</span><span class="cd-unit">日</span></div>
        <div class="cd-date">${dateLabel(state.settings.examDate)}</div>`;
    }
    if (n === 0) return `<div class="countdown"><span class="cd-num small">今日が試験日</span></div><div class="cd-date">落ち着いていきましょう</div>`;
    return `<button class="hero-set" data-act="settings">試験日を過ぎています。次の試験日を設定 ›</button>`;
  }

  async function showHome() {
    const today = L.today();
    const [reviews, active, attempts] = await Promise.all([db.getAll('review'), getActiveSet(), db.getAll('attempts')]);
    const due = reviews.filter(r => r.due <= today && state.qmap.has(r.qid)).length;
    const s = state.settings;
    const streak = L.studyStreak(attempts, today);
    const week = L.dailyCounts(attempts, today, 7);
    const todayCount = week[week.length - 1].count;
    const goalPct = Math.min(100, Math.round(todayCount / s.dailyGoal * 100));
    const recent = L.recentRate(attempts, 100);
    const cov = L.coverage(attempts, state.questions.map(q => q.id));
    const maxDay = Math.max(1, ...week.map(d => d.count));
    const targetPct = Math.round(s.targetRate * 100);

    let rateMsg = 'まだ記録がありません';
    if (recent.rate !== null) {
      const diff = targetPct - Math.round(recent.rate * 100);
      rateMsg = diff <= 0 ? '<span class="good">目標クリア</span>' : `目標まで あと <b>${diff}</b> ポイント`;
    }

    render(`
      <section class="hero">
        <div class="hero-row">
          <span class="brand">支援士 科目A-2</span>
          <span class="streak ${streak.days ? 'on' : ''}" data-id="streak">連続 <b>${streak.days}</b> 日</span>
        </div>
        ${examBlock(today)}
      </section>

      <div class="layout">
        <div class="col-main">
          ${active ? `<button class="btn primary big-cta" data-act="resume">続きから（${active.index + 1}問目 / ${active.qids.length}問）</button>` : ''}
          <button class="btn ${active ? 'secondary' : 'primary big-cta'}" data-act="start">${SET_SIZE}問はじめる</button>
          <div class="card review-card ${due ? 'has-due' : ''}">
            <span>今日の復習</span><span><b class="big" data-id="due">${due}</b> 件</span>
          </div>
          ${due ? '<p class="note">復習の問題は、セットの最初に出ます。</p>' : ''}
        </div>

        <aside class="col-side">
          <section class="card">
            <div class="card-head"><h2 class="card-title">今日の目標</h2><span class="card-val"><b data-id="today">${todayCount}</b> / ${s.dailyGoal}問</span></div>
            <div class="meter"><div class="meter-fill ${goalPct >= 100 ? 'done' : ''}" data-w="${goalPct}"></div></div>
            <p class="note">${goalPct >= 100 ? '<span class="good">今日の目標を達成しました</span>' : `あと ${s.dailyGoal - todayCount}問`}</p>
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">正答率（直近${recent.count || 100}問）</h2><span class="card-val big">${percent(recent.rate)}</span></div>
            <div class="meter with-target">
              <div class="meter-fill ${recent.rate !== null && recent.rate >= s.targetRate ? 'done' : ''}" data-w="${recent.rate === null ? 0 : Math.round(recent.rate * 100)}"></div>
              <div class="target-mark" data-left="${targetPct}"></div>
            </div>
            <p class="note">目標 ${targetPct}%・${rateMsg}</p>
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">学習した問題</h2><span class="card-val"><b>${cov.seen}</b> / ${cov.total}問</span></div>
            <div class="meter"><div class="meter-fill" data-w="${cov.total ? Math.round(cov.seen / cov.total * 100) : 0}"></div></div>
            <p class="note">まだ解いていない問題 ${cov.total - cov.seen}問</p>
          </section>

          <section class="card">
            <h2 class="card-title">直近7日</h2>
            <div class="week">
              ${week.map((d, i) => {
                const wd = WEEKDAYS[new Date(...d.date.split('-').map((v, j) => j === 1 ? v - 1 : +v)).getDay()];
                return `<div class="day ${i === week.length - 1 ? 'is-today' : ''}">
                  <span class="day-n">${d.count || ''}</span>
                  <div class="day-bar"><div class="day-fill" data-h="${Math.round(d.count / maxDay * 100)}"></div></div>
                  <span class="day-l">${i === week.length - 1 ? '今日' : wd}</span>
                </div>`;
              }).join('')}
            </div>
          </section>
        </aside>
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
  // 上部のバー：中断ボタン・進み具合・問題番号
  function quizBar(set, shownIndex) {
    const dots = set.qids.map((id, i) => {
      const r = set.results[i];
      const cls = r ? (r.correct ? 'ok' : 'ng') : (i === shownIndex ? 'cur' : '');
      return `<span class="dot ${cls}"></span>`;
    }).join('');
    return `<div class="quizbar">
      <button class="iconbtn" data-act="home" aria-label="中断してホームへ"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="dots" aria-hidden="true">${dots}</div>
      <span class="count">${shownIndex + 1} / ${set.qids.length}</span>
    </div>`;
  }

  function qHeader(q, isReview) {
    return `<div class="chips">
      <span class="chip">${esc(L.categoryLabel(q.category))}</span>
      ${isReview ? '<span class="chip review badge">復習</span>' : ''}
      <span class="chip plain">${esc(sourceText(q))}</span>
    </div>`;
  }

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
      ${quizBar(set, set.index)}
      <article class="qcard">
        ${qHeader(q, state.isReview)}
        <div class="qtext">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </article>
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
    const picked = app.querySelector(`[data-choice="${CSS.escape(choice)}"]`);
    if (picked) picked.classList.add('is-picked');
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
      <section class="card">
        <h2 class="card-title">正解の理由</h2>
        <p>${esc(ex.correct)}</p>
      </section>
      <h2 class="section-title">選択肢ごとの説明</h2>
      ${Object.entries(q.choices).map(([k, v]) => {
        const isAns = k === q.answer;
        const isPicked = k === choice;
        const cls = isAns ? 'is-answer' : (isPicked ? 'is-wrong' : '');
        const tags = (isAns ? '<span class="tag ok">正解</span>' : '') + (isPicked ? '<span class="tag pick">あなたの答え</span>' : '');
        return `<div class="opt ${cls}">
          <div class="opt-head"><span class="lab">${esc(k)}</span>${tags}</div>
          <div class="otext">${esc(v)}</div>
          ${isAns ? '' : `<div class="reason">${esc(others[k] || '（説明なし）')}</div>`}
        </div>`;
      }).join('')}
      <p class="meta" data-id="source">出典：${esc(sourceText(q))}（問題ID ${esc(q.id)}）</p>
    `;
  }

  async function flagButton(qid) {
    const f = await db.get('flags', qid);
    return `<button class="btn flag" data-act="flag" data-qid="${esc(qid)}" aria-pressed="${f ? 'true' : 'false'}">${f ? '⚑ 解説が怪しい（フラグ中）' : '⚐ 解説が怪しい'}</button>`;
  }

  async function showExplanation(q, choice, correct, finished) {
    const set = state.set;
    render(`
      ${quizBar(set, set.index - 1)}
      <div class="result ${correct ? 'ok' : 'ng'}">
        <span class="result-icon" aria-hidden="true">${correct ? '○' : '×'}</span>
        <div><div class="result-text">${correct ? '正解' : '不正解'}</div>
        <div class="answer-line">あなた <b>${esc(choice)}</b> ／ 正解 <b>${esc(q.answer)}</b></div></div>
      </div>
      <details class="qrecap">
        <summary>問題文を見る</summary>
        ${qHeader(q, false)}
        <div class="qtext small">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </details>
      ${explanationBody(q, choice)}
      ${await flagButton(q.id)}
      <div class="sticky-cta"><button class="btn primary" data-act="next">${finished ? '結果を見る' : '次の問題へ'}</button></div>
    `, 'explain');
    app.dataset.qid = q.id;
  }

  async function toggleFlag(btn) {
    const qid = btn.dataset.qid;
    const f = await db.get('flags', qid);
    if (f) await db.delete('flags', qid);
    else await db.put('flags', { qid, ts: new Date().toISOString() });
    btn.outerHTML = await flagButton(qid);
    toast(f ? 'フラグを外しました' : 'フラグを付けました');
  }

  // ---------- セットの結果 ----------
  async function showResult() {
    const set = state.set;
    const ok = set.results.filter(r => r.correct).length;
    const total = set.results.length;
    const pct = total ? Math.round(ok / total * 100) : 0;
    const today = L.today();
    const attempts = await db.getAll('attempts');
    const todayCount = L.dailyCounts(attempts, today, 1)[0].count;
    const streak = L.studyStreak(attempts, today);
    const goal = state.settings.dailyGoal;
    render(`
      <section class="result-hero">
        <div class="ring" data-p="${pct}"><div class="ring-in"><span class="big" data-id="score">${ok} / ${total}</span><span class="note">正解</span></div></div>
        <p class="result-msg">${pct >= state.settings.targetRate * 100 ? '目標の正答率を超えました' : 'おつかれさまでした'}</p>
      </section>
      <div class="mini-stats">
        <div class="card"><span class="note">今日</span><b>${todayCount}</b><span class="note">/ ${goal}問</span></div>
        <div class="card"><span class="note">連続</span><b>${streak.days}</b><span class="note">日</span></div>
      </div>
      <ul class="result-list">
        ${set.results.map((r, i) => {
          const q = state.qmap.get(r.qid);
          return `<li><span class="mark ${r.correct ? 'okc' : 'ngc'}">${r.correct ? '○' : '×'}</span><span>${i + 1}. ${esc(q ? L.categoryLabel(q.category) : '')}</span><span class="note">${esc(q ? sourceText(q) : r.qid)}</span></li>`;
        }).join('')}
      </ul>
      <button class="btn primary" data-act="start">続けて${SET_SIZE}問</button>
      <button class="btn secondary" data-act="home">ホームへ</button>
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
      ${pageHead('分野別の成績')}
      <section class="card overall">
        <span class="note">全体の正答率</span>
        <span class="big">${total ? percent(ok / total) : '—'}</span>
        <span class="note">${total ? `${total}問中 ${ok}問正解` : 'まだ解答がありません'}</span>
      </section>
      ${weak.length ? `<section class="card weak"><h2 class="card-title">弱点</h2>${weak.map(r => `<div>${esc(r.label)}（${percent(r.rate)}）</div>`).join('')}</section>` : ''}
      <p class="note">正答率の低い順</p>
      ${rows.map(r => `
        <div class="stat card ${r.weak ? 'is-weak' : ''}">
          <div class="card-head"><strong>${esc(r.label)}</strong>${r.weak ? '<span class="tag ng">弱点</span>' : ''}</div>
          <div class="stat-line"><span>正答率 <b>${percent(r.rate)}</b></span><span class="note">解いた数 ${r.count}問</span></div>
          <div class="meter with-target">
            <div class="meter-fill ${r.rate !== null && r.rate >= state.settings.targetRate ? 'done' : ''}" data-w="${r.rate === null ? 0 : Math.round(r.rate * 100)}"></div>
            <div class="target-mark" data-left="${Math.round(state.settings.targetRate * 100)}"></div>
          </div>
        </div>
      `).join('')}
      <p class="note">縦線は目標の正答率（${Math.round(state.settings.targetRate * 100)}%）</p>
    `, 'stats');
  }

  // ---------- フラグ一覧 ----------
  async function showFlags() {
    const flags = (await db.getAll('flags')).sort((a, b) => (a.ts < b.ts ? 1 : -1));
    render(`
      ${pageHead('フラグを付けた問題')}
      ${flags.length ? '' : '<div class="card empty">フラグを付けた問題はありません。<br><span class="note">解説画面の「解説が怪しい」で付けられます。</span></div>'}
      ${flags.map(f => {
        const q = state.qmap.get(f.qid);
        return `<button class="listitem" data-act="flagdetail" data-qid="${esc(f.qid)}">
          <span class="li-src">${esc(q ? sourceText(q) : f.qid)}</span>
          <span class="li-text">${esc(q ? q.question.slice(0, 60) : '（この問題はデータにありません）')}${q && q.question.length > 60 ? '…' : ''}</span>
        </button>`;
      }).join('')}
    `, 'flags');
  }

  async function showFlagDetail(qid) {
    const q = state.qmap.get(qid);
    if (!q) { showFlags(); return; }
    render(`
      <div class="pagehead"><button class="back" data-act="flags">‹ 一覧へ</button></div>
      <article class="qcard">
        ${qHeader(q, false)}
        <div class="qtext">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </article>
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
      ${pageHead('データ')}
      ${message ? `<p class="card notice">${esc(message)}</p>` : ''}
      <div class="mini-stats three">
        <div class="card"><span class="note">解答の記録</span><b>${data.attempts.length}</b></div>
        <div class="card"><span class="note">復習待ち</span><b>${data.review.length}</b></div>
        <div class="card"><span class="note">フラグ</span><b>${data.flags.length}</b></div>
      </div>
      <p class="note">保存の保護：${persistText}</p>
      <section class="card">
        <h2 class="card-title">ログを書き出す</h2>
        <p class="note">全解答の記録を CSV と JSON で保存します。Claudeに渡して分析する用です。</p>
        <button class="btn primary" data-act="exportlog" ${data.attempts.length ? '' : 'disabled'}>ログを書き出す</button>
      </section>
      <section class="card">
        <h2 class="card-title">バックアップ</h2>
        <p class="note">記録・フラグ・設定をすべて1つのファイルに保存します。「ファイル」アプリなどに保存してください。</p>
        <button class="btn secondary" data-act="backup">バックアップを保存</button>
      </section>
      <section class="card">
        <h2 class="card-title">復元</h2>
        <p class="note">バックアップファイルを読み込みます。今のデータは置き換わります。</p>
        <label class="btn secondary filebtn">バックアップから復元<input type="file" accept=".json,application/json" data-act="restore" hidden></label>
      </section>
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
    await loadSettings();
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
    else if (act === 'settings') showSettings();
    else if (act === 'setting') {
      const v = Number(el.dataset.val);
      const ok = el.dataset.key === 'targetRate' ? TARGET_CHOICES.includes(v) : GOAL_CHOICES.includes(v);
      if (ok) saveSetting(el.dataset.key, v).then(showSettings);
    }
    else if (act === 'clearExam') saveSetting('examDate', '').then(showSettings);
    else if (act === 'exportlog' && state.files) shareFiles(state.files.log);
    else if (act === 'backup' && state.files) shareFiles([state.files.backup]);
  });
  app.addEventListener('change', e => {
    const act = e.target.dataset.act;
    if (act === 'restore') onRestoreFile(e.target);
    if (act === 'examDate') {
      const v = e.target.value;
      if (v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v)) saveSetting('examDate', v).then(showSettings);
    }
  });

  // ---------- 起動 ----------
  async function init() {
    try {
      if (navigator.storage && navigator.storage.persist) state.persisted = await navigator.storage.persist();
    } catch (e) { state.persisted = null; }
    try {
      await db.open();
      await loadSettings();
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
