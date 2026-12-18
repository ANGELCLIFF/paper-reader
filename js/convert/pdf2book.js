/* Paper Reader converter: PDF → reflowable book (worker-side). Needs pdf.js 3.11 (pdfjsLib) loaded in the worker.
 *
 *   PRC.pdfToBook(bytes, { fileName, onProgress }) → { meta, toc, chapters, images, coverKey, thumb, warnings }
 *
 * Pipeline: extract (text items + fonts + image boxes per page, internal links on early pages) → lines
 * (baseline clustering, column split, letter-spacing collapse, superscripts) → page furniture removal
 * (repetition + page-number offset) → printed contents pages dropped (numbers at line ends, or many
 * internal links) → body statistics → classify (heading / small / list / centred) → paragraphs (gap,
 * indent, "next word would have fit", hyphen, page continuation) → dehyphenation with the document as
 * dictionary → split-capitals repair → footnotes → chapters (outline → headings) → PRC.Book.
 * Images: image-only pages and large embedded pictures are cut out of a page render (OffscreenCanvas).
 * All rules are generic; nothing is tuned to a particular book.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});

  const LIGATURES = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st' };
  const BULLET_RE = /^\s*([•●○◦▪▫■□◆◇►▸‣⁃✓✔→·\u2022\u25E6\u2043\u2219]|[-–—*](?=\s)|\(?\d{1,3}[.)](?=\s)|\(?[a-z][.)](?=\s))\s*/;
  const TERMINAL_RE = /[.!?:;"”’»)\]…]$/;
  const CHAPTER_LABEL_RE = /^(chapter|part|book|section|volume|act|kapitel|hoofdstuk|deel|teil)\b[\s:.\-–—]*([0-9]+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty[\w-]*)?\.?$/i;

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const median = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
  function mode(values, weights, step) {
    const m = new Map();
    values.forEach((v, i) => { const k = Math.round(v / step) * step; m.set(k, (m.get(k) || 0) + (weights ? weights[i] : 1)); });
    let best = null, bw = -1; for (const [k, w] of m) if (w > bw) { bw = w; best = k; }
    return best;
  }
  const normText = s => s.replace(/[\uFB00-\uFB06]/g, c => LIGATURES[c]).replace(/\u00AD/g, '').replace(/[\u0000-\u0008\u000B-\u001F\uFFFD]/g, '').replace(/\u00A0|\u2002|\u2003|\u2009|\t/g, ' ');

  // ---------- 1. extraction ----------
  // Font style from the real font name ("Minion-BoldIt", "Arial,BoldItalic", "FuturaPT-Heavy", "Georgia-Italic").
  const BOLD_RE = /bold|black|heavy|semibold|demibold|extrabold|ultrabold|[-,_ ](?:bd|sb|smbd|blk|hv)(?=it|$|[-,_ ])|w[6-9]$/i;
  const ITALIC_RE = /italic|oblique|slant|kursiv|inclined/i;
  const fontStyle = (name) => ({ bold: BOLD_RE.test(name), italic: ITALIC_RE.test(name) || /(?:^|[-,_ ]|[a-z])It$/.test(name) });

  // Images and vector drawings painted on the page, as boxes in viewport coordinates.
  const PAINT = (OPS) => new Set([OPS.fill, OPS.eoFill, OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].filter((x) => x != null));
  function scanImages(opList, OPS, vpT, Util) {
    const out = [], paths = []; let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
    const { fnArray, argsArray } = opList;
    const paint = PAINT(OPS);
    const box = (m, x0, y0, x1, y1) => {
      const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    };
    let lastPath = null;
    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i], a = argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || ctm;
      else if (fn === OPS.transform) ctm = Util.transform(ctm, a);
      else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = Util.transform(ctm, a[0]); }
      else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintJpegXObject || fn === OPS.paintImageMaskXObject) {
        out.push(box(Util.transform(vpT, ctm), 0, 0, 1, 1));
      } else if (fn === OPS.constructPath) {
        const mm = a && a[2];                                   // [minX, maxX, minY, maxY] in user space
        lastPath = mm && mm.length === 4 && isFinite(mm[0]) ? box(Util.transform(vpT, ctm), mm[0], mm[2], mm[1], mm[3]) : null;
      } else if (paint.has(fn)) { if (lastPath) paths.push(lastPath); lastPath = null; }
      else if (fn === OPS.endPath) lastPath = null;              // clipping paths are not painted
    }
    return { images: out, paths };
  }

  // Vector illustrations: painted paths that touch each other, merged into regions.
  function drawingRegions(paths, vp) {
    const area = vp.width * vp.height;
    const ps = paths.map((b) => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(vp.width, b.x1), y1: Math.min(vp.height, b.y1), n: 1 }))
      .filter((b) => b.x1 > b.x0 && b.y1 > b.y0 && (b.x1 - b.x0) * (b.y1 - b.y0) < area * 0.6 && !((b.y1 - b.y0) < 3 && (b.x1 - b.x0) > 30) && !((b.x1 - b.x0) < 3 && (b.y1 - b.y0) > 30));
    if (ps.length < 2 || ps.length > 3000) return [];
    const regs = [];
    for (const b of ps) {
      let r = { ...b };
      for (let k = regs.length - 1; k >= 0; k--) {
        const q = regs[k];
        if (q.x0 - 4 <= r.x1 && r.x0 - 4 <= q.x1 && q.y0 - 4 <= r.y1 && r.y0 - 4 <= q.y1) {
          r = { x0: Math.min(r.x0, q.x0), y0: Math.min(r.y0, q.y0), x1: Math.max(r.x1, q.x1), y1: Math.max(r.y1, q.y1), n: r.n + q.n };
          regs.splice(k, 1);
        }
      }
      regs.push(r);
    }
    return regs.filter((r) => r.n >= 2 && (r.x1 - r.x0) * (r.y1 - r.y0) > area * 0.04 && (r.x1 - r.x0) > 40 && (r.y1 - r.y0) > 40);
  }

  async function extractPage(doc, n, pdfjsLib, wantLinks) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const opList = await page.getOperatorList();           // also loads fonts into commonObjs (real names)
    const tc = await page.getTextContent();
    const Util = pdfjsLib.Util;
    const items = [];
    for (const it of tc.items) {
      if (!it.str) continue;
      const t = Util.transform(vp.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (size < 1) continue;
      if (Math.abs(t[1]) > 0.1 * size) continue;          // rotated / vertical text (spines, watermarks)
      let fname = '';
      try { const f = page.commonObjs.get(it.fontName); fname = (f && f.name) || ''; } catch (e) { /* not loaded */ }
      fname = fname.replace(/^[A-Z]{6}\+/, '');
      const fs = fontStyle(fname);
      const m = it.transform, skew = m[3] ? m[2] / m[3] : 0;   // synthetic italic: slanted text matrix
      const str = normText(it.str);
      items.push({ str, x: t[4], y: t[5], w: it.width * (vp.scale || 1), size, font: fname || (tc.styles[it.fontName] || {}).fontFamily || '',
        bold: fs.bold, italic: fs.italic || (skew > 0.12 && skew < 1) });
    }
    const area = vp.width * vp.height, minImg = area * 0.02;
    const sc = scanImages(opList, pdfjsLib.OPS, vp.transform, Util);
    const clip = (b) => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(vp.width, b.x1), y1: Math.min(vp.height, b.y1) });
    const images = sc.images.map(clip).filter(b => (b.x1 - b.x0) * (b.y1 - b.y0) > minImg);
    // text painted on a picture or a drawing (labels, scrambled glyphs of an illustration) belongs to the picture,
    // unless the "picture" is a background behind real paragraphs (then it isn't an illustration)
    const pics = images.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) < area * 0.6).map((b) => ({ ...b, vector: false }))
      .concat(drawingRegions(sc.paths, vp).map((b) => ({ ...b, vector: true })));
    let dropped = 0;
    const bodyish = (it) => it.size >= 9 && it.str.length > 25;
    for (const b of pics) {
      const inside = items.filter((it) => { const cx = it.x + it.w / 2, cy = it.y - it.size / 3; return cx > b.x0 && cx < b.x1 && cy > b.y0 && cy < b.y1; });
      if (!inside.length) { b.ok = !b.vector; continue; }
      const chars = inside.reduce((s, it) => s + it.str.length, 0);
      const para = inside.filter(bodyish).reduce((s, it) => s + it.str.length, 0);
      if (chars > 400 || para > chars * 0.5) continue;         // real text on a tinted box: keep text, no picture
      b.ok = true;
      for (const it of inside) it.drop = true;
      dropped += inside.length;
      b.text = inside.map((it) => it.str).join(' ').slice(0, 80);
    }
    for (const b of pics) if (b.vector && b.ok && !images.some((im) => im.x0 <= b.x0 + 2 && im.x1 >= b.x1 - 2 && im.y0 <= b.y0 + 2 && im.y1 >= b.y1 - 2)) images.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, vector: true });
    // internal links (only looked at on early pages: they reveal printed contents pages)
    const links = [];
    if (wantLinks) {
      try {
        for (const a of await page.getAnnotations({ intent: 'display' })) {
          if (a.subtype !== 'Link' || !a.dest || !a.rect) continue;
          links.push({ x0: a.rect[0], x1: a.rect[2], y0: vp.height - a.rect[3], y1: vp.height - a.rect[1], dest: a.dest });
        }
      } catch (e) { /* no annotations */ }
    }
    page.cleanup();
    return { n, width: vp.width, height: vp.height, items: dropped ? items.filter((it) => !it.drop) : items, images, links, picText: dropped,
      picTexts: dropped ? pics.filter((b) => b.ok && b.text).map((b) => (b.vector ? 'v ' : 'i ') + b.text) : null };
  }

  // ---------- 2. lines ----------
  function collapseLetterSpacing(text) {
    const toks = text.trim().split(/ +/);
    if (toks.length < 5) return text;
    const singles = toks.filter(t => t.length === 1).length;
    if (singles / toks.length < 0.6) return text;
    return text.split(/ {2,}/).map(w => (/^(\S )+\S$/.test(w) ? w.replace(/ /g, '') : w)).join(' ');
  }

  function buildLines(pg) {
    const its = pg.items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    for (const it of its) {
      let row = null;
      for (let k = rows.length - 1; k >= 0 && k >= rows.length - 3; k--) {
        const r = rows[k];
        const tol = 0.45 * Math.max(Math.min(r.size, it.size), 1);
        // superscripts sit higher but overlap vertically with the row
        if (Math.abs(r.y - it.y) < tol || (it.size < 0.8 * r.size && it.y < r.y && r.y - it.y < 0.7 * r.size) ||
            (r.size < 0.8 * it.size && r.y < it.y && it.y - r.y < 0.7 * it.size && r.items.every((x) => x.str.trim().length <= 6))) { row = r; break; }
      }
      if (!row) { row = { y: it.y, size: it.size, items: [] }; rows.push(row); }
      row.items.push(it);
      if (it.size > row.size) { row.size = it.size; row.y = it.y; }
    }
    const lines = [];
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      // split a row into segments at large gaps (columns / tab stops)
      let seg = [];
      const flush = () => { if (seg.length) lines.push(makeLine(seg, pg.n)); seg = []; };
      let lastX1 = -1e9;
      for (const it of r.items) {
        const sz = Math.max(it.size, r.size * 0.8);
        if (seg.length && it.x - lastX1 > 3.0 * sz && it.str.trim()) flush();
        seg.push(it); lastX1 = Math.max(lastX1, it.x + it.w);
      }
      flush();
    }
    return lines.filter(l => l.text.trim());
  }

  function domFont(items) { const m = new Map(); for (const i of items) m.set(i.font, (m.get(i.font) || 0) + i.str.length); let f = '', w = -1; for (const [k, v] of m) if (v > w) { w = v; f = k; } return f; }
  function makeLine(items, pageN) {
    // dominant size by chars
    const sz = mode(items.map(i => i.size), items.map(i => i.str.length), 0.25);
    const base = items.filter(i => Math.abs(i.size - sz) < 0.5).map(i => i.y);
    const y = base.length ? median(base) : items[0].y;
    let text = '', html = '', prevEnd = null, boldChars = 0, italChars = 0, nChars = 0;
    let sawSpace = false;
    const hasRealSpaces = items.some(i => /\s/.test(i.str));
    const spaceTh = hasRealSpaces ? 0.3 : 0.12;
    const pieces = [];   // styled runs; turned into <strong>/<em> once the body font is known (styleLines)
    for (const it of items) {
      if (!it.str.trim()) { sawSpace = true; continue; }
      const isSup = it.size < 0.8 * sz && y - it.y > 0.2 * sz && /^[\d*†‡§a-z,\-–]+$/i.test(it.str.trim());
      let sep = '';
      if (prevEnd !== null) {
        const gap = it.x - prevEnd;
        if (gap > 0.45 * sz && !/\s$/.test(text) && !/^\s/.test(it.str)) { text += '  '; sep = ' '; }
        else if ((gap > spaceTh * sz || sawSpace) && !/\s$/.test(text) && !/^\s/.test(it.str)) { text += ' '; sep = ' '; }
      }
      sawSpace = false;
      text += it.str;
      const piece = esc(it.str);
      html += sep + (isSup ? '<sup>' + piece.trim() + '</sup>' : piece);
      pieces.push({ sep, h: isSup ? piece.trim() : piece, sup: isSup, b: it.bold, i: it.italic, n: it.str.replace(/\s/g, '').length });
      prevEnd = it.x + it.w;
      const c = it.str.replace(/\s/g, '').length; nChars += c;
      if (it.bold) boldChars += c; if (it.italic) italChars += c;
    }
    let t = collapseLetterSpacing(text), flat = false;
    if (t !== text) { html = esc(t); flat = true; }
    t = t.replace(/ {2,}/g, ' '); html = html.replace(/ {2,}/g, ' ');
    const vis = items.filter(i => i.str.trim()).length ? items.filter(i => i.str.trim()) : items;
    const x0 = Math.min(...vis.map(i => i.x)), x1 = Math.max(...vis.map(i => i.x + i.w));
    return { page: pageN, x0, x1, y, size: sz, text: t.trim(), html: html.trim(), bold: boldChars > 0.8 * nChars, italic: italChars > 0.8 * nChars,
      boldShare: nChars ? boldChars / nChars : 0, italShare: nChars ? italChars / nChars : 0, nChars, pieces: flat ? null : pieces, font: domFont(vis) };
  }

  // Inline bold/italic, relative to the body text: a book set entirely in a "Bold" font gets no <strong>.
  const PUNCT_ONLY = /^[\s.,;:!?'"“”‘’()\[\]…\-–—*]+$/;
  function styleLines(pages, st) {
    let n = 0, b = 0, i = 0;
    for (const p of pages) for (const l of p.lines) if (Math.abs(l.size - st.bodySize) < 0.6) { n += l.nChars; b += l.boldShare * l.nChars; i += l.italShare * l.nChars; }
    const bodyBold = n > 0 && b / n > 0.5, bodyItalic = n > 0 && i / n > 0.5;
    let strong = 0, em = 0;
    for (const p of pages) for (const l of p.lines) {
      l.bold = l.bold && !bodyBold; l.italic = l.italic && !bodyItalic;
      if (!l.pieces) continue;
      let h = '', sb = false, si = false;
      const open = (wb, wi) => {                                     // close what is open, open what is needed
        if (sb === wb && si === wi) return '';
        const o = (si ? '</em>' : '') + (sb ? '</strong>' : '') + (wb ? '<strong>' : '') + (wi ? '<em>' : '');
        if (wb && !sb) strong++; if (wi && !si) em++;
        sb = wb; si = wi; return o;
      };
      for (const pc of l.pieces) {
        const wb = pc.sup || PUNCT_ONLY.test(pc.h) ? sb : pc.b && !bodyBold, wi = pc.sup || PUNCT_ONLY.test(pc.h) ? si : pc.i && !bodyItalic;
        const tag = open(wb, wi);
        // a space goes outside the tags: "word <em>next</em>", not "word<em> next</em>"
        h += tag && /^<\//.test(tag) ? tag + pc.sep : pc.sep + tag;
        h += pc.sup ? '<sup>' + pc.h + '</sup>' : pc.h;
      }
      h += open(false, false);
      l.html = tidyStyles(h.replace(/ {2,}/g, ' ')).trim();
      l.pieces = null;
    }
    return { bodyBold, bodyItalic, strong, em };
  }
  /** Join two HTML fragments; a style run that ends one and starts the next continues ("</em> <em>" → " "). */
  function joinHtml(a, sep, b) {
    const m1 = a.match(/((?:<\/(?:em|strong)>)+)$/), m2 = b.match(/^((?:<(?:strong|em)>)+)/);
    if (m1 && m2 && m1[1] === m2[1].replace(/<(\w+)>/g, '</$1>').split(/(?=<)/).reverse().join('')) return a.slice(0, -m1[1].length) + sep + b.slice(m2[1].length);
    return a + sep + b;
  }
  /** Remove the first n characters of visible text from an HTML fragment (tags are kept), then leading spaces. */
  function stripLead(html, n) {
    let i = 0, out = '', left = n;
    while (i < html.length && left > 0) {
      if (html[i] === '<') { const e = html.indexOf('>', i); if (e < 0) break; out += html.slice(i, e + 1); i = e + 1; continue; }
      if (html[i] === '&') { const e = html.indexOf(';', i); i = (e > 0 && e - i < 10 ? e : i) + 1; left--; continue; }
      i++; left--;
    }
    return (out + html.slice(i).replace(/^\s+/, '')).replace(/<(em|strong|sup)>(\s*)<\/\1>/g, '$2').replace(/^\s+/, '');
  }
  /** Tidy inline styles: merge adjacent runs, no tags around spaces only. */
  function tidyStyles(h) {
    h = h.replace(/(<sup>[^<]*-)<\/sup>((?:<\/(?:em|strong)>)*)\s*<sup>/g, '$2$1');      // "12-" + "6" → one note mark
    for (let k = 0; k < 3; k++) {
      h = h.replace(/<\/(em|strong)>(\s*)<\1>/g, '$2').replace(/<\/em><\/strong>(\s*)<strong><em>/g, '$1')
        .replace(/<(em|strong)>(\s*)<\/\1>/g, '$2').replace(/<(em|strong)>(\s+)/g, '$2<$1>').replace(/(\s+)<\/(em|strong)>/g, '</$2>$1');
    }
    return h;
  }

  // reorder lines of a 2-column page: full-width lines keep position, column lines go left-then-right per band
  function orderColumns(lines, pg) {
    const mid = pg.width / 2, body = lines.filter(l => l.text.length > 15);
    if (body.length < 10) return { lines, cols: 1 };
    const left = body.filter(l => l.x1 < mid + 2).length, right = body.filter(l => l.x0 > mid - 2).length;
    const span = body.filter(l => l.x0 < mid - 10 && l.x1 > mid + 10).length;
    if (left < 0.25 * body.length || right < 0.25 * body.length || span > 0.15 * body.length) return { lines, cols: 1 };
    const out = []; let bandL = [], bandR = [];
    const flush = () => { out.push(...bandL, ...bandR); bandL = []; bandR = []; };
    for (const l of lines) { // lines are sorted by y
      if (l.x0 < mid - 10 && l.x1 > mid + 10) { flush(); out.push(l); }
      else if (l.x0 >= mid - 2) bandR.push(l); else bandL.push(l);
    }
    flush();
    return { lines: out, cols: 2 };
  }

  // ---------- 3. page furniture ----------
  const furnKey = t => t.toLowerCase().replace(/\b[ivxlcdm]+\b/g, '#').replace(/\d+/g, '#').replace(/[\s·•|\-–—_.,:]/g, '');
  const pageNums = t => (t.match(/\b\d{1,4}\b/g) || []).map(Number);
  function removeFurniture(pages, stats) {
    const cand = []; // [pageIdx, line]
    for (const pg of pages) {
      const ls = pg.lines; if (!ls.length) continue;
      const zoneTop = pg.height * 0.12, zoneBot = pg.height * 0.88;
      const top = ls.slice(0, 2).filter(l => l.y < zoneTop), bot = ls.slice(-2).filter(l => l.y > zoneBot);
      for (const l of [...top, ...bot]) cand.push([pg, l]);
    }
    const counts = new Map();
    for (const [pg, l] of cand) { const k = furnKey(l.text); if (!counts.has(k)) counts.set(k, new Set()); counts.get(k).add(pg.n); }
    // page-number offset (printed number − pdf page index)
    const offs = new Map();
    for (const [pg, l] of cand) if (l.text.split(/\s+/).length <= 8) for (const num of new Set(pageNums(l.text))) { const o = num - pg.n; offs.set(o, (offs.get(o) || 0) + 1); }
    let offset = null, ob = 0; for (const [o, c] of offs) if (c > ob) { ob = c; offset = o; }
    if (ob < Math.max(3, pages.length * 0.25)) offset = null;
    const minRepeat = Math.max(3, Math.ceil(pages.length * 0.04));
    let removed = 0; const samples = new Set();
    const byN = new Map(pages.map((p) => [p.n, p]));
    for (const [pg, l] of cand) {
      const k = furnKey(l.text), words = l.text.split(/\s+/).length;
      const before = byN.get(pg.n - 1);
      if (/^\d{1,3}$/.test(l.text) && l.size < stats.bodySize * 0.9 && l === pg.lines[0] && before && before.lines.slice(-3).some((x) => /\d-$/.test(x.text))) continue;
      const repeated = counts.get(k).size >= minRepeat && words <= 15;
      const pureNum = /^(page\s*)?[\divxlcdm]+(\s*(of|\/)\s*\d+)?$/i.test(l.text.replace(/[\s·•|\-–—]/g, ' ').trim()) && l.text.length < 15;
      const hasPageNo = offset !== null && pageNums(l.text).includes(pg.n + offset) && words <= 8 && l.size <= stats.bodySize * 1.05 && !/^[\d\-–]+[:.)]\s/.test(l.text);
      if (repeated || pureNum || hasPageNo) { l.furniture = true; removed++; if (samples.size < 6) samples.add(l.text.slice(0, 60)); }
    }
    for (const pg of pages) pg.lines = pg.lines.filter(l => !l.furniture);
    return { removed, offset, samples: [...samples] };
  }

  // ---------- 4. statistics ----------
  function bodyStats(pages) {
    const all = pages.flatMap(p => p.lines);
    const bodySize = mode(all.map(l => l.size), all.map(l => l.text.length), 0.5) || 10;
    const pitches = [];
    for (const p of pages) for (let i = 1; i < p.lines.length; i++) {
      const a = p.lines[i - 1], b = p.lines[i];
      if (Math.abs(a.size - bodySize) < 0.6 && Math.abs(b.size - bodySize) < 0.6) { const d = b.y - a.y; if (d > 0.5 * bodySize && d < 3 * bodySize) pitches.push(d); }
    }
    const pitch = mode(pitches, null, 0.25) || bodySize * 1.2;
    const bodyLines = all.filter(l => Math.abs(l.size - bodySize) < 0.6);
    const globalLeft = mode(bodyLines.map(l => l.x0), null, 1);
    for (const p of pages) {
      const bl = p.lines.filter(l => Math.abs(l.size - bodySize) < 0.6 && l.text.length > 20);
      p.left = bl.length >= 4 ? mode(bl.map(l => l.x0), null, 1) : globalLeft;
      const rights = bl.map(l => l.x1).sort((a, b) => a - b);
      p.right = rights.length >= 4 ? rights[Math.floor(rights.length * 0.85)] : null;
    }
    const rightsAll = pages.map(p => p.right).filter(Boolean);
    const globalRight = median(rightsAll) || Math.max(...all.map(l => l.x1));
    for (const p of pages) if (!p.right) p.right = globalRight;
    // where text usually starts and ends on a page, and whether paragraphs are set apart by space (not indents)
    const tops = [], bots = []; let ends = 0, spacedEnds = 0;
    const fam = new Map();
    for (const p of pages) {
      const bl = p.lines.filter(l => Math.abs(l.size - bodySize) < 0.6);
      for (const l of bl) fam.set(family(l.font), (fam.get(family(l.font)) || 0) + l.text.length);
      if (bl.length < 5) continue;
      tops.push(Math.min(...p.lines.map(l => l.y))); bots.push(Math.max(...bl.map(l => l.y)));
      const colW = p.right - p.left;
      for (let i = 1; i < bl.length; i++) {
        const a = bl[i - 1], b = bl[i];
        if (a.x1 < p.right - colW * 0.15 && b.y > a.y && b.y - a.y < pitch * 5) { ends++; if (b.y - a.y > pitch * 1.35) spacedEnds++; }
      }
    }
    let bodyFamily = '', fw = -1; for (const [k, v] of fam) if (v > fw) { fw = v; bodyFamily = k; }
    return { bodySize, pitch, globalLeft, globalRight, topY: tops.length >= 3 ? mode(tops, null, 1) : null, botY: bots.length >= 3 ? mode(bots, null, 1) : null,
      spaced: ends >= 10 && spacedEnds > ends * 0.5, bodyFamily };
  }

  // ---------- 5. classify + assemble ----------
  function classify(l, pg, st) {
    const r = l.size / st.bodySize, colW = pg.right - pg.left;
    const leftGap = l.x0 - pg.left, rightGap = pg.right - l.x1;
    l.centered = leftGap > 2 * l.size && Math.abs(leftGap - rightGap) < Math.max(1.5 * l.size, colW * 0.05) && (l.x1 - l.x0) < colW * 0.85;
    if (r >= 1.12 && l.text.length < 140) l.kind = 'heading';
    else if (r <= 0.88) l.kind = 'small';
    else l.kind = 'body';
    l.attrib = /^[-–—]\s?[A-Z][\w.'’]+(\s[\w.,'’()&-]+){0,7}$/.test(l.text) && l.text.length < 70;
    l.bullet = !l.attrib && BULLET_RE.test(l.text) && l.kind !== 'heading';
    if (l.attrib && l.kind === 'heading') l.kind = 'body';
  }

  // a numbered/dashed line start only opens a list item after a sentence end, a heading, or as the next number of a list
  const LIST_PREV_OK = /[.:!?…]["”’)\]]?$/;
  function markerNum(m) { const d = m.match(/\d+/); return d ? +d[0] : /^\(?[a-z]/i.test(m) ? m.replace(/[^a-z]/gi, '').toLowerCase().charCodeAt(0) - 96 : null; }
  function bulletOk(l, prev, cur) {
    const m = l.text.match(BULLET_RE); if (!m) return false;
    const mk = m[1];
    if (/^[•●○◦▪▫■□◆◇►▸‣⁃✓✔→·\u2022\u25E6\u2043\u2219]$/.test(mk)) return true;     // real bullet glyphs
    if (!prev || !cur) return true;
    if (cur.type === 'li') {
      if (!cur.ordered || !/[\d(a-z]/i.test(mk)) return true;
      const n = markerNum(mk);
      return n === (cur.num || 0) + 1 || n === 1 || LIST_PREV_OK.test(prev.text);
    }
    if (cur.type === 'heading') return true;
    return LIST_PREV_OK.test(prev.text);
  }
  const LONE_MARK = /^(\d{1,3}-\d{1,3}|[*†‡])$/;
  const NOTE_START = /^(\d{1,3}(?:-\d{1,3})?|[*†‡]+)[:.)]\s/;

  function assemble(pages, st, figures) {
    const blocks = []; let cur = null, prev = null, prevPg = null;
    const close = () => {
      if (!cur) return;
      // a block counts as centred only when its lines don't share one left edge
      if (cur.centered && cur.lines > 1 && cur.x0spread < 2) cur.centered = false;
      blocks.push(cur); cur = null;
    };
    const stream = [];
    for (const pg of pages) {
      const figs = figures.filter(f => f.page === pg.n);
      const ls = pg.lines.map(l => ({ l, pg }));
      for (const f of figs) ls.push({ fig: f, pg, ord: f.full ? -1 : pg.lines.filter(l => l.y < f.bbox.y0).length - 0.5 });
      ls.sort((a, b) => (a.l ? a.l._order : a.ord) - (b.l ? b.l._order : b.ord));
      stream.push(...ls);
    }
    for (const { l, pg, fig } of stream) {
      if (fig) { close(); blocks.push({ type: 'figure', page: fig.page, bbox: fig.bbox, full: fig.full, caps: [] }); prev = null; continue; }
      classify(l, pg, st);
      if (l.bullet && !bulletOk(l, prev, cur)) l.bullet = false;
      let brk = true;
      if (cur && prev) brk = shouldBreak(prev, l, prevPg, pg, st, cur);
      if (!brk) {
        const a = cur.text, joinHyphen = /[A-Za-zÀ-ÿ]-$/.test(a) && /^[a-zà-ÿ]/.test(l.text);
        const supEnd = /<sup>[^<]*-<\/sup>((?:<\/(?:em|strong)>)*)$/, m2 = supEnd.test(cur.html) && l.html.match(/^<sup>([^<]*)<\/sup>\s*/);
        if (m2) {                                                                          // a note mark broken over two lines: "11-" + "4"
          cur.text = a + l.text; cur.html = cur.html.replace(/<\/sup>((?:<\/(?:em|strong)>)*)$/, m2[1] + '</sup>$1') + (l.html.length > m2[0].length ? ' ' + l.html.slice(m2[0].length) : '');
        } else if (l.kind === 'small' && cur.type !== 'small' && LONE_MARK.test(l.text)) {    // a note mark wrapped onto a line of its own
          cur.text = a + ' ' + l.text; cur.html += '<sup>' + esc(l.text) + '</sup>'; cur.lineHtml[cur.lineHtml.length - 1] += '<sup>' + esc(l.text) + '</sup>';
          continue;
        } else if (supEnd.test(cur.html) && /^\d{1,3}$/.test(l.text)) {                  // … or over two pages, the tail on a line of its own
          cur.text = a + l.text; cur.html = cur.html.replace(/<\/sup>((?:<\/(?:em|strong)>)*)$/, l.text + '</sup>$1');
          continue;
        } else if (joinHyphen) { cur.hyph.push(cur.text.length); cur.text = a.slice(0, -1) + '\u0001' + l.text; cur.html = joinHtml(cur.html.replace(/-((?:<\/(?:em|strong)>)*)$/, '\u0001$1'), '', l.html); }
        else if (/[A-Za-zÀ-ÿ]-$/.test(a) || (/[\/—]$/.test(a) && !/ [—]$/.test(a))) { cur.text = a + l.text; cur.html = joinHtml(cur.html, '', l.html); }
        else { cur.text = a + ' ' + l.text; cur.html = joinHtml(cur.html, ' ', l.html); }
        cur.x0spread = Math.max(cur.x0spread, Math.abs(l.x0 - cur.x0));
        cur.lines++; cur.x1max = Math.max(cur.x1max, l.x1); cur.minX0 = Math.min(cur.minX0, l.x0); cur.allBold = cur.allBold && l.bold; cur.italic = cur.italic && l.italic; cur.pageEnd = pg.n; cur.y1 = l.y;
        cur.lineX0.push(l.x0); cur.lineX1.push(l.x1); cur.lineHtml.push(joinHyphen ? null : l.html);
        if (!l.centered) cur.allCentered = false;
      } else {
        close();
        const m = l.bullet && l.text.match(BULLET_RE);
        cur = { type: l.kind === 'heading' ? 'heading' : (l.bullet ? 'li' : (l.kind === 'small' ? 'small' : 'p')),
          size: l.size, text: l.text, html: l.html, lines: 1, page: pg.n, pageEnd: pg.n, x0: l.x0, indentTo: null, centered: l.centered, allCentered: l.centered, x0spread: 0,
          allBold: l.bold, italic: l.italic, hyph: [], x1max: l.x1, minX0: l.x0, left: pg.left, right: pg.right, font: l.font, gapBefore: prev && prevPg === pg ? l.y - prev.y : null,
          y0: l.y, y1: l.y, lineX0: [l.x0], lineX1: [l.x1], lineHtml: [l.html], marker: m ? m[1] : null, attrib: l.attrib };
        if (m) { cur.text = l.text.slice(m[0].length); cur.html = cur.lineHtml[0] = stripLead(l.html, m[0].length); cur.ordered = /\d|[a-z][.)]/.test(m[1]); cur.num = cur.ordered ? markerNum(m[1]) : null; cur.indentTo = null; }
      }
      if (cur.type === 'li' && cur.lines === 2 && cur.indentTo === null) cur.indentTo = l.x0;
      prev = l; prevPg = pg;
    }
    close();
    return blocks;
  }

  const family = f => (f || '').split(/[-,+]/)[0].toLowerCase();
  const isCaps = (t) => /[A-Z]{2}/.test(t) && !/[a-z]/.test(t) && t.replace(/[^A-Z]/g, '').length >= 4;
  /** The first line of a new page that looks like a heading (bold/caps/centred, short, no sentence end). */
  function headingLike(a, b, pb) {
    if (b.text.length > 100 || /[.,;]$/.test(b.text)) return false;
    const short = pb.right - b.x1 > 2 * b.size;
    if (b.bold && !a.bold && short) return true;
    if (isCaps(b.text) && !isCaps(a.text) && short) return true;
    if (b.centered && !a.centered && b.text.length < 80 && b.x0 - pb.left > 3 * b.size) return true;
    return false;
  }
  function shouldBreak(a, b, pa, pb, st, cur) {
    if (/<sup>[^<]*-<\/sup>(<\/(em|strong)>)*$/.test(cur.html) && /^\d{1,3}$/.test(b.text) && b.size < a.size * 0.9) return false;   // rest of a note mark
    if (b.kind === 'small' && a.kind === 'body' && LONE_MARK.test(b.text) && pa === pb && b.y > a.y && b.y - a.y < st.pitch * 1.2 && b.x0 - pb.left < b.size) return false;
    if (a.kind !== b.kind) return true;
    if (b.attrib || a.attrib) return true;
    if (family(a.font) !== family(b.font) && a.kind !== 'heading') return true;
    if (b.bullet) return true;
    if (a.kind === 'heading') {
      // multi-line heading: same size, close together
      return !(Math.abs(a.size - b.size) < 0.5 && pa === pb && b.y - a.y < a.size * 1.8 && cur.lines < 4);
    }
    const samePage = pa === pb && b.y > a.y;
    const term = TERMINAL_RE.test(a.text);
    // a footnote/endnote label starts a new note ("12-3: …", "4. …")
    if (b.kind === 'small' && NOTE_START.test(b.text) && (term || !samePage)) return true;
    // centring: only a real change of alignment counts (lines sharing a left edge, or a list item's hanging lines, continue)
    const sameLeft = Math.abs(a.x0 - b.x0) < 1.5 || (cur.type === 'li' && b.x0 > cur.x0 + 2);
    if ((b.centered && !a.centered || a.centered && !b.centered) && !sameLeft) return true;
    if (a.centered && b.centered && !sameLeft) return pa !== pb || b.y - a.y > st.pitch * 1.35 * (a.size / st.bodySize);
    if (samePage) {
      const expected = st.pitch * (a.size / st.bodySize);
      if (b.y - a.y > expected * 1.35 + 0.5) return true;
    } else {
      // page break: a heading-like first line, or a finished sentence followed by a fresh start, is a new block
      if (headingLike(a, b, pb)) return true;
      if (term) {
        const pitch = st.pitch * (a.size / st.bodySize);
        if (st.botY && pa.n !== pb.n && a.y < st.botY - (st.spaced ? 0.8 : 2.5) * pitch && pb.n === pa.n + 1) return true;   // previous page ended early
        if (st.topY && b.y > st.topY + 0.8 * pitch && pb.n !== pa.n) return true;                                          // space above the first line
        if (b.bold !== a.bold || (b.italic && !a.italic)) return true;                                                     // a styled lead-in
      }
    }
    // a run of bold (or italic) text ends a sentence and plain text starts on the next line: new block
    if (term && samePage && a.bold !== b.bold && cur.lines <= 3) return true;
    // first-line indent (not inside a list item's hanging continuation)
    const pgB = pb, indentB = b.x0 - pgB.left, indentA = a.x0 - pa.left;
    if (/[A-Za-zÀ-ÿ]-$/.test(a.text) && /^[a-zà-ÿ]/.test(b.text)) return false;   // word split across lines
    if (cur.type === 'li') {
      if (b.x0 < cur.x0 - 2) return true;
    } else if (indentB > 0.6 * b.size && indentB < 8 * b.size && indentA < 0.4 * a.size) return true;
    else if (indentB > 0.6 * b.size && Math.abs(indentB - indentA) > 0.6 * b.size && indentA > 0.6 * a.size) return true;
    // "the next line's first word would have fit on the previous line" → deliberate line end
    if (/-$/.test(a.text)) return false;
    const firstWord = b.text.split(/\s/)[0] || '';
    // an indented block (a quotation in another font) is usually indented on the right too
    const indL = Math.min(cur.minX0, a.x0) - pa.left;
    const right = indL > a.size && (family(a.font) !== st.bodyFamily || cur.lines >= 2) ? pa.right - indL : pa.right;
    const room = right - a.x1;
    if (room > (firstWord.length * 0.5 + 1.5) * a.size) return true;
    return false;
  }

  // ---------- 5b. block refinement: quotes, attributions ----------
  function refineBlocks(blocks, st) {
    const fw = new Map();
    for (const b of blocks) if (b.type === 'p') fw.set(b.font, (fw.get(b.font) || 0) + b.text.length);
    let bodyFont = null, bw = -1; for (const [f, w] of fw) if (w > bw) { bw = w; bodyFont = f; }
    let quotes = 0;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'p' && !b.centered) {
        const ind = b.minX0 - b.left, rind = b.right - b.x1max;
        if (ind >= 1.0 * b.size && ind < 10 * b.size && (b.lines >= 2 || b.font !== bodyFont || b.italic) && rind > -b.size) { b.type = 'quote'; quotes++; }
      }
      if (b.type === 'li' && /^[-–—]$/.test(b.marker || '') && !(blocks[i - 1] && blocks[i - 1].type === 'li') && !(blocks[i + 1] && blocks[i + 1].type === 'li')) {
        b.type = 'p'; b.attrib = true; b.html = '— ' + b.html; b.text = '— ' + b.text;
      }
    }
    return { bodyFont, quotes };
  }

  // ---------- 5c. captions, verse, small capitals ----------
  /** Text right under (or over) a picture that looks like a caption (other font, centred, small, italic or capitals)
   *  becomes that figure's <figcaption>: never a heading or a chapter start. */
  function attachCaptions(blocks, st) {
    let n = 0;
    // (a bold or capitals line at the margin with no sentence end is a heading, not a caption)
    const headingish = (b) => !b.centered && b.lines <= 2 && b.text.length < 90 && !TERMINAL_RE.test(b.text) && (b.allBold || isCaps(b.text));
    const capLike = (b) => (b.type === 'p' || b.type === 'small') && b.text && !b.attrib && !headingish(b) &&
      (family(b.font) !== st.bodyFamily || b.type === 'small' || b.centered || b.italic || isCaps(b.text));
    for (let i = 0; i < blocks.length; i++) {
      const f = blocks[i];
      if (f.type !== 'figure' || f.full || !f.bbox) continue;
      let edge = f.bbox.y1, total = 0;
      for (let j = i + 1; j < blocks.length && j <= i + 5; j++) {
        const b = blocks[j];
        if (b.page !== f.page || !capLike(b) || b.y0 - b.size < f.bbox.y0) break;
        if (b.y0 - b.size - edge > 3 * st.pitch) break;
        total += b.text.length; if (total > 800) break;
        f.caps.push(b); b.caption = true; edge = b.y1; n++;
      }
      if (f.caps.length) continue;
      // a short title just above the picture
      const b = blocks[i - 1];
      if (b && b.page === f.page && capLike(b) && b.text.length < 120 && (b.centered || isCaps(b.text)) && f.bbox.y0 - b.y1 < 2 * st.pitch && f.bbox.y0 >= b.y1 - 2) {
        f.caps.push(b); b.caption = true; n++;
      }
    }
    return n;
  }

  /** Verse, addresses, letters: runs of short lines at the normal line pitch that each end on purpose.
   *  They stay one block with <br> line breaks instead of one paragraph per line (a hanging-indented
   *  line continues the line above it). */
  function mergeVerse(blocks, st) {
    let ind = 0, flat = 0; const indents = [];
    for (const b of blocks) if (b.type === 'p' && b.lines >= 3 && !b.centered) { const d = b.x0 - b.left; if (d > 0.6 * b.size) { ind++; indents.push(d); } else flat++; }
    const paraIndent = ind > flat ? mode(indents, null, 1) : null;
    const ok = (b) => b.type === 'p' && !b.caption && !b.attrib && !b.drop && b.lines <= 6 && b.lineHtml && !b.lineHtml.includes(null);
    const follows = (a, b) => b.page === a.pageEnd && b.gapBefore != null && b.gapBefore <= st.pitch * (b.size / st.bodySize) * 1.3 + 0.5 &&
      family(a.font) === family(b.font) && Math.abs(a.size - b.size) < 0.5;
    let merged = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (!ok(blocks[i])) continue;
      const base = blocks[i].x0, hang = (x) => x > base + 0.5 * blocks[i].size && x < base + 6 * blocks[i].size, at = (x) => Math.abs(x - base) < 1.5;
      const fits = (b) => at(b.x0) || (b.lines === 1 && hang(b.x0));
      if (!at(blocks[i].x0) || !blocks[i].lineX0.every((x) => at(x) || hang(x))) continue;
      let j = i;
      while (j + 1 < blocks.length && ok(blocks[j + 1]) && follows(blocks[j], blocks[j + 1]) && fits(blocks[j + 1]) && blocks[j + 1].lineX0.every((x) => at(x) || hang(x))) j++;
      const run = blocks.slice(i, j + 1);
      const lines = run.flatMap((b) => b.lineX1.map((x1, k) => ({ x0: b.lineX0[k], x1, h: b.lineHtml[k], right: b.right, left: b.left })));
      const short = lines.filter((l) => l.x1 < l.right - (l.right - l.left) * 0.1).length;
      const indentStyle = paraIndent !== null && !st.spaced && Math.abs(base - run[0].left - paraIndent) < 1.5;
      if (run.length >= 3 && lines.length >= 3 && short >= lines.length * 0.6 && !indentStyle) {
        const a = run[0];
        let h = '';
        lines.forEach((l, k) => { h += k === 0 ? l.h : hang(l.x0) ? ' ' + l.h : '<br>' + l.h; });
        const centered = run.every((b) => b.centered) && run.some((b) => Math.abs(b.x0 - a.x0) > 2);
        a.html = h;
        a.text = run.map((b) => b.text).join(' ');
        a.lines = lines.length; a.pageEnd = run[run.length - 1].pageEnd; a.y1 = run[run.length - 1].y1;
        a.type = 'verse'; a.centered = centered; a.indented = base - a.left > 0.6 * a.size || family(a.font) !== st.bodyFamily;
        for (const b of run.slice(1)) b.drop = true;
        merged += lines.length;
        i = j;
      }
    }
    return merged;
  }

  /** Small capitals set with a font that maps them to mixed case ("EriC JorgEnson") → normal case. */
  function fixSmallCaps(blocks) {
    let n = 0;
    const odd = (w) => /[a-z][A-Z]/.test(w) && !/^(Mc|Mac|O’|O')/.test(w);
    const fixWord = (w) => (odd(w) || /^[A-Z][a-z]*[A-Z]$/.test(w) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);
    for (const b of blocks) {
      if (!b.text || b.text.length > 300 || b.type === 'figure') continue;
      const ws = b.text.match(/[A-Za-z’']{3,}/g) || [];
      if (ws.length < 2) continue;
      const bad = ws.filter(odd);
      if (bad.length < 2 || bad.length < ws.length * 0.4 || !bad.some((w) => (w.match(/[a-z][A-Z]/g) || []).length >= 2 || /[a-z][A-Z]$/.test(w))) continue;
      const fix = (t) => t.replace(/[A-Za-z’']+/g, fixWord);
      b.text = fix(b.text); b.html = b.html.split(/(<[^>]+>)/).map((seg) => (seg.startsWith('<') ? seg : fix(seg))).join('');
      n++;
    }
    return n;
  }

  // ---------- 6. dehyphenation with document dictionary ----------
  function dehyphenate(blocks, extraWords) {
    const words = new Map();
    for (const b of blocks) if (b.text) for (const w of b.text.toLowerCase().match(/[a-zà-ÿ]+(?:['’-][a-zà-ÿ]+)*/g) || []) words.set(w, (words.get(w) || 0) + 1);
    let joined = 0, kept = 0, repaired = 0;
    // split capitals: "DISCL AIMER", "N OTES" (letter-spaced headings) → join fragments that only make sense together
    for (const t of extraWords || []) for (const w of t.toLowerCase().match(/[a-zà-ÿ]+/g) || []) words.set(w, (words.get(w) || 0) + 1);
    const known = (w) => /^(a|i)$/i.test(w) || (w.length > 1 && (words.get(w.toLowerCase()) || 0) >= 3);
    const fixCaps = (t) => {
      const tk = t.split(' ');
      for (let i = 0; i < tk.length - 1; i++) {
        const x = tk[i].replace(/^[(“"‘']+/, ''), y = tk[i + 1].replace(/[)”"’'.,:;!?]+$/, '').replace(/[’']S$/, '');
        if (!/^[A-Z]+$/.test(x) || !/^[A-Z]+$/.test(y)) continue;
        if ((words.get((x + y).toLowerCase()) || 0) >= 1 && (!known(x) || !known(y))) { tk.splice(i, 2, tk[i] + tk[i + 1]); repaired++; i--; }
      }
      return tk.join(' ');
    };
    for (const b of blocks) if (b.text && b.text.length <= 160 && /[A-Z]{2}/.test(b.text) && !/[a-z]/.test(b.text)) {
      b.text = fixCaps(b.text); b.html = b.html.split(/(<[^>]+>)/).map((seg) => (seg.startsWith('<') ? seg : fixCaps(seg))).join('');
    }
    // document style: typeset books split words into fragments ("mar-/ketplace"); HTML captures only break at real compounds
    const pairs = [];
    for (const b of blocks) if (b.text) for (const m of b.text.matchAll(/([A-Za-zÀ-ÿ]+)\u0001([a-zà-ÿ]+)/g)) pairs.push([m[1].toLowerCase(), m[2]]);
    const isWord = w => w.length >= 2 && (words.get(w) || 0) >= 2;
    // words seen elsewhere in the book, not counting the halves of line-end splits; parts of "high-stress" count too
    const seen = new Map();
    for (const b of blocks) if (b.text) for (const w of b.text.replace(/[A-Za-zÀ-ÿ]+\u0001[a-zà-ÿ]+/g, ' ').toLowerCase().match(/[a-zà-ÿ]+(?:['’-][a-zà-ÿ]+)*/g) || []) {
      seen.set(w, (seen.get(w) || 0) + 1);
      if (w.includes('-')) for (const x of w.split('-')) seen.set(x, (seen.get(x) || 0) + 1);
    }
    const seenWord = (w) => { w = w.toLowerCase(); if (seen.has(w)) return true; const m = w.match(/^(.{3,}?)(ing|ed|es|s|er|ly)$/); return !!(m && (seen.has(m[1]) || seen.has(m[1] + 'e'))); };
    const compoundStyle = pairs.length >= 5 && pairs.filter(([p, s]) => isWord(p) && isWord(s)).length / pairs.length > 0.6;
    const decide = (p, s) => {
      const hy = (p + '-' + s).toLowerCase(), cat = (p + s).toLowerCase();
      if ((words.get(cat) || 0) > 0 && !((words.get(hy) || 0) > words.get(cat))) return true;   // joined form seen elsewhere
      if ((words.get(hy) || 0) > 0) return false;                                              // hyphenated form seen mid-line
      if (/^(self|non|well|ex|co|anti|pre|post|semi|multi|cross|half|all|mid)$/i.test(p)) return false;
      if (compoundStyle && isWord(p.toLowerCase()) && isWord(s)) return false;
      // both halves are words used elsewhere and the joined form never appears: a real compound ("high-souled")
      if (p.length >= 3 && s.length >= 3 && seenWord(p) && seenWord(s)) return false;
      return true;
    };
    for (const b of blocks) if (b.text && b.text.includes('\u0001')) {
      const f = (str, count) => str.replace(/([A-Za-zÀ-ÿ]+)\u0001((?:<\/?(?:em|strong)>)*)([a-zà-ÿ]+)/g, (m, p, t, s) => { const j = decide(p, s); if (count) j ? joined++ : kept++; return j ? p + t + s : p + '-' + t + s; }).replace(/\u0001/g, '-');
      b.text = f(b.text, true); b.html = f(b.html, false);
    }
    return { joined, kept, repairedSplitWords: repaired, compoundStyle };
  }

  // ---------- 7. headings → levels ----------
  const fz = t => t.toLowerCase().replace(/^\s*([0-9]+|[ivxlc]+)[.):]?\s+/, '').replace(/\s*[.·…_\s]*([0-9]+|[ivxlcdm]+)\s*$/, '').replace(/[^a-z0-9]/g, '');
  function headingLevels(blocks, st, pages) {
    const hs = blocks.filter(b => b.type === 'heading');
    const pageOf = new Map(pages.map(p => [p.n, p]));
    // titles listed in a printed table of contents / early list pages
    const early = Math.ceil(pages.length * 0.15), tocTitles = new Set();
    for (const p of pages) if (p.tocLines) p.tocLines.forEach(t => tocTitles.add(fz(t)));
    for (const b of blocks) if (b.type === 'li' && b.page <= early) tocTitles.add(fz(b.text));
    tocTitles.delete('');
    const useToc = pages.length >= 40 && tocTitles.size >= 5;
    // bold standalone body-size short lines are subheadings
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'p' && !b.attrib && !b.caption && !b.drop && b.allBold && b.lines <= 2 && b.text.length < 90 && !TERMINAL_RE.test(b.text.replace(/[:]$/, ''))) { b.type = 'heading'; b.minor = true; }
    }
    // a short body-size heading that opens a page right after a forced page break (prev page ended early) = chapter start
    for (let i = 1; i < blocks.length; i++) {
      const b = blocks[i], a = blocks[i - 1];
      if (b.type === 'heading' && b.minor && useToc && b.page > early && tocTitles.has(fz(b.text))) { b.promoted = true; continue; }
      if (b.type === 'heading' && b.minor && a.pageEnd !== b.page && a.type !== 'heading') {
        const pp = pageOf.get(a.pageEnd);
        if (pp && pp.lastY !== undefined && pp.lastY < pp.height * 0.75 && pages.length >= 40) b.promoted = true;
      }
    }
    for (const b of hs) if (!/[\p{L}\p{N}]/u.test(b.text)) { b.type = 'ornament'; }
    for (const b of hs) if (b.type === 'heading' && (b.text.length > 160 || b.lines > 4 || (b.text.length > 70 && /[.,;]$/.test(b.text)) || (/^[a-z]/.test(b.text) && /[.,;]$/.test(b.text)))) { b.type = 'p'; b.large = true; }
    // cluster heading sizes (±6%) → levels
    const raw = [...new Set(blocks.filter(b => b.type === 'heading' && !b.minor).map(b => b.size))].sort((a, b) => b - a);
    const sizes = [];
    for (const z of raw) if (!sizes.length || sizes[sizes.length - 1] / z > 1.06) sizes.push(z);
    const levelOf = z => { let lv = 1; for (let i = 0; i < sizes.length; i++) if (z <= sizes[i] * 1.06 && z >= sizes[i] / 1.06) { lv = i + 1; break; } return lv; };
    for (const b of blocks) if (b.type === 'heading') b.level = b.minor ? Math.min(4, sizes.length + 1) : Math.min(4, levelOf(b.size));
    // "CHAPTER 1" label followed directly by title heading → join for TOC
    for (let i = 0; i < blocks.length - 1; i++) {
      const a = blocks[i], b = blocks[i + 1];
      if (a.type === 'heading' && b.type === 'heading' && CHAPTER_LABEL_RE.test(a.text.trim()) && !CHAPTER_LABEL_RE.test(b.text.trim()) && b.page === a.page) {
        const label = PRC.niceTitle(a.text.replace(/[:.\s]+$/, '').replace(/^(\p{L}+)\s*[:.]\s*/u, '$1 '));
        a.label = label; a.text = label + ': ' + PRC.niceTitle(b.text); a.html = '<span class="label">' + esc(label) + '</span><br>' + b.html; b.drop = true;
      }
    }
    return sizes;
  }

  // ---------- 8. footnotes: small "1 text" / "1: text" blocks become notes, linked from the nearest earlier <sup>1</sup> ----------
  // A note runs on (more paragraphs, or the top of the next page's note area) until the next label.
  const NOTE_LABEL = /^(\d{1,3}(?:-\d{1,3})?|[*†‡]+)[:.)]?(?:\s+(?=\S)|$)/;
  function linkNotes(blocks) {
    const byLabel = new Map();
    let last = null, prevLive = null, multi = 0;
    const sameFont = (a, b) => family(a.font) === family(b.font) && Math.abs(a.size - b.size) < 0.6;
    blocks.forEach((b, i) => {
      if (b.drop) return;
      const pl = prevLive; prevLive = b;
      if (b.type !== 'small' || b.caption) return;
      const m = b.text.match(NOTE_LABEL);
      if (m && (m[0].length < b.text.length || blocks[i + 1] && blocks[i + 1].type === 'small')) {
        b.type = 'note'; b.noteId = 'n' + i; b.label = m[1];
        b.html = `<sup>${m[1]}</sup> ` + stripLead(b.html, m[0].length);
        b.labelOnly = m[0].length >= b.text.length;
        if (!byLabel.has(m[1])) byLabel.set(m[1], []);
        byLabel.get(m[1]).push(i);
        last = b; return;
      }
      if (!last) return;
      // directly after the note (a quotation or verse inside a note may use another small font), or at the top of the next page's notes
      const right = pl === last && (b.page === last.pageEnd ? b.size < last.size * 1.15 : b.page === last.pageEnd + 1 && sameFont(last, b));
      const nextPage = pl && pl !== last && sameFont(last, b) && pl.type !== 'small' && pl.type !== 'note' && pl.pageEnd === b.page && last.pageEnd === b.page - 1 && !TERMINAL_RE.test(last.text);
      if (!right && !nextPage) return;
      if (last.labelOnly) { last.html += ' ' + b.html; last.labelOnly = false; }
      else { if (!last.paras) { last.paras = [last.html]; multi++; } last.paras.push(b.html); }
      last.text += ' ' + b.text; last.pageEnd = b.pageEnd; last.y1 = b.y1;
      b.drop = true; prevLive = last;
    });
    // a reference links to the first note with its label after it (notes sit at the page bottom), else the last before it
    const noteFor = (lab, i) => { const l = byLabel.get(lab); if (!l) return null; const after = l.find((k) => k > i); return blocks[after != null ? after : l[l.length - 1]].noteId; };
    const dashed = [...byLabel.keys()].some((l) => l.includes('-'));
    let linked = 0;
    blocks.forEach((b, i) => {
      if (b.drop || !['p', 'li', 'quote', 'small', 'verse'].includes(b.type)) return;
      b.html = b.html.replace(/<sup>([^<]+)<\/sup>/g, (m, lab) => { const id = noteFor(lab, i); return id ? (linked++, `<sup><a href="#${id}">${lab}</a></sup>`) : m; });
      if (dashed) {                                   // web-capture style " 4-1 " refs in body text
        b.html = b.html.replace(/<(strong|em)>(\d{1,3}-\d{1,3})<\/\1>/g, (m, t, lab) => (byLabel.has(lab) ? lab : m))
          .replace(/(\S)\s*(\.?)\s+(\d{1,3}-\d{1,3})(?=\s|$|[,.;<])/g, (m, c, dot, lab) => {
          const id = byLabel.has(lab) && noteFor(lab, i); return id ? (linked++, `${c}${dot}<sup><a href="#${id}">${lab}</a></sup>`) : m;
        });
      }
    });
    return { notes: [...byLabel.values()].reduce((n, l) => n + l.length, 0), linked, multiParagraph: multi };
  }

  // ---------- 9. outline ----------
  async function readOutline(doc) {
    const ol = await doc.getOutline().catch(() => null);
    if (!ol || !ol.length) return [];
    const flat = [];
    const walk = async (items, level) => {
      for (const it of items) {
        let page = null, y = null;
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (Array.isArray(dest) && dest[0]) {
            page = (typeof dest[0] === 'object' ? await doc.getPageIndex(dest[0]) : dest[0]) + 1;
            if (dest[1] && dest[1].name === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
          }
        } catch (e) { /* broken dest */ }
        flat.push({ title: normText(it.title || '').trim(), level, page, y });
        if (it.items && it.items.length && level < 3) await walk(it.items, level + 1);
      }
    };
    await walk(ol, 1);
    return flat;
  }

  function validOutline(flat, nPages) {
    const ok = flat.filter(o => o.page && o.page >= 1 && o.page <= nPages && o.title);
    const distinct = new Set(ok.map(o => o.page));
    const span = ok.length ? Math.max(...ok.map(o => o.page)) - Math.min(...ok.map(o => o.page)) : 0;
    return distinct.size >= 3 && span > nPages * 0.3 ? ok : null;
  }

  // ---------- 10. HTML for one block (contract whitelist only) ----------
  const tidy = h => tidyStyles(h.replace(/([\p{L}\p{N}'’”"]|<\/(?:em|strong)>)\s+([.,;:!?])(?=\s|<|$)/gu, '$1$2').replace(/\s+(<sup>)/g, '$1').replace(/\s{2,}/g, ' ')).trim();
  /** Headings carry their own weight: drop <strong>, and <em> when it covers the whole heading. */
  const plainHeading = (h) => { h = h.replace(/<\/?strong>/g, ''); return /^<em>[^]*<\/em>$/.test(h) && h.split('<em>').length === 2 ? h.slice(4, -5) : h; };
  function blockHtml(b) {
    const h = tidy(b.html || '');
    switch (b.type) {
      case 'heading': { const n = Math.max(1, Math.min(4, b.level || 2)); return `<h${n}>${plainHeading(h)}</h${n}>`; }
      case 'ornament': return '<hr class="scene">';
      case 'quote': return `<blockquote><p>${h}</p></blockquote>`;
      case 'verse': return b.centered ? `<p class="center">${h}</p>` : b.indented ? `<blockquote><p>${h}</p></blockquote>` : `<p>${h}</p>`;
      case 'small': return `<p class="small">${h}</p>`;
      case 'note': return `<aside class="note" id="${b.noteId}">${b.paras ? b.paras.map((x) => `<p>${tidy(x)}</p>`).join('') : h}</aside>`;
      case 'figure': {
        if (!b.src) return '';
        // caption pieces: a new line after a finished sentence or a title in capitals, else the same sentence runs on
        let cap = '';
        let prevText = '';
        for (const c of b.caps || []) {
          const h = tidy(c.html); if (!h) continue;
          cap += !cap ? h : (/[.!?:"”’)]$/.test(prevText) || isCaps(prevText) ? '<br>' : ' ') + h;
          prevText = c.text || '';
        }
        return `<figure><img src="${b.src}" alt="">${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
      }
      default: return `<p${b.centered ? ' class="center"' : b.attrib ? ' class="attrib"' : ''}>${h}</p>`;
    }
  }

  // ---------- 11. contents pages with links: titles + where they point ----------
  async function contentsLinks(doc, pages, early) {
    const out = [], contentsPages = new Set();
    for (const pg of pages.slice(0, early)) {
      if (!pg.links || pg.links.length < 3 || !pg.lines.length) continue;
      const covered = (l) => pg.links.find((k) => l.y >= k.y0 - 2 && l.y <= k.y1 + 4 && l.x1 >= k.x0 && l.x0 <= k.x1);
      const lk = pg.lines.filter(covered).length;
      if (lk < 3 || lk < pg.lines.length * 0.4) continue;
      contentsPages.add(pg.n);
      for (const k of pg.links) {
        const ls = pg.lines.filter((l) => l.y >= k.y0 - 2 && l.y <= k.y1 + 4 && l.x1 >= k.x0 && l.x0 <= k.x1);
        if (!ls.length) continue;
        const last = pg.lines.indexOf(ls[ls.length - 1]), next = pg.lines[last + 1];
        const subtitle = next && !covered(next) && next.text.length < 80 && !/\d\s*$/.test(next.text) ? next.text : '';
        let page = null;
        try {
          let dest = k.dest; if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (Array.isArray(dest) && dest[0] != null) page = (typeof dest[0] === 'object' ? await doc.getPageIndex(dest[0]) : dest[0]) + 1;
        } catch (e) { /* broken link */ }
        if (page) out.push({ title: ls.map((l) => l.text).join(' ').trim(), subtitle, page, from: pg.n });
      }
    }
    return { links: out, contentsPages };
  }

  // ---------- 12. chapters → PRC.Book ----------
  const fuzzy = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const BARE = /^(part|chapter|book|section|volume)\s*[:.]?$/i;
  const LABEL_ONLY = /^(part|chapter|book|section|volume)\b[\s:.]*([0-9]{1,3}|[ivxlc]{1,7}|[a-z]+)?[\s:.]*$/i;
  function buildBook(blocks, outline, tocLinks, contentsPages, meta) {
    // captions of pictures that could not be cut out stay as small print
    for (const f of blocks) if (f.type === 'figure' && (!f.src || f.drop)) for (const c of f.caps || []) { c.caption = false; c.type = 'small'; }
    blocks = blocks.filter((b) => !b.drop && !b.caption && !(b.type === 'figure' && !b.src));
    // outline entries that point into a printed contents page are links of that page, not chapters
    const dropped = outline ? outline.filter((o) => contentsPages.has(o.page)) : [];
    if (outline) outline = outline.filter((o) => !contentsPages.has(o.page));
    if (outline && new Set(outline.map((o) => o.page)).size < 3) outline = null;
    const starts = [];
    let source = 'headings';
    const total = blocks.reduce((n, b) => n + (b.text ? b.text.length : 0), 0);
    if (outline) {
      source = 'outline';
      const used = new Map();
      for (const o of outline) {
        let idx = blocks.findIndex(b => b.page >= o.page);
        if (idx < 0) continue;
        const ft = fuzzy(o.title);
        for (let i = idx; i < blocks.length && blocks[i].page <= o.page + 1; i++) {
          if (blocks[i].type === 'heading' && ft && (fuzzy(blocks[i].text).startsWith(ft) || ft.startsWith(fuzzy(blocks[i].text)))) { idx = i; break; }
        }
        let title = o.title;
        const lk = LABEL_ONLY.test(title.trim()) && tocLinks.find((l) => l.page === o.page && l.subtitle && LABEL_ONLY.test(l.title));
        if (lk) title = lk.title + ': ' + lk.subtitle;           // "PART EIGHT" + contents line → "PART VIII: On Ultimate Principles"
        else if (BARE.test(title.trim())) {
          // bare "PART": name it after a contents-page link to the same page ("PART I: On First Principles"), else number it
          const label = title.trim().replace(/[:.]$/, '').toLowerCase();
          const k = tocLinks.find((l) => l.page === o.page && l.title.toLowerCase().startsWith(label)) ||
            (dropped.filter((d) => d.title.toLowerCase().startsWith(label))[(used.get(label) || 0)]);
          used.set(label, (used.get(label) || 0) + 1);
          if (k) { const sub = (tocLinks.find((l) => l.title === k.title) || {}).subtitle; title = k.title + (sub ? ': ' + sub : ''); }
          else title = PRC.titleCase(label.toUpperCase()) + ' ' + used.get(label);
        }
        starts.push({ idx, title, level: o.level, outline: true });
      }
    }
    // headings as chapter starts: the deepest level whose chapters still average ≥ 3k chars
    const hs = blocks.map((b, i) => [b, i]).filter(([b]) => b.type === 'heading' && !b.minor);
    const promoted = blocks.map((b, i) => [b, i]).filter(([b]) => b.type === 'heading' && b.promoted);
    let chapLevel = null, topLevel = null;
    for (let lv = 1; lv <= 3; lv++) {
      const c = hs.filter(([b]) => b.level <= lv).length;
      if (c < 2) continue;                                 // a single top heading is the book title
      if (topLevel === null) { topLevel = lv; chapLevel = lv; continue; }
      if (total / c >= 3000) chapLevel = lv;
    }
    for (const [b] of promoted) if (chapLevel) b.level = chapLevel;
    const outlineAvg = outline ? total / Math.max(1, starts.length) : Infinity;
    if (chapLevel && (!outline || outlineAvg > 50000)) {
      const hStarts = hs.filter(([b]) => b.level <= chapLevel).map(([b, i]) => ({ idx: i, title: b.text, level: outline ? 2 : Math.max(1, b.level - topLevel + 1) }))
        .concat(promoted.map(([b, i]) => ({ idx: i, title: b.text, level: outline ? 2 : Math.max(1, chapLevel - topLevel + 1) })));
      if (!outline) starts.push(...hStarts);
      else for (const s of hStarts) if (!starts.some(o => Math.abs(o.idx - s.idx) <= 1)) starts.push(s);
    }
    starts.sort((a, b) => a.idx - b.idx);
    // a heading-made chapter with almost no text (title pages: "By the Author") stays with the chapter before it
    const textBetween = (a, b) => { let n = 0; for (let i = a; i < b; i++) n += blocks[i].type === 'figure' ? 1000 : (blocks[i].text || '').length; return n; };
    // a chapter with almost no text (a part title page, a title page) takes the next section in with it
    for (let k = 0; k < starts.length - 1; k++) {
      const s = starts[k], next = starts[k + 1];
      if (!next.outline && textBetween(s.idx, next.idx) < 150) starts.splice(k + 1, 1);
    }
    // the first heading repeats the book title: no separate front-matter chapter before it
    if (starts.length && fuzzy(starts[0].title) === fuzzy(meta.title) && textBetween(0, starts[0].idx) < 1500) { blocks[starts[0].idx].notoc = true; starts[0].idx = 0; }
    const startAt = new Map(); for (const s of starts) if (!startAt.has(s.idx)) startAt.set(s.idx, s);
    const book = new PRC.Book();
    const firstStart = starts.length ? starts[0].idx : blocks.length;
    const front = blocks.slice(0, firstStart);
    const frontChars = front.reduce((n, b) => n + (b.text ? b.text.length : 0), 0);
    const frontOwn = firstStart > 0 && (frontChars >= 40 || front.some((b) => b.type === 'figure'));
    if (frontOwn || !starts.length) book.chapter(meta.title, 1);
    else if (firstStart > 0) { startAt.set(0, startAt.get(firstStart)); startAt.delete(firstStart); }   // tiny front matter joins chapter 1
    const tl = topLevel || 1;
    let list = null;   // open <ul>/<ol>: { tag, items, chars, start }
    const closeList = () => { if (list) { book.add(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''}>${list.items.join('')}</${list.tag}>`, list.chars); list = null; } };
    blocks.forEach((b, i) => {
      const s = startAt.get(i);
      if (s) {
        closeList(); book.chapter(s.title, Math.max(1, Math.min(3, s.level || 1)));
        if (b.type === 'heading' && (!b.minor || b.promoted) && !b.notoc && fuzzy(b.text) !== fuzzy(s.title) && !fuzzy(s.title).includes(fuzzy(b.text))) book.toc(b.text, Math.min(3, Math.max(1, b.level - tl + 1) + (outline ? 1 : 0)));
      }
      if (b.type === 'li') {
        const tag = b.ordered ? 'ol' : 'ul';
        if (list && list.tag !== tag) closeList();
        if (!list) list = { tag, items: [], chars: 0, start: b.ordered && b.num > 1 && b.num < 1000 ? b.num : 0 };   // numbering continues after a break
        list.items.push(`<li>${tidy(b.html)}</li>`); list.chars += b.text.length;
        return;
      }
      closeList();
      // headings inside a chapter become TOC entries one level below
      if (b.type === 'heading' && !s && (!b.minor || b.promoted) && !b.notoc && b.text.length <= 120) {
        book.toc(b.text, Math.min(3, Math.max(1, b.level - tl + 1) + (outline ? 1 : 0)));
      }
      const html = blockHtml(b);
      if (html) book.add(html, b.type === 'figure' ? (b.caps || []).reduce((n, c) => n + c.text.length, 0) : (b.text || '').length, b.noteId || null);
    });
    closeList();
    return { book, source };
  }

  // ---------- rendering (worker: OffscreenCanvas) ----------
  class OffscreenCanvasFactory {
    create(w, h) { const canvas = new OffscreenCanvas(Math.max(1, w), Math.max(1, h)); return { canvas, context: canvas.getContext('2d') }; }
    reset(cc, w, h) { cc.canvas.width = w; cc.canvas.height = h; }
    destroy(cc) { cc.canvas.width = 0; cc.canvas.height = 0; cc.canvas = null; cc.context = null; }
  }
  // pdf.js' default filter factory needs a DOM document; inside a worker we skip those rare effects
  const noFilters = { addFilter: () => 'none', addHCMFilter: () => 'none', addHighlightHCMFilter: () => 'none', destroy() {} };
  const canRender = () => typeof OffscreenCanvas !== 'undefined';

  async function renderPage(doc, n, scale, factory) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale });
    const cc = factory.create(Math.ceil(vp.width), Math.ceil(vp.height));
    cc.context.fillStyle = '#fff'; cc.context.fillRect(0, 0, cc.canvas.width, cc.canvas.height);
    await page.render({ canvasContext: cc.context, viewport: vp }).promise;
    page.cleanup();
    return cc;
  }
  async function renderRegion(doc, n, bbox, scale, factory) {
    const cc = await renderPage(doc, n, scale, factory);
    let out = cc.canvas;
    if (bbox) {
      const w = Math.max(1, Math.ceil((bbox.x1 - bbox.x0) * scale)), h = Math.max(1, Math.ceil((bbox.y1 - bbox.y0) * scale));
      out = new OffscreenCanvas(w, h); out.getContext('2d').drawImage(cc.canvas, bbox.x0 * scale, bbox.y0 * scale, w, h, 0, 0, w, h);
    }
    // keep figures ≤ 1600 px on the long side
    const big = Math.max(out.width, out.height);
    if (big > 1600) { const s = 1600 / big, c2 = new OffscreenCanvas(Math.round(out.width * s), Math.round(out.height * s)); c2.getContext('2d').drawImage(out, 0, 0, c2.width, c2.height); out = c2; }
    const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    const res = { blob, w: out.width, h: out.height };
    factory.destroy(cc);
    return res;
  }

  // ---------- main ----------
  PRC.pdfToBook = async function (data, opts = {}) {
    const pdfjsLib = root.pdfjsLib;
    const onProgress = opts.onProgress || (() => {});
    const factory = canRender() ? new OffscreenCanvasFactory() : null;
    const params = Object.assign({ data, isEvalSupported: false, disableFontFace: true, verbosity: 0 }, PRC.pdfParams || {});
    if (factory) Object.assign(params, { canvasFactory: factory, isOffscreenCanvasSupported: true, filterFactory: noFilters });
    let doc;
    try { doc = await pdfjsLib.getDocument(params).promise; }
    catch (e) {
      if (e && e.name === 'PasswordException') PRC.fail('drm', 'This PDF is password-protected, so it can’t be opened here.');
      PRC.fail('corrupt', 'This PDF file is damaged and can’t be read' + (e && e.message ? ` (${e.message})` : '') + '.');
    }
    try {
      return await convertDoc(doc, pdfjsLib, opts, onProgress, factory);
    } finally {
      try { await doc.destroy(); } catch (e) { /* ignore */ }
    }
  };

  async function convertDoc(doc, pdfjsLib, opts, onProgress, factory) {
    const t0 = Date.now();
    const nPages = doc.numPages;
    const early = Math.max(3, Math.ceil(nPages * 0.2));
    const [metaRaw, outlineRaw] = await Promise.all([doc.getMetadata().catch(() => ({})), readOutline(doc).catch(() => [])]);
    const pages = [];
    for (let n = 1; n <= nPages; n++) {
      const pg = await extractPage(doc, n, pdfjsLib, n <= early);
      pg.lines = buildLines(pg);
      const oc = orderColumns(pg.lines, pg); pg.lines = oc.lines; pg.cols = oc.cols;
      pg.lines.forEach((l, i) => { l._order = i; });
      pg.chars = pg.items.reduce((s, i) => s + i.str.trim().length, 0);
      delete pg.items;
      pages.push(pg);
      if (n % 4 === 0 || n === nPages) onProgress(0.02 + 0.68 * n / nPages, `Reading page ${n} of ${nPages}`);
    }
    const tExtract = Date.now() - t0;
    // printed contents pages: (a) many internal links, (b) most lines end in page numbers
    const cl = await contentsLinks(doc, pages, early);
    const tocPages = [];
    const extraWords = [];
    for (const pg of pages.slice(0, Math.max(3, Math.ceil(nPages * 0.15)))) {
      const ls = pg.lines; if (ls.length < 6 && !cl.contentsPages.has(pg.n)) continue;
      const numEnd = ls.filter(l => /(^|[\s.·…_])([0-9]{1,4}|[ivxlcdm]{1,6})$/i.test(l.text.trim())).length;
      const hasWord = ls.some(l => /^(table of )?contents|^inhoud|^inhalt|^sommaire|^índice|^indice/i.test(l.text.trim()));
      const follows = tocPages.length && tocPages[tocPages.length - 1] === pg.n - 1;
      if (cl.contentsPages.has(pg.n) || numEnd >= ls.length * 0.5 || ((hasWord || follows) && numEnd >= ls.length * 0.3)) { tocPages.push(pg.n); pg.tocLines = ls.map(l => l.text); extraWords.push(...pg.tocLines); pg.lines = []; }
    }
    for (const n of tocPages) cl.contentsPages.add(n);
    // a short "Contents" page right before a contents page with links belongs to it
    for (const pg of pages.slice(0, early)) if (!cl.contentsPages.has(pg.n) && cl.contentsPages.has(pg.n + 1) && pg.lines.some((l) => /^(table of )?contents$/i.test(l.text.trim()))) {
      cl.contentsPages.add(pg.n); tocPages.push(pg.n); extraWords.push(...pg.lines.map((l) => l.text)); pg.lines = [];
    }
    let st = bodyStats(pages);
    const furn = removeFurniture(pages, st);
    st = bodyStats(pages);
    const sty = styleLines(pages, st);

    // figures: image-only pages and large embedded images
    const figures = [];
    let imageOnly = 0;
    for (const pg of pages) {
      const area = pg.width * pg.height;
      const imgArea = pg.images.reduce((s, b) => s + (b.x1 - b.x0) * (b.y1 - b.y0), 0);
      pg.imgShare = imgArea / area;
      if (pg.chars < 40 && imgArea > area * 0.15) { imageOnly++; figures.push({ page: pg.n, bbox: null, full: true }); pg.lines = []; }
      else for (const b of pg.images) if ((b.x1 - b.x0) * (b.y1 - b.y0) > area * 0.06) figures.push({ page: pg.n, bbox: b, full: false });
    }
    const textPages = pages.filter(p => p.chars >= 40).length;
    const scanned = textPages < nPages * 0.2;

    const blocks = assemble(pages, st, figures);
    const nCaptions = attachCaptions(blocks, st);
    const nVerse = mergeVerse(blocks, st);
    const nSmallCaps = fixSmallCaps(blocks);
    for (const pg of pages) pg.lastY = pg.lines.length ? Math.max(...pg.lines.map(l => l.y)) : 0;
    // places the contents page links to are headings, when they look like titles
    let linkedHeads = 0;
    for (const lk of cl.links) {
      const t = fuzzy(lk.title.replace(/^\s*([0-9]{1,3}|[ivxlc]{1,6})[.):]\s+/i, ''));
      if (!t || t.length < 3) continue;
      const bi = blocks.findIndex((x) => x.page >= lk.page && x.page <= lk.page + 1 && !x.drop && !x.caption && (x.type === 'p' || x.type === 'heading') && x.text.length <= 80 && fuzzy(x.text) === t);
      const b = blocks[bi];
      const nearFigure = b && b.type !== 'heading' && ((blocks[bi - 1] && blocks[bi - 1].type === 'figure') || (blocks[bi + 1] && blocks[bi + 1].type === 'figure'));   // a picture caption
      if (b && !nearFigure) { if (b.type !== 'heading') b.size = b.size || st.bodySize; b.type = 'heading'; b.linked = true; linkedHeads++; }
    }
    const sizes = headingLevels(blocks, st, pages);
    // headings listed side by side on a contents page are siblings: they share the level of the most prominent one
    const linked = blocks.filter((b) => b.linked && b.type === 'heading');
    if (linked.length >= 3) {
      const lv = Math.min(...linked.map((b) => b.level || 9));
      for (const b of linked) { b.level = lv === 9 ? 2 : lv; b.minor = false; }
    }
    const rf = refineBlocks(blocks, st);
    const dh = dehyphenate(blocks, extraWords);
    const nl = linkNotes(blocks);

    const info = metaRaw.info || {};
    const meta = PRC.pickMeta(info.Title, info.Author, opts.fileName);
    const outline = validOutline(outlineRaw, nPages);

    // render figures (OffscreenCanvas); HTML references them as res:<key>
    const images = [];
    const figs = blocks.filter(b => b.type === 'figure');
    if (factory) {
      let k = 0;
      for (const b of figs) {
        try {
          const r = await renderRegion(doc, b.page, b.bbox, b.full ? 1.5 : 2, factory);
          const key = 'p' + b.page + '-' + (k++);
          images.push({ key, blob: r.blob, w: r.w, h: r.h }); b.src = 'res:' + key;
        } catch (e) { b.drop = true; }
        onProgress(0.72 + 0.2 * k / Math.max(1, figs.length), `Pictures ${k} of ${figs.length}`);
      }
    }
    const { book, source } = buildBook(blocks, outline, cl.links, cl.contentsPages, meta);
    const built = book.finish();
    PRC.fixLinks(built.chapters, built.anchors, null);

    // cover: page 1 when it is mostly a picture (else the homepage draws a typographic cover)
    let coverKey = null, thumb = null;
    const p1 = pages[0];
    if (p1 && (p1.imgShare > 0.35 || (p1.chars < 40 && p1.imgShare > 0.15))) {
      const f = figs.find((b) => b.page === 1 && b.full && b.src);
      if (f) coverKey = f.src.slice(4);
      if (factory) {
        try {
          const page = await doc.getPage(1); const w = page.getViewport({ scale: 1 }).width; page.cleanup();
          const cc = await renderPage(doc, 1, 600 / w, factory);
          thumb = await PRC.makeThumb(cc.canvas);
          factory.destroy(cc);
        } catch (e) { thumb = null; }
      }
    }
    const sample = blocks.slice(0, 300).map((b) => b.text || '').join(' ');
    meta.lang = PRC.normLang(info.Language) || PRC.guessLang(sample);
    const warnings = [];
    if (scanned) warnings.push('scanned-pdf');
    if (!built.toc.length) warnings.push('no-toc');
    const counts = {}; for (const b of blocks) counts[b.type] = (counts[b.type] || 0) + 1;
    return {
      meta, toc: built.toc, chapters: built.chapters, images, coverKey, thumb, warnings, anchors: built.anchors,
      debug: { pages: nPages, ms: Date.now() - t0, extractMs: tExtract, bodySize: +st.bodySize.toFixed(2), headingSizes: sizes, furniture: furn.removed,
        tocPagesDropped: tocPages, contentsLinks: cl.links.length, linkedHeadings: linkedHeads, imageOnlyPages: imageOnly, scanned, twoColumnPages: pages.filter(p => p.cols === 2).length,
        blocks: counts, dehyphen: dh, notes: nl, quotes: rf.quotes, styles: sty, captions: nCaptions, verseLines: nVerse, smallCaps: nSmallCaps,
        pictureText: pages.reduce((n, p) => n + (p.picText || 0), 0), pictureTexts: opts.debugLines ? pages.filter((p) => p.picTexts).map((p) => p.n + ': ' + p.picTexts.join(' | ')) : undefined, vectorFigures: figures.filter((f) => f.bbox && f.bbox.vector).length, chapterSource: source, outlineEntries: outlineRaw.length, outlineValid: !!outline,
        pageLines: opts.debugLines ? pages.map((p) => ({ n: p.n, left: p.left, right: p.right, h: p.height, lines: p.lines.map((l) => ({ t: l.text, x0: +l.x0.toFixed(1), x1: +l.x1.toFixed(1), y: +l.y.toFixed(1), sz: +l.size.toFixed(2), f: l.font, b: l.bold, i: l.italic, k: l.kind, c: l.centered })) })) : undefined },
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);
