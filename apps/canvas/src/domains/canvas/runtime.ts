import type { CollaborationIntegrityIssue } from "@/domains/collaboration/public";
import type { CanvasSessionSourceParser } from "./state/sessionImportPort";
import type { SelectionCommandFactory } from "./state/selectionCommandPort";
import { CanvasDocumentRegistry } from "./state/CanvasDocumentRegistry";
import {
  createEditorStore,
  type CanvasStore,
  type CanvasStorePersistence,
} from "./state/editorStore";
import { createCanvasFacade } from "./state/canvasCommands";
import { publishRestoredCanvasSession } from "./state/canvasSessionCommands";
import {
  isSourceBackedCanvasSession,
  type CanvasMode,
  type CanvasSessionSnapshot,
} from "@/domains/sessions/public";
import type { SlideDeckSnapshot } from "@/domains/slides/public";
import {
  createGridSurfaceReader,
  type CanvasSurfaceReader,
} from "./cell-plane/model";
import {
  materializeSlideDeckContent,
  readSlideDeckDescriptor,
} from "./state/slideDocumentPages";
import { createDefaultCanvasSessions } from "./state/editorPersistence";
import {
  createBrowserCanvasPersistence,
  type BrowserCanvasPersistence,
  type CanvasPersistenceStatus,
} from "./state/browserPersistence";
import { CanvasViewportRuntime, normalizeCanvasViewport } from "./viewportRuntime";
import type { CanvasState, CanvasStateStore } from "./state/interfaces";
import type { CanvasStateCommitCoordinator } from "./state/CanvasStateCommitCoordinator";
import { GridManager } from "@/shared/utils/grid";
import {
  searchCanvasSurface,
  type CanvasSearchOptions,
  type CanvasSearchResult,
} from "./searchSurface";

const mutableCanvasStores = new WeakMap<object, CanvasStore>();

export const CANVAS_PERSISTENCE_FLUSH_TIMEOUT_MS = 5_000;

export class CanvasPersistenceTimeoutError extends Error {
  readonly code = "persistence_timeout" as const;

  constructor() {
    super("Canvas persistence did not finish before the durability deadline.");
    this.name = "CanvasPersistenceTimeoutError";
  }
}

const withPersistenceTimeout = async <T>(promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new CanvasPersistenceTimeoutError()), CANVAS_PERSISTENCE_FLUSH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const DISABLED_PERSISTENCE_STATUS: CanvasPersistenceStatus = {
  phase: "ready",
  restore: {
    phase: "ready",
    reason: null,
    error: null,
    temporaryDirty: false,
  },
  save: "saved",
  coordination: "coordinator",
  error: null,
};

type CanvasRuntimeOptions = {
  documents?: CanvasDocumentRegistry;
  persistence: CanvasStorePersistence;
  selectionCommands: SelectionCommandFactory;
  parseSessionSource: CanvasSessionSourceParser;
  reportIntegrityIssues?: (issues: CollaborationIntegrityIssue[]) => void;
  initialSessions?: readonly CanvasSessionSnapshot[];
};

export type CanvasSessionMaterialization = {
  document?: import('@chardesk/editor-core/canvasDocumentModel').CanvasDocumentDraft | null;
  id: string;
  name: string;
  mode: CanvasMode;
  pageId?: string;
  version?: string;
  markdownBlocks?: import('@chardesk/editor-core/markdownBlocks').MarkdownBlock[];
  surface: CanvasSurfaceReader;
  slideDeck: SlideDeckSnapshot | null;
};

export class CanvasRuntime {
  readonly documents: CanvasDocumentRegistry;
  readonly store: CanvasStateStore;
  readonly commands;
  readonly queries;
  readonly viewport: CanvasViewportRuntime;
  readonly persistence: BrowserCanvasPersistence | null;
  readonly ready: Promise<void>;
  readonly #disposeStore: () => void;
  readonly #disposeViewportPersistence: () => void;
  readonly #unsubscribeEphemeralPromotion: () => void;
  readonly #commits: CanvasStateCommitCoordinator;
  #disposed = false;

