import type { Database } from 'bun:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CellPlaneIndex,
  decodeCellPlaneOperationRows,
  gridChangesToCellPlaneOperation,
  gridEntriesToCellPlaneOperation,
  type GridCell,
} from '@chardesk/cell-plane';
import { getGraphemeCellWidth, getTextCellWidth } from '@chardesk/protocol';
import { areJsonValuesEqual as equal } from '@chardesk/editor-core/equality';
import type {
  CanvasDocumentDraft,
  CanvasPageDraft,
} from '@chardesk/editor-core/canvasDocumentModel';
import {
  intersectsMarkdownBounds,
  type CanvasContentPatch,
  type MarkdownBlock,
} from '@chardesk/editor-core/markdownBlocks';
import type { AgentIdentity } from './agents.ts';
import type { CanvasInspectionFrame } from '@chardesk/editor-core/runtime';

type CellChange = [key: string, before: GridCell | null, after: GridCell | null];
type Metadata = Pick<CanvasPageDraft, 'anchors' | 'markdownBlocks'>;
type Delta = { cells: CellChange[]; metadata?: { before: Metadata; after: Metadata } };
export type HistoryActor = {
  agent?: AgentIdentity;
  action: string;
  reverts?: string;
  activityId?: number;
};
const currentActor = new AsyncLocalStorage<HistoryActor>();
export const withHistoryActor = <T>(actor: HistoryActor, action: () => T) =>
  currentActor.run(actor, action);
export const historyActor = () => currentActor.getStore();
type HistoryRow = {
  seq: number;
  version: string;
  parent: string | null;
  at: number;
  actor: string;
  depth: number;
  changes: string;
  checkpoint: string | null;
  saved: number;
};
const CHECKPOINT_INTERVAL = 32;

export type CanvasReplayVersion = {
  sequence: number;
  version: string;
  parentVersion: string | null;
  timestamp: number;
  actor: HistoryActor;
  change: Delta;
  checkpoint: CanvasDocumentDraft | null;
};

function page(snapshot: CanvasDocumentDraft) {
  const result = snapshot.pages[0];
  if (snapshot.mode !== 'freeform' || snapshot.pages.length !== 1 || !result)
    throw new Error('Local history requires a Freeform Canvas.');
  return result;
}

const metadata = (page: CanvasPageDraft): Metadata => ({
  anchors: page.anchors ?? [],
  markdownBlocks: page.markdownBlocks ?? [],
});
function markdownChanges(change?: Delta['metadata']) {
  const before = new Map((change?.before.markdownBlocks ?? []).map((block) => [block.id, block]));
  const after = new Map((change?.after.markdownBlocks ?? []).map((block) => [block.id, block]));
  const ids = [...new Set([...before.keys(), ...after.keys()])].filter(
    (id) => !equal(before.get(id), after.get(id))
  );
  const blocks = ids.flatMap((id) =>
    [before.get(id), after.get(id)].filter((block): block is MarkdownBlock => !!block)
  );
  return { before, after, ids, blocks };
}

function blockTouches(block: MarkdownBlock, cells: Iterable<string>) {
  for (const key of cells) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    if (intersectsMarkdownBounds(block.bounds, { x, y, width: 1, height: 1 })) return true;
  }
  return false;
}

function changedAnchorsTouch(change: Delta['metadata'], cells: ReadonlySet<string>) {
  if (!change || equal(change.before.anchors, change.after.anchors)) return false;
  const before = new Map((change.before.anchors ?? []).map((anchor) => [anchor.id, anchor]));
  const after = new Map((change.after.anchors ?? []).map((anchor) => [anchor.id, anchor]));
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (equal(before.get(id), after.get(id))) continue;
    for (const anchor of [before.get(id), after.get(id)]) {
      if (!anchor) continue;
      const { x, y } = anchor.point;
      const width = Math.max(1, getTextCellWidth(anchor.label));
      for (let i = 0; i < width; i++) if (cells.has(`${x + i},${y}`)) return true;
    }
  }
  return false;
}
const historyCell = (cell?: GridCell | null) =>
  cell?.char === ' ' &&
  cell.foregroundMode === 'theme' &&
  cell.color === '#000000' &&
  !cell.bgColor &&
  !cell.foregroundRef &&
  !cell.backgroundRef &&
  !cell.href &&
  !Object.values(cell.attrs ?? {}).some(Boolean)
    ? null
    : (cell ?? null);

