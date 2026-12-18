/* Paper Reader: Notes, Bookmarks, Settings, Stats and the first-run welcome (part of PR.home).
 * Notes     = kind 'note' + highlights (+ quotes that carry a note). Grouped by book or as a timeline.
 * Bookmarks = kind 'page' (Pages) + kind 'quote' (Quotes). Copy with attribution.
 * Clicking an item opens the book at that spot: PR.reader.open(bookId, { ch, b, o }). */
(function () {
  'use strict';
  const PR = window.PR, U = PR.util, h = U.h, H = PR.home, S = H.state;

  const COLORS = ['yellow', 'green', 'blue', 'pink'];
  const KIND = { highlight: 'Highlight', quote: 'Quote', page: 'Page', note: 'Note' };
  const KIND_ICON = { highlight: 'highlight', quote: 'quote', page: 'page', note: 'note' };

  /* ── Annotation items ─────────────────────────────────────────────────── */
  const attribution = (a) => {
    const b = S.byId.get(a.bookId) || {};
    const author = b.author || a.author, title = b.title || a.bookTitle;
    return '“' + String(a.text || '').trim() + '” — ' + [author, title].filter(Boolean).join(', ');
  };
  async function copy(text, msg) {
    try { await navigator.clipboard.writeText(text); PR.ui.toast(msg || 'Copied'); }
    catch (_) {
      // Fallback for browsers that block the clipboard API.
      const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (_) {}
      ta.remove(); PR.ui.toast(ok ? msg || 'Copied' : 'Copy is not allowed here');
    }
  }
  H.copyQuote = (a) => copy(attribution(a), 'Quote copied with attribution');

  function annoItem(a, opts = {}) {
    const b = S.byId.get(a.bookId) || {};
    const chTitle = a.chTitle || H.chapterTitle(b, a.ch);
    const meta = h('div.an-m', null, H.icon(KIND_ICON[a.kind] || 'note', 'sm'), h('span', { text: KIND[a.kind] || '' }));
    if (!opts.hideBook) meta.append(h('span.an-bk', { text: b.title || a.bookTitle || '' }));
    if (chTitle) meta.append(h('span', { text: chTitle }));
    if (a.pct != null) meta.append(h('span', { text: U.pct(a.pct) }));
    meta.append(h('span', { text: H.fmt.date(a.createdAt) }));
    const el = h('article.an.k-' + a.kind + (a.color ? '.c-' + a.color : ''), { tabindex: '-1', dataset: { id: a.id, kind: 'anno' }, 'aria-label': (KIND[a.kind] || '') + ': ' + String(a.text || a.note || '').slice(0, 80) });
    if (a.kind === 'page') {
      el.append(h('div.an-page', null, h('strong', { text: chTitle || 'Page' }), a.text ? h('p', { text: a.text }) : null));
    } else if (a.text) {
      el.append(h('blockquote.an-q', null, h('span', { text: a.text })));
    }
    if (a.note && a.note.trim()) el.append(h('p.an-n', { text: a.note }));
    el.append(h('div.an-foot', null, meta, h('div.an-act', null,
      a.kind !== 'page' && a.text ? H.iconBtn('copy', 'Copy with attribution', null, { cls: 'sm', attrs: { 'data-act': 'copy' } }) : null,
      H.iconBtn('more', 'More', null, { cls: 'sm', attrs: { 'data-act': 'more' } }))));
    return el;
  }
  H.annoList = function (list, opts = {}) {
    return h('div.an-list', null, list.map((a) => annoItem(a, opts)));
  };
  function annoMenu(a, anchor) {
    H.menu(anchor, [
      { label: 'Open in book', icon: 'open', run: () => H.openAnno(a) },
      a.text && a.kind !== 'page' ? { label: 'Copy with attribution', icon: 'copy', run: () => H.copyQuote(a) } : null,
      a.text ? { label: 'Copy text', icon: 'copy', run: () => copy(a.text) } : null,
      { label: a.note ? 'Edit note…' : 'Add note…', icon: 'edit', run: () => editNote(a) },
      U.isWide() ? { label: 'Show in info panel', icon: 'sidebar', run: () => { S.infoOpen = true; S.infoItem = { type: 'anno', id: a.id }; H.render({ keepScroll: true }); } } : null,
      { sep: true },
      { label: 'Delete', icon: 'trash', danger: true, run: () => removeAnno(a) },
    ].filter(Boolean), { title: KIND[a.kind] });
  }
  async function editNote(a) {
    const ta = h('textarea.h-notein', { rows: '5', 'aria-label': 'Note', placeholder: 'Write a note…' });
    ta.value = a.note || '';
    const p = PR.ui.dialog({ title: a.note ? 'Edit note' : 'Add note', body: h('div.h-ask', null, a.text ? h('blockquote.an-q.small', null, h('span', { text: a.text.slice(0, 300) })) : null, ta),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Save', value: true, primary: true }] });
    setTimeout(() => ta.focus(), 30);
    if (!(await p)) return;
    const note = ta.value.trim();
    await PR.store.putAnnotation(Object.assign({}, a, { note, updatedAt: Date.now() }));
    PR.bus.emit('annotations:changed', { bookId: a.bookId });
  }
  async function removeAnno(a) {
    const now = Date.now();
    await PR.store.putAnnotation(Object.assign({}, a, { deletedAt: now, updatedAt: now }));
    PR.bus.emit('annotations:changed', { bookId: a.bookId });
    PR.ui.toast(KIND[a.kind] + ' deleted', { action: { label: 'Undo', run: async () => {
      await PR.store.putAnnotation(Object.assign({}, a, { deletedAt: null, updatedAt: Date.now() }));
      PR.bus.emit('annotations:changed', { bookId: a.bookId });
    } } });
  }
  const findAnno = (el) => el && S.annos.find((x) => x.id === el.dataset.id);
  /** Shared click handling for annotation items (used by Notes, Bookmarks and the book page). */
  H.annoClick = function (e) {
    const el = e.target.closest('.an');
    const a = findAnno(el);
    if (!a) return;
    const act = e.target.closest('[data-act]');
    if (act) { e.stopPropagation(); if (act.dataset.act === 'copy') H.copyQuote(a); else annoMenu(a, act); return; }
    S.focusId = a.id;
    if (U.isWide() && S.infoOpen && H.lastPointer === 'mouse' && S.section !== 'book') {
      H.els.content.querySelectorAll('.an.cur').forEach((x) => x.classList.remove('cur'));
      el.classList.add('cur');
      H.showInfo({ type: 'anno', id: a.id });
      return;
    }
    H.openAnno(a);
  };
  H.annoContext = function (e) {
    const el = e.target.closest('.an');
    const a = findAnno(el);
    if (!a) return;
    e.preventDefault();
    if (!U.isWide() || H.lastPointer === 'touch') H.showInfo({ type: 'anno', id: a.id }, { sheet: true });   // long-press = quick look
    else annoMenu(a, { x: e.clientX, y: e.clientY });
  };

  /* ── Info panel content for an annotation (with its surrounding text) ── */
  H.infoAnno = function (a) {
    const b = S.byId.get(a.bookId) || {};
    const ctx = h('div.ia-ctx', null, h('p.ia-loading', { text: '…' }));
    const box = h('div.ia', null,
      h('div.ia-book', null, H.cover(b, 'xs'), h('div', null, h('strong', { text: b.title || a.bookTitle || '' }), h('small', { text: [b.author, a.chTitle || H.chapterTitle(b, a.ch)].filter(Boolean).join(' · ') }))),
      h('p.eyebrow', { text: KIND[a.kind] + (a.pct != null ? ' · ' + U.pct(a.pct) : '') + ' · ' + H.fmt.date(a.createdAt) }),
      ctx,
      a.note ? h('div.ia-note', null, h('p.eyebrow', { text: 'Note' }), h('p', { text: a.note })) : null,
      h('div.ib-act', null,
        h('button.primary', { type: 'button', 'data-close': '', onclick: () => H.openAnno(a) }, H.icon('open'), h('span', { text: 'Jump to' })),
        a.text && a.kind !== 'page' ? h('button', { type: 'button', onclick: () => H.copyQuote(a) }, H.icon('copy'), h('span', { text: 'Copy' })) : null,
        h('button', { type: 'button', 'data-close': '', onclick: () => H.whenSettled(() => editNote(a)) }, H.icon('edit'), h('span', { text: a.note ? 'Edit note' : 'Note' })),
        H.iconBtn('trash', 'Delete', () => removeAnno(a), { attrs: { 'data-close': '' } })));
    fillContext(a, ctx);
    return box;
  };
  /** Show the paragraph around the annotation (read from the stored chapter; text only, never HTML). */
  async function fillContext(a, ctx) {
    let blocks = null;
    try {
      const chap = await PR.store.chapter(a.bookId, a.ch);
      if (chap && chap.html && a.start) {
        const doc = new DOMParser().parseFromString('<body>' + chap.html, 'text/html');
        const get = (i) => { const n = doc.querySelector('[data-b="' + i + '"]'); return n ? n.textContent.replace(/\s+/g, ' ').trim() : null; };
        const endB = (a.end && a.end.b != null) ? a.end.b : a.start.b;
        blocks = { prev: get(a.start.b - 1), cur: get(a.start.b), next: get(endB + 1) };
      }
    } catch (e) { console.warn('[home] context', e); }
    ctx.textContent = '';
    const quote = String(a.text || '').trim();
    if (!blocks || !blocks.cur) {
      if (quote) ctx.append(h('blockquote.an-q' + (a.color ? '.c-' + a.color : ''), null, h('span', { text: quote })));
      return;
    }
    const trimEnd = (s) => (s.length > 220 ? '…' + s.slice(-220) : s);
    const trimStart = (s) => (s.length > 220 ? s.slice(0, 220) + '…' : s);
    if (blocks.prev) ctx.append(h('p.ia-dim', { text: trimEnd(blocks.prev) }));
    const p = h('p.ia-cur');
    const i = quote ? blocks.cur.indexOf(quote.slice(0, 60)) : -1;
    if (a.kind !== 'page' && i >= 0) {
      p.append(blocks.cur.slice(0, i), h('mark' + (a.color ? '.c-' + a.color : ''), { text: blocks.cur.slice(i, i + quote.length) }), blocks.cur.slice(i + quote.length));
    } else p.textContent = blocks.cur;
    ctx.append(p);
    if (blocks.next) ctx.append(h('p.ia-dim', { text: trimStart(blocks.next) }));
  }

  /* ── Notes & Bookmarks screens ────────────────────────────────────────── */
  function pick(section, type) {
    return S.annos.filter((a) => {
      if (section === 'notes') {
        if (type === 'highlights') return a.kind === 'highlight';
        if (type === 'notes') return H.isNote(a);
        return a.kind === 'note' || a.kind === 'highlight' || H.isNote(a);
      }
      if (type === 'pages') return a.kind === 'page';
      if (type === 'quotes') return a.kind === 'quote';
      return a.kind === 'page' || a.kind === 'quote';
    });
  }
  const posCmp = (x, y) => x.ch - y.ch || ((x.start && y.start) ? x.start.b - y.start.b || x.start.o - y.start.o : 0);
  function order(list, sort) {
    if (sort === 'book') {
      return list.slice().sort((x, y) => String((S.byId.get(x.bookId) || {}).title || '').localeCompare(String((S.byId.get(y.bookId) || {}).title || '')) || posCmp(x, y));
    }
    if (sort === 'old') return list.slice().sort((x, y) => x.createdAt - y.createdAt);
    return list.slice().sort((x, y) => y.createdAt - x.createdAt);
  }
  // Per-screen view options, remembered for this session.
  const VO = { notes: { group: 'book', sort: 'new', color: '' }, bookmarks: { group: 'none', sort: 'new', color: '' } };

  function annoScreen(section) {
    return {
      searchable: true,
      render({ bar, sub, content, params: p }) {
        const o = VO[section];
        const type = p.type || 'all';
        let list = pick(section, type);
        const total = list.length;
        if (p.book) list = list.filter((a) => a.bookId === p.book);
        if (o.color) list = list.filter((a) => a.color === o.color);
        if (S.query) list = list.filter((a) => H.matches([a.text, a.note, a.chTitle, (S.byId.get(a.bookId) || {}).title].join(' '), S.query));
        list = order(list, o.sort);

        const titles = section === 'notes'
          ? { all: 'Notes', highlights: 'Highlights', notes: 'Notes only' }
          : { all: 'Bookmarks', pages: 'Page bookmarks', quotes: 'Quotes' };
        const groupBtn = H.iconBtn(o.group === 'book' ? 'library' : o.group === 'day' ? 'recent' : 'list', 'Group', (e) => H.menu(e.currentTarget, [
          { label: 'Group by book', icon: 'library', checked: o.group === 'book', run: () => { o.group = 'book'; H.render(); } },
          { label: 'Timeline (by day)', icon: 'recent', checked: o.group === 'day', run: () => { o.group = 'day'; H.render(); } },
          { label: 'No grouping', icon: 'list', checked: o.group === 'none', run: () => { o.group = 'none'; H.render(); } },
        ], { title: 'Group', alignRight: true }));
        const sortBtn = H.iconBtn('sort', 'Sort', (e) => H.menu(e.currentTarget, [
          { label: 'Newest first', checked: o.sort === 'new', run: () => { o.sort = 'new'; H.render(); } },
          { label: 'Oldest first', checked: o.sort === 'old', run: () => { o.sort = 'old'; H.render(); } },
          { label: 'Book order', checked: o.sort === 'book', run: () => { o.sort = 'book'; H.render(); } },
        ], { title: 'Sort', alignRight: true }));
        const exportBtn = H.iconBtn('export', 'Export as Markdown', () => H.exportNotes([...new Set(list.map((a) => a.bookId))], list));
        H.bar(bar, { title: titles[type] || titles.all, count: total ? H.fmt.plural(list.length, 'item') : null, search: 'Search ' + section, tools: [groupBtn, sortBtn, list.length && (section === 'notes' || U.isWide()) ? exportBtn : null] });

        // Sub row: type segments, colour filter, book filter.
        const segs = section === 'notes' ? [['all', 'All'], ['highlights', 'Highlights'], ['notes', 'Notes']] : [['all', 'All'], ['pages', 'Pages'], ['quotes', 'Quotes']];
        const seg = h('div.seg.h-typeseg', { role: 'tablist' }, segs.map(([id, label]) => h('a' + (type === id ? '.on' : ''), {
          href: H.href('home/' + section, Object.assign({}, id === 'all' ? {} : { type: id }, p.book ? { book: p.book } : {})), role: 'tab', 'aria-selected': String(type === id), text: label })));
        const row = h('div.h-chips.an-filters', null, seg);
        if (section === 'notes' || type !== 'pages') {
          const dots = h('div.dots', { role: 'group', 'aria-label': 'Colour' });
          for (const c of COLORS) dots.append(h('button.dot.c-' + c + (o.color === c ? '.on' : ''), { type: 'button', 'aria-label': 'Only ' + c, 'aria-pressed': String(o.color === c), title: c[0].toUpperCase() + c.slice(1),
            onclick: () => { o.color = o.color === c ? '' : c; H.render({ keepScroll: true }); } }));
          row.append(dots);
        }
        const booksWith = [...new Set(pick(section, type).map((a) => a.bookId))].map((id) => S.byId.get(id)).filter(Boolean).sort((x, y) => String(x.title).localeCompare(y.title));
        if (booksWith.length > 1 || p.book) {
          const sel = h('select.h-booksel', { 'aria-label': 'Book' }, h('option', { value: '', text: 'All books' }),
            booksWith.map((b) => h('option', { value: b.id, selected: p.book === b.id ? true : null, text: b.title || 'Untitled' })));
          sel.addEventListener('change', () => H.go('home/' + section, Object.assign({}, type === 'all' ? {} : { type }, sel.value ? { book: sel.value } : {})));
          row.append(sel);
        }
        sub.append(row);

        content.className = 'h-content annos';
        if (!list.length) {
          const none = !total;
          content.append(h('div.h-empty', null, H.icon(section === 'notes' ? 'note' : 'bookmark', 'lg'),
            h('h2', { text: none ? (section === 'notes' ? 'No notes yet' : 'No bookmarks yet') : 'No matches' }),
            h('p', { text: none ? (section === 'notes'
              ? 'While reading, select text to highlight it or add a note. Everything you mark shows up here.'
              : 'While reading, tap the top-right corner to bookmark a page, or select text and choose “Save quote”.') : 'Try another search or filter.' }),
            !none ? h('button', { type: 'button', text: 'Clear filters', onclick: () => { o.color = ''; H.setQuery(''); H.go('home/' + section, type === 'all' ? {} : { type }); } }) : null));
          return;
        }
        if (o.group === 'book' && !p.book) {
          const by = new Map();
          for (const a of list) { if (!by.has(a.bookId)) by.set(a.bookId, []); by.get(a.bookId).push(a); }
          S.collapsed = S.collapsed || new Set();
          for (const [id, items] of by) {
            const b = S.byId.get(id) || {};
            const d = h('details.an-group', { open: S.collapsed.has(id) ? null : true, dataset: { book: id } },
              h('summary', null, H.cover(b, 'xs'), h('span.g-t', null, h('strong', { text: b.title || 'Untitled' }), h('small', { text: [b.author, H.members(b).length > 1 ? String(b.format).toUpperCase() : null].filter(Boolean).join(' · ') })), h('span.g-n', { text: String(items.length) }), H.icon('down', 'chev')),
              H.annoList(o.sort === 'book' ? items.slice().sort(posCmp) : items, { hideBook: true }));
            d.addEventListener('toggle', () => { if (d.open) S.collapsed.delete(id); else S.collapsed.add(id); });
            content.append(d);
          }
        } else if (o.group === 'day') {
          let day = null, box = null;
          for (const a of list) {
            const k = U.day(new Date(a.createdAt));
            if (k !== day) { day = k; content.append(h('h3.h-sect', { text: H.fmt.day(a.createdAt) })); box = h('div.an-list'); content.append(box); }
            box.append(annoItem(a, { hideBook: !!p.book }));
          }
        } else content.append(H.annoList(list, { hideBook: !!p.book }));
        const first = content.querySelector('.an');
        if (first) first.tabIndex = 0;
      },
      on: {
        click: (e) => H.annoClick(e),
        contextmenu: (e) => H.annoContext(e),
        focusin(e) {
          const el = e.target.closest('.an');
          if (!el) return;
          H.els.content.querySelectorAll('.an[tabindex="0"]').forEach((x) => { if (x !== el) x.tabIndex = -1; });
          el.tabIndex = 0;
          S.focusId = el.dataset.id;
          if (U.isWide() && S.infoOpen && H.lastPointer !== 'mouse') H.showInfo({ type: 'anno', id: el.dataset.id }, { panelOnly: true });
        },
      },
      onKey(e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return false;
        if (H.moveFocus(e, '.an')) return true;
        const el = document.activeElement && document.activeElement.closest && document.activeElement.closest('.an');
        const a = findAnno(el);
        if (!a) return false;
        if (e.key === 'Enter') { H.openAnno(a); return true; }
        if (e.key === ' ') { H.showInfo({ type: 'anno', id: a.id }, { sheet: !(U.isWide() && S.infoOpen) }); return true; }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && !String(getSelection())) { H.copyQuote(a); return true; }
        if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) { removeAnno(a); return true; }
        return false;
      },
    };
  }
  H.views.notes = annoScreen('notes');
  H.views.bookmarks = annoScreen('bookmarks');

  /* ── Export notes as Markdown ─────────────────────────────────────────── */
  H.exportNotes = function (bookIds, only) {
    const ids = [...new Set(bookIds)].filter((id) => S.byId.has(id));
    const keep = only ? new Set(only.map((a) => a.id)) : null;
    let md = '', n = 0;
    for (const id of ids) {
      const b = S.byId.get(id);
      const list = S.annos.filter((a) => a.bookId === id && (!keep || keep.has(a.id))).sort(posCmp);
      if (!list.length) continue;
      // Same format as the reader's own export when the extras module is loaded.
      if (PR.extras && PR.extras.toMarkdown) {
        const live = list.filter((x) => !x.deletedAt);
        if (!live.length) continue;
        md += PR.extras.toMarkdown(b, live) + '\n'; n += live.length;
        continue;
      }
      md += '# ' + (b.title || 'Untitled') + '\n' + (b.author ? '*' + b.author + '*\n' : '') + '\n';
      let ch = null;
      for (const a of list) {
        const t = a.chTitle || H.chapterTitle(b, a.ch);
        if (t && t !== ch) { ch = t; md += '## ' + t + '\n\n'; }
        if (a.kind === 'page') md += '- Page bookmark' + (a.pct != null ? ' (' + U.pct(a.pct) + ')' : '') + (a.text ? ': ' + a.text.trim() : '') + '\n\n';
        else if (a.text) md += String(a.text).trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
        if (a.note && a.note.trim()) md += (a.kind === 'note' && !a.text ? '' : '**Note:** ') + a.note.trim() + '\n\n';
        n++;
      }
      md += '\n';
    }
    if (!n) { PR.ui.toast('No notes to export'); return; }
    const name = (ids.length === 1 ? (S.byId.get(ids[0]).title || 'Book') + ' — notes' : 'Paper Reader notes ' + U.day()).replace(/[\\/:*?"<>|]+/g, ' ') + '.md';
    H.download(new Blob([md], { type: 'text/markdown' }), name);
    PR.ui.toast('Exported ' + H.fmt.plural(n, 'item'));
  };
  /** Save a Blob as a file via <a download>. */
  H.download = function (blob, name) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name, style: 'display:none' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  /* ── Settings (#settings) ─────────────────────────────────────────────── */
  const THEMES = [['paper', 'Paper', '#E6E3DC', '#1D1C1A'], ['white', 'White', '#FBFAF7', '#141414'], ['sepia', 'Sepia', '#F3EAD3', '#4B3A2A'],
    ['night', 'Night', '#1F1D1A', '#CFC8BC'], ['black', 'Black', '#000000', '#B5B5B5'], ['auto', 'Auto', null, null]];
  function themePicker(current, onPick) {
    const g = h('div.themes', { role: 'radiogroup', 'aria-label': 'Theme' });
    for (const [id, label, bg, ink] of THEMES) {
      const sw = h('span.sw' + (id === 'auto' ? '.auto' : ''), bg ? { style: 'background:' + bg + ';color:' + ink } : null, h('b', { text: 'Aa' }));
      g.append(h('button.theme' + (current === id ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(current === id), onclick: () => onPick(id) }, sw, h('span', { text: label })));
    }
    return g;
  }
  H.themePicker = themePicker;

  function section(title, ...rows) { return h('section.set-sec', null, h('h2', { text: title }), h('div.set-card', null, rows)); }
  function setRow(label, hint, control) {
    return h('div.set-row', null, h('div.set-l', null, h('span', { text: label }), hint ? h('small', { text: hint }) : null), control || null);
  }
  H.setRow = setRow;
  function toggle(path, value, label) {
    const cb = h('input.switch', { type: 'checkbox', role: 'switch', checked: value ? true : null, 'aria-label': label });
    cb.addEventListener('change', () => PR.settings.set(path, cb.checked));
    return cb;
  }
  function select(path, value, options, label) {
    const s = h('select', { 'aria-label': label }, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) ? true : null, text: t })));
    s.addEventListener('change', () => PR.settings.set(path, /^\d+$/.test(s.value) ? Number(s.value) : s.value));
    return s;
  }

  /** "App" rows: install / update (only when js/pwa.js is present). */
  function appRows() {
    const P = PR.pwa;
    if (!P) return [];
    const rows = [];
    let installed = false;
    try { installed = P.isInstalled && P.isInstalled(); } catch (_) {}
    if (installed) rows.push(setRow('Installed', 'Paper Reader runs as an app on this device and works offline.', h('span.set-ok', null, H.icon('check'))));
    else if (P.canInstall && P.canInstall()) rows.push(setRow('Install app', 'Adds Paper Reader to your home screen / Dock so it opens like an app and works offline.',
      h('button.primary', { type: 'button', onclick: () => H.installApp() }, H.icon('import'), h('span', { text: 'Install' }))));
    else rows.push(setRow('Install app', 'Open this page in Chrome and choose “Install app” (Android: ⋮ menu; Mac: icon in the address bar).', null));
    if (P.updateWaiting && P.updateWaiting()) rows.push(setRow('Update available', 'A new version is ready. Your library is not touched.',
      h('button', { type: 'button', text: 'Update now', onclick: () => P.applyUpdate && P.applyUpdate() })));
    return rows;
  }

  H.views.settings = {
    async render({ bar, content }) {
      H.bar(bar, { title: 'Settings', back: !U.isWide(), info: false });
      content.className = 'h-content settings';
      const a = PR.settings.app();
      const r = PR.settings.globalReader();

      content.append(section('Appearance',
        h('div.set-row.col', null, h('div.set-l', null, h('span', { text: 'App theme' }), h('small', { text: 'Colours of the library and menus. Auto follows your device’s light/dark mode.' })),
          themePicker(a.theme, (id) => PR.settings.set('app.theme', id)))));

      content.append(section('Library',
        setRow('Default view', null, select('app.view', a.view, [['grid', 'Grid'], ['compact', 'Compact grid'], ['covers', 'Covers only'], ['list', 'List'], ['columns', 'Columns (wide screens)']], 'Default view')),
        setRow('Covers per row', '“Auto” fits the window', select('app.gridSize', a.gridSize, [[0, 'Auto'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6'], [7, '7'], [8, '8'], [10, '10']], 'Covers per row')),
        setRow('Sort by', null, select('app.sort', a.sort, [['lastRead', 'Last read'], ['added', 'Date added'], ['title', 'Title'], ['author', 'Author'], ['progress', 'Progress'], ['random', 'Random']], 'Sort by')),
        setRow('Show reading progress', null, toggle('app.badges.progress', a.badges.progress, 'Show reading progress')),
        setRow('Show file format', null, toggle('app.badges.format', a.badges.format, 'Show file format')),
        setRow('Show NEW on unopened books', null, toggle('app.badges.fresh', a.badges.fresh, 'Show NEW badge')),
        setRow('Show note and bookmark counts', null, toggle('app.badges.counts', a.badges.counts, 'Show counts'))));

      const hasPanel = PR.reader && typeof PR.reader.settingsPanel === 'function';
      const fontNames = { literata: 'Literata', 'source-serif': 'Source Serif', 'eb-garamond': 'EB Garamond', atkinson: 'Atkinson Hyperlegible', times: 'Times New Roman', 'system-serif': 'System serif', 'system-sans': 'System sans' };
      content.append(section('Reading defaults',
        setRow('Theme, font, size, margins, page turns…', 'Applies to every book unless a book has its own settings. Now: ' +
          [r.theme[0].toUpperCase() + r.theme.slice(1), fontNames[r.font] || r.font, r.size ? r.size + ' px' : 'auto size'].join(' · '),
        hasPanel ? h('button', { type: 'button', onclick: () => PR.reader.settingsPanel(null) }, H.icon('settings2'), h('span', { text: 'Open' }))
          : h('div.set-inline', null,
            select('reader.theme', r.theme, [['paper', 'Paper'], ['white', 'White'], ['sepia', 'Sepia'], ['night', 'Night'], ['black', 'Black']], 'Reading theme'),
            select('reader.font', r.font, Object.entries(fontNames), 'Font'),
            select('reader.size', r.size, [[0, 'Auto size'], [16, '16 px'], [17, '17 px'], [18, '18 px'], [19, '19 px'], [20, '20 px'], [21, '21 px'], [22, '22 px'], [24, '24 px'], [26, '26 px'], [28, '28 px']], 'Text size'))),
        setRow('Reading history', 'Record reading time for stats', toggle('app.statsOn', a.statsOn, 'Record reading history'))));

      // Storage
      const persistOut = h('small.set-status');
      const usage = h('small', { text: 'Checking…' });
      const persistBtn = h('button', { type: 'button', text: 'Keep my library safe', onclick: async () => {
        const ok = await PR.store.persist();
        persistOut.textContent = ok ? '✓ Protected: the browser will not clear your books to free space.' : ok === false
          ? 'The browser said no for now. Chrome usually allows it once the app is installed or used often. Your books are still saved.'
          : 'This browser does not support it.';
        persistBtn.disabled = !!ok;
      } });
      content.append(section('Storage',
        setRow('Space used', null, usage),
        h('div.set-row.col', null, h('div.set-l', null, h('span', { text: 'Protect from clean-up' }), h('small', { text: 'Asks the browser never to delete your library when the device runs low on space.' })), h('div.set-inline', null, persistBtn), persistOut),
        setRow('Keep original files', 'Lets you re-convert a book later when the converter improves. Uses more space.', toggle('app.keepOriginals', a.keepOriginals, 'Keep original files'))));
      (async () => {
        const est = await PR.store.estimate();
        usage.textContent = est ? H.fmt.size(est.usage || 0) + ' used · ' + H.fmt.size(est.quota || 0) + ' available' : 'Unknown';
        try { if (navigator.storage && navigator.storage.persisted && await navigator.storage.persisted()) { persistOut.textContent = '✓ Protected'; persistBtn.disabled = true; } } catch (_) {}
      })();

      if (H.backup) content.append(section('Backup', ...H.backup.settingsRows()));

      const ar = appRows();
      // About
      const ver = h('p', { text: 'Version ' + PR.VERSION + ' · converter ' + PR.CONVERTER_VERSION });
      if (PR.pwa && PR.pwa.status) PR.pwa.status().then((st) => { if (st && st.version) ver.textContent = 'Version ' + st.version + ' · converter ' + PR.CONVERTER_VERSION; }).catch(() => {});
      const lic = [['pdf.js', 'Apache-2.0', 'vendor/pdfjs/LICENSE'], ['JSZip', 'MIT', 'vendor/jszip.LICENSE'], ['mammoth', 'BSD-2-Clause', 'vendor/mammoth.LICENSE'],
        ['marked', 'MIT', 'vendor/marked.LICENSE'], ['Literata', 'SIL OFL 1.1', 'fonts/literata.LICENSE'], ['Source Serif 4', 'SIL OFL 1.1', 'fonts/source-serif-4.LICENSE'],
        ['EB Garamond', 'SIL OFL 1.1', 'fonts/eb-garamond.LICENSE'], ['Atkinson Hyperlegible', 'SIL OFL 1.1', 'fonts/atkinson-hyperlegible.LICENSE'], ['Tinos (Times New Roman stand-in)', 'SIL OFL 1.1', 'fonts/tinos.LICENSE'], ['Figtree', 'SIL OFL 1.1', 'fonts/figtree.LICENSE']];
      content.append(section('About', ...ar,
        h('div.set-row.col', null, h('div.about', null,
          h('p.about-t', { text: 'Paper Reader' }), ver,
          h('p.small', { text: 'Works offline. Your books, notes and bookmarks are stored only on this device and are never uploaded.' }))),
        h('details.set-lic', null, h('summary', { text: 'Open-source licences' }),
          h('ul', null, lic.map(([n, l, f]) => h('li', null, h('a', { href: f, target: '_blank', rel: 'noopener', text: n }), h('small', { text: ' · ' + l })))))));
    },
  };

  /* ── Stats (#stats) ───────────────────────────────────────────────────── */
  H.views.stats = {
    render({ bar, content }) {
      H.bar(bar, { title: 'Stats', back: !U.isWide(), info: false });
      content.className = 'h-content stats';
      if (PR.extras && typeof PR.extras.renderStats === 'function') {
        const el = h('div.stats-host');
        content.append(el);
        try { PR.extras.renderStats(el); return; } catch (e) { console.error('[home] stats', e); el.remove(); }
      }
      const B = S.books, A = S.annos;
      const tile = (n, label) => h('div.tile', null, h('b', { text: String(n) }), h('span', { text: label }));
      content.append(h('div.tiles', null,
        tile(B.length, 'books'), tile(B.filter((b) => b.status === 'reading').length, 'reading'), tile(B.filter((b) => b.status === 'finished').length, 'finished'),
        tile(A.filter((a) => a.kind === 'highlight').length, 'highlights'), tile(A.filter(H.isNote).length, 'notes'), tile(A.filter((a) => a.kind === 'page' || a.kind === 'quote').length, 'bookmarks')));
      content.append(h('p.h-empty.small', { text: 'Reading time, pages per day and streaks are coming soon.' }));
    },
  };

  /* ── First-run welcome ────────────────────────────────────────────────── */
  H.welcome = function () {
    let sh;
    const body = h('div.welcome');
    const sizes = [['S', 17], ['M', 0], ['L', 22], ['XL', 25]];
    const sizeRow = h('div.seg.wsizes', { role: 'group', 'aria-label': 'Text size' });
    const drawSizes = () => {
      const cur = PR.settings.globalReader().size;
      sizeRow.textContent = '';
      for (const [label, px] of sizes) sizeRow.append(h('button' + (cur === px ? '.on' : ''), { type: 'button', 'aria-pressed': String(cur === px), onclick: async () => { await PR.settings.set('reader.size', px); drawSizes(); } },
        h('span', { style: 'font-size:' + (px ? px - 2 : 18) + 'px', text: 'Aa' }), h('small', { text: label })));
    };
    const themes = h('div');
    const drawThemes = () => {
      themes.textContent = '';
      themes.append(themePicker(PR.settings.app().theme, async (id) => {
        await PR.settings.set('app.theme', id);
        if (id !== 'auto') await PR.settings.set('reader.theme', id);
        drawThemes();
      }));
    };
    drawThemes(); drawSizes();
    const finish = () => { PR.store.setKv('onboarded', Date.now()); sh.close(); };
    body.append(
      h('div.w-hero', null, h('div.paper-ill.sm', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
        h('h2', { text: 'Welcome to Paper Reader' }),
        h('p', { text: 'Any book file becomes a calm, paper-like book. Everything works offline and stays on this device.' })),
      h('h3', { text: 'Pick a look' }), themes,
      h('h3', { text: 'Text size' }), sizeRow,
      h('div.w-act', null,
        h('button.primary', { type: 'button', onclick: () => { finish(); H.whenSettled(() => H.pickFiles()); } }, H.icon('import'), h('span', { text: 'Import books' })),
        h('button', { type: 'button', text: 'Later', onclick: () => finish() })),
      h('p.small', { text: 'You can change all of this later in Settings.' }));
    sh = PR.ui.sheet(body, { label: 'Welcome', onClose: () => PR.store.setKv('onboarded', Date.now()) });
  };
})();
