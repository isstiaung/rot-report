import { browser } from 'wxt/browser';
import { BUNDLED_DEFINITIONS, CORE_VERSION } from '../../lib/bundled';
import { loadDefsState } from '../../lib/definitions';
import { Db } from '../../lib/idb';
import { connectHeld, OFFER_HOLD_MS, replacedServer, replaceWarning } from '../../lib/pair-offer';
import { refreshError } from '../../lib/refresh';
import { $, ask, bufferedCount, clearLayoutMarks, esc, fmtAgo, fmtCount, fmtWhen, initThemeSwitch, lastLayout, openUrl, saveLayout, snapshot, syncNow, type Pill } from '../../lib/page';
import { loadSettings } from '../../lib/settings';
import { getCapabilities, getConfig, getStatus } from '../../lib/store';
import { K, type ActionResult, type ActiveDefinition, type PairOffer } from '../../lib/types';

const db = new Db();
/** A dashboard asked to pair this browser: the pairing form stays open, filled in, until Connect or Cancel. */
let offer: PairOffer | null = null;
/** When the last offer filled the form. Connect is held for a moment after it, and is never given the focus: a click or
 *  an Enter already on its way when the page opened or changed must not confirm a pairing the user has not read. */
let offerShownAt: number | undefined;
/** A pairing request is on its way to the worker. */
let connecting = false;

/** Connect can be pressed unless a pairing is under way or an offer has only just arrived. */
function setConnect(): void {
  ($('#pair') as HTMLButtonElement).disabled = connecting || connectHeld(offerShownAt, Date.now());
}

async function takeOffer(): Promise<void> {
  const got = (await browser.storage.local.get(K.pairOffer))[K.pairOffer] as PairOffer | undefined;
  if (!got) return;
  await browser.storage.local.remove(K.pairOffer);
  if (Date.now() - got.at > 10 * 60_000) return;
  offer = got;
  ($('#serverUrl') as HTMLInputElement).value = got.serverUrl;
  ($('#code') as HTMLInputElement).value = got.code;
  if (got.deviceName) ($('#deviceName') as HTMLInputElement).value = got.deviceName;
  // What it would replace is read again here: the connection may have changed since the offer was stored.
  const warning = replaceWarning({ serverUrl: got.serverUrl, replaces: replacedServer(got.serverUrl, await getConfig()) ?? got.replaces });
  $('#offerServer').textContent = got.serverUrl;
  $('#offerReplace').textContent = warning;
  $('#offerReplace').classList.toggle('hidden', !warning);
  $('#offer').classList.remove('hidden');
  offerShownAt = Date.now();
  setConnect();
  setTimeout(setConnect, OFFER_HOLD_MS + 50);
}

/** Ends a message with a full stop unless it has its own, so the next sentence doesn't run into it. */
const sentence = (s: string) => (/[.!?)]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** Filled in after the reads, and often longer than one line (an error, dropped records, a list of hosts): drawn as
 *  last time until then, so the cards below don't move down a line or two when the values arrive. */
const REMEMBERED = ['cServer', 'cDevice', 'cPaired', 'sMode', 'sLastSync', 'sLastAttempt', 'sNext', 'sBuffered', 'sError', 'sRejected', 'sSettings', 'sDevice', 'sVersion', 'defs', 'defsMeta', 'exExtra', 'exAllowed', 'exPolicy'] as const;

