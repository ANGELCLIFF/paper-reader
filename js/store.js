/* Paper Reader: IndexedDB storage (PR.store). Shapes are documented in js/contract.js. */
(function () {
  'use strict';
  const PR = window.PR;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(PR.DB.name, PR.DB.version); } catch (e) { reject(e); return; }
      req.onupgradeneeded = (ev) => {
        const db = req.result, tx = req.transaction;
        // Migrations: add a `case` per version; fall through so old installs walk every step.
        switch (ev.oldVersion) {
          case 0:
            for (const [name, def] of Object.entries(PR.DB.stores)) {
              const os = db.createObjectStore(name, { keyPath: def.keyPath, autoIncrement: !!def.autoIncrement });
              for (const [ix, opt] of Object.entries(def.indexes || {})) os.createIndex(ix, ix, { unique: !!opt.unique });
            }
          // case 1: future migrations go here, using tx.objectStore(...)
        }
        void tx;
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbp = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => console.warn('[store] upgrade blocked by another open tab');
    });
    return dbp;
  }

  const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

  /** Run fn(stores) in one transaction; resolves with fn's return value once committed. */
  async function tx(names, mode, fn) {
    const db = await open();
    const list = Array.isArray(names) ? names : [names];
    return new Promise((resolve, reject) => {
      const t = db.transaction(list, mode);
      const stores = Object.fromEntries(list.map((n) => [n, t.objectStore(n)]));
      let out;
      try { out = fn(stores, t); } catch (e) { try { t.abort(); } catch (_) {} reject(e); return; }
      t.oncomplete = async () => resolve(out instanceof Promise ? await out : out && out instanceof IDBRequest ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    });
  }

  const get = (store, key) => tx(store, 'readonly', (s) => s[store].get(key));
  const put = (store, val) => tx(store, 'readwrite', (s) => s[store].put(val));
  const del = (store, key) => tx(store, 'readwrite', (s) => s[store].delete(key));
  const all = (store) => tx(store, 'readonly', (s) => s[store].getAll());
  const byIndex = (store, index, value) => tx(store, 'readonly', (s) => s[store].index(index).getAll(value));

  PR.store = {
    open, tx, get, put, del, all, byIndex, wrap,

    /* Books */
    books: () => all('books'),
    book: (id) => get('books', id),
    putBook: (b) => put('books', b),
    bookByHash: (hash) => tx('books', 'readonly', (s) => s.books.index('hash').get(hash)),
    /** Patch a few fields of a book record (read-modify-write in one transaction). */
    patchBook(id, patch) {
      return tx('books', 'readwrite', (s) => {
        const r = s.books.get(id);
        r.onsuccess = () => { if (r.result) s.books.put(Object.assign(r.result, typeof patch === 'function' ? patch(r.result) : patch)); };
      });
    },

    /* Chapters & images (loaded lazily, one chapter at a time) */
    chapter: (bookId, i) => get('chapters', [bookId, i]),
    images: (bookId) => byIndex('images', 'bookId', bookId),
    image: (bookId, key) => get('images', [bookId, key]),
    original: (bookId) => get('originals', bookId),

    /** Save a freshly converted book (all stores in one transaction). */
    saveConverted(book, conv, originalFile) {
      const names = ['books', 'chapters', 'images'].concat(originalFile ? ['originals'] : []);
      return tx(names, 'readwrite', (s) => {
        s.books.put(book);
        conv.chapters.forEach((c, i) => s.chapters.put({ bookId: book.id, i, title: c.title, html: c.html, chars: c.chars, cont: !!c.cont }));
        for (const im of conv.images) s.images.put({ bookId: book.id, key: im.key, blob: im.blob, w: im.w, h: im.h });
        if (originalFile) s.originals.put({ bookId: book.id, blob: originalFile, fileName: originalFile.name, type: originalFile.type });
      });
    },

    /** Delete a book and everything that belongs to it. */
    async deleteBook(id) {
      const names = ['books', 'chapters', 'images', 'originals', 'annotations', 'sessions'];
      await tx(names, 'readwrite', (s) => {
        s.books.delete(id);
        s.originals.delete(id);
        for (const st of ['chapters', 'images', 'annotations', 'sessions']) {
          const c = s[st].index('bookId').openKeyCursor(IDBKeyRange.only(id));
          c.onsuccess = () => { const cur = c.result; if (cur) { s[st].delete(cur.primaryKey); cur.continue(); } };
        }
      });
    },

    /* Annotations */
    annotations: (bookId) => (bookId ? byIndex('annotations', 'bookId', bookId) : all('annotations')),
    putAnnotation: (a) => put('annotations', a),

    /* Sessions (reading stats) */
    addSession: (s) => put('sessions', s),
    sessions: () => all('sessions'),

    /* Shelves */
    shelves: () => all('shelves'),
    putShelf: (s) => put('shelves', s),
    delShelf: (id) => del('shelves', id),

    /* Key/value */
    async kv(k, fallback) { const r = await get('kv', k); return r ? r.v : fallback; },
    setKv: (k, v) => put('kv', { k, v }),

    /** Ask the browser not to evict our data. Returns true/false, or null if unsupported. */
    async persist() {
      try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : null; } catch (_) { return null; }
    },
    async estimate() {
      try { return navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (_) { return null; }
    },
  };
})();
