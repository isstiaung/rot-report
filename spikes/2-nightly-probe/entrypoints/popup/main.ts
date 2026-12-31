import { browser } from 'wxt/browser';
import { $, openExtPage, recordPageLoad } from '../../lib/page';
import { K, errStr, type Probe } from '../../lib/shared';

void recordPageLoad('popup', 'Action popup page loaded').then((how) => ($('#how').textContent = how));

void browser.storage.local.get(K.probes).then((r) => {
  const probes = Object.values((r[K.probes] as Record<string, Probe>) ?? {});
  const by = (s: string) => probes.filter((p) => p.status === s).length;
  $('#summary').textContent = `${probes.length} probes: ${by('pass')} pass, ${by('fail')} fail, ${by('partial')} partial, ${by('pending')} pending`;
});

$('#results').onclick = () => void openExtPage('/results.html');
$('#options').onclick = () => void openExtPage('/options.html');
$('#capture').onclick = async () => {
  const msg = $('#msg');
  msg.textContent = 'Capturing...';
  try {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error('no active tab id');
    const r = (await browser.tabs.sendMessage(tab.id, { type: 'capture' })) as { ok: boolean; detail: string } | undefined;
    msg.textContent = r ? r.detail : 'No answer from the page (content script only runs on x.com, instagram.com, news.ycombinator.com).';
  } catch (e) {
    msg.textContent = `Failed: ${errStr(e)}. The content script only runs on x.com, instagram.com and news.ycombinator.com.`;
  }
};
