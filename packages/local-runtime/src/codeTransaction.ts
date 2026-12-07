import { openCanvasCodeDraft } from '../../canvas-capabilities/src/codeDraft.ts';
import { TerminalCanvas } from './model.ts';
import type { LocalCanvasHost, LocalCodeDraft } from './host.ts';
import type { LocalRequestContext } from './request.ts';
import type { LocalSessions } from './sessions.ts';
import { contentFailure } from './request.ts';
import { randomUUID } from 'node:crypto';
import { observeCanvasMutation } from './agents.ts';

export async function runCodeTransaction(
  host: LocalCanvasHost,
  sessions: LocalSessions,
  persistentHistory: boolean,
  input: Record<string, unknown>,
  context: LocalRequestContext | undefined,
  executeDraft: (host: LocalCanvasHost, draft: LocalCodeDraft) => Promise<unknown>
) {
  const file =
    input.canvasId === undefined
      ? host.active
      : host.files.find((file) => sessions.forFile(file)?.id === input.canvasId);
  if (!file?.address) return { ok: false, code: 'canvas_not_found', message: 'Canvas not found.' };
  const live = host.model.documents;
  let fork: ReturnType<typeof openCanvasCodeDraft> | undefined;
  let model: TerminalCanvas | undefined;
  try {
    if (file.ready) await file.ready;
    if (!host.files.includes(file))
      return { ok: false, code: 'canvas_not_found', message: 'Canvas is no longer open.' };
    const address = { ...file.address };
    if (input.pageId !== undefined && input.pageId !== address.pageId)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Local Slide operations are unavailable.',
      };
    const baseVersion = context?.baseVersion ?? live.getContentVersion(address.documentId);
    context?.signal?.throwIfAborted();
    fork = openCanvasCodeDraft(live, address, baseVersion);
    model = new TerminalCanvas('', { documents: fork.documents, address });
    const draft = { undo: [] as string[] };
    const result = await executeDraft(
      {
        model,
        active: file,
        files: [file],
        saveFile: async () => {},
      },
      draft
    );
    if (!result || typeof result !== 'object' || ('ok' in result && result.ok === false))
      return result;
    const { patch, bounds, changed } = fork.summarize();
    if (input.mode !== 'apply') return { ...result, version: baseVersion, bounds, changed };
    context?.signal?.throwIfAborted();
    if (
      !host.files.includes(file) ||
      file.address?.documentId !== address.documentId ||
      file.address.pageId !== address.pageId
    )
      throw new Error('Canvas is no longer open at the original address.');
    file.writeGuard?.();
    live.assertContentVersion(address.documentId, baseVersion);
    const canvasId = sessions.forFile(file)?.id;
    const { receipt, transition } = observeCanvasMutation(
      live,
      address,
      !!context?.agent && !!canvasId && sessions.agents.hasActivityListeners,
      () => {
        if (draft.undo.length) {
          for (const operationId of draft.undo)
            if (!live.undoOperation(operationId, address.documentId, address.pageId))
              throw new Error('The operation is no longer undoable.');
          return { changed: true, version: live.getContentVersion(address.documentId) };
        }
        const operationId = persistentHistory ? `op-${randomUUID()}` : undefined;
        return live.commitContentPatchAt(address, patch, { baseVersion, operationId });
      }
    );
    if (receipt.changed && transition && context?.agent && canvasId)
      sessions.agents.publishActivity({
        kind: 'code',
        canvasId,
        ...address,
        version: receipt.version,
        agent: { ...context.agent },
        bounds: transition.before.bounds,
        ...transition,
      });
    const mutation = { ...result, bounds, operationId: undefined, ...receipt };
    try {
      await host.saveFile(file);
      return { ...mutation, persistence: 'saved', persistedVersion: file.persistedVersion };
    } catch (error) {
      return { ...mutation, persistence: 'failed', persistenceError: String(error) };
    }
  } catch (error) {
    return contentFailure(error);
  } finally {
    model?.dispose();
    fork?.dispose();
  }
}
