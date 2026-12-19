/* Paper Reader: service worker (offline app shell).
 *
 * What it does:
 *  - Install: downloads every app file in PRECACHE into one versioned cache. After that the app
 *    opens and works with no internet at all.
 *  - Fetch: app files come from that cache first (cache-first). Page loads ("navigations") always get
 *    the cached index.html. Books are NEVER stored here: they live in IndexedDB (js/store.js).
 *  - Share target (Android "Share → Paper Reader"): the shared files arrive as a POST to ./share-target.
 *    They are put in a small IndexedDB inbox ('paper-reader-inbox') and the page is sent to ./#import,
 *    where js/pwa.js picks them up and hands them to the import queue.
 *  - Updates: a new version installs in the background and then WAITS. js/pwa.js shows
 *    "New version available · Reload"; that button sends SKIP_WAITING. Activate deletes old caches.
 *
 * VERSION and PRECACHE are generated: run `python3 tools/build-sw.py` before every deploy.
 * Do not edit the lines between the BUILD markers by hand.
 */
'use strict';

/* BUILD:VERSION-START */
const VERSION = '175eacb11dca';
/* BUILD:VERSION-END */

/* BUILD:PRECACHE-START */
const PRECACHE = [
  'index.html',
  'manifest.webmanifest',
  'css/base.css',
  'css/extras.css',
  'css/fonts.css',
  'css/home.css',
  'css/reader.css',
  'js/app.js',
  'js/contract.js',
  'js/pwa.js',
  'js/router.js',
  'js/settings.js',
  'js/store.js',
  'js/ui.js',
  'js/worker.js',
  'js/convert/client.js',
  'js/convert/core.js',
  'js/convert/epub.js',
  'js/convert/formats.js',
  'js/convert/html.js',
  'js/convert/main.js',
  'js/convert/pdf2book.js',
  'js/convert/repair.js',
  'js/convert/txt2book.js',
  'js/extras/annotations.js',
  'js/extras/search.js',
  'js/extras/selection.js',
  'js/extras/stats.js',
  'js/home/backup.js',
  'js/home/import.js',
  'js/home/library.js',
  'js/home/shell.js',
  'js/home/views.js',
  'js/reader/input.js',
  'js/reader/paginator.js',
  'js/reader/panels.js',
  'js/reader/reader.js',
  'vendor/jszip.LICENSE',
  'vendor/jszip.min.js',
  'vendor/mammoth.LICENSE',
  'vendor/mammoth.browser.min.js',
  'vendor/marked.LICENSE',
  'vendor/marked.min.js',
  'vendor/pdfjs/LICENSE',
  'vendor/pdfjs/pdf.min.js',
  'vendor/pdfjs/pdf.worker.min.js',
  'vendor/pdfjs/cmaps/78-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/78-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/78-H.bcmap',
  'vendor/pdfjs/cmaps/78-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/78-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/78-V.bcmap',
  'vendor/pdfjs/cmaps/78ms-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/78ms-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/83pv-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/90ms-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/90ms-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/90msp-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/90msp-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/90pv-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/90pv-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/Add-H.bcmap',
  'vendor/pdfjs/cmaps/Add-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/Add-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/Add-V.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-0.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-1.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-3.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-4.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-5.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-6.bcmap',
  'vendor/pdfjs/cmaps/Adobe-CNS1-UCS2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-0.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-1.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-3.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-4.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-5.bcmap',
  'vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-0.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-1.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-3.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-4.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-5.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-6.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Japan1-UCS2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Korea1-0.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Korea1-1.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Korea1-2.bcmap',
  'vendor/pdfjs/cmaps/Adobe-Korea1-UCS2.bcmap',
  'vendor/pdfjs/cmaps/B5-H.bcmap',
  'vendor/pdfjs/cmaps/B5-V.bcmap',
  'vendor/pdfjs/cmaps/B5pc-H.bcmap',
  'vendor/pdfjs/cmaps/B5pc-V.bcmap',
  'vendor/pdfjs/cmaps/CNS-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/CNS-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/CNS1-H.bcmap',
  'vendor/pdfjs/cmaps/CNS1-V.bcmap',
  'vendor/pdfjs/cmaps/CNS2-H.bcmap',
  'vendor/pdfjs/cmaps/CNS2-V.bcmap',
  'vendor/pdfjs/cmaps/ETHK-B5-H.bcmap',
  'vendor/pdfjs/cmaps/ETHK-B5-V.bcmap',
  'vendor/pdfjs/cmaps/ETen-B5-H.bcmap',
  'vendor/pdfjs/cmaps/ETen-B5-V.bcmap',
  'vendor/pdfjs/cmaps/ETenms-B5-H.bcmap',
  'vendor/pdfjs/cmaps/ETenms-B5-V.bcmap',
  'vendor/pdfjs/cmaps/EUC-H.bcmap',
  'vendor/pdfjs/cmaps/EUC-V.bcmap',
  'vendor/pdfjs/cmaps/Ext-H.bcmap',
  'vendor/pdfjs/cmaps/Ext-RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/Ext-RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/Ext-V.bcmap',
  'vendor/pdfjs/cmaps/GB-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GB-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/GB-H.bcmap',
  'vendor/pdfjs/cmaps/GB-V.bcmap',
  'vendor/pdfjs/cmaps/GBK-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GBK-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/GBK2K-H.bcmap',
  'vendor/pdfjs/cmaps/GBK2K-V.bcmap',
  'vendor/pdfjs/cmaps/GBKp-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GBKp-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/GBT-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GBT-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/GBT-H.bcmap',
  'vendor/pdfjs/cmaps/GBT-V.bcmap',
  'vendor/pdfjs/cmaps/GBTpc-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GBTpc-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/GBpc-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/GBpc-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/H.bcmap',
  'vendor/pdfjs/cmaps/HKdla-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKdla-B5-V.bcmap',
  'vendor/pdfjs/cmaps/HKdlb-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKdlb-B5-V.bcmap',
  'vendor/pdfjs/cmaps/HKgccs-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKgccs-B5-V.bcmap',
  'vendor/pdfjs/cmaps/HKm314-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKm314-B5-V.bcmap',
  'vendor/pdfjs/cmaps/HKm471-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKm471-B5-V.bcmap',
  'vendor/pdfjs/cmaps/HKscs-B5-H.bcmap',
  'vendor/pdfjs/cmaps/HKscs-B5-V.bcmap',
  'vendor/pdfjs/cmaps/Hankaku.bcmap',
  'vendor/pdfjs/cmaps/Hiragana.bcmap',
  'vendor/pdfjs/cmaps/KSC-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/KSC-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/KSC-H.bcmap',
  'vendor/pdfjs/cmaps/KSC-Johab-H.bcmap',
  'vendor/pdfjs/cmaps/KSC-Johab-V.bcmap',
  'vendor/pdfjs/cmaps/KSC-V.bcmap',
  'vendor/pdfjs/cmaps/KSCms-UHC-H.bcmap',
  'vendor/pdfjs/cmaps/KSCms-UHC-HW-H.bcmap',
  'vendor/pdfjs/cmaps/KSCms-UHC-HW-V.bcmap',
  'vendor/pdfjs/cmaps/KSCms-UHC-V.bcmap',
  'vendor/pdfjs/cmaps/KSCpc-EUC-H.bcmap',
  'vendor/pdfjs/cmaps/KSCpc-EUC-V.bcmap',
  'vendor/pdfjs/cmaps/Katakana.bcmap',
  'vendor/pdfjs/cmaps/LICENSE',
  'vendor/pdfjs/cmaps/NWP-H.bcmap',
  'vendor/pdfjs/cmaps/NWP-V.bcmap',
  'vendor/pdfjs/cmaps/RKSJ-H.bcmap',
  'vendor/pdfjs/cmaps/RKSJ-V.bcmap',
  'vendor/pdfjs/cmaps/Roman.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UCS2-H.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UCS2-V.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF16-H.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF16-V.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF8-H.bcmap',
  'vendor/pdfjs/cmaps/UniCNS-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UCS2-H.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UCS2-V.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF16-H.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF16-V.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF8-H.bcmap',
  'vendor/pdfjs/cmaps/UniGB-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UCS2-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UCS2-HW-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UCS2-HW-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UCS2-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF16-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF16-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF8-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF16-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF16-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF8-H.bcmap',
  'vendor/pdfjs/cmaps/UniJIS2004-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/UniJISPro-UCS2-HW-V.bcmap',
  'vendor/pdfjs/cmaps/UniJISPro-UCS2-V.bcmap',
  'vendor/pdfjs/cmaps/UniJISPro-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/UniJISX0213-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniJISX0213-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniJISX02132004-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniJISX02132004-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UCS2-H.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UCS2-V.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF16-H.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF16-V.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF32-H.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF32-V.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF8-H.bcmap',
  'vendor/pdfjs/cmaps/UniKS-UTF8-V.bcmap',
  'vendor/pdfjs/cmaps/V.bcmap',
  'vendor/pdfjs/cmaps/WP-Symbol.bcmap',
  'vendor/pdfjs/standard_fonts/FoxitDingbats.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixed.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSymbol.pfb',
  'vendor/pdfjs/standard_fonts/LICENSE_FOXIT',
  'vendor/pdfjs/standard_fonts/LICENSE_LIBERATION',
  'vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  'fonts/atkinson-hyperlegible-latin-400-italic.woff2',
  'fonts/atkinson-hyperlegible-latin-400-normal.woff2',
  'fonts/atkinson-hyperlegible-latin-700-normal.woff2',
  'fonts/atkinson-hyperlegible-latin-ext-400-italic.woff2',
  'fonts/atkinson-hyperlegible-latin-ext-400-normal.woff2',
  'fonts/atkinson-hyperlegible-latin-ext-700-normal.woff2',
  'fonts/atkinson-hyperlegible.LICENSE',
  'fonts/eb-garamond-latin-400-italic.woff2',
  'fonts/eb-garamond-latin-400-normal.woff2',
  'fonts/eb-garamond-latin-700-normal.woff2',
  'fonts/eb-garamond-latin-ext-400-italic.woff2',
  'fonts/eb-garamond-latin-ext-400-normal.woff2',
  'fonts/eb-garamond-latin-ext-700-normal.woff2',
  'fonts/eb-garamond.LICENSE',
  'fonts/figtree-latin-400-normal.woff2',
  'fonts/figtree-latin-600-normal.woff2',
  'fonts/figtree-latin-800-normal.woff2',
  'fonts/figtree-latin-ext-400-normal.woff2',
  'fonts/figtree-latin-ext-600-normal.woff2',
  'fonts/figtree-latin-ext-800-normal.woff2',
  'fonts/figtree.LICENSE',
  'fonts/literata-latin-400-italic.woff2',
  'fonts/literata-latin-400-normal.woff2',
  'fonts/literata-latin-700-normal.woff2',
  'fonts/literata-latin-ext-400-italic.woff2',
  'fonts/literata-latin-ext-400-normal.woff2',
  'fonts/literata-latin-ext-700-normal.woff2',
  'fonts/literata.LICENSE',
  'fonts/source-serif-4-latin-400-italic.woff2',
  'fonts/source-serif-4-latin-400-normal.woff2',
  'fonts/source-serif-4-latin-700-normal.woff2',
  'fonts/source-serif-4-latin-ext-400-italic.woff2',
  'fonts/source-serif-4-latin-ext-400-normal.woff2',
  'fonts/source-serif-4-latin-ext-700-normal.woff2',
  'fonts/source-serif-4.LICENSE',
  'fonts/tinos-latin-400-italic.woff2',
  'fonts/tinos-latin-400-normal.woff2',
  'fonts/tinos-latin-700-normal.woff2',
  'fonts/tinos-latin-ext-400-italic.woff2',
  'fonts/tinos-latin-ext-400-normal.woff2',
  'fonts/tinos-latin-ext-700-normal.woff2',
  'fonts/tinos.LICENSE',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon.svg',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
];
/* BUILD:PRECACHE-END */

