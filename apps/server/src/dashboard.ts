/** Server-rendered dashboard at /app (PRD §10.3). Descriptive language, no scores, coverage on every classified share. */
import { budgetState } from './ai';
import { healthData } from './api';
import type { Env } from './env';
import { type ExperimentResult, experiments, startRange } from './experiments';
import { EXPORT_TABLES } from './export';
import { MARK_SVG } from './icons';
import { getIdentity } from './identity';
import { ruleFor } from './labels';
import { resolveWeek } from './mcp-tools';
import { type Coverage, type TargetProgress, type WeekPanels, computeWeek, shownTargets } from './panels';
import { SAVED_POST, type BookmarksArgs, bookmarkCounts, bookmarks, postUrl, search } from './queries';
import { type RabbitHole, rabbitHoles, usualTrigger } from './rabbit';
import { CATEGORIES, DEFAULT_SETTINGS, NON_SOURCE_PLATFORMS, PLATFORM_NAMES, type Settings, type Target, loadSettings } from './settings';
import { addDays, localDay, formatClock, formatMinutes, weekBounds, weekStartOf } from './time';
import { listMachineTokens } from './tokens';
import { escapeHtml as e } from './util';
import { baselineSentence, getStoredSummary, renderWeeklyEmail, weeklyExtras } from './weekly';
import { type WorthPick, whoEarns, worthPicks } from './worth';

// ------------------------------------------------------------------------------------------- formatting

const pct = (x: number | null | undefined, digits = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(digits)}%`);
const min = (ms: number) => formatMinutes(ms);
const n1 = (x: number | null | undefined) => (x === null || x === undefined ? '–' : (Math.round(x * 10) / 10).toString());
/** Counts and money grouped for an Indian reader (12,843; 1,28,431), the user's locale. */
const NUM = new Intl.NumberFormat('en-IN');
const int = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : NUM.format(Math.round(x)));
const usd = (x: number) => `$${x.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;
/** "social" → "Social", for categories and other stored words shown as choices. */
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const TEXT_POLICY_NAMES = { full: 'Full text', title_only: 'Title only', none: 'Nothing' } as const;
/** "2026-12" as "December 2026". */
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return y && mo ? new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : m;
};
const JOB_NAMES: Record<string, string> = { weekly: 'Weekly email', daily: 'Daily check', label_submit: 'Send pages for labels', backup: 'Backup' };
/** What each export file holds, in words. */
const EXPORT_NAMES: Record<string, string> = {
  visits: 'Pages you visited', items: 'Feed posts seen', focus_spans: 'Focus and media time', labels: 'Categories, topics and tags',
  worth: 'Your “worth it” answers', bookmarks: 'Bookmark notes and collections', experiments: 'Experiments', deletions: 'What you deleted', weekly_summaries: 'Weekly summaries', aggregate_daily: 'Daily totals', ai_usage: 'Claude costs',
};
/** The colour groups: what kind of thing it was, like food groups. Seventeen categories fold into six, so the colours
 *  stay few enough to tell apart (colour-blind safe, the --g-* tokens). */
const GROUPS = [
  { key: 'social', name: 'Social', cats: ['social'] },
  { key: 'tech', name: 'Technology and science', cats: ['technology', 'science'] },
  { key: 'learn', name: 'Learning and reference', cats: ['learning', 'reference', 'health'] },
  { key: 'news', name: 'News and politics', cats: ['news', 'politics'] },
  { key: 'fun', name: 'Entertainment and culture', cats: ['entertainment', 'culture', 'sports', 'gaming'] },
  { key: 'money', name: 'Money, shopping and living', cats: ['business', 'finance', 'shopping', 'lifestyle'] },
  { key: 'other', name: 'Other', cats: ['other'] },
] as const;
type GroupKey = (typeof GROUPS)[number]['key'] | 'unset';
const GROUP_OF: Record<string, GroupKey> = Object.fromEntries(GROUPS.flatMap((g) => g.cats.map((c) => [c, g.key])));
const groupOf = (category: string | null | undefined): GroupKey => (category && GROUP_OF[category]) || 'unset';
const GROUP_NAME: Record<GroupKey, string> = { ...Object.fromEntries(GROUPS.map((g) => [g.key, g.name])), unset: 'Not categorised yet' } as Record<GroupKey, string>;
const SOURCE_PLATFORM_NAMES = PLATFORM_NAMES;

/** Escaped text with each duration kept on one line ("146 h 22 min", not "146 h 22 / min"). A span, not no-break spaces: serif no-break spaces set wide. */
const keepDurations = (s: string) => e(s).replace(/\d+ h(?: \d+ min)?|\d+ min/g, '<span class="nw">$&</span>');
/** Escaped host name with a break opportunity before each dot, so a long domain wraps at "…indiatimes / .com", not mid-word. */
const host = (s: string) => e(s).replace(/\./g, '<wbr>.');
/** A day-column label in the app's own units ("55 min", "1 h 16 min"): hours and minutes are kept whole and may sit on two lines in a narrow column. */
const colMin = (ms: number) => {
  const m = Math.round(ms / 60000);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `<span>${m} min</span>`;
  return r ? `<span>${h} h</span> <span>${r} min</span>` : `<span>${h} h</span>`;
};
const dateTime = (ms: number | null | undefined, tz: string) =>
  ms ? new Date(ms).toLocaleString('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
const shortDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
};
const rangeLabel = (p: WeekPanels) => {
  const f = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  };
  return `${f(p.days[0]!)} – ${f(p.days[6]!)}`;
};

/** "14–20 Dec 2026", or "29 Dec 2026 – 4 Jan 2027" across months. */
const shortRange = (p: WeekPanels) => dayRange(p.days[0]!, p.days[6]!);
const dayRange = (from: string, to: string) => {
  const parts = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    return { d: d!, m: dt.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }), y: y! };
  };
  const a = parts(from);
  const b = parts(to);
  if (a.y !== b.y) return `${a.d} ${a.m} ${a.y} – ${b.d} ${b.m} ${b.y}`;
  if (a.m !== b.m) return `${a.d} ${a.m} – ${b.d} ${b.m} ${b.y}`;
  return `${a.d}–${b.d} ${b.m} ${b.y}`;
};

function coverageNote(c: Coverage, what: string): string {
  if (c.total === 0) return `<p class="cov">No ${e(what)} this week.</p>`;
  const s = c.share ?? 0;
  return `<p class="cov${s < 0.8 ? ' partial' : ''}">Known for ${pct(s)} of ${e(what)}${s < 1 ? ' — the rest is shown as unknown' : ''}.</p>`;
}

// ------------------------------------------------------------------------------------------- charts (accessible)

/** Horizontal bars as HTML: readable by screen readers, scale with the container. */
function hbars(rows: { label: string; value: number; text: string; muted?: boolean; group?: GroupKey }[], caption: string): string {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return '<p class="empty">Nothing recorded.</p>';
  return `<ul class="hbars" aria-label="${e(caption)}">${rows
    .map(
      (r) => `<li${r.group ? ` class="g-${r.group}"` : ''}><span class="hl" title="${e(r.label)}">${e(r.label)}</span><span class="track"><span class="fill${r.muted ? ' muted' : ''}" style="width:${((r.value / max) * 100).toFixed(1)}%"></span></span><span class="hv">${e(r.text)}</span></li>`
    )
    .join('')}</ul>`;
}

/** One stacked bar with a legend. Colors carry no judgement; unknown is grey. */
function stacked(segments: { label: string; value: number; cls: string; text: string }[], caption: string): string {
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (!total) return '<p class="empty">Nothing recorded.</p>';
  return `<div class="stack" role="img" aria-label="${e(caption)}: ${e(segments.map((s) => `${s.label} ${s.text}`).join(', '))}">${segments
    .filter((s) => s.value > 0)
    .map((s) => `<span class="${s.cls}" style="width:${((s.value / total) * 100).toFixed(2)}%" title="${e(s.label)}: ${e(s.text)}"></span>`)
    .join('')}</div><ul class="legend">${segments
    .map((s) => `<li><span class="sw ${s.cls}" aria-hidden="true"></span>${e(s.label)} <strong>${e(s.text)}</strong></li>`)
    .join('')}</ul>`;
}

