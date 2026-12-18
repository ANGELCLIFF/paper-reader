/* Paper Reader converter: structure repair on sanitized blocks (worker-side).
 *
 * Used for EPUB/DOCX/Markdown/HTML/FB2 after PRC.Sanitizer, and especially for "PDF-derived" EPUBs
 * (one file per printed page, running headers in the text, inline font sizes instead of headings, OCR text).
 *
 *   PRC.pagesOf(blocks)            group blocks into printed pages (page-break markers or file boundaries)
 *   PRC.dropFurniture(blocks)      running headers/footers and bare page numbers at page edges
 *   PRC.dropContentsPages(blocks)  printed "Contents" pages (lists of links or of titles ending in page numbers)
 *   PRC.sizeHeadings(blocks)       font size → headings (h1–h4), small print → p.small
 *   PRC.ocrRepair(blocks)          one-paragraph-per-page OCR text → paragraphs, chapter headings
 *   PRC.splitByHeadings(book, blocks, opts)  choose the heading level that makes chapters, fill the PRC.Book
 *
 * The rules are generic (no book-specific tuning): the user imports many unknown files.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});
  const esc = (s) => PRC.esc(s);

  const LABEL_RE = /^(chapter|part|book|section|volume|act|kapitel|hoofdstuk|deel|teil|chapitre|partie|cap[ií]tulo|parte|libro|livre)\b/i;
  const NUMWORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth';
  const BARE_LABEL_RE = new RegExp('^(chapter|part|book|section|volume|act)\\s*[:.]?$', 'i');
  PRC.LABEL_RE = LABEL_RE;

  /** Group blocks into pages: a new page starts at a page-break marker or a new source file. */
  PRC.pagesOf = function (blocks) {
    const pages = []; let cur = null, lastFile = -1;
    blocks.forEach((b, i) => {
      if (!cur || b.pb || b.file !== lastFile) { cur = []; pages.push(cur); }
      cur.push(i); lastFile = b.file;
    });
    return pages;
  };

  const furnKey = (t) => t.toLowerCase().replace(/\b[ivxlcdm]+\b/g, '#').replace(/\d+/g, '#').replace(/[\s·•|\-–—_.,:]/g, '');
  const PAGE_NO = /^(page\s*)?([\divxlcdm]{1,6})(\s*(of|\/)\s*\d+)?$/i;

  /** Running headers/footers: short lines at the top/bottom of many pages, and bare page numbers. Marks b.drop. */
  PRC.dropFurniture = function (blocks) {
    const pages = PRC.pagesOf(blocks);
    if (pages.length < 5) return 0;
    const cand = [];
    for (const pg of pages) {
      const edge = new Set([pg[0], pg[1], pg[pg.length - 1], pg[pg.length - 2]].filter((x) => x != null));
      for (const i of edge) { const b = blocks[i]; if (b.text && b.text.length < 160 && b.tag !== 'figure') cand.push(i); }
    }
    const pagesWith = new Map();
    pages.forEach((pg, p) => { for (const i of pg) blocks[i]._page = p; });
    for (const i of cand) { const k = furnKey(blocks[i].text); if (!k) continue; if (!pagesWith.has(k)) pagesWith.set(k, new Set()); pagesWith.get(k).add(blocks[i]._page); }
    const minRepeat = Math.max(3, Math.ceil(pages.length * 0.04));
    let n = 0;
    for (const i of cand) {
      const b = blocks[i], k = furnKey(b.text);
      const repeated = k && pagesWith.get(k).size >= minRepeat && b.text.split(/\s+/).length <= 15 && !/^h[1-3]$/.test(b.tag);
      if (repeated || PAGE_NO.test(b.text.trim())) { b.drop = true; n++; }
    }
    return n;
  };

  /** Printed contents pages in the first 20% of the book: mostly link-only lines or "Title ..... 12" lines. */
  PRC.dropContentsPages = function (blocks) {
    const pages = PRC.pagesOf(blocks);
    const limit = Math.max(3, Math.ceil(pages.length * 0.2));
    const titles = [], linked = new Set(); let dropped = 0, prevWasToc = false;
    for (let p = 0; p < Math.min(limit, pages.length); p++) {
      const bs = pages[p].map((i) => blocks[i]).filter((b) => !b.drop && b.text);
      if (bs.length < 3 && !(bs.length === 2)) { prevWasToc = false; continue; }
      const linkOnly = bs.filter((b) => /^(<[^>]+>)*<a href="#[^"]*">[\s\S]*<\/a>(<\/[^>]+>)*$/.test(b.inner.trim()) && b.inner.split('<a ').length === 2).length;
      const numEnd = bs.filter((b) => /(^|[\s.·…_])([0-9]{1,4}|[ivxlcdm]{1,6})$/i.test(b.text.trim()) && b.text.length < 120).length;
      const hasWord = bs.some((b) => /^(table of )?contents$|^inhoud(sopgave)?$|^inhalt$|^sommaire$|^índice$|^indice$/i.test(b.text.trim()));
      if (hasWord && bs.length === 2) { for (const b of bs) { titles.push(b.text); b.drop = true; b.tocPage = true; } dropped++; prevWasToc = true; continue; }
      if (linkOnly >= bs.length * 0.5 || numEnd >= bs.length * 0.6 || ((hasWord || prevWasToc) && (linkOnly + numEnd) >= bs.length * 0.3)) {
        for (const b of bs) { titles.push(b.text); b.drop = true; b.tocPage = true; for (const m of b.inner.matchAll(/href="#([^"]+)"/g)) linked.add(m[1]); }
        dropped++; prevWasToc = true;
      } else prevWasToc = false;
    }
    return { dropped, titles, linked };
  };

  /** Places a printed contents page linked to are headings, if they look like titles (short, no sentence end). */
  PRC.headingsFromLinks = function (blocks, linked) {
    if (!linked || linked.size < 3) return 0;
    let n = 0;
    for (const b of blocks) {
      if (b.drop || !b.ids || !b.ids.some((id) => linked.has(id))) continue;
      if (b.text && b.text.length <= 80 && !/[.,;!?]$/.test(b.text) && (b.tag === 'p' || /^h\d$/.test(b.tag))) {
        b.tag = 'h2'; b.cls = ''; b.minor = false; b.inner = PRC.plainHeading(b.inner); n++;
      }
    }
    return n;
  };

  /** When the text carries explicit font sizes (PDF-derived EPUBs), rebuild headings from them. */
  PRC.sizeHeadings = function (blocks) {
    const live = blocks.filter((b) => !b.drop && b.text && b.size);
    const explicit = live.filter((b) => b.explicit).reduce((n, b) => n + b.text.length, 0);
    const total = live.reduce((n, b) => n + b.text.length, 0);
    if (!total || explicit < total * 0.5) return { applied: false };
    const w = new Map();
    for (const b of live) if (b.tag === 'p') { const k = Math.round(b.size * 2) / 2; w.set(k, (w.get(k) || 0) + b.text.length); }
    let body = 0, bw = -1; for (const [k, v] of w) if (v > bw) { bw = v; body = k; }
    if (!body) return { applied: false };
    const heads = [];
    for (const b of live) {
      const r = b.size / body;
      const shortLine = b.text.length <= 150 && !/[,;]$/.test(b.text);
      if ((b.tag === 'p' || /^h\d$/.test(b.tag)) && r >= 1.12 && shortLine) { b.tag = 'h2'; b.cls = ''; heads.push(b); }
      else if (/^h\d$/.test(b.tag) && r < 1.12) {
        // a heading tag at body size: keep only if it looks like one (bold, short, no sentence end)
        if (b.text.length <= 100 && !/[.,;]$/.test(b.text)) { b.tag = 'h4'; b.minor = true; b.cls = ''; } else b.tag = 'p';
      } else if (b.tag === 'p' && r <= 0.86 && b.cls !== 'center') b.cls = 'small';
      else if (b.tag === 'p' && b.bold >= 0.9 && b.text.length <= 90 && !/[.!?,;:]$/.test(b.text) && !/^[-–—]/.test(b.text) && r >= 0.97) { b.tag = 'h4'; b.minor = true; b.cls = ''; }
    }
    // cluster heading sizes (±6%) → levels 1..3
    const sizes = [...new Set(heads.map((b) => b.size))].sort((a, b) => b - a);
    const clusters = [];
    for (const z of sizes) if (!clusters.length || clusters[clusters.length - 1] / z > 1.06) clusters.push(z);
    for (const b of heads) {
      let lv = clusters.findIndex((c) => b.size <= c * 1.06 && b.size >= c / 1.06) + 1 || 1;
      b.tag = 'h' + Math.min(3, lv);
    }
    for (const b of live) if (/^h\d$/.test(b.tag)) b.inner = PRC.plainHeading(b.inner.replace(/<br>/g, ' '));
    return { applied: true, body, levels: clusters.length };
  };

  /** Tidy PDF-derived blocks: re-join paragraphs split by a page break, drop unreliable centring,
   *  turn "• item" paragraphs into lists, and drop leftover contents lines (a paragraph that is only a link). */
  PRC.tidyPrintBlocks = function (blocks) {
    const stats = { joined: 0, lists: 0, links: 0 };
    const live = blocks.filter((b) => !b.drop);
    const early = Math.ceil(live.length * 0.2);
    live.forEach((b, i) => {
      if (i < early && b.tag === 'p' && /^<a href="#[^"]*">[^<]*<\/a>$/.test(b.inner.trim()) && b.text.length < 100) { b.drop = true; stats.links++; }
    });
    PRC.pagesOf(blocks).forEach((pg, p) => { for (const i of pg) blocks[i]._page = p; });
    let prev = null;
    for (const b of blocks) {
      if (b.drop) continue;
      if (prev && b._page !== prev._page && prev.tag === 'p' && b.tag === 'p' && prev.cls !== 'small' && b.cls !== 'small' && !TERMINAL.test(prev.text) &&
          (/^[a-zà-ÿ]/.test(b.text) || /[,;–—-]$|\b[a-z]+$/.test(prev.text))) {
        const hy = /[A-Za-zÀ-ÿ]-$/.test(prev.text) && /^[a-zà-ÿ]/.test(b.text);
        prev.inner = hy ? prev.inner.replace(/-\s*$/, '') + b.inner : prev.inner + ' ' + b.inner;
        prev.text = hy ? prev.text.slice(0, -1) + b.text : prev.text + ' ' + b.text;
        prev.ids = (prev.ids || []).concat(b.ids || []); prev.cls = '';
        b.drop = true; stats.joined++;
        continue;
      }
      if (b.tag === 'p' && b.cls === 'center' && b.text.length > 80) b.cls = '';
      prev = b;
    }
    // bullets → lists
    const BUL = /^\s*[•●○◦▪▫■□◆◇►▸‣⁃✓✔→]\s*/;
    let run = null;
    for (const b of blocks) {
      if (b.drop) continue;
      if (b.tag === 'p' && BUL.test(b.text)) {
        const li = '<li>' + b.inner.replace(/^(\s|<[^>]+>)*?[•●○◦▪▫■□◆◇►▸‣⁃✓✔→]\s*/, (m) => m.replace(/[•●○◦▪▫■□◆◇►▸‣⁃✓✔→]\s*/, '')) + '</li>';
        const text = b.text.replace(BUL, '');
        if (run) { run.inner += li; run.text += ' ' + text; run.ids = run.ids.concat(b.ids || []); b.drop = true; }
        else { b.tag = 'ul'; b.cls = ''; b.inner = li; b.text = text; run = b; stats.lists++; }
      } else run = null;
    }
    return stats;
  };

  /* ── OCR repair (one paragraph per printed page) ── */

  /** Detect: many pages, about one paragraph each, long. */
  PRC.isOcrFlow = function (blocks) {
    const pages = PRC.pagesOf(blocks.filter((b) => !b.drop));
    if (pages.length < 10) return false;
    const perPage = PRC.median(pages.map((p) => p.length));
    const chars = PRC.median(pages.map((p) => p.reduce((n, i) => n + (blocks[i].text || '').length, 0)));
    return perPage <= 2 && chars >= 800;
  };

  const TERMINAL = /[.!?:;"”’»)\]…]$/;
  /** Strip words repeated at the start/end of many pages ("www.example.com", running titles), join pages
   *  that end mid-sentence, split inline "CHAPTER 3 Title" markers, and cut giant paragraphs at sentences. */
  PRC.ocrRepair = function (blocks) {
    let paras = blocks.filter((b) => !b.drop && b.tag === 'p' && b.text);
    const stats = { stripped: 0, joined: 0, chapters: 0, split: 0 };
    // 1. repeated leading/trailing word runs
    const edgeRuns = (fromEnd) => {
      const cnt = new Map();
      for (const b of paras) {
        const w = b.text.split(/\s+/);
        for (let n = 1; n <= 4 && n < w.length; n++) {
          const k = (fromEnd ? w.slice(-n) : w.slice(0, n)).join(' ').toLowerCase();
          cnt.set(k, (cnt.get(k) || 0) + 1);
        }
      }
      return [...cnt].filter(([k, c]) => c >= Math.max(5, paras.length * 0.25) && k.length >= 6).map(([k]) => k).sort((a, b) => b.length - a.length);
    };
    for (const fromEnd of [true, false]) {
      const runs = edgeRuns(fromEnd);
      if (!runs.length) continue;
      for (const b of paras) {
        const low = b.text.toLowerCase();
        for (const r of runs) {
          if (fromEnd ? low.endsWith(r) : low.startsWith(r)) {
            b.text = fromEnd ? b.text.slice(0, b.text.length - r.length).trim() : b.text.slice(r.length).trim();
            stats.stripped++; break;
          }
        }
      }
    }
    // OCR reads a capital I as "|" when it stands alone
    for (const b of paras) b.text = b.text.replace(/(^|\s)\|(?=\s+[A-Za-z])/g, '$1I');
    // 2. join pages that end mid-sentence
    const out = [];
    for (const b of paras) {
      const prev = out[out.length - 1];
      if (prev && !TERMINAL.test(prev.text) && b.text) {
        if (/[A-Za-zÀ-ÿ]-$/.test(prev.text) && /^[a-zà-ÿ]/.test(b.text)) prev.text = prev.text.slice(0, -1) + b.text;
        else prev.text += ' ' + b.text;
        stats.joined++;
        continue;
      }
      out.push({ tag: 'p', text: b.text, ids: b.ids || [], cls: '', file: b.file });
    }
    // 3. inline chapter markers: "… end. CHAPTER: 3 The Saint With Two Bodies "Father, if …"
    const MARK = new RegExp('(^|[.!?"”’\'\\s])\\s*((?:CHAPTER|Chapter|PART|Part|BOOK)\\s*[:.]?\\s*(?:[0-9]{1,3}|[IVXLC]{1,7}|' + NUMWORD.toUpperCase() + ')\\b\\s*[:.]?)\\s+', 'g');
    const lastNum = new Map();
    const numOf = (s) => { const m = s.match(/([0-9]+|[IVXLC]+)\s*[:.]?$/); if (!m) return null; return /\d/.test(m[1]) ? +m[1] : romanToInt(m[1]); };
    const res = [];
    for (const b of out) {
      let t = b.text, last = 0, m, pieces = [];
      MARK.lastIndex = 0;
      while ((m = MARK.exec(t))) {
        const at = m.index + m[1].length;
        // mixed-case "Chapter 3" only counts right after a sentence end ("… as in Chapter 3 we saw" is prose)
        const word = m[2].match(/^\S+/)[0].replace(/[:.]$/, '');
        const before = t.slice(0, at).trim().slice(-1);
        if (word !== word.toUpperCase() && before && !/[.!?"”’']/.test(before)) continue;
        const after = t.slice(m.index + m[0].length);
        const title = titleRun(after);
        if (!title) continue;
        // chapter numbers only go up ("CHAPTER 19 Footnotes" after chapter 19 is not a new chapter)
        const lab = word.toLowerCase(), num = numOf(m[2].replace(/[\s:.]+$/, ''));
        if (num != null && lastNum.has(lab) && num <= lastNum.get(lab)) continue;
        if (num != null) lastNum.set(lab, num);
        pieces.push({ tag: 'p', text: t.slice(last, at).trim() });
        pieces.push({ tag: 'h2', text: m[2].replace(/[\s:.|]+$/, '').replace(/\s*[:.]\s*/, ' ') + ': ' + title, label: m[2].replace(/[\s:.|]+$/, '').replace(/\s*[:.]\s*/, ' '), title });
        last = m.index + m[0].length + title.length;
        MARK.lastIndex = last;
        stats.chapters++;
      }
      pieces.push({ tag: 'p', text: t.slice(last).trim() });
      pieces.forEach((p, k) => { if (p.text) res.push({ ...b, ...p, ids: k ? [] : b.ids }); });
    }
    // 4. soft-split very long paragraphs at sentence ends (prefer before an opening quote)
    const final = [];
    for (const b of res) {
      if (b.tag !== 'p' || b.text.length < 1600) { final.push(b); continue; }
      const parts = softSplit(b.text); stats.split += parts.length - 1;
      parts.forEach((t, k) => final.push({ ...b, text: t, ids: k ? [] : b.ids }));
    }
    const blocksOut = final.map((b) => (/^h/.test(b.tag)
      ? { tag: b.tag, inner: `<span class="label">${esc(PRC.titleCase(b.label))}</span><br>${esc(b.title)}`, text: PRC.titleCase(b.label) + ': ' + b.title, tocTitle: PRC.titleCase(b.label) + ': ' + b.title, ids: b.ids, cls: '' }
      : { tag: 'p', inner: esc(b.text), text: b.text, ids: b.ids, cls: '' }));
    return { blocks: blocksOut, stats };
  };

  /** "My Parents and Early Life The characteristic features…" → "My Parents and Early Life". */
  function titleRun(s) {
    const SMALL = /^(a|an|and|as|at|but|by|for|from|in|into|of|on|or|the|to|with|vs\.?|de|la|le|van|von)$/i;
    const words = s.split(/\s+/); const out = [];
    const ws = words.slice(0, 16);
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k];
      if (/\.(com|org|net)\b|^www\./i.test(w)) break;
      if (/^[“"‘'(]/.test(w)) {
        // a quoted name inside the title ('A "Perfume Saint" Displays…') is fine; a quote opening dialogue is not
        const close = ws.slice(k, k + 3).findIndex((x, j) => (j || x.length > 2) && /[”"’')]$/.test(x));
        if (!out.length || close < 0 || /[,.!?;]/.test(ws.slice(k, k + close + 1).join(' ').replace(/[”"’')]$/, '')) || !/^[“"‘'(][A-Z]/.test(w)) break;
      }
      if (/^[“"‘'(]?[A-Z0-9]/.test(w) || (SMALL.test(w) && out.length)) out.push(w); else break;
      if (/[.!?]$/.test(w)) break;
    }
    // the last capitalised word usually starts the first sentence ("… Early Life The characteristic")
    if (out.length > 1 && out.length < words.length && /^[a-z]/.test(words[out.length] || '') && !/[.!?:]$/.test(out[out.length - 1])) out.pop();
    while (out.length && SMALL.test(out[out.length - 1])) out.pop();
    const t = out.join(' ').replace(/[,;:]$/, '');
    return t.length >= 3 && t.length <= 100 ? t : '';
  }

  function romanToInt(r) {
    const v = { I: 1, V: 5, X: 10, L: 50, C: 100 }; let n = 0;
    for (let i = 0; i < r.length; i++) { const a = v[r[i]], b = v[r[i + 1]] || 0; n += a < b ? -a : a; }
    return n;
  }
  PRC.softSplit = softSplit;
  function softSplit(text) {
    const parts = []; let rest = text;
    while (rest.length > 1400) {
      const window = rest.slice(500, 1200);
      const re = /[.!?]["”’']?\s+(?=["“‘']?[A-Z])/g; let m, best = -1, bestQuote = -1;
      while ((m = re.exec(window))) { const at = 500 + m.index + m[0].length; best = at; if (/["“‘']/.test(rest[at])) bestQuote = at; }
      const cut = bestQuote > 0 ? bestQuote : best;
      if (cut < 0) break;
      parts.push(rest.slice(0, cut).trim()); rest = rest.slice(cut);
    }
    parts.push(rest.trim());
    return parts.filter(Boolean);
  }

  /* ── chapters from headings ── */

  /**
   * Fill a PRC.Book from blocks, starting chapters at headings.
   *   opts.starts: optional [{ i, title, level }] explicit chapter starts (e.g. from an EPUB nav)
   *   opts.title: book title (for the opening chapter's name)
   *   opts.minAvg: chapters at a deeper level must average at least this many chars (default 3000)
   */
  PRC.splitByHeadings = function (book, blocks, opts = {}) {
    const live = blocks.filter((b) => !b.drop);
    const total = live.reduce((n, b) => n + b.text.length, 0);
    const heads = live.map((b, i) => ({ b, i, lv: /^h[1-4]$/.test(b.tag) ? +b.tag[1] : 0 })).filter((x) => x.lv && x.b.text);
    const count = (lv) => heads.filter((h) => h.lv === lv).length;
    // top level: the first level with ≥2 headings (a single h1 at the start is the book title)
    let top = 0;
    for (let lv = 1; lv <= 4; lv++) if (count(lv) >= 2) { top = lv; break; }
    let split = top;
    if (top) {
      for (let lv = top + 1; lv <= 3; lv++) {
        const c = heads.filter((h) => h.lv <= lv).length;
        if (total / heads.filter((h) => h.lv <= split).length > 40000 && c >= 2 && total / c >= (opts.minAvg || 3000)) split = lv;
      }
    }
    let starts = [];
    if (opts.starts && opts.starts.length) starts = opts.starts.slice();
    else if (split) starts = heads.filter((h) => h.lv <= split && !h.b.minor).map((h) => ({ i: h.i, title: h.b.tocTitle || h.b.text, level: h.lv - top + 1 }));
    starts.sort((a, b) => a.i - b.i);
    // bare labels ("PART", "CHAPTER") get numbered: "Part 1", "Part 2"…
    const seen = new Map();
    for (const s of starts) {
      const m = s.title.trim().match(BARE_LABEL_RE);
      if (m) { const k = m[1].toLowerCase(); seen.set(k, (seen.get(k) || 0) + 1); s.title = PRC.titleCase(m[1].toUpperCase()) + ' ' + seen.get(k); }
    }
    const startAt = new Map(starts.map((s) => [s.i, s]));
    const tocLevelOf = (lv) => (top ? lv - top + 1 : lv);
    let opened = false;
    for (let i = 0; i < live.length; i++) {
      const b = live[i];
      const s = startAt.get(i);
      if (b.tag === 'p' && b.text.length > 12000 && b.inner.indexOf('<') < 0) {     // giant run-on text: cut at sentences
        const parts = softSplit(b.text);
        if (s) book.chapter(s.title, Math.max(1, Math.min(3, s.level || 1)));
        else if (!opened) book.chapter(opts.frontTitle || opts.title || '', opts.frontTitle ? 1 : null);
        opened = true;
        parts.forEach((t, k) => book.add(`<p>${esc(t)}</p>`, t.length, k ? null : b.ids && b.ids[0]));
        continue;
      }
      if (s) { book.chapter(s.title, Math.max(1, Math.min(3, s.level || 1))); opened = true; }
      else if (!opened) {
        // front matter before the first heading: its own chapter, unless it is tiny (then it joins chapter 1)
        const firstStart = starts.length ? starts[0].i : live.length;
        const frontChars = live.slice(0, firstStart).reduce((n, x) => n + x.text.length, 0);
        const hasFig = live.slice(0, firstStart).some((x) => x.tag === 'figure');
        if (frontChars >= 300 || hasFig || !starts.length) book.chapter(opts.frontTitle || opts.title || '', opts.frontTitle ? 1 : null);
        else if (starts.length) { book.chapter(starts[0].title, starts[0].level || 1); startAt.delete(starts[0].i); }
        opened = true;
      }
      // sub-headings inside a chapter get TOC entries too (up to 3 levels)
      const lv = /^h[1-4]$/.test(b.tag) ? +b.tag[1] : 0;
      if (lv && !s && !b.minor && b.text && top && lv <= Math.min(top + 2, 3) && b.text.length <= 120) book.toc(b.tocTitle || b.text, tocLevelOf(lv));
      book.add(PRC.blockHtml(b), b.text.length, b.ids && b.ids[0]);
      if (b.ids && b.ids.length > 1 && opts.aliases) for (const x of b.ids.slice(1)) opts.aliases.set(x, b.ids[0]);
    }
    return { top, split, starts: starts.length };
  };
})(typeof self !== 'undefined' ? self : globalThis);
