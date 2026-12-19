import { browser } from 'wxt/browser';
import { domainOf, semverLte } from '@info-diet/core';
import { Db } from '../../lib/idb';
import { $, ask, bufferedCount, clearLayoutMarks, esc, fmtAgo, fmtCount, fmtDuration, lastLayout, openOptions, openUrl, saveLayout, syncNow } from '../../lib/page';
import { localSummaries, type Summary } from '../../lib/rollup';
import { loadSettings } from '../../lib/settings';
import { getCapabilities, getConfig, getStatus, getTags } from '../../lib/store';
import type { ActionResult, Config } from '../../lib/types';

const COLORS = {
  chosen: 'var(--chosen)',
  served: 'var(--served)',
  redirect_blocked: 'var(--redirect)',
  blocked: 'var(--blocked)',
  unknown: 'var(--unknown)',
} as const;
const LABELS = { chosen: 'chosen', served: 'served', redirect_blocked: 'redirected', blocked: 'blocked', unknown: 'unknown' } as const;

let view: 'today' | 'week' = 'today';
let summaries: { today: Summary; week: Summary } | null = null;
let config: Config | undefined;
let tagTarget: string | null = null;

function bar(el: HTMLElement, legend: HTMLElement, parts: [keyof typeof COLORS, number][], fmt: (n: number) => string) {
  const total = parts.reduce((s, [, n]) => s + n, 0);
  el.innerHTML = total
    ? parts
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `<span title="${LABELS[k]} ${esc(fmt(n))}" style="width:${(100 * n) / total}%;background:${COLORS[k]}"></span>`)
        .join('')
    : '';
  legend.innerHTML = parts
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `<span><i style="background:${COLORS[k]}"></i>${LABELS[k]} ${esc(fmt(n))}</span>`)
    .join('') || '<span class="muted">nothing yet</span>';
}

function render() {
  if (!summaries) return;
  const s = view === 'today' ? summaries.today : summaries.week;
  $('#tabToday').setAttribute('aria-pressed', String(view === 'today'));
  $('#tabWeek').setAttribute('aria-pressed', String(view === 'week'));
  $('#engaged').textContent = fmtDuration(s.engagedMs);
  $('#visits').textContent = fmtCount(s.visits);
  $('#checks').textContent = fmtCount(s.checks);
  const seen = s.items.total - s.items.blocked;
  $('#itemsLine').textContent = `Feed items: ${fmtCount(seen)} seen${s.items.blocked ? `, ${fmtCount(s.items.blocked)} blocked by Quiet Feed` : ''}`;
  bar($('#itemsBar'), $('#itemsLegend'), [
    ['chosen', s.items.chosen],
    ['served', s.items.served],
    ['redirect_blocked', s.items.redirect_blocked],
    ['blocked', s.items.blocked],
    ['unknown', s.items.unknown],
  ], fmtCount);
  bar($('#timeBar'), $('#timeLegend'), [
    ['chosen', s.engagedByArrival.chosen],
    ['served', s.engagedByArrival.served],
    ['redirect_blocked', s.engagedByArrival.redirect_blocked],
    ['unknown', s.engagedByArrival.unknown],
  ], fmtDuration);
  const articles = s.reads.read + s.reads.partial + s.reads.skim;
  $('#reads').textContent = articles ? `${fmtCount(s.reads.read)} read · ${fmtCount(s.reads.partial)} partly read · ${fmtCount(s.reads.skim)} skimmed` : 'No articles yet';
  $('#media').textContent = s.mediaMs ? `Background audio: ${fmtDuration(s.mediaMs)} (not counted as engaged)` : '';
  $('#topDomains').innerHTML =
    s.topDomains.map((d) => `<li><span title="${esc(d.domain)}">${esc(d.domain)}</span><span class="num">${fmtDuration(d.engagedMs)}</span></li>`).join('') ||
    '<li><span class="muted">No sites yet</span></li>';
  $('#topAccounts').innerHTML =
    s.topAccounts.map((a) => `<li><span title="${esc(a.account)}">${esc(a.account)}</span><span class="num">${fmtCount(a.items)} ${a.items === 1 ? 'item' : 'items'}</span></li>`).join('') ||
    '<li><span class="muted">No feed accounts yet</span></li>';
}

// Each part of the popup is read first (load*) and written after (show*), so that on open every read finishes
// before anything is written: the page changes once, from its placeholders to the data, not in four steps.

type StatusView = { st: Awaited<ReturnType<typeof getStatus>>; caps: Awaited<ReturnType<typeof getCapabilities>>; n: number };

async function loadStatus(): Promise<StatusView> {
  const [st, caps, n] = await Promise.all([getStatus(), getCapabilities(), bufferedCount()]);
  return { st, caps, n };
}

function showStatus({ st, caps, n }: StatusView) {
  const h = $('#health');
  if (!config) {
    h.textContent = 'not connected';
    h.className = 'pill';
  } else if (st.needsRepair) {
    h.textContent = 're-pair needed';
    h.className = 'pill bad';
  } else if (st.failures > 0) {
    h.textContent = 'retrying';
    h.className = 'pill warn';
  } else {
    h.textContent = st.lastSyncAt ? 'synced' : 'waiting';
    h.className = 'pill ok';
  }
  $('#repair').classList.toggle('hidden', !(config && st.needsRepair));
  const bits = [`Last sync ${fmtAgo(st.lastSyncAt)}`, `${fmtCount(n)} waiting`];
  if (caps?.mode === 'content-only') bits.push('content-script-only mode');
  if (st.lastError && st.failures > 0) bits.push(`error: ${st.lastError}`);
  $('#syncLine').textContent = bits.join(' · ');
}

async function renderStatus() {
  showStatus(await loadStatus());
}