const PREFIX = 'paper-reader-app-';
const CACHE = PREFIX + VERSION;
const SCOPE = new URL('./', self.location).href;            // e.g. https://user.github.io/repo/
const INDEX = new URL('index.html', SCOPE).href;
const SHARE_URL = new URL('share-target', SCOPE).href;
// Folders whose files are app code. Anything fetched from these that is missing from PRECACHE
// (e.g. someone forgot to run build-sw.py) is cached on first use as a safety net.
const APP_DIRS = ['css/', 'js/', 'vendor/', 'fonts/', 'icons/'].map((d) => SCOPE + d);

/* ── Install: fetch the whole app shell (bypassing the HTTP cache) ── */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache:'reload' so a stale HTTP-cached file never ends up in a new version.
    await cache.addAll(PRECACHE.map((u) => new Request(new URL(u, SCOPE).href, { cache: 'reload' })));
    // No skipWaiting() here: an update waits until the user taps "Reload" (see js/pwa.js).
  })());
});

/* ── Activate: delete caches of older versions, take control of open pages ── */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* ── Messages from the page ── */
self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'SKIP_WAITING') self.skipWaiting();
  else if (msg.type === 'STATUS') {
    // Reply on the MessageChannel port: how many app files are cached for this version.
    event.waitUntil((async () => {
      let cached = 0;
      try {
        const cache = await caches.open(CACHE);
        cached = (await cache.keys()).length;
      } catch (_) { /* ignore */ }
      const port = event.ports && event.ports[0];
      if (port) port.postMessage({ version: VERSION, cached, total: PRECACHE.length });
    })());
  }
});

