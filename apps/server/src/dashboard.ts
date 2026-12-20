/** Server-rendered dashboard at /app (PRD §10.3). Descriptive language, no scores, coverage on every classified share. */
import { budgetState } from './ai';
import { healthData } from './api';
import type { Env } from './env';
import { EXPORT_TABLES } from './export';
import { MARK_SVG } from './icons';
import { getIdentity } from './identity';
import { resolveWeek } from './mcp-tools';
import { type Coverage, type TargetProgress, type WeekPanels, computeWeek, shownTargets } from './panels';
import { bookmarks, search } from './queries';
import { CATEGORIES, NON_SOURCE_PLATFORMS, type Settings, loadSettings } from './settings';
import { addDays, formatClock, formatMinutes, weekBounds, weekStartOf } from './time';
import { listMachineTokens } from './tokens';
import { escapeHtml as e } from './util';
import { baselineSentence, getStoredSummary, renderWeeklyEmail } from './weekly';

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
/** Escaped text with each duration kept on one line ("146 h 22 min", not "146 h 22 / min"). A span, not no-break spaces: serif no-break spaces set wide. */
const keepDurations = (s: string) => e(s).replace(/\d+ h(?: \d+ min)?|\d+ min/g, '<span class="nw">$&</span>');
/** Escaped host name with a break opportunity before each dot, so a long domain wraps at "…indiatimes / .com", not mid-word. */
const host = (s: string) => e(s).replace(/\./g, '<wbr>.');
/** Minutes for a day-column label: whole minutes under 100, else hours with one decimal (23.6h, not 1418m). */
const colMin = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 100 ? `${m}m` : `${(Math.round(m / 6) / 10).toString()}h`;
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
const shortRange = (p: WeekPanels) => {
  const parts = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    return { d: d!, m: dt.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }), y: y! };
  };
  const a = parts(p.days[0]!);
  const b = parts(p.days[6]!);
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
function hbars(rows: { label: string; value: number; text: string; muted?: boolean }[], caption: string): string {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return '<p class="empty">Nothing recorded.</p>';
  return `<ul class="hbars" aria-label="${e(caption)}">${rows
    .map(
      (r) => `<li><span class="hl" title="${e(r.label)}">${e(r.label)}</span><span class="track"><span class="fill${r.muted ? ' muted' : ''}" style="width:${((r.value / max) * 100).toFixed(1)}%"></span></span><span class="hv">${e(r.text)}</span></li>`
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

const NAV = [
  ['/app', 'Week'],
  ['/app/sources', 'Sources'],
  ['/app/goals', 'Goals'],
  ['/app/search', 'Search'],
  ['/app/bookmarks', 'Bookmarks'],
  ['/app/health', 'Health'],
  ['/app/devices', 'Devices'],
  ['/app/settings', 'Settings'],
  ['/app/data', 'Your data'],
] as const;

/** The two typefaces, served from public/fonts as Workers static assets with a year's immutable caching (public/_headers):
 *  the hash in each name changes with the file. Archivo for everything, Source Serif 4 for the lead sentence and the letter.
 *  Both SIL Open Font License 1.1 (the OFL-*.txt files beside them), from github.com/google/fonts, subset to Latin. */
export const FONT_FILES = { sans: '/fonts/archivo.acaa63b4.woff2', serif: '/fonts/source-serif-4.f67f8cd7.woff2' } as const;

/** Page colour for the browser's toolbar, per theme (the --packet token). */
const THEME_COLOR = { light: '#e1e7d6', dark: '#0f1d16' } as const;

export const CSS = `
@font-face{font-family:"Archivo";src:url(${FONT_FILES.sans}) format("woff2");font-weight:400 900;font-stretch:62% 100%;font-style:normal;font-display:swap}
@font-face{font-family:"Source Serif 4";src:url(${FONT_FILES.serif}) format("woff2");font-weight:400 700;font-style:normal;font-display:swap}
/* Stand-ins while the fonts load, scaled to the width of the real ones so text keeps its lines when they arrive. */
@font-face{font-family:"Archivo Fallback";src:local("Arial"),local("ArialMT");font-weight:400 599;size-adjust:97.9%;ascent-override:89.68%;descent-override:21.45%;line-gap-override:0%}
@font-face{font-family:"Archivo Fallback";src:local("Arial Bold"),local("Arial-BoldMT");font-weight:600 900;size-adjust:97.8%;ascent-override:89.77%;descent-override:21.47%;line-gap-override:0%}
@font-face{font-family:"Archivo Title Fallback";src:local("Arial Bold"),local("Arial-BoldMT");font-weight:400 900;size-adjust:89%;ascent-override:98.65%;descent-override:23.6%;line-gap-override:0%}
@font-face{font-family:"Source Serif Fallback";src:local("Georgia");size-adjust:99.5%;ascent-override:104.12%;descent-override:33.67%;line-gap-override:0%}
/* Theme tokens: the same names and values as apps/extension/lib/page.css (scripts/contrast.mjs checks both, and every pair). */
:root {
  color-scheme: light dark;
  --packet: light-dark(#e1e7d6, #0f1d16);
  --panel: light-dark(#f8faf3, #15261d);
  --ink: light-dark(#17201a, #e6eee4);
  --muted: light-dark(#465247, #a4b3a6);
  --faint: light-dark(#5c685d, #8d9d90);
  --rule: light-dark(#c3ccb8, #26382c);
  --track: light-dark(#d2d9c6, #203328);
  --field: light-dark(#ffffff, #0b1611);
  --control: light-dark(#737f70, #62766a);
  --chosen: light-dark(#23489c, #8fb0ff);
  --on-chosen: light-dark(#ffffff, #0f1d16);
  --served: light-dark(#c0661a, #f2a65a);
  --hidden: light-dark(#6f7a6c, #7f9184);
  --unknown: light-dark(#b3bca9, #4f6456);
  --redirect: light-dark(#6b4fa8, #b9a2f2);
  --good: light-dark(#1d7347, #6fd39d);
  --off: light-dark(#9a4b12, #f4b076);
  --warn: light-dark(#6b4a00, #f3d38a);
  --warn-bg: light-dark(#f6e7b8, #3a2f12);
  --danger: light-dark(#b3261e, #ff9a8f);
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
--text-caption:.8125rem;--text-small:.875rem;--text-body:1rem;--text-h2:1.125rem;--text-h1:1.75rem;--radius:8px;--radius-card:12px;--ease-out:cubic-bezier(.23,1,.32,1)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
/* Held unpainted while the fonts load on a first visit (THEME_BOOT), so nothing rewraps when they arrive. */
:root[data-fonts=wait] body{visibility:hidden}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
a,button,summary,select,label.check,.seg label{touch-action:manipulation}button,.btn,summary,.seg label{-webkit-user-select:none;user-select:none}
body{margin:0;background:var(--packet);color:var(--ink);font:400 var(--text-body)/1.5 var(--font-ui)}
a{color:var(--chosen);text-underline-offset:.15em}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--chosen);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:-9999px}.skip:focus{left:var(--space-4);top:var(--space-4);background:var(--panel);padding:var(--space-2);z-index:10}
header.top{background:var(--packet);border-bottom:1px solid var(--rule);position:sticky;top:0;z-index:5}
.bar{max-width:72rem;margin:0 auto;padding:2px max(var(--space-4),env(safe-area-inset-right,0px)) 2px max(var(--space-4),env(safe-area-inset-left,0px));display:flex;align-items:center;gap:var(--space-5)}
.brand .mark svg{width:28px;height:28px;display:block}
.brand{display:flex;align-items:center;gap:var(--space-2);font-family:var(--font-title);font-weight:900;font-stretch:76%;font-size:1.375rem;line-height:1;white-space:nowrap;color:var(--ink);text-decoration:none;padding:var(--space-1) 0}
/* The nav scrolls sideways, and a scroll box clips whatever sticks out of it: 6 px of padding inside it (taken back from the bar and by the margins, so nothing moves) leave room for a link's focus ring and its touch area. */
nav.main{overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;min-width:0;position:relative;padding:6px;margin:0 -6px}.grid>*{min-width:0}
nav.main ul{display:flex;gap:var(--space-1);list-style:none;margin:0;padding:0}
nav.main a{display:block;position:relative;padding:var(--space-2) var(--space-3);border-radius:var(--radius);color:var(--muted);text-decoration:none;white-space:nowrap;font-size:var(--text-small);font-weight:500;line-height:1.25rem}
nav.main a[aria-current=page]{background:var(--track);color:var(--ink);font-weight:600}nav.main a:active{background:var(--track)}
main{max-width:72rem;margin:0 auto;padding:var(--space-5) max(var(--space-4),env(safe-area-inset-right,0px)) var(--space-7) max(var(--space-4),env(safe-area-inset-left,0px))}main:not(:has(~footer)){padding-bottom:calc(var(--space-7) + env(safe-area-inset-bottom,0px))}
h1{font-size:var(--text-h1);line-height:2.25rem;font-weight:800;letter-spacing:-.02em;margin:0 0 var(--space-2)}
h2{font-size:var(--text-h2);line-height:1.5rem;font-weight:700;letter-spacing:-.01em;margin:0 0 var(--space-3)}
h3{font-size:var(--text-small);line-height:1.25rem;font-weight:650;margin:var(--space-5) 0 var(--space-2)}
p{margin:0 0 var(--space-3)}p:has(> :is(button,.btn):first-child){margin-top:var(--space-3)}
.lede{color:var(--muted);margin:0 0 var(--space-5);max-width:46rem}
/* Controls: one height (2.5rem) for buttons, fields and selects, text centred in it by flex (not by padding, which drifts with the font). */
.btn,button{font:inherit;font-size:var(--text-small);font-weight:550;line-height:1.25rem;border:1px solid var(--control);background:var(--panel);color:var(--ink);padding:0 var(--space-3);border-radius:var(--radius);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--space-2);vertical-align:middle;min-height:2.5rem}
.btn.primary,button.primary{background:var(--chosen);border-color:var(--chosen);color:var(--on-chosen);font-weight:650}
.btn:not([aria-current=page]):active,button:active:not(:disabled,[aria-pressed=true]){background:var(--track)}button[aria-pressed=true]:active:not(:disabled),.btn[aria-current=page]:active{opacity:.85}button:disabled{opacity:.55;cursor:default}.btn.primary:active,button.primary:active:not(:disabled){background:var(--chosen);opacity:.85}
.btn.small,button.small{padding:0 var(--space-3);min-height:2rem;font-size:var(--text-caption)}
@media (hover:hover) and (pointer:fine){:is(.btn,button):not(.primary,.danger,:disabled,[aria-pressed=true],[aria-current=page]):hover{border-color:var(--ink)}:is(.btn,button).primary:not(:disabled):hover{opacity:.92}nav.main a:hover{color:var(--ink)}select:not(:disabled):hover{border-color:var(--ink)}details summary:hover,details.more>summary:hover .mt::before{color:var(--ink)}}
@media (pointer:coarse){:is(.btn,button).small{min-height:2.5rem}label.check{min-height:2.25rem;position:relative}}
/* A finger needs about 44 px: on touch screens the nav links, the theme segments and the checkbox and radio rows answer to at least that much, through an invisible ::after centred on them, so they look as they do with a mouse. */
@media (pointer:coarse){:is(nav.main a,.seg label,label.check)::after{content:"";position:absolute;left:0;right:0;top:50%;height:max(calc(100% + 8px),44px);transform:translateY(-50%)}nav.main a::after{left:-2px;right:-2px}.seg label::after{left:-1px;right:-1px}}
/* Buttons are 40 px tall: on touch screens they answer to 44 px the same way (a ::before, since the tag buttons' ::after holds their bold width). */
@media (pointer:coarse){:is(.btn,button){position:relative}:is(.btn,button)::before{content:"";position:absolute;left:0;right:0;top:50%;height:max(100%,44px);transform:translateY(-50%)}}
/* The press: a slight shrink while a pointer holds it, eased in over 160 ms and let go in 100 ms (the press is yours, the release just settles). Not on a Space press (keyboard, :focus-visible), which gets the colour only, and nothing moves with reduced motion. */
@media (prefers-reduced-motion:no-preference){.btn,button{transition:transform .1s var(--ease-out)}:is(.btn,button):active:not(:disabled,:focus-visible){transform:scale(.97);transition-duration:.16s}}
button[aria-pressed=true],.btn[aria-current=page]{background:var(--ink);border-color:var(--ink);color:var(--packet);font-weight:650}
button[data-label]{flex-direction:column;gap:0}button[data-label]::after{content:attr(data-label) / "";display:block;height:0;overflow:hidden;visibility:hidden;font-weight:650}
.danger{border-color:var(--danger);color:var(--danger)}
.grid{display:grid;gap:var(--space-4);grid-template-columns:repeat(auto-fill,minmax(min(20rem,100%),1fr))}
.card{background:var(--panel);border:1px solid var(--rule);border-radius:var(--radius-card);padding:var(--space-4) var(--space-5)}
.card.wide{grid-column:1/-1}.card>:last-child{margin-bottom:0}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(8rem,1fr));gap:var(--space-3) var(--space-4);margin:var(--space-2) 0 var(--space-3)}
.stat .sl{color:var(--muted);font-size:var(--text-caption);line-height:1.125rem;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.stat .sv{font-size:var(--text-h2);font-weight:650;font-variant-numeric:tabular-nums;line-height:1.5rem}.stat .ss{color:var(--faint);font-size:var(--text-caption);line-height:1.125rem}
.hbars{list-style:none;margin:var(--space-2) 0;padding:0}.hbars li{display:grid;grid-template-columns:minmax(5rem,9rem) 1fr auto;gap:var(--space-2) var(--space-3);align-items:center;margin:var(--space-1) 0;font-size:var(--text-small)}
.hl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hv{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.track{background:var(--track);border-radius:4px;height:8px;overflow:hidden}.fill{display:block;height:100%;background:var(--chosen);border-radius:4px}.fill.muted{background:var(--unknown)}
.stack{display:flex;height:12px;border-radius:6px;overflow:hidden;background:var(--track);margin:var(--space-2) 0;gap:2px}
.legend{list-style:none;padding:0;margin:var(--space-1) 0 var(--space-2);display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-4);font-size:var(--text-small);color:var(--muted)}
.legend strong{color:var(--ink);font-weight:650;font-variant-numeric:tabular-nums}.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:var(--space-1)}
.k1{background:var(--chosen)}.k2{background:var(--served)}.k3{background:var(--redirect)}.k4{background:var(--hidden)}.k5{background:var(--unknown)}
svg.cols{width:100%;height:auto;max-height:9rem}svg .col{fill:var(--chosen)}svg .axis{fill:var(--muted);font-size:10px;font-family:var(--font-ui)}svg .val{fill:var(--muted);font-size:9px;font-family:var(--font-ui);font-variant-numeric:tabular-nums}
.cov{color:var(--faint);font-size:var(--text-caption);line-height:1.125rem;margin:var(--space-2) 0 0}.cov.partial{color:var(--warn)}
.empty{color:var(--faint)}ul.bookmarks{list-style:none;margin:var(--space-4) 0;padding:0;display:grid;gap:var(--space-3)}ul.bookmarks p{margin:var(--space-1) 0}ul.bookmarks .short:has(+details[open]){display:none}
.banner{background:var(--warn-bg);color:var(--warn);border:0;border-radius:var(--radius-card);padding:var(--space-3) var(--space-4);margin:0 0 var(--space-4)}.banner a{color:inherit}
table{width:100%;border-collapse:collapse;font-size:var(--text-small);line-height:1.25rem}th,td{text-align:left;padding:var(--space-2);border-bottom:1px solid var(--rule);vertical-align:top}
/* Rows that hold controls: every cell on the row's centre line, so the text lines up with the select and the buttons. */
tr:has(> td > :is(button,select,.tags))>td{vertical-align:middle}
th{color:var(--muted);font-weight:600;font-size:var(--text-caption)}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th:first-child,td:first-child{padding-left:0}th:last-child,td:last-child{padding-right:0}
.brk{overflow-wrap:anywhere}
.tablewrap{overflow-x:auto;overscroll-behavior-x:contain}
/* Sized for the longest values: "168 h 59 min", the widest category with "(automatic)", all three tag buttons. */
table.fixed{table-layout:fixed}col.c-num{width:7.5rem}col.c-cat{width:15.75rem}col.c-tag{width:16rem}
.tags{display:inline-flex;flex-wrap:wrap;gap:var(--space-1)}
code{font:inherit;font-size:.92em;font-variant-numeric:tabular-nums;background:var(--track);border-radius:4px;padding:0 .3em}
.goal{display:flex;justify-content:space-between;gap:var(--space-3);padding:var(--space-2) 0;border-bottom:1px solid var(--rule)}.goal:last-child{border:0}
.goal>:first-child{min-width:0;overflow-wrap:anywhere}.goal .gs{font-size:var(--text-caption);color:var(--muted);text-align:right;flex:0 1 auto;max-width:55%;font-variant-numeric:tabular-nums}.goal .met{color:var(--good)}
label{display:block;font-weight:600;font-size:var(--text-small);margin:var(--space-3) 0 var(--space-1)}.hint{color:var(--faint);font-size:var(--text-caption);font-weight:400}
input[type=text],input[type=number],input[type=search],select,textarea{font:inherit;width:100%;padding:var(--space-2) var(--space-3);border:1px solid var(--control);border-radius:var(--radius);background:var(--field);color:var(--ink);font-size:16px;line-height:1.5rem}
input[type=text],input[type=number],input[type=search],select{height:2.5rem;padding-block:0}
/* Selects draw their own chevron, so the text sits the same in both themes and every browser. */
select{appearance:none;-webkit-appearance:none;padding-right:2.25rem;background-image:var(--chevron);background-repeat:no-repeat;background-position:right var(--space-3) center;background-size:12px 8px;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
:root{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23465247' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}
:root[data-theme=dark]{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23a4b3a6' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}
@media (prefers-color-scheme:dark){:root[data-theme=auto]{--chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5' fill='none' stroke='%23a4b3a6' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}}
@media (pointer:fine){table select{font-size:var(--text-small)}}
input[type=checkbox],input[type=radio]{accent-color:var(--chosen);width:1rem;height:1rem;margin:0}
textarea{min-height:6rem;font-size:var(--text-small);line-height:1.25rem;font-variant-numeric:tabular-nums}@media (pointer:coarse){textarea{font-size:16px}}
.row{display:grid;gap:0 var(--space-4);grid-template-columns:repeat(auto-fill,minmax(12rem,1fr))}.row>div{display:flex;flex-direction:column;justify-content:flex-end}.row>.whole{grid-column:1/-1;max-width:26rem}
/* The box on the centre of the label's first line: (20 px line − 16 px box) / 2. */
.check{display:flex;gap:var(--space-2);align-items:flex-start;font-weight:400;line-height:1.25rem;cursor:pointer}.check input{flex:none;margin-top:2px}
/* A fieldset is a card with its legend as the title inside it (floated, so it sits in the box instead of on its border). */
fieldset{border:1px solid var(--rule);border-radius:var(--radius-card);padding:var(--space-4) var(--space-5) var(--space-5);margin:0 0 var(--space-5);background:var(--panel);min-width:0}
legend{float:left;width:100%;padding:0;margin:0 0 var(--space-1);font-weight:700;font-size:var(--text-h2);line-height:1.5rem;letter-spacing:-.01em}legend+*{clear:both}
:is(fieldset,.card) fieldset{background:none;border-radius:var(--radius);padding:var(--space-3) var(--space-4)}:is(fieldset,.card) fieldset legend{font-size:var(--text-small);line-height:1.25rem}
.toast{position:fixed;bottom:calc(var(--space-4) + env(safe-area-inset-bottom,0px));left:50%;background:var(--ink);color:var(--packet);font-size:var(--text-small);padding:var(--space-3) var(--space-4);border-radius:var(--radius);opacity:0;transform:translate(-50%,.5rem);transition:opacity .15s var(--ease-out),transform .15s var(--ease-out);pointer-events:none;max-width:90vw}
.toast.show{opacity:1;transform:translateX(-50%);transition-duration:.2s}
.code{font-size:1.75rem;font-weight:700;line-height:2.25rem;letter-spacing:.08em;font-variant-numeric:tabular-nums}
details summary{cursor:pointer;color:var(--muted);font-size:var(--text-small);padding:var(--space-2) 0}details summary:active{opacity:.6}
.pill{display:inline-block;padding:0 var(--space-2);border-radius:99px;background:var(--track);font-size:var(--text-caption);line-height:1.25rem;font-weight:500;color:var(--muted)}
.pill.alert{background:var(--warn-bg);color:var(--warn)}
.weeknav{display:flex;gap:var(--space-2);align-items:center;flex-wrap:wrap;margin:0 0 var(--space-5)}.weeknav h1{font-size:var(--text-body);line-height:1.5rem;font-weight:600;letter-spacing:0;color:var(--muted);margin:0 var(--space-2);font-variant-numeric:tabular-nums}
.weeknav .btn{min-width:2.5rem;text-align:center;font-size:var(--text-body)}
/* The label spans both rows; with the lower row 1fr its extra height goes there, so the lead's row is the lead's height and the rest starts right under it, however much of the page has arrived. */
.report{display:grid;gap:var(--space-6) var(--space-8);grid-template-columns:minmax(0,1fr) 22.5rem;grid-template-rows:auto 1fr;grid-template-areas:"lead facts" "rest facts";align-items:start}
.lead-col{grid-area:lead;min-width:0}.facts-col{grid-area:facts;position:sticky;top:4.75rem}@media (max-height:42rem){.facts-col{position:static}}.rest-col{grid-area:rest;min-width:0}
.lead{font-family:var(--font-serif);font-size:1.875rem;line-height:2.375rem;font-weight:400;letter-spacing:-.01em;margin:0;max-width:32ch;text-wrap:pretty}
.letter{font-family:var(--font-serif);font-size:1.125rem;line-height:1.75rem;max-width:36rem;margin:var(--space-5) 0 0}.letter p{margin:0 0 var(--space-4)}
.letter .q span{display:block;font-family:var(--font-ui);font-size:var(--text-caption);font-weight:600;color:var(--muted);margin-bottom:var(--space-1)}
/* The label: black on white paper in both themes, a printed label on the packet. */
.facts{container-type:inline-size;color-scheme:light;background:var(--label-paper);color:var(--label-ink);border:1px solid var(--label-ink);padding:2px 8px 8px;font-family:var(--font-ui);font-variant-numeric:tabular-nums;line-height:1.3}
.facts h2{font-family:var(--font-title);font-size:15.3cqi;font-weight:900;font-stretch:76%;letter-spacing:0;line-height:1;margin:0 0 2px;white-space:nowrap;color:inherit}
.facts .serv{margin:0;padding:2px 0 4px;border-top:1px solid var(--label-ink);border-bottom:10px solid var(--label-ink);font-size:.9375rem}
.facts .serv b{font-weight:800;font-size:1.0625rem}.facts .serv b+b{float:right}
.facts .cal{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:0 var(--space-2);padding:4px 0 2px;border-bottom:5px solid var(--label-ink);font-weight:900;font-size:min(1.5rem,7.4cqi);line-height:1.05}
.facts .cal>span:first-child{white-space:nowrap}.facts .cal small{display:block;font-size:.75rem;font-weight:700;letter-spacing:0;margin-bottom:2px}.facts .cal .big{font-size:min(2rem,9.4cqi);font-stretch:88%;letter-spacing:-.01em;white-space:nowrap;margin-left:auto}
.facts .dvh{display:flex;justify-content:space-between;gap:var(--space-2);font-size:.8125rem;padding:3px 0;border-bottom:1px solid var(--label-ink)}.facts .dvh b{font-weight:800}
.facts .r{display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-3);padding:3px 0;border-bottom:1px solid var(--label-ink);font-size:.9375rem}
.facts .r b{font-weight:800}.facts .r.sub{padding-left:var(--space-4)}.facts .r.rule{border-bottom-width:5px}.facts .of{font-weight:400}
.facts .d{font-weight:800;white-space:nowrap;text-align:right}
.facts .foot{margin:var(--space-1) 0 0;padding-top:var(--space-1);border-top:10px solid var(--label-ink);font-size:.75rem;line-height:1.35}
.block{margin:var(--space-7) 0 0}.block>h2{margin:0 0 var(--space-3)}.rest-col>.block:first-child{margin-top:var(--space-2)}
figure.days{margin:0;max-width:34rem}figure.days svg{width:100%;height:auto;display:block}
figure.days .col{fill:var(--chosen)}figure.days .future{fill:var(--rule)}figure.days .zero{fill:var(--unknown)}figure.days .avg{stroke:var(--ink);stroke-width:1;stroke-dasharray:3 3;opacity:.7}
figure.days .axis{fill:var(--muted);font-size:10px;font-family:var(--font-ui)}figure.days .axis.later{fill:var(--faint)}figure.days .val{fill:var(--muted);font-size:9.5px;font-family:var(--font-ui);font-variant-numeric:tabular-nums}
@media (max-width:30rem){figure.days .axis{font-size:11.5px}figure.days .val{font-size:11px}}figure.days figcaption{font-size:var(--text-caption);color:var(--muted);margin-top:var(--space-2)}.dash{display:inline-block;width:1.2rem;border-top:1.5px dashed var(--ink);vertical-align:middle;margin-right:var(--space-2);opacity:.7}
ol.sources{list-style:none;margin:0;padding:0;max-width:34rem}ol.sources li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--space-1) var(--space-3);padding:var(--space-2) 0}
.sources .st{font-variant-numeric:tabular-nums;color:var(--muted);white-space:nowrap}.sources .sb{grid-column:1/-1;height:4px;border-radius:2px;background:var(--track);overflow:hidden}.sources .sb span{display:block;height:100%;background:var(--chosen);border-radius:2px}
ul.goals{list-style:none;margin:0;padding:0;max-width:34rem}.goal .gs .met,.goal .gs .off{display:block;font-weight:650}.nw{white-space:nowrap}.goal .gs .met{color:var(--good)}.goal .gs .off{color:var(--off)}
details.more{border-top:1px solid var(--rule);max-width:34rem}details.more:last-child{border-bottom:1px solid var(--rule)}
details.more>summary{list-style:none;display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-4);padding:var(--space-3) 0;color:var(--ink);font-size:var(--text-body)}
details.more>summary::-webkit-details-marker{display:none}details.more>summary .mt{font-weight:600;display:flex}details.more>summary .mt::before{content:"+";flex:0 0 1.25rem;color:var(--muted);font-weight:400}
details.more[open]>summary .mt::before{content:"–"}details.more>summary .mk{color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;min-width:0;text-wrap:balance}
details.more .mb{padding:0 0 var(--space-4) 1.25rem}details.more .mb .lede{font-size:var(--text-small);margin-bottom:var(--space-3)}
footer.site{max-width:72rem;margin:0 auto;padding:var(--space-4) max(var(--space-4),env(safe-area-inset-right,0px)) calc(var(--space-8) + env(safe-area-inset-bottom,0px)) max(var(--space-4),env(safe-area-inset-left,0px));display:flex;justify-content:flex-end;align-items:center;gap:var(--space-3);color:var(--faint);font-size:var(--text-caption)}
/* Auto / Light / Dark. The segment that is on follows <html data-theme>, set in <head> before the first paint. */
.seg{display:inline-flex;gap:2px;padding:2px;background:var(--track);border-radius:var(--radius)}
.seg label{position:relative;margin:0;padding:var(--space-1) var(--space-3);border-radius:6px;font-size:var(--text-caption);font-weight:500;line-height:1.25rem;color:var(--muted);cursor:pointer}
.seg input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.seg label:has(input:focus-visible){outline:3px solid var(--chosen);outline-offset:1px}
:root[data-theme=auto] .seg [data-v=auto],:root[data-theme=light] .seg [data-v=light],:root[data-theme=dark] .seg [data-v=dark]{background:var(--panel);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgb(0 0 0 / .15)}
.seg label:active{color:var(--ink);background:color-mix(in srgb,var(--panel) 55%,transparent)}
@media (hover:hover) and (pointer:fine){.seg label:hover{color:var(--ink)}}
@media (pointer:coarse){.seg label{padding:var(--space-2) var(--space-3)}}
.appearance .pick{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2) var(--space-4);margin-top:var(--space-2)}.appearance .hint{margin:0}
@media (max-width:52rem){.report{grid-template-columns:minmax(0,1fr);grid-template-rows:none;grid-template-areas:"lead" "facts" "rest";gap:var(--space-5)}.facts-col{position:static;max-width:24rem}.lead{font-size:1.5rem;line-height:2rem}}
@media (max-width:48rem){nav.main{-webkit-mask-image:linear-gradient(to right,transparent,#000 1rem,#000 calc(100% - 1.5rem),transparent);mask-image:linear-gradient(to right,transparent,#000 1rem,#000 calc(100% - 1.5rem),transparent)}.bar{gap:var(--space-3)}}
@media (max-width:40rem){.hbars li{grid-template-columns:1fr auto;row-gap:var(--space-1)}.hbars .hl{grid-column:1/-1;white-space:normal;overflow-wrap:anywhere}h1{font-size:1.5rem;line-height:2rem}
.card{padding:var(--space-4)}fieldset{padding:var(--space-4)}.block{margin-top:var(--space-6)}
.goal{flex-direction:column;gap:var(--space-1)}.goal .gs{text-align:left;max-width:none}}
/* Below 56rem a table with controls or many columns becomes one card per row. */
@media (max-width:56rem){table.cards thead,table.cards colgroup{display:none}table.cards,table.cards tbody{display:block}
table.cards tr{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1) var(--space-4);padding:var(--space-3) 0;border-bottom:1px solid var(--rule)}
table.cards td{display:block;border:0;padding:0;text-align:left}table.cards td:first-child{flex:1 1 100%;font-weight:600;overflow-wrap:anywhere}
table.cards td.wide{flex:1 1 100%}table.cards td[data-label]::before{content:attr(data-label) " ";color:var(--faint);font-size:var(--text-caption);font-weight:400}
table.cards td:empty{display:none}table.cards td.empty{font-weight:400}table.cards select{width:auto;max-width:100%}}
@media (prefers-reduced-motion:reduce){.toast{transform:translateX(-50%)}}
`;

/** What a Health-page job button says when its job answers: a plain sentence for each job and outcome (part of SCRIPT). */
export const JOB_MESSAGE = `
function jobMessage(job,r){r=r||{};const n=(x,one,many)=>Number(x||0).toLocaleString('en-IN')+' '+(Number(x)===1?one:many);
 if(job==='backup'){if(r.status==='not_configured')return "Backups aren't set up: this server has no R2 bucket connected, so nothing was saved.";
  if(r.status==='ok'){const b=Number(r.bytes||0);return 'Backed up'+(b?' ('+(b<1048576?Math.max(1,Math.round(b/1024))+' KB':(b/1048576).toFixed(1)+' MB')+')':'')+'.'}}
 if(job==='label-submit'){if(r.status==='submitted')return 'Sent '+n(r.requests,'item','items')+' to be labeled.';
  if(r.status==='nothing_to_do')return 'Nothing is waiting for a label.';
  if(r.status==='ai_off')return 'Nothing sent: AI labeling is off, or no API key is set.';
  if(r.status==='budget_reached')return 'Nothing sent: the monthly AI budget is used up.';
  if(r.status==='error')return 'Labels not sent: '+(r.error||'the request failed')}
 if(job==='label-poll'){if(!r.checked)return 'No label batches are running.';
  if(!r.ended)return n(r.checked,'batch is','batches are')+' still running.';
  const bad=(r.errored||0)+(r.expired||0)+(r.refused||0);return n(r.ended,'batch','batches')+' finished: '+n(r.succeeded,'label','labels')+' written'+(bad?', '+n(bad,'item','items')+' not labeled':'')+'.'}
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
const EXPIRED="Your sign-in has expired. Reload the page to sign in again.";
const pl=(n,one,many)=>Number(n).toLocaleString('en-IN')+' '+(n===1?one:many);
async function api(path,method='GET',body){let r;try{r=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})}catch{throw new Error(navigator.onLine===false?"You're offline.":EXPIRED)}if(r.redirected||r.type==='opaqueredirect')throw new Error(EXPIRED);let j=null;try{j=await r.json()}catch{if(r.ok)throw new Error(EXPIRED)}if(!r.ok)throw new Error((j&&(j.description||j.error))||('HTTP '+r.status));return j}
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
  else if(d.action==='revoke-token'){if(!confirm('Revoke this token? The device stops syncing until it is paired again.'))return;await api('/api/tokens/'+d.id,'DELETE',{});location.reload()}
  else if(d.action==='revoke-grant'){if(!confirm('Disconnect this app? It will need to sign in again.'))return;await api('/api/grants/'+encodeURIComponent(d.id),'DELETE',{});location.reload()}
  else if(d.action==='test-email'){const r=await api('/api/test-email','POST',{});toast(r.sent?'Test email sent':'Not sent: '+r.error)}
  else if(d.action==='job'){b.disabled=true;const r=await api('/api/jobs/'+d.job,'POST',{});toast(jobMessage(d.job,r));b.disabled=false}
 }catch(err){toast(err.message);b.disabled=false}});
document.addEventListener('change',(ev)=>{if(ev.target.id!=='ft')return;const t=ev.target.value;document.getElementById('fstop').hidden=t!=='domain';document.getElementById('facct').hidden=t!=='account'});
document.addEventListener('change',async(ev)=>{const s=ev.target.closest('[data-action=category]');if(!s)return;try{await api('/api/labels','POST',{target_type:s.dataset.type,target:s.dataset.target,category:s.value||null});toast('Saved')}catch(err){toast(err.message)}});
document.addEventListener('submit',async(ev)=>{const f=ev.target;if(!f.dataset.form)return;ev.preventDefault();const btn=f.querySelector('[type=submit]');btn&&(btn.disabled=true);
 try{
  if(f.dataset.form==='settings'){const base=JSON.parse(document.getElementById('settings-json').textContent);await api('/api/settings','PUT',readForm(f,base));toast('Settings saved');setTimeout(()=>location.reload(),600)}
  else if(f.dataset.form==='raw-settings'){await api('/api/settings','PUT',JSON.parse(f.querySelector('textarea').value));toast('Settings saved');setTimeout(()=>location.reload(),600)}
  else if(f.dataset.form==='forget'){const t=f.target_type.value;const target=t==='all'?'*':f.target.value.trim();
   const body={target_type:t,target};if(t==='domain'){const c=f.querySelector('input[name=stop]:checked');if(!c){toast('Choose whether to keep recording this site');return}body.stop_recording=c.value==='yes'}
   if(!f.sure.checked){toast('Tick the box to confirm');return}
   if(t==='all'){const c=prompt('Type "forget everything" to delete all recorded data.');if(c!=='forget everything')return;body.confirm=c}
   const r=await api('/api/forget','POST',body);toast('Forgotten: '+pl(r.visits,'visit','visits')+', '+pl(r.items,'item','items')+', '+pl(r.spans,'focus span','focus spans')+(r.excluded?". It won't be recorded from now on.":''));setTimeout(()=>location.reload(),1600)}
  else if(f.dataset.form==='list'){const r=await api('/api/lists/import','POST',{csv:f.csv.value,source:f.source.value});toast('Imported '+pl(r.imported,'domain','domains'))}
 }catch(err){toast(err.message)}finally{btn&&(btn.disabled=false)}});
{const nv=document.querySelector('nav.main'),na=nv&&nv.querySelector('[aria-current]');if(na&&nv.scrollWidth>nv.clientWidth)nv.scrollLeft=na.offsetLeft-(nv.clientWidth-na.offsetWidth)/2}
for(const el of document.querySelectorAll('[data-tz-select]')){try{const cur=el.dataset.value;for(const z of Intl.supportedValuesOf('timeZone')){const o=document.createElement('option');o.value=o.textContent=z;if(z===cur)o.selected=true;el.append(o)}}catch{}}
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
  // The Settings page has the switch in its own Appearance section; every other page has it at the foot.
  const foot = active === '/app/settings' ? '' : `<footer class="site"><span id="theme-l">Theme</span>${themeSwitch('theme-l')}</footer>`;
  const html = `<!doctype html><html lang="en" data-theme="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${THEME_COLOR.light}"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_COLOR.dark}"><meta name="color-scheme" content="light dark">
<link rel="preload" href="${FONT_FILES.sans}" as="font" type="font/woff2" crossorigin><link rel="preload" href="${FONT_FILES.serif}" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="robots" content="noindex"><title>${e(title)} · Rot Report</title><style>${CSS}</style>
<script nonce="${nonce}">${THEME_BOOT}</script></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="bar"><a class="brand" href="/app"><span class="mark" aria-hidden="true">${MARK_SVG}</span>Rot Report</a><nav class="main" aria-label="Sections"><ul>${nav}</ul></nav></div></header>
<main id="main">${banner}${body}</main>${foot}<div id="toast" class="toast" role="status" aria-live="polite"></div>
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
export function factsLabel(p: WeekPanels): string {
  const b = p.baseline.headline;
  const f = weekFraction(p);
  const cs = p.chosen_served;
  const known = cs.engaged_ms.chosen + cs.engaged_ms.served;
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
${row('Sources', e(int(p.headline.distinct_sources)), f < 1 ? '' : vsAmount(p.headline.distinct_sources, b?.distinct_sources))}
<p class="foot">${e(usualNote)}</p>
</section>`;
}

/** A column per day with a dashed line at your usual day (or this week's average before there is a usual). */
function dayBars(p: WeekPanels): string {
  const w = 336;
  const h = 132;
  const top = 18;
  const base = h - 20;
  const ms = p.intake.by_day.map((d) => d.ms);
  if (!ms.some((x) => x > 0)) return '<p class="empty">No time recorded on any day yet.</p>';
  const usualDay = p.baseline.headline?.engaged_ms ? p.baseline.headline.engaged_ms / 7 : null;
  const elapsed = ms.slice(0, Math.max(1, p.days_elapsed || 7));
  const avg = usualDay ?? (elapsed.length ? elapsed.reduce((a, x) => a + x, 0) / elapsed.length : 0);
  const max = Math.max(1, avg, ...ms);
  const y = (v: number) => base - (v / max) * (base - top);
  const bw = w / 7;
  const cols = p.intake.by_day
    .map((d, i) => {
      const future = !p.complete && i >= p.days_elapsed;
      const bh = base - y(d.ms);
      const x = i * bw + 7;
      const label = shortDay(d.day).split(' ')[0]!;
      return `<rect x="${x.toFixed(1)}" y="${(base - Math.max(bh, d.ms > 0 ? 2 : 0)).toFixed(1)}" width="${(bw - 14).toFixed(1)}" height="${Math.max(bh, d.ms > 0 ? 2 : 0).toFixed(1)}" rx="2" class="col"/>${future ? `<rect x="${x.toFixed(1)}" y="${base - 1}" width="${(bw - 14).toFixed(1)}" height="1" class="future"/>` : d.ms === 0 ? `<rect x="${x.toFixed(1)}" y="${base - 1}" width="${(bw - 14).toFixed(1)}" height="1" class="zero"/>` : ''}<text x="${(i * bw + bw / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" class="axis${future ? ' later' : ''}">${e(label)}</text>${d.ms > 0 ? `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${(base - bh - 5).toFixed(1)}" text-anchor="middle" class="val">${e(colMin(d.ms))}</text>` : ''}`;
    })
    .join('');
  const ay = y(avg).toFixed(1);
  const avgLabel = usualDay ? 'your usual day' : 'this week’s average';
  const alt = `Time spent each day: ${p.intake.by_day.map((d) => `${shortDay(d.day)} ${min(d.ms)}`).join(', ')}. Dashed line: ${avgLabel}, ${min(avg)}.`;
  return `<figure class="days"><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${e(alt)}">${cols}${avg > 0 ? `<line x1="0" x2="${w}" y1="${ay}" y2="${ay}" class="avg"/>` : ''}</svg>
${avg > 0 ? `<figcaption><span class="dash" aria-hidden="true"></span>${e(avgLabel)}, ${e(min(avg))}</figcaption>` : ''}</figure>`;
}

/** Sites with a thin bar under each name, longest first. */
function sourceList(p: WeekPanels): string {
  const rows = p.range.top_domains.slice(0, 8);
  if (!rows.length) return '<p class="empty">No sites yet.</p>';
  const max = Math.max(1, ...rows.map((r) => r.ms));
  return `<ol class="sources">${rows
    .map((r) => `<li><span class="sn brk">${host(r.domain)}</span><span class="st">${e(min(r.ms))}</span><span class="sb" aria-hidden="true"><span style="width:${((r.ms / max) * 100).toFixed(1)}%"></span></span></li>`)
    .join('')}</ol>`;
}

/** A target's value and where it stands: "13.7 min/day, 1 of 7 days" and on/off target, or "not enough data yet". */
export function goalStatus(t: TargetProgress): string {
  if (t.actual === null) return '<span class="nw">not enough data yet</span>';
  const value = t.unit === 'share' ? pct(t.actual) : `${e(String(t.actual))} ${e(t.unit)}`;
  return `<span class="nw">${value}</span>${t.days_met !== undefined ? `, <span class="nw">${t.days_met} of ${t.days} days</span>` : ''}${t.met === true ? '<span class="met">on target</span>' : t.met === false ? '<span class="off">off target</span>' : ''}`;
}

/** A folded section: its name, one figure that sums it up, and the detail inside. */
function detail(title: string, key: string, inner: string): string {
  return `<details class="more"><summary><span class="mt">${e(title)}</span><span class="mk">${e(key)}</span></summary><div class="mb">${inner}</div></details>`;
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
${hbars(p.intake.by_category.map((c) => ({ label: c.category, value: c.ms, text: min(c.ms), muted: c.category === 'unknown' })), 'Time spent by category')}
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
    { label: 'Partly read', value: p.depth.partial_ms, cls: 'k3', text: pct(articleTotal ? p.depth.partial_ms / articleTotal : null) },
    { label: 'Skimmed', value: p.depth.skim_ms, cls: 'k2', text: pct(p.depth.skim_share) },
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
    { label: 'Served', value: cs.impressions.served, cls: 'k2', text: int(cs.impressions.served) },
    { label: 'Hidden by Quiet Feed', value: cs.impressions.blocked, cls: 'k4', text: int(cs.impressions.blocked) },
    { label: 'Redirected', value: cs.impressions.redirect_blocked, cls: 'k3', text: int(cs.impressions.redirect_blocked) },
    { label: 'Unknown', value: cs.impressions.unknown, cls: 'k5', text: int(cs.impressions.unknown) },
  ], 'Feed posts by arrival')}
<h3>Time spent</h3>${stacked([
    { label: 'Chosen', value: cs.engaged_ms.chosen, cls: 'k1', text: min(cs.engaged_ms.chosen) },
    { label: 'Served', value: cs.engaged_ms.served, cls: 'k2', text: min(cs.engaged_ms.served) },
    { label: 'Redirected', value: cs.engaged_ms.redirect_blocked, cls: 'k3', text: min(cs.engaged_ms.redirect_blocked) },
    { label: 'Unknown', value: cs.engaged_ms.unknown, cls: 'k5', text: min(cs.engaged_ms.unknown) },
  ], 'Time spent by arrival')}
${cs.blocked_by.length ? `<h3>Hidden by Quiet Feed</h3>${hbars(cs.blocked_by.slice(0, 8).map((x) => ({ label: `${x.kind} (${x.filter})`, value: x.items, text: int(x.items) })), 'Hidden posts by kind and filter')}` : ''}
${coverageNote(cs.coverage_time, 'time spent (arrival)')}`);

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
<p class="cov"><a href="/app/goals">Edit goals</a></p></section>`;

  const letter = stored?.narrative
    ? `<div class="letter"><p>${keepDurations(stored.narrative)}</p>${stored.question ? `<p class="q"><span>A question for the week</span>${e(stored.question)}</p>` : ''}</div>`
    : stored?.narrative_note
      ? `<p class="cov">${e(stored.narrative_note)}</p>`
      : '';
  const nav = `<nav class="weeknav" aria-label="Weeks"><a class="btn" href="/app?week=${addDays(ws, -7)}" aria-label="Previous week">←</a>${ws < thisWeek ? `<a class="btn" href="/app?week=${addDays(ws, 7)}" aria-label="Next week">→</a>` : ''}<h1>${current ? 'This week' : 'Week of'} ${e(shortRange(p))}</h1>${ws < thisWeek ? '<a class="btn" href="/app">This week</a>' : ''}</nav>`;
  const notices = `${p.baseline.building && p.has_data ? `<p class="banner">${e(baselineSentence(p))}</p>` : ''}${budget.reached ? `<p class="banner">The monthly AI budget ($${budget.cap.toFixed(2)}) is used up: labeling is paused until next month. Categories and topics will be partial.</p>` : ''}`;
  const body = `${nav}${notices}
<div class="report">
<div class="lead-col"><p class="lead">${keepDurations(leadSentence(p, current))}</p>${!p.has_data && current ? '<p class="letter">Once a paired browser or phone sends something, this page fills in. <a href="/app/devices">Pair a device</a></p>' : letter}</div>
<div class="facts-col">${factsLabel(p)}</div>
<div class="rest-col">
<section class="block"><h2>Day by day</h2>${dayBars(p)}</section>
<section class="block"><h2>Where the time went</h2>${sourceList(p)}</section>
${goals}
<section class="block"><h2>More detail</h2>${chosen}${checking}${depth}${focus}${range}${intake}${quality}${fresh}</section>
</div></div>`;
  return { title: 'Week', body };
}

async function sourcesPage(env: Env, settings: Settings, url: URL) {
  const tz = settings.home_tz;
  let ws: string;
  try {
    ws = resolveWeek(settings, url.searchParams.get('week') ?? undefined, 'current');
  } catch {
    ws = weekStartOf(Date.now(), tz);
  }
  const wb = weekBounds(ws, tz);
  const since = wb.start - 21 * 86_400_000;
  const { results: domains } = await env.DB
    .prepare(
      `SELECT v.domain, sum(v.engaged_ms) AS ms, count(*) AS visits, l.category, l.category_origin, l.valued
       FROM visit v LEFT JOIN label l ON l.target_type = 'domain' AND l.target = v.domain
       WHERE v.started_at >= ? AND v.started_at < ? GROUP BY v.domain ORDER BY ms DESC LIMIT 60`
    )
    .bind(since, wb.end)
    .all<{ domain: string; ms: number; visits: number; category: string | null; category_origin: string | null; valued: number | null }>();
  const { results: accounts } = await env.DB
    .prepare(
      `SELECT i.platform || ':' || i.author AS account, count(*) AS items, sum(i.dwell_ms) AS dwell, l.valued
       FROM item i LEFT JOIN label l ON l.target_type = 'account' AND l.target = i.platform || ':' || i.author
       WHERE i.first_seen_at >= ? AND i.first_seen_at < ? AND i.author IS NOT NULL AND i.blocked_by IS NULL
         AND i.platform NOT IN (${NON_SOURCE_PLATFORMS.map((p) => `'${p}'`).join(',')})
       GROUP BY 1 ORDER BY items DESC LIMIT 60`
    )
    .bind(since, wb.end)
    .all<{ account: string; items: number; dwell: number; valued: number | null }>();
  const tagButtons = (type: string, target: string, valued: number | null) =>
    `<span class="tags" role="group" aria-label="Tag ${e(target)}"><button data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="true" data-label="Valued" aria-pressed="${valued === 1}">Valued</button> <button data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="false" data-label="Low value" aria-pressed="${valued === 0}">Low value</button> <button data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="null" data-label="Clear" aria-pressed="false">Clear</button></span>`;
  const catSelect = (domain: string, cat: string | null, origin: string | null) =>
    `<select data-action="category" data-type="domain" data-target="${e(domain)}" aria-label="Category for ${e(domain)}"><option value="">${cat && origin !== 'user' ? `${e(cap(cat))} (automatic)` : 'Not set'}</option>${CATEGORIES.map((c) => `<option value="${c}"${origin === 'user' && cat === c ? ' selected' : ''}>${cap(c)}</option>`).join('')}</select>`;
  const body = `<h1>Sources</h1><p class="lede">The last four weeks up to ${e(rangeLabel({ days: wb.days } as WeekPanels))}. Tag what you value; set a category to override rules and AI labels.</p>
<div class="grid"><section class="card wide"><h2>Sites</h2><div class="tablewrap"><table class="cards fixed"><colgroup><col><col class="c-num"><col class="c-cat"><col class="c-tag"></colgroup><thead><tr><th>Site</th><th class="num">Time</th><th>Category</th><th>Your tag</th></tr></thead><tbody>
${domains.map((d) => `<tr><td class="brk">${e(d.domain)}</td><td class="num">${min(d.ms)}</td><td>${catSelect(d.domain, d.category, d.category_origin)}</td><td>${tagButtons('domain', d.domain, d.valued)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No visits yet.</td></tr>'}
</tbody></table></div></section>
<section class="card wide"><h2>Accounts in feeds</h2><div class="tablewrap"><table class="cards fixed"><colgroup><col><col class="c-num"><col class="c-num"><col class="c-tag"></colgroup><thead><tr><th>Account</th><th class="num">Items seen</th><th class="num">Dwell</th><th>Your tag</th></tr></thead><tbody>
${accounts.map((a) => `<tr><td class="brk">${e(a.account)}</td><td class="num" data-label="Items">${int(a.items)}</td><td class="num" data-label="Dwell">${min(a.dwell)}</td><td class="wide">${tagButtons('account', a.account, a.valued)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No feed items yet.</td></tr>'}
</tbody></table></div></section></div>`;
  return { title: 'Sources', body };
}

function goalsPage(settings: Settings, p: WeekPanels | null) {
  const targets = JSON.stringify(settings.goals.targets, null, 2);
  const progress = p
    ? shownTargets(p).map((t) => `<div class="goal"><div>${host(t.label)}</div><div class="gs">${goalStatus(t)}</div></div>`).join('')
    : '';
  const body = `<h1>Goals</h1><p class="lede">Everything here is yours to define. Actual values are shown next to every target from the first week.</p>
<div class="grid"><section class="card"><h2>This week so far</h2>${progress || '<p class="empty">No targets yet.</p>'}</section>
<section class="card"><h2>Edit</h2><form data-form="settings">
<label for="more">More of <span class="hint">topics, one per line</span></label><textarea id="more" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="goals.more_of" data-type="lines">${e(settings.goals.more_of.join('\n'))}</textarea>
<label for="less">Less of <span class="hint">topics, one per line</span></label><textarea id="less" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="goals.less_of" data-type="lines">${e(settings.goals.less_of.join('\n'))}</textarea>
<label for="targets">Targets <span class="hint">JSON list; kinds: category_minutes_per_day, domain_minutes_per_day, long_reads_per_week, chosen_share, checks_per_day, no_feeds_before</span></label>
<textarea id="targets" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="goals.targets" data-type="json" style="min-height:14rem">${e(targets)}</textarea>
<p class="hint">Topics come from this list (Settings → Topics): ${e(settings.topics.join(', '))}</p>
<button type="submit" class="primary">Save goals</button></form></section></div>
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
  const body = `<h1>Devices and access</h1><p class="lede">Devices hold send-only tokens: they can upload records and read settings, never your data. Apps that read (Claude, via MCP) sign in with OAuth.</p>
<div class="grid">
<section class="card"><h2>Pair a device</h2><label for="pair-name">Device name</label><input id="pair-name" type="text" maxlength="80" placeholder="e.g. Pixel, Brave desktop" autocomplete="off">
<p><button class="primary" data-action="pair-here">Pair this browser</button> <button data-action="pair">Code for another device</button></p><div id="pair-out" hidden><p class="code" aria-live="polite"></p><p class="exp hint"></p><p class="hint how"></p></div><div id="rr-pair-offer" hidden></div></section>
<section class="card"><h2>Send-only token for a script</h2><label for="token-name">Name</label><input id="token-name" type="text" maxlength="80" autocomplete="off">
<p><button data-action="token">Create token</button></p><div id="token-out" hidden><p class="hint">Shown once. Copy it now.</p><p><code style="word-break:break-all"></code></p></div></section>
<section class="card wide"><h2>Devices</h2><div class="tablewrap"><table class="cards"><thead><tr><th>Device</th><th>Source</th><th>Collector</th><th>Time zone</th><th>Last sync</th></tr></thead><tbody>
${devices.map((d) => `<tr><td class="brk">${e((d.token_id && tokenName.get(d.token_id)) || d.device_id.slice(-8))}</td><td>${e(d.source ?? '–')}</td><td class="brk" data-label="Collector">${e(d.collector_version)}</td><td class="brk">${e(d.tz)}</td><td data-label="Last sync">${dateTime(d.last_seen_at, tz)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No device has synced yet.</td></tr>'}
</tbody></table></div></section>
<section class="card wide"><h2>Tokens</h2><div class="tablewrap"><table class="cards"><thead><tr><th>Name</th><th>Created</th><th>Last used</th><th>Status</th><th></th></tr></thead><tbody>
${tokens.map((t) => `<tr><td class="brk">${e(t.name)}${t.reported_name && t.reported_name !== t.name ? ` <span class="hint">(reports “${e(t.reported_name)}”)</span>` : ''}</td><td data-label="Created">${dateTime(t.created_at, tz)}</td><td data-label="Last used">${dateTime(t.last_used_at, tz)}</td><td>${t.revoked_at ? `revoked ${dateTime(t.revoked_at, tz)}` : 'active'}</td><td>${t.revoked_at ? '' : `<button class="small danger" data-action="revoke-token" data-id="${e(t.id)}">Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No tokens yet.</td></tr>'}
</tbody></table></div></section>
<section class="card wide"><h2>Connected apps (OAuth)</h2><p class="hint">Full read access. A connection unused for 30 days lapses on its own.</p><div class="tablewrap"><table class="cards"><thead><tr><th>App</th><th>Connected</th><th>Scope</th><th></th></tr></thead><tbody>
${grants.map((g) => `<tr><td class="brk">${e(g.name)}</td><td data-label="Connected">${dateTime(g.createdAt * 1000, tz)}</td><td class="brk" data-label="Scope">${e(g.scope.join(' '))}</td><td><button class="small danger" data-action="revoke-grant" data-id="${e(g.id)}">Disconnect</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No apps connected. Add <code>/mcp</code> on this server as a connector in Claude.</td></tr>'}
</tbody></table></div></section></div>`;
  return { title: 'Devices', body };
}

function settingsPage(settings: Settings) {
  const s = settings;
  const num = (path: string, label: string, value: number, hint = '', step = 'any') =>
    `<div><label for="${path}">${e(label)}${hint ? ` <span class="hint">${e(hint)}</span>` : ''}</label><input id="${path}" type="number" inputmode="${step === '1' ? 'numeric' : 'decimal'}" step="${step}" data-path="${path}" data-type="num" value="${value}"></div>`;
  const th = s.thresholds;
  const body = `<h1>Settings</h1><p class="lede">Devices pick up exclusions, text policies, caps and thresholds within 6 hours.</p>
<fieldset class="appearance"><legend id="theme-l">Appearance</legend><div class="pick">${themeSwitch('theme-l')}<p class="hint">Auto follows your system. Kept in this browser only.</p></div></fieldset>
<form data-form="settings">
<fieldset><legend>Time and email</legend><div class="row">
<div class="whole"><label for="tz">Home time zone</label><select id="tz" data-path="home_tz" data-type="str" data-tz-select data-value="${e(s.home_tz)}"><option value="${e(s.home_tz)}">${e(s.home_tz)}</option></select></div>
${num('schedule.email_hour', 'Weekly email (Monday, hour)', s.schedule.email_hour, '0–23', '1')}
${num('schedule.label_hour', 'Nightly labeling (hour)', s.schedule.label_hour, '0–23', '1')}
${num('schedule.daily_hour', 'Daily health check (hour)', s.schedule.daily_hour, '0–23', '1')}
</div><label class="check"><input type="checkbox" data-path="schedule.email_enabled" data-type="bool"${s.schedule.email_enabled ? ' checked' : ''}> Send the weekly email</label>
<p><button type="button" data-action="test-email">Send a test email</button></p></fieldset>

<fieldset><legend>AI labeling and narrative</legend>
<label class="check"><input type="checkbox" data-path="ai.enabled" data-type="bool"${s.ai.enabled ? ' checked' : ''}> Use the Claude API (your own key)</label>
<div class="row">${num('ai.monthly_budget_usd', 'Monthly budget (USD)', s.ai.monthly_budget_usd, 'hard cap')}
<div><label for="lm">Labeling model</label><input id="lm" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="ai.label_model" data-type="str" value="${e(s.ai.label_model)}"></div>
<div><label for="nm">Narrative model</label><input id="nm" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="ai.narrative_model" data-type="str" value="${e(s.ai.narrative_model)}"></div>
<div><label for="le">Labeling effort</label><select id="le" data-path="ai.label_effort" data-type="str">${['low', 'medium', 'high'].map((x) => `<option value="${x}"${x === s.ai.label_effort ? ' selected' : ''}>${cap(x)}</option>`).join('')}</select></div>
<div><label for="ne">Narrative effort</label><select id="ne" data-path="ai.narrative_effort" data-type="str">${['low', 'medium', 'high'].map((x) => `<option value="${x}"${x === s.ai.narrative_effort ? ' selected' : ''}>${cap(x)}</option>`).join('')}</select></div>
${num('ai.max_chars_per_target', 'Max characters sent per item', s.ai.max_chars_per_target, '', '1')}</div>
<label>Never send these categories to the Claude API</label><div class="row">${CATEGORIES.map((c) => `<label class="check"><input type="checkbox" data-group="ai.categories_off" value="${c}"${s.ai.categories_off.includes(c) ? ' checked' : ''}> ${c}</label>`).join('')}</div>
<input type="hidden" data-path="ai.categories_off" data-type="checks">
<p class="hint">Never sent, whatever you choose here: excluded and private pages, domains with text policy “none”, and items Quiet Feed blocked. Text already sent to Anthropic can't be recalled by deleting it here.</p></fieldset>

<fieldset><legend>Exclusions and text</legend><div class="row">
<div><label for="ex">Never record these sites <span class="hint">one per line</span></label><textarea id="ex" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="exclusions.extra_hosts" data-type="lines">${e(s.exclusions.extra_hosts.join('\n'))}</textarea></div>
<div><label for="al">Record these default-excluded sites anyway <span class="hint">one per line</span></label><textarea id="al" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="exclusions.allowed_hosts" data-type="lines">${e(s.exclusions.allowed_hosts.join('\n'))}</textarea></div>
</div><div class="row"><div><label for="tpd">Default text policy</label><select id="tpd" data-path="text_policy.default" data-type="str">${(['full', 'title_only', 'none'] as const).map((x) => `<option value="${x}"${x === s.text_policy.default ? ' selected' : ''}>${TEXT_POLICY_NAMES[x]}</option>`).join('')}</select></div></div>
<label for="tp">Per-site text policy <span class="hint">“domain = full | title_only | none”, one per line</span></label><textarea id="tp" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="text_policy.domains" data-type="policies">${e(Object.entries(s.text_policy.domains).map(([k, v]) => `${k} = ${v}`).join('\n'))}</textarea>
<div class="row">${num('caps.title', 'Title cap', s.caps.title, 'max 300', '1')}${num('caps.excerpt', 'Excerpt cap', s.caps.excerpt, 'max 500', '1')}${num('caps.item_text', 'Feed item text cap', s.caps.item_text, 'max 4,000', '1')}</div></fieldset>

<fieldset><legend>Classification</legend>
<label for="rules">Rules <span class="hint">“domain category [topic, topic]”, one per line; subdomains match</span></label><textarea id="rules" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="rules" data-type="rules" style="min-height:10rem">${e(s.rules.map((r) => `${r.domain} ${r.category}${r.topics?.length ? ` ${r.topics.join(', ')}` : ''}`).join('\n'))}</textarea>
<label for="topics">Topics <span class="hint">the vocabulary for labels and goals, one per line</span></label><textarea id="topics" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="topics" data-type="lines">${e(s.topics.join('\n'))}</textarea></fieldset>

<fieldset><legend>Thresholds</legend><div class="row">
${num('thresholds.idle_ms', 'Idle cut-off (ms)', th.idle_ms)}${num('thresholds.idle_article_ms', 'Idle cut-off on articles (ms)', th.idle_article_ms)}${num('thresholds.wpm', 'Reading speed (wpm)', th.wpm)}
${num('thresholds.read_time_frac', 'Read: share of expected time', th.read_time_frac)}${num('thresholds.read_scroll_pct', 'Read: scroll %', th.read_scroll_pct)}
${num('thresholds.partial_time_frac', 'Partly read: share of time', th.partial_time_frac)}${num('thresholds.partial_scroll_pct', 'Partly read: scroll %', th.partial_scroll_pct)}
${num('thresholds.seen_visible_frac', 'Seen: visible share', th.seen_visible_frac)}${num('thresholds.seen_after_ms', 'Seen after (ms)', th.seen_after_ms)}
${num('thresholds.visit_close_ms', 'Close a visit after (ms)', th.visit_close_ms)}${num('thresholds.check_gap_ms', 'Check gap (ms)', th.check_gap_ms)}${num('thresholds.session_gap_ms', 'Session gap (ms)', th.session_gap_ms)}
${num('thresholds.long_read_words', 'Long read (words)', th.long_read_words)}${num('thresholds.late_night_start_hour', 'Late night from (hour)', th.late_night_start_hour)}${num('thresholds.late_night_end_hour', 'Late night until (hour)', th.late_night_end_hour)}
${num('thresholds.stretch_min_ms', 'Long focused stretch (ms)', th.stretch_min_ms)}
</div></fieldset>

<fieldset><legend>Limits and health</legend><div class="row">
${num('quotas.records_per_day', 'Records per token per day', s.quotas.records_per_day, '', '1')}${num('quotas.bytes_per_day', 'Bytes per token per day', s.quotas.bytes_per_day, '', '1')}
${num('canary.drop_frac', 'Canary: alert on a drop of', s.canary.drop_frac, '0.5 = 50%')}${num('canary.window_days', 'Canary window (days)', s.canary.window_days, '', '1')}${num('canary.min_engaged_min', 'Canary: min feed minutes a day', s.canary.min_engaged_min)}
</div></fieldset>
<p><button type="submit" class="primary">Save settings</button></p></form>
<details><summary>Edit as JSON (model prices, everything)</summary><form data-form="raw-settings"><textarea aria-label="Settings JSON" autocapitalize="none" autocorrect="off" spellcheck="false" style="min-height:24rem">${e(JSON.stringify(s, null, 2))}</textarea><p><button type="submit">Save JSON</button></p></form></details>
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
      return `<tr><td>${e(pl)} ${alert ? '<span class="pill alert">check adapter</span>' : '<span class="pill">ok</span>'}</td><td class="num" data-label="Items/min">${last ? n1(rate(last)) : '–'}</td><td class="num" data-label="Feed min">${last ? int(last.engaged_feed_ms / 60000) : '–'}</td><td class="num" data-label="Surface known">${last && last.visits ? pct(1 - last.unknown_surface_visits / last.visits) : '–'}</td><td class="wide" data-label="Last 14 days">${days.map((d) => n1(rate(d))).join(' · ')}</td></tr>`;
    })
    .join('');
  const labelRows = h.labels as { target_type: string; state: string; n: number }[];
  const labelSummary = ['url', 'item', 'domain'].map((t) => {
    const rows = labelRows.filter((r) => r.target_type === t);
    const total = rows.reduce((a, r) => a + r.n, 0);
    const done = rows.find((r) => r.state === 'done')?.n ?? 0;
    return { t, total, done, rows };
  });
  const body = `<h1>Health</h1><p class="lede">Sync, adapters, labeling and spend.</p>
${openAlerts.length ? `<p class="banner">${openAlerts.map((a) => `${e(a.platform)}: ${a.metric === 'items_per_feed_minute' ? 'items per feed minute' : 'share of feed visits with a known surface'} fell to ${a.value.toFixed(2)} on ${e(a.day)} (14-day median ${a.median.toFixed(2)})${a.emailed_at ? ', emailed' : ''}.`).join('<br>')}<br>${openAlerts.length === 1 ? 'The site' : 'These sites'} may have changed ${openAlerts.length === 1 ? 'its layout: fix and publish its definition' : 'their layout: fix and publish their definitions'}.</p>` : ''}
<div class="grid">
<section class="card"><h2>AI spend, ${e(b.month)}</h2>${stacked([
    { label: 'Spent', value: b.spent, cls: 'k1', text: usd(b.spent) },
    { label: 'Running batches (estimate)', value: b.reserved, cls: 'k3', text: usd(b.reserved) },
    { label: 'Left', value: Math.max(0, b.cap - b.spent - b.reserved), cls: 'k5', text: usd(Math.max(0, b.cap - b.spent - b.reserved)) },
  ], 'AI spend against the monthly budget')}
<p>${b.reached ? '<strong>Budget reached: labeling is paused until next month.</strong>' : `Budget ${usd(b.cap)} a month.`} ${h.ai_configured ? '' : 'AI is off or no API key is set.'}</p>
<p><button class="small" data-action="job" data-job="label-submit">Submit labels now</button> <button class="small" data-action="job" data-job="label-poll">Check batches</button></p></section>
<section class="card"><h2>Label coverage</h2>${labelSummary.map((l) => `<h3>${l.t === 'url' ? 'Pages' : l.t === 'item' ? 'Feed items' : 'Sites'}</h3><p>${int(l.done)} of ${int(l.total)} labeled${l.rows.filter((r) => r.state !== 'done').map((r) => ` · ${int(r.n)} ${e(r.state)}`).join('')}</p>`).join('')}</section>
<section class="card wide"><h2>Adapters</h2><p class="hint">Items per feed minute, daily. An alert fires when a day falls below ${pct(1 - settings.canary.drop_frac)} of the ${settings.canary.window_days}-day median.</p><div class="tablewrap"><table class="cards"><thead><tr><th>Site</th><th class="num">Items/min</th><th class="num">Feed min</th><th class="num">Surface known</th><th>Last 14 days</th></tr></thead><tbody>${canaryRows || '<tr><td colspan="5" class="empty">No data yet; the check runs daily.</td></tr>'}</tbody></table></div>
<p><button class="small" data-action="job" data-job="daily">Run the daily check now</button></p></section>
<section class="card"><h2>Backups</h2><p class="lede">A full copy of the database goes to your R2 bucket every week (newest 12 kept). Restore steps are in docs/SELF-HOSTING.md.</p><p><button class="small" data-action="job" data-job="backup">Back up now</button></p></section>
<section class="card wide"><h2>Devices</h2><div class="tablewrap"><table class="cards"><thead><tr><th>Device</th><th>Collector</th><th>Last sync</th></tr></thead><tbody>${(h.devices as { device_id: string; token_name: string | null; collector_version: string; last_seen_at: number; revoked_at: number | null }[]).map((d) => `<tr><td class="brk">${e(d.token_name ?? d.device_id.slice(-8))}${d.revoked_at ? ' (revoked)' : ''}</td><td class="brk" data-label="Collector">${e(d.collector_version)}</td><td data-label="Last sync">${dateTime(d.last_seen_at, tz)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No device has synced yet.</td></tr>'}</tbody></table></div></section>
<section class="card"><h2>Ingest errors, 7 days</h2>${(h.ingest_errors as { reason: string; count: number; last_at: number }[]).length ? `<div class="tablewrap"><table><tbody>${(h.ingest_errors as { reason: string; count: number; last_at: number }[]).map((r) => `<tr><td class="brk">${e(r.reason)}</td><td class="num">${int(r.count)}</td><td class="num">${dateTime(r.last_at, tz)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">None.</p>'}</section>
<section class="card wide"><h2>Label batches</h2>${(h.batches as { id: number; status: string; request_count: number; submitted_at: number; succeeded: number; errored: number; expired: number; refused: number; cost_usd: number; kind: string; error: string | null }[]).length ? `<div class="tablewrap"><table class="cards"><thead><tr><th>Submitted</th><th>Status</th><th class="num">Requests</th><th class="num">Cost</th></tr></thead><tbody>${(h.batches as { id: number; status: string; request_count: number; submitted_at: number; succeeded: number; errored: number; expired: number; refused: number; cost_usd: number; kind: string; error: string | null }[]).map((x) => `<tr><td>${dateTime(x.submitted_at, tz)}${x.kind === 'retry' ? ' (retry)' : ''}</td><td class="brk wide">${e(x.status)}${x.status === 'ended' ? ` · ${int(x.succeeded)} ok, ${int(x.errored)} errored, ${int(x.expired)} expired, ${int(x.refused)} declined` : ''}${x.error ? ` · ${e(x.error)}` : ''}</td><td class="num" data-label="Requests">${int(x.request_count)}</td><td class="num" data-label="Cost">${usd(x.cost_usd)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">None yet.</p>'}</section>
<section class="card wide"><h2>Scheduled jobs</h2><div class="tablewrap"><table class="cards"><thead><tr><th>Job</th><th>Period</th><th>Finished</th><th>Result</th></tr></thead><tbody>${(h.jobs as { job: string; period: string; finished_at: number | null; result: string | null }[]).map((j) => `<tr><td>${e(j.job)}</td><td data-label="Period">${e(j.period)}</td><td data-label="Finished">${dateTime(j.finished_at, tz)}</td><td class="wide"><code style="font-size:.75rem;word-break:break-all">${e((j.result ?? '').slice(0, 160))}</code></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No runs yet.</td></tr>'}</tbody></table></div></section>
</div>`;
  return { title: 'Health', body };
}

async function dataPage(env: Env, settings: Settings) {
  const { results: deletions } = await env.DB.prepare('SELECT target_type, target, at FROM deletion ORDER BY id DESC LIMIT 20').all<{ target_type: string; target: string; at: number }>();
  const lists = await env.DB.prepare('SELECT source, count(*) AS n FROM list_entry GROUP BY source').all<{ source: string; n: number }>();
  const body = `<h1>Your data</h1><p class="lede">Everything is kept until you delete it. Export it any time.</p>
<div class="grid">
<section class="card"><h2>Export</h2><p><a class="btn primary" href="/api/export?format=json" download>Everything (JSON)</a></p>
<p>CSV, one table per file:</p><p>${EXPORT_TABLES.map((t) => `<a class="btn" href="/api/export?format=csv&amp;table=${t}" download>${t.replace(/_/g, ' ')}</a>`).join(' ')}</p></section>
<section class="card"><h2>Forget</h2><form data-form="forget">
<label for="ft">What</label><select id="ft" name="target_type"><option value="domain">A site (and its subdomains)</option><option value="account">A feed account (e.g. x:someone)</option><option value="day">A day (YYYY-MM-DD)</option><option value="visit">One visit (id)</option><option value="all">Everything</option></select>
<label for="fv">Which</label><input id="fv" name="target" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="example.com">
<fieldset id="fstop"><legend>And from now on?</legend>
<label class="check"><input type="radio" name="stop" value="no"> Keep recording it: only delete what's recorded so far</label>
<label class="check"><input type="radio" name="stop" value="yes"> Stop recording it too (adds it to your excluded sites)</label></fieldset>
<p class="hint" id="facct" hidden>Only past posts from this account are deleted. Blocking an account from future recording isn't supported yet.</p>
<label class="check"><input type="checkbox" name="sure"> I understand this deletes the records, their labels, aggregates and search index, tells my devices to drop anything still buffered, and replaces every backup with a fresh one without it.</label>
<p class="hint">Text already sent to the Claude API for labeling can't be recalled by deleting it here (Anthropic's data retention applies).</p>
<p><button type="submit" class="danger">Forget</button></p></form>
${deletions.length ? `<details><summary>Recent deletions</summary><div class="tablewrap"><table><tbody>${deletions.map((d) => `<tr><td>${e(d.target_type)}</td><td class="brk">${e(d.target)}</td><td class="num">${dateTime(d.at, settings.home_tz)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}</section>
<section class="card"><h2>Quality lists</h2><p class="hint">Import domain ratings (for example Lin et al.'s news-domain quality scores) as CSV: <code>domain,quality[,lean]</code>, quality 0–1 or 0–100. Lists rank below your rules and tags, above AI labels.</p>
<p class="brk">${lists.results.map((l) => `${e(l.source)}: ${plural(l.n, 'domain', 'domains')}`).join('<br>') || 'No list imported.'}</p>
<form data-form="list"><label for="ls">Source name</label><input id="ls" name="source" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" value="lin-2023"><label for="lc">CSV</label><textarea id="lc" autocapitalize="none" autocorrect="off" spellcheck="false" name="csv" placeholder="nytimes.com,0.85"></textarea><p><button type="submit">Import</button></p></form></section>
<section class="card"><h2>Weekly email</h2><p><a class="btn" href="/app/email">Preview last week's email</a></p><p><button class="small" data-action="job" data-job="weekly">Send last week's summary now</button></p></section>
</div>`;
  return { title: 'Your data', body };
}

async function searchPage(env: Env, url: URL) {
  const q = (url.searchParams.get('q') ?? '').slice(0, 200);
  const r = q ? await search(env.DB, q, null, 50) : null;
  const body = `<h1>Search</h1><form method="get" action="/app/search" role="search"><label for="q">Titles, excerpts and feed item text</label><input id="q" type="search" name="q" value="${e(q)}" enterkeyhint="search"${q ? '' : ' autofocus'}></form>
${r ? `<div class="grid" style="margin-top:1rem"><section class="card brk"><h2>Pages (${r.visits.length >= 50 ? 'first 50' : r.visits.length})</h2>${(r.visits as { url: string; title: string; domain: string; snippet: string; started_at: string }[]).map((v) => `<p><a href="${e(v.url)}" rel="noreferrer noopener" target="_blank">${e(v.title || v.url)}</a><br><span class="hint">${e(v.domain)} · ${e(v.started_at.slice(0, 10))}</span><br>${e(v.snippet)}</p>`).join('') || '<p class="empty">No pages.</p>'}</section>
<section class="card brk"><h2>Feed items (${r.items.length >= 50 ? 'first 50' : r.items.length})</h2>${(r.items as { platform: string; author: string | null; snippet: string; first_seen_at: string; kind: string }[]).map((i) => `<p><strong>${e(i.platform)}:${e(i.author ?? '?')}</strong> <span class="hint">${e(i.kind)} · ${e(i.first_seen_at.slice(0, 10))}</span><br>${e(i.snippet)}</p>`).join('') || '<p class="empty">No feed items.</p>'}</section></div>` : ''}`;
  return { title: 'Search', body };
}

const PLATFORM_NAMES: Record<string, string> = { x: 'X', instagram: 'Instagram' };

/** Posts saved with Quiet Feed's Save (decided 12-19), newest save first, 50 a page. */
async function bookmarksPage(env: Env, settings: Settings, url: URL) {
  const platform = url.searchParams.get('platform') ?? '';
  const pf = platform in PLATFORM_NAMES ? platform : '';
  const cursor = (url.searchParams.get('after') ?? '').slice(0, 100) || undefined;
  const r = await bookmarks(env.DB, { platform: pf || undefined, limit: 50, cursor, full_text: true });
  const tz = settings.home_tz;
  const qs = (o: Record<string, string>) => {
    const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v));
    const s = p.toString();
    return s ? `?${s}` : '';
  };
  const filters = ([['', 'All'], ...Object.entries(PLATFORM_NAMES)] as [string, string][])
    .map(([id, label]) => `<a class="btn small"${id === pf ? ' aria-current="page"' : ''} href="/app/bookmarks${e(qs({ platform: id }))}">${e(label)}</a>`)
    .join(' ');
  const rows = r.bookmarks
    .map((b) => {
      const who = `${e(PLATFORM_NAMES[b.platform] ?? b.platform)}${b.author ? ` · ${e(b.author)}` : ''}`;
      const link = b.url && /^https?:\/\//.test(b.url) ? `<a href="${e(b.url)}" rel="noreferrer noopener" target="_blank">Open post</a>` : '';
      return `<li class="card brk"><p><strong>${who}</strong> <span class="hint">saved ${dateTime(Date.parse(b.saved_at), tz)}${b.category ? ` · ${e(b.category)}` : ''}</span></p>${b.text ? (b.text.length > 280 ? `<p class="short">${e(b.text.slice(0, 260).trimEnd())}…</p><details><summary>Show all</summary><p>${e(b.text)}</p></details>` : `<p>${e(b.text)}</p>`) : ''}${link ? `<p>${link}</p>` : ''}</li>`;
    })
    .join('');
  const empty = cursor
    ? '<p class="empty">No more bookmarks.</p>'
    : '<p class="empty">No bookmarks yet. Posts you save with Quiet Feed’s Save on X or Instagram show up here.</p>';
  const body = `<h1>Bookmarks</h1><p class="hint">Posts you saved with Quiet Feed, newest first. Text follows your text settings.</p><p>${filters}</p>
${rows ? `<ul class="bookmarks">${rows}</ul>` : empty}
${r.next_cursor ? `<p><a class="btn" href="/app/bookmarks${e(qs({ platform: pf, after: r.next_cursor }))}">Older</a></p>` : ''}`;
  return { title: 'Bookmarks', body };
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
      page = goalsPage(settings, await computeWeek(env.DB, settings));
      break;
    case '/app/devices':
      page = await devicesPage(env, settings, identity.email);
      break;
    case '/app/settings':
      page = settingsPage(settings);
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
    case '/app/bookmarks':
      page = await bookmarksPage(env, settings, url);
      break;
    case '/app/email': {
      const ws = addDays(weekStartOf(Date.now(), settings.home_tz), -7);
      const p = await computeWeek(env.DB, settings, ws);
      const stored = await getStoredSummary(env.DB, ws);
      const mail = renderWeeklyEmail(env.PUBLIC_ORIGIN, p, { narrative: stored?.narrative ?? null, question: stored?.question ?? null, note: stored?.narrative_note ?? 'The narrative is written on Monday morning.' });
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
