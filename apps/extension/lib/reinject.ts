// After install, update or reload of the (unpacked) extension, the content scripts already running in
// open tabs are orphaned: they can no longer reach the service worker, so those tabs record nothing
// until they are reloaded. This puts a fresh content script into every open http(s) tab.
// Tabs whose content script still answers a ping (it loaded after the update) are skipped, so a page
// never runs two collectors.

export interface ReinjectApi {
  query(q: Record<string, never>): Promise<{ id?: number; url?: string; discarded?: boolean }[]>;
  ping(tabId: number): Promise<boolean>;
  executeScript(tabId: number, file: string): Promise<unknown>;
}

export const PING = 'rotreport:ping';

export async function reinjectContentScripts(api: ReinjectApi, file: string): Promise<{ injected: number[]; skipped: number[] }> {
  const injected: number[] = [];
  const skipped: number[] = [];
  let tabs: Awaited<ReturnType<ReinjectApi['query']>> = [];
  try {
    tabs = await api.query({});
  } catch {
    return { injected, skipped };
  }
  await Promise.all(
    tabs.map(async (t) => {
      if (t.id === undefined || !t.url || !/^https?:\/\//.test(t.url) || t.discarded) return;
      if (await api.ping(t.id).catch(() => false)) return void skipped.push(t.id);
      try {
        await api.executeScript(t.id, file);
        injected.push(t.id);
      } catch {
        /* a page the extension can't script (web store, error page): nothing to do */
      }
    }),
  );
  return { injected, skipped };
}

/** Resolves true if the tab's content script answers within `ms`. */
export function pingWith(send: (tabId: number, msg: unknown) => Promise<unknown>, ms = 500) {
  return (tabId: number): Promise<boolean> =>
    Promise.race([
      send(tabId, { type: PING }).then((r) => (r as { pong?: boolean } | undefined)?.pong === true, () => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
    ]);
}
