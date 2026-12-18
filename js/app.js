/* Paper Reader: boot. Loads storage + settings, applies the app theme, starts every module, then the router.
 * Module init order: reader, extras (hooks into reader), home (registers home routes + fallback), pwa. */
(function () {
  'use strict';
  const PR = window.PR;

  function applyAppTheme() {
    let t = PR.settings.app().theme;
    if (t === 'auto') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'paper';
    document.documentElement.dataset.appTheme = t;
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta && bg) meta.content = bg;
  }
  PR.applyAppTheme = applyAppTheme;

  async function boot() {
    try { await PR.store.open(); }
    catch (e) {
      console.error(e);
      document.body.append(PR.util.h('p', { style: 'padding:24px', text: 'Storage is not available in this browser window (private mode?). Books cannot be saved.' }));
    }
    await PR.settings.load();
    applyAppTheme();
    PR.bus.on('settings:changed', (d) => { if (d.scope === 'app') applyAppTheme(); });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppTheme);

    for (const name of ['reader', 'extras', 'home', 'pwa']) {
      const m = PR[name];
      if (m && typeof m.init === 'function') {
        try { await m.init(); } catch (e) { console.error('[boot] ' + name, e); }
      }
    }
    PR.router.start();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
