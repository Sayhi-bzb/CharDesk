import { openCanvasCodeDraft } from '../../canvas-capabilities/src/codeDraft.ts';
import { canvasFailure, canvasRequestIdentity } from '../../canvas-capabilities/src/contracts.mjs';
import { TerminalCanvas } from './model.ts';
import type { LocalCanvasHost, LocalCodeDraft } from './host.ts';
import type { LocalRequestContext } from './request.ts';
import type { LocalSessions } from './sessions.ts';
import { contentFailure } from './request.ts';
import { createHash, randomUUID } from 'node:crypto';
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
  const canvasId = file && sessions.forFile(file)?.id;
  const target = canvasRequestIdentity({ ...input, canvasId: canvasId ?? input.canvasId });
  if (!file?.address) return canvasFailure('canvas_not_found', 'Canvas not found.', target);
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
    if (context?.signal?.aborted)
      return canvasFailure('request_cancelled', 'Canvas Code cancelled before execution.', target);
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
    if (!result || typeof result !== 'object') return result;
    if ('ok' in result && result.ok === false) return { ...target, ...result };
    const preview = input.mode !== 'apply';
    const agent = context?.agent;
    const observe = !!agent && !!canvasId && sessions.agents.hasActivityListeners;
    const { patch, bounds, changed, footprint } = fork.summarize(preview && observe);
    const previewKey = observe && patch.rows.length && !draft.undo.length
      ? createHash('sha256').update(JSON.stringify([
        canvasId, address.documentId, address.pageId, agent.id, baseVersion, patch.rows,
      ], (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]))
        : value)).digest('hex')
      : undefined;
    if (preview) {
      if (footprint && agent && canvasId && !context?.signal?.aborted &&
          host.files.includes(file) && live.getContentVersion(address.documentId) === baseVersion)
        sessions.agents.publishActivity({ kind: 'code-preview', canvasId, ...address, version: baseVersion, agent, ...footprint, previewKey });
      return { ...result, canvasId, version: baseVersion, bounds, changed };
    }
    if (context?.signal?.aborted)
      return canvasFailure('request_cancelled', 'Canvas Code cancelled before committing the draft.', target);
    if (
      !host.files.includes(file) ||
      file.address?.documentId !== address.documentId ||
      file.address.pageId !== address.pageId
    )
      return canvasFailure('target_changed', 'Canvas is no longer open at the original address. Read the target again.', target);
    file.writeGuard?.();
    live.assertContentVersion(address.documentId, baseVersion);
    const { receipt, transition } = observeCanvasMutation(
      live,
      address,
      observe,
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
        previewKey,
      });
    const mutation = { ...result, canvasId, bounds, operationId: undefined, ...receipt };
    try {
      await host.saveFile(file);
      return { ...mutation, persistence: 'saved', persistedVersion: file.persistedVersion };
    } catch (error) {
      return { ...mutation, persistence: 'failed', persistenceError: String(error) };
    }
  } catch (error) {
    return { ...target, ...contentFailure(error) };
  } finally {
    model?.dispose();
    fork?.dispose();
  }
}
