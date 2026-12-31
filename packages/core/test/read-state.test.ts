import { describe, expect, it } from 'vitest';
import { readState } from '../src/read-state';

const MIN = 60_000;
// 2,300 words at 230 wpm → expected 10 minutes.
const article = (engagedMs: number, maxScrollPct: number) => readState({ pageType: 'article', wordCount: 2300, engagedMs, maxScrollPct });

describe('readState', () => {
  it('is n/a for non-articles and very short pages', () => {
    expect(readState({ pageType: 'feed', wordCount: 5000, engagedMs: 10 * MIN, maxScrollPct: 100 })).toBe('n/a');
    expect(readState({ pageType: 'article', wordCount: 100, engagedMs: 10 * MIN, maxScrollPct: 100 })).toBe('n/a');
  });

  it('read needs both ≥60% of expected time and ≥75% scroll', () => {
    expect(article(6 * MIN, 75)).toBe('read');
    expect(article(6 * MIN, 74)).toBe('partial'); // time alone is not enough
    expect(article(5.9 * MIN, 100)).toBe('partial'); // scrolling to the bottom alone is not enough
  });

  it('partial is ≥20% of time or ≥30% scroll', () => {
    expect(article(2 * MIN, 0)).toBe('partial');
    expect(article(0, 30)).toBe('partial');
  });

  it('skim below both', () => {
    expect(article(1.9 * MIN, 29)).toBe('skim');
    expect(article(0, 0)).toBe('skim');
  });
});
