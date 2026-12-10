import type { CellPlaneIndex } from '@chardesk/cell-plane';
import type { CellRect } from '@chardesk/cell-core';
import type { CliRenderer } from '@opentui/core';

type Clock = CliRenderer['clock'];

const LOOKAHEAD_CELLS = 24;
const SLICE_MS = 2;
const INTERVAL_MS = 16;

export class TerminalViewportPrewarm {
  #reader?: CellPlaneIndex;
  #direction = { x: 0, y: 0 };
  #pending?: { viewport: CellRect; ahead: CellRect };
  #work?: Generator<void>;
  #timer?: ReturnType<Clock['setTimeout']>;

  constructor(private readonly clock: Clock) {}

  move(reader: CellPlaneIndex, viewport: CellRect, dx: number, dy: number) {
    if (!dx && !dy) return;
    const x = Math.sign(dx);
    const y = Math.sign(dy);
    if (this.#reader !== reader || this.#direction.x !== x || this.#direction.y !== y) {
      this.cancel();
      this.#reader = reader;
      this.#direction = { x, y };
    }
    const ahead = {
      x: viewport.x + Math.min(0, x) * LOOKAHEAD_CELLS,
      y: viewport.y + Math.min(0, y) * LOOKAHEAD_CELLS,
      width: viewport.width + Math.abs(x) * LOOKAHEAD_CELLS,
      height: viewport.height + Math.abs(y) * LOOKAHEAD_CELLS,
    };
    this.#pending = { viewport, ahead };
    this.#timer ??= this.clock.setTimeout(this.#step, INTERVAL_MS);
  }

  cancel() {
    if (this.#timer !== undefined) this.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
    this.#work?.return(undefined);
    this.#work = undefined;
    this.#reader = undefined;
  }

  *#prepare(reader: CellPlaneIndex, viewport: CellRect, ahead: CellRect) {
    yield* reader.prepareChunks(viewport);
    yield* reader.prepareChunks(ahead);
  }

  #step = () => {
    this.#timer = undefined;
    if (!this.#work && this.#pending && this.#reader) {
      this.#work = this.#prepare(this.#reader, this.#pending.viewport, this.#pending.ahead);
      this.#pending = undefined;
    }
    const deadline = performance.now() + SLICE_MS;
    while (this.#work && performance.now() < deadline) {
      if (this.#work.next().done) this.#work = undefined;
    }
    if (this.#work || this.#pending) this.#timer = this.clock.setTimeout(this.#step, INTERVAL_MS);
  };
}
