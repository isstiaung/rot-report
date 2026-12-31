// Fixture snapshot for spike 3. Pure DOM code, runs in the content script.
import { stripQuery, siteOf, stamp, type FixtureMeta } from './shared';

export const FAB_ID = 'info-diet-probe-fab';

/** Attributes whose values are human text and get scrubbed. */
const TEXT_ATTRS = ['alt', 'aria-label', 'aria-description', 'aria-valuetext', 'title', 'placeholder'];

/**
 * Platform UI labels the adapters' kind/surface rules depend on ("Ad", "Following", "X reposted"). A text node or
 * attribute made only of these words is kept as is; social-context lines keep their verb and lose the name.
 */
const LABEL_WORDS = new Set([
  'ad', 'ads', 'promoted', 'sponsored', 'paid', 'partnership', 'suggested', 'for', 'you', 'following', 'follow',
  'who', 'to', 'reposted', 'repost', 'quote', 'pinned', 'reels', 'reel', 'explore', 'home', 'trending', 'live',
  'show', 'more', 'replies', 'reply', 'liked', 'new', 'posts', 'post', 'stories', 'story', 'close', 'friends',
]);
const SOCIAL_CONTEXT = /^(.*?)(\s+(?:reposted|liked|replied|follows?|is following))$/iu;

function isLabel(s: string): boolean {
  const words = s.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every((w) => LABEL_WORDS.has(w.replace(/[^\p{L}]/gu, '')));
}

/** Letters -> 'x', digits -> '0'. Whitespace, punctuation, emoji kept; length kept (per code point). UI labels kept. */
export function scrubText(s: string): string {
  if (isLabel(s)) return s;
  const social = SOCIAL_CONTEXT.exec(s);
  if (social) return scrubRaw(social[1] ?? '') + social[2];
  return scrubRaw(s);
}

function scrubRaw(s: string): string {
  return s.replace(/\p{L}/gu, 'x').replace(/\p{N}/gu, '0');
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface SnapshotResult {
  html: string;
  meta: FixtureMeta;
  filename: string;
}

export function snapshot(doc: Document, win: Window, scrub: boolean): SnapshotResult {
  const root = doc.documentElement.cloneNode(true) as HTMLElement;

  // 1. Remove executable / external-frame / preload elements and our own UI.
  root
    .querySelectorAll(
      'script, noscript, iframe, link[rel~="preload"], link[rel~="prefetch"], link[rel~="modulepreload"], [data-info-diet-probe]',
    )
    .forEach((el) => el.remove());

  // 2. Strip inline event handlers (on*), keep every other attribute.
  root.querySelectorAll('*').forEach((el) => {
    for (const name of el.getAttributeNames()) {
      if (/^on/i.test(name)) el.removeAttribute(name);
    }
  });
  for (const name of root.getAttributeNames()) if (/^on/i.test(name)) root.removeAttribute(name);

  // 2b. Always (scrub on or off): drop secret-looking query params from URLs.
  // HN vote/logout links carry auth= tokens when logged in, for example.
  const SECRET = /^(auth|token|csrf|xsrf|.*session.*|sig|signature|hmac|code|state|oauth_.*|access_token|key)$/i;
  root.querySelectorAll('[href*="?"], [src*="?"], [action*="?"]').forEach((el) => {
    for (const a of ['href', 'src', 'action']) {
      const v = el.getAttribute(a);
      if (!v || !v.includes('?')) continue;
      const [pathPart, rest] = [v.slice(0, v.indexOf('?')), v.slice(v.indexOf('?') + 1)];
      const [query, hash] = rest.split('#', 2) as [string, string | undefined];
      const kept = query.split('&').filter((kv) => !SECRET.test(decodeURIComponentSafe(kv.split('=')[0] ?? '')));
      el.setAttribute(a, pathPart + (kept.length ? `?${kept.join('&')}` : '') + (hash !== undefined ? `#${hash}` : ''));
    }
  });
  root.querySelectorAll('meta[name*="csrf" i], meta[name*="token" i]').forEach((m) => m.setAttribute('content', 'REMOVED'));

  // 3. Drop HTML comments (they can carry text and are never adapter input).
  const comments: Node[] = [];
  const cw = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  while (cw.nextNode()) comments.push(cw.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));

  // 4. Optional text scrub.
  if (scrub) {
    const tw = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) {
      const n = tw.currentNode as Text;
      const parent = n.parentElement?.tagName;
      if (parent === 'STYLE') continue; // CSS, not people's words
      n.data = scrubText(n.data);
    }
    const sel = TEXT_ATTRS.map((a) => `[${a}]`).join(',');
    root.querySelectorAll(sel).forEach((el) => {
      for (const a of TEXT_ATTRS) {
        const v = el.getAttribute(a);
        if (v != null) el.setAttribute(a, scrubText(v));
      }
    });
    // Page-level description metadata often quotes the post.
    root
      .querySelectorAll('meta[name="description"], meta[property^="og:"], meta[name^="twitter:"], meta[property^="twitter:"]')
      .forEach((m) => {
        const v = m.getAttribute('content');
        if (v != null && !/^https?:/i.test(v)) m.setAttribute('content', scrubText(v));
      });
  }

  const url = stripQuery(win.location.href);
  const site = siteOf(win.location.hostname);
  const w = win.innerWidth;
  const h = win.innerHeight;
  const layout: 'mobile' | 'desktop' = w < 700 ? 'mobile' : 'desktop';
  const now = new Date();
  const safe = (s: string) => s.replace(/--/g, '- -');
  const header = [
    'info-diet fixture (spike 3)',
    `url: ${safe(url)}`,
    `viewport: ${w}x${h}`,
    `devicePixelRatio: ${win.devicePixelRatio}`,
    `userAgent: ${safe(navigator.userAgent)}`,
    `capturedAt: ${now.toISOString()}`,
    `scrub: ${scrub ? 'on' : 'off'}`,
    'removed: script, noscript, iframe, link[rel=preload|prefetch|modulepreload], on* attributes, comments, secret-looking URL params (auth, token, csrf, session, sig, code, state...)',
  ].join('\n  ');
  const html = `<!DOCTYPE html>\n<!--\n  ${header}\n-->\n${root.outerHTML}\n`;
  const filename = `${site}-${layout}-${stamp(now)}.html`;
  const meta: FixtureMeta = {
    url,
    site,
    layout,
    viewport: `${w}x${h}`,
    dpr: win.devicePixelRatio,
    userAgent: navigator.userAgent,
    capturedAt: now.toISOString(),
    scrub,
    bytes: html.length,
  };
  return { html, meta, filename };
}
