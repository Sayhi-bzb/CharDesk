import {
  decodeCellPlaneOperationRows,
  gridChangesToCellPlaneOperation,
  type GridCell,
} from '@chardesk/cell-plane';
import type { CanvasDocumentRegistry } from '../../editor-core/src/CanvasDocumentRegistry.ts';
import type { CanvasDocumentAddress } from '../../editor-core/src/canvasDocumentModel.ts';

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
      summarize() {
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
