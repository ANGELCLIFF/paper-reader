/* Paper Reader: paginator (PR.Paginator).
 * Lays out ONE chapter as CSS columns inside a fixed-size clip and moves between "screens"
 * (1 page, or 2 pages side by side) with a single transform write. Also converts between
 * DOM positions and locators {b, o} (block index + character offset in that block).
 *
 * Geometry (all integers, set by reader.js):
 *   colW = width of one page column, gap = space between columns (even px),
 *   cols = 1 or 2 columns per screen, clip width = cols*colW + (cols-1)*gap,
 *   step = cols*(colW+gap) = how far one screen moves.
 * Nothing here runs by itself: every function is called by the reader when needed. */
(function () {
  'use strict';
  const PR = window.PR;

  PR.Paginator = function (clip, content) {
    const g = { mode: 'paged', cols: 1, colW: 300, gap: 40, width: 300, height: 600, step: 340 };
    let screen = 0, screens = 1, columns = 1, animT = 0, shownX = null;
    const range = document.createRange();
    // The slide turn: will-change is set only while it runs (a page-wide layer at rest wastes memory).
    content.addEventListener('transitionend', (e) => { if (e.target === content) endSlide(); });
    content.addEventListener('transitioncancel', (e) => { if (e.target === content) endSlide(); });

    /** Apply page geometry. Caller then calls measure(). */
    function setGeometry(n) {
      Object.assign(g, n);
      g.step = g.cols * (g.colW + g.gap);
      clip.style.left = n.left + 'px';
      clip.style.top = n.top + 'px';
      clip.style.width = g.width + 'px';
      clip.style.height = g.height + 'px';
      if (g.mode === 'paged') {
        clip.scrollTop = 0; clip.scrollLeft = 0;
        content.style.columnWidth = g.colW + 'px';
        content.style.columnGap = g.gap + 'px';
      } else {
        content.style.columnWidth = '';
        content.style.columnGap = '';
        content.style.transform = '';
        shownX = null;
      }
      endSlide();
    }

    /** Count columns/screens after the content or geometry changed (this is the one forced layout). */
    function measure() {
      const t = performance.now();
      if (g.mode === 'paged') {
        const sw = content.scrollWidth;
        columns = Math.max(1, Math.round((sw + g.gap) / (g.colW + g.gap)));
        screens = Math.max(1, Math.ceil(columns / g.cols));
      } else {
        const h = clip.clientHeight || 1;
        columns = screens = Math.max(1, Math.ceil(clip.scrollHeight / h));
      }
      return { columns, screens, ms: performance.now() - t };
    }

    /** Show screen i. One transform write; `animate` adds the optional slide transition.
     *  A 2D translate at rest (no compositor layer); the slide promotes the content only while it runs. */
    function go(i, animate) {
      screen = Math.max(0, Math.min(screens - 1, i | 0));
      if (g.mode !== 'paged') return screen;
      const x = -screen * g.step;
      if (animate && x !== shownX) {
        content.style.willChange = 'transform';
        content.classList.add('r-anim');
        clearTimeout(animT);
        animT = setTimeout(endSlide, 400);   // one-off fallback if transitionend never comes (hidden tab)
      } else endSlide();
      content.style.transform = 'translate(' + x + 'px,0)';
      shownX = x;
      return screen;
    }
    function endSlide() {
      clearTimeout(animT); animT = 0;
      if (content.style.willChange) content.style.willChange = '';
      content.classList.remove('r-anim');
    }

    /* ── Blocks and text positions ── */
    const blocks = () => content.children;
    function blockEl(b) {
      const kids = content.children;
      const k = kids[b];
      if (k && +k.dataset.b === b) return k;
      return content.querySelector(':scope > [data-b="' + b + '"]');
    }
    /** The top-level block that contains node (or null). */
    function blockOf(node) {
      let n = node && node.nodeType === 3 ? node.parentNode : node;
      while (n && n.parentNode !== content) { if (n === content) return null; n = n.parentNode; }
      return n && n.parentNode === content ? n : null;
    }
    function textNodes(block) {
      const out = []; let acc = 0;
      const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { out.push({ node: n, start: acc, len: n.data.length }); acc += n.data.length; }
      out.total = acc;
      return out;
    }
    /** Character offset of DOM point (node, off) inside block. */
    function offsetOf(block, node, off) {
      try { range.setStart(block, 0); range.setEnd(node, off); return range.toString().length; } catch (_) { return 0; }
    }
    /** DOM point for {b, o}. forEnd prefers the end of a node at a boundary (for range ends). */
    function pointIn(b, o, forEnd) {
      const block = blockEl(b); if (!block) return null;
      const list = textNodes(block);
      if (!list.length) return { node: block, offset: 0, block };
      o = Math.max(0, o | 0);
      for (const t of list) {
        if (forEnd ? o <= t.start + t.len : o < t.start + t.len) return { node: t.node, offset: o - t.start, block };
      }
      const last = list[list.length - 1];
      return { node: last.node, offset: last.len, block };
    }
    /** Client rect of the character at text offset i in node (looks a few chars ahead/back if it has no box). */
    function charRect(node, i) {
      if (node.nodeType === 3) {
        const len = node.data.length;
        for (const k of [0, 1, 2, 3, -1, -2, 4, 5, 6, 8, 12]) {
          const j = i + k; if (j < 0 || j >= len) continue;
          range.setStart(node, j); range.setEnd(node, j + 1);
          const r = range.getClientRects()[0];
          if (r && (r.width || r.height)) return r;
        }
        node = node.parentNode;
      }
      return node && node.getClientRects ? node.getClientRects()[0] || null : null;
    }

    /* ── Which part of the chapter is on screen ── */
    function view() {
      const cr = content.getBoundingClientRect();
      const kr = clip.getBoundingClientRect();
      return { cl: cr.left, ct: cr.top, top: kr.top, bottom: kr.bottom, first: screen * g.cols, last: screen * g.cols + g.cols - 1 };
    }
    function colOf(rect, v) { return Math.floor((rect.left - v.cl + 1) / (g.colW + g.gap)); }
    /** -1 before the visible screen, 0 on it, 1 after it. */
    function cls(rect, v) {
      if (!rect) return null;
      if (g.mode === 'paged') { const c = colOf(rect, v); return c < v.first ? -1 : c > v.last ? 1 : 0; }
      return rect.bottom <= v.top + 2 ? -1 : rect.top >= v.bottom - 2 ? 1 : 0;
    }
    function blockRects(el) { return el.getClientRects(); }
    /** cls of a block's first or last box; blocks without boxes borrow from the next one. */
    function blockCls(i, last, v) {
      const kids = blocks();
      for (let j = i; j < kids.length; j++) {
        const rs = blockRects(kids[j]);
        if (rs.length) return cls(last ? rs[rs.length - 1] : rs[0], v);
      }
      return 1;
    }
    function charCls(list, o, v) {
      let k = 0;
      for (const t of list) { if (o < t.start + t.len) { k = o - t.start; return cls(charRect(t.node, k), v); } }
      return 1;
    }
    /** Binary search: first index in [lo, hi] where pred is true (pred monotonic false→true); hi+1 if none. */
    function bsearch(lo, hi, pred) {
      while (lo <= hi) { const m = (lo + hi) >> 1; if (pred(m)) hi = m - 1; else lo = m + 1; }
      return lo;
    }
    function locOf(block, o) { return { b: +block.dataset.b || 0, o }; }

    /** First visible position on the current screen → {b, o}. Hit-test free (works under the menu bars). */
    function firstVisible() {
      const kids = blocks(); if (!kids.length) return { b: 0, o: 0 };
      const v = view();
      let i = bsearch(0, kids.length - 1, (m) => blockCls(m, true, v) >= 0);
      if (i >= kids.length) i = kids.length - 1;
      const block = kids[i];
      const rs = blockRects(block);
      if (!rs.length || cls(rs[0], v) >= 0) return locOf(block, 0);
      const list = textNodes(block);
      if (!list.length) return locOf(block, 0);
      const o = bsearch(0, list.total - 1, (m) => (charCls(list, m, v) ?? -1) >= 0);
      return locOf(block, Math.min(o, list.total));
    }
    /** Last visible position on the current screen → {b, o}. */
    function lastVisible() {
      const kids = blocks(); if (!kids.length) return { b: 0, o: 0 };
      const v = view();
      let i = bsearch(0, kids.length - 1, (m) => blockCls(m, false, v) > 0) - 1;
      if (i < 0) i = 0;
      const block = kids[i];
      const list = textNodes(block);
      const rs = blockRects(block);
      if (!list.length) return locOf(block, 0);
      if (!rs.length || cls(rs[rs.length - 1], v) <= 0) return locOf(block, list.total);
      const o = bsearch(0, list.total - 1, (m) => (charCls(list, m, v) ?? 1) > 0);
      return locOf(block, Math.max(0, o));
    }
    /** Paged: the screen index that shows {b, o}. Scroll: the y offset (px) of {b, o} inside the content. */
    function screenOf(loc) {
      const p = loc && pointIn(loc.b, loc.o);
      if (!p) return 0;
      const r = p.node.nodeType === 3 ? charRect(p.node, Math.min(p.offset, p.node.data.length - 1)) : charRect(p.node, 0);
      if (!r) return 0;
      const v = view();
      if (g.mode === 'paged') return Math.max(0, Math.min(screens - 1, Math.floor(colOf(r, v) / g.cols)));
      return r.top - v.ct;
    }
    /** {b, o} under a screen point (uses the browser's caret hit-test). */
    function locAt(x, y) {
      let node = null, off = 0;
      if (document.caretPositionFromPoint) { const c = document.caretPositionFromPoint(x, y); if (c) { node = c.offsetNode; off = c.offset; } }
      else if (document.caretRangeFromPoint) { const c = document.caretRangeFromPoint(x, y); if (c) { node = c.startContainer; off = c.startOffset; } }
      if (!node || !content.contains(node)) return null;
      if (node === content) { const k = content.childNodes[off] || content.lastElementChild; return k && k.nodeType === 1 ? locOf(k, 0) : null; }
      const block = blockOf(node); if (!block) return null;
      return locOf(block, offsetOf(block, node, off));
    }
    /** DOM Range for a span {b,o}..{b,o}; end null → collapsed at start. */
    function rangeFor(start, end) {
      const a = start && pointIn(start.b, start.o); if (!a) return null;
      const z = end ? pointIn(end.b, end.o, true) : a; if (!z) return null;
      const r = document.createRange();
      try { r.setStart(a.node, a.offset); r.setEnd(z.node, z.offset); } catch (_) { return null; }
      return r;
    }

    /** Safari ignores break-after:avoid: if a heading ended a column with its text on the next one,
     *  force the heading onto the next column too. Returns how many were fixed (caller re-measures). */
    function fixHeadings() {
      if (g.mode !== 'paged') return 0;
      const v = view(); let fixed = 0;
      for (const h of content.querySelectorAll(':scope > :is(h1,h2,h3,h4)')) {
        const next = h.nextElementSibling; if (!next || h.style.breakBefore) continue;
        const hr = h.getClientRects(), nr = next.getClientRects();
        if (!hr.length || !nr.length) continue;
        const hc = colOf(hr[hr.length - 1], v), nc = colOf(nr[0], v);
        if (nc > hc && hr[0].top - v.top > 40) { h.style.breakBefore = 'column'; fixed++; }
      }
      return fixed;
    }

    return {
      g, setGeometry, measure, go, blockEl, blockOf, pointIn, offsetOf, textNodes, charRect,
      firstVisible, lastVisible, screenOf, locAt, rangeFor, fixHeadings,
      get screen() { return screen; }, get screens() { return screens; }, get columns() { return columns; },
    };
  };
})();
