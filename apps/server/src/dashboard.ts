/** Server-rendered dashboard at /app (PRD §10.3). Descriptive language, no scores, coverage on every classified share. */
import { budgetState } from './ai';
import { healthData } from './api';
import type { Env } from './env';
import { EXPORT_TABLES } from './export';
import { getIdentity } from './identity';
import { resolveWeek } from './mcp-tools';
import { type Coverage, type WeekPanels, computeWeek } from './panels';
import { bookmarks, search } from './queries';
import { CATEGORIES, NON_SOURCE_PLATFORMS, type Settings, loadSettings } from './settings';
import { addDays, formatClock, formatMinutes, weekBounds, weekStartOf } from './time';
import { listMachineTokens } from './tokens';
import { escapeHtml as e } from './util';
import { baselineSentence, getStoredSummary, headlineRows, renderWeeklyEmail } from './weekly';

// ------------------------------------------------------------------------------------------- formatting

const pct = (x: number | null | undefined, digits = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(digits)}%`);
const min = (ms: number) => formatMinutes(ms);
const n1 = (x: number | null | undefined) => (x === null || x === undefined ? '–' : (Math.round(x * 10) / 10).toString());
/** Counts and money grouped for an Indian reader (12,843; 1,28,431), the user's locale. */
const NUM = new Intl.NumberFormat('en-IN');
const int = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : NUM.format(Math.round(x)));
const usd = (x: number) => `$${x.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;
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

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2129;--muted:#5d6673;--faint:#8b939e;--line:#e3e6ea;--accent:#3b5bdb;--accent-ink:#fff;
--c1:#3b5bdb;--c2:#d9822b;--c3:#7b61c9;--c4:#8b939e;--c5:#c5cad1;--good:#2b8a5e;--track:#eceef1;--warn-bg:#fff6e0;--warn:#7a5300;--ease-out:cubic-bezier(.23,1,.32,1)}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e7e9ec;--muted:#a3abb6;--faint:#7c8591;--line:#2a2f39;--accent:#7f9cff;--accent-ink:#0f1115;
--c1:#7f9cff;--c2:#f0a35e;--c3:#ab95ee;--c4:#7c8591;--c5:#4a515c;--good:#5cc79a;--track:#232833;--warn-bg:#3a2f12;--warn:#f3d38a}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
a,button,summary,select,label.check{touch-action:manipulation}button,.btn,summary{-webkit-user-select:none;user-select:none}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
a{color:var(--accent)}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.skip{position:absolute;left:-9999px}.skip:focus{left:1rem;top:1rem;background:var(--card);padding:.5rem;z-index:10}
header.top{background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.bar{max-width:72rem;margin:0 auto;padding:.6rem max(1rem,env(safe-area-inset-right,0px)) .6rem max(1rem,env(safe-area-inset-left,0px));display:flex;align-items:center;gap:1rem}
.brand{font-weight:700;letter-spacing:.01em;white-space:nowrap;color:var(--ink);text-decoration:none;padding:.35rem 0}
nav.main{overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;min-width:0;position:relative}.grid>*,.tiles>*{min-width:0}nav.main ul{display:flex;gap:.25rem;list-style:none;margin:0;padding:0}
nav.main a{display:block;padding:.4rem .65rem;border-radius:6px;color:var(--muted);text-decoration:none;white-space:nowrap}
nav.main a[aria-current=page]{background:var(--track);color:var(--ink);font-weight:600}nav.main a:active{background:var(--track)}
main{max-width:72rem;margin:0 auto;padding:1.25rem max(1rem,env(safe-area-inset-right,0px)) calc(4rem + env(safe-area-inset-bottom,0px)) max(1rem,env(safe-area-inset-left,0px))}
h1{font-size:1.5rem;margin:.2rem 0 .3rem}h2{font-size:1.05rem;margin:0 0 .6rem}h3{font-size:.95rem;margin:1rem 0 .4rem}
.lede{color:var(--muted);margin:0 0 1rem}
.weeknav{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin:.2rem 0 1rem}
.btn,button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:.45rem .8rem;border-radius:7px;cursor:pointer;text-decoration:none;display:inline-block;min-height:2.25rem;transition:transform .16s var(--ease-out)}
.btn.primary,button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn:active,button:active:not(:disabled){background:var(--track);transform:scale(.97)}button:disabled{opacity:.55;cursor:default}.btn.primary:active,button.primary:active:not(:disabled){background:var(--accent);opacity:.85}
button.small{padding:.2rem .5rem;min-height:1.8rem;font-size:.85rem}
@media (hover:hover) and (pointer:fine){:is(.btn,button):not(.primary,.danger,:disabled):hover{border-color:var(--faint)}:is(.btn,button).primary:not(:disabled):hover{opacity:.92}nav.main a:hover{color:var(--ink)}}
@media (pointer:coarse){button.small{min-height:2.5rem;padding:.35rem .7rem}label.check{min-height:2.25rem}}button[aria-pressed=true]{background:var(--track);font-weight:600}
button[data-label]::after{content:attr(data-label) / "";display:block;height:0;overflow:hidden;visibility:hidden;font-weight:600}
.danger{border-color:#c0392b;color:#c0392b}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(20rem,100%),1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1rem 1.1rem}
.card.wide{grid-column:1/-1}
.tiles{display:grid;gap:.75rem;grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr));margin-bottom:1rem}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.8rem .9rem}
.tile .tl{color:var(--muted);font-size:.82rem}.tile .tv{font-size:1.35rem;font-weight:650;margin:.1rem 0}.tile .tb{color:var(--faint);font-size:.8rem}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(8rem,1fr));gap:.6rem;margin:.4rem 0 .6rem}
.stat .sl{color:var(--muted);font-size:.8rem;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.stat .sv{font-size:1.1rem;font-weight:600}.stat .ss{color:var(--faint);font-size:.78rem}
.hbars{list-style:none;margin:.3rem 0;padding:0}.hbars li{display:grid;grid-template-columns:minmax(5rem,9rem) 1fr auto;gap:.5rem;align-items:center;margin:.25rem 0;font-size:.88rem}
.hl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hv{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.track{background:var(--track);border-radius:4px;height:.6rem;overflow:hidden}.fill{display:block;height:100%;background:var(--c1);border-radius:4px}.fill.muted{background:var(--c5)}
.stack{display:flex;height:1rem;border-radius:5px;overflow:hidden;background:var(--track);margin:.4rem 0}
.legend{list-style:none;padding:0;margin:.2rem 0;display:flex;flex-wrap:wrap;gap:.3rem .9rem;font-size:.85rem;color:var(--muted)}
.legend strong{color:var(--ink);font-weight:600}.sw{display:inline-block;width:.7rem;height:.7rem;border-radius:2px;margin-right:.3rem;vertical-align:-1px}
.k1{background:var(--c1)}.k2{background:var(--c2)}.k3{background:var(--c3)}.k4{background:var(--c4)}.k5{background:var(--c5)}
svg.cols{width:100%;height:auto;max-height:9rem}svg .col{fill:var(--c1)}svg .axis{fill:var(--faint);font-size:10px}svg .val{fill:var(--muted);font-size:9px}
.cov{color:var(--faint);font-size:.8rem;margin:.5rem 0 0}.cov.partial{color:var(--warn)}
.empty{color:var(--faint)}ul.bookmarks{list-style:none;margin:1rem 0;padding:0;display:grid;gap:.75rem}ul.bookmarks p{margin:.35rem 0}.btn[aria-current=page]{background:var(--track);font-weight:600}
.banner{background:var(--warn-bg);color:var(--warn);border-radius:10px;padding:.6rem .9rem;margin:0 0 1rem}
.note{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--c3);border-radius:10px;padding:.9rem 1rem;margin:0 0 1rem}
.question{font-size:1.1rem;margin-top:.4rem}
table{width:100%;border-collapse:collapse;font-size:.88rem}th,td{text-align:left;padding:.45rem .4rem;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.brk{overflow-wrap:anywhere}
.tablewrap{overflow-x:auto;overscroll-behavior-x:contain}
table.fixed{table-layout:fixed}col.c-num{width:6.5rem}col.c-cat{width:24%}col.c-tag{width:30%}
.goal{display:flex;justify-content:space-between;gap:.75rem;padding:.45rem 0;border-bottom:1px solid var(--line)}.goal:last-child{border:0}
.goal>:first-child{min-width:0;overflow-wrap:anywhere}.goal .gs{font-size:.8rem;color:var(--muted);text-align:right;flex:0 1 auto;max-width:55%}.goal .met{color:var(--good)}
label{display:block;font-weight:600;font-size:.88rem;margin:.6rem 0 .2rem}.hint{color:var(--faint);font-size:.8rem;font-weight:400}
input[type=text],input[type=number],input[type=search],select,textarea{font:inherit;width:100%;padding:.45rem .55rem;border:1px solid var(--line);border-radius:7px;background:var(--bg);color:var(--ink);font-size:16px}
textarea{min-height:6rem;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}@media (pointer:coarse){textarea{font-size:16px}}
.row{display:grid;gap:.75rem;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr))}
.check{display:flex;gap:.4rem;align-items:center;font-weight:400}.check input{width:auto}
fieldset{border:1px solid var(--line);border-radius:10px;padding:.5rem 1rem 1rem;margin:0 0 1rem}legend{font-weight:650;padding:0 .3rem}
.toast{position:fixed;bottom:calc(1rem + env(safe-area-inset-bottom,0px));left:50%;background:var(--ink);color:var(--bg);padding:.6rem 1rem;border-radius:8px;opacity:0;transform:translate(-50%,.5rem);transition:opacity .15s var(--ease-out),transform .15s var(--ease-out);pointer-events:none;max-width:90vw}
.toast.show{opacity:1;transform:translateX(-50%);transition-duration:.2s}
.code{font:600 1.8rem ui-monospace,Menlo,monospace;letter-spacing:.08em}
details summary{cursor:pointer;color:var(--muted);font-size:.85rem;padding:.45rem 0}
.pill{display:inline-block;padding:.05rem .45rem;border-radius:99px;background:var(--track);font-size:.78rem;color:var(--muted)}
.pill.alert{background:var(--warn-bg);color:var(--warn)}
@media (max-width:48rem){nav.main{-webkit-mask-image:linear-gradient(to right,transparent,#000 1rem,#000 calc(100% - 1.5rem),transparent);mask-image:linear-gradient(to right,transparent,#000 1rem,#000 calc(100% - 1.5rem),transparent)}}
@media (max-width:40rem){.hbars li{grid-template-columns:1fr auto;row-gap:.1rem}.hbars .hl{grid-column:1/-1;white-space:normal;overflow-wrap:anywhere}.tile .tv{font-size:1.15rem}h1{font-size:1.3rem}
.goal{flex-direction:column;gap:.1rem}.goal .gs{text-align:left;max-width:none}
table.cards thead,table.cards colgroup{display:none}table.cards,table.cards tbody{display:block}
table.cards tr{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .9rem;padding:.55rem 0;border-bottom:1px solid var(--line)}
table.cards td{display:block;border:0;padding:0;text-align:left}table.cards td:first-child{flex:1 1 100%;font-weight:600;overflow-wrap:anywhere}
table.cards td.wide{flex:1 1 100%}table.cards td[data-label]::before{content:attr(data-label) " ";color:var(--faint);font-size:.78rem;font-weight:400}
table.cards td:empty{display:none}table.cards td.empty{font-weight:400}table.cards select{width:auto;max-width:100%}}
@media (prefers-reduced-motion:reduce){.toast{transform:translateX(-50%)}.btn,button{transition:none}:is(.btn,button):active:not(:disabled){transform:none}}
`;

export const SCRIPT = `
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
  else if(d.action==='job'){b.disabled=true;const r=await api('/api/jobs/'+d.job,'POST',{});toast('Done: '+JSON.stringify(r).slice(0,140));b.disabled=false}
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
`;

function layout(title: string, active: string, body: string, nonce: string, banner = ''): Response {
  const nav = NAV.map(([href, label]) => `<li><a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}</a></li>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#171a21">
<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>${e(title)} · Rot Report</title><style>${CSS}</style></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="bar"><a class="brand" href="/app">Rot Report</a><nav class="main" aria-label="Sections"><ul>${nav}</ul></nav></div></header>
<main id="main">${banner}${body}</main><div id="toast" class="toast" role="status" aria-live="polite"></div>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ------------------------------------------------------------------------------------------- pages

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
  const tiles = headlineRows(p)
    .map((r) => `<div class="tile"><div class="tl">${e(r.label)}</div><div class="tv">${e(r.value)}</div><div class="tb">${r.baseline ? e(r.baseline) : 'no baseline yet'}</div></div>`)
    .join('');
  const devName = (id: string) => p.devices[id] ?? id.slice(-6);

  const intake = `<section class="card"><h2>Intake</h2><p class="lede">Engaged time by category${p.complete ? '' : ' so far'}.</p>
${hbars(p.intake.by_category.map((c) => ({ label: c.category, value: c.ms, text: min(c.ms), muted: c.category === 'unknown' })), 'Engaged time by category')}
${dayColumns(p.intake.by_day.map((d) => ({ day: d.day, value: d.ms, text: colMin(d.ms) })), 'Engaged minutes per day')}
<div class="stats">${stat('Background audio/video', min(p.intake.media_ms), 'not counted as reading')}${p.intake.by_device.slice(0, 3).map((d) => stat(devName(d.device_id), min(d.ms))).join('')}</div>
${coverageNote(p.intake.coverage, 'engaged time (category)')}</section>`;

  const checking = `<section class="card"><h2>Checking</h2><p class="lede">A check is a feed or news visit more than ${Math.round(settings.thresholds.check_gap_ms / 60000)} minutes after the last one on that site.</p>
<div class="stats">${stat('Checks a day', n1(p.checking.checks_per_day))}${stat('Typical first check', p.checking.first_check_median_min === null ? '–' : formatClock(p.checking.first_check_median_min))}${stat('Late-night sessions', int(p.checking.late_night_sessions), `${String(settings.thresholds.late_night_start_hour).padStart(2, '0')}:00–${String(settings.thresholds.late_night_end_hour).padStart(2, '0')}:00, ${min(p.checking.late_night_ms)}`)}${stat('Longest session', min(p.checking.longest_session_ms), plural(p.checking.sessions, 'session', 'sessions'))}</div>
${dayColumns(p.checking.by_day.map((d) => ({ day: d.day, value: d.checks, text: int(d.checks) })), 'Checks per day')}
<details><summary>First check each day and most-checked sites</summary><div class="tablewrap"><table><thead><tr><th>Day</th><th class="num">Checks</th><th class="num">First check</th></tr></thead><tbody>${p.checking.by_day.map((d) => `<tr><td>${e(shortDay(d.day))}</td><td class="num">${int(d.checks)}</td><td class="num">${d.first_check_min === null ? '–' : formatClock(d.first_check_min)}</td></tr>`).join('')}</tbody></table></div>
${hbars(p.checking.top_sites.map((s) => ({ label: s.domain, value: s.checks, text: int(s.checks) })), 'Checks by site')}</details></section>`;

  const depth = `<section class="card"><h2>Depth</h2><p class="lede">How article time split between reading in full, partly, and skimming.</p>
${stacked([
    { label: 'Read', value: p.depth.read_ms, cls: 'k1', text: pct(p.depth.read_share) },
    { label: 'Partly read', value: p.depth.partial_ms, cls: 'k3', text: pct(p.depth.read_ms + p.depth.partial_ms + p.depth.skim_ms ? p.depth.partial_ms / (p.depth.read_ms + p.depth.partial_ms + p.depth.skim_ms) : null) },
    { label: 'Skimmed', value: p.depth.skim_ms, cls: 'k2', text: pct(p.depth.skim_share) },
  ], 'Article time by read state')}
<div class="stats">${stat('Article time', min(p.depth.article_ms))}${stat('Long reads finished', int(p.depth.long_reads_finished), `${int(p.depth.long_reads_opened)} opened (${settings.thresholds.long_read_words}+ words)`)}</div>
${coverageNote(p.depth.coverage, 'article time (long enough to rate)')}</section>`;

  const focus = `<section class="card"><h2>Focus</h2><p class="lede">How attention moved between pages, and time on more than one device at once.</p>
<div class="stats">${stat('Switches per focused hour', n1(p.focus.switches_per_hour))}${stat('Typical focused stretch', p.focus.median_stretch_ms === null ? '–' : min(p.focus.median_stretch_ms))}${stat(`Stretches ≥ ${Math.round(settings.thresholds.stretch_min_ms / 60000)} min`, int(p.focus.long_stretches), `of ${int(p.focus.stretch_count)}`)}${stat('Focused time', min(p.focus.focused_ms))}</div>
<h3>Overlap across devices</h3><div class="stats">${stat('Time on 2+ devices', min(p.overlap.total_ms))}${stat('Most at once', int(p.overlap.peak_devices || 0), p.overlap.peak_devices === 1 ? 'device' : 'devices')}</div>
${p.overlap.combos.length ? hbars(p.overlap.combos.slice(0, 5).map((c) => ({ label: c.devices.map(devName).join(' + '), value: c.ms, text: min(c.ms) })), 'Overlap by device combination') : ''}
<p class="cov">Each device's own totals count in full; overlap is shown, never subtracted.</p></section>`;

  const cs = p.chosen_served;
  const chosen = `<section class="card"><h2>Chosen vs served</h2><p class="lede">Whether you went looking for it, or a feed put it in front of you.</p>
<h3>Feed items (${int(cs.unique_items)} unique)</h3>${stacked([
    { label: 'Chosen', value: cs.impressions.chosen, cls: 'k1', text: int(cs.impressions.chosen) },
    { label: 'Served', value: cs.impressions.served, cls: 'k2', text: int(cs.impressions.served) },
    { label: 'Blocked by Quiet Feed', value: cs.impressions.blocked, cls: 'k4', text: int(cs.impressions.blocked) },
    { label: 'Redirected', value: cs.impressions.redirect_blocked, cls: 'k3', text: int(cs.impressions.redirect_blocked) },
    { label: 'Unknown', value: cs.impressions.unknown, cls: 'k5', text: int(cs.impressions.unknown) },
  ], 'Feed items by arrival')}
<h3>Engaged time</h3>${stacked([
    { label: 'Chosen', value: cs.engaged_ms.chosen, cls: 'k1', text: min(cs.engaged_ms.chosen) },
    { label: 'Served', value: cs.engaged_ms.served, cls: 'k2', text: min(cs.engaged_ms.served) },
    { label: 'Redirected', value: cs.engaged_ms.redirect_blocked, cls: 'k3', text: min(cs.engaged_ms.redirect_blocked) },
    { label: 'Unknown', value: cs.engaged_ms.unknown, cls: 'k5', text: min(cs.engaged_ms.unknown) },
  ], 'Engaged time by arrival')}
${cs.blocked_by.length ? `<h3>Hidden by Quiet Feed</h3>${hbars(cs.blocked_by.slice(0, 8).map((b) => ({ label: `${b.kind} · ${b.filter}`, value: b.items, text: int(b.items) })), 'Blocked items by kind and filter')}` : ''}
${coverageNote(cs.coverage_time, 'engaged time (arrival)')}</section>`;

  const range = `<section class="card"><h2>Range</h2><p class="lede">How many sources, and how concentrated.</p>
<div class="stats">${stat('Sites', int(p.range.distinct_domains))}${stat('Top 3 sites', pct(p.range.top3_domain_share), 'of engaged time')}${stat('Accounts in feeds', int(p.range.distinct_accounts))}${stat('Top 3 accounts', pct(p.range.top3_account_share), 'of feed items')}</div>
${hbars(p.range.top_domains.slice(0, 6).map((d) => ({ label: d.domain, value: d.ms, text: min(d.ms) })), 'Top sites by engaged time')}
${p.range.top_accounts.length ? `<details><summary>Top accounts in feeds</summary>${hbars(p.range.top_accounts.slice(0, 8).map((a) => ({ label: a.account, value: a.impressions, text: int(a.impressions) })), 'Top accounts by items')}</details>` : ''}</section>`;

  const quality = `<section class="card"><h2>Source quality</h2><p class="lede">Average rating of news you visited (0–1, from your lists or labels).</p>
<div class="stats">${stat('Mean rating', p.quality.mean === null ? '–' : p.quality.mean.toFixed(2))}${stat('News visits', int(p.quality.news_visits))}${stat('Rated', int(p.quality.rated))}</div>
${coverageNote(p.quality.coverage, 'news visits (rated)')}</section>`;

  const fresh = `<section class="card"><h2>Freshness</h2><p class="lede">When the articles you read were published.</p>
<div class="stats">${stat('Within 48 h', pct(p.freshness.within_48h_share), plural(p.freshness.within_48h, 'article', 'articles'))}${stat('Over a year old', pct(p.freshness.older_share), plural(p.freshness.older_than_year, 'article', 'articles'))}</div>
${coverageNote(p.freshness.coverage, 'article visits (publish date)')}</section>`;

  const g = p.goals;
  const goals = `<section class="card wide"><h2>Goals</h2><p class="lede">Your own targets, with this week's actual values. <a href="/app/goals">Edit goals</a></p>
${g.targets.length ? g.targets.map((t) => `<div class="goal"><div>${e(t.label)}${t.note ? `<div class="cov">${e(t.note)}</div>` : ''}</div><div class="gs">${t.actual === null ? 'not enough data' : t.unit === 'share' ? pct(t.actual) : `${e(String(t.actual))} ${e(t.unit)}`}${t.days_met !== undefined ? ` · ${t.days_met}/${t.days} days` : ''}${t.met === true ? ' · <span class="met">on target</span>' : t.met === false ? ' · off target' : ''}</div></div>`).join('') : '<p class="empty">No targets yet.</p>'}
<h3>Valued and low-value sources</h3>${stacked([
    { label: 'Valued', value: g.valued_ms, cls: 'k1', text: min(g.valued_ms) },
    { label: 'Low value', value: g.low_ms, cls: 'k2', text: min(g.low_ms) },
    { label: 'Not tagged', value: Math.max(0, g.untagged_ms), cls: 'k5', text: min(Math.max(0, g.untagged_ms)) },
  ], 'Engaged time by your source tags')}
${g.topics.length ? `<h3>Topics</h3><div class="tablewrap"><table class="cards"><thead><tr><th>Topic</th><th>Intention</th><th class="num">Time</th><th class="num">Feed items</th><th class="num">Baseline</th></tr></thead><tbody>${g.topics.map((t) => `<tr><td>${e(t.topic)}${t.neglected ? ' <span class="pill alert">little this week</span>' : ''}</td><td>${t.intention === 'more' ? 'more of' : 'less of'}</td><td class="num" data-label="Time">${min(t.ms)}</td><td class="num" data-label="Feed items">${int(t.items)}</td><td class="num" data-label="Baseline">${t.baseline_ms === null ? '–' : min(t.baseline_ms)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="cov">Add “more of” and “less of” topics on the Goals page.</p>'}
${coverageNote(p.labels, 'pages and feed items (topic labels)')}</section>`;

  const narrative = stored?.narrative
    ? `<div class="note"><p style="margin:0">${e(stored.narrative)}</p>${stored.question ? `<p class="question"><strong>A question for the week:</strong> ${e(stored.question)}</p>` : ''}</div>`
    : stored?.narrative_note
      ? `<div class="note"><p style="margin:0">${e(stored.narrative_note)}</p></div>`
      : '';
  const body = `<h1>${p.week_start === thisWeek ? 'This week' : 'Week of'} ${e(rangeLabel(p))}</h1>
<div class="weeknav"><a class="btn" href="/app?week=${addDays(ws, -7)}" aria-label="Previous week">← Previous</a>${ws < thisWeek ? `<a class="btn" href="/app?week=${addDays(ws, 7)}" aria-label="Next week">Next →</a><a class="btn" href="/app">This week</a>` : ''}<span class="lede" style="margin:0">${p.complete ? 'Complete week' : `Day ${p.days_elapsed} of 7`} · times in ${e(settings.home_tz)}</span></div>
${p.baseline.building ? `<p class="banner">${e(baselineSentence(p))}</p>` : `<p class="lede">${e(baselineSentence(p))}</p>`}
${budget.reached ? `<p class="banner">The monthly AI budget ($${budget.cap.toFixed(2)}) is used up: labeling is paused until next month. Categories and topics will be partial.</p>` : ''}
${!p.has_data ? '<p class="banner">Nothing recorded this week yet. Pair a device on the Devices page to start.</p>' : ''}
${narrative}<div class="tiles">${tiles}</div>
<div class="grid">${intake}${checking}${chosen}${depth}${focus}${range}${quality}${fresh}${goals}</div>`;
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
    `<span class="tags" role="group" aria-label="Tag ${e(target)}"><button class="small" data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="true" data-label="Valued" aria-pressed="${valued === 1}">Valued</button> <button class="small" data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="false" data-label="Low value" aria-pressed="${valued === 0}">Low value</button> <button class="small" data-action="tag" data-type="${type}" data-target="${e(target)}" data-valued="null" data-label="Clear" aria-pressed="false">Clear</button></span>`;
  const catSelect = (domain: string, cat: string | null, origin: string | null) =>
    `<select data-action="category" data-type="domain" data-target="${e(domain)}" aria-label="Category for ${e(domain)}"><option value="">${cat && origin !== 'user' ? `(${e(cat)}, ${e(origin ?? '')})` : '—'}</option>${CATEGORIES.map((c) => `<option${origin === 'user' && cat === c ? ' selected' : ''}>${c}</option>`).join('')}</select>`;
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
    ? p.goals.targets.map((t) => `<div class="goal"><div>${e(t.label)}</div><div class="gs">${t.actual === null ? '–' : t.unit === 'share' ? pct(t.actual) : `${e(String(t.actual))} ${e(t.unit)}`}${t.days_met !== undefined ? ` · ${t.days_met}/${t.days} days` : ''}</div></div>`).join('')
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
<form data-form="settings">
<fieldset><legend>Time and email</legend><div class="row">
<div><label for="tz">Home time zone</label><select id="tz" data-path="home_tz" data-type="str" data-tz-select data-value="${e(s.home_tz)}"><option value="${e(s.home_tz)}">${e(s.home_tz)}</option></select></div>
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
<div><label for="le">Labeling effort</label><select id="le" data-path="ai.label_effort" data-type="str">${['low', 'medium', 'high'].map((x) => `<option${x === s.ai.label_effort ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
<div><label for="ne">Narrative effort</label><select id="ne" data-path="ai.narrative_effort" data-type="str">${['low', 'medium', 'high'].map((x) => `<option${x === s.ai.narrative_effort ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
${num('ai.max_chars_per_target', 'Max characters sent per item', s.ai.max_chars_per_target, '', '1')}</div>
<label>Never send these categories to the Claude API</label><div class="row">${CATEGORIES.map((c) => `<label class="check"><input type="checkbox" data-group="ai.categories_off" value="${c}"${s.ai.categories_off.includes(c) ? ' checked' : ''}> ${c}</label>`).join('')}</div>
<input type="hidden" data-path="ai.categories_off" data-type="checks">
<p class="hint">Never sent, whatever you choose here: excluded and private pages, domains with text policy “none”, and items Quiet Feed blocked. Text already sent to Anthropic can't be recalled by deleting it here.</p></fieldset>

<fieldset><legend>Exclusions and text</legend><div class="row">
<div><label for="ex">Never record these sites <span class="hint">one per line</span></label><textarea id="ex" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="exclusions.extra_hosts" data-type="lines">${e(s.exclusions.extra_hosts.join('\n'))}</textarea></div>
<div><label for="al">Record these default-excluded sites anyway <span class="hint">one per line</span></label><textarea id="al" autocapitalize="none" autocorrect="off" spellcheck="false" data-path="exclusions.allowed_hosts" data-type="lines">${e(s.exclusions.allowed_hosts.join('\n'))}</textarea></div>
</div><div class="row"><div><label for="tpd">Default text policy</label><select id="tpd" data-path="text_policy.default" data-type="str">${['full', 'title_only', 'none'].map((x) => `<option${x === s.text_policy.default ? ' selected' : ''}>${x}</option>`).join('')}</select></div></div>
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
<label for="ft">What</label><select id="ft" name="target_type"><option value="domain">A site (and its subdomains)</option><option value="account">A feed account (platform:name, e.g. x:someone)</option><option value="day">A day (YYYY-MM-DD)</option><option value="visit">One visit (id)</option><option value="all">Everything</option></select>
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
  const body = `<h1>Search</h1><form method="get" action="/app/search" role="search"><label for="q">Titles, excerpts and feed item text</label><input id="q" type="search" name="q" value="${e(q)}" autofocus></form>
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
  const r = await bookmarks(env.DB, { platform: pf || undefined, limit: 50, cursor });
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
      return `<li class="card brk"><p><strong>${who}</strong> <span class="hint">saved ${dateTime(Date.parse(b.saved_at), tz)}${b.category ? ` · ${e(b.category)}` : ''}</span></p>${b.text ? (b.text.length > 280 ? `<p>${e(b.text.slice(0, 260).trimEnd())}…</p><details><summary>Show all</summary><p>${e(b.text)}</p></details>` : `<p>${e(b.text)}</p>`) : ''}${link ? `<p>${link}</p>` : ''}</li>`;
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
      return layout(page.title, '/app', page.body, nonce);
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
