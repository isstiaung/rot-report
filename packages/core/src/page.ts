/**
 * Page-level reading for pages without an adapter: page type heuristics, main content, word count, title,
 * excerpt, published_at and scroll depth (PRD §5, §6.3).
 */
import type { PageType } from './types';

const ARTICLE_TYPES = new Set(['article', 'newsarticle', 'blogposting', 'report', 'scholarlyarticle', 'techarticle', 'analysisnewsarticle', 'opinionnewsarticle', 'reportagenewsarticle', 'reviewnewsarticle', 'liveblogposting']);
/**
 * Where the reader types: forms and rich-text editors (a compose box, a comment draft). What is in one is the reader's
 * own words, not the page's, so nothing inside it is read. Any `contenteditable` other than "false" counts, whatever
 * its case or spelling: an odd value is skipped, never read.
 */
const TYPED = 'form,[role="textbox"],[contenteditable]:not([contenteditable="false"])';
const STRIP = `script,style,noscript,template,nav,aside,footer,button,svg,iframe,select,textarea,[aria-hidden="true"],[hidden],${TYPED}`;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’._-]*/gu;

export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const rest = cjk ? text.replace(CJK, ' ') : text;
  return (rest.match(WORD)?.length ?? 0) + Math.round(cjk / 2);
}

function meta(doc: Document, ...keys: string[]): string {
  for (const k of keys) {
    const el = doc.querySelector(`meta[property="${k}"], meta[name="${k}"], meta[itemprop="${k}"]`);
    const v = el?.getAttribute('content')?.trim();
    if (v) return v;
  }
  return '';
}

interface JsonLdInfo {
  article: boolean;
  video: boolean;
  datePublished?: string;
}

/** JSON-LD objects on the page, flattened through arrays and `@graph`. */
function jsonLd(doc: Document): JsonLdInfo {
  const info: JsonLdInfo = { article: false, video: false };
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    const types = ([] as unknown[]).concat(o['@type'] ?? []).map((t) => String(t).toLowerCase());
    if (types.some((t) => ARTICLE_TYPES.has(t))) {
      info.article = true;
      if (!info.datePublished && typeof o.datePublished === 'string') info.datePublished = o.datePublished;
    }
    if (types.includes('videoobject') && depth <= 1) info.video = true;
    if (o['@graph']) visit(o['@graph'], depth + 1);
  };
  for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      visit(JSON.parse(s.textContent ?? ''), 0);
    } catch {
      /* malformed JSON-LD is common; ignore */
    }
  }
  return info;
}

function textLen(el: Element): number {
  return (el.textContent ?? '').length;
}

/** The element holding the page's main text: the biggest `<article>`, else `<main>`, else the body. */
export function mainContent(doc: Document): Element | null {
  const articles = Array.from(doc.querySelectorAll('article'));
  if (articles.length) {
    const best = articles.reduce((a, b) => (textLen(b) > textLen(a) ? b : a));
    if (textLen(best) >= 500) return best;
  }
  return doc.querySelector('main, [role="main"], #content, #main') ?? doc.body;
}

/**
 * Visible-ish text of an element, without navigation, scripts and widgets. Reads the live tree and never clones it:
 * a clone inside the page's document is not inert (custom elements re-run their constructors, <video> clones load and
 * autoplay, <img> clones refetch), which leaked playing videos and memory on pages like YouTube (fixed in 0.1.7).
 */
export function readableText(el: Element): string {
  // The element itself may sit inside an editor (a page that is one big editable body).
  if (el.closest(TYPED)) return '';
  // Join text nodes with spaces: textContent would glue "…end.</p><p>Start…" into one word.
  const parts: string[] = [];
  const walk = (n: Node): void => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) parts.push(c.nodeValue ?? '');
      else if (c.nodeType === 1 && !(c as Element).matches(STRIP)) walk(c);
    }
  };
  walk(el);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function paragraphs(el: Element): string[] {
  return Array.from(el.querySelectorAll('p'))
    .filter((p) => !p.closest(TYPED))
    .map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter((t) => t.length >= 40);
}

function toIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

const REFERENCE_HOST = /(^|\.)(wikipedia\.org|wiktionary\.org|wikimedia\.org|developer\.mozilla\.org|readthedocs\.io|stackoverflow\.com|stackexchange\.com)$/;
const SEARCH_HOST = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|kagi\.com|search\.yahoo\.com|ecosia\.org)$/;

export interface PageInfo {
  pageType: PageType;
  title: string;
  /** Meta description + first paragraphs, uncapped (the collector caps it). */
  excerpt: string;
  wordCount: number;
  publishedAt?: string;
}

