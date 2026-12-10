import type { CliRenderer } from '@opentui/core';

type ScrollClock = Pick<CliRenderer['clock'], 'now' | 'setTimeout' | 'clearTimeout'>;
const GESTURE_IDLE_MS = 140;
const AXIS_DECISION_MS = 45;

export class ReplayTrackScroll {
  #axis?: 'horizontal' | 'vertical';
  #last = -Infinity;
  #queued = 0;
  #decision?: ReturnType<ScrollClock['setTimeout']>;

  constructor(private clock: ScrollClock, private pan: (delta: number) => void) {}

  handle(axis: 'horizontal' | 'vertical', delta = 0) {
    const now = this.clock.now();
    if (now - this.#last >= GESTURE_IDLE_MS) this.reset();
    this.#last = now;
    if (this.#axis === 'vertical') return axis === 'vertical';
    if (this.#axis === 'horizontal') {
      if (axis === 'horizontal') this.pan(delta);
      return false;
    }
    if (axis === 'vertical') {
      this.clearDecision();
      this.#axis = 'vertical';
      return true;
    }
    this.#queued += delta;
    this.#decision ??= this.clock.setTimeout(() => {
      const movement = this.#queued;
      this.clearDecision();
      if (movement !== 0) {
        this.#axis = 'horizontal';
        this.pan(movement);
      }
    }, AXIS_DECISION_MS);
    return false;
  }

  reset() {
    this.clearDecision();
    this.#axis = undefined;
    this.#last = -Infinity;
  }

  private clearDecision() {
    if (this.#decision !== undefined) this.clock.clearTimeout(this.#decision);
    this.#decision = undefined;
    this.#queued = 0;
  }
}
