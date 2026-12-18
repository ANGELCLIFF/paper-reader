/* Paper Reader: shared contract.
 * Every module builds against the shapes and APIs below. Change this file only by agreement:
 * it is the "plug" that converter, reader, homepage and extras connect through.
 *
 * Global namespace: window.PR
 *   PR.bus       tiny event bus (this file)
 *   PR.util      helpers (this file)
 *   PR.store     IndexedDB access            (js/store.js)
 *   PR.settings  global + per-book settings  (js/settings.js)
 *   PR.ui        toast / dialog / sheet       (js/ui.js)
 *   PR.router    #hash routes                 (js/router.js)
 *   PR.convert   file -> ConvertedBook        (js/convert/client.js, runs js/worker.js)
 *   PR.reader    the reading view             (js/reader/*.js)
 *   PR.extras    highlights, notes, bookmarks, search, stats (js/extras/*.js)
 *   PR.home      Finder-style homepage, import queue, backup (js/home/*.js)
 *
 * ── Data shapes ─────────────────────────────────────────────────────────────
 *
 * Locator (a position inside a book, survives font/size/screen changes):
 *   { ch: number,   // chapter index (index into chapters store for that book)
 *     b:  number,   // block index: the data-b attribute of a top-level block in that chapter's HTML
 *     o:  number }  // character offset into that block's textContent
 *
 * Chapter HTML rules (produced by the converter, rendered by the reader):
 *   - Every top-level element carries data-b="0..n-1" in order.
 *   - Allowed tags: h1 h2 h3 h4 p blockquote ul ol li figure figcaption img hr pre code table thead tbody tr th td
 *     em strong sup sub br aside a span(.label) small.
 *     Classes allowed: p.center p.small p.attrib hr.scene aside.note span.label li.task
 *     Attributes allowed besides data-b/class/id/href/src/alt: ol[start] (digits only), td/th[colspan|rowspan].
 *   - No inline styles, scripts, event handlers or remote URLs.
 *   - Images: <img src="res:KEY" alt="">, KEY found in the images store for that book.
 *   - Footnotes: <aside class="note" id="n1"> ... and references <sup><a href="#n1">1</a></sup>.
 *   - A chapter is at most ~50k characters; longer chapters are cut at block boundaries and the
 *     following parts have cont:true (they share the TOC entry of the first part).
 *
 * ConvertedBook (what PR.convert.convertFile resolves to):
 *   { hash: string,              // SHA-256 hex of the original file bytes
 *     format: 'pdf'|'epub'|'txt'|'md'|'docx'|'html'|'fb2',
 *     meta: { title, author, lang, titleSource },   // lang like 'en'; titleSource 'meta'|'filename'|'content'
 *     toc: [{ title, level, ch, b }],               // level 1..3; ch/b = where it points
 *     chapters: [{ title, html, chars, cont }],
 *     images: [{ key, blob, w, h }],
 *     coverKey: string|null,     // key into images, or null (homepage draws a generated cover)
 *     thumb: Blob|null,          // ~300px wide JPEG/WebP cover thumbnail, made in the worker
 *     anchors: { [id]: { ch, b } },  // where every link target (footnote id) lives; notes can sit in another chapter
 *     warnings: [string],        // 'scanned-pdf' | 'ocr-text' | 'no-toc'
 *     converterVersion: number }
 *
 * DB records: see PR.DB below and js/store.js.
 *
 * Book record (store 'books'):
 *   { id, hash, format, fileName, size, title, author, lang, titleSource,
 *     addedAt, lastReadAt, finishedAt, openedAt,
 *     status: 'toread'|'reading'|'finished'|'dropped'|'wishlist',
 *       // dropped  = started and quit: never listed under Reading or "Continue reading".
 *       //            Opening a dropped book moves it back to 'reading' (with an Undo toast).
 *       // wishlist = only for wishlist entries (below).
 *
 * Wishlist entry (also store 'books'): a book the user doesn't own yet, typed in by hand. No file, no content.
 *   { id, wish: true, status: 'wishlist', title, author, note, priority: boolean,   // priority = red "!"
 *     addedAt, updatedAt, shelves: [], tags: [], format: null, chapters: [], toc: [], charsTotal: 0,
 *     counts: { highlight: 0, quote: 0, page: 0, note: 0 } }      // `hash` is left out (unique index)
 *   Never opened in the reader (open its #book/ID page instead) and not part of "All books" or stats.
 *   Importing a file whose title (+ author when known) matches turns the entry into that book:
 *   same id, wish removed, status 'toread', converted content added.
 *     shelves: [shelfId], tags: [string], rating: 0..5,
 *     coverKey, thumb: Blob|null,
 *     toc: [...], chapters: [{ title, chars, cont }],   // light index, no HTML
 *     anchors: { [id]: { ch, b } },                     // copied from ConvertedBook (footnote targets)
 *     charsTotal, chOffsets: [number],                  // char offset where each chapter starts
 *     pos: { ch, b, o, pct, at } | null,                // last reading position, pct 0..1
 *     counts: { highlight, quote, page, note },
 *     settings: null | { ...reader overrides },
 *     converterVersion, warnings, hasOriginal: boolean }
 *
 * Annotation record (store 'annotations'):
 *   { id, bookId, kind: 'highlight'|'quote'|'page'|'note',
 *     ch, start: {b,o}, end: {b,o}|null,             // page/note: end null
 *     text,                                          // excerpt (≤1000 chars); for page: ~120 chars of the page
 *     prefix, suffix,                                // ≤32 chars each, to re-anchor after re-conversion
 *     note, color: 'yellow'|'green'|'blue'|'pink'|null, tags: [],
 *     chTitle, bookTitle, author, pct,
 *     createdAt, updatedAt, deletedAt: null|number }
 *   Homepage "Notes" lists kind 'note' + highlights/quotes that have a note.
 *   Homepage "Bookmarks" lists kind 'page' (Pages) + kind 'quote' (Quotes).
 *
 * ── Bus events ──────────────────────────────────────────────────────────────
 *   'library:changed'      {}                          a book was added/removed/edited
 *   'settings:changed'     { scope: 'app'|'reader', bookId|null }
 *   'reader:opened'        { bookId }
 *   'reader:closed'        { bookId }
 *   'reader:chapter'       { bookId, ch, el }          chapter DOM was (re)rendered; el = content element
 *   'reader:page'          { bookId, ch, page, pages, pct, userTurn }   after every page turn / scroll settle;
 *                          userTurn: true for taps/swipes/keys/wheel/scrolling (incl. turning into the next
 *                          chapter), false for goTo/open/relayout. page/pages are per chapter part.
 *   'reader:position'      { bookId, loc, pct }        debounced, when position is saved
 *   'annotations:changed'  { bookId }
 *   'reader:bookmark'      { bookId, loc }             user pressed the bookmark key (b)
 *   'reader:key'           { bookId, key }             any other unhandled single-letter key in the reader
 *
 * ── Routes (#hash) ──────────────────────────────────────────────────────────
 *   #home/library  #home/notes  #home/bookmarks  #home/wishlist   (optional ?shelf=..&tag=..&book=..&type=..&f=dropped&prio=1)
 *   #book/ID  #read/ID  #settings  #stats  #import
 */