/** Seven columns (one per day) as inline SVG with a text alternative. */
function dayColumns(days: { day: string; value: number; text: string }[], caption: string): string {
  const w = 320;
  const h = 110;
  const max = Math.max(1, ...days.map((d) => d.value));
  const bw = w / days.length;
  const bars = days
    .map((d, i) => {
      const bh = Math.round((d.value / max) * (h - 30));
      return `<g><rect x="${(i * bw + 6).toFixed(1)}" y="${h - 18 - bh}" width="${(bw - 12).toFixed(1)}" height="${Math.max(bh, d.value > 0 ? 2 : 0)}" rx="3" class="col"/><text x="${(i * bw + bw / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" class="axis">${e(shortDay(d.day).split(' ')[0]!)}</text>${d.value > 0 ? `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${h - 22 - bh}" text-anchor="middle" class="val">${e(d.text)}</text>` : ''}</g>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${w} ${h}" class="cols" role="img" aria-label="${e(caption)}: ${e(days.map((d) => `${shortDay(d.day)} ${d.text}`).join(', '))}"><title>${e(caption)}</title>${bars}</svg>`;
}

function stat(label: string, value: string, sub?: string): string {
  return `<div class="stat"><div class="sl" title="${e(label)}">${e(label)}</div><div class="sv">${e(value)}</div>${sub ? `<div class="ss">${e(sub)}</div>` : ''}</div>`;
}

// ------------------------------------------------------------------------------------------- layout

/** The reading pages, in the masthead. */
const NAV = [
  ['/app', 'Week'],
  ['/app/sources', 'Sources'],
  ['/app/goals', 'Goals'],
  ['/app/bookmarks', 'Bookmarks'],
] as const;
/** The pages you visit now and then, under More. */
const MORE = [
  ['/app/search', 'Search'],
  ['/app/settings', 'Settings'],
  ['/app/devices', 'Devices'],
  ['/app/health', 'Health'],
  ['/app/data', 'Your data'],
] as const;

/** The two typefaces, served from public/fonts as Workers static assets with a year's immutable caching (public/_headers):
 *  the hash in each name changes with the file. Archivo for everything, Source Serif 4 for the lead sentence and the letter.
 *  Both SIL Open Font License 1.1 (the OFL-*.txt files beside them), from github.com/google/fonts, subset to Latin. */
export const FONT_FILES = { sans: '/fonts/archivo.acaa63b4.woff2', serif: '/fonts/source-serif-4.f67f8cd7.woff2' } as const;

/** Page colour for the browser's toolbar, per theme (the --packet token). */
const THEME_COLOR = { light: '#ffffff', dark: '#121212' } as const;

export const CSS = `
@font-face{font-family:"Archivo";src:url(${FONT_FILES.sans}) format("woff2");font-weight:400 900;font-stretch:62% 100%;font-style:normal;font-display:swap}
@font-face{font-family:"Source Serif 4";src:url(${FONT_FILES.serif}) format("woff2");font-weight:400 700;font-style:normal;font-display:swap}
/* Stand-ins while the fonts load, scaled to the width of the real ones so text keeps its lines when they arrive. */
@font-face{font-family:"Archivo Fallback";src:local("Arial"),local("ArialMT");font-weight:400 599;size-adjust:97.9%;ascent-override:89.68%;descent-override:21.45%;line-gap-override:0%}
@font-face{font-family:"Archivo Fallback";src:local("Arial Bold"),local("Arial-BoldMT");font-weight:600 900;size-adjust:97.8%;ascent-override:89.77%;descent-override:21.47%;line-gap-override:0%}
@font-face{font-family:"Archivo Title Fallback";src:local("Arial Narrow Bold"),local("ArialNarrow-Bold"),local("Arial Bold"),local("Arial-BoldMT");font-weight:400 900;size-adjust:89%;ascent-override:98.65%;descent-override:23.6%;line-gap-override:0%}
@font-face{font-family:"Source Serif Fallback";src:local("Georgia");size-adjust:99.5%;ascent-override:104.12%;descent-override:33.67%;line-gap-override:0%}
/* Theme tokens: the same names and values as apps/extension/lib/page.css (scripts/contrast.mjs checks both, and every pair).
   The look is the Attention Facts label's: ink on white paper, heavy and hairline rules, condensed black titles.
   Colour carries one meaning, what kind of thing it was (the --g-* groups, colour-blind safe), and solid or striped
   says whether you chose it or a feed served it. */
:root {
  color-scheme: light dark;
  --packet: light-dark(#ffffff, #121212);
  --panel: light-dark(#ffffff, #121212);
  --ink: light-dark(#000000, #f2f2f2);
  --muted: light-dark(#454545, #bdbdbd);
  --faint: light-dark(#666666, #9e9e9e);
  --rule: light-dark(#000000, #f2f2f2);
  --hair: light-dark(#d4d4d4, #3d3d3d);
  --track: light-dark(#ececec, #2a2a2a);
  --field: light-dark(#ffffff, #121212);
  --control: light-dark(#000000, #f2f2f2);
  --chosen: light-dark(#000000, #f2f2f2);
  --on-chosen: light-dark(#ffffff, #121212);
  --served: light-dark(#858585, #8f8f8f);
  --hidden: light-dark(#6e6e6e, #8a8a8a);
  --unknown: light-dark(#c4c4c4, #4d4d4d);
  --redirect: light-dark(#5c5c5c, #a8a8a8);
  --focus: light-dark(#0072b2, #5ab0f0);
  --good: light-dark(#1d7347, #6fd39d);
  --off: light-dark(#8a4510, #f4b076);
  --warn: light-dark(#6b4a00, #f3d38a);
  --warn-bg: light-dark(#f6e7b8, #3a2f12);
  --danger: light-dark(#b3261e, #ff9a8f);
  --g-social: light-dark(#cc79a7, #e3a2c8);
  --g-news: light-dark(#d55e00, #ff8f45);
  --g-tech: light-dark(#0072b2, #4da8e6);
  --g-learn: light-dark(#009e73, #33c49b);
  --g-fun: light-dark(#e69f00, #f0e442);
  --g-money: light-dark(#56b4e9, #8fd0f5);
  --g-other: light-dark(#7a7a7a, #9a9a9a);
  --g-unset: light-dark(#c4c4c4, #4d4d4d);
  --label-paper: #ffffff;
  --label-ink: #000000;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  --space-7: 48px;
  --space-8: 64px;
}
:root{--font-ui:"Archivo","Archivo Fallback",sans-serif;--font-title:"Archivo","Archivo Title Fallback",sans-serif;--font-serif:"Source Serif 4","Source Serif Fallback",serif;
--text-caption:.8125rem;--text-small:.875rem;--text-body:1rem;--text-h2:1.75rem;--text-h1:5rem;--radius:0px;--radius-card:0px;--ease-out:cubic-bezier(.23,1,.32,1);
--stripe:color-mix(in srgb,var(--packet) 80%,transparent)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
/* Held unpainted while the fonts load on a first visit (THEME_BOOT), so nothing rewraps when they arrive. */
:root[data-fonts=wait] body{visibility:hidden}
[hidden]{display:none!important}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
a,button,summary,select,label.check,label.chip,.seg label{touch-action:manipulation}button,.btn,summary,.seg label,label.chip,a.segl{-webkit-user-select:none;user-select:none}
body{margin:0;background:var(--packet);color:var(--ink);font:400 var(--text-body)/1.5 var(--font-ui)}
a{color:var(--ink);text-decoration-thickness:1.5px;text-underline-offset:.2em}
:is(a,button,input,select,textarea,summary):focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:-9999px;padding:var(--space-2)}.skip:focus{left:var(--space-4);top:var(--space-4);background:var(--packet);border:1.5px solid var(--ink);z-index:10}

/* The masthead: wordmark, the four reading pages, search, and a More menu for the pages you visit now and then. */
header.top{background:var(--packet);border-bottom:4px solid var(--ink);position:sticky;top:0;z-index:5}
.bar{max-width:80rem;margin:0 auto;padding:0 max(var(--space-5),env(safe-area-inset-right,0px)) 0 max(var(--space-5),env(safe-area-inset-left,0px));display:flex;align-items:center;gap:var(--space-6);min-height:3.5rem}
.brand .mark svg{width:26px;height:26px;display:block}
.brand{display:flex;align-items:center;gap:var(--space-2);font-family:var(--font-title);font-weight:900;font-stretch:72%;font-size:1.625rem;line-height:1;white-space:nowrap;color:var(--ink);text-decoration:none;letter-spacing:-.005em}
nav.main{flex:none}
nav.main ul{display:flex;gap:var(--space-5);list-style:none;margin:0;padding:0}
nav.main a{display:block;position:relative;padding:1.125rem 0 1rem;color:var(--ink);text-decoration:none;white-space:nowrap;font-size:.9375rem;font-weight:600;line-height:1.25rem}
nav.main a[aria-current=page]{box-shadow:inset 0 -4px var(--ink)}
.find{margin-left:auto;flex:0 1 17rem;min-width:9rem}
.find input{height:2.25rem;font-size:var(--text-small)}
details.menu{position:relative}
details.menu>summary{list-style:none;display:flex;align-items:center;gap:6px;padding:1.125rem 0 1rem;color:var(--ink);font-size:.9375rem;font-weight:600;line-height:1.25rem;white-space:nowrap}
details.menu>summary::-webkit-details-marker{display:none}
details.menu>summary::after{content:"";width:8px;height:8px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:translateY(-3px) rotate(45deg)}
details.menu[open]>summary::after{transform:translateY(1px) rotate(225deg)}
details.menu.on>summary{box-shadow:inset 0 -4px var(--ink)}
details.menu ul{position:absolute;right:0;top:calc(100% + 4px);min-width:13rem;margin:0;padding:var(--space-1) 0;list-style:none;background:var(--packet);border:1.5px solid var(--ink);box-shadow:6px 6px 0 var(--ink);z-index:6}
details.menu li a{display:block;padding:var(--space-2) var(--space-4);color:var(--ink);text-decoration:none;font-weight:600;font-size:.9375rem}
details.menu li a[aria-current=page]{background:var(--ink);color:var(--packet)}
@media (hover:hover) and (pointer:fine){details.menu li a:not([aria-current]):hover{background:var(--track)}nav.main a:not([aria-current]):hover,details.menu>summary:hover{box-shadow:inset 0 -4px var(--hair)}}
main{max-width:80rem;margin:0 auto;padding:var(--space-6) max(var(--space-5),env(safe-area-inset-right,0px)) var(--space-8) max(var(--space-5),env(safe-area-inset-left,0px))}
main{padding-bottom:calc(var(--space-8) + env(safe-area-inset-bottom,0px))}

/* Type: titles in the label's condensed black, set on a 10 px rule; section heads on a 5 px rule. */
h1,.title h1{font-family:var(--font-title);font-weight:900;font-stretch:68%;font-size:clamp(3rem,7vw,var(--text-h1));line-height:.92;letter-spacing:-.015em;margin:0}
.title{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--space-2) var(--space-5);border-bottom:10px solid var(--ink);padding-bottom:var(--space-2);margin:0 0 var(--space-1)}
main>h1{border-bottom:10px solid var(--ink);padding-bottom:var(--space-2);margin:0 0 var(--space-1)}
.title .when{display:flex;align-items:center;gap:var(--space-2);font-weight:800;font-size:1.25rem;font-stretch:88%;font-variant-numeric:tabular-nums}
.title .when a{display:inline-grid;place-items:center;width:2rem;height:2rem;text-decoration:none;font-weight:700;border:1.5px solid var(--ink)}
.subbar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:var(--space-2) var(--space-4);font-size:var(--text-caption);font-weight:600;border-bottom:1px solid var(--ink);padding:var(--space-1) 0;margin:0 0 var(--space-5)}
h2{font-family:var(--font-title);font-size:var(--text-h2);line-height:1.1;font-weight:900;font-stretch:76%;letter-spacing:-.005em;margin:0 0 var(--space-3)}
h3{font-size:var(--text-body);line-height:1.5rem;font-weight:800;margin:var(--space-5) 0 var(--space-2)}
p{margin:0 0 var(--space-3)}p:has(> :is(button,.btn):first-child){margin-top:var(--space-3);display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2)}
.lede{color:var(--muted);margin:var(--space-2) 0 var(--space-6);max-width:46rem;font-size:var(--text-small)}

/* Controls. A solid black button is the one thing a page asks you to do; the rest are outlined. Square, like the label. */
.btn,button{font:inherit;font-size:var(--text-small);font-weight:700;line-height:1.25rem;border:1.5px solid var(--control);background:var(--packet);color:var(--ink);padding:0 var(--space-4);border-radius:0;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--space-2);vertical-align:middle;min-height:2.5rem}
.btn.primary,button.primary{background:var(--ink);border-color:var(--ink);color:var(--packet)}
.btn:not([aria-current=page]):active,button:active:not(:disabled,[aria-pressed=true],.primary){background:var(--track)}button:disabled{opacity:.5;cursor:default}.btn.primary:active,button.primary:active:not(:disabled){opacity:.85}
.btn.small,button.small{padding:0 var(--space-3);min-height:2rem;font-size:var(--text-caption)}
button.text,.btn.text{border-color:transparent;background:none;padding:0;min-height:2rem;text-decoration:underline;text-decoration-thickness:1.5px;text-underline-offset:.2em}
@media (hover:hover) and (pointer:fine){:is(.btn,button):not(.primary,.text,:disabled,[aria-pressed=true],[aria-current=page]):hover{background:var(--track)}:is(.btn,button).primary:not(:disabled):hover{opacity:.88}select:not(:disabled):hover{background-color:var(--track)}.title .when a:hover,.seg a.segl:not([aria-current]):hover,label.chip:hover input:not(:checked)+span{background:var(--track)}details summary:hover,details.more>summary:hover .mt::before{color:var(--ink)}}
@media (pointer:coarse){:is(.btn,button).small{min-height:2.5rem}label.check{min-height:2.25rem;position:relative}.find input{font-size:16px}.title .when a{width:2.75rem;height:2.75rem}details.menu li a{padding-block:var(--space-3)}}
/* With the tap highlight off, everything you can press answers the press itself. */
.title .when a:active,.seg a.segl:not([aria-current]):active,label.chip:active input:not(:checked)+span,details.menu li a:not([aria-current]):active{background:var(--track)}nav.main a:not([aria-current]):active,details.menu:not(.on)>summary:active{box-shadow:inset 0 -4px var(--hair)}
/* A finger needs about 44 px: on touch screens links in the masthead, the theme segments, checkbox rows and buttons answer to at least that much through an invisible box centred on them. */
@media (pointer:coarse){.seg a.segl{position:relative}:is(nav.main a,.seg label,.seg a.segl,label.check)::after{content:"";position:absolute;left:0;right:0;top:50%;height:max(calc(100% + 8px),44px);transform:translateY(-50%)}}
@media (pointer:coarse){:is(.btn,button){position:relative}:is(.btn,button)::before{content:"";position:absolute;left:0;right:0;top:50%;height:max(100%,44px);transform:translateY(-50%)}}
/* The press: a slight shrink while a pointer holds it (not on a keyboard press, and not with reduced motion). */
@media (prefers-reduced-motion:no-preference){.btn,button{transition:transform .1s var(--ease-out)}:is(.btn,button):active:not(:disabled,:focus-visible){transform:scale(.97);transition-duration:.16s}}
button[aria-pressed=true],.btn[aria-current=page]{background:var(--ink);border-color:var(--ink);color:var(--packet)}
button[data-label]{flex-direction:column;gap:0}button.text[data-label]{align-items:flex-end}@media (max-width:56rem){button.text[data-label]{align-items:flex-start}}button[data-label]::after{content:attr(data-label) / "";display:block;height:0;overflow:hidden;visibility:hidden;font-weight:800}
.danger{border-color:var(--danger);color:var(--danger)}button.text.danger{text-decoration-color:var(--danger)}[data-armed]{font-weight:800}tr.gone td{color:var(--faint)}

/* Sections sit on a 5 px rule, not in boxes. */
.grid{display:grid;gap:var(--space-7) var(--space-7);grid-template-columns:repeat(auto-fill,minmax(min(22rem,100%),1fr))}
.card{background:none;border:0;border-top:5px solid var(--ink);border-radius:0;padding:var(--space-3) 0 0}
.card.wide{grid-column:1/-1}.card>:last-child{margin-bottom:0}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(8rem,1fr));gap:var(--space-3) var(--space-4);margin:var(--space-2) 0 var(--space-3)}
.stat .sl{color:var(--muted);font-size:var(--text-caption);line-height:1.125rem;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.stat .sv{font-size:1.375rem;font-weight:900;font-stretch:80%;font-variant-numeric:tabular-nums;line-height:1.75rem}.stat .ss{color:var(--faint);font-size:var(--text-caption);line-height:1.125rem}
.hbars{list-style:none;margin:var(--space-2) 0;padding:0}.hbars li{display:grid;grid-template-columns:minmax(5rem,9rem) 1fr auto;gap:var(--space-2) var(--space-3);align-items:center;margin:var(--space-1) 0;font-size:var(--text-small)}
.hl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hbars li[class^=g-] .fill{background:var(--g)}.hv{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.track{background:var(--track);height:8px;overflow:hidden}.fill{display:block;height:100%;background:var(--ink)}.fill.muted{background:var(--unknown)}
.stack{display:flex;height:12px;overflow:hidden;background:var(--track);margin:var(--space-2) 0;gap:2px}
.legend{list-style:none;padding:0;margin:var(--space-1) 0 var(--space-2);display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-4);font-size:var(--text-small);color:var(--muted)}
.legend strong{color:var(--ink);font-weight:700;font-variant-numeric:tabular-nums}.sw{display:inline-block;width:11px;height:11px;margin-right:var(--space-2);flex:none}
.k1{background:var(--chosen)}.ks{background-color:var(--chosen);background-image:repeating-linear-gradient(135deg,var(--stripe) 0 2px,transparent 2px 5px)}.k2{background:var(--served)}.k3{background-color:var(--redirect);background-image:repeating-linear-gradient(45deg,var(--stripe) 0 1.5px,transparent 1.5px 4px)}.k4{background:var(--hidden)}.k5{background:var(--unknown)}
svg.cols{width:100%;height:auto;max-height:9rem}svg .col{fill:var(--ink)}svg .axis{fill:var(--muted);font-size:10px;font-family:var(--font-ui)}svg .val{fill:var(--muted);font-size:9px;font-family:var(--font-ui);font-variant-numeric:tabular-nums}
.cov{color:var(--faint);font-size:var(--text-caption);line-height:1.125rem;margin:var(--space-2) 0 0}.cov.partial{color:var(--warn)}
.empty{color:var(--faint)}ul.bookmarks{list-style:none;margin:0;padding:0;max-width:44rem;border-top:1px solid var(--ink)}ul.bookmarks>li{padding:var(--space-3) 0;border-bottom:1px solid var(--hair);overflow-wrap:anywhere}ul.bookmarks p{margin:var(--space-1) 0}.bmeta{display:flex;flex-wrap:wrap;align-items:center;gap:0 var(--space-3);font-size:var(--text-caption);color:var(--muted)}.bmeta b{font-size:var(--text-body);color:var(--ink)}.bmeta .sw{margin-right:var(--space-1)}.blink{font-size:var(--text-small);font-weight:600}ul.bookmarks .short:has(+details[open]){display:none}
ul.shelf{max-width:52rem}.shelfwrap{display:flex;flex-direction:column;max-width:52rem}.pickall{margin:0 0 var(--space-2)}.pickall label{display:grid;grid-template-columns:1.75rem auto;justify-content:start;align-items:center;gap:0 var(--space-2);margin:0;font-size:var(--text-small);font-weight:600;cursor:pointer}.pickall input{width:1.125rem;height:1.125rem}ul.shelf>li{display:grid;grid-template-columns:1.75rem minmax(0,1fr);gap:0 var(--space-2)}ul.shelf .pick{margin:0;padding-top:3px}ul.shelf .pick input{width:1.125rem;height:1.125rem;margin:0}ul.shelf>li.isread .bmain>:is(p,details:not(.bmnote)){color:var(--faint)}ul.shelf>li.gone{display:block;color:var(--faint)}
.bmtools,#bulk{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2)}.bmtools{margin:var(--space-2) 0 0}.bmtools :is(.btn,button,input),#bulk :is(button,input){margin:0}input[type=text].coll{width:10rem;height:2rem;min-height:0;padding:0 var(--space-2);font-size:var(--text-small)}
.bmnote summary{font-size:var(--text-small)}.bmnote textarea{width:100%;min-height:3.5rem}
.bmbar1{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:var(--space-3);margin:var(--space-4) 0}.bmfind input[type=search]{flex:0 1 14rem;min-width:0}.bmfind{display:flex;flex:1 1 34rem;flex-wrap:wrap;justify-content:flex-end;gap:var(--space-2)}.bmfind :is(input,select,button){margin:0;width:auto;max-width:100%}.bmfind select[name=collection]{max-width:16rem;text-overflow:ellipsis}
#bulk{order:3}#bulk:not([hidden]){position:sticky;bottom:0;z-index:2;max-width:52rem;background:var(--packet);border-top:5px solid var(--ink);padding:var(--space-3) 0 calc(var(--space-3) + env(safe-area-inset-bottom))}
ul.worthlist{list-style:none;margin:0;padding:0;border-top:1px solid var(--ink)}ul.worthlist>li{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:var(--space-3);padding:var(--space-2) 0;border-bottom:1px solid var(--hair)}.wt{overflow-wrap:anywhere}.wt>:is(a,span){display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}#worth{scroll-margin-top:5rem}.wt .bmeta{margin:0}.yn{display:inline-flex;gap:var(--space-1)}.yn button{margin:0;min-width:3rem}.ask{font-weight:600}table.earns{max-width:44rem}
@media (max-width:40rem){.bmfind{width:100%}.bmfind input[type=search]{flex:1 1 100%}.bmfind select{flex:1 1 8rem;min-width:0}.bmfind select[name=collection]{max-width:100%}input[type=text].coll{height:2.75rem;font-size:1rem;flex:1 1 8rem}}
@media (pointer:coarse){:is(.bmtools,#bulk,.yn) :is(button,.btn){min-height:2.75rem}ul.shelf .pick{min-height:2.75rem}}
ul.holes,ul.exps{list-style:none;margin:0;padding:0;border-top:1px solid var(--ink)}ul.holes>li,ul.exps>li{padding:var(--space-3) 0;border-bottom:1px solid var(--hair);overflow-wrap:anywhere}ul.holes p{margin:0}
#experiments{margin-top:var(--space-6)}.expform{display:grid;grid-template-columns:minmax(0,2fr) 11rem minmax(0,1fr) auto;align-items:end;gap:var(--space-3);margin:0 0 var(--space-4)}.expform :is(label,input,button){margin:0}.expform input{width:100%;font-weight:400}.expform input[type=date]{height:2.5rem;padding:0 var(--space-3);border:1.5px solid var(--ink);border-radius:0;background:var(--packet);color:var(--ink);font:400 1rem/1.25 var(--font-ui)}.exph{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--space-1) var(--space-3)}.exph button{margin:0 0 0 auto}.expform .said{grid-column:1/-1;margin:0}table.exp{table-layout:fixed;width:100%;max-width:36rem;margin:var(--space-2) 0 0}.exp th:first-child{width:50%}ul.exps>li.gone{color:var(--faint)}
#share-label{display:block;width:100%;max-width:27rem;height:auto;border:1.5px solid var(--ink);margin:0 0 var(--space-4)}
@media (max-width:40rem){.expform{grid-template-columns:minmax(0,1fr)}.expform input[type=date]{height:2.75rem;-webkit-appearance:none;appearance:none}}
.banner{background:var(--warn-bg);color:var(--warn);border:0;border-left:5px solid var(--warn);padding:var(--space-3) var(--space-4);margin:0 0 var(--space-5)}.banner a{color:inherit}

/* Tables: a 5 px rule under the heads, hairline ink between rows, like the label's rows. */
table{width:100%;border-collapse:collapse;font-size:var(--text-small);line-height:1.25rem}th,td{text-align:left;padding:var(--space-2);border-bottom:1px solid var(--rule);vertical-align:top}
tr:has(> td > :is(button,select,.tags))>td{vertical-align:middle}
th{color:var(--ink);font-weight:700;font-size:var(--text-caption);border-bottom:5px solid var(--ink);vertical-align:bottom}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th small{display:block;font-weight:400;color:var(--muted)}
th:first-child,td:first-child{padding-left:0}th:last-child,td:last-child{padding-right:0}
.brk{overflow-wrap:anywhere}
.tablewrap{overflow-x:auto;overscroll-behavior-x:contain}
table.fixed{table-layout:fixed}col.c-num{width:7.5rem}col.c-cat{width:12rem}col.c-tag{width:16rem}
.tags{display:inline-flex;flex-wrap:wrap;gap:var(--space-1)}
svg.spark{width:8rem;height:1.5rem;display:block}svg.spark polyline{fill:none;stroke:var(--ink);stroke-width:1.5;vector-effect:non-scaling-stroke}
.bigsearch{display:flex;gap:var(--space-2);max-width:44rem;margin:var(--space-4) 0 var(--space-5)}.bigsearch input[type=search]{flex:1;min-width:0;font-size:1.25rem;height:3rem;margin:0}.bigsearch button{height:3rem;margin:0}
.results{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr));gap:var(--space-6)}.results h2 .hint{font-family:var(--font-ui);font-stretch:100%;font-size:var(--text-caption);font-weight:400;margin-left:var(--space-2)}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
body:has(.bigsearch) header .find{visibility:hidden}
li.hit .hitlink{display:block;font-weight:700;color:var(--ink);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}li.hit .hitlink.post{font-weight:400;text-decoration:none;margin:var(--space-1) 0}li.hit mark{background:none;color:inherit;font-weight:800}
@media (hover:hover) and (pointer:fine){li.hit .hitlink.post:hover{text-decoration:underline}}
ul.links{list-style:none;margin:0;padding:0;columns:2 12rem;column-gap:var(--space-5)}ul.links li{padding:var(--space-1) 0;break-inside:avoid}ul.links a{font-weight:600}
details.inner>summary{color:var(--ink);font-weight:700}
code{font:inherit;font-size:.92em;font-variant-numeric:tabular-nums;background:var(--track);padding:0 .3em}
.goal{display:flex;justify-content:space-between;gap:var(--space-3);padding:var(--space-2) 0;border-bottom:1px solid var(--rule)}.goal:last-child{border:0}
.goal>:first-child{min-width:0;overflow-wrap:anywhere}.goal .gs{font-size:var(--text-caption);color:var(--muted);text-align:right;flex:0 1 auto;max-width:55%;font-variant-numeric:tabular-nums}.goal .met{color:var(--good)}

/* Fields: square, ink-ruled. An inline select reads as underlined text you can change; it is still a real select. */
label{display:block;font-weight:700;font-size:var(--text-small);margin:var(--space-3) 0 var(--space-1)}.hint{color:var(--faint);font-size:var(--text-caption);font-weight:400}
input[type=text],input[type=number],input[type=search],input[type=time],select,textarea{font:inherit;width:100%;padding:var(--space-2) var(--space-3);border:1.5px solid var(--control);border-radius:0;background:var(--field);color:var(--ink);font-size:16px;line-height:1.5rem}
input[type=text],input[type=number],input[type=search],input[type=time],select{height:2.5rem;padding-block:0}
select{appearance:none;-webkit-appearance:none;padding-right:2.25rem;background-image:var(--chevron);background-repeat:no-repeat;background-position:right var(--space-3) center;background-size:12px 8px;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
select.inline{width:auto;field-sizing:content;max-width:100%;height:auto;min-height:1.75rem;border:0;border-bottom:1.5px solid var(--ink);background-color:transparent;padding:0 1.25rem 0 0;background-position:right 2px center;background-size:10px 7px;font-weight:600;font-size:var(--text-small);line-height:1.5rem}
select.inline.unset{color:var(--muted);border-bottom-style:dashed;border-bottom-color:var(--faint);font-weight:500}
@media (pointer:coarse){select.inline{min-height:2.5rem;font-size:16px}}
:root{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23000000' stroke-width='2' stroke-linecap='square'/%3E%3C/svg%3E")}
:root[data-theme=dark]{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23f2f2f2' stroke-width='2' stroke-linecap='square'/%3E%3C/svg%3E")}
@media (prefers-color-scheme:dark){:root[data-theme=auto]{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23f2f2f2' stroke-width='2' stroke-linecap='square'/%3E%3C/svg%3E")}}
@media (pointer:fine){table select{font-size:var(--text-small)}}
input[type=checkbox],input[type=radio]{accent-color:var(--ink);width:1rem;height:1rem;margin:0}
textarea{min-height:6rem;font-size:var(--text-small);line-height:1.25rem;font-variant-numeric:tabular-nums}@media (pointer:coarse){textarea{font-size:16px}}
.row{display:grid;gap:0 var(--space-4);grid-template-columns:repeat(auto-fill,minmax(12rem,1fr))}.row>div{display:flex;flex-direction:column;justify-content:flex-end}.row>.whole{grid-column:1/-1;max-width:26rem}
.check{display:flex;gap:var(--space-2);align-items:flex-start;font-weight:400;line-height:1.25rem;cursor:pointer}.check input{flex:none;margin-top:2px}
fieldset{border:0;border-top:5px solid var(--ink);border-radius:0;padding:var(--space-3) 0 var(--space-5);margin:0 0 var(--space-6);background:none;min-width:0}
legend{float:left;width:100%;padding:0;margin:0 0 var(--space-2);font-family:var(--font-title);font-weight:900;font-stretch:76%;font-size:var(--text-h2);line-height:1.1}legend+*{clear:both}
:is(fieldset,.card) fieldset{border-top-width:1px;padding:var(--space-2) 0 var(--space-3);margin-bottom:var(--space-3)}:is(fieldset,.card) fieldset legend{font-family:var(--font-ui);font-stretch:100%;font-size:var(--text-small);line-height:1.25rem;font-weight:800}
.toast{position:fixed;bottom:calc(var(--space-4) + env(safe-area-inset-bottom,0px) + var(--bulk-h,0px));overflow-wrap:anywhere;left:50%;background:var(--ink);color:var(--packet);font-size:var(--text-small);font-weight:600;padding:var(--space-3) var(--space-4);opacity:0;transform:translate(-50%,.5rem);transition:opacity .15s var(--ease-out),transform .15s var(--ease-out);pointer-events:none;width:max-content;max-width:90vw}
.toast.show{opacity:1;transform:translateX(-50%);transition-duration:.2s}
/* Beside a control: Saved (it fades), or what went wrong (it stays). */
.said{font-size:var(--text-caption);font-weight:700;margin-left:var(--space-2);white-space:nowrap;transition:opacity .25s var(--ease-out)}.said.gone{opacity:0}.said.err{color:var(--danger);white-space:normal}
/* Saved never moves the page: it sits in a place that is already there (the end of the sentence, the end of the row, the heading line above a list). Only an error, which stays, takes room. */
.field{position:relative}
.sentence>.said{display:inline-block;position:relative;left:var(--space-2);width:0;margin:0;line-height:1}.sentence>.said.err{position:static;width:auto;margin-left:var(--space-2);line-height:inherit}
.sentence>.said.edge{position:absolute;left:auto;right:0;bottom:.75rem;width:auto;padding-left:var(--space-2);background:var(--packet)}
:is(div,section).field>.said:not(.err){position:absolute;right:0;bottom:100%;margin:0 0 var(--space-1);padding-left:var(--space-2);background:var(--packet)}
div.field:has(>.sentence:first-child)>.said:not(.err){bottom:auto;top:.7rem}section.field>.said:not(.err){bottom:auto;top:var(--space-4)}
.code{font-size:1.75rem;font-weight:800;line-height:2.25rem;letter-spacing:.08em;font-variant-numeric:tabular-nums}
details summary{cursor:pointer;color:var(--muted);font-size:var(--text-small);padding:var(--space-2) 0}details summary:active{opacity:.6}
.pill{display:inline-block;margin-left:var(--space-1);padding:0 var(--space-2);border:1.5px solid var(--ink);font-size:var(--text-caption);line-height:1.125rem;font-weight:700;color:var(--ink)}
.pill.alert{background:var(--warn-bg);color:var(--warn);border-color:var(--warn)}
.weektitle{margin-bottom:var(--space-5)}.weektitle .back{margin-left:auto}
.weeknav{display:flex;gap:var(--space-2);align-items:center;flex-wrap:wrap;margin:0 0 var(--space-5)}.weeknav h1{font-size:var(--text-body);line-height:1.5rem;font-weight:700;font-stretch:100%;letter-spacing:0;color:var(--muted);margin:0 var(--space-2);font-variant-numeric:tabular-nums;border:0;padding:0}
.weeknav .btn{min-width:2.5rem;text-align:center;font-size:var(--text-body)}

/* The week: the lead and the rest on the left, the label pinned on the right. */
.report{display:grid;gap:var(--space-6) var(--space-8);grid-template-columns:minmax(0,1fr) 22.5rem;grid-template-rows:auto 1fr;grid-template-areas:"lead facts" "rest facts";align-items:start}
.lead-col{grid-area:lead;min-width:0}.facts-col{grid-area:facts;position:sticky;top:5.25rem}@media (max-height:42rem){.facts-col{position:static}}.rest-col{grid-area:rest;min-width:0}
.lead{font-family:var(--font-serif);font-size:1.875rem;line-height:2.375rem;font-weight:400;letter-spacing:-.01em;margin:0;max-width:32ch;text-wrap:pretty}
.letter{font-family:var(--font-serif);font-size:1.125rem;line-height:1.75rem;max-width:36rem;margin:var(--space-5) 0 0}.letter p{margin:0 0 var(--space-4)}
.letter .q span{display:block;font-family:var(--font-ui);font-size:var(--text-caption);font-weight:700;color:var(--muted);margin-bottom:var(--space-1)}
/* The label: black on white paper in both themes. */
.facts{container-type:inline-size;color-scheme:light;background:var(--label-paper);color:var(--label-ink);border:1.5px solid var(--label-ink);padding:2px 8px 8px;font-family:var(--font-ui);font-variant-numeric:tabular-nums;line-height:1.3}
:root[data-theme=dark] .facts{border-color:var(--label-paper)}
.facts h2{font-family:var(--font-title);font-size:15.3cqi;font-weight:900;font-stretch:76%;letter-spacing:0;line-height:1;margin:0 0 2px;white-space:nowrap;color:inherit}
.facts .serv{margin:0;padding:2px 0 5px;border-top:1px solid var(--label-ink);border-bottom:10px solid var(--label-ink);font-size:.9375rem}
.facts .serv b{font-weight:800;font-size:1.0625rem}.facts .serv b+b{float:right}
.facts .cal{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:0 var(--space-2);padding:4px 0 2px;border-bottom:5px solid var(--label-ink);font-weight:900;font-size:min(1.5rem,7.4cqi);line-height:1.05}
.facts .cal>span:first-child{white-space:nowrap}.facts .cal small{display:block;font-size:.75rem;font-weight:700;letter-spacing:0;margin-bottom:2px}.facts .cal .big{font-size:min(2rem,9.4cqi);font-stretch:88%;letter-spacing:-.01em;white-space:nowrap;margin-left:auto}
.facts .dvh{display:flex;justify-content:space-between;gap:var(--space-2);font-size:.8125rem;padding:3px 0;border-bottom:1px solid var(--label-ink)}.facts .dvh b{font-weight:800}
.facts .r{display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-3);padding:3px 0;border-bottom:1px solid var(--label-ink);font-size:.9375rem}
.facts .r>span:first-child{min-width:0;overflow-wrap:anywhere}.facts .r b{font-weight:800}.facts .r.sub{padding-left:var(--space-4)}.facts .r.rule{border-bottom-width:5px}.facts .of{font-weight:400}
.facts .d{font-weight:800;white-space:nowrap;text-align:right}
.facts .foot{margin:var(--space-1) 0 0;padding-top:var(--space-1);border-top:10px solid var(--label-ink);font-size:.75rem;line-height:1.35}
.facts .mix{display:flex;gap:2px;height:22px;margin:4px 0;border:1.5px solid var(--label-ink);background:var(--label-paper)}
.facts .lg{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px var(--space-3);font-size:.8125rem;padding:2px 0 6px;border-bottom:1px solid var(--label-ink)}.facts .lg span{display:flex;align-items:center;min-width:0}.facts .lg b{font-weight:800;text-align:right}
.facts .how{display:flex;gap:var(--space-4);font-size:.75rem;font-weight:700;padding:4px 0}.facts .how i{display:inline-block;width:20px;height:9px;margin-right:6px;vertical-align:-1px;background-color:#444}
.block{margin:var(--space-7) 0 0}.block>h2{margin:0 0 var(--space-3)}.rest-col>.block:first-child{margin-top:var(--space-2)}
figure.days{margin:0;max-width:52rem;--gap:clamp(8px,2.4%,20px);--top:1.5rem}@media (max-width:40rem){figure.days{--top:2.25rem}}
/* Seven columns on one baseline rule. A column's bar is its share of the tallest day; the number sits on its cap. */
figure.days .plot{position:relative;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));column-gap:var(--gap);height:12rem;border-bottom:1px solid var(--ink)}
figure.days .dcol{display:flex;flex-direction:column;justify-content:flex-end;min-width:0}
figure.days .dv{font-size:var(--text-caption);line-height:1.1;min-height:var(--top);display:flex;flex-wrap:wrap;justify-content:center;align-content:flex-end;column-gap:.25em;padding-bottom:3px;font-weight:600;color:var(--muted);text-align:center;font-variant-numeric:tabular-nums}figure.days .dv>span{white-space:nowrap}
figure.days .dbar{display:flex;flex-direction:column-reverse;gap:2px;height:calc((100% - var(--top)) * var(--h));min-height:2px}
figure.days .dbar>*{display:block;flex:0 1 0;min-height:0}figure.days .dbar i{background:var(--g,var(--g-unset))}figure.days .dbar i.plain{background:var(--ink)}
figure.days .dbar b{background-color:var(--g,var(--g-unset));background-image:repeating-linear-gradient(135deg,var(--stripe) 0 2px,transparent 2px 5px)}figure.days .dbar u{background:var(--g,var(--g-unset));opacity:.35}
figure.days .avg{position:absolute;left:0;right:0;bottom:calc((100% - var(--top)) * var(--h));border-top:1.5px dashed var(--muted);pointer-events:none}
figure.days .dx{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));column-gap:var(--gap);padding-top:var(--space-1);font-size:var(--text-caption);line-height:1.25rem;color:var(--muted);text-align:center}figure.days .dx .later{color:var(--faint)}
@media (max-width:40rem){figure.days .plot{height:9.5rem}}figure.days figcaption{font-size:var(--text-caption);color:var(--muted);margin-top:var(--space-2);display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-5)}figure.days .key i{display:inline-block;width:16px;height:8px;margin:0 4px 0 6px;background:var(--muted)}figure.days .key i:first-child{margin-left:0}figure.days .key i.st{background-image:repeating-linear-gradient(135deg,var(--stripe) 0 2px,transparent 2px 5px)}.dash{display:inline-block;width:1.5rem;border-top:1.5px dashed var(--muted);vertical-align:middle;margin-right:var(--space-2)}
ol.sources{list-style:none;margin:0;padding:0;max-width:52rem}ol.sources li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--space-1) var(--space-3);padding:var(--space-2) 0}
.sources .st{font-variant-numeric:tabular-nums;color:var(--muted);white-space:nowrap}ol.sources .gbar{grid-column:1/-1;height:8px}ol.sources .sn .sw{vertical-align:middle}.sources .sb{grid-column:1/-1;height:4px;background:var(--track);overflow:hidden}.sources .sb span{display:block;height:100%;background:var(--ink)}
ul.goals{list-style:none;margin:0;padding:0;max-width:52rem;border-top:1px solid var(--rule)}.goal .gs .met,.goal .gs .off{display:block;font-weight:700}.nw{white-space:nowrap}.goal .gs .met{color:var(--good)}.goal .gs .off{color:var(--off)}
details.more{border-top:1px solid var(--rule);max-width:52rem}details.more:last-child{border-bottom:1px solid var(--rule)}
details.more>summary{list-style:none;display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-4);padding:var(--space-3) 0;color:var(--ink);font-size:var(--text-body)}
details.more>summary::-webkit-details-marker{display:none}details.more>summary .mt{font-weight:700;display:flex}details.more>summary .mt::before{content:"+";flex:0 0 1.25rem;color:var(--muted);font-weight:400}
details.more[open]>summary .mt::before{content:"–"}details.more>summary .mk{color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;flex:none;white-space:nowrap}
details.more .mb{padding:0 0 var(--space-4) 1.25rem}details.more .mb .lede{font-size:var(--text-small);margin-bottom:var(--space-3)}

/* Colour by kind: --g is the row's group; solid is chosen, striped is served. */
.gbar{display:flex;gap:2px;height:12px;width:100%}.gbar>*{flex:0 1 auto!important;min-width:1px}.gbar i,.gbar b,.facts .mix i,.facts .mix b{display:block;height:100%;flex:none}
.gbar i,.facts .mix i{background:var(--g,var(--g-unset))}
.gbar b,.facts .mix b,.facts .how i.st{background-color:var(--g,var(--g-unset));background-image:repeating-linear-gradient(135deg,var(--stripe) 0 2px,transparent 2px 5px)}
.facts .mix b,.facts .how i.st{background-image:repeating-linear-gradient(135deg,rgb(255 255 255 / .85) 0 2px,transparent 2px 5px)}
.facts .mix i,.facts .mix b{flex:var(--f) 1 0}
.g-social{--g:var(--g-social)}.g-news{--g:var(--g-news)}.g-tech{--g:var(--g-tech)}.g-learn{--g:var(--g-learn)}.g-fun{--g:var(--g-fun)}.g-money{--g:var(--g-money)}.g-other{--g:var(--g-other)}.g-unset{--g:var(--g-unset)}
.facts .g-social{--g:#cc79a7}.facts .g-news{--g:#d55e00}.facts .g-tech{--g:#0072b2}.facts .g-learn{--g:#009e73}.facts .g-fun{--g:#e69f00}.facts .g-money{--g:#56b4e9}.facts .g-other{--g:#7a7a7a}.facts .g-unset{--g:#c4c4c4}
.sw.g{background:var(--g)}
.gbar u,.facts .mix u{display:block;height:100%;text-decoration:none;background:var(--g,var(--g-unset));opacity:.35}.gbar u{flex:none}.facts .mix u{flex:var(--f) 1 0}
.seg a.segl{display:block;padding:var(--space-1) var(--space-3);font-size:var(--text-caption);font-weight:600;line-height:1.25rem;color:var(--ink);text-decoration:none}.seg a.segl+a.segl{border-left:1.5px solid var(--ink)}.seg a.segl[aria-current=page]{background:var(--ink);color:var(--packet);font-weight:700}

/* Sources: the table on the left, its own label on the right. */
.srcpage{display:grid;grid-template-columns:minmax(0,1fr) 20rem;gap:var(--space-6);align-items:start}
.srcpage .facts{position:sticky;top:5.25rem}
table.src{table-layout:fixed;font-size:var(--text-small)}
table.src col.time{width:6rem}table.src col.gcol{width:7.5rem}table.src col.vs{width:5.75rem}table.src col.ch{width:4.75rem}table.src col.cat{width:12.25rem}table.src col.tag{width:6.5rem}
table.src td{height:2.5rem;vertical-align:middle;padding-block:var(--space-1);position:relative}
table.src .said{position:absolute;right:0;top:50%;transform:translateY(-50%);background:var(--packet);padding-left:var(--space-1)}table.src .said.err{position:static;transform:none;display:block}
table.src td.site{font-weight:700;font-size:var(--text-body);overflow-wrap:break-word}table.src td.site small{font-weight:400;color:var(--muted);font-size:var(--text-caption);margin-left:var(--space-2);white-space:nowrap}
table.src td.time{font-weight:800;font-size:var(--text-body);text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
table.src td.gcol,table.src th.gcol{padding-left:var(--space-4)}table.src th.ch{padding-right:var(--space-4)}table.src th.cat{padding-left:var(--space-4)}
table.src td.vs,table.src td.ch{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;font-weight:600}table.src td.ch{padding-right:var(--space-4)}
table.src .flat{color:var(--faint);font-weight:400}
table.src td.cat{padding-left:var(--space-4);white-space:nowrap}table.src td.cat select{width:calc(100% - 19px)}table.src td.tag select{width:100%}table.src td.cat .sw{vertical-align:middle;margin-right:var(--space-2)}
table.src tr.top3 td{border-bottom-width:5px}
table.src th.r{text-align:right}
.new{display:inline-block;font-size:.75rem;font-weight:800;border:1.5px solid var(--ink);padding:0 4px;line-height:1.05rem}
.src-foot{font-size:var(--text-caption);border-top:10px solid var(--ink);padding-top:var(--space-2);margin:0 0 var(--space-7)}
.src-foot+h2,.srcpage h2.acc{margin-top:var(--space-7)}

/* Settings: everyday choices as sentences you fill in; the rest under Advanced, in human units, each with its default. */
/* One grid for every row that has a control: the name, then a control column that starts on the same line everywhere (number boxes, choices, Add fields), then the last column (units, Add, the remove button). */
.settings{max-width:46rem;--cols:minmax(0,1fr) 7.5rem 3rem 5rem}.settings>.sset:first-child{border-top:0}
.sset{border-top:5px solid var(--ink);padding:var(--space-3) 0 var(--space-6)}
.sset h3{margin:var(--space-5) 0 var(--space-2)}.sset h3:first-child{margin-top:var(--space-2)}
.sentence{font-size:1.125rem;line-height:2.5rem;margin:0 0 var(--space-2);max-width:48rem}
.sentence select.inline{font-size:inherit;font-weight:700;line-height:1.75rem}
label.check.inline{display:inline;margin:0;font-size:inherit;font-weight:400;line-height:inherit;cursor:pointer}label.check.inline input{margin:0 var(--space-2) 0 0;vertical-align:-2px}
.unit{display:inline-flex;align-items:center;gap:var(--space-2);white-space:nowrap}.unit input{width:7.5rem;text-align:right}
.unit.inline{gap:2px}.unit.inline input{width:4.5rem;height:2rem;border:0;border-bottom:1.5px solid var(--ink);padding:0 2px;font-weight:700;font-size:inherit;text-align:left;background:transparent}
.note{font-size:var(--text-small);color:var(--muted);max-width:44rem;margin:var(--space-1) 0 var(--space-3)}
.chipset{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 var(--space-2)}
label.chip{display:inline-flex;position:relative;margin:0;font-weight:600;font-size:var(--text-small);cursor:pointer}
label.chip input{position:absolute;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer}
label.chip span{border:1.5px solid var(--ink);padding:var(--space-1) var(--space-3);line-height:1.25rem}
label.chip input:checked+span{background:var(--ink);color:var(--packet)}label.chip input:focus-visible+span{outline:3px solid var(--focus);outline-offset:2px}
ul.chips{list-style:none;display:flex;flex-wrap:wrap;gap:6px;padding:0;margin:0 0 var(--space-2)}
ul.chips li{display:inline-flex;align-items:center;border:1.5px solid var(--ink);padding-left:var(--space-3);font-weight:600;font-size:var(--text-small)}
button.x{border:0;background:none;min-height:2rem;padding:0 var(--space-2);font-size:1.125rem;font-weight:400;line-height:1}
.settings .add{display:grid;grid-template-columns:var(--cols);gap:var(--space-2);align-items:center;max-width:none}.settings .add input{grid-column:1/4;min-width:0;width:100%;margin:0}.settings .add input:has(+select){grid-column:1}.settings .add button{grid-column:4;width:100%;margin:0}
.add{display:flex;gap:var(--space-2);max-width:30rem;align-items:center}.add input{flex:1 1 auto;min-width:0}.add select.inline{flex:none}.settings .add select.inline{grid-column:2/4;width:100%}
ul.pairs{list-style:none;padding:0;margin:0 0 var(--space-2);border-top:1px solid var(--ink)}ul.pairs:empty{display:none}
@media (max-width:40rem){.settings ul.pairs li>.said:not(.err){right:calc(3.5rem + var(--space-2))}.settings{--cols:minmax(0,1fr) 4.5rem 2.5rem 3.5rem}.settings ul.pairs .k{overflow-wrap:normal;word-break:normal;font-size:var(--text-small)}}
ul.pairs li{display:grid;grid-template-columns:var(--cols);align-items:center;gap:var(--space-2);border-bottom:1px solid var(--hair);padding:2px 0;min-height:2.75rem}ul.pairs li select{grid-column:2/4;width:100%}ul.pairs li .x{grid-column:4}ul.pairs li>.said{grid-column:1/-1;margin:0}ul.pairs li>.said:not(.err){position:absolute;right:calc(5rem + var(--space-2));top:50%;transform:translateY(-50%);padding-left:var(--space-2);background:var(--packet)}ul.pairs li .x{justify-self:center}ul.pairs .k{min-width:0;font-weight:600;overflow-wrap:anywhere}
details.adv{border-top:5px solid var(--ink);margin-top:var(--space-2)}
details.adv>summary{list-style:none;display:grid;grid-template-columns:1fr auto;align-items:baseline;row-gap:var(--space-1);padding:var(--space-3) 0;color:var(--ink);cursor:pointer}details.adv>summary>.hint{grid-column:1/-1}
details.adv>summary::after{content:"Show";grid-row:1;grid-column:2;font-weight:700;font-size:var(--text-small);text-decoration:underline;text-underline-offset:3px}details.adv[open]>summary::after{content:"Hide"}
details.adv>summary::-webkit-details-marker{display:none}
details.adv>summary>h2{margin:0}

details.adv .sset{border-top:0;padding-top:0}
.fields{border-top:1px solid var(--ink)}
.frow{display:grid;grid-template-columns:var(--cols);align-items:center;column-gap:var(--space-2);row-gap:var(--space-1);padding:var(--space-2) 0;border-bottom:1px solid var(--hair);min-height:3.25rem}
.frow .unit{display:contents}.frow .unit input{width:100%;margin:0}.frow .unit>span{grid-column:3/-1;white-space:normal;font-size:var(--text-small);color:var(--muted)}
.frow .pick{grid-column:2/-1;display:flex;align-items:center;gap:var(--space-2);font-size:var(--text-small)}
.frow label,.frow .lbl{margin:0;font-weight:600;font-size:var(--text-small)}.frow label .hint{display:block}
.frow button.text{grid-column:2/-1;justify-self:start;color:var(--muted);font-weight:600;min-height:0}
/* On a wide screen the Default button sits under the row's name, inside the height the number box already takes, so the rows below stay put when it appears. */
@media (min-width:40.01rem){.frow{row-gap:0}.frow>label,.frow>.lbl{grid-column:1;grid-row:1;align-self:end}.frow:not(:has(button.text:not([hidden])))>:is(label,.lbl){grid-row:1/span 2;align-self:center}.frow .unit input,.frow .unit>span,.frow .pick{grid-row:1/span 2}.frow button.text{grid-column:1;grid-row:2;align-self:start;line-height:1.125rem;border:0}.frow .said.err{grid-row:3}}
.frow .said{grid-column:1/-1;margin:0}.frow .said:not(.err){position:absolute;right:0;top:calc(var(--space-2) + 1.25rem);transform:translateY(-50%);padding-left:var(--space-2);background:var(--packet)}
@media (max-width:40rem){.frow .said:not(.err){top:var(--space-2);transform:none}.frow{grid-template-columns:6.5rem minmax(0,1fr)}.frow>label,.frow>.lbl{grid-column:1/-1}.frow .pick{grid-column:1/-1}.frow .unit input{grid-row:2}.frow .unit>span{grid-column:2;grid-row:2;align-self:start;line-height:1.25rem}.frow:not(:has(button.text:not([hidden]))) .unit>span{align-self:center}.frow button.text{grid-column:2;grid-row:2;align-self:end;border:0;line-height:1.125rem}.sentence{font-size:1rem;line-height:2.25rem}}
/* Goals: each target a sentence with its blanks, its status for this week beside it. */
ul.goallist{list-style:none;margin:0 0 var(--space-3);padding:0;border-top:1px solid var(--ink)}
li.goalrow{display:grid;grid-template-columns:minmax(0,1fr) minmax(8rem,auto) auto;align-items:center;gap:var(--space-1) var(--space-4);border-bottom:1px solid var(--hair);padding:var(--space-1) 0}
li.goalrow .sentence{margin:0}li.goalrow input[type=number],li.goalrow input[type=text]{display:inline-block;height:2rem;border:0;border-bottom:1.5px solid var(--ink);padding:0 2px;font-weight:700;font-size:inherit;background:transparent;text-align:center}
li.goalrow input[type=text]{text-align:left;width:11rem;max-width:100%}li.goalrow input.site{field-sizing:content;width:auto;min-width:7rem}
li.goalrow .gs{font-size:var(--text-caption);color:var(--muted);text-align:right;font-variant-numeric:tabular-nums}li.goalrow .gs .met,li.goalrow .gs .off{display:block;font-weight:700}
li.goalrow .said{grid-column:1/-1;margin:0}li.goalrow .said:not(.err){position:absolute;right:2.75rem;top:50%;transform:translateY(-50%);padding:0 var(--space-2);background:var(--packet)}
/* Saved takes the progress note's place for a moment (wide screens: they share a cell), not half of it. */
@media (min-width:40.01rem){li.goalrow .gs{transition:opacity .25s var(--ease-out)}li.goalrow:has(>.said:not(.err,.gone)) .gs{opacity:0}}
.settings .add.goal-add{display:flex;gap:var(--space-3);margin-top:var(--space-3)}.settings .add.goal-add select.inline{width:auto;min-width:0;flex:0 1 auto}.settings .add.goal-add button{width:auto;flex:none;white-space:nowrap}
@media (max-width:40rem){li.goalrow .said:not(.err){right:0;top:auto;bottom:var(--space-1);transform:none}li.goalrow{grid-template-columns:minmax(0,1fr) auto}li.goalrow .sentence{grid-area:1/1}li.goalrow .x{grid-area:1/2}li.goalrow .gs{grid-area:2/1/3/3;text-align:left}li.goalrow .gs .met,li.goalrow .gs .off{display:inline;margin-left:var(--space-2)}}
.lookrow{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2) var(--space-3)}
footer.site{display:none}
/* Auto / Light / Dark. The segment that is on follows <html data-theme>, set in <head> before the first paint. */
.seg{display:inline-flex;gap:0;padding:0;border:1.5px solid var(--ink)}
.seg label{position:relative;margin:0;padding:var(--space-1) var(--space-3);font-size:var(--text-caption);font-weight:600;line-height:1.25rem;color:var(--ink);cursor:pointer}
.seg label+label{border-left:1.5px solid var(--ink)}
.seg input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.seg label:has(input:focus-visible){outline:3px solid var(--focus);outline-offset:1px}
:root[data-theme=auto] .seg [data-v=auto],:root[data-theme=light] .seg [data-v=light],:root[data-theme=dark] .seg [data-v=dark]{background:var(--ink);color:var(--packet);font-weight:700}
.seg label:active{background:var(--track)}
@media (hover:hover) and (pointer:fine){.seg label:hover{background:var(--track)}}
@media (pointer:coarse){.seg label,.seg a.segl{padding:var(--space-2) var(--space-3)}}
.appearance .pick{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2) var(--space-4);margin-top:var(--space-2)}.appearance .hint{margin:0}
@media (max-width:64rem){.srcpage{grid-template-columns:minmax(0,1fr)}.srcpage .facts{position:static;max-width:24rem}}
@media (max-width:52rem){.report{grid-template-columns:minmax(0,1fr);grid-template-rows:none;grid-template-areas:"lead" "facts" "rest";gap:var(--space-5)}.facts-col{position:static;max-width:24rem}.lead{font-size:1.5rem;line-height:2rem}}
/* Phones: the masthead keeps the wordmark, the four pages and More; search moves into the More menu. */
@media (max-width:48rem){.bar{gap:var(--space-4);padding-inline:var(--space-4)}.brand{font-size:1.375rem}.brand .label{display:none}nav.main{flex:0 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none}nav.main::-webkit-scrollbar{display:none}nav.main ul{gap:var(--space-4)}.find{display:none}details.menu{margin-left:auto}main{padding-inline:var(--space-4)}}
@media (max-width:40rem){.hbars li{grid-template-columns:1fr auto;row-gap:var(--space-1)}.hbars .hl{grid-column:1/-1;white-space:normal;overflow-wrap:anywhere}
.block{margin-top:var(--space-6)}.goal{flex-direction:column;gap:var(--space-1)}.goal .gs{text-align:left;max-width:none}}
@media (max-width:26rem){nav.main ul{gap:var(--space-3)}nav.main a,details.menu>summary{font-size:.875rem}}
/* 360 px phones: the four pages and More still fit on one line; narrower than that the pages scroll sideways. */
@media (max-width:23.4rem){.bar{gap:var(--space-3)}nav.main ul{gap:10px}nav.main a,details.menu>summary{font-size:.8125rem}}
/* Below 56rem a table with controls or many columns becomes one block per row. */
@media (max-width:56rem){table.cards thead,table.cards colgroup{display:none}table.cards,table.cards tbody{display:block}
table.cards tr{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1) var(--space-4);padding:var(--space-3) 0;border-bottom:1px solid var(--rule)}
table.cards td{display:block;border:0;padding:0;text-align:left;height:auto}table.cards td:first-child{flex:1 1 100%;font-weight:700;overflow-wrap:anywhere}
table.cards td.wide{flex:1 1 100%}table.cards td[data-label]::before{content:attr(data-label) " ";color:var(--faint);font-size:var(--text-caption);font-weight:400}
table.cards td:empty{display:none}table.cards td.empty{font-weight:400}table.cards select{width:auto;max-width:100%}
table.src tr{display:grid;grid-template-columns:minmax(0,1fr) 7.5rem;gap:var(--space-1) var(--space-4)}table.src td.tag{grid-column:2}table.src tr.top3{border-bottom-width:5px}
table.src td.site{flex:none}table.src td.time{text-align:right}table.src td.gcol{grid-column:1/-1;padding:0}table.src td.vs,table.src td.ch{text-align:left;font-weight:600}
table.src td.cat{padding:0}table.src td.tag{text-align:right}}
/* Fingers (last, so it wins over the sizes above): every field, choice and button is 44 px tall or answers to 44 px. */
@media (pointer:coarse){input[type=text],input[type=number],input[type=search],input[type=time],select{height:2.75rem}:is(.btn,button):not(.small,.text,.x){min-height:2.75rem}select.inline{min-height:2.75rem}
li.goalrow input[type=number],li.goalrow input[type=text],.unit.inline input{height:2.75rem;min-height:0}.frow .unit input{height:2.75rem}
label.chip span{padding-block:11px}details summary{padding-block:var(--space-3)}ul.links li{padding:0}ul.links a,.blink a,a.tap{display:inline-block;padding-block:var(--space-3)}
button.x{min-height:2.75rem}button.x::before{left:50%;right:auto;width:44px;transform:translate(-50%,-50%)}
.brand{position:relative}.brand::after{content:"";position:absolute;inset:-9px}nav.main a::after{left:-4px;right:-4px}}
@media (prefers-reduced-motion:reduce){.toast{transform:translateX(-50%)}.said{transition:none}}
`;

/** What a Health-page job button says when its job answers: a plain sentence for each job and outcome (part of SCRIPT). */
export const JOB_MESSAGE = `
function jobMessage(job,r){r=r||{};const n=(x,one,many)=>Number(x||0).toLocaleString('en-IN')+' '+(Number(x)===1?one:many);
 if(job==='backup'){if(r.status==='not_configured')return "Backups aren't set up: this server has no R2 bucket connected, so nothing was saved.";
  if(r.status==='ok'){const b=Number(r.bytes||0);return 'Backed up'+(b?' ('+(b<1048576?Math.max(1,Math.round(b/1024))+' KB':(b/1048576).toFixed(1)+' MB')+')':'')+'.'}}
 if(job==='label-submit'){if(r.status==='submitted')return 'Sent '+n(r.requests,'item','items')+' to be labelled.';
  if(r.status==='nothing_to_do')return 'Nothing is waiting for a label.';
  if(r.status==='ai_off')return 'Nothing sent: AI labelling is off, or no API key is set.';
  if(r.status==='budget_reached')return 'Nothing sent: the monthly AI budget is used up.';
  if(r.status==='error')return 'Labels not sent: '+(r.error||'the request failed')}
 if(job==='label-poll'){if(!r.checked)return 'No label batches are running.';
  if(!r.ended)return n(r.checked,'batch is','batches are')+' still running.';
  const bad=(r.errored||0)+(r.expired||0)+(r.refused||0);return n(r.ended,'batch','batches')+' finished: '+n(r.succeeded,'label','labels')+' written'+(bad?', '+n(bad,'item','items')+' not labelled':'')+'.'}
 if(job==='daily'){const c=Array.isArray(r.canary)?r.canary.length:0;return 'Checked '+(r.day||'yesterday')+': '+(c?n(c,'adapter alert','adapter alerts')+'. Reload to see '+(c===1?'it':'them')+'.':'no adapter problems found.')}
 if(job==='weekly'){if(r.status==='sent')return "Last week's summary was emailed.";
  if(r.status==='email_off')return 'Not sent: the weekly email is turned off in Settings.';
  if(r.status==='already_sent')return "Last week's summary was already sent.";
  if(r.status==='waiting_for_labels')return 'Not sent yet: labels are still being computed.';
  if(r.status==='error')return 'Not sent: '+(r.error||'the email failed')}
 return r.status==='error'?'That failed'+(r.error?': '+r.error:'.'):'Done.'}
`;

export const SCRIPT = `${JOB_MESSAGE}
const toast=(m)=>{const t=document.getElementById('toast');t.textContent=m;t.classList.add('show');clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove('show'),3200)};
/* A message shown while the tab is in the background waits for you: its timer starts again when the tab is back. */
document.addEventListener('visibilitychange',()=>{const t=document.getElementById('toast');if(!t.classList.contains('show'))return;clearTimeout(t._h);if(!document.hidden)t._h=setTimeout(()=>t.classList.remove('show'),3200)});
/* A second press within 4 s confirms: in the meantime the button says what will happen. */
function armed(b,what){if(b.dataset.armed==='1'){disarm(b);return true}b._was=b.textContent;b.dataset.armed='1';b.textContent=what;clearTimeout(b._a);b._a=setTimeout(()=>disarm(b),4000);return false}
function disarm(b){if(!b||b.dataset.armed!=='1')return;delete b.dataset.armed;clearTimeout(b._a);b.textContent=b._was}
const EXPIRED="Your sign-in has expired. Reload the page to sign in again.";
const pl=(n,one,many)=>Number(n).toLocaleString('en-IN')+' '+(n===1?one:many);
async function api(path,method='GET',body){let r;try{r=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})}catch{throw new Error(navigator.onLine===false?"You're offline.":EXPIRED)}if(r.redirected||r.type==='opaqueredirect')throw new Error(EXPIRED);let j=null;try{j=await r.json()}catch{if(r.ok)throw new Error(EXPIRED)}if(!r.ok)throw Object.assign(new Error((j&&(j.description||(/\\s/.test(j.error||'')&&j.error)))||(r.status===403?EXPIRED:'That did not work (error '+r.status+'). Reload the page and try again.')),{field:j&&j.field});return j}
function setPath(o,p,v){const k=p.split('.');let c=o;for(let i=0;i<k.length-1;i++){c=c[k[i]]??=( {} );}c[k[k.length-1]]=v}
function readForm(form,base){const out=structuredClone(base);for(const el of form.querySelectorAll('[data-path]')){const t=el.dataset.type;let v;
 if(t==='bool')v=el.checked;else if(t==='num')v=Number(el.value);else if(t==='lines')v=el.value.split('\\n').map(s=>s.trim()).filter(Boolean);
 else if(t==='policies'){v={};for(const l of el.value.split('\\n')){const m=l.trim().match(/^(\\S+)\\s*[=:]\\s*(full|title_only|none)$/);if(m)v[m[1]]=m[2]}}
 else if(t==='rules'){v=[];for(const l of el.value.split('\\n')){const p=l.trim().split(/\\s+/);if(p.length>=2&&p[0]){const r={domain:p[0],category:p[1]};if(p[2])r.topics=p.slice(2).join(' ').split(',').map(s=>s.trim()).filter(Boolean);v.push(r)}}}
 else if(t==='checks'){v=[...form.querySelectorAll('[data-group="'+el.dataset.path+'"]:checked')].map(c=>c.value)}
 else if(t==='json'){v=JSON.parse(el.value)}else v=el.value;setPath(out,el.dataset.path,v)}return out}
document.addEventListener('click',async(ev)=>{const b=ev.target.closest('[data-action]');if(!b)return;const d=b.dataset;
 try{
  if(d.action==='tag'){/* The tag shows as set on the click, and goes back if the server says no. */
   const g=[...b.parentElement.querySelectorAll('[data-action=tag]')],was=g.map(s=>s.getAttribute('aria-pressed'));for(const s of g)s.setAttribute('aria-pressed',String(s===b&&d.valued!=='null'));
   try{await api('/api/tags','POST',{target_type:d.type,target:d.target,valued:d.valued==='null'?null:d.valued==='true'})}catch(err){g.forEach((s,i)=>s.setAttribute('aria-pressed',was[i]));throw err}toast('Saved')}
  else if(d.action==='pair'||d.action==='pair-here'){const here=d.action==='pair-here';const name=document.getElementById('pair-name').value.trim()||(here?'This browser':'New device');
   /* Shown at its final size on the click, filled when the code arrives: nothing below moves a second later. */
   const o=document.getElementById('pair-out'),code=o.querySelector('.code'),exp=o.querySelector('.exp'),hint=o.querySelector('.how');o.hidden=false;code.textContent='…';exp.textContent='Getting a code…';
   hint.textContent=here?"The Rot Report extension should open its settings with this filled in: check the address and click Connect. If nothing opens, the extension isn't installed or enabled in this browser.":"On the other device, enter this code with this server's address: "+location.origin;
   let r;try{r=await api('/api/pairing-codes','POST',{device_name:name})}catch(err){code.textContent='–';exp.textContent='No code: '+err.message;throw err}
   code.textContent=r.code;exp.textContent='Valid for '+Math.round(r.expiresInSeconds/60)+' minutes, once.';if(here){const offer=document.getElementById('rr-pair-offer');offer.dataset.code=r.code;offer.dataset.name=name;document.dispatchEvent(new CustomEvent('rotreport:pair-offer'))}}
  else if(d.action==='token'){const name=document.getElementById('token-name').value.trim();if(!name)return toast('Give the token a name');
   /* Same for the token: a placeholder as long as a token (idt_ and 43 characters), so it wraps the same. */
   const o=document.getElementById('token-out'),c=o.querySelector('code');o.hidden=false;c.textContent='·'.repeat(47);
   let r;try{r=await api('/api/tokens','POST',{name})}catch(err){c.textContent='–';throw err}c.textContent=r.token}
  else if(d.action==='revoke-token'){if(!armed(b,'Press again to revoke: the device stops syncing'))return;await api('/api/tokens/'+d.id,'DELETE',{});const tr=b.closest('tr');b.replaceWith('revoked');tr&&tr.classList.add('gone')}
  else if(d.action==='revoke-grant'){if(!armed(b,'Press again to disconnect: it will have to sign in again'))return;await api('/api/grants/'+encodeURIComponent(d.id),'DELETE',{});const tr=b.closest('tr');b.replaceWith('disconnected');tr&&tr.classList.add('gone')}
  else if(d.action==='test-email'){const r=await api('/api/test-email','POST',{});toast(r.sent?'Test email sent':'Not sent: '+r.error)}
  else if(d.action==='job'){b.disabled=true;const r=await api('/api/jobs/'+d.job,'POST',{});toast(jobMessage(d.job,r));b.disabled=false}
 }catch(err){toast(err.message);b.disabled=false}});
document.addEventListener('change',(ev)=>{if(ev.target.id!=='ft')return;const t=ev.target.value,v=document.getElementById('fv');document.getElementById('fstop').hidden=t!=='domain';document.getElementById('facct').hidden=t!=='account';
 document.getElementById('fplat').hidden=t!=='account';document.getElementById('fwhich').hidden=t==='all';document.getElementById('fall').hidden=t!=='all';
 v.type=t==='day'?'date':'text';v.value='';v.placeholder={domain:'example.com',account:'@someone',visit:'visit id'}[t]||''});
/* Beside the control that changed: "Saved" for a moment, or what went wrong until the next try. */
function said(el,msg,err){const c=el.closest('td,.field')||el.parentElement;let t=c.querySelector(':scope>.said');if(!t){t=document.createElement('span');t.className='said';t.setAttribute('role','status');c.append(t)}t.textContent=msg;t.classList.toggle('err',!!err);t.classList.remove('gone','edge');if(!err&&c.matches('.sentence'))t.classList.toggle('edge',t.getBoundingClientRect().left+t.scrollWidth>c.getBoundingClientRect().right);clearTimeout(t._h);if(!err)t._h=setTimeout(()=>t.classList.add('gone'),1800)}
const GROUP_OF=${JSON.stringify(GROUP_OF)};
document.addEventListener('change',async(ev)=>{const s=ev.target.closest('[data-action=category]');if(!s)return;try{await api('/api/labels','POST',{target_type:s.dataset.type,target:s.dataset.target,category:s.value||null});
  const g=GROUP_OF[s.value||s.dataset.auto]||'unset',row=s.closest('tr');if(row){row.className=row.className.replace(/\bg-[a-z]+/,'g-'+g)}s.classList.toggle('unset',!s.value&&!s.dataset.auto);said(s,'Saved')}catch(err){said(s,err.message,true)}});
document.addEventListener('change',async(ev)=>{const s=ev.target.closest('[data-action=tagsel]');if(!s)return;try{await api('/api/tags','POST',{target_type:s.dataset.type,target:s.dataset.target,valued:s.value===''?null:s.value==='true'});s.classList.toggle('unset',s.value==='');said(s,'Saved')}catch(err){said(s,err.message,true)}});
document.addEventListener('submit',async(ev)=>{const f=ev.target;if(!f.dataset.form)return;ev.preventDefault();const btn=f.querySelector('[type=submit]');btn&&(btn.disabled=true);
 try{
  if(f.dataset.form==='settings'){const base=JSON.parse(document.getElementById('settings-json').textContent);await api('/api/settings','PUT',readForm(f,base));toast('Settings saved');setTimeout(()=>location.reload(),600)}
  else if(f.dataset.form==='raw-settings'){await api('/api/settings','PUT',JSON.parse(f.querySelector('textarea').value));toast('Settings saved');setTimeout(()=>location.reload(),600)}
  else if(f.dataset.form==='forget'){const t=f.target_type.value;let target=t==='all'?'*':f.target.value.trim();if(t==='account'){target=document.getElementById('fplat').value+':'+target.replace(/^@/,'')}
   if(t!=='all'&&!f.target.value.trim()){toast('Say which '+({domain:'site',account:'account',day:'day',visit:'visit'}[t]||'one'));return}
   const body={target_type:t,target};if(t==='domain'){const c=f.querySelector('input[name=stop]:checked');if(!c){toast('Choose whether to keep recording this site');return}body.stop_recording=c.value==='yes'}
   if(!f.sure.checked){toast('Tick the box to confirm');return}
   if(t==='all'){const c=document.getElementById('fallc').value.trim().toLowerCase();if(c!=='forget everything'){toast('Type forget everything to confirm');return}body.confirm=c}
   const r=await api('/api/forget','POST',body);toast('Forgotten: '+pl(r.visits,'visit','visits')+', '+pl(r.items,'item','items')+', '+pl(r.spans,'focus span','focus spans')+(r.excluded?". It won't be recorded from now on.":''));setTimeout(()=>location.reload(),1600)}
  else if(f.dataset.form==='list'){const r=await api('/api/lists/import','POST',{csv:f.csv.value,source:f.source.value});toast('Imported '+pl(r.imported,'domain','domains'))}
 }catch(err){toast(err.message)}finally{btn&&(btn.disabled=false)}});
/* The row that takes focus when this one goes: the next one that has such a control, else the one before. */
function near(li,sel){for(const step of ['nextElementSibling','previousElementSibling'])for(let n=li[step];n;n=n[step]){const t=n.querySelector(sel);if(t)return t}return null}
document.addEventListener('submit',async(ev)=>{const f=ev.target;if(!f.matches('[data-exp]'))return;ev.preventDefault();const b=f.querySelector('button');b.disabled=true;for(const x of f.querySelectorAll('.said'))x.remove();for(const x of f.querySelectorAll('[aria-invalid]')){x.removeAttribute('aria-invalid');x.removeAttribute('aria-describedby')}
 try{await api('/api/experiments','POST',{name:f.elements.name.value,start_day:f.start_day.value,site:f.site.value});location.hash='experiments';location.reload()}
 catch(err){/* Under the form, in words that name the field; the field itself takes focus. */
  b.disabled=false;const el=err.field&&f.elements[err.field],t=document.createElement('p');t.className='said err';t.id='exp-err';t.setAttribute('role','alert');t.textContent=err.message;f.append(t);if(el){el.setAttribute('aria-invalid','true');el.setAttribute('aria-describedby','exp-err');el.focus()}}});
document.addEventListener('click',async(ev)=>{const b=ev.target.closest('[data-exp-del]');if(!b||!armed(b,'Press again to remove'))return;const kb=ev.detail===0;
 try{await api('/api/experiments/'+b.dataset.expDel,'DELETE',{});const li=b.closest('li');li.className='gone';li.textContent='Removed';if(kb)(near(li,'[data-exp-del]')||document.querySelector('[data-exp] button')).focus()}catch(err){toast(err.message)}});
/* The shareable label, drawn here so the picture never leaves the device until you send it. Always black on white. */
{const cv=document.getElementById('share-label');if(cv){const d=JSON.parse(document.getElementById('share-json').textContent),x=cv.getContext('2d'),L=60,R=1020,H=cv.height;
 const COL={social:'#cc79a7',tech:'#0072b2',learn:'#009e73',news:'#d55e00',fun:'#e69f00',money:'#56b4e9',other:'#7a7a7a',unset:'#c4c4c4'};
 const draw=()=>{const font=(w,s)=>{x.font=w+' '+s+'px Archivo, Arial, sans-serif'};
  const text=(t,px,y,w,s,al,max)=>{font(w,s);x.textAlign=al||'left';x.fillStyle='#000';x.fillText(t,px,y,max)};
  x.fillStyle='#fff';x.fillRect(0,0,1080,H);x.strokeStyle='#000';x.lineWidth=6;x.strokeRect(27,27,1026,H-54);
  const rule=(y,h)=>{x.fillStyle='#000';x.fillRect(L,y,R-L,h)};
  text('Attention Facts',L,150,900,118,'left',R-L);rule(180,3);text(d.range,L,232,500,38);text('Serving size',L,284,800,42);text('1 week',R,284,800,42,'right');rule(306,22);
  text('Time spent',L,418,900,64);text(d.total,R,418,900,92,'right',560);rule(446,11);
  let y=518;d.rows.forEach((r,i)=>{if(i)rule(y-52,3);text(r[0],L,y,800,42);text(r[1],R,y,800,42,'right');y+=70});
  rule(y-46,22);y+=44;const tot=d.kinds.reduce((a,k)=>a+k.ms,0);
  if(tot){text('What it was',L,y,900,46);y+=26;let px=L;for(const k of d.kinds){const w=(R-L)*k.ms/tot;x.fillStyle=COL[k.key]||COL.other;x.fillRect(px,y,Math.max(1,w-3),44);px+=w}y+=96;
   for(const k of d.kinds){x.fillStyle=COL[k.key]||COL.other;x.fillRect(L,y-28,30,30);text(k.name,L+48,y,600,36,'left',620);text(k.text,R,y,800,36,'right');y+=50}}
  text('Rot Report',L,H-54,900,34)};
 draw();
 if(document.fonts)Promise.all([document.fonts.load('500 38px Archivo'),document.fonts.load('900 92px Archivo')]).then(draw,()=>{});
 const file=()=>new Promise((ok,no)=>cv.toBlob(b=>b?ok(new File([b],'attention-facts.png',{type:'image/png'})):no(new Error('The picture could not be made')),'image/png'));
 const send=document.querySelector('[data-share=send]');try{if(navigator.canShare&&navigator.canShare({files:[new File([''],'a.png',{type:'image/png'})]}))send.hidden=false}catch{}
 document.addEventListener('click',async(ev)=>{const b=ev.target.closest('[data-share]');if(!b)return;try{const f=await file();if(b.dataset.share==='send'){await navigator.share({files:[f]});return}const a=document.createElement('a'),u=URL.createObjectURL(f);a.href=u;a.download=f.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),10000)}catch(err){if(err.name!=='AbortError')toast(err.message)}})}}
/* Worth it: shown as answered on the press. Pressing an answer again clears it. Presses are sent one at a time, in order;
   if the last one fails, the row goes back to the last answer the server took. */
document.addEventListener('click',(ev)=>{const b=ev.target.closest('[data-worth]');if(!b)return;const li=b.closest('li'),ul=li.parentElement,all=[...li.querySelectorAll('[data-worth]')];
 const show=(v)=>{for(const x of all)x.setAttribute('aria-pressed',String(v!==null&&x.dataset.worth===String(v)));document.getElementById('worth-n').textContent=ul.querySelectorAll('[aria-pressed=true]').length};
 if(!('_ok' in li)){const p=all.find(x=>x.getAttribute('aria-pressed')==='true');li._ok=p?p.dataset.worth==='true':null}
 const v=b.getAttribute('aria-pressed')==='true'?null:b.dataset.worth==='true',my=li._q=(li._q||0)+1;show(v);
 li._p=(li._p||Promise.resolve()).then(()=>api('/api/worth','POST',{target_type:li.dataset.type,target:li.dataset.target,worth:v,week:ul.dataset.week})).then(()=>{li._ok=v},(err)=>{if(li._q===my){show(li._ok);toast(err.message)}})});
/* Bookmarks: one post, or the ticked ones together. */
const bmSave=(lis,change)=>api('/api/bookmarks','POST',{posts:lis.map(li=>({platform:li.dataset.pf,id:li.dataset.id})),...change});
const bmRows=()=>[...document.querySelectorAll('ul.shelf>li.bm')];
const picked=()=>bmRows().filter(li=>li.querySelector('[data-pick]:checked'));
const oneLine=(v)=>v.trim().replace(/\\s+/g,' ');
/* The tab counts follow what you do. A row counts, as to read or as read, while it is here and in the collection being shown. */
function bmCount(li){const f=li.parentElement.dataset.coll,now=!li.classList.contains('bm')||(f&&oneLine(li.querySelector('.coll').value)!==f)?'':li.classList.contains('isread')?'r':'u',was=li.dataset.c;if(now===was)return;li.dataset.c=now;
 const bump=(k,d)=>{for(const el of document.querySelectorAll('[data-n='+k+']')){el.dataset.v=Number(el.dataset.v)+d;el.textContent=Number(el.dataset.v).toLocaleString('en-IN')}};
 if(was){bump(was,-1);bump('a',-1)}if(now){bump(now,1);bump('a',1)}}
function bmRead(li,read){li.classList.toggle('isread',read);li.querySelector('[data-bm=read]').textContent=read?'Mark as unread':'Mark as read';bmCount(li)}
function bmGone(li){li.className='gone';li.textContent='Removed';bmCount(li)}
function bulkMove(){const bar=document.getElementById('bulk');if(bar)bar.querySelector('[data-bulk=collection]').disabled=!bar.querySelector('.coll').value.trim()}
/* The bar shows while something is ticked. A change to what is ticked takes back a half-made Remove. */
function bulkBar(){const bar=document.getElementById('bulk');if(!bar)return;const rows=bmRows().length,n=picked().length,all=document.querySelector('[data-pick-all]');bar.hidden=!n;bar.querySelector('b').textContent=n?n+' selected':'';
 all.checked=!!n&&n===rows;all.indeterminate=!!n&&n<rows;all.disabled=!rows;disarm(bar.querySelector('[data-bulk=remove]'));bulkMove();
 document.documentElement.style.setProperty('--bulk-h',bar.hidden?'0px':bar.offsetHeight+'px')}
window.addEventListener('pageshow',bulkBar);
function bmOpened(ev){const a=ev.target.closest('a[data-bm=open]');if(a&&(ev.type==='click'||ev.button===1))bmSave([a.closest('li')],{opened:true}).catch(()=>{})}
document.addEventListener('click',bmOpened);document.addEventListener('auxclick',bmOpened);
document.addEventListener('click',async(ev)=>{const b=ev.target.closest('button[data-bm],button[data-bulk]');if(!b||b.disabled)return;const bulk=b.dataset.bulk,what=bulk||b.dataset.bm,lis=bulk?picked():[b.closest('li')];if(!lis.length)return;
 if(what==='remove'&&!armed(b,bulk?'Press again to remove '+pl(lis.length,'post','posts'):'Press again to remove'))return;
 /* The press turns the button off while it saves, which drops focus: it is put back, or moved on if the button is going away. */
 const kb=ev.detail===0,had=document.activeElement===b;let to=b;b.disabled=true;
 try{
  if(what==='remove'){await bmSave(lis,{remove:true});lis.forEach(bmGone);if(!bulk)to=near(lis[0],'a[data-bm=open],button[data-bm=read]')||document.querySelector('.seg a.segl');toast(lis.length===1?'Removed from Rot Report':lis.length+' posts removed from Rot Report')}
  else if(what==='collection'||what==='uncollect'){const v=what==='collection'?oneLine(document.querySelector('#bulk .coll').value):'';if(what==='collection'&&!v)return;await bmSave(lis,{collection:v||null});for(const li of lis){li.querySelector('.coll').value=v;bmCount(li)}toast(v?'Moved to '+v:lis.length===1?'Taken out of its collection':'Taken out of their collections')}
  else{const read=bulk?bulk==='read':!lis[0].classList.contains('isread');await bmSave(lis,{read});for(const li of lis)bmRead(li,read);toast(read?'Marked as read':'Marked as unread')}
  if(bulk){for(const li of lis){const c=li.querySelector('[data-pick]');if(c)c.checked=false}to=document.querySelector('.seg a.segl')}bulkBar();
 }catch(err){toast(err.message)}finally{b.disabled=false;if(bulk)bulkMove();if(had&&to&&to.isConnected&&(to===b||kb))to.focus()}});
document.addEventListener('input',(ev)=>{if(ev.target.matches('#bulk .coll'))bulkMove()});
document.addEventListener('change',async(ev)=>{const t=ev.target;if(t.matches('[data-pick-all]')){for(const li of bmRows())li.querySelector('[data-pick]').checked=t.checked;return bulkBar()}if(t.matches('[data-pick]'))return bulkBar();
 const k=t.dataset.bm;if(k!=='collection'&&k!=='note')return;const li=t.closest('li');try{await bmSave([li],{[k]:t.value.trim()||null});bmCount(li);said(t,'Saved')}catch(err){said(t,err.message,true)}});
/* The More menu closes like a menu: a click or tap anywhere else, or Escape (which hands focus back to More). */
document.addEventListener('click',(ev)=>{const m=document.querySelector('details.menu[open]');if(m&&!m.contains(ev.target))m.open=false});
document.addEventListener('keydown',(ev)=>{if(ev.key!=='Escape')return;const m=document.querySelector('details.menu[open]');if(m){m.open=false;m.querySelector('summary').focus()}});
{const nv=document.querySelector('nav.main'),na=nv&&nv.querySelector('[aria-current]');if(na&&nv.scrollWidth>nv.clientWidth)nv.scrollLeft=na.offsetLeft-(nv.clientWidth-na.offsetWidth)/2}
for(const el of document.querySelectorAll('[data-tz-select]')){try{const cur=el.dataset.value;for(const z of Intl.supportedValuesOf('timeZone')){const o=document.createElement('option');o.value=o.textContent=z;if(z===cur)o.selected=true;el.append(o)}}catch{}}
/* Settings save as you change them: one at a time, in order, and the page keeps the copy the server stored. */
const SJ=document.getElementById('settings-json');let S=SJ?JSON.parse(SJ.textContent):null,SQ=Promise.resolve();
function getPath(o,p){return p.split('.').reduce((c,k)=>c==null?c:c[k],o)}
function saveS(mut,el){SQ=SQ.then(async()=>{const next=structuredClone(S);mut(next);try{S=await api('/api/settings','PUT',next);said(el,'Saved');return true}catch(err){said(el,err.message,true);return false}});return SQ}
const HOST=(v)=>v.trim().toLowerCase().replace(/^[a-z]+:[/][/]/,'').replace(/[/].*$/,'').replace(/^www[.]/,'');
document.addEventListener('change',async(ev)=>{const el=ev.target;if(!S||!el.closest('[data-autosave]'))return;
 if(el.matches('[data-group]')){const p=el.dataset.group;const v=[...document.querySelectorAll('[data-group="'+p+'"]:checked')].map(c=>c.value);return saveS(s=>setPath(s,p,v),el.closest('.field')||el)}
 if(!el.matches('[data-path]'))return;const p=el.dataset.path,t=el.dataset.type,sc=Number(el.dataset.scale||1);let v;
 if(t==='bool')v=el.checked;else if(t==='num'){if(el.value.trim()===''||!Number.isFinite(Number(el.value)))return said(el,'Enter a number',true);v=Math.round(Number(el.value)*sc*1e6)/1e6}else v=el.value;
 const ok=await saveS(s=>setPath(s,p,v),el);if(!ok||t!=='num')return;
 const back=+(getPath(S,p)/sc).toFixed(sc===1?0:2);if(String(back)!==el.value&&el.tagName==='INPUT'){el.value=back;said(el,'Saved as '+back)}
 const r=el.closest('.frow')?.querySelector('[data-action=reset]');if(r)r.hidden=String(back)===r.dataset.def});
document.addEventListener('click',(ev)=>{const b=ev.target.closest('[data-action]');if(!b||!S)return;const a=b.dataset.action;
 if(a==='reset'){const i=document.getElementById(b.dataset.for);i.value=b.dataset.def;i.dispatchEvent(new Event('change',{bubbles:true}));return}
 if(a==='tz-here'){const z=b.dataset.tz,sel=document.getElementById('tz');sel.value=z;sel.dispatchEvent(new Event('change',{bubbles:true}));b.hidden=true;return}
 const L=b.closest('[data-list]');if(L&&(a==='list-add'||a==='list-del')){const p=L.dataset.list,ul=L.querySelector('ul');
  if(a==='list-del'){const v=b.dataset.value;saveS(s=>setPath(s,p,(getPath(s,p)||[]).filter(x=>x!==v)),L).then(ok=>ok&&b.closest('li').remove());return}
  const inp=L.querySelector('input');let v=L.dataset.kind==='host'?HOST(inp.value):inp.value.trim().toLowerCase();if(!v)return inp.focus();
  if((getPath(S,p)||[]).includes(v)){inp.value='';return said(L,'Already listed')}
  saveS(s=>setPath(s,p,[...(getPath(s,p)||[]),v]),L).then(ok=>{if(!ok)return;const li=document.createElement('li'),sp=document.createElement('span'),x=document.createElement('button');sp.textContent=v;x.type='button';x.className='x';x.dataset.action='list-del';x.dataset.value=v;x.setAttribute('aria-label','Remove '+v);x.textContent='×';li.append(sp,x);ul.append(li);inp.value='';inp.focus()});return}
 const P=b.closest('[data-pairs]');if(P&&(a==='pair-add'||a==='pair-del')){const p=P.dataset.pairs,rule=P.dataset.kind==='rule';
  const put=(s,k,v)=>{if(rule){const r=(s.rules||[]).filter(x=>x.domain!==k);if(v!==null){const old=(s.rules||[]).find(x=>x.domain===k);r.push(old?{...old,category:v}:{domain:k,category:v})}s.rules=r}else{const m={...(getPath(s,p)||{})};if(v===null)delete m[k];else m[k]=v;setPath(s,p,m)}};
  if(a==='pair-del'){const li=b.closest('li'),k=li.dataset.key;saveS(s=>put(s,k,null),P).then(ok=>ok&&li.remove());return}
  const add=P.querySelector('.add'),inp=add.querySelector('input'),sel=add.querySelector('select'),k=HOST(inp.value);if(!k)return inp.focus();
  saveS(s=>put(s,k,sel.value),P).then(ok=>{if(!ok)return;let li=P.querySelector('li[data-key="'+CSS.escape(k)+'"]');if(!li){li=document.createElement('li');li.className='field';li.dataset.key=k;const sp=document.createElement('span');sp.className='k';sp.textContent=k;const s2=sel.cloneNode(true);s2.dataset.action='pair-set';s2.setAttribute('aria-label',k);const x=document.createElement('button');x.type='button';x.className='x';x.dataset.action='pair-del';x.setAttribute('aria-label','Remove '+k);x.textContent='×';li.append(sp,s2,x);P.querySelector('ul').append(li)}li.querySelector('select').value=sel.value;inp.value=''})}});
document.addEventListener('change',(ev)=>{const s=ev.target.closest('[data-action=pair-set]');if(!s||!S)return;const P=s.closest('[data-pairs]'),k=s.closest('li').dataset.key,rule=P.dataset.kind==='rule';
 saveS(o=>{if(rule){o.rules=(o.rules||[]).map(x=>x.domain===k?{...x,category:s.value}:x)}else{const m={...(getPath(o,P.dataset.pairs)||{})};m[k]=s.value;setPath(o,P.dataset.pairs,m)}},s.closest('li'))});
document.addEventListener('keydown',(ev)=>{if(ev.key!=='Enter')return;const i=ev.target;if(!i.matches('.add input'))return;ev.preventDefault();i.closest('.add').querySelector('button').click()});
{const b=document.querySelector('[data-action=tz-here]'),sel=document.getElementById('tz');try{const z=Intl.DateTimeFormat().resolvedOptions().timeZone;if(b&&sel&&z&&z!==sel.dataset.value){b.dataset.tz=z;b.textContent="Use this device's ("+z+')';b.hidden=false}}catch{}}
/* Goals: a row is a sentence; any change in it rebuilds that target and saves the list. */
function readGoal(li){const k=li.dataset.kind,t={id:li.dataset.goal,kind:k},f=(n)=>li.querySelector('[data-f='+n+']');
 if(f('op'))t.op=f('op').value;if(f('value')){const v=Number(f('value').value);t.value=k==='chosen_share'?v/100:v}
 if(f('category'))t.category=f('category').value;if(f('domain'))t.domain=HOST(f('domain').value);if(f('hour'))t.hour=Number(f('hour').value);return t}
document.addEventListener('change',(ev)=>{const li=ev.target.closest('[data-goal]');if(!li||!S)return;ev.stopImmediatePropagation();
 if(ev.target.matches('[data-f=value]')&&(ev.target.value.trim()===''||!Number.isFinite(Number(ev.target.value))))return said(li,'Enter a number',true);
 if(ev.target.matches('[data-f=domain]')&&!HOST(ev.target.value))return said(li,'Enter a site, like example.com',true);
 const t=readGoal(li),known=S.goals.targets.some(x=>x.id===t.id);if(!known&&t.kind==='domain_minutes_per_day'&&!t.domain)return;
 saveS(s=>{s.goals.targets=known?s.goals.targets.map(x=>x.id===t.id?t:x):[...s.goals.targets,t]},li)},true);
document.addEventListener('click',(ev)=>{const b=ev.target.closest('[data-action=goal-del],[data-action=goal-add]');if(!b||!S)return;
 if(b.dataset.action==='goal-del'){const li=b.closest('[data-goal]'),id=li.dataset.goal;saveS(s=>{s.goals.targets=s.goals.targets.filter(x=>x.id!==id)},li.parentElement.closest('.sset')).then(ok=>ok&&li.remove());return}
 const kind=b.parentElement.querySelector('select').value,tpl=document.getElementById('goal-'+kind);if(!tpl)return;
 const li=tpl.content.firstElementChild.cloneNode(true);li.dataset.goal=kind.split('_')[0]+'-'+Date.now().toString(36);
 const needsSite=kind==='domain_minutes_per_day';document.querySelector('.goallist').append(li);
 if(needsSite){li.querySelector('[data-f=domain]').focus();said(li,'Type a site, then press Enter or Tab');return}
 const t=readGoal(li);saveS(s=>{s.goals.targets=[...s.goals.targets,t]},li)});
/* A topic is either more of or less of, never both. */
document.addEventListener('change',(ev)=>{const c=ev.target;if(!c.matches('[data-group="goals.more_of"],[data-group="goals.less_of"]')||!c.checked)return;const other=c.dataset.group==='goals.more_of'?'goals.less_of':'goals.more_of';
 const o=document.querySelector('[data-group="'+other+'"][value="'+CSS.escape(c.value)+'"]');if(o&&o.checked){o.checked=false;const v=[...document.querySelectorAll('[data-group="'+other+'"]:checked')].map(x=>x.value);SQ=SQ.then(()=>{S=structuredClone(S);setPath(S,other,v)})}},true);
/* Theme: Auto / Light / Dark, kept in this browser. THEME_BOOT applied it in <head>; this keeps the switch, the toolbar colour and other open tabs in step. */
const THEME_COLOR=${JSON.stringify(THEME_COLOR)};
function setTheme(t){if(t!=='light'&&t!=='dark')t='auto';document.documentElement.setAttribute('data-theme',t);
 for(const m of document.querySelectorAll('meta[name=theme-color]'))m.content=THEME_COLOR[t==='auto'?(m.media.includes('dark')?'dark':'light'):t];
 const cs=document.querySelector('meta[name=color-scheme]');if(cs)cs.content=t==='auto'?'light dark':t;
 for(const r of document.querySelectorAll('input[data-theme-choice]'))r.checked=r.value===t}
document.addEventListener('change',(ev)=>{const r=ev.target;if(!r.matches('input[data-theme-choice]'))return;try{localStorage.setItem('rr-theme',r.value)}catch{}setTheme(r.value)});
addEventListener('storage',(ev)=>{if(ev.key==='rr-theme')setTheme(ev.newValue)});
setTheme(document.documentElement.getAttribute('data-theme'));
`;

/** Runs in <head>, after the styles, before the first paint. The remembered theme goes on <html>, so a dark page never
 *  flashes light. If the fonts aren't ready (a first visit: after that they come from the cache), the page is held
 *  unpainted until they are, for at most 3 s like the browser's own font-display: block, so no paragraph rewraps and
 *  moves when they arrive. */
export const THEME_BOOT = `(function(){var d=document.documentElement,t;try{t=localStorage.getItem('rr-theme')}catch(e){}if(t!=='light'&&t!=='dark')t='auto';d.setAttribute('data-theme',t);if(t!=='auto'){var c=t==='dark'?'${THEME_COLOR.dark}':'${THEME_COLOR.light}',m=document.querySelectorAll('meta[name=theme-color]');for(var i=0;i<m.length;i++)m[i].content=c;var s=document.querySelector('meta[name=color-scheme]');if(s)s.content=t}var f=document.fonts;if(!f||f.check('1em Archivo')&&f.check('1em "Source Serif 4"'))return;d.setAttribute('data-fonts','wait');var done=function(){d.removeAttribute('data-fonts')};Promise.all([f.load('400 1em Archivo'),f.load('400 1em "Source Serif 4"')]).then(done,done);setTimeout(done,3000)})()`;

/** The Auto / Light / Dark switch: radios, so arrow keys move between them and a screen reader says which is on. */
function themeSwitch(labelledBy: string): string {
  return `<div class="seg" role="radiogroup" aria-labelledby="${labelledBy}">${(['auto', 'light', 'dark'] as const)
    .map((v) => `<label data-v="${v}"><input type="radio" name="theme" value="${v}" data-theme-choice>${v[0]!.toUpperCase()}${v.slice(1)}</label>`)
    .join('')}</div>`;
}

function layout(title: string, active: string, body: string, nonce: string, banner = ''): Response {
  const nav = NAV.map(([href, label]) => `<li><a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}</a></li>`).join('');
  const inMore = MORE.some(([href]) => href === active);
  const more = `<details class="menu${inMore ? ' on' : ''}"><summary>More</summary><ul>${MORE.map(([href, label]) => `<li><a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}</a></li>`).join('')}</ul></details>`;
  const find = `<form class="find" action="/app/search" role="search"><input type="search" name="q" placeholder="Search what you read" aria-label="Search what you read" autocapitalize="none" autocorrect="off" spellcheck="false"></form>`;
  const html = `<!doctype html><html lang="en" data-theme="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${THEME_COLOR.light}"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_COLOR.dark}"><meta name="color-scheme" content="light dark">
<link rel="preload" href="${FONT_FILES.sans}" as="font" type="font/woff2" crossorigin><link rel="preload" href="${FONT_FILES.serif}" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="robots" content="noindex"><title>${e(title)} · Rot Report</title><style>${CSS}</style>
<script nonce="${nonce}">${THEME_BOOT}</script></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="bar"><a class="brand" href="/app"><span class="mark" aria-hidden="true">${MARK_SVG}</span><span class="label">Rot Report</span></a><nav class="main" aria-label="Sections"><ul>${nav}</ul></nav>${find}${more}</div></header>
<main id="main">${banner}${body}</main><div id="toast" class="toast" role="status" aria-live="polite"></div>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ------------------------------------------------------------------------------------------- pages


/** "+12%", "−4%" or "same" (within 5%) against your usual; "–" without one. */
function vsAmount(cur: number, usual: number | null | undefined): string {
  if (usual === null || usual === undefined || !Number.isFinite(usual) || usual <= 0) return '–';
  if (usual < 10) {
    const d = Math.round(cur - usual);
    return d === 0 ? 'same' : `${d > 0 ? '+' : '−'}${Math.abs(d)}`;
  }
  const r = (cur - usual) / usual;
  if (Math.abs(r) < 0.05) return 'same';
  return `${r > 0 ? '+' : '−'}${Math.round(Math.abs(r) * 100)}%`;
}

/** Percentage points between two shares: "+26 pts", "same" within 2 points. */
function vsShare(cur: number | null, usual: number | null | undefined): string {
  if (cur === null || usual === null || usual === undefined || !Number.isFinite(usual)) return '–';
  const d = Math.round((cur - usual) * 100);
  if (Math.abs(d) < 2) return 'same';
  return `${d > 0 ? '+' : '−'}${Math.abs(d)} pts`;
}

/** How much of the week a scaled total covers: day 3 of 7 compares with 3/7 of a usual week. */
function weekFraction(p: WeekPanels): number {
  return !p.complete && p.days_elapsed > 0 && p.days_elapsed < 7 ? p.days_elapsed / 7 : 1;
}

/** The week in one or two plain sentences: the time, against your usual, and how much of it you chose. */
export function leadSentence(p: WeekPanels, current: boolean): string {
  if (!p.has_data) return current ? 'Nothing recorded this week yet.' : 'Nothing was recorded that week.';
  const when = current ? (p.complete ? 'this week' : 'so far this week') : 'that week';
  const b = p.baseline.headline;
  const usual = b?.engaged_ms ? b.engaged_ms * weekFraction(p) : null;
  let cmp = '';
  if (usual) {
    const diff = p.headline.engaged_ms - usual;
    cmp = Math.abs(diff) / usual < 0.1 ? ', about your usual' : `, ${min(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual`;
  }
  const first = `You spent ${min(p.headline.engaged_ms)} reading and scrolling ${when}${cmp}.`;
  const c = p.headline.chosen_share;
  const second =
    c === null ? ''
    : c >= 0.75 ? ' Most of it was something you went looking for.'
    : c >= 0.55 ? ' More of it was your choice than a feed’s.'
    : c >= 0.45 ? ' About half of it you went looking for; feeds served the rest.'
    : c >= 0.25 ? ' Feeds chose more of it than you did.'
    : ' Feeds chose most of it.';
  return first + second;
}

/** The week as a Nutrition Facts panel: one big number, rows with your usual alongside. */
/** Time by colour group, chosen and served, largest first ("not categorised" last). */
function kindTotals(rows: { category: string | null; ms: number; chosen_ms: number; served_ms: number }[]) {
  const m = new Map<GroupKey, { ms: number; ch: number; sv: number }>();
  for (const r of rows) {
    const k = groupOf(r.category === 'unknown' ? null : r.category);
    const g = m.get(k) ?? { ms: 0, ch: 0, sv: 0 };
    g.ms += r.ms;
    g.ch += r.chosen_ms;
    g.sv += r.served_ms;
    m.set(k, g);
  }
  return [...m.entries()].filter(([, g]) => g.ms > 0).sort((a, b) => (a[0] === 'unset' ? 1 : b[0] === 'unset' ? -1 : b[1].ms - a[1].ms));
}

/** The label's "What it was": one bar split by kind (solid chosen, striped served), then minutes per kind. */
function kindBlock(order: ReturnType<typeof kindTotals>): string {
  const total = order.reduce((a, [, g]) => a + g.ms, 0);
  if (total <= 0) return '';
  const part = (tag: string, k: GroupKey, v: number, how: string) => (v > 0 ? `<${tag} class="g-${k}" style="--f:${v}" title="${e(`${GROUP_NAME[k]}, ${how}: ${min(v)}`)}"></${tag}>` : '');
  const mix = order.map(([k, g]) => part('i', k, g.ch, 'you chose') + part('b', k, g.sv, 'a feed served') + part('u', k, Math.max(0, g.ms - g.ch - g.sv), 'not known which')).join('');
  const legend = order.map(([k, g]) => `<span><i class="sw g g-${k}" aria-hidden="true"></i>${e(GROUP_NAME[k])}</span><b>${e(min(g.ms))}</b>`).join('');
  return `<div class="r" style="border:0;padding-bottom:0"><span><b>What it was</b></span><span class="d">${e(min(total))}</span></div><div class="mix" role="img" aria-label="${e(order.map(([k, g]) => `${GROUP_NAME[k]} ${min(g.ms)}`).join(', '))}">${mix}</div>
<div class="how"><span><i></i>You chose</span><span><i class="st"></i>A feed served</span></div><div class="lg">${legend}</div>`;
}

export function factsLabel(p: WeekPanels): string {
  const b = p.baseline.headline;
  const f = weekFraction(p);
  const cs = p.chosen_served;
  // The same denominator as the headline's chosen share, so the two never disagree.
  const known = cs.engaged_ms.chosen + cs.engaged_ms.served + cs.engaged_ms.redirect_blocked;
  const share = (x: number) => (known ? ` <span class="of">(${pct(x / known)})</span>` : '');
  const row = (name: string, value: string, d: string, cls = '') =>
    `<div class="r${cls}"><span><b>${e(name)}</b> ${value}</span>${hasUsual ? `<span class="d">${e(d)}</span>` : ''}</div>`;
  const sub = (name: string, value: string, d: string) =>
    `<div class="r sub"><span>${e(name)} ${value}</span>${hasUsual ? `<span class="d">${e(d)}</span>` : ''}</div>`;
  const days = p.complete ? '7 of 7 days' : p.days_elapsed >= 7 ? 'Last day of the week' : `${p.days_elapsed} of 7 days so far`;
  // Without a usual (the first recorded week) there is nothing to compare with: the "vs usual" column is left out.
  const hasUsual = !!p.baseline.weeks && !!b;
  const usualNote = !p.baseline.weeks
    ? 'No usual yet: it builds over your first 4 weeks.'
    : `Your usual is your average over the ${p.baseline.building ? `${p.baseline.weeks} earlier week${p.baseline.weeks === 1 ? '' : 's'} on record` : 'previous 4 weeks'}${f < 1 ? `, scaled to day ${p.days_elapsed}` : ''}. Same means within 5%; small counts show the difference.`;
  return `<section class="facts" aria-labelledby="facts-h">
<h2 id="facts-h">Attention Facts</h2>
<p class="serv">${e(days)}<br><b>Serving size</b> <b>1 week</b></p>
<div class="cal"><span><small>Amount this serving</small>Time spent</span><span class="big">${e(min(p.headline.engaged_ms))}</span></div>
${hasUsual ? `<div class="dvh"><span>${b?.engaged_ms ? `Usual${f < 1 ? ` by day ${p.days_elapsed}` : ''}: ${e(min(b.engaged_ms * f))}, ${e(vsAmount(p.headline.engaged_ms, b.engaged_ms * f))}` : ''}</span><b>vs usual</b></div>
` : ''}${row('Chosen by you', e(min(cs.engaged_ms.chosen)) + share(cs.engaged_ms.chosen), vsShare(p.headline.chosen_share, b?.chosen_share))}
${row('Served by feeds', e(min(cs.engaged_ms.served)) + share(cs.engaged_ms.served), '')}
${sub('Feed posts seen', e(int(p.headline.impressions)), vsAmount(p.headline.impressions, b?.impressions ? b.impressions * f : null))}
${sub('Hidden by Quiet Feed', e(int(cs.impressions.blocked)), '')}
${row('Checks a day', e(n1(p.headline.checks_per_day)), vsAmount(p.headline.checks_per_day, b?.checks_per_day))}
${row('Late-night sessions', e(int(p.checking.late_night_sessions)), '', ' rule')}
${row('Read in full', p.headline.read_share === null ? '–' : `${e(pct(p.headline.read_share))} <span class="of">of articles</span>`, vsShare(p.headline.read_share, b?.read_share))}
${row('Long reads finished', e(int(p.headline.long_reads_finished)), vsAmount(p.headline.long_reads_finished, b?.long_reads_finished ? b.long_reads_finished * f : null))}
${row('Sources', e(int(p.headline.distinct_sources)), f < 1 ? '' : vsAmount(p.headline.distinct_sources, b?.distinct_sources), p.intake.by_day_kind?.length ? ' rule' : '')}
${p.intake.by_day_kind ? kindBlock(kindTotals(p.intake.by_day_kind)) : ''}
<p class="foot">${e(usualNote)}</p>
</section>`;
}

/** A column per day with a dashed line at your usual day (or this week's average before there is a usual). Drawn in HTML,
 *  not SVG: the words keep the page's type sizes at any width, and the stripes are the same stripes as every other bar. */
function dayBars(p: WeekPanels): string {
  const ms = p.intake.by_day.map((d) => d.ms);
  if (!ms.some((x) => x > 0)) return '<p class="empty">No time recorded on any day yet.</p>';
  const usualDay = p.baseline.headline?.engaged_ms ? p.baseline.headline.engaged_ms / 7 : null;
  const elapsed = ms.slice(0, Math.max(1, p.days_elapsed || 7));
  const avg = usualDay ?? (elapsed.length ? elapsed.reduce((a, x) => a + x, 0) / elapsed.length : 0);
  const max = Math.max(1, avg, ...ms);
  const frac = (v: number) => (v / max).toFixed(4);
  const cols = p.intake.by_day
    .map((d, i) => {
      const future = !p.complete && i >= p.days_elapsed;
      // Stacked by kind from the bottom: chosen solid, served striped, unknown faint, in the label's order.
      const kinds = p.intake.by_day_kind?.filter((k) => k.day === d.day);
      let stack = '';
      if (kinds?.length && d.ms > 0) {
        for (const [g, t] of kindTotals(kinds)) {
          const parts: [number, string][] = [[t.ch, 'i'], [t.sv, 'b'], [Math.max(0, t.ms - t.ch - t.sv), 'u']];
          for (const [v, tag] of parts) if (v > 0) stack += `<${tag} class="g-${g}" style="flex-grow:${Math.round(v)}"></${tag}>`;
        }
      } else if (d.ms > 0) {
        stack = '<i class="plain" style="flex-grow:1"></i>';
      }
      const tip = `${shortDay(d.day)}: ${min(d.ms)}${kinds?.length && d.ms > 0 ? ` (${kindTotals(kinds).map(([g, t]) => `${GROUP_NAME[g]} ${min(t.ms)}`).join(', ')})` : ''}`;
      return `<div class="dcol${future ? ' later' : ''}" title="${e(future ? shortDay(d.day) : tip)}">${d.ms > 0 ? `<span class="dv">${colMin(d.ms)}</span><span class="dbar" style="--h:${frac(d.ms)}">${stack}</span>` : ''}</div>`;
    })
    .join('');
  const axis = p.intake.by_day.map((d, i) => `<span${!p.complete && i >= p.days_elapsed ? ' class="later"' : ''}>${e(shortDay(d.day).split(' ')[0]!)}</span>`).join('');
  const avgLabel = usualDay ? 'your usual day' : 'this week’s average';
  const alt = `Time spent each day: ${p.intake.by_day.map((d) => `${shortDay(d.day)} ${min(d.ms)}`).join(', ')}. Dashed line: ${avgLabel}, ${min(avg)}.`;
  return `<figure class="days"><div class="plot" role="img" aria-label="${e(alt)}">${cols}${avg > 0 ? `<span class="avg" style="--h:${frac(avg)}"></span>` : ''}</div><div class="dx" aria-hidden="true">${axis}</div>
<figcaption>${avg > 0 ? `<span><span class="dash" aria-hidden="true"></span>${e(avgLabel)}, ${e(min(avg))}</span>` : ''}${p.intake.by_day_kind?.length ? '<span class="key"><i class="solid"></i>you chose <i class="st"></i>a feed served · colours as in the label</span>' : ''}</figcaption></figure>`;
}

/** Sites with a thin bar under each name, longest first. */
function sourceList(p: WeekPanels): string {
  const rows = p.range.top_domains.slice(0, 8);
  if (!rows.length) return '<p class="empty">No sites yet.</p>';
  const max = Math.max(1, ...rows.map((r) => r.ms));
  return `<ol class="sources">${rows
    .map((r) => `<li class="g-${groupOf(r.category)}"><span class="sn brk"><i class="sw g" aria-hidden="true"></i>${host(r.domain)}</span><span class="st">${e(min(r.ms))}</span>${gbar(r.ms, r.chosen_ms ?? 0, r.served_ms ?? 0, max)}</li>`)
    .join('')}</ol>`;
}

/** A target's value and where it stands: "13.7 min/day, 1 of 7 days" and on/off target, or "not enough data yet". */
export function goalStatus(t: TargetProgress): string {
  if (t.actual === null) return '<span class="nw">not enough data yet</span>';
  const UNIT: Record<string, string> = { 'min/day': 'min a day', 'checks/day': 'checks a day' };
  const value = t.unit === 'share' ? pct(t.actual) : UNIT[t.unit] ? `${e(t.unit === 'min/day' ? int(Math.round(t.actual)) : n1(t.actual))} ${UNIT[t.unit]}` : `${e(String(t.actual))} ${e(t.unit)}`;
  const days = t.days_met !== undefined ? `<span class="nw">met on ${t.days_met} of ${t.days} days</span>` : '';
  // A day-by-day goal reads as the days it was met; its count of days missed would only repeat that.
  if (days && /early/.test(t.unit)) return `${days}${t.met === true ? '<span class="met">on target</span>' : t.met === false ? '<span class="off">off target</span>' : ''}`;
  return `<span class="nw">${value}</span>${days ? `, ${days}` : ''}${t.met === true ? '<span class="met">on target</span>' : t.met === false ? '<span class="off">off target</span>' : ''}`;
}

/** A folded section: its name, one figure that sums it up, and the detail inside. */
function detail(title: string, key: string, inner: string): string {
  return `<details class="more"><summary><span class="mt">${e(title)}</span><span class="mk">${e(key)}</span></summary><div class="mb">${inner}</div></details>`;
}

function rabbitBlock(holes: RabbitHole[], tz: string): string {
  if (!holes.length) return '';
  const t = usualTrigger(holes);
  const when = (ms: number) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz });
  const rows = holes
    .slice(0, 5)
    .map((h) => {
      const others = h.path.filter((d) => d !== h.first.domain && d !== h.last.domain).length;
      const end = h.last.domain === h.first.domain ? `went through ${plural(h.path.length - 1, 'other site', 'other sites')} and came back` : `ended on <b>${e(h.last.domain)}</b>${others ? `, by way of ${plural(others, 'other site', 'other sites')}` : ''}`;
      return `<li><p>Started on <b>${e(h.first.domain)}</b>${h.first.title && h.first.title !== h.first.domain ? ` <span class="hint">${e(h.first.title.length > 80 ? `${h.first.title.slice(0, 75).trimEnd()}…` : h.first.title)}</span>` : ''}, ${end}.</p><p class="bmeta"><span>${e(when(h.start))}</span><span>${min(h.focused_ms)}</span><span>most of it on ${e(h.most.domain)} (${min(h.most.ms)})</span></p></li>`;
    })
    .join('');
  return `<section class="block"><h2>Rabbit holes</h2><p class="lede">${plural(holes.length, 'sitting', 'sittings')} of half an hour or more that wandered across sites.${t ? ` ${t.n} of them started on ${e(t.domain)}.` : ''}${holes.length > 5 ? ' The five longest are below.' : ''}</p><ul class="holes">${rows}</ul></section>`;
}

/** What the shareable picture shows: totals and kinds only. No site, account, title or post is ever in it. */
function shareData(p: WeekPanels) {
  const cs = p.chosen_served.engaged_ms;
  const known = cs.chosen + cs.served;
  return {
    range: shortRange(p),
    total: min(p.headline.engaged_ms),
    rows: [
      ['Chosen by me', known ? pct(cs.chosen / known) : '–'],
      ['Served by feeds', known ? pct(cs.served / known) : '–'],
      ['Checks a day', n1(p.headline.checks_per_day)],
      ['Long reads finished', int(p.headline.long_reads_finished)],
    ],
    kinds: kindTotals(p.intake.by_day_kind ?? []).map(([k, g]) => ({ key: k, name: GROUP_NAME[k], ms: g.ms, text: min(g.ms) })),
  };
}

async function sharePage(env: Env, settings: Settings, url: URL) {
  let ws: string;
  try {
    ws = resolveWeek(settings, url.searchParams.get('week') ?? undefined, 'last');
  } catch {
    ws = addDays(weekStartOf(Date.now(), settings.home_tz), -7);
  }
  const p = await computeWeek(env.DB, settings, ws);
  const d = shareData(p);
  // Tall enough for every kind in the key: the first row's baseline, 50 a row, then room for the name at the foot.
  const height = Math.max(1350, 964 + Math.max(0, d.kinds.length - 1) * 50 + 124);
  const alt = `Attention Facts, ${d.range}: time spent ${d.total}. ${d.rows.map(([a, b]) => `${a} ${b}`).join(', ')}. ${d.kinds.map((k) => `${k.name} ${k.text}`).join(', ')}.`;
  const body = `<div class="title"><h1>Share your week</h1></div>
${!p.complete ? `<p class="empty">That week isn’t over yet. The label is made from a whole week: come back on Monday, or <a href="/app/share">make last week’s</a>.</p>` : p.has_data ? `<p class="note">A picture with your totals and kinds of content. No sites, accounts or posts are in it, and it’s drawn on this device: nothing is uploaded.</p>
<canvas id="share-label" width="1080" height="${height}" role="img" aria-label="${e(alt)}"></canvas>
<p><button type="button" class="primary" data-share="save">Save the picture</button> <button type="button" data-share="send" hidden>Share…</button> <a class="btn" href="/app?week=${ws}">Back to the week</a></p>
<script type="application/json" id="share-json">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>` : '<p class="empty">Nothing was recorded that week, so there is no label to share.</p>'}`;
  return { title: 'Share your week', body };
}

async function weekPage(env: Env, settings: Settings, url: URL): Promise<{ title: string; body: string }> {
  let ws: string;
  try {
    ws = resolveWeek(settings, url.searchParams.get('week') ?? undefined, 'current');
  } catch {
    ws = weekStartOf(Date.now(), settings.home_tz);
  }
  const p = await computeWeek(env.DB, settings, ws);
  const stored = await getStoredSummary(env.DB, ws);
  const budget = await budgetState(env.DB, settings);
  const thisWeek = weekStartOf(Date.now(), settings.home_tz);
  const current = p.week_start === thisWeek;
  const devName = (id: string) => p.devices[id] ?? id.slice(-6);

  const intake = detail('What it was', p.intake.by_category[0] ? `mostly ${p.intake.by_category[0].category}` : '–', `<p class="lede">Time spent by category${p.complete ? '' : ' so far'}.</p>
${hbars(p.intake.by_category.map((c) => ({ label: c.category === 'unknown' ? 'Not categorised yet' : cap(c.category), value: c.ms, text: min(c.ms), group: groupOf(c.category === 'unknown' ? null : c.category) })), 'Time spent by category')}
<div class="stats">${stat('Background audio and video', min(p.intake.media_ms), 'not counted as reading')}${p.intake.by_device.slice(0, 3).map((d) => stat(devName(d.device_id), min(d.ms))).join('')}</div>
${coverageNote(p.intake.coverage, 'time spent (category)')}`);

  const checking = detail('Checking', `${n1(p.checking.checks_per_day)} a day`, `<p class="lede">A check is a feed or news visit more than ${Math.round(settings.thresholds.check_gap_ms / 60000)} minutes after the last one on that site.</p>
<div class="stats">${stat('Checks a day', n1(p.checking.checks_per_day))}${stat('Typical first check', p.checking.first_check_median_min === null ? '–' : formatClock(p.checking.first_check_median_min))}${stat('Late-night sessions', int(p.checking.late_night_sessions), `${String(settings.thresholds.late_night_start_hour).padStart(2, '0')}:00–${String(settings.thresholds.late_night_end_hour).padStart(2, '0')}:00, ${min(p.checking.late_night_ms)}`)}${stat('Longest session', min(p.checking.longest_session_ms), plural(p.checking.sessions, 'session', 'sessions'))}</div>
${dayColumns(p.checking.by_day.map((d) => ({ day: d.day, value: d.checks, text: int(d.checks) })), 'Checks per day')}
<div class="tablewrap"><table><thead><tr><th>Day</th><th class="num">Checks</th><th class="num">First check</th></tr></thead><tbody>${p.checking.by_day.map((d) => `<tr><td>${e(shortDay(d.day))}</td><td class="num">${int(d.checks)}</td><td class="num">${d.first_check_min === null ? '–' : formatClock(d.first_check_min)}</td></tr>`).join('')}</tbody></table></div>
<h3>Most-checked sites</h3>${hbars(p.checking.top_sites.map((s) => ({ label: s.domain, value: s.checks, text: int(s.checks) })), 'Checks by site')}`);

  const articleTotal = p.depth.read_ms + p.depth.partial_ms + p.depth.skim_ms;
  const depth = detail('Depth', `${pct(p.depth.read_share)} read in full`, `<p class="lede">How article time split between reading in full, partly, and skimming.</p>
${stacked([
    { label: 'Read', value: p.depth.read_ms, cls: 'k1', text: pct(p.depth.read_share) },
    { label: 'Partly read', value: p.depth.partial_ms, cls: 'k2', text: pct(articleTotal ? p.depth.partial_ms / articleTotal : null) },
    { label: 'Skimmed', value: p.depth.skim_ms, cls: 'k5', text: pct(p.depth.skim_share) },
  ], 'Article time by read state')}
<div class="stats">${stat('Article time', min(p.depth.article_ms))}${stat('Long reads finished', int(p.depth.long_reads_finished), `${int(p.depth.long_reads_opened)} opened (${settings.thresholds.long_read_words}+ words)`)}</div>
${coverageNote(p.depth.coverage, 'article time (long enough to rate)')}`);

  const focus = detail('Focus', p.focus.median_stretch_ms === null ? '–' : `${min(p.focus.median_stretch_ms)} stretches`, `<p class="lede">How attention moved between pages, and time on more than one device at once.</p>
<div class="stats">${stat('Switches per focused hour', n1(p.focus.switches_per_hour))}${stat('Typical focused stretch', p.focus.median_stretch_ms === null ? '–' : min(p.focus.median_stretch_ms))}${stat(`Stretches of ${Math.round(settings.thresholds.stretch_min_ms / 60000)} min or more`, int(p.focus.long_stretches), `of ${int(p.focus.stretch_count)}`)}${stat('Focused time', min(p.focus.focused_ms))}</div>
<h3>Overlap across devices</h3><div class="stats">${stat('Time on 2 or more devices', min(p.overlap.total_ms))}${stat('Most at once', int(p.overlap.peak_devices || 0), p.overlap.peak_devices === 1 ? 'device' : 'devices')}</div>
${p.overlap.combos.length ? hbars(p.overlap.combos.slice(0, 5).map((c) => ({ label: c.devices.map(devName).join(' + '), value: c.ms, text: min(c.ms) })), 'Overlap by device combination') : ''}
<p class="cov">Each device's own totals count in full; overlap is shown, never subtracted.</p>`);

  const cs = p.chosen_served;
  const chosen = detail('Chosen and served', `${pct(p.headline.chosen_share)} chosen`, `<p class="lede">Whether you went looking for it, or a feed put it in front of you.</p>
<h3>Feed posts (${int(cs.unique_items)} different)</h3>${stacked([
    { label: 'Chosen', value: cs.impressions.chosen, cls: 'k1', text: int(cs.impressions.chosen) },
    { label: 'Served', value: cs.impressions.served, cls: 'ks', text: int(cs.impressions.served) },
    { label: 'Hidden by Quiet Feed', value: cs.impressions.blocked, cls: 'k4', text: int(cs.impressions.blocked) },
    { label: 'Redirected', value: cs.impressions.redirect_blocked, cls: 'k3', text: int(cs.impressions.redirect_blocked) },
    { label: 'Unknown', value: cs.impressions.unknown, cls: 'k5', text: int(cs.impressions.unknown) },
  ], 'Feed posts by arrival')}
<h3>Time spent</h3>${stacked([
    { label: 'Chosen', value: cs.engaged_ms.chosen, cls: 'k1', text: min(cs.engaged_ms.chosen) },
    { label: 'Served', value: cs.engaged_ms.served, cls: 'ks', text: min(cs.engaged_ms.served) },
    { label: 'Redirected', value: cs.engaged_ms.redirect_blocked, cls: 'k3', text: min(cs.engaged_ms.redirect_blocked) },
    { label: 'Unknown', value: cs.engaged_ms.unknown, cls: 'k5', text: min(cs.engaged_ms.unknown) },
  ], 'Time spent by arrival')}
${cs.blocked_by.length ? `<h3>Hidden by Quiet Feed</h3>${hbars(cs.blocked_by.slice(0, 8).map((x) => ({ label: `${x.kind} (${x.filter})`, value: x.items, text: int(x.items) })), 'Hidden posts by kind and filter')}` : ''}
${coverageNote(cs.coverage_time, 'time spent (chosen or served)')}`);

  const range = detail('Range', `top 3 sites ${pct(p.range.top3_domain_share)}`, `<p class="lede">How many sources, and how concentrated.</p>
<div class="stats">${stat('Sites', int(p.range.distinct_domains))}${stat('Top 3 sites', pct(p.range.top3_domain_share), 'of time spent')}${stat('Accounts in feeds', int(p.range.distinct_accounts))}${stat('Top 3 accounts', pct(p.range.top3_account_share), 'of feed posts')}</div>
${p.range.top_accounts.length ? `<h3>Accounts in your feeds</h3>${hbars(p.range.top_accounts.slice(0, 8).map((a) => ({ label: a.account, value: a.impressions, text: int(a.impressions) })), 'Top accounts by posts')}` : ''}`);

  const quality = detail('Source quality', p.quality.mean === null ? 'not rated' : p.quality.mean.toFixed(2), `<p class="lede">Average rating of news you visited (0–1, from your lists or labels).</p>
<div class="stats">${stat('Mean rating', p.quality.mean === null ? '–' : p.quality.mean.toFixed(2))}${stat('News visits', int(p.quality.news_visits))}${stat('Rated', int(p.quality.rated))}</div>
${coverageNote(p.quality.coverage, 'news visits (rated)')}`);

  const fresh = detail('Freshness', p.freshness.within_48h_share === null ? 'no dates' : `${pct(p.freshness.within_48h_share)} from the last 2 days`, `<p class="lede">When the articles you read were published.</p>
<div class="stats">${stat('Within 48 h', pct(p.freshness.within_48h_share), plural(p.freshness.within_48h, 'article', 'articles'))}${stat('Over a year old', pct(p.freshness.older_share), plural(p.freshness.older_than_year, 'article', 'articles'))}</div>
${coverageNote(p.freshness.coverage, 'article visits (publish date)')}`);

  const g = p.goals;
  const targets = shownTargets(p);
  const goals = `<section class="block"><h2>Your goals</h2>
${targets.length ? `<ul class="goals">${targets.map((t) => `<li class="goal"><div>${host(t.label)}${t.note ? `<div class="cov">${e(t.note)}</div>` : ''}</div><div class="gs">${goalStatus(t)}</div></li>`).join('')}</ul>` : '<p class="empty">No goals yet. <a href="/app/goals">Set one</a></p>'}
${detail('Valued and low-value sources', `${min(g.valued_ms)} valued`, `${stacked([
    { label: 'Valued', value: g.valued_ms, cls: 'k1', text: min(g.valued_ms) },
    { label: 'Low value', value: g.low_ms, cls: 'k2', text: min(g.low_ms) },
    { label: 'Not tagged', value: Math.max(0, g.untagged_ms), cls: 'k5', text: min(Math.max(0, g.untagged_ms)) },
  ], 'Time spent by your source tags')}
${g.topics.length ? `<h3>Topics</h3><div class="tablewrap"><table class="cards"><thead><tr><th>Topic</th><th>Intention</th><th class="num">Time</th><th class="num">Feed posts</th><th class="num">Usual</th></tr></thead><tbody>${g.topics.map((t) => `<tr><td>${e(t.topic)}${t.neglected ? ' <span class="pill alert">little this week</span>' : ''}</td><td>${t.intention === 'more' ? 'more of' : 'less of'}</td><td class="num" data-label="Time">${min(t.ms)}</td><td class="num" data-label="Feed posts">${int(t.items)}</td><td class="num" data-label="Usual">${t.baseline_ms === null ? '–' : min(t.baseline_ms)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="cov">Add “more of” and “less of” topics on the <a href="/app/goals">Goals page</a>.</p>'}
${coverageNote(p.labels, 'pages and feed posts (topic labels)')}`)}
<p class="cov"><a class="tap" href="/app/goals">Edit goals</a></p></section>`;

  const letter = stored?.narrative
    ? `<div class="letter"><p>${keepDurations(stored.narrative)}</p>${stored.question ? `<p class="q"><span>A question for the week</span>${e(stored.question)}</p>` : ''}</div>`
    : stored?.narrative_note
      ? `<p class="cov">${e(stored.narrative_note)}</p>`
      : '';
  // Asked about finished weeks; this week's page points at last week until it has been answered.
  const picks = await worthPicks(env.DB, settings, current ? addDays(ws, -7) : ws);
  const open = picks.filter((x) => x.worth === null).length;
  const worth = current ? '' : worthBlock(picks, ws);
  const ask = current && open ? `<p class="ask"><a href="/app?week=${addDays(ws, -7)}#worth">Was last week worth it?</a> ${plural(open, 'quick question', 'quick questions')}.</p>` : '';
  const heading = current ? 'This week' : ws === addDays(thisWeek, -7) ? 'Last week' : 'Week of';
  const nav = `<div class="title weektitle"><h1>${heading}</h1><nav class="when" aria-label="Weeks"><a href="/app?week=${addDays(ws, -7)}" aria-label="Previous week">‹</a><span>${e(shortRange(p))}</span>${ws < thisWeek ? `<a href="/app?week=${addDays(ws, 7)}" aria-label="Next week">›</a>` : ''}</nav>${ws < thisWeek ? '<a class="btn small back" href="/app">Back to this week</a>' : ''}</div>`;
  const notices = `${p.baseline.building && p.has_data ? `<p class="banner">${e(baselineSentence(p))}</p>` : ''}${budget.reached ? `<p class="banner">The monthly AI budget ($${budget.cap.toFixed(2)}) is used up: labelling is paused until next month. Categories and topics will be partial.</p>` : ''}`;
  const body = `${nav}${notices}
<div class="report">
<div class="lead-col"><p class="lead">${keepDurations(leadSentence(p, current))}</p>${!p.has_data && current ? '<p class="letter">Once a paired browser or phone sends something, this page fills in. <a href="/app/devices">Pair a device</a></p>' : letter}${ask}</div>
<div class="facts-col">${factsLabel(p)}${p.has_data && p.complete ? `<p class="cov"><a class="tap" href="/app/share?week=${ws}">Make a picture to share</a></p>` : ''}</div>
<div class="rest-col">
${worth}<section class="block"><h2>Day by day</h2>${dayBars(p)}</section>
<section class="block"><h2>Where the time went</h2>${sourceList(p)}</section>
${rabbitBlock(await rabbitHoles(env.DB, settings, ws), settings.home_tz)}
${goals}
${p.has_data ? `<section class="block"><h2>More detail</h2>${chosen}${checking}${depth}${focus}${range}${intake}${p.quality.mean === null ? '' : quality}${p.freshness.within_48h_share === null ? '' : fresh}</section>` : ''}
</div></div>`;
  return { title: 'Week', body };
}

/** A bar for one row, as wide as its time on one scale for the page: solid for chosen, striped for served, faint for unknown. */
function gbar(ms: number, chosen: number, served: number, maxMs: number): string {
  const w = maxMs > 0 ? (ms / maxMs) * 100 : 0;
  const part = (x: number) => (ms > 0 ? ((x / ms) * w).toFixed(2) : '0');
  const unknown = Math.max(0, ms - chosen - served);
  const seg = (tag: string, x: number) => (x > 0 ? `<${tag} style="width:${part(x)}%"></${tag}>` : '');
  const tip = [chosen > 0 ? `you chose ${min(chosen)}` : '', served > 0 ? `a feed served ${min(served)}` : '', unknown > 0 ? `not known which ${min(unknown)}` : ''].filter(Boolean).join(', ');
  return `<span class="gbar" aria-hidden="true" title="${e(tip)}">${seg('i', chosen)}${seg('b', served)}${seg('u', unknown)}</span>`;
}

/** "+22 min", "−31 min", "same" (within 2 min or 10%), "New", or "–" with no usual yet. */
function vsUsual(ms: number, usual: number | null, isNew: boolean): string {
  if (isNew) return '<span class="new">New</span>';
  if (usual === null) return '<span class="flat">–</span>';
  const d = ms - usual;
  if (Math.abs(d) < Math.max(120_000, usual * 0.1)) return '<span class="flat">same</span>';
  return `${d > 0 ? '+' : '−'}${min(Math.abs(d))}`;
}

async function sourcesPage(env: Env, settings: Settings, url: URL) {
  const tz = settings.home_tz;
  const now = Date.now();
  let ws: string;
  try {
    ws = resolveWeek(settings, url.searchParams.get('week') ?? undefined, 'current');
  } catch {
    ws = weekStartOf(now, tz);
  }
  const span = url.searchParams.get('span') === '4w' ? 4 : 1;
  const earnRows = (await whoEarns(env.DB, now - 28 * 86_400_000, now))
    .map((x) => {
      const pf = x.account ? x.source.slice(0, x.source.indexOf(':')) : '';
      const nameOf = x.account ? x.source.slice(pf.length + 1) : x.source;
      return `<tr><td class="brk">${x.account ? `${e(pf === 'x' || pf === 'instagram' ? `@${nameOf.replace(/^@/, '')}` : nameOf)} <span class="hint">${e(SOURCE_PLATFORM_NAMES[pf] ?? pf)}</span>` : host(nameOf)}</td><td class="num">${x.yes} of ${x.yes + x.no}</td><td class="num">${x.ms ? spent(x.ms) : '–'}</td></tr>`;
    })
    .join('');
  const thisWeek = weekStartOf(now, tz);
  const wb = weekBounds(ws, tz);
  const from = weekBounds(addDays(ws, -7 * (span - 1)), tz).start;
  const priorFrom = weekBounds(addDays(ws, -7 * (span - 1) - 28), tz).start;
  // Weeks with records before the window, up to four: a usual needs at least one. A first week that began part-way
  // through counts as a week, as it does on the Week page: its time is in the total, so leaving it out of the
  // count made the usual too high.
  const first = await env.DB.prepare('SELECT min(started_at) AS t FROM visit').first<{ t: number | null }>();
  const priorWeeks = first?.t ? Math.max(0, Math.min(4, Math.ceil((from - first.t) / (7 * 86_400_000)))) : 0;
  // A week in progress is compared with the same share of a usual week.
  const elapsed = now >= wb.end ? 1 : Math.max(0, Math.min(1, (now - wb.start) / (wb.end - wb.start)));
  const weeksShown = span - 1 + elapsed;
  const usualOf = (prior: number) => (priorWeeks > 0 && weeksShown > 0 ? (prior / priorWeeks) * weeksShown : null);

  const { results: rows } = await env.DB
    .prepare(
      `SELECT v.domain,
         sum(CASE WHEN v.started_at >= ?2 THEN v.engaged_ms ELSE 0 END) AS ms,
         sum(CASE WHEN v.started_at >= ?2 AND v.arrival = 'chosen' THEN v.engaged_ms ELSE 0 END) AS ch,
         sum(CASE WHEN v.started_at >= ?2 AND v.arrival IN ('served', 'redirect_blocked') THEN v.engaged_ms ELSE 0 END) AS sv,
         sum(CASE WHEN v.started_at < ?2 THEN v.engaged_ms ELSE 0 END) AS prior,
         l.category, l.category_origin, l.valued
       FROM visit v LEFT JOIN label l ON l.target_type = 'domain' AND l.target = v.domain
       WHERE v.started_at >= ?1 AND v.started_at < ?3 GROUP BY v.domain HAVING ms > 0 ORDER BY ms DESC LIMIT 100`
    )
    .bind(priorFrom, from, wb.end)
    .all<{ domain: string; ms: number; ch: number; sv: number; prior: number; category: string | null; category_origin: string | null; valued: number | null }>();
  const { results: accounts } = await env.DB
    .prepare(
      `SELECT i.platform, i.author, count(*) AS items, sum(i.dwell_ms) AS dwell,
         sum(CASE WHEN i.arrival = 'chosen' THEN 1 ELSE 0 END) AS ch, sum(CASE WHEN i.arrival = 'served' THEN 1 ELSE 0 END) AS sv, l.valued
       FROM item i LEFT JOIN label l ON l.target_type = 'account' AND l.target = i.platform || ':' || i.author
       WHERE i.first_seen_at >= ?1 AND i.first_seen_at < ?2 AND i.author IS NOT NULL AND i.blocked_by IS NULL
         AND i.platform NOT IN (${NON_SOURCE_PLATFORMS.map((p) => `'${p}'`).join(',')})
       GROUP BY i.platform, i.author ORDER BY dwell DESC LIMIT 60`
    )
    .bind(from, wb.end)
    .all<{ platform: string; author: string; items: number; dwell: number; ch: number; sv: number; valued: number | null }>();

  const sites = rows.map((r) => {
    const auto = r.category_origin === 'user' ? null : (r.category ?? ruleFor(settings, r.domain)?.category ?? null);
    const category = r.category_origin === 'user' ? r.category : auto;
    const usual = usualOf(r.prior);
    return { ...r, auto, category, group: groupOf(category), usual, isNew: priorWeeks > 0 && r.prior === 0 };
  });
  const total = sites.reduce((a, s) => a + s.ms, 0);
  const maxMs = Math.max(0, ...sites.map((s) => s.ms));
  const top3 = sites.length > 4 ? 3 : 0;

  const catSelect = (s: (typeof sites)[number]) => {
    const user = s.category_origin === 'user';
    const first = s.auto ? `${cap(s.auto)} (auto)` : user ? 'Automatic' : 'Choose';
    return `<select class="inline${!user && !s.auto ? ' unset' : ''}" data-action="category" data-auto="${e(s.auto ?? '')}" data-type="domain" data-target="${e(s.domain)}" aria-label="Category for ${e(s.domain)}"><option value="">${e(first)}</option>${CATEGORIES.map((c) => `<option value="${c}"${user && s.category === c ? ' selected' : ''}>${cap(c)}</option>`).join('')}</select>`;
  };
  const tagSelect = (type: 'domain' | 'account', target: string, valued: number | null, name: string) =>
    `<select class="inline${valued === null ? ' unset' : ''}" data-action="tagsel" data-type="${type}" data-target="${e(target)}" aria-label="Your tag for ${e(name)}"><option value="">Tag</option><option value="true"${valued === 1 ? ' selected' : ''}>Valued</option><option value="false"${valued === 0 ? ' selected' : ''}>Low value</option></select>`;
  const chose = (ch: number, sv: number) => (ch + sv > 0 ? pct(ch / (ch + sv)) : '<span class="flat">–</span>');

  const siteRows = sites
    .map((s, i) => `<tr class="g-${s.group}${i === top3 - 1 ? ' top3' : ''}" data-domain="${e(s.domain)}"><td class="site">${e(s.domain).replace(/\./g, '.<wbr>')}</td><td class="time">${s.ms < 30_000 ? '&lt;1 min' : min(s.ms)}</td><td class="gcol">${gbar(s.ms, s.ch, s.sv, maxMs)}</td><td class="vs" data-label="vs usual">${vsUsual(s.ms, s.usual, s.isNew)}</td><td class="ch" data-label="You chose">${chose(s.ch, s.sv)}</td><td class="cat"><i class="sw g" aria-hidden="true"></i>${catSelect(s)}</td><td class="tag">${tagSelect('domain', s.domain, s.valued, s.domain)}</td></tr>`)
    .join('');
  const accMax = Math.max(0, ...accounts.map((a) => a.dwell));
  const accRows = accounts
    .map((a) => {
      const id = `${a.platform}:${a.author}`;
      const shown = a.platform === 'hn' ? a.author : `@${a.author}`;
      const group = groupOf(ruleFor(settings, a.platform === 'hn' ? 'news.ycombinator.com' : `${a.platform}.com`)?.category ?? 'social');
      const share = a.items > 0 ? a.dwell * (a.ch / a.items) : 0;
      const served = a.items > 0 ? a.dwell * (a.sv / a.items) : 0;
      return `<tr class="g-${group}"><td class="site">${e(shown).replace(/([._])/g, '$1<wbr>')}<small>${e(SOURCE_PLATFORM_NAMES[a.platform] ?? a.platform)}</small></td><td class="time">${min(a.dwell)}</td><td class="gcol">${gbar(a.dwell, share, served, accMax)}</td><td class="vs" data-label="Posts seen">${int(a.items)}</td><td class="ch" data-label="You chose">${chose(a.ch, a.sv)}</td><td class="cat"></td><td class="tag">${tagSelect('account', id, a.valued, shown)}</td></tr>`;
    })
    .join('');

  const order = kindTotals(sites.map((x) => ({ category: x.category, ms: x.ms, chosen_ms: x.ch, served_ms: x.sv })));
  const withUsual = sites.filter((s) => s.usual !== null && !s.isNew).map((s) => ({ s, d: s.ms - (s.usual ?? 0) }));
  const rise = withUsual.filter((x) => x.d >= 120_000).sort((a, b) => b.d - a.d)[0];
  const drop = withUsual.filter((x) => x.d <= -120_000).sort((a, b) => a.d - b.d)[0];
  const unset = sites.filter((s) => s.group === 'unset').length;
  const when = e(dayRange(addDays(ws, -7 * (span - 1)), addDays(ws, 6)));
  const facts = `<aside class="facts" aria-label="Source facts"><h2>Source Facts</h2>
<p class="serv"><b>${span === 4 ? '4 weeks to' : 'Week of'}</b><b>${when}</b></p>
<div class="cal"><span>Sites</span><span class="big">${int(sites.length)}</span></div>
${priorWeeks > 0 ? `<div class="r"><span><b>New</b> ${span === 4 ? 'in these weeks' : 'this week'}</span><span class="d">${int(sites.filter((s) => s.isNew).length)}</span></div>` : ''}
${rise ? `<div class="r"><span><b>Biggest rise</b> ${e(rise.s.domain)}</span><span class="d">+${min(rise.d)}</span></div>` : ''}
${drop ? `<div class="r"><span><b>Biggest drop</b> ${e(drop.s.domain)}</span><span class="d">−${min(-drop.d)}</span></div>` : ''}
${kindBlock(order)}
<div class="r"><span><b>No category</b> yet</span><span class="d">${plural(unset, 'site', 'sites')}</span></div>
<p class="foot">${priorWeeks > 0 ? `Usual is your average over the ${priorWeeks === 1 ? 'week' : `${priorWeeks} weeks`} before${span === 4 ? ' these' : ' this one'}${elapsed < 1 ? ', for the same share of a week' : ''}. ` : 'Comparisons start once there is a week before this one. '}“You chose” is time you went looking for: typed, a bookmark, a search, a link from something you were reading, or your Following feed. The rest a feed put in front of you.</p></aside>`;

  const q = (w: string, sp = span) => `/app/sources?week=${w}${sp === 4 ? '&amp;span=4w' : ''}`;
  const body = `<div class="title"><h1>Sources</h1><div class="when"><a href="${q(addDays(ws, -7))}" aria-label="Previous week">‹</a><span>${when}</span>${ws < thisWeek ? `<a href="${q(addDays(ws, 7))}" aria-label="Next week">›</a>` : ''}</div></div>
<div class="subbar"><span>In order of time spent, like ingredients by weight</span><span class="seg" role="group" aria-label="How much time"><a class="segl" href="${q(ws, 1)}"${span === 1 ? ' aria-current="page"' : ''}>This week</a><a class="segl" href="${q(ws, 4)}"${span === 4 ? ' aria-current="page"' : ''}>4 weeks</a></span></div>
<div class="srcpage"><section>
${sites.length ? `<div class="tablewrap"><table class="src cards"><colgroup><col><col class="time"><col class="gcol"><col class="vs"><col class="ch"><col class="cat"><col class="tag"></colgroup>
<thead><tr><th>Site</th><th class="r">Time</th><th class="gcol">Chosen <span class="hint">/</span> served</th><th class="r">vs usual</th><th class="r ch">You chose</th><th class="cat">Category</th><th>Your tag</th></tr></thead>
<tbody>${siteRows}</tbody></table></div>
<p class="src-foot">${top3 ? `The heavy rule marks your top three: ${pct(sites.slice(0, 3).reduce((a, s) => a + s.ms, 0) / total)} of the time. ` : ''}Change a category or a tag right in the row; it saves as you choose.</p>`
    : `<p class="empty">Nothing recorded ${span === 4 ? 'in these four weeks' : 'this week'} yet. Suspiciously clean. Is a device <a href="/app/devices">paired</a>?</p>`}
<h2 class="acc">Accounts in your feeds</h2>
${accounts.length ? `<div class="tablewrap"><table class="src cards"><colgroup><col><col class="time"><col class="gcol"><col class="vs"><col class="ch"><col class="cat"><col class="tag"></colgroup>
<thead><tr><th>Account</th><th class="r">Time</th><th class="gcol">Chosen <span class="hint">/</span> served</th><th class="r">Posts seen</th><th class="r ch">You chose</th><th></th><th>Your tag</th></tr></thead>
<tbody>${accRows}</tbody></table></div>` : '<p class="empty">No feed posts seen yet.</p>'}
<h2 class="acc" id="earns">Who earns your time</h2>
${earnRows ? `<p class="note">From your “worth it” answers: the least worth it first, with the last four weeks’ time.</p><div class="tablewrap"><table class="earns"><thead><tr><th>Source</th><th class="r">Worth it</th><th class="r">Time</th></tr></thead><tbody>${earnRows}</tbody></table></div>` : '<p class="empty">Fills in once you have answered “Was it worth it?” at least twice for the same site or account.</p>'}
</section>${facts}</div>`;
  return { title: 'Sources', body };
}

/** The six kinds of goal, each written as a sentence with its blanks: the default it starts with when added. */
const GOAL_KINDS = [
  { kind: 'category_minutes_per_day', name: 'Time a day on a kind of thing', def: { op: '<=', value: 30, category: 'news' } },
  { kind: 'domain_minutes_per_day', name: 'Time a day on one site', def: { op: '<=', value: 30, domain: '' } },
  { kind: 'chosen_share', name: 'How much of my time I chose', def: { op: '>=', value: 0.6 } },
  { kind: 'long_reads_per_week', name: 'Long reads finished a week', def: { op: '>=', value: 3 } },
  { kind: 'checks_per_day', name: 'Checks a day', def: { op: '<=', value: 20 } },
  { kind: 'no_feeds_before', name: 'No feeds before a time of day', def: { hour: 10 } },
] as const;

/** One goal as a sentence you can change in place: its blanks are real controls, and it saves as you change them. */
function goalRow(t: Partial<Target> & { id: string; kind: Target['kind'] }, status: string): string {
  const op = (v: string | undefined) => `<select class="inline" data-f="op" aria-label="At most or at least"><option value="<="${v === '<=' ? ' selected' : ''}>At most</option><option value=">="${v === '>=' ? ' selected' : ''}>At least</option></select>`;
  const num = (v: number | undefined, label: string, w = '4.25rem') => `<input type="number" inputmode="numeric" min="0" step="1" data-f="value" value="${v ?? ''}" aria-label="${e(label)}" style="width:${w}">`;
  const x = t as Record<string, unknown>;
  let sentence = '';
  switch (t.kind) {
    case 'category_minutes_per_day':
      sentence = `${op(t.op)} ${num(x.value as number, 'Minutes a day')} minutes a day on <select class="inline" data-f="category" aria-label="Kind of thing">${CATEGORIES.map((c) => `<option value="${c}"${c === x.category ? ' selected' : ''}>${c}</option>`).join('')}</select>`;
      break;
    case 'domain_minutes_per_day':
      sentence = `${op(t.op)} ${num(x.value as number, 'Minutes a day')} minutes a day on <input type="text" data-f="domain" value="${e(String(x.domain ?? ''))}" placeholder="a site" aria-label="Site" enterkeyhint="done" autocapitalize="none" autocorrect="off" spellcheck="false" class="site">`;
      break;
    case 'chosen_share':
      sentence = `${op(t.op)} ${num(x.value === undefined ? undefined : Math.round((x.value as number) * 100), 'Percent chosen')}% of my time chosen, not served by a feed`;
      break;
    case 'long_reads_per_week':
      sentence = `${op(t.op)} ${num(x.value as number, 'Long reads a week')} long reads finished a week`;
      break;
    case 'checks_per_day':
      sentence = `${op(t.op)} ${num(x.value as number, 'Checks a day')} checks of feeds and news a day`;
      break;
    case 'no_feeds_before':
      sentence = `No feeds before <select class="inline" data-f="hour" aria-label="Time of day">${Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === x.hour ? ' selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('')}</select>`;
      break;
  }
  return `<li class="goalrow field" data-goal="${e(t.id)}" data-kind="${t.kind}"><p class="sentence">${sentence}</p><div class="gs">${status}</div><button type="button" class="x" data-action="goal-del" aria-label="Remove this goal">×</button></li>`;
}

/** One experiment: what was tried, and a typical day before against a typical day during it. */
function experimentCard(x: ExperimentResult): string {
  const state = x.state === 'planned' ? 'Not started yet' : x.state === 'done' ? 'Finished' : `Day ${Math.min(7, x.days + 1)} of 7`;
  const when = dayRange(x.start_day, addDays(x.start_day, 6));
  const rows: [string, (s: NonNullable<ExperimentResult['during']>) => string][] = [
    ['Time spent', (s) => min(s.minutes)],
    ['Served by feeds', (s) => min(s.served)],
    ['Checks', (s) => n1(s.checks)],
    ...(x.site ? [[x.site, (s) => min(s.site ?? 0)] as [string, (s: NonNullable<ExperimentResult['during']>) => string]] : []),
  ];
  const table = x.during
    ? `<table class="exp"><thead><tr><th>A typical day</th><th class="num">Week before</th><th class="num">${x.state === 'done' ? 'That week' : 'So far'}</th></tr></thead><tbody>${rows.map(([name, f]) => `<tr><td class="brk">${e(name)}</td><td class="num">${x.before ? f(x.before) : '–'}</td><td class="num"><b>${f(x.during!)}</b></td></tr>`).join('')}</tbody></table>${x.before ? '' : '<p class="cov">Nothing was recorded for a full week before it, so there is nothing to compare with.</p>'}`
    : `<p class="cov">${x.state === 'planned' ? 'The comparison starts after its first full day.' : 'The comparison appears tomorrow, after its first full day.'}</p>`;
  return `<li class="field"><div class="exph"><b>${e(x.name)}</b><span class="hint">${e(when)} · ${state}</span><button type="button" class="text small danger" data-exp-del="${e(x.id)}">Remove</button></div>${table}</li>`;
}

function goalsPage(settings: Settings, p: WeekPanels | null, tried: ExperimentResult[]) {
  const progress = new Map((p ? shownTargets(p) : []).map((t) => [t.id, t]));
  const rows = settings.goals.targets.map((t) => goalRow(t, progress.has(t.id) ? goalStatus(progress.get(t.id)!) : '<span class="nw">from next week</span>')).join('');
  const starts = startRange(settings);
  const templates = GOAL_KINDS.map((k) => `<template id="goal-${k.kind}">${goalRow({ id: '', kind: k.kind, ...k.def } as never, '<span class="nw">shown once there is data</span>')}</template>`).join('');
  const topicChips = (group: string, chosen: string[]) => `<div class="field"><div class="chipset" role="group" aria-label="${group === 'goals.more_of' ? 'More of' : 'Less of'}">${settings.topics.map((t) => `<label class="chip"><input type="checkbox" data-group="${group}" value="${e(t)}"${chosen.includes(t) ? ' checked' : ''}><span>${e(t)}</span></label>`).join('')}</div><input type="hidden" data-path="${group}" data-type="checks"></div>`;
  const body = `<h1>Goals</h1><div class="settings goals-page" data-autosave>
<section class="sset field"><h2>Targets</h2>
<p class="note">Each one is checked against this week as it goes. Change a number or a word and it saves.</p>
<ul class="goallist">${rows}</ul>
<p class="add goal-add"><select class="inline" aria-label="Kind of goal to add">${GOAL_KINDS.map((k) => `<option value="${k.kind}">${e(k.name)}</option>`).join('')}</select><button type="button" data-action="goal-add">Add a goal</button></p>${templates}
</section>
<section class="sset"><h2>More of</h2><p class="note">Topics you want more of. The week's letter and the Week page say how they did.</p>${topicChips('goals.more_of', settings.goals.more_of)}</section>
<section class="sset"><h2>Less of</h2><p class="note">Topics you want less of.</p>${topicChips('goals.less_of', settings.goals.less_of)}<p class="note">Topics come from the list in <a href="/app/settings">Settings</a>, under Advanced.</p></section>
</div>
<section class="sset" id="experiments"><h2>Experiments</h2><p class="note">Try one change for a week, then see the week before next to it. Nothing is blocked; it only measures.</p>
<form data-exp class="expform"><label>For a week, I’ll<input type="text" name="name" maxlength="140" required placeholder="keep my phone out of the bedroom" enterkeyhint="done"></label><label>Starting<input type="date" name="start_day" required min="${starts.min}" max="${starts.max}" value="${addDays(localDay(Date.now(), settings.home_tz), 1)}"></label><label>Also watch one site <span class="hint">optional</span><input type="text" name="site" maxlength="300" placeholder="example.com" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done"></label><button type="submit">Start</button></form>
${tried.length ? `<ul class="exps">${tried.map(experimentCard).join('')}</ul>` : ''}</section>
<script type="application/json" id="settings-json">${JSON.stringify(settings).replace(/</g, '\\u003c')}</script>`;
  return { title: 'Goals', body };
}

async function devicesPage(env: Env, settings: Settings, email: string) {
  const tz = settings.home_tz;
  const tokens = await listMachineTokens(env);
  const { results: devices } = await env.DB
    .prepare('SELECT device_id, token_id, source, collector_version, tz, first_seen_at, last_seen_at FROM device ORDER BY last_seen_at DESC')
    .all<{ device_id: string; token_id: string | null; source: string | null; collector_version: string; tz: string; first_seen_at: number; last_seen_at: number }>();
  let grants: { id: string; clientId: string; createdAt: number; scope: string[]; name: string }[] = [];
  try {
    const list = await env.OAUTH_PROVIDER.listUserGrants(email);
    grants = await Promise.all(
      list.items.map(async (g) => ({ id: g.id, clientId: g.clientId, createdAt: g.createdAt, scope: g.scope, name: (await env.OAUTH_PROVIDER.lookupClient(g.clientId))?.clientName ?? g.clientId }))
    );
  } catch {
    grants = [];
  }
  const tokenName = new Map(tokens.map((t) => [t.id, t.reported_name && t.reported_name !== t.name ? `${t.name} (${t.reported_name})` : t.name]));
  const tokTable = (list: typeof tokens) =>
    list.length
      ? `<div class="tablewrap"><table class="cards"><thead><tr><th>Name</th><th>Created</th><th>Last used</th><th><span class="sr">Revoke</span></th></tr></thead><tbody>${list.map((t) => `<tr><td class="brk">${e(t.name)}${t.reported_name && t.reported_name !== t.name ? ` <span class="hint">(reports “${e(t.reported_name)}”)</span>` : ''}</td><td data-label="Created">${dateTime(t.created_at, tz)}</td><td data-label="Last used">${t.last_used_at ? dateTime(t.last_used_at, tz) : 'never'}</td><td class="num">${t.revoked_at ? `revoked ${dateTime(t.revoked_at, tz)}` : `<button class="text small danger" data-action="revoke-token" data-id="${e(t.id)}" data-label="Press again to revoke: the device stops syncing">Revoke</button>`}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="empty">None in use. A device gets one when you pair it.</p>';
  const SOURCE_NAME: Record<string, string> = { extension: 'Browser extension', 'quietfeed-android': 'Quiet Feed on Android' };
  const body = `<h1>Devices and access</h1><p class="lede">Devices hold send-only tokens: they can upload records and read settings, never your data. Apps that read (Claude, via MCP) sign in with OAuth.</p>
<div class="grid">
<section class="card"><h2>Pair a device</h2><label for="pair-name">Device name</label><input id="pair-name" type="text" maxlength="80" placeholder="e.g. Pixel, Brave desktop" autocomplete="off">
<p><button class="primary" data-action="pair-here">Pair this browser</button> <button data-action="pair">Code for another device</button></p><div id="pair-out" hidden><p class="code" aria-live="polite"></p><p class="exp hint"></p><p class="hint how"></p></div><div id="rr-pair-offer" hidden></div></section>
<section class="card"><h2>For a script</h2><details class="inner"><summary>Make a send-only token</summary><p class="note">For something you run yourself that sends records, like a script. It can't read anything.</p><label for="token-name">Name</label><input id="token-name" type="text" maxlength="80" autocomplete="off">
<p><button data-action="token">Create token</button></p><div id="token-out" hidden><p class="hint">Shown once. Copy it now.</p><p><code style="word-break:break-all"></code></p></div></details></section>
<section class="card wide"><h2>Devices</h2><div class="tablewrap"><table class="cards"><thead><tr><th>Device</th><th>Source</th><th>Collector</th><th>Time zone</th><th>Last sync</th></tr></thead><tbody>
${devices.map((d) => `<tr><td class="brk">${e((d.token_id && tokenName.get(d.token_id)) || d.device_id.slice(-8))}</td><td>${e((d.source && SOURCE_NAME[d.source]) || d.source || '–')}</td><td class="brk" data-label="Collector">${e(d.collector_version)}</td><td class="brk">${e(d.tz)}</td><td data-label="Last sync">${dateTime(d.last_seen_at, tz)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No device has synced yet.</td></tr>'}
</tbody></table></div></section>
<section class="card wide"><h2>Tokens</h2>${tokTable(tokens.filter((t) => !t.revoked_at && t.last_used_at))}
${tokens.some((t) => !t.revoked_at && !t.last_used_at) ? `<details class="inner"><summary>Never used (${int(tokens.filter((t) => !t.revoked_at && !t.last_used_at).length)})</summary>${tokTable(tokens.filter((t) => !t.revoked_at && !t.last_used_at))}</details>` : ''}
${tokens.some((t) => t.revoked_at) ? `<details class="inner"><summary>Revoked (${int(tokens.filter((t) => t.revoked_at).length)})</summary>${tokTable(tokens.filter((t) => t.revoked_at))}</details>` : ''}</section>
<section class="card wide"><h2>Connected apps (OAuth)</h2><p class="note">Full read access. A connection unused for 30 days lapses on its own.</p><div class="tablewrap"><table class="cards"><thead><tr><th>App</th><th>Connected</th><th>Scope</th><th><span class="sr">Disconnect</span></th></tr></thead><tbody>
${grants.map((g) => `<tr><td class="brk">${e(g.name)}</td><td data-label="Connected">${dateTime(g.createdAt * 1000, tz)}</td><td class="brk" data-label="Scope">${e(g.scope.join(' '))}</td><td class="num"><button class="text small danger" data-action="revoke-grant" data-id="${e(g.id)}" data-label="Press again to disconnect: it will have to sign in again">Disconnect</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No apps connected. Add <code>/mcp</code> on this server as a connector in Claude.</td></tr>'}
</tbody></table></div></section></div>`;
  return { title: 'Devices', body };
}

/** A 24-hour clock select, saving the hour as a number. */
function hourSelect(path: string, value: number, label: string, upTo = 23): string {
  const opts = Array.from({ length: upTo + 1 }, (_, h) => `<option value="${h}"${h === value ? ' selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
  return `<select class="inline" data-path="${path}" data-type="num" aria-label="${e(label)}">${opts}</select>`;
}

/** One Advanced row: what it is, the control in human units, and its default as a button that puts it back. */
function advNum(path: string, label: string, value: number, def: number, unit: string, scale = 1, hint = ''): string {
  const shown = (x: number) => +(x / scale).toFixed(scale === 1 ? 0 : 2);
  const id = `f-${path.replace(/\./g, '-')}`;
  return `<div class="frow field"><label for="${id}">${e(label)}${hint ? `<span class="hint">${e(hint)}</span>` : ''}</label><span class="unit"><input id="${id}" type="number" inputmode="decimal" step="any" data-path="${path}" data-type="num" data-scale="${scale}" value="${shown(value)}"><span>${e(unit)}</span></span><button type="button" class="text small" data-action="reset" data-for="${id}" data-def="${shown(def)}"${shown(value) === shown(def) ? ' hidden' : ''}>Default: ${int(shown(def))}${unit === '%' ? '' : ' '}${e(unit)}</button></div>`;
}

/** An editable list of words or sites: each one with a remove button, and a field to add another. */
function listEditor(path: string, items: string[], label: string, placeholder: string, kind: 'host' | 'word'): string {
  return `<div class="field listed" data-list="${path}" data-kind="${kind}"><ul class="chips" aria-label="${e(label)}">${items.map((x) => `<li><span>${e(x)}</span><button type="button" class="x" data-action="list-del" data-value="${e(x)}" aria-label="Remove ${e(x)}">×</button></li>`).join('')}</ul><span class="add"><input type="text" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${e(placeholder)}" aria-label="${e(`${label}: add one`)}" enterkeyhint="done"><button type="button" data-action="list-add">Add</button></span></div>`;
}

/** Site → choice rows (per-site text, rules): each row's choice saves as you pick it. */
function pairEditor(path: string, kind: 'policy' | 'rule', pairs: [string, string][], options: [string, string][], placeholder: string): string {
  const sel = (v: string, extra: string) => `<select class="inline" ${extra}>${options.map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${e(n)}</option>`).join('')}</select>`;
  return `<div class="field paired" data-pairs="${path}" data-kind="${kind}"><ul class="pairs">${pairs.map(([site, v]) => `<li class="field" data-key="${e(site)}"><span class="k">${host(site)}</span>${sel(v, `data-action="pair-set" aria-label="${e(site)}"`)}<button type="button" class="x" data-action="pair-del" aria-label="Remove ${e(site)}">×</button></li>`).join('')}</ul><span class="add"><input type="text" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${e(placeholder)}" aria-label="${e(placeholder)}" enterkeyhint="done">${sel(options[0]![0], 'aria-label="Choice for the new site"')}<button type="button" data-action="pair-add">Add</button></span></div>`;
}

function settingsPage(settings: Settings, hasKey: boolean) {
  const s = settings;
  const d = DEFAULT_SETTINGS;
  const th = s.thresholds;
  const dt = d.thresholds;
  const policyOpts: [string, string][] = (['title_only', 'full', 'none'] as const).map((x) => [x, TEXT_POLICY_NAMES[x]]);
  const catOpts: [string, string][] = CATEGORIES.map((c) => [c, cap(c)]);
  const models = Object.keys(s.ai.prices);
  const modelSelect = (path: string, value: string, label: string) =>
    `<select class="inline" data-path="${path}" data-type="str" aria-label="${e(label)}">${[...new Set([value, ...models])].map((m) => `<option value="${e(m)}"${m === value ? ' selected' : ''}>${e(m)}${s.ai.prices[m] ? ` ($${s.ai.prices[m]!.input} / $${s.ai.prices[m]!.output} per M tokens)` : ''}</option>`).join('')}</select>`;
  const effort = (path: string, value: string, label: string) =>
    `<select class="inline" data-path="${path}" data-type="str" aria-label="${e(label)}">${['low', 'medium', 'high'].map((x) => `<option value="${x}"${x === value ? ' selected' : ''}>${x}</option>`).join('')}</select>`;
  const check = (path: string, on: boolean) => `<input type="checkbox" data-path="${path}" data-type="bool"${on ? ' checked' : ''}>`;

  const body = `<h1>Settings</h1><div class="settings" data-autosave>
<section class="sset"><h2>Your week</h2>
<p class="sentence field">Weeks run Monday to Sunday in <select class="inline" id="tz" data-path="home_tz" data-type="str" data-tz-select data-value="${e(s.home_tz)}" aria-label="Home time zone"><option value="${e(s.home_tz)}">${e(s.home_tz)}</option></select> <button type="button" class="text small" data-action="tz-here" hidden></button></p>
<p class="sentence field"><label class="check inline">${check('schedule.email_enabled', s.schedule.email_enabled)} Email me the report</label> every Monday at ${hourSelect('schedule.email_hour', s.schedule.email_hour, 'Weekly email time')}. <button type="button" class="text small" data-action="test-email">Send a test now</button></p>
<div class="sentence lookrow"><span id="theme-l">Look</span>${themeSwitch('theme-l')}<span class="hint">Auto follows your system; kept in this browser.</span></div>
</section>

<section class="sset"><h2>Claude</h2>
<p class="sentence field"><label class="check inline">${check('ai.enabled', s.ai.enabled)} Let Claude label pages and write the weekly letter</label>, spending at most <span class="unit inline"><span>$</span><input type="number" inputmode="decimal" step="any" data-path="ai.monthly_budget_usd" data-type="num" value="${s.ai.monthly_budget_usd}" aria-label="Monthly budget in US dollars"></span> a month.</p>
${hasKey ? '' : '<p class="note">No API key is set on this server yet, so nothing is sent. Add one with <code>npx wrangler secret put ANTHROPIC_API_KEY</code>.</p>'}
<div class="field"><p class="sentence">Never send these kinds of pages to Claude:</p><div class="chipset" role="group" aria-label="Categories never sent to Claude">${CATEGORIES.map((c) => `<label class="chip"><input type="checkbox" data-group="ai.categories_off" value="${c}"${s.ai.categories_off.includes(c) ? ' checked' : ''}><span>${cap(c)}</span></label>`).join('')}</div><input type="hidden" data-path="ai.categories_off" data-type="checks"></div>
<p class="note">Never sent, whatever you choose: excluded and private pages, sites set to keep nothing, and posts Quiet Feed hid. Text already sent can't be recalled.</p>
</section>

<section class="sset"><h2>Privacy</h2>
<h3>Never record these sites</h3>${listEditor('exclusions.extra_hosts', s.exclusions.extra_hosts, 'Sites never recorded', 'example.com', 'host')}
<p class="sentence field">From the pages you read, keep <select class="inline" data-path="text_policy.default" data-type="str" aria-label="Text kept from pages">${policyOpts.map(([k, n]) => `<option value="${k}"${k === s.text_policy.default ? ' selected' : ''}>${e(n.toLowerCase())}</option>`).join('')}</select>, except on these sites:</p>
${pairEditor('text_policy.domains', 'policy', Object.entries(s.text_policy.domains), policyOpts, 'Add a site')}
</section>

<details class="adv"><summary><h2>Advanced</h2><span class="hint">Models, timings, what counts as read, limits, rules</span></summary>
<section class="sset"><h3>Claude models</h3>
<p class="sentence field">Label pages with ${modelSelect('ai.label_model', s.ai.label_model, 'Labelling model')} at ${effort('ai.label_effort', s.ai.label_effort, 'Labelling effort')} effort, nightly at ${hourSelect('schedule.label_hour', s.schedule.label_hour, 'Labelling time')}.</p>
<p class="sentence field">Write the weekly letter with ${modelSelect('ai.narrative_model', s.ai.narrative_model, 'Letter model')} at ${effort('ai.narrative_effort', s.ai.narrative_effort, 'Letter effort')} effort.</p>
<div class="fields">${advNum('ai.max_chars_per_target', 'Text sent per item, at most', s.ai.max_chars_per_target, d.ai.max_chars_per_target, 'characters')}</div>
<h3>What counts as reading</h3><div class="fields">
${advNum('thresholds.wpm', 'Reading speed', th.wpm, dt.wpm, 'words a minute')}
${advNum('thresholds.read_time_frac', 'Read in full: time spent, of the time it takes', th.read_time_frac, dt.read_time_frac, '%', 0.01)}
${advNum('thresholds.read_scroll_pct', 'Read in full: scrolled through', th.read_scroll_pct, dt.read_scroll_pct, '%')}
${advNum('thresholds.partial_time_frac', 'Partly read: time spent, of the time it takes', th.partial_time_frac, dt.partial_time_frac, '%', 0.01)}
${advNum('thresholds.partial_scroll_pct', 'Partly read: scrolled through', th.partial_scroll_pct, dt.partial_scroll_pct, '%')}
${advNum('thresholds.long_read_words', 'A long read is at least', th.long_read_words, dt.long_read_words, 'words')}
${advNum('thresholds.seen_visible_frac', 'A feed post counts as seen when this much is on screen', th.seen_visible_frac, dt.seen_visible_frac, '%', 0.01)}
${advNum('thresholds.seen_after_ms', '… for at least', th.seen_after_ms, dt.seen_after_ms, 'seconds', 1000)}
</div>
<h3>Time and sessions</h3><div class="fields">
${advNum('thresholds.idle_ms', 'Stop counting after no activity for', th.idle_ms, dt.idle_ms, 'seconds', 1000)}
${advNum('thresholds.idle_article_ms', '… on an article', th.idle_article_ms, dt.idle_article_ms, 'seconds', 1000)}
${advNum('thresholds.visit_close_ms', 'A visit ends after the tab sits unused for', th.visit_close_ms, dt.visit_close_ms, 'minutes', 60_000)}
${advNum('thresholds.check_gap_ms', 'A new check is a visit at least this long after the last', th.check_gap_ms, dt.check_gap_ms, 'minutes', 60_000)}
${advNum('thresholds.session_gap_ms', 'A session ends after a break of', th.session_gap_ms, dt.session_gap_ms, 'minutes', 60_000)}
${advNum('thresholds.stretch_min_ms', 'A long focused stretch is at least', th.stretch_min_ms, dt.stretch_min_ms, 'minutes', 60_000)}
<div class="frow field"><span class="lbl">Late night is</span><span class="pick">${hourSelect('thresholds.late_night_start_hour', th.late_night_start_hour, 'Late night from')} to ${hourSelect('thresholds.late_night_end_hour', th.late_night_end_hour, 'Late night until', 24)}</span></div>
</div>
<h3>Text kept per page</h3><div class="fields">
${advNum('caps.title', 'Title', s.caps.title, d.caps.title, 'characters', 1, 'at most 300')}
${advNum('caps.excerpt', 'Excerpt', s.caps.excerpt, d.caps.excerpt, 'characters', 1, 'at most 500')}
${advNum('caps.item_text', 'Feed post text', s.caps.item_text, d.caps.item_text, 'characters', 1, 'at most 4,000')}
</div>
<h3>Sites to record anyway</h3><p class="note">Sites Rot Report leaves out by default (banking, email and the like) that you want recorded.</p>${listEditor('exclusions.allowed_hosts', s.exclusions.allowed_hosts, 'Default-excluded sites recorded anyway', 'example.com', 'host')}
<h3>Site categories</h3><p class="note">The starting category for a site, before Claude or you change it. Subdomains match. You can also set a site's category on Sources.</p>
${pairEditor('rules', 'rule', s.rules.map((r) => [r.domain, r.category] as [string, string]), catOpts, 'Add a site')}
<h3>Topics</h3><p class="note">The words Claude labels pages with, and your goals choose from.</p>${listEditor('topics', s.topics, 'Topics', 'Add a topic', 'word')}
<h3>Limits and health checks</h3><div class="fields">
${advNum('quotas.records_per_day', 'Records each device may send a day', s.quotas.records_per_day, d.quotas.records_per_day, 'records')}
${advNum('quotas.bytes_per_day', 'Data each device may send a day', s.quotas.bytes_per_day, d.quotas.bytes_per_day, 'MB', 1_000_000)}
${advNum('canary.drop_frac', 'Warn when a site’s recorded posts drop by', s.canary.drop_frac, d.canary.drop_frac, '%', 0.01)}
${advNum('canary.window_days', '… compared with the last', s.canary.window_days, d.canary.window_days, 'days')}
${advNum('canary.min_engaged_min', '… on days with at least', s.canary.min_engaged_min, d.canary.min_engaged_min, 'minutes of feed time')}
<div class="frow field"><span class="lbl">Daily health check at</span><span class="pick">${hourSelect('schedule.daily_hour', s.schedule.daily_hour, 'Daily health check time')}</span></div>
</div>
</section></details>
</div>
<script type="application/json" id="settings-json">${JSON.stringify(s).replace(/</g, '\\u003c')}</script>`;
  return { title: 'Settings', body };
}

async function healthPage(env: Env, settings: Settings) {
  const h = await healthData(env);
  const tz = settings.home_tz;
  const b = h.budget;
  const platforms = [...new Set((h.canary_days as { platform: string }[]).map((d) => d.platform))];
  const openAlerts = (h.canary_alerts as { platform: string; day: string; metric: string; value: number; median: number; resolved_at: number | null; emailed_at: number | null }[]).filter((a) => !a.resolved_at);
  const canaryRows = platforms
    .map((pl) => {
      const days = (h.canary_days as { platform: string; day: string; items: number; engaged_feed_ms: number; visits: number; unknown_surface_visits: number }[]).filter((d) => d.platform === pl).slice(-14);
      const last = days[days.length - 1];
      const rate = (d: (typeof days)[number]) => (d.engaged_feed_ms > 0 ? d.items / (d.engaged_feed_ms / 60000) : 0);
      const alert = openAlerts.some((a) => a.platform === pl);
      const rates = days.map(rate);
      const top = Math.max(0.1, ...rates);
      const spark = rates.length > 1 ? `<svg class="spark" viewBox="0 0 ${(rates.length - 1) * 8} 24" preserveAspectRatio="none" role="img" aria-label="${e(`Posts a feed minute, last ${rates.length} days: ${rates.map((r) => n1(r)).join(', ')}`)}"><polyline points="${rates.map((r, i) => `${i * 8},${(22 - (r / top) * 20).toFixed(1)}`).join(' ')}"/></svg>` : '–';
      return `<tr><td><b>${e(SOURCE_PLATFORM_NAMES[pl] ?? pl)}</b> ${alert ? '<span class="pill alert">check it</span>' : '<span class="pill">ok</span>'}</td><td class="num" data-label="Posts a feed minute">${last ? n1(rate(last)) : '–'}</td><td class="num" data-label="Feed time">${last ? min(last.engaged_feed_ms) : '–'}</td><td class="num" data-label="Feed type known">${last && last.visits ? pct(1 - last.unknown_surface_visits / last.visits) : '–'}</td><td class="wide" data-label="Last 14 days">${spark}</td></tr>`;
    })
    .join('');
  const labelRows = h.labels as { target_type: string; state: string; n: number }[];
  const labelSummary = ['url', 'item', 'domain'].map((t) => {
    const rows = labelRows.filter((r) => r.target_type === t);
    const total = rows.reduce((a, r) => a + r.n, 0);
    const done = rows.find((r) => r.state === 'done')?.n ?? 0;
    return { t, total, done, rows };
  });
  const body = `<h1>Health</h1><p class="lede">Whether everything is working: site readers, labels, Claude spend and backups.</p>
${openAlerts.length ? `<p class="banner">${openAlerts.map((a) => `${e(SOURCE_PLATFORM_NAMES[a.platform] ?? a.platform)}: ${a.metric === 'items_per_feed_minute' ? 'posts a feed minute' : 'share of feed visits whose feed type is known'} fell to ${a.value.toFixed(2)} on ${e(a.day)} (14-day median ${a.median.toFixed(2)})${a.emailed_at ? ', emailed' : ''}.`).join('<br>')}<br>${openAlerts.length === 1 ? 'The site' : 'These sites'} may have changed ${openAlerts.length === 1 ? 'its layout: fix and publish its definition' : 'their layout: fix and publish their definitions'}.</p>` : ''}
<div class="grid">
<section class="card"><h2>Claude spend, ${e(monthName(b.month))}</h2>${stacked([
    { label: 'Spent', value: b.spent, cls: 'k1', text: usd(b.spent) },
    { label: 'Running batches (estimate)', value: b.reserved, cls: 'k2', text: usd(b.reserved) },
    { label: 'Left', value: Math.max(0, b.cap - b.spent - b.reserved), cls: 'k5', text: usd(Math.max(0, b.cap - b.spent - b.reserved)) },
  ], 'AI spend against the monthly budget')}
<p>${b.reached ? '<strong>Budget reached: labelling is paused until next month.</strong>' : `Budget ${usd(b.cap)} a month.`} ${h.ai_configured ? '' : 'Claude is off, or no API key is set.'}</p>
<p><button data-action="job" data-job="label-submit">Submit labels now</button> <button data-action="job" data-job="label-poll">Check batches</button></p></section>
<section class="card"><h2>Categorised so far</h2>${labelSummary.map((l) => `<h3>${l.t === 'url' ? 'Pages' : l.t === 'item' ? 'Feed posts' : 'Sites'}</h3><p>${l.total === 0 ? 'Nothing to label yet' : `${int(l.done)} of ${int(l.total)} labelled`}${l.rows.filter((r) => r.state !== 'done').map((r) => ` · ${int(r.n)} ${e(r.state)}`).join('')}</p>`).join('')}</section>
<section class="card wide"><h2>Site readers</h2><p class="note">How many posts each site's feed shows a minute, day by day: a sudden drop usually means the site changed its layout. An alert fires when a day falls below ${pct(1 - settings.canary.drop_frac)} of the ${settings.canary.window_days}-day median.</p><div class="tablewrap"><table class="cards"><thead><tr><th>Site</th><th class="num">Posts a feed minute</th><th class="num">Feed time</th><th class="num">Feed type known</th><th>Last 14 days</th></tr></thead><tbody>${canaryRows || '<tr><td colspan="5" class="empty">No data yet; the check runs daily.</td></tr>'}</tbody></table></div>
<p><button data-action="job" data-job="daily">Run the daily check now</button></p></section>
<section class="card"><h2>Backups</h2><p class="note">A full copy of the database goes to your R2 bucket every week (newest 12 kept). Restore steps are in docs/SELF-HOSTING.md.</p><p><button data-action="job" data-job="backup">Back up now</button></p></section>
<section class="card"><h2>Rejected records, 7 days</h2>${(h.ingest_errors as { reason: string; count: number; last_at: number }[]).length ? `<div class="tablewrap"><table><tbody>${(h.ingest_errors as { reason: string; count: number; last_at: number }[]).map((r) => `<tr><td class="brk">${e(r.reason)}</td><td class="num">${int(r.count)}</td><td class="num">${dateTime(r.last_at, tz)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">None.</p>'}</section>
<section class="card wide"><h2>Label batches</h2>${(h.batches as { id: number; status: string; request_count: number; submitted_at: number; succeeded: number; errored: number; expired: number; refused: number; cost_usd: number; kind: string; error: string | null }[]).length ? `<div class="tablewrap"><table class="cards"><thead><tr><th>Submitted</th><th>Status</th><th class="num">Requests</th><th class="num">Cost</th></tr></thead><tbody>${(h.batches as { id: number; status: string; request_count: number; submitted_at: number; succeeded: number; errored: number; expired: number; refused: number; cost_usd: number; kind: string; error: string | null }[]).map((x) => `<tr><td>${dateTime(x.submitted_at, tz)}${x.kind === 'retry' ? ' (retry)' : ''}</td><td class="brk wide">${e(x.status)}${x.status === 'ended' ? ` · ${int(x.succeeded)} ok, ${int(x.errored)} errored, ${int(x.expired)} expired, ${int(x.refused)} declined` : ''}${x.error ? ` · ${e(x.error)}` : ''}</td><td class="num" data-label="Requests">${int(x.request_count)}</td><td class="num" data-label="Cost">${usd(x.cost_usd)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">None yet.</p>'}</section>
<section class="card wide"><h2>Scheduled jobs</h2><details class="inner"><summary>Last runs, for troubleshooting</summary><div class="tablewrap"><table class="cards"><thead><tr><th>Job</th><th>Period</th><th>Finished</th><th>Result</th></tr></thead><tbody>${(h.jobs as { job: string; period: string; finished_at: number | null; result: string | null }[]).map((j) => `<tr><td>${e(JOB_NAMES[j.job] ?? j.job)}</td><td data-label="Period">${e(j.period)}</td><td data-label="Finished">${dateTime(j.finished_at, tz)}</td><td class="wide"><code style="font-size:.75rem;word-break:break-all">${e((j.result ?? '').slice(0, 160))}</code></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No runs yet.</td></tr>'}</tbody></table></div></details></section>
</div>`;
  return { title: 'Health', body };
}

async function dataPage(env: Env, settings: Settings) {
  const { results: deletions } = await env.DB.prepare('SELECT target_type, target, at FROM deletion ORDER BY id DESC LIMIT 20').all<{ target_type: string; target: string; at: number }>();
  const lists = await env.DB.prepare('SELECT source, count(*) AS n FROM list_entry GROUP BY source').all<{ source: string; n: number }>();
  const body = `<h1>Your data</h1><p class="lede">Everything is kept until you delete it. Export it any time.</p>
<div class="grid">
<section class="card"><h2>Export</h2><p><a class="btn primary" href="/api/export?format=json" download>Download everything</a> <span class="hint">one JSON file</span></p>
<p class="note">Or one spreadsheet (CSV) at a time:</p><ul class="links">${EXPORT_TABLES.map((t) => `<li><a href="/api/export?format=csv&amp;table=${t}" download>${e(EXPORT_NAMES[t] ?? t.replace(/_/g, ' '))}</a></li>`).join('')}</ul></section>
<section class="card"><h2>Forget</h2><form data-form="forget">
<label for="ft">What</label><select id="ft" name="target_type"><option value="domain">A site (and its subdomains)</option><option value="account">A feed account</option><option value="day">Everything from one day</option><option value="visit">One visit (by its id, from an export)</option><option value="all">Everything</option></select>
<div id="fwhich"><label for="fv">Which</label><span class="add"><select id="fplat" class="inline" aria-label="On" hidden><option value="x">on X</option><option value="instagram">on Instagram</option><option value="hn">on Hacker News</option></select><input id="fv" name="target" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="example.com"></span></div>
<div id="fall" hidden><label for="fallc">Type <b>forget everything</b> to confirm</label><input id="fallc" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></div>
<fieldset id="fstop"><legend>And from now on?</legend>
<label class="check"><input type="radio" name="stop" value="no"> Keep recording it: only delete what's recorded so far</label>
<label class="check"><input type="radio" name="stop" value="yes"> Stop recording it too (adds it to your excluded sites)</label></fieldset>
<p class="hint" id="facct" hidden>Only past posts from this account are deleted. Blocking an account from future recording isn't supported yet.</p>
<label class="check"><input type="checkbox" name="sure"> I understand this deletes the records, their labels, the totals built from them and their search entries, tells my devices to drop anything not yet sent, and replaces every backup with a fresh one without it.</label>
<p class="hint">Text already sent to the Claude API for labelling can't be recalled by deleting it here (Anthropic's data retention applies).</p>
<p><button type="submit" class="danger">Forget</button></p></form>
${deletions.length ? `<details><summary>Recent deletions</summary><div class="tablewrap"><table><tbody>${deletions.map((d) => `<tr><td>${e(d.target_type)}</td><td class="brk">${e(d.target)}</td><td class="num">${dateTime(d.at, settings.home_tz)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}</section>
<section class="card"><h2>Quality lists</h2><details class="inner"><summary>Import ratings for news sites</summary><p class="hint">Import domain ratings (for example Lin et al.'s news-domain quality scores) as CSV: <code>domain,quality[,lean]</code>, quality 0–1 or 0–100. Lists rank below your rules and tags, above AI labels.</p>
<p class="brk">${lists.results.map((l) => `${e(l.source)}: ${plural(l.n, 'domain', 'domains')}`).join('<br>') || 'No list imported.'}</p>
<form data-form="list"><label for="ls">Source name</label><input id="ls" name="source" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" value="lin-2023"><label for="lc">CSV</label><textarea id="lc" autocapitalize="none" autocorrect="off" spellcheck="false" name="csv" placeholder="nytimes.com,0.85"></textarea><p><button type="submit">Import</button></p></form></details></section>
<section class="card"><h2>Weekly email</h2><p><a class="btn" href="/app/email">Preview last week's email</a></p><p><button data-action="job" data-job="weekly">Send last week's summary now</button></p></section>
</div>`;
  return { title: 'Your data', body };
}

/** A search snippet: escaped, with the matched words (marked [like this] by the database) in bold. */
const snip = (s: string) => e(s).replace(/\[([^\[\]]{1,80})\]/g, '<mark>$1</mark>');
async function searchPage(env: Env, url: URL) {
  const q = (url.searchParams.get('q') ?? '').slice(0, 200);
  const r = q ? await search(env.DB, q, null, 50) : null;
  const day = (iso: string) => e(iso.slice(0, 10));
  const count = (n: number, one: string, many: string) => (n >= 50 ? `first 50 ${many}` : plural(n, one, many));
  const pages = r
    ? (r.visits as { url: string; title: string; domain: string; snippet: string; started_at: string }[])
        .map((v) => `<li class="hit"><a class="hitlink" href="${e(v.url)}" rel="noreferrer noopener" target="_blank">${e(v.title || v.url)}</a><p class="bmeta"><span>${host(v.domain)}</span><span>${day(v.started_at)}</span></p>${v.snippet ? `<p>${snip(v.snippet)}</p>` : ''}</li>`)
        .join('')
    : '';
  const posts = r
    ? (r.items as { platform: string; platform_item_id: string; url: string | null; author: string | null; snippet: string; first_seen_at: string; kind: string }[])
        .map((i) => {
          const site = SOURCE_PLATFORM_NAMES[i.platform] ?? i.platform;
          const who = i.author ? (i.platform === 'x' || i.platform === 'instagram' ? `@${i.author.replace(/^@/, '')}` : i.author) : site;
          const href = postUrl(i.platform, i.platform_item_id, i.url);
          const body = i.snippet ? snip(i.snippet) : 'No text kept for this post.';
          return `<li class="hit"><p class="bmeta"><b>${e(who)}</b><span>${e(site)}</span><span>${day(i.first_seen_at)}</span></p>${href ? `<a class="hitlink post" href="${e(href)}" rel="noreferrer noopener" target="_blank">${body}</a><p class="blink"><a href="${e(href)}" rel="noreferrer noopener" target="_blank" tabindex="-1" aria-hidden="true">Open on ${e(site)}</a></p>` : `<p>${body}</p><p class="hint">No link: ${i.kind === 'ad' ? 'ads have no post page' : 'this post was seen without its address'}.</p>`}</li>`;
        })
        .join('')
    : '';
  const body = `<div class="title"><h1>Search</h1></div>
<form method="get" action="/app/search" role="search" class="bigsearch"><label for="q" class="vh">Search what you read</label><input id="q" type="search" name="q" value="${e(q)}" placeholder="A word, a name, a site" enterkeyhint="search" autocapitalize="none" autocorrect="off" spellcheck="false"${q ? '' : ' autofocus'}><button class="primary" type="submit">Search</button></form>
${r ? `<div class="results"><section><h2>Pages <span class="hint">${count(r.visits.length, 'page', 'pages')}</span></h2>${pages ? `<ul class="bookmarks">${pages}</ul>` : '<p class="empty">No page titles or excerpts match.</p>'}</section>
<section><h2>Feed posts <span class="hint">${count(r.items.length, 'post', 'posts')}</span></h2>${posts ? `<ul class="bookmarks">${posts}</ul>` : '<p class="empty">No feed posts match.</p>'}</section></div>` : '<p class="note">Searches page titles, excerpts and the text of feed posts you saw, as far as your text settings kept them.</p>'}`;
  return { title: 'Search', body };
}

/** One saved post, with everything you can do to it. */
function bookmarkRow(b: Awaited<ReturnType<typeof bookmarks>>['bookmarks'][number], tz: string): string {
  const site = SOURCE_PLATFORM_NAMES[b.platform] ?? cap(b.platform);
  const who = b.author ? (b.platform === 'x' || b.platform === 'instagram' ? `@${b.author.replace(/^@/, '')}` : b.author) : site;
  const text = b.text ? (b.text.length > 280 ? `<p class="short">${e(b.text.slice(0, 260).trimEnd())}…</p><details><summary>Show all</summary><p>${e(b.text)}</p></details>` : `<p>${e(b.text)}</p>`) : '<p class="empty">No text kept for this post.</p>';
  return `<li class="bm g-${groupOf(b.category)}${b.read ? ' isread' : ''}" data-c="${b.read ? 'r' : 'u'}" data-pf="${e(b.platform)}" data-id="${e(b.platform_item_id)}"><label class="pick"><input type="checkbox" data-pick aria-label="Select the post by ${e(who)}"></label><div class="bmain">
<p class="bmeta"><b>${e(who)}</b> <span>${e(site)}</span> <span>saved ${dateTime(Date.parse(b.saved_at), tz)}</span>${b.category ? ` <span><i class="sw g" aria-hidden="true"></i>${e(cap(b.category))}</span>` : ''}</p>${text}
<div class="bmtools field">${b.url ? `<a class="btn small" data-bm="open" href="${e(b.url)}" rel="noreferrer noopener" target="_blank">Open on ${e(site)}</a>` : ''}<button type="button" class="small" data-bm="read">${b.read ? 'Mark as unread' : 'Mark as read'}</button><input type="text" class="coll" data-bm="collection" list="collections" maxlength="60" value="${e(b.collection ?? '')}" placeholder="Collection" aria-label="Collection for the post by ${e(who)}" enterkeyhint="done" autocorrect="off"><button type="button" class="text small danger" data-bm="remove">Remove</button></div>
<details class="bmnote"${b.note ? ' open' : ''}><summary>Note</summary><div class="field"><textarea data-bm="note" rows="2" maxlength="2000" aria-label="Note on the post by ${e(who)}">${e(b.note ?? '')}</textarea></div></details></div></li>`;
}

async function bookmarksPage(env: Env, settings: Settings, url: URL) {
  const JOIN = 'FROM item i LEFT JOIN bookmark b ON b.platform = i.platform AND b.platform_item_id = i.platform_item_id';
  const [present, shelves] = await env.DB.batch([
    env.DB.prepare(`SELECT i.platform, count(*) AS n ${JOIN} WHERE ${SAVED_POST} GROUP BY i.platform ORDER BY i.platform`),
    env.DB.prepare(`SELECT b.collection AS name, count(*) AS n ${JOIN} WHERE ${SAVED_POST} AND b.collection IS NOT NULL GROUP BY b.collection ORDER BY b.collection COLLATE NOCASE`),
  ]);
  const platforms = present!.results as { platform: string; n: number }[];
  const collections = shelves!.results as { name: string; n: number }[];
  const get = (k: string) => (url.searchParams.get(k) ?? '').slice(0, 200);
  const show = (['read', 'all'].includes(get('show')) ? get('show') : 'unread') as 'unread' | 'read' | 'all';
  const f = {
    show: show === 'unread' ? '' : show,
    platform: platforms.some((p) => p.platform === get('platform')) ? get('platform') : '',
    collection: collections.some((c) => c.name === get('collection')) ? get('collection') : '',
    q: get('q').trim(),
    sort: get('sort') === 'oldest' ? 'oldest' : '',
  };
  const cursor = get('after') || undefined;
  const args: BookmarksArgs = { platform: f.platform || undefined, collection: f.collection || undefined, q: f.q || undefined, oldest: f.sort === 'oldest', show: show === 'all' ? undefined : show, limit: 50, cursor, full_text: true };
  const r = await bookmarks(env.DB, args);
  // The tabs count what the site, collection and words leave.
  const counts = await bookmarkCounts(env.DB, args);
  const link = (o: Record<string, string>) => {
    const s = new URLSearchParams(Object.entries({ ...f, ...o }).filter(([, v]) => v)).toString();
    return e(`/app/bookmarks${s ? `?${s}` : ''}`);
  };
  const total = platforms.reduce((a, p) => a + p.n, 0);
  const opt = (v: string, label: string, cur: string) => `<option value="${e(v)}"${v === cur ? ' selected' : ''}>${e(label)}</option>`;
  const seg = ([['', 'To read', 'u', counts.unread], ['read', 'Read', 'r', counts.read], ['all', 'All', 'a', counts.unread + counts.read]] as [string, string, string, number][])
    .map(([v, label, k, n]) => `<a class="segl" href="${link({ show: v })}"${v === f.show ? ' aria-current="page"' : ''}>${label} <span data-n="${k}" data-v="${n}">${int(n)}</span></a>`)
    .join('');
  const filtered = !!(f.platform || f.collection || f.q);
  const rows = r.bookmarks.map((b) => bookmarkRow(b, settings.home_tz)).join('');
  const empty = cursor
    ? 'No more bookmarks.'
    : filtered
      ? `Nothing saved matches. <a href="${link({ platform: '', collection: '', q: '' })}">Clear the filters</a>`
      : total && show === 'unread'
        ? 'Nothing left to read.'
        : total
          ? 'Nothing marked as read yet.'
          : 'Nothing saved yet. Save a post on X or Instagram, with its own bookmark button or Quiet Feed’s Save, or favourite a story on Hacker News, and it lands here.';
  const tools = total
    ? `<div class="bmbar1"><span class="seg" role="group" aria-label="Show">${seg}</span>
<form method="get" action="/app/bookmarks" role="search" class="bmfind">${f.show ? `<input type="hidden" name="show" value="${f.show}">` : ''}<input type="search" name="q" value="${e(f.q)}" placeholder="Find in bookmarks" aria-label="Find in bookmarks" enterkeyhint="search" autocapitalize="none" autocorrect="off">${platforms.length > 1 ? `<select name="platform" aria-label="Site">${opt('', 'All sites', f.platform)}${platforms.map((p) => opt(p.platform, SOURCE_PLATFORM_NAMES[p.platform] ?? cap(p.platform), f.platform)).join('')}</select>` : ''}${collections.length ? `<select name="collection" aria-label="Collection">${opt('', 'All collections', f.collection)}${collections.map((c) => opt(c.name, `${c.name} (${c.n})`, f.collection)).join('')}</select>` : ''}<select name="sort" aria-label="Order">${opt('', 'Newest first', f.sort)}${opt('oldest', 'Oldest first', f.sort)}</select><button type="submit">Show</button></form></div>`
    : '';
  const body = `<div class="title"><h1>Bookmarks</h1></div>${tools}
<datalist id="collections">${collections.map((c) => `<option value="${e(c.name)}"></option>`).join('')}</datalist>
${rows ? `<div class="shelfwrap"><p class="pickall"><label><input type="checkbox" data-pick-all> Select all on this page</label></p>
<div id="bulk" role="group" aria-label="Selected posts" hidden><b aria-live="polite"></b><button type="button" class="small" data-bulk="read">Mark as read</button><button type="button" class="small" data-bulk="unread">Mark as unread</button><input type="text" class="coll" list="collections" maxlength="60" placeholder="Collection" aria-label="Collection for the selected posts" enterkeyhint="done" autocorrect="off"><button type="button" class="small" data-bulk="collection" disabled>Move</button><button type="button" class="small" data-bulk="uncollect">Take out of collection</button><button type="button" class="text small danger" data-bulk="remove">Remove</button></div>
<ul class="bookmarks shelf" data-coll="${e(f.collection)}">${rows}</ul></div>` : `<p class="empty">${empty}</p>`}
${r.next_cursor || cursor ? `<p>${r.next_cursor ? `<a class="btn" href="${link({ after: r.next_cursor })}">${f.sort ? 'Newer' : 'Older'}</a> ` : ''}${cursor ? `<a class="btn" href="${link({})}">Back to the first page</a>` : ''}</p>` : ''}`;
  return { title: 'Bookmarks', body };
}

const spent = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : min(ms));

/** The week's "Was it worth it?" list. The answers save as you press; pressing an answer again takes it back. */
function worthBlock(picks: WorthPick[], week: string): string {
  if (!picks.length) return '';
  const done = picks.filter((p) => p.worth !== null).length;
  const rows = picks
    .map((p) => {
      const author = p.platform ? p.source.slice(p.platform.length + 1) : '';
      const who = p.platform ? (author ? `${p.platform === 'x' || p.platform === 'instagram' ? '@' : ''}${author.replace(/^@/, '')} on ${SOURCE_PLATFORM_NAMES[p.platform] ?? cap(p.platform)}` : SOURCE_PLATFORM_NAMES[p.platform] ?? cap(p.platform)) : p.source;
      const title = p.title || `A post by ${who}`;
      const btn = (v: boolean, label: string) => `<button type="button" class="small" data-worth="${v}" aria-pressed="${p.worth === v}">${label}</button>`;
      return `<li data-type="${p.target_type}" data-target="${e(p.target)}"><div class="wt">${p.href ? `<a href="${e(p.href)}" rel="noreferrer noopener" target="_blank">${e(title)}</a>` : `<span>${e(title)}</span>`}<p class="bmeta"><span>${e(who)}</span><span>${spent(p.ms)}</span></p></div><span class="yn" role="group" aria-label="Worth it? ${e(title.slice(0, 80))}">${btn(true, 'Yes')}${btn(false, 'No')}</span></li>`;
    })
    .join('');
  return `<section class="block" id="worth"><h2>Was it worth it?</h2><p class="lede"><span id="worth-n">${done}</span> of ${picks.length} answered. These took some of your longest time that week. Would you spend it again?</p><ul class="worthlist" data-week="${e(week)}">${rows}</ul></section>`;
}

// ------------------------------------------------------------------------------------------- entry

export async function handleDashboard(request: Request, env: Env, path: string): Promise<Response> {
  const identity = await getIdentity(request, env);
  if (!identity) {
    // Fail closed: reaching here without a valid Access JWT means Access is missing or misconfigured.
    return new Response('Not signed in. This page must be reached through Cloudflare Access.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const url = new URL(request.url);
  const settings = await loadSettings(env.DB);
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  let page: { title: string; body: string };
  switch (path) {
    case '/app':
    case '/app/':
      page = await weekPage(env, settings, url);
      return layout(page.title, '/app', page.body, nonce, await tzBanner(env, settings, path));
    case '/app/sources':
      page = await sourcesPage(env, settings, url);
      break;
    case '/app/goals':
      page = goalsPage(settings, await computeWeek(env.DB, settings), await experiments(env.DB, settings));
      break;
    case '/app/devices':
      page = await devicesPage(env, settings, identity.email);
      break;
    case '/app/settings':
      page = settingsPage(settings, !!env.ANTHROPIC_API_KEY);
      break;
    case '/app/health':
      page = await healthPage(env, settings);
      break;
    case '/app/data':
      page = await dataPage(env, settings);
      break;
    case '/app/search':
      page = await searchPage(env, url);
      break;
    case '/app/share':
      page = await sharePage(env, settings, url);
      break;
    case '/app/bookmarks':
      page = await bookmarksPage(env, settings, url);
      break;
    case '/app/email': {
      const ws = addDays(weekStartOf(Date.now(), settings.home_tz), -7);
      const p = await computeWeek(env.DB, settings, ws);
      const stored = await getStoredSummary(env.DB, ws);
      const mail = renderWeeklyEmail(env.PUBLIC_ORIGIN, p, { narrative: stored?.narrative ?? null, question: stored?.question ?? null, note: stored?.narrative_note ?? 'The narrative is written on Monday morning.' }, await weeklyExtras(env.DB, settings, ws));
      return new Response(mail.html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'Cache-Control': 'no-store' } });
    }
    default:
      return new Response('Not found', { status: 404 });
  }
  return layout(page.title, path, page.body, nonce, await tzBanner(env, settings, path));
}

/** While the home time zone is still the UTC default and a device reports another zone, say so on every page. */
async function tzBanner(env: Env, settings: Settings, path: string): Promise<string> {
  if (settings.home_tz !== 'UTC' || path === '/app/settings') return '';
  const d = await env.DB.prepare(`SELECT tz FROM device WHERE tz IS NOT NULL AND tz NOT IN ('UTC', 'Etc/UTC') ORDER BY last_seen_at DESC LIMIT 1`).first<{ tz: string }>();
  if (!d) return '';
  return `<p class="card banner" role="note">Your days and weeks are counted in UTC, but your device is in ${e(d.tz)}. <a href="/app/settings">Set your home time zone</a>.</p>`;
}
