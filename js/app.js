// 画面の表示と操作
(function () {
  'use strict';

  const L = window.A2Logic;
  const params = new URLSearchParams(location.search);
  const TEST_MODE = params.has('db');
  const db = new window.A2DB(params.get('db') || 'shienshi-a2');
  const SET_SIZE = 10;
  const app = document.getElementById('app');

  const DEFAULT_SETTINGS = { examDate: '', targetRate: 0.6, dailyGoal: 10, outputLimit: L.OUTPUT_DEFAULT_LIMIT, outputMustOnly: 0 };
  const TARGET_CHOICES = [0.6, 0.7, 0.8, 0.9];
  const GOAL_CHOICES = [10, 20, 30, 50];
  // 午後ミニの出題範囲：0＝必と準、1＝必だけ
  const SCOPE_CHOICES = [0, 1];
  const SETTING_CHOICES = { targetRate: TARGET_CHOICES, dailyGoal: GOAL_CHOICES, outputLimit: L.OUTPUT_LIMIT_CHOICES, outputMustOnly: SCOPE_CHOICES };
  const WEEKDAYS = '日月火水木金土';
  const OUTPUT_DONE_TEXT = '今日のアウトプットは終わり。机で科目Bへ';
  const OUTPUT_TAG_MAX = 2;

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
    outputs: [],
    omap: new Map(),
    outputError: null,
    out: null,
    outDraft: null,
    cardMap: new Map(),
    cardError: null,
    // 段0（字句）
    lexItems: [],
    lexMap: new Map(),
    lexError: null,
    lex: null,
    lexDraft: null,
  };

  // ---------- 共通 ----------
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function sourceText(q) { return L.sourceShort(q.source); }

  // ---------- アプリ内の確認（confirm() はホーム画面から起動したiPhoneなどで出ないことがある） ----------
  let openConfirm = null;
  function closeConfirm(result) {
    if (!openConfirm) return;
    const c = openConfirm;
    openConfirm = null;
    c.el.remove();
    c.resolve(result);
  }
  function askConfirm(message, okLabel) {
    closeConfirm(false);
    return new Promise(resolve => {
      const back = document.createElement('div');
      back.className = 'dialog-back';
      back.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-msg">
        <p class="dialog-msg" id="dialog-msg">${esc(message)}</p>
        <div class="dialog-btns">
          <button class="btn secondary small" data-ans="no">いいえ</button>
          <button class="btn primary small" data-ans="yes">${esc(okLabel || 'はい')}</button>
        </div></div>`;
      back.addEventListener('click', e => {
        const b = e.target.closest('[data-ans]');
        if (b) closeConfirm(b.dataset.ans === 'yes');
      });
      back.addEventListener('keydown', e => { if (e.key === 'Escape') closeConfirm(false); });
      document.body.appendChild(back);
      openConfirm = { el: back, resolve };
      back.querySelector('[data-ans="no"]').focus();
    });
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
    // 画面が描き替わったら、開いている確認は「いいえ」として閉じる
    closeConfirm(false);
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
    const outLimit = await db.getMeta('outputLimit');
    const mustOnly = await db.getMeta('outputMustOnly');
    if (typeof exam === 'string') s.examDate = exam;
    if (TARGET_CHOICES.includes(target)) s.targetRate = target;
    // 保存済みの値はそのまま使う（初期値が変わっても上書きしない）
    if (GOAL_CHOICES.includes(goal)) s.dailyGoal = goal;
    if (L.OUTPUT_LIMIT_CHOICES.includes(outLimit)) s.outputLimit = outLimit;
    if (SCOPE_CHOICES.includes(mustOnly)) s.outputMustOnly = mustOnly;
    state.settings = s;
  }

  async function saveSetting(key, value) {
    await db.setMeta(key, value);
    state.settings[key] = value;
    toast('保存しました');
  }

  function segmented(key, choices, current, fmt) {
    return `<div class="seg ${choices.length === 3 ? 'seg-3' : choices.length === 2 ? 'seg-2' : ''}" role="group">${choices.map(v => `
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
        <p class="note">維持モード（模試の直近3回がすべて${L.PASS_SCORE}点以上）の間は、多くても1日10問にします。</p>
      </section>
      <section class="card">
        <h2 class="label">午後ミニの1日の上限</h2>
        ${segmented('outputLimit', L.OUTPUT_LIMIT_CHOICES, s.outputLimit, v => v + '問')}
        <p class="note">週${Math.round(L.OUTPUT_WEEK_SECONDS / 60)}分までで止まります（段0 字句の時間も含めます）。残りの時間は机で科目Bを。</p>
        <p class="note" data-id="lexnote">段0 字句はこの問題数には数えず、別に1日${L.LEX_DAILY}問までです。</p>
      </section>
      <section class="card" data-id="scope">
        <h2 class="label">午後ミニの出題範囲</h2>
        ${segmented('outputMustOnly', SCOPE_CHOICES, s.outputMustOnly, v => (v ? '必だけ' : '必と準'))}
        <p class="note">時間がない時期は「必だけ」に。新しい問題とおさらいを「必」の印の問題に絞ります（期限の来た復習は準も出ます）。</p>
      </section>
      <p class="note center">収録 ${state.questions.length}問　・　午後ミニ ${state.outputs.filter(q => q.status === 'active').length}問　・　段0 字句 ${state.lexItems.length}問</p>
      <p class="note center" data-id="credit">問題文の出典：IPA 情報処理安全確保支援士試験 午前Ⅱの過去問題。解説と午後ミニはこのアプリのオリジナルです。</p>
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

  // 連続学習日数には午後ミニの日も数える
  function streakOf(attempts, sets, today) {
    const mini = L.outputHistory(sets).map(h => ({ ts: h.ts }));
    return L.studyStreak(attempts.concat(mini), today);
  }

  function isMaintenance(sets) { return L.maintenanceMode(L.mockHistory(sets)); }

  // ホームの午後ミニ欄
  function outputBlock(sets, activeOut, today) {
    if (state.outputError) return `<p class="note" data-id="outputerror">午後ミニは今使えません（${esc(state.outputError)}）</p>`;
    const limit = state.settings.outputLimit;
    const hist = L.outputHistory(sets);
    const u = L.outputUsage(hist, today, limit);
    const usage = `<p class="note" data-id="outputusage">午後ミニ 今日 ${u.doneToday}/${limit}済　・　今週の午後ミニ ${Math.floor(u.weekSeconds / 60)}/${Math.round(L.OUTPUT_WEEK_SECONDS / 60)}分</p>`;
    if (u.remaining === 0) return `<p class="done-note" data-id="outputdone">${OUTPUT_DONE_TEXT}</p>${usage}`;
    if (activeOut) {
      return `<button class="btn secondary" data-act="outresume">午後ミニのつづき<small>${activeOut.index + 1}問目 / ${activeOut.qids.length}</small></button>${usage}`;
    }
    const n = L.planOutput(state.outputs, hist, today, u.remaining, { injectedToday: L.injectedOn(sets, today), mustOnly: state.settings.outputMustOnly === 1 }).ids.length;
    if (!n) return `<p class="note" data-id="outputnone">今日出せる午後ミニはありません（復習の日を待っています）。</p>${usage}`;
    return `<button class="btn secondary" data-act="outstart">午後ミニ ${n}問</button>${usage}`;
  }

  // ホームの段0（字句）欄。1日の件数は午後ミニとは別枠、週の時間は共有
  function lexBlock(sets, activeLex, today) {
    if (state.outputError) return '';
    if (state.lexError) return `<p class="note" data-id="lexerror">段0 字句は今使えません（${esc(state.lexError)}）</p>`;
    if (!state.lexItems.length) return '';
    const hist = L.outputHistory(sets);
    const u = L.lexUsage(hist, today);
    const usage = `<p class="note" data-id="lexusage">段0 字句 今日 ${u.doneToday}/${L.LEX_DAILY}問（週の時間は午後ミニと共有）</p>`;
    if (u.remaining === 0) {
      return `<p class="note" data-id="lexdone">${u.capped ? '今週の午後ミニの時間を使い切りました。段0もここまで。' : '段0は今日ここまで。'}</p>${usage}`;
    }
    if (activeLex) {
      return `<button class="btn secondary" data-act="lexresume">段0 字句のつづき<small>${activeLex.index + 1}問目 / ${activeLex.qids.length}</small></button>${usage}`;
    }
    const n = L.planLex(state.lexItems, hist, today, Math.min(L.LEX_SET_SIZE, u.remaining)).length;
    if (!n) return `<p class="note" data-id="lexnone">今日出せる段0はありません（復習の日を待っています）。</p>${usage}`;
    return `<button class="btn secondary" data-act="lexstart">段0 字句 ${n}問<small>用語の穴埋め　選択 → 記入</small></button>${usage}`;
  }

  // ホームの「午後ミニの段階」：対象分野ごとの段階と進み具合
  function stageRow(p) {
    const steps = [1, 2, 3].map(s => {
      const cls = p.desk || s < p.stage ? 'is-done' : s === p.stage ? 'is-cur' : '';
      return `<span class="stage-step ${cls}">${esc(L.STAGE_LABELS[s])}</span>`;
    }).join('');
    let detail;
    if (p.desk) detail = 'この分野は机へ（設問セット・本番形式で）';
    else if (p.stage === 1) detail = `卒業テーマ（必） ${p.themes.done}/${p.themes.need}　・　観点 ${percent(p.asks.rate)}（${p.asks.count}件）`;
    else if (p.stage === 2) detail = `確認つき○ ${p.judge.ok}/${p.judge.need}（直近${p.judge.count}問）　・　卒業（必） ${Math.min(p.judge.mastered, p.judge.needMastered)}/${p.judge.needMastered}問`;
    else detail = `事例 ${p.cases.count}/${p.cases.min}問　・　根拠 ${percent(p.cases.evidenceRate)}　・　確認つき○ ${p.cases.ok}/${p.cases.need}`;
    const notes = [];
    if (p.stalled) notes.push('足踏み中：本質の穴埋めを1問はさみます');
    if (p.penalty) notes.push('graderの判定が厳しめなので、基準を1問ふやしています');
    return `<div class="stage-row ${p.desk ? 'is-desk' : ''}" data-field="${esc(p.field)}">
      <div class="stage-line"><strong>${esc(p.label)}</strong><span class="stage-steps">${steps}</span></div>
      <p class="note stage-detail">${esc(detail)}</p>
      ${notes.map(t => `<p class="note stage-warn">${esc(t)}</p>`).join('')}
    </div>`;
  }

  function stageBlock(sets, today) {
    if (state.outputError || !state.outputs.length) return '';
    const hist = L.outputHistory(sets);
    const rows = L.STAGE_FIELDS.map(f => L.fieldProgress(f, state.outputs, hist, today));
    return `<section class="card list stage-card" data-id="stages">
      <h2 class="label stage-head">午後ミニの段階<small>本質 → 判別 → 事例</small></h2>
      ${rows.map(stageRow).join('')}
      ${state.cardMap.size ? '<button class="textbtn" data-act="cards">要項カードを読む（穴→手口→恒久対策）</button>' : ''}
    </section>`;
  }

  // ---------- 要項カード ----------
  function rankBadge(rank) { return `<span class="rank rank-${rank === '準' ? 'jun' : 'hitsu'}">${esc(rank)}</span>`; }

  // テーマの優先度：必の問題を含めば必
  function themeRank(theme) { return state.outputs.some(q => q.theme === theme && q.status === 'active' && L.rankOf(q) === '必') ? '必' : '準'; }

  function cardHtml(c, extra) {
    return `<div class="yoko" data-theme="${esc(c.theme)}">
      <p class="yoko-title">${rankBadge(themeRank(c.theme))}<strong>${esc(c.theme)}</strong>${extra || ''}</p>
      <dl class="yoko-rows">
        <dt>穴</dt><dd>${esc(c.hole)}</dd>
        <dt>手口</dt><dd>${esc(c.attack)}</dd>
        <dt>恒久対策</dt><dd>${esc(c.fix)}</dd>
      </dl>
    </div>`;
  }

  async function showCards() {
    const hist = L.outputHistory(await db.getAll('sets'));
    const lexProg = L.lexThemeProgress(state.lexItems, hist);
    const blocks = L.STAGE_FIELDS.map(f => {
      const cards = [...state.cardMap.values()].filter(c => c.field === f)
        .sort((a, b) => (themeRank(a.theme) === '準') - (themeRank(b.theme) === '準'));
      if (!cards.length) return '';
      return `<h2 class="label section">${esc(L.categoryLabel(f))}</h2>
        <div class="card list">${cards.map(c => {
          const qs = state.outputs.filter(q => q.theme === c.theme && q.status === 'active');
          const done = qs.filter(q => L.outputStatus(q.id, hist, '9999-12-31').state === 'mastered').length;
          const lp = lexProg.get(c.theme);
          return cardHtml(c, `<small class="yoko-prog">卒業 ${done}/${qs.length}問${lp ? `　段0 字句 ${lp.mastered}/${lp.total}` : ''}</small>`);
        }).join('')}</div>`;
    }).join('');
    render(`
      <div class="pagehead"><button class="back" data-act="home">← ホーム</button></div>
      ${pageHead('要項カード', '解く前に読む。穴 → 手口 → 恒久対策')}
      ${blocks}
    `, 'cards');
  }

  async function showHome() {
    const today = L.today();
    const [reviews, active, attempts, activeMock, activeOut, activeLex] = await Promise.all([db.getAll('review'), getActiveSet(), db.getAll('attempts'), getActiveMock(), getActiveOutput(), getActiveLex()]);
    const sets = await db.getAll('sets');
    const due = reviews.filter(r => r.due <= today && state.qmap.has(r.qid)).length;
    const s = state.settings;
    const maint = isMaintenance(sets);
    const goal = L.dailyGoalFor(s.dailyGoal, maint);
    const streak = streakOf(attempts, sets, today);
    const week = L.dailyCounts(attempts, today, 7);
    const todayCount = week[week.length - 1].count;
    const goalPct = Math.min(100, Math.round(todayCount / goal * 100));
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
          <button class="btn ${active ? 'secondary' : 'primary big-cta'}" data-act="start">${maint ? `A-2 維持 ${SET_SIZE}問` : `${SET_SIZE}問とく`}</button>
          ${maint ? `<p class="note" data-id="maintenance">維持モード：模試の直近3回がすべて${L.PASS_SCORE}点以上。A-2は1日${goal}問で保ち、残りの時間は科目Bへ。</p>` : ''}
          ${activeMock
            ? `<button class="btn secondary mock-cta" data-act="mockresume">模試のつづき<small>残り ${fmtRemain(L.remainingMs(activeMock.deadline, Date.now()))}</small></button>`
            : `<button class="btn secondary mock-cta" data-act="mock">模試（${L.MOCK_SIZE}問・${L.MOCK_MINUTES}分）</button>`}
          ${outputBlock(sets, activeOut, today)}
          ${lexBlock(sets, activeLex, today)}
          ${stageBlock(sets, today)}
          <div class="row-card ${due ? 'has-due' : ''}">
            <span>今日の復習</span><span class="num"><b data-id="due">${due}</b>問</span>
          </div>
          ${due ? '<p class="note">次のセットの最初に出ます。</p>' : ''}
        </div>

        <aside class="col-side">
          ${mockCard(sets)}
          <section class="card stat-card">
            <div class="stat-top"><h2 class="label">今日${maint ? '<small>維持モード</small>' : ''}</h2><span class="num"><b data-id="today">${todayCount}</b><small data-id="goal">/${goal}問</small></span></div>
            <div class="meter"><div class="meter-fill ${goalPct >= 100 ? 'done' : ''}" data-w="${goalPct}"></div></div>
            <p class="note">${goalPct >= 100 ? '今日のぶんは達成。' : `あと${goal - todayCount}問`}</p>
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
      const ok = await askConfirm(`途中のセット（${active.index}/${active.qids.length}問）を終えて、新しく始めますか？\n解いたぶんの記録は残ります。`, '新しく始める');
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
      const attemptId = await db.recordAnswer(attempt, set, reviewUpdate, finished);
      state.last = { q, choice, correct, finished, attemptId, note: { tags: [], memo: '' } };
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
      <p class="meta" data-id="source">${esc(L.sourceFull(q.source))}　<span class="mono">${esc(q.id)}</span></p>
    `;
  }

  // A-2で間違えたときの原因タグ（任意・1タップ）と一言メモ
  function attemptNoteBlock() {
    const last = state.last;
    if (!last || last.correct || last.attemptId === undefined) return '';
    const tags = last.note.tags;
    return `<section class="card notecard" data-id="attemptnote">
      <h2 class="label">間違えた原因<small>任意・${L.TAG_MAX_COUNT}つまで</small></h2>
      <div class="chips">${L.tagsFor('a2').map(t => `<button class="chip" data-act="atag" data-tag="${esc(t)}" aria-pressed="${tags.includes(t)}">${esc(t)}</button>`).join('')}</div>
      <input class="memo-input" type="text" maxlength="${L.MEMO_MAX}" data-act="amemo" value="${esc(last.note.memo)}" placeholder="一言メモ（${L.MEMO_MAX}字まで）" aria-label="一言メモ">
    </section>`;
  }

  async function saveAttemptNote(patch) {
    const last = state.last;
    if (!last || last.attemptId === undefined) return;
    Object.assign(last.note, patch);
    await db.patchAttempt(last.attemptId, a => L.applyAttemptNote(a, patch));
  }

  async function toggleAttemptTag(btn) {
    const last = state.last;
    if (!last || last.attemptId === undefined) return;
    const tag = btn.dataset.tag;
    let tags = last.note.tags.slice();
    if (tags.includes(tag)) tags = tags.filter(t => t !== tag);
    else if (tags.length >= L.TAG_MAX_COUNT) { toast(`原因は${L.TAG_MAX_COUNT}つまで`); return; }
    else tags.push(tag);
    try {
      await saveAttemptNote({ tags });
      app.querySelectorAll('[data-act=atag]').forEach(b => b.setAttribute('aria-pressed', String(tags.includes(b.dataset.tag))));
    } catch (e) { alert('保存できませんでした：' + e.message); }
  }

  // メモ欄の内容がまだ保存されていなければ保存する（「次へ」を押したときなど）
  async function flushAttemptMemo() {
    const input = app.querySelector('[data-act=amemo]');
    const last = state.last;
    if (!input || !last || last.attemptId === undefined) return;
    const memo = input.value.trim();
    if (memo === last.note.memo) return;
    try { await saveAttemptNote({ memo }); } catch (e) { alert('メモを保存できませんでした：' + e.message); }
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
      ${attemptNoteBlock()}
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
    const [attempts, sets] = await Promise.all([db.getAll('attempts'), db.getAll('sets')]);
    const todayCount = L.dailyCounts(attempts, today, 1)[0].count;
    const streak = streakOf(attempts, sets, today);
    const goal = L.dailyGoalFor(state.settings.dailyGoal, isMaintenance(sets));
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
    const causes = L.tagCounts(attempts, 'a2');
    const causeMax = Math.max(1, ...causes.map(c => c.count));
    const causeBlock = causes.some(c => c.count)
      ? `<section class="card" data-id="causes"><h2 class="label">間違いの原因<small>A-2・付けた分だけ</small></h2>
          ${causes.map(c => `<div class="cause"><span>${esc(c.tag)}</span><div class="meter"><div class="meter-fill" data-w="${Math.round(c.count / causeMax * 100)}"></div></div><span class="num"><b>${c.count}</b><small>件</small></span></div>`).join('')}
        </section>`
      : `<section class="card" data-id="causes"><h2 class="label">間違いの原因</h2><p class="note">間違えた問題の解説画面で原因を選ぶと、ここに件数が出ます。</p></section>`;
    render(`
      ${pageHead('成績', total ? `${total}問中 ${ok}問 正解` : 'まだ解いていません')}
      ${mockStats(mockSets)}
      ${causeBlock}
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
  function outputFlagBlock(sets) {
    const flagged = [...L.outputFlagged(L.outputHistory(sets))];
    if (!flagged.length) return '';
    return `<h2 class="label section">午後ミニ（あやしい印）</h2>
      <div class="card list" data-id="outputflags">${flagged.map(oid => {
        const q = state.omap.get(oid);
        return `<div class="listitem">
          <span class="li-src">${esc(oid)}${q ? '　' + esc(q.type) : ''}</span>
          <span class="li-text">${esc(q ? q.prompt : '（この問題はもうありません）')}</span>
          ${q ? `<span class="li-sub">模範：${esc(q.model)}</span>` : ''}
        </div>`;
      }).join('')}</div>
      <p class="note">次にその問題を解いて印を付けずに記録すると、一覧から外れます。</p>`;
  }

  async function showFlags() {
    const flags = (await db.getAll('flags')).sort((a, b) => (a.ts < b.ts ? 1 : -1));
    const outBlock = outputFlagBlock(await db.getAll('sets'));
    render(`
      ${pageHead('フラグ', '解説や模範解答があやしいと思った問題')}
      ${flags.length || outBlock ? '' : '<div class="card empty">まだありません。<br><span class="note">解説画面の「解説があやしい」や、午後ミニの「あやしい」で追加できます。</span></div>'}
      <div class="${flags.length ? 'card list' : ''}">
      ${flags.map(f => {
        const q = state.qmap.get(f.qid);
        return `<button class="listitem" data-act="flagdetail" data-qid="${esc(f.qid)}">
          <span class="li-src">${esc(q ? sourceText(q) : f.qid)}</span>
          <span class="li-text">${esc(q ? q.question.slice(0, 60) : '（この問題はもうありません）')}${q && q.question.length > 60 ? '…' : ''}</span>
        </button>`;
      }).join('')}
      </div>
      ${outBlock}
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
        tags: '間違えた原因のタグ（任意、最大3つ）', memo: '一言メモ（任意、60字まで）',
      },
      rows,
    };
    const backup = { format: 'shienshi-a2-backup', version: 1, exportedAt: now.toISOString(), data };
    // 午後ミニ：grader用（直近7日）と台帳用
    const hist = L.outputHistory(data.sets);
    const graderItems = L.pickForGrader(hist, L.addDays(L.today(now), -6), state.omap);
    const outRows = L.buildOutputRows(hist, state.omap, state.lexMap);
    const outJson = {
      format: L.OUTPUT_LOG_FORMAT,
      exportedAt: now.toISOString(),
      fields: {
        datetime: '答えた日時', kind: '種別（mini＝午後ミニ、lex＝段0 字句）', questionId: '問題ID', type: '問題の型（段0は「字句・型」）', basedOn: 'もとにした問題IDまたはトピック（段0はテーマ）',
        self: '自己採点（○△×。段0は自動採点）', tags: '原因タグ', seconds: 'かかった秒数', flagged: '「あやしい」印を付けたならtrue',
        field: '分野', stage: '段階（0字句・1本質・2判別・3事例）', mode: '本質の解き方（choice＝選択穴埋め、cloze＝穴埋め、bridge＝部品つき、blank＝白紙、他の型は空）。段0は choice＝選択、cloze＝記入（選択肢なし）',
        verified: '確認つき○（判定が○で観点・失点理由・根拠・絞り込み・並べ替えのタップがすべて正解）ならtrue', grader: 'graderの判定（○△×、未入力は空）',
        rank: '優先度（必・準）',
      },
      rows: outRows,
    };
    state.files = {
      hist,
      count: rows.length,
      outputCount: hist.length,
      graderCount: graderItems.length,
      grader: [new File([L.graderMarkdown(graderItems, state.omap)], `mini-grader-${stamp}.md`, { type: 'text/markdown' })],
      outputLog: [
        new File(['﻿' + L.outputToCSV(outRows)], `mini-log-${stamp}.csv`, { type: 'text/csv' }),
        new File([JSON.stringify(outJson, null, 2)], `mini-log-${stamp}.json`, { type: 'application/json' }),
      ],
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

  // grader の判定を入れる一覧（直近14日・新しい順）。同じ判定をもう一度押すと外す
  const GRADES = ['○', '△', '×'];
  function graderInputBlock(hist) {
    const since = L.addDays(L.today(), -(L.GRADER_INPUT_DAYS - 1));
    const list = L.graderInputs(hist, since);
    const body = list.length ? list.map(h => {
      const q = state.omap.get(h.oid);
      const answer = [...String(h.answer || '')];
      return `<div class="grade-row" data-id="graderow">
        <p class="grade-meta"><span class="mono">${esc(h.oid)}</span>　${esc(q ? q.type : '')}　${esc(L.fmtDateTime(h.ts).slice(5, 16))}　自己 <b>${esc(h.self)}</b>${q && L.verifiedOk(h, q) ? '　確認つき' : ''}</p>
        <p class="grade-answer">${esc(answer.slice(0, 40).join(''))}${answer.length > 40 ? '…' : ''}</p>
        <div class="grade-btns" role="group" aria-label="graderの判定">${GRADES.map(g => `<button class="grade-btn" data-act="grade" data-set="${esc(h.setId)}" data-ts="${esc(h.ts)}" data-g="${g}" aria-pressed="${h.grader === g}">${g}</button>`).join('')}</div>
      </div>`;
    }).join('') : '<p class="note grade-empty">直近の記録はありません。</p>';
    return `<h2 class="label section">graderの判定を入れる<small>直近${L.GRADER_INPUT_DAYS}日・${L.GRADER_INPUT_MAX}件まで</small></h2>
      <div class="card list" data-id="graderinput">${body}</div>
      <p class="note">自己採点より低い判定は進級に数えず、次の出題を3日後にします。同じ判定をもう一度押すと外れます。</p>`;
  }

  let gradeBusy = false;
  async function setGrader(el) {
    const { set: setId, ts, g } = el.dataset;
    if (gradeBusy || !GRADES.includes(g)) return;
    gradeBusy = true;
    try {
      const set = await db.get('sets', setId);
      const cur = set && set.kind === 'output' && Array.isArray(set.items) ? set.items.find(it => it.ts === ts) : null;
      if (!cur) return;
      const next = L.applyGrader(set, ts, cur.grader === g ? null : g);
      // 途中の午後ミニなら、画面が持っているセットにも反映する（後の保存で消えないように）
      if (state.out && state.out.id === setId) state.out.items = next.items;
      await db.put('sets', next);
      const y = window.scrollY;
      await showData();
      window.scrollTo(0, y);
    } catch (e) {
      alert('保存できませんでした：' + e.message);
    } finally { gradeBusy = false; }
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
      </div>
      <h2 class="label section">午後ミニ<small>${state.files.outputCount}件</small></h2>
      <div class="card list" data-id="outputdata">
        <div class="action">
          <div><h2 class="label">graderに見てもらう</h2><p class="note">直近7日の判定がまだの記録から、進級の根拠になる確認つき○を先に、△×を足して${L.GRADER_MAX}問までMarkdownで（${state.files.graderCount}問）。返ってきた判定は下の一覧で入れます。</p></div>
          <button class="btn primary small" data-act="exportgrader" ${state.files.graderCount ? '' : 'disabled'}>書き出す</button>
        </div>
        <div class="action">
          <div><h2 class="label">台帳に書き写す</h2><p class="note">午後ミニの全記録を1件1行のCSVとJSONで。</p></div>
          <button class="btn secondary small" data-act="exportminilog" ${state.files.outputCount ? '' : 'disabled'}>書き出す</button>
        </div>
      </div>
      ${graderInputBlock(state.files.hist)}
      <div class="card list">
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
    if (!skipConfirm && !(await askConfirm(`${when} のバックアップ（解答${n}件）で上書きします。いいですか？`, '上書きする'))) return false;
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
    return `合格圏まで：直近3回で${L.PASS_SCORE}点以上が ${r.hits}回`;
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
      <div class="meter"><div class="meter-fill ${sum.latest >= L.PASS_SCORE ? 'done' : ''}" data-w="${sum.latest}"></div><div class="target-mark" data-left="${L.PASS_SCORE}"></div></div>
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
        <div class="mock-line is-pass" data-h="${L.PASS_SCORE}"><span>${L.PASS_SCORE}</span></div>
        <div class="mock-line is-60" data-h="60"><span>60</span></div>
        ${recent.map(h => `<div class="mock-col"><span class="mock-n">${h.score}</span><div class="mock-bar ${h.score >= L.PASS_SCORE ? 'is-ready' : ''}" data-h="${h.score}"></div></div>`).join('')}
      </div>
      <p class="note">${esc(readinessText(r))}　（直近3回すべて${L.PASS_SCORE}点以上で合格圏・維持モード）</p>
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
    // 確認はアプリ内に出す。開いている間に時間切れになったら、時間切れの採点が画面を描き替えて確認は「いいえ」で閉じる
    if (reason === 'button') {
      const left = set.qids.filter(id => !(id in set.answers)).length;
      if (left && !(await askConfirm(`未回答が ${left}問あります。採点しますか？`, '採点する'))) return;
    }
    if (reason === 'quit' && !(await askConfirm('ここで採点して終わります。よいですか？\n途中でやめても、記録には残ります。', '採点して終わる'))) return;
    // 確認を待つ間に、時間切れなどで採点が済んでいたら何もしない（採点は一度だけ）
    if (mockSubmitting || set.status !== 'active' || (state.mock && state.mock.id === set.id && state.mock.status !== 'active')) return;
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

  // ---------- 午後ミニ ----------
  let outBusy = false;

  // 途中の午後ミニ。前日以前に始めたものは中断扱いにして、今日は選び直す
  async function getActiveOutput() {
    const id = await db.getMeta('activeOutputId');
    if (!id) return null;
    const set = await db.get('sets', id);
    if (!set || set.kind !== 'output' || set.status !== 'active' || !Array.isArray(set.qids) || !Array.isArray(set.items)) {
      await db.delete('meta', 'activeOutputId');
      return null;
    }
    if (L.staleOutputSet(set, L.today()) || set.index >= set.qids.length) {
      set.status = set.index >= set.qids.length ? 'done' : 'abandoned';
      set.endedAt = new Date().toISOString();
      await db.saveOutput(set, true);
      return null;
    }
    return set;
  }

  // 今日の件数・週の分数（このセットの未保存の変更も含める）
  async function currentOutputUsage(set) {
    const sets = (await db.getAll('sets')).filter(s => !set || s.id !== set.id);
    if (set) sets.push(set);
    return L.outputUsage(L.outputHistory(sets), L.today(), state.settings.outputLimit);
  }

  function basedOnLabel(q) {
    const src = state.qmap.get(q.basedOn);
    return src ? sourceText(src) + ' より' : q.basedOn;
  }

  async function startOutput() {
    if (outBusy || state.outputError) return;
    outBusy = true;
    try {
      const active = await getActiveOutput();
      if (active) { state.out = active; showOutputQuestion(); return; }
      const sets = await db.getAll('sets');
      const today = L.today();
      const hist = L.outputHistory(sets);
      const u = L.outputUsage(hist, today, state.settings.outputLimit);
      const plan = L.planOutput(state.outputs, hist, today, u.remaining, { injectedToday: L.injectedOn(sets, today), mustOnly: state.settings.outputMustOnly === 1 });
      if (!plan.ids.length) { showHome(); return; }
      const set = { id: 'O' + Date.now(), kind: 'output', qids: plan.ids, index: 0, results: [], items: [], startedAt: new Date().toISOString(), status: 'active' };
      // 停滞した分野への差し込み（その問題は穴埋めで出す）
      if (plan.inject) set.inject = plan.inject;
      await db.startOutput(set);
      state.out = set;
      showOutputQuestion();
    } catch (e) {
      alert('始められませんでした：' + e.message);
    } finally { outBusy = false; }
  }

  async function resumeOutput() {
    const set = await getActiveOutput();
    if (!set) { showHome(); return; }
    const u = await currentOutputUsage(set);
    if (u.remaining === 0) { showHome(); return; }
    state.out = set;
    showOutputQuestion();
  }

  function outputBar(set, shownIndex) {
    const dots = set.qids.map((id, i) => {
      const it = set.items[i];
      const cls = it ? (it.self === '○' ? 'ok' : it.self === '△' ? 'mid' : 'ng') : (i === shownIndex ? 'cur' : '');
      return `<span class="dot ${cls}"></span>`;
    }).join('');
    return `<div class="quizbar">
      <button class="iconbtn" data-act="home" aria-label="中断してホームへ"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="dots" aria-hidden="true">${dots}</div>
      <span class="count">${shownIndex + 1} / ${set.qids.length}</span>
    </div>`;
  }

  // 問題文。事例は本文を、絞り込みは事実を文ごとに番号つきで出す（根拠・絞り込みの段では押せる形で別に出す）
  // 断片つなぎの断片は、並べ替えの判定が済むまで正しい順で出さない（showOrder のときだけ出す）
  function outputPromptBlock(q, withCase, showOrder) {
    const lines = Array.isArray(q.case) ? q.case : Array.isArray(q.facts) ? q.facts : null;
    const caseList = withCase !== false && lines
      ? `<ol class="case-list">${lines.map(s => `<li>${esc(s)}</li>`).join('')}</ol>` : '';
    const order = showOrder && Array.isArray(q.fragments)
      ? `<p class="label">正しい順</p><ol class="case-list" data-id="orderlist">${q.fragments.map(s => `<li>${esc(s)}</li>`).join('')}</ol>` : '';
    return `<article class="qbody">
      <div class="qmeta"><span class="cat">${esc(q.type)}</span>${rankBadge(L.rankOf(q))}<span class="badge">午後ミニ</span><span class="src">${esc(basedOnLabel(q))}</span></div>
      ${caseList}${order}
      <div class="qtext">${esc(q.prompt)}</div>
      ${q.givenAnswer ? `<div class="given"><p class="label">直す対象</p><p>${esc(q.givenAnswer)}</p></div>` : ''}
    </article>`;
  }

  // 模範答案を要点ごとに色分けして出す
  function modelHtml(q) {
    return L.modelSegments(q.model, q.spans).map(s => (s.point === null ? esc(s.text) : `<mark class="seg-pt pt-${s.point}">${esc(s.text)}</mark>`)).join('');
  }

  async function showOutputQuestion() {
    const set = state.out;
    // 問題データから消えた／retired になった問題は飛ばす
    while (set.index < set.qids.length && !(state.omap.has(set.qids[set.index]) && state.omap.get(set.qids[set.index]).status === 'active')) {
      set.qids.splice(set.index, 1);
    }
    if (set.index >= set.qids.length) { await finishOutput(); return; }
    const q = state.omap.get(set.qids[set.index]);
    const hist = L.outputHistory(await db.getAll('sets'));
    const mode = L.outputMode(q, hist, set.inject === q.id);
    const firstTime = !hist.some(h => h.oid === q.id);
    // 初めてのテーマは、解く前に要項カードを読む
    const withCard = state.cardMap.has(q.theme) && !L.themeSeen(q.theme, hist, state.omap);
    state.outDraft = {
      oid: q.id, mode, steps: L.outputSteps(q, mode, firstTime, withCard), step: 0,
      asksChoices: L.asksChoices(q), asksPick: null, asksOk: null,
      causePick: null, causeOk: null, evidencePick: [], evidenceDone: false, evidenceOk: null,
      choiceOrder: mode === 'choice' ? L.shuffle([0, 1, 2, 3], Math.random) : [], choicePick: null, choiceOk: null,
      narrowPick: Array.isArray(q.candidates) ? q.candidates.map(() => null) : [], narrowDone: false, pickOk: null,
      orderShown: Array.isArray(q.fragments) ? L.orderShuffle(q.fragments.length) : [], orderPick: [], orderDone: false, orderOk: null,
      fills: [], answer: '', seconds: 0, hits: [], tags: [], flag: false,
    };
    timerStart();
    showOutputStep();
  }

  // 1問の各段（観点・失点理由・根拠・例・記述）
  function showOutputStep() {
    const set = state.out;
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q) return;
    const step = d.steps[d.step];
    let body = '';
    let cta = '';
    if (step === 'card') {
      const c = state.cardMap.get(q.theme);
      body = `<section class="card tapcard" data-id="card">
        <h2 class="label">はじめてのテーマ：要項を読む<small>穴 → 手口 → 恒久対策</small></h2>
        ${cardHtml(c)}
      </section>`;
      cta = '<button class="btn primary" data-act="outnext">読んだ。問題へ</button>';
    } else if (step === 'choice') {
      body = choiceBlock(q, d);
      cta = d.choicePick === null
        ? '<button class="btn primary" disabled>選んでください</button>'
        : '<button class="btn primary" data-act="outchoicecheck">答え合わせへ</button>';
    } else if (step === 'narrow') {
      body = narrowBlock(q, d);
      cta = d.narrowDone
        ? '<button class="btn primary" data-act="outnext">次へ</button>'
        : `<button class="btn primary" data-act="outnarrowdone" ${d.narrowPick.every(p => p !== null) ? '' : 'disabled'}>判定する</button>`;
    } else if (step === 'order') {
      body = orderBlock(q, d);
      cta = d.orderDone
        ? '<button class="btn primary" data-act="outnext">次へ</button>'
        : `<button class="btn primary" data-act="outorderdone" ${d.orderPick.length === q.fragments.length ? '' : 'disabled'}>判定する</button>`;
    } else if (step === 'asks') {
      const right = L.asksLabel(q.asks);
      body = `<section class="card tapcard" data-id="asks">
        <h2 class="label">この設問が求めている観点は？<small>押すとすぐ正誤が出ます</small></h2>
        <div class="taps">${d.asksChoices.map(c => {
          const cls = d.asksPick === null ? '' : c === d.asksPick ? (d.asksOk ? 'is-right' : 'is-wrong') : c === right ? 'is-answer' : '';
          return `<button class="tap ${cls}" data-act="outasks" data-val="${esc(c)}" ${d.asksPick === null ? '' : 'disabled'}>${esc(c)}</button>`;
        }).join('')}</div>
        ${d.asksPick === null ? '' : `<p class="tap-result ${d.asksOk ? 'is-ok' : 'is-ng'}" data-id="asksresult">${d.asksOk ? '正解' : `不正解　求めているのは「${esc(right)}」`}</p>`}
      </section>`;
      cta = `<button class="btn primary" data-act="outnext" ${d.asksPick === null ? 'disabled' : ''}>次へ</button>`;
    } else if (step === 'cause') {
      body = `<section class="card tapcard" data-id="cause">
        <h2 class="label">この答案の失点理由は？<small>押すとすぐ正誤が出ます</small></h2>
        <div class="chips">${L.tagsFor('output').map(t => {
          const cls = d.causePick === null ? '' : t === d.causePick ? (d.causeOk ? 'is-right' : 'is-wrong') : t === q.tagHint ? 'is-answer' : '';
          return `<button class="chip tapchip ${cls}" data-act="outcause" data-tag="${esc(t)}" ${d.causePick === null ? '' : 'disabled'}>${esc(t)}</button>`;
        }).join('')}</div>
        ${d.causePick === null ? '' : `<p class="tap-result ${d.causeOk ? 'is-ok' : 'is-ng'}" data-id="causeresult">${d.causeOk ? '正解' : `不正解　失点理由は「${esc(q.tagHint)}」`}</p>`}
      </section>`;
      cta = `<button class="btn primary" data-act="outnext" ${d.causePick === null ? 'disabled' : ''}>次へ</button>`;
    } else if (step === 'evidence') {
      const want = new Set(q.evidence);
      body = `<section class="card tapcard" data-id="evidence">
        <h2 class="label">答えの根拠になる文をすべて押す<small>押すとすぐ正誤が出ます</small></h2>
        <div class="case-taps">${q.case.map((s, i) => {
          const picked = d.evidencePick.includes(i);
          const cls = picked ? (want.has(i) ? 'is-right' : 'is-wrong') : d.evidenceDone && want.has(i) ? 'is-answer' : '';
          return `<button class="case-sent ${cls}" data-act="outev" data-i="${i}" aria-pressed="${picked}" ${d.evidenceDone ? 'disabled' : ''}><span class="case-no">${i + 1}</span>${esc(s)}</button>`;
        }).join('')}</div>
        ${d.evidenceDone ? `<p class="tap-result ${d.evidenceOk ? 'is-ok' : 'is-ng'}" data-id="evresult">${d.evidenceOk ? '正解' : `不正解　根拠は ${q.evidence.map(n => n + 1).join('・')} の文`}</p>` : ''}
      </section>`;
      cta = d.evidenceDone
        ? '<button class="btn primary" data-act="outnext">次へ</button>'
        : `<button class="btn primary" data-act="outevdone" ${d.evidencePick.length ? '' : 'disabled'}>根拠はこれで全部</button>`;
    } else if (step === 'example') {
      body = `<section class="card model worked" data-id="worked">
        <h2 class="label">はじめての問題：模範答案の組み立て</h2>
        <p class="answer-text">${modelHtml(q)}</p>
        <ol class="worked-points">${q.points.map((p, i) => `<li class="pt-mark pt-${i}">${esc(p)}</li>`).join('')}</ol>
        ${q.think ? `<p class="note">考え方：${esc(q.think)}</p>` : ''}
        <p class="note">色の部分が要点です。次は要点の部分を伏せた穴埋めで書きます。</p>
      </section>`;
      cta = '<button class="btn primary" data-act="outnext">穴埋めへ</button>';
    } else {
      body = writeBlock(q, d);
      cta = '<button class="btn primary" data-act="outcheck" disabled>答え合わせ</button>';
    }
    render(`
      ${outputBar(set, set.index)}
      ${outputPromptBlock(q, step !== 'evidence' && step !== 'narrow', step === 'write')}
      ${body}
      <div class="sticky-cta">${cta}</div>
    `, 'output');
    app.dataset.qid = q.id;
    app.dataset.step = step;
    if (step === 'write') updateWriteState();
  }

  // 選択穴埋め：模範答案の因果のつなぎ目を空欄にし、4択から選ぶ。選んだらすぐ正誤と各肢の理由を出す
  function choiceBlock(q, d) {
    const opts = L.choiceOptions(q);
    const parts = L.choiceParts(q);
    const picked = d.choicePick;
    const blank = picked === null ? '<span class="choice-blank">（　　　　）</span>'
      : `<mark class="choice-fill ${d.choiceOk ? 'is-right' : 'is-wrong'}">${esc(opts[picked])}</mark>`;
    const why = i => (i === 0 ? '' : q.choice.wrong[i - 1].why);
    return `<p class="mode-line" data-id="mode">解き方：<b>${esc(L.MODE_LABELS.choice)}</b></p>
      <section class="card tapcard" data-id="choice">
        <h2 class="label">空欄に入るのは？<small>因果のつなぎ目。押すとすぐ正誤が出ます</small></h2>
        <p class="answer-text">${esc(parts.before)}${blank}${esc(parts.after)}</p>
        <div class="choice-opts">${d.choiceOrder.map(i => {
          const cls = picked === null ? '' : i === picked ? (d.choiceOk ? 'is-right' : 'is-wrong') : i === 0 ? 'is-answer' : '';
          const off = i > 0 && q.choice.wrong[i - 1].off;
          return `<button class="tap choice-opt ${cls}" data-act="outchoice" data-i="${i}" ${picked === null ? '' : 'disabled'}>${esc(opts[i])}
            ${picked === null || i === 0 ? '' : `<small class="choice-why">${off ? '<b>正しいが問いに合わない：</b>' : ''}${esc(why(i))}</small>`}</button>`;
        }).join('')}</div>
        ${picked === null ? '' : `<p class="tap-result ${d.choiceOk ? 'is-ok' : 'is-ng'}" data-id="choiceresult">${d.choiceOk ? '正解' : `不正解　入るのは「${esc(opts[0])}」`}</p>`}
      </section>`;
  }

  // 絞り込み：候補ごとに「残す」か「消す根拠の事実」を選び、判定する
  function narrowBlock(q, d) {
    const facts = `<ol class="case-list" data-id="facts">${q.facts.map(s => `<li>${esc(s)}</li>`).join('')}</ol>`;
    const rows = q.candidates.map((c, r) => {
      const pick = d.narrowPick[r];
      const ok = d.narrowDone ? L.narrowRowOk(c, pick) : null;
      const btn = (val, label) => {
        const on = pick === val;
        const right = c.cut === null ? val === -1 : c.cut.includes(val);
        const cls = !d.narrowDone ? '' : on ? (ok ? 'is-right' : 'is-wrong') : right ? 'is-answer' : '';
        return `<button class="chip tapchip ${cls}" data-act="outnarrow" data-row="${r}" data-val="${val}" aria-pressed="${on}" ${d.narrowDone ? 'disabled' : ''}>${esc(label)}</button>`;
      };
      return `<div class="narrow-row ${ok === null ? '' : ok ? 'is-ok' : 'is-ng'}">
        <p class="narrow-cand">${esc(String.fromCharCode(65 + r))}　${esc(c.text)}</p>
        <div class="chips">${btn(-1, '残す')}${q.facts.map((_, i) => btn(i, '消す：事実' + (i + 1))).join('')}</div>
      </div>`;
    }).join('');
    return `<section class="card tapcard" data-id="narrow">
      <h2 class="label">候補を事実で削る<small>候補ごとに、残すか、消す根拠の事実を選ぶ</small></h2>
      ${facts}${rows}
      ${d.narrowDone ? `<p class="tap-result ${d.pickOk ? 'is-ok' : 'is-ng'}" data-id="narrowresult">${d.pickOk ? '正解' : '不正解　点線が正しい選択'}</p>` : ''}
    </section>`;
  }

  // 断片つなぎ：断片を起きた順に押す。判定前はやり直せる
  function orderBlock(q, d) {
    const posOf = i => d.orderPick.indexOf(i);
    return `<section class="card tapcard" data-id="order">
      <h2 class="label">断片を起きた順に押す<small>押した順に番号が付きます</small></h2>
      <div class="case-taps">${d.orderShown.map(i => {
        const p = posOf(i);
        const cls = !d.orderDone || p < 0 ? '' : p === i ? 'is-right' : 'is-wrong';
        return `<button class="case-sent ${cls}" data-act="outorder" data-i="${i}" aria-pressed="${p >= 0}" ${d.orderDone || p >= 0 ? 'disabled' : ''}><span class="case-no">${p >= 0 ? p + 1 : '・'}</span>${esc(q.fragments[i])}</button>`;
      }).join('')}</div>
      ${!d.orderDone && d.orderPick.length ? '<button class="textbtn" data-act="outorderreset">やり直す</button>' : ''}
      ${d.orderDone ? `<p class="tap-result ${d.orderOk ? 'is-ok' : 'is-ng'}" data-id="orderresult">${d.orderOk ? '正解' : '不正解　正しい順は次の段で出ます'}</p>` : ''}
    </section>`;
  }

  // 記述欄：白紙は textarea、穴埋めは要点の部分だけ入力欄、部品つきは要点の箇条書きを見ながら白紙で
  function writeBlock(q, d) {
    const head = d.mode ? `<p class="mode-line" data-id="mode">解き方：<b>${esc(L.MODE_LABELS[d.mode])}</b></p>` : '';
    if (d.mode === 'bridge') {
      return `${head}<section class="card parts" data-id="parts"><h2 class="label">部品<small>これをつないで書く</small></h2>
        <ul class="worked-points">${q.points.map((p, i) => `<li class="pt-mark pt-${i}">${esc(p)}</li>`).join('')}</ul></section>
        <textarea class="answer-input" data-act="outanswer" maxlength="${q.limit}" rows="4" aria-label="答案（${q.limit}字まで）" placeholder="${q.limit}字以内で書く">${esc(d.answer)}</textarea>
        <p class="counter" data-id="outcount">0/${q.limit}字</p>`;
    }
    if (d.mode === 'cloze') {
      const segs = L.modelSegments(q.model, q.spans);
      return `${head}<p class="cloze" data-id="cloze">${segs.map(s => (s.point === null ? esc(s.text)
        : `<input class="cloze-input pt-${s.point}" type="text" data-act="outfill" data-i="${s.point}" maxlength="${q.limit}" size="${Math.max(4, Math.min(14, L.charCount(s.text)))}" value="${esc(d.fills[s.point] || '')}" aria-label="要点${s.point + 1}" placeholder="要点${s.point + 1}">`)).join('')}</p>
        <p class="counter" data-id="outcount">0/${q.limit}字</p>`;
    }
    return `${head}<textarea class="answer-input" data-act="outanswer" maxlength="${q.limit}" rows="4" aria-label="答案（${q.limit}字まで）" placeholder="${q.limit}字以内で書く">${esc(d.answer)}</textarea>
      <p class="counter" data-id="outcount">0/${q.limit}字</p>`;
  }

  // 今の入力から答案を作る（穴埋めは模範答案の要点部分を入力で置き換えたもの）
  function currentAnswer(q, d) {
    if (d.mode === 'cloze') {
      const segs = L.modelSegments(q.model, q.spans);
      const filled = q.points.every((_, i) => String(d.fills[i] || '').trim() !== '');
      return { text: L.clozeAnswer(segs, d.fills), ready: filled };
    }
    const el = app.querySelector('[data-act=outanswer]');
    const text = el ? el.value.trim() : '';
    return { text, ready: text !== '' };
  }

  function updateWriteState() {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q) return;
    const a = currentAnswer(q, d);
    const n = L.charCount(a.text);
    const c = app.querySelector('[data-id=outcount]');
    if (c) { c.textContent = `${n}/${q.limit}字`; c.classList.toggle('is-over', n > q.limit); }
    const b = app.querySelector('[data-act=outcheck]');
    if (b) b.disabled = !a.ready || n > q.limit;
  }

  function onOutputInput(el) {
    const d = state.outDraft;
    if (!d) return;
    if (el.dataset.act === 'outfill') {
      const i = Number(el.dataset.i);
      if (Number.isInteger(i) && i >= 0 && i < 3) d.fills[i] = el.value;
    } else d.answer = el.value;
    updateWriteState();
  }

  // 観点・失点理由のタップ（1回だけ）
  function outputAsks(val) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'asks' || d.asksPick !== null || !d.asksChoices.includes(val)) return;
    d.asksPick = val;
    d.asksOk = val === L.asksLabel(q.asks);
    showOutputStep();
  }

  function outputCause(tag) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'cause' || d.causePick !== null || !L.tagsFor('output').includes(tag)) return;
    d.causePick = tag;
    d.causeOk = L.causeCorrect(q, tag);
    showOutputStep();
  }

  // 根拠の文のタップ。押した文はすぐ正誤を出し、取り消せない
  function outputEvidence(i) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'evidence' || d.evidenceDone || !(Number.isInteger(i) && i >= 0 && i < q.case.length) || d.evidencePick.includes(i)) return;
    const y = window.scrollY;
    d.evidencePick = d.evidencePick.concat(i).sort((a, b) => a - b);
    showOutputStep();
    window.scrollTo(0, y);
  }

  function outputEvidenceDone() {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'evidence' || d.evidenceDone || !d.evidencePick.length) return;
    d.evidenceDone = true;
    d.evidenceOk = L.evidenceCorrect(q, d.evidencePick);
    const y = window.scrollY;
    showOutputStep();
    window.scrollTo(0, y);
  }

  // 今の段のまま描き直す（スクロール位置は保つ）
  function redrawStep() { const y = window.scrollY; showOutputStep(); window.scrollTo(0, y); }

  // 選択穴埋め（1回だけ）。i は選択肢の番号（0が正解）
  function outputChoice(i) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'choice' || d.choicePick !== null || !(Number.isInteger(i) && i >= 0 && i <= 3)) return;
    d.choicePick = i;
    d.choiceOk = i === 0;
    redrawStep();
  }

  // 選択穴埋めの答え合わせ：選んだ肢を入れた模範答案を答案とし、正解なら要点すべて
  function outputChoiceCheck() {
    const set = state.out;
    const d = state.outDraft;
    const q = set && d && state.omap.get(d.oid);
    if (!q || d.oid !== set.qids[set.index] || d.steps[d.step] !== 'choice' || d.choicePick === null) return;
    d.answer = L.choiceAnswer(q, d.choicePick);
    d.hits = d.choiceOk ? q.points.map((_, i) => i) : [];
    d.seconds = timerStop();
    d.checked = true;
    showOutputCheck();
  }

  function outputNarrow(row, val) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'narrow' || d.narrowDone) return;
    if (!(Number.isInteger(row) && row >= 0 && row < q.candidates.length && Number.isInteger(val) && val >= -1 && val < q.facts.length)) return;
    d.narrowPick[row] = d.narrowPick[row] === val ? null : val;
    redrawStep();
  }

  function outputNarrowDone() {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'narrow' || d.narrowDone || d.narrowPick.some(p => p === null)) return;
    d.narrowDone = true;
    d.pickOk = L.narrowCorrect(q, d.narrowPick);
    redrawStep();
  }

  function outputOrder(i) {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'order' || d.orderDone || !(Number.isInteger(i) && i >= 0 && i < q.fragments.length) || d.orderPick.includes(i)) return;
    d.orderPick = d.orderPick.concat(i);
    redrawStep();
  }

  function outputOrderReset() {
    const d = state.outDraft;
    if (!d || d.steps[d.step] !== 'order' || d.orderDone) return;
    d.orderPick = [];
    redrawStep();
  }

  function outputOrderDone() {
    const d = state.outDraft;
    const q = d && state.omap.get(d.oid);
    if (!q || d.steps[d.step] !== 'order' || d.orderDone || d.orderPick.length !== q.fragments.length) return;
    d.orderDone = true;
    d.orderOk = L.orderCorrect(q, d.orderPick);
    redrawStep();
  }

  function outputNext() {
    const d = state.outDraft;
    if (!d || d.step >= d.steps.length - 1) return;
    const step = d.steps[d.step];
    if ((step === 'asks' && d.asksPick === null) || (step === 'cause' && d.causePick === null) || (step === 'evidence' && !d.evidenceDone)
      || (step === 'narrow' && !d.narrowDone) || (step === 'order' && !d.orderDone)) return;
    d.step++;
    showOutputStep();
  }

  function outputCheck() {
    const set = state.out;
    const d = state.outDraft;
    const q = set && d && state.omap.get(d.oid);
    if (!q || d.oid !== set.qids[set.index] || d.steps[d.step] !== 'write') return;
    const a = currentAnswer(q, d);
    // 答えの入力は必須。字数制限を超えたものは受け付けない
    if (!a.ready || !a.text || L.charCount(a.text) > q.limit) return;
    d.answer = a.text;
    d.seconds = timerStop();
    d.checked = true;
    showOutputCheck();
  }

  // 答え合わせ画面の「タップの結果」
  function tapSummary(q, d) {
    const rows = [];
    const mark = ok => `<b class="${ok ? 'okc' : 'ngc'}">${ok ? '○' : '×'}</b>`;
    rows.push(`<li>${mark(d.asksOk)} 観点：${esc(d.asksPick)}${d.asksOk ? '' : `（正しくは ${esc(L.asksLabel(q.asks))}）`}</li>`);
    if (q.type === '誤答添削') rows.push(`<li>${mark(d.causeOk)} 失点理由：${esc(d.causePick)}${d.causeOk ? '' : `（正しくは ${esc(q.tagHint)}）`}</li>`);
    if (q.type === '事例') {
      const nums = a => a.map(n => n + 1).join('・');
      rows.push(`<li>${mark(d.evidenceOk)} 根拠：選んだ文 ${nums(d.evidencePick)}${d.evidenceOk ? '' : `（正しくは ${nums(q.evidence)}）`}</li>`);
    }
    if (q.type === '絞り込み') rows.push(`<li>${mark(d.pickOk)} 絞り込み：残すのは「${esc(q.candidates.find(c => c.cut === null).text)}」</li>`);
    if (q.type === '断片つなぎ') rows.push(`<li>${mark(d.orderOk)} 並べ替え：選んだ順 ${d.orderPick.map(n => n + 1).join('→')}</li>`);
    if (d.mode === 'choice') rows.push(`<li>${mark(d.choiceOk)} 選択：${esc(L.choiceOptions(q)[d.choicePick])}</li>`);
    if (d.mode) rows.push(`<li>解き方：${esc(L.MODE_LABELS[d.mode])}</li>`);
    return `<section class="card tapsum" data-id="tapsum"><h2 class="label">タップの結果</h2><ul class="tap-list">${rows.join('')}</ul></section>`;
  }

  function showOutputCheck() {
    const set = state.out;
    const d = state.outDraft;
    const q = state.omap.get(d.oid);
    const auto = d.mode === 'choice';
    const self = draftGrade(q, d);
    const card = state.cardMap.get(q.theme);
    render(`
      ${outputBar(set, set.index)}
      ${outputPromptBlock(q, true, true)}
      ${tapSummary(q, d)}
      <section class="card"><h2 class="label">自分の答案<small>${L.charCount(d.answer)}/${q.limit}字</small></h2><p class="answer-text">${esc(d.answer)}</p></section>
      <section class="card model"><h2 class="label">模範解答<small>色の部分が要点</small></h2><p class="answer-text" data-id="model">${modelHtml(q)}</p>
        ${q.think ? `<p class="note">考え方：${esc(q.think)}</p>` : ''}</section>
      ${card ? `<details class="card yoko-peek" data-id="cardpeek"><summary>要項を見る（${esc(q.theme)}）</summary>${cardHtml(card)}</details>` : ''}
      ${auto ? `<p class="note" data-id="autograde">選択穴埋めは自動で採点します（正解なら○、違えば×）。次は選択肢なしの穴埋めに進みます。</p>`
        : `<h2 class="label section">書けた要点を押す</h2>
      <div class="points">${q.points.map((p, i) => `<button class="point pt-mark pt-${i}" data-act="outhit" data-i="${i}" aria-pressed="${d.hits.includes(i)}">${esc(p)}</button>`).join('')}</div>`}
      <p class="self-grade is-${self === '○' ? 'ok' : self === '△' ? 'mid' : 'ng'}" data-id="self">${auto ? '採点' : '自己採点'} <b>${self}</b></p>
      ${self === '○' ? '' : `<section class="card notecard" data-id="outtags">
        <h2 class="label">原因<small>任意・${OUTPUT_TAG_MAX}つまで</small></h2>
        <div class="chips">${L.tagsFor('output').map(t => `<button class="chip ${q.tagHint === t ? 'is-hint' : ''}" data-act="outtag" data-tag="${esc(t)}" aria-pressed="${d.tags.includes(t)}">${esc(t)}</button>`).join('')}</div>
        ${q.tagHint ? `<p class="note">この問題でよくある原因：${esc(q.tagHint)}</p>` : ''}
      </section>`}
      <button class="flagbtn" data-act="outflag" aria-pressed="${d.flag}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4h10l-2 4 2 4H6"/></svg>${d.flag ? 'あやしい印をつけています' : '模範解答があやしい'}</button>
      <div class="sticky-cta"><button class="btn primary" data-act="outrecord">記録して次へ</button></div>
    `, 'outputcheck');
    app.dataset.qid = q.id;
  }

  // 要点・タグ・印の切り替え。描き直してもスクロール位置は保つ
  function updateOutputDraft(fn) {
    if (!state.outDraft) return;
    const y = window.scrollY;
    fn(state.outDraft);
    showOutputCheck();
    window.scrollTo(0, y);
  }

  // 選択穴埋めは自動採点、それ以外は書けた要点の数から
  function draftGrade(q, d) {
    if (d.mode === 'choice') return d.choiceOk ? '○' : '×';
    return L.selfGrade(d.hits.length, q.points.length);
  }

  function toggleOutputHit(i) {
    if (!state.outDraft || state.outDraft.mode === 'choice') return;
    updateOutputDraft(d => {
      d.hits = d.hits.includes(i) ? d.hits.filter(h => h !== i) : d.hits.concat(i).sort((a, b) => a - b);
      const q = state.omap.get(d.oid);
      if (L.selfGrade(d.hits.length, q.points.length) === '○') d.tags = [];
    });
  }

  function toggleOutputTag(tag) {
    const d = state.outDraft;
    if (!d || !L.tagsFor('output').includes(tag)) return;
    if (!d.tags.includes(tag) && d.tags.length >= OUTPUT_TAG_MAX) { toast(`原因は${OUTPUT_TAG_MAX}つまで`); return; }
    updateOutputDraft(x => { x.tags = x.tags.includes(tag) ? x.tags.filter(t => t !== tag) : x.tags.concat(tag); });
  }

  async function outputRecord() {
    const set = state.out;
    const d = state.outDraft;
    if (outBusy || !set || !d || !d.checked || set.status !== 'active') return;
    outBusy = true;
    try {
      const q = state.omap.get(d.oid);
      const self = draftGrade(q, d);
      const item = { oid: d.oid, answer: d.answer, hits: d.hits.slice(), self, tags: self === '○' ? [] : d.tags.slice(0, OUTPUT_TAG_MAX), seconds: d.seconds, ts: new Date().toISOString() };
      if (d.flag) item.flag = true;
      // 段階化の項目：解き方（本質だけ）とタップの正誤
      if (d.mode) item.mode = d.mode;
      if (typeof d.asksOk === 'boolean') item.asksOk = d.asksOk;
      if (q.type === '誤答添削' && typeof d.causeOk === 'boolean') item.causeOk = d.causeOk;
      if (q.type === '事例' && typeof d.evidenceOk === 'boolean') { item.evidencePick = d.evidencePick.slice(); item.evidenceOk = d.evidenceOk; }
      // 重問式の項目：選択穴埋め・絞り込み・並べ替えの選択と正誤
      if (d.mode === 'choice' && typeof d.choiceOk === 'boolean') { item.choicePick = d.choicePick; item.choiceOk = d.choiceOk; }
      if (q.type === '絞り込み' && typeof d.pickOk === 'boolean') { item.narrowPick = d.narrowPick.slice(); item.pickOk = d.pickOk; }
      if (q.type === '断片つなぎ' && typeof d.orderOk === 'boolean') { item.orderPick = d.orderPick.slice(); item.orderOk = d.orderOk; }
      set.items.push(item);
      set.index++;
      const u = await currentOutputUsage(set);
      const finished = set.index >= set.qids.length || u.remaining === 0;
      if (finished) { set.status = 'done'; set.endedAt = item.ts; }
      await db.saveOutput(set, finished);
      state.outDraft = null;
      if (finished) await showOutputResult(); else await showOutputQuestion();
    } catch (e) {
      alert('保存できませんでした：' + e.message);
      showHome();
    } finally { outBusy = false; }
  }

  async function finishOutput() {
    const set = state.out;
    set.status = 'done';
    set.endedAt = new Date().toISOString();
    await db.saveOutput(set, true);
    await showOutputResult();
  }

  async function showOutputResult() {
    const set = state.out;
    const u = await currentOutputUsage(null);
    const [attempts, sets] = await Promise.all([db.getAll('attempts'), db.getAll('sets')]);
    const streak = streakOf(attempts, sets, L.today());
    const counts = { '○': 0, '△': 0, '×': 0 };
    set.items.forEach(it => { counts[it.self]++; });
    render(`
      <section class="result-hero">
        <p class="label">午後ミニの結果</p>
        <p class="out-score" data-id="outscore"><span class="okc">○${counts['○']}</span>　<span class="midc">△${counts['△']}</span>　<span class="ngc">×${counts['×']}</span></p>
        ${u.remaining === 0 ? `<p class="done-note" data-id="outputdone">${OUTPUT_DONE_TEXT}</p>` : ''}
      </section>
      <div class="pair">
        <div class="mini"><span class="label">今日の午後ミニ</span><span class="num"><b>${u.doneToday}</b><small>/${state.settings.outputLimit}問</small></span></div>
        <div class="mini"><span class="label">連続</span><span class="num"><b>${streak.days}</b><small>日</small></span></div>
      </div>
      <ol class="result-list">
        ${set.items.map(it => {
          const q = state.omap.get(it.oid);
          const cls = it.self === '○' ? 'okc' : it.self === '△' ? 'midc' : 'ngc';
          const taps = [];
          if (it.asksOk === false) taps.push('観点×');
          if (it.causeOk === false) taps.push('失点理由×');
          if (it.evidenceOk === false) taps.push('根拠×');
          if (it.pickOk === false) taps.push('絞り込み×');
          if (it.orderOk === false) taps.push('並べ替え×');
          if (it.mode) taps.push(L.MODE_LABELS[it.mode] || it.mode);
          if (q && L.verifiedOk(it, q)) taps.push('確認つき○');
          return `<li><span class="mark ${cls}">${esc(it.self)}</span><span class="rl-cat">${esc(q ? q.type : '')}</span><span class="rl-src">${esc(it.oid)}${it.tags.length ? '　' + esc(it.tags.join('・')) : ''}${taps.length ? '　' + esc(taps.join('・')) : ''}</span></li>`;
        }).join('')}
      </ol>
      <button class="btn primary" data-act="home">ホームへ</button>
    `, 'outputresult');
  }

  // ---------- 段0：字句 ----------
  let lexBusy = false;

  // 途中の段0。前日以前に始めたものは中断扱いにする
  async function getActiveLex() {
    const id = await db.getMeta('activeLexId');
    if (!id) return null;
    const set = await db.get('sets', id);
    if (!set || set.kind !== 'output' || set.status !== 'active' || !Array.isArray(set.qids) || !Array.isArray(set.items) || !set.qids.every(L.isLexId)) {
      await db.delete('meta', 'activeLexId');
      return null;
    }
    if (L.staleOutputSet(set, L.today()) || set.index >= set.qids.length) {
      set.status = set.index >= set.qids.length ? 'done' : 'abandoned';
      set.endedAt = new Date().toISOString();
      await db.saveLex(set, true);
      return null;
    }
    return set;
  }

  async function currentLexUsage(set) {
    const sets = (await db.getAll('sets')).filter(s => !set || s.id !== set.id);
    if (set) sets.push(set);
    return L.lexUsage(L.outputHistory(sets), L.today());
  }

  async function startLex() {
    if (lexBusy || !state.lexItems.length) return;
    lexBusy = true;
    try {
      const active = await getActiveLex();
      if (active) { state.lex = active; await showLexQuestion(); return; }
      const today = L.today();
      const hist = L.outputHistory(await db.getAll('sets'));
      const u = L.lexUsage(hist, today);
      const ids = L.planLex(state.lexItems, hist, today, Math.min(L.LEX_SET_SIZE, u.remaining));
      if (!ids.length) { showHome(); return; }
      const set = { id: 'X' + Date.now(), kind: 'output', qids: ids, index: 0, results: [], items: [], startedAt: new Date().toISOString(), status: 'active' };
      await db.startLex(set);
      state.lex = set;
      await showLexQuestion();
    } catch (e) {
      alert('始められませんでした：' + e.message);
    } finally { lexBusy = false; }
  }

  async function resumeLex() {
    const set = await getActiveLex();
    if (!set) { showHome(); return; }
    if ((await currentLexUsage(set)).remaining === 0) { showHome(); return; }
    state.lex = set;
    await showLexQuestion();
  }

  async function showLexQuestion() {
    const set = state.lex;
    // 問題データから消えた問題は飛ばす
    while (set.index < set.qids.length && !state.lexMap.has(set.qids[set.index])) set.qids.splice(set.index, 1);
    if (set.index >= set.qids.length) { await finishLex(); return; }
    const x = state.lexMap.get(set.qids[set.index]);
    const hist = L.outputHistory(await db.getAll('sets'));
    const mode = L.lexMode(x, hist);
    state.lexDraft = {
      id: x.id, mode, order: mode === 'choice' ? L.shuffle([0, 1, 2, 3], Math.random) : [],
      pick: null, fills: [], checked: false, hits: [], self: null, override: false, seconds: 0,
    };
    timerStart();
    showLexStep();
  }

  // 空欄のある1文。空欄は【①】の番号つきの囲みで出す（記入では囲みの中に入力欄、答えた後は語と○×）
  function lexSentence(x, d) {
    const opts = L.lexOptions(x);
    return L.lexSegments(x.text).map(s => {
      if (s.blank === null) return esc(s.text);
      const no = `<span class="lex-no">【${L.LEX_MARKS[s.blank]}】</span>`;
      if (!d.checked) {
        if (d.mode === 'cloze') {
          return `<span class="lex-blank is-input">${no}<input class="lex-input" type="text" data-act="lexfill" data-i="${s.blank}" maxlength="30" value="${esc(d.fills[s.blank] || '')}" aria-label="空欄${L.LEX_MARKS[s.blank]}に入る語" autocomplete="off" autocapitalize="off" spellcheck="false"></span>`;
        }
        return `<span class="lex-blank" role="img" aria-label="空欄${L.LEX_MARKS[s.blank]}">${no}<span class="lex-gap"></span></span>`;
      }
      const word = d.mode === 'choice' ? opts[d.pick][s.blank] : String(d.fills[s.blank] || '').trim();
      // 選択で×のときも、空欄ごとに合っているかを見せる（対比の片方だけ違う、を見つける）
      const ok = d.override || L.lexTermOk(x.blanks[s.blank], word);
      return `<span class="lex-blank ${ok ? 'is-right' : 'is-wrong'}">${no}${esc(word || '（空欄）')}<b class="lex-mark">${ok ? '○' : '×'}</b></span>`;
    }).join('');
  }

  // 正誤どちらでも出す：正しい語・解説・隣の概念との違い
  function lexExplain(x, d) {
    const right = L.lexOptionLabel(L.lexOptions(x)[0]);
    const cls = d.self === '○' ? 'is-ok' : d.self === '△' ? 'is-mid' : 'is-ng';
    const head = d.self === '○' ? '正解' : d.self === '△' ? '一部正解' : '不正解';
    const card = state.cardMap.get(x.theme);
    return `<section class="card lex-explain" data-id="lexexplain">
        <p class="tap-result ${cls}" data-id="lexresult">${head}　正しくは「${esc(right)}」</p>
        <p class="lex-text">${esc(x.explain)}</p>
        <p class="lex-neighbor" data-id="lexneighbor"><b>隣との違い</b>${esc(x.neighbor)}</p>
        ${d.mode === 'cloze' && d.self !== '○' ? '<button class="textbtn" data-act="lexok">表記ゆれ・言い換えなので正解にする</button>' : ''}
        ${d.override ? '<p class="note" data-id="lexoverride">表記ゆれとして正解にしました。</p>' : ''}
      </section>
      ${card ? `<details class="card yoko-peek" data-id="cardpeek"><summary>要項を見る（${esc(x.theme)}）</summary>${cardHtml(card)}</details>` : ''}`;
  }

  function lexChoices(x, d) {
    const opts = L.lexOptions(x);
    return `<div class="choice-opts" data-id="lexopts">${d.order.map(i => {
      const cls = d.pick === null ? '' : i === d.pick ? (i === 0 ? 'is-right' : 'is-wrong') : i === 0 ? 'is-answer' : '';
      const why = d.pick === null || i === 0 ? '' : `<small class="choice-why">${esc(x.wrong[i - 1].why)}</small>`;
      return `<button class="tap choice-opt ${cls}" data-act="lexpick" data-i="${i}" ${d.pick === null ? '' : 'disabled'}>${esc(L.lexOptionLabel(opts[i]))}${why}</button>`;
    }).join('')}</div>`;
  }

  function showLexStep() {
    const set = state.lex;
    const d = state.lexDraft;
    const x = d && state.lexMap.get(d.id);
    if (!x) return;
    const isLog = x.kind === 'ログ';
    const context = Array.isArray(x.context)
      ? `<ol class="case-list ${isLog ? 'lex-log' : ''}" data-id="lexcontext">${x.context.map(s => `<li>${esc(s)}</li>`).join('')}</ol>` : '';
    let cta;
    if (d.checked) cta = '<button class="btn primary" data-act="lexnext">記録して次へ</button>';
    else if (d.mode === 'choice') cta = '<button class="btn primary" disabled>選んでください</button>';
    else cta = '<button class="btn primary" data-act="lexcheck" disabled>答え合わせ</button>';
    render(`
      ${outputBar(set, set.index)}
      <article class="qbody">
        <div class="qmeta"><span class="cat">段0 字句・${esc(x.kind)}</span><span class="badge">${esc(x.theme)}</span></div>
        ${context}
        <p class="qtext lex-sentence" data-id="lexsentence">${lexSentence(x, d)}</p>
      </article>
      <p class="mode-line" data-id="mode">解き方：<b>${esc(L.LEX_MODE_LABELS[d.mode])}</b>${d.mode === 'cloze' ? '（選択肢なし。囲みの中に書く）' : '（空欄に入る語を選ぶ）'}</p>
      ${d.mode === 'choice' ? lexChoices(x, d) : ''}
      ${d.checked ? lexExplain(x, d) : ''}
      <div class="sticky-cta">${cta}</div>
    `, 'lex');
    app.dataset.qid = x.id;
    if (!d.checked && d.mode === 'cloze') updateLexState();
  }

  function lexReady(x, d) { return x.blanks.every((_, i) => String(d.fills[i] || '').trim() !== ''); }

  function updateLexState() {
    const d = state.lexDraft;
    const x = d && state.lexMap.get(d.id);
    const b = app.querySelector('[data-act=lexcheck]');
    if (x && b) b.disabled = !lexReady(x, d);
  }

  function onLexInput(el) {
    const d = state.lexDraft;
    if (!d || d.checked) return;
    const i = Number(el.dataset.i);
    if (Number.isInteger(i) && i >= 0 && i < 2) d.fills[i] = el.value;
    updateLexState();
  }

  // 選択（1回だけ）。押したらすぐ正誤と解説
  function lexPick(i) {
    const d = state.lexDraft;
    const x = d && state.lexMap.get(d.id);
    if (!x || d.mode !== 'choice' || d.checked || !(Number.isInteger(i) && i >= 0 && i <= 3)) return;
    d.pick = i;
    d.self = i === 0 ? '○' : '×';
    d.hits = i === 0 ? x.blanks.map((_, k) => k) : [];
    d.seconds = timerStop();
    d.checked = true;
    const y = window.scrollY;
    showLexStep();
    window.scrollTo(0, y);
  }

  function lexCheck() {
    const d = state.lexDraft;
    const x = d && state.lexMap.get(d.id);
    if (!x || d.mode !== 'cloze' || d.checked || !lexReady(x, d)) return;
    const g = L.lexGrade(x, d.fills);
    d.hits = g.hits;
    d.self = g.self;
    d.seconds = timerStop();
    d.checked = true;
    const y = window.scrollY;
    showLexStep();
    window.scrollTo(0, y);
  }

  // 記入で表記ゆれ・言い換えが×になったときの自己申告
  function lexOverride() {
    const d = state.lexDraft;
    const x = d && state.lexMap.get(d.id);
    if (!x || d.mode !== 'cloze' || !d.checked || d.self === '○') return;
    d.self = '○';
    d.hits = x.blanks.map((_, k) => k);
    d.override = true;
    const y = window.scrollY;
    showLexStep();
    window.scrollTo(0, y);
  }

  async function lexRecord() {
    const set = state.lex;
    const d = state.lexDraft;
    if (lexBusy || !set || !d || !d.checked || set.status !== 'active' || d.id !== set.qids[set.index]) return;
    lexBusy = true;
    try {
      const x = state.lexMap.get(d.id);
      const words = d.mode === 'choice' ? L.lexOptions(x)[d.pick] : d.fills;
      // 午後ミニと同じ形の記録（mode は choice＝選択／cloze＝記入）
      const item = { oid: d.id, answer: L.lexAnswerText(x, words), hits: d.hits.slice(), self: d.self, tags: [], seconds: d.seconds, ts: new Date().toISOString(), mode: d.mode };
      if (d.mode === 'choice') { item.choicePick = d.pick; item.choiceOk = d.pick === 0; }
      set.items.push(item);
      set.index++;
      const u = await currentLexUsage(set);
      const finished = set.index >= set.qids.length || u.remaining === 0;
      if (finished) { set.status = 'done'; set.endedAt = item.ts; }
      await db.saveLex(set, finished);
      state.lexDraft = null;
      if (finished) await showLexResult(); else await showLexQuestion();
    } catch (e) {
      alert('保存できませんでした：' + e.message);
      showHome();
    } finally { lexBusy = false; }
  }

  async function finishLex() {
    const set = state.lex;
    set.status = 'done';
    set.endedAt = new Date().toISOString();
    await db.saveLex(set, true);
    await showLexResult();
  }

  async function showLexResult() {
    const set = state.lex;
    const u = await currentLexUsage(null);
    const counts = { '○': 0, '△': 0, '×': 0 };
    set.items.forEach(it => { counts[it.self]++; });
    render(`
      <section class="result-hero">
        <p class="label">段0 字句の結果</p>
        <p class="out-score" data-id="lexscore"><span class="okc">○${counts['○']}</span>　<span class="midc">△${counts['△']}</span>　<span class="ngc">×${counts['×']}</span></p>
      </section>
      <div class="pair">
        <div class="mini"><span class="label">今日の段0</span><span class="num"><b>${u.doneToday}</b><small>/${L.LEX_DAILY}問</small></span></div>
        <div class="mini"><span class="label">今週の午後ミニ</span><span class="num"><b>${Math.floor(u.weekSeconds / 60)}</b><small>/${Math.round(L.OUTPUT_WEEK_SECONDS / 60)}分</small></span></div>
      </div>
      <ol class="result-list">
        ${set.items.map(it => {
          const x = state.lexMap.get(it.oid);
          const cls = it.self === '○' ? 'okc' : it.self === '△' ? 'midc' : 'ngc';
          return `<li><span class="mark ${cls}">${esc(it.self)}</span><span class="rl-cat">${esc(x ? x.theme : '')}</span><span class="rl-src">${esc(it.oid)}　${esc(x ? x.kind : '')}　${esc(L.LEX_MODE_LABELS[it.mode] || '')}</span></li>`;
        }).join('')}
      </ol>
      <p class="note">選択で○の問題は、次は選択肢なしの記入で出ます。記入で2回続けて○なら卒業です。</p>
      <button class="btn primary" data-act="home">ホームへ</button>
    `, 'lexresult');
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
    else if (act === 'next') flushAttemptMemo().then(() => (state.last && state.last.finished ? showResult() : showQuestion()));
    else if (act === 'flag') toggleFlag(el);
    else if (act === 'atag') toggleAttemptTag(el);
    else if (act === 'outstart') startOutput();
    else if (act === 'outresume') resumeOutput();
    else if (act === 'outasks') outputAsks(el.dataset.val);
    else if (act === 'outcause') outputCause(el.dataset.tag);
    else if (act === 'outev') outputEvidence(Number(el.dataset.i));
    else if (act === 'outevdone') outputEvidenceDone();
    else if (act === 'outnext') outputNext();
    else if (act === 'outchoice') outputChoice(Number(el.dataset.i));
    else if (act === 'outchoicecheck') outputChoiceCheck();
    else if (act === 'outnarrow') outputNarrow(Number(el.dataset.row), Number(el.dataset.val));
    else if (act === 'outnarrowdone') outputNarrowDone();
    else if (act === 'outorder') outputOrder(Number(el.dataset.i));
    else if (act === 'outorderreset') outputOrderReset();
    else if (act === 'outorderdone') outputOrderDone();
    else if (act === 'lexstart') startLex();
    else if (act === 'lexresume') resumeLex();
    else if (act === 'lexpick') lexPick(Number(el.dataset.i));
    else if (act === 'lexcheck') lexCheck();
    else if (act === 'lexok') lexOverride();
    else if (act === 'lexnext') lexRecord();
    else if (act === 'cards') showCards();
    else if (act === 'grade') setGrader(el);
    else if (act === 'outcheck') outputCheck();
    else if (act === 'outhit') toggleOutputHit(Number(el.dataset.i));
    else if (act === 'outtag') toggleOutputTag(el.dataset.tag);
    else if (act === 'outflag') updateOutputDraft(d => { d.flag = !d.flag; });
    else if (act === 'outrecord') outputRecord();
    else if (act === 'exportgrader' && state.files) shareFiles(state.files.grader);
    else if (act === 'exportminilog' && state.files) shareFiles(state.files.outputLog);
    else if (act === 'stats') showStats();
    else if (act === 'flags') showFlags();
    else if (act === 'flagdetail') showFlagDetail(el.dataset.qid);
    else if (act === 'data') showData();
    else if (act === 'settings') showSettings();
    else if (act === 'setting') {
      const v = Number(el.dataset.val);
      const choices = Object.prototype.hasOwnProperty.call(SETTING_CHOICES, el.dataset.key) ? SETTING_CHOICES[el.dataset.key] : [];
      if (choices.includes(v)) saveSetting(el.dataset.key, v).then(showSettings);
    }
    else if (act === 'clearExam') saveSetting('examDate', '').then(showSettings);
    else if (act === 'exportlog' && state.files) shareFiles(state.files.log);
    else if (act === 'backup' && state.files) shareFiles([state.files.backup]);
  });
  app.addEventListener('change', e => {
    const act = e.target.dataset.act;
    if (act === 'restore') onRestoreFile(e.target);
    if (act === 'amemo') flushAttemptMemo();
    if (act === 'examDate') {
      const v = e.target.value;
      if (v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v)) saveSetting('examDate', v).then(showSettings);
    }
  });
  app.addEventListener('input', e => {
    if (e.target.dataset.act === 'outanswer' || e.target.dataset.act === 'outfill') onOutputInput(e.target);
    if (e.target.dataset.act === 'lexfill') onLexInput(e.target);
  });
  // 段0の記入：Enter で次の空欄へ、最後の空欄なら答え合わせ（変換確定の Enter は除く）
  app.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.target.dataset.act !== 'lexfill') return;
    e.preventDefault();
    const inputs = [...app.querySelectorAll('[data-act=lexfill]')];
    const next = inputs[inputs.indexOf(e.target) + 1];
    if (next) next.focus(); else lexCheck();
  });

  // ---------- 起動 ----------
  // 午後ミニの問題。読めなくても起動は続け、午後ミニだけ使えない表示にする
  async function loadOutputs() {
    try {
      const res = await fetch('data/output.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('問題を読み込めませんでした（' + res.status + '）');
      const list = await res.json();
      const errs = L.validateOutputQuestions(list);
      if (errs.length) throw new Error('問題データに誤りがあります：' + errs[0]);
      state.outputs = list;
      state.omap = new Map(list.map(q => [q.id, q]));
      state.outputError = null;
    } catch (e) {
      state.outputs = [];
      state.omap = new Map();
      state.outputError = e.message;
    }
    await loadCards();
    await loadLex();
  }

  // 段0（字句）の問題。読めなくても午後ミニは動かす（段0を出さないだけ）
  async function loadLex() {
    state.lexItems = [];
    state.lexMap = new Map();
    state.lexError = null;
    if (state.outputError) return;
    try {
      const res = await fetch('data/lexical.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('段0の問題を読み込めませんでした（' + res.status + '）');
      const list = await res.json();
      const errs = L.validateLexItems(list, state.outputs);
      if (errs.length) throw new Error('段0の問題データに誤りがあります：' + errs[0]);
      state.lexItems = list;
      state.lexMap = new Map(list.map(x => [x.id, x]));
    } catch (e) {
      state.lexError = e.message;
    }
  }

  // 要項カード。読めなくても午後ミニは動かす（カードを出さないだけ）
  async function loadCards() {
    state.cardMap = new Map();
    state.cardError = null;
    if (state.outputError) return;
    try {
      const res = await fetch('data/themes.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('要項カードを読み込めませんでした（' + res.status + '）');
      const cards = await res.json();
      const errs = L.validateThemeCards(cards, state.outputs);
      if (errs.length) throw new Error('要項カードに誤りがあります：' + errs[0]);
      state.cardMap = new Map(cards.map(c => [c.theme, c]));
    } catch (e) {
      state.cardError = e.message;
    }
  }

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
    await loadOutputs();
    // 閉じている間に模試の時間が切れていたら、その時点の回答で採点する
    const mock = await getActiveMock();
    if (mock && L.remainingMs(mock.deadline, Date.now()) === 0) { state.mock = mock; await submitMock('timeout'); }
    else await showHome();
    if ('serviceWorker' in navigator && !TEST_MODE) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  if (TEST_MODE) window.__a2 = { state, db, restoreFromText, buildFiles, submitMock, askConfirm, closeConfirm, getActiveOutput, getActiveLex };

  // 他のサイトに埋め込まれて操作されるのを防ぐ（確認用の画面だけは例外。別のデータベースを使う）
  if (window.top !== window.self && !TEST_MODE) {
    app.textContent = 'このアプリは埋め込み表示では使えません。';
    return;
  }
  init();
})();
