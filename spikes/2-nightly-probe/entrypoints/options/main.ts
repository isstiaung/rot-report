import { browser } from 'wxt/browser';
import { $, extUrl, recordPageLoad } from '../../lib/page';
import { K, errStr, getSettings, send, type Settings } from '../../lib/shared';

void recordPageLoad('options', 'Options page loaded').then((how) => ($('#how').textContent = how));
($('#results') as HTMLAnchorElement).href = extUrl('/results.html');

const fetchUrl = $('#fetchUrl') as HTMLInputElement;
const fab = $('#fabEnabled') as HTMLInputElement;
const scrub = $('#scrub') as HTMLInputElement;
const msg = $('#msg');

void getSettings().then((s) => {
  fetchUrl.value = s.fetchUrl;
  fab.checked = s.fabEnabled;
  scrub.checked = s.scrub;
});

async function save(): Promise<Settings> {
  const s: Settings = { fetchUrl: fetchUrl.value.trim(), fabEnabled: fab.checked, scrub: scrub.checked };
  // Ask for host permission on the fetch origin (this also probes the
  // optional-permission prompt on the platform). Must run in the click handler.
  if (s.fetchUrl) {
    try {
      const origin = new URL(s.fetchUrl).origin;
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      msg.textContent = `Host permission for ${origin}: ${granted ? 'granted' : 'denied'}. `;
    } catch (e) {
      msg.textContent = `permissions.request failed: ${errStr(e)}. `;
    }
  } else {
    msg.textContent = '';
  }
  await browser.storage.local.set({ [K.settings]: s });
  msg.textContent += 'Saved.';
  return s;
}

$('#save').onclick = () => void save();
$('#fetchNow').onclick = async () => {
  await save();
  await send({ type: 'fetch-now' }, 'page:options');
  msg.textContent += ' Fetch probe ran; see results.';
};
