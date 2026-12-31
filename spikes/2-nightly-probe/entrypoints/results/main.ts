import { browser } from 'wxt/browser';
import { listCaptures, clearCaptures, getCapture } from '../../lib/idb';
import { $, anchorDownload, confirmButtons, copyText, extUrl, recordPageLoad, reportProbe } from '../../lib/page';
import { K, errStr, fmtTime, getSettings, send, stamp, type LogEvent, type Probe, type SwSession } from '../../lib/shared';

type P = Probe & { tally?: Record<string, number> };

const ORDER = ['env', 'runtime', 'storage', 'indexedDB', 'tabs', 'windows', 'webNavigation', 'idle', 'alarms', 'sw', 'page', 'cs', 'fixture', 'report', 'downloads', 'fetch', 'permissions', 'action'];
const rank = (id: string) => {
  const i = ORDER.indexOf(id.split('.')[0] ?? '');
  return i < 0 ? ORDER.length : i;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const msg = (t: string) => ($('#msg').textContent = t);

($('#options') as HTMLAnchorElement).href = extUrl('/options.html');
$('#meta').textContent = `id ${browser.runtime.id} - ${navigator.userAgent}`;

async function buildReport() {
  const r = await browser.storage.local.get(null);
  const caps = await listCaptures().catch((e) => [{ error: errStr(e) }]);
  return {
    kind: 'info-diet nightly probe report',
    generatedAt: new Date().toISOString(),
    extensionId: browser.runtime.id,
    version: browser.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    viewport: `${innerWidth}x${innerHeight}@${devicePixelRatio}`,
    settings: await getSettings(),
    probes: r[K.probes] ?? {},
    alarmState: r.alarmState ?? null,
    sessions: r[K.sessions] ?? [],
    fallback: r[K.fallback] ?? [],
    captures: (caps as Record<string, unknown>[]).map(({ html, ...rest }) => rest),
    events: r[K.events] ?? [],
  };
}

async function render() {
  const r = await browser.storage.local.get([K.probes, K.events, K.sessions, K.fallback]);
  const probes = Object.values((r[K.probes] as Record<string, P>) ?? {}).sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  const by = (s: string) => probes.filter((p) => p.status === s).length;
  $('#counts').textContent = `(${probes.length}: ${by('pass')} pass, ${by('fail')} fail, ${by('partial')} partial, ${by('pending')} pending, ${by('info')} info)`;
  $('#probes').innerHTML = probes
    .map((p) => {
      const tally = p.tally ? `<div class="mono">${esc(JSON.stringify(p.tally))}</div>` : '';
      return `<tr><td><span class="status s-${p.status}">${p.status}</span></td><td><b>${esc(p.label)}</b><div class="muted mono">${esc(p.id)}</div></td><td class="details">${esc(p.details)}${tally}</td><td class="muted">first ${fmtTime(p.firstAt)}<br>last ${fmtTime(p.updatedAt)}${p.count ? `<br>count ${p.count}` : ''}</td></tr>`;
    })
    .join('');

  const events = ((r[K.events] as LogEvent[]) ?? []).slice().reverse();
  $('#log').innerHTML = events.map((e) => `<div>${fmtTime(e.t)} [${esc(e.src)}] ${esc(e.type)} ${e.data === undefined ? '' : esc(JSON.stringify(e.data))}</div>`).join('');

  const fb = (r[K.fallback] as LogEvent[]) ?? [];
  $('#fallback').innerHTML = fb.length ? fb.map((e) => `<div class="mono">${fmtTime(e.t)} [${esc(e.src)}] ${esc(JSON.stringify(e.data))}</div>`).join('') : 'none';

  const sess = ((r[K.sessions] as SwSession[]) ?? []).slice().reverse();
  $('#sessions').innerHTML = sess
    .map((s) => `<div>${s.bootId}: ${fmtTime(s.startedAt)} to ${fmtTime(s.lastSeenAt)} (${Math.round((s.lastSeenAt - s.startedAt) / 1000)}s, ${s.events} events, last ${esc(s.lastEvent)})</div>`)
    .join('');
}

async function renderCaptures() {
  const box = $('#captures');
  try {
    const caps = await listCaptures();
    if (!caps.length) {
      box.textContent = 'none';
      return;
    }
    box.innerHTML = '';
    for (const c of caps) {
      const row = document.createElement('div');
      row.className = 'confirm';
      row.innerHTML = `<div><b>${esc(c.filename)}</b> <span class="muted">${Math.round(c.bytes / 1024)} KB, ${c.viewport}@${c.dpr}, scrub ${c.scrub ? 'on' : 'off'}, ${esc(c.url)}</span></div>`;
      const dl = document.createElement('button');
      dl.textContent = 'Download';
      dl.onclick = async () => {
        const full = await getCapture(c.id);
        if (!full) return msg('capture vanished');
        try {
          const d = anchorDownload(c.filename, full.html, 'text/html');
          await reportProbe('fixture.anchorDownload', 'Fixture download via <a download> on extension page', 'partial', `results page: ${d} for ${c.filename}; confirm below`, 'results');
          confirmButtons(row, 'fixture.anchorDownload', 'Fixture download via <a download> on extension page', 'results');
        } catch (e) {
          await reportProbe('fixture.anchorDownload', 'Fixture download via <a download> on extension page', 'fail', errStr(e), 'results');
        }
      };
      const cp = document.createElement('button');
      cp.textContent = 'Copy HTML';
      cp.onclick = async () => {
        const full = await getCapture(c.id);
        if (!full) return msg('capture vanished');
        try {
          msg(`Copied via ${await copyText(full.html)}`);
        } catch (e) {
          msg(`Copy failed: ${errStr(e)}`);
        }
      };
      row.append(dl, cp);
      box.appendChild(row);
    }
  } catch (e) {
    box.textContent = `IndexedDB from extension page failed: ${errStr(e)}`;
  }
}

let pendingRender: ReturnType<typeof setTimeout> | undefined;
browser.storage.onChanged.addListener((_c, area) => {
  if (area !== 'local' || pendingRender) return;
  pendingRender = setTimeout(() => {
    pendingRender = undefined;
    void render();
    void renderCaptures();
  }, 400);
});

$('#rerun').onclick = async () => {
  msg('Running...');
  const r = await send<{ ok: boolean }>({ type: 'rerun' }, 'page:results');
  msg(r?.ok ? 'Probes re-run.' : 'Could not reach the service worker (see messaging failures).');
};

$('#copy').onclick = async () => {
  try {
    const text = JSON.stringify(await buildReport(), null, 2);
    const how = await copyText(text);
    await reportProbe('report.copy', 'Copy report to clipboard', 'pass', `${Math.round(text.length / 1024)} KB via ${how}`, 'results');
    msg(`Report copied (${Math.round(text.length / 1024)} KB) via ${how}.`);
  } catch (e) {
    await reportProbe('report.copy', 'Copy report to clipboard', 'fail', errStr(e), 'results');
    msg(`Copy failed: ${errStr(e)}`);
  }
};

$('#download').onclick = async () => {
  const fb = $('#feedback');
  try {
    const text = JSON.stringify(await buildReport(), null, 2);
    const d = anchorDownload(`info-diet-probe-report-${stamp()}.json`, text, 'application/json');
    await reportProbe('report.anchorDownload', 'Report download via <a download> on extension page', 'partial', `${d}; awaiting user confirmation`, 'results');
    fb.innerHTML = '';
    confirmButtons(fb, 'report.anchorDownload', 'Report download via <a download> on extension page', 'results');
  } catch (e) {
    await reportProbe('report.anchorDownload', 'Report download via <a download> on extension page', 'fail', errStr(e), 'results');
  }
};

$('#clear').onclick = async () => {
  if (!confirm('Clear probes, events, SW boots and alarm stats? Settings and captures stay.')) return;
  await browser.storage.local.remove([K.probes, K.events, K.sessions, K.fallback, 'alarmState']);
  await send({ type: 'rerun' }, 'page:results');
  msg('Cleared and re-ran.');
};

$('#clearCaptures').onclick = async () => {
  await clearCaptures();
  void renderCaptures();
};

$('#downloadsTest').onclick = async () => {
  const label = 'downloads as optional permission (request + download)';
  try {
    const granted = await browser.permissions.request({ permissions: ['downloads'] });
    if (!granted) {
      await reportProbe('downloads.optional', label, 'fail', 'permission request denied or not shown', 'results');
      return msg('downloads permission not granted');
    }
    if (!browser.downloads) {
      await reportProbe('downloads.optional', label, 'fail', 'granted, but chrome.downloads is undefined', 'results');
      return;
    }
    const url = `data:text/plain;charset=utf-8,${encodeURIComponent(`info-diet probe downloads test ${new Date().toISOString()}\n`)}`;
    const id = await browser.downloads.download({ url, filename: `info-diet-probe-downloads-test-${stamp()}.txt` });
    await reportProbe('downloads.optional', label, 'partial', `granted; downloads.download returned id ${id}; confirm below`, 'results');
    confirmButtons($('#feedback'), 'downloads.optional', label, 'results');
  } catch (e) {
    await reportProbe('downloads.optional', label, 'fail', errStr(e), 'results');
    msg(`downloads test failed: ${errStr(e)}`);
  }
};

void recordPageLoad('results', 'Results page loaded');
void render();
void renderCaptures();
