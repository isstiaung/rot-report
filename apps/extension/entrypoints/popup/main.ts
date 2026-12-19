import { browser } from 'wxt/browser';
import { domainOf, semverLte } from '@info-diet/core';
import { Db } from '../../lib/idb';
import { $, ask, bufferedCount, esc, fmtAgo, fmtCount, fmtDuration, openOptions, openUrl, syncNow } from '../../lib/page';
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
  $('#topAccounts').innerHTML = s.topAccounts.map((a) => `<li><span title="${esc(a.account)}">${esc(a.account)}</span><span class="num">${fmtCount(a.items)} ${a.items === 1 ? 'item' : 'items'}</span></li>`).join('');
}

async function renderStatus() {
  const [st, caps, n] = await Promise.all([getStatus(), getCapabilities(), bufferedCount()]);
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

/** The server says which extension release is newest; an unpacked extension can't update itself, so say so. */
async function renderUpdate(db: Db) {
  const latest = (await loadSettings(db).catch(() => undefined))?.settings.client_updates?.extension;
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

async function renderTag() {
  let cur: { url: string; title: string } | null = null;
  try {
    cur = await ask<{ url: string; title: string } | null>({ type: 'currentTab' });
  } catch {
    /* no worker */
  }
  const domain = cur ? domainOf(cur.url) : '';
  tagTarget = domain || null;
  $('#tagTarget').textContent = domain || 'No web page open';
  $('#tagTarget').title = domain;
  const tags = await getTags();
  const t = domain ? tags[`domain:${domain}`] : undefined;
  $('#tagValued').setAttribute('aria-pressed', String(t?.valued === true));
  $('#tagLow').setAttribute('aria-pressed', String(t?.valued === false));
  $('#tagState').textContent = t ? (t.valued ? 'tagged valued' : 'tagged low value') : '';
  for (const id of ['#tagValued', '#tagLow', '#tagClear']) ($(id) as HTMLButtonElement).disabled = !domain;
}

async function setTag(valued: boolean | null) {
  if (!tagTarget) return;
  $('#tagState').textContent = 'saving…';
  const r = await ask({ type: 'tag', target_type: 'domain', target: tagTarget, valued }).catch((e): ActionResult => ({ ok: false, error: String(e) }));
  if (!r.ok) $('#tagState').textContent = `failed: ${r.error}`;
  else await renderTag();
}

async function main() {
  config = await getConfig();
  $('#unpaired').classList.toggle('hidden', !!config);
  $('#paired').classList.toggle('hidden', !config);
  $('#dashboard').classList.toggle('hidden', !config);
  ($('#sync') as HTMLButtonElement).disabled = !config;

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
    b.textContent = 'Syncing…';
    const r = await syncNow().catch((e): ActionResult => ({ ok: false, error: String(e) }));
    b.textContent = r.ok ? 'Synced' : 'Sync failed';
    setTimeout(() => ((b.textContent = 'Sync now'), (b.disabled = false)), 1500);
    await renderStatus();
  };

  await renderStatus();
  if (config) {
    const db = new Db();
    await renderUpdate(db);
    summaries = await localSummaries(db);
    render();
    await renderTag();
  }
  document.body.dataset.ready = '1';
}

browser.storage.onChanged.addListener((_c, area) => {
  if (area === 'local') void renderStatus();
});

void main();
