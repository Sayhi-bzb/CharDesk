import {
  decodeCellPlaneOperationRows,
  getGridCellWidth,
  gridChangesToCellPlaneOperation,
  type GridCell,
} from '@chardesk/cell-plane';
import { GridManager } from '@chardesk/cell-plane/grid';
import type { CanvasDocumentRegistry } from '../../editor-core/src/CanvasDocumentRegistry.ts';
import type { CanvasDocumentAddress } from '../../editor-core/src/canvasDocumentModel.ts';

function previewFootprint(changes: ReadonlyMap<string, { before?: GridCell; after?: GridCell }>) {
  const cells = Array.from(changes, ([key, { before, after }]) => {
    const { x, y } = GridManager.fromKey(key);
    const width = Math.max(before ? getGridCellWidth(before) : 0, after ? getGridCellWidth(after) : 0);
    return { x, y, width, height: 1 };
  }).sort((left, right) => left.y - right.y || left.x - right.x);
  if (!cells.length) return undefined;
  const spans: typeof cells = [];
  let left = Infinity;
  let right = -Infinity;
  for (const cell of cells) {
    const end = cell.x + cell.width;
    left = Math.min(left, cell.x);
    right = Math.max(right, end);
    const last = spans.at(-1);
    if (last?.y === cell.y && last.x + last.width >= cell.x)
      last.width = Math.max(last.x + last.width, end) - last.x;
    else spans.push(cell);
  }
  const regions: typeof spans = [];
  const lastByColumn = new Map<string, (typeof spans)[number]>();
  for (const span of spans) {
    const key = `${span.x},${span.width}`;
    const last = lastByColumn.get(key);
    if (last && last.y + last.height === span.y) last.height++;
    else {
      regions.push(span);
      lastByColumn.set(key, span);
    }
  }
  const y = cells[0]!.y;
  return { bounds: { x: left, y, width: right - left, height: cells.at(-1)!.y - y + 1 }, regions };
}

export function openCanvasCodeDraft(
  live: CanvasDocumentRegistry,
  address: CanvasDocumentAddress,
  baseVersion: string = live.getContentVersion(address.documentId),
) {
  live.assertContentVersion(address.documentId, baseVersion);
  const { documents } = live.forkContentDocument(address.documentId);
  try {
    const snapshot = documents.captureContentAt(address);
    return {
      documents,
      baseVersion,
      summarize(includeFootprint = false) {
        if (documents.getContentVersion(address.documentId) === snapshot.version)
          return { patch: { rows: [] }, bounds: null, changed: false };
        const before = snapshot.reader.materialize();
        const after = documents.getContentReader(address.documentId, address.pageId)!.materialize();
        const changes = new Map<string, { before?: GridCell; after?: GridCell }>();
        for (const key of new Set([...before.keys(), ...after.keys()])) {
          const previous = before.get(key);
          const next = after.get(key);
          if (JSON.stringify(previous) !== JSON.stringify(next)) changes.set(key, { before: previous, after: next });
        }
        const operation = gridChangesToCellPlaneOperation('prepared-code', changes);
        const bounds = operation?.bounds;
        const nextBlocks = documents.getMarkdownBlocksAt(address);
        const metadataChanged = JSON.stringify(snapshot.markdownBlocks) !== JSON.stringify(nextBlocks);
        return {
          patch: { rows: operation ? decodeCellPlaneOperationRows(operation) : [], ...(metadataChanged ? { replaceMarkdownBlocks: nextBlocks } : {}) },
          bounds: bounds ? [bounds.x, bounds.y, bounds.width, bounds.height] as const : null,
          changed: operation !== null || metadataChanged,
          footprint: includeFootprint ? previewFootprint(changes) : undefined,
        };
      },
      dispose() {
        snapshot.dispose();
        documents.dispose();
      },
    };
  } catch (error) {
    documents.dispose();
    throw error;
  }
}
