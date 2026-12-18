/* Paper Reader: backup file (part of PR.home).
 * Export: one JSON file with settings, shelves, book metadata (position, status, shelves, tags; no book content
 * or covers), annotations (including deletions, so they carry over) and reading sessions.
 * Import: merges into this device. Books are matched by file hash (ids differ per device). Newest edit wins.
 * Books that are not on this device yet are kept as "pending": their notes and position are applied
 * automatically when that file is imported later (see import.js → applyPending).
 * Wishlist entries have no file and no hash: they travel whole and are matched by id.
 * PDF + EPUB of one book: a record's group (altOf, a local id) travels as altHash = the hash of the group's first
 * record; links that cannot be made yet wait in kv 'altLinks' { childHash: rootHash } until both files are here. */
(function () {
  'use strict';
  const PR = window.PR, U = PR.util, h = U.h, H = PR.home, S = H.state;
  const BOOK_FIELDS = ['id', 'hash', 'format', 'fileName', 'size', 'title', 'author', 'lang', 'titleSource', 'addedAt', 'lastReadAt', 'finishedAt',
    'openedAt', 'status', 'statusAt', 'shelves', 'tags', 'rating', 'pos', 'settings', 'metaAt', 'charsTotal',
    'wish', 'note', 'priority', 'updatedAt', 'wishAddedAt'];
  const titleKey = (t) => H.norm(t).replace(/[^a-z0-9]+/g, ' ').replace(/^(the|a|an) /, '').trim();
  const pick = (b) => Object.fromEntries(BOOK_FIELDS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  let lastBackupAt = null, pendingCount = 0;

  // Keep the backup date cached so the library can show a gentle reminder without waiting.
  const load = H.load;
  H.load = async function () {
    await load();
    try {
      lastBackupAt = await PR.store.kv('lastBackupAt', null);
      pendingCount = Object.keys(await PR.store.kv('pendingRestore', {}) || {}).length;
    } catch (_) {}
  };
  H.backupDue = function () {
    const days = lastBackupAt ? Math.floor((Date.now() - lastBackupAt) / 864e5) : null;
    if (days == null) {
      const oldest = Math.min(...S.books.map((b) => b.addedAt || Date.now()));
      return Date.now() - oldest > 14 * 864e5 ? 'You have not made a backup yet.' : null;
    }
    return days > 14 ? 'Your last backup was ' + days + ' days ago.' : null;
  };

  /* ── Export ───────────────────────────────────────────────────────────── */
  async function deviceId() {
    let id = await PR.store.kv('deviceId', null);
    if (!id) { id = U.uid(); await PR.store.setKv('deviceId', id); }
    return id;
  }
  async function collect() {
    const [books, shelves, annotations, sessions] = await Promise.all([PR.store.books(), PR.store.shelves(), PR.store.annotations(), PR.store.sessions()]);
    const hashOf = new Map(books.map((b) => [b.id, b.hash]));
    const out = (b) => {
      const o = pick(b);
      if (b.altOf && hashOf.get(b.altOf)) o.altHash = hashOf.get(b.altOf);   // the other format's file, not a local id
      return o;
    };
    return {
      app: 'paper-reader', kind: 'backup', version: 1,
      exportedAt: Date.now(), appVersion: PR.VERSION, deviceId: await deviceId(),
      settings: PR.settings.raw(), settingsAt: await PR.store.kv('settingsAt', 0),
      shelves,
      books: books.map(out),
      annotations,
      sessions: sessions.map((s) => { const c = Object.assign({}, s, { bookHash: hashOf.get(s.bookId) }); delete c.id; return c; }),
      pending: await PR.store.kv('pendingRestore', {}),
      altLinks: await PR.store.kv('altLinks', {}),
    };
  }
  async function exportBackup(share) {
    const data = await collect();
    const name = 'paper-reader-backup-' + U.day() + '.json';
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (share) {
      const file = new File([blob], name, { type: 'application/json' });
      try {
        await navigator.share({ files: [file], title: 'Paper Reader backup' });
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        H.download(blob, name);
      }
    } else H.download(blob, name);
    lastBackupAt = Date.now();
    await PR.store.setKv('lastBackupAt', lastBackupAt);
    // Count books, not files: the PDF and EPUB of one book are one book. Wishlist entries are counted apart.
    const real = data.books.filter((b) => !b.wish);
    const nBooks = new Set(real.map((b) => b.altHash || b.hash)).size, nWish = data.books.length - real.length;
    PR.ui.toast('Backup saved: ' + H.fmt.plural(nBooks, 'book') + (nWish ? ', ' + nWish + ' on your Wishlist' : '') + ', ' +
      H.fmt.plural(data.annotations.filter((a) => !a.deletedAt).length, 'note and bookmark', 'notes and bookmarks'));
    H.render({ keepScroll: true });
  }
  const canShareFiles = () => {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.json', { type: 'application/json' })] })); } catch (_) { return false; }
  };

  /* ── Import (merge) ───────────────────────────────────────────────────── */
  async function importBackup(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (_) { PR.ui.toast('This is not a Paper Reader backup file'); return; }
    if (!data || data.app !== 'paper-reader' || data.kind !== 'backup') { PR.ui.toast('This is not a Paper Reader backup file'); return; }
    const busy = PR.ui.busy('Restoring backup…');
    const r = { books: 0, annos: 0, sessions: 0, shelves: 0, wish: 0, settings: false, missing: [] };
    try {
      // Settings: newest wins.
      const localAt = await PR.store.kv('settingsAt', 0);
      if (data.settings && (data.settingsAt || 0) > (localAt || 0)) { await PR.settings.replaceAll(data.settings); r.settings = true; }

      // Shelves: union by id, newest name wins.
      const localShelves = new Map((await PR.store.shelves()).map((s) => [s.id, s]));
      for (const s of data.shelves || []) {
        const l = localShelves.get(s.id);
        if (!l || (s.updatedAt || 0) > (l.updatedAt || 0)) { await PR.store.putShelf(s); r.shelves++; localShelves.set(s.id, s); }
      }

      // Books: matched by hash.
      const local = await PR.store.books();
      const byHash = new Map(local.filter((b) => b.hash).map((b) => [b.hash, b]));
      const localById = new Map(local.map((b) => [b.id, b]));
      const idMap = new Map(), hashOfId = new Map();
      const pending = (await PR.store.kv('pendingRestore', {})) || {};
      const altLinks = Object.assign({}, data.altLinks || {}, (await PR.store.kv('altLinks', {})) || {});
      for (const bb of data.books || []) {
        if (bb.wish) { if (await restoreWish(bb, localById, local, localShelves)) r.wish++; continue; }
        hashOfId.set(bb.id, bb.hash);
        if (bb.altHash) altLinks[bb.hash] = bb.altHash;
        const lb = byHash.get(bb.hash);
        if (!lb) {
          const p = pending[bb.hash] || { book: null, annotations: [], sessions: [] };
          if (!p.book || (bb.lastReadAt || 0) >= (p.book.lastReadAt || 0)) p.book = bb;
          pending[bb.hash] = p;
          r.missing.push((bb.title || bb.fileName || 'Untitled') + (bb.format ? ' · ' + String(bb.format).toUpperCase() : ''));
          continue;
        }
        idMap.set(bb.id, lb.id);
        const patch = mergeBook(lb, bb, localShelves);
        if (patch) { await PR.store.patchBook(lb.id, patch); r.books++; }
      }
      // Pending entries carried in the backup itself (books neither device has yet).
      for (const [hash, p] of Object.entries(data.pending || {})) {
        if (byHash.has(hash)) continue;
        const cur = pending[hash] || { book: p.book, annotations: [], sessions: [] };
        cur.annotations = mergeById(cur.annotations, p.annotations || []);
        pending[hash] = cur;
      }

      // Annotations: newest updatedAt wins (deletions travel as deletedAt).
      for (const a of data.annotations || []) {
        const localId = idMap.get(a.bookId);
        if (!localId) {
          const hash = hashOfId.get(a.bookId);
          if (hash && pending[hash]) pending[hash].annotations = mergeById(pending[hash].annotations, [a]);
          continue;
        }
        const mine = await PR.store.get('annotations', a.id);
        if (!mine || (a.updatedAt || 0) > (mine.updatedAt || 0)) {
          await PR.store.putAnnotation(Object.assign({}, a, { bookId: localId }));
          r.annos++;
        }
      }

      // Sessions: add the ones this device does not have (same book + start time).
      const have = new Set((await PR.store.sessions()).map((s) => s.bookId + ':' + s.start));
      for (const s of data.sessions || []) {
        const lb = byHash.get(s.bookHash);
        if (!lb) { if (pending[s.bookHash]) pending[s.bookHash].sessions.push(s); continue; }
        if (have.has(lb.id + ':' + s.start)) continue;
        const c = Object.assign({}, s, { bookId: lb.id }); delete c.bookHash; delete c.id;
        await PR.store.addSession(c);
        r.sessions++;
      }
      await PR.store.setKv('pendingRestore', pending);
      pendingCount = Object.keys(pending).length;
      // PDF + EPUB groups: link what is already here; the rest waits for the files.
      await PR.store.setKv('altLinks', altLinks);
      await relink();
    } catch (e) {
      console.error('[backup]', e);
      busy.done();
      PR.ui.toast('Could not restore: ' + e.message);
      return;
    }
    busy.done();
    PR.bus.emit('library:changed', {});
    PR.bus.emit('annotations:changed', { bookId: null });
    const body = h('div.h-ask', null,
      h('p', { text: [r.books ? H.fmt.plural(r.books, 'book') + ' updated' : null, r.wish ? H.fmt.plural(r.wish, 'Wishlist entry', 'Wishlist entries') + ' restored' : null, r.annos ? H.fmt.plural(r.annos, 'note or bookmark', 'notes and bookmarks') + ' restored' : null,
        r.shelves ? H.fmt.plural(r.shelves, 'shelf', 'shelves') : null, r.settings ? 'settings restored' : null].filter(Boolean).join(' · ') || 'Everything was already up to date.' }));
    if (r.missing.length) {
      body.append(h('p', { text: 'These books are not on this device yet. Import their files and their notes and reading position will be restored automatically:' }),
        h('ul.missing', null, [...new Set(r.missing)].sort().slice(0, 30).map((t) => h('li', { text: t }))),
        ...(r.missing.length > 30 ? [h('p.small', { text: '…and ' + (r.missing.length - 30) + ' more.' })] : []));
    }
    await PR.ui.dialog({ title: 'Backup restored', body, buttons: [{ label: 'OK', value: true, primary: true }] });
  }

  function mergeById(a, b) {
    const m = new Map((a || []).map((x) => [x.id, x]));
    for (const x of b || []) { const y = m.get(x.id); if (!y || (x.updatedAt || 0) > (y.updatedAt || 0)) m.set(x.id, x); }
    return [...m.values()];
  }
  /** A Wishlist entry from a backup. Matched by id; newest edit wins. Returns true if something changed. */
  async function restoreWish(bb, localById, local, shelves) {
    const lw = localById.get(bb.id);
    const okShelves = (ids) => (ids || []).filter((id) => shelves.has(id));
    if (lw) {
      if (!lw.wish) return false;   // already turned into the real book on this device
      if ((bb.updatedAt || 0) <= (lw.updatedAt || 0)) return false;
      await PR.store.patchBook(lw.id, { title: bb.title, author: bb.author || '', note: bb.note || '', priority: !!bb.priority, tags: bb.tags || [],
        shelves: [...new Set([...(lw.shelves || []), ...okShelves(bb.shelves)])], updatedAt: bb.updatedAt });
      return true;
    }
    // Already in the library here (imported under another id)? Then this wish came true: skip it.
    const k = titleKey(bb.title);
    if (k && local.some((b) => !b.wish && titleKey(b.title) === k)) return false;
    const w = Object.assign({ wish: true, status: 'wishlist', title: '', author: '', note: '', priority: false, addedAt: Date.now(), updatedAt: Date.now(),
      shelves: [], tags: [], format: null, chapters: [], toc: [], charsTotal: 0, counts: { highlight: 0, quote: 0, page: 0, note: 0 } }, bb);
    w.wish = true; w.status = 'wishlist'; w.priority = !!w.priority; w.shelves = okShelves(w.shelves);
    delete w.hash; delete w.altHash;   // the hash index is unique: an entry has no hash at all
    await PR.store.putBook(w);
    return true;
  }

  /** Make the PDF/EPUB groups that kv 'altLinks' asks for, where both files are now here. Returns how many. */
  async function relink() {
    let links;
    try { links = (await PR.store.kv('altLinks', {})) || {}; } catch (_) { return 0; }
    const keys = Object.keys(links);
    if (!keys.length) return 0;
    const books = (await PR.store.books()).filter((b) => !b.wish && b.hash);
    const byHash = new Map(books.map((b) => [b.hash, b]));
    let n = 0;
    for (const childHash of keys) {
      const c = byHash.get(childHash), root = byHash.get(links[childHash]);
      if (!c || !root) continue;
      const rootId = root.altOf || root.id;
      if ((c.altOf || c.id) !== rootId) {
        // c joins root's group; records that pointed at c move along with it.
        for (const b of books) if (b.altOf === c.id) { await PR.store.patchBook(b.id, { altOf: rootId }); b.altOf = rootId; }
        await PR.store.patchBook(c.id, { altOf: rootId });
        c.altOf = rootId;
        n++;
      }
      delete links[childHash];
    }
    await PR.store.setKv('altLinks', links);
    return n;
  }
  /** True if a restored backup says this file is one format of a book whose other format is already here
   *  (the import queue then skips its "same book in another format?" question). */
  async function altLinked(hash) {
    let links;
    try { links = (await PR.store.kv('altLinks', {})) || {}; } catch (_) { return false; }
    const partners = Object.entries(links).filter(([c, r]) => c === hash || r === hash).map(([c, r]) => (c === hash ? r : c));
    for (const ph of partners) if (await PR.store.bookByHash(ph)) return true;
    return false;
  }

  /** What to change on a local book given the same book from a backup (null = nothing). */
  function mergeBook(lb, bb, shelves) {
    const p = {};
    const posAt = (b) => (b.pos && b.pos.at) || b.lastReadAt || 0;
    const statusAt = (b) => Math.max(b.statusAt || 0, b.lastReadAt || 0);   // "dropped" changes the status, not lastReadAt
    if (bb.pos && posAt(bb) > posAt(lb)) p.pos = bb.pos;
    if ((bb.lastReadAt || 0) > (lb.lastReadAt || 0)) {
      p.lastReadAt = bb.lastReadAt;
      if (!lb.openedAt && bb.openedAt) p.openedAt = bb.openedAt;
    }
    if (bb.status && statusAt(bb) > statusAt(lb) && bb.status !== lb.status) {
      p.status = bb.status; p.finishedAt = bb.finishedAt || null;
      if (bb.statusAt) p.statusAt = bb.statusAt;
    }
    if ((bb.metaAt || 0) > (lb.metaAt || 0)) {
      Object.assign(p, { title: bb.title, author: bb.author, titleSource: bb.titleSource, tags: bb.tags || [], rating: bb.rating || 0, metaAt: bb.metaAt });
      if (bb.settings !== undefined) p.settings = bb.settings;
    }
    const sh = [...new Set([...(lb.shelves || []), ...(bb.shelves || []).filter((id) => shelves.has(id))])];
    if (sh.length !== (lb.shelves || []).length) p.shelves = sh;
    return Object.keys(p).length ? p : null;
  }

  /** Called by the import queue for a newly imported book. before=true: patch the record before saving;
   *  before=false: write the waiting notes/sessions and drop the pending entry. */
  async function applyPending(book, before) {
    let pending;
    try { pending = (await PR.store.kv('pendingRestore', {})) || {}; } catch (_) { return; }
    const p = pending[book.hash];
    if (!p) { if (!before) await relinkAfterImport(); return; }
    if (before) {
      const bb = p.book || {};
      const shelves = new Set((await PR.store.shelves()).map((s) => s.id));
      for (const k of ['pos', 'status', 'statusAt', 'finishedAt', 'lastReadAt', 'openedAt', 'tags', 'rating', 'settings', 'metaAt', 'note', 'wishAddedAt']) if (bb[k] != null) book[k] = bb[k];
      // The other format of this book is already here: join its group.
      if (bb.altHash) { const root = await PR.store.bookByHash(bb.altHash); if (root && !root.wish) book.altOf = root.altOf || root.id; }
      if (bb.titleSource === 'user') { book.title = bb.title; book.author = bb.author; book.titleSource = 'user'; }
      book.shelves = (bb.shelves || []).filter((id) => shelves.has(id));
      if (book.pos) book.pos.ch = Math.min(book.pos.ch || 0, book.chapters.length - 1);
      return;
    }
    for (const a of p.annotations || []) await PR.store.putAnnotation(Object.assign({}, a, { bookId: book.id }));
    for (const s of p.sessions || []) { const c = Object.assign({}, s, { bookId: book.id }); delete c.bookHash; delete c.id; await PR.store.addSession(c); }
    delete pending[book.hash];
    await PR.store.setKv('pendingRestore', pending);
    pendingCount = Object.keys(pending).length;
    await relinkAfterImport();
    if ((p.annotations || []).length) {
      PR.bus.emit('annotations:changed', { bookId: book.id });
      PR.ui.toast('Restored ' + H.fmt.plural(p.annotations.filter((a) => !a.deletedAt).length, 'note and bookmark', 'notes and bookmarks') + ' from your backup');
    }
  }

  async function relinkAfterImport() {
    try { if (await relink()) PR.ui.toast('Grouped with its other format, as in your backup'); } catch (e) { console.warn('[backup] relink', e); }
  }

  /* ── Settings rows ────────────────────────────────────────────────────── */
  function settingsRows() {
    const due = S.books.length ? H.backupDue() : null;
    const input = h('input', { type: 'file', accept: H.fileAccept('.json'), hidden: true, 'aria-hidden': 'true' });
    input.addEventListener('change', () => { const f = input.files[0]; input.value = ''; if (f) importBackup(f); });
    const rows = [
      H.setRow('Last backup', 'A backup holds your notes, bookmarks, reading positions, shelves and settings, not the books themselves. ' +
        'Use it to move between phone and Mac, or to keep your notes safe.',
      h('span.set-val' + (due ? '.warn' : ''), { text: lastBackupAt ? H.fmt.ago(lastBackupAt) : 'Never' })),
      h('div.set-row.btns', null,
        h('button.primary', { type: 'button', onclick: () => exportBackup(false) }, H.icon('export'), h('span', { text: 'Export backup' })),
        canShareFiles() ? h('button', { type: 'button', onclick: () => exportBackup(true) }, H.icon('share'), h('span', { text: 'Share…' })) : null,
        h('button', { type: 'button', onclick: () => input.click() }, H.icon('import'), h('span', { text: 'Restore from backup' })),
        input),
    ];
    if (pendingCount) rows.push(H.setRow('Waiting for files', H.fmt.plural(pendingCount, 'book') + ' from a backup will get their notes back when you import the file.', null));
    return rows;
  }

  /** True if a restored backup is waiting for this file. */
  async function isPending(hash) {
    try { return !!((await PR.store.kv('pendingRestore', {})) || {})[hash]; } catch (_) { return false; }
  }

  H.backup = { collect, exportBackup, importBackup, applyPending, settingsRows, relink, altLinked, isPending };
})();
