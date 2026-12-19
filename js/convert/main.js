/* Paper Reader converter: entry point inside the worker.
 *
 *   PRC.sniffBytes(head, fileName) → 'pdf'|'epub'|'docx'|'fb2'|'html'|'md'|'txt'|null   (head = first ≤4 KB)
 *   PRC.convertBuffer(arrayBuffer, fileName, { onProgress(frac, text) }) → ConvertedBook (see js/contract.js)
 *   PRC.validate(book) → [problem strings]   checks the chapter HTML against the contract (used by tests)
 *
 * Libraries are loaded only when a format needs them (PRC.need), from ../vendor/ next to js/.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});

  const LIBS = {
    pdf: { test: () => root.pdfjsLib && root.pdfjsWorker, files: ['../vendor/pdfjs/pdf.min.js', '../vendor/pdfjs/pdf.worker.min.js'] },
    zip: { test: () => root.JSZip, files: ['../vendor/jszip.min.js'] },
    mammoth: { test: () => root.mammoth, files: ['../vendor/mammoth.browser.min.js'] },
    marked: { test: () => root.marked, files: ['../vendor/marked.min.js'] },
  };
  /** Load a vendor library into the worker (no-op when it is already there, e.g. in node tests). */
  PRC.need = function (name) {
    const lib = LIBS[name];
    if (lib.test() || (name === 'pdf' && root.pdfjsLib && typeof importScripts === 'undefined')) return;
    if (typeof importScripts !== 'function') throw new Error('Library ' + name + ' is not available');
    importScripts(...lib.files);
  };

  const ascii = (u8, a, b) => { let s = ''; for (let i = a; i < Math.min(b, u8.length); i++) s += String.fromCharCode(u8[i]); return s; };
  PRC.sniffBytes = function (head, fileName) {
    const ext = (String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
    const start = ascii(head, 0, 1024);
    if (start.indexOf('%PDF-') >= 0) return 'pdf';
    if (head[0] === 0x50 && head[1] === 0x4B) {                       // zip
      const s = ascii(head, 0, head.length);
      if (s.indexOf('mimetypeapplication/epub+zip') >= 0) return 'epub';
      if (/word\/document\.xml|word\/_rels/.test(s)) return 'docx';
      if (/META-INF\/container\.xml|\.opf/.test(s)) return 'epub';
      if (ext === 'epub' || ext === 'docx') return ext;
      if (/\.fb2/.test(s)) return 'fb2';                               // .fb2.zip
      if (/\.(x?html?|md|markdown)/i.test(s) || ['zip', 'htmlz'].includes(ext)) return 'pagezip';   // a web page + its pictures
      return null;
    }
    if (ascii(head, 60, 68) === 'BOOKMOBI' || ext === 'mobi' || ext === 'azw3' || ext === 'azw') return 'mobi';
    // text formats: no NULs outside UTF-16
    let nulE = 0, nulO = 0; const m = Math.min(head.length, 2048);
    for (let i = 0; i < m; i++) if (head[i] === 0) (i & 1 ? nulO++ : nulE++);
    const nul = nulE + nulO;
    // UTF-16 text has NULs on only one side (odd or even bytes); other binaries have them everywhere
    const utf16 = (head[0] === 0xFF && head[1] === 0xFE) || (head[0] === 0xFE && head[1] === 0xFF) || (Math.max(nulE, nulO) > m * 0.15 && Math.min(nulE, nulO) < m * 0.01);
    if (nul > 2 && !utf16) return null;                                 // some other binary file
    const txt = utf16 ? new TextDecoder(head[0] === 0xFE ? 'utf-16be' : 'utf-16le').decode(head) : start;
    const low = txt.slice(0, 1024).toLowerCase();
    if (/<fictionbook/.test(low) || ext === 'fb2') return 'fb2';
    if (['html', 'htm', 'xhtml', 'xht', 'shtml'].includes(ext)) return 'html';
    if (['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdwn', 'mdtext', 'rmd'].includes(ext)) return 'md';
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype html|<html[\s>])/.test(low)) return 'html';
    if (['txt', 'text', 'asc', 'nfo', ''].includes(ext) || !ext) return 'txt';
    if (['pdf', 'epub', 'docx', 'doc', 'rtf', 'odt', 'cbz', 'cbr', 'djvu', 'lit', 'pdb'].includes(ext)) return ext === 'pdf' || ext === 'epub' || ext === 'docx' ? null : ext;
    return 'txt';                                                       // unknown extension but readable text
  };

  const NAMES = { mobi: 'MOBI/AZW (Kindle) books', doc: 'old Word (.doc) files', rtf: 'RTF files', odt: 'OpenDocument files', cbz: 'comic archives', cbr: 'comic archives', djvu: 'DjVu files', lit: 'LIT files', pdb: 'PDB files' };

  PRC.convertBuffer = async function (buf, fileName, opts = {}) {
    const onProgress = opts.onProgress || (() => {});
    const bytes = new Uint8Array(buf);
    if (!bytes.length) PRC.fail('empty', 'This file is empty.');
    const format = PRC.sniffBytes(bytes.subarray(0, 4096), fileName);
    if (!format || NAMES[format]) {
      PRC.fail('unsupported', format ? `Paper Reader can’t open ${NAMES[format]} yet. Convert it to EPUB first (for example with Calibre).`
        : 'This file type isn’t supported. Paper Reader opens PDF, EPUB, TXT, Markdown, Word (.docx), HTML and FB2 files.');
    }
    // hash first (the buffer may be handed to pdf.js, which can detach it)
    onProgress(0.01, 'Checking file');
    const hash = await sha256(bytes);
    const o = { fileName, onProgress, resources: opts.resources || null, basePath: opts.basePath || '' };
    let r;
    switch (format) {
      case 'pdf': PRC.need('pdf'); r = await PRC.pdfToBook(bytes.slice(), o); break;
      case 'epub': PRC.need('zip'); r = await PRC.epubToBook(buf, o); break;
      case 'docx': PRC.need('zip'); PRC.need('mammoth'); r = await PRC.docxToBook(buf, o); break;
      case 'md': PRC.need('marked'); r = await PRC.mdToBook(bytes, o); break;
      case 'html': r = await PRC.htmlToBook(bytes, o); break;
      case 'pagezip': PRC.need('zip'); r = await PRC.pageZipToBook(buf, o); break;
      case 'fb2': if (bytes[0] === 0x50) PRC.need('zip'); r = await PRC.fb2ToBook(buf, o); break;
      default: r = await PRC.txtToBook(bytes, o);
    }
    if (!r.chapters.length || !r.chapters.some((c) => c.chars > 0 || /<img/.test(c.html))) PRC.fail('empty', 'No readable text was found in this file.');
    // a page imported with its picture files: keep page + pictures together as the "original" (.zip),
    // so Re-convert later still has the pictures
    let packed = null;
    if ((format === 'html' || format === 'md') && opts.resources && opts.resources.length && r.images && r.images.length) {
      PRC.need('zip');
      const z = new JSZip();
      const base = opts.basePath ? opts.basePath.replace(/\/+$/, '') + '/' : '';
      z.file(base + String(fileName).split('/').pop(), bytes);
      for (const res of opts.resources) z.file(res.path, res.bytes);
      packed = await z.generateAsync({ type: 'blob', compression: 'STORE', mimeType: 'application/zip' });
    }
    onProgress(1, 'Done');
    return {
      packed,
      hash, format: r.format || format,
      meta: { title: r.meta.title, author: r.meta.author || '', lang: r.meta.lang || 'en', titleSource: r.meta.titleSource || 'filename' },
      toc: r.toc, chapters: r.chapters.map((c) => ({ title: c.title, html: c.html, chars: c.chars, cont: !!c.cont })),
      images: r.images || [], coverKey: r.coverKey || null, thumb: r.thumb || null,
      warnings: r.warnings || [], converterVersion: Math.max(PRC.CONVERTER_VERSION, (root.PR && root.PR.CONVERTER_VERSION) || 0),
      anchors: r.anchors || {},
      debug: r.debug,
    };
  };
  PRC.CONVERTER_VERSION = 2;   // keep equal to PR.CONVERTER_VERSION in js/contract.js

  async function sha256(bytes) {
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('');
  }

  /* ── contract check (tests) ── */
  const ALLOWED = new Set('h1 h2 h3 h4 p blockquote ul ol li figure figcaption img hr pre code table thead tbody tr th td em strong sup sub br a span small aside'.split(' '));
  const TOP = new Set('h1 h2 h3 h4 p blockquote ul ol figure hr pre table aside'.split(' '));
  const CLASSES = { p: ['center', 'small', 'attrib'], hr: ['scene'], aside: ['note'], span: ['label'], li: ['task'] };
  PRC.validate = function (book) {
    const probs = [];
    book.chapters.forEach((c, ci) => {
      const tree = PRC.parseHTML(c.html);
      let expect = 0;
      for (const k of tree.c) {
        if (typeof k === 'string') { if (k.trim()) probs.push(`ch${ci}: loose text "${k.trim().slice(0, 30)}"`); continue; }
        if (!TOP.has(k.t)) probs.push(`ch${ci}: top-level <${k.t}>`);
        if (k.a['data-b'] !== String(expect)) probs.push(`ch${ci}: data-b ${k.a['data-b']} != ${expect}`);
        expect++;
      }
      PRC.findAll(tree, (n) => n.t !== '#root').forEach((n) => {
        if (!ALLOWED.has(n.t)) probs.push(`ch${ci}: tag <${n.t}>`);
        for (const [a, v] of Object.entries(n.a)) {
          if (a === 'data-b' || a === 'id' || (a === 'class' && (CLASSES[n.t] || []).includes(v)) || (a === 'alt' && n.t === 'img') || (a === 'start' && n.t === 'ol' && /^\d{1,4}$/.test(v)) || ((a === 'colspan' || a === 'rowspan') && /^\d+$/.test(v))) continue;
          if (a === 'src' && n.t === 'img' && /^res:[\w.-]+$/.test(v) && book.images.some((i) => i.key === v.slice(4))) continue;
          if (a === 'href' && n.t === 'a' && /^#[\w-]+$/.test(v)) continue;
          probs.push(`ch${ci}: <${n.t} ${a}="${String(v).slice(0, 40)}">`);
        }
      });
      if (/style=|on\w+=|javascript:|https?:\/\//i.test(c.html.replace(/>[^<]*</g, '><'))) probs.push(`ch${ci}: style/script/url in markup`);
      if (c.chars > 60000) probs.push(`ch${ci}: ${c.chars} chars`);
    });
    for (const t of book.toc) if (!(t.ch >= 0 && t.ch < book.chapters.length) || !(t.level >= 1 && t.level <= 3)) probs.push('bad toc ' + JSON.stringify(t));
    if (book.coverKey && !book.images.some((i) => i.key === book.coverKey)) probs.push('coverKey missing');
    return probs;
  };
})(typeof self !== 'undefined' ? self : globalThis);
