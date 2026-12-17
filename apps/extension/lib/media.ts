// Background audio → focus_span(kind=media). Pure state step so the rules are testable:
//   - nothing counts while the screen is locked (the caller passes qualifying=false then);
//   - a gap longer than MEDIA_GAP_MS since the last check means the machine slept (alarms fire every
//     30 s while awake): the span ends at the last check, so sleep is never counted;
//   - a span never runs longer than MEDIA_MAX_SPAN_MS: it is closed and a new one starts.

export const MIN_MEDIA_SPAN_MS = 1000;
export const MEDIA_GAP_MS = 3 * 60_000;
export const MEDIA_MAX_SPAN_MS = 4 * 3600_000;

export interface MediaState {
  startedAt: number;
  /** Last time the state was evaluated while the span was running. */
  checkedAt?: number;
}

export function stepMedia(media: MediaState | null | undefined, qualifying: boolean, now: number): { media: MediaState | null; spans: [number, number][] } {
  const spans: [number, number][] = [];
  const emit = (a: number, b: number) => {
    if (b - a >= MIN_MEDIA_SPAN_MS) spans.push([a, b]);
  };
  let cur = media ?? null;
  if (cur) {
    const last = cur.checkedAt ?? cur.startedAt;
    if (now - last > MEDIA_GAP_MS) {
      // Asleep (or the worker was gone) since `last`: end there and don't count the gap.
      emit(cur.startedAt, last);
      cur = null;
    } else if (!qualifying) {
      emit(cur.startedAt, now);
      return { media: null, spans };
    } else if (now - cur.startedAt >= MEDIA_MAX_SPAN_MS) {
      emit(cur.startedAt, now);
      return { media: { startedAt: now, checkedAt: now }, spans };
    } else {
      return { media: { ...cur, checkedAt: now }, spans };
    }
  }
  return { media: qualifying ? { startedAt: now, checkedAt: now } : null, spans };
}