function delta(before: CanvasDocumentDraft | null, after: CanvasDocumentDraft): Delta {
  if (!before) return { cells: [] };
  const oldPage = page(before);
  const newPage = page(after);
  const cells: CellChange[] = [];
  const remaining = new Map(oldPage.grid);
  for (const [key, cell] of newPage.grid ?? []) {
    const previous = remaining.get(key);
    if (!equal(historyCell(previous), historyCell(cell)))
      cells.push([key, historyCell(previous), historyCell(cell)]);
    remaining.delete(key);
  }
  for (const [key, cell] of remaining) if (historyCell(cell)) cells.push([key, cell, null]);
  const oldMetadata = metadata(oldPage),
    newMetadata = metadata(newPage);
  return equal(oldMetadata, newMetadata)
    ? { cells }
    : { cells, metadata: { before: oldMetadata, after: newMetadata } };
}

function footprint(cells: Delta['cells']) {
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

function describe(row: HistoryRow, change = JSON.parse(row.changes) as Delta) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const key of footprint(change.cells)) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return {
    sequence: row.seq,
    version: row.version,
    parentVersion: row.parent,
    timestamp: row.at,
    ...(JSON.parse(row.actor) as HistoryActor),
    changedCells: change.cells.length,
    bounds: change.cells.length ? [left, top, right - left + 1, bottom - top + 1] : null,
  };
}

export function historySurface(snapshot: CanvasDocumentDraft) {
  const content = page(snapshot);
  const operation = gridEntriesToCellPlaneOperation('history-view', content.grid ?? []);
  const reader = new CellPlaneIndex(operation ? [operation] : []);
  return {
    reader,
    markdownBlocks: content.markdownBlocks ?? [],
    dispose: () => reader.dispose(),
  };
}

