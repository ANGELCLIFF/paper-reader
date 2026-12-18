/* Paper Reader converter: HTML parser + the one shared sanitizer (worker-side, no DOM needed).
 *
 *   PRC.parseHTML(src)           tolerant HTML/XHTML parser → tiny tree { t, a, c } (text nodes are strings).
 *                                Also returns root.css (text of <style> blocks) and root.links (stylesheet hrefs).
 *   PRC.parseCSS(text)           simple rules (tag / .class / tag.class selectors) for the few properties we read
 *   PRC.Sanitizer                tree → list of top-level blocks that follow the contract whitelist:
 *        h1-h4 p blockquote ul ol li figure figcaption img hr pre code table thead tbody tr th td
 *        em strong sup sub br a span.label small;  classes p.center p.small p.attrib hr.scene aside.note li.task
 *     No styles, scripts, event handlers or remote URLs survive. Images become res:KEY, internal links #id.
 *   PRC.blockHtml(block)         block → "<p>…</p>" (data-b is added later by PRC.Book)
 *
 * Every HTML-ish source (EPUB, DOCX via mammoth, Markdown via marked, HTML, FB2) goes through here.
 */
(function (root) {
  'use strict';
  const PRC = (root.PRC = root.PRC || {});
  const esc = (s) => PRC.esc(s);

  /* ── entities ── */
  const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', shy: '\u00AD', copy: '©', reg: '®', trade: '™',
    hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
    laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', bull: '•', middot: '·', para: '¶', sect: '§', dagger: '†', Dagger: '‡',
    deg: '°', plusmn: '±', times: '×', divide: '÷', minus: '−', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³',
    prime: '′', Prime: '″', euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤', iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º',
    micro: 'µ', not: '¬', macr: '¯', acute: '´', cedil: '¸', uml: '¨', brvbar: '¦', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
    zwnj: '\u200C', zwj: '\u200D', lrm: '\u200E', rlm: '\u200F', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', hearts: '♥',
    Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
    Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', ETH: 'Ð', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø',
    Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', THORN: 'Þ', szlig: 'ß', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä',
    aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', eth: 'ð',
    ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü',
    yacute: 'ý', thorn: 'þ', yuml: 'ÿ', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ', fnof: 'ƒ', circ: 'ˆ', tilde: '˜',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Omega: 'Ω', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ',
    lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', infin: '∞', ne: '≠', le: '≤', ge: '≥', asymp: '≈', check: '✓',
  };
  function decode(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);?/g, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        if (!n || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) return '\uFFFD';
        if (n >= 0x80 && n < 0xA0) return W1252[n - 0x80] || '\uFFFD';   // HTML maps these to windows-1252
        return String.fromCodePoint(n);
      }
      return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
    });
  }
  const W1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';
  PRC.decodeEntities = decode;

  /* ── parser ── */
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'basefont', 'frame', 'keygen']);
  const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'template', 'iframe', 'noembed', 'noframes']);
  const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul', 'figcaption', 'details', 'center', 'dd', 'dt', 'li']);
  const P_SCOPE_LIST = ['div', 'li', 'td', 'th', 'blockquote', 'section', 'article', 'body', 'table', 'ul', 'ol', 'aside', 'figure', 'dd', 'dt', 'header', 'footer', 'main', 'nav', '#root', 'html', 'button'];
  // tag being opened → [tags it implicitly closes, tags that stop the search]
  const IMPLIED = {
    li: [['li'], ['ul', 'ol', 'table', 'body']],
    dt: [['dt', 'dd'], ['dl', 'body']], dd: [['dt', 'dd'], ['dl', 'body']],
    tr: [['tr', 'td', 'th'], ['table', 'thead', 'tbody', 'tfoot']],
    td: [['td', 'th'], ['tr', 'table']], th: [['td', 'th'], ['tr', 'table']],
    thead: [['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'], ['table']], tbody: [['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'], ['table']],
    tfoot: [['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'], ['table']],
    option: [['option'], ['select']],
  };

  function parseAttrs(s) {
    const a = {};
    const re = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
    let m;
    while ((m = re.exec(s))) {
      const name = m[1].toLowerCase();
      if (!(name in a)) a[name] = decode(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : '');
    }
    return a;
  }

  PRC.parseHTML = function (src, opts) {
    src = String(src || '');
    const xml = !!(opts && opts.xml);              // xml: no void/raw/implied-close rules (OPF, NCX, FB2, docx parts)
    const root = { t: '#root', a: {}, c: [] };
    root.css = []; root.links = []; root.title = ''; root.metas = {}; root.lang = '';
    const stack = [root];
    const top = () => stack[stack.length - 1];
    const closeTo = (i) => { stack.length = i; };
    // index of the outermost open element named in names, searching down until a stop element
    const findOpen = (names, stops) => {
      let hit = -1;
      for (let i = stack.length - 1; i > 0; i--) {
        const t = stack[i].t;
        if (stops.includes(t)) break;
        if (names.includes(t)) hit = i;
      }
      return hit;
    };
    let i = 0; const n = src.length;
    while (i < n) {
      const lt = src.indexOf('<', i);
      if (lt < 0) { pushText(src.slice(i)); break; }
      if (lt > i) pushText(src.slice(i, lt));
      i = lt;
      if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i + 4); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); const txt = src.slice(i + 9, e < 0 ? n : e); top().c.push(txt); i = e < 0 ? n : e + 3; continue; }
      if (src[i + 1] === '!' || src[i + 1] === '?') { const e = src.indexOf('>', i); i = e < 0 ? n : e + 1; continue; }
      if (src[i + 1] === '/') {
        const e = src.indexOf('>', i); const name = localName(src.slice(i + 2, e < 0 ? n : e).trim().split(/\s/)[0]);
        i = e < 0 ? n : e + 1;
        if (name === 'br') { top().c.push({ t: 'br', a: {}, c: [] }); continue; }
        for (let k = stack.length - 1; k > 0; k--) if (stack[k].t === name) { closeTo(k); break; }
        continue;
      }
      if (!/[A-Za-z]/.test(src[i + 1] || '')) { pushText('<'); i++; continue; }
      // start tag: find the closing '>' outside quotes
      let j = i + 1, q = null;
      while (j < n) { const ch = src[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; j++; }
      const body = src.slice(i + 1, j); i = j + 1;
      const m = body.match(/^([^\s\/>]+)/); const name = localName(m ? m[1] : '');
      const selfClose = /\/\s*$/.test(body);
      const attrs = parseAttrs(body.slice(m ? m[1].length : 0).replace(/\/\s*$/, ''));
      if (!xml && CLOSES_P.has(name)) { const k = findOpen(['p'], P_SCOPE_LIST); if (k > 0) closeTo(k); }
      if (!xml && IMPLIED[name]) { const k = findOpen(IMPLIED[name][0], IMPLIED[name][1]); if (k > 0) closeTo(k); }
      const el = { t: name, a: attrs, c: [] };
      if (name === 'html' && (attrs.lang || attrs['xml:lang'])) root.lang = attrs.lang || attrs['xml:lang'];
      if (name === 'meta' && attrs.name) root.metas[attrs.name.toLowerCase()] = attrs.content || '';
      if (name === 'link' && /stylesheet/i.test(attrs.rel || '') && attrs.href) root.links.push(attrs.href);
      if (!xml && RAW.has(name)) {
        const re = new RegExp('</' + '(?:[\\w-]+:)?' + name + '\\s*>', 'ig'); re.lastIndex = i;
        const mm = selfClose ? null : re.exec(src);
        const raw = selfClose ? '' : src.slice(i, mm ? mm.index : n);
        i = selfClose ? i : mm ? mm.index + mm[0].length : n;
        if (name === 'style') root.css.push(raw);
        else if (name === 'title' && !root.title) root.title = decode(raw).trim();
        continue;                                   // raw-text elements never reach the tree
      }
      top().c.push(el);
      if (!(VOID.has(name) && !xml) && !selfClose) stack.push(el);
    }
    return root;

    function pushText(t) { if (t) top().c.push(decode(t)); }
  };
  const localName = (s) => String(s || '').toLowerCase().replace(/^[\w-]+:/, '');

  /** Plain text of a subtree. */
  PRC.nodeText = function nodeText(node) {
    if (typeof node === 'string') return node;
    if (!node.c) return '';
    let s = '';
    for (const k of node.c) s += typeof k === 'string' ? k : (k.t === 'br' ? ' ' : nodeText(k));
    return s;
  };
  /** First element matching a predicate (depth-first). */
  PRC.findNode = function findNode(node, pred) {
    if (typeof node === 'string') return null;
    if (pred(node)) return node;
    for (const k of node.c || []) { const r = findNode(k, pred); if (r) return r; }
    return null;
  };
  PRC.findAll = function (node, pred, out = []) {
    if (typeof node === 'string') return out;
    if (pred(node)) out.push(node);
    for (const k of node.c || []) PRC.findAll(k, pred, out);
    return out;
  };

  /* ── CSS (only what we need to recover structure: size, bold, italic, centring, hidden, super/sub) ── */
  PRC.parseCSS = function (text) {
    const rules = [];
    text = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
    let i = 0, order = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i); if (open < 0) break;
      const sel = text.slice(i, open).trim();
      if (/^@font-face/i.test(sel)) {          // embedded fonts: read separately (PRC.fontFaces)
        const close = text.indexOf('}', open); if (close < 0) break;
        i = close + 1; continue;
      }
      if (sel.startsWith('@')) {               // skip @media/@page/... blocks entirely (nested braces)
        let depth = 1, j = open + 1;
        while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
        i = j; continue;
      }
      const close = text.indexOf('}', open); if (close < 0) break;
      const decl = parseDecl(text.slice(open + 1, close));
      i = close + 1;
      if (!Object.keys(decl).length) continue;
      for (let s of sel.split(',')) {
        s = s.trim().toLowerCase();
        const parts = s.split(/\s+|>/).filter(Boolean); const last = parts[parts.length - 1] || '';
        const m = last.match(/^([a-z0-9]*|\*)((?:\.[\w-]+)*)$/);
        if (!m) continue;
        // descendant selectors are approximated by their last part (good enough for "p.x span.y" sheets)
        rules.push({ tag: m[1] === '*' ? '' : m[1], cls: m[2] ? m[2].slice(1).split('.') : [], decl, spec: (m[2] ? 10 * m[2].split('.').length : 0) + (m[1] ? 1 : 0) - (parts.length > 1 ? 0.5 : 0), order: order++ });
      }
    }
    rules.sort((a, b) => a.spec - b.spec || a.order - b.order);
    // index by tag and class for speed
    const idx = { tag: new Map(), cls: new Map(), any: [], fonts: null };   // fonts: Map(family → {bold, italic}), filled by the caller
    for (const r of rules) {
      if (r.cls.length) { const k = r.cls[0]; if (!idx.cls.has(k)) idx.cls.set(k, []); idx.cls.get(k).push(r); }
      else if (r.tag) { if (!idx.tag.has(r.tag)) idx.tag.set(r.tag, []); idx.tag.get(r.tag).push(r); }
    }
    return idx;
  };
  function parseDecl(s) {
    const d = {};
    for (const part of String(s || '').split(';')) {
      const k = part.indexOf(':'); if (k < 0) continue;
      const name = part.slice(0, k).trim().toLowerCase(), val = part.slice(k + 1).replace(/!important/i, '').trim().toLowerCase();
      if (['font-size', 'font-weight', 'font-style', 'text-align', 'display', 'vertical-align', 'visibility', 'font', 'font-variant', 'position', 'left', 'font-family'].includes(name)) d[name] = val;
    }
    return d;
  }
  PRC.parseDecl = parseDecl;

  /** @font-face rules: [{ family (lower case), weight, style, src: [url] }] */
  PRC.fontFaces = function (text) {
    const out = [];
    for (const m of String(text || '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const body = m[1], fam = (body.match(/font-family\s*:\s*([^;]+)/i) || [])[1];
      if (!fam) continue;
      out.push({ family: fam.trim().replace(/^["']|["']$/g, '').toLowerCase(), weight: ((body.match(/font-weight\s*:\s*([^;]+)/i) || [])[1] || '').trim().toLowerCase(),
        style: ((body.match(/font-style\s*:\s*([^;]+)/i) || [])[1] || '').trim().toLowerCase(), src: [...body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map((x) => x[1]) });
    }
    return out;
  };

  /** Bold/italic of a font file (TrueType/OpenType, or WOFF with uncompressed tables): OS/2 weight + fsSelection,
   *  head.macStyle. Returns null when the file can't be read (obfuscated, compressed). */
  PRC.fontFileStyle = function (u8) {
    try {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const sig = dv.getUint32(0);
      const woff = sig === 0x774F4646;
      const n = dv.getUint16(woff ? 12 : 4);
      const tables = {};
      for (let i = 0; i < n && i < 64; i++) {
        const o = woff ? 44 + 20 * i : 12 + 16 * i;
        const tag = String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
        const off = dv.getUint32(o + (woff ? 4 : 8)), len = dv.getUint32(o + (woff ? 8 : 12));
        if (woff && len !== dv.getUint32(o + 12)) continue;                 // compressed table
        tables[tag] = off;
      }
      let bold = null, italic = null;
      if (tables['OS/2'] != null) { const o = tables['OS/2']; const w = dv.getUint16(o + 4), fs = dv.getUint16(o + 62); bold = w >= 600 || !!(fs & 32); italic = !!(fs & 1); }
      if (tables.head != null) { const ms = dv.getUint16(tables.head + 44); bold = bold || !!(ms & 1); italic = italic || !!(ms & 2); }
      return bold === null && italic === null ? null : { bold: !!bold, italic: !!italic };
    } catch (e) { return null; }
  };

  const SIZE_KW = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };
  const TAG_SIZE = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67, small: 0.83, sup: 0.83, sub: 0.83, big: 1.2 };
  function fontSize(v, parent) {
    let m;
    if (!v) return parent;
    if (SIZE_KW[v]) return SIZE_KW[v];
    if (v === 'smaller') return parent * 0.83;
    if (v === 'larger') return parent * 1.2;
    if ((m = v.match(/^([\d.]+)(px|pt|em|rem|%|ex|pc|cm|mm|in|q|vw|vh)?$/))) {
      const x = parseFloat(m[1]);
      switch (m[2]) {
        case 'pt': return x * 4 / 3; case 'pc': return x * 16; case 'em': return x * parent; case 'rem': return x * 16;
        case '%': return x * parent / 100; case 'ex': return x * parent / 2; case 'in': return x * 96; case 'cm': return x * 37.8; case 'mm': return x * 3.78;
        case 'px': return x; case undefined: return x || parent; default: return parent;
      }
    }
    return parent;
  }

  /** Computed style (just our few properties) for element el under parent style ps. */
  function styleOf(el, ps, css) {
    const st = { size: ps.size * (TAG_SIZE[el.t] && !ps.sizeSetBy ? 1 : 1), bold: ps.bold, italic: ps.italic, center: ps.center, hidden: false, va: '', explicit: ps.explicit };
    if (TAG_SIZE[el.t]) st.size = ps.size * TAG_SIZE[el.t];
    if (/^(h[1-6]|b|strong|th)$/.test(el.t)) st.bold = true;
    if (/^(i|em|cite|dfn|var|address)$/.test(el.t)) st.italic = true;
    if (el.t === 'center') st.center = true;
    const decls = [];
    if (css) {
      for (const r of css.tag.get(el.t) || []) decls.push(r.decl);
      const cls = el.a.class ? el.a.class.toLowerCase().split(/\s+/) : [];
      for (const c of cls) for (const r of css.cls.get(c) || []) {
        if (r.tag && r.tag !== el.t) continue;
        if (r.cls.length > 1 && !r.cls.every((x) => cls.includes(x))) continue;
        decls.push(r.decl);
      }
    }
    if (el.a.style) decls.push(parseDecl(el.a.style));
    if (el.a.align === 'center') st.center = true;
    if (el.a.hidden != null && el.t !== 'nav') st.hidden = true;
    for (const d of decls) {
      if (d.font) { const m = d.font.match(/(?:^|\s)([\d.]+(?:px|pt|em|rem|%))/); if (m) d['font-size'] = m[1]; if (/\bbold\b|\b[6-9]00\b/.test(d.font)) d['font-weight'] = 'bold'; if (/\bitalic\b/.test(d.font)) d['font-style'] = 'italic'; }
      if (d['font-family'] && css && css.fonts) {                   // an embedded font that is itself bold or italic
        const f = css.fonts.get(d['font-family'].split(',')[0].trim().replace(/^["']|["']$/g, '').toLowerCase());
        if (f) { st.bold = f.bold; st.italic = f.italic; }
      }
      if (d['font-size']) { st.size = fontSize(d['font-size'], ps.size); st.explicit = true; }
      if (d['font-weight']) st.bold = /bold|bolder|[6-9]00/.test(d['font-weight']);
      if (d['font-style']) st.italic = /italic|oblique/.test(d['font-style']);
      if (d['text-align']) st.center = /center/.test(d['text-align']);
      if (d.display === 'none' || d.visibility === 'hidden') st.hidden = true;
      if (d['vertical-align']) st.va = /super|top|text-top/.test(d['vertical-align']) ? 'sup' : /sub|bottom/.test(d['vertical-align']) ? 'sub' : '';
      if (d.position === 'absolute' && /^-\d{3,}/.test(d.left || '')) st.hidden = true;   // off-screen "sr-only" tricks
    }
    return st;
  }

  /* ── sanitizer ── */
  const DROP = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'noscript', 'template', 'iframe', 'object', 'embed', 'video', 'audio',
    'canvas', 'button', 'select', 'textarea', 'map', 'area', 'source', 'track', 'param', 'base', 'rt', 'rp', 'input', 'colgroup', 'col', 'del', 's', 'strike',
    'annotation', 'annotation-xml', 'binary']);
  const CONTAINER = new Set(['#root', 'html', 'body', 'div', 'section', 'article', 'main', 'header', 'footer', 'center', 'hgroup', 'details', 'summary',
    'nav', 'dl', 'dd', 'form', 'fieldset', 'aside', 'span-block', 'frameset', 'frame', 'noframes', 'switch', 'case', 'default', 'epigraph', 'cite-block']);
  const PARA = new Set(['p', 'address', 'dt', 'legend', 'caption']);
  const INLINE_MAP = { em: 'em', i: 'em', cite: 'em', dfn: 'em', var: 'em', strong: 'strong', b: 'strong', sup: 'sup', sub: 'sub', small: 'small', code: 'code', tt: 'code', kbd: 'code', samp: 'code' };
  const NOTE_TYPES = /\b(footnote|endnote|rearnote|note)\b/;
  const isNoteEl = (el) => NOTE_TYPES.test(el.a['epub:type'] || '') || /doc-(foot|end)note\b/.test(el.a.role || '') ;

  /**
   * new PRC.Sanitizer({ css, img(src) → key|null, link(href) → '#id'|null, target(id) → canonical id|null, noteContainer? })
   *   .walk(tree)   append the blocks of a parsed document (or element)
   *   .blocks       [{ tag, cls, inner, text, size, bold, ids, pb, file }]
   */
  class Sanitizer {
    constructor(opts = {}) {
      this.o = opts;
      this.blocks = [];
      this.out = this.blocks;        // current block target (swapped for blockquote/li/td/aside/figure)
      this.run = null;               // current inline run
      this.inl = [];                 // open inline tags [{open, close}] (reopened after a block interrupts them)
      this.pendingIds = [];
      this.pb = false;               // a print page-break marker came before the next block
      this.file = 0;
      this.pre = 0;
      this.para = null;              // paragraph context {tag, center}
    }
    walk(node, st) {
      st = st || { size: 16, bold: false, italic: false, center: false, explicit: false };
      this.node(node, st);
      this.flush();
      return this;
    }

    /* inline run handling */
    ensureRun(st) {
      if (!this.run) {
        this.run = { h: '', t: '', ids: [], stats: new Map(), bold: 0, ital: 0, exp: 0, n: 0, imgs: 0, ctx: this.para || { tag: 'p', center: st.center } };
        for (const t of this.inl) this.run.h += t.open;
      }
      return this.run;
    }
    text(s, st) {
      if (!this.pre) s = s.replace(/[\t\n\r\f ]+/g, ' ');
      if (!s) return;
      const r = this.run;
      if (!r && !s.trim()) return;               // whitespace between blocks
      const run = this.ensureRun(st);
      if (!this.pre && s[0] === ' ' && (!run.t || /[ \n]$/.test(run.t))) s = s.slice(1);
      if (!s) return;
      run.t += s; run.h += esc(s);
      const n = s.replace(/\s/g, '').length;
      if (n) { const k = Math.round(st.size * 4) / 4; run.stats.set(k, (run.stats.get(k) || 0) + n); run.n += n; if (st.explicit) run.exp += n; if (st.bold) run.bold += n; if (st.italic) run.ital += n; }
    }
    raw(h, st) { this.ensureRun(st).h += h; }
    flush() {
      const r = this.run; this.run = null;
      if (!r) return;
      for (let k = this.inl.length - 1; k >= 0; k--) r.h += this.inl[k].close;
      let h = r.h.replace(/^(\s|<br>)+/, '').replace(/(\s|<br>)+$/, '');
      // remove empty inline wrappers left by interruptions
      for (let k = 0; k < 3; k++) h = h.replace(/<(em|strong|sup|sub|small|code|a)( [^>]*)?>(\s*)<\/\1>/g, '$3');
      h = h.replace(/(<br>\s*){3,}/g, '<br><br>');
      h = h.replace(/(<sup><a href="[^"]*">)\[([\w*†‡]{1,4})\](<\/a><\/sup>)/g, '$1$2$3');      // [1] → 1 inside note references
      const t = r.t.replace(/\s+/g, ' ').trim();
      if (!t && !r.imgs) { if (r.ids.length) this.pendingIds.push(...r.ids); return; }
      const ctx = r.ctx;
      // an image alone in a paragraph is a figure
      if (!t && r.imgs) {
        for (const m of h.match(/<img [^>]*>/g) || []) this.emit({ tag: 'figure', inner: m, text: '', ids: r.ids });
        return;
      }
      // "* * *", "⁂", "~" alone on a line: a scene break
      if (/^([*•·#~⁂✱❧§]\s*){1,5}$/.test(t) && !/^h/.test(r.ctx.tag)) { this.emit({ tag: 'hr', cls: 'scene', inner: '', text: '', ids: r.ids }); return; }
      let size = 0, best = -1; for (const [k, v] of r.stats) if (v > best) { best = v; size = k; }
      let tag = ctx.tag, cls = '';
      if (/^h[1-6]$/.test(tag)) { tag = 'h' + Math.min(4, +tag[1]); h = PRC.plainHeading(h); }
      else if (tag === 'p' && ctx.center && t.length <= 200) cls = 'center';
      if (ctx.cls) cls = ctx.cls;
      this.emit({ tag, cls, inner: h, text: t, size, bold: r.n ? r.bold / r.n : 0, italic: r.n ? r.ital / r.n : 0, ids: r.ids, explicit: r.n ? r.exp / r.n > 0.5 : !!ctx.explicit });
    }
    emit(b) {
      b.ids = this.pendingIds.concat(b.ids || []); this.pendingIds = [];
      b.pb = this.pb; this.pb = false; b.file = this.file;
      b.cls = b.cls || ''; b.text = b.text || '';
      this.out.push(b);
    }
    /** Walk children into a separate list of blocks (for blockquote, li, td, aside, figure). */
    sub(el, st, para) {
      this.flush();
      const saveOut = this.out, saveInl = this.inl, savePara = this.para;
      const list = []; this.out = list; this.inl = []; this.para = para || null;
      for (const k of el.c) this.node(k, st);
      this.flush();
      this.out = saveOut; this.inl = saveInl; this.para = savePara;
      return list;
    }

    node(n, ps) {
      if (typeof n === 'string') { this.text(n, ps); return; }
      const t = n.t, a = n.a;
      // print page markers from PDF-derived EPUBs (<div epub:type="pagebreak">, <span role="doc-pagebreak">)
      if (/pagebreak/.test(a['epub:type'] || '') || a.role === 'doc-pagebreak') { this.flush(); this.pb = true; this.addId(a.id, true); return; }
      if (DROP.has(t)) return;
      if (t === 'nav' && /\b(toc|page-list|landmarks)\b/.test(a['epub:type'] || '')) return;
      const st = styleOf(n, ps, this.o.css);
      if (st.hidden) return;
      if (t === 'svg') { this.svg(n, st); return; }
      if (t === 'math') { this.text(' ' + PRC.nodeText(n).replace(/\s+/g, ' ').trim() + ' ', st); return; }
      if (t === 'br') { if (this.run) { this.raw('<br>', st); this.run.t += ' '; } return; }
      if (t === 'img' || t === 'image') { this.img(n, st); return; }
      if (t === 'hr') { this.flush(); this.addId(a.id, true); this.emit({ tag: 'hr', cls: 'scene', inner: '', text: '' }); return; }
      if (t === 'a') { this.link(n, st); return; }
      if (INLINE_MAP[t] || st.va) { this.inline(n, st, INLINE_MAP[t] || st.va); return; }
      if (/^h[1-6]$/.test(t)) { this.para_(n, st, { tag: t }); return; }
      if (PARA.has(t)) { this.para_(n, st, { tag: 'p', center: st.center, em: st.italic && !ps.italic, strong: st.bold && !ps.bold }); return; }
      if (t === 'blockquote') { this.blockquote(n, st); return; }
      if (t === 'ul' || t === 'ol') { this.list(n, st); return; }
      if (t === 'li') { this.list({ t: 'ul', a: {}, c: [n] }, ps); return; }
      if (t === 'table') { this.table(n, st); return; }
      if (t === 'pre') { this.preBlock(n, st); return; }
      if (t === 'figure') { this.figure(n, st); return; }
      if (isNoteEl(n) && t !== 'a') { this.note(n, st); return; }
      if (t === 'tr' || t === 'td' || t === 'th' || t === 'tbody' || t === 'thead') { this.table({ t: 'table', a: {}, c: [n] }, ps); return; }
      if (CONTAINER.has(t)) {
        if (t !== '#root' && this.blockish(n)) {            // a div with block children: its inline bits become paragraphs
          this.flush(); this.addId(a.id, true);
          const savePara = this.para; this.para = null;
          for (const k of n.c) this.node(k, st);
          this.flush(); this.para = savePara;
        } else if (t !== '#root' && !this.para) {          // a div with only inline content is a paragraph
          this.para_(n, st, { tag: 'p', center: st.center, em: st.italic && !ps.italic, strong: st.bold && !ps.bold });
        } else for (const k of n.c) this.node(k, st);
        return;
      }
      // everything else (span, font, u, mark, abbr, q, label, time, ruby, unknown tags): unwrap, keep text,
      // but italic/bold that comes from a stylesheet class becomes <em>/<strong>
      if (st.italic && !ps.italic && !this.para_h()) { this.inline(n, st, 'em'); return; }
      if (st.bold && !ps.bold && !this.para_h()) { this.inline(n, st, 'strong'); return; }
      this.addId(a.id, false);
      if (t === 'q') this.text('“', st);
      for (const k of n.c) this.node(k, st);
      if (t === 'q') this.text('”', st);
    }
    para_h() { return !!(this.para && /^h/.test(this.para.tag)); }
    blockish(n) {
      for (const k of n.c) {
        if (typeof k === 'string') continue;
        if (/^(p|div|h[1-6]|ul|ol|li|table|blockquote|pre|figure|section|article|aside|hr|dl|dd|dt|header|footer|nav|main|address|center|svg|details|summary)$/.test(k.t)) return true;
        if (/pagebreak/.test(k.a['epub:type'] || '') || k.a.role === 'doc-pagebreak') return true;
      }
      return false;
    }
    addId(id, block) {
      if (!id || !this.o.target) return;
      const c = this.o.target(id);
      if (!c) return;
      if (!block && this.run) this.run.ids.push(c); else this.pendingIds.push(c);
    }
    para_(n, st, ctx) {
      this.flush();
      const save = this.para, saveInl = this.inl;
      this.para = Object.assign({ explicit: st.explicit }, ctx); this.inl = [];
      // a paragraph styled bold/italic by its class or style attribute keeps that emphasis
      if (ctx.strong) this.inl.push({ open: '<strong>', close: '</strong>' });
      if (ctx.em) this.inl.push({ open: '<em>', close: '</em>' });
      this.addId(n.a.id, true);
      for (const k of n.c) this.node(k, st);
      this.flush();
      this.para = save; this.inl = saveInl;
    }
    inline(n, st, tag) {
      this.addId(n.a.id, false);
      const tok = { open: `<${tag}>`, close: `</${tag}>` };
      if (this.run) this.run.h += tok.open;
      this.inl.push(tok);
      for (const k of n.c) this.node(k, st);
      const i = this.inl.lastIndexOf(tok); if (i >= 0) this.inl.splice(i, 1);
      if (this.run) this.run.h += tok.close;
    }
    link(n, st) {
      this.addId(n.a.id || n.a.name, false);
      const href = n.a.href || n.a['xlink:href'] || '';
      const to = href && this.o.link ? this.o.link(href) : null;
      if (!to) { for (const k of n.c) this.node(k, st); return; }
      const isRef = /noteref/.test(n.a['epub:type'] || '') || n.a.role === 'doc-noteref';
      const txt = PRC.nodeText(n).trim();
      const supWrap = (isRef || /^[\[(]?[\d*†‡§a-z]{1,4}[\])]?$/i.test(txt) && st.va !== 'sup') && !this.inl.some((x) => x.open === '<sup>') && txt.length <= 5;
      const tok = { open: (supWrap ? '<sup>' : '') + `<a href="${PRC.escAttr(to)}">`, close: '</a>' + (supWrap ? '</sup>' : '') };
      if (supWrap) { const run = this.ensureRun(st); run.h += tok.open; run.t += txt.replace(/^[\[(]|[\])]$/g, ''); run.h += esc(txt.replace(/^[\[(]|[\])]$/g, '')); run.h += tok.close; return; }
      this.ensureRun(st).h += tok.open;
      this.inl.push(tok);
      for (const k of n.c) this.node(k, st);
      const i = this.inl.lastIndexOf(tok); if (i >= 0) this.inl.splice(i, 1);
      if (this.run) this.run.h += tok.close;
    }
    img(n, st) {
      const src = n.a.src || n.a['xlink:href'] || n.a.href || '';
      const key = src && this.o.img ? this.o.img(src) : null;
      if (!key) { if (n.a.alt && n.a.alt.trim().length > 1 && !/^(image|img|cover|picture|figure)\b/i.test(n.a.alt)) this.text(' ' + n.a.alt + ' ', st); return; }
      this.addId(n.a.id, false);
      const run = this.ensureRun(st);
      run.h += `<img src="res:${PRC.escAttr(key)}" alt="${PRC.escAttr(PRC.clean(n.a.alt || '').slice(0, 200))}">`; run.imgs++;
    }
    svg(n, st) {
      const im = PRC.findNode(n, (x) => x.t === 'image' || x.t === 'img');
      if (im) this.img(im, st);
    }
    blockquote(n, st) {
      const list = this.sub(n, st);
      let inner = '';
      const text = [];
      for (const b of list) {
        if (b.tag === 'ul' || b.tag === 'ol') inner += PRC.blockHtml(b, true);
        else if (b.tag === 'blockquote') inner += b.inner;       // nested quotes flatten
        else if (b.tag === 'figure' || b.tag === 'table' || b.tag === 'hr') { this.flushInto(inner, text, list[0]); inner = ''; text.length = 0; this.out.push(b); continue; }
        else inner += `<p${b.cls === 'center' || b.cls === 'attrib' ? ` class="${b.cls}"` : ''}>${b.inner}</p>`;
        text.push(b.text);
      }
      this.flushInto(inner, text, list[0]);
    }
    flushInto(inner, text, first) {
      if (!inner) return;
      this.emit({ tag: 'blockquote', inner, text: text.join(' '), ids: first ? first.ids : [], size: first && first.size, explicit: first && first.explicit });
    }
    list(n, st) {
      this.flush(); this.addId(n.a.id, true);
      const ordered = n.t === 'ol';
      // EPUB endnote lists: each item becomes its own note block (so links can point at it)
      if (isNoteEl(n) || n.c.some((k) => k.t === 'li' && isNoteEl(k)) && n.c.filter((k) => k.t === 'li').every((k) => isNoteEl(k) || !k.c.length)) {
        for (const k of n.c) if (typeof k !== 'string') this.note(k, styleOf(k, st, this.o.css));
        return;
      }
      const ids = this.pendingIds; this.pendingIds = [];
      let inner = ''; const text = [];
      const pb = this.pb; this.pb = false;
      for (const k of n.c) {
        if (typeof k === 'string') { if (k.trim()) inner += `<li>${esc(k.trim())}</li>`, text.push(k.trim()); continue; }
        if (k.t !== 'li') {                              // stray content between items
          if (k.t === 'ul' || k.t === 'ol') { const l = this.sub({ t: 'x', a: {}, c: [k] }, st); for (const b of l) { inner += `<li>${PRC.blockHtml(b, true)}</li>`; text.push(b.text); ids.push(...b.ids); } }
          continue;
        }
        const ks = styleOf(k, st, this.o.css);
        if (ks.hidden) continue;
        const l = this.sub(k, ks);
        let li = '', task = false, lt = [];
        for (const b of l) {
          ids.push(...b.ids);
          if (b.tag === 'ul' || b.tag === 'ol') li += PRC.blockHtml(b, true);
          else if (b.tag === 'figure') li += b.inner;
          else if (b.tag === 'blockquote' || b.tag === 'aside') li += (li ? '<br>' : '') + b.inner.replace(/<\/?p[^>]*>/g, ' ');
          else li += (li && !/<\/(ul|ol)>$/.test(li) ? '<br>' : '') + b.inner;
          lt.push(b.text);
        }
        if (k.c.some((x) => x.t === 'input' && /checkbox/i.test(x.a.type || ''))) {
          task = true; const checked = k.c.some((x) => x.t === 'input' && x.a.checked != null);
          li = (checked ? '☑ ' : '☐ ') + li.replace(/^\s+/, '');
        }
        if (k.a.id) { const c = this.o.target && this.o.target(k.a.id); if (c) ids.push(c); }
        inner += `<li${task ? ' class="task"' : ''}>${li}</li>`; text.push(lt.join(' '));
      }
      this.pendingIds = ids; this.pb = pb;
      if (inner) this.emit({ tag: ordered ? 'ol' : 'ul', inner, text: text.join(' '), size: st.size, explicit: st.explicit });
    }
    table(n, st) {
      this.flush(); this.addId(n.a.id, true);
      const rows = []; let caption = null;
      const collect = (el, head) => {
        for (const k of el.c) {
          if (typeof k === 'string') continue;
          if (k.t === 'caption') caption = k;
          else if (k.t === 'thead') collect(k, true);
          else if (k.t === 'tbody' || k.t === 'tfoot') collect(k, false);
          else if (k.t === 'tr') rows.push({ el: k, head });
        }
      };
      collect(n, false);
      if (caption) this.para_(caption, st, { tag: 'p', cls: 'small' });
      if (!rows.length) { for (const k of n.c) this.node(k, st); return; }
      const ids = this.pendingIds; this.pendingIds = [];
      let head = '', body = ''; const text = [];
      for (const r of rows) {
        let tr = '';
        for (const c of r.el.c) {
          if (typeof c === 'string' || (c.t !== 'td' && c.t !== 'th')) continue;
          const l = this.sub(c, styleOf(c, st, this.o.css));
          const cell = l.map((b) => (b.tag === 'figure' ? b.inner : b.tag === 'ul' || b.tag === 'ol' ? PRC.blockHtml(b, true) : b.inner.replace(/<\/?p[^>]*>/g, ' '))).join('<br>');
          for (const b of l) { ids.push(...b.ids); text.push(b.text); }
          const span = ['colspan', 'rowspan'].map((x) => (/^\d{1,2}$/.test(c.a[x] || '') && c.a[x] !== '1' ? ` ${x}="${c.a[x]}"` : '')).join('');
          tr += `<${c.t}${span}>${cell}</${c.t}>`;
        }
        if (!tr) continue;
        if (r.head) head += `<tr>${tr}</tr>`; else body += `<tr>${tr}</tr>`;
      }
      this.pendingIds = ids;
      if (head || body) this.emit({ tag: 'table', inner: (head ? `<thead>${head}</thead>` : '') + `<tbody>${body}</tbody>`, text: text.join(' '), size: st.size });
    }
    preBlock(n, st) {
      this.flush(); this.addId(n.a.id, true);
      const txt = PRC.nodeText(n).replace(/^\n/, '').replace(/\s+$/, '');
      if (!txt.trim()) return;
      const code = PRC.findNode(n, (x) => x.t === 'code');
      this.emit({ tag: 'pre', inner: code ? `<code>${esc(txt)}</code>` : esc(txt), text: txt, size: st.size });
    }
    figure(n, st) {
      const l = this.sub(n, st);
      const imgs = []; const cap = []; const rest = [];
      for (const b of l) {
        const m = b.inner.match(/<img [^>]*>/g);
        if (m && (b.tag === 'figure' || !b.text)) imgs.push(...m); else if (b.text) cap.push(b); else rest.push(b);
      }
      if (!imgs.length) { for (const b of l) this.out.push(b); return; }
      const ids = [].concat(...l.map((b) => b.ids));
      const capHtml = cap.map((b) => b.inner.replace(/<img [^>]*>/g, '')).join('<br>');
      this.out.push({ tag: 'figure', cls: '', inner: imgs.join('') + (capHtml ? `<figcaption>${capHtml}</figcaption>` : ''), text: cap.map((b) => b.text).join(' '), ids, pb: l[0] && l[0].pb, file: this.file });
    }
    note(n, st) {
      const ids = [];
      if (n.a.id && this.o.target) { const c = this.o.target(n.a.id); if (c) ids.push(c); }
      const l = this.sub(n, st);
      if (!l.length) return;
      const inner = l.map((b) => (b.tag === 'ul' || b.tag === 'ol' ? PRC.blockHtml(b, true) : b.tag === 'figure' ? b.inner : b.inner.replace(/<\/?p[^>]*>/g, ' '))).join('<br>');
      for (const b of l) ids.push(...b.ids);
      // back-links ("↩", "^") inside notes are noise in a paged reader
      const clean = inner.replace(/<a href="[^"]*">(\s*(↩|↑|\^|back|return)\s*)<\/a>/gi, '');
      this.emit({ tag: 'aside', cls: 'note', inner: clean, text: l.map((b) => b.text).join(' '), ids });
    }
  }
  PRC.Sanitizer = Sanitizer;
  PRC.styleOf = styleOf;

  /** Block → HTML. nested=true for blocks inside other blocks (no id). */
  PRC.blockHtml = function (b, nested) {
    const id = !nested && b.ids && b.ids.length ? ` id="${PRC.escAttr(b.ids[0])}"` : '';
    const cls = b.cls ? ` class="${b.cls}"` : '';
    if (b.tag === 'hr') return `<hr class="scene"${id}>`;
    return `<${b.tag}${cls}${id}>${b.inner}</${b.tag}>`;
  };

  /** Headings carry their own weight: no <strong>/<small>, and no <em> around the whole heading. */
  PRC.plainHeading = function (h) {
    h = h.replace(/<\/?(strong|small)>/g, '').replace(/^(\s|<br>)+|(\s|<br>)+$/g, '');
    return /^<em>[^]*<\/em>$/.test(h) && h.split('<em>').length === 2 ? h.slice(4, -5).trim() : h;
  };

  /** When most of the text is bold (or italic), that is the body font, not emphasis: drop those tags. */
  PRC.relativeStyles = function (blocks) {
    let n = 0, b = 0, i = 0;
    for (const x of blocks) if (x.text && !/^h\d$/.test(x.tag)) { const k = x.text.length; n += k; b += (x.bold || 0) * k; i += (x.italic || 0) * k; }
    const out = { bold: n > 0 && b / n > 0.5, italic: n > 0 && i / n > 0.5 };
    if (out.bold || out.italic) for (const x of blocks) if (x.inner) x.inner = x.inner.replace(out.bold && out.italic ? /<\/?(strong|em)>/g : out.bold ? /<\/?strong>/g : /<\/?em>/g, '');
    return out;
  };

  /** Add sanitized blocks to a PRC.Book; ids beyond the first become aliases (fixed up by fixAliases). */
  PRC.addBlocks = function (book, blocks, aliases) {
    for (const b of blocks) {
      if (b.drop) continue;
      if (b.ids && b.ids.length > 1 && aliases) for (const x of b.ids.slice(1)) aliases.set(x, b.ids[0]);
      book.add(PRC.blockHtml(b), b.text.length, b.ids && b.ids[0]);
    }
  };
  /** Point links at alias ids to the id that was kept, and drop links whose target never appeared. */
  PRC.fixLinks = function (chapters, anchors, aliases) {
    for (const c of chapters) {
      if (c.html.indexOf('href="#') < 0) continue;
      c.html = c.html.replace(/<a href="#([^"]*)">([\s\S]*?)<\/a>/g, (m, id, inner) => {
        const to = anchors[id] ? id : aliases && aliases.get(id);
        return to && anchors[to] ? `<a href="#${to}">${inner}</a>` : inner;
      }).replace(/<sup><\/sup>/g, '');
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
