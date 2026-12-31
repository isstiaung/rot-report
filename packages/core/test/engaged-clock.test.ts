import { describe, expect, it } from 'vitest';
import { EngagedClock } from '../src/engaged-clock';

const S = 1000;
const make = (cutoff = 30 * S) => new EngagedClock(0, { idleCutoffMs: cutoff });

describe('EngagedClock', () => {
  it('accrues nothing until visible, focused and recent input all hold', () => {
    const c = make();
    c.input(0);
    expect(c.engagedMs(10 * S)).toBe(0); // not visible/focused
    c.setVisible(true, 10 * S);
    expect(c.engagedMs(20 * S)).toBe(0); // not focused
    c.setFocused(true, 20 * S);
    expect(c.engagedMs(25 * S)).toBe(5 * S); // input at 0, cutoff 30 s → active until 30 s
    expect(c.engagedMs(60 * S)).toBe(10 * S); // stopped at 30 s
  });

  it('stops at the idle cut-off and resumes on input', () => {
    const c = make();
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(0);
    expect(c.engagedMs(100 * S)).toBe(30 * S);
    c.input(100 * S);
    expect(c.engagedMs(110 * S)).toBe(40 * S);
  });

  it('says when it goes idle: the last input plus the cut-off', () => {
    const c = make();
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    expect(c.idleAt()).toBe(Number.NEGATIVE_INFINITY); // no input yet: idle from the start
    c.input(5 * S);
    expect(c.idleAt()).toBe(35 * S);
    expect(c.isEngaged(35 * S)).toBe(true);
    expect(c.isEngaged(35 * S + 1)).toBe(false);
  });

  it('pauses when the tab is hidden or the window loses focus', () => {
    const c = make();
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(0);
    c.input(10 * S);
    c.setVisible(false, 15 * S);
    c.input(20 * S); // input while hidden doesn't count
    expect(c.engagedMs(25 * S)).toBe(15 * S);
    c.setVisible(true, 25 * S); // last input 20 s, still within cut-off
    expect(c.engagedMs(30 * S)).toBe(20 * S);
    c.setFocused(false, 30 * S);
    expect(c.engagedMs(45 * S)).toBe(20 * S);
  });

  it('uses the longer article cut-off', () => {
    const c = make(90 * S);
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(0);
    expect(c.engagedMs(200 * S)).toBe(90 * S);
  });

  it('records engaged spans with gaps', () => {
    const c = make(30 * S);
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(0); // active 0–30
    c.input(50 * S); // active 50–80
    c.setVisible(false, 60 * S); // cut at 60
    expect(c.engagedSpans(100 * S)).toEqual([
      { start: 0, end: 30 * S },
      { start: 50 * S, end: 60 * S },
    ]);
  });

  it('keeps one open span across many inputs and drains closed spans', () => {
    const c = make(30 * S);
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    for (let t = 0; t <= 100 * S; t += 5 * S) c.input(t);
    expect(c.engagedSpans(110 * S)).toEqual([{ start: 0, end: 110 * S }]);
    expect(c.drainClosedSpans(110 * S)).toEqual([]);
    expect(c.drainClosedSpans(200 * S)).toEqual([{ start: 0, end: 130 * S }]);
    expect(c.engagedSpans(200 * S)).toEqual([]);
  });

  it('ignores time going backwards', () => {
    const c = make();
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(10 * S);
    expect(c.engagedMs(20 * S)).toBe(10 * S);
    expect(c.engagedMs(15 * S)).toBe(10 * S);
  });
});
