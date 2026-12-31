import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain script without types
import { fill, stripComments } from '../scripts/cf.mjs';

const file = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url).href), 'utf8');
const base = () => JSON.parse(stripComments(file('wrangler.jsonc')));
const example = () => JSON.parse(file('deployment.example.json'));
const mine = {
  hostname: 'rot.my-site.org',
  access_team_domain: 'my-team.cloudflareaccess.com',
  access_aud: 'a'.repeat(64),
  email_from: 'weekly@rot.my-site.org',
  kv_namespace_id: 'b'.repeat(32),
  d1_database_id: '12345678-1234-1234-1234-123456789abc',
};

describe('deploy config (scripts/cf.mjs)', () => {
  it('keeps addresses inside strings when comments are stripped', () => {
    expect(JSON.parse(stripComments('{ // note\n "a": "https://x.example/y//z", /* b */ "c": "say \\"//hi\\"" }'))).toEqual({ a: 'https://x.example/y//z', c: 'say "//hi"' });
  });

  it('the committed config holds only placeholders, and the example file fills it without changing anything', () => {
    const text = file('wrangler.jsonc');
    expect(text).toContain('rotreport.example.com');
    for (const id of text.match(/[0-9a-f-]{32,64}/g) ?? []) expect(id).toMatch(/^[0-]+$/);
    expect(fill(base(), example())).toEqual(base());
  });

  it("fills in one person's values and leaves everything else alone", () => {
    const b = base();
    const c = fill(b, mine);
    expect(c.routes).toEqual([{ pattern: 'rot.my-site.org', custom_domain: true }]);
    expect(c.vars.PUBLIC_ORIGIN).toBe('https://rot.my-site.org');
    expect(c.vars.ACCESS_AUD).toBe(mine.access_aud);
    expect(c.vars.EMAIL_FROM).toBe(mine.email_from);
    expect(c.vars.EXTENSION_LATEST).toBe(b.vars.EXTENSION_LATEST);
    expect(c.kv_namespaces[0].id).toBe(mine.kv_namespace_id);
    expect(c.d1_databases[0]).toMatchObject({ binding: 'DB', database_id: mine.d1_database_id, migrations_dir: 'migrations' });
    expect(c.triggers).toEqual(b.triggers);
    expect(c.r2_buckets).toEqual(b.r2_buckets);
    expect(b.routes[0].pattern).toBe('rotreport.example.com');
  });

  it('optional settings: no backups, own bucket, own extension builds', () => {
    expect(fill(base(), { ...mine, r2_backups_bucket: '' }).r2_buckets).toBeUndefined();
    // Cloudflare's sorter is attached unless you say otherwise; "off" leaves it out, so only your own key is used.
    expect(fill(base(), mine).ai).toEqual({ binding: 'AI' });
    expect(fill(base(), { ...mine, cloudflare_sorter: 'on' }).ai).toEqual({ binding: 'AI' });
    expect(fill(base(), { ...mine, cloudflare_sorter: 'off' }).ai).toBeUndefined();
    expect(() => fill(base(), { ...mine, cloudflare_sorter: 'no' })).toThrow(/cloudflare_sorter/);
    expect(fill(base(), { ...mine, r2_backups_bucket: 'my-backups' }).r2_buckets[0].bucket_name).toBe('my-backups');
    const c = fill(base(), { ...mine, extension_releases_url: 'https://github.com/me/fork/releases/latest', extension_latest: '0.2.0', d1_database_name: 'mydb' });
    expect(c.vars.EXTENSION_RELEASES_URL).toBe('https://github.com/me/fork/releases/latest');
    expect(c.vars.EXTENSION_LATEST).toBe('0.2.0');
    expect(c.d1_databases[0].database_name).toBe('mydb');
  });

  it('says what is wrong in words', () => {
    expect(() => fill(base(), { ...mine, hostname: 'https://rot.my-site.org/app' })).toThrow(/hostname: a hostname such as/);
    expect(() => fill(base(), { ...mine, access_aud: 'short' })).toThrow(/access_aud/);
    expect(() => fill(base(), { ...mine, kv_namespace_id: undefined })).toThrow(/kv_namespace_id/);
    expect(() => fill(base(), { ...mine, hostnme: 'x' })).toThrow(/hostnme: not a setting/);
  });
});
