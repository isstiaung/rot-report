// Shapes shared by the service worker, the content script and the extension pages.
import type { Arrival, CaptureRecord, DeviceSettings as CoreDeviceSettings, SiteDefinition } from '@rot-report/core';

/** spec/api.md "Settings (device cache)". Every field may be missing on the wire; core fills defaults. */
export type DeviceSettings = Partial<CoreDeviceSettings>;

export type TombstoneType = 'visit' | 'domain' | 'account' | 'day' | 'all';
export interface Tombstone {
  target_type: TombstoneType;
  /** Absent for `all`. */
  target?: string;
  at: number;
}

export type { SiteDefinition };

export type DefinitionSource = 'remote' | 'last-good' | 'bundled';
export interface ActiveDefinition {
  id: string;
  version: string;
  source: DefinitionSource;
  /** Set when this build's core is too old for the definition and there is no other for the site: the core version it needs. Nothing is recorded on the site. */
  needsCore?: string;
}

export type NavTransition = 'typed' | 'link' | 'bookmark' | 'generated' | 'reload' | 'auto' | 'other';
export interface OpenerItem {
  platform: string;
  platform_item_id: string;
  arrival: Arrival;
}
export interface Hints {
  windowFocused?: boolean;
  transition?: NavTransition;
  openerItem?: OpenerItem;
}

/** chrome.storage.local "config": set by pairing, cleared by Disconnect. */
export interface Config {
  serverUrl: string;
  token: string;
  tokenId?: string;
  deviceName?: string;
  pairedAt: number;
}

export type Mode = 'full' | 'content-only';
export interface Capabilities {
  mode: Mode;
  /** APIs that are missing or threw when called. Empty in full mode. */
  missing: string[];
  /** The user switched to content-script-only mode on the options page. */
  forced?: boolean;
  checkedAt: number;
}

/** chrome.storage.local "status": written by the service worker, read by the pages. */
export interface SyncStatus {
  lastSyncAt?: number;
  lastAttemptAt?: number;
  lastError?: string;
  lastErrorAt?: number;
  /** Set on 401: the token was revoked or is wrong. Uploads stop until the user pairs again. */
  needsRepair?: boolean;
  failures: number;
  nextAttemptAt?: number;
  lastAccepted?: number;
  rejectedTotal: number;
  lastRejected?: { id: string; reason: string }[];
  settingsFetchedAt?: number;
  definitionsCheckedAt?: number;
  definitionsError?: string;
  /** Records dropped from the local buffer because it was full or they were too old (buffer.ts caps). */
  bufferEvicted?: number;
}

export interface Bootstrap {
  paired: true;
  deviceId: string;
  settings: DeviceSettings;
  definitions: SiteDefinition[];
  hints: Hints;
  mode: Mode;
}

// ---- messages ----------------------------------------------------------------

export type ToSw =
  /** `script`: the id of a content script that is starting (lib/context.ts); the worker tells the frame's other copies. */
  | { type: 'bootstrap'; script?: string }
  | { type: 'records'; records: CaptureRecord[]; page?: { url: string; title: string; visible: boolean } }
  | { type: 'itemOpen'; openerItem: OpenerItem; href: string }
  | { type: 'syncNow' }
  | { type: 'pair'; serverUrl: string; code: string; deviceName?: string }
  | { type: 'pairOffer'; code: string; deviceName?: string }
  | { type: 'disconnect' }
  | { type: 'tag'; target_type: 'domain' | 'account'; target: string; valued: boolean | null }
  | { type: 'currentTab' }
  | { type: 'refresh' };

export type ToContent =
  | { type: 'hints'; hints: Hints }
  | { type: 'settings'; settings: DeviceSettings }
  | { type: 'definitions'; definitions: SiteDefinition[] }
  | { type: 'stop' }
  | { type: 'started'; script: string }
  | { type: 'recordSave'; item_id: string; url: string; at: number }
  | { type: 'recordUnsave'; item_id: string; at: number }
  | { type: 'route' };

export interface ActionResult {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

export const K = {
  config: 'config',
  deviceId: 'deviceId',
  status: 'status',
  capabilities: 'capabilities',
  tags: 'tags',
  activeDefinitions: 'activeDefinitions',
  forceContentOnly: 'forceContentOnly',
  pairOffer: 'pairOffer',
  /** The extension version whose update notice was hidden in the popup; a newer version shows it again. */
  updateHidden: 'updateHidden',
} as const;

/** "Pair this browser" on a dashboard: the server is the page's own origin, as the browser reported it. */
export interface PairOffer {
  serverUrl: string;
  code: string;
  deviceName?: string;
  at: number;
  /** The other server this browser was paired with when the offer came: confirming would replace it. */
  replaces?: string;
}