function restoreSnapshot(checkpoint: CanvasDocumentDraft, changes: readonly Delta[]) {
  const snapshot = structuredClone(checkpoint);
  const target = page(snapshot);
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
  const changes: Delta[] = [];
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

  constructor(private readonly versions: readonly Pick<CanvasReplayVersion, 'version' | 'parentVersion' | 'change' | 'checkpoint'>[]) {}

  seek(index: number): CanvasInspectionFrame {
    if (!Number.isInteger(index) || index < -1 || index >= this.versions.length)
      throw new RangeError('Canvas replay version is outside the recording.');
    if (index === this.#index) return this.#frame;
    const reader = this.#frame.reader;
    if (index < 0 || this.#index < 0 || Math.abs(index - this.#index) > 64 || reader.getOperationCount() >= 128) {
      let next: CanvasInspectionFrame;
      if (index < 0) next = { reader: new CellPlaneIndex() };
      else {
        const snapshot = replaySnapshot(this.versions, index);
        if (!snapshot) throw new Error('Canvas replay checkpoint is missing.');
        const { reader, markdownBlocks } = historySurface(snapshot);
        next = { reader, anchors: page(snapshot).anchors, markdownBlocks };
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

export class LocalCanvasHistory {
  constructor(private db: Database) {}

  remove(canvasId: string) {
    this.db.query('DELETE FROM canvas_history WHERE canvasId = ?').run(canvasId);
  }

  #row(canvasId: string, version: string) {
    return this.db
      .query<HistoryRow, [string, string]>(
        'SELECT * FROM canvas_history WHERE canvasId = ? AND version = ?'
      )
      .get(canvasId, version);
  }

  hasVersion(canvasId: string, version: string) {
    return (
      this.db
        .query<{ found: number }, [string, string]>(
          'SELECT 1 AS found FROM canvas_history WHERE canvasId = ? AND version = ?'
        )
        .get(canvasId, version) !== null
    );
  }

  versionForActivity(canvasId: string, activityId: number) {
    return this.db
      .query<{ version: string }, [string, number]>(
        'SELECT version FROM canvas_history WHERE canvasId = ? AND saved = 1 AND activityId = ? ORDER BY seq DESC LIMIT 1'
      )
      .get(canvasId, activityId)?.version;
  }

  replayVersions(canvasId: string): CanvasReplayVersion[] {
    return this.db
      .query<HistoryRow, [string]>(
        'SELECT * FROM canvas_history WHERE canvasId = ? AND saved = 1 ORDER BY seq'
      )
      .all(canvasId)
      .map((row) => ({
        sequence: row.seq,
        version: row.version,
        parentVersion: row.parent,
        timestamp: row.at,
        actor: JSON.parse(row.actor) as HistoryActor,
        change: JSON.parse(row.changes) as Delta,
        checkpoint: row.checkpoint ? JSON.parse(row.checkpoint) as CanvasDocumentDraft : null,
      }));
  }

  append(
    canvasId: string,
    version: string,
    previous: { version: string; snapshot: CanvasDocumentDraft } | undefined,
    snapshot: CanvasDocumentDraft,
    actor: HistoryActor
  ) {
    const parent = previous
      ? this.db
          .query<{ version: string; depth: number }, [string, string]>(
            'SELECT version, depth FROM canvas_history WHERE canvasId = ? AND version = ?'
          )
          .get(canvasId, previous.version)
      : null;
    if (previous && !parent) throw new Error('Canvas history is missing the previous version.');
    const depth = parent ? parent.depth + 1 : 0;
    const change = delta(previous?.snapshot ?? null, snapshot);
    this.db
      .query(
        `INSERT INTO canvas_history
      (canvasId,version,parent,at,actor,agentId,activityId,depth,changes,checkpoint)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(canvasId,version) DO NOTHING`
      )
      .run(
        canvasId,
        version,
        parent?.version ?? null,
        Date.now(),
        JSON.stringify(actor),
        actor.agent?.id ?? null,
        actor.activityId ?? null,
        depth,
        JSON.stringify(change),
        depth % CHECKPOINT_INTERVAL === 0 ? JSON.stringify(snapshot) : null
      );
  }

  confirm(canvasId: string, version: string) {
    this.db
      .query(
        `WITH RECURSIVE lineage(version) AS (
      SELECT version FROM canvas_history WHERE canvasId = ?1 AND version = ?2
      UNION ALL
      SELECT h.parent FROM canvas_history h JOIN lineage l ON l.version = h.version
      WHERE h.canvasId = ?1 AND h.saved = 0 AND h.parent IS NOT NULL
    ) UPDATE canvas_history SET saved = 1 WHERE canvasId = ?1 AND version IN (SELECT version FROM lineage)`
      )
      .run(canvasId, version);
  }

  list(canvasId: string, options: { limit: number; before?: number; agentId?: string }) {
    const rows = this.db
      .query<HistoryRow, [string, number, string | null, string | null, number]>(
        `
      SELECT seq, version, parent, at, actor, changes FROM canvas_history
      WHERE canvasId = ? AND saved = 1 AND seq < ? AND (? IS NULL OR agentId = ?)
      ORDER BY seq DESC LIMIT ?
    `
      )
      .all(
        canvasId,
        options.before ?? Number.MAX_SAFE_INTEGER,
        options.agentId ?? null,
        options.agentId ?? null,
        options.limit + 1
      );
    const visible = rows.slice(0, options.limit);
    return {
      entries: visible.map((row) => describe(row)),
      next: rows.length > options.limit ? visible.at(-1)!.seq : null,
    };
  }

  show(
    canvasId: string,
    version: string,
    offset: number,
    limit: number,
    viewport?: readonly number[]
  ) {
    const row = this.#row(canvasId, version);
    if (!row?.saved) return null;
    const change = JSON.parse(row.changes) as Delta;
    const summary = { ...describe(row, change), metadataChanged: !!change.metadata };
    if (!viewport && change.cells.length > limit) return { ...summary, cellsStatus: 'requires_bounds' as const };
    const [left, top, width, height] = viewport ?? [];
    const hits = viewport
      ? change.cells.filter((cell) =>
          [...footprint([cell])].some((key) => {
            const [x, y] = key.split(',').map(Number) as [number, number];
            return x >= left! && y >= top! && x < left! + width! && y < top! + height!;
          })
        )
      : change.cells;
    return {
      ...summary,
      cellsStatus: 'available' as const,
      cells: hits.slice(offset, offset + limit),
      next: offset + limit < hits.length ? offset + limit : null,
    };
  }

  snapshot(canvasId: string, version: string): CanvasDocumentDraft | null {
    let row = this.#row(canvasId, version);
    if (!row?.saved) return null;
    const steps: Delta[] = [];
    while (row && !row.checkpoint && steps.length < CHECKPOINT_INTERVAL) {
      steps.push(JSON.parse(row.changes) as Delta);
      row = row.parent ? this.#row(canvasId, row.parent) : null;
    }
    if (!row?.checkpoint) throw new Error('Canvas history checkpoint is missing.');
    return restoreSnapshot(JSON.parse(row.checkpoint) as CanvasDocumentDraft, steps.reverse());
  }

  prepareRevert(
    canvasId: string,
    version: string,
    liveVersion: string,
    current: CanvasDocumentDraft
  ) {
    const selected = this.#row(canvasId, version);
    if (!selected?.saved || !selected.parent) return null;
    const change = JSON.parse(selected.changes) as Delta;
    const touched = footprint(change.cells);
    const conflicts = new Set<string>();
    const currentPage = page(current);
    const blocks = markdownChanges(change.metadata);
    const liveBlocks = new Map(
      (currentPage.markdownBlocks ?? []).map((block) => [block.id, block])
    );
    let metadataConflict =
      !equal(change.metadata?.before.anchors, change.metadata?.after.anchors) ||
      blocks.ids.some((id) => !equal(blocks.after.get(id), liveBlocks.get(id)));
    let row = this.#row(canvasId, liveVersion);
    while (row && row.version !== version) {
      const later = JSON.parse(row.changes) as Delta;
      const laterFootprint = footprint(later.cells);
      for (const key of laterFootprint) if (touched.has(key)) conflicts.add(key);
      if (!metadataConflict)
        metadataConflict =
          changedAnchorsTouch(later.metadata, touched) ||
          blocks.blocks.some((block) => blockTouches(block, laterFootprint)) ||
          markdownChanges(later.metadata).blocks.some(
            (block) => blocks.ids.includes(block.id) || blockTouches(block, touched)
          );
      row = row.parent ? this.#row(canvasId, row.parent) : null;
    }
    const unrelatedVersion = row === null;
    const grid = new Map(currentPage.grid);
    for (const [key, , after] of change.cells)
      if (!equal(historyCell(grid.get(key)), historyCell(after))) conflicts.add(key);
    const report = {
      version,
      baseVersion: liveVersion,
      changedCells: change.cells.length,
      canRevert:
        !unrelatedVersion &&
        !metadataConflict &&
        conflicts.size === 0 &&
        (change.cells.length > 0 || blocks.ids.length > 0),
      conflictCount: conflicts.size,
      conflicts: Array.from(conflicts)
        .slice(0, 50)
        .map((key) => key.split(',').map(Number)),
      metadataConflict,
      unrelatedVersion,
    };
    if (!report.canRevert) return { report };
    const operation = gridChangesToCellPlaneOperation(
      'history-revert',
      new Map(
        change.cells.map(([key, before, after]) => [
          key,
          { before: after ?? undefined, after: before ?? undefined },
        ])
      )
    );
    for (const id of blocks.ids) {
      const original = blocks.before.get(id);
      if (original) liveBlocks.set(id, original);
      else liveBlocks.delete(id);
    }
    const patch: CanvasContentPatch = {
      rows: operation ? decodeCellPlaneOperationRows(operation) : [],
      ...(blocks.ids.length ? { replaceMarkdownBlocks: [...liveBlocks.values()] } : {}),
    };
    return { report, patch };
  }
}
