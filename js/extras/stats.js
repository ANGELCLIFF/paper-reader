/* Paper Reader: reading stats (PR.extras._.stats).
 *
 * Tracking uses no timers at all. Reading time is the time between page turns (each gap counts for
 * at most 3 minutes, so a book left open on the table doesn't count), plus the time from the last
 * turn until the app was hidden or the book closed (same cap). Only real page turns count as pages
 * read ('reader:page' userTurn; jumps, opening and re-layouts don't). A session is written to the
 * store when the app is hidden (visibilitychange: the app was switched away and keeps running), the
 * book is closed, the day changes, the reader saves its position, or every 20 pages.
 * On reload/close (pagehide) a database write may not finish, so the session is also copied to
 * localStorage (synchronous) and written to the store on the next start.
 * Record: { bookId, day (YYYY-MM-DD, local), start, end, ms, pages, chars }  (store 'sessions')
 *
 * Settings: app.statsOn (record at all) and app.historyPaused (pause recording, keep what's there).
 * renderStats(el) draws the #stats screen: today / this week / streak, pages per day for 14 days,
 * time per book with progress, and a Mihon-style reading history. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;
  const X = PR.extras._;
  const IDLE = 3 * 60000;

  /* ── Tracking ── */
  let sess = null;
  const enabled = () => { const a = PR.settings.app(); return a.statsOn !== false && !a.historyPaused; };

  function begin(bookId, now = Date.now()) {
    sess = { id: null, bookId, day: PR.util.day(new Date(now)), start: now, end: now, ms: 0, pages: 0, chars: 0, last: now, key: null, pct: null, dirty: 0, hiddenAt: 0 };
  }
  /** Count the time since the last sign of reading (capped). */
  function tick(now) {
    if (!sess) return;
    const gap = Math.max(0, now - sess.last);
    sess.ms += Math.min(gap, IDLE);
    sess.last = now; sess.end = now;
  }
  /** Write the session (first time: add; afterwards: update the same record). */
  function record() {
    if (!sess || (sess.ms < 5000 && !sess.pages)) return null;
    const s = sess;
    // The record id is chosen here (not by the store), so two quick saves (hidden + pagehide)
    // update one record instead of adding two.
    if (s.id == null) s.id = s.start * 1000 + Math.floor(Math.random() * 1000);
    s.dirty = 0; s.saved = s.pages;
    return { id: s.id, bookId: s.bookId, day: s.day, start: s.start, end: s.end, ms: Math.round(s.ms), pages: s.pages, chars: Math.round(s.chars) };
  }
  function flush() {
    const rec = record();
    return rec ? PR.store.addSession(rec).catch((e) => console.warn('[stats] save', e)) : Promise.resolve();
  }
  const PENDING = 'pr-pending-session';
  /** Page is unloading: keep a synchronous copy, then try the database too. */
  function onPageHide() {
    if (!sess) return;
    tick(Date.now());
    const rec = record(); if (!rec) return;
    try { localStorage.setItem(PENDING, JSON.stringify(rec)); } catch (_) {}
    PR.store.addSession(rec).catch(() => {});
  }
  /** Next start: write the copy left by the last pagehide (same id, so writing twice is harmless). */
  function restorePending() {
    let rec = null;
    try { rec = JSON.parse(localStorage.getItem(PENDING) || 'null'); } catch (_) {}
    if (!rec || rec.id == null) return;
    PR.store.addSession(rec).then(() => { try { localStorage.removeItem(PENDING); } catch (_) {} }).catch(() => {});
  }

  function onOpened(d) { if (enabled()) begin(d.bookId); else sess = null; }
  function onClosed() { if (sess) { tick(Date.now()); flush(); } sess = null; }
  function onPage(d) {
    if (!enabled()) { sess = null; return; }
    const now = Date.now();
    if (!sess || sess.bookId !== d.bookId) begin(d.bookId, now);
    if (PR.util.day(new Date(now)) !== sess.day) { tick(now); flush(); begin(d.bookId, now); }
    tick(now);
    const key = d.ch + ':' + d.page;
    if (sess.key != null && key !== sess.key && d.userTurn !== false) {   // jumps/opening/re-layout aren't reading
      sess.pages++; sess.dirty++;
      const cur = X.cur(), total = cur && cur.book ? cur.book.charsTotal || 0 : 0;
      if (sess.pct != null && d.pct > sess.pct && total) {
        const dc = (d.pct - sess.pct) * total;
        if (dc < 8000) sess.chars += dc;   // bigger moves are jumps, not reading
      }
    }
    sess.key = key; sess.pct = d.pct;
    if (sess.dirty >= 20) flush();
  }
  function onVisibility() {
    if (!sess) return;
    const now = Date.now();
    if (document.hidden) { tick(now); sess.hiddenAt = now; flush(); return; }
    // Back to the app: same session if it was a short break, else a new one.
    if (!X.cur() || !enabled()) { sess = null; return; }
    if (now - sess.hiddenAt > IDLE || PR.util.day(new Date(now)) !== sess.day) begin(sess.bookId, now);
    else sess.last = now;
  }

  /* ── Formatting ── */
  function dur(ms) {
    const m = Math.round(ms / 60000);
    if (ms > 0 && m < 1) return '< 1 min';
    if (m < 60) return m + ' min';
    const hh = Math.floor(m / 60), mm = m % 60;
    return hh + ' h' + (mm ? ' ' + mm + ' min' : '');
  }
  const dayDate = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd); };
  const addDays = (date, n) => { const d = new Date(date); d.setDate(d.getDate() + n); return d; };
  function dayLabel(d) {
    const today = PR.util.day(), yest = PR.util.day(addDays(new Date(), -1));
    if (d === today) return 'Today';
    if (d === yest) return 'Yesterday';
    const dt = dayDate(d);
    const opts = { weekday: 'long', day: 'numeric', month: 'long' };
    if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return dt.toLocaleDateString(undefined, opts);
  }
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  /* ── The #stats screen ── */
  let urls = [];
  function cover(b) {
    if (b && b.thumb instanceof Blob) {
      const u = URL.createObjectURL(b.thumb); urls.push(u);
      return h('img.x-cover', { src: u, alt: '', loading: 'lazy', decoding: 'async' });
    }
    const t = (b && b.title) || '?';
    let hash = 0; for (let i = 0; i < t.length; i++) hash = (hash * 31 + t.charCodeAt(i)) | 0;
    const hues = [150, 25, 210, 350, 45, 270, 190, 0];
    return h('span.x-cover.x-cover-gen', { style: '--hue:' + hues[Math.abs(hash) % hues.length], 'aria-hidden': 'true', text: t.trim().charAt(0).toUpperCase() });
  }

  async function render(el) {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
    if (sess) { tick(Date.now()); flush(); }   // include the book being read right now
    el.classList.add('x-stats');
    el.textContent = '';
    el.append(h('p.x-empty', { text: 'Loading…' }));
    let sessions = [], books = [];
    try { [sessions, books] = await Promise.all([PR.store.sessions(), PR.store.books()]); books = books.filter((b) => !b.wish); }   // wishlist entries are not books yet
    catch (e) { el.textContent = ''; el.append(h('p.x-empty', { text: 'Stats could not be loaded.' })); return; }
    const app = PR.settings.app();
    const byId = new Map(books.map((b) => [b.id, b]));
    sessions = sessions.filter((s) => s && s.day && s.ms >= 0);
    el.textContent = '';

    // Recording switch / paused notice
    if (app.statsOn === false) {
      el.append(h('div.x-notice', null, h('span', { text: 'Reading history is off, so no reading time is recorded.' }),
        h('button.primary', { type: 'button', text: 'Turn on', onclick: async () => { await PR.settings.set('app.statsOn', true); render(el); } })));
    }

    // Day totals
    const days = new Map();
    for (const s of sessions) {
      const d = days.get(s.day) || { ms: 0, pages: 0 };
      d.ms += s.ms || 0; d.pages += s.pages || 0; days.set(s.day, d);
    }
    const today = PR.util.day(), now = new Date();
    const monday = addDays(now, -((now.getDay() + 6) % 7));
    let weekMs = 0, weekPages = 0;
    for (let i = 0; i < 7; i++) { const d = days.get(PR.util.day(addDays(monday, i))); if (d) { weekMs += d.ms; weekPages += d.pages; } }
    // Streak: days in a row with at least a minute of reading, ending today (or yesterday).
    const readOn = (d) => (days.get(d) || { ms: 0 }).ms >= 60000;
    let streak = 0, start = readOn(today) ? now : addDays(now, -1);
    while (readOn(PR.util.day(addDays(start, -streak)))) streak++;
    let best = 0, run = 0, prev = null;
    for (const d of [...days.keys()].sort()) {
      if (!readOn(d)) continue;
      run = prev && PR.util.day(addDays(dayDate(prev), 1)) === d ? run + 1 : 1;
      best = Math.max(best, run); prev = d;
    }
    const totalMs = sessions.reduce((a, s) => a + (s.ms || 0), 0);
    const td = days.get(today) || { ms: 0, pages: 0 };
    const tile = (big, label, sub) => h('div.x-tile', null, h('b', { text: big }), h('span', { text: label }), sub ? h('small', { text: sub }) : null);
    el.append(h('div.x-tiles', null,
      tile(dur(td.ms), 'today', td.pages ? td.pages + (td.pages === 1 ? ' page' : ' pages') : 'no pages yet'),
      tile(dur(weekMs), 'this week', weekPages + ' pages'),
      tile(String(streak), streak === 1 ? 'day streak' : 'days streak', best > streak ? 'best ' + best : streak ? 'keep it going' : 'read a minute today'),
      tile(dur(totalMs), 'in total', sessions.length ? ((n) => n + (n === 1 ? ' book' : ' books'))(new Set(sessions.map((s) => s.bookId)).size) : '')));

    // Pages per day, last 14 days
    const cols = [];
    let maxP = 0;
    for (let i = 13; i >= 0; i--) {
      const d = addDays(now, -i), key = PR.util.day(d), v = days.get(key) || { ms: 0, pages: 0 };
      maxP = Math.max(maxP, v.pages);
      cols.push({ key, d, v });
    }
    const bars = h('div.x-bars', { role: 'img', 'aria-label': 'Pages read per day, last 14 days' });
    for (const c of cols) {
      const pct = maxP ? Math.max(c.v.pages ? 4 : 0, Math.round(c.v.pages / maxP * 100)) : 0;
      bars.append(h('div.x-bar' + (c.key === today ? '.today' : ''), { title: dayLabel(c.key) + ': ' + c.v.pages + ' pages, ' + dur(c.v.ms) },
        h('span.x-bar-n', { text: c.v.pages ? String(c.v.pages) : '' }),
        h('span.x-bar-track', null, h('i', { style: 'height:' + pct + '%' })),
        h('span.x-bar-d', { text: c.d.toLocaleDateString(undefined, { weekday: 'narrow' }) }),
        h('span.x-bar-dd', { text: String(c.d.getDate()) })));
    }
    el.append(h('section.x-sec', null, h('h3', { text: 'Pages per day' }), sessions.length ? bars : h('p.x-empty', { text: 'Your reading shows up here after a few page turns.' })));

    // Per book
    const perBook = new Map();
    for (const s of sessions) {
      if (!byId.has(s.bookId)) continue;
      const p = perBook.get(s.bookId) || { ms: 0, pages: 0, last: 0, days: new Set() };
      p.ms += s.ms || 0; p.pages += s.pages || 0; p.last = Math.max(p.last, s.end || 0); p.days.add(s.day);
      perBook.set(s.bookId, p);
    }
    if (perBook.size) {
      const rows = [...perBook.entries()].sort((a, b) => b[1].last - a[1].last);
      const listEl = h('div.x-books');
      for (const [id, p] of rows) {
        const b = byId.get(id), pct = b.pos && b.pos.pct ? b.pos.pct : b.status === 'finished' ? 1 : 0;
        listEl.append(h('button.x-book', { type: 'button', onclick: () => PR.reader.open(id), title: 'Continue reading' },
          cover(b),
          h('span.x-book-t', null, h('b', { text: b.title || 'Untitled' }), h('small', { text: [b.author, dur(p.ms) + ' read', p.days.size + (p.days.size === 1 ? ' day' : ' days')].filter(Boolean).join(' · ') }),
            h('span.x-prog', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' }))),
          h('span.x-book-pct', { text: Math.round(pct * 100) + '%' })));
      }
      el.append(h('section.x-sec', null, h('h3', { text: 'Books' }), listEl));
    }

    // Reading history (Mihon-style): per day, one row per book
    const hist = h('section.x-sec.x-hist');
    const pause = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Pause reading history' });
    pause.checked = !!app.historyPaused;
    pause.addEventListener('change', async () => {
      await PR.settings.set('app.historyPaused', pause.checked);
      if (pause.checked) { if (sess) { tick(Date.now()); flush(); } sess = null; }
      PR.ui.toast(pause.checked ? 'History paused. Nothing new is recorded.' : 'History recording again.');
      render(el);
    });
    hist.append(h('div.x-sec-head', null, h('h3', { text: 'History' }),
      h('label.x-switch', null, h('span', { text: 'Pause' }), pause)));
    if (app.historyPaused) hist.append(h('p.x-empty', { text: 'History is paused: reading time is not recorded until you switch Pause off.' }));
    const groups = new Map();   // day → Map(bookId → {ms, pages, end, ids})
    for (const s of sessions) {
      if (!byId.has(s.bookId)) continue;
      const g = groups.get(s.day) || new Map();
      const r = g.get(s.bookId) || { ms: 0, pages: 0, end: 0, ids: [] };
      r.ms += s.ms || 0; r.pages += s.pages || 0; r.end = Math.max(r.end, s.end || 0); r.ids.push(s.id);
      g.set(s.bookId, r); groups.set(s.day, g);
    }
    const dayKeys = [...groups.keys()].sort().reverse().slice(0, 30);
    if (!dayKeys.length && !app.historyPaused) hist.append(h('p.x-empty', { text: 'Books you read will be listed here, newest first.' }));
    for (const d of dayKeys) {
      hist.append(h('div.x-group', { text: dayLabel(d) }));
      const rows = [...groups.get(d).entries()].sort((a, b) => b[1].end - a[1].end);
      for (const [id, r] of rows) {
        const b = byId.get(id), pct = b.pos && b.pos.pct ? Math.round(b.pos.pct * 100) + '%' : '';
        const row = h('div.x-hrow', null,
          h('button.x-hrow-main', { type: 'button', onclick: () => PR.reader.open(id), title: 'Continue reading' },
            cover(b),
            h('span.x-book-t', null, h('b', { text: b.title || 'Untitled' }),
              h('small', { text: [dur(r.ms), r.pages ? r.pages + (r.pages === 1 ? ' page' : ' pages') : '', pct ? 'now at ' + pct : ''].filter(Boolean).join(' · ') })),
            h('span.x-time', { text: clock(r.end) })),
          X.iconBtn('trash', 'Remove from history', async () => {
            const ok = await PR.ui.confirm('Remove from history?', '“' + (b.title || 'This book') + '” is removed from the history and stats for ' + dayLabel(d) + '. The book, your position and your notes stay.', 'Remove', true);
            if (!ok) return;
            for (const sid of r.ids) await PR.store.del('sessions', sid).catch(() => {});
            render(el);
          }, 'x-hdel'));
        hist.append(row);
      }
    }
    el.append(hist);
  }

  X.stats = {
    render,
    init() {
      PR.bus.on('reader:opened', onOpened);
      PR.bus.on('reader:closed', onClosed);
      PR.bus.on('reader:page', onPage);
      // The reader saves its position ~1 s after the last turn: save the session with it, so a reload
      // or a killed tab loses at most that second. (No timers of our own.)
      PR.bus.on('reader:position', () => { if (sess && sess.pages !== sess.saved) { tick(Date.now()); flush(); } });
      document.addEventListener('visibilitychange', onVisibility);
      addEventListener('pagehide', onPageHide, { passive: true });
      restorePending();
      PR.bus.on('settings:changed', (d) => { if (d.scope === 'app' && !enabled() && sess) { tick(Date.now()); flush(); sess = null; } });
    },
    /** For tests: the session being recorded right now. */
    current: () => (sess ? Object.assign({}, sess) : null),
  };
})();
