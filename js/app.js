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
    mock: null,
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

  function parseDay(str) { const [y, m, d] = str.split('-').map(Number); return new Date(y, m - 1, d); }
  function dateLabel(str) {
    const d = parseDay(str);
    return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}（${WEEKDAYS[d.getDay()]}）`;
  }

  // 下のタブ
  const ICONS = {
    home: '<path d="M4 10.5L12 4l8 6.5V20H4z"/>',
    stats: '<path d="M5 20V12M12 20V5M19 20v-5"/>',
    flags: '<path d="M6 21V4h10l-2 4 2 4H6"/>',
    data: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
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

  function pageHead(title, sub) {
    return `<header class="pagehead"><h1>${esc(title)}</h1>${sub ? `<p class="pagehead-sub">${esc(sub)}</p>` : ''}</header>`;
  }

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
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
        <h2 class="label">試験日</h2>
        <input class="date-input" type="date" data-act="examDate" value="${esc(s.examDate)}" aria-label="試験日">
        ${s.examDate ? '<button class="textbtn danger" data-act="clearExam">試験日を消す</button>' : ''}
      </section>
      <section class="card">
        <h2 class="label">目標の正答率</h2>
        ${segmented('targetRate', TARGET_CHOICES, s.targetRate, v => Math.round(v * 100) + '%')}
        <p class="note">合格ラインは60%。少し上を狙っておくと安心です。</p>
      </section>
      <section class="card">
        <h2 class="label">1日に解く数</h2>
        ${segmented('dailyGoal', GOAL_CHOICES, s.dailyGoal, v => v + '問')}
      </section>
      <p class="note center">収録 ${state.questions.length}問</p>
    `, 'settings');
  }

  // ---------- ホーム ----------
  function examBlock(today) {
    const n = L.daysUntil(state.settings.examDate, today);
    if (n === null) return `<button class="hero-set" data-act="settings">試験日を入れておく <span aria-hidden="true">→</span></button>`;
    if (n > 0) {
      return `<p class="hero-label">試験まで</p>
        <div class="countdown"><span class="cd-num" data-id="days">${n}</span><span class="cd-unit">日</span></div>
        <p class="cd-date">${dateLabel(state.settings.examDate)}</p>`;
    }
    if (n === 0) return `<p class="hero-label">試験当日</p><div class="countdown"><span class="cd-text">いってらっしゃい</span></div>`;
    return `<button class="hero-set" data-act="settings">次の試験日を入れる <span aria-hidden="true">→</span></button>`;
  }

  async function showHome() {
    const today = L.today();
    const [reviews, active, attempts, activeMock, sets] = await Promise.all([db.getAll('review'), getActiveSet(), db.getAll('attempts'), getActiveMock(), db.getAll('sets')]);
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

    let rateNote = 'まだ記録がありません';
    if (recent.rate !== null) {
      const diff = targetPct - Math.round(recent.rate * 100);
      rateNote = diff <= 0 ? `目標${targetPct}%を超えています` : `目標${targetPct}%まで あと${diff}`;
    }

    render(`
      <section class="hero">
        <div class="hero-top">
          <span class="brand">支援士 A-2</span>
          <span class="streak ${streak.days ? 'on' : ''}" data-id="streak"><i></i>${streak.days ? `連続 ${streak.days}日` : '今日が1日目'}</span>
        </div>
        ${examBlock(today)}
      </section>

      <div class="layout">
        <div class="col-main">
          ${active ? `<button class="btn primary big-cta" data-act="resume">つづきから<small>${active.index + 1}問目 / ${active.qids.length}</small></button>` : ''}
          <button class="btn ${active ? 'secondary' : 'primary big-cta'}" data-act="start">${SET_SIZE}問とく</button>
          ${activeMock
            ? `<button class="btn secondary mock-cta" data-act="mockresume">模試のつづき<small>残り ${fmtRemain(L.remainingMs(activeMock.deadline, Date.now()))}</small></button>`
            : `<button class="btn secondary mock-cta" data-act="mock">模試（${L.MOCK_SIZE}問・${L.MOCK_MINUTES}分）</button>`}
          <div class="row-card ${due ? 'has-due' : ''}">
            <span>今日の復習</span><span class="num"><b data-id="due">${due}</b>問</span>
          </div>
          ${due ? '<p class="note">次のセットの最初に出ます。</p>' : ''}
        </div>

        <aside class="col-side">
          ${mockCard(sets)}
          <section class="card stat-card">
            <div class="stat-top"><h2 class="label">今日</h2><span class="num"><b data-id="today">${todayCount}</b><small>/${s.dailyGoal}問</small></span></div>
            <div class="meter"><div class="meter-fill ${goalPct >= 100 ? 'done' : ''}" data-w="${goalPct}"></div></div>
            <p class="note">${goalPct >= 100 ? '今日のぶんは達成。' : `あと${s.dailyGoal - todayCount}問`}</p>
          </section>

          <section class="card stat-card">
            <div class="stat-top"><h2 class="label">正答率<small>直近${recent.count || 100}問</small></h2><span class="num"><b>${recent.rate === null ? '—' : Math.round(recent.rate * 100)}</b><small>${recent.rate === null ? '' : '%'}</small></span></div>
            <div class="meter">
              <div class="meter-fill ${recent.rate !== null && recent.rate >= s.targetRate ? 'done' : ''}" data-w="${recent.rate === null ? 0 : Math.round(recent.rate * 100)}"></div>
              <div class="target-mark" data-left="${targetPct}"></div>
            </div>
            <p class="note">${rateNote}</p>
          </section>

          <section class="card stat-card">
            <div class="stat-top"><h2 class="label">手をつけた問題</h2><span class="num"><b>${cov.seen}</b><small>/${cov.total}</small></span></div>
            <div class="meter"><div class="meter-fill" data-w="${cov.total ? Math.round(cov.seen / cov.total * 100) : 0}"></div></div>
            <p class="note">${cov.total - cov.seen ? `まだ${cov.total - cov.seen}問 残っています` : 'ひと通り解きました'}</p>
          </section>

          <section class="card stat-card">
            <h2 class="label">この1週間</h2>
            <div class="week">
              ${week.map((d, i) => {
                const isToday = i === week.length - 1;
                return `<div class="day ${isToday ? 'is-today' : ''}">
                  <span class="day-n">${d.count || ''}</span>
                  <div class="day-bar"><div class="day-fill" data-h="${Math.round(d.count / maxDay * 100)}"></div></div>
                  <span class="day-l">${isToday ? '今日' : WEEKDAYS[parseDay(d.date).getDay()]}</span>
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
      const ok = confirm(`途中のセット（${active.index}/${active.qids.length}問）を終えて、新しく始めますか？\n解いたぶんの記録は残ります。`);
      if (!ok) return;
      active.status = 'abandoned';
      active.endedAt = new Date().toISOString();
    }
    const today = L.today();
    const [reviews, attempts] = await Promise.all([db.getAll('review'), db.getAll('attempts')]);
    const answered = new Set(attempts.map(a => a.qid));
    // 模試の途中は、その問題を10問セットに出さない（答えを先に知ってしまうため）
    const activeMock = await getActiveMock();
    const inMock = new Set(activeMock ? activeMock.qids : []);
    const qids = L.selectSet(state.questions.map(q => q.id).filter(id => !inMock.has(id)), reviews.filter(r => !inMock.has(r.qid)), answered, today, SET_SIZE);
    if (!qids.length) { alert('問題が入っていません。'); return; }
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
    return `<div class="qmeta">
      <span class="cat">${esc(L.categoryLabel(q.category))}</span>
      ${isReview ? '<span class="badge">復習</span>' : ''}
      <span class="src">${esc(sourceText(q))}</span>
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
      <article class="qbody">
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
      alert('保存できませんでした：' + e.message);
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
      ${q.needsCheck ? '<p class="warn">この解説はまだ自信がありません。念のため確かめてください。</p>' : ''}
      <section class="why">
        <h2 class="label">なぜ ${esc(q.answer)} が正解？</h2>
        <p>${esc(ex.correct)}</p>
      </section>
      <h2 class="label section">選択肢ごとに</h2>
      ${Object.entries(q.choices).map(([k, v]) => {
        const isAns = k === q.answer;
        const isPicked = k === choice;
        const cls = isAns ? 'is-answer' : (isPicked ? 'is-wrong' : '');
        const tags = (isAns ? '<span class="tag ok">正解</span>' : '') + (isPicked && !isAns ? '<span class="tag ng">あなた</span>' : '') + (isPicked && isAns ? '<span class="tag pick">あなた</span>' : '');
        return `<div class="opt ${cls}">
          <div class="opt-head"><span class="lab">${esc(k)}</span><span class="otext">${esc(v)}</span>${tags}</div>
          ${isAns ? '' : `<p class="reason">${esc(others[k] || '（説明なし）')}</p>`}
        </div>`;
      }).join('')}
      <p class="meta" data-id="source">出典　${esc(sourceText(q))}　<span class="mono">${esc(q.id)}</span></p>
    `;
  }

  async function flagButton(qid) {
    const f = await db.get('flags', qid);
    return `<button class="flagbtn" data-act="flag" data-qid="${esc(qid)}" aria-pressed="${f ? 'true' : 'false'}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4h10l-2 4 2 4H6"/></svg>${f ? 'あやしい印をつけています' : '解説があやしい'}</button>`;
  }

  async function showExplanation(q, choice, correct, finished) {
    const set = state.set;
    render(`
      ${quizBar(set, set.index - 1)}
      <div class="result ${correct ? 'ok' : 'ng'}">
        <span class="result-text">${correct ? '正解' : '不正解'}</span>
        <span class="answer-line">あなた <b>${esc(choice)}</b>　正解 <b>${esc(q.answer)}</b></span>
      </div>
      <details class="qrecap">
        <summary>問題をもう一度見る</summary>
        ${qHeader(q, false)}
        <div class="qtext small">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </details>
      ${explanationBody(q, choice)}
      ${await flagButton(q.id)}
      <div class="sticky-cta"><button class="btn primary" data-act="next">${finished ? '結果を見る' : '次へ'}</button></div>
    `, 'explain');
    app.dataset.qid = q.id;
  }

  async function toggleFlag(btn) {
    const qid = btn.dataset.qid;
    const f = await db.get('flags', qid);
    if (f) await db.delete('flags', qid);
    else await db.put('flags', { qid, ts: new Date().toISOString() });
    btn.outerHTML = await flagButton(qid);
    toast(f ? '印を外しました' : '印をつけました');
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
    const msg = pct >= state.settings.targetRate * 100 ? 'いい調子。' : pct >= 50 ? 'おつかれさま。' : '間違えた問題は、明日また出ます。';
    render(`
      <section class="result-hero">
        <p class="label">今回の結果</p>
        <div class="ring" data-p="${pct}"><div class="ring-in"><span class="score" data-id="score">${ok} / ${total}</span></div></div>
        <p class="result-msg">${msg}</p>
      </section>
      <div class="pair">
        <div class="mini"><span class="label">今日</span><span class="num"><b>${todayCount}</b><small>/${goal}問</small></span></div>
        <div class="mini"><span class="label">連続</span><span class="num"><b>${streak.days}</b><small>日</small></span></div>
      </div>
      <ol class="result-list">
        ${set.results.map((r, i) => {
          const q = state.qmap.get(r.qid);
          return `<li><span class="mark ${r.correct ? 'okc' : 'ngc'}">${r.correct ? '○' : '×'}</span><span class="rl-cat">${esc(q ? L.categoryLabel(q.category) : '')}</span><span class="rl-src">${esc(q ? sourceText(q) : r.qid)}</span></li>`;
        }).join('')}
      </ol>
      <button class="btn primary" data-act="start">もう${SET_SIZE}問</button>
      <button class="btn secondary" data-act="home">ホームへ</button>
    `, 'result');
  }

  // ---------- 分野別の成績 ----------
  async function showStats() {
    const attempts = await db.getAll('attempts');
    const mockSets = await db.getAll('sets');
    const rows = L.computeStats(attempts);
    const weak = rows.filter(r => r.weak);
    const total = attempts.length;
    const ok = attempts.filter(a => a.correct).length;
    const target = Math.round(state.settings.targetRate * 100);
    render(`
      ${pageHead('成績', total ? `${total}問中 ${ok}問 正解` : 'まだ解いていません')}
      ${mockStats(mockSets)}
      <section class="overall">
        <span class="label">全体の正答率</span>
        <span class="num huge"><b>${total ? Math.round(ok / total * 100) : '—'}</b><small>${total ? '%' : ''}</small></span>
      </section>
      ${weak.length ? `<section class="card weak"><h2 class="label">苦手な分野</h2>${weak.map(r => `<p class="weak-item">${esc(r.label)}<span>${percent(r.rate)}</span></p>`).join('')}</section>` : ''}
      <h2 class="label section">分野別（低い順）</h2>
      <div class="card list">
      ${rows.map(r => `
        <div class="stat ${r.weak ? 'is-weak' : ''}">
          <div class="stat-line"><strong>${esc(r.label)}</strong><span class="num"><b>${r.rate === null ? '—' : Math.round(r.rate * 100)}</b><small>${r.rate === null ? '' : '%'}</small></span></div>
          <div class="meter">
            <div class="meter-fill ${r.rate !== null && r.rate >= state.settings.targetRate ? 'done' : ''}" data-w="${r.rate === null ? 0 : Math.round(r.rate * 100)}"></div>
            <div class="target-mark" data-left="${target}"></div>
          </div>
          <p class="note">${r.count}問 解答${r.weak ? '　・　苦手' : ''}</p>
        </div>
      `).join('')}
      </div>
      <p class="note">オレンジの線が目標（${target}%）</p>
    `, 'stats');
  }

  // ---------- フラグ一覧 ----------
  async function showFlags() {
    const flags = (await db.getAll('flags')).sort((a, b) => (a.ts < b.ts ? 1 : -1));
    render(`
      ${pageHead('フラグ', '解説があやしいと思った問題')}
      ${flags.length ? '' : '<div class="card empty">まだありません。<br><span class="note">解説画面の「解説があやしい」で追加できます。</span></div>'}
      <div class="${flags.length ? 'card list' : ''}">
      ${flags.map(f => {
        const q = state.qmap.get(f.qid);
        return `<button class="listitem" data-act="flagdetail" data-qid="${esc(f.qid)}">
          <span class="li-src">${esc(q ? sourceText(q) : f.qid)}</span>
          <span class="li-text">${esc(q ? q.question.slice(0, 60) : '（この問題はもうありません）')}${q && q.question.length > 60 ? '…' : ''}</span>
        </button>`;
      }).join('')}
      </div>
    `, 'flags');
  }

  async function showFlagDetail(qid) {
    const q = state.qmap.get(qid);
    if (!q) { showFlags(); return; }
    render(`
      <div class="pagehead"><button class="back" data-act="flags">← 一覧</button></div>
      <article class="qbody">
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
    const persistText = state.persisted === true ? 'オン'
      : state.persisted === false ? 'オフ（ホーム画面から開くとオンになりやすい）' : '不明';
    render(`
      ${pageHead('データ', '記録はこの端末の中だけに保存しています')}
      ${message ? `<p class="notice">${esc(message)}</p>` : ''}
      <div class="trio">
        <div class="mini"><span class="label">解答</span><span class="num"><b>${data.attempts.length}</b></span></div>
        <div class="mini"><span class="label">復習待ち</span><span class="num"><b>${data.review.length}</b></span></div>
        <div class="mini"><span class="label">フラグ</span><span class="num"><b>${data.flags.length}</b></span></div>
      </div>
      <div class="card list">
        <div class="action">
          <div><h2 class="label">ログを書き出す</h2><p class="note">全部の解答記録をCSVとJSONで。Claudeに分析してもらう用。</p></div>
          <button class="btn primary small" data-act="exportlog" ${data.attempts.length ? '' : 'disabled'}>書き出す</button>
        </div>
        <div class="action">
          <div><h2 class="label">バックアップ</h2><p class="note">記録・フラグ・設定をまるごと1ファイルに。「ファイル」アプリに置いておくと安心。</p></div>
          <button class="btn secondary small" data-act="backup">保存</button>
        </div>
        <div class="action">
          <div><h2 class="label">復元</h2><p class="note">バックアップから戻します。今のデータは上書きされます。</p></div>
          <label class="btn secondary small filebtn">選ぶ<input type="file" accept=".json,application/json" data-act="restore" hidden></label>
        </div>
      </div>
      <p class="note">保存の保護：${persistText}</p>
    `, 'data');
  }

  const MAX_BACKUP_BYTES = 30 * 1024 * 1024;

  async function restoreFromText(text, skipConfirm) {
    if (text.length > MAX_BACKUP_BYTES) throw new Error('ファイルが大きすぎます');
    let parsed;
    try { parsed = JSON.parse(text); } catch (e) { throw new Error('読み込めませんでした（JSONではないようです）'); }
    if (!parsed || parsed.format !== 'shienshi-a2-backup' || !parsed.data) {
      throw new Error('このアプリのバックアップファイルではありません');
    }
    // 中身を1件ずつ検査し、決まった項目だけを取り出す（不正なデータは丸ごと断る）
    const d = L.sanitizeBackup(parsed.data);
    const n = d.attempts.length;
    const when = parsed.exportedAt ? L.fmtDateTime(parsed.exportedAt) : '日時不明';
    if (!skipConfirm && !confirm(`${when} のバックアップ（解答${n}件）で上書きします。いいですか？`)) return false;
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

  // ---------- 模試 ----------
  let mockTimerId = null;
  let mockBusy = false;
  let mockSubmitting = false;

  function stopMockTimer() { if (mockTimerId) { clearInterval(mockTimerId); mockTimerId = null; } }

  function fmtRemain(ms) {
    const s = Math.ceil(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function readinessText(r) {
    if (r.state === 'ready') return '合格圏';
    if (r.state === 'few') return `模試 ${r.done}/3回`;
    return `合格圏まで：直近3回で80点以上が ${r.hits}回`;
  }

  // ホーム右側の「模試」カード
  function mockCard(sets) {
    const history = L.mockHistory(sets);
    const sum = L.mockSummary(history);
    if (!sum.count) {
      return `<section class="card stat-card" data-id="mockcard"><h2 class="label">模試</h2><p class="note">まだ受けていません。本番と同じ${L.MOCK_SIZE}問・${L.MOCK_MINUTES}分で、今の点数が分かります。</p></section>`;
    }
    const r = L.mockReadiness(history);
    return `<section class="card stat-card" data-id="mockcard">
      <div class="stat-top"><h2 class="label">模試<small>前回</small></h2><span class="num"><b>${sum.latest}</b><small>点</small></span></div>
      <div class="meter"><div class="meter-fill ${sum.latest >= 80 ? 'done' : ''}" data-w="${sum.latest}"></div><div class="target-mark" data-left="80"></div></div>
      <p class="note">自己ベスト ${sum.best}点　・　<span class="${r.state === 'ready' ? 'is-ready-text' : ''}">${esc(readinessText(r))}</span></p>
    </section>`;
  }

  // 成績画面の「模試」区画：点数の推移（直近10回）
  function mockStats(sets) {
    const history = L.mockHistory(sets);
    const sum = L.mockSummary(history);
    if (!sum.count) return `<section class="card" data-id="mockstats"><h2 class="label">模試</h2><p class="note">模試を受けると、ここに点数の推移が出ます。</p></section>`;
    const r = L.mockReadiness(history);
    const recent = history.slice(-10);
    return `<section class="card" data-id="mockstats">
      <div class="stat-top"><h2 class="label">模試<small>${sum.count}回</small></h2><span class="num"><small>自己ベスト</small> <b>${sum.best}</b><small>点</small></span></div>
      <div class="mock-chart">
        <div class="mock-line is-80" data-h="80"><span>80</span></div>
        <div class="mock-line is-60" data-h="60"><span>60</span></div>
        ${recent.map(h => `<div class="mock-col"><span class="mock-n">${h.score}</span><div class="mock-bar ${h.score >= 80 ? 'is-ready' : ''}" data-h="${h.score}"></div></div>`).join('')}
      </div>
      <p class="note">${esc(readinessText(r))}　（直近3回すべて80点以上で合格圏）</p>
    </section>`;
  }

  async function getActiveMock() {
    const id = await db.getMeta('activeMockId');
    if (!id) return null;
    const set = await db.get('sets', id);
    if (!set || set.kind !== 'mock' || set.status !== 'active') return null;
    // 復元したデータが壊れていたら、途中の模試として扱わない
    const okShape = Array.isArray(set.qids) && set.qids.length > 0 && set.index >= 0 && set.index < set.qids.length
      && set.answers && typeof set.answers === 'object' && Number.isFinite(Date.parse(set.deadline)) && Number.isFinite(Date.parse(set.startedAt));
    return okShape ? set : null;
    return set;
  }

  async function startMock() {
    const active = await getActiveMock();
    if (active) { state.mock = active; resumeMock(); return; }
    const attempts = await db.getAll('attempts');
    const times = new Map();
    attempts.forEach(a => times.set(a.qid, (times.get(a.qid) || 0) + 1));
    const qids = L.selectMock(state.questions, times, L.MOCK_SIZE);
    if (!qids.length) { alert('問題が入っていません。'); return; }
    const now = Date.now();
    const set = {
      id: 'M' + now, kind: 'mock', qids, index: 0, answers: {}, results: [],
      startedAt: new Date(now).toISOString(),
      deadline: new Date(now + L.MOCK_MINUTES * 60000).toISOString(),
      status: 'active',
    };
    await db.startMock(set);
    state.mock = set;
    showMockQuestion();
  }

  async function resumeMock() {
    const set = await getActiveMock();
    if (!set) { showHome(); return; }
    state.mock = set;
    if (L.remainingMs(set.deadline, Date.now()) === 0) { await submitMock('timeout'); return; }
    showMockQuestion();
  }

  function showMockQuestion() {
    const set = state.mock;
    const n = set.qids.length;
    const qid = set.qids[set.index];
    const q = state.qmap.get(qid);
    const picked = set.answers[qid];
    render(`
      <div class="quizbar mockbar">
        <button class="iconbtn" data-act="mockquit" aria-label="ここで採点して終わる"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        <span class="remain" data-id="remain">${fmtRemain(L.remainingMs(set.deadline, Date.now()))}</span>
        <span class="count" data-id="mockcount">${set.index + 1} / ${n}</span>
      </div>
      ${q ? `
      <article class="qbody">
        <div class="qmeta"><span class="cat">${esc(L.categoryLabel(q.category))}</span><span class="badge">模試</span><span class="src">${esc(sourceText(q))}</span></div>
        <div class="qtext">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </article>
      <div class="choices">
        ${Object.entries(q.choices).map(([k, v]) => `
          <button class="choice ${picked === k ? 'is-picked' : ''}" data-choice="${esc(k)}" aria-pressed="${picked === k}"><span class="lab">${esc(k)}</span><span class="ctext">${esc(v)}</span></button>
        `).join('')}
      </div>` : '<p class="note">この問題はデータの更新で見つからなくなりました。採点では不正解になります。</p>'}
      <div class="mocknav">
        <button class="btn secondary small" data-act="mockprev" ${set.index === 0 ? 'disabled' : ''}>← 前へ</button>
        <button class="btn secondary small" data-act="mocknext" ${set.index >= n - 1 ? 'disabled' : ''}>次へ →</button>
      </div>
      <nav class="mockgrid" aria-label="問題の一覧">
        ${set.qids.map((id, i) => `<button class="${id in set.answers ? 'is-done' : ''} ${i === set.index ? 'is-cur' : ''}" data-act="mockgo" data-i="${i}" ${i === set.index ? 'aria-current="true"' : ''}>${i + 1}</button>`).join('')}
      </nav>
      <div class="sticky-cta"><button class="btn primary" data-act="mocksubmit">採点する</button></div>
    `, 'mock');
    app.dataset.qid = qid;
    stopMockTimer();
    mockTimerId = setInterval(tickMock, 1000);
  }

  function tickMock() {
    const set = state.mock;
    if (!set || app.dataset.screen !== 'mock') { stopMockTimer(); return; }
    const ms = L.remainingMs(set.deadline, Date.now());
    const el = app.querySelector('[data-id=remain]');
    if (el) { el.textContent = fmtRemain(ms); el.classList.toggle('is-low', ms <= 5 * 60000); }
    if (ms === 0) submitMock('timeout');
  }

  async function mockAnswer(choice) {
    const set = state.mock;
    if (!set || set.status !== 'active' || mockBusy || mockSubmitting) return;
    if (L.remainingMs(set.deadline, Date.now()) === 0) { submitMock('timeout'); return; }
    mockBusy = true;
    try {
      set.answers[set.qids[set.index]] = choice;
      if (set.index < set.qids.length - 1) set.index++;
      await db.put('sets', set);
      showMockQuestion();
    } finally { mockBusy = false; }
  }

  async function mockGo(i) {
    const set = state.mock;
    if (!set || set.status !== 'active' || mockBusy || mockSubmitting || !(i >= 0 && i < set.qids.length)) return;
    mockBusy = true;
    try {
      set.index = i;
      await db.put('sets', set);
      showMockQuestion();
    } finally { mockBusy = false; }
  }

  // 採点。reason: 'button'（採点ボタン）/ 'timeout'（時間切れ）/ 'quit'（中断）
  async function submitMock(reason) {
    if (mockSubmitting) return;
    const set = state.mock && state.mock.status === 'active' ? state.mock : await getActiveMock();
    if (!set) return;
    if (reason === 'button') {
      const left = set.qids.filter(id => !(id in set.answers)).length;
      if (left && !confirm(`未回答が ${left}問あります。採点しますか？`)) return;
    }
    if (reason === 'quit' && !confirm('ここで採点して終わります。よいですか？\n途中でやめても、記録には残ります。')) return;
    if (mockSubmitting || set.status !== 'active') return;
    mockSubmitting = true;
    stopMockTimer();
    try {
      const g = L.gradeMock(set.qids, set.answers, state.qmap);
      const endMs = Math.min(Date.now(), Date.parse(set.deadline));
      const seconds = Math.round(Math.max(0, endMs - Date.parse(set.startedAt)) / 1000 / set.qids.length * 10) / 10;
      const today = L.today();
      const ts = new Date().toISOString();
      const attempts = [];
      const updates = [];
      for (const r of g.results) {
        const q = state.qmap.get(r.qid);
        if (!q) continue;
        const [prev, entry] = await Promise.all([db.countAttempts(r.qid), db.get('review', r.qid)]);
        updates.push(L.updateReview(r.qid, entry, r.correct, today));
        attempts.push({
          ts, qid: r.qid, category: q.category, chosen: r.chosen === null ? '-' : r.chosen, correct: r.correct,
          seconds, attemptNo: prev + 1, setId: set.id, isReview: false, mode: 'mock',
        });
      }
      const done = { ...set, status: 'done', endedAt: ts, score: g.score, correctCount: g.correctCount, results: g.results.map(r => ({ qid: r.qid, correct: r.correct })) };
      await db.finishMock(done, attempts, updates);
      set.status = 'done';
      state.mock = done;
      await showMockResult(done);
    } catch (e) {
      alert('保存できませんでした：' + e.message);
      showHome();
    } finally {
      mockSubmitting = false;
    }
  }

  async function showMockResult(set) {
    state.mock = set;
    const g = L.gradeMock(set.qids, set.answers || {}, state.qmap);
    const score = typeof set.score === 'number' ? set.score : g.score;
    const verdict = L.mockVerdict(score);
    // この回までの記録で、自己ベストと前回との差を出す
    const history = L.mockHistory(await db.getAll('sets')).filter(h => h.endedAt <= set.endedAt);
    const sum = L.mockSummary(history);
    let bestLine;
    if (sum.count <= 1) bestLine = '<p class="mock-best" data-id="firstmock">はじめての模試</p>';
    else if (sum.isNewBest) bestLine = `<p class="mock-best is-new" data-id="newbest">自己ベスト更新<small>これまで ${sum.prevBest}点</small></p>`;
    else bestLine = `<p class="mock-best">自己ベスト ${sum.best}点</p>`;
    const diffText = sum.diff === null ? '' : (sum.diff > 0 ? '+' : sum.diff < 0 ? '-' : '±') + Math.abs(sum.diff) + '点';
    render(`
      <section class="result-hero">
        <p class="label">模試の結果</p>
        <div class="ring" data-p="${score}"><div class="ring-in"><span class="score" data-id="mockscore">${score}<small>点</small></span></div></div>
        <p class="verdict is-${verdict.key}" data-id="verdict">${esc(verdict.label)}</p>
        <p class="note">${g.correctCount} / ${set.qids.length}問 正解${diffText ? `　・　前回から <b data-id="diff">${diffText}</b>` : ''}</p>
        ${bestLine}
      </section>
      <h2 class="label section">分野別</h2>
      <ul class="card list mock-cats">
        ${g.byCategory.map(c => `<li><span>${esc(c.label)}</span><span class="num"><b>${c.correct}</b><small>/${c.total}</small></span></li>`).join('')}
      </ul>
      <h2 class="label section">1問ずつ（押すと解説）</h2>
      <ol class="result-list mock-list">
        ${g.results.map(r => {
          const q = state.qmap.get(r.qid);
          const mark = r.correct ? '<span class="mark okc">○</span>' : r.chosen === null ? '<span class="mark ngc">－</span>' : '<span class="mark ngc">×</span>';
          return `<li><button class="rl-btn" data-act="mockreview" data-qid="${esc(r.qid)}">${mark}<span class="rl-cat">${esc(q ? L.categoryLabel(q.category) : '')}</span><span class="rl-src">${esc(q ? sourceText(q) : r.qid)}</span></button></li>`;
        }).join('')}
      </ol>
      <button class="btn primary" data-act="home">ホームへ</button>
    `, 'mockresult');
  }

  function showMockReview(qid) {
    const set = state.mock;
    const q = state.qmap.get(qid);
    if (!set || !q) return;
    const chosen = set.answers && Object.prototype.hasOwnProperty.call(set.answers, qid) ? set.answers[qid] : null;
    const correct = chosen === q.answer;
    render(`
      <div class="pagehead"><button class="back" data-act="mockback">← 結果へ</button></div>
      <div class="result ${correct ? 'ok' : 'ng'}">
        <span class="result-text">${correct ? '正解' : chosen === null ? '未回答' : '不正解'}</span>
        <span class="answer-line">あなた <b>${esc(chosen === null ? '－' : chosen)}</b>　正解 <b>${esc(q.answer)}</b></span>
      </div>
      <article class="qbody">
        ${qHeader(q, false)}
        <div class="qtext small">${esc(q.question)}</div>
        ${q.image ? `<img class="qimg" src="${esc(q.image)}" alt="問題の図表">` : ''}
      </article>
      ${explanationBody(q, chosen)}
    `, 'mockreview');
    app.dataset.qid = q.id;
  }

  // ---------- 操作の受け付け ----------
  app.addEventListener('click', e => {
    const choiceBtn = e.target.closest('[data-choice]');
    if (choiceBtn) { if (app.dataset.screen === 'mock') mockAnswer(choiceBtn.dataset.choice); else answer(choiceBtn.dataset.choice); return; }
    const el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'INPUT') return;
    const act = el.dataset.act;
    if (act === 'reload') location.reload();
    else if (act === 'home') showHome();
    else if (act === 'start') startNewSet();
    else if (act === 'resume') resumeSet();
    else if (act === 'mock') startMock();
    else if (act === 'mockresume') resumeMock();
    else if (act === 'mockprev') mockGo(state.mock ? state.mock.index - 1 : -1);
    else if (act === 'mocknext') mockGo(state.mock ? state.mock.index + 1 : -1);
    else if (act === 'mockgo') mockGo(Number(el.dataset.i));
    else if (act === 'mocksubmit') submitMock('button');
    else if (act === 'mockquit') submitMock('quit');
    else if (act === 'mockreview') showMockReview(el.dataset.qid);
    else if (act === 'mockback') { if (state.mock) showMockResult(state.mock); else showHome(); }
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
      if (!res.ok) throw new Error('問題を読み込めませんでした（' + res.status + '）');
      state.questions = await res.json();
      state.qmap = new Map(state.questions.map(q => [q.id, q]));
    } catch (e) {
      render(`<h1>うまく起動できませんでした</h1><p>${esc(e.message)}</p><button class="btn primary" data-act="reload">もう一度</button>`, 'error');
      return;
    }
    // 閉じている間に模試の時間が切れていたら、その時点の回答で採点する
    const mock = await getActiveMock();
    if (mock && L.remainingMs(mock.deadline, Date.now()) === 0) { state.mock = mock; await submitMock('timeout'); }
    else await showHome();
    if ('serviceWorker' in navigator && !TEST_MODE) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  if (TEST_MODE) window.__a2 = { state, db, restoreFromText, buildFiles, submitMock };

  // 他のサイトに埋め込まれて操作されるのを防ぐ（確認用の画面だけは例外。別のデータベースを使う）
  if (window.top !== window.self && !TEST_MODE) {
    app.textContent = 'このアプリは埋め込み表示では使えません。';
    return;
  }
  init();
})();
