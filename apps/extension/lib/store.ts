// chrome.storage.local wrappers shared by the service worker and the extension pages.
import { browser } from 'wxt/browser';
import { K, type Capabilities, type Config, type SyncStatus } from './types';

export const EMPTY_STATUS: SyncStatus = { failures: 0, rejectedTotal: 0 };

export async function getConfig(): Promise<Config | undefined> {
  return (await browser.storage.local.get(K.config))[K.config] as Config | undefined;
}

export async function getStatus(): Promise<SyncStatus> {
  return { ...EMPTY_STATUS, ...((await browser.storage.local.get(K.status))[K.status] as SyncStatus | undefined) };
}

let statusChain: Promise<unknown> = Promise.resolve();
/** Serialized read-modify-write; `undefined` in the patch clears a field. */
export function patchStatus(patch: Partial<SyncStatus> | ((cur: SyncStatus) => Partial<SyncStatus>)): Promise<void> {
  const run = statusChain.then(async () => {
    const cur = await getStatus();
    const next: Record<string, unknown> = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    await browser.storage.local.set({ [K.status]: next });
  });
  statusChain = run.catch(() => {});
  return run;
}

export async function getCapabilities(): Promise<Capabilities | undefined> {
  return (await browser.storage.local.get(K.capabilities))[K.capabilities] as Capabilities | undefined;
}

export type TagMemory = Record<string, { target_type: 'domain' | 'account'; target: string; valued: boolean; at: number }>;
export async function getTags(): Promise<TagMemory> {
  return ((await browser.storage.local.get(K.tags))[K.tags] as TagMemory | undefined) ?? {};
}
