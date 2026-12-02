import {
  EDITOR_PERSISTENCE_VERSION,
  getCanvasSessionDescriptor,
  isSourceBackedCanvasSession,
  withActiveCanvasSnapshot,
  type CanvasSessionDescriptor,
  type CanvasSessionSnapshot,
} from "@/domains/sessions/public";
import { COLOR_PRIMARY_TEXT, DEFAULT_BRUSH_CHAR } from "@/shared/lib/constants";
import { normalizeBrushChar } from "@/shared/utils/characters";
import { DEFAULT_DEMO_GRID } from "./helpers/defaultDemo";
import {
  buildSessionSnapshot,
  DEFAULT_MODE,
  DEFAULT_SESSION_ID,
  DEFAULT_SESSION_NAME,
  getSessionCanvasDocumentId,
  resolveSessionDescriptorRuntime,
} from "./helpers/storeUtils";
import type { EditorState } from "./interfaces";
import type { CanvasDocumentRegistry } from "./CanvasDocumentRegistry";
import {
  materializeSlideDeckContent,
  readSlideDeckDescriptor,
} from "./slideDocumentPages";
import { toSlideDeckDescriptor } from "@/domains/slides/public";

export const createDefaultCanvasSessions = (): CanvasSessionSnapshot[] => [
  {
    id: DEFAULT_SESSION_ID,
    name: DEFAULT_SESSION_NAME,
    mode: DEFAULT_MODE,
    storagePolicy: "ephemeral",
    grid: DEFAULT_DEMO_GRID,
  },
];

export const recoverPersistedEditorState = (
  hydratedState: EditorState,
  activeSnapshot?: CanvasSessionSnapshot
): EditorState => {
  const state = { ...hydratedState };
  state.brushChar = normalizeBrushChar(state.brushChar, DEFAULT_BRUSH_CHAR);
  state.brushColor =
    typeof state.brushColor === "string" ? state.brushColor : COLOR_PRIMARY_TEXT;
  state.brushBackgroundColor =
    typeof state.brushBackgroundColor === "string"
      ? state.brushBackgroundColor
      : state.brushColor;
  state.showGrid = typeof state.showGrid === "boolean" ? state.showGrid : false;
  state.exportShowGrid =
    typeof state.exportShowGrid === "boolean" ? state.exportShowGrid : false;

  const sessions =
    state.canvasSessions.length > 0
      ? state.canvasSessions
      : createDefaultCanvasSessions().map(getCanvasSessionDescriptor);

  const activeCanvasId =
    typeof state.activeCanvasId === "string" &&
    sessions.some((session) => session.id === state.activeCanvasId)
      ? state.activeCanvasId
      : sessions[0].id;
  const activeSession =
    sessions.find((session) => session.id === activeCanvasId) ?? sessions[0];
  const runtime = resolveSessionDescriptorRuntime(
    activeSession,
    state.tool || "select"
  );

  state.canvasSessions = sessions;
  state.activeCanvasId = activeCanvasId;
  state.canvasMode = runtime.nextMode;
  state.slideDeck =
    activeSnapshot?.mode === "slide"
      ? toSlideDeckDescriptor(activeSnapshot.slideDeck)
      : state.canvasMode === "slide"
        ? state.slideDeck
        : null;
  state.tool = runtime.nextTool;
  return state;
};

export const syncHydratedStateToCanvasDocument = (
  documents: CanvasDocumentRegistry,
  hydratedState: EditorState,
  activeSnapshot?: CanvasSessionSnapshot
) => {
  const activeSession = hydratedState.canvasSessions.find(
    (session) => session.id === hydratedState.activeCanvasId
  );
  if (!activeSession) return;
  if (isSourceBackedCanvasSession(activeSession)) {
    documents.activateDocument(activeSession.id, {
      mode: activeSession.mode,
      grid: [],
    }, { replace: true });
    return;
  }
  if (activeSession.mode !== "slide" && activeSession.collaboration) {
    documents.initializeCollaborativeDocument(activeSession.id, {
      mode: activeSession.mode,
      grid: [],
    });
    return;
  }
  if (activeSession.mode === "slide" && activeSnapshot?.mode === "slide") {
    documents.activateDocument(activeSession.id, {
      mode: "slide",
      activePageId: activeSnapshot.slideDeck.activeSlideId,
      pages: activeSnapshot.slideDeck.slides.map((slide) => ({
        id: slide.id,
        name: slide.name,
        size: slide.size,
        kind: "cell-plane",
        grid: slide.grid,
      })),
      grid: [],
    }, { replace: true });
    return;
  }
  documents.activateDocument(
    getSessionCanvasDocumentId(activeSession),
    {
      grid: Array.from(hydratedState.contentSurface.reader.materialize()),
    },
    { replace: true }
  );
};

