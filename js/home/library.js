/* Paper Reader: Library screen and Book info page (part of PR.home).
 * Library: continue-reading hero, grid / compact / covers-only / list / columns views, tri-state filters,
 * sort, badges, shelves, multi-select (long-press, ⌘/shift-click or the Select button).
 * Book page (#book/ID): editable title/author, status, shelves, tags, contents, the book's notes and bookmarks. */
(function () {
  'use strict';
  const PR = window.PR, U = PR.util, h = U.h, H = PR.home, S = H.state;
  const app = () => PR.settings.app();

  // 'dropped' = started and quit: never under Reading or "Continue reading". ('wishlist' is only for Wishlist entries.)
  const STATUS = { toread: 'To read', reading: 'Reading', finished: 'Finished', dropped: 'Dropped' };
  H.STATUS = STATUS;
  const SORTS = [['lastRead', 'Last read', 'desc'], ['added', 'Date added', 'desc'], ['title', 'Title', 'asc'],
    ['author', 'Author', 'asc'], ['progress', 'Progress', 'desc'], ['random', 'Random', 'desc']];
  const VIEWS = [['grid', 'Grid', 'grid'], ['compact', 'Compact grid', 'compact'], ['covers', 'Covers only', 'covers'],
    ['list', 'List', 'list'], ['columns', 'Columns', 'columns']];
  const FILTER_LABELS = { fresh: 'New (never opened)', notes: 'Has notes', marks: 'Has bookmarks' };

  /* ── Choosing and ordering books ──────────────────────────────────────── */
  function scoped(p) {
    let list = S.shown;
    const f = p.f || 'all';
    if (STATUS[f]) list = list.filter((b) => b.status === f);
    if (f === 'recent') { const cut = Date.now() - 30 * 864e5; list = list.filter((b) => b.addedAt >= cut); }
    if (p.shelf) list = list.filter((b) => (b.shelves || []).includes(p.shelf));
    if (p.tag) list = list.filter((b) => (b.tags || []).includes(p.tag));
    if (p.format) list = list.filter((b) => H.formatsOf(b).includes(p.format));
    return list;
  }
  function triPass(map, value) {
    if (map[value] === -1) return false;
    const inc = Object.keys(map).filter((k) => map[k] === 1);
    return !inc.length || inc.includes(value);
  }
  const boolPass = (state, has) => (state === 1 ? has : state === -1 ? !has : true);
  /** Format filter for a book that may exist in several formats. */
  function fmtPass(map, fmts) {
    const inc = Object.keys(map).filter((k) => map[k] === 1);
    if (inc.length && !fmts.some((f) => inc.includes(f))) return false;
    return !fmts.every((f) => map[f] === -1);
  }
  function filtered(list) {
    const F = S.filters;
    return list.filter((b) => {
      const c = S.shownCounts.get(b.id);
      return triPass(F.status, b.status) && fmtPass(F.format, H.formatsOf(b)) &&
        boolPass(F.fresh, H.isNew(b)) && boolPass(F.notes, !!(c && c.notes)) && boolPass(F.marks, !!(c && c.marks)) &&
        (!S.query || H.matches([b.title, b.author, (b.tags || []).join(' '), b.fileName].join(' '), S.query));
    });
  }
  function filtersActive() {
    const F = S.filters;
    return Object.values(F.status).some(Boolean) || Object.values(F.format).some(Boolean) || !!F.fresh || !!F.notes || !!F.marks;
  }
  const stripArticle = (t) => String(t || '').replace(/^(the|a|an)\s+/i, '');
  const lastName = (a) => { const p = String(a || '').trim().split(/\s+/); return (p.length > 1 ? p[p.length - 1] + ' ' : '') + p.join(' '); };
  const cmp = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
  function sorted(list) {
    const { sort, sortDir } = app();
    const dir = sortDir === 'asc' ? 1 : -1;
    const rnd = (b) => H.hashStr(b.id + ':' + S.seed);
    const byTitle = (a, b) => cmp(stripArticle(a.title), stripArticle(b.title));
    const fn = {
      title: byTitle,
      author: (a, b) => cmp(lastName(a.author), lastName(b.author)) || byTitle(a, b),
      lastRead: (a, b) => (a.lastReadAt || 0) - (b.lastReadAt || 0) || (a.addedAt || 0) - (b.addedAt || 0),
      added: (a, b) => (a.addedAt || 0) - (b.addedAt || 0),
      progress: (a, b) => H.pct(a) - H.pct(b) || byTitle(b, a),
      random: (a, b) => rnd(a) - rnd(b),
    }[sort] || byTitle;
    return list.slice().sort((a, b) => dir * fn(a, b));
  }
  H.libraryList = (p) => sorted(filtered(scoped(p || S.params)));

  function titleFor(p) {
    if (p.shelf) { const s = S.shelves.find((x) => x.id === p.shelf); return s ? s.name : 'Shelf'; }
    if (p.tag) return p.tag;
    if (p.format) return String(p.format).toUpperCase() + ' books';
    return { reading: 'Reading', toread: 'To read', finished: 'Finished', dropped: 'Dropped', recent: 'Recently added' }[p.f] || 'Library';
  }
  function effectiveView() {
    const v = app().view;
    return v === 'columns' && !U.isWide() ? 'grid' : VIEWS.some((x) => x[0] === v) ? v : 'grid';
  }

  /* ── Cards ────────────────────────────────────────────────────────────── */
  function badges(b) {
    const bd = app().badges || {};
    const out = [];
    const fmts = H.formatsOf(b);
    if (bd.format && b.format) out.push(h('span.bdg.fmt' + (fmts.length > 1 ? '.multi' : ''), { text: fmts.map((f) => f.toUpperCase()).join(' · ') }));
    if (b.status === 'finished') out.push(h('span.bdg.done', { title: 'Finished' }, H.icon('check')));
    else if (b.status === 'dropped') out.push(h('span.bdg.drop', { text: 'Dropped' }));
    else if (bd.fresh && H.isNew(b)) out.push(h('span.bdg.new', { text: 'NEW' }));
    const c = S.shownCounts.get(b.id);
    if (bd.counts && c && (c.notes || c.marks)) {
      const n = h('span.bdg.cnt', { title: H.fmt.plural(c.notes, 'note') + ', ' + H.fmt.plural(c.marks, 'bookmark') });
      if (c.notes) n.append(H.icon('note'), String(c.notes));
      if (c.marks) n.append(H.icon('bookmark'), String(c.marks));
      out.push(n);
    }
    const pct = H.pct(b);
    if (bd.progress && pct > 0 && b.status !== 'finished') out.push(h('span.bk-prog', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' })));
    return out;
  }
  function bookLabel(b) {
    return (b.title || 'Untitled') + (b.author ? ', by ' + b.author : '') + (H.pct(b) ? ', ' + U.pct(H.pct(b)) + ' read' : '') + (b.status === 'dropped' ? ', dropped' : '');
  }
  function card(b, view) {
    const sel = S.selected.has(b.id);
    const cov = H.cover(b);
    cov.append(...badges(b), h('span.bk-ck', { 'aria-hidden': 'true' }, H.icon('check')));
    const el = h('div.bk' + (sel ? '.sel' : '') + (b.status === 'dropped' ? '.dropped' : ''), {
      tabindex: '-1', role: 'button', 'aria-label': bookLabel(b), 'aria-pressed': S.selecting ? String(sel) : null,
      draggable: U.isWide() ? 'true' : null, dataset: { id: b.id, kind: 'book' },
    }, cov);
    if (view === 'grid') {
      const pct = H.pct(b);
      el.append(h('div.bk-t', { text: b.title || 'Untitled' }),
        h('div.bk-a', null, h('span', { text: b.author || '' }),
          app().badges.progress && pct > 0 && b.status !== 'finished' ? h('b', { text: U.pct(pct) }) : null));
    } else if (view === 'compact') {
      cov.append(h('div.bk-over', { text: b.title || 'Untitled' }));
    }
    return el;
  }
  function row(b) {
    const sel = S.selected.has(b.id);
    const pct = H.pct(b);
    const cov = H.cover(b, 'sm');
    cov.append(h('span.bk-ck', { 'aria-hidden': 'true' }, H.icon('check')));
    const c = S.shownCounts.get(b.id);
    return h('div.bk.row' + (sel ? '.sel' : '') + (b.status === 'dropped' ? '.dropped' : ''), {
      tabindex: '-1', role: 'button', 'aria-label': bookLabel(b), 'aria-pressed': S.selecting ? String(sel) : null,
      draggable: U.isWide() ? 'true' : null, dataset: { id: b.id, kind: 'book' },
    }, cov,
    h('div.r-main', null,
      h('div.bk-t', { text: b.title || 'Untitled' }),
      h('div.bk-a', { text: b.author || 'Unknown author' }),
      h('div.r-prog', null, h('span.bar', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' })),
        h('small', { text: b.status === 'finished' ? 'Finished' : b.status === 'dropped' ? 'Dropped' + (pct ? ' at ' + U.pct(pct) : '') : pct ? U.pct(pct) : H.isNew(b) ? 'New' : 'Not started' }))),
    h('div.r-col.r-status', null, h('span.pill.st-' + b.status, { text: STATUS[b.status] || '' })),
    h('div.r-col.r-fmt', { text: H.formatsOf(b).map((f) => f.toUpperCase()).join(' · ') }),
    h('div.r-col.r-cnt', null, c && c.notes ? h('span', null, H.icon('note'), String(c.notes)) : null, c && c.marks ? h('span', null, H.icon('bookmark'), String(c.marks)) : null),
    h('div.r-col.r-date', { text: b.lastReadAt ? H.fmt.ago(b.lastReadAt) : 'Added ' + H.fmt.date(b.addedAt) }));
  }

  /* ── Continue-reading hero ────────────────────────────────────────────── */
  function hero() {
    const reading = S.shown.filter((b) => b.status === 'reading' && b.lastReadAt).sort((a, b) => b.lastReadAt - a.lastReadAt);
    const b = reading[0];
    if (!b) return null;
    const pct = H.pct(b);
    const where = b.pos ? H.chapterTitle(b, b.pos.ch) : '';
    const open = () => H.openBook(b.id);
    const cov = H.cover(b, 'hero-cover');
    cov.addEventListener('click', open);
    const others = reading.slice(1, 5);
    return h('section.hero', { 'aria-label': 'Continue reading' }, cov,
      h('div.hero-body', null,
        h('p.eyebrow', { text: 'Continue reading' }),
        h('h2.hero-t', { text: b.title || 'Untitled' }),
        b.author ? h('p.hero-a', { text: b.author }) : null,
        where ? h('p.hero-w', { text: where }) : null,
        h('div.hero-prog', null, h('span.bar', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' })),
          h('small', { text: U.pct(pct) + (H.timeLeft(b) ? ' · ' + H.timeLeft(b) : '') })),
        h('div.hero-act', null,
          h('button.primary', { type: 'button', onclick: open }, H.icon('open'), h('span', { text: 'Continue' })),
          h('a.btn-ghost', { href: '#book/' + encodeURIComponent(b.id), text: 'Details' }))),
      others.length && U.isWide() ? h('div.hero-also', null, h('p.eyebrow', { text: 'Also reading' }),
        h('div.hero-mini', null, others.map((o) => {
          const m = H.cover(o, 'mini');
          return h('button.hero-m', { type: 'button', title: o.title, 'aria-label': 'Continue ' + o.title, onclick: () => H.openBook(o.id) },
            m, h('span', { text: U.pct(H.pct(o)) }));
        }))) : null);
  }

  /* ── Library view ─────────────────────────────────────────────────────── */
  function viewSwitch() {
    const cur = effectiveView();
    const seg = h('div.seg.h-viewseg', { role: 'group', 'aria-label': 'View' });
    for (const [id, label, ic] of VIEWS) {
      if (id === 'columns' && !U.isWide()) continue;
      seg.append(H.iconBtn(ic, label, () => PR.settings.set('app.view', id), { pressed: cur === id }));
    }
    const menuBtn = H.iconBtn(VIEWS.find((v) => v[0] === cur)[2], 'View', (e) => H.menu(e.currentTarget,
      VIEWS.map(([id, label, ic]) => ({ label, icon: ic, checked: cur === id, run: () => PR.settings.set('app.view', id) })), { title: 'View' }), { cls: 'h-viewmenu' });
    return [seg, menuBtn];
  }
  function sizeSlider() {
    const v = effectiveView();
    if (!['grid', 'compact', 'covers'].includes(v)) return null;
    const cols = app().gridSize || 6;
    const r = h('input.h-size', { type: 'range', min: '0', max: '10', step: '1', value: String(12 - cols), 'aria-label': 'Cover size', title: 'Cover size' });
    r.addEventListener('input', () => { const g = H.els.content.querySelector('.bk-grid'); if (g) { g.style.setProperty('--cols', 12 - r.value); g.classList.add('fixed'); } }, { passive: true });
    r.addEventListener('change', () => PR.settings.set('app.gridSize', 12 - Number(r.value)));
    return h('label.h-sizebox', null, H.icon('compact', 'sm'), r, H.icon('covers', 'sm'));
  }
  function sortBtn() {
    return H.iconBtn('sort', 'Sort', (e) => sortMenu(e.currentTarget));
  }
  function sortMenu(anchor) {
    const { sort, sortDir } = app();
    H.menu(anchor, SORTS.map(([id, label, def]) => ({
      label, checked: sort === id, hint: sort === id && id !== 'random' ? (sortDir === 'asc' ? '↑' : '↓') : '',
      run: () => setSort(id, def),
    })).concat([{ sep: true }, { label: sortDir === 'asc' ? 'Ascending' : 'Descending', icon: 'sort', run: () => PR.settings.set('app.sortDir', sortDir === 'asc' ? 'desc' : 'asc') }]),
    { title: 'Sort by', alignRight: true });
  }
  async function setSort(id, def) {
    const a = app();
    if (id === 'random') S.seed = Math.floor(Math.random() * 1e9);
    if (a.sort === id && id !== 'random') return PR.settings.set('app.sortDir', a.sortDir === 'asc' ? 'desc' : 'asc');
    await PR.settings.set('app.sortDir', def);
    return PR.settings.set('app.sort', id);
  }
  function filterBtn() {
    const b = H.iconBtn('filter', 'Filter, sort and display', () => filterSheet('filter'), { cls: filtersActive() ? 'dot' : '' });
    return b;
  }

  H.subRow = (sub, p) => subRow(sub, p);
  function subRow(sub, p) {
    const wide = U.isWide();
    if (!wide) {
      // Phone: statuses + shelves as a chip row (Mihon-style categories).
      const chips = h('div.h-chips', { role: 'tablist' });
      const chip = (label, params, on, extra) => {
        const a = h('a.h-chip' + (on ? '.on' : ''), { href: H.href('home/library', params), role: 'tab', 'aria-selected': String(on) }, label);
        if (extra) extra(a);
        return a;
      };
      const wl = S.section === 'wishlist';
      const none = !wl && !p.f && !p.shelf && !p.tag && !p.format;
      chips.append(chip('All', {}, none));
      for (const k of ['reading', 'toread', 'finished', 'dropped']) chips.append(chip(STATUS[k], { f: k }, !wl && p.f === k));
      chips.append(h('i.h-chipsep'));
      // The Wishlist is its own screen; on a phone it lives in this chip row (the 4 bottom tabs stay).
      const wa = h('a.h-chip.wl' + (wl ? '.on' : ''), { href: '#home/wishlist', role: 'tab', 'aria-selected': String(wl) }, H.icon('wish', 'sm'), 'Wishlist');
      if (S.wish.length) wa.append(h('small', { text: String(S.wish.length) }));
      chips.append(wa);
      if (S.shelves.length) chips.append(h('i.h-chipsep'));
      for (const s of S.shelves) chips.append(chip(s.name, { shelf: s.id }, !wl && p.shelf === s.id, (a) => {
        a.addEventListener('contextmenu', (e) => { e.preventDefault(); H.shelves.menu(s, a); });
      }));
      if (!wl) chips.append(h('button.h-chip.add', { type: 'button', 'aria-label': 'New shelf', onclick: () => H.shelves.create() }, H.icon('plus'), 'Shelf'));
      if (!wl && (p.tag || p.format)) chips.prepend(h('a.h-chip.on', { href: '#home/library' }, H.icon(p.tag ? 'tag' : 'file'), titleFor(p), H.icon('x', 'sm')));
      sub.append(chips);
      requestAnimationFrame(() => { const on = chips.querySelector('.on'); if (on) on.scrollIntoView({ inline: 'center', block: 'nearest' }); });
    }
    if (S.section === 'wishlist') return;
    const active = activeChips();
    if (active.length) sub.append(h('div.h-chips.active', null, active));
  }
  function activeChips() {
    const out = [];
    const F = S.filters;
    const chip = (label, state, clear) => h('button.h-chip.f' + (state === -1 ? '.ex' : '.in'), { type: 'button', onclick: clear, title: 'Remove filter' },
      H.icon(state === -1 ? 'minus' : 'check', 'sm'), label, H.icon('x', 'sm'));
    for (const [k, v] of Object.entries(F.status)) if (v) out.push(chip(STATUS[k], v, () => { delete F.status[k]; H.render({ keepScroll: true }); }));
    for (const [k, v] of Object.entries(F.format)) if (v) out.push(chip(String(k).toUpperCase(), v, () => { delete F.format[k]; H.render({ keepScroll: true }); }));
    for (const k of ['fresh', 'notes', 'marks']) if (F[k]) out.push(chip(FILTER_LABELS[k], F[k], () => { F[k] = 0; H.render({ keepScroll: true }); }));
    if (S.query) out.push(h('button.h-chip.f.q', { type: 'button', onclick: () => H.setQuery('') }, H.icon('search', 'sm'), '“' + S.query + '”', H.icon('x', 'sm')));
    if (out.length > 1) out.push(h('button.h-chip.clear', { type: 'button', text: 'Clear all', onclick: clearFilters }));
    return out;
  }
  function clearFilters() {
    S.filters = { status: {}, format: {}, fresh: 0, notes: 0, marks: 0 };
    if (S.query) H.setQuery(''); else H.render({ keepScroll: true });
  }

  function emptyLibrary() {
    return h('div.h-empty.big', null,
      h('div.paper-ill', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      h('h2', { text: 'Your library is empty' }),
      h('p', { text: U.isWide() ? 'Drop books anywhere on this window, or choose files to import.' : 'Tap Import to add books from your phone.' }),
      h('button.primary', { type: 'button', onclick: () => H.pickFiles() }, H.icon('import'), h('span', { text: 'Import books' })),
      h('p.small', { text: 'EPUB · PDF · TXT · Markdown · Word (.docx) · HTML · FB2' }),
      h('p.small', { text: 'Books stay on this device. Nothing is uploaded.' }));
  }

  H.views.library = {
    searchable: true,
    render({ bar, sub, content, params: p }) {
      const view = effectiveView();
      const list = H.libraryList(p);
      const wide = U.isWide();
      if (S.selecting) {
        H.bar(bar, { title: S.selected.size ? S.selected.size + ' selected' : 'Select books', info: true,
          tools: [h('button.h-textbtn', { type: 'button', text: 'Select all', onclick: () => selectAll(list) }),
            h('button.h-textbtn', { type: 'button', text: 'Done', onclick: () => H.endSelect() })] });
      } else {
        const [seg, vmenu] = viewSwitch();
        H.bar(bar, {
          title: titleFor(p), count: S.books.length ? H.fmt.plural(list.length, 'book') : null, search: 'Search books',
          tools: wide ? [seg, vmenu, sizeSlider(), sortBtn(), filterBtn(), H.iconBtn('select', 'Select books', () => startSelect())]
            : [filterBtn(), H.iconBtn('select', 'Select books', () => startSelect())],
        });
      }
      subRow(sub, p);
      content.className = 'h-content lib v-' + view;
      // Search also finds Wishlist entries; they are listed after the books, under their own heading.
      const wishHits = S.query && !S.selecting && H.wish ? H.wish.search(S.query) : [];
      const wishSection = () => { if (wishHits.length) content.append(H.wish.section(wishHits, view === 'list' ? 'list' : 'grid')); };
      if (!S.books.length) { if (wishHits.length) wishSection(); else content.append(emptyLibrary()); return; }
      const plain = !S.query && !filtersActive() && !p.shelf && !p.tag && !p.format && (!p.f || p.f === 'reading') && !S.selecting;
      if (plain && view !== 'columns') { const hr = hero(); if (hr) content.append(hr); }
      if (!list.length && wishHits.length) { wishSection(); return; }
      if (!list.length) {
        const shelfEmpty = p.shelf && !scoped(p).length;
        content.append(h('div.h-empty', null, H.icon(shelfEmpty ? 'shelf' : 'search', 'lg'),
          h('h2', { text: shelfEmpty ? 'This shelf is empty' : 'No matches' }),
          h('p', { text: shelfEmpty ? (wide ? 'Drag books onto the shelf in the sidebar, or select books and choose “Add to shelf”.' : 'Long-press books to select them, then choose “Add to shelf”.') : 'Nothing fits these filters.' }),
          shelfEmpty ? null : h('button', { type: 'button', text: 'Clear filters', onclick: clearFilters })));
        return;
      }
      if (view === 'columns') { content.append(columnsView(list)); wishSection(); return; }
      if (plain && content.firstChild) content.append(h('h3.h-sect', { text: p.f === 'reading' ? 'All reading' : 'All books' }));
      if (view === 'list') {
        content.append(h('div.bk-list', { role: 'list' },
          wide ? h('div.bk-lhead', { 'aria-hidden': 'true' }, h('span'), h('span', { text: 'Title' }), h('span', { text: 'Status' }), h('span', { text: 'Format' }), h('span', { text: 'Notes' }), h('span', { text: 'Last read' })) : null,
          list.map(row)));
      } else {
        const g = h('div.bk-grid' + (app().gridSize ? '.fixed' : ''), { role: 'list' }, list.map((b) => card(b, view)));
        if (app().gridSize) g.style.setProperty('--cols', app().gridSize);
        content.append(g);
      }
      if (S.focusId == null && list[0]) S.focusId = list[0].id;
      const f = content.querySelector('[data-id="' + CSS.escape(S.focusId || '') + '"]') || content.querySelector('.bk');
      if (f) f.tabIndex = 0;
      wishSection();
      backupHint(content);
    },
    after() { renderSelbar(); },
    on: {
      click(e) {
        if (H.wish && H.wish.click(e)) return;   // Wishlist entries shown in search results
        const el = e.target.closest('.bk, .col-a');
        if (!el) return;
        if (el.classList.contains('col-a')) { S.colAuthor = el.dataset.author; H.render({ keepScroll: true }); return; }
        const id = el.dataset.id;
        S.focusId = id;
        if (S.selecting || e.metaKey || e.ctrlKey || e.shiftKey) { e.preventDefault(); toggleSel(id, e.shiftKey); return; }
        if (el.closest('.cols') || (U.isWide() && S.infoOpen && H.lastPointer === 'mouse')) {
          // Finder mode: click selects and shows details, double-click opens.
          H.els.content.querySelectorAll('.bk.cur').forEach((x) => x.classList.remove('cur'));
          el.classList.add('cur');
          if (el.closest('.cols')) { S.colBook = id; H.render({ keepScroll: true }); return; }
          H.showInfo({ type: 'book', id });
          return;
        }
        H.openBook(id);
      },
      dblclick(e) {
        const el = e.target.closest('.bk');
        if (el && !S.selecting && !el.classList.contains('wish')) H.openBook(el.dataset.id);
      },
      contextmenu(e) {
        const el = e.target.closest('.bk');
        if (!el) return;
        if (el.classList.contains('wish')) { e.preventDefault(); H.wish.menu([el.dataset.id], { x: e.clientX, y: e.clientY }); return; }
        e.preventDefault();
        const id = el.dataset.id;
        if (H.lastPointer === 'touch' || H.lastPointer === 'pen' || !U.isWide()) {
          // Long-press (Android fires contextmenu): start or extend the selection, like Mihon.
          if (navigator.vibrate) try { navigator.vibrate(12); } catch (_) {}
          if (!S.selecting) startSelect(id); else toggleSel(id);
          return;
        }
        bookMenu(S.selected.has(id) && S.selected.size > 1 ? [...S.selected] : [id], { x: e.clientX, y: e.clientY });
      },
      dragstart(e) {
        const el = e.target.closest('.bk');
        if (!el) return;
        const ids = S.selected.has(el.dataset.id) ? [...S.selected] : [el.dataset.id];
        e.dataTransfer.setData('text/x-pr-books', ids.join(','));
        e.dataTransfer.effectAllowed = 'copy';
      },
      focusin(e) {
        const el = e.target.closest('.bk');
        if (!el) return;
        S.focusId = el.dataset.id;
        H.els.content.querySelectorAll('.bk[tabindex="0"]').forEach((x) => { if (x !== el) x.tabIndex = -1; });
        el.tabIndex = 0;
        if (U.isWide() && S.infoOpen && H.lastPointer !== 'mouse') H.showInfo({ type: 'book', id: el.dataset.id }, { panelOnly: true });
      },
    },
    onKey(e) {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape' && S.selecting) { H.endSelect(); return true; }
      if (mod && e.key.toLowerCase() === 'a') { if (!S.selecting) startSelect(); selectAll(H.libraryList(S.params)); return true; }
      const moved = H.moveFocus(e, '.bk');
      if (moved) {
        if (e.shiftKey && S.selecting) toggleSel(moved.dataset.id, false, true);
        return true;
      }
      const cur = document.activeElement && document.activeElement.closest && document.activeElement.closest('.bk');
      if (!cur) return false;
      const id = cur.dataset.id;
      if (cur.classList.contains('wish')) return H.wish.key(e, id);
      if (e.key === 'Enter') { if (S.selecting) toggleSel(id); else H.openBook(id); return true; }
      if (e.key === ' ') {
        if (S.selecting) toggleSel(id);
        else if (U.isWide() && S.infoOpen) H.showInfo({ type: 'book', id });
        else H.showInfo({ type: 'book', id }, { sheet: true });
        return true;
      }
      if ((e.key === 'Backspace' && mod) || e.key === 'Delete') { deleteBooks(H.expandIds(S.selecting && S.selected.size ? [...S.selected] : [id])); return true; }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { bookMenu([id], cur); return true; }
      return false;
    },
  };

  /* ── Columns view (Finder column browser: authors → books → preview) ──── */
  function columnsView(list) {
    const authors = new Map();
    for (const b of list) { const a = (b.author || '').trim() || 'Unknown author'; authors.set(a, (authors.get(a) || 0) + 1); }
    const names = [...authors.keys()].sort((a, b) => cmp(lastName(a), lastName(b)));
    if (S.colAuthor && S.colAuthor !== '*' && !authors.has(S.colAuthor)) S.colAuthor = '*';
    const ca = S.colAuthor || '*';
    const c1 = h('div.col', { role: 'list', 'aria-label': 'Authors' },
      h('button.col-a' + (ca === '*' ? '.on' : ''), { type: 'button', dataset: { author: '*' } }, h('span', { text: 'All authors' }), h('small', { text: String(list.length) })),
      names.map((n) => h('button.col-a' + (ca === n ? '.on' : ''), { type: 'button', dataset: { author: n } }, h('span', { text: n }), h('small', { text: String(authors.get(n)) }))));
    const books = ca === '*' ? list : list.filter((b) => ((b.author || '').trim() || 'Unknown author') === ca);
    if (!books.some((b) => b.id === S.colBook)) S.colBook = books[0] && books[0].id;
    const c2 = h('div.col', { role: 'list', 'aria-label': 'Books' }, books.map((b) => {
      const r = h('div.bk.crow' + (b.id === S.colBook ? '.cur' : '') + (S.selected.has(b.id) ? '.sel' : ''),
        { tabindex: b.id === S.colBook ? '0' : '-1', role: 'button', 'aria-label': bookLabel(b), draggable: 'true', dataset: { id: b.id, kind: 'book' } },
        H.cover(b, 'xs'), h('span.crow-t', { text: b.title || 'Untitled' }), h('small', { text: H.pct(b) ? U.pct(H.pct(b)) : '' }));
      return r;
    }));
    const cur = S.byId.get(S.colBook);
    const c3 = h('div.col.col-prev', null, cur ? H.infoBook(cur) : h('p.h-empty', { text: 'No book selected' }));
    return h('div.cols', null, c1, c2, c3);
  }

  /* ── Selection ────────────────────────────────────────────────────────── */
  H.startSelect = (id) => startSelect(id);
  H.toggleSel = (id, range, addOnly) => toggleSel(id, range, addOnly);
  H.selectAll = (list) => selectAll(list);
  function startSelect(id) {
    S.selecting = true;
    if (id) { S.selected.add(id); S.anchorId = id; }
    H.render({ keepScroll: true });
  }
  H.endSelect = function (silent) {
    S.selecting = false; S.selected.clear(); S.anchorId = null;
    H.els.selbar.hidden = true;
    H.els.root.classList.remove('selecting');
    if (!silent) H.render({ keepScroll: true });
  };
  function selectAll(list) {
    const all = list.every((b) => S.selected.has(b.id));
    if (all) S.selected.clear(); else list.forEach((b) => S.selected.add(b.id));
    S.selecting = true;
    H.render({ keepScroll: true });
  }
  /** Toggle one book; shift = select the range from the last clicked book. Updates cards in place. */
  function toggleSel(id, range, addOnly) {
    if (!S.selecting) { S.selecting = true; H.els.root.classList.add('selecting'); }
    if (range && S.anchorId) {
      const ids = [...H.els.content.querySelectorAll('.bk')].map((x) => x.dataset.id);
      const a = ids.indexOf(S.anchorId), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) S.selected.add(ids[i]);
    } else if (S.selected.has(id) && !addOnly) S.selected.delete(id);
    else S.selected.add(id);
    if (!range) S.anchorId = id;
    if (!S.selected.size && !addOnly) { H.endSelect(); return; }
    // Update the cards and the bars without rebuilding the grid.
    H.els.content.querySelectorAll('.bk').forEach((el) => {
      const on = S.selected.has(el.dataset.id);
      el.classList.toggle('sel', on);
      el.setAttribute('aria-pressed', String(on));
    });
    const t = H.els.bar.querySelector('.h-title span');
    if (t && H.els.bar.querySelector('.h-textbtn')) t.textContent = S.selected.size + ' selected';
    else H.render({ keepScroll: true });
    renderSelbar();
  }
  H.renderSelbar = () => renderSelbar();
  function renderSelbar() {
    const bar = H.els.selbar;
    if (!['library', 'wishlist'].includes(S.section) || !S.selecting) { bar.hidden = true; return; }
    bar.hidden = false;
    bar.textContent = '';
    if (S.section === 'wishlist') { H.wish.selbar(bar); return; }
    const ids = () => H.expandIds([...S.selected]);   // includes the other formats of each book
    const none = !S.selected.size;
    const act = (ic, label, fn, danger) => h('button.h-sa' + (danger ? '.risky' : ''), { type: 'button', disabled: none || null, onclick: (e) => fn(e.currentTarget) },
      H.icon(ic), h('span', { text: label }));
    bar.append(...[
      act('finished', 'Status', (el) => statusMenu(ids(), el)),
      act('shelf', 'Shelf', (el) => shelfMenu(ids(), el)),
      act('export', 'Export notes', () => H.exportNotes && H.exportNotes(ids())),
      act('refresh', 'Re-convert', () => reconvertMany(ids())),
      S.selected.size === 1 ? act('info', 'Info', () => H.go('book/' + encodeURIComponent([...S.selected][0]))) : null,
      act('trash', 'Delete', () => deleteBooks(ids()), true)].filter(Boolean));
  }

  /* ── Book actions ─────────────────────────────────────────────────────── */
  function bookMenu(cardIds, anchor) {
    const one = cardIds.length === 1 ? S.byId.get(cardIds[0]) : null;
    const ids = H.expandIds(cardIds);   // actions apply to every format of the book
    const items = [];
    if (one) {
      items.push({ label: one.lastReadAt ? 'Continue reading' : 'Open', icon: 'open', run: () => H.openBook(one.id) });
      items.push({ label: 'Book details', icon: 'info', run: () => H.go('book/' + encodeURIComponent(one.id)) });
      if (U.isWide()) items.push({ label: 'Show in info panel', icon: 'sidebar', hint: '⌘I', run: () => { S.infoOpen = true; H.showInfo({ type: 'book', id: one.id }); H.render({ keepScroll: true }); } });
      items.push({ sep: true });
    }
    for (const k of Object.keys(STATUS)) items.push({ label: 'Mark as ' + STATUS[k].toLowerCase(), checked: !!one && one.status === k, run: () => setStatus(ids, k) });
    items.push({ sep: true });
    items.push({ label: 'Add to shelf…', icon: 'shelf', run: () => shelfMenu(ids, anchor) });
    items.push({ label: 'Export notes', icon: 'export', run: () => H.exportNotes && H.exportNotes(ids) });
    if (ids.some((id) => (S.byId.get(id) || {}).hasOriginal)) items.push({ label: 'Re-convert', icon: 'refresh', run: () => reconvertMany(ids) });
    if (!S.selecting) items.push({ label: 'Select', icon: 'select', run: () => { S.selecting = true; cardIds.forEach((i) => S.selected.add(i)); H.render({ keepScroll: true }); } });
    items.push({ sep: true });
    items.push({ label: cardIds.length > 1 ? 'Delete ' + cardIds.length + ' books…' : 'Delete…', icon: 'trash', danger: true, run: () => deleteBooks(ids) });
    H.menu(anchor, items, { title: one ? one.title : cardIds.length + ' books' });
  }
  H.bookMenu = bookMenu;
  function statusMenu(ids, anchor) {
    const one = ids.length === 1 ? S.byId.get(ids[0]) : null;
    H.menu(anchor, Object.keys(STATUS).map((k) => ({ label: STATUS[k], icon: k, checked: !!one && one.status === k, run: () => setStatus(ids, k) })), { title: 'Set status' });
  }
  async function setStatus(ids, st) {
    const now = Date.now();
    const before = [];   // for Undo
    for (const id of ids) {
      await PR.store.patchBook(id, (b) => {
        before.push({ id, status: b.status, finishedAt: b.finishedAt || null, pos: b.pos || null, statusAt: b.statusAt || null });
        return {
          status: st,
          statusAt: now,   // lets a backup restore tell which status is newer (dropping a book does not touch lastReadAt)
          finishedAt: st === 'finished' ? b.finishedAt || now : null,
          pos: st === 'toread' && b.pos && b.pos.pct < 0.02 ? null : b.pos,
        };
      });
    }
    // Count books, not files (PDF + EPUB of one book = one book).
    const n = new Set(ids.map((id) => { const b = S.byId.get(id); return (b && b.altOf) || id; })).size;
    PR.ui.toast(n === 1 ? 'Marked as ' + STATUS[st].toLowerCase() : n + ' books marked as ' + STATUS[st].toLowerCase(), { action: { label: 'Undo', run: async () => {
      for (const o of before) await PR.store.patchBook(o.id, { status: o.status, finishedAt: o.finishedAt, pos: o.pos, statusAt: Date.now() });
      PR.bus.emit('library:changed', {});
    } } });
    PR.bus.emit('library:changed', {});
  }
  H.setStatus = setStatus;

  async function deleteBooks(ids) {
    if (!ids.length) return;
    const keys = new Set(ids.map((id) => { const b = S.byId.get(id); return b ? b.altOf || b.id : id; }));
    const one = keys.size === 1 ? S.byId.get(ids[0]) : null;
    const fmts = one && ids.length > 1 ? ' (' + ids.map((id) => String((S.byId.get(id) || {}).format || '').toUpperCase()).join(' and ') + ')' : '';
    const n = ids.reduce((s, id) => { const c = S.counts.get(id); return s + (c ? c.highlight + c.quote + c.page + c.note : 0); }, 0);
    const ok = await PR.ui.confirm(one ? 'Delete “' + (one.title || 'Untitled') + '”' + fmts + '?' : 'Delete ' + keys.size + ' books?',
      'The book' + (one ? '' : 's') + ' will be removed from this device' + (n ? ', with ' + H.fmt.plural(n, 'note and bookmark', 'notes and bookmarks') : '') + '. This cannot be undone.' +
      ' Your original files elsewhere are not touched.', 'Delete', true);
    if (!ok) return;
    const busy = ids.length > 3 ? PR.ui.busy('Deleting…') : null;
    try {
      for (let i = 0; i < ids.length; i++) { await PR.store.deleteBook(ids[i]); if (busy) busy.set('Deleting ' + (i + 1) + '/' + ids.length, (i + 1) / ids.length); }
    } catch (e) { console.error(e); PR.ui.toast('Could not delete: ' + e.message); }
    if (busy) busy.done();
    ids.forEach((id) => S.selected.delete(id));
    if (S.selecting) H.endSelect(true);
    PR.ui.toast(one ? 'Deleted “' + (one.title || 'Untitled') + '”' : 'Deleted ' + keys.size + ' books');
    PR.bus.emit('library:changed', {});
    return true;
  }
  H.deleteBooks = deleteBooks;

  function reconvertMany(ids) {
    const ok = ids.filter((id) => (S.byId.get(id) || {}).hasOriginal);
    if (!ok.length) { PR.ui.toast('The original file was not kept, so this book cannot be re-converted. Import the file again instead.'); return; }
    if (!H.reconvert) return;
    ok.forEach((id) => H.reconvert(id));
    if (ok.length < ids.length) PR.ui.toast((ids.length - ok.length) + ' book(s) skipped: no original file kept');
  }

  /* ── Shelves ──────────────────────────────────────────────────────────── */
  /** Small text-input dialog. Resolves with the trimmed text, or null. */
  H.ask = async function (title, label, value, okLabel) {
    const inp = h('input', { type: 'text', value: value || '', 'aria-label': label, placeholder: label, maxlength: '80', autocomplete: 'off' });
    const body = h('div.h-ask', null, inp);
    const p = PR.ui.dialog({ title, body, buttons: [{ label: 'Cancel', value: false }, { label: okLabel || 'OK', value: true, primary: true }] });
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = inp.closest('dialog').querySelector('button.primary'); if (b) b.click(); } });
    const ok = await p;
    const v = inp.value.trim();
    return ok && v ? v : null;
  };
  function shelfMenu(ids, anchor) {
    const items = S.shelves.map((s) => {
      const all = ids.every((id) => ((S.byId.get(id) || {}).shelves || []).includes(s.id));
      return { label: s.name, icon: 'shelf', checked: all, run: () => H.shelves.toggle(ids, s.id) };
    });
    if (items.length) items.push({ sep: true });
    items.push({ label: 'New shelf…', icon: 'plus', run: async () => { const s = await H.shelves.create(); if (s) H.shelves.add(ids, s.id); } });
    H.menu(anchor, items, { title: 'Add to shelf' });
  }
  H.shelves = {
    async create(name) {
      name = name || await H.ask('New shelf', 'Shelf name', '', 'Create');
      if (!name) return null;
      const s = { id: U.uid(), name, order: S.shelves.length, updatedAt: Date.now() };
      await PR.store.putShelf(s);
      PR.bus.emit('library:changed', {});
      return s;
    },
    async rename(s) {
      const name = await H.ask('Rename shelf', 'Shelf name', s.name, 'Rename');
      if (!name) return;
      await PR.store.putShelf(Object.assign({}, s, { name, updatedAt: Date.now() }));
      PR.bus.emit('library:changed', {});
    },
    async remove(s) {
      const ok = await PR.ui.confirm('Delete shelf “' + s.name + '”?', 'The books stay in your library; only the shelf is removed.', 'Delete shelf', true);
      if (!ok) return;
      for (const b of S.books.concat(S.wish)) if ((b.shelves || []).includes(s.id)) await PR.store.patchBook(b.id, (x) => ({ shelves: (x.shelves || []).filter((i) => i !== s.id) }));
      await PR.store.delShelf(s.id);
      if (S.params.shelf === s.id) H.go('home/library', {}, true);
      PR.bus.emit('library:changed', {});
    },
    async add(ids, shelfId) {
      for (const id of ids) await PR.store.patchBook(id, (b) => ({ shelves: [...new Set([...(b.shelves || []), shelfId])] }));
      const s = S.shelves.find((x) => x.id === shelfId);
      // Count books, not files: ids include the other formats of each book (PDF + EPUB = one book).
      const n = new Set(ids.map((id) => { const b = S.byId.get(id); return (b && b.altOf) || id; })).size;
      PR.ui.toast((n === 1 ? 'Added' : 'Added ' + n + ' books') + ' to ' + (s ? s.name : 'shelf'));
      PR.bus.emit('library:changed', {});
    },
    async toggle(ids, shelfId) {
      const all = ids.every((id) => ((S.byId.get(id) || {}).shelves || []).includes(shelfId));
      if (!all) return H.shelves.add(ids, shelfId);
      for (const id of ids) await PR.store.patchBook(id, (b) => ({ shelves: (b.shelves || []).filter((x) => x !== shelfId) }));
      const s = S.shelves.find((x) => x.id === shelfId);
      PR.ui.toast('Removed from ' + (s ? s.name : 'shelf'));
      PR.bus.emit('library:changed', {});
    },
    menu(s, anchor) {
      H.menu(anchor, [
        { label: 'Open', icon: 'shelf', run: () => H.go('home/library', { shelf: s.id }) },
        { label: 'Rename…', icon: 'edit', run: () => H.shelves.rename(s) },
        { label: 'Delete shelf…', icon: 'trash', danger: true, run: () => H.shelves.remove(s) },
      ], { title: s.name });
    },
  };

  /* ── Filter · Sort · Display sheet (Mihon-style) ──────────────────────── */
  function tri(label, state, set) {
    const b = h('button.tri', { type: 'button', dataset: { s: String(state) }, 'aria-label': label + ': ' + (state === 1 ? 'only these' : state === -1 ? 'hide these' : 'off') },
      h('span.tri-box', null, state === 1 ? H.icon('check') : state === -1 ? H.icon('x') : null), h('span', { text: label }));
    b.addEventListener('click', () => { set(state === 0 ? 1 : state === 1 ? -1 : 0); });
    return b;
  }
  function filterSheet(tab) {
    const body = h('div.fs');
    let sh;
    const draw = () => {
      body.textContent = '';
      const tabs = h('div.seg.fs-tabs', { role: 'tablist' });
      for (const [id, label] of [['filter', 'Filter'], ['sort', 'Sort'], ['display', 'Display']]) {
        tabs.append(h('button' + (tab === id ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': String(tab === id), text: label, onclick: () => { tab = id; draw(); } }));
      }
      body.append(tabs);
      const pane = h('div.fs-pane');
      body.append(pane);
      const F = S.filters;
      const rerender = () => { draw(); H.render({ keepScroll: true }); };
      if (tab === 'filter') {
        pane.append(h('p.fs-hint', { text: 'Tap once to show only these, twice to hide them.' }));
        pane.append(h('h3', { text: 'Status' }));
        for (const k of Object.keys(STATUS)) pane.append(tri(STATUS[k], F.status[k] || 0, (v) => { F.status[k] = v; rerender(); }));
        pane.append(h('h3', { text: 'Marks' }));
        for (const k of ['fresh', 'notes', 'marks']) pane.append(tri(FILTER_LABELS[k], F[k] || 0, (v) => { F[k] = v; rerender(); }));
        const fmts = [...new Set(S.books.map((b) => b.format))].filter(Boolean).sort();
        if (fmts.length > 1) {
          pane.append(h('h3', { text: 'Format' }));
          for (const f of fmts) pane.append(tri(f.toUpperCase(), F.format[f] || 0, (v) => { F.format[f] = v; rerender(); }));
        }
        if (filtersActive()) pane.append(h('button.fs-reset', { type: 'button', text: 'Reset filters', onclick: () => { S.filters = { status: {}, format: {}, fresh: 0, notes: 0, marks: 0 }; rerender(); } }));
      } else if (tab === 'sort') {
        const { sort, sortDir } = app();
        for (const [id, label, def] of SORTS) {
          const on = sort === id;
          pane.append(h('button.fs-row' + (on ? '.on' : ''), { type: 'button', onclick: async () => { await setSort(id, def); draw(); } },
            h('span.fs-arrow', { text: on && id !== 'random' ? (sortDir === 'asc' ? '↑' : '↓') : '' }), h('span', { text: label })));
        }
      } else {
        const a = app();
        pane.append(h('h3', { text: 'Display mode' }));
        const modes = h('div.fs-modes');
        for (const [id, label, ic] of VIEWS) {
          if (id === 'columns' && !U.isWide()) continue;
          modes.append(h('button.fs-mode' + (effectiveView() === id ? '.on' : ''), { type: 'button', 'aria-pressed': String(effectiveView() === id), onclick: async () => { await PR.settings.set('app.view', id); draw(); } },
            H.icon(ic), h('span', { text: label })));
        }
        pane.append(modes);
        pane.append(h('h3', { text: 'Covers per row' }));
        const val = h('output', { text: a.gridSize ? String(a.gridSize) : 'Auto' });
        const r = h('input', { type: 'range', min: '0', max: U.isWide() ? '10' : '6', step: '1', value: String(a.gridSize || 0), 'aria-label': 'Covers per row (0 = auto)' });
        r.addEventListener('input', () => { val.textContent = r.value === '0' ? 'Auto' : r.value === '1' ? '2' : r.value; }, { passive: true });
        r.addEventListener('change', async () => { await PR.settings.set('app.gridSize', Math.max(Number(r.value), r.value === '0' ? 0 : 2)); });
        pane.append(h('label.fs-range', null, r, val));
        pane.append(h('h3', { text: 'Badges' }));
        for (const [k, label] of [['progress', 'Reading progress'], ['format', 'File format'], ['fresh', 'NEW (never opened)'], ['counts', 'Note and bookmark counts']]) {
          const cb = h('input', { type: 'checkbox', checked: a.badges[k] ? true : null });
          cb.addEventListener('change', () => PR.settings.set('app.badges.' + k, cb.checked));
          pane.append(h('label.fs-check', null, cb, h('span', { text: label })));
        }
      }
    };
    draw();
    sh = H.sheet('Library', body, { side: U.isWide(), cls: 'fs-sheet' });
    return sh;
  }
  H.filterSheet = filterSheet;

  /* ── Formats of the same book (PDF + EPUB) ────────────────────────────── */
  /** Chips to switch between the formats of one book; null when there is only one. */
  function fmtSwitch(b) {
    const ms = H.members(b);
    if (ms.length < 2) return null;
    return h('div.fmts', { role: 'group', 'aria-label': 'Formats of this book' }, ms.map((m) => {
      const a = h('a.h-chip' + (m.id === b.id ? '.on' : ''), { href: '#book/' + encodeURIComponent(m.id), 'aria-current': m.id === b.id ? 'page' : null,
        title: 'Show the ' + String(m.format).toUpperCase() + ' version', 'data-close': '' },
      String(m.format || '?').toUpperCase(), m.pos && m.pos.pct ? h('small', { text: U.pct(m.pos.pct) }) : null);
      a.addEventListener('click', (e) => { if (S.section === 'book') { e.preventDefault(); if (m.id !== b.id) H.go('book/' + encodeURIComponent(m.id), {}, true); } });
      return a;
    }));
  }
  H.fmtSwitch = fmtSwitch;
  /** Split one format record off its group so it shows as its own book again. */
  async function unlinkFormat(b) {
    const ms = H.members(b);
    if (b.altOf) await PR.store.patchBook(b.id, { altOf: null });
    else {
      const rest = ms.filter((m) => m.id !== b.id);
      await PR.store.patchBook(rest[0].id, { altOf: null });
      for (const m of rest.slice(1)) await PR.store.patchBook(m.id, { altOf: rest[0].id });
    }
    PR.ui.toast('The ' + String(b.format).toUpperCase() + ' now shows as a separate book');
    PR.bus.emit('library:changed', {});
  }

  /* ── Info panel content for a book ────────────────────────────────────── */
  H.infoBook = function (b) {
    const pct = H.pct(b);
    const c = S.counts.get(b.id) || {};
    const shelves = (b.shelves || []).map((id) => (S.shelves.find((s) => s.id === id) || {}).name).filter(Boolean);
    const dl = h('dl.ib-meta');
    const add = (k, v) => { if (v) dl.append(h('dt', { text: k }), h('dd', { text: v })); };
    add('Status', STATUS[b.status]);
    add('Format', String(b.format || '').toUpperCase() + (b.size ? ' · ' + H.fmt.size(b.size) : ''));
    add('Added', H.fmt.date(b.addedAt));
    add('Last read', b.lastReadAt ? H.fmt.ago(b.lastReadAt) : '');
    add('Finished', b.finishedAt ? H.fmt.date(b.finishedAt) : '');
    add('Chapters', b.chapters ? String(b.chapters.filter((x) => !x.cont).length) : '');
    add('Notes', c.notes ? String(c.notes) : '');
    add('Highlights', c.highlight ? String(c.highlight) : '');
    add('Bookmarks', c.marks ? String(c.marks) : '');
    add('Shelves', shelves.join(', '));
    add('Tags', (b.tags || []).join(', '));
    return h('div.ib', null,
      h('div.ib-cov', null, H.cover(b)),
      h('h2.ib-t', { text: b.title || 'Untitled' }),
      b.author ? h('p.ib-a', { text: b.author }) : null,
      fmtSwitch(b),
      h('div.ib-prog', null, h('span.bar', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' })),
        h('small', { text: b.status === 'finished' ? 'Finished' : b.status === 'dropped' ? 'Dropped' + (pct ? ' at ' + U.pct(pct) : '') : pct ? U.pct(pct) + (H.timeLeft(b) ? ' · ' + H.timeLeft(b) : '') : 'Not started' })),
      h('div.ib-act', null,
        h('button.primary', { type: 'button', 'data-close': '', onclick: () => H.openBook(b.id) }, H.icon('open'), h('span', { text: b.lastReadAt ? 'Continue' : 'Read' })),
        h('a.btn-ghost', { href: '#book/' + encodeURIComponent(b.id), 'data-close': '', text: 'Details' })),
      dl);
  };

  /* ── Book info page (#book/ID) ────────────────────────────────────────── */
  H.views.book = {
    render(ctx) {
      const { bar, content, params } = ctx;
      const b = S.byId.get(params.id);
      content.className = 'h-content bookpage';
      if (b && b.wish && H.wish) { H.wish.page(ctx, b); return; }
      if (!b) {
        H.bar(bar, { title: 'Book', back: true, info: false });
        content.append(h('div.h-empty', null, h('h2', { text: 'This book is no longer in your library' }), h('a.btn-ghost', { href: '#home/library', text: 'Back to the library' })));
        return;
      }
      const more = H.iconBtn('more', 'More actions', (e) => H.menu(e.currentTarget, [
        { label: 'Reading settings for this book', icon: 'settings2', run: () => readerSettings(b) },
        { label: 'Export notes (Markdown)', icon: 'export', run: () => H.exportNotes && H.exportNotes([b.id]) },
        b.hasOriginal ? { label: 'Re-convert from original', icon: 'refresh', run: () => H.reconvert && H.reconvert(b.id) } : null,
        H.members(b).length > 1 ? { label: 'Show ' + String(b.format).toUpperCase() + ' as a separate book', icon: 'copy', run: () => unlinkFormat(b) } : null,
        { sep: true },
        { label: 'Delete book…', icon: 'trash', danger: true, run: () => del(b) },
      ].filter(Boolean), { title: b.title, alignRight: true }));
      H.bar(bar, { title: U.isWide() ? 'Book details' : '', back: true, info: false, tools: [more] });

      const pct = H.pct(b);
      const title = h('textarea.bp-title', { rows: '1', 'aria-label': 'Title', spellcheck: 'false' });
      title.value = b.title || '';
      const author = h('input.bp-author', { type: 'text', value: b.author || '', placeholder: 'Add author', 'aria-label': 'Author', spellcheck: 'false' });
      const save = async () => {
        const t = title.value.replace(/\s+/g, ' ').trim(), a = author.value.replace(/\s+/g, ' ').trim();
        if (t === (b.title || '') && a === (b.author || '')) return;
        if (!t) { title.value = b.title || ''; return; }
        // A title edit applies to every format of the book.
        for (const m of H.members(b)) await PR.store.patchBook(m.id, { title: t, author: a, titleSource: 'user', metaAt: Date.now() });
        PR.ui.toast('Saved');
        PR.bus.emit('library:changed', {});
      };
      title.addEventListener('change', save);
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });
      title.addEventListener('input', () => { title.style.height = 'auto'; title.style.height = title.scrollHeight + 'px'; }, { passive: true });
      author.addEventListener('change', save);
      author.addEventListener('keydown', (e) => { if (e.key === 'Enter') author.blur(); });

      const allIds = H.members(b).map((m) => m.id);   // edits below apply to every format of this book
      const status = h('div.seg.bp-status', { role: 'radiogroup', 'aria-label': 'Status' });
      for (const k of Object.keys(STATUS)) status.append(h('button' + (b.status === k ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(b.status === k), text: STATUS[k], onclick: () => b.status !== k && setStatus(allIds, k) }));

      const shelfChips = h('div.h-chips.wrap');
      for (const s of S.shelves) {
        const on = (b.shelves || []).includes(s.id);
        shelfChips.append(h('button.h-chip' + (on ? '.on' : ''), { type: 'button', 'aria-pressed': String(on), onclick: () => H.shelves.toggle(allIds, s.id) }, on ? H.icon('check', 'sm') : H.icon('shelf', 'sm'), s.name));
      }
      shelfChips.append(h('button.h-chip.add', { type: 'button', onclick: async () => { const s = await H.shelves.create(); if (s) H.shelves.add(allIds, s.id); } }, H.icon('plus', 'sm'), 'New shelf'));

      const tagChips = h('div.h-chips.wrap');
      for (const t of b.tags || []) tagChips.append(h('span.h-chip.tagc', null, H.icon('tag', 'sm'), t,
        h('button.x', { type: 'button', 'aria-label': 'Remove tag ' + t, onclick: () => setTags(b, (b.tags || []).filter((x) => x !== t)) }, H.icon('x', 'sm'))));
      const tagIn = h('input.tag-in', { type: 'text', placeholder: 'Add tag', 'aria-label': 'Add tag', maxlength: '40', list: 'h-tags' });
      const allTags = [...new Set(S.books.flatMap((x) => x.tags || []))];
      const dlist = h('datalist#h-tags', null, allTags.map((t) => h('option', { value: t })));
      tagIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          const v = tagIn.value.replace(/,/g, ' ').trim();
          if (v && !(b.tags || []).includes(v)) setTags(b, [...(b.tags || []), v]);
          tagIn.value = '';
        }
      });
      tagIn.addEventListener('change', () => { const v = tagIn.value.trim(); if (v && !(b.tags || []).includes(v)) setTags(b, [...(b.tags || []), v]); });
      tagChips.append(tagIn, dlist);

      const stars = h('div.stars', { role: 'radiogroup', 'aria-label': 'Rating' });
      for (let i = 1; i <= 5; i++) stars.append(h('button.icon' + (i <= (b.rating || 0) ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(i === b.rating), 'aria-label': i + ' star' + (i > 1 ? 's' : ''),
        onclick: async () => { for (const id of allIds) await PR.store.patchBook(id, { rating: b.rating === i ? 0 : i, metaAt: Date.now() }); PR.bus.emit('library:changed', {}); } }, H.icon('star')));

      const W = b.warnings || [];
      const warn = W.includes('scanned-pdf') ? h('p.bp-warn', { text: 'Scanned book: shown as page images. Text size and fonts cannot change.' })
        : W.includes('ocr-text') ? h('p.bp-warn', { text: 'Text came from OCR; the PDF version may read better.' }) : null;

      const head = h('section.bp-head', null,
        h('div.bp-cov', null, H.cover(b)),
        h('div.bp-meta', null,
          title, author,
          fmtSwitch(b) ? h('div.bp-fmts', null, h('span.lbl', { text: 'Formats' }), fmtSwitch(b)) : null,
          h('p.bp-facts', { text: [String(b.format || '').toUpperCase(), H.fmt.size(b.size), 'added ' + H.fmt.date(b.addedAt), b.lastReadAt ? 'read ' + H.fmt.ago(b.lastReadAt) : null].filter(Boolean).join(' · ') }),
          h('div.bp-prog', null, h('span.bar', null, h('i', { style: 'width:' + Math.round(pct * 100) + '%' })),
            h('small', { text: b.status === 'finished' ? 'Finished' + (b.finishedAt ? ' ' + H.fmt.date(b.finishedAt) : '') : b.status === 'dropped' ? 'Dropped' + (pct ? ' at ' + U.pct(pct) : '') : pct ? U.pct(pct) + ' read' + (H.timeLeft(b) ? ' · ' + H.timeLeft(b) : '') : 'Not started' })),
          h('div.bp-act', null,
            h('button.primary', { type: 'button', onclick: () => H.openBook(b.id) }, H.icon('open'), h('span', { text: b.lastReadAt ? 'Continue reading' : 'Start reading' })),
            h('button', { type: 'button', onclick: () => readerSettings(b) }, H.icon('settings2'), h('span', { text: b.settings ? 'Custom look' : 'Reading look' }))),
          b.settings ? h('p.bp-note', null, 'This book has its own reading settings. ', h('button.linklike', { type: 'button', text: 'Use my defaults', onclick: async () => { await PR.settings.resetBook(b); PR.ui.toast('Back to your default settings'); PR.bus.emit('library:changed', {}); } })) : null,
          warn,
          b.note ? h('p.bp-wnote', null, h('span.lbl', { text: 'Note from your Wishlist' }), h('span', { text: b.note })) : null,
          h('div.bp-field', null, h('span.lbl', { text: 'Status' }), status),
          h('div.bp-field', null, h('span.lbl', { text: 'Rating' }), stars),
          h('div.bp-field', null, h('span.lbl', { text: 'Shelves' }), shelfChips),
          h('div.bp-field', null, h('span.lbl', { text: 'Tags' }), tagChips)));
      content.append(head);
      requestAnimationFrame(() => { title.style.height = 'auto'; title.style.height = title.scrollHeight + 'px'; });

      // Contents + this book's notes and bookmarks.
      const annos = S.annos.filter((a) => a.bookId === b.id).sort((x, y) => x.ch - y.ch || (x.start && y.start ? x.start.b - y.start.b || x.start.o - y.start.o : 0));
      const marks = annos.filter((a) => a.kind === 'page' || a.kind === 'quote');
      const notes = annos.filter((a) => !(a.kind === 'page' || (a.kind === 'quote' && !H.isNote(a))));
      const tabs = [['toc', 'Contents', null], ['notes', 'Notes', notes.length], ['marks', 'Bookmarks', marks.length]];
      const cur = S.bookTab || 'toc';
      const seg = h('div.seg.bp-tabs', { role: 'tablist' }, tabs.map(([id, label, n]) => h('button' + (cur === id ? '.on' : ''), {
        type: 'button', role: 'tab', 'aria-selected': String(cur === id), onclick: () => { S.bookTab = id; H.render({ keepScroll: true }); },
      }, label, n ? h('small', { text: String(n) }) : null)));
      const pane = h('div.bp-pane');
      if (cur === 'toc') pane.append(tocList(b));
      else {
        const list = cur === 'notes' ? notes : marks;
        if (!list.length) pane.append(h('p.h-empty.small', { text: cur === 'notes' ? 'No highlights or notes in this book yet. Select text while reading to add one.' : 'No bookmarks yet. Tap the top-right corner of a page while reading to bookmark it.' }));
        else if (H.annoList) pane.append(H.annoList(list, { hideBook: true }));
      }
      content.append(h('section.bp-body', null, seg, pane));
      content.append(h('section.bp-danger', null,
        b.hasOriginal ? h('button', { type: 'button', onclick: () => H.reconvert && H.reconvert(b.id) }, H.icon('refresh'), h('span', { text: 'Re-convert' })) : null,
        h('button.danger-ghost', { type: 'button', onclick: () => del(b) }, H.icon('trash'), h('span', { text: 'Delete book' })),
        h('p.small', { text: b.hasOriginal ? 'Re-convert runs the latest converter on the original file. Your position, notes and bookmarks are kept.' : 'The original file was not kept (Settings → Storage).' })));
    },
    on: {
      click(e) {
        if (S.byId.get(S.params.id) && S.byId.get(S.params.id).wish) return;
        const t = e.target.closest('[data-toc]');
        if (t) { const [ch, b] = t.dataset.toc.split(':').map(Number); H.openBook(S.params.id, { ch, b: b || 0, o: 0 }); return; }
        if (H.annoClick) H.annoClick(e);
      },
      contextmenu(e) { if (H.annoContext) H.annoContext(e); },
    },
    onKey(e) {
      return !!H.moveFocus(e, '[data-toc], .an');
    },
  };
  function tocList(b) {
    let toc = (b.toc || []).filter((t) => t.title);
    if (!toc.length) toc = (b.chapters || []).map((c, i) => ({ title: c.title || 'Chapter ' + (i + 1), level: 1, ch: i, b: 0, cont: c.cont })).filter((x) => !x.cont);
    if (!toc.length) return h('p.h-empty.small', { text: 'This book has no table of contents.' });
    const curCh = b.pos ? b.pos.ch : -1;
    let curIdx = -1;
    toc.forEach((t, i) => { if (t.ch <= curCh) curIdx = i; });
    const offs = b.chOffsets || [];
    return h('ol.toc', null, toc.map((t, i) => h('li', null, h('button.toc-i.l' + Math.min(3, t.level || 1) + (i === curIdx ? '.cur' : ''), {
      type: 'button', dataset: { toc: t.ch + ':' + (t.b || 0) }, tabindex: i === Math.max(0, curIdx) ? '0' : '-1',
    }, h('span', { text: t.title }), b.charsTotal && offs[t.ch] != null ? h('small', { text: U.pct(offs[t.ch] / b.charsTotal) }) : null))));
  }
  async function setTags(b, tags) {
    for (const m of H.members(b)) await PR.store.patchBook(m.id, { tags, metaAt: Date.now() });
    PR.bus.emit('library:changed', {});
  }
  function readerSettings(b) {
    if (PR.reader && typeof PR.reader.settingsPanel === 'function') H.whenSettled(() => PR.reader.settingsPanel(b));
    else PR.ui.toast('Reading settings arrive with the reader');
  }
  async function del(b) {
    const done = await deleteBooks([b.id]);
    if (done) H.go('home/library', {}, true);
  }

  /* ── Backup reminder (gentle, at the bottom of the library) ───────────── */
  function backupHint(content) {
    if (S.books.length < 3 || !H.backupDue) return;
    const due = H.backupDue();
    if (!due) return;
    content.append(h('p.h-foot', null, H.icon('export', 'sm'), due + ' ', h('a', { href: '#settings', text: 'Make a backup' })));
  }

  /* ── Wishlist (#home/wishlist) ────────────────────────────────────────────
   * Books the user does not own yet, typed in by hand (contract.js: "Wishlist entry", store 'books', wish: true).
   * Priority is either off (default) or on, shown as a bold red "!". Importing a matching file turns the entry
   * into the real book (import.js). Entries never show in "All books", statuses, stats, notes or formats. */
  const WSORTS = [['priority', 'Priority, then newest', 'desc'], ['added', 'Date added', 'desc'], ['title', 'Title', 'asc'], ['author', 'Author', 'asc']];
  const wsort = () => app().wishSort || 'priority';
  const wdir = () => app().wishSortDir || 'desc';
  const wview = () => (app().wishView === 'list' ? 'list' : 'grid');
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const wishText = (w) => [w.title, w.author, w.note, (w.tags || []).join(' ')].join(' ');
  const isWish = (id) => !!(S.byId.get(id) || {}).wish;

  function wishSorted(list) {
    const dir = wdir() === 'asc' ? 1 : -1;
    const byTitle = (a, b) => cmp(stripArticle(a.title), stripArticle(b.title));
    const fn = {
      priority: (a, b) => (a.priority ? 1 : 0) - (b.priority ? 1 : 0) || (a.addedAt || 0) - (b.addedAt || 0),
      added: (a, b) => (a.addedAt || 0) - (b.addedAt || 0),
      title: byTitle,
      author: (a, b) => cmp(lastName(a.author), lastName(b.author)) || byTitle(a, b),
    }[wsort()] || byTitle;
    return list.slice().sort((a, b) => dir * fn(a, b));
  }
  function wishList(p) {
    let list = S.wish;
    if (p.prio) list = list.filter((w) => w.priority);
    if (S.query) list = list.filter((w) => H.matches(wishText(w), S.query));
    return wishSorted(list);
  }
  const wishLabel = (w) => (w.priority ? 'Priority: ' : '') + (w.title || 'Untitled') + (w.author ? ', by ' + w.author : '') + ', on your Wishlist';

  /** The "!" toggle. Off: a quiet grey "!"; on: a bold red "!". 44px hit area. */
  function prioBtn(w, cls) {
    const on = !!w.priority;
    return h('button.wprio' + (on ? '.on' : '') + (cls ? '.' + cls : ''), {
      type: 'button', dataset: { prio: w.id }, 'aria-pressed': String(on), 'aria-label': 'Priority',
      title: on ? 'Priority — tap to remove' : 'Mark as priority',
    }, h('b', { text: '!', 'aria-hidden': 'true' }));
  }
  function wishCard(w) {
    const sel = S.selected.has(w.id);
    const cov = H.cover(w);
    cov.append(h('span.bk-ck', { 'aria-hidden': 'true' }, H.icon('check')));
    return h('div.bk.wish' + (sel ? '.sel' : '') + (w.priority ? '.prio' : ''), {
      tabindex: '-1', role: 'button', 'aria-label': wishLabel(w), 'aria-pressed': S.selecting ? String(sel) : null, dataset: { id: w.id, kind: 'book' },
    }, cov, prioBtn(w),
    h('div.bk-t', { text: w.title || 'Untitled' }),
    h('div.bk-a', null, h('span', { text: w.author || '' })),
    w.note ? h('div.wk-n', { text: w.note }) : null,
    h('div.wk-d', { text: 'Added ' + H.fmt.date(w.addedAt) }));
  }
  function wishRow(w) {
    const sel = S.selected.has(w.id);
    const cov = H.cover(w, 'sm');
    cov.append(h('span.bk-ck', { 'aria-hidden': 'true' }, H.icon('check')));
    return h('div.bk.row.wish' + (sel ? '.sel' : '') + (w.priority ? '.prio' : ''), {
      tabindex: '-1', role: 'button', 'aria-label': wishLabel(w), 'aria-pressed': S.selecting ? String(sel) : null, dataset: { id: w.id, kind: 'book' },
    }, cov,
    h('div.r-main', null,
      h('div.bk-t', { text: w.title || 'Untitled' }),
      h('div.bk-a', { text: w.author || 'Unknown author' }),
      w.note ? h('div.wk-n', { text: w.note }) : null,
      h('div.wk-d.ph', { text: 'Added ' + H.fmt.date(w.addedAt) })),
    h('div.r-col.r-date', { text: 'Added ' + H.fmt.date(w.addedAt) }),
    prioBtn(w, 'inrow'));
  }
  /** Search results block for the library screen ("Wishlist" heading + entries). */
  function wishSection(list, view) {
    return h('section.wl-sect', { 'aria-label': 'On your Wishlist' },
      h('h3.h-sect', null, H.icon('wish', 'sm'), h('span', { text: 'Wishlist' }), h('small', { text: String(list.length) })),
      view === 'list' ? h('div.bk-list', { role: 'list' }, list.map(wishRow)) : h('div.bk-grid', { role: 'list' }, list.map(wishCard)));
  }

  /* Actions */
  async function togglePrio(ids, value) {
    ids = ids.filter(isWish);
    if (!ids.length) return;
    const now = Date.now();
    for (const id of ids) await PR.store.patchBook(id, (w) => ({ priority: value == null ? !w.priority : !!value, updatedAt: now }));
    if (ids.length > 1) PR.ui.toast(value ? ids.length + ' entries marked as priority' : 'Priority removed from ' + ids.length + ' entries');
    PR.bus.emit('library:changed', {});
  }
  async function removeWish(ids) {
    const items = ids.map((id) => S.byId.get(id)).filter((w) => w && w.wish).map((w) => structuredClone(w));
    if (!items.length) return false;
    const one = items.length === 1 ? items[0] : null;
    const ok = await PR.ui.confirm(one ? 'Delete “' + (one.title || 'Untitled') + '” from your Wishlist?' : 'Delete ' + items.length + ' Wishlist entries?',
      'You can undo this right after.', 'Delete', true);
    if (!ok) return false;
    for (const w of items) await PR.store.del('books', w.id);
    items.forEach((w) => S.selected.delete(w.id));
    if (S.selecting) H.endSelect(true);
    PR.ui.toast(one ? 'Deleted “' + (one.title || 'Untitled') + '” from your Wishlist' : 'Deleted ' + items.length + ' Wishlist entries', { action: { label: 'Undo', run: async () => {
      for (const w of items) await PR.store.putBook(w);
      PR.bus.emit('library:changed', {});
    } } });
    PR.bus.emit('library:changed', {});
    return true;
  }
  /** "I have the file": pick a file and import it into this entry. See H.fileAccept for the Android filter. */
  let wishFile = null;
  function pickFor(id) {
    if (!wishFile) {
      wishFile = h('input', { type: 'file', accept: H.BOOK_ACCEPT, hidden: true, 'aria-hidden': 'true' });
      wishFile.addEventListener('change', () => {
        const f = [...wishFile.files]; wishFile.value = '';
        if (f.length && wishFile.dataset.id) H.importFiles(f.slice(0, 1), { wishId: wishFile.dataset.id });
      });
      H.els.root.append(wishFile);
    }
    wishFile.dataset.id = id;
    wishFile.click();
  }
  const importing = (id) => (H.importQueue ? H.importQueue() : []).some((q) => q.wishId === id && !['done', 'error', 'duplicate', 'samebook'].includes(q.state));

  /** Title / Author / Note / Priority fields, used by the Add dialog. */
  function entryForm(v) {
    const title = h('input', { type: 'text', value: v.title || '', placeholder: 'Title (required)', 'aria-label': 'Title (required)', maxlength: '300', autocomplete: 'off', required: true });
    const author = h('input', { type: 'text', value: v.author || '', placeholder: 'Author', 'aria-label': 'Author', maxlength: '200', autocomplete: 'off' });
    const note = h('textarea.h-notein', { rows: '3', placeholder: 'Note — who recommended it, why…', 'aria-label': 'Note', maxlength: '2000' });
    note.value = v.note || '';
    let prio = !!v.priority;
    const pb = h('button.wp-toggle', { type: 'button', 'aria-pressed': String(prio) }, h('b', { text: '!', 'aria-hidden': 'true' }), h('span', { text: 'Priority' }));
    pb.addEventListener('click', () => { prio = !prio; pb.setAttribute('aria-pressed', String(prio)); });
    const lab = (t, el) => h('label.wf-l', null, h('span', { text: t }), el);
    const el = h('div.h-ask.wform', null, lab('Title', title), lab('Author', author), lab('Note', note), pb);
    return { el, title, author, value: () => ({ title: clean(title.value), author: clean(author.value), note: note.value.trim(), priority: prio }) };
  }
  async function addWish(prefill) {
    const form = entryForm(prefill || {});
    const p = PR.ui.dialog({ title: 'Add to your Wishlist', body: form.el, buttons: [{ label: 'Cancel', value: false }, { label: 'Add', value: true, primary: true }] });
    const ok = form.el.closest('dialog') && form.el.closest('dialog').querySelector('.actions button.primary');
    if (ok) {
      const sync = () => { ok.disabled = !form.title.value.trim(); };
      sync();
      form.title.addEventListener('input', sync, { passive: true });
      for (const inp of [form.title, form.author]) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!ok.disabled) ok.click(); } });
    }
    setTimeout(() => form.title.focus(), 30);
    if (!(await p)) return null;
    const v = form.value();
    if (!v.title) return null;
    const now = Date.now();
    // Exactly the contract's Wishlist entry shape. No `hash` field: the hash index is unique.
    const w = { id: U.uid(), wish: true, status: 'wishlist', title: v.title, author: v.author, note: v.note, priority: v.priority,
      addedAt: now, updatedAt: now, shelves: [], tags: [], format: null, chapters: [], toc: [], charsTotal: 0,
      counts: { highlight: 0, quote: 0, page: 0, note: 0 } };
    await PR.store.putBook(w);
    PR.ui.toast('Added “' + w.title + '” to your Wishlist', S.section === 'wishlist' ? {} : { action: { label: 'Show', run: () => H.go('home/wishlist') } });
    PR.bus.emit('library:changed', {});
    return w;
  }

  function wishMenu(ids, anchor) {
    ids = ids.filter(isWish);
    if (!ids.length) return;
    const one = ids.length === 1 ? S.byId.get(ids[0]) : null;
    const allPrio = ids.every((id) => S.byId.get(id).priority);
    H.menu(anchor, [
      one && S.section !== 'book' ? { label: 'Details', icon: 'info', run: () => H.go('book/' + encodeURIComponent(one.id)) } : null,
      one ? { label: 'I have the file — import it', icon: 'import', run: () => pickFor(one.id) } : null,
      { label: allPrio ? 'Remove priority' : 'Mark as priority', icon: 'prio', run: () => togglePrio(ids, !allPrio) },
      { label: 'Add to shelf…', icon: 'shelf', run: () => shelfMenu(ids, anchor) },
      !S.selecting && S.section === 'wishlist' ? { label: 'Select', icon: 'select', run: () => { S.selecting = true; ids.forEach((i) => S.selected.add(i)); H.render({ keepScroll: true }); } } : null,
      { sep: true },
      { label: one ? 'Delete…' : 'Delete ' + ids.length + ' entries…', icon: 'trash', danger: true, run: async () => { if (await removeWish(ids) && S.section === 'book') H.go('home/wishlist', {}, true); } },
    ].filter(Boolean), { title: one ? one.title : ids.length + ' Wishlist entries', alignRight: S.section === 'book' });
  }
  function wishSortMenu(anchor) {
    const sort = wsort(), dir = wdir();
    const items = WSORTS.map(([id, label, def]) => ({
      label, checked: sort === id, hint: sort === id ? (dir === 'asc' ? '↑' : '↓') : '',
      run: async () => {
        if (sort === id) return PR.settings.set('app.wishSortDir', dir === 'asc' ? 'desc' : 'asc');
        await PR.settings.set('app.wishSortDir', def);
        return PR.settings.set('app.wishSort', id);
      },
    }));
    items.push({ sep: true }, { label: dir === 'asc' ? 'Ascending' : 'Descending', icon: 'sort', run: () => PR.settings.set('app.wishSortDir', dir === 'asc' ? 'desc' : 'asc') });
    if (!U.isWide()) items.push({ sep: true },
      { label: 'Grid', icon: 'grid', checked: wview() === 'grid', run: () => PR.settings.set('app.wishView', 'grid') },
      { label: 'List', icon: 'list', checked: wview() === 'list', run: () => PR.settings.set('app.wishView', 'list') });
    H.menu(anchor, items, { title: U.isWide() ? 'Sort by' : 'Sort and view', alignRight: true });
  }

  /** Shared click handling for entries (Wishlist screen and library search results). Returns true if handled. */
  function wishClick(e) {
    const pb = e.target.closest('[data-prio]');
    if (pb) {
      e.stopPropagation();
      if (S.selecting) return true;
      // Flip it right away; the refresh that follows redraws (and re-sorts) the list.
      const on = pb.getAttribute('aria-pressed') !== 'true';
      pb.classList.toggle('on', on); pb.setAttribute('aria-pressed', String(on));
      togglePrio([pb.dataset.prio], on);
      return true;
    }
    const el = e.target.closest('.bk.wish');
    if (!el) return false;
    const id = el.dataset.id;
    S.focusId = id;
    if (S.section === 'wishlist' && (S.selecting || e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); toggleSel(id, e.shiftKey); return true; }
    if (U.isWide() && S.infoOpen && H.lastPointer === 'mouse') {
      H.els.content.querySelectorAll('.bk.cur').forEach((x) => x.classList.remove('cur'));
      el.classList.add('cur');
      H.showInfo({ type: 'book', id });
      return true;
    }
    H.go('book/' + encodeURIComponent(id));
    return true;
  }
  function wishKey(e, id) {
    if (e.key === 'Enter') { if (S.selecting && S.section === 'wishlist') toggleSel(id); else H.go('book/' + encodeURIComponent(id)); return true; }
    if (e.key === '!' || e.key.toLowerCase() === 'p') { togglePrio([id]); return true; }
    if (e.key === ' ') {
      if (S.selecting && S.section === 'wishlist') toggleSel(id);
      else H.showInfo({ type: 'book', id }, { sheet: !(U.isWide() && S.infoOpen) });
      return true;
    }
    if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) { removeWish(S.selecting && S.selected.size ? [...S.selected] : [id]); return true; }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { wishMenu([id], document.activeElement); return true; }
    return false;
  }
  function wishSelbar(bar) {
    const ids = () => [...S.selected].filter(isWish);
    const none = !S.selected.size;
    const act = (ic, label, fn, danger) => h('button.h-sa' + (danger ? '.risky' : ''), { type: 'button', disabled: none || null, onclick: (e) => fn(e.currentTarget) },
      H.icon(ic), h('span', { text: label }));
    const allPrio = !none && ids().every((id) => S.byId.get(id).priority);
    bar.append(...[
      act('prio', allPrio ? 'No priority' : 'Priority', () => togglePrio(ids(), !allPrio)),
      act('shelf', 'Shelf', (el) => shelfMenu(ids(), el)),
      S.selected.size === 1 ? act('info', 'Details', () => H.go('book/' + encodeURIComponent([...S.selected][0]))) : null,
      act('trash', 'Delete', () => removeWish(ids()), true)].filter(Boolean));
  }

  /* Info panel / quick look for an entry */
  function wishInfo(w) {
    const dl = h('dl.ib-meta');
    const add = (k, v) => { if (v) dl.append(h('dt', { text: k }), h('dd', { text: v })); };
    add('Added', H.fmt.date(w.addedAt));
    add('Shelves', (w.shelves || []).map((id) => (S.shelves.find((s) => s.id === id) || {}).name).filter(Boolean).join(', '));
    add('Tags', (w.tags || []).join(', '));
    const pb = prioBtn(w, 'big');   // the info panel is outside the content area, so it gets its own handler
    pb.addEventListener('click', (e) => { e.stopPropagation(); togglePrio([w.id], !w.priority); });
    return h('div.ib.wib', null,
      h('div.ib-cov', null, H.cover(w)),
      h('p.eyebrow.wib-e', null, H.icon('wish', 'sm'), h('span', { text: 'On your Wishlist' })),
      h('h2.ib-t', { text: w.title || 'Untitled' }),
      w.author ? h('p.ib-a', { text: w.author }) : null,
      h('div.wib-p', null, pb, h('span', { text: w.priority ? 'Priority' : 'No priority' })),
      w.note ? h('p.wib-n', { text: w.note }) : null,
      h('div.ib-act', null,
        h('button.primary', { type: 'button', 'data-close': '', onclick: () => pickFor(w.id) }, H.icon('import'), h('span', { text: 'Import file' })),
        h('a.btn-ghost', { href: '#book/' + encodeURIComponent(w.id), 'data-close': '', text: 'Details' })),
      dl);
  }

  /* Entry page (#book/ID for a Wishlist entry) */
  function wishPage({ bar, content }, w) {
    const more = H.iconBtn('more', 'More actions', (e) => wishMenu([w.id], e.currentTarget));
    H.bar(bar, { title: U.isWide() ? 'Wishlist' : '', back: true, info: false, tools: [more] });
    content.className = 'h-content bookpage wishpage';

    const title = h('textarea.bp-title', { rows: '1', 'aria-label': 'Title', spellcheck: 'false', maxlength: '300' });
    title.value = w.title || '';
    const author = h('input.bp-author', { type: 'text', value: w.author || '', placeholder: 'Add author', 'aria-label': 'Author', spellcheck: 'false', maxlength: '200' });
    const note = h('textarea.wp-note', { rows: '2', placeholder: 'Add a note — who recommended it, why…', 'aria-label': 'Note', maxlength: '2000' });
    note.value = w.note || '';
    const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    const save = async () => {
      const t = clean(title.value), a = clean(author.value), n = note.value.trim();
      if (!t) { title.value = w.title || ''; grow(title); return; }
      if (t === (w.title || '') && a === (w.author || '') && n === (w.note || '')) return;
      await PR.store.patchBook(w.id, { title: t, author: a, note: n, updatedAt: Date.now() });
      PR.ui.toast('Saved');
      PR.bus.emit('library:changed', {});
    };
    title.addEventListener('change', save);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });
    author.addEventListener('change', save);
    author.addEventListener('keydown', (e) => { if (e.key === 'Enter') author.blur(); });
    note.addEventListener('change', save);
    for (const ta of [title, note]) ta.addEventListener('input', () => grow(ta), { passive: true });

    const prio = h('button.wp-toggle', { type: 'button', 'aria-pressed': String(!!w.priority), onclick: () => togglePrio([w.id], !w.priority) },
      h('b', { text: '!', 'aria-hidden': 'true' }), h('span', { text: w.priority ? 'Priority' : 'No priority' }));

    const busy = importing(w.id);
    const imp = h('button.primary', { type: 'button', disabled: busy || null, onclick: () => pickFor(w.id) }, H.icon('import'), h('span', { text: busy ? 'Importing…' : 'I have the file — import it' }));

    const shelfChips = h('div.h-chips.wrap');
    for (const s of S.shelves) {
      const on = (w.shelves || []).includes(s.id);
      shelfChips.append(h('button.h-chip' + (on ? '.on' : ''), { type: 'button', 'aria-pressed': String(on), onclick: () => H.shelves.toggle([w.id], s.id) }, on ? H.icon('check', 'sm') : H.icon('shelf', 'sm'), s.name));
    }
    shelfChips.append(h('button.h-chip.add', { type: 'button', onclick: async () => { const s = await H.shelves.create(); if (s) H.shelves.add([w.id], s.id); } }, H.icon('plus', 'sm'), 'New shelf'));
    const tagChips = h('div.h-chips.wrap');
    for (const t of w.tags || []) tagChips.append(h('span.h-chip.tagc', null, H.icon('tag', 'sm'), t,
      h('button.x', { type: 'button', 'aria-label': 'Remove tag ' + t, onclick: () => setTags(w, (w.tags || []).filter((x) => x !== t)) }, H.icon('x', 'sm'))));
    const tagIn = h('input.tag-in', { type: 'text', placeholder: 'Add tag', 'aria-label': 'Add tag', maxlength: '40' });
    const addTag = () => { const v = tagIn.value.replace(/,/g, ' ').trim(); tagIn.value = ''; if (v && !(w.tags || []).includes(v)) setTags(w, [...(w.tags || []), v]); };
    tagIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } });
    tagIn.addEventListener('change', addTag);
    tagChips.append(tagIn);

    content.append(h('section.bp-head', null,
      h('div.bp-cov', null, H.cover(w)),
      h('div.bp-meta', null,
        h('p.eyebrow.wib-e', null, H.icon('wish', 'sm'), h('span', { text: 'On your Wishlist' })),
        title, author,
        h('p.bp-facts', { text: 'Added ' + H.fmt.date(w.addedAt) + (w.updatedAt && w.updatedAt - (w.addedAt || 0) > 60000 ? ' · edited ' + H.fmt.ago(w.updatedAt) : '') }),
        h('div.wp-prio', null, prio),
        h('div.bp-act', null, imp),
        h('p.small.wp-hint', { text: 'When you import this book’s file (here, or anywhere in the app) this entry becomes the book, in To read. Its shelves and tags are kept.' }),
        h('div.bp-field', null, h('span.lbl', { text: 'Note' }), note),
        h('div.bp-field', null, h('span.lbl', { text: 'Shelves' }), shelfChips),
        h('div.bp-field', null, h('span.lbl', { text: 'Tags' }), tagChips))));
    content.append(h('section.bp-danger', null,
      h('button.danger-ghost', { type: 'button', onclick: async () => { if (await removeWish([w.id])) H.go('home/wishlist', {}, true); } }, H.icon('trash'), h('span', { text: 'Delete from Wishlist' }))));
    requestAnimationFrame(() => { grow(title); grow(note); });
  }

  /* The Wishlist screen */
  function wishEmpty() {
    return h('div.h-empty.big', null,
      H.icon('wish', 'lg'),
      h('h2', { text: 'Your Wishlist is empty' }),
      h('p', { text: 'Keep track of books you want but don’t have yet. When you import a book’s file later, its entry moves into your library.' }),
      h('button.primary', { type: 'button', onclick: () => addWish() }, H.icon('plus'), h('span', { text: 'Add to Wishlist' })));
  }
  H.views.wishlist = {
    searchable: true,
    render({ bar, sub, content, params: p }) {
      const view = wview(), wide = U.isWide();
      const list = wishList(p);
      if (S.selecting) {
        H.bar(bar, { title: S.selected.size ? S.selected.size + ' selected' : 'Select entries', info: true,
          tools: [h('button.h-textbtn', { type: 'button', text: 'Select all', onclick: () => selectAll(list) }),
            h('button.h-textbtn', { type: 'button', text: 'Done', onclick: () => H.endSelect() })] });
      } else {
        const addBtn = wide ? h('button.h-addbtn', { type: 'button', onclick: () => addWish() }, H.icon('plus'), h('span', { text: 'Add' }))
          : H.iconBtn('plus', 'Add to Wishlist', () => addWish());
        const seg = h('div.seg.h-viewseg', { role: 'group', 'aria-label': 'View' },
          [['grid', 'Grid', 'grid'], ['list', 'List', 'list']].map(([id, label, ic]) => H.iconBtn(ic, label, () => PR.settings.set('app.wishView', id), { pressed: view === id })));
        const sortB = H.iconBtn('sort', U.isWide() ? 'Sort' : 'Sort and view', (e) => wishSortMenu(e.currentTarget));
        const selB = S.wish.length ? H.iconBtn('select', 'Select entries', () => startSelect()) : null;
        bar.classList.add('wl-bar');   // phone: four tools, so the count gives way to the title (home.css)
        H.bar(bar, { title: p.prio ? 'Priority' : 'Wishlist', count: S.wish.length ? H.fmt.plural(list.length, 'book') : null, search: 'Search Wishlist',
          tools: wide ? [seg, sortB, addBtn, selB] : [addBtn, S.wish.length ? sortB : null, selB] });
      }
      subRow(sub, p);
      if (p.prio) sub.append(h('div.h-chips.active', null, h('a.h-chip.f.in', { href: '#home/wishlist', title: 'Show all' }, h('b.wprio-mini', { text: '!' }), 'Priority only', H.icon('x', 'sm'))));
      content.className = 'h-content lib wishlist v-' + view;
      if (!S.wish.length) { content.append(wishEmpty()); return; }
      if (!list.length) {
        content.append(h('div.h-empty', null, H.icon('search', 'lg'), h('h2', { text: 'No matches' }), h('p', { text: 'Nothing on your Wishlist fits this search.' }),
          h('button', { type: 'button', text: 'Clear search', onclick: () => { H.setQuery(''); if (p.prio) H.go('home/wishlist', {}, true); } })));
        return;
      }
      if (view === 'list') content.append(h('div.bk-list', { role: 'list' }, list.map(wishRow)));
      else {
        const g = h('div.bk-grid' + (app().gridSize ? '.fixed' : ''), { role: 'list' }, list.map(wishCard));
        if (app().gridSize) g.style.setProperty('--cols', app().gridSize);
        content.append(g);
      }
      if (S.focusId == null || !list.some((w) => w.id === S.focusId)) S.focusId = list[0].id;
      const f = content.querySelector('[data-id="' + CSS.escape(S.focusId) + '"]');
      if (f) f.tabIndex = 0;
      content.append(h('p.h-foot', null, H.icon('import', 'sm'), 'Import a book’s file and its Wishlist entry becomes the book.'));
    },
    after() { renderSelbar(); },
    on: {
      click: (e) => { wishClick(e); },
      contextmenu(e) {
        const el = e.target.closest('.bk.wish');
        if (!el) return;
        e.preventDefault();
        const id = el.dataset.id;
        if (H.lastPointer === 'touch' || H.lastPointer === 'pen' || !U.isWide()) {
          if (navigator.vibrate) try { navigator.vibrate(12); } catch (_) {}
          if (!S.selecting) startSelect(id); else toggleSel(id);
          return;
        }
        wishMenu(S.selected.has(id) && S.selected.size > 1 ? [...S.selected] : [id], { x: e.clientX, y: e.clientY });
      },
      focusin(e) {
        const el = e.target.closest('.bk');
        if (!el) return;
        S.focusId = el.dataset.id;
        H.els.content.querySelectorAll('.bk[tabindex="0"]').forEach((x) => { if (x !== el) x.tabIndex = -1; });
        el.tabIndex = 0;
        if (U.isWide() && S.infoOpen && H.lastPointer !== 'mouse') H.showInfo({ type: 'book', id: el.dataset.id }, { panelOnly: true });
      },
    },
    onKey(e) {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape' && S.selecting) { H.endSelect(); return true; }
      if (mod && e.key.toLowerCase() === 'a') { if (!S.selecting) startSelect(); selectAll(wishList(S.params)); return true; }
      if (e.key.toLowerCase() === 'n' && !mod) { addWish(); return true; }
      const moved = H.moveFocus(e, '.bk');
      if (moved) { if (e.shiftKey && S.selecting) toggleSel(moved.dataset.id, false, true); return true; }
      const cur = document.activeElement && document.activeElement.closest && document.activeElement.closest('.bk.wish');
      return cur ? wishKey(e, cur.dataset.id) : false;
    },
  };

  H.wish = {
    add: addWish, info: wishInfo, page: wishPage, menu: wishMenu, key: wishKey, click: wishClick, selbar: wishSelbar,
    togglePrio, remove: removeWish, pickFor,
    search: (q) => wishSorted(S.wish.filter((w) => H.matches(wishText(w), q))),
    section: wishSection,
  };

})();
