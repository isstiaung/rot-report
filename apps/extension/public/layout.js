// Runs in <head>, before anything is drawn (an extension page allows no inline script, so it is a file): marks <html>
// with the cards this page showed last time, as saveLayout in lib/page.ts stored them, and page.css draws those cards
// from the first paint instead of the fresh-install layout in the HTML. main.ts takes over with clearLayoutMarks().
try {
  const page = location.pathname.replace(/^\/|\.html$/g, '');
  const last = JSON.parse(localStorage.getItem('layout:' + page) || 'null');
  for (const k of ['paired', 'pair', 'conn']) {
    if (last && typeof last[k] === 'boolean') document.documentElement.setAttribute('data-' + k, String(last[k]));
  }
} catch {
  // No storage: the HTML's own layout is drawn first, then main.ts corrects it.
}
