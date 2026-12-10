import { parseCanvasReadRequest, readCanvasSurface, INVALID_CANVAS_READ } from "@chardesk/canvas-capabilities/read";
import { canvasFailure, canvasManageListingOutputSchema, canvasManageListingSchema, type CanvasRecovery } from "@chardesk/canvas-capabilities/contracts";
import { isCanvasSearchContext, searchCanvasWithContext } from "@chardesk/canvas-capabilities/search";
import { renderBrowserReadImage } from "./canvasReadImage";
import { projectWelcomeSurface } from '@/shared/canvas-appearance/welcome';
import {isCanvasStrokeStyle, literalRows, fillRows, parseCanvasWriteMaterial, styleCanvasWriteRows} from '@chardesk/canvas-capabilities/projection';
import { CanvasPersistenceTimeoutError, CanvasWriteError, isCanvasReadViewport, isCanvasSearchQuery,
  isCanvasSearchPosition, CanvasSearchError, type CanvasReadViewport, type CanvasRuntime } from "@/domains/canvas/public";
import type { AgentToolDefinition, AgentToolExecutionContext } from "./contracts";
import { isSourceBackedCanvasSession, type CanvasSessionDescriptor } from "@/domains/sessions/public";
import { type CanvasToolRendering } from "./canvasRendering";
import { CHARDESK_CONTENT_THEMES } from "@chardesk/rendering/theme";
import { COLOR_PRIMARY_TEXT } from "@/shared/lib/constants";
import { measureCanvasMutationImpact, prepareCanvasErase, prepareCanvasRowsWrite, type CanvasMutationImpact, type CanvasStrokeStyle } from "@/domains/canvas/public";
import { captureCanvasAgentMutation } from "../canvasActivity";
import { CanvasVersionConflict } from '@chardesk/editor-core/contentVersion';

import { CANVAS_READ_TOOL, CANVAS_WRITE_TOOL, CANVAS_SEARCH_TOOL, CANVAS_MANAGE_TOOL, CANVAS_ERASE_TOOL, CANVAS_FILL_TOOL, CANVAS_HISTORY_TOOL } from "./canvasToolDefinitions";
export { CANVAS_READ_TOOL_NAME, CANVAS_WRITE_TOOL_NAME, CANVAS_SEARCH_TOOL_NAME, CANVAS_MANAGE_TOOL_NAME, CANVAS_ERASE_TOOL_NAME, CANVAS_FILL_TOOL_NAME, CANVAS_HISTORY_TOOL_NAME } from "./canvasToolDefinitions";

type CanvasTargetHost = Pick<CanvasRuntime, "getState">;

const resolveCanvasTarget = (canvas: CanvasTargetHost, input: { canvasId?: unknown }) => {
  if (input.canvasId !== undefined && (typeof input.canvasId !== "string" || input.canvasId.length === 0)) return { error: "invalid_input" as const };
  const id = input.canvasId ?? canvas.getState().activeCanvasId;
  if (typeof id !== "string" || id.length === 0) return { error: "canvas_not_active" as const };
  const sessions = canvas.getState().canvasSessions;
  if (Array.isArray(sessions) && !sessions.some(({ id: sessionId }) => sessionId === id)) return { error: "canvas_not_found" as const };
  return { id, explicit: input.canvasId !== undefined };
};

const targetOutput = (target: { id: string; explicit: boolean }) => target.explicit ? { canvasId: target.id } : {};

export const canvasAddress = (canvasId: string, pageId?: string) => ({
  canvasId, ...(pageId ? { pageId } : {}),
});

export const canvasVersionConflict = (error: CanvasVersionConflict, target?: CanvasRecovery) =>
  canvasFailure(error.code, error.message, {
    canvasId: error.documentId, ...target, baseVersion: error.baseVersion, currentVersion: error.currentVersion,
  });

