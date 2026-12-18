/* Paper Reader: selection toolbar, highlight popover and note editor (PR.extras._.sel).
 *
 * Selecting text in the reader shows a small paper toolbar BELOW the selection (Android's own
 * Copy/Share menu sits above it): 4 colour dots · Note · Copy quote · Save quote · Define · More.
 * Tapping an existing highlight shows the same card with: colour, note, copy, quote, delete.
 * While the card is open the reader's tap zones are off (PR.reader.suspendTaps), so the tap that
 * dismisses it never turns a page.
 *
 * Low CPU: selectionchange is debounced (touch); on a desktop we wait for mouseup. No timers at rest. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;
  const X = PR.extras._;

  let card = null;          // the open toolbar/popover element
  let mode = null;          // 'sel' (new selection) | 'anno' (existing highlight)
  let cur = null;           // { start, end, text } for 'sel'; the annotation for 'anno'
  let selT = 0, unsuspendT = 0, unsuspendPending = false;
  let mouseDown = false, mouseUp = false, lastPointer = 'mouse';

  const isOpen = () => !!card;

  /* ── Tap suspension ── */
  function suspend() { clearTimeout(unsuspendT); unsuspendPending = false; PR.reader.suspendTaps(true); }
  /** Turn taps back on: now, or after the pointer that dismissed us is released. */
  function release(now) {
    clearTimeout(unsuspendT);
    if (now) { unsuspendPending = false; PR.reader.suspendTaps(false); return; }
    unsuspendPending = true;
    unsuspendT = setTimeout(() => release(true), 700);   // one-off fallback (selection cleared without a tap)
  }

  /* ── The current selection, limited to the chapter on screen ── */
  function readSelection() {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount || !X.cur()) return null;
    const content = X.content(); if (!content) return null;
    const r = s.getRangeAt(0);
    if (!content.contains(r.commonAncestorContainer) && !r.intersectsNode(content)) return null;
    // Clamp to the content element (the chapter on screen).
    const sNode = content.contains(r.startContainer) ? r.startContainer : content;
    const sOff = content.contains(r.startContainer) ? r.startOffset : 0;
    const eNode = content.contains(r.endContainer) ? r.endContainer : content;
    const eOff = content.contains(r.endContainer) ? r.endOffset : content.childNodes.length;
    let start = X.locOfPoint(sNode, sOff, false), end = X.locOfPoint(eNode, eOff, true);
    if (!start || !end || X.cmp(start, end) >= 0) return null;
    [start, end] = snapWords(start, end);
    if (X.cmp(start, end) >= 0) return null;
    const text = X.textBetween(start, end);
    if (!text.trim()) return null;
    return { start, end, text, range: r };
  }

  /** Grow a span to whole words and drop spaces at its edges (a half-selected word counts whole). */
  const WORD = /[\p{L}\p{N}\p{M}'’\-]/u;
  function snapWords(start, end) {
    const s = Object.assign({}, start), e = Object.assign({}, end);
    const st = (X.blockEl(s.b) || {}).textContent || '', et = (X.blockEl(e.b) || {}).textContent || '';
    while (s.o < st.length && /\s/.test(st[s.o]) && (s.b < e.b || s.o < e.o)) s.o++;
    while (e.o > 0 && /\s/.test(et[e.o - 1]) && (s.b < e.b || e.o > s.o)) e.o--;
    if (s.o < st.length && WORD.test(st[s.o])) while (s.o > 0 && WORD.test(st[s.o - 1])) s.o--;
    if (e.o > 0 && WORD.test(et[e.o - 1])) while (e.o < et.length && WORD.test(et[e.o])) e.o++;
    return [s, e];
  }

  /* ── Card (toolbar / popover) ── */
  const btn = (icon, label, onclick, cls) => h('button.x-tb-btn' + (cls ? '.' + cls : ''), { type: 'button', onclick, title: label }, X.icon(icon), h('span', { text: label }));
  function dots(active, onPick) {
    return X.COLORS.map((c) => h('button.x-dot.x-dot-' + c, {
      type: 'button', 'aria-label': 'Highlight ' + c, title: 'Highlight ' + c, 'aria-pressed': String(active === c),
      onclick: () => onPick(c),
    }, h('i')));
  }
  /** Outside link (dictionary / translate / web). Plain <a target=_blank>; says so when offline. */
  function webLink(icon, label, url) {
    const off = !X.online();
    return h('a.x-tb-btn' + (off ? '.x-off' : ''), {
      href: url, target: '_blank', rel: 'noopener noreferrer', title: off ? label + ' (needs internet)' : label,
      onclick: (e) => { if (!X.online()) { e.preventDefault(); PR.ui.toast(label + ' needs internet. You are offline.'); } else setTimeout(() => close(true), 0); },
    }, X.icon(icon), h('span', { text: off ? 'needs internet' : label }));
  }
  function links(text) {
    const cb = X.cur(); const lang = ((cb && cb.book && cb.book.lang) || 'en').slice(0, 2).toLowerCase();
    const q = X.squash(text).slice(0, 300);
    const word = q.split(' ').length <= 3 ? q.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : q;
    const to = (navigator.language || 'en').slice(0, 2).toLowerCase();
    return {
      define: 'https://' + lang + '.wiktionary.org/wiki/Special:Search?search=' + encodeURIComponent(word.toLowerCase() === word ? word : word),
      translate: 'https://translate.google.com/?sl=auto&tl=' + encodeURIComponent(to === lang && to !== 'en' ? 'en' : to) + '&op=translate&text=' + encodeURIComponent(q),
      web: 'https://www.google.com/search?q=' + encodeURIComponent(q),
    };
  }

  function build() {
    const el = h('div.x-tb', { role: 'toolbar', 'aria-label': mode === 'sel' ? 'Selection' : 'Highlight' });
    // Keep the text selection when pressing a button with the mouse.
    el.addEventListener('mousedown', (e) => { if (!e.target.closest('a')) e.preventDefault(); });
    const top = h('div.x-tb-row');
    const bottom = h('div.x-tb-row.x-tb-acts');
    if (mode === 'sel') {
      const s = cur;
      top.append(...dots(null, (c) => act(() => X.createWithUndo({ kind: 'highlight', start: s.start, end: s.end, color: c }, 'Highlighted'))),
        h('span.x-tb-sep'),
        btn('newnote', 'Note', () => { const d = s; close(true); X.sel.editNote({ draft: d }); }));
      const L = links(s.text);
      const more = h('div.x-tb-row.x-tb-more', { hidden: true }, webLink('translate', 'Translate', L.translate), webLink('web', 'Search web', L.web));
      bottom.append(
        btn('copy', 'Copy quote', () => { const b = X.cur().book; X.copy(X.attribution({ text: s.text }, b), 'Quote copied with attribution'); close(true); clearSel(); }),
        btn('quote', 'Save quote', () => act(() => X.createWithUndo({ kind: 'quote', start: s.start, end: s.end, color: null }, 'Quote saved to Bookmarks'))),
        webLink('define', 'Define', L.define),
        btn('more', 'More', (e) => { more.hidden = !more.hidden; e.currentTarget.setAttribute('aria-expanded', String(!more.hidden)); place(); }));
      el.append(top, bottom, more);
    } else {
      const a = cur;
      // Tapping the colour it already has removes the highlight (like Kindle / Apple Books).
      top.append(...dots(a.color, (c) => act(() => c === a.color ? X.remove(a) : X.updateWithUndo(a, { color: c }))),
        h('span.x-tb-sep'),
        btn('newnote', a.note ? 'Edit note' : 'Note', () => { close(true); X.sel.editNote({ anno: a }); }));
      if (a.note && a.note.trim()) el.append(h('div.x-tb-note', { text: a.note.length > 160 ? a.note.slice(0, 160) + '…' : a.note }));
      const isQuote = a.kind === 'quote';
      bottom.append(
        btn('copy', 'Copy quote', () => { X.copy(X.attribution(a, X.cur().book), 'Quote copied with attribution'); close(true); }),
        btn(isQuote ? 'check' : 'quote', isQuote ? 'Saved quote' : 'Save quote', () => act(() =>
          X.updateWithUndo(a, isQuote ? { kind: 'highlight', color: a.color || 'yellow' } : { kind: 'quote' },
            isQuote ? 'Removed from quotes (still highlighted)' : 'Quote saved to Bookmarks')), isQuote ? 'on' : ''),
        webLink('define', 'Define', links(a.text).define),
        btn('trash', 'Remove', () => act(() => X.remove(a)), 'x-danger'));
      el.append(top, bottom);
    }
    return el;
  }
  /** Run a toolbar action, then close and clear the selection. */
  function act(fn) { close(true); clearSel(); Promise.resolve().then(fn).catch((e) => { console.error(e); PR.ui.toast('That did not work: ' + e.message); }); }
  function clearSel() { const s = getSelection(); if (s && !s.isCollapsed) s.removeAllRanges(); }

  /** Put the card below the selection (above it if there is no room). */
  function place() {
    if (!card) return;
    const overlay = PR.reader.slots.overlay;
    const ov = overlay.getBoundingClientRect();
    const range = mode === 'sel' ? cur.range : X.rangeOf(cur);
    const clip = document.getElementById('r-clip');
    const kr = clip ? clip.getBoundingClientRect() : ov;
    let rects = range ? [...range.getClientRects()].filter((r) => r.width > 0 && r.right > kr.left - 2 && r.left < kr.right + 2 && r.bottom > kr.top - 2 && r.top < kr.bottom + 2) : [];
    const first = rects[0] || { left: ov.left + ov.width / 2, right: ov.left + ov.width / 2, top: ov.top + ov.height / 3, bottom: ov.top + ov.height / 3 };
    const last = rects[rects.length - 1] || first;
    const w = card.offsetWidth, hh = card.offsetHeight;
    const gap = lastPointer === 'mouse' ? 10 : 34;   // leave room for Android's selection handles
    let top = last.bottom + gap;
    if (top + hh > ov.bottom - 8) {
      const above = first.top - gap - hh;
      top = above >= ov.top + 8 ? above : Math.max(ov.top + 8, ov.bottom - hh - 8);
    }
    let left = (last.left + last.right) / 2 - w / 2;
    left = Math.max(ov.left + 8, Math.min(ov.right - w - 8, left));
    card.style.left = Math.round(left - ov.left) + 'px';
    card.style.top = Math.round(top - ov.top) + 'px';
  }

  function open(m, data) {
    close(true);
    mode = m; cur = data;
    card = build();
    PR.reader.slots.overlay.append(card);
    suspend();
    place();
  }
  /** Close the card. now=true: we closed it ourselves (button), so taps work again at once. */
  function close(now) {
    if (!card) return;
    card.remove(); card = null; mode = null; cur = null;
    release(!!now);
  }

  /* ── Watching the selection ── */
  function evaluate() {
    selT = 0;
    if (!X.cur()) return;
    const s = readSelection();
    if (!s) { if (mode === 'sel') close(false); return; }
    if (mode === 'sel' && cur && X.cmp(cur.start, s.start) === 0 && X.cmp(cur.end, s.end) === 0) { cur.range = s.range; place(); return; }
    open('sel', s);
  }
  function onSelectionChange() {
    if (!X.cur() || mouseDown) return;
    const root = X.root(); if (!root || root.hidden) return;
    clearTimeout(selT);
    selT = setTimeout(evaluate, 250);
  }

  /* ── Note editor sheet ── */
  /**
   * opts.anno: edit an existing annotation's note (and colour).
   * opts.draft: {start, end, text} of a new selection → saves a highlight with a note.
   * opts.page:  a standalone note on the page on screen (kind 'note').
   * Resolves when the sheet closes.
   */
  function editNote(opts = {}) {
    return new Promise((resolve) => {
      const a = opts.anno || null, draft = opts.draft || null, page = opts.page || null;
      const kind = a ? a.kind : page ? 'note' : 'highlight';
      let color = a ? a.color : 'yellow';
      const quoteText = a ? (a.kind === 'note' ? '' : a.text) : draft ? draft.text : '';
      const ta = h('textarea.x-ta', { rows: '3', 'aria-label': 'Note', placeholder: kind === 'note' ? 'Write a note about this page…' : 'What does this make you think?' });
      ta.value = (a && a.note) || '';
      const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, Math.round(innerHeight * 0.4)) + 'px'; };
      ta.addEventListener('input', grow, { passive: true });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } if (e.key === 'Escape') { e.preventDefault(); sh.close(); } });
      const quote = quoteText ? h('blockquote.x-q.x-c-' + (color || 'quote'), null, h('span', { text: quoteText.length > 400 ? quoteText.slice(0, 400) + '…' : quoteText })) : null;
      const ctx = kind === 'note' && (a ? a.text : page && page.text) ? h('p.x-ctx', { text: 'On the page: “' + (a ? a.text : page.text) + '”' }) : null;
      const colorRow = kind === 'highlight' || kind === 'quote' ? h('div.x-dots', null, ...dots(color, (c) => {
        color = c;
        for (const d of colorRow.children) d.setAttribute('aria-pressed', String(d.classList.contains('x-dot-' + c)));
        if (quote) quote.className = 'x-q x-c-' + c;
      })) : null;
      let sh = null, done = false;
      async function save() {
        if (done) return; done = true;
        const note = ta.value.trim();
        try {
          if (a) {
            if (a.kind === 'note' && !note) { await X.remove(a); }
            else await X.update(a, { note, color: kind === 'highlight' || kind === 'quote' ? color : a.color });
          } else if (draft) {
            await X.create({ kind: 'highlight', start: draft.start, end: draft.end, color, note });
          } else if (page) {
            if (!note) { sh.close(); return; }
            await X.create({ kind: 'note', start: page.start, end: null, text: page.text, note });
            PR.ui.toast('Note saved');
          }
        } catch (e) { console.error(e); PR.ui.toast('Could not save: ' + e.message); }
        sh.close();
      }
      const title = a ? (a.note ? 'Edit note' : 'Add note') : kind === 'note' ? 'New note on this page' : 'Highlight with note';
      const body = h('div.x-sheet.x-editor', null,
        h('div.x-head', null, h('h3', { text: title }), X.iconBtn('close', 'Close', () => sh.close())),
        quote, ctx, colorRow, ta,
        h('div.x-foot', null,
          a ? h('button.x-danger-text', { type: 'button', onclick: async () => { done = true; sh.close(); await X.remove(a); } }, X.icon('trash'), h('span', { text: 'Delete' })) : h('span'),
          h('div.x-foot-r', null,
            h('button', { type: 'button', text: 'Cancel', onclick: () => { done = true; sh.close(); } }),
            h('button.primary', { type: 'button', text: 'Save', onclick: save }))));
      clearSel();
      sh = X.sheet(body, { label: title, onClose: () => resolve() });
      ta.focus(); grow();   // at once, so the phone keyboard opens and typing lands in the note
    });
  }

  /** A standalone note anchored at the page on screen (kind 'note'). */
  function newNote() {
    const c = X.cur(); if (!c || c.ch < 0) return;
    const pr = PR.reader.pageLocRange(); if (!pr) return;
    return editNote({ page: { start: pr.start, text: X.pageExcerpt(pr.start) } });
  }

  X.sel = {
    isOpen,
    close,
    editNote,
    newNote,
    showForAnno(a) { open('anno', a); },
    init() {
      document.addEventListener('selectionchange', onSelectionChange);
      // Desktop: evaluate when the mouse button goes up (runs after the reader's own pointerup).
      document.addEventListener('pointerdown', (e) => {
        lastPointer = e.pointerType || 'mouse';
        if (e.pointerType === 'mouse' && e.button === 0) mouseDown = true;
        // A press outside the open card closes it; taps stay off until that press ends.
        if (card && !card.contains(e.target) && mode === 'anno') close(false);
      }, { capture: true, passive: true });
      addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse' && mouseDown) { mouseDown = false; mouseUp = true; } }, { capture: true, passive: true });
      document.addEventListener('pointerup', () => {
        if (mouseUp) { mouseUp = false; if (X.cur()) { clearTimeout(selT); evaluate(); } }
      }, { passive: true });
      // Runs after every other pointerup handler: the dismissing tap is over, taps may work again.
      addEventListener('pointerup', () => { if (unsuspendPending) release(true); }, { passive: true });
      addEventListener('pointercancel', () => { mouseDown = false; }, { passive: true });
      // Esc closes the card before the reader sees the key (the reader would close the book).
      addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && card) { e.preventDefault(); close(true); clearSel(); }
        // Cmd/Ctrl+Z in the reader undoes the last highlight/quote/bookmark/note action.
        // (Not while typing in a field: there it should undo the typing.)
        const typing = e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable]');
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && X.cur() && !typing) {
          e.preventDefault(); e.stopPropagation(); close(true); X.undo();
        }
      }, true);
      PR.bus.on('reader:page', () => { if (card) { if (mode === 'sel' && readSelection()) place(); else close(true); } });
      PR.bus.on('reader:chapter', () => close(true));
      PR.bus.on('reader:closed', () => close(true));
      addEventListener('resize', () => { if (card) place(); }, { passive: true });
    },
  };
})();
