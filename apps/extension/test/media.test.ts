import { describe, expect, it } from 'vitest';
import { MEDIA_GAP_MS, MEDIA_MAX_SPAN_MS, stepMedia } from '../lib/media';

const H = 3600_000;

describe('background audio spans', () => {
  it('starts, keeps running while checked, ends when audio stops', () => {
    let st = stepMedia(null, true, 0);
    expect(st).toEqual({ media: { startedAt: 0, checkedAt: 0 }, spans: [] });
    st = stepMedia(st.media, true, 30_000);
    expect(st.media).toEqual({ startedAt: 0, checkedAt: 30_000 });
    st = stepMedia(st.media, false, 60_000);
    expect(st).toEqual({ media: null, spans: [[0, 60_000]] });
  });

  it('a sleep (no check for longer than the gap) ends the span at the last check: sleep is never counted', () => {
    const asleepFrom = 10 * 60_000;
    const wake = asleepFrom + 8 * H;
    const st = stepMedia({ startedAt: 0, checkedAt: asleepFrom }, true, wake);
    expect(st.spans).toEqual([[0, asleepFrom]]);
    expect(st.media).toEqual({ startedAt: wake, checkedAt: wake }); // still playing after wake: a new span
    expect(stepMedia({ startedAt: 0, checkedAt: asleepFrom }, false, wake)).toEqual({ media: null, spans: [[0, asleepFrom]] });
    // a gap just under the limit is not a sleep
    expect(stepMedia({ startedAt: 0, checkedAt: 0 }, true, MEDIA_GAP_MS).spans).toEqual([]);
  });

  it('no span runs longer than the cap: it is split', () => {
    const st = stepMedia({ startedAt: 0, checkedAt: MEDIA_MAX_SPAN_MS - 30_000 }, true, MEDIA_MAX_SPAN_MS);
    expect(st.spans).toEqual([[0, MEDIA_MAX_SPAN_MS]]);
    expect(st.media).toEqual({ startedAt: MEDIA_MAX_SPAN_MS, checkedAt: MEDIA_MAX_SPAN_MS });
  });

  it('locking the screen (caller passes qualifying=false) ends the span; sub-second spans are dropped', () => {
    expect(stepMedia({ startedAt: 1000, checkedAt: 1000 }, false, 61_000).spans).toEqual([[1000, 61_000]]);
    expect(stepMedia({ startedAt: 1000, checkedAt: 1000 }, false, 1500)).toEqual({ media: null, spans: [] });
    expect(stepMedia(null, false, 5)).toEqual({ media: null, spans: [] });
  });
});