/* ── Fetch ── */
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Android share sheet → POST ./share-target
  if (req.method === 'POST' && req.url.split('?')[0] === SHARE_URL) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  if (!req.url.startsWith(SCOPE)) return;                       // other origins / outside the app: browser default

  if (req.mode === 'navigate') {
    event.respondWith(appShell(req));
    return;
  }
  event.respondWith(cacheFirst(req));
});

/** Any page load inside the app gets the cached index.html (the router reads the #hash). */
async function appShell(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(INDEX);
  if (hit) return hit;
  try { return await fetch(req); }                                // first visit before install finished
  catch (_) { return new Response('<h1>Paper Reader is offline</h1><p>Open it once with internet to install it.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }); }
}

/** App files: cache first, network second. */
async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true, ignoreVary: true });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    // Safety net: an app file missing from PRECACHE gets cached now, so it also works offline next time.
    if (res.ok && res.type === 'basic' && APP_DIRS.some((d) => req.url.startsWith(d))) {
      cache.put(req.url.split('?')[0], res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    return Response.error();
  }
}

/* ── Share target inbox (IndexedDB, separate from the library database) ── */
function inboxDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('paper-reader-inbox', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function receiveShare(req) {
  let n = 0;
  try {
    const form = await req.formData();
    const files = form.getAll('books').filter((f) => f && typeof f !== 'string');
    if (files.length) {
      const db = await inboxDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        const st = tx.objectStore('files');
        for (const f of files) {
          // Store as Blob + name: File objects round-trip less reliably on some Android builds.
          st.add({ blob: f.slice(0, f.size, f.type), name: f.name || 'shared-file', type: f.type || '', lastModified: f.lastModified || Date.now(), at: Date.now() });
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      db.close();
      n = files.length;
    }
  } catch (err) {
    console.error('[sw] share failed', err);
  }
  return Response.redirect(SCOPE + '#import?shared=' + n, 303);
}