  constructor(options: CanvasRuntimeOptions) {
    if (
      options.persistence &&
      options.persistence.key.trim().length === 0
    ) {
      throw new Error("Canvas persistence requires a non-empty instance key");
    }
    this.documents = options.documents ?? new CanvasDocumentRegistry();
    this.persistence = options.persistence
      ? createBrowserCanvasPersistence({
          legacyStorage: options.persistence.storage,
          legacyKey: options.persistence.key,
        })
      : null;
    const initialSessions = options.initialSessions ?? createDefaultCanvasSessions();
    this.viewport = new CanvasViewportRuntime(
      normalizeCanvasViewport(initialSessions[0]?.viewport)
    );
    const storeInstance = createEditorStore({
      documents: this.documents,
      reportIntegrityIssues: options.reportIntegrityIssues ?? (() => undefined),
      persistence: false,
      initialSessions,
      viewport: this.viewport,
      documentResidency: this.persistence ?? undefined,
    });
    const mutableStore = storeInstance.store;
    mutableCanvasStores.set(this, mutableStore);
    this.store = Object.freeze({
      getState: mutableStore.getState,
      getInitialState: mutableStore.getInitialState,
      subscribe: mutableStore.subscribe,
    });
    this.#commits = storeInstance.commits;
    this.#disposeStore = storeInstance.dispose;
    const facade = createCanvasFacade(
      this.#commits,
      this.documents,
      this.viewport,
      options.selectionCommands,
      options.parseSessionSource,
      this.persistence ?? undefined,
      () => !this.#disposed
    );
    this.commands = facade.commands;
    this.queries = facade.queries;
    this.#unsubscribeEphemeralPromotion = this.documents.subscribeMutations(({ documentId }) => {
      const session = this.#commits.getState().canvasSessions.find(
        (candidate) => candidate.id === documentId
      );
      if (session?.storagePolicy !== "ephemeral") return;
      this.commands.sessions.promoteEphemeral(documentId);
    });
    let restoringViewport = this.persistence !== null;
    this.#disposeViewportPersistence = this.viewport.subscribe(() => {
      if (restoringViewport) return;
      const state = this.#commits.getState();
      this.commands.sessions.saveViewport(
        state.activeCanvasId,
        this.viewport.getSnapshot()
      );
    });
    this.ready = this.persistence
      ? this.persistence.initialize(
          this.documents,
          this.store,
          (restore) => publishRestoredCanvasSession(this.#commits, this.documents, restore),
          initialSessions
        ).then(() => {
          const state = this.store.getState();
          const activeSession = state.canvasSessions.find(
            (session) => session.id === state.activeCanvasId
          );
          this.viewport.resetFallback(
            normalizeCanvasViewport(activeSession?.viewport)
          );
        })
        .finally(() => {
          restoringViewport = false;
        })
      : Promise.resolve();
  }

  getState = (): CanvasState => this.#commits.getState();
  subscribe = (
    listener: (state: CanvasState, previousState: CanvasState) => void
  ) => this.store.subscribe(listener);

  getPersistenceSnapshot = (): CanvasPersistenceStatus =>
    this.persistence?.getSnapshot() ?? DISABLED_PERSISTENCE_STATUS;

  subscribePersistence = (listener: () => void): (() => void) =>
    this.persistence?.subscribe(listener) ?? (() => undefined);

  retryPersistence = () => this.persistence?.retry() ?? Promise.resolve();

  flushDocumentPersistence = (sessionId: string) =>
    this.persistence ? withPersistenceTimeout(this.persistence.flushDocumentVersion(sessionId)) : Promise.resolve(null);

  flushPersistence = async (sessionId?: string) => {
    if (!this.persistence) throw new Error("Canvas persistence is unavailable.");
    await withPersistenceTimeout((async () => {
      if (sessionId) await this.persistence!.flushDocument(sessionId);
      await this.persistence!.retry();
    })());
    const status = this.persistence.getSnapshot();
    if (status.phase !== "ready" || status.save !== "saved") throw new Error(status.error ?? "Canvas has not been durably saved.");
  };

  retryRestore = () => this.persistence?.retryRestore() ?? Promise.resolve(false);

  setRetainedCanvasIds = (ids: readonly string[]) =>
    this.persistence?.setPinnedCanvasIds(ids);

  getProjectionCacheStats = () => this.documents.getProjectionCacheStats();

  setProjectionCacheBudget = (bytes: number) =>
    this.documents.setProjectionCacheBudget(bytes);

  subscribeProjectionCache = (listener: () => void) =>
    this.documents.subscribeProjectionCache(listener);

  search = async (
    sessionId: string,
    query: string,
    options: CanvasSearchOptions = {},
    pageId?: string,
  ): Promise<CanvasSearchResult | null> => {
    await this.ready;
    const resident = this.#resolveResidentSession(sessionId, pageId);
    const session = resident instanceof Promise ? await resident : resident;
    const reader = session && this.documents.getContentReader(session.id, pageId);
    return reader ? searchCanvasSurface(reader, query, options) : null;
  };

  getReadViewportOrigin = (canvasId: string, pageId?: string) => {
    const state = this.getState();
    if (state.activeCanvasId !== canvasId || (pageId !== undefined && state.slideDeck?.activeSlideId !== pageId))
      return undefined;
    const viewport = this.viewport.getBoundSnapshot();
    return viewport && GridManager.screenToGrid(0, 0, viewport.offset.x, viewport.offset.y, viewport.zoom);
  };

  #resolveResidentSession(sessionId: string, pageId?: string) {
    const session = this.store
      .getState()
      .canvasSessions.find((candidate) => candidate.id === sessionId);
    if (!session || (pageId !== undefined && session.mode !== "slide")) return null;
    if (this.documents.getDocument(session.id)) return session;
    return this.persistence?.ensureLoaded({ descriptor: session }).then((loaded) => loaded ? session : null) ?? null;
  }

  materializeSession = async (
    sessionId: string,
    pageId?: string,
  ): Promise<CanvasSessionMaterialization | null> => {
    const resident = this.#resolveResidentSession(sessionId, pageId);
    const session = resident instanceof Promise ? await resident : resident;
    if (!session) return null;

    if (session.mode === "slide") {
      const descriptor = readSlideDeckDescriptor(this.documents, session.id);
      if (!descriptor) return null;
      const slideDeck = materializeSlideDeckContent(
        this.documents,
        session.id,
        descriptor
      );
      const selectedPageId = pageId ?? slideDeck.activeSlideId;
      const activeSlide = slideDeck.slides.find(
        (slide) => slide.id === selectedPageId
      );
      if (!activeSlide) return null;
      return {
        id: session.id,
        version: this.documents.getContentVersion(session.id),
        name: session.name,
        mode: session.mode,
        pageId: activeSlide.id,
        surface: createGridSurfaceReader(new Map(activeSlide?.grid ?? [])),
        markdownBlocks: this.documents.getMarkdownBlocksAt({ documentId: session.id, pageId: activeSlide.id }),
        slideDeck,
      };
    }

    if (isSourceBackedCanvasSession(session) && session.mode === "freeform") {
      const surface = this.documents.getContentReader(session.id);
      if (!surface) return null;
      return {
        id: session.id,
        version: this.documents.getContentVersion(session.id),
        name: session.name,
        mode: session.mode,
        surface,
        document: this.documents.getDerivedDocument(session.id),
        slideDeck: null,
      };
    }

    const address = this.documents.getDocumentAddress(session.id);
    if (!address) return null;
    const document = this.documents.getDocumentDraft(session.id);
    const grid = document?.pages.find(({ id }) => id === address.pageId)?.grid
      ?? this.documents.getDocumentSeed(session.id, session.mode)?.grid;
    if (!grid) return null;
    return {
      id: session.id,
      version: this.documents.getContentVersion(session.id),
      name: session.name,
      mode: session.mode,
      surface: createGridSurfaceReader(new Map(grid)),
      markdownBlocks: this.documents.getMarkdownBlocksAt(address),
      document,
      slideDeck: null,
    };
  };

  dispose = () => {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeViewportPersistence();
    this.#unsubscribeEphemeralPromotion();
    this.#disposeStore();
    this.viewport.dispose();
    this.persistence?.dispose();
    this.documents.dispose();
  };
}

export const getMutableCanvasStoreForTesting = (runtime: CanvasRuntime) => {
  const store = mutableCanvasStores.get(runtime);
  if (!store) throw new Error("Canvas runtime Store is unavailable");
  return store;
};

export const createCanvasRuntime = (options: CanvasRuntimeOptions) =>
  new CanvasRuntime(options);