/** Settings allow up to 2,000 hosts: show the first ones and say how many more (the full list is on the dashboard). */
function listOf(items: readonly string[], max = 25): string {
  if (!items.length) return 'none';
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} and ${fmtCount(items.length - max)} more` : shown;
}

async function render() {
  const [config, st, caps, n, settings, defsState, local] = await Promise.all([
    getConfig(),
    getStatus(),
    getCapabilities(),
    bufferedCount(),
    loadSettings(db).catch(() => undefined),
    loadDefsState(db).catch(() => undefined),
    browser.storage.local.get([K.deviceId, K.activeDefinitions, K.forceContentOnly]),
  ]);

  const h = $('#health');
  if (!config) [h.textContent, h.className] = ['not connected', 'pill'];
  else if (st.needsRepair) [h.textContent, h.className] = ['re-pair needed', 'pill bad'];
  else if (st.failures > 0) [h.textContent, h.className] = ['retrying', 'pill warn'];
  else [h.textContent, h.className] = [st.lastSyncAt ? 'synced' : 'waiting', 'pill ok'];

  $('#repair').classList.toggle('hidden', !(config && st.needsRepair));
  const cards = { pair: !config || st.needsRepair || !!offer, conn: !!config };
  showCards(cards);
  const conn = config ? { server: config.serverUrl, device: config.deviceName ?? '(unnamed)', paired: fmtWhen(config.pairedAt) } : undefined;
  if (conn) {
    showConn(conn);
    const su = $('#serverUrl') as HTMLInputElement;
    if (!su.value) su.value = conn.server;
  }

  const why = caps?.missing.length ? `missing ${esc(caps.missing.join(', '))}` : 'switched on below';
  $('#sMode').innerHTML = !caps
    ? '…'
    : caps.mode === 'full'
      ? 'Normal: the browser tells it about tabs, windows and pages'
      : `<b>From the page only</b> (${why}). Time and feed posts still count; how you arrived is mostly “unknown”, focus comes from whether the page is visible, and uploads run after page activity or “Sync now”.`;
  ($('#forceContentOnly') as HTMLInputElement).checked = !!local[K.forceContentOnly];
  $('#sLastSync').textContent = `${fmtAgo(st.lastSyncAt)}${st.lastAccepted ? ` (${fmtCount(st.lastAccepted)} ${st.lastAccepted === 1 ? 'record' : 'records'} accepted)` : ''}`;
  $('#sLastAttempt').textContent = fmtAgo(st.lastAttemptAt);
  $('#sNext').textContent = st.nextAttemptAt && st.nextAttemptAt > Date.now() ? `${fmtWhen(st.nextAttemptAt)} (failure ${st.failures})` : '—';
  $('#sBuffered').textContent = st.bufferEvicted
    ? `${fmtCount(n)} (${fmtCount(st.bufferEvicted)} older ${st.bufferEvicted === 1 ? 'record was' : 'records were'} dropped: this browser keeps at most 50,000 waiting records, for up to 30 days)`
    : fmtCount(n);
  $('#sError').textContent = st.lastError ? `${st.lastError} (${fmtAgo(st.lastErrorAt)})` : '—';
  $('#sRejected').textContent = st.rejectedTotal
    ? `${fmtCount(st.rejectedTotal)} total; last: ${(st.lastRejected ?? []).slice(0, 3).map((r) => r.reason).join(', ')}`
    : '0';
  $('#sSettings').textContent = settings ? `${fmtAgo(settings.fetchedAt)} (version ${settings.settings.version ?? '?'})` : 'not yet';
  $('#sDevice').textContent = (local[K.deviceId] as string) ?? '—';
  $('#sVersion').textContent = `extension ${browser.runtime.getManifest().version}, collector ${CORE_VERSION}`;

  const active = (local[K.activeDefinitions] as ActiveDefinition[] | undefined) ?? [];
  const label = { remote: 'server (verified)', 'last-good': 'last good from server', bundled: 'bundled with this build' } as const;
  $('#defs').innerHTML =
    active
      .map((d) => {
        const off = d.needsCore ? `. Not in use: it needs collector ${esc(d.needsCore)}, so nothing is recorded on this site` : '';
        return `<tr><td>${esc(d.id)}</td><td class="mono">${esc(d.version)}</td><td>${label[d.source]}${off}</td></tr>`;
      })
      .join('') ||
    '<tr><td colspan="3" class="muted">No site definitions in this build yet.</td></tr>';
  const rejected = Object.entries(defsState?.rejected ?? {});
  $('#defsMeta').textContent = [
    `Checked ${fmtAgo(defsState?.checkedAt)}.`,
    defsState?.error ? `Last check: ${sentence(defsState.error)}` : '',
    rejected.length ? `Rejected: ${sentence(rejected.map(([id, why]) => `${id} (${why})`).join('; '))}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const s = settings?.settings;
  $('#exExtra').textContent = listOf(s?.exclusions?.extra_hosts ?? []);
  $('#exAllowed').textContent = listOf(s?.exclusions?.allowed_hosts ?? []);
  const domains = Object.entries(s?.text_policy?.domains ?? {});
  $('#exPolicy').textContent = `default ${s?.text_policy?.default ?? 'title_only'} (full on supported sites and articles)${domains.length ? `; ${listOf(domains.map(([d, p]) => `${d}: ${p}`))}` : ''}`;
  saveLayout('options', { ...cards, ...conn, pill: [h.textContent, h.className] satisfies Pill, text: snapshot(REMEMBERED) });
  // Pairing and disconnecting happen here: the popup's next open should already draw the new layout.
  saveLayout('popup', { ...lastLayout('popup'), paired: !!config });
  document.body.dataset.ready = '1';
}

/** Why a refresh started at `since` didn't get through (settings or definitions), or '' if it did. */
async function refreshFailure(since: number): Promise<string> {
  const [config, st, defs] = await Promise.all([getConfig(), getStatus(), loadDefsState(db).catch(() => undefined)]);
  return refreshError(since, !!config, st, defs);
}

type Layout = { pair: boolean; conn: boolean; server: string; device: string; paired: string; pill: Pill; text: Record<string, string> };

function showCards({ pair, conn }: { pair: boolean; conn: boolean }) {
  $('#pairCard').classList.toggle('hidden', !pair);
  $('#connCard').classList.toggle('hidden', !conn);
}

