/** Device time zone, always one the server (and Intl) can use. */

function usable(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns `tz` if Intl accepts it. Otherwise (e.g. `Etc/Unknown`, reported by some Android builds) a fixed zone from
 * the UTC offset: `Etc/GMT-5` for UTC+5 (the Etc sign is inverted), or `UTC` for zero and non-whole-hour offsets.
 * Records also carry `utc_offset_min`, so nothing is lost for half-hour zones.
 */
export function safeTimeZone(tz: string | undefined, utcOffsetMin: number): string {
  if (tz && usable(tz)) return tz;
  if (utcOffsetMin === 0 || utcOffsetMin % 60 !== 0) return 'UTC';
  const h = utcOffsetMin / 60;
  const name = `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`;
  return usable(name) ? name : 'UTC';
}

/** How long an answer of `deviceTimeZone` is reused. A changed zone (travel, a new setting) is picked up within this. */
const ZONE_CACHE_MS = 60_000;
let cached: { tz: string; offset: number; at: number } | undefined;

/**
 * The device's IANA time zone, made safe with `safeTimeZone`. Asking Intl builds two formatters, and every record
 * carries the zone, so the answer is kept for a minute (per UTC offset, which the fallback depends on).
 */
export function deviceTimeZone(at: number = Date.now()): string {
  const offset = -new Date(at).getTimezoneOffset();
  const wall = Date.now();
  if (cached && cached.offset === offset && Math.abs(wall - cached.at) < ZONE_CACHE_MS) return cached.tz;
  let tz = '';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    tz = '';
  }
  cached = { tz: safeTimeZone(tz, offset), offset, at: wall };
  return cached.tz;
}
