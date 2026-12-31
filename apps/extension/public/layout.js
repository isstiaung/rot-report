// Runs in <head>, before anything is drawn (an extension page allows no inline script, so it is a file): marks <html>
// with the cards this page showed last time, as saveLayout in lib/page.ts stored them, and page.css draws those cards
// from the first paint instead of the fresh-install layout in the HTML. main.ts takes over with clearLayoutMarks().
// It also puts back the status pill and the values that are filled in late, as last drawn, so they open at the size
// they will have. Each goes back as soon as the parser has read it (a MutationObserver's callback runs before the
// browser can paint, and a slow machine can paint before the whole page is read); the rest when the page is read.
// First of all, the theme (Auto / Light / Dark, chosen on the settings page and kept in this extension's localStorage, so
// the popup follows it): page.css reads <html data-theme>, and the toolbar colour follows.
try {
  let t = localStorage.getItem('rr-theme');
  if (t !== 'light' && t !== 'dark') t = 'auto';
  document.documentElement.setAttribute('data-theme', t);
  if (t !== 'auto') {
    for (const m of document.querySelectorAll('meta[name=theme-color]')) m.content = t === 'dark' ? '#121212' : '#ffffff';
  }
} catch {
  document.documentElement.setAttribute('data-theme', 'auto');
}
try {
  const page = location.pathname.replace(/^\/|\.html$/g, '');
  const last = JSON.parse(localStorage.getItem('layout:' + page) || 'null');
  for (const k of ['paired', 'pair', 'conn']) {
    if (last && typeof last[k] === 'boolean') document.documentElement.setAttribute('data-' + k, String(last[k]));
  }
  const pending = new Map();
  if (last && last.text && typeof last.text === 'object') {
    for (const id of Object.keys(last.text)) if (typeof last.text[id] === 'string') pending.set(id, last.text[id]);
  }
  let pill = last && Array.isArray(last.pill) && typeof last.pill[0] === 'string' && typeof last.pill[1] === 'string' ? last.pill : null;
  if (pending.size || pill) {
    // Read in full once the parser has gone past it: it, or something it sits in, has a node after it.
    const read = (el) => {
      for (let n = el; n; n = n.parentNode) if (n.nextSibling) return true;
      return false;
    };
    const fill = (all) => {
      const h = pill && document.getElementById('health');
      if (h && (all || read(h))) {
        h.textContent = pill[0];
        h.className = pill[1];
        pill = null;
      }
      for (const [id, html] of pending) {
        const el = document.getElementById(id);
        if (el && (all || read(el))) {
          el.innerHTML = html;
          pending.delete(id);
        }
      }
    };
    const mo = new MutationObserver(() => fill(false));
    mo.observe(document, { childList: true, subtree: true });
    document.addEventListener('readystatechange', function end() {
      if (document.readyState !== 'interactive') return;
      document.removeEventListener('readystatechange', end);
      mo.disconnect();
      fill(true);
    });
  }
} catch {
  // No storage: the HTML's own layout is drawn first, then main.ts corrects it.
}
