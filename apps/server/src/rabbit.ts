/** Rabbit holes: long sessions that began on one site and ended up on others, from the recorded focus time. */
import { type Session, computeSessions, type SpanRow } from './panels';
import { type Settings, isNoTextHost, isUserExcluded } from './settings';
import { weekBounds } from './time';

export const HOLE_MS = 30 * 60_000;
/** A site is part of a sitting only with this much focus on it: a glance at a link is not a wander. */
export const SITE_MS = 60_000;
/** How far either side of the week sittings are read, so one that crosses midnight on Sunday is seen whole. */
const EDGE_MS = 24 * 3_600_000;

/** `domain` is the name to show: the host you were on, or the site when the sitting used several of its hosts. `title` may be empty: show the name alone. */
export interface RabbitHole {
  start: number;
  focused_ms: number;
  first: { domain: string; site: string; title: string };
  last: { domain: string };
  /** Sites in the order first reached. */
  path: string[];
  most: { domain: string; ms: number };
}
interface Page {
  domain: string;
  title: string | null;
}

/** Second-level names that sell third-level ones (bbc.co.uk, sbi.co.in). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'or', 'ne', 'go', 'gen', 'ind', 'nic', 'res', 'firm', 'mil']);
/** Hosts whose subdomains belong to different people. */
const SHARED_HOSTS = ['substack.com', 'github.io', 'blogspot.com', 'wordpress.com', 'tumblr.com', 'medium.com', 'pages.dev', 'workers.dev', 'netlify.app', 'vercel.app'];

/** The site a host belongs to: m.youtube.com and www.youtube.com are both youtube.com. */
export function siteOf(domain: string): string {
  const parts = domain.toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2 || parts.every((p) => /^\d+$/.test(p))) return parts.join('.');
  const last2 = parts.slice(-2).join('.');
  const keep = SHARED_HOSTS.includes(last2) || (parts[parts.length - 1]!.length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]!)) ? 3 : 2;
  return parts.slice(-keep).join('.');
}

export function findRabbitHoles(sessions: Session[], pages: Map<string, Page>): RabbitHole[] {
  const out: RabbitHole[] = [];
  for (const s of sessions) {
    const steps = s.spans.flatMap((x) => {
      const p = x.visit_id ? pages.get(x.visit_id) : undefined;
      // Pages on X and Instagram have no title kept (it would be a post's words): the site's name stands in for it.
      return p ? [{ domain: siteOf(p.domain), host: p.domain.replace(/^www\./, ''), title: isNoTextHost(p.domain) ? '' : (p.title ?? ''), ms: Math.max(0, x.ended_at - x.started_at) }] : [];
    });
    const hosts = new Map<string, Set<string>>();
    for (const x of steps) hosts.set(x.domain, (hosts.get(x.domain) ?? new Set()).add(x.host));
    const name = (site: string) => (hosts.get(site)!.size === 1 ? [...hosts.get(site)!][0]! : site);
    const all = new Map<string, number>();
    for (const x of steps) all.set(x.domain, (all.get(x.domain) ?? 0) + x.ms);
    const focused = [...all.values()].reduce((a, b) => a + b, 0);
    const time = new Map([...all].filter(([, ms]) => ms >= SITE_MS));
    if (focused < HOLE_MS || time.size < 2) continue;
    const stayed = steps.filter((x) => time.has(x.domain));
    const [domain, ms] = [...time.entries()].sort((a, b) => b[1] - a[1])[0]!;
    out.push({
      start: s.start, focused_ms: focused,
      first: { domain: name(stayed[0]!.domain), site: stayed[0]!.domain, title: stayed[0]!.title },
      last: { domain: name(stayed[stayed.length - 1]!.domain) },
      path: [...time.keys()].map(name),
      most: { domain: name(domain), ms },
    });
  }
  return out.sort((a, b) => b.focused_ms - a.focused_ms);
}

/** Where they usually start: a site that opened at least two of them. */
export function usualTrigger(holes: RabbitHole[]): { domain: string; n: number } | null {
  const n = new Map<string, string[]>();
  for (const h of holes) n.set(h.first.site, [...(n.get(h.first.site) ?? []), h.first.domain]);
  const top = [...n.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  // Named by its host if every one of them began on the same host, else by the site.
  return top && top[1].length >= 2 ? { domain: new Set(top[1]).size === 1 ? top[1][0]! : top[0], n: top[1].length } : null;
}

/** The week's rabbit holes. A sitting belongs, whole, to the week it started in. */
export async function rabbitHoles(db: D1Database, settings: Settings, weekStart: string): Promise<RabbitHole[]> {
  const wb = weekBounds(weekStart, settings.home_tz);
  const [from, to] = [wb.start - EDGE_MS, wb.end + EDGE_MS];
  const [spans, visits] = await db.batch([
    db.prepare(`SELECT device_id, visit_id, started_at, ended_at, kind, tz FROM focus_span WHERE kind = 'focused' AND started_at >= ? AND started_at < ? ORDER BY started_at`).bind(from, to),
    db
      .prepare(`SELECT id, domain, title FROM visit WHERE id IN (SELECT visit_id FROM focus_span WHERE kind = 'focused' AND started_at >= ? AND started_at < ?)`)
      .bind(from, to),
  ]);
  const pages = new Map((visits!.results as (Page & { id: string })[]).filter((v) => !isUserExcluded(settings, v.domain)).map((v) => [v.id, v]));
  const sittings = computeSessions(spans!.results as SpanRow[], settings.thresholds.session_gap_ms).filter((s) => s.start >= wb.start && s.start < wb.end);
  return findRabbitHoles(sittings, pages);
}
