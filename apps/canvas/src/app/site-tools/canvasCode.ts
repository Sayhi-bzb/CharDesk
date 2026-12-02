import { createCanvasCodeTool as createSharedCodeTool } from '@chardesk/canvas-capabilities/code';
import { openCanvasCodeDraft } from '@chardesk/canvas-capabilities/codeDraft';
import { CANVAS_CODE_TOOL } from './canvasToolDefinitions';
import type { AgentToolDefinition } from './contracts';
import type { CanvasToolRendering } from './canvasRendering';
import type { CanvasRuntime } from '@/domains/canvas/public';
import { CanvasWriteError, prepareCanvasErase, prepareCanvasRowsWrite } from '@/domains/canvas/public';
import { CanvasVersionConflict } from '@chardesk/editor-core/contentVersion';
import { isSourceBackedCanvasSession } from '@/domains/sessions/public';
import { captureCanvasAgentMutation } from '../canvasActivity';
import {
  confirmCanvasPersistence,
  createCanvasEraseTool,
  createCanvasFillTool,
  createCanvasReadTool,
  createCanvasSearchTool,
  createCanvasWriteTool,
  promoteCanvasMutationTarget,
  type CanvasPromotionHost,
} from './canvasTools';
export const createCanvasCodeTool = (dependencies: Parameters<typeof createSharedCodeTool>[0]) =>
  createSharedCodeTool({
    ...dependencies,
    clipboard:
      dependencies.clipboard ??
      (typeof navigator !== 'undefined' ? navigator.clipboard : undefined),
  });

export { warmCanvasCodeRuntime, CANVAS_CODE_TOOL_NAME } from '@chardesk/canvas-capabilities/code';

type CanvasCodeHost = Pick<CanvasRuntime, 'documents' | 'ready' | 'getState' | 'materializeSession'> &
  Partial<Pick<CanvasRuntime, 'getReadViewportOrigin'>> &
  CanvasPromotionHost & { persistence?: unknown; flushPersistence?: CanvasRuntime['flushPersistence'] };

