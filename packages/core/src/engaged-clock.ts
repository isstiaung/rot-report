/**
 * Engaged-time clock (PRD §6.2). Time accrues only while the tab is visible AND the window is focused
 * AND there was input within the idle cut-off. Event-driven with explicit timestamps, so it is exact
 * and testable: callers pass `now` (ms) on every call; no timers inside.
 */

export interface EngagedClockOptions {
  /** Idle cut-off in ms: 30 s by default, 90 s on article pages (D-3). */
  idleCutoffMs: number;
}

export interface Span {
  start: number;
  end: number;
}

export class EngagedClock {
  private visible = false;
  private focused = false;
  private lastInputAt = Number.NEGATIVE_INFINITY;
  /** Time up to which engagement has been accounted for. */
  private accountedTo: number;
  private engaged = 0;
  private readonly spans: Span[] = [];
  private openSpan: Span | null = null;

  constructor(start: number, private opts: EngagedClockOptions) {
    this.accountedTo = start;
  }

  setIdleCutoff(ms: number, now: number): void {
    this.advance(now);
    this.opts = { ...this.opts, idleCutoffMs: ms };
    this.closeIfInactive(now);
  }

  setVisible(visible: boolean, now: number): void {
    this.advance(now);
    this.visible = visible;
    this.closeIfInactive(now);
  }

  setFocused(focused: boolean, now: number): void {
    this.advance(now);
    this.focused = focused;
    this.closeIfInactive(now);
  }

  /** Scroll, key, pointer, touch (including scroll momentum on touch devices). */
  input(now: number): void {
    this.advance(now);
    this.lastInputAt = now;
  }

  /** Total engaged ms up to `now`. */
  engagedMs(now: number): number {
    this.advance(now);
    return this.engaged;
  }

  /** When the clock goes idle unless more input arrives: the last input plus the cut-off. Idle after this moment. */
  idleAt(): number {
    return this.lastInputAt + this.opts.idleCutoffMs;
  }

  /** Whether the clock is accruing at `now`. */
  isEngaged(now: number): boolean {
    this.advance(now);
    return this.activeAt(now);
  }

  /** Closed engaged spans plus the open one cut at `now`. Used for `focus_span(kind=focused)`. */
  engagedSpans(now: number): Span[] {
    this.advance(now);
    return this.openSpan ? [...this.spans, { start: this.openSpan.start, end: now }] : [...this.spans];
  }

  /** Remove and return closed spans (for emitting); the open span stays. */
  drainClosedSpans(now: number): Span[] {
    this.advance(now);
    return this.spans.splice(0, this.spans.length);
  }

  private activeAt(t: number): boolean {
    return this.visible && this.focused && t - this.lastInputAt <= this.opts.idleCutoffMs;
  }

  /** Account for [accountedTo, now] under the state that held during that interval. */
  private advance(now: number): void {
    if (now <= this.accountedTo) return;
    const from = this.accountedTo;
    if (this.visible && this.focused) {
      const idleAt = this.lastInputAt + this.opts.idleCutoffMs;
      const end = Math.min(now, idleAt);
      if (end > from) {
        this.engaged += end - from;
        if (!this.openSpan) this.openSpan = { start: from, end };
        this.openSpan.end = end;
      }
      if (idleAt < now) this.closeSpan();
    } else {
      this.closeSpan();
    }
    this.accountedTo = now;
    if (!this.activeAt(now)) this.closeSpan();
  }

  /** A state change that stops accrual closes the open span right away, so it can be drained and emitted. */
  private closeIfInactive(now: number): void {
    if (now >= this.accountedTo && !this.activeAt(now)) this.closeSpan();
  }

  private closeSpan(): void {
    if (this.openSpan) {
      if (this.openSpan.end > this.openSpan.start) this.spans.push(this.openSpan);
      this.openSpan = null;
    }
  }
}
