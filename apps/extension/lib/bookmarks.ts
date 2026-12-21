// Bookmarks from Quiet Feed (decided 2026-12-19): its Save sends { type: "save", … } straight to this extension
// (externally_connectable, Quiet Feed's id only). The worker hands it to the collector in that tab, which records it
// on the item; only a confirmed recording answers ok: true, and anything else makes Quiet Feed use the site's bookmark.
// Undo (decided 2026-12-20): { type: "unsave", … } within seconds of a save takes it back the same way, answered alike.
// The other way (decided 2026-12-22): a press on the site's own bookmark button, once stored, sends Quiet Feed
// { type: "saved", tabId, item_id } so it can show "Saved to Rot Report" in that tab (Engine.tellQuietFeed).

/** Quiet Feed's extension id, pinned by its manifest key. */
export const QUIET_FEED_ID = 'fgiehgdneefdcgabpdmoapggegmmoimm';

export interface ExternalSave {
  tabId: number;
  platform: 'x' | 'instagram';
  item_id: string;
  url: string;
  at: number;
}

export type SaveReply = { ok: true } | { ok: false; reason: string };

/** Quiet Feed's Undo of a save: the same shape as a save, `type: 'unsave'`. `url` is accepted but not needed. */
export interface ExternalUnsave {
  tabId: number;
  platform: 'x' | 'instagram';
  item_id: string;
  at: number;
}

/** Validates a message from Quiet Feed; null if it isn't a well-formed save. */
export function parseExternalSave(raw: unknown): ExternalSave | null {
  const m = raw as Partial<ExternalSave> & { type?: unknown };
  if (!m || typeof m !== 'object' || m.type !== 'save') return null;
  if (!Number.isInteger(m.tabId) || (m.tabId as number) < 0) return null;
  if (m.platform !== 'x' && m.platform !== 'instagram') return null;
  if (typeof m.item_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(m.item_id)) return null;
  if (typeof m.url !== 'string' || m.url.length > 500) return null;
  if (typeof m.at !== 'number' || !Number.isFinite(m.at)) return null;
  return { tabId: m.tabId as number, platform: m.platform, item_id: m.item_id, url: m.url, at: m.at };
}

/** Validates an Undo from Quiet Feed; null if it isn't a well-formed unsave. */
export function parseExternalUnsave(raw: unknown): ExternalUnsave | null {
  const m = raw as Partial<ExternalSave> & { type?: unknown };
  if (!m || typeof m !== 'object' || m.type !== 'unsave') return null;
  // Same checks as a save; the link may be left out.
  const s = parseExternalSave({ ...m, type: 'save', url: m.url ?? '' });
  return s && { tabId: s.tabId, platform: s.platform, item_id: s.item_id, at: s.at };
}
