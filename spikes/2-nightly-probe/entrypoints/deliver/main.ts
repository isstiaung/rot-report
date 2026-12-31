// Opened by the SW right after a capture is stored in IndexedDB. Tries the
// blob + <a download> path automatically and asks the human to confirm.
import { browser } from 'wxt/browser';
import { getCapture } from '../../lib/idb';
import { $, anchorDownload, confirmButtons, copyText, extUrl, reportProbe } from '../../lib/page';
import { errStr } from '../../lib/shared';

const LABEL = 'Fixture download via <a download> on extension page';
const id = new URLSearchParams(location.search).get('id') ?? '';
($('#results') as HTMLAnchorElement).href = extUrl('/results.html');

async function main() {
  const rec = await getCapture(id).catch((e) => {
    $('#status').textContent = `IndexedDB read failed on extension page: ${errStr(e)}`;
    return undefined;
  });
  if (!rec) {
    if ($('#status').textContent?.startsWith('Preparing')) $('#status').textContent = `No capture with id ${id}.`;
    return;
  }
  $('#name').textContent = `${rec.filename} - ${Math.round(rec.bytes / 1024)} KB - ${rec.viewport}@${rec.dpr} - scrub ${rec.scrub ? 'on' : 'off'}`;
  const go = async (trigger: string) => {
    try {
      const d = anchorDownload(rec.filename, rec.html, 'text/html');
      $('#status').textContent = `Download started (${trigger}). If nothing happened, use "Copy HTML" or the results page.`;
      await reportProbe('fixture.anchorDownload', LABEL, 'partial', `deliver page (${trigger}): ${d} for ${rec.filename}; awaiting user confirmation`, 'deliver');
      $('#feedback').innerHTML = '';
      confirmButtons($('#feedback'), 'fixture.anchorDownload', LABEL, 'deliver');
    } catch (e) {
      $('#status').textContent = `Download failed: ${errStr(e)}`;
      await reportProbe('fixture.anchorDownload', LABEL, 'fail', `deliver page (${trigger}): ${errStr(e)}`, 'deliver');
    }
  };
  $('#again').onclick = () => void go('button');
  $('#copy').onclick = async () => {
    try {
      $('#msg').textContent = `Copied via ${await copyText(rec.html)}`;
    } catch (e) {
      $('#msg').textContent = `Copy failed: ${errStr(e)}`;
    }
  };
  // Automatic attempt: no user gesture on this page, which itself is part of
  // what we are probing.
  await go('auto');
}

$('#close').onclick = async () => {
  const t = await browser.tabs.getCurrent();
  if (t?.id) await browser.tabs.remove(t.id);
  else window.close();
};

void main();