const createMutationOperationId = () => `op-${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

const mutationChanged = (result: { writtenCells?: number } | null | undefined, impact: CanvasMutationImpact, styledCells = 0) =>
  Boolean((result?.writtenCells ?? 0) > 0 || styledCells > 0 || impact.overwrittenCells > 0 || impact.clearedCells > 0 || impact.styledCells > 0);

const impactOutput = (impact: CanvasMutationImpact) => ({ impact });

const canonicalizeDefaultForeground = <T extends { kind: string }>(
  rendered: T,
  themeMode: "light" | "dark",
): T => {
  if (rendered.kind === "plain") return rendered;
  const defaultForeground = CHARDESK_CONTENT_THEMES[themeMode].foreground.toLowerCase();
  const spans = (rendered as T & { rows: ReadonlyArray<{ spans: ReadonlyArray<{ color?: string }> }> }).rows;
  return {
    ...rendered,
    rows: spans.map((row) => ({
      ...row,
      spans: row.spans.map((span) => ({
        ...span,
        ...(span.color?.toLowerCase() === defaultForeground ? { color: COLOR_PRIMARY_TEXT } : {}),
      })),
    })),
  } as T;
};
type CanvasPersistenceHost = {
  persistence?: unknown;
  flushPersistence?: (sessionId?: string) => Promise<void>;
  flushDocumentPersistence?: (sessionId: string) => Promise<string | null>;
};
type CanvasHistoryHost = {
  beginCheckpoint?: (operationId?: string, canvasId?: string, pageId?: string) => { commit: (() => void) | (() => { changed: boolean; operationId?: string }); cancel: () => void };
  undoOperation?: (operationId: string, canvasId?: string, pageId?: string) => boolean;
};
export type CanvasPromotionHost = {
  commands?: { sessions?: Pick<CanvasRuntime["commands"]["sessions"], "promoteEphemeral"> };
};
type CanvasMutationHost = Pick<CanvasRuntime, "ready" | "getState" | "materializeSession"> &
  CanvasPersistenceHost & CanvasPromotionHost & {
    documents?: Pick<CanvasRuntime['documents'], 'getContentVersion' | 'assertContentVersion' | 'getDocumentAddress'> &
      Partial<Pick<CanvasRuntime['documents'], 'canUndoOperationAt'>>;
    commands: { history?: CanvasHistoryHost };
  };

const assertMutationVersion = (canvas: CanvasMutationHost, id: string, baseVersion: unknown, observed?: string) => {
  if (typeof baseVersion !== 'string') return;
  if (observed !== undefined && baseVersion !== observed) throw new CanvasVersionConflict(id, baseVersion, observed);
  if (canvas.documents) canvas.documents.assertContentVersion(id, baseVersion);
  else if (observed === undefined) throw new Error('This Canvas cannot verify a content version.');
};

const mutationVersion = (canvas: CanvasMutationHost, id: string) => {
  const version = canvas.documents?.getContentVersion(id);
  return version ? { version } : {};
};

const commitCanvasMutation = <T extends { writtenCells?: number } | null | undefined>(
  canvas: CanvasMutationHost,
  canvasId: string,
  pageId: string | undefined,
  context: AgentToolExecutionContext | undefined,
  apply: () => T,
  missingResultError?: string,
) => {
  const history = context?.history === "inherit" ? undefined : canvas.commands.history;
  const operationId = history?.beginCheckpoint ? createMutationOperationId() : undefined;
  const checkpoint = history?.beginCheckpoint?.(operationId, canvasId, pageId);
  try {
    const result = captureCanvasAgentMutation(canvas, apply);
    if (!result && missingResultError) throw new Error(missingResultError);
    const receipt = checkpoint?.commit();
    return { result, version: mutationVersion(canvas, canvasId), receipt, operationId };
  } catch (error) {
    checkpoint?.cancel();
    throw error;
  }
};

export const retainedCanvasOperation = (canvas: Pick<CanvasMutationHost, 'documents'>,
  canvasId: string, pageId: string | undefined, operationId: string | undefined) => {
  if (!operationId) return {};
  if (canvas.documents?.canUndoOperationAt) {
    const address = canvas.documents.getDocumentAddress(canvasId, pageId);
    if (!address || !canvas.documents.canUndoOperationAt(address, operationId)) return {};
  }
  return { operationId };
};
type CanvasPersistenceResult = {
  persisted: boolean;
  persistence: "saved" | "pending" | "failed" | "unavailable";
  persistedVersion?: string;
  persistenceError?: string;
};
export const promoteCanvasMutationTarget = (
  canvas: CanvasPromotionHost,
  target: { id: string; explicit: boolean },
  session: Pick<CanvasSessionDescriptor, "storagePolicy"> | undefined,
  bounds: CanvasReadViewport | null,
  pageSize?: { columns: number; rows: number },
) => {
  if (session?.storagePolicy !== "ephemeral" || !bounds || !canvas.commands?.sessions) return target;
  const [x, y, width, height] = bounds;
  if (pageSize && (x < 0 || y < 0 || x + width > pageSize.columns || y + height > pageSize.rows)) {
    throw new CanvasWriteError("out_of_bounds", "Content does not fit the target Slide.");
  }
  const promoted = canvas.commands.sessions.promoteEphemeral(target.id);
  if (!promoted) throw new CanvasWriteError("canvas_not_active", "The target Canvas is no longer available.");
  return { id: promoted.id, explicit: true };
};

const mutationPageSize = (snapshot: NonNullable<Awaited<ReturnType<CanvasRuntime["materializeSession"]>>>) =>
  snapshot.slideDeck?.slides.find(({ id }) => id === snapshot.pageId)?.size;

export const confirmCanvasPersistence = async (canvas: CanvasPersistenceHost, canvasId: string): Promise<CanvasPersistenceResult> => {
  if (!canvas.persistence || (!canvas.flushDocumentPersistence && !canvas.flushPersistence))
    return { persisted: false, persistence: "unavailable" };
  try {
    if (canvas.flushDocumentPersistence) {
      const persistedVersion = await canvas.flushDocumentPersistence(canvasId);
      return persistedVersion ? { persisted: true, persistence: "saved", persistedVersion }
        : { persisted: false, persistence: "unavailable" };
    }
    await canvas.flushPersistence?.(canvasId);
    return { persisted: true, persistence: "saved" };
  } catch (error) {
    return {
      persisted: false,
      persistence: error instanceof CanvasPersistenceTimeoutError ? "pending" : "failed",
      persistenceError: error instanceof Error ? error.message : "Canvas persistence failed.",
    };
  }
};

export const createCanvasManageTool = (
  canvas: Pick<CanvasRuntime, "ready" | "getState"> & CanvasPersistenceHost & {
    commands: {
      sessions: Pick<CanvasRuntime["commands"]["sessions"], "create" | "rename" | "archive"> & {
        duplicate?: CanvasRuntime["commands"]["sessions"]["duplicate"];
      };
      slides?: Pick<CanvasRuntime["commands"]["slides"], "add" | "addWithOptions" | "duplicate" | "remove" | "rename" | "move" | "activate">;
    };
    materializeSession?: CanvasRuntime["materializeSession"];
  },
  readOnly = false,
): AgentToolDefinition => ({
  ...CANVAS_MANAGE_TOOL,
  ...(readOnly ? { description: "List Canvases or pages in a Slide Canvas.",
    inputSchema: canvasManageListingSchema, outputSchema: canvasManageListingOutputSchema } : {}),
  readOnly,
  execute: async (input) => {
    if (!Object.keys(input).every((key) => ["action", "canvasId", "name", "mode", "includeArchived", "pageId", "afterPageId", "index"].includes(key))
      || !["list", "create", "duplicate", "rename", "archive", "list_pages", "create_page", "rename_page", "duplicate_page", "delete_page", "reorder_page"].includes(String(input.action))) {
      return { ok: false, code: "invalid_input", message: "Expected a Canvas or Slide page management action." };
    }
    if (readOnly && input.action !== "list" && input.action !== "list_pages") return { ok: false, code: "permission_denied", message: "Canvas lifecycle changes are unavailable on this surface." };
    try {
      await canvas.ready;
      const state = canvas.getState();
      if (input.action === "list") {
        let sessions = state.canvasSessions;
        if (input.includeArchived !== undefined && typeof input.includeArchived !== "boolean") {
          return { ok: false, code: "invalid_input", message: "includeArchived must be a boolean." };
        }
        if (input.canvasId !== undefined) {
          const target = resolveCanvasTarget(canvas, input);
          if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "canvasId is required." };
          sessions = state.canvasSessions.filter((session) => session.id === target.id);
        }
        if (input.includeArchived !== true) sessions = sessions.filter((session) => session.archived !== true);
        const canvases = sessions.map((session) => ({
          canvasId: session.id, name: session.name, mode: session.mode,
        active: session.id === state.activeCanvasId,
        archived: session.archived === true,
        editable: !session.sourceBinding && !session.migrationPending && !session.archived,
        }));
        const currentCanvas = canvases.find(({ canvasId, archived }) => canvasId === state.activeCanvasId && !archived) ?? null;
        return { currentCanvasId: currentCanvas?.canvasId ?? null, currentCanvas, canvases };
      }
      if (String(input.action).includes("_page")) {
        const target = resolveCanvasTarget(canvas, input);
        if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "canvasId is required." };
        const snapshot = target.id === state.activeCanvasId
          ? { slideDeck: state.slideDeck }
          : await canvas.materializeSession?.(target.id);
        const deck = snapshot?.slideDeck;
        if (!deck) return { ok: false, code: "invalid_input", message: "Page actions require a Slide Canvas." };
        if (input.action === "list_pages") {
          const pages = deck.slides.map((page, index) => ({ pageId: page.id, name: page.name, index, size: [page.size.columns, page.size.rows], active: page.id === deck.activeSlideId }));
          return { canvasId: target.id, pages };
        }
        const slides = canvas.commands.slides;
        if (target.id !== state.activeCanvasId || !slides)
          return canvasFailure("canvas_not_active", "Slide page mutations require the active Slide Canvas.", { canvasId: target.id });
        if (input.action === "create_page") {
          if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim())) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
          const created = slides.addWithOptions(input.name as string | undefined, input.afterPageId as string | undefined, false);
          if (!created) return canvasFailure("page_create_failed", "Unable to create Slide page.", { canvasId: target.id });
          return { ...created, ...await confirmCanvasPersistence(canvas, created.canvasId) };
        }
        if (typeof input.pageId !== "string" || !input.pageId) return { ok: false, code: "invalid_input", message: "pageId is required for this page action." };
        const address = canvasAddress(target.id, input.pageId);
        if (!deck.slides.some(({ id }) => id === input.pageId)) return canvasFailure("page_not_found", "Slide page not found.", address);
        let receipt: ReturnType<typeof slides.rename> | ReturnType<typeof slides.remove>;
        if (input.action === "rename_page") {
          if (typeof input.name !== "string" || !input.name.trim()) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
          receipt = slides.rename(input.pageId, input.name);
        } else if (input.action === "duplicate_page") {
          receipt = slides.duplicate(input.pageId);
        } else if (input.action === "delete_page") {
          if (deck.slides.length === 1) return canvasFailure("last_slide", "A Slide Canvas must keep at least one page.", address);
          receipt = slides.remove(input.pageId);
        } else {
          if (!Number.isSafeInteger(input.index) || (input.index as number) < 0) return { ok: false, code: "invalid_input", message: "index must be a non-negative safe integer." };
          receipt = slides.move(input.pageId, input.index as number);
        }
        if (!receipt) return canvasFailure("page_operation_failed", "Unable to apply the Slide page action.", address);
        return { ...receipt, ...await confirmCanvasPersistence(canvas, receipt.canvasId) };
      }
      if (input.action === "create") {
        if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim())) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
        if (input.mode !== undefined && input.mode !== "freeform" && input.mode !== "slide") return { ok: false, code: "invalid_input", message: "mode must be freeform or slide." };
        const session = canvas.commands.sessions.create(input.mode === "slide" ? "slide" : "freeform", { name: input.name as string | undefined });
        const persisted = await confirmCanvasPersistence(canvas, session.id);
        return { canvasId: session.id, name: session.name, mode: session.mode, active: true, archived: false, ...persisted };
      }
      if (input.action === "duplicate") {
        const duplicateTarget = resolveCanvasTarget(canvas, input);
        if ("error" in duplicateTarget) return { ok: false, code: duplicateTarget.error, message: duplicateTarget.error === "canvas_not_found" ? "Canvas not found." : "canvasId is required." };
        const duplicate = canvas.commands.sessions.duplicate?.(duplicateTarget.id, { name: input.name as string | undefined });
        if (!duplicate) return { ok: false, code: "duplicate_failed", message: "Canvas cannot be duplicated." };
        const persisted = await confirmCanvasPersistence(canvas, duplicate.id);
        return { canvasId: duplicate.id, name: duplicate.name, mode: duplicate.mode, active: false, archived: false, ...persisted };
      }
      const target = resolveCanvasTarget(canvas, input);
      if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "canvasId is required." };
      const session = state.canvasSessions.find(({ id }) => id === target.id);
      if (!session) return { ok: false, code: "canvas_not_found", message: "Canvas not found." };
      if (input.action === "rename") {
        if (typeof input.name !== "string" || !input.name.trim()) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
        if (isSourceBackedCanvasSession(session)) return { ok: false, code: "permission_denied", message: "Source-backed Canvas names are managed by their source." };
        canvas.commands.sessions.rename(session.id, input.name);
        const persisted = await confirmCanvasPersistence(canvas, session.id);
        return { canvasId: target.id, name: input.name.trim(), mode: session.mode, archived: session.archived === true, ...persisted };
      }
      if (!canvas.commands.sessions.archive(session.id)) return { ok: false, code: "archive_failed", message: "Canvas cannot be archived." };
      const persisted = await confirmCanvasPersistence(canvas, session.id);
      return { canvasId: target.id, archived: true, ...persisted };
    } catch { return { ok: false, code: "canvas_not_ready", message: "Unable to manage Canvases." }; }
  },
});

export const createCanvasSearchTool = (
  canvas: Pick<CanvasRuntime, "ready" | "getState" | "materializeSession">,
): AgentToolDefinition => ({
  ...CANVAS_SEARCH_TOOL,
  execute: async (input) => {
    if (Object.keys(input).some((key) => !["canvasId", "pageId", "query", "viewport", "after", "regex", "ignoreCase", "context"].includes(key))
      || !isCanvasSearchQuery(input.query)
      || (input.viewport !== undefined && !isCanvasReadViewport(input.viewport))
      || (input.after !== undefined && !isCanvasSearchPosition(input.after))
      || (input.regex !== undefined && typeof input.regex !== "boolean")
      || (input.ignoreCase !== undefined && typeof input.ignoreCase !== "boolean")
      || (input.context !== undefined && !isCanvasSearchContext(input.context))
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || input.pageId.length === 0))
      || (input.canvasId !== undefined && (typeof input.canvasId !== "string" || input.canvasId.length === 0))) {
      return { ok: false, code: "invalid_input", message: "Expected non-blank template rows and valid search options." };
    }
    const options = { viewport: input.viewport, after: input.after, regex: input.regex, ignoreCase: input.ignoreCase };
    let target: ReturnType<typeof resolveCanvasTarget>;
    let snapshot: Awaited<ReturnType<CanvasRuntime["materializeSession"]>>;
    try {
      await canvas.ready;
      target = resolveCanvasTarget(canvas, input);
      if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
      const canvasId = target.id;
      snapshot = input.pageId === undefined
        ? await canvas.materializeSession(canvasId)
        : await canvas.materializeSession(canvasId, input.pageId as string);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The Canvas content is not ready." };
    } catch {
      return { ok: false, code: "canvas_not_ready", message: "Unable to read the Canvas content." };
    }
    try {
      return { ...canvasAddress(target.id, snapshot.pageId), version: snapshot.version ?? null,
        ...searchCanvasWithContext(snapshot.surface, input.query, { ...options, context: input.context }) };
    } catch (error) {
      if (error instanceof CanvasSearchError) return { ok: false, code: error.code, message: error.message };
      return { ok: false, code: "search_failed", message: "Unable to search Canvas content." };
    }
  },
});

export const createCanvasEraseTool = (
  canvas: CanvasMutationHost & {
    commands: { text: Partial<Pick<CanvasRuntime["commands"]["text"], "eraseAt" | "eraseAtSession">> };
  },
): AgentToolDefinition => ({
  ...CANVAS_ERASE_TOOL,
  execute: async (input, context) => {
    const at = input.at;
    const size = input.size;
    if (Object.keys(input).some((key) => !["canvasId", "pageId", "at", "size", "baseVersion"].includes(key))
      || !Array.isArray(at) || at.length !== 2 || !at.every(Number.isSafeInteger)
      || !Array.isArray(size) || size.length !== 2 || !size.every((value) => Number.isSafeInteger(value) && value > 0)
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || input.pageId.length === 0))) {
      return { ok: false, code: "invalid_input", message: "Expected { at: [x,y], size: [width,height] } with positive safe integers." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    let pageId = input.pageId as string | undefined;
    try {
      await canvas.ready;
      const snapshot = await canvas.materializeSession(target.id, input.pageId as string | undefined);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      pageId = snapshot.pageId ?? pageId;
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === target.id);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before erasing." };
      if (session && isSourceBackedCanvasSession(session)) return { ok: false, code: "source_backed_canvas", message: "Edit the source file of this Canvas instead of its projection." };
      const point = { x: at[0]!, y: at[1]! };
      const prepared = prepareCanvasErase(point, [size[0]!, size[1]!]);
      const impact = measureCanvasMutationImpact(snapshot.surface, prepared.patch);
      assertMutationVersion(canvas, target.id, input.baseVersion ?? snapshot.version, snapshot.version);
      if (context?.signal?.aborted)
        return canvasFailure("request_cancelled", "Canvas erase cancelled before execution.", canvasAddress(target.id, snapshot.pageId));
      const destination = promoteCanvasMutationTarget(canvas, target, session, prepared.bounds, mutationPageSize(snapshot));
      const active = target.id === state.activeCanvasId && input.pageId === undefined &&
        (!pageId || pageId === state.slideDeck?.activeSlideId);
      const { result, version, receipt, operationId: candidateOperationId } = commitCanvasMutation(
        canvas, destination.id, pageId, context,
        () => active
          ? canvas.commands.text.eraseAt?.(point, [size[0]!, size[1]!])
          : canvas.commands.text.eraseAtSession?.(destination.id, point, [size[0]!, size[1]!], pageId),
        active ? undefined : "Targeted Canvas erases are unavailable on this host.",
      );
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? candidateOperationId : undefined;
      const bounds = impact.clearedBounds ?? result?.bounds ?? [point.x, point.y, size[0]!, size[1]!] as [number, number, number, number];
      return { ...canvasAddress(destination.id, pageId), ...version, ...persisted, bounds, erasedCells: impact.clearedCells, ...impactOutput(impact), ...(receipt ? { changed } : {}), ...retainedCanvasOperation(canvas, destination.id, pageId, operationId) };
    } catch (error) {
      if (error instanceof CanvasVersionConflict) return canvasVersionConflict(error, canvasAddress(target.id, pageId));
      return { ok: false, code: error instanceof CanvasWriteError ? error.code : "erase_failed", message: error instanceof Error ? error.message : "Unable to erase Canvas content." };
    }
  },
});

export const createCanvasFillTool = (
  canvas: CanvasMutationHost & {
    commands: { text: Pick<CanvasRuntime["commands"]["text"], "writeRowsAt"> & Partial<Pick<CanvasRuntime["commands"]["text"], "writeRowsAtSession">> };
  },
): AgentToolDefinition => ({
  ...CANVAS_FILL_TOOL,
  execute: async (input, context) => {
    const at = input.at;
    const size = input.size;
    if (Object.keys(input).some((key) => !["canvasId", "pageId", "at", "size", "style", "baseVersion"].includes(key))
      || !Array.isArray(at) || at.length !== 2 || !at.every(Number.isSafeInteger)
      || !Array.isArray(size) || size.length !== 2 || !size.every((value) => Number.isSafeInteger(value) && value > 0)
      || !isCanvasStrokeStyle(input.style)
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || input.pageId.length === 0))) {
      return { ok: false, code: "invalid_input", message: "Expected { at: [x,y], size: [width,height], style: object }." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    let pageId = input.pageId as string | undefined;
    try {
      await canvas.ready;
      const snapshot = await canvas.materializeSession(target.id, input.pageId as string | undefined);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      pageId = snapshot.pageId ?? pageId;
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === target.id);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before styling." };
      if (session && isSourceBackedCanvasSession(session)) return { ok: false, code: "source_backed_canvas", message: "Edit the source file of this Canvas instead of its projection." };
      const origin = { x: at[0]!, y: at[1]! };
      const style = input.style as CanvasStrokeStyle;
      const rows = fillRows(snapshot.surface, origin, [size[0]!,size[1]!], style);
      const prepared = prepareCanvasRowsWrite(origin, rows, "patch");
      assertMutationVersion(canvas, target.id, input.baseVersion ?? snapshot.version, snapshot.version);
      if (context?.signal?.aborted)
        return canvasFailure("request_cancelled", "Canvas fill cancelled before execution.", canvasAddress(target.id, snapshot.pageId));
      const destination = promoteCanvasMutationTarget(canvas, target, session, prepared.bounds, mutationPageSize(snapshot));
      const active = target.id === state.activeCanvasId && input.pageId === undefined &&
        (!pageId || pageId === state.slideDeck?.activeSlideId);
      const { result, version, receipt, operationId: candidateOperationId } = commitCanvasMutation(
        canvas, destination.id, pageId, context,
        () => active
          ? canvas.commands.text.writeRowsAt(rows, origin, "patch")
          : canvas.commands.text.writeRowsAtSession?.(destination.id, rows, origin, "patch", pageId),
        active ? undefined : "Targeted Canvas fills are unavailable on this host.",
      );
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const impact: CanvasMutationImpact = {
        overwrittenCells: 0, overwrittenBounds: null, clearedCells: 0, clearedBounds: null,
        styledCells: result?.writtenCells ?? 0, styledBounds: prepared.bounds,
      };
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? candidateOperationId : undefined;
      const bounds: [number, number, number, number] = [origin.x, origin.y, size[0]!, size[1]!];
      return { ...canvasAddress(destination.id, pageId), ...version, ...persisted, bounds, styledCells: impact.styledCells, ...impactOutput(impact), ...(receipt ? { changed } : {}), ...retainedCanvasOperation(canvas, destination.id, pageId, operationId) };
    } catch (error) {
      if (error instanceof CanvasVersionConflict) return canvasVersionConflict(error, canvasAddress(target.id, pageId));
      return { ok: false, code: error instanceof CanvasWriteError ? error.code : "fill_failed", message: error instanceof Error ? error.message : "Unable to style Canvas content." };
    }
  },
});

export const createCanvasHistoryTool = (
  canvas: CanvasMutationHost,
): AgentToolDefinition => ({
  ...CANVAS_HISTORY_TOOL,
  execute: async (input, context) => {
    if (input.action !== "undo"
      || Object.keys(input).some((key) => !["action", "operationId", "canvasId", "pageId"].includes(key))
      || typeof input.operationId !== "string" || !input.operationId
      || (input.canvasId !== undefined && (typeof input.canvasId !== "string" || !input.canvasId))
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || !input.pageId))) {
      return { ok: false, code: "invalid_input", message: 'Expected { action: "undo", operationId, canvasId?, pageId? }.' };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    try {
      await canvas.ready;
      const undoOperation = canvas.commands.history?.undoOperation;
      if (!undoOperation) return { ok: false, code: "undo_unavailable", message: "Canvas undo is unavailable on this host." };
      const slide = canvas.getState().canvasSessions?.find(({ id }) => id === target.id)?.mode === 'slide';
      const pageId = (input.pageId as string | undefined) ?? (slide ? canvas.documents?.getDocumentAddress(target.id)?.pageId : undefined);
      if (context?.signal?.aborted)
        return canvasFailure("request_cancelled", "Canvas undo cancelled before execution.", canvasAddress(target.id, pageId));
      const undone = undoOperation(input.operationId, target.id, pageId);
      if (!undone) return { ok: false, code: "operation_not_undoable", message: "The operation is no longer the latest edit on this Canvas/page." };
      const version = mutationVersion(canvas, target.id);
      const persisted = await confirmCanvasPersistence(canvas, target.id);
      return { ...canvasAddress(target.id, pageId), ...version, operationId: input.operationId, undone: true, ...persisted };
    } catch {
      return { ok: false, code: "undo_failed", message: "Unable to undo the Canvas operation." };
    }
  },
});

type CanvasWriteHost = CanvasMutationHost & {
  commands: { text: Pick<CanvasRuntime["commands"]["text"], "writeRowsAt"> & Partial<Pick<CanvasRuntime["commands"]["text"], "writeRowsAtSession">> };
};

const hasValidWriteTarget = (input: Record<string, unknown>): input is Record<string, unknown> & { at: [number, number]; canvasId?: unknown; pageId?: string } =>
  Object.keys(input).every((key) => ["canvasId", "pageId", "at", "format", "writeMode", "content", "style", "baseVersion"].includes(key))
  && Array.isArray(input.at) && input.at.length === 2 && input.at.every(Number.isSafeInteger)
  && (input.pageId === undefined || (typeof input.pageId === "string" && input.pageId.length > 0));

function prepareBrowserWrite(
  material: ReturnType<typeof parseCanvasWriteMaterial>,
  color: string,
  rendering: CanvasToolRendering | undefined,
) {
  if (material.format === "text") {
    return { rows: literalRows(material.content, material.style ?? {}, color), rendered: undefined };
  }
  if (!rendering) throw new Error("Canvas material renderer is unavailable.");
  const renderContext = {
    ...rendering.getContext(),
    rendererMode: material.format,
    purpose: "write" as const,
    ...(material.style?.color ? { defaultForeground: material.style.color } : {}),
  };
  return rendering.render(material.content, material.style?.color ?? color, renderContext).then((result) => {
    const rendered = material.style?.color ? result : canonicalizeDefaultForeground(result, renderContext.themeMode);
    if (rendered.kind === "plain") {
      return {
        rows: literalRows(rendered.text, material.style ?? {}, color),
        rendered: { kind: "plain", text: rendered.text },
      };
    }
    const rows = styleCanvasWriteRows(rendered.rows, material.style, color);
    return { rows, rendered: { kind: "spans", rows } };
  });
}

export const createCanvasWriteTool = (
  canvas: CanvasWriteHost,
  rendering?: CanvasToolRendering,
): AgentToolDefinition => ({
  ...CANVAS_WRITE_TOOL,
  execute: async (input, context) => {
    if (!hasValidWriteTarget(input)) {
      return { ok: false, code: "invalid_input", message: "Expected a Cell position and valid write options." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    const canvasId = target.id;
    let pageId = input.pageId as string | undefined;
    try {
      const material = parseCanvasWriteMaterial(input);
      await canvas.ready;
      const snapshot = await canvas.materializeSession(canvasId, input.pageId);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      pageId = snapshot.pageId ?? pageId;
      const baseVersion = input.baseVersion ?? snapshot.version;
      assertMutationVersion(canvas, canvasId, baseVersion, snapshot.version);
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === canvasId);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before writing." };
      if (session && isSourceBackedCanvasSession(session)) {
        throw new CanvasWriteError("source_backed_canvas", "Edit the source file of this Canvas instead of its projection.");
      }
      const preparation = prepareBrowserWrite(material, state.brushColor, rendering);
      const usedRenderer = preparation instanceof Promise;
      const { rows } = usedRenderer ? await preparation : preparation;
      const latest = usedRenderer ? await canvas.materializeSession(canvasId, pageId) : snapshot;
      if (!latest) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      const current = canvas.getState();
      const currentSession = current.canvasSessions.find(({ id }) => id === canvasId);
      if (usedRenderer && (!currentSession || currentSession.migrationPending || isSourceBackedCanvasSession(currentSession)))
        return canvasFailure(currentSession?.migrationPending ? "canvas_not_ready" : "target_changed",
          "The target Canvas changed during rendering. Read the target again.", canvasAddress(canvasId, pageId));
      if (usedRenderer && !target.explicit && input.pageId === undefined &&
        (current.activeCanvasId !== canvasId || (pageId && current.slideDeck?.activeSlideId !== pageId))) {
        return canvasFailure("target_changed", "The active Canvas or Slide changed during rendering. Read the target again.", canvasAddress(canvasId, pageId));
      }
      if (context?.signal?.aborted)
        return canvasFailure("request_cancelled", "Canvas write cancelled before execution.", canvasAddress(canvasId, pageId));
      const position = { x: input.at[0], y: input.at[1] };
      const mode = material.writeMode;
      const prepared = prepareCanvasRowsWrite(position, rows, mode);
      const impact = measureCanvasMutationImpact(latest.surface, prepared.patch);
      const useActive = canvasId === current.activeCanvasId && input.pageId === undefined &&
        (!pageId || pageId === current.slideDeck?.activeSlideId);
      assertMutationVersion(canvas, canvasId, baseVersion, latest.version);
      const destination = promoteCanvasMutationTarget(canvas, target, currentSession, prepared.bounds, mutationPageSize(latest));
      const { result, version, receipt, operationId: candidateOperationId } = commitCanvasMutation(
        canvas, destination.id, pageId, context,
        () => useActive
          ? canvas.commands.text.writeRowsAt(rows, position, mode)
          : canvas.commands.text.writeRowsAtSession?.(destination.id, rows, position, mode, pageId),
        useActive ? undefined : "Targeted Canvas writes are unavailable on this host.",
      );
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? candidateOperationId : undefined;
      return { ...canvasAddress(destination.id, pageId), ...version, ...persisted, ...(result ?? { bounds: null, writtenCells: 0, skippedWhitespaceCells: 0 }), ...impactOutput(impact), ...(receipt ? { changed } : {}), ...retainedCanvasOperation(canvas, destination.id, pageId, operationId) };
    } catch (error) {
      if (error instanceof CanvasVersionConflict) return canvasVersionConflict(error, canvasAddress(canvasId, pageId));
      return { ok: false, code: error instanceof CanvasWriteError ? error.code : "write_failed",
        message: error instanceof Error ? error.message : "Unable to write Canvas content." };
    }
  },
});

export const createCanvasPreviewWriteTool = (
  canvas: Pick<CanvasRuntime, "ready" | "getState">,
  rendering?: CanvasToolRendering,
): AgentToolDefinition => ({
  ...CANVAS_WRITE_TOOL,
  readOnly: true,
  execute: async (input) => {
    if (!hasValidWriteTarget(input)) {
      return { ok: false, code: "invalid_input", message: "Expected a Cell position and valid write options." };
    }
    try {
      const material = parseCanvasWriteMaterial(input);
      await canvas.ready;
      const target = resolveCanvasTarget(canvas, input);
      if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
      const { rows, rendered } = await prepareBrowserWrite(material, canvas.getState().brushColor, rendering);
      const prepared = prepareCanvasRowsWrite({ x: input.at[0], y: input.at[1] }, rows, material.writeMode);
      return {
        ...targetOutput(target),
        preview: true,
        bounds: prepared.bounds,
        writtenCells: prepared.writtenCells,
        skippedWhitespaceCells: prepared.skippedWhitespaceCells,
        content: input.content,
        ...(rendered ? { rendered } : {}),
      };
    } catch (error) {
      return { ok: false, code: error instanceof CanvasWriteError ? error.code : "preview_failed", message: "Unable to preview the Canvas write." };
    }
  },
});

export const createCanvasReadTool = (
  canvas: Pick<CanvasRuntime, "ready" | "getState" | "materializeSession"> &
    Partial<Pick<CanvasRuntime, "getReadViewportOrigin">>,
  rendering: CanvasToolRendering,
): AgentToolDefinition => ({
  ...CANVAS_READ_TOOL,
  execute: async (input, context) => {
    const request = parseCanvasReadRequest(input);
    if (!request) return INVALID_CANVAS_READ;
    try {
      await canvas.ready;
      const target = resolveCanvasTarget(canvas, request);
      if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
      const canvasId = target.id;
      const snapshot = request.pageId === undefined
        ? await canvas.materializeSession(canvasId)
        : await canvas.materializeSession(canvasId, request.pageId);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The Canvas content is not ready." };
      const theme = rendering.getContext().themeMode;
      const palette = rendering.getArtifactPalette?.() ?? { color: CHARDESK_CONTENT_THEMES[theme].foreground, background: CHARDESK_CONTENT_THEMES[theme].background };
      return await readCanvasSurface(snapshot.surface, request, {
        display: projectWelcomeSurface(snapshot.surface, palette),
        markdownBlocks: snapshot.markdownBlocks,
        origin: canvas.getReadViewportOrigin?.(canvasId, snapshot.pageId),
        target: canvasAddress(canvasId, snapshot.pageId),
        theme,
        palette,
        version: snapshot.version,
        renderImage: renderBrowserReadImage,
      }, context?.readSnapshot);
    } catch {
      return { ok: false, code: "canvas_not_ready", message: "Unable to read the Canvas content." };
    }
  },
});
