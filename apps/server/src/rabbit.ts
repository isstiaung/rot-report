/** Rabbit holes: long sessions that began on one site and ended up on others, from the recorded focus time. */
import { type Session, computeSessions, type SpanRow } from './panels';
import { type Settings, isUserExcluded } from './settings';
import { weekBounds } from './time';

export const HOLE_MS = 30 * 60_000;

export interface RabbitHole {
  start: number;
  focused_ms: number;
  first: { domain: string; title: string };
  last: { domain: string };
  /** Sites in the order first reached. */
  path: string[];
  most: { domain: string; ms: number };
}
interface Page {
  domain: string;
  title: string;
}

export function findRabbitHoles(sessions: Session[], pages: Map<string, Page>): RabbitHole[] {
  const out: RabbitHole[] = [];
  for (const s of sessions) {
    const steps = s.spans.flatMap((x) => {
      const p = x.visit_id ? pages.get(x.visit_id) : undefined;
      return p ? [{ ...p, ms: Math.max(0, x.ended_at - x.started_at) }] : [];
    });
    const time = new Map<string, number>();
    for (const x of steps) time.set(x.domain, (time.get(x.domain) ?? 0) + x.ms);
    const focused = [...time.values()].reduce((a, b) => a + b, 0);
    if (focused < HOLE_MS || time.size < 2) continue;
    const [domain, ms] = [...time.entries()].sort((a, b) => b[1] - a[1])[0]!;
    out.push({ start: s.start, focused_ms: focused, first: { domain: steps[0]!.domain, title: steps[0]!.title }, last: { domain: steps[steps.length - 1]!.domain }, path: [...time.keys()], most: { domain, ms } });
  }
  return out.sort((a, b) => b.focused_ms - a.focused_ms);
}

/** Where they usually start: a site that opened at least two of them. */
export function usualTrigger(holes: RabbitHole[]): { domain: string; n: number } | null {
  const n = new Map<string, number>();
  for (const h of holes) n.set(h.first.domain, (n.get(h.first.domain) ?? 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 2 ? { domain: top[0], n: top[1] } : null;
}

export async function rabbitHoles(db: D1Database, settings: Settings, weekStart: string): Promise<RabbitHole[]> {
  const wb = weekBounds(weekStart, settings.home_tz);
  const [spans, visits] = await db.batch([
    db.prepare(`SELECT device_id, visit_id, started_at, ended_at, kind, tz FROM focus_span WHERE kind = 'focused' AND started_at >= ? AND started_at < ? ORDER BY started_at`).bind(wb.start, wb.end),
    db
      .prepare(`SELECT id, domain, title FROM visit WHERE id IN (SELECT visit_id FROM focus_span WHERE kind = 'focused' AND started_at >= ? AND started_at < ?)`)
      .bind(wb.start, wb.end),
  ]);
  const pages = new Map((visits!.results as (Page & { id: string })[]).filter((v) => !isUserExcluded(settings, v.domain)).map((v) => [v.id, v]));
  return findRabbitHoles(computeSessions(spans!.results as SpanRow[], settings.thresholds.session_gap_ms), pages);
}
