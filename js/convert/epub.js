/* Paper Reader converter: EPUB (2 and 3) → ConvertedBook parts. Needs JSZip (vendor/jszip.min.js).
 *
 * container.xml → OPF (metadata, manifest, spine) → nav.xhtml or toc.ncx → each spine file through the
 * shared sanitizer. Publisher CSS and fonts are dropped; only structure survives.
 *
 * Two modes:
 *   normal   one chapter per spine file (files that only continue the previous one are merged), TOC from nav
 *   repair   for EPUBs that were made from PDFs: one file per printed page, page-break markers, inline font
 *            sizes instead of headings, running headers, OCR text. All files become one flow; headers,
 *            contents pages and page numbers are dropped; headings come from font sizes; chapters are
 *            re-detected (PRC.splitByHeadings / PRC.ocrRepair).
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});

  function dirOf(p) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i + 1); }
  /** Resolve href (relative to the file at base) to a zip path; returns { path, frag } or null for remote URLs. */
  function resolve(base, href) {
    href = String(href || '').trim();
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;   // http:, mailto:, data:, …
    let frag = '';
    const h = href.indexOf('#'); if (h >= 0) { frag = href.slice(h + 1); href = href.slice(0, h); }
    href = href.replace(/\?.*$/, '');
    let path;
    if (!href) path = base;
    else {
      try { href = decodeURIComponent(href); } catch (e) { /* keep raw */ }
      const parts = (href.startsWith('/') ? href.slice(1) : dirOf(base) + href).split('/');
      const out = [];
      for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }
      path = out.join('/');
    }
    try { frag = decodeURIComponent(frag); } catch (e) { /* keep */ }
    return { path, frag };
  }
  PRC.resolvePath = resolve;

  async function readText(zip, path) {
    const f = zip.file(path) || findCI(zip, path);
    if (!f) return null;
    const bytes = await f.async('uint8array');
    return PRC.decodeXmlBytes(bytes);
  }
  function findCI(zip, path) {           // some EPUBs get the case of file names wrong
    const low = path.toLowerCase();
    let hit = null; zip.forEach((p, f) => { if (!hit && p.toLowerCase() === low) hit = f; });
    return hit;
  }
  /** Decode XML/HTML bytes honouring BOMs and an encoding="…" declaration. */
  PRC.decodeXmlBytes = function (bytes) {
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 300));
    const m = head.match(/encoding=["']([\w-]+)["']/i) || head.match(/charset=["']?([\w-]+)/i);
    let enc = m ? m[1].toLowerCase() : 'utf-8';
    try { return new TextDecoder(enc).decode(bytes); } catch (e) { return new TextDecoder('utf-8').decode(bytes); }
  };

  PRC.epubToBook = async function (buf, opts) {
    const progress = opts.onProgress || (() => {});
    let zip;
    try { zip = await JSZip.loadAsync(buf); } catch (e) { PRC.fail('corrupt', 'This EPUB file is damaged or not really an EPUB (it could not be unzipped).'); }

    // DRM: encrypted content (font obfuscation alone is fine)
    const encXml = await readText(zip, 'META-INF/encryption.xml');
    if (zip.file('META-INF/rights.xml') || (encXml && PRC.findAll(PRC.parseHTML(encXml, { xml: true }), (n) => n.t === 'encryptionmethod')
      .some((n) => !/idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/.test(n.a.algorithm || '')))) {
      PRC.fail('drm', 'This book is protected with DRM, so it can’t be opened here. Books bought from stores often are; DRM-free EPUBs work.');
    }

    // container → OPF
    let opfPath = null;
    const cont = await readText(zip, 'META-INF/container.xml');
    if (cont) { const rf = PRC.findNode(PRC.parseHTML(cont, { xml: true }), (n) => n.t === 'rootfile'); if (rf) opfPath = rf.a['full-path']; }
    if (!opfPath || !(zip.file(opfPath) || findCI(zip, opfPath))) zip.forEach((p) => { if (!opfPath && /\.opf$/i.test(p)) opfPath = p; });
    if (!opfPath) PRC.fail('corrupt', 'This EPUB has no package file (content.opf), so its chapters can’t be found.');
    const opf = PRC.parseHTML(await readText(zip, opfPath), { xml: true });

    // metadata
    const md = PRC.findNode(opf, (n) => n.t === 'metadata') || opf;
    const txt = (t) => { const n = PRC.findNode(md, (x) => x.t === t); return n ? PRC.clean(PRC.nodeText(n)) : ''; };
    const creators = PRC.findAll(md, (x) => x.t === 'creator').map((n) => PRC.clean(PRC.nodeText(n))).filter(Boolean);
    const metaTags = PRC.findAll(md, (x) => x.t === 'meta');

    // manifest + spine
    const manifest = new Map();
    for (const it of PRC.findAll(opf, (n) => n.t === 'item')) {
      const r = resolve(opfPath, it.a.href); if (!r) continue;
      manifest.set(it.a.id, { id: it.a.id, path: r.path, type: (it.a['media-type'] || '').toLowerCase(), props: it.a.properties || '' });
    }
    const spineEl = PRC.findNode(opf, (n) => n.t === 'spine');
    let spine = spineEl ? PRC.findAll(spineEl, (n) => n.t === 'itemref').map((r) => manifest.get(r.a.idref)).filter(Boolean) : [];
    spine = spine.filter((it) => /x?html|xml/.test(it.type) || /\.x?html?$/i.test(it.path));
    if (!spine.length) {                    // broken spine: fall back to every HTML file in name order
      zip.forEach((p) => { if (/\.x?html?$/i.test(p) && !/nav\.x?html$/i.test(p)) spine.push({ path: p, type: 'application/xhtml+xml', props: '' }); });
      spine.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    }
    if (!spine.length) PRC.fail('empty', 'This EPUB has no readable chapters.');

    // table of contents: EPUB3 nav, else NCX
    let toc = [];
    const navItem = [...manifest.values()].find((m) => /\bnav\b/.test(m.props));
    if (navItem) toc = await readNav(zip, navItem.path);
    if (!toc.length) {
      const ncxId = spineEl && spineEl.a.toc;
      const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => /dtbncx/.test(m.type));
      if (ncx) toc = await readNcx(zip, ncx.path);
    }

    // cover image
    let coverPath = null;
    const ci = [...manifest.values()].find((m) => /\bcover-image\b/.test(m.props));
    if (ci) coverPath = ci.path;
    if (!coverPath) { const mc = metaTags.find((m) => (m.a.name || '').toLowerCase() === 'cover'); if (mc && manifest.get(mc.a.content)) coverPath = manifest.get(mc.a.content).path; }
    if (!coverPath) { const g = [...manifest.values()].find((m) => /^image\//.test(m.type) && /cover/i.test(m.id + ' ' + m.path)); if (g) coverPath = g.path; }

    // parse every spine file (keeps trees in memory: fine for books; frees as we go below)
    const docs = [];
    for (let i = 0; i < spine.length; i++) {
      const src = await readText(zip, spine[i].path);
      docs.push({ path: spine[i].path, tree: src == null ? null : PRC.parseHTML(src) });
      if (i % 10 === 0) progress(0.05 + 0.35 * i / spine.length, 'Reading chapters');
    }

    // link targets: every #fragment some link or the TOC points at, plus each file's start
    const targets = new Map(); let nT = 0;
    const want = (path, frag) => { const k = path + '#' + (frag || ''); if (!targets.has(k)) targets.set(k, 'x' + (++nT)); return targets.get(k); };
    for (const d of docs) if (d.tree) for (const a of PRC.findAll(d.tree, (n) => n.t === 'a' && n.a.href)) {
      const r = resolve(d.path, a.a.href); if (r && r.frag) want(r.path, r.frag);
    }
    for (const t of toc) { const r = resolve(t.base, t.href); if (r) { t.target = want(r.path, r.frag); t.path = r.path; } }
    docs.forEach((d) => { d.startId = want(d.path, ''); });

    // CSS (only for size/bold/italic/centre/hidden hints), cached per stylesheet path.
    // Embedded fonts tell bold/italic apart too ("font-family: f2" where f2 is an italic font file).
    const cssCache = new Map(), facesCache = new Map(), fontFileCache = new Map();
    const BOLD_NAME = /bold|black|heavy|semibold|demibold/i, ITAL_NAME = /italic|oblique|[-_]it\b/i;
    const facesOf = async (text, base) => {
      const out = [];
      for (const f of PRC.fontFaces(text)) {
        let st = null;
        if (f.weight || f.style) st = { bold: /bold|bolder|[6-9]00/.test(f.weight), italic: /italic|oblique/.test(f.style) };
        else {
          for (const u of f.src) {
            const r = resolve(base, u); if (!r) continue;
            if (!fontFileCache.has(r.path)) {
              const file = zip.file(r.path) || findCI(zip, r.path);
              fontFileCache.set(r.path, file ? PRC.fontFileStyle(await file.async('uint8array')) : null);
            }
            st = fontFileCache.get(r.path); if (st) break;
          }
          const nm = f.family + ' ' + f.src.join(' ');
          if (!st && (BOLD_NAME.test(nm) || ITAL_NAME.test(nm))) st = { bold: BOLD_NAME.test(nm), italic: ITAL_NAME.test(nm) };
        }
        if (st) out.push([f.family, st]);
      }
      return out;
    };
    const cssFor = async (d) => {
      const texts = [], fonts = [];
      for (const href of d.tree.links) {
        const r = resolve(d.path, href); if (!r) continue;
        if (!cssCache.has(r.path)) { const t = (await readText(zip, r.path)) || ''; cssCache.set(r.path, t); facesCache.set(r.path, /@font-face/i.test(t) ? await facesOf(t, r.path) : []); }
        texts.push(cssCache.get(r.path)); fonts.push(...facesCache.get(r.path));
      }
      for (const t of d.tree.css) { texts.push(t); if (/@font-face/i.test(t)) fonts.push(...await facesOf(t, d.path)); }
      if (!texts.length) return null;
      const idx = PRC.parseCSS(texts.join('\n'));
      if (fonts.length) idx.fonts = new Map(fonts);
      return idx;
    };

    // images referenced by the text
    const images = new Map(); let nI = 0;
    const imgKey = (path) => { if (!images.has(path)) images.set(path, 'i' + (++nI)); return images.get(path); };

    // sanitize
    const all = [];
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i]; if (!d.tree) continue;
      const css = await cssFor(d);
      const san = new PRC.Sanitizer({
        css,
        img: (src) => { const r = resolve(d.path, src); return r && (zip.file(r.path) || findCI(zip, r.path)) ? imgKey(r.path) : null; },
        link: (href) => {
          const r = resolve(d.path, href); if (!r) return null;
          const k = r.path + '#' + (r.frag || '');
          return targets.has(k) ? '#' + targets.get(k) : null;
        },
        target: (id) => targets.get(d.path + '#' + id) || null,
      });
      san.file = i;
      san.pendingIds.push(d.startId);
      const body = PRC.findNode(d.tree, (n) => n.t === 'body') || d.tree;
      san.walk(body);
      if (!san.blocks.length && san.pendingIds.length) d.orphanIds = san.pendingIds;   // empty file: its ids move to the next block
      for (const b of san.blocks) all.push(b);
      if (d.orphanIds) d.orphanIds = d.orphanIds.slice();
      docs[i].nBlocks = san.blocks.length;
      d.firstBlock = all.length - san.blocks.length;
      d.tree = null;
      if (i % 10 === 0) progress(0.4 + 0.3 * i / docs.length, 'Cleaning up text');
    }
    // ids of empty files point at the next block
    let carry = [];
    for (let i = 0; i < docs.length; i++) {
      if (docs[i].orphanIds) carry.push(...docs[i].orphanIds);
      else if (carry.length && docs[i].nBlocks) { all[docs[i].firstBlock].ids = carry.concat(all[docs[i].firstBlock].ids); carry = []; }
    }

    // a book set entirely in a bold (or italic) font: no <strong>/<em> on every paragraph
    PRC.relativeStyles(all);

    const title0 = txt('title');
    const warnings = [];
    const textChars = all.reduce((n, b) => n + b.text.length, 0);
    if (!textChars && !images.size) PRC.fail('empty', 'This EPUB contains no text.');

    // decide mode: does this EPUB look like a converted PDF?
    const pbCount = all.filter((b) => b.pb).length;
    const docTexts = docs.filter((d) => d.nBlocks).map((d, i) => 0);
    const explicitChars = all.filter((b) => b.explicit).reduce((n, b) => n + b.text.length, 0);
    const perFileChars = PRC.median(docs.map((d) => all.slice(d.firstBlock, d.firstBlock + (d.nBlocks || 0)).reduce((n, b) => n + b.text.length, 0)));
    const usefulToc = toc.filter((t) => t.target && t.title && !/^\d+$/.test(t.title));
    const pagePerFile = docs.length >= 15 && perFileChars < 4000 && usefulToc.length < Math.max(3, docs.length * 0.05);
    const repair = pagePerFile || pbCount >= 5 || explicitChars > textChars * 0.6;
    void docTexts;

    const book = new PRC.Book();
    const aliases = new Map();
    let mode = 'normal', info = {};
    if (repair) {
      mode = 'repair';
      info.furniture = PRC.dropFurniture(all);
      const cp = PRC.dropContentsPages(all);
      info.contentsPages = cp.dropped;
      const ocr = PRC.isOcrFlow(all);
      if (!ocr) info.tidy = PRC.tidyPrintBlocks(all);
      info.sizes = PRC.sizeHeadings(all);
      info.linkedHeadings = PRC.headingsFromLinks(all, cp.linked);
      let flow = all;
      if (ocr) {
        const r = PRC.ocrRepair(all); flow = r.blocks; info.ocr = r.stats; mode = 'repair-ocr';
        warnings.push('ocr-text');
      }
      // chapter starts: the TOC where it still points at real places with real titles, else headings
      const idToIdx = new Map(); flow.forEach((b, i) => { if (!b.drop) for (const id of b.ids || []) idToIdx.set(id, i); });
      const live = flow.filter((b) => !b.drop);
      const liveIdx = new Map(live.map((b, i) => [b, i]));
      let starts = [];
      for (const t of toc) {
        if (!t.target || t.level > 2) continue;
        const i = idToIdx.get(t.target); if (i == null) continue;
        const li = liveIdx.get(flow[i]); if (li == null) continue;
        starts.push({ i: li, title: t.title, level: t.level });
      }
      const distinct = new Set(starts.map((s) => s.i)).size;
      const hasHeads = live.filter((b) => /^h[1-3]$/.test(b.tag)).length >= 2;
      if (distinct < 3 || (hasHeads && starts.every((s) => /^(part|chapter|section|book)?\s*[\divxlc]*$/i.test(s.title.trim())))) starts = [];
      else { // dedupe same spot
        const seen = new Set(); starts = starts.filter((s) => (seen.has(s.i) ? false : seen.add(s.i)));
      }
      info.split = PRC.splitByHeadings(book, flow, { starts: starts.length ? starts : null, frontTitle: PRC.pickMeta(title0, creators.join(' & '), opts.fileName).title, aliases });
      info.chapterSource = starts.length ? 'nav' : 'headings';
    } else {
      // normal: one chapter per spine file; a file with no TOC entry that doesn't open with a heading continues the previous one
      const tocByPath = new Map();
      for (const t of toc) if (t.path && !tocByPath.has(t.path)) tocByPath.set(t.path, t);
      let prevHadBlocks = false;
      docs.forEach((d, i) => {
        const bs = all.slice(d.firstBlock, d.firstBlock + (d.nBlocks || 0)).filter((b) => !b.drop);
        if (!bs.length) return;
        const t = tocByPath.get(d.path);
        const first = bs[0];
        const continues = prevHadBlocks && !t && !/^h[1-4]$/.test(first.tag) && first.tag !== 'figure' && toc.length > 0;
        if (!continues) {
          const head = bs.find((b) => /^h[1-3]$/.test(b.tag));
          const title = (t && t.title) || (head && head.text.slice(0, 120)) || (i === 0 && first.tag === 'figure' ? 'Cover' : '');
          book.chapter(title, null);
        }
        for (const b of bs) {
          if (!toc.length && /^h[1-3]$/.test(b.tag) && b.text.length <= 120) book.toc(b.text, +b.tag[1]);
          book.add(PRC.blockHtml(b), b.text.length, b.ids[0]);
          if (b.ids.length > 1) for (const x of b.ids.slice(1)) aliases.set(x, b.ids[0]);
        }
        prevHadBlocks = true;
      });
      info.chapterSource = toc.length ? 'nav' : 'headings';
    }

    const built = book.finish();
    PRC.fixLinks(built.chapters, built.anchors, aliases);
    // TOC from the nav (normal mode) mapped through anchors; repair mode uses the builder's TOC
    if (mode === 'normal' && toc.length) {
      const out = [];
      for (const t of toc) {
        const id = t.target && (built.anchors[t.target] ? t.target : aliases.get(t.target));
        const a = id && built.anchors[id];
        if (a && t.title) out.push({ title: t.title, level: Math.min(3, t.level), ch: a.ch, b: a.b });
      }
      built.toc = out.length ? out : built.toc;
    }
    if (!built.toc.length) warnings.push('no-toc');

    // load the images that are actually used (+ cover)
    progress(0.75, 'Images');
    const used = new Set();
    for (const c of built.chapters) for (const m of c.html.matchAll(/src="res:([^"]+)"/g)) used.add(m[1]);
    let coverKey = null;
    if (coverPath && (zip.file(coverPath) || findCI(zip, coverPath))) { coverKey = imgKey(coverPath); used.add(coverKey); }
    const imgs = [];
    let k = 0;
    for (const [path, key] of images) {
      if (!used.has(key)) continue;
      const f = zip.file(path) || findCI(zip, path);
      if (!f) continue;
      const bytes = await f.async('uint8array');
      const blob = new Blob([bytes], { type: PRC.mimeOf(path) });
      const fit = await PRC.fitImage(blob);
      imgs.push({ key, blob: fit.blob, w: fit.w, h: fit.h });
      if (++k % 5 === 0) progress(0.75 + 0.2 * k / used.size, 'Images');
    }
    // no declared cover: a first chapter that is just one picture is the cover
    if (!coverKey && built.chapters[0]) {
      // (also when more front matter follows it, as in EPUBs made from scanned/printed PDFs)
      const m = built.chapters[0].html.match(/^<figure[^>]*><img src="res:([^"]+)"/);
      if (m && (built.chapters[0].chars < 200 || mode !== 'normal')) coverKey = m[1];
    }
    const cover = coverKey && imgs.find((i) => i.key === coverKey);
    if (coverKey && !cover) coverKey = null;
    const thumb = cover ? await PRC.makeThumb(cover.blob) : null;

    const meta = PRC.pickMeta(title0, creators.join(' & '), opts.fileName);
    const sample = built.chapters.slice(0, 5).map((c) => PRC.textOf(c.html)).join(' ');
    meta.lang = PRC.normLang(txt('language')) || PRC.guessLang(sample);
    return { meta, toc: built.toc, chapters: built.chapters, images: imgs, coverKey, thumb, warnings, anchors: built.anchors, debug: { mode, info, spine: docs.length, toc: toc.length } };
  };

  /* EPUB3 nav document → [{ title, href, base, level }] */
  async function readNav(zip, path) {
    const src = await readText(zip, path); if (!src) return [];
    const tree = PRC.parseHTML(src);
    const nav = PRC.findNode(tree, (n) => n.t === 'nav' && /\btoc\b/.test(n.a['epub:type'] || n.a.role || '')) || PRC.findNode(tree, (n) => n.t === 'nav');
    if (!nav) return [];
    const out = [];
    const walk = (ol, level) => {
      for (const li of ol.c) {
        if (typeof li === 'string' || li.t !== 'li') continue;
        const a = li.c.find((x) => typeof x !== 'string' && (x.t === 'a' || x.t === 'span'));
        if (a) out.push({ title: PRC.clean(PRC.nodeText(a)), href: a.a.href || '', base: path, level });
        const sub = li.c.find((x) => typeof x !== 'string' && x.t === 'ol');
        if (sub) walk(sub, level + 1);
      }
    };
    const ol = PRC.findNode(nav, (n) => n.t === 'ol');
    if (ol) walk(ol, 1);
    return out.filter((t) => t.href);
  }

  /* EPUB2 NCX → same shape */
  async function readNcx(zip, path) {
    const src = await readText(zip, path); if (!src) return [];
    const tree = PRC.parseHTML(src, { xml: true });
    const map = PRC.findNode(tree, (n) => n.t === 'navmap'); if (!map) return [];
    const out = [];
    const walk = (el, level) => {
      for (const np of el.c) {
        if (typeof np === 'string' || np.t !== 'navpoint') continue;
        const label = PRC.findNode(np, (n) => n.t === 'navlabel');
        const content = np.c.find((x) => typeof x !== 'string' && x.t === 'content');
        if (content) out.push({ title: PRC.clean(label ? PRC.nodeText(label) : ''), href: content.a.src || '', base: path, level });
        walk(np, level + 1);
      }
    };
    walk(map, 1);
    return out.filter((t) => t.href);
  }
})(typeof self !== 'undefined' ? self : globalThis);
