/** Time-zone helpers. Week = Monday 00:00 → next Monday 00:00 in the home zone (D-10). Dates are 'YYYY-MM-DD'. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTz(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
}

export function localParts(ms: number, tz: string): LocalParts {
  const parts = formatter(tz).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAYS[get('weekday')] ?? 1,
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function localDay(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Minutes since local midnight. */
export function localMinuteOfDay(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  return p.hour * 60 + p.minute;
}

export function monthKey(ms: number, tz: string): string {
  return localDay(ms, tz).slice(0, 7);
}

export function parseDay(day: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

export function isDay(day: unknown): day is string {
  return typeof day === 'string' && parseDay(day) !== null;
}

/** Calendar arithmetic on dates (no zones involved). */
export function addDays(day: string, n: number): string {
  const p = parseDay(day);
  if (!p) throw new Error(`bad day ${day}`);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** ISO weekday of a calendar date (1 = Monday). */
export function weekdayOf(day: string): number {
  const p = parseDay(day)!;
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** The UTC instant of a local wall-clock time in `tz`. For times skipped by DST, returns the instant just after the gap. */
export function zonedTimeToUtc(day: string, hour: number, minute: number, tz: string): number {
  const p = parseDay(day);
  if (!p) throw new Error(`bad day ${day}`);
  const wall = Date.UTC(p.y, p.m - 1, p.d, hour, minute);
  // Two passes of offset correction handle DST transitions.
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const lp = localParts(guess, tz);
    const asUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
    const diff = wall - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  // A skipped time never matches: the passes swing between just before the gap and just after it. Take the one after.
  const lp = localParts(guess, tz);
  const left = wall - Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
  return left > 0 ? guess + left : guess;
}

/** Start of the local day in `tz` as a UTC instant. */
export function dayStart(day: string, tz: string): number {
  return zonedTimeToUtc(day, 0, 0, tz);
}

/** Monday (YYYY-MM-DD) of the week containing `ms` in `tz`. */
export function weekStartOf(ms: number, tz: string): string {
  const day = localDay(ms, tz);
  return addDays(day, 1 - weekdayOf(day));
}

/** Monday of the week containing a calendar date. */
export function mondayOf(day: string): string {
  return addDays(day, 1 - weekdayOf(day));
}

export interface WeekBounds {
  weekStart: string;
  start: number;
  end: number;
  days: string[];
}

export function weekBounds(weekStart: string, tz: string): WeekBounds {
  const monday = mondayOf(weekStart);
  const next = addDays(monday, 7);
  return {
    weekStart: monday,
    start: dayStart(monday, tz),
    end: dayStart(next, tz),
    days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)),
  };
}

/** Accepts an ISO date or datetime, or epoch ms. Returns epoch ms or null. */
export function parseInstant(value: unknown, tz = 'UTC', endOfDay = false): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  if (isDay(value)) return endOfDay ? dayStart(addDays(value, 1), tz) : dayStart(value, tz);
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

export function formatMinutes(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatClock(minuteOfDay: number): string {
  const m = Math.round(minuteOfDay);
  return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
}
