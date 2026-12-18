/* Paper Reader converter: shared helpers (runs inside js/worker.js, also loadable in node for tests).
 *
 * Everything the format readers have in common lives here:
 *   PRC.ConvertError        an Error with a .code ('unsupported' | 'drm' | 'corrupt' | 'empty')
 *   PRC.Book                collects top-level blocks + chapter starts, then builds the ConvertedBook
 *                           chapters (data-b on every block, ~50k-char cap with cont:true parts) and toc
 *   PRC.metaFromFileName    "Title — Author.pdf", "Title-by-Author.epub", ...
 *   PRC.guessLang           tiny stop-word language guess
 *   PRC.makeThumb / fitImage  OffscreenCanvas image helpers (worker only)
 *
 * PRC is the converter's private namespace (self.PRC in the worker). The app itself only sees PR.convert.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});

  /* ── errors ── */
  class ConvertError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  PRC.ConvertError = ConvertError;
  PRC.fail = (code, message) => { throw new ConvertError(code, message); };

  /* ── strings ── */
  PRC.esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  PRC.escAttr = (s) => PRC.esc(s).replace(/"/g, '&quot;');
  /** Collapse whitespace and trim. */
  PRC.clean = (s) => String(s || '').replace(/[\s\u00A0]+/g, ' ').trim();
  /** Text of an HTML fragment (tags removed, the few entities we emit decoded). */
  PRC.textOf = (html) => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  PRC.median = (a) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };

  /** "PART ONE" → "Part One"; leaves mixed-case text alone. */
  const SMALL_WORDS = /^(a|an|and|as|at|but|by|for|from|in|into|of|on|or|the|to|with|nor|via|vs)$/;
  const ROMAN = /^(i{2,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xvi{0,3}|xix|xxi{0,3}|xxiv|xxv)$/;
  PRC.titleCase = (s) => (/\p{Ll}/u.test(s) ? s : s.toLowerCase().replace(/(^|[\s\-–—(“"'.:])(\p{L}+)/gu, (m, a, w, i, all) => {
    if (ROMAN.test(w)) return a + w.toUpperCase();                              // PART II, not Part Ii
    if (i > 0 && a === ' ' && SMALL_WORDS.test(w) && !/[:.!?—–-]\s*$/.test(all.slice(0, i + 1))) return a + w;
    return a + w[0].toUpperCase() + w.slice(1);
  }));
  /** TOC titles in ALL CAPS read as shouting: "PART ONE: LIFE" → "Part One: Life" (short acronyms stay). */
  PRC.niceTitle = (s) => { s = PRC.clean(s); return s.replace(/[^\p{L}]/gu, '').length > 4 && !/\p{Ll}/u.test(s) ? PRC.titleCase(s) : s; };

  /* ── metadata ── */
  const JUNK_TITLE = /\.(indd|docx?|qxd|pdf|tex|rtf|txt|html?|md|epub)$|^untitled|^microsoft word|^document\s*\d*$|^unknown$|^none$|^\s*$|^[\W_\d]+$/i;
  PRC.isJunkTitle = (t) => JUNK_TITLE.test(String(t || '').trim());
  PRC.isJunkAuthor = (a) => /^(unknown|none|admin|user|owner|author|\W*)$/i.test(String(a || '').trim());

  /** Title/author from a file name: "Title — Author", "Title - Author", "Title-by-Author", "Title_by_Author". */
  PRC.metaFromFileName = function (fileName) {
    let base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{1,5}$/i, '');
    let title = base, author = '', m;
    if ((m = base.match(/^(.*?)[\s_-]+by[\s_-]+(.+)$/i))) { title = m[1]; author = m[2]; }
    else if ((m = base.match(/^(.*?)\s+[—–]\s+(.+)$/)) || (m = base.match(/^(.*?)\s+-\s+(.+)$/))) { title = m[1]; author = m[2]; }
    const deslug = (s) => (/\s/.test(s) ? s : s.replace(/[-_]+/g, ' ')).replace(/\s+/g, ' ').trim();
    return { title: deslug(title) || 'Untitled', author: deslug(author) };
  };

  /** Pick title/author from metadata, falling back to the file name. Returns {title, author, titleSource}. */
  PRC.pickMeta = function (metaTitle, metaAuthor, fileName) {
    const f = PRC.metaFromFileName(fileName);
    let title = PRC.clean(metaTitle), author = PRC.clean(metaAuthor), titleSource = 'meta', m;
    if (!title || PRC.isJunkTitle(title)) { title = f.title; titleSource = 'filename'; }
    if (PRC.isJunkAuthor(author)) author = '';
    // "Title — Author" inside the title field (browser "print to PDF", web clippers)
    if (!author && (m = title.match(/^(.*?)\s+[—–]\s+(.+)$/)) && m[2].split(/\s+/).length <= 5) { title = m[1]; author = m[2]; }
    // "Title - by X - First edition ..."
    if ((m = title.match(/^(.*?)\s+-\s+by\s+([^-]+?)(\s+-.*)?$/i))) { title = m[1]; if (!author) author = m[2].trim(); }
    if (!author) author = f.author;
    return { title: title.trim() || 'Untitled', author: author.trim(), titleSource };
  };

  /** Very small language guess from common words. Default 'en'. */
  const STOP = {
    en: ['the', 'and', 'of', 'to', 'is', 'that', 'with', 'for', 'was', 'you'],
    nl: ['de', 'het', 'een', 'en', 'van', 'is', 'dat', 'niet', 'voor', 'ik'],
    de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'ich', 'mit', 'sie', 'den'],
    fr: ['le', 'la', 'les', 'et', 'des', 'est', 'une', 'que', 'pas', 'pour'],
    es: ['el', 'la', 'que', 'los', 'del', 'las', 'una', 'por', 'con', 'para'],
    it: ['il', 'che', 'della', 'per', 'una', 'non', 'sono', 'gli', 'con', 'del'],
    pt: ['que', 'não', 'uma', 'para', 'com', 'os', 'por', 'mais', 'como', 'dos'],
  };
  PRC.guessLang = function (text) {
    const words = String(text || '').slice(0, 20000).toLowerCase().match(/\p{L}+/gu) || [];
    if (words.length < 30) return 'en';
    const freq = new Map(); for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
    let best = 'en', bs = 0;
    for (const [lang, list] of Object.entries(STOP)) {
      const s = list.reduce((n, w) => n + (freq.get(w) || 0), 0);
      if (s > bs) { bs = s; best = lang; }
    }
    return best;
  };
  const LANG_NAMES = { english: 'en', eng: 'en', dutch: 'nl', nederlands: 'nl', nld: 'nl', dut: 'nl', german: 'de', deutsch: 'de', deu: 'de', ger: 'de',
    french: 'fr', 'français': 'fr', fra: 'fr', fre: 'fr', spanish: 'es', 'español': 'es', spa: 'es', italian: 'it', italiano: 'it', ita: 'it',
    portuguese: 'pt', 'português': 'pt', por: 'pt', russian: 'ru', rus: 'ru', japanese: 'ja', jpn: 'ja', chinese: 'zh', zho: 'zh', chi: 'zh' };
  /** 'en-US' → 'en', 'English' → 'en', 'eng' → 'en'; '' when unknown/undetermined. */
  PRC.normLang = (l) => {
    const s = String(l || '').trim().toLowerCase();
    const w = (s.match(/^[\p{L}]+/u) || [''])[0];
    if (LANG_NAMES[w]) return LANG_NAMES[w];
    return /^[a-z]{2}$/.test(w) ? w : '';
  };

  /* ── the book builder ── */
  const MAX_CHARS = 50000;     // reader renders one chapter at a time; longer chapters are cut into parts
  const MIN_PART = 20000;      // don't cut off tiny tails

  /** Collects blocks, then produces { chapters, toc, anchors }.
   *  A block is one top-level element as HTML ("<p>…</p>"); data-b is added in finish(). */
  class Book {
    constructor() { this.chs = []; this.cur = null; this.pendingToc = []; this.ids = new Set(); }
    /** Start a new chapter. tocLevel null = no TOC entry. */
    chapter(title, tocLevel = 1) {
      this.cur = { title: PRC.clean(title) || '', blocks: [], toc: [] };
      this.chs.push(this.cur);
      if (tocLevel) this.cur.toc.push({ title: this.cur.title, level: tocLevel, b: 0 });
      return this.cur;
    }
    /** Add a TOC entry pointing at the next block added. */
    toc(title, level) {
      title = PRC.clean(title);
      if (!this.cur) this.chapter(title, null);
      if (title) this.cur.toc.push({ title, level: Math.max(1, Math.min(3, level || 1)), b: this.cur.blocks.length });
    }
    /** Add one top-level block. chars = its text length (defaults to the text of html). */
    add(html, chars, id) {
      if (!html) return;
      if (!this.cur) this.chapter('', null);
      if (chars == null) chars = PRC.textOf(html).length;
      this.cur.blocks.push({ html, chars, id: id || null });
    }
    get blockCount() { return this.cur ? this.cur.blocks.length : 0; }
    get totalChars() { let n = 0; for (const c of this.chs) for (const b of c.blocks) n += b.chars; return n; }

    finish() {
      const chapters = [], toc = [], anchors = {};
      let pendingToc = [];
      for (const c of this.chs) {
        if (!c.blocks.length) { pendingToc.push(...c.toc.map((t) => ({ ...t, b: 0 }))); continue; } // empty: its TOC entries point at the next chapter
        const title = c.title || (c.toc[0] && c.toc[0].title) || (pendingToc[0] && pendingToc[0].title) || '';
        // cut into parts of at most MAX_CHARS, preferring cuts before headings
        const parts = []; let acc = [], n = 0, done = 0;
        const total = c.blocks.reduce((s, b) => s + b.chars, 0);
        const cut = (i) => { parts.push({ blocks: acc, chars: n, start: i - acc.length }); done += n; acc = []; n = 0; };
        for (let i = 0; i < c.blocks.length; i++) {
          const b = c.blocks[i];
          const rest = total - done - n;                     // chars from block i to the end
          if (acc.length && n + b.chars > MAX_CHARS && n >= MIN_PART && rest > 2000) cut(i);
          else if (acc.length && n > MAX_CHARS * 0.8 && /^<h[1-4]/.test(b.html) && rest > MIN_PART / 2) cut(i);
          acc.push(b); n += b.chars;
        }
        if (acc.length) parts.push({ blocks: acc, chars: n, start: c.blocks.length - acc.length });
        const ch0 = chapters.length;
        parts.forEach((p, j) => {
          const ch = chapters.length;
          const html = p.blocks.map((b, k) => {
            if (b.id) anchors[b.id] = { ch, b: k };
            return b.html.replace(/^<([a-z0-9]+)/, `<$1 data-b="${k}"`);
          }).join('\n');
          chapters.push({ title: PRC.niceTitle(title), html, chars: p.chars, cont: j > 0 });
        });
        const where = (bIdx) => { // block index in the whole chapter → {ch, b}
          for (let j = parts.length - 1; j >= 0; j--) if (bIdx >= parts[j].start) return { ch: ch0 + j, b: bIdx - parts[j].start };
          return { ch: ch0, b: 0 };
        };
        for (const t of pendingToc) toc.push({ title: t.title, level: t.level, ch: ch0, b: 0 });
        pendingToc = [];
        for (const t of c.toc) { const w = where(Math.min(t.b, c.blocks.length - 1)); toc.push({ title: t.title, level: t.level, ch: w.ch, b: w.b }); }
      }
      // TOC entries that point at nothing (empty trailing chapters) are dropped; levels start at 1
      const minLevel = toc.length ? Math.min(...toc.map((t) => t.level)) : 1;
      for (const t of toc) t.level = Math.max(1, Math.min(3, t.level - minLevel + 1));
      // adjacent duplicates (same spot, same title) collapse
      const out = [];
      for (const t of toc) {
        const p = out[out.length - 1];
        if (p && p.ch === t.ch && p.b === t.b && p.title.toLowerCase() === t.title.toLowerCase()) continue;
        t.title = PRC.niceTitle(t.title);
        if (t.title) out.push(t);
      }
      return { chapters, toc: out, anchors };
    }
  }
  PRC.Book = Book;

  /* ── images (worker only: OffscreenCanvas + createImageBitmap) ── */
  const canDraw = () => typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';

  /** Decode an image blob; downscale if larger than maxSide. Returns { blob, w, h } (blob may be the original). */
  PRC.fitImage = async function (blob, maxSide = 1600) {
    if (!canDraw() || /svg/.test(blob.type)) return { blob, w: 0, h: 0 };
    let bmp;
    try { bmp = await createImageBitmap(blob); } catch (e) { return { blob, w: 0, h: 0 }; }
    const w = bmp.width, h = bmp.height;
    if (Math.max(w, h) <= maxSide) { bmp.close(); return { blob, w, h }; }
    const s = maxSide / Math.max(w, h), W = Math.round(w * s), H = Math.round(h * s);
    const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
    g.drawImage(bmp, 0, 0, W, H); bmp.close();
    const type = /png|gif/.test(blob.type) ? 'image/png' : 'image/jpeg';
    const out = await c.convertToBlob(type === 'image/png' ? { type } : { type, quality: 0.85 });
    return { blob: out.size < blob.size ? out : blob, w: W, h: H };
  };

  /** ~300px wide JPEG cover thumbnail from an image blob or a canvas. */
  PRC.makeThumb = async function (src, width = 300) {
    if (!canDraw() || !src) return null;
    try {
      let bmp = src, own = false;
      if (src instanceof Blob) { if (/svg/.test(src.type)) return null; bmp = await createImageBitmap(src); own = true; }
      const s = Math.min(1, width / bmp.width), W = Math.max(1, Math.round(bmp.width * s)), H = Math.max(1, Math.round(bmp.height * s));
      const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, 0, 0, W, H);
      if (own) bmp.close();
      return await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    } catch (e) { return null; }
  };

  /** MIME type from a file name (for images pulled out of zips). */
  PRC.mimeOf = (name) => {
    const ext = String(name).toLowerCase().split('.').pop();
    return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' }[ext] || 'application/octet-stream';
  };
})(typeof self !== 'undefined' ? self : globalThis);