/** The server says which extension release is newest; an unpacked extension can't update itself, so say so. */
async function loadUpdate(db: Db) {
  return (await loadSettings(db).catch(() => undefined))?.settings.client_updates?.extension;
}

function showUpdate(latest: Awaited<ReturnType<typeof loadUpdate>>) {
  const current = browser.runtime.getManifest().version;
  const behind = !!latest?.latest && /^\d+\.\d+\.\d+$/.test(latest.latest) && !semverLte(latest.latest, current);
  $('#update').classList.toggle('hidden', !behind);
  if (!behind || !latest) return;
  $('#updateVersion').textContent = latest.latest;
  $('#updateCurrent').textContent = current;
  const url = latest.url && /^https:\/\//.test(latest.url) ? latest.url : null;
  ($('#updateBtn') as HTMLButtonElement).hidden = !url;
  $('#updateBtn').onclick = () => url && void openUrl(url);
}

type TagView = { domain: string; t: Awaited<ReturnType<typeof getTags>>[string] | undefined };

async function loadTag(): Promise<TagView> {
  let cur: { url: string; title: string } | null = null;
  try {
    cur = await ask<{ url: string; title: string } | null>({ type: 'currentTab' });
  } catch {
    /* no worker */
  }
  const domain = cur ? domainOf(cur.url) : '';
  const tags = await getTags();
  return { domain, t: domain ? tags[`domain:${domain}`] : undefined };
}

function showTag({ domain, t }: TagView) {
  tagTarget = domain || null;
  $('#tagTarget').textContent = domain || 'No web page open';
  $('#tagTarget').title = domain;
  $('#tagValued').setAttribute('aria-pressed', String(t?.valued === true));
  $('#tagLow').setAttribute('aria-pressed', String(t?.valued === false));
  $('#tagState').textContent = t ? (t.valued ? 'tagged valued' : 'tagged low value') : '';
  $('#tagState').title = '';
  for (const id of ['#tagValued', '#tagLow', '#tagClear']) ($(id) as HTMLButtonElement).disabled = !domain;
}

async function renderTag() {
  showTag(await loadTag());
}

/** Every label the Sync button can show sits in the same grid cell, so the button is as wide as the longest one and the buttons beside it never move. */
const SYNC_LABEL = { idle: 0, busy: 1, done: 2, failed: 3 } as const;
function syncLabel(which: keyof typeof SYNC_LABEL) {
  [...$('#syncLabels').children].forEach((el, i) => el.toggleAttribute('data-on', i === SYNC_LABEL[which]));
}

async function setTag(valued: boolean | null) {
  if (!tagTarget) return;
  // The tag shows as set on the click; on failure the buttons go back to what is stored.
  const was = [$('#tagValued').getAttribute('aria-pressed'), $('#tagLow').getAttribute('aria-pressed')];
  $('#tagValued').setAttribute('aria-pressed', String(valued === true));
  $('#tagLow').setAttribute('aria-pressed', String(valued === false));
  $('#tagState').textContent = 'saving…';
  const r = await ask({ type: 'tag', target_type: 'domain', target: tagTarget, valued }).catch((e): ActionResult => ({ ok: false, error: String(e) }));
  if (!r.ok) {
    $('#tagValued').setAttribute('aria-pressed', was[0] ?? 'false');
    $('#tagLow').setAttribute('aria-pressed', was[1] ?? 'false');
    $('#tagState').textContent = $('#tagState').title = `failed: ${r.error}`;
  } else await renderTag();
}

/** Paired: the stats and the dashboard button; unpaired: the connect card. */
function showPaired(paired: boolean) {
  $('#unpaired').classList.toggle('hidden', paired);
  $('#paired').classList.toggle('hidden', !paired);
  $('#dashboard').classList.toggle('hidden', !paired);
  ($('#sync') as HTMLButtonElement).disabled = !paired;
}

async function main() {
  // Before any read: the layout of the last open (a fresh install has none and isn't paired yet).
  showPaired(lastLayout<{ paired: boolean }>('popup')?.paired === true);
  clearLayoutMarks();
  config = await getConfig();

  $('#connect').onclick = () => void openOptions();
  $('#repairBtn').onclick = () => void openOptions();
  $('#options').onclick = () => void openOptions();
  $('#dashboard').onclick = () => config && void openUrl(`${config.serverUrl}/app`);
  $('#tabToday').onclick = () => ((view = 'today'), render());
  $('#tabWeek').onclick = () => ((view = 'week'), render());
  $('#tagValued').onclick = () => void setTag(true);
  $('#tagLow').onclick = () => void setTag(false);
  $('#tagClear').onclick = () => void setTag(null);
  $('#sync').onclick = async () => {
    const b = $('#sync') as HTMLButtonElement;
    b.disabled = true;
    syncLabel('busy');
    const r = await syncNow().catch((e): ActionResult => ({ ok: false, error: String(e) }));
    syncLabel(r.ok ? 'done' : 'failed');
    setTimeout(() => (syncLabel('idle'), (b.disabled = false)), 1500);
    await renderStatus();
  };

  // Read everything, then write it in one go (see load*/show* above).
  const db = config ? new Db() : null;
  const [status, update, sums, tag] = await Promise.all([loadStatus(), db && loadUpdate(db), db && localSummaries(db), db && loadTag()]);
  showPaired(!!config);
  saveLayout('popup', { paired: !!config });
  showStatus(status);
  if (config) {
    showUpdate(update ?? undefined);
    summaries = sums;
    render();
    if (tag) showTag(tag);
  }
  document.body.dataset.ready = '1';
}

browser.storage.onChanged.addListener((_c, area) => {
  if (area === 'local') void renderStatus();
});

void main();
