/* Paper Reader converter: Markdown, Word (.docx), HTML and FB2 → book (worker-side).
 * All of them become HTML (marked / mammoth / the file itself / a small FB2 mapping), go through the shared
 * sanitizer (js/convert/html.js) and are split into chapters at headings (PRC.splitByHeadings).
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});

  /** Turn a parsed HTML tree into book parts (shared by md/docx/html/fb2). */
  async function treeToBook(tree, o) {
    // link targets: every id that some #fragment link points to
    const hrefs = new Set();
    for (const a of PRC.findAll(tree, (n) => n.t === 'a' && (n.a.href || n.a['l:href'] || n.a['xlink:href']))) {
      const h = a.a.href || a.a['l:href'] || a.a['xlink:href'];
      if (h[0] === '#' && h.length > 1) hrefs.add(safeDecode(h.slice(1)));
    }
    const ids = new Map(); let n = 0;
    for (const h of hrefs) ids.set(h, 'x' + (++n));
    const images = o.images || new Map();     // key → { blob }
    const san = new PRC.Sanitizer({
      css: o.css || null,
      img: (src) => o.img ? o.img(src) : null,
      link: (href) => (href[0] === '#' && ids.has(safeDecode(href.slice(1))) ? '#' + ids.get(safeDecode(href.slice(1))) : null),
      target: (id) => ids.get(id) || null,
    });
    san.walk(tree);
    const blocks = san.blocks;
    if (!blocks.some((b) => b.text || b.tag === 'figure')) PRC.fail('empty', 'No readable text was found in this file.');
    const book = new PRC.Book();
    const aliases = new Map();
    const split = PRC.splitByHeadings(book, blocks, { frontTitle: o.meta.title, aliases });
    const built = book.finish();
    PRC.fixLinks(built.chapters, built.anchors, aliases);
    // images actually used
    const used = new Set(); for (const c of built.chapters) for (const m of c.html.matchAll(/src="res:([^"]+)"/g)) used.add(m[1]);
    const imgs = [];
    for (const [key, im] of images) {
      if (!used.has(key)) continue;
      const fit = await PRC.fitImage(im.blob);
      imgs.push({ key, blob: fit.blob, w: fit.w, h: fit.h });
    }
    const sample = built.chapters.slice(0, 4).map((c) => PRC.textOf(c.html)).join(' ');
    o.meta.lang = PRC.normLang(o.meta.lang) || PRC.guessLang(sample);
    const warnings = built.toc.length ? [] : ['no-toc'];
    return { meta: o.meta, toc: built.toc, chapters: built.chapters, images: imgs, coverKey: null, thumb: null, warnings, anchors: built.anchors, debug: { split } };
  }
  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  /** data:image/...;base64 URIs (single-file HTML, Markdown) become image blobs. */
  function dataImages() {
    const images = new Map(); let n = 0;
    const img = (src) => {
      const m = /^data:(image\/[\w+.-]+)(;base64)?,(.*)$/is.exec(src || '');
      if (!m) return null;
      try {
        let bytes;
        if (m[2]) { const bin = atob(m[3].replace(/\s+/g, '')); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); }
        else bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
        const key = 'i' + (++n); images.set(key, { blob: new Blob([bytes], { type: m[1] }) });
        return key;
      } catch (e) { return null; }
    };
    return { images, img };
  }

  /* ── Markdown ── */
  PRC.mdToBook = async function (bytes, opts) {
    let { text } = PRC.decodeText(bytes);
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const fm = {};
    const m = text.match(/^---\n([\s\S]*?)\n(---|\.\.\.)\n/);
    if (m) {
      text = text.slice(m[0].length);
      for (const line of m[1].split('\n')) { const kv = line.match(/^(\w+):\s*["']?(.*?)["']?\s*$/); if (kv) fm[kv[1].toLowerCase()] = kv[2]; }
    }
    opts.onProgress(0.3, 'Reading Markdown');
    // footnotes ([^1] … [^1]: text) are not part of marked: turn them into links + notes
    const notes = [];
    text = text.replace(/^\[\^([^\]\s]+)\]:[ \t]*(.*(?:\n(?:[ \t]{2,}).*)*)/gm, (m, id, body) => { notes.push([id, body.replace(/\s+/g, ' ').trim()]); return ''; });
    const noteIds = new Map(notes.map(([id], i) => [id, i + 1]));
    if (notes.length) text = text.replace(/\[\^([^\]\s]+)\](?!:)/g, (m, id) => (noteIds.has(id) ? `<sup><a href="#fn-${noteIds.get(id)}">${noteIds.get(id)}</a></sup>` : m));
    let html = marked.parse(text, { gfm: true, async: false });
    for (const [id, body] of notes) html += `<aside epub:type="footnote" id="fn-${noteIds.get(id)}"><p>${noteIds.get(id)}. ${marked.parseInline(body)}</p></aside>`;
    const tree = PRC.parseHTML(html);
    const h1 = PRC.findAll(tree, (n) => n.t === 'h1');
    const meta = PRC.pickMeta(fm.title || (h1.length === 1 ? PRC.nodeText(h1[0]) : ''), fm.author || fm.authors || '', opts.fileName);
    if (!fm.title && h1.length === 1) meta.titleSource = 'content';
    meta.lang = fm.lang || fm.language || '';
    const di = dataImages();
    return treeToBook(tree, { meta, img: di.img, images: di.images });
  };

  /* ── HTML ── */
  PRC.htmlToBook = async function (bytes, opts) {
    const src = PRC.decodeXmlBytes(bytes);
    const tree = PRC.parseHTML(src);
    let body = PRC.findNode(tree, (n) => n.t === 'body') || tree;
    // saved web pages: prefer the article/main part when it holds most of the text
    const total = PRC.nodeText(body).replace(/\s+/g, ' ').length;
    const main = PRC.findNode(body, (n) => n.t === 'article' || n.t === 'main' || n.a.role === 'main');
    if (main && PRC.nodeText(main).replace(/\s+/g, ' ').length > total * 0.5) body = main;
    // page chrome in saved web pages
    body = prune(body, (n) => n.t === 'nav' || n.a.role === 'navigation' || n.a.role === 'banner' || n.a.role === 'contentinfo' || (n.t === 'footer' && body !== tree));
    const metaTitle = tree.metas['dc.title'] || tree.metas['og:title'] || tree.title;
    const meta = PRC.pickMeta(metaTitle, tree.metas.author || tree.metas['dc.creator'] || '', opts.fileName);
    meta.lang = tree.lang || tree.metas['dc.language'] || '';
    const di = dataImages();
    return treeToBook(body, { meta, css: tree.css.length ? PRC.parseCSS(tree.css.join('\n')) : null, img: di.img, images: di.images });
  };
  function prune(node, drop) {
    if (typeof node === 'string') return node;
    return { t: node.t, a: node.a, c: node.c.filter((k) => typeof k === 'string' || !drop(k)).map((k) => prune(k, drop)) };
  }

  /* ── Word (.docx) via mammoth ── */
  PRC.docxToBook = async function (buf, opts) {
    let zip;
    try { zip = await JSZip.loadAsync(buf); } catch (e) { PRC.fail('corrupt', 'This Word file is damaged (it could not be unzipped).'); }
    if (!zip.file('word/document.xml')) PRC.fail('unsupported', 'This doesn’t look like a Word document (.docx).');
    if (zip.file('EncryptionInfo') || zip.file('EncryptedPackage')) PRC.fail('drm', 'This Word document is password-protected.');
    let title = '', author = '';
    const core = zip.file('docProps/core.xml');
    if (core) {
      const t = PRC.parseHTML(await core.async('string'), { xml: true });
      const g = (name) => { const n = PRC.findNode(t, (x) => x.t === name); return n ? PRC.clean(PRC.nodeText(n)) : ''; };
      title = g('title'); author = g('creator');
    }
    opts.onProgress(0.2, 'Reading Word document');
    const images = new Map(); let n = 0;
    const result = await mammoth.convertToHtml({ arrayBuffer: buf }, {
      convertImage: mammoth.images.imgElement(async (image) => {
        const data = await image.read();
        const key = 'i' + (++n);
        images.set(key, { blob: new Blob([data], { type: image.contentType || 'image/png' }) });
        return { src: 'pr-img:' + key };
      }),
      styleMap: ['p[style-name=\'Title\'] => h1:fresh', 'p[style-name=\'Subtitle\'] => p.subtitle:fresh', 'p[style-name=\'Quote\'] => blockquote > p:fresh', 'p[style-name=\'Intense Quote\'] => blockquote > p:fresh'],
    });
    opts.onProgress(0.7, 'Cleaning up text');
    const tree = PRC.parseHTML(result.value);
    const meta = PRC.pickMeta(title, author, opts.fileName);
    // mammoth footnotes: <li id="footnote-1"> … → notes
    for (const li of PRC.findAll(tree, (x) => x.t === 'li' && /^(foot|end)note-\d+$/.test(x.a.id || ''))) li.a['epub:type'] = 'footnote';
    for (const ol of PRC.findAll(tree, (x) => x.t === 'ol' && x.c.some((k) => typeof k !== 'string' && k.a['epub:type'] === 'footnote'))) ol.a['epub:type'] = 'footnotes';
    return treeToBook(tree, { meta, img: (src) => (/^pr-img:/.test(src) ? src.slice(7) : null), images });
  };

  /* ── FictionBook 2 ── */
  PRC.fb2ToBook = async function (buf, opts) {
    let bytes = new Uint8Array(buf);
    if (bytes[0] === 0x50 && bytes[1] === 0x4B) {                 // .fb2.zip
      const zip = await JSZip.loadAsync(buf); let f = null;
      zip.forEach((p, e) => { if (!f && /\.fb2$/i.test(p)) f = e; });
      if (!f) PRC.fail('unsupported', 'This zip file doesn’t contain an FB2 book.');
      bytes = await f.async('uint8array');
    }
    const x = PRC.parseHTML(PRC.decodeXmlBytes(bytes), { xml: true });
    const fb = PRC.findNode(x, (n) => n.t === 'fictionbook');
    if (!fb) PRC.fail('corrupt', 'This FB2 file is damaged.');
    const ti = PRC.findNode(fb, (n) => n.t === 'title-info') || { c: [] };
    const tx = (node, t) => { const n = PRC.findNode(node, (y) => y.t === t); return n ? PRC.clean(PRC.nodeText(n)) : ''; };
    const authors = PRC.findAll(ti, (n) => n.t === 'author').map((a) => PRC.clean([tx(a, 'first-name'), tx(a, 'middle-name'), tx(a, 'last-name')].join(' ')) || tx(a, 'nickname')).filter(Boolean);
    const meta = PRC.pickMeta(tx(ti, 'book-title'), authors.join(' & '), opts.fileName);
    meta.lang = tx(ti, 'lang');
    // binaries (images)
    const bins = new Map();
    for (const b of PRC.findAll(fb, (n) => n.t === 'binary')) bins.set(b.a.id, b);
    const images = new Map(); let n = 0; const keyOf = new Map();
    const img = (src) => {
      const id = String(src || '').replace(/^#/, '');
      if (keyOf.has(id)) return keyOf.get(id);
      const b = bins.get(id); if (!b) return null;
      try {
        const bin = atob(PRC.nodeText(b).replace(/\s+/g, '')); const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const key = 'i' + (++n); images.set(key, { blob: new Blob([u8], { type: b.a['content-type'] || 'image/jpeg' }) }); keyOf.set(id, key);
        return key;
      } catch (e) { return null; }
    };
    // map FB2 elements to HTML-ish nodes
    const conv = (node, depth, notes) => {
      if (typeof node === 'string') return node;
      const kids = (d) => node.c.map((k) => conv(k, d, notes)).filter((k) => k !== null);
      const href = node.a['l:href'] || node.a['xlink:href'] || node.a.href;
      switch (node.t) {
        case 'section': {
          const el = { t: notes ? 'aside' : 'div', a: { id: node.a.id || '' }, c: kids(depth + 1) };
          if (notes) el.a['epub:type'] = 'footnote';
          return el;
        }
        case 'title': {
          if (notes) return { t: 'span', a: {}, c: [PRC.clean(PRC.nodeText(node)) + ' '] };
          // title lines (<p>s) become one heading with line breaks
          const ps = node.c.filter((k) => typeof k !== 'string' && k.t === 'p');
          const inl = ps.length ? ps.flatMap((p, i) => (i ? [{ t: 'br', a: {}, c: [] }] : []).concat(p.c.map((k) => conv(k, depth, notes)).filter((k) => k !== null))) : kids(depth);
          return { t: 'h' + Math.min(4, Math.max(1, depth)), a: {}, c: inl };
        }
        case 'subtitle': return { t: 'h4', a: {}, c: kids(depth) };
        case 'p': return { t: 'p', a: { id: node.a.id || '' }, c: kids(depth) };
        case 'emphasis': return { t: 'em', a: {}, c: kids(depth) };
        case 'strong': return { t: 'strong', a: {}, c: kids(depth) };
        case 'sup': case 'sub': case 'code': return { t: node.t, a: {}, c: kids(depth) };
        case 'strikethrough': return { t: 'span', a: {}, c: kids(depth) };
        case 'empty-line': return null;
        case 'epigraph': case 'cite': return { t: 'blockquote', a: {}, c: kids(depth) };
        case 'poem': return { t: 'blockquote', a: {}, c: kids(depth) };
        case 'stanza': return { t: 'p', a: {}, c: node.c.filter((v) => typeof v !== 'string').flatMap((v, i) => (i ? [{ t: 'br', a: {}, c: [] }] : []).concat(conv(v, depth, notes).c || [])) };
        case 'v': return { t: 'span', a: {}, c: kids(depth) };
        case 'text-author': return { t: 'p', a: { class: 'attrib' }, c: ['— ', ...kids(depth)] };
        case 'image': return { t: 'img', a: { src: href || '' }, c: [] };
        case 'a': return { t: 'a', a: { href: href || '' }, c: kids(depth) };
        case 'table': case 'tr': case 'td': case 'th': return { t: node.t, a: {}, c: kids(depth) };
        default: return { t: 'span', a: {}, c: kids(depth) };
      }
    };
    const bodies = fb.c.filter((k) => typeof k !== 'string' && k.t === 'body');
    const root = { t: '#root', a: {}, c: [] };
    for (const b of bodies) {
      const notes = /notes|comments/i.test(b.a.name || '');
      if (notes) root.c.push({ t: 'h2', a: {}, c: ['Notes'] });
      for (const k of b.c) { const c = conv(k, 1, notes); if (c) root.c.push(c); }
    }
    const out = await treeToBook(root, { meta, img, images });
    // cover from <coverpage>
    const cp = PRC.findNode(ti, (y) => y.t === 'coverpage');
    const ci = cp && PRC.findNode(cp, (y) => y.t === 'image');
    if (ci) {
      const key = img(ci.a['l:href'] || ci.a['xlink:href'] || ci.a.href);
      if (key) {
        let im = out.images.find((i) => i.key === key);
        if (!im) { const fit = await PRC.fitImage(images.get(key).blob); im = { key, blob: fit.blob, w: fit.w, h: fit.h }; out.images.push(im); }
        out.coverKey = key; out.thumb = await PRC.makeThumb(im.blob);
      }
    }
    return out;
  };
})(typeof self !== 'undefined' ? self : globalThis);