export const createTransactionalCanvasCodeTool = (
  canvas: CanvasCodeHost,
  rendering: CanvasToolRendering,
  manage: AgentToolDefinition,
): AgentToolDefinition => ({
  ...CANVAS_CODE_TOOL,
  async execute(input, context) {
    let draft: ReturnType<typeof openCanvasCodeDraft> | undefined;
    try {
      await canvas.ready;
      const canvasId = (input.canvasId as string | undefined) ?? canvas.getState().activeCanvasId;
      const snapshot = await canvas.materializeSession(canvasId, input.pageId as string | undefined);
      const address = snapshot && canvas.documents.getDocumentAddress(canvasId, snapshot.pageId);
      if (!snapshot || !address) return { ok: false, code: 'canvas_not_found', message: 'Canvas content is unavailable.' };
      const readOrigin = canvas.getReadViewportOrigin?.(canvasId, snapshot.pageId);
      const document = canvas.documents.getDocument(canvasId);
      context?.signal?.throwIfAborted();
      draft = openCanvasCodeDraft(canvas.documents, address);
      const { documents, baseVersion } = draft;
      const state = { ...canvas.getState(), activeCanvasId: canvasId, slideDeck: snapshot.slideDeck };
      const pageSize = snapshot.mode === 'slide'
        ? documents.getPageDescriptors(canvasId).find(({ id }) => id === address.pageId)?.size
        : undefined;
      const stage = ({ patch, bounds, writtenCells, skippedWhitespaceCells }: ReturnType<typeof prepareCanvasRowsWrite>) => {
        if (bounds && pageSize && (bounds[0] < 0 || bounds[1] < 0 ||
          bounds[0] + bounds[2] > pageSize.columns || bounds[1] + bounds[3] > pageSize.rows)) {
          throw new CanvasWriteError('out_of_bounds', 'Content does not fit the target Slide.');
        }
        if (bounds) documents.applyCellPlanePatchAt(address, patch);
        return { bounds, writtenCells, skippedWhitespaceCells };
      };
      const writeRowsAt: CanvasRuntime['commands']['text']['writeRowsAt'] = (rows, at, mode) =>
        stage(prepareCanvasRowsWrite(at, rows, mode));
      const eraseAt: CanvasRuntime['commands']['text']['eraseAt'] = (at, size) => stage(prepareCanvasErase(at, size));
      const port = {
        ready: canvas.ready,
        getState: () => state,
        getReadViewportOrigin: () => readOrigin,
        materializeSession: async (id: string, pageId?: string) => {
          if (id !== canvasId || (pageId !== undefined && pageId !== snapshot.pageId)) return null;
          const surface = documents.getContentReader(address.documentId, address.pageId);
          return surface ? { ...snapshot, version: documents.getContentVersion(address.documentId), surface, markdownBlocks: documents.getMarkdownBlocksAt(address) } : null;
        },
        commands: { text: {
          writeRowsAt,
          writeRowsAtSession: (_id: string, ...args: Parameters<typeof writeRowsAt>) => writeRowsAt(...args),
          eraseAt,
          eraseAtSession: (_id: string, ...args: Parameters<typeof eraseAt>) => eraseAt(...args),
        } },
      };
      let undoId: string | undefined;
      const tool = createCanvasCodeTool({
        draft: true,
        read: createCanvasReadTool(port, rendering),
        search: createCanvasSearchTool(port),
        write: createCanvasWriteTool(port, rendering),
        fill: createCanvasFillTool(port),
        erase: createCanvasEraseTool(port),
        manage,
        history: {
          undoOperation: (operationId) => {
            if (!documents.undoOperation(operationId, canvasId, address.pageId)) return false;
            undoId = operationId;
            return true;
          },
        },
      });
      const result = await tool.execute({ ...input, canvasId, ...(snapshot.pageId ? { pageId: snapshot.pageId } : {}) }, context);
      if (!result || typeof result !== 'object' || ('ok' in result && result.ok === false)) return result;
      const { patch, bounds, changed } = draft.summarize();
      if (input.mode !== 'apply') return { ...result, version: baseVersion, bounds, changed };
      context?.signal?.throwIfAborted();
      const session = canvas.getState().canvasSessions.find(({ id }) => id === canvasId);
      if (!session || session.migrationPending || canvas.documents.getDocument(canvasId) !== document ||
        !canvas.documents.getDocumentAddress(canvasId, address.pageId)) {
        return { ok: false, code: 'canvas_not_ready', message: 'The target Canvas changed during Code execution.' };
      }
      if ((changed || undoId) && isSourceBackedCanvasSession(session)) {
        return { ok: false, code: 'source_backed_canvas', message: 'Edit the Canvas source file.' };
      }
      canvas.documents.assertContentVersion(canvasId, baseVersion);
      const destination = promoteCanvasMutationTarget(canvas, { id: canvasId, explicit: false }, session, bounds, pageSize);
      const promoted = destination.id !== canvasId;
      const commitAddress = promoted
        ? canvas.documents.getDocumentAddress(destination.id, snapshot.pageId)
        : address;
      if (!commitAddress) throw new Error('The promoted Canvas page is unavailable.');
      const receipt = captureCanvasAgentMutation(canvas, () => {
        if (undoId) {
          if (!canvas.documents.undoOperation(undoId, canvasId, address.pageId))
            throw new Error('The operation is no longer undoable.');
          return { changed: true, version: canvas.documents.getContentVersion(canvasId) };
        }
        return canvas.documents.commitContentPatchAt(commitAddress, patch, {
          baseVersion: promoted ? canvas.documents.getContentVersion(destination.id) : baseVersion,
          operationId: `op-${crypto.randomUUID()}`,
        });
      });
      return {
        ...result, operationId: undefined, ...receipt, bounds,
        ...(promoted ? { canvasId: destination.id } : {}),
        ...await confirmCanvasPersistence(canvas, destination.id),
      };
    } catch (error) {
      if (error instanceof CanvasVersionConflict) return {
        ok: false, code: error.code, message: error.message,
        baseVersion: error.baseVersion, currentVersion: error.currentVersion,
      };
      return { ok: false, code: 'execution_failed', message: error instanceof Error ? error.message : 'Canvas Code failed.' };
    } finally {
      draft?.dispose();
    }
  },
});
