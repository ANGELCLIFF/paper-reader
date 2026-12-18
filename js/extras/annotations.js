/* Paper Reader: extras core (PR.extras).
 * Annotation records (highlights, quotes, page bookmarks, notes): create / update / soft-delete with Undo,
 * per-book counts, re-anchoring after a re-conversion, painting highlights on the rendered chapter
 * (CSS Custom Highlight API, <mark> fallback), tapping a highlight, the dog-ear page bookmark,
 * the "This book's notes" sheet and Markdown export.
 * Other extras files: selection.js (selection toolbar, popover, note editor), search.js (in-book search),
 * stats.js (reading sessions + the #stats screen).
 *
 * Low CPU: everything here reacts to reader events or the user. No timers, no polling, no rAF.
 * Highlight ranges exist only for the chapter on screen. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;

  /* Shared between the extras files (internal, not part of the contract). */
  const X = {};
  X.COLORS = ['yellow', 'green', 'blue', 'pink'];
  X.KIND = { highlight: 'Highlight', quote: 'Quote', page: 'Page bookmark', note: 'Note' };
  const hasHL = !!(window.CSS && CSS.highlights && window.Highlight);
  X.hasHL = hasHL;

  /* ── Small helpers ── */
  const ICONS = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    notes: '<path d="M6 3.5h9l3.5 3.5v13.5H6z"/><path d="M9 11h6.5M9 14.5h6.5M9 18h4"/>',
    newnote: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.5"/><path d="M15.5 8.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>',
    quote: '<path d="M6 4.5h12v16l-6-4.5-6 4.5z"/>',
    define: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>',
    more: '<circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
    translate: '<path d="M4 5h9M8.5 3.5V5M6 5c.8 3.4 3 6 6 7.5M11 5c-.8 3.6-3.3 6.6-7 8"/><path d="M12.5 20.5l4-10 4 10M14 17h5"/>',
    web: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5z"/>',
    export: '<path d="M12 15V4.5M7.5 9L12 4.5 16.5 9M4.5 14v5.5h15V14"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  };
  X.icon = function (name) {
    const t = document.createElement('template');
    t.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
    return t.content.firstChild;
  };
  X.iconBtn = (name, label, onclick, cls) => h('button.icon' + (cls ? '.' + cls : ''), { type: 'button', 'aria-label': label, title: label, onclick }, X.icon(name));

  /** Compare two {b,o} positions. */
  X.cmp = (a, b) => (a.b - b.b) || (a.o - b.o);
  /** Text with all whitespace removed (used to compare excerpts across layouts/re-conversions). */
  X.norm = (s) => String(s || '').replace(/\s+/g, '');
  X.squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  X.R = () => (PR.reader && PR.reader._) || {};
  X.cur = () => (PR.reader && PR.reader.current ? PR.reader.current() : null);
  X.content = () => PR.reader.contentEl();
  X.root = () => document.getElementById('reader');
  X.online = () => navigator.onLine !== false;

  /** Title of chapter i of the open book (continuation parts use their first part's title). */
  X.chTitle = function (book, i) {
    const R = X.R();
    const cur = X.cur();
    if (R.chTitle && cur && cur.book && book && cur.book.id === book.id) return R.chTitle(i);
    const chs = (book && book.chapters) || [];
    let j = i; while (j > 0 && chs[j] && chs[j].cont) j--;
    return chs[j] ? String(chs[j].title || '').replace(/\s+\(\d+\)$/, '') : '';
  };
  /** Close the reader's menu bar first (it holds a history entry), then run. */
  X.afterMenu = async function () { if (PR.reader && PR.reader.closeMenu) await PR.reader.closeMenu(); };

  /** Give a sheet opened over the page the reader's colours (night/black don't flash a light panel). */
  X.skin = function (el) {
    const root = X.root(); if (!root) return;
    const cs = getComputedStyle(root), v = (n) => cs.getPropertyValue(n).trim();
    const map = { '--bg-3': v('--r-bar'), '--bg-2': v('--r-bg'), '--ink': v('--r-ink'), '--ink-2': v('--r-ink2'), '--line': v('--r-line') };
    for (const [k, val] of Object.entries(map)) if (val) el.style.setProperty(k, val);
    el.style.colorScheme = X.isDark() ? 'dark' : 'light';
  };
  /** Is the reader's page dark? (night, black, or a dark custom colour) */
  X.isDark = function () {
    const root = X.root(); if (!root) return false;
    const t = root.dataset.theme;
    if (t === 'night' || t === 'black') return true;
    if (t !== 'custom') return false;
    const bg = getComputedStyle(root).getPropertyValue('--r-bg').trim();
    const m = /^#?([0-9a-f]{6})$/i.exec(bg);
    if (!m) return false;
    const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b < 110;
  };
  /** Open a sheet in the reader's colours. Returns PR.ui.sheet's { el, close }. */
  X.sheet = function (body, opts = {}) {
    const sh = PR.ui.sheet(body, opts);
    if (X.cur()) { sh.el.classList.add('x-live'); X.skin(sh.el); }
    return sh;
  };

  /** Copy text; falls back to a hidden textarea if the clipboard API is blocked. */
  X.copy = async function (text, msg) {
    try { await navigator.clipboard.writeText(text); PR.ui.toast(msg || 'Copied'); return true; }
    catch (_) {
      const ta = h('textarea', { style: 'position:fixed;opacity:0;left:0;top:0' }); ta.value = text; document.body.append(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (_) {}
      ta.remove(); PR.ui.toast(ok ? msg || 'Copied' : 'Copy is not allowed here');
      return ok;
    }
  };
  /** “text” — Author, Title */
  X.attribution = function (a, book) {
    const author = (book && book.author) || a.author, title = (book && book.title) || a.bookTitle;
    return '“' + String(a.text || '').trim() + '” — ' + [author, title].filter(Boolean).join(', ');
  };

  /* ── Reading the rendered chapter (top-level blocks carry data-b) ── */
  X.blockEl = function (b) {
    const c = X.content(); if (!c) return null;
    const k = c.children[b];
    if (k && +k.dataset.b === b) return k;
    return c.querySelector(':scope > [data-b="' + b + '"]');
  };
  function blockOf(node) {
    const c = X.content();
    let n = node && node.nodeType === 3 ? node.parentNode : node;
    while (n && n.parentNode !== c) { if (n === c || !n.parentNode) return null; n = n.parentNode; }
    return n && n.parentNode === c && n.nodeType === 1 ? n : null;
  }
  const tmpRange = document.createRange();
  /** {b,o} of a DOM point inside the content (isEnd: a point between blocks belongs to the block before). */
  X.locOfPoint = function (node, off, isEnd) {
    const c = X.content();
    if (!c || !c.contains(node)) return null;
    let parentLevel = node === c ? { list: c.childNodes, i: off } : null;
    if (!parentLevel && node.parentNode === c && node.nodeType !== 1) {   // whitespace between blocks
      const i = Array.prototype.indexOf.call(c.childNodes, node);
      parentLevel = { list: c.childNodes, i: isEnd ? i : i + 1 };
    }
    if (parentLevel) {
      const { list, i } = parentLevel;
      if (isEnd) { for (let j = i - 1; j >= 0; j--) if (list[j].nodeType === 1) return { b: +list[j].dataset.b || 0, o: list[j].textContent.length }; return { b: 0, o: 0 }; }
      for (let j = i; j < list.length; j++) if (list[j].nodeType === 1) return { b: +list[j].dataset.b || 0, o: 0 };
      const last = c.lastElementChild; return last ? { b: +last.dataset.b || 0, o: last.textContent.length } : null;
    }
    const block = blockOf(node); if (!block) return null;
    try { tmpRange.setStart(block, 0); tmpRange.setEnd(node, off); } catch (_) { return null; }
    return { b: +block.dataset.b || 0, o: tmpRange.toString().length };
  };
  /** Text of one block from offset `from` to `to` (textContent offsets). List items and table cells
   *  become separate lines: textContent alone glues them together ("Sales skillsMusical talents"). */
  function blockSlice(el, from, to) {
    if (!el.querySelector('li, td, th')) return X.squash(el.textContent.slice(from, to));
    const parts = []; let pos = 0, item = null, buf = '';
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const len = n.data.length, s = Math.max(from - pos, 0), e = Math.min(to - pos, len);
      const it = n.parentElement.closest('li, td, th');
      if (it !== item) { if (buf) parts.push(buf); buf = ''; item = it; }
      if (e > s) buf += n.data.slice(s, e);
      pos += len; if (pos >= to) break;
    }
    if (buf) parts.push(buf);
    return parts.map(X.squash).filter(Boolean).join('\n');
  }
  /** Plain text between two positions of the rendered chapter (paragraphs joined by a blank line). */
  X.textBetween = function (start, end) {
    const out = [];
    for (let b = start.b; b <= end.b; b++) {
      const el = X.blockEl(b); if (!el) continue;
      const t = el.textContent;
      const s = blockSlice(el, b === start.b ? start.o : 0, b === end.b ? end.o : t.length);
      if (s) out.push(s);
    }
    return out.join('\n\n');
  };
  /** Up to n characters before start / after end (for re-anchoring). */
  X.context = function (start, end, n = 32) {
    let pre = '', suf = '';
    for (let b = start.b; b >= 0 && pre.length < n; b--) {
      const el = X.blockEl(b); if (!el) break;
      const t = el.textContent; pre = (b === start.b ? t.slice(0, start.o) : t + ' ') + pre;
    }
    const last = X.content() ? X.content().children.length : 0;
    for (let b = end.b; b < last + 1 && suf.length < n; b++) {
      const el = X.blockEl(b); if (!el) break;
      const t = el.textContent; suf += (b === end.b ? t.slice(end.o) : ' ' + t);
    }
    return { prefix: X.squash(pre).slice(-n), suffix: X.squash(suf).slice(0, n) };
  };
  /** Book fraction (0..1) of a position in the rendered chapter. */
  X.pctOf = function (book, ch, loc) {
    const c = X.content();
    let before = 0;
    if (c) for (const el of c.children) { const b = +el.dataset.b; if (b >= loc.b) break; before += el.textContent.length; }
    before += loc.o || 0;
    if (book.charsTotal > 0 && book.chOffsets && book.chOffsets[ch] != null) return Math.max(0, Math.min(1, (book.chOffsets[ch] + before) / book.charsTotal));
    const n = (book.chapters || []).length || 1, chars = ((book.chapters || [])[ch] || {}).chars || 1;
    return Math.max(0, Math.min(1, (ch + Math.min(1, before / chars)) / n));
  };

  /* ── Annotation store layer ── */
  let list = [];            // annotations of the open book (including soft-deleted ones)
  let listFor = null;       // bookId the list belongs to
  let loading = null;       // Promise while loading
  X.list = () => list;
  X.live = () => list.filter((a) => !a.deletedAt);

  X.load = function (bookId) {
    listFor = bookId;
    loading = PR.store.annotations(bookId).then((rows) => { if (listFor === bookId) list = rows || []; return list; })
      .catch((e) => { console.warn('[extras] annotations', e); list = []; return list; });
    return loading;
  };
  X.ready = () => loading || Promise.resolve(list);

  /** Keep book.counts {highlight, quote, page, note} in step with the store. */
  X.recount = async function (bookId) {
    const rows = bookId === listFor ? list : await PR.store.annotations(bookId).catch(() => []);
    const counts = { highlight: 0, quote: 0, page: 0, note: 0 };
    for (const a of rows) if (!a.deletedAt && counts[a.kind] != null) counts[a.kind]++;
    await PR.store.patchBook(bookId, { counts }).catch(() => {});
    const cur = X.cur(); if (cur && cur.bookId === bookId && cur.book) cur.book.counts = counts;
    return counts;
  };
  function changed(bookId) {
    X.recount(bookId).finally(() => PR.bus.emit('annotations:changed', { bookId, src: 'extras' }));
  }

  /**
   * Create an annotation at a span of the rendered chapter.
   * f: { kind, start:{b,o}, end:{b,o}|null, color?, note?, text? }  (ch/book come from the open book)
   */
  X.create = async function (f) {
    const cur = X.cur(); if (!cur) return null;
    const book = cur.book, ch = cur.ch, now = Date.now();
    const end = f.end || null;
    let text = f.text != null ? f.text : X.textBetween(f.start, end || f.start);
    if (text.length > 1000) text = text.slice(0, 999) + '…';
    const ctx = X.context(f.start, end || f.start);
    const a = {
      id: PR.util.uid(), bookId: cur.bookId, kind: f.kind,
      ch, start: { b: f.start.b, o: f.start.o }, end: end ? { b: end.b, o: end.o } : null,
      text, prefix: ctx.prefix, suffix: end ? ctx.suffix : '',
      note: f.note || '', color: f.color || null, tags: f.tags || [],
      chTitle: X.chTitle(book, ch), bookTitle: book.title || '', author: book.author || '',
      pct: +X.pctOf(book, ch, f.start).toFixed(4),
      createdAt: now, updatedAt: now, deletedAt: null,
    };
    await PR.store.putAnnotation(a);
    if (listFor === a.bookId) list.push(a);
    changed(a.bookId);
    return a;
  };
  /** Change fields of an annotation (note, color, kind, …). */
  X.update = async function (a, patch) {
    const next = Object.assign({}, a, patch, { updatedAt: Date.now() });
    await PR.store.putAnnotation(next);
    if (listFor === a.bookId) { const i = list.findIndex((x) => x.id === a.id); if (i >= 0) list[i] = next; else list.push(next); }
    changed(a.bookId);
    return next;
  };
  /** Soft-delete (deletedAt) with an Undo toast. Several at once: one toast. */
  X.remove = async function (items, opts = {}) {
    items = [].concat(items).filter(Boolean);
    if (!items.length) return;
    const now = Date.now(), done = [];
    for (const a of items) done.push(await X.update(a, { deletedAt: now }));
    if (opts.silent) return;
    const what = items.length === 1 ? X.KIND[items[0].kind] + ' deleted' : items.length + ' items deleted';
    let t = null;
    const undo = async () => { if (t) t.remove(); for (const a of done) await X.update(a, { deletedAt: null }); };
    X.remember(undo);
    t = PR.ui.toast(opts.msg || what, { action: { label: 'Undo', run: () => X.forget(undo) && undo() } });
  };

  /* ── Undo history (Cmd/Ctrl+Z in the reader, and the Undo button in toasts) ──
   * Each entry is a function that reverses one action. Kept in memory only, last 20. */
  const undoStack = [];
  X.remember = function (fn) { undoStack.push(fn); if (undoStack.length > 20) undoStack.shift(); };
  /** Drop an entry (used when its toast's Undo button runs it). Returns true. */
  X.forget = function (fn) { const i = undoStack.lastIndexOf(fn); if (i >= 0) undoStack.splice(i, 1); return true; };
  X.undo = async function () {
    const fn = undoStack.pop();
    if (!fn) { PR.ui.toast('Nothing to undo'); return; }
    await fn();
    PR.ui.toast('Undone');
  };
  /** Create a highlight/quote and offer Undo right away (toast + Cmd/Ctrl+Z). */
  X.createWithUndo = async function (f, msg) {
    const a = await X.create(f);
    if (!a) return a;
    let t = null;
    const undo = () => { if (t) t.remove(); return X.remove(a, { silent: true }); };
    X.remember(undo);
    t = PR.ui.toast(msg, { action: { label: 'Undo', run: () => X.forget(undo) && undo() } });
    return a;
  };
  /** Change an annotation and remember how to change it back. */
  X.updateWithUndo = async function (a, patch, msg) {
    const before = {}; for (const k of Object.keys(patch)) before[k] = a[k];
    const next = await X.update(a, patch);
    let t = null;
    const undo = () => { if (t) t.remove(); return X.update(next, before); };
    X.remember(undo);
    if (msg) t = PR.ui.toast(msg, { action: { label: 'Undo', run: () => X.forget(undo) && undo() } });
    return next;
  };

  /* ── Re-anchoring (the book was re-converted and {b,o} no longer points at the same words) ── */
  /** Does the stored span still hold the stored text? */
  function stillMatches(a, r) {
    if (!a.text) return true;
    const want = X.norm(a.text.replace(/…$/, ''));
    if (!want) return true;
    if (!a.end) {   // page bookmark / note: compare the first characters of the page
      const el = X.blockEl(a.start.b); if (!el) return false;
      const t = el.textContent; let o = a.start.o;
      while (o > 0 && /[\p{L}\p{N}]/u.test(t[o - 1])) o--;   // excerpts start at a whole word
      let got = t.slice(o);
      for (let b = a.start.b + 1; got.length < 200; b++) { const n = X.blockEl(b); if (!n) break; got += n.textContent; }
      const w = want.slice(0, 40);
      return X.norm(got).startsWith(w);
    }
    const got = X.norm(r ? r.toString() : '');
    return a.text.endsWith('…') ? got.startsWith(want) : got === want;
  }
  /** Index of the chapter text with whitespace removed → positions back to {b,o}. Built only when needed. */
  function chapterIndex() {
    const c = X.content(); const chars = [], bs = [], os = [];
    for (const el of c.children) {
      const b = +el.dataset.b || 0, t = el.textContent;
      for (let i = 0; i < t.length; i++) { const ch = t[i]; if (!/\s/.test(ch)) { chars.push(ch); bs.push(b); os.push(i); } }
    }
    return { s: chars.join(''), bs, os };
  }
  /** Find a's text in the rendered chapter. Returns {start, end} or null. */
  function locate(a, idx) {
    const want = X.norm(a.text.replace(/…$/, '')).slice(0, a.end ? 400 : 40);
    if (!want) return null;
    const pre = X.norm(a.prefix || ''), hits = [];
    for (let i = idx.s.indexOf(want); i >= 0 && hits.length < 50; i = idx.s.indexOf(want, i + 1)) hits.push(i);
    if (!hits.length) return null;
    // Prefer the hit whose preceding text matches the stored prefix, then the one nearest the old block.
    const score = (i) => {
      let k = 0; while (k < pre.length && i - 1 - k >= 0 && idx.s[i - 1 - k] === pre[pre.length - 1 - k]) k++;
      return k * 1000 - Math.abs(idx.bs[i] - a.start.b);
    };
    hits.sort((x, y) => score(y) - score(x));
    const i = hits[0];
    const start = { b: idx.bs[i], o: idx.os[i] };
    if (!a.end) return { start, end: null };
    const fullLen = a.text.endsWith('…') ? null : X.norm(a.text).length;
    const j = fullLen ? Math.min(idx.s.length - 1, i + fullLen - 1) : Math.min(idx.s.length - 1, i + want.length - 1);
    return { start, end: { b: idx.bs[j], o: idx.os[j] + 1 } };
  }

  /* ── Painting highlights on the rendered chapter ── */
  let ranges = new Map();   // annotation id → live Range (rendered chapter only)
  let paintTok = 0;
  X.ranges = () => ranges;

  function clearPaint() {
    ranges = new Map();
    if (hasHL) { for (const n of [...X.COLORS, 'quote', 'noted']) CSS.highlights.delete('pr-' + n); }
  }
  function unwrapMarks() {
    const c = X.content(); if (!c) return false;
    const marks = c.querySelectorAll('mark.x-hl'); if (!marks.length) return false;
    const parents = new Set();
    for (const m of marks) { parents.add(m.parentNode); m.replaceWith(...m.childNodes); }
    for (const p of parents) if (p && p.isConnected) p.normalize();
    return true;
  }
  /** <mark> fallback: wrap every text node piece inside the range. */
  function wrapRange(r, a) {
    const rootNode = r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer.parentNode : r.commonAncestorContainer;
    const w = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) if (r.intersectsNode(n)) nodes.push(n);
    for (let n of nodes) {
      const s = n === r.startContainer ? r.startOffset : 0;
      const e = n === r.endContainer ? r.endOffset : n.data.length;
      if (s >= e || !n.data.slice(s, e).trim()) continue;
      if (e < n.data.length) n.splitText(e);
      if (s > 0) n = n.splitText(s);
      const m = document.createElement('mark');
      m.className = 'x-hl x-' + (a.color || 'quote') + (a.note ? ' x-noted' : '');
      m.dataset.id = a.id;
      n.parentNode.insertBefore(m, n); m.append(n);
    }
  }

  /** Repaint the highlights of the chapter on screen (on 'reader:chapter' and after changes). */
  X.paint = async function () {
    const tok = ++paintTok;
    const cur = X.cur();
    clearPaint();
    if (!cur || cur.ch < 0 || listFor !== cur.bookId) return;
    await X.ready();
    if (tok !== paintTok) return;
    const now = X.cur(); if (!now || now.ch !== cur.ch || now.bookId !== cur.bookId) return;
    document.documentElement.dataset.prHl = X.isDark() ? 'dark' : 'light';
    const hadMarks = !hasHL && unwrapMarks();
    const ch = cur.ch;
    let idx = null; const fixes = [];
    const mine = X.live().filter((a) => a.ch === ch);
    for (const a of mine) {
      let r = a.end ? PR.reader.rangeFor(ch, a.start, a.end) : null;
      if (!stillMatches(a, r)) {
        idx = idx || chapterIndex();
        const f = locate(a, idx);
        if (!f) continue;   // not found in this chapter: keep the record, don't paint it
        fixes.push([a, f]);
        if (a.end) r = PR.reader.rangeFor(ch, f.start, f.end);
      }
      if (a.end && r && !r.collapsed && (a.kind === 'highlight' || a.kind === 'quote')) ranges.set(a.id, r);
    }
    const byId = new Map(mine.map((a) => [a.id, a]));
    if (hasHL) {
      const groups = {};
      for (const [id, r] of ranges) {
        const a = byId.get(id);
        const g = a.color && X.COLORS.includes(a.color) ? a.color : 'quote';
        (groups[g] = groups[g] || []).push(r);
        if (a.note && a.note.trim()) (groups.noted = groups.noted || []).push(r);
      }
      for (const [g, rs] of Object.entries(groups)) {
        const hl = new Highlight(...rs);
        hl.priority = g === 'noted' ? 2 : 1;
        CSS.highlights.set('pr-' + g, hl);
      }
    } else if (ranges.size || hadMarks) {
      for (const id of ranges.keys()) {
        const a = byId.get(id), fix = fixes.find((x) => x[0] === a);
        const r = PR.reader.rangeFor(ch, fix ? fix[1].start : a.start, fix ? fix[1].end : a.end);   // fresh: earlier wraps split nodes
        if (r) wrapRange(r, a);
      }
      PR.reader.relayout();
    }
    // Save re-anchored positions (quietly; one event at the end).
    if (fixes.length) {
      for (const [a, f] of fixes) {
        const next = Object.assign({}, a, { start: f.start, end: f.end || null, updatedAt: Date.now() });
        await PR.store.putAnnotation(next).catch(() => {});
        const i = list.findIndex((x) => x.id === a.id); if (i >= 0) list[i] = next;
      }
      PR.bus.emit('annotations:changed', { bookId: cur.bookId, reanchored: true });
    }
    X.updateMarkers();
  };

  /** The annotation (highlight/quote) drawn under a screen point, or null. */
  X.hitAt = function (x, y, target) {
    if (!hasHL) {
      const m = target && target.closest && target.closest('mark.x-hl');
      return m ? X.live().find((a) => a.id === m.dataset.id) || null : null;
    }
    let best = null, bestLen = Infinity;
    for (const [id, r] of ranges) {
      for (const rc of r.getClientRects()) {
        if (x >= rc.left - 1 && x <= rc.right + 1 && y >= rc.top - 2 && y <= rc.bottom + 2) {
          const len = r.toString().length;
          if (len < bestLen) { bestLen = len; best = id; }
          break;
        }
      }
    }
    return best ? X.live().find((a) => a.id === best) || null : null;
  };
  /** Range of an annotation in the rendered chapter (painted one if available). */
  X.rangeOf = function (a) {
    if (ranges.has(a.id)) return ranges.get(a.id);
    const cur = X.cur();
    return cur && a.end ? PR.reader.rangeFor(cur.ch, a.start, a.end) : null;
  };

  /* ── Page markers: dog-ear (page bookmark) and the note pin ── */
  let dogBtn = null, pinBtn = null, pageAnnos = { page: [], note: [] };
  function buildMarkers() {
    const slots = PR.reader.slots;
    dogBtn = h('button.x-dogear', { type: 'button', 'aria-label': 'Bookmark this page (B)', title: 'Bookmark this page (B)', 'aria-pressed': 'false', onclick: () => X.toggleBookmark() },
      h('i.x-ribbon', { 'aria-hidden': 'true' }));
    slots.dogear.append(dogBtn);
    pinBtn = h('button.x-pin', { type: 'button', hidden: true, onclick: () => X.openNotes({ page: true }) }, X.icon('newnote'), h('span'));
    slots.overlay.append(pinBtn);
  }
  /** Which page bookmarks / notes sit on the page on screen. */
  function onThisPage(kind) {
    const cur = X.cur(); if (!cur || cur.ch < 0) return [];
    const mine = X.live().filter((a) => a.kind === kind && a.ch === cur.ch);
    if (!mine.length) return [];
    const pr = PR.reader.pageLocRange(); if (!pr) return [];
    return mine.filter((a) => X.cmp(a.start, pr.start) >= 0 && X.cmp(a.start, pr.end) <= 0);
  }
  X.updateMarkers = function () {
    if (!dogBtn) return;
    pageAnnos = { page: onThisPage('page'), note: onThisPage('note') };
    const on = pageAnnos.page.length > 0;
    dogBtn.classList.toggle('on', on);
    dogBtn.setAttribute('aria-pressed', String(on));
    const label = on ? 'Remove page bookmark (B)' : 'Bookmark this page (B)';
    dogBtn.setAttribute('aria-label', label); dogBtn.title = label;
    const n = pageAnnos.note.length;
    pinBtn.hidden = !n;
    if (n) { pinBtn.lastChild.textContent = n > 1 ? String(n) : ''; pinBtn.setAttribute('aria-label', n + (n > 1 ? ' notes' : ' note') + ' on this page'); pinBtn.title = pinBtn.getAttribute('aria-label'); }
  };
  /** ~120 characters of the page from its first visible word (a word split over two pages starts whole). */
  X.pageExcerpt = function (start, n = 120) {
    let text = '';
    for (let b = start.b; text.length < n; b++) {
      const el = X.blockEl(b); if (!el) break;
      const t = el.textContent;
      let o = b === start.b ? start.o : 0;
      while (o > 0 && /[\p{L}\p{N}]/u.test(t[o - 1])) o--;
      text += (text ? ' ' : '') + X.squash(t.slice(o));
    }
    return text.length > n ? text.slice(0, n).replace(/\s+\S*$/, '') + '…' : text;
  };
  /** Dog-ear tap / B key: bookmark the page on screen, or remove its bookmark. */
  X.toggleBookmark = async function () {
    const cur = X.cur(); if (!cur || cur.ch < 0) return;
    await X.ready();
    const here = onThisPage('page');
    if (here.length) { await X.remove(here, { msg: 'Page bookmark removed' }); return; }
    const pr = PR.reader.pageLocRange(); if (!pr) return;
    const start = pr.start;
    await X.create({ kind: 'page', start, end: null, text: X.pageExcerpt(start) });
    PR.ui.toast('Page bookmarked');
  };

  /* ── "This book's notes" sheet ── */
  const TABS = [['all', 'All'], ['highlight', 'Highlights'], ['note', 'Notes'], ['mark', 'Bookmarks']];
  function tabMatch(tab, a) {
    if (tab === 'all') return true;
    if (tab === 'highlight') return a.kind === 'highlight' || a.kind === 'quote';
    if (tab === 'note') return a.kind === 'note' || !!(a.note && a.note.trim());
    return a.kind === 'page' || a.kind === 'quote';
  }
  const byPos = (x, y) => (x.ch - y.ch) || X.cmp(x.start, y.start) || (x.createdAt - y.createdAt);

  /** opts.page: show only the notes on the page on screen. */
  X.openNotes = async function (opts = {}) {
    const cur = X.cur(); if (!cur) return;
    await X.afterMenu();
    await X.ready();
    const book = cur.book;
    let tab = opts.tab || 'all', sh = null;
    const pageOnly = opts.page ? new Set(pageAnnos.note.map((a) => a.id)) : null;
    const body = h('div.x-sheet.x-notes');
    const listEl = h('div.x-list');
    const tabsEl = h('div.x-tabs', { role: 'tablist' });

    function render() {
      const all = X.live().filter((a) => !pageOnly || pageOnly.has(a.id)).sort(byPos);
      tabsEl.textContent = '';
      if (!pageOnly) for (const [k, label] of TABS) {
        const n = all.filter((a) => tabMatch(k, a)).length;
        tabsEl.append(h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; render(); } }, label, h('small', { text: ' ' + n })));
      }
      const items = all.filter((a) => tabMatch(tab, a));
      listEl.textContent = '';
      if (!items.length) {
        listEl.append(h('p.x-empty', { text: pageOnly ? 'No notes on this page.' : tab === 'all'
          ? 'Nothing yet. Select text to highlight it or save a quote, tap the top-right corner to bookmark a page, or add a note.'
          : 'Nothing here yet.' }));
        return;
      }
      let lastCh = null;
      for (const a of items) {
        const t = a.chTitle || X.chTitle(book, a.ch);
        if (t !== lastCh) { lastCh = t; listEl.append(h('div.x-group', { text: t || 'Chapter ' + (a.ch + 1) })); }
        listEl.append(item(a));
      }
    }
    function item(a) {
      const go = () => { sh.close(); PR.reader.goTo(Object.assign({ ch: a.ch }, a.start)); };
      const color = a.kind === 'highlight' || a.kind === 'quote' ? a.color || 'quote' : a.kind;
      const textEl = !a.text || a.kind === 'note' ? null : a.kind === 'page' ? h('div.x-snip', { text: a.text }) : h('div.x-q', null, h('span', { text: a.text }));
      return h('div.x-item.x-c-' + color, { dataset: { id: a.id } },
        h('button.x-item-main', { type: 'button', onclick: go, title: 'Go to this place' },
          h('div.x-meta', null, h('span.x-kind', { text: X.KIND[a.kind] }), h('span', { text: Math.round((a.pct || 0) * 100) + '%' })),
          textEl,
          a.note && a.note.trim() ? h('div.x-note', { text: a.note }) : null,
          a.kind === 'note' && a.text ? h('div.x-ctx', { text: a.text }) : null),
        h('div.x-item-acts', null,
          a.kind !== 'page' ? X.iconBtn('newnote', a.note ? 'Edit note' : 'Add note', () => X.sel.editNote({ anno: a }).then(render)) : null,
          a.text && a.kind !== 'page' && a.kind !== 'note' ? X.iconBtn('copy', 'Copy with attribution', () => X.copy(X.attribution(a, book), 'Quote copied')) : null,
          X.iconBtn('trash', 'Delete', async () => { await X.remove(a); render(); })));
    }

    const head = h('div.x-head', null,
      h('div', null, h('h3', { text: pageOnly ? 'Notes on this page' : 'Notes & highlights' }), h('small', { text: [book.title, book.author].filter(Boolean).join(' · ') })),
      X.iconBtn('close', 'Close', () => sh.close()));
    const acts = h('div.x-acts', null,
      h('button', { type: 'button', onclick: () => { sh.close(); X.sel.newNote(); } }, X.icon('newnote'), h('span', { text: 'New note here' })),
      pageOnly ? null : h('button', { type: 'button', onclick: () => X.exportBook(book) }, X.icon('export'), h('span', { text: 'Export Markdown' })));
    body.append(head, acts, tabsEl, listEl);
    render();
    sh = X.sheet(body, { side: true, label: 'Notes and highlights' });
    const off = PR.bus.on('annotations:changed', (d) => { if (!sh.el.isConnected) { off(); return; } if (!d.reanchored) X.ready().then(render); });
  };

  /* ── Markdown export ── */
  const COLOR_TAG = { yellow: '#yellow', green: '#green', blue: '#blue', pink: '#pink' };
  /** Markdown for a book's annotations: # Title — Author, ## Chapter, > quote, **Note:** … */
  X.toMarkdown = function (book, annos) {
    const items = annos.filter((a) => !a.deletedAt).sort(byPos);
    let md = '# ' + (book.title || 'Untitled') + (book.author ? ' — ' + book.author : '') + '\n\n';
    md += '*Exported from Paper Reader on ' + PR.util.day() + ' · ' + items.length + ' item' + (items.length === 1 ? '' : 's') + '*\n\n';
    let ch = null;
    for (const a of items) {
      const t = a.chTitle || X.chTitle(book, a.ch) || 'Chapter ' + (a.ch + 1);
      if (t !== ch) { ch = t; md += '## ' + t + '\n\n'; }
      const pct = Math.round((a.pct || 0) * 100) + '%';
      if (a.kind === 'page') { md += '- 🔖 Page bookmark (' + pct + ')' + (a.text ? ': “' + a.text.trim() + '”' : '') + '\n\n'; continue; }
      if (a.kind === 'note') {
        md += '**Note** (' + pct + '): ' + String(a.note || '').trim() + '\n\n';
        if (a.text) md += '*On the page: “' + a.text.trim() + '”*\n\n';
        continue;
      }
      md += String(a.text || '').trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      if (a.note && a.note.trim()) md += '**Note:** ' + a.note.trim() + '\n\n';
      const tags = [a.kind === 'quote' ? '#quote' : '#highlight', COLOR_TAG[a.color]].filter(Boolean).join(' ');
      md += '*' + tags + ' · ' + pct + '*\n\n';
    }
    return md;
  };
  /** Copy the Markdown to the clipboard AND download it as a .md file (call from a click). */
  X.exportBook = function (book) {
    const items = X.live();
    if (!items.length) { PR.ui.toast('Nothing to export yet'); return; }
    const md = X.toMarkdown(book, items);
    const name = ((book.title || 'Book') + ' — notes').replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.md';
    const copied = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(md).then(() => true, () => false) : Promise.resolve(false);
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = h('a', { href: url, download: name, hidden: true });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);   // one-off, after the download has started
    copied.then((ok) => PR.ui.toast((ok ? 'Copied and saved ' : 'Saved ') + '“' + name + '”'));
  };

  /* ── Tapping a highlight opens its popover ── */
  function hookTaps() {
    const root = X.root();
    let d = null;
    root.addEventListener('pointerdown', (e) => {
      d = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
    }, { capture: true, passive: true });
    root.addEventListener('pointerup', (e) => {
      const s = d; d = null;
      if (!s || e.pointerId !== s.id || !X.cur()) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) >= 10 || e.timeStamp - s.t >= 500) return;
      if (root.classList.contains('r-menu-open') || !(e.target.closest && e.target.closest('.r-clip'))) return;
      if (X.sel && X.sel.isOpen()) return;   // the toolbar's own outside-tap handling deals with it
      const sel = getSelection(); if (sel && !sel.isCollapsed && String(sel).trim()) return;
      if (e.target.closest('a[href]')) return;   // footnote links keep working
      const a = X.hitAt(e.clientX, e.clientY, e.target);
      if (!a) return;
      e.stopPropagation();   // the reader must not turn the page
      X.sel.showForAnno(a);
    }, { capture: true, passive: true });
  }

  /* ── Reader toolbar buttons (top menu bar) ── */
  function buildToolbar() {
    const tb = PR.reader.slots.toolbar; if (!tb) return;
    tb.append(
      X.iconBtn('search', 'Search in book (/)', () => X.search && X.search.open(), 'x-tb-search'),
      X.iconBtn('notes', 'Notes & highlights', () => X.openNotes(), 'x-tb-notes'),
      X.iconBtn('newnote', 'New note on this page (N)', () => X.afterMenu().then(() => X.sel.newNote()), 'x-tb-newnote'));
  }

  /* ── Wiring ── */
  function onOpened(d) { X.load(d.bookId); }
  function onClosed() { listFor = null; list = []; loading = null; clearPaint(); pageAnnos = { page: [], note: [] }; if (dogBtn) X.updateMarkers(); }
  function onChanged(d) {
    // Someone else (homepage, backup restore) changed annotations: keep book.counts right.
    if (!d.src && !d.reanchored && d.bookId) X.recount(d.bookId);
    const cur = X.cur();
    if (!cur || d.reanchored) return;
    if (d.bookId && d.bookId !== cur.bookId) return;
    X.load(cur.bookId).then(() => X.paint());
  }

  PR.extras = {
    _: X,
    init() {
      if (!PR.reader || !PR.reader.slots) { console.warn('[extras] reader missing'); return; }
      buildMarkers();
      buildToolbar();
      hookTaps();
      PR.bus.on('reader:opened', onOpened);
      PR.bus.on('reader:closed', onClosed);
      PR.bus.on('reader:chapter', () => X.paint());
      PR.bus.on('reader:page', () => { if (X.live().some((a) => a.kind === 'page' || a.kind === 'note') || dogBtn.classList.contains('on') || !pinBtn.hidden) X.updateMarkers(); });
      PR.bus.on('annotations:changed', onChanged);
      PR.bus.on('reader:bookmark', () => X.toggleBookmark());
      PR.bus.on('reader:key', (d) => {
        if (d.key === '/') X.search && X.search.open();
        else if (d.key === 'n' || d.key === 'N') X.sel.newNote();
      });
      PR.bus.on('settings:changed', (d) => { if (d.scope === 'reader' && X.cur()) document.documentElement.dataset.prHl = X.isDark() ? 'dark' : 'light'; });
      for (const m of [X.sel, X.search, X.stats]) if (m && m.init) { try { m.init(); } catch (e) { console.error('[extras]', e); } }
    },
    /** Fill the #stats screen (stats.js). */
    renderStats(el) { return X.stats ? X.stats.render(el) : null; },
    /** Annotations of a book (from the store; includes soft-deleted ones). */
    annotations: (bookId) => PR.store.annotations(bookId),
    /** Markdown for a book's annotations (same format as the in-reader export). */
    toMarkdown: (book, annos) => X.toMarkdown(book, annos),
    /** Recompute book.counts from the store (e.g. after the homepage edited annotations). */
    recount: (bookId) => X.recount(bookId),
  };
})();
