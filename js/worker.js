/* Paper Reader: conversion worker. One worker per import; the page terminates it when done.
 *
 * Message in:   { buf: ArrayBuffer (transferred), name: file name, resources?: [{ path, bytes, type }], basePath? }
 * Messages out: { type: 'progress', frac, text }
 *               { type: 'done', book }                 book = ConvertedBook (js/contract.js)
 *               { type: 'error', code, message }
 *
 * Everything is local: the converter files and libraries are loaded from js/convert/ and vendor/
 * (paths are relative to this file, so the app also works from a sub-folder such as GitHub Pages).
 * Heavy libraries (pdf.js, JSZip, mammoth, marked) are loaded only when a file needs them.
 */
/* global importScripts, PRC */
'use strict';
importScripts('convert/core.js', 'convert/html.js', 'convert/repair.js', 'convert/txt2book.js',
  'convert/epub.js', 'convert/formats.js', 'convert/pdf2book.js', 'convert/main.js');

// pdf.js runs inside this worker (pdf.worker.min.js is loaded next to pdf.min.js, so no nested worker).
// cMaps and standard fonts come from the local vendor folder; useWorkerFetch makes pdf.js fetch them
// here instead of trying to use a DOM.
const vendor = (p) => new URL('../vendor/' + p, self.location.href).href;
PRC.pdfParams = {
  cMapUrl: vendor('pdfjs/cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: vendor('pdfjs/standard_fonts/'),
  useWorkerFetch: true,
};
const _need = PRC.need;
PRC.need = function (name) {
  _need(name);
  if (name === 'pdf' && self.pdfjsLib && !self.pdfjsLib.GlobalWorkerOptions.workerSrc) {
    self.pdfjsLib.GlobalWorkerOptions.workerSrc = vendor('pdfjs/pdf.worker.min.js');
  }
};

self.onmessage = async (e) => {
  const { buf, name, resources, basePath } = e.data || {};
  let last = 0;
  const onProgress = (frac, text) => {
    const now = Date.now();
    if (now - last < 120 && frac < 1) return;          // at most ~8 messages a second
    last = now;
    self.postMessage({ type: 'progress', frac: Math.max(0, Math.min(1, frac)), text: text || '' });
  };
  try {
    const book = await PRC.convertBuffer(buf, name, { onProgress, resources, basePath });
    delete book.debug;
    self.postMessage({ type: 'done', book });
  } catch (err) {
    const code = err && err.code ? err.code : 'corrupt';
    const message = err && err.code ? err.message : 'Something went wrong while converting this file' + (err && err.message ? ': ' + err.message : '.');
    if (!(err && err.code)) console.error('[convert]', err);
    self.postMessage({ type: 'error', code, message });
  }
};
