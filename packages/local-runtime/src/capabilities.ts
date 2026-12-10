import {
  literalRows,
  isCanvasStrokeStyle,
  fillRows,
  parseCanvasWriteMaterial,
  styleCanvasWriteRows,
} from '../../canvas-capabilities/src/projection.ts';
import {
  parseCanvasReadRequest,
  readCanvasSurface,
  INVALID_CANVAS_READ,
  type CanvasReadAppearance,
} from '../../canvas-capabilities/src/read.ts';
import { CHARDESK_CONTENT_THEMES } from '@chardesk/rendering/theme';
import { COLOR_PRIMARY_TEXT } from '@chardesk/cell-plane/constants';
import { createCanvasCodeTool } from '../../canvas-capabilities/src/code.ts';
import { isCanvasReference } from '../../canvas-capabilities/src/canvasReference.ts';
import { presentToolReferences, resolveToolReferences, ToolReferenceScopeError } from '../../canvas-capabilities/src/toolReferences.ts';
import {
  createTextProfileMarkdownOptions,
  DEFAULT_TEXT_RENDER_PROFILE,
  resolveCanvasTheme,
  getCanvasColorOverrides,
  type CanvasThemeColors,
  type CharDeskTextRenderProfile,
} from '@chardesk/chargraph/profile';
import { compileCharDeskText } from '@chardesk/chargraph';
import { createHash, randomUUID } from 'node:crypto';
import {
  createCanvasCapabilities,
  type AgentToolDefinition,
} from '../../canvas-capabilities/src/index.ts';
import { canvasFailure, canvasRequestIdentity, isCanvasHistoryMutation, tools as contracts } from '../../canvas-capabilities/src/contracts.mjs';
import { invalidCanvasBounds, normalizeCanvasRegionInput } from '../../canvas-capabilities/src/regionInput.ts';
import { isCanvasSearchContext, searchCanvasWithContext } from '../../canvas-capabilities/src/search.ts';
import {
  prepareCanvasRowsWrite,
  prepareCanvasErase,
  measureCanvasMutationImpact,
} from '@chardesk/editor-core/writeText';
import type { LocalCanvasHost, LocalCodeDraft } from './host.ts';
import type { LocalSessions } from './sessions.ts';
import type { CanvasSurfaceReader } from '@chardesk/cell-plane';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { CanvasDocumentAddress } from '@chardesk/editor-core/canvasDocumentModel';
import { observeCanvasMutation, type AgentIdentity, type CanvasHistoryActivityEvent } from './agents.ts';
import { historyActor, historySurface, withHistoryActor } from './canvasHistory.ts';
import { WelcomeAppearance } from '@chardesk/canvas-templates/welcome-appearance';
import { normalizeContentRgb } from '@chardesk/rendering/theme';
import { contentFailure, requestFingerprint, type LocalRequestContext } from './request.ts';
import { runCodeTransaction } from './codeTransaction.ts';
import type { CanvasReadOrigin } from '../../canvas-capabilities/src/readWindow.ts';

type Material = ReturnType<typeof parseCanvasWriteMaterial>;
type WriteRows = Parameters<typeof styleCanvasWriteRows>[0];
export type LocalMaterialCompiler = (content: string, format: Exclude<Material['format'], 'text'>, foreground?: string) => Promise<WriteRows>;

export function createLocalMaterialCompiler(
  profile: CharDeskTextRenderProfile = DEFAULT_TEXT_RENDER_PROFILE
): LocalMaterialCompiler {
  const themeMode = 'light';
  const theme = CHARDESK_CONTENT_THEMES[themeMode];
  const selection = profile.canvasTheme;
  const overrides = getCanvasColorOverrides(profile, themeMode);
  let palette: Promise<CanvasThemeColors> | undefined;
  return async (content, format, foreground) => {
    const canvasColors = format !== 'ansi' && selection && selection.kind !== 'auto'
      ? await (palette ??= resolveCanvasTheme(selection, theme, overrides).catch(() => theme))
      : undefined;
    const result = await compileCharDeskText(content, {
      format,
      defaultStyle: { color: foreground },
      pipelineDefaultStyles: { markdown: { color: canvasColors?.foreground } },
      markdown: createTextProfileMarkdownOptions(profile, {
        themeMode, canvasColors, forced: format === 'markdown', codexLayout: true, trackCanvasStyles: true,
      }),
    });
    return result.rows;
  };
}