/** Query parameters that usually carry what was typed into a site's search box. */
const SEARCH_PARAMS = ['q', 'query', 'search_query', 'search', 'k', 'keyword', 'keywords', 'term', '_nkw'];
/** Parameters that say where a link came from. Their values ("newsletter", "twitter") turn up in ordinary titles. */
const REFERRER_PARAM = /^(utm_\w+|ref|ref_src|source|from|via)$/i;

/**
 * A results page, on any site. Its title repeats the search, so the collector stores it without one (unless the site's
 * text policy is `full`). Errs towards "search": a wrong guess costs a title, a miss keeps what was typed.
 */
function looksLikeSearch(url: URL, title: string): boolean {
  if (/\/search(\/|$)/i.test(url.pathname)) return true;
  // "/results?…" and "/s?…" are how some large sites spell it. Without a query they are ordinary paths.
  if (url.search.length > 1 && /\/(results|s)\/?$/i.test(url.pathname)) return true;
  if (SEARCH_PARAMS.some((p) => url.searchParams.has(p))) return true;
  // Any other search box: the address carries what was typed under some name, and the title repeats it.
  const t = title.replace(/\s+/g, ' ').toLowerCase();
  for (const [name, value] of url.searchParams) {
    const v = value.replace(/\s+/g, ' ').trim().toLowerCase();
    if (v.length >= 3 && !REFERRER_PARAM.test(name) && t.includes(v)) return true;
  }
  return false;
}

/** `title` is the page's title as it would be stored; it defaults to the document's. */
export function detectPageType(doc: Document, url: URL, main: Element | null, wordCount: number, title: string = doc.title): PageType {
  const host = url.hostname.toLowerCase();
  const ogType = meta(doc, 'og:type').toLowerCase();
  const ld = jsonLd(doc);
  if (ogType.startsWith('video') || ld.video) return 'video';
  if (SEARCH_HOST.test(host) && /^\/(search|html|web)?\/?$/.test(url.pathname)) return 'search';
  if (looksLikeSearch(url, title)) return 'search';
  if (REFERENCE_HOST.test(host) || /^docs\./.test(host) || /^\/docs(\/|$)/.test(url.pathname)) return 'reference';
  if (ogType === 'article' || ld.article) return 'article';
  if (main && main.tagName === 'ARTICLE' && wordCount >= 250) return 'article';
  if (main) {
    const pWords = paragraphs(main).reduce((n, p) => n + countWords(p), 0);
    if (pWords >= 350) return 'article';
  }
  return 'other';
}

export function analyzePage(doc: Document, url: URL, excerptBudget = 500): PageInfo {
  const main = mainContent(doc);
  const wordCount = main ? countWords(readableText(main)) : 0;
  // A heading the reader can type into (the title line of an editor) is not the page's title.
  const h1 = doc.querySelector('h1');
  const title = (doc.title || meta(doc, 'og:title') || (h1 && !h1.closest(TYPED) ? h1.textContent : '') || '').replace(/\s+/g, ' ').trim();
  const pageType = detectPageType(doc, url, main, wordCount, title);
  const parts: string[] = [];
  const desc = meta(doc, 'description', 'og:description', 'twitter:description');
  if (desc) parts.push(desc);
  if (main) {
    for (const p of paragraphs(main)) {
      if (parts.join(' ').length > excerptBudget) break;
      if (p !== desc) parts.push(p);
    }
  }
  const ld = jsonLd(doc);
  const timeEl = main?.querySelector('time[datetime]') ?? null;
  const publishedAt = toIso(
    meta(doc, 'article:published_time', 'datePublished', 'date', 'dc.date', 'DC.date.issued', 'pubdate', 'publish-date', 'sailthru.date') ||
      ld.datePublished ||
      (pageType === 'article' ? timeEl?.getAttribute('datetime') ?? undefined : undefined),
  );
  return { pageType, title, excerpt: parts.join(' '), wordCount, publishedAt };
}

/** Deepest point reached, as % of `target` (an article body) or of the whole document. */
export function scrollPct(win: Window, doc: Document, target: Element | null): number {
  const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
  const y = win.scrollY || doc.documentElement.scrollTop || 0;
  if (target && target !== doc.body && target !== doc.documentElement) {
    const r = target.getBoundingClientRect();
    if (r.height > 0) {
      const top = r.top + y;
      return clampPct(((y + vh - top) / r.height) * 100);
    }
  }
  const h = Math.max(doc.documentElement.scrollHeight || 0, doc.body?.scrollHeight || 0);
  if (h <= 0 || h <= vh) return 100;
  return clampPct(((y + vh) / h) * 100);
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}
