/* Paper Reader: search inside the open book (PR.extras._.search).
 * Runs only when asked: reads one chapter at a time from the store, pulls the text out of its HTML
 * (an inert <template>, so no images load), and yields to the page between chapters.
 * Results show a snippet and the chapter; tapping one jumps there and marks the words briefly. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;
  const X = PR.extras._;
  const MAX = 300;          // results shown at most

  let texts = new Map();    // ch → [{ b, text }] for the open book (filled while searching, cleared on close)
  let textsFor = null;
  let last = { bookId: null, q: '' };
  let tok = 0;
  let hitTurns = 0;         // page turns left before the "found here" mark goes away

  /** Lowercase + plain quotes, same length as the input (so offsets still line up). */
  function fold(s) {
    const low = s.toLowerCase();
    const t = low.length === s.length ? low : s;
    return t.replace(/[’‘ʼ]/g, "'").replace(/[“”]/g, '"');
  }
  async function chapterBlocks(bookId, i) {
    if (textsFor !== bookId) { texts = new Map(); textsFor = bookId; }
    if (texts.has(i)) return texts.get(i);
    const rec = await PR.store.chapter(bookId, i).catch(() => null);
    const out = [];
    if (rec && rec.html) {
      const t = document.createElement('template');
      t.innerHTML = rec.html;
      let k = 0;
      for (const el of t.content.children) {
        const b = el.dataset.b != null ? +el.dataset.b : k;
        k++;
        const text = el.textContent;
        if (text.trim()) out.push({ b, text, low: fold(text) });
      }
    }
    texts.set(i, out);
    return out;
  }
  const yieldNow = () => new Promise((r) => setTimeout(r, 0));

  /** Snippet around a hit: a few words before, the match, the rest of the line. */
  function snippet(text, i, len) {
    let a = Math.max(0, i - 50), z = Math.min(text.length, i + len + 80);
    if (a > 0) { const sp = text.indexOf(' ', a); if (sp > 0 && sp < i) a = sp + 1; }
    if (z < text.length) { const sp = text.lastIndexOf(' ', z); if (sp > i + len) z = sp; }
    const ws = (t) => t.replace(/\s+/g, ' ');
    return [(a > 0 ? '…' : '') + ws(text.slice(a, i)).trimStart(), text.slice(i, i + len), ws(text.slice(i + len, z)).trimEnd() + (z < text.length ? '…' : '')];
  }

  function open() {
    const cur = X.cur(); if (!cur) return;
    X.afterMenu().then(() => show(cur));
  }

  function show(cur) {
    const book = cur.book, bookId = cur.bookId, n = (book.chapters || []).length;
    let sh = null, count = 0, lastCh = null;
    const input = h('input.x-search-in', { type: 'search', placeholder: 'Search in this book', 'aria-label': 'Search in this book', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' });
    const status = h('div.x-status', { role: 'status' });
    const results = h('div.x-results');
    const form = h('form.x-search', { onsubmit: (e) => { e.preventDefault(); run(input.value); input.blur(); } }, X.icon('search'), input);

    function addHit(ch, blk, i, len) {
      const t = X.chTitle(book, ch);
      if (t !== lastCh) { lastCh = t; results.append(h('div.x-group', { text: t || 'Chapter ' + (ch + 1) })); }
      const [pre, mid, post] = snippet(blk.text, i, len);
      results.append(h('button.x-hit', { type: 'button', onclick: () => jump(ch, blk.b, i, len) }, pre, h('mark', { text: mid }), post));
    }
    async function run(qRaw) {
      const q = fold(String(qRaw || '').replace(/\s+/g, ' ').trim());
      const my = ++tok;
      results.textContent = ''; count = 0; lastCh = null;
      last = { bookId, q: qRaw };
      if (q.length < 2) { status.textContent = q ? 'Type at least 2 letters.' : ''; return; }
      status.textContent = 'Searching…';
      const t0 = performance.now();
      for (let ch = 0; ch < n; ch++) {
        const blocks = await chapterBlocks(bookId, ch);
        if (my !== tok) return;
        for (const blk of blocks) {
          for (let i = blk.low.indexOf(q); i >= 0; i = blk.low.indexOf(q, i + q.length)) {
            if (count < MAX) addHit(ch, blk, i, q.length);
            count++;
          }
        }
        if (count && ch % 4 === 3) status.textContent = 'Searching… ' + count + ' found';
        await yieldNow();   // keep the page responsive between chapters
        if (my !== tok) return;
      }
      const ms = Math.round(performance.now() - t0);
      status.textContent = count ? (count > MAX ? count + ' matches (showing the first ' + MAX + ')' : count + (count === 1 ? ' match' : ' matches')) : 'No matches for “' + qRaw.trim() + '”.';
      status.title = ms + ' ms';
    }
    function jump(ch, b, o, len) {
      sh.close();
      Promise.resolve(PR.reader.goTo({ ch, b, o })).then(() => mark(ch, b, o, len));
    }
    const later = PR.util.debounce(() => run(input.value), 350);
    input.addEventListener('input', later);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); sh.close(); } });

    const body = h('div.x-sheet.x-searchsheet', null,
      h('div.x-head', null, h('h3', { text: 'Search' }), X.iconBtn('close', 'Close', () => sh.close())),
      form, status, results);
    sh = X.sheet(body, { side: true, label: 'Search in book', onClose: () => { tok++; } });
    if (last.bookId === bookId && last.q) { input.value = last.q; run(last.q); }
    input.focus(); input.select();
  }

  /** Mark the found words on the page for a few page turns. */
  function mark(ch, b, o, len) {
    clearMark();
    const r = PR.reader.rangeFor(ch, { b, o }, { b, o: o + len });
    if (!r) return;
    if (X.hasHL) CSS.highlights.set('pr-search', new Highlight(r));
    hitTurns = 1;   // cleared on the next page turn
  }
  function clearMark() { hitTurns = 0; if (X.hasHL) CSS.highlights.delete('pr-search'); }

  X.search = {
    open,
    init() {
      PR.bus.on('reader:page', () => { if (hitTurns && --hitTurns <= 0) clearMark(); });
      PR.bus.on('reader:chapter', () => { if (hitTurns) clearMark(); });
      PR.bus.on('reader:closed', () => { clearMark(); texts = new Map(); textsFor = null; tok++; });
    },
  };
})();
