/* Paper Reader: shared UI helpers (PR.ui): toast, dialog, sheet, busy pill.
 * No alert/confirm/prompt anywhere in the app: use these. */
(function () {
  'use strict';
  const PR = window.PR, h = PR.util.h;

  function layer() {
    let l = document.getElementById('ui-layer');
    if (!l) { l = h('div#ui-layer'); document.body.append(l); }
    return l;
  }

  /** Short message at the bottom. opts.action = { label, run } adds a button (e.g. Undo). */
  function toast(msg, opts = {}) {
    const t = h('div.toast', { role: 'status' }, h('span', { text: msg }));
    if (opts.action) t.append(h('button', { type: 'button', text: opts.action.label, onclick: () => { opts.action.run(); t.remove(); } }));
    // Toasts stack in one column instead of overlapping; keep at most 3.
    let stack = document.getElementById('toasts');
    if (!stack) { stack = h('div#toasts'); layer().append(stack); }
    while (stack.children.length >= 3) stack.firstChild.remove();
    stack.append(t);
    setTimeout(() => t.remove(), opts.ms || (opts.action ? 6000 : 3000));
    return t;
  }

  /** Modal dialog. Resolves with the value of the button pressed (or null when dismissed).
   *  dialog({ title, body (string|Node), buttons: [{ label, value, primary, danger }] }) */
  function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }] }) {
    return new Promise((resolve) => {
      const close = (v) => { d.close(); d.remove(); PR.router && PR.router.popOverlay && PR.router.popOverlay('dialog'); resolve(v); };
      const d = h('dialog.dialog', null,
        title ? h('h2', { text: title }) : null,
        body ? (typeof body === 'string' ? h('p', { text: body }) : body) : null,
        h('div.actions', null, buttons.map((b) => h('button' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''),
          { type: 'button', text: b.label, onclick: () => close(b.value) }))));
      d.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
      d.addEventListener('click', (e) => { if (e.target === d) close(null); });
      layer().append(d);
      d.showModal();
      if (PR.router && PR.router.pushOverlay) PR.router.pushOverlay('dialog', () => close(null));
    });
  }
  const confirm = (title, body, okLabel = 'OK', danger = false) =>
    dialog({ title, body, buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });

  /** Bottom sheet (phone) / side panel (wide). Returns { el, close }. Content node goes inside. */
  function sheet(content, opts = {}) {
    const wrap = h('div.sheet-wrap' + (opts.side ? '.side' : ''), { onclick: (e) => { if (e.target === wrap) close(); } },
      h('div.sheet', { role: 'dialog', 'aria-label': opts.label || '' }, content));
    let closed = false;
    function close() {
      if (closed) return; closed = true; wrap.remove();
      if (PR.router && PR.router.popOverlay) PR.router.popOverlay('sheet');
      opts.onClose && opts.onClose();
    }
    layer().append(wrap);
    if (PR.router && PR.router.pushOverlay) PR.router.pushOverlay('sheet', close);
    return { el: wrap, close };
  }

  /** Small persistent pill for background work ("Importing 2/5"). Returns { set(text, frac), done() }. */
  function busy(text) {
    const bar = h('i'); const label = h('span', { text });
    const pill = h('div.busy', { role: 'status' }, label, h('b', null, bar));
    layer().append(pill);
    return {
      set(t, frac) { if (t) label.textContent = t; if (frac != null) bar.style.width = Math.round(frac * 100) + '%'; },
      done() { pill.remove(); },
    };
  }

  PR.ui = { toast, dialog, confirm, sheet, busy };
})();