const materializeSessionSnapshot = (
  documents: CanvasDocumentRegistry,
  session: CanvasSessionDescriptor
): CanvasSessionSnapshot => {
  if (session.mode === "slide") {
    const deck = readSlideDeckDescriptor(documents, session.id);
    if (!deck) {
      throw new Error(`Slide document not loaded: ${session.id}`);
    }
    return {
      ...session,
      slideDeck: materializeSlideDeckContent(documents, session.id, deck),
      grid: [],
    };
  }
  const seed = documents.getDocumentSeed(session.id, session.mode);
  return {
    ...session,
    grid: seed?.grid ?? [],
  };
};

const stripExternallyOwnedSessionContent = (
  session: CanvasSessionSnapshot
): CanvasSessionSnapshot => {
  if (!isSourceBackedCanvasSession(getCanvasSessionDescriptor(session)) &&
      !(session.mode !== "slide" && session.collaboration)) {
    return session;
  }
  return session.mode === "slide"
    ? {
        ...session,
        slideDeck: {
          ...session.slideDeck,
          slides: session.slideDeck.slides.map((slide) => ({
            ...slide,
            grid: [],
          })),
        },
      }
    : { ...session, grid: [] };
};

export const createPersistedEditorSnapshot = (
  state: EditorState,
  documents: CanvasDocumentRegistry
) => {
  const activeSession = state.canvasSessions.find(
    (session) => session.id === state.activeCanvasId
  );
  const activeViewport = activeSession?.viewport ?? { offset: { x: 0, y: 0 }, zoom: 1 };
  const activeIsExternallyOwned = isSourceBackedCanvasSession(activeSession) ||
    (activeSession?.mode !== "slide" && !!activeSession?.collaboration);
  const persistedSessions = withActiveCanvasSnapshot(
    state.canvasSessions.map((session) =>
      materializeSessionSnapshot(documents, session)
    ),
    state.activeCanvasId,
    buildSessionSnapshot(state, documents)
  ).filter((session) => session.storagePolicy !== "ephemeral")
    .map(stripExternallyOwnedSessionContent);
  return {
    schemaVersion: EDITOR_PERSISTENCE_VERSION,
    workspace: {
      offset: activeViewport.offset,
      zoom: activeViewport.zoom,
      canvasMode: state.canvasMode,
      grid: activeIsExternallyOwned
        ? []
        : Array.from(state.contentSurface.reader.materialize()),
    },
    sessions: { items: persistedSessions, activeId: state.activeCanvasId },
    preferences: {
      brushChar: state.brushChar,
      brushColor: state.brushColor,
      ...(state.brushForegroundMode ? { brushForegroundMode: state.brushForegroundMode } : {}),
      brushBackgroundColor: state.brushBackgroundColor,
      showGrid: state.showGrid,
      exportShowGrid: state.exportShowGrid,
    },
  };
};

export const shouldScheduleEditorPersistence = (
  previous: EditorState | null,
  next: EditorState
): boolean =>
  !previous ||
  previous.contentSurface !== next.contentSurface ||
  previous.canvasMode !== next.canvasMode ||
  previous.slideDeck !== next.slideDeck ||
  previous.canvasSessions !== next.canvasSessions ||
  previous.activeCanvasId !== next.activeCanvasId ||
  previous.brushChar !== next.brushChar ||
  previous.brushColor !== next.brushColor ||
  previous.brushForegroundMode !== next.brushForegroundMode ||
  previous.brushBackgroundColor !== next.brushBackgroundColor ||
  previous.showGrid !== next.showGrid ||
  previous.exportShowGrid !== next.exportShowGrid;
