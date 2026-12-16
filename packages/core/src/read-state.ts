import type { PageType, ReadState } from './types';

/** D-3 thresholds (signed off, calibrated in M1). All are settings. */
export interface ReadThresholds {
  wpm: number;
  minWords: number;
  readTimeFrac: number;
  readScrollPct: number;
  partialTimeFrac: number;
  partialScrollPct: number;
}

export const DEFAULT_READ_THRESHOLDS: ReadThresholds = {
  wpm: 230,
  minWords: 100,
  readTimeFrac: 0.6,
  readScrollPct: 75,
  partialTimeFrac: 0.2,
  partialScrollPct: 30,
};

export interface ReadInput {
  pageType: PageType;
  wordCount: number;
  engagedMs: number;
  /** 0–100, deepest scroll reached as a share of the article body. */
  maxScrollPct: number;
}

/** PRD §6.3. Only articles get a read state; everything else is `n/a`. */
export function readState(input: ReadInput, t: ReadThresholds = DEFAULT_READ_THRESHOLDS): ReadState {
  if (input.pageType !== 'article' || input.wordCount <= t.minWords) return 'n/a';
  const expectedMs = (input.wordCount / t.wpm) * 60_000;
  const timeFrac = input.engagedMs / expectedMs;
  if (timeFrac >= t.readTimeFrac && input.maxScrollPct >= t.readScrollPct) return 'read';
  if (timeFrac >= t.partialTimeFrac || input.maxScrollPct >= t.partialScrollPct) return 'partial';
  return 'skim';
}
