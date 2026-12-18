/* Paper Reader: #hash router (PR.router).
 * Each screen change sets location.hash, so the Android back gesture walks back through screens.
 * Overlays (sheets, dialogs, reader menu) push a "~overlay" suffix so Back closes them first. */
(function () {
  'use strict';
  const PR = window.PR;
  const routes = [];        // { pattern: RegExp, handler(match, params) }
  const overlays = [];      // stack of { name, close }
  let current = '';

  function parse(hash) {
    const raw = (hash || '').replace(/^#/, '').split('~')[0];
    const [path, query] = raw.split('?');
    const params = Object.fromEntries(new URLSearchParams(query || ''));
    return { path: path || 'home/library', params };
  }

  function dispatch() {
    const hash = location.hash;
    const overlayCount = (hash.match(/~/g) || []).length;
    // Back pressed while an overlay was open: close overlays above the new depth.
    while (overlays.length > overlayCount) { const o = overlays.pop(); o.closing = true; try { o.close(); } catch (e) { console.error(e); } }
    const { path, params } = parse(hash);
    if (path === current) return;
    current = path;
    for (const r of routes) {
      const m = path.match(r.pattern);
      if (m) { try { r.handler(m, params); } catch (e) { console.error('[router]', e); } return; }
    }
    go('home/library', {}, true);
  }

  /** Navigate. replace=true does not add a history entry (use for the root screen). */
  function go(path, params = {}, replace = false) {
    const q = new URLSearchParams(params).toString();
    const hash = '#' + path + (q ? '?' + q : '');
    if (replace) { history.replaceState(null, '', hash); dispatch(); }
    else if (location.hash === hash) dispatch();
    else location.hash = hash;
  }

  PR.router = {
    /** Register a route: on(/^read\/(.+)$/, (m, params) => ...). First match wins.
     *  Handlers run when the path changes; a change in ?params alone does not re-run them
     *  (modules that care listen to 'hashchange' themselves, as the homepage does). */
    on(pattern, handler) { routes.push({ pattern, handler }); },
    go,
    back() { history.length > 1 ? history.back() : go('home/library', {}, true); },
    current: () => parse(location.hash),
    start() {
      // After a reload no overlay is open, so drop leftover "~sheet" markers from the address.
      if (location.hash.includes('~')) history.replaceState(null, '', location.hash.split('~')[0]);
      addEventListener('hashchange', dispatch); dispatch();
    },
    /** Called by PR.ui when an overlay opens: adds "~name" to the hash so Back closes it. */
    pushOverlay(name, close) {
      overlays.push({ name, close });
      // An empty hash would turn "~name" into a path; always build on a real hash.
      const base = location.hash.replace(/^#/, '') ? location.hash : '#home/library';
      history.pushState(null, '', base + '~' + name);
    },
    /** Called when an overlay closes by itself (button/tap outside): drop its history entry. */
    popOverlay(name) {
      const i = overlays.map((o) => o.name).lastIndexOf(name);
      if (i < 0) return;
      const o = overlays[i];
      overlays.splice(i, 1);
      if (!o.closing && location.hash.endsWith('~' + name)) history.back();
    },
  };
})();
