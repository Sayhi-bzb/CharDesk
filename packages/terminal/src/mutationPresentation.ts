import { CellPlaneIndex, decodeCellPlaneOperationRows } from '@chardesk/cell-plane';
import type { GridCell } from '@chardesk/cell-plane/types';
import type { CellRect } from '@chardesk/cell-core';
import { getGraphemeCellWidth, getTextCellWidth } from '@chardesk/protocol';
import type { CanvasMutationActivityEvent } from '@chardesk/local-runtime/agents';
import { CANVAS_READ_CAMERA } from '@chardesk/editor-core/viewport';
import { areJsonValuesEqual } from '@chardesk/editor-core/equality';
import { ACTIVITY_DURATION_UNIT_MS, eraseCharacterActivityDuration, writeActivityDuration } from './activityTiming.ts';

type PlacedCell = { x: number; y: number; cell: GridCell };
type Group = {
  x: number;
  y: number;
  width: number;
  unit: number;
  before: PlacedCell[];
  after: PlacedCell[];
};
type MutationActivity = Pick<CanvasMutationActivityEvent, 'kind' | 'before' | 'after'> & {
  writtenCells?: number;
};
const MAX_PRESENTED_CELLS = 32768;

type Columns = { x: number; end: number };

function mergeColumns(ranges: Columns[]) {
  const merged: Columns[] = [];
  for (const range of ranges.sort((left, right) => left.x - right.x)) {
    const last = merged.at(-1);
    if (last && range.x <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

function intersectsColumns(ranges: readonly Columns[], x: number, end: number) {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle]!.end <= x) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length && ranges[low]!.x < end;
}

export class MutationPresentation {
  readonly mode: 'character' | 'line';
  readonly units: number;
  readonly duration: number;
  readonly revealDuration: number;
  readonly timedReveal: boolean;
  readonly #rows = new Map<number, Group[]>();
  readonly #resolved = new Map<number, CellRect[]>();
  readonly #highlightChangedOnly: boolean;
  readonly #rightToLeft: boolean;
  #elapsed = 0;
  visible = 0;
  constructor(template: MutationPresentation);
  constructor(event: MutationActivity, viewport: CellRect);
  constructor(event: MutationPresentation | MutationActivity, viewport?: CellRect) {
    if (event instanceof MutationPresentation) {
      this.mode = event.mode;
      this.units = event.units;
      this.duration = event.duration;
      this.revealDuration = event.revealDuration;
      this.timedReveal = event.timedReveal;
      this.#rows = new Map(event.#rows);
      this.#highlightChangedOnly = event.#highlightChangedOnly;
      this.#rightToLeft = event.#rightToLeft;
      return;
    }
    if (!viewport) throw new Error('Mutation presentation requires a viewport.');
    const restore = event.kind === 'restore';
    const code = event.kind === 'code';
    this.#highlightChangedOnly = restore || code;
    const erase = event.kind === 'erase';
    const beforeRows = code || viewport.width * viewport.height <= MAX_PRESENTED_CELLS
      ? decodeCellPlaneOperationRows(event.before)
      : [];
    const changed = new Map(beforeRows
      .filter(row => code || (row.y >= viewport.y && row.y < viewport.y + viewport.height))
      .map(row => [
        row.y,
        mergeColumns([
          ...row.erase.map(range => ({ x: range.from, end: range.to + 1 })),
          ...row.spans.map(span => ({ x: span.x, end: span.x + getTextCellWidth(span.text) })),
        ]),
      ] as const));
    let fullCode = false;
    if (code) {
      let cells = 0;
      for (const ranges of changed.values())
        for (const range of ranges) cells += range.end - range.x;
      fullCode = cells <= MAX_PRESENTED_CELLS;
    }
    const bounds = fullCode ? event.before.bounds : viewport;
    let erasedCells = 0;
    let groups: Group[] = [];
    if (fullCode || bounds.width * bounds.height <= MAX_PRESENTED_CELLS) {
      if (erase) {
        for (const row of beforeRows)
          for (const span of row.spans) erasedCells += getTextCellWidth(span.text);
      }
      const cells: Array<PlacedCell & { before: boolean }> = [];
      for (const [operation, before] of [
        [event.before, true],
        [event.after, false],
      ] as const) {
        const source = new CellPlaneIndex([operation]);
        try {
          source.visit(
            { ...bounds, x: bounds.x - 1, width: bounds.width + 2 },
            (x, y, cell) => {
              const width = getGraphemeCellWidth(cell.char);
              const ranges = changed.get(y);
              if (ranges && intersectsColumns(ranges, x, x + width))
                cells.push({ x, y, cell: structuredClone(cell), before });
            }
          );
        } finally {
          source.dispose();
        }
      }
      cells.sort((a, b) => a.y - b.y || a.x - b.x);
      for (const item of cells) {
        const width = getGraphemeCellWidth(item.cell.char);
        let group = groups.at(-1);
        if (!group || group.y !== item.y || group.x + group.width <= item.x) {
          group = { x: item.x, y: item.y, width, unit: 0, before: [], after: [] };
          groups.push(group);
        } else group.width = Math.max(group.width, item.x + width - group.x);
        group[item.before ? 'before' : 'after'].push({ x: item.x, y: item.y, cell: item.cell });
      }
      groups = groups.filter((group) => !areJsonValuesEqual(group.before, group.after));
    }
    const rowOrder = [...new Set(groups.map((group) => group.y))];
    const write = event.kind === 'write' || event.kind === 'render';
    const cellCount = fullCode ? groups.reduce((total, group) => total + group.width, 0) :
      erase ? erasedCells : write ? event.writtenCells : undefined;
    const characterSweep = (cellCount ?? Infinity) <= CANVAS_READ_CAMERA.width * CANVAS_READ_CAMERA.height;
    const shortRestore = restore && event.before.bounds.height === 1 &&
      event.before.bounds.width <= CANVAS_READ_CAMERA.width;
    this.mode = characterSweep || shortRestore ? 'character' : 'line';
    this.#rightToLeft = erase && characterSweep;
    this.timedReveal = erase || this.mode === 'line';
    if (erase) rowOrder.reverse();
    this.#rows = new Map(rowOrder.map(y => [y, []]));
    for (const group of groups) this.#rows.get(group.y)!.push(group);
    const character = this.mode === 'character';
    let unit = 0;
    for (const row of this.#rows.values()) {
      if (character) {
        for (const group of this.#rightToLeft ? row.toReversed() : row) group.unit = unit++;
      } else {
        for (const group of row) group.unit = unit;
        unit++;
      }
    }
    this.units = unit;
    this.revealDuration = erase && character
      ? eraseCharacterActivityDuration(this.units)
      : writeActivityDuration(this.mode, this.units);
    this.duration = this.revealDuration + ACTIVITY_DURATION_UNIT_MS;
  }
  sample(visible: number, elapsed: number) {
    this.visible = this.timedReveal
      ? Math.min(this.units, Math.floor(elapsed * this.units / this.revealDuration))
      : visible;
    this.#elapsed = elapsed;
  }
  group(x: number, y: number, width: number) {
    return this.#rows.get(y)?.find((group) => group.x < x + width && x < group.x + group.width);
  }
  rowNumbers() {
    return this.#rows.keys();
  }
  changedRegions(): CellRect[] {
    const regions: CellRect[] = [];
    for (const groups of this.#rows.values()) {
      for (const { x, y, width } of groups) {
        const previous = regions.at(-1);
        if (previous?.y === y && previous.x + previous.width === x)
          regions[regions.length - 1] = { ...previous, width: previous.width + width };
        else regions.push({ x, y, width, height: 1 });
      }
    }
    return regions;
  }
  get active() {
    return this.#rows.size > 0;
  }
  #resolve(matches: (group: Group) => boolean) {
    const resolved: CellRect[] = [];
    for (const [y, groups] of this.#rows) {
      const remaining = groups.filter((group) => {
        if (!matches(group)) return true;
        resolved.push({ x: group.x, y, width: group.width, height: 1 });
        return false;
      });
      if (remaining.length) this.#rows.set(y, remaining);
      else this.#rows.delete(y);
    }
    for (const bounds of resolved) {
      const row = this.#resolved.get(bounds.y) ?? [];
      row.push(bounds);
      this.#resolved.set(bounds.y, row);
    }
    return resolved;
  }
  reconcile(source: Pick<CellPlaneIndex, 'get'>) {
    return this.#resolve((group) => {
      const current: PlacedCell[] = [];
      const { x, y, width } = group;
      for (let column = x - 1; column < x + width; column += 1) {
        const cell = source.get({ x: column, y });
        if (cell && (column >= x || column + getGraphemeCellWidth(cell.char) > x))
          current.push({ x: column, y, cell });
      }
      return !areJsonValuesEqual(current, group.after);
    });
  }
  resolveOverlaps(bounds: readonly CellRect[]) {
    const rows = new Map<number, CellRect[]>();
    for (const rect of bounds) {
      const row = rows.get(rect.y) ?? [];
      row.push(rect);
      rows.set(rect.y, row);
    }
    return this.resolveOverlapsByRow(rows);
  }
  resolveOverlapsByRow(rows: ReadonlyMap<number, readonly CellRect[]>) {
    return this.#resolve((group) =>
      rows.get(group.y)?.some((rect) =>
        rect.x < group.x + group.width && group.x < rect.x + rect.width
      ) ?? false
    );
  }
  get feedbackRegions(): CellRect[] {
    return this.#sweepFeedback().flatMap(bounds => this.#withoutResolved(bounds));
  }
  #withoutResolved(feedback: CellRect): CellRect[] {
    const cuts = this.#resolved.get(feedback.y);
    if (!cuts) return [feedback];
    const regions: CellRect[] = [];
    const end = feedback.x + feedback.width;
    let start = feedback.x;
    for (const cut of [...cuts].sort((left, right) => left.x - right.x)) {
      if (cut.x >= end) break;
      if (cut.x > start) regions.push({ ...feedback, x: start, width: cut.x - start });
      start = Math.max(start, cut.x + cut.width);
    }
    if (start < end) regions.push({ ...feedback, x: start, width: end - start });
    return regions;
  }
  #sweepFeedback(): CellRect[] {
    const regions: CellRect[] = [];
    for (const groups of this.#rows.values()) {
      const leftmost = groups[0]!;
      const rightmost = groups.at(-1)!;
      const first = this.#rightToLeft ? rightmost : leftmost;
      const last = this.#rightToLeft ? leftmost : rightmost;
      const start = this.revealDuration * first.unit / this.units;
      const end = this.revealDuration * (last.unit + 1) / this.units;
      if (this.#elapsed <= start || this.#elapsed >= end + ACTIVITY_DURATION_UNIT_MS) continue;
      const revealed = (group: Group) => group.unit < this.visible;
      const reached = this.#elapsed >= end ? last :
        this.#rightToLeft ? groups.find(revealed) : groups.findLast(revealed);
      if (!reached) continue;
      if (this.#highlightChangedOnly) {
        for (const group of groups) {
          if (group.unit > reached.unit) break;
          const previous = regions.at(-1);
          if (previous?.y === group.y && previous.x + previous.width === group.x)
            regions[regions.length - 1] = { ...previous, width: previous.width + group.width };
          else regions.push({ x: group.x, y: group.y, width: group.width, height: 1 });
        }
      } else {
        const x = Math.min(first.x, reached.x);
        const right = Math.max(first.x + first.width, reached.x + reached.width);
        regions.push({ x, y: first.y, width: right - x, height: 1 });
      }
    }
    return regions;
  }
  visit(visitor: (x: number, y: number, cell: GridCell) => void) {
    for (const groups of this.#rows.values())
      for (const group of groups) {
        const revealed = group.unit < this.visible;
        for (const { x, y, cell } of group[revealed ? 'after' : 'before'])
          visitor(x, y, revealed ? cell : { ...cell, href: undefined });
      }
  }
  get feedback(): CellRect | null {
    return this.#sweepFeedback().at(-1) ?? null;
  }
}
