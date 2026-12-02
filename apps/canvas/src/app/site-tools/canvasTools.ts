import { parseCanvasReadRequest, readCanvasSurface, INVALID_CANVAS_READ } from "@chardesk/canvas-capabilities/read";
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

import { CANVAS_READ_TOOL, CANVAS_WRITE_TOOL, CANVAS_SEARCH_TOOL, CANVAS_MANAGE_TOOL, CANVAS_ERASE_TOOL, CANVAS_FILL_TOOL } from "./canvasToolDefinitions";
export { CANVAS_READ_TOOL_NAME, CANVAS_WRITE_TOOL_NAME, CANVAS_SEARCH_TOOL_NAME, CANVAS_MANAGE_TOOL_NAME, CANVAS_ERASE_TOOL_NAME, CANVAS_FILL_TOOL_NAME, CANVAS_UNDO_TOOL_NAME } from "./canvasToolDefinitions";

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

const createMutationOperationId = () => `op-${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

const beginMutation = (canvas: CanvasMutationHost, target: { id: string }, pageId?: string, context?: AgentToolExecutionContext) => {
  if (context?.history === "inherit") return { operationId: undefined, checkpoint: undefined };
  const beginCheckpoint = canvas.commands.history?.beginCheckpoint;
  if (!beginCheckpoint) return { operationId: undefined, checkpoint: undefined };
  const operationId = createMutationOperationId();
  return { operationId, checkpoint: beginCheckpoint(operationId, target.id, pageId) };
};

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
};
type CanvasHistoryHost = {
  beginCheckpoint?: (operationId?: string, canvasId?: string, pageId?: string) => { commit: (() => void) | (() => { changed: boolean; operationId?: string }); cancel: () => void };
  undoOperation?: (operationId: string, canvasId?: string, pageId?: string) => boolean;
};
export type CanvasPromotionHost = {
  commands?: { sessions?: Pick<CanvasRuntime["commands"]["sessions"], "promoteEphemeral"> };
};
type CanvasMutationHost = Pick<CanvasRuntime, "ready" | "getState" | "materializeSession"> &
  CanvasPersistenceHost & CanvasPromotionHost & { commands: { history?: CanvasHistoryHost } };
type CanvasPersistenceResult = {
  persisted: boolean;
  persistence: "saved" | "pending" | "failed" | "unavailable";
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
  if (!canvas.persistence || !canvas.flushPersistence) return { persisted: false, persistence: "unavailable" };
  try {
    await canvas.flushPersistence(canvasId);
    return { persisted: true, persistence: "saved" };
  } catch (error) {
    return {
      persisted: false,
      persistence: error instanceof CanvasPersistenceTimeoutError ? "pending" : "failed",
      ...(error instanceof CanvasPersistenceTimeoutError ? { persistenceError: error.message } : { persistenceError: error instanceof Error ? error.message : "Canvas persistence is pending." }),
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
        const pages = () => deck.slides.map((page, index) => ({ pageId: page.id, name: page.name, index, size: [page.size.columns, page.size.rows], active: page.id === deck.activeSlideId }));
        if (input.action === "list_pages") return { ...targetOutput(target), pages: pages() };
        if (target.id !== state.activeCanvasId || !canvas.commands.slides) return { ok: false, code: "canvas_not_active", message: "Slide page mutations require the active Slide Canvas." };
        if (input.action === "create_page") {
          if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim())) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
          const before = new Set(deck.slides.map((page) => page.id));
          canvas.commands.slides.addWithOptions(input.name as string | undefined, input.afterPageId as string | undefined, false);
          const next = canvas.getState().slideDeck;
          const created = next?.slides.find((page) => !before.has(page.id));
          if (!created) return { ok: false, code: "page_create_failed", message: "Unable to create Slide page." };
          const persisted = await confirmCanvasPersistence(canvas, target.id);
          const index = next!.slides.findIndex((page) => page.id === created.id);
          return { ...targetOutput(target), pageId: created.id, name: created.name, index, size: [created.size.columns, created.size.rows], active: created.id === next!.activeSlideId, ...persisted };
        }
        if (typeof input.pageId !== "string" || !input.pageId) return { ok: false, code: "invalid_input", message: "pageId is required for this page action." };
        const page = deck.slides.find(({ id }) => id === input.pageId);
        if (!page) return { ok: false, code: "page_not_found", message: "Slide page not found." };
        if (input.action === "rename_page") {
          if (typeof input.name !== "string" || !input.name.trim()) return { ok: false, code: "invalid_input", message: "name must be non-blank." };
          canvas.commands.slides.rename(input.pageId, input.name);
        } else if (input.action === "duplicate_page") canvas.commands.slides.duplicate(input.pageId);
        else if (input.action === "delete_page") canvas.commands.slides.remove(input.pageId);
        else if (input.action === "reorder_page") {
          if (!Number.isSafeInteger(input.index) || (input.index as number) < 0) return { ok: false, code: "invalid_input", message: "index must be a non-negative safe integer." };
          canvas.commands.slides.move(input.pageId, input.index as number);
        }
        const persisted = await confirmCanvasPersistence(canvas, target.id);
        const next = canvas.getState().slideDeck;
        const changed = next?.slides.find(({ id }) => id === input.pageId);
        return { ...targetOutput(target), ...(changed ? { pageId: changed.id, name: changed.name, index: next!.slides.findIndex(({ id }) => id === changed.id), size: [changed.size.columns, changed.size.rows], active: changed.id === next!.activeSlideId } : { pageId: input.pageId, deleted: true }), ...persisted };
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
        return { ...targetOutput(target), name: input.name.trim(), mode: session.mode, archived: session.archived === true, ...persisted };
      }
      if (!canvas.commands.sessions.archive(session.id)) return { ok: false, code: "archive_failed", message: "Canvas cannot be archived." };
      const persisted = await confirmCanvasPersistence(canvas, session.id);
      return { ...targetOutput(target), archived: true, ...persisted };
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
      return { ...targetOutput(target), ...(snapshot.pageId ? { pageId: snapshot.pageId } : {}), ...searchCanvasWithContext(snapshot.surface, input.query, { ...options, context: input.context }) };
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
    if (Object.keys(input).some((key) => !["canvasId", "pageId", "at", "size"].includes(key))
      || !Array.isArray(at) || at.length !== 2 || !at.every(Number.isSafeInteger)
      || !Array.isArray(size) || size.length !== 2 || !size.every((value) => Number.isSafeInteger(value) && value > 0)
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || input.pageId.length === 0))) {
      return { ok: false, code: "invalid_input", message: "Expected { at: [x,y], size: [width,height] } with positive safe integers." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    let mutation: ReturnType<typeof beginMutation> | undefined;
    try {
      await canvas.ready;
      const snapshot = await canvas.materializeSession(target.id, input.pageId as string | undefined);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === target.id);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before erasing." };
      if (session && isSourceBackedCanvasSession(session)) return { ok: false, code: "source_backed_canvas", message: "Edit the source file of this Canvas instead of its projection." };
      const point = { x: at[0]!, y: at[1]! };
      const prepared = prepareCanvasErase(point, [size[0]!, size[1]!]);
      const impact = measureCanvasMutationImpact(snapshot.surface, prepared.patch);
      const destination = promoteCanvasMutationTarget(canvas, target, session, prepared.bounds, mutationPageSize(snapshot));
      const active = target.id === state.activeCanvasId;
      mutation = beginMutation(canvas, destination, input.pageId as string | undefined, context);
      const result = captureCanvasAgentMutation(canvas, () => active && input.pageId === undefined
        ? canvas.commands.text.eraseAt?.(point, [size[0]!, size[1]!])
        : canvas.commands.text.eraseAtSession?.(destination.id, point, [size[0]!, size[1]!], input.pageId as string | undefined));
      if (!active && !result) {
        mutation.checkpoint?.cancel();
        return { ok: false, code: "erase_failed", message: "Targeted Canvas erases are unavailable on this host." };
      }
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const receipt = mutation.checkpoint?.commit();
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? mutation.operationId : undefined;
      const bounds = impact.clearedBounds ?? result?.bounds ?? [point.x, point.y, size[0]!, size[1]!] as [number, number, number, number];
      return { ...targetOutput(destination), ...(input.pageId ? { pageId: input.pageId } : {}), ...persisted, bounds, erasedCells: impact.clearedCells, ...impactOutput(impact), ...(receipt ? { changed } : {}), ...(operationId ? { operationId } : {}) };
    } catch (error) {
      mutation?.checkpoint?.cancel();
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
    if (Object.keys(input).some((key) => !["canvasId", "pageId", "at", "size", "style"].includes(key))
      || !Array.isArray(at) || at.length !== 2 || !at.every(Number.isSafeInteger)
      || !Array.isArray(size) || size.length !== 2 || !size.every((value) => Number.isSafeInteger(value) && value > 0)
      || !isCanvasStrokeStyle(input.style)
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || input.pageId.length === 0))) {
      return { ok: false, code: "invalid_input", message: "Expected { at: [x,y], size: [width,height], style: object }." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    let mutation: ReturnType<typeof beginMutation> | undefined;
    try {
      await canvas.ready;
      const snapshot = await canvas.materializeSession(target.id, input.pageId as string | undefined);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === target.id);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before styling." };
      if (session && isSourceBackedCanvasSession(session)) return { ok: false, code: "source_backed_canvas", message: "Edit the source file of this Canvas instead of its projection." };
      const origin = { x: at[0]!, y: at[1]! };
      const style = input.style as CanvasStrokeStyle;
      const rows = fillRows(snapshot.surface, origin, [size[0]!,size[1]!], style);
      const prepared = prepareCanvasRowsWrite(origin, rows, "patch");
      const destination = promoteCanvasMutationTarget(canvas, target, session, prepared.bounds, mutationPageSize(snapshot));
      const active = target.id === state.activeCanvasId;
      mutation = beginMutation(canvas, destination, input.pageId as string | undefined, context);
      const result = captureCanvasAgentMutation(canvas, () => active && input.pageId === undefined
        ? canvas.commands.text.writeRowsAt(rows, origin, "patch")
        : canvas.commands.text.writeRowsAtSession?.(destination.id, rows, origin, "patch", input.pageId as string | undefined));
      if (!active && !result) {
        mutation.checkpoint?.cancel();
        return { ok: false, code: "fill_failed", message: "Targeted Canvas fills are unavailable on this host." };
      }
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const receipt = mutation.checkpoint?.commit();
      const impact: CanvasMutationImpact = {
        overwrittenCells: 0, overwrittenBounds: null, clearedCells: 0, clearedBounds: null,
        styledCells: result?.writtenCells ?? 0, styledBounds: prepared.bounds,
      };
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? mutation.operationId : undefined;
      const bounds: [number, number, number, number] = [origin.x, origin.y, size[0]!, size[1]!];
      return { ...targetOutput(destination), ...(input.pageId ? { pageId: input.pageId } : {}), ...persisted, bounds, styledCells: impact.styledCells, ...impactOutput(impact), ...(receipt ? { changed } : {}), ...(operationId ? { operationId } : {}) };
    } catch (error) {
      mutation?.checkpoint?.cancel();
      return { ok: false, code: error instanceof CanvasWriteError ? error.code : "fill_failed", message: error instanceof Error ? error.message : "Unable to style Canvas content." };
    }
  },
});

export const createCanvasUndoTool = (
  canvas: CanvasMutationHost,
): AgentToolDefinition => ({
  name: "canvas_undo",
  title: "Undo Canvas operation",
  description: "Undo one latest Canvas mutation returned by a canvas_* tool or Canvas Code. Pass the returned operationId. Undo is scoped to the selected Canvas/page and is rejected when a later edit has already been made.",
  readOnly: false,
  inputSchema: { type: "object", properties: {
    operationId: { type: "string", minLength: 1 },
    canvasId: { type: "string", minLength: 1 },
    pageId: { type: "string", minLength: 1 },
  }, required: ["operationId"], additionalProperties: false },
  execute: async (input) => {
    if (Object.keys(input).some((key) => !["operationId", "canvasId", "pageId"].includes(key))
      || typeof input.operationId !== "string" || !input.operationId
      || (input.canvasId !== undefined && (typeof input.canvasId !== "string" || !input.canvasId))
      || (input.pageId !== undefined && (typeof input.pageId !== "string" || !input.pageId))) {
      return { ok: false, code: "invalid_input", message: "Expected { operationId, canvasId?, pageId? }." };
    }
    const target = resolveCanvasTarget(canvas, input);
    if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
    try {
      await canvas.ready;
      const undoOperation = canvas.commands.history?.undoOperation;
      if (!undoOperation) return { ok: false, code: "undo_unavailable", message: "Canvas undo is unavailable on this host." };
      const undone = undoOperation(input.operationId, target.id, input.pageId as string | undefined);
      if (!undone) return { ok: false, code: "operation_not_undoable", message: "The operation is no longer the latest edit on this Canvas/page." };
      const persisted = await confirmCanvasPersistence(canvas, target.id);
      return { ...targetOutput(target), ...(input.pageId ? { pageId: input.pageId } : {}), operationId: input.operationId, undone: true, ...persisted };
    } catch {
      return { ok: false, code: "undo_failed", message: "Unable to undo the Canvas operation." };
    }
  },
});

type CanvasWriteHost = CanvasMutationHost & {
  commands: { text: Pick<CanvasRuntime["commands"]["text"], "writeRowsAt"> & Partial<Pick<CanvasRuntime["commands"]["text"], "writeRowsAtSession">> };
};

const hasValidWriteTarget = (input: Record<string, unknown>): input is Record<string, unknown> & { at: [number, number]; canvasId?: unknown; pageId?: string } =>
  Object.keys(input).every((key) => ["canvasId", "pageId", "at", "format", "writeMode", "content", "style"].includes(key))
  && Array.isArray(input.at) && input.at.length === 2 && input.at.every(Number.isSafeInteger)
  && (input.pageId === undefined || (typeof input.pageId === "string" && input.pageId.length > 0));

function prepareBrowserWrite(
  material: ReturnType<typeof parseCanvasWriteMaterial>,
  color: string,
  rendering: CanvasToolRendering | undefined,
) {
  if (material.format === "raw") {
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
    let mutation: ReturnType<typeof beginMutation> | undefined;
    try {
      const material = parseCanvasWriteMaterial(input);
      await canvas.ready;
      const snapshot = await canvas.materializeSession(canvasId, input.pageId);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      const state = canvas.getState();
      const session = state.canvasSessions.find(({ id }) => id === canvasId);
      if (session?.migrationPending) return { ok: false, code: "canvas_not_ready", message: "Wait for this Canvas migration to finish before writing." };
      if (session && isSourceBackedCanvasSession(session)) {
        throw new CanvasWriteError("source_backed_canvas", "Edit the source file of this Canvas instead of its projection.");
      }
      const preparation = prepareBrowserWrite(material, state.brushColor, rendering);
      const usedRenderer = preparation instanceof Promise;
      const { rows } = usedRenderer ? await preparation : preparation;
      const latest = usedRenderer ? await canvas.materializeSession(canvasId, input.pageId) : snapshot;
      if (!latest) return { ok: false, code: "canvas_not_ready", message: "The target Canvas content is not ready." };
      const current = canvas.getState();
      const currentSession = current.canvasSessions.find(({ id }) => id === canvasId);
      if (usedRenderer && (!currentSession || currentSession.migrationPending || isSourceBackedCanvasSession(currentSession))) {
        return { ok: false, code: currentSession?.migrationPending ? "canvas_not_ready" : "write_failed",
          message: "The target Canvas changed during rendering." };
      }
      if (usedRenderer && canvasId === state.activeCanvasId && input.pageId === undefined && (current.activeCanvasId !== canvasId || current.slideDeck?.activeSlideId !== state.slideDeck?.activeSlideId)) {
        return { ok: false, code: "write_failed", message: "The active Canvas or Slide changed during rendering; nothing was written. Read the current target again." };
      }
      context?.signal?.throwIfAborted();
      const position = { x: input.at[0], y: input.at[1] };
      const mode = material.writeMode;
      const prepared = prepareCanvasRowsWrite(position, rows, mode);
      const impact = measureCanvasMutationImpact(latest.surface, prepared.patch);
      const useActive = canvasId === state.activeCanvasId && input.pageId === undefined;
      const destination = promoteCanvasMutationTarget(canvas, target, currentSession, prepared.bounds, mutationPageSize(latest));
      mutation = beginMutation(canvas, destination, input.pageId, context);
      const result = captureCanvasAgentMutation(canvas, () => useActive
        ? canvas.commands.text.writeRowsAt(rows, position, mode)
        : canvas.commands.text.writeRowsAtSession?.(destination.id, rows, position, mode, input.pageId));
      if (!useActive && !result) {
        mutation.checkpoint?.cancel();
        return { ok: false, code: "write_failed", message: "Targeted Canvas writes are unavailable on this host." };
      }
      const persisted = await confirmCanvasPersistence(canvas, destination.id);
      const receipt = mutation.checkpoint?.commit();
      const changed = receipt ? receipt.changed : mutationChanged(result, impact);
      const operationId = receipt ? receipt.operationId : changed ? mutation.operationId : undefined;
      return { ...targetOutput(destination), ...(input.pageId ? { pageId: input.pageId } : {}), ...persisted, ...(result ?? { bounds: null, writtenCells: 0, skippedWhitespaceCells: 0 }), ...impactOutput(impact), ...(receipt ? { changed } : {}), ...(operationId ? { operationId } : {}) };
    } catch (error) {
      mutation?.checkpoint?.cancel();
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
      const target = resolveCanvasTarget(canvas, input);
      if ("error" in target) return { ok: false, code: target.error, message: target.error === "canvas_not_found" ? "Canvas not found." : "Open a Canvas first." };
      const canvasId = target.id;
      const snapshot = input.pageId === undefined
        ? await canvas.materializeSession(canvasId)
        : await canvas.materializeSession(canvasId, input.pageId as string);
      if (!snapshot) return { ok: false, code: "canvas_not_ready", message: "The Canvas content is not ready." };
      const theme = rendering.getContext().themeMode;
      const palette = rendering.getArtifactPalette?.() ?? { color: CHARDESK_CONTENT_THEMES[theme].foreground, background: CHARDESK_CONTENT_THEMES[theme].background };
      return await readCanvasSurface(snapshot.surface, request, {
        display: projectWelcomeSurface(snapshot.surface, palette),
        markdownBlocks: snapshot.markdownBlocks,
        origin: canvas.getReadViewportOrigin?.(canvasId, snapshot.pageId),
        target: { ...targetOutput(target), ...(snapshot.pageId ? { pageId: snapshot.pageId } : {}) },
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
