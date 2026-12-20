// "Refresh settings + definitions" on the options page. The service worker answers ok whether or not the server could
// be reached (it records what went wrong in the sync status and the definitions state), so the page reads those to say
// what really happened instead of "Refreshed." every time.
import type { SyncStatus } from './types';

/** Why a refresh started at `since` didn't get through, as a sentence fragment; '' if it did. */
export function refreshError(
  since: number,
  paired: boolean,
  st: Pick<SyncStatus, 'needsRepair' | 'lastError' | 'lastErrorAt'>,
  defs?: { error?: string; checkedAt?: number },
): string {
  if (!paired) return 'this browser isn’t connected to a server yet.';
  if (st.needsRepair) return 'the server rejected this device’s token. Pair this device again.';
  if (st.lastError && (st.lastErrorAt ?? 0) >= since) return st.lastError;
  if (defs?.error && (defs.checkedAt ?? 0) >= since) return defs.error;
  return '';
}