const defaultMaterialCompiler = createLocalMaterialCompiler();

function prepareLocalWrite(input: Record<string, unknown>, compile?: LocalMaterialCompiler) {
  const at = input.at;
  if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isSafeInteger))
    throw new Error('Expected at: [x,y].');
  const material = parseCanvasWriteMaterial(input);
  const { content, format, style, writeMode } = material;
  const position = { x: at[0], y: at[1] };
  if (format === 'text')
    return prepareCanvasRowsWrite(position, literalRows(content, style ?? {}, COLOR_PRIMARY_TEXT), writeMode);
  const rows = (compile ?? defaultMaterialCompiler)(content, format, style?.color);
  return rows.then(rows => prepareCanvasRowsWrite(
    position,
    styleCanvasWriteRows(rows, style, COLOR_PRIMARY_TEXT),
    writeMode
  ));
}

export function localCapabilities(
  workspace: LocalCanvasHost,
  sessions: LocalSessions,
  persistentHistory = false,
  readAppearance: () => CanvasReadAppearance | undefined = () => undefined,
  presentSurface?: (source: CanvasSurfaceReader) => CanvasSurfaceReader,
  compile?: LocalMaterialCompiler,
  readOrigin?: () => CanvasReadOrigin | undefined,
) {
  return buildLocalCapabilities(
    workspace,
    sessions,
    persistentHistory,
    readAppearance,
    presentSurface,
    undefined,
    compile,
    readOrigin
  );
}

