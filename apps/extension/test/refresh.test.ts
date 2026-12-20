import { describe, expect, it } from 'vitest';
import { fmtDuration } from '../lib/page';
import { refreshError } from '../lib/refresh';

describe('options page: Refresh settings + definitions', () => {
  const since = 1_000_000;
  it('says nothing went wrong only when nothing did', () => {
    expect(refreshError(since, true, {}, { checkedAt: since + 5 })).toBe('');
    // An error from before this refresh (an old failed sync) is not this refresh failing.
    expect(refreshError(since, true, { lastError: 'HTTP 503', lastErrorAt: since - 1 }, { error: 'manifest: HTTP 503', checkedAt: since - 1 })).toBe('');
  });
  it('reports the settings error, the definitions error, a rejected token, and not being connected', () => {
    expect(refreshError(since, true, { lastError: 'HTTP 503', lastErrorAt: since + 20 })).toBe('HTTP 503');
    expect(refreshError(since, true, {}, { error: 'manifest: HTTP 503', checkedAt: since + 30 })).toBe('manifest: HTTP 503');
    expect(refreshError(since, true, { needsRepair: true })).toMatch(/rejected this device/);
    expect(refreshError(since, false, {})).toMatch(/isn’t connected/);
  });
});

describe('durations', () => {
  it('are written like the dashboard writes them', () => {
    expect(fmtDuration(0)).toBe('0 min');
    expect(fmtDuration(20_000)).toBe('<1 min');
    expect(fmtDuration(12 * 60_000)).toBe('12 min');
    expect(fmtDuration(5 * 3_600_000)).toBe('5 h');
    expect(fmtDuration(137 * 3_600_000 + 40 * 60_000)).toBe('137 h 40 min');
  });
});
