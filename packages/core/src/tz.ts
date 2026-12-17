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

/** The device's IANA time zone, made safe with `safeTimeZone`. */
export function deviceTimeZone(at: number = Date.now()): string {
  let tz = '';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    tz = '';
  }
  return safeTimeZone(tz, -new Date(at).getTimezoneOffset());
}
