/* Paper Reader: import queue (part of PR.home).
 * PR.home.importFiles(files)  accepts a FileList or an array of File (drag-drop, file picker, share target, "Open with").
 * Each file: hashing → duplicate check → converting (in the converter's worker) → saving → done / error (Retry).
 * Duplicates (same SHA-256): "Open" · "Import anyway" · "Replace" (re-converts into the existing book, keeping notes).
 * PR.home.reconvert(bookId) re-runs the converter on a kept original file. One file at a time.
 * Wishlist: a file whose title (+ author when both are known) matches a Wishlist entry turns that entry into the
 * book (same id, shelves and tags; status 'toread'). PR.home.importFiles(files, { wishId }) links to one entry. */
(function () {
  'use strict';
  const PR = window.PR, U = PR.util, h = U.h, H = PR.home, S = H.state;

  const queue = [];          // items: { qid, file, name, size, mode, targetId, wishId, state, frac, text, error, bookId, dupId, title, ms }
  let running = false, pill = null;
  const rows = new Map();    // qid -> row element on the #import screen (for in-place progress updates)

  const LABEL = { queued: 'Waiting', hashing: 'Reading file…', duplicate: 'This exact file is already in your library', samebook: 'Same book already in your library', converting: 'Converting…', saving: 'Saving…', done: 'Done', error: 'Could not import' };

  /* How long each import took (time spent waiting for the user's answer is not counted). */
  const clockOn = (it) => { if (!it.t0) it.t0 = performance.now(); };
  const clockOff = (it) => { if (it.t0) { it.ms = (it.ms || 0) + performance.now() - it.t0; it.t0 = null; } };
  function took(ms) {
    if (!ms) return '';
    const s = ms / 1000;
    return s < 60 ? s.toFixed(1) + ' s' : Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s';
  }

  const IMG_EXTS = ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico', 'tif', 'tiff'];
  const BOOK_FILE = /\.(epub|pdf|txt|docx|fb2|zip|htmlz)$/i;

  /* ── Public API ───────────────────────────────────────────────────────── */
  H.importFiles = function (files, opts) {
    let list = Array.from(files || []).filter((f) => f && typeof f.arrayBuffer === 'function');
    if (!list.length) return;
    const wishId = (opts && opts.wishId) || null;   // "I have the file" on a Wishlist entry
    // A web page picked or dropped together with its pictures (or a whole saved-page folder):
    // the pictures go along with the page instead of being imported as books.
    const pathOf = (f) => f.relPath || f.webkitRelativePath || f.name || '';
    const ext = (f) => (String(f.name || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
    const isPage = (f) => ['html', 'htm', 'xhtml', 'xht', 'shtml', 'md', 'markdown'].includes(ext(f));
    const isPic = (f) => IMG_EXTS.includes(ext(f));
    const pages = list.filter(isPage);
    let resources = null;
    if (pages.length) {
      resources = list.filter(isPic).map((f) => ({ path: pathOf(f), file: f }));
      // a dropped folder: keep the books and pages, skip its scripts, styles and other web-page parts
      const fromFolder = list.some((f) => /\//.test(pathOf(f)));
      list = list.filter((f) => !isPic(f) && (!fromFolder || isPage(f) || BOOK_FILE.test(f.name || '')));
    } else if (list.length && list.every(isPic)) {
      PR.ui.toast('Pictures are added together with their web page: pick the .html file and its pictures at the same time.');
      return;
    }
    for (const f of list) {
      if (!f.size) { PR.ui.toast('“' + f.name + '” is empty'); continue; }
      const res = isPage(f) && resources && resources.length ? resources : null;
      const dir = pathOf(f).split('/').slice(0, -1).join('/');
      queue.push({ qid: U.uid(), file: f, name: f.name || 'Untitled', size: f.size, mode: 'new', wishId, resources: res, basePath: dir, state: 'queued', frac: 0, text: '' });
    }
    if (wishId) PR.bus.emit('library:changed', {});   // the entry page shows "Importing…"
    pump();
    if (list.length > 1 || S.section === 'import') redraw();
  };
  /** Re-convert a book from its kept original file. Position, notes and settings are kept. */
  H.reconvert = async function (bookId) {
    const b = S.byId.get(bookId) || await PR.store.book(bookId);
    if (!b) return;
    let orig = null;
    try { orig = await PR.store.original(bookId); } catch (_) {}
    if (!orig || !orig.blob) { PR.ui.toast('The original file of “' + b.title + '” was not kept. Import the file again instead.'); return; }
    if (queue.some((q) => q.targetId === bookId && !['done', 'error'].includes(q.state))) return;
    const file = new File([orig.blob], orig.fileName || b.fileName || 'book', { type: orig.type || '' });
    queue.push({ qid: U.uid(), file, name: b.title || file.name, size: file.size, mode: 'reconvert', targetId: bookId, state: 'queued', frac: 0, text: '' });
    PR.ui.toast('Re-converting “' + (b.title || 'book') + '”…');
    pump();
    redraw();
  };
  H.importQueue = () => queue.slice();

  /* ── Worker loop (sequential) ─────────────────────────────────────────── */
  async function pump() {
    if (running) return;
    running = true;
    try {
      let it;
      while ((it = queue.find((q) => q.state === 'queued'))) {
        await process(it);
        update(it);
      }
    } finally {
      running = false;
      updatePill();
    }
  }

  async function process(it) {
    const set = (state, frac, text) => {
      it.state = state; if (frac != null) it.frac = frac; it.text = text || '';
      if (['duplicate', 'samebook', 'error'].includes(state)) clockOff(it);
      update(it);
    };
    clockOn(it);
    try {
      if (!PR.convert || typeof PR.convert.convertFile !== 'function') throw Object.assign(new Error('The converter is not available yet.'), { code: 'unsupported' });
      // 1. Hash, to recognise a file that is already in the library.
      if (it.mode === 'new') {
        set('hashing', 0);
        const buf = await it.file.arrayBuffer();
        it.hash = await U.sha256(buf);
        const dup = await PR.store.bookByHash(it.hash);
        if (dup) { it.dupId = dup.id; it.title = dup.title; set('duplicate'); return; }
      }
      // 2. Convert in the worker.
      set('converting', 0, 'Starting…');
      const conv = await PR.convert.convertFile(it.file, { resources: it.resources, basePath: it.basePath, onProgress: (f, t) => { it.frac = f || 0; it.text = t || ''; update(it, true); } });
      // page + pictures: keep them together (.zip) as the original, so Re-convert keeps the pictures
      if (conv && conv.packed) { it.orig = new File([conv.packed], (it.file.name || 'page').replace(/\.[^.]+$/, '') + '.zip', { type: 'application/zip' }); }
      if (conv) delete conv.packed;
      it.resources = null;
      if (!conv || !conv.chapters || !conv.chapters.length) throw Object.assign(new Error('No readable text was found in this file.'), { code: 'empty' });
      // 3a. Imported from a Wishlist entry ("I have the file"): that entry becomes this book.
      if (it.wishId) {
        const w = await PR.store.book(it.wishId);
        if (w && w.wish) { await saveFromWish(it, conv, w); return; }
      }
      if (it.mode === 'new' && !it.wishId) {
        // 3b. The same book in another format (e.g. you have the PDF, this is the EPUB)? Ask first —
        //     unless a restored backup already says these two files belong together.
        const linked = H.backup && H.backup.altLinked ? await H.backup.altLinked(conv.hash) : false;
        const same = linked ? null : await findSameBook(conv);
        if (same) { it.conv = conv; it.sameId = same.id; it.sameFmt = same.format; it.title = (conv.meta && conv.meta.title) || it.name; set('samebook'); return; }
        // 3c. On the Wishlist? One match: it becomes the book. Several: ask which.
        //     (Not when a restored backup already knows this exact file: then it was a book, not a wish.)
        const known = H.backup && H.backup.isPending ? await H.backup.isPending(conv.hash) : false;
        const wishes = known ? [] : await findWish(conv, it.file);
        let w = wishes.length === 1 ? wishes[0] : null;
        if (wishes.length > 1) { clockOff(it); w = await pickWish(it, conv, wishes); clockOn(it); }
        if (w) { await saveFromWish(it, conv, w); return; }
      }
      await save(it, conv);
    } catch (e) {
      console.error('[import]', it.name, e);
      it.error = friendly(e);
      set('error');
    }
  }

  /** Step 4: store the converted book. extra: fields to set on a new record (altOf, shelves…). */
  async function save(it, conv, extra) {
    clockOn(it);
    it.state = 'saving'; it.frac = 1; update(it);
    const keep = PR.settings.app().keepOriginals;
    if (it.mode === 'replace' || it.mode === 'reconvert') {
      await replaceContent(it.targetId, conv, it.orig || it.file, it.mode === 'replace' ? keep : null);
      it.bookId = it.targetId;
    } else {
      const book = buildBook(conv, it.file, keep);
      if (it.mode === 'force') book.hash = conv.hash + '~' + U.uid().slice(-6);   // the hash index is unique
      if (H.backup && H.backup.applyPending) await H.backup.applyPending(book, true);
      if (extra) for (const [k, v] of Object.entries(extra)) if (v !== undefined) book[k] = v;
      await PR.store.saveConverted(book, conv, keep ? (it.orig || it.file) : null);
      if (H.backup && H.backup.applyPending) await H.backup.applyPending(book, false);
      it.bookId = book.id;
    }
    it.title = (await PR.store.book(it.bookId) || {}).title || it.name;
    it.warnings = conv.warnings || [];
    it.state = 'done';
    clockOff(it);
    update(it);
    PR.bus.emit('library:changed', {});
    if (it.mode === 'reconvert') PR.ui.toast('Re-converted “' + it.title + '”');
  }

  /* ── Same book, other format ──────────────────────────────────────────── */
  const normTitle = (t) => H.norm(t).replace(/[^a-z0-9]+/g, ' ').replace(/^(the|a|an) /, '').trim();
  /** Authors match if one contains the other or they share the last name
   *  (spellings of first names differ between editions, e.g. "Jon" vs "John"). */
  function sameAuthor(a, b) {
    if (a === b || a.includes(b) || b.includes(a)) return true;
    const last = (s) => s.split(' ').filter((w) => w.length > 2).pop() || '';
    const la = last(a), lb = last(b);
    return !!la && la === lb;
  }
  /** An existing book with the same title (and compatible author) in a different format, or null. */
  async function findSameBook(conv) {
    const meta = conv.meta || {};
    const t = normTitle(meta.title), au = normTitle(meta.author);
    if (!t) return null;
    const books = (await PR.store.books()).filter((b) => !b.wish);   // Wishlist entries are handled by findWish
    for (const b of books) {
      const bt = normTitle(b.title), ba = normTitle(b.author);
      if (!bt) continue;
      if (au && ba && !sameAuthor(au, ba)) continue;
      const [short, long] = t.length < bt.length ? [t, bt] : [bt, t];
      if (!(t === bt || (short.length >= 12 && long.startsWith(short)))) continue;
      // Only a *different* format counts; a second PDF of the same title is treated as its own book.
      const key = b.altOf || b.id;
      const group = books.filter((x) => (x.altOf || x.id) === key);
      if (group.some((x) => x.format === conv.format)) continue;
      return books.find((x) => x.id === key) || b;
    }
    return null;
  }
  /* ── Wishlist matching ────────────────────────────────────────────────── */
  const titleMatch = (t, bt) => { const [short, long] = t.length < bt.length ? [t, bt] : [bt, t]; return t === bt || (short.length >= 12 && long.startsWith(short)); };
  /** Title and author guessed from a file name: "Title — Author", "Title-by-Author", "Title - Author". */
  function fromFileName(name) {
    const stem = String(name || '').replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    const m = stem.match(/^(.+?)\s+[—–-]\s+(.+)$/) || stem.match(/^(.+?)-by-(.+)$/i);
    return m ? { t: m[1].replace(/-/g, ' '), a: m[2].replace(/-/g, ' ') } : { t: stem.replace(/-/g, ' '), a: '' };
  }
  /** Wishlist entries this converted book could be. Same rules as "same book": title (prefix of ≥12 chars counts),
   *  and when both authors are known they must match (last name is enough). */
  function wishFits(conv, file) {
    const meta = conv.meta || {}, fn = fromFileName(file && file.name);
    const titles = [normTitle(meta.title), normTitle(fn.t)].filter(Boolean);
    const authors = [normTitle(meta.author), normTitle(fn.a)].filter(Boolean);
    return (w) => {
      const wt = normTitle(w.title), wa = normTitle(w.author);
      if (!wt || !titles.some((t) => titleMatch(t, wt))) return false;
      return !wa || !authors.length || authors.some((a) => sameAuthor(a, wa));
    };
  }
  async function findWish(conv, file) {
    return (await PR.store.books()).filter((b) => b.wish).filter(wishFits(conv, file));
  }
  /** Several Wishlist entries fit: ask which one this file is (or none). */
  async function pickWish(it, conv, list) {
    const name = (conv.meta && conv.meta.title) || it.name;
    const v = await PR.ui.dialog({ title: 'Is this on your Wishlist?',
      body: h('p.h-wishpick', { text: '“' + name + '” fits more than one Wishlist entry. Which one is it?' }),
      buttons: list.map((w) => ({ label: (w.priority ? '! ' : '') + w.title + (w.author ? ' — ' + w.author : ''), value: w.id }))
        .concat([{ label: 'None of these', value: 'none' }]) });
    await new Promise((r) => H.whenSettled(r));
    return v && v !== 'none' ? list.find((w) => w.id === v) || null : null;
  }
  /** Turn Wishlist entry w into the converted book: same id, shelves and tags; wish/priority removed; status To read. */
  async function saveFromWish(it, conv, w) {
    clockOn(it);
    it.state = 'saving'; it.frac = 1; update(it);
    const keep = PR.settings.app().keepOriginals;
    const now = Date.now();
    const book = buildBook(conv, it.file, keep);
    if (H.backup && H.backup.applyPending) await H.backup.applyPending(book, true);
    const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];
    // The typed title is kept when it matches the file (the user's spelling); a file linked by hand
    // ("I have the file") whose title differs brings its own title.
    const typed = !!w.title && wishFits(conv, it.file)(w);
    Object.assign(book, {
      id: w.id,
      addedAt: now,                 // added to the library now (Recently added, NEW) …
      wishAddedAt: w.addedAt || null, // … and when it went on the Wishlist
      title: typed ? w.title : book.title, author: (typed && w.author) || book.author || w.author || '',
      titleSource: typed ? 'user' : book.titleSource, metaAt: now,
      status: book.status && book.status !== 'toread' ? book.status : 'toread', statusAt: now,   // a restored backup status wins
      shelves: union(w.shelves, book.shelves), tags: union(w.tags, book.tags), rating: w.rating || book.rating || 0,
    });
    if (w.note) book.note = w.note;
    // saveConverted puts the record with the entry's id, so the entry (wish, priority, status 'wishlist') is replaced.
    await PR.store.saveConverted(book, conv, keep ? (it.orig || it.file) : null);
    if (H.backup && H.backup.applyPending) await H.backup.applyPending(book, false);
    it.bookId = book.id; it.title = book.title; it.fromWish = true; it.notified = true;
    it.warnings = conv.warnings || [];
    it.state = 'done';
    clockOff(it);
    update(it);
    PR.bus.emit('library:changed', {});
    PR.ui.toast('“' + book.title + '” moved from your Wishlist to To read', { action: { label: 'Open', run: () => H.openBook(book.id) } });
  }

  async function resolveSame(it, choice) {
    const conv = it.conv;
    if (!conv) return;
    it.notified = true;   // resolveSame shows its own message
    const old = await PR.store.book(it.sameId);
    if (choice === 'skip' || !old) {
      it.conv = null; it.state = 'done'; it.skipped = true; it.bookId = it.sameId; update(it); return;
    }
    try {
      if (choice === 'both') {
        // Keep both: the new record joins the old one's group and shares its shelves, tags and rating.
        await save(it, conv, { altOf: old.altOf || old.id, shelves: old.shelves || [], tags: old.tags || [], rating: old.rating || 0,
          title: old.titleSource === 'user' ? old.title : undefined, author: old.titleSource === 'user' ? old.author : undefined });
        if (it.bookId) await PR.store.patchBook(it.bookId, (b) => ({ title: b.title || old.title, author: b.author || old.author }));
        PR.ui.toast('Added the ' + String(conv.format).toUpperCase() + ' to “' + old.title + '”');
      } else {
        // Replace: the new format takes over the shelves/status; the old format (and its notes) is removed.
        const notes = (await PR.store.annotations(old.id)).filter((a) => !a.deletedAt).length;
        if (notes) {
          const ok = await PR.ui.confirm('Replace the ' + String(old.format).toUpperCase() + '?', 'The ' + String(old.format).toUpperCase() + ' has ' +
            H.fmt.plural(notes, 'note or bookmark', 'notes and bookmarks') + '. They are deleted with it. Choose “Keep both” to keep them.', 'Replace', true);
          if (!ok) return;
        }
        const others = (await PR.store.books()).filter((x) => x.id !== old.id && (x.altOf || x.id) === (old.altOf || old.id));
        await save(it, conv, { shelves: old.shelves || [], tags: old.tags || [], rating: old.rating || 0, status: old.status === 'finished' ? 'finished' : old.status,
          finishedAt: old.finishedAt || null, altOf: others.length ? (old.altOf || null) : null });
        const newId = it.bookId;
        if (!old.altOf) for (const o of others) await PR.store.patchBook(o.id, { altOf: newId });
        await PR.store.deleteBook(old.id);
        PR.bus.emit('library:changed', {});
        PR.ui.toast('Replaced with the ' + String(conv.format).toUpperCase());
      }
    } catch (e) {
      console.error('[import]', e);
      it.error = friendly(e); it.state = 'error'; update(it);
    } finally { it.conv = null; }
  }

  function friendly(e) {
    const code = e && e.code;
    if (code === 'unsupported') return e.message || 'This file type is not supported. Try EPUB, PDF, TXT, Markdown, Word (.docx), HTML or FB2.';
    if (code === 'drm') return e.message || 'This book is copy-protected (DRM) and cannot be opened.';
    if (code === 'corrupt') return e.message || 'The file seems to be damaged.';
    if (code === 'empty') return e.message || 'No readable text was found in this file.';
    if (code === 'aborted') return e.message || 'Import was cancelled.';
    if (e && e.name === 'QuotaExceededError') return 'The device is out of storage space.';
    return (e && e.message) || 'Something went wrong.';
  }

  /** Build the Book record (contract.js) from a ConvertedBook. */
  function buildBook(conv, file, keep) {
    const chapters = conv.chapters.map((c) => ({ title: c.title || '', chars: c.chars || 0, cont: !!c.cont }));
    const chOffsets = [];
    let total = 0;
    for (const c of chapters) { chOffsets.push(total); total += c.chars; }
    const meta = conv.meta || {};
    return {
      id: U.uid(), hash: conv.hash, format: conv.format, fileName: file.name, size: file.size,
      title: meta.title || file.name.replace(/\.[^.]+$/, ''), author: meta.author || '', lang: meta.lang || 'en', titleSource: meta.titleSource || 'filename',
      addedAt: Date.now(), lastReadAt: null, finishedAt: null, openedAt: null,
      status: 'toread', shelves: [], tags: [], rating: 0,
      coverKey: conv.coverKey || null, thumb: conv.thumb || null,
      toc: conv.toc || [], anchors: conv.anchors || {}, chapters, charsTotal: total, chOffsets,
      pos: null, counts: { highlight: 0, quote: 0, page: 0, note: 0 }, settings: null,
      converterVersion: conv.converterVersion || PR.CONVERTER_VERSION, warnings: conv.warnings || [], hasOriginal: !!keep,
    };
  }

  /** Swap a book's converted content for a new conversion, keeping its id, position, notes and user edits.
   *  keepOriginal: true/false = store/drop the new file as the original; null = leave the stored original alone. */
  async function replaceContent(id, conv, file, keepOriginal) {
    const old = await PR.store.book(id);
    if (!old) throw new Error('The book was deleted.');
    const fresh = buildBook(conv, file, keepOriginal == null ? old.hasOriginal : keepOriginal);
    const userMeta = old.titleSource === 'user';
    const book = Object.assign(fresh, {
      id: old.id, hash: old.hash, fileName: old.fileName || fresh.fileName,
      title: userMeta ? old.title : fresh.title, author: userMeta ? old.author : fresh.author, titleSource: userMeta ? 'user' : fresh.titleSource,
      addedAt: old.addedAt, lastReadAt: old.lastReadAt, finishedAt: old.finishedAt, openedAt: old.openedAt,
      status: old.status, shelves: old.shelves || [], tags: old.tags || [], rating: old.rating || 0, settings: old.settings || null,
      counts: old.counts || fresh.counts, metaAt: old.metaAt,
      pos: old.pos ? Object.assign({}, old.pos, { ch: Math.min(old.pos.ch || 0, fresh.chapters.length - 1) }) : null,
    });
    await PR.store.tx(['chapters', 'images', 'originals'], 'readwrite', (s) => {
      for (const st of ['chapters', 'images']) {
        const c = s[st].index('bookId').openKeyCursor(IDBKeyRange.only(id));
        c.onsuccess = () => { const cur = c.result; if (cur) { s[st].delete(cur.primaryKey); cur.continue(); } };
      }
      if (keepOriginal === false) s.originals.delete(id);
    });
    await PR.store.saveConverted(book, conv, keepOriginal ? file : null);
  }

  /* ── Duplicate choices ────────────────────────────────────────────────── */
  function resolveDup(it, choice) {
    if (choice === 'open') { it.state = 'done'; it.bookId = it.dupId; it.opened = true; it.notified = true; update(it); H.openBook(it.dupId); return; }
    if (choice === 'skip') { it.state = 'done'; it.bookId = it.dupId; it.skipped = true; update(it); updatePill(); return; }
    it.mode = choice === 'replace' ? 'replace' : 'force';
    if (choice === 'replace') it.targetId = it.dupId;
    it.state = 'queued';
    update(it);
    pump();
  }
  /** One waiting item and nothing else running: ask right away in a dialog. */
  async function ask(it) {
    if (it.state === 'samebook') {
      const f = String((it.conv && it.conv.format) || '').toUpperCase(), old = String(it.sameFmt || '').toUpperCase();
      const v = await PR.ui.dialog({ title: 'Already in your library', body: '“' + it.title + '” is already in your library as ' + old + '. Keep both formats (one book, switch between ' + old + ' and ' + f + '), or replace the ' + old + ' with this ' + f + '?',
        buttons: [{ label: 'Skip', value: 'skip' }, { label: 'Replace', value: 'replace' }, { label: 'Keep both', value: 'both', primary: true }] });
      H.whenSettled(() => resolveSame(it, v || 'skip'));
    } else if (it.state === 'duplicate') {
      const v = await PR.ui.dialog({ title: 'Already in your library', body: 'This exact file (“' + (it.title || it.name) + '”) is already in your library.',
        buttons: [{ label: 'Skip', value: 'skip' }, { label: 'Import anyway', value: 'force' }, { label: 'Open it', value: 'open', primary: true }] });
      H.whenSettled(() => resolveDup(it, v || 'skip'));
    }
  }
  function retry(it) { it.state = 'queued'; it.error = ''; it.frac = 0; it.ms = 0; it.t0 = null; update(it); pump(); }
  function removeItem(it) {
    const i = queue.indexOf(it);
    if (i >= 0 && it.state !== 'converting' && it.state !== 'saving' && it.state !== 'hashing') queue.splice(i, 1);
    redraw(); updatePill();
  }

  /* ── Busy pill ("Importing 2/5") ──────────────────────────────────────── */
  function updatePill() {
    const active = queue.filter((q) => ['queued', 'hashing', 'converting', 'saving'].includes(q.state));
    const waitingItems = queue.filter((q) => q.state === 'duplicate' || q.state === 'samebook');
    const waiting = waitingItems.length;
    if (!active.length) {
      if (pill) { pill.done(); pill = null; }
      const finished = queue.filter((q) => q.state === 'done' && !q.notified && !q.skipped && q.mode !== 'reconvert');
      finished.forEach((q) => { q.notified = true; });
      const errs = queue.filter((q) => q.state === 'error' && !q.notified);
      errs.forEach((q) => { q.notified = true; });
      if (S.section !== 'import') {
        if (finished.length === 1 && !errs.length) PR.ui.toast('Added “' + finished[0].title + '”', { action: { label: 'Open', run: () => H.openBook(finished[0].bookId) } });
        else if (finished.length || errs.length) PR.ui.toast((finished.length ? 'Added ' + H.fmt.plural(finished.length, 'book') : '') + (errs.length ? (finished.length ? ' · ' : '') + errs.length + ' failed' : ''), errs.length ? { action: { label: 'Details', run: () => H.go('import') } } : {});
        const fresh = waitingItems.filter((q) => !q.asked);
        fresh.forEach((q) => { q.asked = true; });
        if (fresh.length === 1 && waiting === 1) ask(fresh[0]);
        else if (fresh.length) PR.ui.toast(waiting + ' books are already in your library', { action: { label: 'Review', run: () => H.go('import') } });
      }
      return;
    }
    const total = queue.filter((q) => q.state !== 'duplicate' && q.state !== 'samebook' && !q.skipped && !(q.state === 'done' && q.notified) && !(q.state === 'error' && q.notified)).length;
    const cur = active.find((q) => q.state !== 'queued') || active[0];
    const n = total - active.length + 1;
    if (!pill) {
      pill = PR.ui.busy('Importing…');
      const el = document.querySelector('#ui-layer > .busy:last-of-type');
      if (el) { el.classList.add('h-pill'); el.title = 'Show import queue'; el.addEventListener('click', () => H.go('import')); }
    }
    const verb = cur.mode === 'reconvert' ? 'Re-converting' : 'Importing';
    pill.set(verb + (total > 1 ? ' ' + n + '/' + total : '') + ' · ' + cur.name, cur.state === 'converting' ? cur.frac : cur.state === 'saving' ? 1 : 0.02);
  }

  /* ── #import screen ───────────────────────────────────────────────────── */
  function row(it) {
    const el = h('div.q-row.q-' + it.state, { dataset: { qid: it.qid } });
    fill(el, it);
    rows.set(it.qid, el);
    return el;
  }
  function fill(el, it) {
    el.className = 'q-row q-' + it.state;
    el.textContent = '';
    const icon = it.state === 'done' ? 'finished' : it.state === 'error' ? 'x' : it.state === 'duplicate' || it.state === 'samebook' ? 'copy' : 'file';
    const status = it.state === 'error' ? it.error : it.state === 'samebook' ? 'Already in your library as ' + String(it.sameFmt || '').toUpperCase() + '. This file is ' + String((it.conv && it.conv.format) || '').toUpperCase() + '.' : it.state === 'converting' ? (it.text || LABEL.converting) : it.state === 'done' && it.skipped ? 'Skipped (already in library)' : it.state === 'done' && it.opened ? 'Already in your library' :
      it.state === 'done' ? (it.mode === 'reconvert' ? 'Re-converted' : it.fromWish ? 'Moved from your Wishlist to To read' : LABEL.done) + (it.ms ? ' · ' + took(it.ms) : '') : LABEL[it.state];
    const main = h('div.q-main', null,
      h('div.q-name', { text: it.state === 'done' && it.title ? it.title : it.name }),
      h('div.q-status', { text: status + (it.state === 'done' || it.state === 'error' ? '' : ' · ' + H.fmt.size(it.size)) }),
      ['hashing', 'converting', 'saving'].includes(it.state) ? h('span.bar', null, h('i', { style: 'width:' + Math.round((it.state === 'saving' ? 1 : it.frac || 0.02) * 100) + '%' })) : null,
      it.state === 'done' && it.warnings && it.warnings.includes('scanned-pdf') ? h('div.q-warn', { text: 'Scanned book: shown as page images.' }) : null,
      it.state === 'done' && it.warnings && it.warnings.includes('ocr-text') ? h('div.q-warn', { text: 'Text came from OCR; the PDF version may read better.' }) : null);
    const act = h('div.q-act');
    if (it.state === 'duplicate') act.append(
      h('button', { type: 'button', text: 'Open', onclick: () => resolveDup(it, 'open') }),
      h('button', { type: 'button', text: 'Import anyway', onclick: () => resolveDup(it, 'force') }),
      h('button', { type: 'button', text: 'Replace', title: 'Convert again into the existing book (keeps notes and position)', onclick: () => resolveDup(it, 'replace') }),
      H.iconBtn('x', 'Skip', () => resolveDup(it, 'skip')));
    else if (it.state === 'samebook') act.append(
      h('button.primary', { type: 'button', text: 'Keep both formats', onclick: () => resolveSame(it, 'both') }),
      h('button', { type: 'button', text: 'Replace with this one', onclick: () => resolveSame(it, 'replace') }),
      h('button', { type: 'button', text: 'Skip', onclick: () => resolveSame(it, 'skip') }));
    else if (it.state === 'error') act.append(h('button', { type: 'button', text: 'Retry', onclick: () => retry(it) }), H.iconBtn('x', 'Remove', () => removeItem(it)));
    else if (it.state === 'done' && it.bookId && !it.skipped) act.append(h('button.primary', { type: 'button', text: 'Open', onclick: () => H.openBook(it.bookId) }));
    else if (it.state === 'queued') act.append(H.iconBtn('x', 'Remove', () => removeItem(it)));
    el.append(h('span.q-ic', null, H.icon(icon)), main, act);
  }
  /** Update one item: its row in place when the #import screen is showing, plus the pill. */
  function update(it, progressOnly) {
    const el = rows.get(it.qid);
    if (el && el.isConnected) {
      if (progressOnly) {
        const bar = el.querySelector('.bar i'); if (bar) bar.style.width = Math.round((it.frac || 0) * 100) + '%';
        const st = el.querySelector('.q-status'); if (st) st.textContent = (it.text || LABEL.converting) + ' · ' + H.fmt.size(it.size);
      } else fill(el, it);
    }
    updatePill();
  }
  function redraw() { if (S.section === 'import' && !H.els.root.hidden) H.render({ keepScroll: true }); }

  H.views.import = {
    render({ bar, content, params }) {
      H.bar(bar, { title: 'Import', back: !U.isWide(), info: false,
        tools: [queue.some((q) => q.state === 'done' || q.state === 'error') ? h('button.h-textbtn', { type: 'button', text: 'Clear finished', onclick: () => {
          for (let i = queue.length - 1; i >= 0; i--) if (queue[i].state === 'done' || queue[i].state === 'error') queue.splice(i, 1);
          redraw();
        } }) : null] });
      content.className = 'h-content importpage';
      rows.clear();
      const zone = h('button.q-zone', { type: 'button', onclick: () => H.pickFiles() },
        H.icon('drop'),
        h('strong', { text: U.isWide() ? 'Drop books here or click to choose files' : 'Tap to choose books' }),
        h('span', { text: 'EPUB · PDF · TXT · Markdown · Word (.docx) · HTML · FB2' }),
        h('small', { text: 'Files are converted on this device and never uploaded.' }));
      content.append(zone);
      if (params.shared && !queue.length) content.append(h('p.h-empty.small', { text: 'Receiving shared files…' }));
      if (queue.length) {
        content.append(h('h3.h-sect', { text: 'Queue' }));
        content.append(h('div.q-list', null, queue.slice().reverse().map(row)));
      }
      const tips = h('details.q-tips', null, h('summary', { text: 'Tips' }), h('ul', null,
        h('li', { text: 'On Android you can also share a file to Paper Reader from the Files app.' }),
        h('li', { text: 'On a Mac, drag files onto this window, or press ⌘O.' }),
        h('li', { text: 'The same file is recognised if you import it twice, so your notes and position are kept.' }),
        h('li', { text: 'Scanned PDFs (pictures of pages, no text) are shown as page images.' })));
      content.append(tips);
    },
  };
})();