(function () {
  'use strict';
  const PR = (window.PR = window.PR || {});

  PR.VERSION = '0.1.0';
  PR.CONVERTER_VERSION = 2;   // v2: keeps bold/italic, better page joins, captions, footnotes (QA round 1)

  PR.DB = {
    name: 'paper-reader',
    version: 1,
    stores: {
      books:       { keyPath: 'id', indexes: { hash: { unique: true }, addedAt: {}, lastReadAt: {}, status: {} } },
      chapters:    { keyPath: ['bookId', 'i'], indexes: { bookId: {} } },          // { bookId, i, title, html, chars, cont }
      images:      { keyPath: ['bookId', 'key'], indexes: { bookId: {} } },        // { bookId, key, blob, w, h }
      originals:   { keyPath: 'bookId' },                                          // { bookId, blob, fileName, type }
      annotations: { keyPath: 'id', indexes: { bookId: {}, kind: {}, updatedAt: {} } },
      sessions:    { keyPath: 'id', autoIncrement: true, indexes: { bookId: {}, day: {} } }, // { bookId, day, start, end, ms, pages, chars }
      shelves:     { keyPath: 'id' },                                              // { id, name, order }
      kv:          { keyPath: 'k' },                                               // { k, v }: settings, deviceId, onboarded, lastBackupAt, cpm (reading speed, chars/min, saved by the reader)
    },
  };

  PR.FORMATS = ['pdf', 'epub', 'txt', 'md', 'docx', 'html', 'fb2'];

  /* ── Event bus ── */
  const handlers = {};
  PR.bus = {
    on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); return () => PR.bus.off(type, fn); },
    off(type, fn) { handlers[type] = (handlers[type] || []).filter((f) => f !== fn); },
    emit(type, detail) {
      for (const fn of (handlers[type] || []).slice()) {
        try { fn(detail || {}); } catch (e) { console.error('[bus]', type, e); }
      }
    },
  };

  /* ── Utilities ── */
  PR.util = {
    uid() {
      const a = new Uint8Array(10); crypto.getRandomValues(a);
      return Date.now().toString(36) + Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('').slice(0, 12);
    },
    esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },
    debounce(fn, ms) {
      let t; return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); };
    },
    /** Local date as YYYY-MM-DD (never toISOString, which is UTC). */
    day(d = new Date()) {
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    },
    async sha256(buf) {
      const h = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('');
    },
    /** h('div.card#x', {onclick}, children...) tiny element builder; strings become text nodes. */
    h(sel, attrs, ...kids) {
      const m = sel.match(/^([a-z0-9-]+)?(#[\w-]+)?((?:\.[\w-]+)*)$/i) || [];
      const el = document.createElement(m[1] || 'div');
      if (m[2]) el.id = m[2].slice(1);
      if (m[3]) el.className = m[3].slice(1).replace(/\./g, ' ');
      if (attrs) for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'text') el.textContent = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
      for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
      return el;
    },
    pct(x) { return Math.round((x || 0) * 100) + '%'; },
    isWide() { return window.matchMedia('(min-width: 768px)').matches; },
  };
})();
