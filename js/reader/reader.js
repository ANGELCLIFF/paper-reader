/* Paper Reader: the reading view (PR.reader).
 * Opens a book, renders one chapter at a time into #reader, keeps the reading position,
 * applies the reading settings, and draws the running header/footer.
 * Helpers in other files: paginator.js (layout + locators), input.js (taps/keys/wheel),
 * panels.js (menu bars, contents, settings sheet, footnotes).
 *
 * Low CPU: nothing runs while a page is shown. A page turn = one transform write + footer text.
 * Re-layout happens only on chapter change, setting change, resize, or a late font load. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;

  /* Shared with input.js and panels.js (internal, not part of the contract). */
  const R = {};

  const THEMES = {
    paper: { bg: '#E6E3DC', ink: '#1D1C1A' },
    white: { bg: '#FBFAF7', ink: '#141414' },
    sepia: { bg: '#F3EAD3', ink: '#4B3A2A' },
    night: { bg: '#1F1D1A', ink: '#CFC8BC' },
    black: { bg: '#000000', ink: '#B5B5B5' },
  };
  const FONTS = {
    'literata':     { label: 'Literata', css: "'Literata', Georgia, serif", face: 'Literata', scale: 1 },
    'source-serif': { label: 'Source Serif', css: "'Source Serif 4', Georgia, serif", face: 'Source Serif 4', scale: 1.02 },
    'eb-garamond':  { label: 'EB Garamond', css: "'EB Garamond', Garamond, Georgia, serif", face: 'EB Garamond', scale: 1.12 },
    'atkinson':     { label: 'Atkinson Hyperlegible', css: "'Atkinson Hyperlegible', system-ui, sans-serif", face: 'Atkinson Hyperlegible', scale: 0.98 },
    // Times New Roman is not free to bundle: use the Mac's own copy, and the bundled Tinos
    // (same letter widths, free licence) where it is missing, e.g. on Android.
    'times':        { label: 'Times New Roman', css: "'Times New Roman', Times, 'Tinos', serif", face: 'Tinos', scale: 1.06 },
    'system-serif': { label: 'System serif', css: "Charter, 'Iowan Old Style', 'Noto Serif', Georgia, serif", face: null, scale: 1 },
    'system-sans':  { label: 'System sans', css: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", face: null, scale: 0.97 },
  };
  const FINISH_AT = 0.98;   // book % that counts as finished (reached by turning pages, see pageChanged)
  const LAYOUT_KEYS = ['font', 'size', 'lineHeight', 'margin', 'justify', 'hyphens', 'para', 'mode', 'spread'];

  let root, pageEl, area, clip, content, headEl, footEl, navPrev, navNext, flashEl, loadingEl, dogear, overlay;
  let pg = null;          // paginator
  let S = null;           // state of the open book (null when closed)
  let cpm = 1000;         // reading speed, characters per minute (rolling average)
  let cpmSaved = 0;       // last value written to kv 'cpm' (the homepage reads it for "time left")
  let wakeLock = null, battery = null;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  /* ── DOM ── */
  function build() {
    root = document.getElementById('reader');
    root.textContent = '';
    content = h('div#r-content.r-content');
    navPrev = h('div.r-scroll-nav', null, h('button', { type: 'button', 'data-act': 'prev-ch' }));
    navNext = h('div.r-scroll-nav', null, h('button', { type: 'button', 'data-act': 'next-ch' }));
    clip = h('div#r-clip.r-clip', null, navPrev, content, navNext);
    headEl = h('header.r-head', { 'aria-hidden': 'true' }, h('span.r-h-title'), h('span.r-h-ch'),
      h('span.r-h-right', null, h('span.r-clock'), h('span.r-batt')));
    footEl = h('footer.r-foot', { 'aria-live': 'off' }, h('span.r-f-ch'), h('span.r-f-pos'));
    dogear = h('div.r-dogear');
    overlay = h('div.r-overlay');
    area = h('div.r-area', null, headEl, clip, h('div.r-spine'), footEl, dogear);
    flashEl = h('div.r-flash', { hidden: true });
    loadingEl = h('div.r-loading', { hidden: true, text: 'Opening…' });
    pageEl = h('div.r-page', null, area, overlay, flashEl, loadingEl);
    root.append(pageEl);
    root.setAttribute('aria-label', 'Reader');
    pg = PR.Paginator(clip, content);
    for (const b of [navPrev, navNext]) b.firstChild.addEventListener('click', (e) => {
      e.stopPropagation();
      e.currentTarget.dataset.act === 'next-ch' ? R.nextChapter() : R.prevChapter(true);
    });
  }

  /* ── Settings → look and geometry ── */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const isPhone = () => Math.min(innerWidth, innerHeight) < 600;
  function fontPx(s) { return (s.size || (innerWidth < 768 ? 19 : 21)) * ((FONTS[s.font] || FONTS.literata).scale); }
  function themeColors(s) {
    if (s.theme === 'custom') return { bg: s.customBg || THEMES.paper.bg, ink: s.customInk || THEMES.paper.ink };
    return THEMES[s.theme] || THEMES.paper;
  }

  /** Apply everything that needs no re-layout (colours, header/footer items, turn style). */
  function applyLook(s) {
    const d = root.dataset;
    d.theme = THEMES[s.theme] || s.theme === 'custom' ? s.theme : 'paper';
    d.texture = s.texture && s.theme !== 'black' ? 'on' : 'off';
    d.justify = s.justify ? 'on' : 'off';
    d.hyph = s.hyphens ? 'on' : 'off';
    d.para = s.para === 'spaced' ? 'spaced' : 'indent';
    d.mode = s.mode === 'scroll' ? 'scroll' : 'paged';
    d.turn = reduceMotion.matches ? 'none' : s.turn || 'none';
    const c = themeColors(s);
    if (s.theme === 'custom') { root.style.setProperty('--r-bg', c.bg); root.style.setProperty('--r-ink', c.ink); }
    else { root.style.removeProperty('--r-bg'); root.style.removeProperty('--r-ink'); }
    root.style.setProperty('--r-font', (FONTS[s.font] || FONTS.literata).css);
    root.style.setProperty('--r-size', fontPx(s).toFixed(2) + 'px');
    root.style.setProperty('--r-lh', String(s.lineHeight || 1.5));
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = c.bg;
    // Toasts while reading use the page's own colours, inverted like the "Back to" chip (css/reader.css).
    const ds = document.documentElement.style;
    ds.setProperty('--r-toast-bg', c.ink); ds.setProperty('--r-toast-ink', c.bg);
    // header / footer items
    headEl.hidden = !(s.header.title || s.header.chapter || s.header.clock || s.header.battery);
    footEl.hidden = !(s.footer.chapter || s.footer.page || s.footer.pct || s.footer.timeLeft);
    headEl.querySelector('.r-h-title').textContent = s.header.title && S ? S.book.title || '' : '';
    clockSetup(); batterySetup(); keepAwake();
  }

  /** Work out the page box from the window size and settings (integers only). */
  function geometry(s) {
    const W = area.clientWidth, H = area.clientHeight;
    const fs = fontPx(s), lp = fs * (s.lineHeight || 1.5);
    const mk = { narrow: 0.6, normal: 1, wide: 1.6 }[s.margin] || 1;
    const side = Math.round((W < 600 ? 22 : 40) * mk);
    const vert = Math.round(Math.max(36, H * 0.05) * ({ narrow: 0.85, normal: 1, wide: 1.3 }[s.margin] || 1));
    const measureMax = Math.round(fs * ({ narrow: 40, normal: 34, wide: 29 }[s.margin] || 34));
    const avail = Math.max(120, W - 2 * side);
    const availH = Math.max(120, H - 2 * vert);
    if (s.mode === 'scroll') {
      const tw = Math.min(avail, Math.round(fs * 36));
      return { mode: 'scroll', cols: 1, colW: W, gap: 0, width: W, height: availH, left: 0, top: vert, side, textL: Math.floor((W - tw) / 2), textW: tw };
    }
    let cols = 1;
    if (s.spread === 'double' && avail >= fs * 24) cols = 2;
    else if (s.spread === 'auto' && W > H * 1.1 && avail >= fs * 44 + 48) cols = 2;
    let gap = Math.max(2 * side, cols === 2 ? Math.round(fs * 3) : 0);
    gap += gap % 2;
    const colW = Math.floor(cols === 2 ? Math.min((avail - gap) / 2, measureMax) : Math.min(avail, measureMax));
    const width = cols * colW + (cols - 1) * gap;
    // Snap the page height to whole lines so plain text pages end on a full line.
    const height = Math.floor(Math.min(availH, Math.floor(availH / lp) * lp + 2));
    const left = Math.floor((W - width) / 2), top = vert + Math.floor((availH - height) / 2);
    return { mode: 'paged', cols, colW, gap, width, height, left, top, side, textL: left, textW: width };
  }
  function applyGeometry() {
    const G = geometry(S.set);
    S.geo = G; S.size = [area.clientWidth, area.clientHeight];
    S.partPages = new Map();   // page counts of the parts laid out at this geometry (see chapterPages)
    pg.setGeometry(G);
    const st = root.style;
    st.setProperty('--r-clip-l', G.left + 'px'); st.setProperty('--r-clip-t', G.top + 'px');
    st.setProperty('--r-clip-w', G.width + 'px'); st.setProperty('--r-clip-h', G.height + 'px');
    st.setProperty('--r-text-l', G.textL + 'px'); st.setProperty('--r-text-w', G.textW + 'px');
    st.setProperty('--r-page-h', (G.height - 4) + 'px');
    st.setProperty('--r-sink', Math.round(G.height * 0.18) + 'px');
    content.style.padding = G.mode === 'scroll' ? '0 ' + G.side + 'px' : '';
    root.dataset.cols = String(G.cols);
    // Reader toasts sit just under the running header (see css/reader.css, #toasts lives outside #reader).
    const ar = area.getBoundingClientRect();
    document.documentElement.style.setProperty('--r-toast-top', Math.round(ar.top + G.top) + 'px');
  }

  /** Wait (max 1.5 s) for the reading font so the first layout is the final one. */
  function loadFont(s) {
    const f = (FONTS[s.font] || FONTS.literata).face;
    if (!f || !document.fonts || !document.fonts.load) return Promise.resolve();
    const all = Promise.all(['400 1em', 'italic 400 1em', '700 1em'].map((w) => document.fonts.load(w + " '" + f + "'").catch(() => null)));
    return Promise.race([all, new Promise((r) => setTimeout(r, 1500))]);
  }

  /* ── Layout ── */
  function layout() {
    const t = performance.now();
    pg.measure();
    if (pg.fixHeadings()) pg.measure();
    if (S.partPages) S.partPages.set(S.ch, pg.columns);
    S.metrics.layoutMs = +(performance.now() - t).toFixed(1);
  }
  /** Re-layout the current chapter and stay on the same text. apply() runs after the anchor is taken. */
  async function relayout(apply) {
    if (!S || S.ch < 0) { if (apply) await apply(); return; }
    const a = anchor();
    if (apply) await apply();
    if (!S) return;
    const t = performance.now();
    applyGeometry();
    layout();
    restore(a);
    S.metrics.relayoutMs = +(performance.now() - t).toFixed(1);
  }
  function restore(a) {
    if (a) restoreTo(a);
    else if (pg.g.mode === 'paged') pg.go(0);
    else setScroll(0);
    S.anchor = a && a.ch === S.ch ? a : null;
    pageChanged(false);
  }

  /* ── Chapters ── */
  const nCh = () => (S.book.chapters || []).length;
  async function getChapter(i) {
    if (S.cache.has(i)) return S.cache.get(i);
    const p = PR.store.chapter(S.bookId, i).catch(() => null);
    S.cache.set(i, p);
    return p;
  }
  function trimCache(i) { for (const k of S.cache.keys()) if (Math.abs(k - i) > 1) S.cache.delete(k); }
  function revokeUrls() { for (const u of S.urls) URL.revokeObjectURL(u); S.urls = []; }

  /** Render chapter i and show it at `at`: { loc } | { end:true } | { frac } | {} (start).
   *  at.user = the reader turned into this chapter (counts as a page turn in 'reader:page'). */
  async function renderChapter(i, at = {}) {
    if (!S) return;
    i = Math.max(0, Math.min(nCh() - 1, i));
    const tok = ++S.token, t0 = performance.now();
    S.loading = true;
    const rec = await getChapter(i);
    if (!S || tok !== S.token) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = rec && rec.html ? rec.html : '<p class="center">This chapter could not be loaded.</p>';
    const frag = tpl.content;
    let k = 0;
    for (const el of frag.children) { if (el.dataset.b == null) el.dataset.b = k; k++; }
    // Images: res:KEY → object URL for this chapter only. Anything else is dropped (no remote loads).
    const imgs = [...frag.querySelectorAll('img')], keys = [];
    for (const im of imgs) {
      const src = im.getAttribute('src') || '';
      im.removeAttribute('src');
      keys.push(src.startsWith('res:') ? src.slice(4) : null);
    }
    const blobs = await Promise.all(keys.map((key) => (key ? PR.store.image(S.bookId, key).catch(() => null) : null)));
    if (!S || tok !== S.token) return;
    revokeUrls();
    imgs.forEach((im, j) => {
      const r = blobs[j];
      if (!r || !r.blob) { (im.closest('figure') || im).remove(); return; }
      const u = URL.createObjectURL(r.blob); S.urls.push(u);
      if (r.w && r.h) { im.width = r.w; im.height = r.h; }
      im.decoding = 'async';
      im.src = u;
    });
    content.lang = S.book.lang || 'en';
    content.dataset.open = rec && rec.cont ? '0' : '1';
    content.replaceChildren(frag);
    S.ch = i; S.anchor = null;
    navPrev.hidden = i === 0;
    navPrev.firstChild.textContent = i > 0 ? '‹ ' + chTitle(i - 1) : '';
    navNext.firstChild.textContent = i < nCh() - 1 ? chTitle(i + 1) + ' ›' : 'End of book';
    layout();
    if (at.loc && at.loc.ch === i) { restoreTo(at.loc); }
    else if (pg.g.mode === 'paged') pg.go(at.end ? pg.screens - 1 : at.frac != null ? Math.floor(at.frac * pg.screens) : 0);
    else setScroll(at.end ? clip.scrollHeight : at.frac != null ? at.frac * (clip.scrollHeight - clip.clientHeight) : 0);
    S.loading = false;
    S.metrics.chapterMs = +(performance.now() - t0).toFixed(1);
    headEl.querySelector('.r-h-ch').textContent = S.set.header.chapter ? chTitle(i) : '';
    PR.bus.emit('reader:chapter', { bookId: S.bookId, ch: i, el: content });
    pageChanged(!!at.user, 0);
    trimCache(i);
    if (i + 1 < nCh()) getChapter(i + 1);
    if (i > 0) getChapter(i - 1);
  }
  function restoreTo(loc) {
    if (pg.g.mode === 'paged') pg.go(pg.screenOf(loc));
    else setScroll(!loc.b && !loc.o ? 0 : Math.max(0, content.offsetTop + pg.screenOf(loc) - 2));
  }
  /** Scroll mode: move programmatically (the scroll handler then knows it wasn't the reader). */
  function setScroll(y) {
    clip.scrollTop = y;
    S.progScroll = clip.scrollTop;
  }

  /** Title of chapter i (continuation parts use their first part's title). */
  function chTitle(i) {
    const chs = (S && S.book.chapters) || [];
    let j = i; while (j > 0 && chs[j] && chs[j].cont) j--;
    const c = chs[j];
    return c ? String(c.title || '').replace(/\s+\(\d+\)$/, '') : '';
  }

  /* ── Position ── */
  /** Locator of the first text on the screen (cached until the next page turn). */
  function anchor() {
    if (!S || S.ch < 0 || !content.firstChild) return null;
    if (!S.anchor) S.anchor = Object.assign({ ch: S.ch }, pg.firstVisible());
    return S.anchor;
  }
  function screenInfo() {
    if (pg.g.mode === 'paged') return { page: pg.screen, pages: pg.screens };
    const ch = clip.clientHeight || 1;
    return { page: Math.round(clip.scrollTop / ch), pages: Math.max(1, Math.ceil(clip.scrollHeight / ch)) };
  }
  /** How far through the chapter the reader is once this screen is read (0..1). */
  function fracInChapter() {
    if (pg.g.mode === 'paged') return (pg.screen + 1) / pg.screens;
    const sh = clip.scrollHeight;
    return sh ? Math.min(1, (clip.scrollTop + clip.clientHeight) / sh) : 1;
  }
  const chChars = (i) => ((S.book.chapters || [])[i] || {}).chars || 0;
  function bookPct(frac = fracInChapter(), ch = S.ch) {
    const b = S.book;
    if (b.charsTotal > 0 && b.chOffsets && b.chOffsets[ch] != null) return Math.min(1, (b.chOffsets[ch] + chChars(ch) * frac) / b.charsTotal);
    return Math.min(1, (ch + frac) / Math.max(1, nCh()));
  }
  function fmtMin(m) {
    if (!isFinite(m)) return '';
    if (m < 1) return '< 1 min';
    if (m < 60) return Math.round(m) + ' min';
    const hh = Math.floor(m / 60), mm = Math.round(m % 60);
    return hh + ' h' + (mm ? ' ' + mm + ' min' : '');
  }
  /** Chapter continues in a following part (the converter split a long chapter). */
  const contNext = () => !!((S.book.chapters || [])[S.ch + 1] || {}).cont;
  function minutesLeftChapter() {
    let n = chChars(S.ch) * (1 - fracInChapter());
    for (let i = S.ch + 1; i < nCh() && S.book.chapters[i].cont; i++) n += chChars(i);
    return n / cpm;
  }
  const minutesLeftBook = () => ((S.book.charsTotal || 0) * (1 - bookPct())) / cpm;

  /** Page numbers over the whole chapter, also when the converter split it into parts (cont:true).
   *  Parts laid out at this size give real counts; the others are estimated from their length
   *  (marked "~"). No extra layouts. */
  function chapterPages(curPages) {
    const chs = S.book.chapters || [];
    let a = S.ch; while (a > 0 && chs[a] && chs[a].cont) a--;
    let z = S.ch; while (z + 1 < chs.length && chs[z + 1].cont) z++;
    const perChar = curPages / Math.max(1, chChars(S.ch));
    let before = 0, total = 0, estBefore = false, estTotal = false;
    for (let i = a; i <= z; i++) {
      let n = i === S.ch ? curPages : S.partPages && S.partPages.get(i);
      const est = n == null;
      if (est) n = Math.max(1, Math.round(chChars(i) * perChar));
      if (i < S.ch) { before += n; estBefore = estBefore || est; }
      total += n; estTotal = estTotal || est;
    }
    return { before, total, estBefore, estTotal };
  }
  /** "p. 12/31" (or "p. 23–24/~120" for two pages side by side in a long, split chapter). */
  function pageLabel() {
    const two = pg.g.mode === 'paged' && pg.g.cols === 2;
    const si = screenInfo(), cur = two ? pg.columns : si.pages;
    const c = chapterPages(cur);
    const a = c.before + (two ? pg.screen * 2 + 1 : si.page + 1), z = two ? Math.min(c.before + cur, a + 1) : a;
    const t = (c.estBefore ? '~' : '') + (a === z ? a : a + '–' + z);
    return 'p. ' + t + '/' + (c.estTotal ? '~' : '') + c.total;
  }

  function updateFooter() {
    const s = S.set, f = s.footer;
    footEl.firstChild.textContent = f.chapter ? chTitle(S.ch) : '';
    const parts = [];
    if (f.page) {
      parts.push(pageLabel());
    }
    if (f.pct) parts.push(Math.round(bookPct() * 100) + '%');
    if (f.timeLeft) parts.push(fracInChapter() < 0.999 || contNext() ? fmtMin(minutesLeftChapter()) + ' left' : S.ch < nCh() - 1 ? 'end of chapter' : 'the end');
    footEl.lastChild.textContent = parts.join(' · ');
  }

  /** After any page change: footer, events, debounced save. userTurn=true counts toward reading speed. */
  function pageChanged(userTurn, dir) {
    if (!S) return;
    if (userTurn) { S.anchor = null; if (dir > 0) trackSpeed(); else if (dir < 0) S.lastTurn = 0; }
    // "Finished" needs real reading: a page turn by the reader that crosses 98%. A jump (contents,
    // scrubber, link, goTo) only moves prevPct, so landing on "About the Author" never counts.
    const pct = bookPct();
    if (userTurn && S.prevPct != null && S.prevPct < FINISH_AT && pct >= FINISH_AT) S.finishNow = true;
    S.prevPct = pct;
    updateFooter();
    const si = screenInfo();
    PR.bus.emit('reader:page', { bookId: S.bookId, ch: S.ch, page: si.page, pages: si.pages, pct, userTurn: !!userTurn });
    R.panels && R.panels.onPage && R.panels.onPage(userTurn);
    scheduleSave();
  }
  /** Rolling average of characters per minute, from the time spent on each page. */
  function trackSpeed() {
    const now = Date.now(), dt = now - (S.lastTurn || 0);
    S.lastTurn = now;
    if (dt < 3000 || dt > 5 * 60000) return;
    const si = screenInfo();
    const sample = (chChars(S.ch) / Math.max(1, si.pages)) / (dt / 60000);
    if (sample > 120 && sample < 5000) cpm = Math.round(cpm * 0.85 + sample * 0.15);
  }

  function scheduleSave() { clearTimeout(S.saveT); S.saveT = setTimeout(saveNow, 1000); }
  /** Save the position now (also on hide/close). Takes the anchor synchronously. */
  function saveNow() {
    if (!S) return Promise.resolve();
    clearTimeout(S.saveT);
    const loc = anchor(); if (!loc) return Promise.resolve();
    const pct = +bookPct().toFixed(4), now = Date.now();
    const p = S.book.pos, finish = S.finishNow && S.book.status !== 'finished';
    S.finishNow = false;
    if (!finish && p && p.ch === loc.ch && p.b === loc.b && p.o === loc.o && p.pct === pct) return Promise.resolve();
    const patch = { pos: { ch: loc.ch, b: loc.b, o: loc.o, pct, at: now }, lastReadAt: now };
    if (finish) { patch.status = 'finished'; patch.finishedAt = now; }
    Object.assign(S.book, patch);
    const id = S.bookId;
    PR.bus.emit('reader:position', { bookId: id, loc: { ch: loc.ch, b: loc.b, o: loc.o }, pct });
    if (cpm !== cpmSaved) { cpmSaved = cpm; PR.store.setKv('cpm', cpm).catch(() => {}); }
    return PR.store.patchBook(id, patch).catch((e) => console.warn('[reader] save failed', e));
  }

  /* ── Turning pages ── */
  function flash() {
    if (S.set.turn !== 'flash' || reduceMotion.matches) return;
    flashEl.hidden = false;
    setTimeout(() => { flashEl.hidden = true; }, 80);
  }
  function turnTo(i, dir) {
    const t = performance.now();
    pg.go(i, S.set.turn === 'slide' && !reduceMotion.matches);
    flash();
    pageChanged(true, dir);
    S.metrics.turnMs = +(performance.now() - t).toFixed(2);
  }
  function scrollPage(dir) {
    const max = clip.scrollHeight - clip.clientHeight;
    if (dir > 0 && clip.scrollTop >= max - 2) return S.ch < nCh() - 1 ? renderChapter(S.ch + 1, { user: true }) : null;
    if (dir < 0 && clip.scrollTop <= 2) return S.ch > 0 ? renderChapter(S.ch - 1, { end: true, user: true }) : null;
    const lp = parseFloat(getComputedStyle(content).lineHeight) || 28;
    clip.scrollBy({ top: dir * (clip.clientHeight - lp * 1.5), behavior: S.set.turn === 'slide' && !reduceMotion.matches ? 'smooth' : 'instant' });
  }
  R.next = function () {
    if (!S || S.loading) return;
    if (pg.g.mode !== 'paged') return scrollPage(1);
    if (pg.screen < pg.screens - 1) return turnTo(pg.screen + 1, 1);
    if (S.ch < nCh() - 1) { S.lastTurn = Date.now(); flash(); return renderChapter(S.ch + 1, { user: true }); }
    // Turning past the last page is reading to the end too.
    S.finishNow = true; scheduleSave();
    if (!S.endShown) { S.endShown = true; PR.ui.toast('The end. You finished “' + (S.book.title || 'this book') + '”.'); }
  };
  R.prev = function () {
    if (!S || S.loading) return;
    if (pg.g.mode !== 'paged') return scrollPage(-1);
    if (pg.screen > 0) return turnTo(pg.screen - 1, -1);
    if (S.ch > 0) { flash(); return renderChapter(S.ch - 1, { end: true, user: true }); }
  };
  /** Next chapter: the next part that starts a TOC chapter (continuation parts are skipped). */
  R.nextChapter = function () {
    if (!S || S.loading) return;
    let i = S.ch + 1; const chs = S.book.chapters;
    while (i < nCh() && chs[i].cont) i++;
    if (i < nCh()) return jump({ ch: i, b: 0, o: 0 });
    if (pg.g.mode !== 'paged') PR.ui.toast('This is the last chapter.');
  };
  /** Previous chapter, or the start of this one when not already there. */
  R.prevChapter = function (always) {
    if (!S || S.loading) return;
    const chs = S.book.chapters;
    let start = S.ch; while (start > 0 && chs[start].cont) start--;
    const atStart = start === S.ch && screenInfo().page === 0;
    if (!atStart && !always) return jump({ ch: start, b: 0, o: 0 });
    let i = start - 1; while (i > 0 && chs[i].cont) i--;
    if (i >= 0) return jump({ ch: i, b: 0, o: 0 });
  };
  R.chapterStart = () => { if (!S) return; pg.g.mode === 'paged' ? turnTo(0, -1) : (clip.scrollTop = 0); };
  R.chapterEnd = () => { if (!S) return; pg.g.mode === 'paged' ? turnTo(pg.screens - 1, 1) : (clip.scrollTop = clip.scrollHeight); };
  // (Home/End in scroll mode are real moves, so the scroll handler treats them as reading.)

  /** Jump inside the book; remembers where we were so panels can offer "Back to …". */
  async function jump(loc, opts = {}) {
    if (!S) return;
    const from = anchor(), fromPct = bookPct();
    if (loc.frac != null) await renderChapter(loc.ch, { frac: loc.frac });
    else if (loc.ch === S.ch && !S.loading) { restoreTo(loc); S.anchor = null; pageChanged(false); }
    else await renderChapter(loc.ch, { loc: { ch: loc.ch, b: loc.b || 0, o: loc.o || 0 } });
    S.lastTurn = 0;
    if (from && !opts.noChip && R.panels) R.panels.showChip(from, fromPct);
  }
  R.goToPct = function (p) {
    if (!S) return;
    const b = S.book, total = b.charsTotal || 0;
    if (!total || !b.chOffsets) return jump({ ch: Math.min(nCh() - 1, Math.floor(p * nCh())), frac: (p * nCh()) % 1 });
    const pos = p * total;
    let i = 0; while (i + 1 < nCh() && b.chOffsets[i + 1] <= pos) i++;
    const frac = chChars(i) ? Math.max(0, Math.min(0.999, (pos - b.chOffsets[i]) / chChars(i))) : 0;
    return jump({ ch: i, frac });
  };
  R.setSize = function (delta) {
    if (!S) return;
    const cur = S.set.size || Math.round(fontPx(S.set) / ((FONTS[S.set.font] || FONTS.literata).scale));
    const v = Math.max(12, Math.min(40, cur + delta));
    PR.settings.set('reader.size', v, S.book.settings ? { book: S.book } : {});
    PR.ui.toast('Text size ' + v);
  };
  R.toggleFullscreen = function () {
    try {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => PR.ui.toast('Full screen is not available here.'));
    } catch (_) { PR.ui.toast('Full screen is not available here.'); }
  };

  /* ── Header extras: clock (minute-aligned, only while visible), battery (event-driven) ── */
  function clockSetup() {
    clearTimeout(S && S.clockT);
    const el = headEl.querySelector('.r-clock');
    if (!S || !S.set.header.clock || document.hidden) { el.textContent = ''; return; }
    el.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    S.clockT = setTimeout(clockSetup, 60000 - (Date.now() % 60000) + 50);
  }
  function batterySetup() {
    const el = headEl.querySelector('.r-batt');
    if (!S || !S.set.header.battery || !navigator.getBattery) { el.textContent = ''; return; }
    const show = () => { if (S && S.set.header.battery && battery) el.textContent = Math.round(battery.level * 100) + '%' + (battery.charging ? ' \u26A1\uFE0E' : ''); };
    if (battery) return show();
    navigator.getBattery().then((b) => {
      battery = b; show();
      b.addEventListener('levelchange', show); b.addEventListener('chargingchange', show);
    }).catch(() => { el.textContent = ''; });
  }
  async function keepAwake() {
    const want = S && S.set.keepAwake && !document.hidden && 'wakeLock' in navigator;
    if (want && !wakeLock) {
      try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch (_) { wakeLock = null; }
    } else if (!want && wakeLock) { try { await wakeLock.release(); } catch (_) {} wakeLock = null; }
  }

  /* ── Settings changes ── */
  async function onSettings(d) {
    if (!S || d.scope !== 'reader') return;
    if (d.bookId && d.bookId !== S.bookId) return;
    if (d.bookId) { // the change may have been made on another copy of the book record
      const fresh = await PR.store.book(S.bookId).catch(() => null);
      if (!S) return;
      if (fresh) S.book.settings = fresh.settings;
    }
    const next = clone(PR.settings.reader(S.book)), old = S.set;
    const needLayout = LAYOUT_KEYS.some((k) => old[k] !== next[k]);
    if (!needLayout) { S.set = next; applyLook(next); headEl.querySelector('.r-h-ch').textContent = next.header.chapter ? chTitle(S.ch) : ''; updateFooter(); return; }
    await relayout(async () => {
      S.set = next;
      applyLook(next);
      if (old.font !== next.font) await loadFont(next);
    });
    headEl.querySelector('.r-h-ch').textContent = next.header.chapter ? chTitle(S.ch) : '';
  }

  /* ── Window events (registered once; they do nothing while the reader is closed) ── */
  const isEditable = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const onResize = PR.util.debounce(() => {
    if (!S || S.loading) return;
    if (isEditable(document.activeElement)) { S.resizePending = true; return; }   // on-screen keyboard: wait
    if (S.size && S.size[0] === area.clientWidth && S.size[1] === area.clientHeight) return;
    relayout();
  }, 150);
  /* Reload/close: a database write started now may not finish, so pagehide also keeps a synchronous
   * copy of the position in localStorage; the next start writes it to the book (if it is newer). */
  const PENDING = 'pr-pending-pos';
  function onPageHide() {
    if (!S) return;
    saveNow();
    const b = S.book;
    if (!b.pos) return;
    const patch = { pos: b.pos, lastReadAt: b.lastReadAt, status: b.status };
    if (b.finishedAt) patch.finishedAt = b.finishedAt;
    try { localStorage.setItem(PENDING, JSON.stringify({ id: S.bookId, patch })); } catch (_) {}
  }
  async function restorePending() {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(PENDING) || 'null'); } catch (_) {}
    if (!p || !p.id || !p.patch || !p.patch.pos) return;
    const book = await PR.store.book(p.id).catch(() => null);
    if (book && (!book.pos || (book.pos.at || 0) < (p.patch.pos.at || 0))) await PR.store.patchBook(p.id, p.patch).catch(() => {});
    try { localStorage.removeItem(PENDING); } catch (_) {}
  }
  function onVisibility() {
    if (!S) return;
    if (document.hidden) { saveNow(); clearTimeout(S.clockT); }
    else { clockSetup(); keepAwake(); }
  }
  const onFontsLoaded = PR.util.debounce(() => { if (S && !S.loading) relayout(); }, 120);

  /* ── Open / close ── */
  function showView(on) {
    const home = document.getElementById('home');
    root.hidden = !on;
    if (home) home.hidden = on;
    document.documentElement.classList.toggle('reading', on);
  }

  async function doOpen(id, loc) {
    if (S && S.bookId === id) { if (loc) await jump(loc, { noChip: false }); return; }
    if (S) teardown();
    await R.restored;   // a position kept at the last reload/close is written first
    const book = await PR.store.book(id).catch(() => null);
    if (!book) {
      PR.ui.toast('That book is no longer in your library.');
      PR.router.go('home/library', {}, true);
      return;
    }
    if (isWish(book)) { PR.router.go('book/' + encodeURIComponent(id), {}, true); return; }   // nothing to read yet
    S = {
      bookId: id, book, set: clone(PR.settings.reader(book)), ch: -1, anchor: null,
      cache: new Map(), urls: [], token: 0, loading: true, metrics: {}, lastTurn: 0,
      cameFromApp: R.navigating, endShown: false,
    };
    R.navigating = false;
    content.replaceChildren();
    showView(true);
    loadingEl.hidden = false;
    applyLook(S.set);
    R.input && R.input.attach();
    const now = Date.now();
    const patch = { lastReadAt: now };
    if (!book.openedAt) patch.openedAt = now;
    if (!book.status || book.status === 'toread') patch.status = 'reading';
    const wasDropped = book.status === 'dropped';
    if (wasDropped) patch.status = 'reading';   // opening a dropped book picks it up again
    Object.assign(book, patch);
    PR.store.patchBook(id, patch).catch(() => {});
    PR.bus.emit('reader:opened', { bookId: id });
    if (wasDropped) {
      PR.bus.emit('library:changed', {});
      PR.ui.toast('Back in Reading', { action: { label: 'Undo', run: () => setStatus(id, 'dropped') } });
    }
    await loadFont(S.set);
    if (!S || S.bookId !== id) return;
    applyGeometry();
    const target = loc || book.pos || { ch: 0, b: 0, o: 0 };
    const ch = Math.max(0, Math.min(nCh() - 1, target.ch | 0));
    await renderChapter(ch, target.ch === ch && (loc || book.pos) ? { loc: { ch, b: target.b | 0, o: target.o | 0 } } : {});
    if (S && S.bookId === id) loadingEl.hidden = true;
  }

  /** Wishlist entries have no content: they open on their #book/ID page instead. */
  const isWish = (b) => !!(b && (b.wish || b.status === 'wishlist'));
  /** Change a book's status (also on the open copy, so a later save keeps it). */
  function setStatus(id, status) {
    if (S && S.bookId === id) S.book.status = status;
    return PR.store.patchBook(id, { status }).then(() => PR.bus.emit('library:changed', {})).catch((e) => console.warn('[reader] status', e));
  }

  /** Leave the reader (DOM + timers). Safe to call twice. */
  function teardown() {
    if (!S) return;
    saveNow();
    const id = S.bookId;
    clearTimeout(S.saveT); clearTimeout(S.clockT);
    S.token++;
    revokeUrls();
    R.panels && R.panels.reset();
    R.input && R.input.detach();
    S = null;
    content.replaceChildren();
    keepAwake();
    showView(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (PR.applyAppTheme) PR.applyAppTheme();
    PR.bus.emit('reader:closed', { bookId: id });
    PR.bus.emit('library:changed', {});
  }

  function readRoute(path) { const m = /^read\/(.+)$/.exec(path || ''); return m ? decodeURIComponent(m[1]) : null; }

  /* ── Public API (see docs/BRIEF.md "Cross-module APIs") ── */
  PR.reader = {
    init() {
      build();
      R.restored = restorePending().catch(() => {});
      // Reading speed, shared with the homepage's "time left" (older versions stored it as 'readerCpm').
      Promise.all([PR.store.kv('cpm', null), PR.store.kv('readerCpm', null)])
        .then(([v, old]) => { v = v || old; if (v > 100 && v < 5000) cpm = cpmSaved = v; }).catch(() => {});
      PR.router.on(/^read\/(.+)$/, (m) => {
        const id = decodeURIComponent(m[1]);
        const loc = R.pendingLoc; R.pendingLoc = null;
        doOpen(id, loc);
      });
      // Leaving #read/ID by any route (Back, a link) closes the reader.
      addEventListener('hashchange', () => { if (S && readRoute(PR.router.current().path) == null) teardown(); });
      addEventListener('resize', onResize, { passive: true });
      document.addEventListener('visibilitychange', onVisibility);
      addEventListener('pagehide', onPageHide);
      document.addEventListener('focusout', () => { if (S && S.resizePending) { S.resizePending = false; setTimeout(onResize, 300); } });
      if (document.fonts && document.fonts.addEventListener) {
        document.fonts.addEventListener('loadingdone', (e) => {
          if (!S) return;
          const fam = ((FONTS[S.set.font] || {}).face || '').toLowerCase();
          if ((e.fontfaces || []).some((f) => f.family.replace(/["']/g, '').toLowerCase() === fam)) onFontsLoaded();
        });
      }
      const scrolled = PR.util.debounce(() => {
        if (!S || pg.g.mode === 'paged' || S.loading) return;
        const mine = S.progScroll != null && Math.abs(clip.scrollTop - S.progScroll) < 1;   // our own restore: keep the anchor
        S.progScroll = null;
        pageChanged(!mine, 0);
      }, 200);
      clip.addEventListener('scroll', () => {
        // Paged mode: the clip must never scroll (find-in-page or focus can nudge it); scroll mode: settle, then save.
        if (pg.g.mode === 'paged') { if (clip.scrollLeft || clip.scrollTop) { clip.scrollLeft = 0; clip.scrollTop = 0; } return; }
        scrolled();
      }, { passive: true });
      PR.bus.on('settings:changed', onSettings);
      R.input && R.input.init(root);
      R.panels && R.panels.init(root);
    },
    /** Open a book (at loc, else at the saved position). Sets #read/ID itself.
     *  Wishlist entries have nothing to read: they open on their #book/ID page instead. */
    open(bookId, loc) {
      const route = () => readRoute(PR.router.current().path);
      if (route() === bookId && S && S.bookId === bookId) { if (loc) jump(loc); return Promise.resolve(); }
      return PR.store.book(bookId).catch(() => null).then((b) => {
        if (isWish(b)) { PR.router.go('book/' + encodeURIComponent(bookId)); return; }
        const cur = route();
        if (cur === bookId && S && S.bookId === bookId) { if (loc) jump(loc); return; }
        R.pendingLoc = loc || null;
        if (cur === bookId) { doOpen(bookId, R.pendingLoc); R.pendingLoc = null; return; }
        R.navigating = cur == null;
        PR.router.go('read/' + encodeURIComponent(bookId));
      });
    },
    async close() {
      if (!S) return;
      if (R.panels) await R.panels.closeMenu();   // let the "~menu" history entry go first
      if (!S) return;
      const back = S.cameFromApp;
      teardown();
      if (back && history.length > 1) history.back();
      else PR.router.go('home/library', {}, true);
    },
    goTo(loc) { return jump(loc); },
    /** Close the menu bars (if open) and wait until their history entry is gone. */
    closeMenu() { return R.panels ? R.panels.closeMenu() : Promise.resolve(); },
    current() {
      if (!S) return null;
      const si = S.ch >= 0 ? screenInfo() : { page: 0, pages: 0 };
      return { bookId: S.bookId, book: S.book, ch: S.ch, page: si.page, pages: si.pages, pct: S.ch >= 0 ? bookPct() : 0, loc: anchor() };
    },
    contentEl: () => content,
    rangeFor(ch, start, end) { return S && ch === S.ch ? pg.rangeFor(start, end) : null; },
    locFromPoint(x, y) { if (!S || S.ch < 0) return null; const l = pg.locAt(x, y); return l ? Object.assign({ ch: S.ch }, l) : null; },
    pageLocRange() {
      if (!S || S.ch < 0) return null;
      return { start: Object.assign({ ch: S.ch }, pg.firstVisible()), end: Object.assign({ ch: S.ch }, pg.lastVisible()) };
    },
    settingsPanel(book) { return R.panels.openSettings(book && S && book.id === S.bookId ? S.book : book || null); },
    get slots() { return { dogear, overlay, toolbar: R.panels ? R.panels.toolbar() : null }; },
    suspendTaps(on) { R.tapsSuspended = !!on; },
    /** Extra (not in the brief): re-measure after another module changed the chapter DOM. */
    relayout() { return relayout(); },
    /** Extra: the open book's effective reading settings. */
    settings: () => (S ? S.set : null),
    _: R,
  };

  /* Internals for input.js / panels.js and tests. */
  Object.assign(R, {
    state: () => S,
    pg: () => pg,
    els: () => ({ root, pageEl, area, clip, content, headEl, footEl }),
    THEMES, FONTS, fontPx, themeColors, chTitle, bookPct, pageLabel, fmtMin, minutesLeftBook, screenInfo, anchor, jump, saveNow,
    nCh: () => (S ? nCh() : 0),
    close: () => PR.reader.close(),
    metrics: () => (S ? Object.assign({ cpm }, S.metrics) : null),
  });
})();
