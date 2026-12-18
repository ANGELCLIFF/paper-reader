/* Paper Reader: offline + install glue (PR.pwa).
 *
 *  - Registers the service worker (sw.js) so the app works with no internet.
 *  - Update flow: a new version waits until the user taps "Reload" in a toast.
 *  - "Open with Paper Reader" on the Mac (file_handlers → window.launchQueue) and
 *    "Share → Paper Reader" on Android (sw.js stashes the files in an inbox) both end in PR.home.importFiles.
 *  - Asks the browser once to keep our storage (PR.store.persist) after install or the first import.
 *  - Install button hook for the homepage: PR.pwa.canInstall() / PR.pwa.install().
 *
 * Bus events: 'pwa:update-ready', 'pwa:offline-ready', 'pwa:installable', 'pwa:installed'.
 *
 * Development: on localhost the service worker is OFF by default, so editing files and reloading
 * always shows the latest code. Open the app with ?sw=1 to turn it on for that port (?sw=0 turns it
 * off again and removes it). On the real site (GitHub Pages) it is always on.
 */
(function () {
  'use strict';
  const PR = window.PR;
  const sw = navigator.serviceWorker;

  let reg = null;                 // ServiceWorkerRegistration
  let installEvent = null;        // deferred beforeinstallprompt
  let reloading = false;
  let updateShown = false;
  let persistTried = false;

  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$|\.test$/.test(location.hostname);

  /** Is the service worker wanted on this host? (Always on a real host; opt-in on localhost.) */
  function swWanted() {
    const q = new URLSearchParams(location.search).get('sw');
    try {
      if (q === '1') localStorage.setItem('pr-sw', 'on');
      if (q === '0') localStorage.removeItem('pr-sw');
    } catch (_) { /* storage blocked */ }
    if (q === '0') return false;
    if (!isLocal) return true;
    try { return localStorage.getItem('pr-sw') === 'on'; } catch (_) { return false; }
  }

  function standalone() {
    return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  }

  /* ── Service worker + updates ── */

  async function register() {
    if (!sw) return;
    if (!swWanted()) {
      // Dev mode: make sure no old worker keeps serving stale files on this port.
      const regs = await sw.getRegistrations();
      let removed = false;
      for (const r of regs) if (r.scope === new URL('./', location.href).href) { await r.unregister(); removed = true; }
      if (removed && window.caches) {
        for (const k of await caches.keys()) if (k.startsWith('paper-reader-app-')) await caches.delete(k);
      }
      return;
    }
    const hadController = !!sw.controller;
    try {
      reg = await sw.register('sw.js', { scope: './', updateViaCache: 'none' });
    } catch (e) {
      console.warn('[pwa] service worker not registered', e);
      return;
    }

    // An update already installed and waiting (e.g. from a previous visit).
    if (reg.waiting && sw.controller) updateReady();

    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && sw.controller && hadController) updateReady();   // new version next to the running one
        if (w.state === 'activated' && !hadController) firstInstallDone();              // very first install: now offline-capable
      });
    });

    // After the user tapped "Reload", the new worker takes over → reload once.
    sw.addEventListener('controllerchange', () => {
      if (!reloading) return;                      // first-install claim: nothing to reload
      reloading = false;
      location.reload();
    });

    // First visit where the worker finished installing before this script ran.
    if (!hadController && reg.active && !reg.installing) firstInstallDone();

    // Check for a new version when the app comes back to the foreground (no timers).
    let lastCheck = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (Date.now() - lastCheck < 60 * 60 * 1000) return;     // at most once an hour
      lastCheck = Date.now();
      reg.update().catch(() => {});
    });
  }

  function updateReady() {
    if (updateShown) return;
    updateShown = true;
    PR.bus.emit('pwa:update-ready', {});
    PR.ui.toast('New version available', { action: { label: 'Reload', run: applyUpdate }, ms: 20000 });
  }

  /** Switch to the waiting new version and reload. Safe to call from a Settings button too. */
  function applyUpdate() {
    if (!reg || !reg.waiting) { location.reload(); return; }
    reloading = true;
    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }

  async function firstInstallDone() {
    if (!(await offlineReady())) return;
    PR.bus.emit('pwa:offline-ready', {});
    try {
      if (!(await PR.store.kv('offlineReadyShown', false))) {
        await PR.store.setKv('offlineReadyShown', true);
        PR.ui.toast('Ready to work offline');
      }
    } catch (_) { /* store unavailable */ }
  }

  /** Ask the active service worker how many app files it has cached. */
  function swStatus() {
    return new Promise((resolve) => {
      const target = (reg && reg.active) || sw && sw.controller;
      if (!target) return resolve(null);
      const ch = new MessageChannel();
      const t = setTimeout(() => resolve(null), 3000);        // one-shot guard, not a loop
      ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
      target.postMessage({ type: 'STATUS' }, [ch.port2]);
    });
  }

  /** true when every app file of the running version is cached (the app will open with no internet). */
  async function offlineReady() {
    if (!sw) return false;
    if (!reg) { try { reg = (await sw.getRegistration()) || null; } catch (_) { /* ignore */ } }
    const s = await swStatus();
    return !!(s && s.total > 0 && s.cached >= s.total);
  }

  /* ── Files from outside: Finder "Open with" (Mac) and Share (Android) ── */

  function importFiles(files) {
    if (!files || !files.length) return false;
    if (PR.home && typeof PR.home.importFiles === 'function') {
      PR.home.importFiles(files);
      askPersist();
      return true;
    }
    PR.ui.toast('Import is not available yet');
    return false;
  }

  function setupLaunchQueue() {
    if (!('launchQueue' in window)) return;
    window.launchQueue.setConsumer(async (params) => {
      if (!params || !params.files || !params.files.length) return;
      const files = [];
      for (const h of params.files) {
        try { if (h.kind === 'file') files.push(await h.getFile()); } catch (e) { console.warn('[pwa] launch file', e); }
      }
      if (files.length) importFiles(files);
    });
  }

  function openInbox() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('paper-reader-inbox', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  /** Files shared to the app (stashed by sw.js) → import queue, then clear the inbox. */
  async function pickUpShared() {
    if (!('indexedDB' in window)) return;
    let db;
    try {
      db = await openInbox();
      const rows = await new Promise((resolve, reject) => {
        const r = db.transaction('files').objectStore('files').getAll();
        r.onsuccess = () => resolve(r.result || []);
        r.onerror = () => reject(r.error);
      });
      if (!rows.length) return;
      const files = rows.map((x) => new File([x.blob], x.name, { type: x.type || x.blob.type || '', lastModified: x.lastModified || Date.now() }));
      if (!importFiles(files)) return;                            // keep them for next time
      await new Promise((resolve) => {
        const tx = db.transaction('files', 'readwrite');
        const st = tx.objectStore('files');
        for (const x of rows) st.delete(x.id);
        tx.oncomplete = tx.onerror = tx.onabort = resolve;
      });
    } catch (e) {
      console.warn('[pwa] shared files', e);
    } finally {
      if (db) db.close();
    }
  }

  /* ── Storage protection ── */

  /** Ask once per session (after install or an import) that the browser never evicts the library. */
  async function askPersist() {
    if (persistTried) return;
    persistTried = true;
    try {
      if (navigator.storage && navigator.storage.persisted && await navigator.storage.persisted()) return;
      const ok = await PR.store.persist();
      console.info('[pwa] persistent storage:', ok);
      await PR.store.setKv('persisted', ok);
    } catch (_) { /* quiet */ }
  }

  /* ── Install button (Chrome) ── */

  function setupInstall() {
    addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();                 // keep it for our own "Install app" button
      installEvent = e;
      PR.bus.emit('pwa:installable', {});
    });
    addEventListener('appinstalled', () => {
      installEvent = null;
      PR.bus.emit('pwa:installed', {});
      askPersist();
    });
  }

  async function install() {
    if (!installEvent) return 'unavailable';
    const e = installEvent;
    installEvent = null;
    try {
      await e.prompt();
      const choice = await e.userChoice;
      return choice && choice.outcome;    // 'accepted' | 'dismissed'
    } catch (_) {
      return 'unavailable';
    }
  }

  PR.pwa = {
    async init() {
      setupInstall();
      setupLaunchQueue();
      PR.bus.on('library:changed', () => askPersist());
      if (standalone()) askPersist();
      // Don't block boot on the service worker.
      register().catch((e) => console.warn('[pwa]', e));
      await pickUpShared();
    },
    canInstall: () => !!installEvent,
    install,
    isInstalled: standalone,
    offlineReady,
    applyUpdate,
    updateWaiting: () => !!(reg && reg.waiting && sw && sw.controller),
    /** { version, cached, total } from the service worker, or null when it isn't running. */
    status: swStatus,
  };
})();
