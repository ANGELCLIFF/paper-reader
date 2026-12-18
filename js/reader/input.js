/* Paper Reader: reader input (taps, swipes, keys, wheel/trackpad).
 * Pointer listeners are passive and only react to the user; nothing runs at rest.
 * Tap-zone presets follow Mihon/Tachiyomi's navigation layouts. */
(function () {
  'use strict';
  const PR = window.PR;
  const R = PR.reader._;

  /* Regions as [x0, y0, x1, y1, action] in fractions of the screen; the first match wins. */
  const PRESETS = {
    default:   [[0.3, 0.35, 0.7, 0.65, 'menu'], [0, 0, 0.3, 1, 'prev'], [0, 0, 1, 1, 'next']],
    kindle:    [[0, 0, 1, 0.12, 'menu'], [0, 0, 0.25, 1, 'prev'], [0, 0, 1, 1, 'next']],
    lshape:    [[0.33, 0.33, 0.66, 0.66, 'menu'], [0, 0, 1, 0.33, 'prev'], [0, 0.33, 0.33, 0.66, 'prev'], [0, 0, 1, 1, 'next']],
    edge:      [[0, 0, 0.33, 1, 'next'], [0.66, 0, 1, 1, 'next'], [0.33, 0.66, 0.66, 1, 'prev'], [0, 0, 1, 1, 'menu']],
    leftright: [[0, 0, 0.33, 1, 'prev'], [0.66, 0, 1, 1, 'next'], [0, 0, 1, 1, 'menu']],
    off:       [[0, 0, 1, 1, 'menu']],
  };
  const SWAP = { prev: 'next', next: 'prev', menu: 'menu' };
  function zones(preset, invert) {
    const z = PRESETS[preset] || PRESETS.default;
    return invert ? z.map((r) => [r[0], r[1], r[2], r[3], SWAP[r[4]]]) : z;
  }
  function zoneAt(fx, fy, set) {
    for (const r of zones(set.tapPreset, set.tapInvert)) if (fx >= r[0] && fx < r[2] && fy >= r[1] && fy < r[3]) return r[4];
    return 'menu';
  }

  let root = null, down = null, lastLong = 0, attached = false;
  let wheelAcc = 0, wheelLock = false, wheelT = 0;

  const isEditable = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const inChrome = (el) => el && el.closest && el.closest('.r-bar, .r-chip, .r-dogear > *, .r-overlay > *, .r-scroll-nav');
  const hasSelection = () => { const s = getSelection(); return s && !s.isCollapsed && String(s).trim() !== ''; };

  function act(a) {
    if (a === 'next') R.next();
    else if (a === 'prev') R.prev();
    else if (a === 'menu') R.panels.toggleMenu();
  }

  function onDown(e) {
    down = null;
    if (!R.state() || e.button !== 0 || !e.isPrimary) return;
    if (inChrome(e.target)) return;
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, type: e.pointerType, target: e.target };
  }
  function onUp(e) {
    const d = down; down = null;
    const S = R.state();
    if (!d || !S || e.pointerId !== d.id) return;
    if (R.tapsSuspended) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y, dt = Math.max(1, e.timeStamp - d.t);
    const dist = Math.hypot(dx, dy);
    if (R.panels.isMenuOpen()) { if (dist < 10) R.panels.closeMenu(); return; }
    // Swipe (touch/pen only; a mouse drag selects text)
    if (d.type !== 'mouse' && S.set.mode !== 'scroll' && Math.abs(dx) > Math.abs(dy) * 1.2 &&
        (Math.abs(dx) > 40 || (Math.abs(dx) > 20 && Math.abs(dx) / dt > 0.3))) {
      if (hasSelection()) return;
      return dx < 0 ? R.next() : R.prev();
    }
    if (dist >= 10) return;
    if (dt >= 500) { lastLong = Date.now(); return; }           // long-press: leave it to text selection
    if (Date.now() - lastLong < 400) return;
    if (hasSelection()) { getSelection().removeAllRanges(); return; }
    const a = d.target.closest && d.target.closest('a[href]');
    // Links open from the click event below, not here: on a touch screen the click that follows this
    // pointerup would land on the just-opened footnote sheet's backdrop and close it straight away.
    if (a && R.els().content.contains(a)) return;
    const rect = root.getBoundingClientRect();
    act(zoneAt((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height, S.set));
  }

  /* Wheel / trackpad: add up the movement to 60px, turn once, then ignore until 250ms of quiet
   * (stops a trackpad's inertia from flipping ten pages). */
  function onWheel(e) {
    const S = R.state();
    if (!S || S.set.mode === 'scroll' || e.ctrlKey || inChrome(e.target)) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const px = e.deltaMode === 1 ? d * 20 : e.deltaMode === 2 ? d * 400 : d;
    clearTimeout(wheelT);
    wheelT = setTimeout(() => { wheelLock = false; wheelAcc = 0; }, 250);
    if (wheelLock) return;
    wheelAcc += px;
    if (Math.abs(wheelAcc) >= 60) {
      wheelLock = true;
      wheelAcc > 0 ? R.next() : R.prev();
      wheelAcc = 0;
    }
  }

  function onKey(e) {
    const S = R.state();
    if (!S || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
    const layer = document.getElementById('ui-layer');
    if (layer && layer.querySelector('dialog[open]')) return;
    if (layer && layer.querySelector('.sheet-wrap')) {
      if (e.key === 'Escape' && location.hash.includes('~')) { e.preventDefault(); history.back(); }
      return;
    }
    const scroll = S.set.mode === 'scroll';
    const k = e.key;
    if ((k === 'Enter' || k === ' ') && e.target.closest && e.target.closest('button, a[href]')) return;   // let focused buttons work
    let handled = true;
    if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey)) R.next();
    else if (k === 'ArrowLeft' || k === 'PageUp' || (k === ' ' && e.shiftKey)) R.prev();
    else if (k === 'ArrowDown') scroll ? R.els().clip.scrollBy(0, 48) : R.next();
    else if (k === 'ArrowUp') scroll ? R.els().clip.scrollBy(0, -48) : R.prev();
    else if (k === 'Home') R.chapterStart();
    else if (k === 'End') R.chapterEnd();
    else if (k === ']') R.nextChapter();
    else if (k === '[') R.prevChapter();
    else if (k === '+' || k === '=') R.setSize(1);
    else if (k === '-' || k === '_') R.setSize(-1);
    else if (k === 't' || k === 'T') R.panels.openToc();
    else if (k === 'm' || k === 'M' || k === 'Enter') R.panels.toggleMenu();
    else if (k === 'f' || k === 'F') R.toggleFullscreen();
    else if (k === 'b' || k === 'B') PR.bus.emit('reader:bookmark', { bookId: S.bookId, loc: R.anchor() });
    else if (k === 'Escape') { R.panels.isMenuOpen() ? R.panels.closeMenu() : R.close(); }
    else {
      handled = false;
      if (k.length === 1) {
        PR.bus.emit('reader:key', { bookId: S.bookId, key: k });
        // A listener may open a text field (e.g. "/" = search, focused a moment later): don't type
        // the key itself into it. Nothing editable has focus here, so this costs nothing.
        e.preventDefault();
      }
    }
    if (handled) e.preventDefault();
  }

  R.input = {
    zones,
    init(r) {
      root = r;
      root.addEventListener('pointerdown', onDown, { passive: true });
      root.addEventListener('pointerup', onUp, { passive: true });
      root.addEventListener('pointercancel', () => { down = null; }, { passive: true });
      root.addEventListener('contextmenu', () => { lastLong = Date.now(); down = null; }, { passive: true });
      root.addEventListener('wheel', onWheel, { passive: true });
      // Links inside the book never navigate the page (they would change the #route). Taps handle them.
      root.addEventListener('click', (e) => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a || !R.els().content.contains(a)) return;
        e.preventDefault();
        if (R.tapsSuspended || hasSelection()) return;
        R.panels.link(a);                               // tap, click or Enter on a focused link
      }, true);
    },
    attach() { if (!attached) { document.addEventListener('keydown', onKey); attached = true; } },
    detach() { document.removeEventListener('keydown', onKey); attached = false; down = null; clearTimeout(wheelT); wheelLock = false; wheelAcc = 0; },
  };
})();
