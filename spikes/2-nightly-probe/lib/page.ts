// Helpers for extension pages (popup, options, results, deliver).
import { browser } from 'wxt/browser';
import { errStr, probeMsg, send, fmtTime, type Status } from './shared';
import './page.css';

export async function recordPageLoad(name: 'popup' | 'options' | 'results' | 'deliver', label: string) {
  let how = 'unknown';
  try {
    const tab = await browser.tabs.getCurrent();
    how = tab ? `as a tab (tab ${tab.id})` : 'NOT in a tab (action popup / embedded options)';
  } catch (e) {
    how = `tabs.getCurrent failed: ${errStr(e)}`;
  }
  const details = `loaded ${how}; window ${innerWidth}x${innerHeight} dpr ${devicePixelRatio}`;
  await send(probeMsg(`page.${name}`, label, 'pass', details, true), `page:${name}`);
  return how;
}

export function extUrl(path: string): string {
  return browser.runtime.getURL(path as '/results.html');
}

export async function openExtPage(path: string) {
  try {
    await browser.tabs.create({ url: extUrl(path) });
  } catch {
    location.href = extUrl(path);
  }
}

/** Blob + <a download>. We can only know the click did not throw. */
export function anchorDownload(filename: string, text: string, mime: string): string {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'click() dispatched without error';
}

/** Clipboard: async API first, then execCommand fallback. Returns the method that worked. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return 'navigator.clipboard.writeText';
  } catch (e1) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) return `execCommand('copy') (clipboard API failed: ${errStr(e1)})`;
    throw new Error(`clipboard API: ${errStr(e1)}; execCommand returned false`);
  }
}

export async function reportProbe(id: string, label: string, status: Status, details: string, page: string) {
  await send(probeMsg(id, label, status, details, true), `page:${page}`);
}

/** Two buttons asking the human whether a download really landed. */
export function confirmButtons(container: HTMLElement, id: string, label: string, page: string) {
  const wrap = document.createElement('div');
  wrap.className = 'confirm';
  wrap.innerHTML = `<span>Did the file actually download?</span> `;
  for (const [txt, status] of [
    ['Yes, it downloaded', 'pass'],
    ['No', 'fail'],
  ] as const) {
    const b = document.createElement('button');
    b.textContent = txt;
    b.onclick = async () => {
      await reportProbe(id, label, status, `user confirmed: ${txt} (${fmtTime(Date.now())})`, page);
      wrap.textContent = `Recorded: ${txt}`;
    };
    wrap.appendChild(b);
  }
  container.appendChild(wrap);
}

export function $(sel: string): HTMLElement {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el as HTMLElement;
}
