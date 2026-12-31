import { describe, expect, it } from 'vitest';
import { cap, applyItemPolicy, applyPagePolicy, effectiveCaps, MAX_CAPS } from '../src/text';
import { domainOf, exclusionReason, genericKeepParams, normalizeUrl } from '../src/url';
import { ulid } from '../src/ulid';

describe('normalizeUrl', () => {
  it('strips query, fragment and credentials', () => {
    expect(normalizeUrl('https://User:pw@Example.com/a/b?token=secret&utm_source=x#frag')).toBe('https://example.com/a/b');
  });
  it('keeps allow-listed params only', () => {
    expect(normalizeUrl('https://x.com/search?q=cats&src=typed&t=1', ['q'])).toBe('https://x.com/search?q=cats');
  });
  it('returns empty for garbage', () => {
    expect(normalizeUrl('not a url')).toBe('');
  });
});

describe('genericKeepParams', () => {
  it('keeps only content ids on known sites without a definition', () => {
    expect(genericKeepParams('www.youtube.com', '/watch')).toEqual(['v']);
    expect(genericKeepParams('m.youtube.com', '/watch')).toEqual(['v']);
    expect(genericKeepParams('www.youtube.com', '/results')).toEqual([]);
    expect(genericKeepParams('notyoutube.com', '/watch')).toEqual([]);
    expect(genericKeepParams('example.com', '/watch')).toEqual([]);
  });
});

describe('exclusionReason', () => {
  it.each([
    ['https://mail.google.com/mail/u/0/#inbox', 'default_host'],
    ['https://docs.google.com/document/d/1', 'default_host'],
    ['https://myteam.cloudflareaccess.com/cdn-cgi/access/login', 'default_host'],
    ['http://localhost:3000/', 'local'],
    ['http://192.168.1.10/', 'local'],
    ['http://172.20.0.1/', 'local'],
    ['http://intranet/', 'local'],
    ['https://wiki.corp.internal/page', 'local'],
    ['https://onlinebanking.example.co.uk/home', 'sensitive_host'],
    ['https://news.ycombinator.com/login?goto=news', 'sensitive_path'],
    ['https://example.com/account/password/reset', 'sensitive_path'],
    ['chrome://settings', 'scheme'],
    // Sign-in pages written with an underscore or as a page file.
    ['https://git.example.org/users/sign_in', 'sensitive_path'],
    ['https://blog.example.org/wp-login.php', 'sensitive_path'],
    ['https://forum.example.org/login.php?next=/', 'sensitive_path'],
    ['https://shop.example.org/account/Login.aspx', 'sensitive_path'],
    // A host with the dot that ends a fully qualified name is the same host.
    ['https://mail.google.com./mail/u/0/', 'default_host'],
    ['https://www.paypal.com./myaccount', 'default_host'],
    ['https://onlinebanking.example.co.uk./home', 'sensitive_host'],
    ['https://chase.com./', 'sensitive_host'],
    ['http://localhost./', 'local'],
    // Carrier-grade NAT (and mesh VPN) addresses.
    ['http://100.64.0.1/', 'local'],
    ['http://100.127.255.254:8080/admin', 'local'],
    // An IPv6 address has no dot, so every one counts as local, IPv4 addresses written as IPv6 included.
    ['http://[::ffff:192.168.1.10]/', 'local'],
    ['http://[::ffff:127.0.0.1]:3000/', 'local'],
  ])('%s → %s', (url, reason) => {
    expect(exclusionReason(url)).toBe(reason);
  });

  it.each(['http://100.63.0.1/', 'http://100.128.0.1/', 'https://example.org/logins-of-the-year', 'https://example.org/login.pdf.txt/x'])(
    '%s is not taken for a local address or a sign-in page',
    (url) => expect(exclusionReason(url)).toBeNull()
  );

  it('a user-excluded host is excluded with the closing dot too, and the stored address and domain drop the dot', () => {
    expect(exclusionReason('https://forum.example.org./t/1', { extraExcludedHosts: ['example.org'] })).toBe('user_host');
    expect(normalizeUrl('https://Forum.Example.org./t/1?x=1')).toBe('https://forum.example.org/t/1');
    expect(domainOf('https://www.example.org./x')).toBe('example.org');
  });

  it.each(['https://news.ycombinator.com/item?id=1', 'https://x.com/home', 'https://www.instagram.com/', 'https://example.com/2024/the-great-reset/'])(
    '%s is allowed',
    (url) => expect(exclusionReason(url)).toBeNull()
  );

  it('honours user-added and user-allowed hosts', () => {
    expect(exclusionReason('https://reddit.com/r/x', { extraExcludedHosts: ['reddit.com'] })).toBe('user_host');
    expect(exclusionReason('https://healthline.com/a', { allowedHosts: ['healthline.com'] })).toBeNull();
  });

  it('domainOf drops www', () => {
    expect(domainOf('https://www.Example.com/x')).toBe('example.com');
  });
});

describe('text caps and policy', () => {
  it('nothing can exceed the hard caps', () => {
    expect(effectiveCaps({ itemText: 10_000, excerpt: 100 })).toEqual({ itemText: MAX_CAPS.itemText, excerpt: 100, title: MAX_CAPS.title });
  });
  it('cuts and flags, without splitting an emoji', () => {
    expect(cap('a'.repeat(10), 5)).toEqual({ text: 'aaaaa', truncated: true });
    expect(cap('abcd😀', 5)).toEqual({ text: 'abcd', truncated: true });
    expect(cap('  short   text ', 50)).toEqual({ text: 'short text', truncated: false });
  });
  it('page policy', () => {
    const caps = effectiveCaps();
    expect(applyPagePolicy('none', 'T', 'E', caps)).toEqual({ title: '', excerpt: '', truncated: false });
    expect(applyPagePolicy('title_only', 'T', 'E', caps)).toEqual({ title: 'T', excerpt: '', truncated: false });
    expect(applyPagePolicy('full', 'T', 'x'.repeat(600), caps)).toMatchObject({ excerpt: 'x'.repeat(500), truncated: true });
  });
  it('item policy', () => {
    const caps = effectiveCaps();
    expect(applyItemPolicy('title_only', 'hi', caps)).toEqual({ truncated: false });
    expect(applyItemPolicy('full', 'y'.repeat(5000), caps)).toEqual({ text: 'y'.repeat(4000), truncated: true });
  });
});

describe('ulid', () => {
  it('is 26 chars, sortable by time', () => {
    const a = ulid(1_000, () => new Uint8Array(10));
    const b = ulid(2_000, () => new Uint8Array(10).fill(255));
    expect(a).toHaveLength(26);
    expect(a < b).toBe(true);
    expect(ulid()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