function buildLocalCapabilities(
  workspace: LocalCanvasHost,
  sessions: LocalSessions,
  persistentHistory: boolean,
  readAppearance: () => CanvasReadAppearance | undefined,
  presentSurface?: (source: CanvasSurfaceReader) => CanvasSurfaceReader,
  draft?: LocalCodeDraft,
  compile?: LocalMaterialCompiler,
  readOrigin?: () => CanvasReadOrigin | undefined,
) {
  const defaultAppearance: CanvasReadAppearance = {
    theme: 'light',
    palette: {
      color: CHARDESK_CONTENT_THEMES.light.foreground,
      background: CHARDESK_CONTENT_THEMES.light.background,
    },
  };
  const model = workspace.model;
  const resolveCanvasId = (id: string) =>
    (isCanvasReference(id) ? sessions.catalog.resolve(id)?.id : undefined) ?? id;
  function presentCanvasResult(name: string, result: unknown, fallbackCanvas?: string, diagnostics = false) {
    if (!result || typeof result !== 'object') return result;
    const fields = result as Record<string, unknown>;
    const scope = typeof fields.canvasId === 'string' ? resolveCanvasId(fields.canvasId) : fallbackCanvas;
    const map = scope && sessions.content?.toolReference
      ? (kind: Parameters<typeof sessions.content.toolReference>[1], value: string) => sessions.content.toolReference(scope, kind, value)
      : undefined;
    let presented: unknown;
    try {
      presented = presentToolReferences(name, result, map ?? ((_kind, value) => value), diagnostics);
    } catch {
      presented = presentToolReferences(name, result, (_kind, value) => value, diagnostics);
    }
    const references: Record<string, string> = {};
    for (const key of ['canvasId', 'recoveredCanvasId']) {
      const id = fields[key];
      const reference = typeof id === 'string' ? sessions.catalog?.referenceFor(id) : undefined;
      if (reference) references[key] = reference;
    }
    return Object.keys(references).length ? { ...presented as object, ...references } : presented;
  }
  function publishRestore(
    canvasId: string | undefined, address: CanvasDocumentAddress, version: string,
    agent?: AgentIdentity, previewKey?: string
  ) {
    if (!canvasId || !agent || !sessions.agents.hasActivityListeners) return;
    const transition = sessions.content.history.activityTransition(canvasId, version);
    if (transition) sessions.agents.publishActivity({
      kind: 'restore',
      canvasId,
      ...address,
      version,
      agent,
      bounds: transition.before.bounds,
      ...transition,
      previewKey,
    });
  }
  function publishHistoryRange(
    canvasId: string, address: CanvasDocumentAddress, version: string,
    operation: CanvasHistoryActivityEvent['operation'], bounds: CellRect | null,
    agent?: AgentIdentity, previewKey?: string
  ) {
    if (agent && bounds) sessions.agents.publishActivity({
      kind: 'history', operation, canvasId, ...address, version, agent, bounds, previewKey,
    });
  }
  const retainedReceipt = (result: unknown, file?: LocalCanvasHost['active']) => {
    if (result && typeof result === 'object' && 'code' in result && result.code === 'version_conflict' && file) {
      const canvasId = sessions.forFile(file)?.id;
      if (canvasId) return { ...result, canvasId };
    }
    if (
      result &&
      typeof result === 'object' &&
      'operationId' in result &&
      typeof result.operationId === 'string' &&
      !('undone' in result && result.undone === true) &&
      (!file?.address || !model.documents.canUndoOperationAt(file.address, result.operationId))
    )
      return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'operationId'));
    return result;
  };
  let batch = false;
  const implementations = contracts.map(
    (contract) =>
      ({
        ...contract,
        readOnly: contract.annotations.readOnlyHint,
        async execute(input: Record<string, unknown>, context?: LocalRequestContext) {
          const lifecycle = new AbortController();
          try {
            if (contract.name === 'canvas_manage') {
              const operation = {
                owner: {},
                signal: context?.signal
                  ? AbortSignal.any([context.signal, lifecycle.signal])
                  : lifecycle.signal,
                activate: false,
              };
              if (draft && input.action !== 'list')
                throw new Error('Canvas lifecycle changes must run outside a Code transaction.');
              const target = typeof input.canvasId === 'string' ? sessions.catalog.resolve(input.canvasId) : undefined;
              if (input.canvasId !== undefined && !target)
                return canvasFailure('canvas_not_found', 'Canvas not found.');
              if (input.action === 'list') {
                const activeId = workspace.active ? sessions.forFile(workspace.active)?.id : undefined;
                const canvases = sessions.list(input.includeArchived === true)
                  .filter((record) => !target || record.id === target.id)
                  .map((record) => ({
                    canvasId: record.reference,
                    name: record.name,
                    mode: 'freeform',
                    active: record.id === activeId,
                    archived: record.archived,
                    editable: !record.archived,
                  }));
                const currentCanvas = canvases.find((canvas) => canvas.active && !canvas.archived) ?? null;
                return { canvases, currentCanvas, currentCanvasId: currentCanvas?.canvasId ?? null };
              }
              if (input.action === 'create') {
                if (input.mode === 'slide')
                  return {
                    ok: false,
                    code: 'unsupported_capability',
                    message: 'Local Slides are unavailable.',
                  };
                const record = await sessions.createManaged(input.name as string | undefined);
                return { canvasId: record.id, name: record.name };
              }
              const record = target ?? (workspace.active ? sessions.forFile(workspace.active) : undefined);
              if (!record)
                return { ok: false, code: 'canvas_not_found', message: 'Canvas not found.' };
              if (input.action === 'rename') {
                if (typeof input.name !== 'string') throw new Error('Expected name.');
                sessions.rename(record.id, input.name, record.revision);
                return { canvasId: record.id, name: input.name, persistence: 'saved' };
              }
              if (input.action === 'archive') {
                await sessions.archive(record.id, true, record.revision, operation);
                return { canvasId: record.id, archived: true, persistence: 'saved' };
              }
              if (input.action === 'duplicate') {
                const copy = await sessions.duplicate(record.id, operation);
                return {
                  canvasId: sessions.forFile(copy)?.id,
                  name: copy.title,
                  persistence: 'saved',
                };
              }
              return {
                ok: false,
                code: 'unsupported_capability',
                message: 'Local Slide operations are unavailable.',
              };
            }
            const file =
              input.canvasId === undefined
                ? workspace.active
                : workspace.files.find((file) => sessions.forFile(file)?.id === input.canvasId);
            if (!file?.address)
              return {
                ok: false,
                code: 'canvas_not_found',
                message: 'Target is not open in this runtime.',
              };
            if (file.ready) await file.ready;
            if (!workspace.files.includes(file))
              return { ok: false, code: 'canvas_not_found', message: 'Canvas is no longer open.' };
            const address = { ...file.address };
            if (input.pageId !== undefined && input.pageId !== address.pageId)
              return {
                ok: false,
                code: 'unsupported_capability',
                message: 'Local Slide operations are unavailable.',
              };
            const plane = model.documents.getContentReader(address.documentId, address.pageId)!;
            if (contract.name === 'canvas_history' && input.action !== 'undo') {
              const canvasId = sessions.forFile(file)?.id;
              if (draft || !canvasId)
                return { ok: false, code: 'unsupported_capability', message: 'History requires a local Canvas.' };
              const history = sessions.content.history;
              if (input.action === 'list') return history.list(canvasId, {
                limit: (input.limit as number | undefined) ?? 20,
                before: input.before as number | undefined,
                agentId: input.agentId as string | undefined,
              });
              if (typeof input.version !== 'string')
                return { ok: false, code: 'invalid_input', message: 'Pass a version from history list.' };
              if (input.action === 'show') {
                const viewport = input.viewport as number[] | undefined;
                const result = history.show(canvasId, input.version, (input.offset as number | undefined) ?? 0,
                  (input.limit as number | undefined) ?? 20, viewport);
                if (result?.bounds && context?.agent) {
                  const [x, y, width, height] = result.bounds as [number, number, number, number];
                  const bounds = { x, y, width, height };
                  const range = viewport ? intersectCellRects(bounds, {
                    x: viewport[0]!, y: viewport[1]!, width: viewport[2]!, height: viewport[3]!,
                  }) : bounds;
                  publishHistoryRange(canvasId, address, input.version, 'show', range, context.agent);
                }
                return result ??
                  { ok: false, code: 'history_version_not_found', message: 'Saved history version not found.' };
              }
              const currentVersion = model.documents.getContentVersion(address.documentId);
              const current = model.documents.getDocumentDraft(address.documentId)!;
              if (input.mode === 'apply') {
                if (!context?.baseVersion)
                  return { ok: false, code: 'invalid_input', message: 'Preview the revert and pass its baseVersion.' };
                model.documents.assertContentVersion(address.documentId, context.baseVersion);
              }
              const prepared = history.prepareRevert(canvasId, input.version, currentVersion, current);
              if (!prepared)
                return { ok: false, code: 'history_version_not_found', message: 'This saved version has no recorded change to revert.' };
              const agent = context?.agent;
              const previewKey = agent && prepared.report.canRevert && prepared.bounds
                ? createHash('sha256').update(JSON.stringify([
                  'history-revert', canvasId, address.pageId, agent.id, currentVersion, input.version,
                ])).digest('hex')
                : undefined;
              if (input.mode !== 'apply') {
                publishHistoryRange(canvasId, address, input.version, 'preview-revert', prepared.bounds, agent, previewKey);
                return prepared.report;
              }
              if (!prepared.patch)
                return { ...prepared.report, ok: false, code: 'history_conflict', message: 'Later edits prevent reverting this change.' };
              if (context?.signal?.aborted)
                return canvasFailure('request_cancelled', 'Canvas revert cancelled before execution.', { canvasId });
              file.writeGuard?.();
              const receipt = withHistoryActor({ ...historyActor(), action: 'canvas_history.revert', agent: context?.agent, reverts: input.version }, () =>
                model.documents.commitContentPatchAt(address, prepared.patch!, {
                  baseVersion: currentVersion, operationId: persistentHistory ? `op-${randomUUID()}` : undefined,
                })
              );
              if (receipt.changed) publishRestore(canvasId, address, receipt.version, agent, previewKey);
              try {
                await workspace.saveFile(file);
                return { ...receipt, persistence: 'saved', persistedVersion: file.persistedVersion };
              } catch (error) {
                return { ...receipt, persistence: 'failed', persistenceError: String(error) };
              }
            }
            if (contract.name === 'canvas_search') {
              const searchContext = isCanvasSearchContext(input.context) ? input.context : undefined;
              const snapshot = model.documents.captureContentAt(address);
              try {
                const result = searchCanvasWithContext(snapshot.reader, input.query as string, { ...input, context: searchContext });
                const match = result.matches[0];
                const canvasId = sessions.forFile(file)?.id;
                if (!draft && context?.agent && canvasId && match) {
                  const [x, y, width, height] = match.bounds;
                  sessions.agents.publishActivity({
                    kind: 'search',
                    canvasId,
                    ...address,
                    version: snapshot.version,
                    agent: { ...context.agent },
                    bounds: { x, y, width, height },
                  });
                }
                return { ...result, canvasId, version: snapshot.version };
              } finally {
                snapshot.dispose();
              }
            }
            if (contract.name === 'canvas_read') {
              const { version: historicalVersion, ...readInput } = input;
              const request = parseCanvasReadRequest(readInput);
              if (!request) return INVALID_CANVAS_READ;
              const appearance = readAppearance() ?? defaultAppearance;
              const foreground = normalizeContentRgb(appearance.palette.color),
                background = normalizeContentRgb(appearance.palette.background);
              const welcome = new WelcomeAppearance(() => ({
                revision: 0,
                palette: foreground && background ? { foreground, background } : null,
              }));
              const canvasId = sessions.forFile(file)?.id;
              const historical = typeof historicalVersion === 'string' && canvasId && !draft
                ? sessions.content.history.snapshot(canvasId, historicalVersion)
                : null;
              if (historicalVersion !== undefined && !historical)
                return { ok: false, code: 'history_version_not_found', message: 'Saved history version not found.' };
              const snapshot = historical
                ? { ...historySurface(historical), version: historicalVersion as string }
                : model.documents.captureContentAt(address);
              try {
                const surface = presentSurface
                  ? presentSurface(snapshot.reader)
                  : welcome.project(snapshot.reader);
                const result = await readCanvasSurface(snapshot.reader, request, {
                  display: surface,
                  markdownBlocks: snapshot.markdownBlocks,
                  origin: workspace.active === file ? readOrigin?.() : undefined,
                  ...appearance,
                  version: snapshot.version,
                  target: { canvasId: sessions.forFile(file)?.id },
                  renderImage: async (plan) => {
                    const { renderLocalReadImage } = await import('./readImage.ts');
                    return renderLocalReadImage(plan);
                  },
                }, context?.readSnapshot);
                if ('ok' in result) return result;
                if (
                  !draft &&
                  request.scope !== 'canvas' &&
                  context?.agent &&
                  canvasId &&
                  result.viewport &&
                  result.level === 'exact'
                ) {
                  const [x, y, width, height] = result.viewport;
                  sessions.agents.publishActivity({
                    kind: 'read',
                    ...(historical ? { historical: true } : {}),
                    canvasId,
                    ...address,
                    version: snapshot.version,
                    agent: { ...context.agent },
                    bounds: { x, y, width, height },
                  });
                }
                return {
                  ...result,
                  ...(file.recoveredCanvasId ? { recoveredCanvasId: file.recoveredCanvasId } : {}),
                };
              } finally {
                snapshot.dispose();
              }
            }
            if (contract.name === 'canvas_history' && input.action === 'undo') {
              if (!persistentHistory)
                return {
                  ok: false,
                  code: 'unsupported_capability',
                  message: 'Undo requires a running session.',
                };
              const baseVersion =
                context?.baseVersion ?? model.documents.getContentVersion(address.documentId);
              model.documents.assertContentVersion(address.documentId, baseVersion);
              if (context?.signal?.aborted)
                return canvasFailure('request_cancelled', 'Canvas undo cancelled before execution.',
                  canvasRequestIdentity({ canvasId: sessions.forFile(file)?.id }));
              file.writeGuard?.();
              const ok = model.documents.undoOperation(
                String(input.operationId),
                address.documentId,
                address.pageId
              );
              const version = model.documents.getContentVersion(address.documentId);
              if (!ok) return {
                ...canvasFailure('operation_not_undoable', 'The operation is no longer undoable on this Canvas.',
                  { canvasId: sessions.forFile(file)?.id }),
                version,
              };
              const canvasId = sessions.forFile(file)?.id;
              if (version !== baseVersion) publishRestore(canvasId, address, version, context?.agent);
              try {
                await workspace.saveFile(file);
                return {
                  ok: true,
                  canvasId, operationId: input.operationId, undone: true,
                  version,
                  persistence: 'saved',
                  persistedVersion: file.persistedVersion,
                };
              } catch (error) {
                return {
                  ok: true,
                  canvasId, operationId: input.operationId, undone: true,
                  version,
                  persistence: 'failed',
                  persistenceError: String(error),
                };
              }
            }
            if (
              !['canvas_write', 'canvas_erase', 'canvas_fill'].includes(
                contract.name
              )
            )
              return {
                ok: false,
                code: 'unsupported_capability',
                message: `Unavailable locally: ${contract.name}`,
              };
            if (
              !Array.isArray(input.at) ||
              input.at.length !== 2 ||
              !input.at.every(Number.isSafeInteger)
            )
              return { ok: false, code: 'invalid_input', message: 'Expected at: [x,y].' };
            const [x, y] = input.at as number[];
            if (draft?.undo.length) throw new Error('Undo must run in a separate apply call.');
            const baseVersion =
              context?.baseVersion ?? model.documents.getContentVersion(address.documentId);
            model.documents.assertContentVersion(address.documentId, baseVersion);
            let prepared;
            if (contract.name === 'canvas_erase' || contract.name === 'canvas_fill') {
              if (
                !Array.isArray(input.size) ||
                input.size.length !== 2 ||
                !input.size.every(Number.isSafeInteger) ||
                input.size.some((n) => n <= 0) ||
                input.size[0] * input.size[1] > 1000000
              )
                return { ok: false, code: 'invalid_input', message: 'Invalid erase size.' };
              if (contract.name === 'canvas_erase')
                prepared = prepareCanvasErase({ x: x!, y: y! }, input.size as [number, number]);
              else {
                if (!input.style || !isCanvasStrokeStyle(input.style))
                  return { ok: false, code: 'invalid_input', message: 'Expected style.' };
                const rows = fillRows(
                  plane,
                  { x: x!, y: y! },
                  input.size as [number, number],
                  input.style
                );
                prepared = prepareCanvasRowsWrite({ x: x!, y: y! }, rows, 'patch');
              }
            } else {
              const preparation = prepareLocalWrite(input, compile);
              prepared = preparation instanceof Promise ? await preparation : preparation;
            }
            const impact =
              contract.name === 'canvas_fill'
                ? {
                    overwrittenCells: 0,
                    overwrittenBounds: null,
                    clearedCells: 0,
                    clearedBounds: null,
                    styledCells: prepared.writtenCells,
                    styledBounds: prepared.bounds,
                  }
                : measureCanvasMutationImpact(plane, prepared.patch);
            if (context?.signal?.aborted)
              return canvasFailure('request_cancelled', 'Canvas request cancelled before execution.',
                canvasRequestIdentity({ canvasId: sessions.forFile(file)?.id }));
            if (!workspace.files.includes(file))
              return {
                ok: false,
                code: 'canvas_not_found',
                message: 'Canvas closed during preparation.',
              };
            file.writeGuard?.();
            const operationId = persistentHistory && !batch ? `op-${randomUUID()}` : undefined;
            const { receipt, transition } = observeCanvasMutation(
              model.documents, address,
              !draft && !batch && !!context?.agent && sessions.agents.hasActivityListeners,
              () => {
                if (!batch)
                  return model.documents.commitContentPatchAt(address, prepared.patch, {
                    baseVersion,
                    operationId,
                  });
                model.documents.assertContentVersion(address.documentId, baseVersion);
                model.documents.applyCellPlanePatchAt(address, prepared.patch);
              }
            );
            const canvasId = sessions.forFile(file)?.id;
            if (transition && receipt && context?.agent && canvasId)
              sessions.agents.publishActivity({
                kind:
                  contract.name === 'canvas_write' && input.format !== undefined && input.format !== 'text'
                    ? 'render'
                    : contract.name === 'canvas_erase'
                      ? 'erase'
                      : contract.name === 'canvas_fill'
                        ? 'fill'
                        : 'write',
                canvasId,
                ...address,
                version: receipt.version,
                agent: { ...context.agent },
                bounds: transition.before.bounds,
                ...transition,
                writtenCells: prepared.writtenCells,
              });
            const mutation = {
              ...prepared,
              canvasId,
              patch: undefined,
              impact,
              ...(contract.name === 'canvas_fill' ? { styledCells: impact.styledCells } : {}),
              ...(contract.name === 'canvas_erase'
                ? {
                    erasedCells: impact.clearedCells,
                    bounds: impact.clearedBounds ?? prepared.bounds,
                  }
                : {}),
              ...(receipt ?? {}),
            };
            if (batch) return { ...mutation, persistence: 'pending' };
            try {
              await workspace.saveFile(file);
              return { ...mutation, persistence: 'saved', persistedVersion: file.persistedVersion };
            } catch (error) {
              return {
                ...mutation,
                persistence: 'failed',
                persistenceError: String(error),
              };
            }
          } catch (error) {
            return contentFailure(error);
          } finally {
            lifecycle.abort();
          }
        },
      }) as AgentToolDefinition
  );
  const tool = (name: string): AgentToolDefinition => {
    const implementation = implementations.find((tool) => tool.name === `canvas_${name}`)!;
    if (!draft) return implementation;
    return {
      ...implementation,
      execute: (input, context) => dispatch.execute(implementation.name, input, context),
    };
  };
  const draftScope = draft && workspace.active ? sessions.forFile(workspace.active)?.id : undefined;
  const code = createCanvasCodeTool({
    draft: Boolean(draft),
    resolveCanvasId,
    resolveReferences: draftScope && sessions.content?.resolveToolReference
      ? (input) => resolveToolReferences(input, (kind, value) => sessions.content.resolveToolReference(draftScope, kind, value))
      : undefined,
    presentReferences: draft ? (name, result) => presentCanvasResult(name, result, draftScope) : undefined,
    read: tool('read'),
    search: tool('search'),
    write: tool('write'),
    erase: tool('erase'),
    fill: tool('fill'),
    manage: tool('manage'),
    history: {
      beginCheckpoint(operationId, canvasId) {
        const file = canvasId
          ? workspace.files.find((file) => sessions.forFile(file)?.id === canvasId)
          : workspace.active;
        if (!file?.address) throw new Error('Canvas not found.');
        batch = true;
        const checkpoint = model.documents.beginHistoryCheckpoint(
          operationId,
          file.address.documentId,
          file.address.pageId
        );
        return {
          commit() {
            const receipt = checkpoint.commit();
            batch = false;
            return receipt;
          },
          cancel() {
            checkpoint.cancel();
            batch = false;
          },
        };
      },
      undoOperation: (operationId) => {
        if (draft?.undo.length) throw new Error('Use one undo operation per Code call.');
        const address = workspace.active?.address;
        if (!address) return false;
        const ok = model.documents.undoOperation(operationId, address.documentId, address.pageId);
        if (ok) draft?.undo.push(operationId);
        return ok;
      },
    },
  });
  implementations[implementations.findIndex((tool) => tool.name === 'canvas_code')] = {
    ...code,
    async execute(input, context?: LocalRequestContext) {
      if (!draft) {
        const file =
          input.canvasId === undefined
            ? workspace.active
            : workspace.files.find((file) => sessions.forFile(file)?.id === input.canvasId);
        const canvasId = file && sessions.forFile(file)?.id;
        const liveOrigin = file && workspace.active === file ? readOrigin?.() : undefined;
        const origin = liveOrigin && { x: liveOrigin.x, y: liveOrigin.y };
        const bound = { ...input, ...(canvasId ? { canvasId } : {}) };
        return runCodeTransaction(
          workspace,
          sessions,
          persistentHistory,
          bound,
          context,
          (host, state) =>
            buildLocalCapabilities(
              host,
              sessions,
              true,
              readAppearance,
              presentSurface,
              state,
              compile,
              () => origin
            ).execute('canvas_code', bound, { signal: context?.signal, authorize: context?.authorize })
        );
      }
      return code.execute(input, context);
    },
  };
  const dispatch = createCanvasCapabilities({ tools: implementations });
  const execute = async (
    name: string,
    input: Record<string, unknown>,
    context?: LocalRequestContext
  ) => {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return dispatch.execute(name, input, context);
    const file = input.canvasId === undefined
      ? workspace.active : workspace.files.find((file) => sessions.forFile(file)?.id === input.canvasId);
    const scope = file && sessions.forFile(file)?.id;
    const canonical = scope && sessions.content?.resolveToolReference
      ? resolveToolReferences(input, (kind, value) => sessions.content.resolveToolReference(scope, kind, value)) : input;
    const { baseVersion, requestId, ...rawParameters } = canonical;
    const parameters = normalizeCanvasRegionInput(name, rawParameters);
    if (!parameters) return invalidCanvasBounds(name, rawParameters);
    if (baseVersion !== undefined && (typeof baseVersion !== 'string' || !baseVersion))
      return Promise.resolve({
        ok: false,
        code: 'invalid_input',
        message: 'Expected a nonempty baseVersion.',
        fields: ['/baseVersion'],
      });
    const requestContext: LocalRequestContext = {
      ...context,
      ...(baseVersion !== undefined ? { baseVersion: baseVersion as string } : {}),
    };
    if (name === 'canvas_history' && parameters.action === 'revert' && parameters.mode === 'apply' &&
        !requestContext.baseVersion)
      return { ok: false, code: 'invalid_input', message: 'Preview the revert and pass its baseVersion.' };
    if (requestId !== undefined) {
      if (draft || typeof requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(requestId))
        return {
          ok: false,
          code: 'invalid_input',
          message:
            'Use a requestId of 1–128 ASCII letters, digits, dots, underscores, colons or hyphens.',
          fields: ['/requestId'],
        };
      if (
        ![
          'canvas_write',
          'canvas_erase',
          'canvas_fill',
          'canvas_code',
          'canvas_history',
        ].includes(name) ||
        (name === 'canvas_code' && parameters.mode !== 'apply') ||
        (name === 'canvas_history' && !isCanvasHistoryMutation(parameters))
      )
        return {
          ok: false,
          code: 'invalid_input',
          message: 'requestId applies to content mutations only.',
          fields: ['/requestId'],
        };
      const record = file && sessions.forFile(file);
      if (!record || !file?.address)
        return { ok: false, code: 'canvas_not_found', message: 'Canvas not found.' };
      try {
        if (file.ready) await file.ready;
      } catch (error) {
        return contentFailure(error);
      }
      if (!workspace.files.includes(file))
        return { ok: false, code: 'canvas_not_found', message: 'Canvas is no longer open.' };
      const acceptedVersion =
        requestContext.baseVersion ?? model.documents.getContentVersion(file.address.documentId);
      const bound = { ...parameters, canvasId: record.id };
      const fingerprint: Record<string, unknown> = {
        ...bound,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      };
      if (name === 'canvas_code') delete fingerprint.diagnostics;
      const acceptedContext: LocalRequestContext = {
        ...requestContext,
        baseVersion: acceptedVersion,
      };
      const result = await sessions.content.runRequest(
        record.id,
        requestId,
        requestFingerprint(name, fingerprint),
        () => dispatch.execute(name, bound, acceptedContext)
      );
      return retainedReceipt(result, file);
    }
    if (requestContext.baseVersion && name === 'canvas_manage')
      return Promise.resolve({
        ok: false,
        code: 'unsupported_capability',
        message: 'Content preconditions do not apply to session lifecycle operations.',
      });
    return retainedReceipt(await dispatch.execute(name, parameters, requestContext), file);
  };
  return {
    ...dispatch,
    async execute(name: string, input: Record<string, unknown>, context?: LocalRequestContext) {
      const id = input?.canvasId;
      const canvasTarget = typeof id === 'string' ? resolveCanvasId(id) : id;
      const normalizedInput = canvasTarget === id ? input : { ...input, canvasId: canvasTarget };
      const file = canvasTarget === undefined
        ? workspace.active : workspace.files.find((file) => sessions.forFile(file)?.id === canvasTarget);
      const canvasId = file && sessions.forFile(file)?.id;
      const finish =
        !draft && canvasId &&
        context?.agent &&
        name !== 'canvas_manage' &&
        contracts.some((contract) => contract.name === name)
          ? sessions.agents.begin(canvasId, context.agent, name, {
              ...context.invocation,
              input: context.invocation?.input ?? input,
            })
          : undefined;
      try {
        const result = await withHistoryActor({ action: name, agent: context?.agent, activityId: finish?.activityId }, () =>
          execute(name, normalizedInput, context)
        );
        finish?.(
          result && typeof result === 'object' && 'ok' in result && result.ok === false
            ? 'failed'
            : 'completed'
        );
        return draft && name === 'canvas_code' ? result : presentCanvasResult(name, result, canvasId, input?.diagnostics === true);
      } catch (error) {
        finish?.('failed');
        if (error instanceof ToolReferenceScopeError) return canvasFailure(error.code, error.message);
        throw error;
      }
    },
  };
}
