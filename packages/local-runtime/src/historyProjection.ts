import { CellPlaneIndex, getGridCellWidth, gridChangesToCellPlaneOperation, gridEntriesToCellPlaneOperation, type GridCell } from '@chardesk/cell-plane';
import { GridManager } from '@chardesk/cell-plane/grid';
import { getGraphemeCellWidth } from '@chardesk/protocol';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { CanvasDocumentDraft } from '@chardesk/editor-core/canvasDocumentModel';
import type { CanvasInspectionFrame } from '@chardesk/editor-core/runtime';
import type { CanvasReplayVersion } from './canvasHistory.ts';

export function footprint(cells: CanvasReplayVersion['change']['cells']) {
  const result = new Set<string>();
  for (const [key, before, after] of cells) {
    result.add(key);
    if (
      (before && getGraphemeCellWidth(before.char) > 1) ||
      (after && getGraphemeCellWidth(after.char) > 1)
    ) {
      const [x, y] = key.split(',').map(Number);
      result.add(`${x! + 1},${y}`);
    }
  }
  return result;
}

export function footprintBounds(points: ReadonlySet<string>) {
  if (!points.size) return null;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const key of points) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export const canvasHistoryChangeBounds = (change: CanvasReplayVersion['change']) =>
  footprintBounds(footprint(change.cells));

export function historyPage(snapshot: CanvasDocumentDraft) {
  const result = snapshot.pages[0];
  if (snapshot.mode !== 'freeform' || snapshot.pages.length !== 1 || !result)
    throw new Error('Local history requires a Freeform Canvas.');
  return result;
}


export function historySurface(snapshot: CanvasDocumentDraft) {
  const content = historyPage(snapshot);
  const operation = gridEntriesToCellPlaneOperation('history-view', content.grid ?? []);
  const reader = new CellPlaneIndex(operation ? [operation] : []);
  return {
    reader,
    markdownBlocks: content.markdownBlocks ?? [],
    dispose: () => reader.dispose(),
  };
}

export function restoreSnapshot(checkpoint: CanvasDocumentDraft, changes: readonly CanvasReplayVersion['change'][]) {
  const snapshot = structuredClone(checkpoint);
  const target = historyPage(snapshot);
  const grid = new Map(target.grid);
  for (const change of changes) {
    for (const [key, , after] of change.cells) {
      if (after) grid.set(key, after);
      else grid.delete(key);
    }
    if (change.metadata) Object.assign(target, change.metadata.after);
  }
  target.grid = Array.from(grid);
  return snapshot;
}

export function replaySnapshot(
  versions: readonly Pick<CanvasReplayVersion, 'version' | 'parentVersion' | 'change' | 'checkpoint'>[],
  index: number
) {
  const changes: CanvasReplayVersion['change'][] = [];
  for (; index >= 0; index--) {
    const entry = versions[index];
    if (!entry) return null;
    if (entry.checkpoint) return restoreSnapshot(entry.checkpoint, changes.reverse());
    if (entry.parentVersion !== versions[index - 1]?.version) return null;
    changes.push(entry.change);
  }
  return null;
}

export class CanvasHistoryProjection {
  #index = -1;
  #frame: CanvasInspectionFrame = { reader: new CellPlaneIndex() };
  #versionIndexes = new Map<string, number>();
  #laterEdits = new Map<string, readonly CellRect[]>();

  constructor(private readonly versions: readonly Pick<CanvasReplayVersion, 'version' | 'parentVersion' | 'change' | 'checkpoint'>[]) {}

  includesVersion(version: string) {
    return (this.#versionIndexes.get(version) ?? Infinity) <= this.#index;
  }

  editsAfter(version: string, bounds: CellRect) {
    const from = this.#versionIndexes.get(version);
    if (from === undefined || from >= this.#index) return [];
    const key = JSON.stringify([version, bounds.x, bounds.y, bounds.width, bounds.height]);
    const cached = this.#laterEdits.get(key);
    if (cached) return cached;
    const edits = new Map<string, CellRect>();
    for (let index = from + 1; index <= this.#index; index++) {
      for (const [position, before, after] of this.versions[index]!.change.cells) {
        const { x, y } = GridManager.fromKey(position);
        const width = Math.max(before ? getGridCellWidth(before) : 0, after ? getGridCellWidth(after) : 0);
        const rect = { x, y, width, height: 1 };
        if (width > (edits.get(position)?.width ?? 0) && intersectCellRects(rect, bounds))
          edits.set(position, rect);
      }
    }
    const result = [...edits.values()];
    this.#laterEdits.set(key, result);
    return result;
  }

  seek(index: number): CanvasInspectionFrame {
    if (!Number.isInteger(index) || index < -1 || index >= this.versions.length)
      throw new RangeError('Canvas replay version is outside the recording.');
    if (index === this.#index) return this.#frame;
    this.#laterEdits.clear();
    for (let cursor = this.#versionIndexes.size; cursor <= index; cursor++)
      this.#versionIndexes.set(this.versions[cursor]!.version, cursor);
    const reader = this.#frame.reader;
    if (index < 0 || this.#index < 0 || Math.abs(index - this.#index) > 64 || reader.getOperationCount() >= 128) {
      let next: CanvasInspectionFrame;
      if (index < 0) next = { reader: new CellPlaneIndex() };
      else {
        const snapshot = replaySnapshot(this.versions, index);
        if (!snapshot) throw new Error('Canvas replay checkpoint is missing.');
        const { reader, markdownBlocks } = historySurface(snapshot);
        next = { reader, anchors: historyPage(snapshot).anchors, markdownBlocks };
      }
      this.#index = index;
      this.#frame = next;
      reader.dispose();
      return next;
    }

    const changes = new Map<string, { before?: GridCell; after?: GridCell }>();
    const forward = index > this.#index;
    let { anchors, markdownBlocks } = this.#frame;
    for (let cursor = this.#index; cursor !== index;) {
      const { change } = this.versions[forward ? ++cursor : cursor--]!;
      for (const [key, before, after] of change.cells) {
        const previous = changes.get(key);
        changes.set(key, {
          before: previous ? previous.before : (forward ? before : after) ?? undefined,
          after: (forward ? after : before) ?? undefined,
        });
      }
      if (change.metadata) ({ anchors, markdownBlocks } = change.metadata[forward ? 'after' : 'before']);
    }
    const operation = gridChangesToCellPlaneOperation(`replay:${reader.getRevision()}:${index}`, changes);
    if (operation) reader.append(operation);
    this.#index = index;
    return this.#frame = { reader, anchors, markdownBlocks };
  }

  dispose() {
    this.#frame.reader.dispose();
  }
}
