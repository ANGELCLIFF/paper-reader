/* Paper Reader: settings (PR.settings). Global defaults + per-book reader overrides. */
(function () {
  'use strict';
  const PR = window.PR;

  PR.DEFAULTS = {
    app: {
      theme: 'paper',            // paper | white | sepia | night | black | auto
      view: 'grid',              // grid | compact | covers | list | columns (columns: wide screens only)
      gridSize: 0,               // 0 = auto, else covers per row
      sort: 'lastRead',          // lastRead | added | title | author | progress | random
      sortDir: 'desc',
      badges: { progress: true, format: true, fresh: true, counts: true },
      sidebar: true,             // wide screens
      keepOriginals: true,
      historyPaused: false,
      statsOn: true,
    },
    reader: {
      theme: 'paper',            // paper | white | sepia | night | black | custom
      customBg: '#E6E3DC', customInk: '#1D1C1A',
      font: 'literata',          // literata | source-serif | eb-garamond | atkinson | times | system-serif | system-sans
      size: 0,                   // 0 = device default (19 phone / 21 laptop), else px
      lineHeight: 1.5,
      margin: 'normal',          // narrow | normal | wide
      justify: true,
      hyphens: true,
      para: 'indent',            // indent | spaced
      mode: 'paged',             // paged | scroll
      spread: 'auto',            // auto | single | double
      turn: 'none',              // none | slide | flash
      tapPreset: 'default',      // default | kindle | lshape | edge | leftright | off
      tapInvert: false,
      header: { title: true, chapter: false, clock: false, battery: false },
      footer: { chapter: true, page: true, pct: true, timeLeft: true },
      texture: true,
      keepAwake: false,
    },
  };

  let state = { app: clone(PR.DEFAULTS.app), reader: clone(PR.DEFAULTS.reader) };
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function merge(base, over) {
    const out = clone(base);
    for (const [k, v] of Object.entries(over || {})) {
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
    }
    return out;
  }
  function setPath(obj, path, value) {
    const parts = path.split('.'); let o = obj;
    while (parts.length > 1) { const p = parts.shift(); o = o[p] = o[p] && typeof o[p] === 'object' ? o[p] : {}; }
    o[parts[0]] = value;
  }

  PR.settings = {
    /** Load saved settings (call once at boot). */
    async load() {
      try {
        const saved = await PR.store.kv('settings', null);
        if (saved) state = { app: merge(PR.DEFAULTS.app, saved.app), reader: merge(PR.DEFAULTS.reader, saved.reader) };
      } catch (e) { console.warn('[settings] using defaults', e); }
      return state;
    },
    app() { return state.app; },
    /** Effective reader settings: global defaults merged with the book's overrides. */
    reader(book) { return book && book.settings ? merge(state.reader, book.settings) : state.reader; },
    globalReader() { return state.reader; },
    /**
     * Change one setting. path like 'reader.size' or 'app.view' or 'reader.header.clock'.
     * opts.book: a book record → saves as that book's override instead of globally (reader.* only).
     */
    async set(path, value, opts = {}) {
      const [scope, ...rest] = path.split('.');
      if (opts.book && scope === 'reader') {
        const over = opts.book.settings ? clone(opts.book.settings) : {};
        setPath(over, rest.join('.'), value);
        opts.book.settings = over;
        await PR.store.patchBook(opts.book.id, { settings: over });
        PR.bus.emit('settings:changed', { scope, bookId: opts.book.id });
        return;
      }
      setPath(state, path, value);
      await PR.store.setKv('settings', state);
      PR.bus.emit('settings:changed', { scope, bookId: null });
    },
    /** Drop a book's overrides so it follows the global settings again. */
    async resetBook(book) {
      book.settings = null;
      await PR.store.patchBook(book.id, { settings: null });
      PR.bus.emit('settings:changed', { scope: 'reader', bookId: book.id });
    },
    /** Replace everything (used by backup restore). */
    async replaceAll(s) {
      state = { app: merge(PR.DEFAULTS.app, s && s.app), reader: merge(PR.DEFAULTS.reader, s && s.reader) };
      await PR.store.setKv('settings', state);
      PR.bus.emit('settings:changed', { scope: 'app', bookId: null });
      PR.bus.emit('settings:changed', { scope: 'reader', bookId: null });
    },
    raw() { return clone(state); },
  };
})();
