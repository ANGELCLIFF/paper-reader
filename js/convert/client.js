/* Paper Reader: converter API on the page (PR.convert). The work itself runs in js/worker.js.
 *
 *   PR.convert.sniff(file) → Promise<'pdf'|'epub'|'txt'|'md'|'docx'|'html'|'fb2'|null>
 *   PR.convert.convertFile(file, { onProgress(frac, text), signal, resources, basePath }) → Promise<ConvertedBook>   (js/contract.js)
 *      resources: picture files that belong to an HTML/Markdown page, [{ path, file }] (path relative to the
 *      picked folder, or just the file name); basePath: the page's own folder within those paths.
 *      The result may carry .packed: a .zip Blob of page + pictures, to keep as the original file.
 *      Errors are Error objects with .code: 'unsupported' | 'drm' | 'corrupt' | 'empty' (+ 'aborted' if signal fires)
 *      and a friendly .message that can be shown as is.
 *
 * One worker per conversion; the file's bytes are transferred (not copied) and the worker is terminated afterwards.
 */
(function () {
  'use strict';
  const PR = (window.PR = window.PR || {});
  // js/worker.js, found relative to this script so the app also works from a sub-folder
  const WORKER_URL = document.currentScript ? new URL('../worker.js', document.currentScript.src).href : 'js/worker.js';

  function err(code, message) { const e = new Error(message); e.code = code; return e; }
  const ascii = (u8, a, b) => { let s = ''; for (let i = a; i < Math.min(b, u8.length); i++) s += String.fromCharCode(u8[i]); return s; };

  /** Quick format check from the first bytes + file name (mirrors PRC.sniffBytes in js/convert/main.js). */
  async function sniff(file) {
    if (!file) return null;
    const name = String(file.name || '').toLowerCase();
    const ext = (name.match(/\.([a-z0-9]+)$/) || [])[1] || '';
    let head;
    try { head = new Uint8Array(await file.slice(0, 4096).arrayBuffer()); } catch (e) { return null; }
    if (!head.length) return null;
    const start = ascii(head, 0, 1024);
    if (start.indexOf('%PDF-') >= 0) return 'pdf';
    if (head[0] === 0x50 && head[1] === 0x4B) {
      const s = ascii(head, 0, head.length);
      if (s.indexOf('mimetypeapplication/epub+zip') >= 0 || /META-INF\/container\.xml|\.opf/.test(s)) return 'epub';
      if (/word\/document\.xml|word\/_rels/.test(s)) return 'docx';
      if (ext === 'epub' || ext === 'docx') return ext;
      if (/\.fb2/.test(s)) return 'fb2';
      return null;
    }
    if (ascii(head, 60, 68) === 'BOOKMOBI') return null;
    let nulE = 0, nulO = 0; const m = Math.min(head.length, 2048);
    for (let i = 0; i < m; i++) if (head[i] === 0) (i & 1 ? nulO++ : nulE++);
    const nul = nulE + nulO;
    const utf16 = (head[0] === 0xFF && head[1] === 0xFE) || (head[0] === 0xFE && head[1] === 0xFF) || (Math.max(nulE, nulO) > m * 0.15 && Math.min(nulE, nulO) < m * 0.01);
    if (nul > 2 && !utf16) return null;
    const low = (utf16 ? new TextDecoder(head[0] === 0xFE ? 'utf-16be' : 'utf-16le').decode(head) : start).slice(0, 1024).toLowerCase();
    if (/<fictionbook/.test(low) || ext === 'fb2') return 'fb2';
    if (['html', 'htm', 'xhtml', 'xht', 'shtml'].includes(ext)) return 'html';
    if (['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdwn', 'mdtext', 'rmd'].includes(ext)) return 'md';
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype html|<html[\s>])/.test(low)) return 'html';
    if (['pdf', 'epub', 'docx', 'doc', 'rtf', 'odt', 'cbz', 'cbr', 'djvu', 'mobi', 'azw', 'azw3', 'lit', 'pdb'].includes(ext)) return null;
    return 'txt';
  }

  /** Convert a File/Blob into a ConvertedBook in a background worker. */
  async function convertFile(file, opts = {}) {
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    if (!file || !file.size) throw err('empty', 'This file is empty.');
    if (opts.signal && opts.signal.aborted) throw err('aborted', 'Import cancelled.');
    onProgress(0, 'Opening file');
    let buf;
    try { buf = await file.arrayBuffer(); } catch (e) { throw err('corrupt', 'This file could not be read from your device.'); }
    // companion files of a web page (its pictures): [{ path, file }] → [{ path, bytes, type }]
    const resources = [];
    for (const r of opts.resources || []) {
      try { resources.push({ path: r.path, bytes: new Uint8Array(await r.file.arrayBuffer()), type: r.file.type || '' }); } catch (_) {}
    }
    return new Promise((resolve, reject) => {
      let worker;
      try { worker = new Worker(WORKER_URL); } catch (e) { reject(err('corrupt', 'The converter could not start: ' + e.message)); return; }
      let settled = false;
      const finish = (fn, v) => {
        if (settled) return; settled = true;
        worker.terminate();
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      const onAbort = () => finish(reject, err('aborted', 'Import cancelled.'));
      if (opts.signal) opts.signal.addEventListener('abort', onAbort);
      worker.onmessage = (e) => {
        const d = e.data || {};
        if (d.type === 'progress') { try { onProgress(d.frac, d.text); } catch (x) { console.error(x); } }
        else if (d.type === 'done') {
          const book = d.book;
          book.converterVersion = PR.CONVERTER_VERSION || book.converterVersion;
          finish(resolve, book);
        } else if (d.type === 'error') finish(reject, err(d.code || 'corrupt', d.message || 'This file could not be converted.'));
      };
      worker.onerror = (e) => { e.preventDefault && e.preventDefault(); finish(reject, err('corrupt', 'The converter stopped unexpectedly' + (e.message ? ': ' + e.message : '.'))); };
      worker.postMessage({ buf, name: file.name || 'book', resources, basePath: opts.basePath || '' }, [buf, ...resources.map((r) => r.bytes.buffer)]);
    });
  }

  PR.convert = { sniff, convertFile };
})();
