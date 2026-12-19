/* Paper Reader: homepage shell (PR.home).
 * The Finder-like frame: sidebar · toolbar · content · info panel on wide screens, bottom tabs on a phone.
 * Also owns: home routes, the shared data cache (books, shelves, annotations), covers, popover menus,
 * keyboard handling and drag-and-drop.
 * The screens themselves live in:
 *   library.js  Library (grid/list/columns), Book info page, multi-select, filter sheet
 *   views.js    Notes, Bookmarks, Settings, Stats, first-run welcome
 *   import.js   import queue (#import), re-convert
 *   backup.js   backup export/import */
(function () {
  'use strict';
  const PR = window.PR, U = PR.util, h = U.h;
  const H = (PR.home = PR.home || {});

  /** File-picker filter. Android Chrome treats a picker with no filter as "photos, video and audio too":
   *  it asks for camera + microphone and offers Camera/Camcorder/Sound recorder. Listing the generic
   *  type application/octet-stream avoids that and still lets every file be picked (nothing greyed out).
   *  Other systems keep no filter. */
  H.fileAccept = (exts) => /Android/i.test(navigator.userAgent) ? exts + ',application/octet-stream' : null;
  const BOOK_EXTS = '.epub,.pdf,.txt,.md,.markdown,.docx,.html,.htm,.xhtml,.fb2,.zip,.htmlz,.jpg,.jpeg,.png,.gif,.webp,.svg';
  H.BOOK_ACCEPT = H.fileAccept(BOOK_EXTS);
  H.views = H.views || {};

  /* ── Shared state ─────────────────────────────────────────────────────── */
  const S = (H.state = {
    section: 'library', params: {}, path: 'home/library',
    books: [], byId: new Map(), shelves: [], annos: [], counts: new Map(), loaded: false,
    wish: [],                                               // Wishlist entries (books not owned yet); never in S.books

    shown: [], groupOf: new Map(), shownCounts: new Map(),   // one entry per book, whatever its number of formats
    query: '',
    filters: { status: {}, format: {}, fresh: 0, notes: 0, marks: 0 },   // tri-state: 1 include, -1 exclude
    selecting: false, selected: new Set(), anchorId: null,
    infoOpen: false, infoItem: null, focusId: null,
    phoneSearch: false,
    seed: Math.floor(Math.random() * 1e9),       // for the "random" sort, stable until changed
  });
  const els = (H.els = {});

  /* ── Icons (24px stroke icons, our own static markup) ─────────────────── */
  const ICONS = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
    fwd: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
    down: '<path d="M6.5 9.5L12 15l5.5-5.5"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/>',
    compact: '<rect x="4" y="4" width="4" height="4" rx=".8"/><rect x="10" y="4" width="4" height="4" rx=".8"/><rect x="16" y="4" width="4" height="4" rx=".8"/><rect x="4" y="10" width="4" height="4" rx=".8"/><rect x="10" y="10" width="4" height="4" rx=".8"/><rect x="16" y="10" width="4" height="4" rx=".8"/><rect x="4" y="16" width="4" height="4" rx=".8"/><rect x="10" y="16" width="4" height="4" rx=".8"/><rect x="16" y="16" width="4" height="4" rx=".8"/>',
    covers: '<rect x="4" y="3.5" width="7" height="17" rx="1.2"/><rect x="13" y="3.5" width="7" height="17" rx="1.2"/>',
    list: '<path d="M9.5 6.5h10.5M9.5 12h10.5M9.5 17.5h10.5"/><rect x="3.5" y="5" width="3" height="3" rx=".6"/><rect x="3.5" y="10.5" width="3" height="3" rx=".6"/><rect x="3.5" y="16" width="3" height="3" rx=".6"/>',
    columns: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.8"/><path d="M9 4.5v15M14.5 4.5v15"/>',
    sort: '<path d="M7.5 4.5v15M4 16l3.5 3.5L11 16M16.5 19.5v-15M13 8l3.5-3.5L20 8"/>',
    filter: '<path d="M4 6.5h16M7 12h10M10 17.5h4"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.7v.1"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    minus: '<path d="M6 12h12"/>',
    more: '<path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="3"/>',
    library: '<path d="M4.5 4.5h3.5v15H4.5zM10 4.5h3.5v15H10z"/><path d="M15.6 5.6l3.2-.9 3.7 13.9-3.2.9z"/>',
    reading: '<path d="M3.5 6c3-1 5.8-.8 8.5 1 2.7-1.8 5.5-2 8.5-1v12.5c-3-1-5.8-.8-8.5 1-2.7-1.8-5.5-2-8.5-1z"/><path d="M12 7v12.5"/>',
    toread: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/><path d="M9.5 8h5"/>',
    finished: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l2.8 2.8L16.2 9.6"/>',
    recent: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    note: '<path d="M5.5 3.5h9l4 4v13h-13z"/><path d="M14.5 3.5v4h4M8.5 12h7M8.5 16h5"/>',
    highlight: '<path d="M14 4.5l5.5 5.5-8 8H6v-5.5z"/><path d="M4 20.5h16"/>',
    bookmark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
    page: '<path d="M6 3.5h12v17H6z"/><path d="M13 3.5v6l2-1.5 2 1.5v-6"/>',
    quote: '<path d="M10 7.5H6.8A1.3 1.3 0 005.5 8.8v3.7H10zM10 12.5c0 3-1.4 4.6-4 5.2M18.5 7.5h-3.2A1.3 1.3 0 0014 8.8v3.7h4.5zM18.5 12.5c0 3-1.4 4.6-4 5.2"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
    stats: '<path d="M5 20V11M12 20V4.5M19 20v-6.5"/>',
    import: '<path d="M12 4v10.5M7.5 10L12 14.5 16.5 10M4.5 15.5v4h15v-4"/>',
    shelf: '<path d="M3.5 7.5a2 2 0 012-2h4l2 2.2h7a2 2 0 012 2v7.8a2 2 0 01-2 2h-13a2 2 0 01-2-2z"/>',
    tag: '<path d="M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5z"/><circle cx="8.5" cy="8.5" r="1.3"/>',
    file: '<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/>',
    trash: '<path d="M4.5 7h15M10 4h4M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.8"/><path d="M15.5 8.5V6a1.5 1.5 0 00-1.5-1.5H6A1.5 1.5 0 004.5 6v8A1.5 1.5 0 006 15.5h2.5"/>',
    edit: '<path d="M15 5l4 4L9 19H5v-4z"/><path d="M13 7l4 4"/>',
    refresh: '<path d="M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5v4h-4"/>',
    open: '<path d="M3.5 6c3-1 5.8-.8 8.5 1 2.7-1.8 5.5-2 8.5-1v12.5c-3-1-5.8-.8-8.5 1-2.7-1.8-5.5-2-8.5-1z"/><path d="M12 7v12.5"/>',
    sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.8"/><path d="M9.5 4.5v15"/>',
    select: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12.2l2.8 2.8L16.2 9.5"/>',
    star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4-4.9-2.8-4.9 2.8 1.1-5.4-4-3.7 5.4-.6z"/>',
    export: '<path d="M12 15V4.5M7.5 9L12 4.5 16.5 9M4.5 14v5.5h15V14"/>',
    share: '<circle cx="6.5" cy="12" r="2.3"/><circle cx="17.5" cy="6" r="2.3"/><circle cx="17.5" cy="18" r="2.3"/><path d="M8.5 10.9l7-3.8M8.5 13.1l7 3.8"/>',
    settings2: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    menu: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
    drop: '<path d="M12 3.5v11M7.5 10L12 14.5 16.5 10"/><path d="M3.5 14.5l2-4h3M20.5 14.5l-2-4h-3M3.5 14.5v5h17v-5h-5.5a3 3 0 01-6 0z"/>',
    dropped: '<path d="M3.5 6c3-1 5.8-.8 8.5 1 2.7-1.8 5.5-2 8.5-1v12.5c-3-1-5.8-.8-8.5 1-2.7-1.8-5.5-2-8.5-1z"/><path d="M9 11h6"/>',
    prio: '<path d="M12 4.5v10.5" stroke-width="2.6"/><path d="M12 19.3v.2" stroke-width="3"/>',
    wish: '<path d="M12 19.5s-7.5-4.4-7.5-10a4.1 4.1 0 017.5-2.4 4.1 4.1 0 017.5 2.4c0 5.6-7.5 10-7.5 10z"/>',
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  H.icon = function (name, cls) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'i' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONS[name] || '';
    return s;
  };
  /** Icon-only button with a tooltip/accessible label. */
  H.iconBtn = function (name, label, onclick, extra = {}) {
    const b = h('button.icon' + (extra.cls ? '.' + extra.cls : ''), Object.assign({ type: 'button', title: label, 'aria-label': label, onclick }, extra.attrs || {}), H.icon(name));
    if (extra.pressed != null) b.setAttribute('aria-pressed', String(!!extra.pressed));
    return b;
  };

  /* ── Formatting helpers ───────────────────────────────────────────────── */
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  H.fmt = {
    date(ts) {
      if (!ts) return '';
      const d = new Date(ts), now = new Date();
      return d.getDate() + ' ' + MONTHS[d.getMonth()] + (d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : '');
    },
    ago(ts) {
      if (!ts) return 'never';
      const s = (Date.now() - ts) / 1000;
      if (s < 60) return 'just now';
      if (s < 3600) return Math.floor(s / 60) + ' min ago';
      if (s < 86400) return Math.floor(s / 3600) + ' h ago';
      const days = Math.floor(s / 86400);
      if (days === 1) return 'yesterday';
      if (days < 7) return days + ' days ago';
      return H.fmt.date(ts);
    },
    day(ts) {
      const d = new Date(ts), today = U.day(), y = U.day(new Date(Date.now() - 864e5)), k = U.day(d);
      if (k === today) return 'Today';
      if (k === y) return 'Yesterday';
      return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()] + ', ' + H.fmt.date(ts);
    },
    size(n) {
      if (!n && n !== 0) return '';
      if (n < 1024) return n + ' B';
      if (n < 1048576) return Math.round(n / 1024) + ' KB';
      if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
      return (n / 1073741824).toFixed(1) + ' GB';
    },
    minutes(m) {
      m = Math.max(1, Math.round(m));
      if (m < 60) return m + ' min';
      const hh = Math.floor(m / 60), mm = m % 60;
      return hh + ' h' + (mm ? ' ' + mm + ' min' : '');
    },
    plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); },
  };
  /** Accent- and case-insensitive text for search. */
  H.norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  H.matches = (text, query) => {
    const q = H.norm(query).trim();
    if (!q) return true;
    const t = H.norm(text);
    return q.split(/\s+/).every((w) => t.includes(w));
  };

  /** Book helpers. */
  H.isNote = (a) => a.kind === 'note' || ((a.kind === 'highlight' || a.kind === 'quote') && !!(a.note && a.note.trim()));
  H.pct = (b) => (b && b.pos && b.pos.pct) || (b && b.status === 'finished' ? 1 : 0);
  H.isNew = (b) => H.members(b).every((m) => !m.openedAt && !m.lastReadAt);
  /** All format records of the same book (just [b] for most books). */
  H.members = (b) => (b && S.groupOf && S.groupOf.get(b.id)) || (b ? [b] : []);
  H.formatsOf = (b) => { const f = [b.format]; for (const m of H.members(b)) if (!f.includes(m.format)) f.push(m.format); return f.filter(Boolean); };
  /** Book ids including the other formats of the same books. */
  H.expandIds = (ids) => [...new Set(ids.flatMap((id) => H.members(S.byId.get(id)).map((m) => m.id).concat(id)))];
  H.cpm = 1000;   // reading speed (chars/min) used for "time left"; replaced by the reader's average if stored in kv 'cpm'
  H.timeLeft = (b) => {
    const left = (b.charsTotal || 0) * (1 - H.pct(b));
    return left > 0 ? H.fmt.minutes(left / H.cpm) + ' left' : '';
  };
  H.chapterTitle = (b, ch) => {
    if (!b || ch == null) return '';
    const c = b.chapters && b.chapters[ch];
    if (c && c.title) return c.title;
    let t = '';
    for (const e of b.toc || []) if (e.ch <= ch) t = e.title;
    return t;
  };

  /* ── Data cache ───────────────────────────────────────────────────────── */
  const thumbs = new Map();   // bookId -> { url, size }

  H.load = async function () {
    let books = [], shelves = [], annos = [];
    try {
      [books, shelves, annos] = await Promise.all([PR.store.books(), PR.store.shelves(), PR.store.annotations()]);
      const cpm = await PR.store.kv('cpm', null);
      if (cpm > 100) H.cpm = cpm;
    } catch (e) { console.error('[home] load', e); }
    // Wishlist entries live in the same store but are not books yet: keep them apart.
    // S.byId has both, so #book/ID works for an entry too.
    S.byId = new Map(books.map((b) => [b.id, b]));
    S.wish = books.filter((b) => b.wish);
    books = books.filter((b) => !b.wish);
    S.books = books;
    S.shelves = shelves.sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(b.name));
    // Same book in several formats (PDF + EPUB): records with altOf point at the first record.
    // The library shows one card per group: the format read most recently.
    const groups = new Map();
    for (const b of books) { const k = b.altOf || b.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
    S.groupOf = new Map();
    S.shown = [];
    for (const members of groups.values()) {
      members.sort((x, y) => (x.altOf ? 1 : 0) - (y.altOf ? 1 : 0) || (x.addedAt || 0) - (y.addedAt || 0));
      let rep = members[0];
      for (const m of members) if ((m.lastReadAt || 0) > (rep.lastReadAt || 0)) rep = m;
      for (const m of members) S.groupOf.set(m.id, members);
      S.shown.push(rep);
    }
    S.annos = annos.filter((a) => !a.deletedAt && S.byId.has(a.bookId));
    S.counts = new Map();
    for (const a of S.annos) {
      let c = S.counts.get(a.bookId);   // per record; library cards sum their group via H.groupCounts
      if (!c) S.counts.set(a.bookId, (c = { highlight: 0, quote: 0, page: 0, note: 0, notes: 0, marks: 0 }));
      c[a.kind] = (c[a.kind] || 0) + 1;
      if (H.isNote(a)) c.notes++;
      if (a.kind === 'page' || a.kind === 'quote') c.marks++;
    }
    // Free thumbnails of books that are gone or lost their thumb.
    for (const [id, t] of thumbs) {
      const b = S.byId.get(id);
      if (!b || !b.thumb || b.thumb.size !== t.size) { URL.revokeObjectURL(t.url); thumbs.delete(id); }
    }
    for (const id of [...S.selected]) if (!S.byId.has(id)) S.selected.delete(id);
    S.shownCounts = new Map();
    for (const b of S.shown) {
      const sum = { highlight: 0, quote: 0, page: 0, note: 0, notes: 0, marks: 0 };
      for (const m of H.members(b)) { const c = S.counts.get(m.id); if (c) for (const k in sum) sum[k] += c[k] || 0; }
      S.shownCounts.set(b.id, sum);
    }
    S.loaded = true;
  };

  /* ── Covers ───────────────────────────────────────────────────────────── */
  const CLOTH = ['#2F5D50', '#7A2E2A', '#2C3E5C', '#8A6420', '#4E5A61', '#5B3A5E', '#2E6468', '#6B4E37', '#3F4A2F', '#7B4B5A', '#36454F'];
  function hashStr(s) { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; }
  H.hashStr = hashStr;

  H.thumbUrl = function (b) {
    if (!b || !b.thumb) return null;
    let t = thumbs.get(b.id);
    if (t && t.size === b.thumb.size) return t.url;
    if (t) URL.revokeObjectURL(t.url);
    t = { url: URL.createObjectURL(b.thumb), size: b.thumb.size };
    thumbs.set(b.id, t);
    return t.url;
  };
  /** A generated "bookcloth" cover: title and author on a colour picked from the title. Pure CSS, no canvas. */
  H.genCover = function (b) {
    const title = (b && b.title) || 'Untitled';
    const len = title.length;
    const el = h('div.gc', { style: '--cloth:' + CLOTH[hashStr(H.norm(title)) % CLOTH.length], 'aria-hidden': 'true' },
      h('div.gc-t', { text: title }), h('i.gc-rule'), h('div.gc-a', { text: (b && b.author) || '' }));
    // Smaller type for long titles, and for titles with a long word (so words never break mid-way).
    const word = Math.max(...title.split(/\s+/).map((w) => w.length));
    const lvl = Math.max(len > 60 ? 3 : len > 34 ? 2 : len > 16 ? 1 : 0, word > 13 ? 3 : word > 10 ? 2 : word > 8 ? 1 : 0);
    el.dataset.len = ['s', 'm', 'l', 'xl'][lvl];
    return el;
  };
  /** Cover element: the thumbnail if the book has one, else a generated cover. */
  H.cover = function (b, cls) {
    const wrap = h('div.cover' + (cls ? '.' + cls : ''));
    const url = H.thumbUrl(b);
    if (url) {
      const img = h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
      img.addEventListener('error', () => img.replaceWith(H.genCover(b)), { once: true });
      wrap.append(img);
    } else wrap.append(H.genCover(b));
    return wrap;
  };

  /* ── Navigation helpers ───────────────────────────────────────────────── */
  /** Run fn once an overlay that is closing has removed its history entry (avoids racing history.back()). */
  H.whenSettled = function (fn) {
    if (!location.hash.includes('~')) { fn(); return; }
    let done = false;
    const run = () => { if (done) return; done = true; removeEventListener('popstate', run); setTimeout(fn, 0); };
    addEventListener('popstate', run);
    setTimeout(run, 400);
  };
  H.go = (path, params, replace) => H.whenSettled(() => PR.router.go(path, params || {}, replace));
  /** Inside a sheet, a #link must close the sheet first (its history.back() would undo the link). */
  H.sheetLinks = function (node, close) {
    node.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a || e.defaultPrevented) return;
      e.preventDefault();
      const href = a.getAttribute('href');
      close();
      H.whenSettled(() => { location.hash = href; });
    });
  };
  H.openBook = function (id, loc) {
    H.whenSettled(() => {
      if (PR.reader && typeof PR.reader.open === 'function') {
        try { PR.reader.open(id, loc); } catch (e) { console.error(e); PR.ui.toast('Could not open this book'); }
      } else PR.ui.toast('The reader is not installed yet');
    });
  };
  H.openAnno = function (a) {
    H.openBook(a.bookId, Object.assign({ ch: a.ch }, a.start || {}));
  };
  /** Build a home hash link. */
  H.href = (path, params) => {
    const q = new URLSearchParams(params || {}).toString();
    return '#' + path + (q ? '?' + q : '');
  };

  /* ── Popover menu (wide) / list sheet (phone) ─────────────────────────── */
  let openMenu = null;
  function closeMenu() { if (openMenu) { openMenu(); openMenu = null; } }
  H.closeMenu = closeMenu;
  /** items: [{ label, icon, run, checked, danger, disabled, sep, hint }]. anchor: Element or {x,y}. */
  H.menu = function (anchor, items, opts = {}) {
    closeMenu();
    const mk = (it, after) => it.sep ? h('hr') : h('button.h-mi' + (it.danger ? '.risky' : '') + (it.checked ? '.on' : ''),
      { type: 'button', role: 'menuitem', disabled: it.disabled || null, onclick: after ? () => { after(); it.run && it.run(); } : null },
      it.icon ? H.icon(it.icon) : h('i.h-mi-sp'), h('span', { text: it.label }),
      it.hint ? h('small', { text: it.hint }) : null,
      it.checked ? H.icon('check', 'ck') : null);

    if (!U.isWide()) {
      let sh;
      const box = h('div.h-msheet', { role: 'menu' }, opts.title ? h('h3', { text: opts.title }) : null);
      // No click handler from mk() here: h() adds it with addEventListener, so with b.onclick below
      // every action ran twice on the phone (two toasts, a toggle that undid itself, two confirms).
      for (const it of items) box.append(mk(it, null));
      // run the action only after the sheet's history entry is gone
      box.querySelectorAll('button.h-mi').forEach((b, i) => {
        const it = items.filter((x) => !x.sep)[i];
        b.onclick = (e) => { e.stopPropagation(); sh.close(); H.whenSettled(() => it.run && it.run()); };
      });
      sh = PR.ui.sheet(box, { label: opts.title || 'Menu' });
      return;
    }
    const layer = document.getElementById('ui-layer') || document.body.appendChild(h('div#ui-layer'));
    const m = h('div.h-menu', { role: 'menu', 'aria-label': opts.title || 'Menu' });
    const done = () => {
      m.remove();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
      removeEventListener('resize', closeMenu);
      if (opts.returnFocus !== false && anchor && anchor.focus) anchor.focus({ preventScroll: true });
    };
    for (const it of items) m.append(mk(it, closeMenu));
    layer.append(m);
    // Position next to the anchor, kept inside the window.
    const r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    const mw = m.offsetWidth, mh = m.offsetHeight;
    let x = opts.alignRight ? r.right - mw : r.left, y = r.bottom + 4;
    if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 4);
    x = Math.min(Math.max(8, x), innerWidth - mw - 8);
    m.style.left = x + 'px'; m.style.top = y + 'px';
    const outside = (e) => { if (!m.contains(e.target)) closeMenu(); };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        const bs = [...m.querySelectorAll('button:not([disabled])')];
        let i = bs.indexOf(document.activeElement);
        i = e.key === 'ArrowDown' ? (i + 1) % bs.length : (i - 1 + bs.length) % bs.length;
        bs[i].focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    addEventListener('resize', closeMenu, { passive: true });
    openMenu = done;
    const first = m.querySelector('button.on') || m.querySelector('button:not([disabled])');
    if (first) first.focus({ preventScroll: true });
  };

  /** Sheet with a title row and a close button; returns { el, close, body }. */
  H.sheet = function (title, body, opts = {}) {
    let sh;
    const head = h('div.h-sheet-head', null, h('h2', { text: title }), H.iconBtn('x', 'Close', () => sh.close()));
    const box = h('div.h-sheet' + (opts.cls ? '.' + opts.cls : ''), null, head, body);
    sh = PR.ui.sheet(box, { label: title, side: opts.side, onClose: opts.onClose });
    sh.body = body;
    return sh;
  };

  /* ── Frame ────────────────────────────────────────────────────────────── */
  function build() {
    const root = (els.root = document.getElementById('home'));
    root.textContent = '';
    els.search = h('input.h-search', { type: 'search', placeholder: 'Search', 'aria-label': 'Search books, notes and bookmarks', autocomplete: 'off', spellcheck: 'false' });
    els.search.addEventListener('input', onSearchInput);
    els.search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { els.search.value = ''; onSearchInput.now(''); els.search.blur(); } });
    els.sideNav = h('nav.h-sidenav', { 'aria-label': 'Sections' });
    els.side = h('aside.h-side', null,
      h('div.h-brand', null, h('span', { text: 'Paper Reader' }), H.iconBtn('plus', 'Import books (⌘O)', () => H.pickFiles())),
      h('label.h-searchbox', null, H.icon('search'), els.search),
      els.sideNav);
    els.bar = h('header.h-bar');
    els.sub = h('div.h-sub');
    els.content = h('div.h-content');
    els.scroll = h('div.h-scroll', null, els.content);
    els.main = h('main.h-main', null, els.bar, els.sub, els.scroll);
    els.info = h('aside.h-info', { 'aria-label': 'Info', hidden: true });
    els.app = h('div.h-app', null, els.side, els.main, els.info);
    els.tabs = h('nav.h-tabs', { 'aria-label': 'Sections' });
    els.selbar = h('div.h-selbar', { hidden: true, role: 'toolbar', 'aria-label': 'Selection' });
    els.drop = h('div.h-drop', { hidden: true, 'aria-hidden': 'true' },
      h('div.h-drop-box', null, H.icon('drop'), h('strong', { text: 'Drop to import' }),
        h('span', { text: 'EPUB · PDF · TXT · Markdown · Word · HTML · FB2' })));
    els.file = h('input', { type: 'file', multiple: true, accept: H.BOOK_ACCEPT, hidden: true, 'aria-hidden': 'true' });
    els.file.addEventListener('change', () => { const f = [...els.file.files]; els.file.value = ''; if (f.length) H.importFiles(f); });
    root.append(els.app, els.tabs, els.selbar, els.drop, els.file);

    // Content interactions are delegated to the active view.
    for (const type of ['click', 'dblclick', 'contextmenu', 'dragstart', 'focusin', 'change', 'input']) {
      els.content.addEventListener(type, (e) => { const v = H.views[S.section]; if (v && v.on && v.on[type]) v.on[type](e); });
    }
    els.content.addEventListener('pointerdown', (e) => { H.lastPointer = e.pointerType; }, { passive: true });
    els.side.addEventListener('pointerdown', (e) => { H.lastPointer = e.pointerType; }, { passive: true });
    // Dropping books on a shelf in the sidebar.
    els.side.addEventListener('dragover', (e) => {
      const t = e.target.closest && e.target.closest('[data-shelf]');
      if (t && e.dataTransfer.types.includes('text/x-pr-books')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; t.classList.add('drop'); }
    });
    els.side.addEventListener('dragleave', (e) => { const t = e.target.closest && e.target.closest('[data-shelf]'); if (t) t.classList.remove('drop'); }, { passive: true });
    els.side.addEventListener('drop', (e) => {
      const t = e.target.closest && e.target.closest('[data-shelf]');
      if (!t || !e.dataTransfer.types.includes('text/x-pr-books')) return;
      e.preventDefault(); e.stopPropagation(); t.classList.remove('drop');
      const ids = e.dataTransfer.getData('text/x-pr-books').split(',').filter(Boolean);
      if (ids.length && H.shelves) H.shelves.add(ids, t.dataset.shelf);
    });
  }

  /* ── Sidebar ──────────────────────────────────────────────────────────── */
  function sideLink(label, iconName, path, params, count, extra = {}) {
    const href = H.href(path, params);
    const active = S.path === path && sameParams(S.params, params || {}, extra.keys);
    const a = h('a.h-sl' + (active ? '.on' : '') + (extra.cls ? '.' + extra.cls : ''), { href, 'aria-current': active ? 'page' : null },
      iconName ? H.icon(iconName) : h('i.h-sl-dot'), h('span', { text: label }), count != null ? h('small', { text: String(count) }) : null);
    if (extra.shelf) a.dataset.shelf = extra.shelf;
    if (extra.oncontextmenu) a.addEventListener('contextmenu', extra.oncontextmenu);
    return a;
  }
  function sameParams(a, b, keys) {
    const ks = keys || ['f', 'shelf', 'tag', 'format', 'type', 'prio'];
    return ks.every((k) => (a[k] || '') === (b[k] || ''));
  }
  function group(title, ...links) {
    return h('div.h-sg', null, h('div.h-sgt', null, h('span', { text: title })), links.flat());
  }
  function renderSide() {
    if (!U.isWide()) return;
    const nav = els.sideNav;
    nav.textContent = '';
    const B = S.shown, by = (st) => B.filter((b) => b.status === st).length;
    const recent = B.filter((b) => b.addedAt >= Date.now() - 30 * 864e5).length;
    const A = S.annos;
    nav.append(group('Library',
      sideLink('All books', 'library', 'home/library', {}, B.length),
      sideLink('Reading', 'reading', 'home/library', { f: 'reading' }, by('reading')),
      sideLink('To read', 'toread', 'home/library', { f: 'toread' }, by('toread')),
      sideLink('Finished', 'finished', 'home/library', { f: 'finished' }, by('finished')),
      sideLink('Dropped', 'dropped', 'home/library', { f: 'dropped' }, by('dropped')),
      sideLink('Recently added', 'recent', 'home/library', { f: 'recent' }, recent)));
    nav.append(h('div.h-sg', null, h('div.h-sgt', null, h('span', { text: 'Wishlist' }),
      H.iconBtn('plus', 'Add to wishlist', () => H.wish && H.wish.add(), { cls: 'mini' })),
    sideLink('Wishlist', 'wish', 'home/wishlist', {}, S.wish.length),
    S.wish.some((w) => w.priority) ? sideLink('Priority', null, 'home/wishlist', { prio: '1' }, S.wish.filter((w) => w.priority).length, { keys: ['prio'], cls: 'prio' }) : null));
    nav.append(group('Notes',
      sideLink('All notes', 'note', 'home/notes', {}, A.filter((a) => a.kind === 'note' || a.kind === 'highlight' || H.isNote(a)).length, { keys: ['type'] }),
      sideLink('Highlights', 'highlight', 'home/notes', { type: 'highlights' }, A.filter((a) => a.kind === 'highlight').length, { keys: ['type'] }),
      sideLink('Notes only', 'edit', 'home/notes', { type: 'notes' }, A.filter(H.isNote).length, { keys: ['type'] })));
    nav.append(group('Bookmarks',
      sideLink('All bookmarks', 'bookmark', 'home/bookmarks', {}, A.filter((a) => a.kind === 'page' || a.kind === 'quote').length, { keys: ['type'] }),
      sideLink('Pages', 'page', 'home/bookmarks', { type: 'pages' }, A.filter((a) => a.kind === 'page').length, { keys: ['type'] }),
      sideLink('Quotes', 'quote', 'home/bookmarks', { type: 'quotes' }, A.filter((a) => a.kind === 'quote').length, { keys: ['type'] })));

    const shelvesG = h('div.h-sg', null, h('div.h-sgt', null, h('span', { text: 'Shelves' }),
      H.iconBtn('plus', 'New shelf', () => H.shelves && H.shelves.create(), { cls: 'mini' })));
    for (const sh of S.shelves) {
      shelvesG.append(sideLink(sh.name, 'shelf', 'home/library', { shelf: sh.id }, B.filter((b) => (b.shelves || []).includes(sh.id)).length,
        { shelf: sh.id, oncontextmenu: (e) => { e.preventDefault(); H.shelves.menu(sh, { x: e.clientX, y: e.clientY }); } }));
    }
    if (!S.shelves.length) shelvesG.append(h('p.h-sghint', { text: 'Drag books here after creating a shelf.' }));
    nav.append(shelvesG);

    const tags = new Map();
    for (const b of B) for (const t of b.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
    if (tags.size) nav.append(group('Tags', [...tags].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => sideLink(t, 'tag', 'home/library', { tag: t }, n))));
    const fmts = new Map();
    for (const b of S.books) fmts.set(b.format, (fmts.get(b.format) || 0) + 1);
    if (fmts.size > 1) nav.append(group('Formats', [...fmts].sort().map(([f, n]) => sideLink(String(f || '?').toUpperCase(), 'file', 'home/library', { format: f }, n))));

    const P = PR.pwa;
    const foot = h('div.h-sg.h-sfoot');
    if (H.canInstall()) foot.append(h('button.h-sl.h-install', { type: 'button', onclick: () => H.installApp() }, H.icon('import'), h('span', { text: 'Install app' })));
    if (P && P.updateWaiting && P.updateWaiting()) foot.append(h('button.h-sl.h-install', { type: 'button', onclick: () => P.applyUpdate && P.applyUpdate() }, H.icon('refresh'), h('span', { text: 'Update available' })));
    nav.append(foot);
    foot.append(
      sideLink('Stats', 'stats', 'stats', {}),
      sideLink('Import', 'import', 'import', {}),
      sideLink('Settings', 'gear', 'settings', {}));
  }

  /* ── Install / update (js/pwa.js, optional) ───────────────────────────── */
  H.canInstall = () => {
    const P = PR.pwa;
    try { return !!(P && P.canInstall && P.canInstall() && !(P.isInstalled && P.isInstalled())); } catch (_) { return false; }
  };
  H.installApp = async () => {
    try { if (PR.pwa && PR.pwa.install) await PR.pwa.install(); } catch (e) { console.warn(e); }
    H.render({ keepScroll: true });
  };

  /* ── Phone tabs ───────────────────────────────────────────────────────── */
  function renderTabs() {
    const t = els.tabs;
    t.textContent = '';
    const sec = S.section;
    const tab = (label, iconName, href, on) => {
      const a = h('a.h-tab' + (on ? '.on' : ''), { href, 'aria-current': on ? 'page' : null }, H.icon(iconName), h('span', { text: label }));
      a.addEventListener('click', (e) => { if (on && href === location.hash.split('~')[0]) { e.preventDefault(); els.scroll.scrollTo({ top: 0 }); } });
      return a;
    };
    t.append(
      tab('Library', 'library', '#home/library', sec === 'library' || sec === 'wishlist'),
      tab('Notes', 'note', '#home/notes', sec === 'notes'),
      tab('Bookmarks', 'bookmark', '#home/bookmarks', sec === 'bookmarks'));
    const more = h('button.h-tab' + (['settings', 'stats', 'import'].includes(sec) ? '.on' : ''), { type: 'button', onclick: moreSheet }, H.icon('menu'), h('span', { text: 'More' }));
    if (H.canInstall() || (PR.pwa && PR.pwa.updateWaiting && PR.pwa.updateWaiting())) more.classList.add('dot');
    t.append(more);
  }
  function moreSheet() {
    const list = h('div.h-more');
    let sh;
    const item = (label, iconName, fn, hint) => h('button.h-mi', { type: 'button', onclick: () => { sh.close(); H.whenSettled(fn); } },
      H.icon(iconName), h('span', { text: label }), hint ? h('small', { text: hint }) : null);
    if (H.canInstall()) list.append(item('Install app', 'import', () => H.installApp(), 'Works offline, opens like an app'));
    if (PR.pwa && PR.pwa.updateWaiting && PR.pwa.updateWaiting()) list.append(item('Update available', 'refresh', () => PR.pwa.applyUpdate && PR.pwa.applyUpdate(), 'Your library is not touched'));
    list.append(
      item('Import books', 'import', () => H.pickFiles(), 'EPUB, PDF, TXT, Word…'),
      item('Import queue', 'refresh', () => PR.router.go('import')),
      item('Stats', 'stats', () => PR.router.go('stats')),
      item('Settings', 'gear', () => PR.router.go('settings')));
    const tags = [...new Set(S.books.flatMap((b) => b.tags || []))].sort();
    const fmts = [...new Set(S.books.map((b) => b.format))].sort();
    if (tags.length || fmts.length > 1) {
      const chips = h('div.h-chips.wrap');
      for (const t of tags) chips.append(h('a.h-chip', { href: H.href('home/library', { tag: t }) }, H.icon('tag'), t));
      if (fmts.length > 1) for (const f of fmts) chips.append(h('a.h-chip', { href: H.href('home/library', { format: f }) }, H.icon('file'), String(f).toUpperCase()));
      list.append(h('h3', { text: 'Browse' }), chips);
    }
    sh = H.sheet('More', list);
    H.sheetLinks(list, () => sh.close());
  }

  /* ── Toolbar ──────────────────────────────────────────────────────────── */
  /** Fill a view's toolbar. opts: { title, count, back, tools: [Element], serif } */
  H.bar = function (bar, opts) {
    const wide = U.isWide();
    const nav = h('div.h-nav');
    if (wide) {
      nav.append(
        H.iconBtn('sidebar', 'Show or hide the sidebar', () => PR.settings.set('app.sidebar', !PR.settings.app().sidebar), { pressed: PR.settings.app().sidebar }),
        H.iconBtn('back', 'Back (⌘[)', () => history.back()),
        H.iconBtn('fwd', 'Forward (⌘])', () => history.forward()));
    } else if (opts.back) nav.append(H.iconBtn('back', 'Back', () => PR.router.back()));
    if (!wide && S.phoneSearch && opts.search) {
      // Phone search row replaces the title.
      const inp = h('input.h-search', { type: 'search', placeholder: opts.search, 'aria-label': opts.search, value: S.query, autocomplete: 'off' });
      inp.addEventListener('input', onSearchInput);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePhoneSearch(); });
      bar.append(h('label.h-searchbox.phone', null, H.icon('search'), inp),
        h('button.h-cancel', { type: 'button', text: 'Cancel', onclick: closePhoneSearch }));
      setTimeout(() => inp.focus(), 0);
      return;
    }
    const t = h('h1.h-title', null, h('span', { text: opts.title }));
    if (opts.count != null) t.append(h('small', { text: opts.count }));
    const tools = h('div.h-tools');
    if (!wide && opts.search) tools.append(H.iconBtn('search', 'Search', () => { S.phoneSearch = true; H.render({ keepScroll: true }); }));
    for (const x of opts.tools || []) if (x) tools.append(x);
    if (wide && opts.info !== false) tools.append(H.iconBtn('info', 'Show info panel (⌘I)', () => H.toggleInfo(), { pressed: S.infoOpen, cls: 'h-infobtn' }));
    bar.append(nav, t, tools);
  };
  function closePhoneSearch() {
    S.phoneSearch = false;
    if (S.query) { S.query = ''; els.search.value = ''; }
    H.render({ keepScroll: false });
  }

  /* Search: debounced, re-renders the content only so the input keeps focus. */
  function setQuery(q) {
    if (q === S.query) return;
    S.query = q;
    if (els.search.value !== q) els.search.value = q;
    H.render({ keepBar: true });
  }
  const debouncedQuery = U.debounce(setQuery, 150);
  function onSearchInput(e) { debouncedQuery(e.target.value); }
  onSearchInput.now = setQuery;
  H.setQuery = setQuery;
  H.focusSearch = function () {
    if (U.isWide()) {
      if (!PR.settings.app().sidebar) PR.settings.set('app.sidebar', true);
      setTimeout(() => { els.search.focus(); els.search.select(); }, 0);
    } else if (H.views[S.section] && H.views[S.section].searchable) { S.phoneSearch = true; H.render({ keepScroll: true }); }
  };

  /* ── Info panel ───────────────────────────────────────────────────────── */
  H.toggleInfo = function (force) {
    if (!U.isWide()) return;
    S.infoOpen = force != null ? force : !S.infoOpen;
    if (S.infoOpen && !S.infoItem) {
      const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-id]');
      if (f && els.content.contains(f)) S.infoItem = { type: f.dataset.kind || 'book', id: f.dataset.id };
    }
    renderInfo();
    const btn = els.bar.querySelector('.h-infobtn');
    if (btn) btn.setAttribute('aria-pressed', String(S.infoOpen));
  };
  function infoNode(item) {
    if (!item) return null;
    if (item.type === 'book') { const b = S.byId.get(item.id); return !b ? null : b.wish ? (H.wish ? H.wish.info(b) : null) : H.infoBook ? H.infoBook(b) : null; }
    const a = S.annos.find((x) => x.id === item.id);
    return a && H.infoAnno ? H.infoAnno(a) : null;
  }
  function renderInfo() {
    const show = U.isWide() && S.infoOpen && ['library', 'wishlist', 'notes', 'bookmarks'].includes(S.section);
    els.info.hidden = !show;
    els.app.classList.toggle('with-info', show);
    if (!show) return;
    els.info.textContent = '';
    const node = infoNode(S.infoItem);
    els.info.append(node || h('div.h-info-empty', null, H.icon('info'), h('p', { text: 'Select an item to see its details.' })));
  }
  H.renderInfo = renderInfo;
  /** Show an item's details: in the info panel when it is open, else as a quick-look sheet. */
  H.showInfo = function (item, opts = {}) {
    S.infoItem = item;
    if (U.isWide() && S.infoOpen && !opts.sheet) { renderInfo(); return; }
    if (opts.panelOnly) return;
    const node = infoNode(item);
    if (!node) return;
    const sh = PR.ui.sheet(h('div.h-quick', null, node), { label: 'Details', side: U.isWide() });
    H.quick = sh;
    H.sheetLinks(node, () => sh.close());
    node.addEventListener('click', (e) => { if (!e.defaultPrevented && e.target.closest('[data-close]')) sh.close(); });
  };

  /* ── Rendering ────────────────────────────────────────────────────────── */
  let token = 0, welcomed = false;
  /** Re-render the current screen. opts: keepScroll, keepBar (search typing). */
  H.render = async function (opts = {}) {
    const my = ++token;
    if (!S.loaded) await H.load();
    if (my !== token) return;
    closeMenu();
    const v = H.views[S.section];
    const top = els.scroll.scrollTop;
    const hadFocus = els.content.contains(document.activeElement);
    const wide = U.isWide();
    els.root.dataset.section = S.section;
    els.app.classList.toggle('no-side', !PR.settings.app().sidebar);
    els.root.classList.toggle('selecting', S.selecting);
    if (wide) renderSide();
    renderTabs();
    const bar = h('header.h-bar'), sub = h('div.h-sub'), content = h('div.h-content');
    if (v) {
      try { await v.render({ bar, sub, content, params: S.params, opts }); }
      catch (e) { console.error('[home] render', e); content.append(h('p.h-empty', { text: 'Something went wrong showing this screen.' })); }
    }
    if (my !== token) return;
    if (!opts.keepBar) { els.bar.replaceWith(bar); els.bar = bar; }
    sub.hidden = !sub.firstChild;
    els.sub.replaceWith(sub); els.sub = sub;
    // Keep the same content element (it carries the delegated listeners); move the new children in.
    els.content.replaceChildren(...content.childNodes);
    els.content.className = content.className;
    els.scroll.scrollTop = opts.keepScroll ? top : 0;
    renderInfo();
    if (v && v.after) v.after();
    if (hadFocus && S.focusId) {
      const f = els.content.querySelector('[data-id="' + CSS.escape(S.focusId) + '"]');
      if (f) f.focus({ preventScroll: true });
    }
    if (!welcomed) { welcomed = true; maybeWelcome(); }
  };
  async function maybeWelcome() {
    if (S.books.length || S.wish.length || !H.welcome) return;
    if (!['library'].includes(S.section)) return;
    const done = await PR.store.kv('onboarded', false);
    if (!done) H.welcome();
  }

  /** Called by the bus: reload data and re-render (skipped while the reader covers the homepage). */
  const doRefresh = U.debounce(async () => {
    if (els.root.hidden) { S.loaded = false; return; }
    await H.load();
    H.render({ keepScroll: true, keepBar: S.phoneSearch || document.activeElement === els.search });
  }, 40);
  H.refresh = () => doRefresh();

  function show(section, params) {
    const path = PR.router.current().path;
    // An empty hash would make overlays push "~sheet" as a *path*; always keep a real hash.
    if (!location.hash.replace(/^#/, '')) history.replaceState(null, '', '#' + path);
    const changed = section !== S.section;
    S.section = section; S.params = params || {}; S.path = path;
    if (changed) {
      if (S.selecting) H.endSelect && H.endSelect(true);
      S.focusId = null; S.phoneSearch = false;
    }
    els.root.hidden = false;
    const rd = document.getElementById('reader');
    if (rd) rd.hidden = true;
    document.title = 'Paper Reader';
    H.render({ keepBar: false });
  }
  H.show = show;

  /* ── Keyboard (desktop) ───────────────────────────────────────────────── */
  function overlayOpen() {
    return !!document.querySelector('#ui-layer .sheet-wrap, #ui-layer dialog[open], #ui-layer .h-menu');
  }
  function onKey(e) {
    if (els.root.hidden) return;
    if (overlayOpen()) {
      // Esc closes a sheet (quick look, filters, menus on the phone…) like the Back button does.
      // Dialogs close themselves; the popover menu has its own key handler.
      if (e.key === 'Escape' && !e.defaultPrevented && location.hash.includes('~') && document.querySelector('#ui-layer .sheet-wrap') && !document.querySelector('#ui-layer dialog[open]')) { e.preventDefault(); history.back(); }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const ae = document.activeElement;
    const inField = ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable);
    if (mod && k === 'f') { e.preventDefault(); H.focusSearch(); return; }
    if (mod && k === 'i') { e.preventDefault(); H.toggleInfo(); return; }
    if (mod && k === 'o') { e.preventDefault(); H.pickFiles(); return; }
    if (mod && k === '[') { e.preventDefault(); history.back(); return; }
    if (mod && k === ']') { e.preventDefault(); history.forward(); return; }
    if (inField) return;
    if (k === '/' && !mod) { e.preventDefault(); H.focusSearch(); return; }
    const v = H.views[S.section];
    if (v && v.onKey && v.onKey(e)) { e.preventDefault(); return; }
    if (k === 'Escape' && S.query) { setQuery(''); }
  }

  /** Arrow-key focus movement over items matching sel (grid-aware). Returns the newly focused item or null. */
  H.moveFocus = function (e, sel) {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key) || e.metaKey || e.altKey) return null;
    const items = [...els.content.querySelectorAll(sel)];
    if (!items.length) return null;
    const cur = document.activeElement && document.activeElement.closest ? document.activeElement.closest(sel) : null;
    let i = items.indexOf(cur), j;
    if (i < 0) j = 0;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'ArrowLeft') j = Math.max(0, i - 1);
    else if (e.key === 'ArrowRight') j = Math.min(items.length - 1, i + 1);
    else {
      // Up/down: nearest item in the next row (layout is read only on key press).
      const down = e.key === 'ArrowDown';
      const r0 = cur.getBoundingClientRect();
      let best = -1, bestDy = Infinity, bestDx = Infinity;
      for (let n = 0; n < items.length; n++) {
        if (n === i) continue;
        const r = items[n].getBoundingClientRect();
        const dy = down ? r.top - r0.top : r0.top - r.top;
        if (dy < 4) continue;
        const dx = Math.abs(r.left - r0.left);
        if (dy < bestDy - 4 || (Math.abs(dy - bestDy) <= 4 && dx < bestDx)) { best = n; bestDy = dy; bestDx = dx; }
      }
      j = best < 0 ? i : best;
    }
    const t = items[j];
    if (cur) cur.tabIndex = -1;
    t.tabIndex = 0;
    t.focus({ preventScroll: true });
    t.scrollIntoView({ block: 'nearest' });
    return t;
  };

  /* ── Drag-and-drop import ─────────────────────────────────────────────── */
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  function initDrop() {
    addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; els.drop.hidden = false; });
    addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; els.drop.hidden = true; } }, { passive: true });
    addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; els.drop.hidden = true;
      // folders (a saved web page with its "_files" folder, or a folder of books) are read recursively
      const entries = [...(e.dataTransfer.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
      const plain = [...e.dataTransfer.files];
      if (!entries.some((en) => en && en.isDirectory)) { if (plain.length) H.importFiles(plain); return; }
      readEntries(entries.filter(Boolean)).then((files) => { if (files.length) H.importFiles(files); });
    });
  }

  /** Files from dropped folders, each with .relPath ("Page_files/pic.jpg"). At most 2000 files. */
  async function readEntries(entries) {
    const out = [];
    const fileOf = (en) => new Promise((res) => en.file((f) => { try { f.relPath = en.fullPath.replace(/^\//, ''); } catch (_) {} res(f); }, () => res(null)));
    const list = (dir) => new Promise((res) => {
      const r = dir.createReader(), all = [];
      const more = () => r.readEntries((b) => { if (!b.length) res(all); else { all.push(...b); more(); } }, () => res(all));
      more();
    });
    const walk = async (en) => {
      if (out.length >= 2000 || /^\./.test(en.name)) return;
      if (en.isFile) { const f = await fileOf(en); if (f) out.push(f); }
      else if (en.isDirectory) for (const c of await list(en)) await walk(c);
    };
    for (const en of entries) await walk(en);
    return out;
  }

  H.pickFiles = () => els.file.click();

  /* ── Init ─────────────────────────────────────────────────────────────── */
  H.init = function () {
    build();
    const R = PR.router;
    R.on(/^home\/(library|wishlist|notes|bookmarks)$/, (m, p) => show(m[1], p));
    R.on(/^book\/(.+)$/, (m, p) => show('book', Object.assign({}, p, { id: decodeURIComponent(m[1]) })));
    R.on(/^settings$/, (m, p) => show('settings', p));
    R.on(/^stats$/, (m, p) => show('stats', p));
    R.on(/^import$/, (m, p) => show('import', p));
    // The router ignores changes that only touch ?params; handle those here.
    addEventListener('hashchange', () => {
      const r = R.current();
      if (r.path !== S.path || els.root.hidden) return;
      const p = S.section === 'book' ? Object.assign({}, r.params, { id: S.params.id }) : r.params;
      if (JSON.stringify(p) !== JSON.stringify(S.params)) show(S.section, p);
    });
    PR.bus.on('library:changed', H.refresh);
    PR.bus.on('annotations:changed', H.refresh);
    PR.bus.on('settings:changed', (d) => { if (d.scope === 'app' && !els.root.hidden) H.render({ keepScroll: true }); });
    PR.bus.on('reader:opened', () => { els.root.hidden = true; closeMenu(); });
    for (const ev of ['pwa:installable', 'pwa:installed', 'pwa:update-ready']) PR.bus.on(ev, () => { if (!els.root.hidden) H.render({ keepScroll: true, keepBar: true }); });
    document.addEventListener('keydown', onKey);
    initDrop();
    // Re-render when crossing the phone/wide breakpoint (sidebar ↔ tabs).
    matchMedia('(min-width: 768px)').addEventListener('change', () => { closeMenu(); if (!els.root.hidden) H.render({ keepScroll: true }); });
    // Remember when app settings change, for backup merging (newest wins).
    PR.bus.on('settings:changed', () => { PR.store.setKv('settingsAt', Date.now()).catch(() => {}); });
  };
})();