/** The connection card's text: long server addresses and device names wrap, so the card's height depends on it. */
function showConn({ server, device, paired }: { server: string; device: string; paired: string }) {
  $('#cServer').textContent = server;
  $('#cDevice').textContent = device;
  $('#cPaired').textContent = paired;
}

async function main() {
  initThemeSwitch();
  // Before any read: the cards of the last visit (a fresh install has none: pairing, not connected yet), and one
  // row per bundled site definition, so the page already has its usual shape when the reads fill it in.
  const last = lastLayout<Layout>('options');
  showCards({ pair: last?.pair ?? true, conn: last?.conn ?? false });
  clearLayoutMarks();
  if (last?.conn && typeof last.server === 'string' && typeof last.device === 'string' && typeof last.paired === 'string')
    showConn({ server: last.server, device: last.device, paired: last.paired });
  // public/layout.js has put back the pill and the REMEMBERED values; without them, a row per bundled definition.
  if (typeof last?.text?.defs !== 'string')
    $('#defs').innerHTML = BUNDLED_DEFINITIONS.map((d) => `<tr><td>${esc(d.id)}</td><td class="mono">—</td><td>—</td></tr>`).join('');
  $('#pairForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    // Enter in a field submits the form too: the hold after an offer applies however Connect was reached.
    if (connecting || connectHeld(offerShownAt, Date.now())) return;
    connecting = true;
    setConnect();
    $('#pairMsg').textContent = 'Connecting…';
    const r = await ask({
      type: 'pair',
      serverUrl: ($('#serverUrl') as HTMLInputElement).value,
      code: ($('#code') as HTMLInputElement).value,
      deviceName: ($('#deviceName') as HTMLInputElement).value,
    }).catch((err): ActionResult => ({ ok: false, error: String(err) }));
    connecting = false;
    setConnect();
    $('#pairMsg').textContent = r.ok ? `Connected${r.deviceName ? ` as ${r.deviceName}` : ''}. Pages you open from now on are recorded.` : `Not connected: ${r.error}`;
    if (r.ok) {
      ($('#code') as HTMLInputElement).value = '';
      offer = null;
      $('#offer').classList.add('hidden');
    }
    await render();
  });
  $('#disconnect').onclick = async () => {
    const n = await bufferedCount();
    if (!confirm(`Disconnect this browser? This deletes the token${n ? `, ${n} records that haven't been uploaded yet,` : ''} and this device's local summary. Data already on your server stays there.`)) return;
    await ask({ type: 'disconnect' });
    await render();
  };
  $('#dashboard').onclick = async () => {
    const c = await getConfig();
    if (c) await openUrl(`${c.serverUrl}/app`);
  };
  // Sync and Refresh share one status line: both wait while either runs, so a second click doesn't start another.
  const busy = (on: boolean) => {
    for (const id of ['#sync', '#refresh']) ($(id) as HTMLButtonElement).disabled = on;
  };
  $('#sync').onclick = async () => {
    busy(true);
    $('#syncMsg').textContent = $('#syncMsg').title = 'Syncing…';
    const r = await syncNow().catch((e): ActionResult => ({ ok: false, error: String(e) }));
    busy(false);
    const o = r.outcome as { kind?: string; accepted?: number; error?: string; reason?: string } | undefined;
    $('#syncMsg').textContent = $('#syncMsg').title = r.ok
      ? o?.kind === 'ok'
        ? `Uploaded (${o.accepted ?? 0} accepted).`
        : 'Nothing waiting to upload.'
      : `Not synced: ${o?.error ?? o?.reason ?? o?.kind ?? r.error ?? 'unknown'}`;
    await render();
  };
  $('#refresh').onclick = async () => {
    busy(true);
    $('#syncMsg').textContent = $('#syncMsg').title = 'Refreshing…';
    const since = Date.now();
    const r = await ask({ type: 'refresh' }).catch((e): ActionResult => ({ ok: false, error: String(e) }));
    busy(false);
    // The worker answers ok even when the server couldn't be reached: what went wrong is in the status it wrote.
    const failed = r?.ok ? await refreshFailure(since) : (r?.error ?? 'no answer from the extension');
    $('#syncMsg').textContent = $('#syncMsg').title = failed ? `Not refreshed: ${failed}` : 'Refreshed.';
    await render();
  };
  $('#forceContentOnly').addEventListener('change', async (e) => {
    await browser.storage.local.set({ [K.forceContentOnly]: (e.target as HTMLInputElement).checked });
  });
  $('#offerCancel').onclick = async () => {
    offer = null;
    $('#offer').classList.add('hidden');
    ($('#code') as HTMLInputElement).value = '';
    await render();
  };
  browser.storage.onChanged.addListener((c, area) => {
    if (area !== 'local') return;
    if (c[K.pairOffer]?.newValue) void takeOffer().then(render);
    else void render();
  });
  await takeOffer();
  await render();
}

void main();
