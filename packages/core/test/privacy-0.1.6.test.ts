import { afterEach, describe, expect, it, vi } from 'vitest';
import { exclusionReason, isTokenSegment, normalizeUrl } from '../src/url';
import { safeTimeZone, deviceTimeZone } from '../src/tz';
import { setup } from './helpers/page';

afterEach(() => vi.useRealTimers());

const page = (title: string) => `<!DOCTYPE html><html><head><title>${title}</title></head><body><p>hi</p></body></html>`;

describe('sensitive hosts (banks, payments, health)', () => {
  it.each([
    'https://hdfcbank.com/', 'https://www.icicibank.com/personal', 'https://netbanking.hdfcbank.com/x', 'https://mybank.example.com/',
    'https://onlinesbi.sbi/', 'https://www.chase.com/', 'https://secure.chase.com/web', 'https://www.paypal.com/myaccount',
    'https://dashboard.stripe.com/payments', 'https://www.mayoclinic.org/', 'https://mychart.example.org/', 'https://www.practo.com/',
    'https://kite.zerodha.com/', 'https://axisbank.co.in/',
  ])('excludes %s', (u) => {
    expect(exclusionReason(u)).not.toBeNull();
  });

  it.each(['https://news.ycombinator.com/', 'https://www.nytimes.com/2026/12/01/world/a.html', 'https://github.com/a/b', 'https://stripe.com/docs', 'https://x.com/home'])(
    'records %s',
    (u) => {
      expect(exclusionReason(u)).toBeNull();
    }
  );

  it('a user can allow a sensitive host back', () => {
    expect(exclusionReason('https://hdfcbank.com/', { allowedHosts: ['hdfcbank.com'] })).toBeNull();
  });
});

describe('secret paths and tokens', () => {
  it.each([
    'https://app.example.com/reset-password/abc123',
    'https://app.example.com/password-reset/abc123',
    'https://app.example.com/auth/magic/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'https://app.example.com/magic-link/xyz',
    'https://app.example.com/invite/abcdef',
    'https://app.example.com/verify-email/tok',
    'https://app.example.com/confirm/tok',
    'https://news.example.com/unsubscribe/tok',
  ])('excludes %s', (u) => {
    expect(exclusionReason(u)).toBe('sensitive_path');
  });

  it('redacts token-shaped path segments', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    expect(normalizeUrl(`https://app.example.com/l/${jwt}`)).toBe('https://app.example.com/l/:token');
    expect(normalizeUrl('https://app.example.com/s/Zk3qT9wLm2Xp8RvB4nYc7HdJ6sAe1UoG5iKt')).toBe('https://app.example.com/s/:token');
    expect(normalizeUrl('https://app.example.com/s/aB3dE6gH9jK2mN5pQ8sT-vW1yZ4bC7eF0hI3k_L6nO9')).toBe('https://app.example.com/s/:token');
    expect(normalizeUrl('https://github.com/a/b/commit/3f786850e387550fdab836ed7e6dc881de23001b')).toBe('https://github.com/a/b/commit/:token');
  });

  it.each([
    'https://news.ycombinator.com/item?id=123',
    'https://x.com/someone/status/1869012345678901234',
    'https://www.instagram.com/p/C1a2B3c4D5e/',
    'https://www.youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA',
    'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
    'https://www.example.com/2026/12/how-to-build-a-measurement-first-browser-extension-in-2026',
    'https://en.wikipedia.org/wiki/List_of_Star_Wars_characters_in_2019_films',
    'https://medium.com/@me/a-long-title-for-a-post-1a2b3c4d5e6f',
  ])('keeps %s', (u) => {
    expect(normalizeUrl(u, ['id'])).toBe(u);
  });

  it('isTokenSegment ignores ordinary words', () => {
    expect(isTokenSegment('supercalifragilisticexpialidocious')).toBe(false);
    expect(isTokenSegment('2026')).toBe(false);
  });
});

