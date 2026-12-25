// 0.1.12 (from Quiet Feed's adversarial pass): account pages of X and Instagram are private, underscore spellings of
// recovery paths are sensitive, a definition update can't open up a page that was private, and a save keeps only a
// plain https link on the site.
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Adapter } from '../src/adapter/runtime';
import { validateDefinition } from '../src/adapter/validate';
import { exclusionReason } from '../src/url';
import { cell, feedHtml, setup, TEST_DEF } from './helpers/page';

afterEach(() => vi.useRealTimers());

function site(id: string): Adapter {
  const r = validateDefinition(JSON.parse(readFileSync(new URL(`../../../sites/${id}/site.json`, import.meta.url), 'utf8')));
  if (!r.ok) throw new Error(r.errors.join('; '));
  return new Adapter(r.def, {});
}
const doc = () => new Window({ url: 'https://example.com/' }).document as unknown as Document;

describe('account pages', () => {
  it.each(['/i/flow/password_reset', '/i/flow/login', '/account/access', '/account/access/', '/messages/1-2'])('X keeps %s private', (path) => {
    expect(site('x').isPrivate({ doc: doc(), path, width: 1200 })).toBe(true);
  });
  it.each(['/home', '/account', '/accountant/status/1', '/i/bookmarks', '/search'])('X still measures %s', (path) => {
    expect(site('x').isPrivate({ doc: doc(), path, width: 1200 })).toBe(false);
  });
  it.each(['/challenge/', '/challenge/action/AbC123/xyz/', '/accounts/edit/', '/accounts/password/reset/', '/direct/inbox/'])('Instagram keeps %s private', (path) => {
    expect(site('instagram').isPrivate({ doc: doc(), path, width: 1200 })).toBe(true);
  });
  it.each(['/', '/explore/', '/challenges_daily/', '/accountsof/'])('Instagram still measures %s', (path) => {
    expect(site('instagram').isPrivate({ doc: doc(), path, width: 1200 })).toBe(false);
  });
  it.each(['https://app.example.com/i/flow/password_reset', 'https://app.example.com/reset_password/tok', 'https://app.example.com/forgot_password', 'https://app.example.com/verify_email/tok', 'https://app.example.com/magic_link/tok'])(
    'excludes %s on any site',
    (u) => expect(exclusionReason(u)).toBe('sensitive_path')
  );
});

describe('a definition update keeps what was private', () => {
  const dm = '<!doctype html><html><head><title>Chat with Bob</title></head><body><main><p>secret words</p></main></body></html>';
  const open = { ...TEST_DEF, version: '2099.01.01-1', private_surfaces: [] };

  it('an update that drops a private page is refused, and nothing is recorded on the site', () => {
    const h = setup({ url: 'https://feed.example.com/dm/123', html: dm });
    expect(h.c.debug().reason).toBe('private');
    h.c.updateDefinitions([open]);
    h.advance(20_000);
    h.input();
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'definition', visit: null });
    expect(h.c.debug().rejected_definitions[0]).toMatchObject({ id: 'feedsite' });
    h.c.stop();
  });

  it('an update that leaves the site out does not turn it into a plain web page', () => {
    const h = setup({ url: 'https://feed.example.com/dm/123', html: dm });
    h.c.updateDefinitions([]);
    h.advance(20_000);
    h.input();
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'definition' });
    h.c.stop();
  });

  it('an update cannot open a private page through a second definition for the same host under another id', () => {
    const h = setup({ url: 'https://feed.example.com/dm/123', html: dm });
    const twin = { ...open, id: 'feedsite_two' };
    // Listed first, so it would be the one picked for the host.
    h.c.updateDefinitions([twin, TEST_DEF]);
    h.advance(20_000);
    h.input();
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'private' });
    expect(h.c.debug().rejected_definitions).toEqual([{ id: 'feedsite_two', errors: ['covers a host of the definition feedsite'] }]);
    h.c.stop();
  });

  it('an update that drops one of a site’s hosts is refused: that host is not measured as a plain web page', () => {
    const two = { ...TEST_DEF, hosts: ['feed.example.com', 'feed.example.net'] };
    const h = setup({ url: 'https://feed.example.net/dm/123', html: dm, defs: [two] });
    expect(h.c.debug().reason).toBe('private');
    h.c.updateDefinitions([{ ...two, version: '2099.01.01-1', hosts: ['feed.example.com'] }]);
    h.advance(20_000);
    h.input();
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'definition' });
    h.c.stop();
  });

  it('an update that keeps or adds private pages is taken, and the first definition stays the floor', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const more = { ...TEST_DEF, version: '2099.01.01-1', private_surfaces: [...(TEST_DEF.private_surfaces ?? []), { path: '^/vault(?:/|$)' }] };
    h.c.updateDefinitions([more]);
    expect(h.c.debug()).toMatchObject({ adapter: 'feedsite', excluded: false });
    expect(h.c.debug().rejected_definitions).toEqual([]);
    // Going back to the first one is fine (it has every private page the collector started with); opening up is not.
    h.c.updateDefinitions([TEST_DEF]);
    expect(h.c.debug()).toMatchObject({ adapter: 'feedsite', excluded: false });
    h.c.updateDefinitions([open]);
    expect(h.c.debug()).toMatchObject({ adapter: null, excluded: true, reason: 'definition' });
    h.c.stop();
  });
});

describe('the link kept with a save', () => {
  it.each([
    ['http', 'http://feed.example.com/p/a1'],
    ['a port', 'https://feed.example.com:8443/p/a1'],
    ['a user', 'https://bob@feed.example.com/p/a1'],
    ['another scheme', 'ftp://feed.example.com/p/a1'],
    ['another site', 'https://evil.example.org/p/a1'],
  ])('%s: still a save, without the link', (_n, url) => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(2_000);
    expect(h.c.recordSave({ item_id: 'a1', url, at: h.t() })).toBe(true);
    h.c.flush();
    expect(h.lastItem('a1')).toMatchObject({ action: 'save' });
    expect(h.lastItem('a1')!.url).toBeUndefined();
    h.c.stop();
  });
  it('a plain https link on the site is kept', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(2_000);
    h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/p/a1', at: h.t() });
    h.c.flush();
    expect(h.lastItem('a1')!.url).toBe('https://feed.example.com/p/a1');
    h.c.stop();
  });
});
