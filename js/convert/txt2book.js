/* Paper Reader converter: plain text → book (worker-side).
 *
 *   PRC.decodeText(bytes) → { text, encoding }   BOM → UTF-16 (by NULs) → strict UTF-8 → windows-1252
 *   PRC.txtToBook(bytes, { fileName, onProgress })
 *
 * Steps: decode → strip Project Gutenberg header/licence → pick the paragraph style from line-length
 * statistics (hard-wrapped with blank lines / with indents / one line per paragraph) → find chapter
 * headings (keyword "Chapter/Part/…" → numbers/roman numerals → ALL-CAPS lines; the strongest rule that
 * gives ≥2 chapters wins) → fold tiny early chapters (a printed contents list) into the front matter →
 * "* * *" becomes a scene break. Text with no structure is cut into ~30k-character parts.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});
  const esc = (s) => PRC.esc(s);

  PRC.decodeText = function (bytes) {
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
    let nulEven = 0, nulOdd = 0; const n = Math.min(bytes.length, 4000);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) (i & 1 ? nulOdd++ : nulEven++);
    if (nulOdd > n * 0.3) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le' };
    if (nulEven > n * 0.3) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16be' };
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }; }
    catch (e) { return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' }; }
  };

  /** Project Gutenberg: keep what is between the START and END markers; read Title:/Author: from the header. */
  function gutenberg(text) {
    const meta = {};
    const head = text.slice(0, 6000);
    const t = head.match(/^\s*Title:\s*(.+(?:\n[ \t]+.+)*)/m), a = head.match(/^\s*Author:\s*(.+)/m), l = head.match(/^\s*Language:\s*(.+)/m);
    if (t) meta.title = PRC.clean(t[1]); if (a) meta.author = PRC.clean(a[1]); if (l) meta.lang = l[1].trim();
    const s = text.search(/^\s*\*{3}\s*START OF (THE|THIS) PROJECT GUTENBERG.*$/im);
    if (s >= 0) { const nl = text.indexOf('\n', s + 5); text = text.slice(nl + 1); }
    const e = text.search(/^\s*\*{3}\s*END OF (THE|THIS) PROJECT GUTENBERG.*$/im);
    if (e >= 0) text = text.slice(0, e);
    else { const e2 = text.search(/^\s*End of (the )?Project Gutenberg/im); if (e2 >= 0) text = text.slice(0, e2); }
    return { text, meta, isPG: s >= 0 };
  }

  function paragraphs(text) {
    text = text.replace(/\r\n?/g, '\n').replace(/\u00AD/g, '').replace(/[ \t]+$/gm, '').replace(/\f/g, '\n\n');
    const lines = text.split('\n');
    const ne = lines.filter((l) => l.trim()).map((l) => l.length).sort((a, b) => a - b);
    const p90 = ne[Math.floor(ne.length * 0.9)] || 0;
    const blankRatio = lines.filter((l) => !l.trim()).length / Math.max(1, lines.length);
    const hardWrapped = p90 > 0 && p90 < 100 && ne.filter((x) => x >= p90 * 0.75).length > ne.length * 0.45;
    const mode = hardWrapped ? (blankRatio > 0.05 ? 'wrapped+blank' : 'wrapped+indent') : 'line-per-para';
    const out = []; let cur = [];
    const flush = () => { if (cur.length) out.push(cur.join(' ').replace(/\s+/g, ' ').trim()); cur = []; };
    for (const l of lines) {
      if (!l.trim()) { flush(); out.push(''); continue; }                 // blank markers help heading detection
      if (mode === 'line-per-para') { flush(); cur.push(l.trim()); flush(); continue; }
      if (mode === 'wrapped+indent' && /^\s{2,}|^\t/.test(l)) flush();
      const prev = cur.length ? cur[cur.length - 1] : '';
      if (prev && /[A-Za-zÀ-ÿ]-$/.test(prev) && /^[a-zà-ÿ]/.test(l.trim())) { cur[cur.length - 1] = prev.slice(0, -1) + l.trim(); continue; }
      cur.push(l.trim());
      if (mode === 'wrapped+indent' && l.trim().length < p90 * 0.6 && /[.!?:"”’)]$/.test(l.trim())) flush();
    }
    flush();
    return { paras: out, mode };
  }

  const KW = /^(chapter|chap\.|part|book|volume|vol\.|section|act|scene|canto|letter|prologue|epilogue|preface|introduction|foreword|afterword|appendix|interlude|conclusion|hoofdstuk|deel|kapitel|teil|chapitre|cap[ií]tulo)\b[\s.:\-–—]*([0-9]+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty[\w-]*|thirty[\w-]*|forty[\w-]*|fifty[\w-]*|the \w+)?\b.{0,70}$/i;
  const NUM = /^([0-9]{1,3}|[IVXLC]{1,7})\.?$/;
  const NUMTITLE = /^([0-9]{1,3}|[IVXLC]{1,7})[.:)]\s+\S.{0,70}$/;
  const SCENE = /^\s*([*•·#~]\s*){1,5}$|^\s*[-–—_=]{3,}\s*$/;

  function classify(paras) {
    const isBlank = (i) => i < 0 || i >= paras.length || paras[i] === '';
    const res = [];
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i]; if (p === '') continue;
      const standalone = isBlank(i - 1) && p.length <= 80 && !/[,;]$/.test(p);
      let kind = 'p', rule = null;
      if (SCENE.test(p)) kind = 'hr';
      else if (standalone && KW.test(p) && !/[.!?]["”’]?$/.test(p.replace(/^\S+\s+\S+[.:]/, ''))) { kind = 'h'; rule = 'keyword'; }
      else if (standalone && NUMTITLE.test(p) && isBlank(i + 1)) { kind = 'h'; rule = 'number'; }
      else if (standalone && NUM.test(p) && (isBlank(i + 1) || (paras[i + 1].length <= 100 && !/[.!?,;]$/.test(paras[i + 1]) && isBlank(i + 2)))) { kind = 'h'; rule = 'number'; }
      else if (standalone && isBlank(i + 1) && p.length <= 60 && /[A-Z]{2}/.test(p) && p === p.toUpperCase() && !/[.!?]$/.test(p)) { kind = 'h'; rule = 'caps'; }
      res.push({ kind, rule, text: p });
    }
    // "CHAPTER 1" followed by a short title line → one heading
    for (let i = 0; i < res.length - 1; i++) {
      const a = res[i], b = res[i + 1];
      if (a.kind === 'h' && (a.rule === 'keyword' || a.rule === 'number') && /^\S+(\s+\S+)?[.:]?$/.test(a.text) && b.text.length <= 70 && !/[.!?,;]$/.test(b.text) && b.kind !== 'hr') {
        a.label = PRC.niceTitle(a.text.replace(/[.:]$/, '')); a.title = b.text; b.kind = 'drop';
      }
    }
    return res;
  }

  PRC.txtToBook = async function (bytes, opts = {}) {
    const dec = PRC.decodeText(bytes);
    const g = gutenberg(dec.text.replace(/^\uFEFF/, ''));
    const { paras, mode } = paragraphs(g.text);
    if (!paras.some((p) => p)) PRC.fail('empty', 'This text file is empty.');
    const blocks = classify(paras);
    const count = (r) => blocks.filter((b) => b.kind === 'h' && b.rule === r).length;
    const rule = ['keyword', 'number', 'caps'].find((r) => count(r) >= 2) || null;

    // chapters as lists of blocks first (so tiny early ones can be folded back)
    const chs = []; let cur = null;
    const start = (title, head) => { cur = { title, head, items: [], chars: 0 }; chs.push(cur); };
    start('', null);
    for (const b of blocks) {
      if (b.kind === 'drop') continue;
      if (b.kind === 'h' && b.rule === rule) { start(b.title ? `${b.label}: ${b.title}` : b.text, b); continue; }
      cur.items.push(b); cur.chars += b.text.length;
    }
    const total = chs.reduce((n, c) => n + c.chars, 0);
    for (let i = 1; i < chs.length; i++) {               // printed contents → tiny "chapters" early on
      let seen = 0; for (let j = 0; j < i; j++) seen += chs[j].chars;
      if (chs[i].chars < 200 && seen < total * 0.1 && i < chs.length - 1) {
        chs[i - 1].items.push({ kind: 'p', text: chs[i].title }, ...chs[i].items); chs[i - 1].chars += chs[i].chars; chs.splice(i, 1); i--;
      }
    }
    const meta = PRC.pickMeta(g.meta.title, g.meta.author, opts.fileName);
    if (g.meta.title) meta.titleSource = 'content';
    const book = new PRC.Book();
    const headHtml = (h) => (h.title ? `<h2><span class="label">${esc(h.label)}</span><br>${esc(h.title)}</h2>` : `<h2>${esc(h.text)}</h2>`);
    const itemHtml = (b) => (b.kind === 'hr' ? '<hr class="scene">' : b.kind === 'h' ? `<h3>${esc(b.text)}</h3>` : `<p>${esc(b.text)}</p>`);
    if (!rule && chs.length === 1 && chs[0].chars > 39000) {
      // no structure: parts of ~30k characters
      let k = 1, n = 0;
      book.chapter('Part 1', 1);
      for (const b of chs[0].items) {
        if (n > 30000 && b.kind === 'p') { book.chapter('Part ' + ++k, 1); n = 0; }
        book.add(itemHtml(b), b.text.length); n += b.text.length;
      }
    } else {
      chs.forEach((c, i) => {
        if (!c.head && !c.items.length) return;
        if (!c.head) book.chapter(i === 0 && chs.length > 1 ? meta.title : meta.title, 1);
        else book.chapter(c.title, 1);
        if (c.head) book.add(headHtml(c.head), c.title.length);
        for (const b of c.items) book.add(itemHtml(b), b.kind === 'hr' ? 0 : b.text.length);
      });
    }
    const built = book.finish();
    meta.lang = PRC.normLang(g.meta.lang) || PRC.guessLang(paras.slice(0, 400).join(' '));
    const warnings = [];
    if (!rule) warnings.push('no-toc');
    return { meta, toc: built.toc, chapters: built.chapters, images: [], coverKey: null, thumb: null, warnings, anchors: built.anchors, debug: { encoding: dec.encoding, paragraphMode: mode, chapterRule: rule || 'chunked', gutenberg: g.isPG } };
  };
})(typeof self !== 'undefined' ? self : globalThis);