describe('search result titles', () => {
  it.each([
    ['https://www.google.com/search?q=symptoms+of+something+private', 'symptoms of something private - Google Search'],
    ['https://www.bing.com/search?q=private', 'private - Search'],
    ['https://duckduckgo.com/?q=private', 'private at DuckDuckGo'],
    // Sites whose search uses another parameter name or path, or none that is known.
    ['https://video.example/results?search_query=something+private', 'something private - Video'],
    ['https://shop.example/s?k=private+thing', 'Shop: private thing'],
    ['https://blog.example/?s=something+private', 'You searched for something private - Blog'],
    ['https://lib.example/find?text=Private%20Thing', 'Results for “private thing” | Library'],
  ])('blanks the title of %s by default', (url, title) => {
    const h = setup({ url, html: page(title), defs: [] });
    h.c.flush('t');
    const v = h.lastVisit()!;
    expect(v.page_type).toBe('search');
    expect(v.title).toBe('');
    expect(v.url).not.toContain('private');
    h.c.stop();
  });

  it('keeps it under an explicit full policy', () => {
    const h = setup({ url: 'https://www.google.com/search?q=x', html: page('x - Google Search'), defs: [], settings: { text_policy: { default: 'title_only', domains: { 'google.com': 'full' } } } as never });
    h.c.flush('t');
    expect(h.lastVisit()!.title).toBe('x - Google Search');
    h.c.stop();
  });
});

describe('tabs loaded in the background', () => {
  it('emits nothing while never shown', () => {
    const h = setup({ url: 'https://news.example.org/', html: page('News front'), defs: [], start: false });
    h.setVisible(false);
    h.c.start();
    h.advance(60_000);
    h.c.flush('t');
    expect(h.visits()).toHaveLength(0);
    h.c.stop();
    expect(h.visits()).toHaveLength(0);
    expect(h.spans()).toHaveLength(0);
  });

  it('opened in the background and looked at for a few seconds, it still gets its title', () => {
    const h = setup({ url: 'https://news.example.org/', html: page('News front'), defs: [], start: false });
    h.setVisible(false);
    h.c.start();
    h.advance(60_000);
    h.setVisible(true);
    h.advance(5_000);
    h.setVisible(false); // gone again before the first heartbeat
    h.c.stop();
    expect(h.lastVisit()!.title).toBe('News front');
    expect(h.lastVisit()!.engaged_ms).toBe(5_000);
  });

  it('a page whose title turns up after the first reading is read again, on a short visit too', () => {
    const h = setup({ url: 'https://app.example.org/', html: page(''), defs: [] });
    h.advance(2_000);
    h.doc.title = 'Team dashboard';
    h.advance(6_000);
    h.setVisible(false);
    h.c.stop();
    expect(h.lastVisit()!.title).toBe('Team dashboard');
  });

  it('starts the visit when the tab is first shown', () => {
    const h = setup({ url: 'https://news.example.org/', html: page('News front'), defs: [], start: false });
    h.setVisible(false);
    h.c.start();
    h.advance(60_000);
    const shownAt = h.t();
    h.setVisible(true);
    h.advance(5_000);
    h.c.flush('t');
    const v = h.lastVisit()!;
    expect(v.started_at).toBe(shownAt);
    expect(v.engaged_ms).toBe(5_000);
    expect(v.open_ms).toBeLessThanOrEqual(5_000 + 1_000);
    h.c.stop();
  });

  it('a page shown then hidden still emits normally', () => {
    const h = setup({ url: 'https://news.example.org/', html: page('News front'), defs: [] });
    h.advance(3_000);
    h.setVisible(false);
    expect(h.lastVisit()!.engaged_ms).toBe(3_000);
    h.c.stop();
  });
});

describe('time zone', () => {
  it('keeps a valid zone', () => {
    expect(safeTimeZone('Asia/Kolkata', 330)).toBe('Asia/Kolkata');
  });
  it('maps an unusable zone to a fixed offset zone or UTC', () => {
    expect(safeTimeZone('Etc/Unknown', 300)).toBe('Etc/GMT-5');
    expect(safeTimeZone('Etc/Unknown', -480)).toBe('Etc/GMT+8');
    expect(safeTimeZone('Etc/Unknown', 330)).toBe('UTC');
    expect(safeTimeZone('', 0)).toBe('UTC');
    expect(safeTimeZone(undefined, 0)).toBe('UTC');
  });
  it('deviceTimeZone asks Intl at most once a minute, however many records are built', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3_600_000); // clear of whatever an earlier test left in the cache
    deviceTimeZone();
    vi.setSystemTime(Date.now() + 61_000);
    const formatters = vi.spyOn(Intl, 'DateTimeFormat');
    const zones = Array.from({ length: 200 }, () => deviceTimeZone());
    const built = formatters.mock.calls.length;
    formatters.mockRestore();
    // One to ask for the zone, one to check Intl accepts it.
    expect(built).toBe(2);
    expect(new Set(zones).size).toBe(1);
  });
  it('deviceTimeZone is always usable', () => {
    const tz = deviceTimeZone();
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: tz })).not.toThrow();
  });
});
