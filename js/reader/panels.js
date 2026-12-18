/* Paper Reader: reader panels: menu bars (centre tap), contents, reading-settings sheet,
 * footnote pop-ups, the "Back to …" chip after a jump, and the tap-zone preview.
 * Everything here is built on demand and does nothing while hidden. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;
  const R = PR.reader._;

  const ICONS = {
    back: '<path d="M15 18l-6-6 6-6"/>',
    toc: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    prevCh: '<path d="M17 18l-6-6 6-6M7 6v12"/>',
    nextCh: '<path d="M7 6l6 6-6 6M17 6v12"/>',
  };
  function icon(name) {
    const t = document.createElement('template');
    t.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[name] + '</svg>';
    return t.content.firstChild;
  }
  const iconBtn = (name, label, onclick) => h('button.icon', { type: 'button', 'aria-label': label, title: label, onclick }, icon(name));

  let root, top, bottom, toolbarSlot, titleB, titleSmall, infoL, infoR, scrub, ticks, chip, chipLabel;
  let menuOpen = false, chipLoc = null, chipTurns = 0, ticksFor = null, zonesT = 0;

  /* ── Menu bars ── */
  function buildBars() {
    titleB = h('b'); titleSmall = h('small');
    toolbarSlot = h('div.r-toolbar');
    top = h('div.r-bar.r-top', { hidden: true },
      h('div.r-top-row', null,
        iconBtn('back', 'Back to library', () => R.close()),
        h('div.r-top-title', null, titleB, titleSmall),
        toolbarSlot,
        iconBtn('toc', 'Contents (T)', () => openToc()),
        h('button.icon.r-aa', { type: 'button', 'aria-label': 'Reading settings', title: 'Reading settings', text: 'Aa', onclick: () => openSettings(R.state() && R.state().book) }),
        document.fullscreenEnabled ? iconBtn('full', 'Full screen (F)', () => R.toggleFullscreen()) : null));
    infoL = h('span'); infoR = h('span');
    ticks = h('div.r-ticks');
    scrub = h('input.r-scrub', { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': 'Position in book' });
    scrub.addEventListener('input', () => previewScrub(+scrub.value / 1000));
    scrub.addEventListener('change', () => R.goToPct(+scrub.value / 1000));
    bottom = h('div.r-bar.r-bottom', { hidden: true },
      h('div.r-bottom-info', null, infoL, infoR),
      h('div.r-bottom-row', null,
        iconBtn('prevCh', 'Previous chapter ([)', () => R.prevChapter()),
        h('div.r-scrub-wrap', null, ticks, scrub),
        iconBtn('nextCh', 'Next chapter (])', () => R.nextChapter())));
    chipLabel = h('span');
    chip = h('div.r-chip', { hidden: true },
      h('button.r-chip-go', { type: 'button', onclick: chipGo }, '↩ ', chipLabel),
      h('button', { type: 'button', 'aria-label': 'Dismiss', text: '×', onclick: hideChip }));
    root.append(top, bottom, chip);
  }

  function refreshMenu() {
    const S = R.state(); if (!S || !menuOpen) return;
    const b = S.book;
    titleB.textContent = b.title || 'Untitled';
    titleSmall.textContent = [b.author, R.chTitle(S.ch)].filter(Boolean).join(' · ');
    infoL.textContent = R.chTitle(S.ch);
    infoR.textContent = R.pageLabel() + ' · ' + Math.round(R.bookPct() * 100) + '% · ' + R.fmtMin(R.minutesLeftBook()) + ' left';
    infoR.title = 'Page in chapter · read of the whole book · time left in the book';
    if (document.activeElement !== scrub) scrub.value = String(Math.round(R.bookPct() * 1000));
    if (ticksFor !== S.bookId) buildTicks(S);
  }
  /** One small tick per chapter start on the progress bar. */
  function buildTicks(S) {
    ticksFor = S.bookId;
    const b = S.book, total = b.charsTotal || 0, frag = document.createDocumentFragment();
    (b.chapters || []).forEach((c, i) => {
      if (i === 0 || c.cont) return;
      const x = total && b.chOffsets ? b.chOffsets[i] / total : i / b.chapters.length;
      frag.append(h('i', { style: 'left:' + (x * 100).toFixed(2) + '%' }));
    });
    ticks.replaceChildren(frag);
  }
  function previewScrub(p) {
    const S = R.state(); if (!S) return;
    const b = S.book, total = b.charsTotal || 0;
    let i = 0;
    if (total && b.chOffsets) { const pos = p * total; while (i + 1 < b.chapters.length && b.chOffsets[i + 1] <= pos) i++; }
    else i = Math.min(b.chapters.length - 1, Math.floor(p * b.chapters.length));
    infoL.textContent = R.chTitle(i);
    infoR.textContent = Math.round(p * 100) + '%';
  }

  function openMenu() {
    if (menuOpen || !R.state()) return;
    menuOpen = true;
    top.hidden = bottom.hidden = false;
    root.classList.add('r-menu-open');
    refreshMenu();
    PR.router.pushOverlay('menu', hideMenu);
  }
  function hideMenu() {
    menuOpen = false;
    top.hidden = bottom.hidden = true;
    root.classList.remove('r-menu-open');
  }
  /** Close the menu and wait until its history entry is gone (so a sheet can open cleanly after it). */
  function closeMenu() {
    if (!menuOpen) return Promise.resolve();
    hideMenu();
    const willPop = location.hash.endsWith('~menu');
    if (!willPop) { PR.router.popOverlay('menu'); return Promise.resolve(); }
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (done) return; done = true; removeEventListener('popstate', fin); resolve(); };
      addEventListener('popstate', fin);
      setTimeout(fin, 500);
      PR.router.popOverlay('menu');
    });
  }
  const toggleMenu = () => (menuOpen ? closeMenu() : openMenu());

  /* ── "Back to …" chip after a jump ── */
  function showChip(from, pct) {
    chipLoc = from; chipTurns = 3;   // goes away by itself after 3 page turns (or with ×)
    chipLabel.textContent = 'Back to ' + Math.round(pct * 100) + '%';
    chip.hidden = false;
  }
  function hideChip() { chip.hidden = true; chipLoc = null; }
  function chipGo() { const loc = chipLoc; hideChip(); if (loc) R.jump(loc); }

  /* ── Contents ── */
  async function openToc() {
    const S = R.state(); if (!S) return;
    await closeMenu();
    const b = S.book, total = b.charsTotal || 0;
    let entries = (b.toc || []).filter((e) => e && e.ch != null);
    if (!entries.length) entries = (b.chapters || []).map((c, i) => ({ title: c.title, level: 1, ch: i, b: 0 })).filter((e, i) => !b.chapters[i].cont);
    const here = R.anchor() || { ch: S.ch, b: 0 };
    let cur = -1;
    entries.forEach((e, i) => { if (e.ch < here.ch || (e.ch === here.ch && (e.b || 0) <= here.b)) cur = i; });
    let sh;
    const list = h('ol.r-toc', null, entries.map((e, i) => {
      const pct = total && b.chOffsets ? Math.round((b.chOffsets[e.ch] || 0) / total * 100) + '%' : '';
      return h('li' + (i === cur ? '.cur' : ''), { 'data-level': String(Math.min(3, e.level || 1)) },
        h('button', { type: 'button', onclick: () => { sh.close(); R.jump({ ch: e.ch, b: e.b || 0, o: 0 }); } },
          h('span', { text: e.title || 'Untitled' }), h('small', { text: pct })));
    }));
    const body = h('div.r-sheet', null,
      h('div.r-toc-head', null, h('h3', { text: b.title || 'Contents' }),
        h('small', { text: [b.author, Math.round(R.bookPct() * 100) + '% read', R.fmtMin(R.minutesLeftBook()) + ' left'].filter(Boolean).join(' · ') })),
      list);
    sh = PR.ui.sheet(body, { side: true, label: 'Contents' });
    const c = list.querySelector('.cur');
    if (c) c.scrollIntoView({ block: 'center' });
  }

  /* ── Footnotes and links ── */
  /** Parse chapter i (from the store) and find the element with this id in it. */
  async function findIn(i, id) {
    const S = R.state(); if (!S) return null;
    const rec = await PR.store.chapter(S.bookId, i).catch(() => null);
    if (!rec || !rec.html || !rec.html.includes('id="' + id + '"')) return null;
    const t = document.createElement('template'); t.innerHTML = rec.html;
    let k = 0; for (const el of t.content.children) { if (el.dataset.b == null) el.dataset.b = k; k++; }
    const el = t.content.getElementById(id);
    return el ? { ch: i, el, root: t.content } : null;
  }
  /** A link target in another chapter. book.anchors (from the converter) says where each id lives;
   *  books imported before anchors existed are searched chapter by chapter (next ones first). */
  async function findElsewhere(id) {
    const S = R.state(); if (!S) return null;
    const n = R.nCh(), anchors = S.book.anchors, known = anchors && anchors[id];
    if (known && known.ch >= 0 && known.ch < n) {
      const f = await findIn(known.ch, id);
      if (f) return f;
    } else if (anchors && Object.keys(anchors).length) return null;   // the converter knows every target: no such id
    const order = [];
    for (let i = S.ch + 1; i < n; i++) order.push(i);
    for (let i = S.ch - 1; i >= 0; i--) order.push(i);
    for (const i of order) {
      if (known && i === known.ch) continue;
      const f = await findIn(i, id);
      if (f) return f;
    }
    return null;
  }
  async function link(a) {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
    if (!href.startsWith('#') || href.length < 2) return;
    const S = R.state(); if (!S) return;
    const id = decodeURIComponent(href.slice(1));
    const content = R.els().content;
    let el = content.querySelector('#' + CSS.escape(id)), ch = S.ch, rootEl = content;
    if (!el) { const f = await findElsewhere(id); if (f) { el = f.el; ch = f.ch; rootEl = f.root; } }
    if (!el) { PR.ui.toast('That note could not be found.'); return; }
    let block = el; while (block.parentNode && block.parentNode !== rootEl) block = block.parentNode;
    const loc = { ch, b: +(block.dataset && block.dataset.b) || 0, o: 0 };
    const note = el.closest('aside') || (el.textContent.length < 800 ? el : null);
    if (!note) { R.jump(loc); return; }
    const copy = note.cloneNode(true);
    copy.removeAttribute('id');
    for (const x of copy.querySelectorAll('[id]')) x.removeAttribute('id');
    let sh;
    const body = h('div.r-sheet', null,
      h('div.r-note-body', { onclick: (e) => { if (e.target.closest('a')) e.preventDefault(); } }, copy),
      h('div.r-note-actions', null,
        h('button', { type: 'button', text: 'Go to note', onclick: () => { sh.close(); R.jump(loc); } }),
        h('button.primary', { type: 'button', text: 'Close', onclick: () => sh.close() })));
    sh = PR.ui.sheet(body, { label: 'Footnote' });
  }

  /* ── Tap-zone preview ── */
  function showZones(set) {
    const S = R.state(); if (!S) return;
    const page = R.els().pageEl;
    const old = page.querySelector('.r-zones'); if (old) old.remove();
    clearTimeout(zonesT);
    const names = { prev: 'Back', next: 'Next', menu: 'Menu' };
    const box = h('div.r-zones', { 'aria-hidden': 'true' });
    for (const r of R.input.zones(set.tapPreset, set.tapInvert).slice().reverse()) {
      box.append(h('div.z-' + r[4], { style: `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${(r[2] - r[0]) * 100}%;height:${(r[3] - r[1]) * 100}%`, text: names[r[4]] }));
    }
    page.append(box);
    zonesT = setTimeout(() => box.remove(), 1600);
  }

  /** Give a sheet opened over the page the reader's colours (so Night/Black don't flash a light panel). */
  function skin(el) {
    const cs = getComputedStyle(root), v = (n) => cs.getPropertyValue(n).trim();
    const dark = root.dataset.theme === 'night' || root.dataset.theme === 'black';
    const map = { '--bg-3': v('--r-bar'), '--bg-2': v('--r-bg'), '--ink': v('--r-ink'), '--ink-2': v('--r-ink2'), '--line': v('--r-line') };
    for (const [k, val] of Object.entries(map)) if (val) el.style.setProperty(k, val);
    el.style.colorScheme = dark ? 'dark' : 'light';
  }

  /* ── Reading settings sheet ── */
  const SAMPLE = [
    'It was a bright cold day in April, and the clocks were striking thirteen. The hallway smelt of boiled cabbage and old rag mats.',
    'At one end of it a coloured poster, too large for indoor display, had been tacked to the wall.',
  ];
  async function openSettings(book) {
    await closeMenu();
    const S = R.state();
    const live = !!(S && (!book || book.id === S.bookId));
    if (live && !book) book = null;   // null = global defaults even while reading
    let own = !!(book && book.settings);   // "Only this book"
    const eff = () => (book && own ? PR.settings.reader(book) : PR.settings.globalReader());
    const save = (key, v) => PR.settings.set('reader.' + key, v, book && own ? { book } : {}).then(paintPreview);
    const body = h('div.r-sheet');
    let preview = null;

    function paintPreview() {
      if (!preview) return;
      const s = eff(), c = R.themeColors(s);
      const st = preview.style;
      st.setProperty('--r-bg', c.bg); st.setProperty('--r-ink', c.ink);
      st.setProperty('--r-font', (R.FONTS[s.font] || R.FONTS.literata).css);
      st.setProperty('--r-size', R.fontPx(s).toFixed(1) + 'px');
      st.setProperty('--r-lh', String(s.lineHeight));
      preview.dataset.justify = s.justify ? 'on' : 'off';
      preview.dataset.hyph = s.hyphens ? 'on' : 'off';
      preview.dataset.para = s.para;
    }
    const seg = (key, opts, onPick) => {
      const s = eff(), cur = key.split('.').reduce((o, k) => o[k], s);
      // --n = options per row; long lists split into two even rows on narrow screens (see .r-seg CSS).
      const wrap = h('div.r-seg', { role: 'group', style: '--n:' + opts.length + ';--half:' + Math.ceil(opts.length / 2), 'data-many': opts.length > 4 ? '' : null });
      for (const [v, label] of opts) {
        wrap.append(h('button', { type: 'button', 'aria-pressed': String(cur === v), text: label, onclick: (e) => {
          for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === e.currentTarget));
          save(key, v); if (onPick) onPick(v);
        } }));
      }
      return wrap;
    };
    const sw = (label, key, hint) => {
      const s = eff(), cur = key.split('.').reduce((o, k) => o[k], s);
      const input = h('input', { type: 'checkbox', role: 'switch' });
      input.checked = !!cur;
      input.addEventListener('change', () => save(key, input.checked));
      return h('label.r-switch', null, h('span', null, label, hint ? h('small', { style: 'display:block;color:var(--ink-2);font-size:13px', text: hint }) : null), input);
    };
    const row = (label, ...kids) => h('div.r-row', null, h('span.r-lbl', { text: label }), ...kids);
    const section = (title, ...kids) => h('section', null, h('div.r-sec-t', { text: title }), ...kids);
    const slider = (key, min, max, step, fmt, getVal) => {
      const val = h('span.r-val');
      const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': key });
      input.value = String(getVal());
      val.textContent = fmt(+input.value);
      const later = PR.util.debounce(() => save(key, +input.value), 160);
      input.addEventListener('input', () => { val.textContent = fmt(+input.value); later(); });
      input.addEventListener('change', () => save(key, +input.value));
      return { input, val };
    };

    function render() {
      const s = eff();
      body.textContent = '';
      body.append(h('h3', { text: book ? 'Reading settings' : 'Reading defaults' }));
      if (book) {
        const scope = h('input', { type: 'checkbox', role: 'switch' });
        scope.checked = own;
        scope.addEventListener('change', async () => {
          if (scope.checked) {
            // Start this book's own settings from what it shows now.
            book.settings = JSON.parse(JSON.stringify(PR.settings.reader(book)));
            await PR.store.patchBook(book.id, { settings: book.settings });
            own = true;
            PR.bus.emit('settings:changed', { scope: 'reader', bookId: book.id });
            PR.ui.toast('Changes now apply to this book only.');
          } else {
            await PR.settings.resetBook(book);
            own = false;
            PR.ui.toast('This book follows your default settings again.');
          }
          render();
        });
        body.append(h('div.r-scope', null, h('label.r-switch', null,
          h('span', null, 'Only this book', h('small', { text: own ? '“' + (book.title || 'This book') + '” keeps its own settings.' : 'Off: changes apply to every book.' })), scope)));
      }
      if (!live) {
        preview = h('div.r-preview', { 'aria-label': 'Preview' }, SAMPLE.map((t) => h('p', { text: t })));
        body.append(preview); paintPreview();
      } else preview = null;

      // Theme
      const sws = h('div.r-swatches');
      const themes = [['paper', 'Paper'], ['white', 'White'], ['sepia', 'Sepia'], ['night', 'Night'], ['black', 'Black'], ['custom', 'Custom']];
      for (const [v, label] of themes) {
        const c = v === 'custom' ? { bg: s.customBg, ink: s.customInk } : R.THEMES[v];
        const b = h('button.r-swatch', { type: 'button', 'aria-pressed': String(s.theme === v), 'aria-label': label + ' theme', style: `background:${c.bg};color:${c.ink}`, text: 'Aa',
          onclick: () => { for (const x of sws.querySelectorAll('.r-swatch')) x.setAttribute('aria-pressed', String(x === b)); save('theme', v); } });
        sws.append(h('div.r-swatch-col', null, b, h('div.r-swatch-label', { text: label })));
      }
      const colorIn = (key, label) => {
        const i = h('input', { type: 'color', 'aria-label': label }); i.value = s[key];
        i.addEventListener('change', async () => {
          await save(key, i.value);
          if (eff().theme !== 'custom') await save('theme', 'custom');
          render();
        });
        return h('label', null, i, label);
      };
      body.append(section('Theme', sws, h('div.r-custom', null, colorIn('customBg', 'Custom paper'), colorIn('customInk', 'Custom ink'))));

      // Font
      const fonts = h('div.r-fonts');
      for (const [v, f] of Object.entries(R.FONTS)) {
        const b = h('button', { type: 'button', 'aria-pressed': String(s.font === v), style: 'font-family:' + f.css,
          onclick: () => { for (const x of fonts.children) x.setAttribute('aria-pressed', String(x === b)); save('font', v); } },
          f.label, h('small', { text: v === 'atkinson' ? 'Easier to read' : v === 'times' ? 'Classic serif' : v.startsWith('system') ? 'From this device' : 'Book serif' }));
        fonts.append(b);
      }
      const nominal = () => eff().size || (innerWidth < 768 ? 19 : 21);
      const size = slider('size', 12, 36, 1, (x) => x + ' px', nominal);
      const step = (d) => { const v = Math.max(12, Math.min(36, +size.input.value + d)); size.input.value = String(v); size.val.textContent = v + ' px'; save('size', v); };
      const lh = slider('lineHeight', 1.2, 2.0, 0.05, (x) => x.toFixed(2), () => eff().lineHeight);
      body.append(section('Text', fonts,
        h('div.r-row', null, h('button.r-step', { type: 'button', 'aria-label': 'Smaller text', text: 'A−', onclick: () => step(-1) }), size.input, h('button.r-step', { type: 'button', 'aria-label': 'Larger text', text: 'A+', onclick: () => step(1) }), size.val),
        row('Line spacing', lh.input, lh.val),
        row('Margins', seg('margin', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']]))));

      body.append(section('Paragraphs',
        sw('Justify text', 'justify'),
        sw('Hyphenation', 'hyphens'),
        row('Style', seg('para', [['indent', 'Indented'], ['spaced', 'Spaced']]))));

      body.append(section('Layout',
        row('Reading mode', seg('mode', [['paged', 'Pages'], ['scroll', 'Scroll']])),
        row('Two pages', seg('spread', [['auto', 'Auto'], ['single', 'One'], ['double', 'Two']])),
        row('Page turn', seg('turn', [['none', 'None'], ['slide', 'Slide'], ['flash', 'Flash']]))));

      const showZ = () => { const st = R.state(); if (st) showZones(st.set); };
      body.append(section('Tap zones',
        seg('tapPreset', [['default', 'Default'], ['kindle', 'Kindle'], ['lshape', 'L-shape'], ['edge', 'Edges'], ['leftright', 'Sides'], ['off', 'Off']], () => setTimeout(showZ, 30)),
        h('label.r-switch', null, h('span', { text: 'Invert (tap left to go forward)' }), (() => {
          const i = h('input', { type: 'checkbox', role: 'switch' }); i.checked = !!s.tapInvert;
          i.addEventListener('change', () => { save('tapInvert', i.checked).then(() => setTimeout(showZ, 30)); });
          return i;
        })())));

      body.append(section('Header',
        h('div.r-checks', null, sw('Book title', 'header.title'), sw('Chapter', 'header.chapter'), sw('Clock', 'header.clock'),
          navigator.getBattery ? sw('Battery', 'header.battery') : null)));
      body.append(section('Footer',
        h('div.r-checks', null, sw('Chapter', 'footer.chapter'), sw('Page', 'footer.page'), sw('Progress %', 'footer.pct'), sw('Time left', 'footer.timeLeft'))));
      body.append(section('More',
        sw('Paper texture', 'texture'),
        'wakeLock' in navigator ? sw('Keep screen awake', 'keepAwake') : null));

      body.append(h('div.r-sheet-foot', null,
        h('button', { type: 'button', text: book && own ? 'Reset this book' : 'Reset to defaults', onclick: async () => {
          if (book && own) { await PR.settings.resetBook(book); own = false; PR.ui.toast('This book follows your default settings again.'); }
          else { await PR.settings.set('reader', JSON.parse(JSON.stringify(PR.DEFAULTS.reader))); PR.ui.toast('Reading settings reset.'); }
          render();
        } }),
        h('button.primary', { type: 'button', text: 'Done', onclick: () => sh.close() })));
    }

    render();
    const sh = PR.ui.sheet(body, { side: true, label: 'Reading settings' });
    if (live) {
      sh.el.classList.add('r-live');
      skin(sh.el);
      const off = PR.bus.on('settings:changed', () => setTimeout(() => skin(sh.el), 60));
      const obs = new MutationObserver(() => { if (!sh.el.isConnected) { off(); obs.disconnect(); } });
      obs.observe(sh.el.parentNode, { childList: true });
    }
    return sh;
  }

  R.panels = {
    init(r) { root = r; buildBars(); },
    toolbar: () => toolbarSlot,
    isMenuOpen: () => menuOpen,
    toggleMenu, openMenu, closeMenu, openToc, openSettings, link, showZones, showChip, hideChip,
    onPage(userTurn) {
      if (userTurn && !chip.hidden && --chipTurns <= 0) hideChip();
      if (menuOpen) refreshMenu();
    },
    /** Reader is closing: hide everything without touching history (the route change handles it). */
    reset() {
      if (menuOpen) { hideMenu(); PR.router.popOverlay('menu'); }
      hideChip(); ticksFor = null;
      const z = root.querySelector('.r-zones'); if (z) z.remove();
    },
  };
})();
