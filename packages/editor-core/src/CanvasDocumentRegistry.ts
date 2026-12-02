import * as Y from 'yjs';
import { SynchronousCommitBoundary } from './commitBoundary.js';
import {
  CanvasContentVersions,
  CanvasVersionConflict,
  type CanvasContentChange,
} from './contentVersion.js';
import type { CollaborationIntegrityIssue } from './contracts.js';
import type { GridCell } from '@chardesk/cell-plane/types';
import type { Point } from '@chardesk/cell-plane/types';
import {
  getCanvasAnchorBranchIds,
  moveCanvasAnchor,
  orderCanvasAnchors,
  removeCanvasAnchorsPromotingChildren,
  readCanvasAnchor,
  readCanvasAnchorLabel,
  type CanvasAnchor,
  type CanvasAnchorChange,
  type CanvasAnchorSeed,
} from './canvasAnchorModel.js';
import {
  CellPlaneIndex,
  CanvasProjectionCacheBudget,
  cellPlanePatchToOperation,
  gridChangesToCellPlaneOperation,
  gridEntriesToCellPlaneOperation,
  isEncodedCellPlaneOperation,
  isCellPlaneOperation,
  toLegacyCellPlaneOperation,
  type CellPlaneOperation,
  type CanvasSurfaceReader,
} from '@chardesk/cell-plane';
import { areJsonValuesEqual } from './equality.js';
import { GridManager } from '@chardesk/cell-plane/grid';
import type { CanvasMode } from './contracts.js';
import {
  createCanvasYPage,
  getCanvasDocumentRoot,
  getDefaultCanvasPageId,
  readCanvasPageOrder,
  readCanvasYPage,
  writeCanvasDocumentMetadata,
  type CanvasDocumentAddress,
  type CanvasDocumentDraft,
  type CanvasPageDescriptor,
  type CanvasPageDraft,
  type CanvasYDocumentRoot,
  type CanvasYPage,
} from './canvasDocumentModel.js';
import { CanvasHistoryJournal } from './CanvasHistoryJournal.js';
import { CanvasMutationPerformance } from './CanvasMutationPerformance.js';
import type { CanvasMutationEnvelope } from './canvasMutationEnvelope.js';

import { containsMarkdownBounds, intersectsMarkdownBounds, liveMarkdownBlocks, makeMarkdownBlock, markdownBlockProof,
  readMarkdownBlock, type CanvasContentPatch, type MarkdownBlock, type MarkdownBlockChange } from './markdownBlocks.js';

export type CanvasHistoryMode = 'save' | 'merge' | 'none' | 'reset';
export type CanvasHistoryCommitReceipt = Readonly<{
  changed: boolean;
  operationId?: string;
}>;
export type CanvasHistoryCheckpoint = {
  commit: () => CanvasHistoryCommitReceipt;
  cancel: () => void;
};

type CanvasMutationListener = (
  envelope: CanvasMutationEnvelope,
  inverse?: CellPlaneOperation | null
) => void;

const LOCAL_ORIGIN = Symbol('canvas-local-origin');
const HISTORY_IGNORED_ORIGIN = Symbol('canvas-history-ignored');
const MAX_RESIDENT_PAGE_INDEXES = 4;

export type CanvasDocumentSeed = {
  grid: [string, GridCell][];
  mode?: CanvasMode;
  activePageId?: string;
  pages?: CanvasPageDraft[];
};

type CanvasCollaborationPreparation = {
  mode: 'freeform';
  documentVersion: number;
  roomId: string;
  sharedDocumentId: string;
};

type CanvasCollaborationBinding = CanvasCollaborationPreparation & {
  pageId: string;
};

type CanvasDocumentLifecycle = {
  onCreate: (id: string, doc: Y.Doc) => void;
  onDelete: (id: string) => void;
};

type CanvasPageRuntime = CanvasYPage & {
  cellPlaneIndex: CellPlaneIndex | null;
  undoManager: Y.UndoManager;
  dispose: () => void;
};

type CanvasYDocument = {
  id: string;
  doc: Y.Doc;
  root: CanvasYDocumentRoot;
  pages: Map<string, CanvasPageRuntime>;
  activePageId: string;
  operations: Y.Array<CellPlaneOperation>;
  cellPlaneIndex: CellPlaneIndex;
  meta: Y.Map<unknown>;
  integrityIssues: Map<string, CollaborationIntegrityIssue>;
  undoManager: Y.UndoManager;
  operationFormat: 'encoded' | 'legacy';
  collaboration: CanvasCollaborationBinding | null;
  repairingCollaborationPage: boolean;
};

type CanvasDocumentTransaction = {
  address: CanvasDocumentAddress;
  contentChanged: boolean;
  pagesChanged: boolean;
  anchorsChanged: boolean;
};

type CanvasGridWriter = {
  get: (key: string) => GridCell | undefined;
  set: (key: string, value: GridCell) => void;
  delete: (key: string) => void;
  clear: () => void;
};

const createProxy = <T extends object>(resolve: () => T): T =>
  new Proxy({} as T, {
    get: (_target, property) => {
      const value = resolve();
      const member = Reflect.get(value, property, value);
      return typeof member === 'function' ? member.bind(value) : member;
    },
  });

const normalizeHistoryMode = (history: CanvasHistoryMode | boolean = 'save'): CanvasHistoryMode => {
  if (history === true) return 'save';
  if (history === false) return 'merge';
  return history;
};

export class CanvasDocumentRegistry {
  readonly #contentCommits = new SynchronousCommitBoundary();
  readonly #contentVersions = new CanvasContentVersions(this.#contentCommits.deferUntilCommitted);
  readonly #pendingMutations: Array<
    [CanvasMutationEnvelope, CellPlaneOperation | null | undefined]
  > = [];
  readonly #documents = new Map<string, CanvasYDocument>();
  readonly #derivedSurfaces = new Map<string, CanvasSurfaceReader>();
  readonly #derivedDocuments = new Map<string, CanvasDocumentDraft>();
  readonly #activeListeners = new Set<(next: CanvasYDocument, previous: CanvasYDocument) => void>();
  readonly #historyListeners = new Set<
    (availability: { canUndo: boolean; canRedo: boolean }) => void
  >();
  readonly #mutationListeners = new Set<CanvasMutationListener>();
  #active: CanvasYDocument;
  #lifecycle: CanvasDocumentLifecycle | null = null;
  #operationSequence = 0;
  #historyReplayDepth = 0;
  readonly #historyJournal: CanvasHistoryJournal;
  readonly #recentPageIndexes: Array<{ documentId: string; pageId: string }> = [];
  readonly #projectionCacheBudget = new CanvasProjectionCacheBudget();
  readonly #mutationPerformance = new CanvasMutationPerformance();
  #disposed = false;

  readonly yCellPlaneOperations: Y.Array<CellPlaneOperation>;

  private readonly migrateDocument?: (doc: Y.Doc, id: string) => void;
  constructor(initialId = 'canvas-initial', migrateDocument?: (doc: Y.Doc, id: string) => void) {
    this.migrateDocument = migrateDocument;
    this.#historyJournal = new CanvasHistoryJournal({
      apply: (envelope) => this.#applyMutationEnvelope(envelope),
    });
    this.#active = this.#createDocument(initialId);
    this.#documents.set(initialId, this.#active);
    this.yCellPlaneOperations = createProxy(() => this.#active.operations);
  }

  getHistoryVersion = () =>
    this.#historyJournal.getVersion(this.#historyKey(this.getActiveAddress()));
  getHistoryVersionAt = (address: CanvasDocumentAddress) =>
    this.#historyJournal.getVersion(this.#historyKey(address));
  finishHistoryCaptureAt = (address: CanvasDocumentAddress) => {
    this.#documents.get(address.documentId)?.pages.get(address.pageId)?.undoManager.stopCapturing();
    this.#historyJournal.finishCapture(this.#historyKey(address));
  };

  getHistoryAvailability = () => ({
    ...this.#historyJournal.getAvailability(this.#historyKey(this.getActiveAddress())),
  });

  subscribeHistoryAvailability = (
    listener: (availability: { canUndo: boolean; canRedo: boolean }) => void
  ) => {
    this.#historyListeners.add(listener);
    return () => this.#historyListeners.delete(listener);
  };

  subscribeMutations = (listener: CanvasMutationListener) => {
    this.#mutationListeners.add(listener);
    return () => this.#mutationListeners.delete(listener);
  };

  getContentVersion = (documentId = this.#active.id) => {
    const document = this.#documents.get(documentId);
    if (!document) throw new Error(`Canvas document not found: ${documentId}`);
    return this.#contentVersions.get(document.doc);
  };

  getPersistenceLineage = (documentId = this.#active.id) => {
    const document = this.#documents.get(documentId);
    if (!document) throw new Error(`Canvas document not found: ${documentId}`);
    return JSON.stringify([
      this.#contentVersions.lineage(document.doc),
      this.getPageDescriptors(documentId).map((page) =>
        [page.id, this.#historyJournal.getGeneration(this.#historyKey({ documentId, pageId: page.id }))]),
    ]);
  };

  subscribeContent = (listener: (change: CanvasContentChange) => void) =>
    this.#contentVersions.subscribe(listener);

  restoreContentVersion = (documentId: string, version: string) => {
    const doc = this.getCollaborationDocument(documentId);
    if (!doc) throw new Error(`Canvas document not found: ${documentId}`);
    this.#contentVersions.restore(doc, version);
  };

  assertContentVersion = (documentId: string, baseVersion: string) => {
    const currentVersion = this.getContentVersion(documentId);
    if (currentVersion !== baseVersion)
      throw new CanvasVersionConflict(documentId, baseVersion, currentVersion);
  };

  commitContentPatchAt = (
    address: CanvasDocumentAddress,
    patch: CanvasContentPatch,
    options: { baseVersion: string; operationId?: string }
  ) =>
    this.#contentCommits.run(() => {
      this.assertContentVersion(address.documentId, options.baseVersion);
      const checkpoint = this.beginHistoryCheckpoint(
        options.operationId,
        address.documentId,
        address.pageId
      );
      try {
        this.applyCellPlanePatchAt(address, patch);
        const receipt = checkpoint.commit();
        return { ...receipt, version: this.getContentVersion(address.documentId) };
      } catch (error) {
        checkpoint.cancel();
        throw error;
      }
    });

  captureContentAt = (address: CanvasDocumentAddress) => {
    const document = this.#documents.get(address.documentId);
    const page = document ? readCanvasYPage(document.root, address.pageId) : null;
    if (!document || !page) throw new Error(`Canvas page not found: ${address.pageId}`);
    const version = this.getContentVersion(address.documentId);
    const index = new CellPlaneIndex(structuredClone(page.operations.toArray()));
    return { version, reader: index as CanvasSurfaceReader, markdownBlocks: liveMarkdownBlocks(page.markdownBlocks.values(), index), dispose: () => index.dispose() };
  };

  forkContentDocument = (documentId: string) => {
    const source = this.#documents.get(documentId);
    if (!source) throw new Error(`Canvas document not found: ${documentId}`);
    const version = this.getContentVersion(documentId);
    const documents = new CanvasDocumentRegistry(documentId);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(source.doc));
      documents.adoptDocument(documentId, doc);
      for (const page of this.getPageDescriptors(documentId)) {
        const key = this.#historyKey({ documentId, pageId: page.id });
        this.#historyJournal.copyHistoryTo(documents.#historyJournal, key);
      }
      return { version, documents };
    } catch (error) {
      documents.dispose();
      doc.destroy();
      throw error;
    }
  };

  getActiveDocumentId = () => this.#active.id;
  getActiveAddress = (): CanvasDocumentAddress => ({
    documentId: this.#active.id,
    pageId: this.#active.activePageId,
  });
  getActivePageId = () => this.#active.activePageId;
  getAnchorsAt = (address: CanvasDocumentAddress): CanvasAnchor[] => {
    const document = this.#documents.get(address.documentId);
    const page = document?.pages.get(address.pageId);
    if (!document || !page) return [];
    const anchors: CanvasAnchor[] = [];
    const known = new Set<string>();
    page.anchors.forEach((value, id) => {
      const issueKey = `${address.pageId}:canvas-anchors:${id}`;
      const anchor = readCanvasAnchor(value);
      if (!anchor || anchor.id !== id) {
        document.integrityIssues.set(issueKey, {
          channel: 'canvas-anchors',
          key: id,
          pageId: address.pageId,
          reason: 'Invalid Canvas anchor',
        });
      } else {
        document.integrityIssues.delete(issueKey);
        anchors.push(anchor);
      }
      known.add(issueKey);
    });
    for (const key of document.integrityIssues.keys()) {
      if (key.startsWith(`${address.pageId}:canvas-anchors:`) && !known.has(key)) {
        document.integrityIssues.delete(key);
      }
    }
    return orderCanvasAnchors(anchors);
  };

  addAnchorAt = (address: CanvasDocumentAddress, point: Point, name?: string) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(address.documentId);
      const page = document?.pages.get(address.pageId);
      if (!document || !page) return null;
      const reader = this.#ensurePageIndex(document, page);
      const label =
        name === undefined
          ? readCanvasAnchorLabel({ get: (at) => reader.getCell(at) }, point)
          : name.trim();
      if (!label || !reader.getCell(point)?.char.trim()) return null;
      const anchors = this.getAnchorsAt(address);
      const existing = anchors.find(
        (anchor) => !anchor.detached && anchor.point.x === point.x && anchor.point.y === point.y
      );
      if (existing) return existing;
      const anchor: CanvasAnchor = {
        id: `${document.doc.clientID}:${this.#operationSequence++}`,
        point: { ...point },
        label,
        order: (anchors.at(-1)?.order ?? -1) + 1,
        parentId: null,
        detached: false,
      };
      this.#commitAnchorChanges(address, [{ id: anchor.id, value: anchor }]);
      return anchor;
    });

  removeAnchorAt = (address: CanvasDocumentAddress, id: string) =>
    this.#contentCommits.run(() => {
      const ids = getCanvasAnchorBranchIds(this.getAnchorsAt(address), id);
      if (ids.length === 0) return false;
      this.#commitAnchorChanges(
        address,
        ids.map((anchorId) => ({ id: anchorId, value: null }))
      );
      return true;
    });

  renameAnchorAt = (address: CanvasDocumentAddress, id: string, name: string) =>
    this.#contentCommits.run(() => {
      const anchor = this.getAnchorsAt(address).find((item) => item.id === id);
      const label = name.trim();
      if (!anchor || !label) return false;
      if (anchor.label === label) return true;
      this.#commitAnchorChanges(address, [{ id, value: { ...anchor, label } }]);
      return true;
    });

  reattachAnchorAt = (address: CanvasDocumentAddress, id: string, point: Point) => {
    const anchor = this.getAnchorsAt(address).find((item) => item.id === id);
    const document = this.#documents.get(address.documentId);
    const page = document?.pages.get(address.pageId);
    if (!anchor || !document || !page) return false;
    const reader = this.#ensurePageIndex(document, page);
    if (!reader.getCell(point)?.char.trim()) return false;
    this.#commitAnchorChanges(address, [
      {
        id,
        value: { ...anchor, point: { ...point }, detached: false },
      },
    ]);
    return true;
  };

  moveAnchorAt = (
    address: CanvasDocumentAddress,
    id: string,
    parentId: string | null,
    siblingIndex: number
  ) =>
    this.#contentCommits.run(() => {
      const current = this.getAnchorsAt(address);
      const moved = moveCanvasAnchor(current, id, parentId, siblingIndex);
      if (!moved) return false;
      const byId = new Map(current.map((anchor) => [anchor.id, anchor]));
      const changes = moved.flatMap((anchor) => {
        const previous = byId.get(anchor.id)!;
        return previous.order === anchor.order && previous.parentId === anchor.parentId
          ? []
          : [{ id: anchor.id, value: anchor }];
      });
      if (changes.length > 0) this.#commitAnchorChanges(address, changes);
      return true;
    });
  getDocumentAddress = (documentId: string, pageId?: string): CanvasDocumentAddress | null => {
    const document = this.#documents.get(documentId);
    const resolvedPageId = pageId ?? document?.activePageId;
    return document && resolvedPageId && document.pages.has(resolvedPageId)
      ? { documentId, pageId: resolvedPageId }
      : null;
  };
  getDocument = (id: string) => this.#documents.get(id) ?? null;
  getDocumentIds = () => Array.from(this.#documents.keys());
  getCollaborationDocument = (id: string) => this.#documents.get(id)?.doc ?? null;
  getProjectionCacheStats = () => this.#projectionCacheBudget.getStats();
  setProjectionCacheBudget = (bytes: number) => this.#projectionCacheBudget.setByteBudget(bytes);
  subscribeProjectionCache = (listener: () => void) =>
    this.#projectionCacheBudget.subscribe(listener);
  setMutationPerformanceEnabled = (enabled: boolean) =>
    this.#mutationPerformance.setEnabled(enabled);
  resetMutationPerformance = () => this.#mutationPerformance.reset();
  getMutationPerformanceStats = () => this.#mutationPerformance.getStats();
  getMemoryStats = () => {
    let yjsStructs = 0;
    let pages = 0;
    let operations = 0;
    let encodedOperations = 0;
    let encodedPayloadBytes = 0;
    let legacyOperations = 0;
    let indexDirectoryChunks = 0;
    let indexDirectoryRowReferences = 0;
    let indexResidentBytes = 0;
    let indexCachedChunks = 0;
    let indexCachedCells = 0;
    let indexPreparedTextEntries = 0;
    let indexPreparedTextBytes = 0;
    let residentPageIndexes = 0;
    this.#documents.forEach((document) => {
      document.doc.store.clients.forEach((structs) => {
        yjsStructs += structs.length;
      });
      document.pages.forEach((page) => {
        pages += 1;
        page.operations.forEach((operation) => {
          operations += 1;
          if (isEncodedCellPlaneOperation(operation)) {
            encodedOperations += 1;
            encodedPayloadBytes += operation.payload.byteLength;
          } else legacyOperations += 1;
        });
        const stats = page.cellPlaneIndex?.getStats();
        if (!stats) return;
        residentPageIndexes += 1;
        indexDirectoryChunks += stats.directoryChunks;
        indexDirectoryRowReferences += stats.directoryRowReferences;
        indexResidentBytes += stats.residentBytes;
        indexCachedChunks += stats.cachedChunks;
        indexCachedCells += stats.cachedCells;
        indexPreparedTextEntries += stats.preparedTextEntries;
        indexPreparedTextBytes += stats.preparedTextBytes;
      });
    });
    let derivedSurfaceCount = 0;
    let derivedResidentChunks = 0;
    let derivedResidentBytes = 0;
    this.#derivedSurfaces.forEach((surface) => {
      if (!('getStats' in surface) || typeof surface.getStats !== 'function') return;
      const stats = surface.getStats() as Record<string, number>;
      if (typeof stats.residentBytes !== 'number') return;
      derivedSurfaceCount += 1;
      derivedResidentChunks += stats.residentChunks ?? 0;
      derivedResidentBytes += stats.residentBytes;
    });
    const projectionCache = this.#projectionCacheBudget.getStats();
    const history = this.#historyJournal.getStats();
    const attributedProjectionCacheEntries = indexCachedChunks + indexPreparedTextEntries;
    const attributedProjectionCacheBytes = indexResidentBytes + indexPreparedTextBytes;
    return {
      documents: this.#documents.size,
      pages,
      yjsStructs,
      operations,
      encodedOperations,
      encodedPayloadBytes,
      legacyOperations,
      indexDirectoryChunks,
      indexDirectoryRowReferences,
      indexResidentBytes,
      indexCachedChunks,
      indexCachedCells,
      indexPreparedTextEntries,
      indexPreparedTextBytes,
      residentPageIndexes,
      derivedSurfaceCount,
      derivedResidentChunks,
      derivedResidentBytes,
      estimatedProjectionBytes: indexResidentBytes + indexPreparedTextBytes + derivedResidentBytes,
      historyDocuments: history.documents,
      historyGroups: history.groups,
      historyActions: history.actions,
      historyBytes: history.bytes,
      projectionCacheBudgetBytes: projectionCache.bytes,
      projectionCacheBudgetLimit: projectionCache.byteBudget,
      projectionCacheEntries: projectionCache.entries,
      projectionCacheEvictions: projectionCache.evictions,
      attributedProjectionCacheEntries,
      attributedProjectionCacheBytes,
      unattributedProjectionCacheEntries: Math.max(
        0,
        projectionCache.entries - attributedProjectionCacheEntries
      ),
      unattributedProjectionCacheBytes: Math.max(
        0,
        projectionCache.bytes - attributedProjectionCacheBytes
      ),
    };
  };
  getActiveCellCount = () => {
    const derived = this.#derivedSurfaces.get(this.#active.id);
    return derived
      ? derived.materialize().size
      : this.#ensurePageIndex(
          this.#active,
          this.#active.pages.get(this.#active.activePageId)!
        ).countCells();
  };
  getContentReader(): CanvasSurfaceReader;
  getContentReader(id: string, pageId?: string): CanvasSurfaceReader | null;
  getContentReader(id?: string, pageId?: string): CanvasSurfaceReader | null {
    if (!id) {
      return this.#derivedSurfaces.get(this.#active.id) ?? this.#active.cellPlaneIndex;
    }
    const derived = this.#derivedSurfaces.get(id);
    if (derived && !pageId) return derived;
    const document = this.#documents.get(id);
    if (!document) return null;
    if (!pageId) {
      const activePage = document.pages.get(document.activePageId);
      return activePage ? this.#ensurePageIndex(document, activePage) : null;
    }
    const page = document.pages.get(pageId);
    return page ? this.#ensurePageIndex(document, page) : null;
  }

  setDerivedSurface = (
    id: string,
    surface: CanvasSurfaceReader,
    document?: CanvasDocumentDraft
  ) => {
    if (!this.#documents.has(id)) {
      throw new Error(`Canvas document not found for derived surface: ${id}`);
    }
    this.#derivedSurfaces.set(id, surface);
    if (document) this.#derivedDocuments.set(id, document);
    else this.#derivedDocuments.delete(id);
  };

  getDerivedDocument = (id: string) => this.#derivedDocuments.get(id) ?? null;
  clearDerivedSurface = (id: string) => {
    this.#derivedDocuments.delete(id);
    return this.#derivedSurfaces.delete(id);
  };

  getPageDescriptors = (documentId = this.#active.id): CanvasPageDescriptor[] => {
    const document = this.#documents.get(documentId);
    if (!document) return [];
    return readCanvasPageOrder(document.root).flatMap((pageId) => {
      const page = document.pages.get(pageId);
      return page ? [page.descriptor] : [];
    });
  };
  getPageDescriptor = (documentId: string, pageId: string) =>
    this.#documents.get(documentId)?.pages.get(pageId)?.descriptor ?? null;

  getMarkdownBlocksAt = (address: CanvasDocumentAddress): MarkdownBlock[] => {
    const document = this.#documents.get(address.documentId);
    const page = document?.pages.get(address.pageId);
    return document && page?.markdownBlocks.size
      ? liveMarkdownBlocks(page.markdownBlocks.values(), this.#ensurePageIndex(document, page)) : [];
  };

  getDocumentDraft = (documentId = this.#active.id): CanvasDocumentDraft | null => {
    const document = this.#documents.get(documentId);
    if (!document) return null;
    const mode = document.root.meta.get('mode');
    if (mode !== 'freeform' && mode !== 'slide') {
      return null;
    }
    return {
      id: document.id,
      mode,
      activePageId: document.activePageId,
      pages: readCanvasPageOrder(document.root).flatMap((pageId) => {
        const page = document.pages.get(pageId);
        if (!page) return [];
        return [
          {
            ...page.descriptor,
            grid: Array.from(this.#ensurePageIndex(document, page).materialize()),
            anchors: this.getAnchorsAt({ documentId, pageId }),
            ...(page.markdownBlocks.size ? { markdownBlocks: this.getMarkdownBlocksAt({ documentId, pageId }) } : {}),
          },
        ];
      }),
    };
  };

  activatePage = (documentId: string, pageId: string) => {
    const document = this.#documents.get(documentId);
    const page = document?.pages.get(pageId);
    if (!document || !page) return false;
    if (document.root.meta.get('activePageId') !== pageId) {
      document.doc.transact(() => {
        document.root.meta.set('activePageId', pageId);
      }, HISTORY_IGNORED_ORIGIN);
    }
    const previous = this.#active;
    this.#active = document;
    this.#setActivePage(document, pageId);
    if (document !== previous) {
      this.#activeListeners.forEach((listener) => listener(document, previous));
    }
    this.#emitHistory();
    return true;
  };

  configureDocumentLifecycle = (lifecycle: CanvasDocumentLifecycle | null) => {
    this.#lifecycle = lifecycle;
  };

  adoptDocument = (id: string, doc: Y.Doc) => {
    this.#assertActive();
    const previous = this.#documents.get(id);
    const wasActive = previous === this.#active;
    const next = this.#createDocument(id, undefined, doc, false);
    this.#documents.set(id, next);
    if (wasActive) {
      this.#active = next;
      this.#activeListeners.forEach((listener) => listener(next, previous));
    }
    if (previous) {
      previous.pages.forEach((page) => page.dispose());
      previous.doc.destroy();
    }
    this.#emitHistory();
    return next;
  };

  getDocumentSeed = (
    id: string,
    mode: CanvasMode = 'freeform',
    pageId?: string
  ): CanvasDocumentSeed | null => {
    const document = this.#documents.get(id);
    if (!document) return null;
    const page = document.pages.get(pageId ?? document.activePageId);
    if (!page) return null;
    const grid = Array.from(this.#ensurePageIndex(document, page).materialize().entries());
    return {
      grid,
      mode,
      activePageId: page.descriptor.id,
      pages: [
        {
          ...page.descriptor,
          grid,
          anchors: this.getAnchorsAt({ documentId: id, pageId: page.descriptor.id }),
          ...(page.markdownBlocks.size ? { markdownBlocks: this.getMarkdownBlocksAt({ documentId: id, pageId: page.descriptor.id }) } : {}),
        },
      ],
    };
  };

  setIntegrityIssue = (
    channel: CollaborationIntegrityIssue['channel'],
    key: string,
    issue: CollaborationIntegrityIssue | null
  ) => {
    const pageId = issue?.pageId ?? this.#active.activePageId;
    const issueKey = `${pageId}:${channel}:${key}`;
    if (issue) {
      this.#active.integrityIssues.set(issueKey, {
        ...issue,
        pageId,
      });
    } else this.#active.integrityIssues.delete(issueKey);
  };

  getIntegrityIssues = () => Array.from(this.#active.integrityIssues.values());

  registerDocument = (id: string, seed: CanvasDocumentSeed, options?: { replace?: boolean }) => {
    this.#assertActive();
    let next = this.#documents.get(id);
    if (!next) {
      next = this.#createDocument(id, seed);
      this.#documents.set(id, next);
    } else if (options?.replace) {
      this.#replaceDocument(next, seed);
    }
    const requestedPageId = seed.activePageId;
    if (requestedPageId && next.pages.has(requestedPageId)) {
      this.#setActivePage(next, requestedPageId);
    }
    return next;
  };

  activateDocument = (id: string, seed: CanvasDocumentSeed, options?: { replace?: boolean }) => {
    const previous = this.#active;
    const next = this.registerDocument(id, seed, options);
    this.#active = next;
    if (next !== previous) {
      this.#activeListeners.forEach((listener) => listener(next!, previous));
    }
    this.#emitHistory();
    return next;
  };

  ensurePage = (documentId: string, draft: CanvasPageDraft, options?: { activate?: boolean }) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(documentId);
      if (!document) return false;
      if (!document.pages.has(draft.id)) {
        document.doc.transact(() => {
          createCanvasYPage(
            document.root,
            draft,
            `bootstrap:${documentId}:${draft.id}:${this.#operationSequence++}`
          );
        }, HISTORY_IGNORED_ORIGIN);
        this.#syncDocumentPages(document);
        this.#emitMutation({ kind: 'page-upsert', documentId, page: draft });
      }
      return options?.activate ? this.activatePage(documentId, draft.id) : true;
    });

  removePage = (documentId: string, pageId: string) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(documentId);
      if (!document || document.pages.size <= 1 || !document.pages.has(pageId)) {
        return false;
      }
      const previousOrder = readCanvasPageOrder(document.root);
      document.doc.transact(() => {
        readCanvasYPage(document.root, pageId)?.anchors.clear();
        readCanvasYPage(document.root, pageId)?.markdownBlocks.clear();
        document.root.pages.delete(pageId);
        const index = document.root.pageOrder.toArray().indexOf(pageId);
        if (index >= 0) document.root.pageOrder.delete(index, 1);
      }, HISTORY_IGNORED_ORIGIN);
      this.#syncDocumentPages(document);
      if (document.activePageId === pageId) {
        const previousIndex = previousOrder.indexOf(pageId);
        const nextOrder = readCanvasPageOrder(document.root);
        const nextId = nextOrder[Math.min(previousIndex, nextOrder.length - 1)];
        if (nextId) this.#setActivePage(document, nextId);
      }
      this.#emitMutation({ kind: 'page-delete', documentId, pageId });
      return true;
    });

  updatePage = (
    documentId: string,
    pageId: string,
    patch: Pick<Partial<CanvasPageDescriptor>, 'name' | 'size'>
  ) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(documentId);
      const page = document?.pages.get(pageId);
      if (!document || !page) return false;
      document.doc.transact(() => {
        document.root.pages.set(pageId, {
          ...page.descriptor,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.size ? { size: patch.size } : {}),
        });
      }, HISTORY_IGNORED_ORIGIN);
      this.#syncDocumentPages(document);
      this.#emitMutation({
        kind: 'page-metadata',
        documentId,
        page: document.pages.get(pageId)?.descriptor ?? page.descriptor,
      });
      return true;
    });

  reorderPages = (documentId: string, pageIds: string[]) => {
    const document = this.#documents.get(documentId);
    if (!document) return false;
    const current = readCanvasPageOrder(document.root);
    if (current.length !== pageIds.length || current.some((id) => !pageIds.includes(id)))
      return false;
    document.doc.transact(() => {
      document.root.pageOrder.delete(0, document.root.pageOrder.length);
      document.root.pageOrder.push(pageIds);
    }, HISTORY_IGNORED_ORIGIN);
    this.#emitMutation({
      kind: 'page-order',
      documentId,
      pageIds,
      activePageId: document.activePageId,
      mode: this.#readDocumentMode(document),
    });
    return true;
  };

  initializeCollaborativeDocument = (id: string, seed: CanvasDocumentSeed = { grid: [] }) => {
    const previous = this.#active;
    const existing = this.#documents.get(id);
    if (existing) this.#clearDocumentHistory(existing);
    existing?.pages.forEach((page) => page.dispose());
    existing?.doc.destroy();
    const next = this.#createDocument(id, seed);
    this.#documents.set(id, next);
    this.#active = next;
    this.#activeListeners.forEach((listener) => listener(next, previous));
    this.#emitHistory();
    return next;
  };

  prepareDocumentForCollaboration = (id: string, preparation: CanvasCollaborationPreparation) => {
    const document = this.#documents.get(id);
    if (!document) return false;
    const { mode, documentVersion, roomId, sharedDocumentId } = preparation;
    const sharedPageId = getDefaultCanvasPageId(sharedDocumentId);
    document.collaboration = { ...preparation, pageId: sharedPageId };
    const activePage =
      document.pages.get(sharedPageId) ?? document.pages.get(document.activePageId);

    const sharedPage: CanvasPageDraft = !activePage
      ? {
          id: sharedPageId,
          kind: 'cell-plane',
        }
      : activePage.descriptor.id === sharedPageId
        ? activePage.descriptor
        : {
            ...activePage.descriptor,
            id: sharedPageId,
            grid: Array.from(this.#ensurePageIndex(document, activePage).materialize()),
            anchors: this.getAnchorsAt({ documentId: id, pageId: activePage.descriptor.id }),
            markdownBlocks: this.getMarkdownBlocksAt({ documentId: id, pageId: activePage.descriptor.id }),
          };

    document.doc.transact(() => {
      if (
        activePage?.descriptor.id !== sharedPageId ||
        readCanvasPageOrder(document.root).length !== 1
      ) {
        for (const pageId of readCanvasPageOrder(document.root)) {
          readCanvasYPage(document.root, pageId)?.anchors.clear();
          readCanvasYPage(document.root, pageId)?.markdownBlocks.clear();
        }
        document.root.pages.clear();
        document.root.pageOrder.delete(0, document.root.pageOrder.length);
        createCanvasYPage(
          document.root,
          sharedPage,
          `collaboration:v${documentVersion}:${sharedDocumentId}:${sharedPageId}:${this.#operationSequence++}`
        );
      }
      const page = readCanvasYPage(document.root, sharedPageId);
      if (!page) {
        throw new Error(`Failed to prepare collaboration page: ${sharedPageId}`);
      }
      writeCanvasDocumentMetadata(document.root, sharedDocumentId, mode, sharedPageId);
      document.root.meta.set('documentVersion', documentVersion);
      document.root.meta.set('roomId', roomId);
      document.root.meta.delete('lastMigration');
    }, HISTORY_IGNORED_ORIGIN);
    this.#syncDocumentPages(document);
    document.operationFormat = 'encoded';
    document.undoManager.clear();
    this.#clearDocumentHistory(document);
    return true;
  };

  clearDocumentCollaboration = (id: string) => {
    const document = this.#documents.get(id);
    if (!document) return false;
    document.collaboration = null;
    return true;
  };

  resetDocument = (id: string, seed: CanvasDocumentSeed) => {
    const document = this.#documents.get(id);
    if (!document) return false;
    this.#clearDocumentHistory(document);
    this.#replaceDocument(document, seed);
    return true;
  };

  #disposeDocument = (id: string, deletePersisted: boolean) => {
    const document = this.#documents.get(id);
    if (!document || document === this.#active) return false;
    if (deletePersisted) this.#clearDocumentHistory(document);
    document.pages.forEach((page) => page.dispose());
    document.doc.destroy();
    this.#documents.delete(id);
    this.#derivedSurfaces.delete(id);
    this.#derivedDocuments.delete(id);
    for (let index = this.#recentPageIndexes.length - 1; index >= 0; index -= 1) {
      if (this.#recentPageIndexes[index]?.documentId === id) {
        this.#recentPageIndexes.splice(index, 1);
      }
    }
    if (deletePersisted) this.#lifecycle?.onDelete(id);
    return true;
  };

  releaseDocument = (id: string) => this.#disposeDocument(id, false);

  destroyDocument = (id: string) => this.#disposeDocument(id, true);

  observeActiveTransactions = (
    listener: (change: CanvasDocumentTransaction, transaction: Y.Transaction) => void
  ) => {
    let observed = this.#active;
    const handle = (transaction: Y.Transaction) => {
      this.#syncDocumentPages(observed);
      const change = this.#readTransaction(observed, transaction);
      if (change.contentChanged || change.pagesChanged || change.anchorsChanged)
        listener(change, transaction);
    };
    observed.doc.on('afterTransaction', handle);
    const switchListener = (next: CanvasYDocument, previous: CanvasYDocument) => {
      previous.doc.off('afterTransaction', handle);
      observed = next;
      next.doc.on('afterTransaction', handle);
    };
    this.#activeListeners.add(switchListener);
    return () => {
      this.#activeListeners.delete(switchListener);
      observed.doc.off('afterTransaction', handle);
    };
  };

  undo = () =>
    this.#contentCommits.run(() => {
      const changed = this.#replayHistoryAt(this.#active.id, () =>
        this.#historyJournal.undo(this.#historyKey(this.getActiveAddress()))
      );
      if (changed) this.#emitHistory();
      return changed;
    });
  undoOperation = (operationId: string, documentId?: string, pageId?: string) =>
    this.#contentCommits.run(() => {
      const address = documentId ? this.getDocumentAddress(documentId, pageId) : null;
      if (documentId && !address) return false;
      const target = this.#historyJournal.findUndoOperation(
        operationId,
        address ? this.#historyKey(address) : undefined
      );
      if (!target) return false;
      const changed = this.#replayHistoryAt(target.documentId, () =>
        this.#historyJournal.undoOperation(operationId, target.key)
      );
      if (changed) this.#emitHistory();
      return changed;
    });
  canUndoOperationAt = (address: CanvasDocumentAddress, operationId: string) =>
    this.#historyJournal.getLatestOperationId(this.#historyKey(address)) === operationId;
  redo = () =>
    this.#contentCommits.run(() => {
      const changed = this.#replayHistoryAt(this.#active.id, () =>
        this.#historyJournal.redo(this.#historyKey(this.getActiveAddress()))
      );
      if (changed) this.#emitHistory();
      return changed;
    });
  clearHistory = () => {
    this.#historyJournal.clear(this.#historyKey(this.getActiveAddress()));
    this.#active.pages.forEach((page) => page.undoManager.clear());
    this.#emitHistory();
  };
  clearDocumentHistory = (id: string) => {
    const document = this.#documents.get(id);
    if (!document) return false;
    this.#clearDocumentHistory(document);
    if (document === this.#active) this.#emitHistory();
    return true;
  };
  finishHistoryCapture = () => {
    this.#active.undoManager.stopCapturing();
    this.#historyJournal.finishCapture(this.#historyKey(this.getActiveAddress()));
  };

  beginHistoryCheckpoint = (
    operationId?: string,
    documentId?: string,
    pageId?: string
  ): CanvasHistoryCheckpoint => {
    const address = documentId
      ? this.getDocumentAddress(documentId, pageId)
      : this.getActiveAddress();
    if (!address) throw new Error(`Canvas document not found: ${documentId}`);
    const document = this.#documents.get(address.documentId)!;
    const historyKey = this.#historyKey(address);
    document.undoManager.stopCapturing();
    const undoDepth = this.#historyJournal.getUndoDepth(historyKey);
    const mutationVersion = this.#historyJournal.getMutationVersion(historyKey);
    let receipt: CanvasHistoryCommitReceipt | undefined;
    if (operationId) this.#historyJournal.beginCapture(historyKey, operationId);
    let settled = false;
    const finish = () => {
      document.undoManager.stopCapturing();
      this.#historyJournal.finishCapture(historyKey);
      this.#historyJournal.clearCaptureOperation(historyKey);
      if (document === this.#active) this.#emitHistory();
    };
    return {
      commit: () => {
        if (settled) return receipt ?? { changed: false };
        settled = true;
        const changed = this.#historyJournal.getMutationVersion(historyKey) !== mutationVersion;
        const undoable =
          changed &&
          operationId !== undefined &&
          this.#historyJournal.getLatestOperationId(historyKey) === operationId;
        receipt = { changed, ...(undoable ? { operationId } : {}) };
        finish();
        return receipt;
      },
      cancel: () => {
        if (settled) return;
        settled = true;
        document.undoManager.stopCapturing();
        this.#historyJournal.rollbackTo(historyKey, undoDepth);
        finish();
      },
    };
  };

  runTransaction = <Result>(
    fn: () => Result,
    history: CanvasHistoryMode | boolean = 'save'
  ): Result => this.runTransactionAt(this.getActiveAddress(), fn, history);

  runTransactionAt = <Result>(
    address: CanvasDocumentAddress,
    fn: () => Result,
    history: CanvasHistoryMode | boolean = 'save'
  ): Result => {
    const document = this.#documents.get(address.documentId);
    const page = document?.pages.get(address.pageId);
    if (!document || !page) {
      throw new Error(`Canvas page not found: ${address.documentId}/${address.pageId}`);
    }
    const mode = normalizeHistoryMode(history);
    const origin = mode === 'none' || mode === 'reset' ? HISTORY_IGNORED_ORIGIN : LOCAL_ORIGIN;
    if (mode === 'save' || mode === 'reset') page.undoManager.stopCapturing();
    let result!: Result;
    document.doc.transact(() => {
      result = fn();
    }, origin);
    if (mode === 'save') page.undoManager.stopCapturing();
    else if (mode === 'reset') {
      page.undoManager.clear();
      this.#historyJournal.clear(this.#historyKey(address));
      if (address.documentId === this.#active.id) this.#emitHistory();
    }
    return result;
  };

  mutateGrid = (
    mutation: (grid: CanvasGridWriter) => void,
    history: CanvasHistoryMode | boolean = 'save'
  ) => this.mutateGridAt(this.getActiveAddress(), mutation, history);

  mutateGridAt = (
    address: CanvasDocumentAddress,
    mutation: (grid: CanvasGridWriter) => void,
    history: CanvasHistoryMode | boolean = 'save'
  ) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(address.documentId);
      const page = document?.pages.get(address.pageId);
      if (!document || !page || page.descriptor.kind !== 'cell-plane') {
        throw new Error(`Cell Plane page not found: ${address.documentId}/${address.pageId}`);
      }
      let emittedOperation: CellPlaneOperation | null = null;
      let emittedAnchorChanges: CanvasAnchorChange[] = [];
      let inverseOperation: CellPlaneOperation | null = null;
      const profiling = this.#mutationPerformance.isEnabled();
      const totalStartedAt = profiling ? performance.now() : 0;
      const timings = profiling
        ? {
            mutationMs: 0,
            normalizeMs: 0,
            forwardEncodeMs: 0,
            inverseEncodeMs: 0,
            yjsPushMs: 0,
            historyCaptureMs: 0,
            transactionOverheadMs: 0,
            notifyMs: 0,
            changedCells: 0,
          }
        : null;
      const transactionStartedAt = profiling ? performance.now() : 0;
      const result = this.runTransactionAt(
        address,
        () => {
          const reader = this.#ensurePageIndex(document, page);
          const changes = new Map<string, { before?: GridCell; after?: GridCell }>();
          const remember = (key: string) => {
            if (changes.has(key)) return;
            const before = reader.getCell(GridManager.fromKey(key));
            changes.set(key, before ? { before } : {});
          };
          const read = (key: string) => {
            const changed = changes.get(key);
            return changed ? changed.after : reader.getCell(GridManager.fromKey(key));
          };
          const writer: CanvasGridWriter = {
            get: read,
            set: (key, value) => {
              remember(key);
              changes.get(key)!.after = value;
            },
            delete: (key) => {
              remember(key);
              delete changes.get(key)!.after;
            },
            clear: () => {
              reader.materialize().forEach((_cell, key) => {
                remember(key);
                delete changes.get(key)!.after;
              });
            },
          };
          const mutationStartedAt = profiling ? performance.now() : 0;
          mutation(writer);
          if (timings) timings.mutationMs = performance.now() - mutationStartedAt;
          const normalizeStartedAt = profiling ? performance.now() : 0;
          changes.forEach((change, key) => {
            if (areJsonValuesEqual(change.before, change.after)) changes.delete(key);
          });
          if (timings) {
            timings.normalizeMs = performance.now() - normalizeStartedAt;
            timings.changedCells = changes.size;
          }
          const forwardStartedAt = profiling ? performance.now() : 0;
          const operation = gridChangesToCellPlaneOperation(
            `${document.doc.clientID}:${this.#operationSequence++}`,
            changes
          );
          const anchorBefore = operation
            ? new Map(this.getAnchorsAt(address).map((anchor) => [anchor.id, anchor]))
            : new Map<string, CanvasAnchor>();
          let anchorChanges: CanvasAnchorChange[] = [];
          const markdownBefore = new Map(page.markdownBlocks.entries());
          let markdownChanges: MarkdownBlockChange[] = [];
          if (timings) timings.forwardEncodeMs = performance.now() - forwardStartedAt;
          if (operation) {
            const pushStartedAt = profiling ? performance.now() : 0;
            page.operations.push([
              document.operationFormat === 'legacy'
                ? toLegacyCellPlaneOperation(operation)
                : operation,
            ]);
            if (timings) timings.yjsPushMs = performance.now() - pushStartedAt;
            if (markdownBefore.size > 0) markdownChanges = this.#updateMarkdownBlocks(page, operation, { rows: [] },
              point => {
                const change = changes.get(GridManager.toKey(point.x, point.y));
                return change ? change.after : reader.getCell(point);
              });
            if (page.anchors.size > 0) {
              const changedRows = new Set(
                Array.from(changes.keys(), (key) => GridManager.fromKey(key).y)
              );
              anchorChanges = this.#refreshAnchorsAfterContent(
                page,
                (point) => {
                  const key = GridManager.toKey(point.x, point.y);
                  const change = changes.get(key);
                  return change ? change.after : reader.getCell(point);
                },
                undefined,
                changedRows
              );
            }
            emittedAnchorChanges = anchorChanges;
          }
          emittedOperation = operation;
          if (operation) {
            const inverseStartedAt = profiling ? performance.now() : 0;
            const inverse = gridChangesToCellPlaneOperation(
              `history:${document.doc.clientID}:${this.#operationSequence++}`,
              new Map(
                Array.from(changes, ([key, change]) => [
                  key,
                  { before: change.after, after: change.before },
                ])
              )
            );
            inverseOperation = inverse;
            if (timings) timings.inverseEncodeMs = performance.now() - inverseStartedAt;
            if (inverse) {
              const historyStartedAt = profiling ? performance.now() : 0;
              const mode = normalizeHistoryMode(history);
              const markdownInverse = markdownChanges.map(({ id }) => ({ id, value: markdownBefore.get(id) ?? null }));
              if (anchorChanges.length > 0) {
                this.#captureAnchorHistory(
                  address,
                  anchorChanges,
                  anchorChanges.map(({ id }) => ({ id, value: anchorBefore.get(id) ?? null })),
                  mode,
                  operation,
                  inverse, markdownChanges, markdownInverse
                );
              } else this.#captureHistory(address, operation, inverse, mode, markdownChanges, markdownInverse);
              if (timings) {
                timings.historyCaptureMs = performance.now() - historyStartedAt;
              }
            }
          }
        },
        history
      );
      if (timings) {
        const measuredInsideTransaction =
          timings.mutationMs +
          timings.normalizeMs +
          timings.forwardEncodeMs +
          timings.inverseEncodeMs +
          timings.yjsPushMs +
          timings.historyCaptureMs;
        timings.transactionOverheadMs = Math.max(
          0,
          performance.now() - transactionStartedAt - measuredInsideTransaction
        );
      }
      if (emittedOperation) {
        const notifyStartedAt = profiling ? performance.now() : 0;
        this.#emitMutation(
          emittedAnchorChanges.length > 0
            ? {
                kind: 'anchors',
                ...address,
                changes: emittedAnchorChanges,
                operation: emittedOperation,
              }
            : { kind: 'cell-plane', ...address, operation: emittedOperation },
          inverseOperation
        );
        if (timings) timings.notifyMs = performance.now() - notifyStartedAt;
      }
      if (timings) {
        const operationBytes = (operation: CellPlaneOperation | null) =>
          operation && 'payload' in operation
            ? operation.payload.byteLength
            : operation
              ? JSON.stringify(operation.rows).length * 2
              : 0;
        this.#mutationPerformance.record({
          totalMs: performance.now() - totalStartedAt,
          ...timings,
          forwardBytes: operationBytes(emittedOperation),
          inverseBytes: operationBytes(inverseOperation),
        });
      }
      return result;
    });

  applyCellPlanePatch = (patch: CanvasContentPatch, history: CanvasHistoryMode | boolean = 'save') =>
    this.applyCellPlanePatchAt(this.getActiveAddress(), patch, history);

  applyCellPlanePatchAt = (
    address: CanvasDocumentAddress,
    patch: CanvasContentPatch,
    history: CanvasHistoryMode | boolean = 'save',
    movedAnchors?: Readonly<{
      ids: readonly string[];
      overwrittenIds?: readonly string[];
      delta: Point;
    }>,
    createdAnchors: readonly CanvasAnchorSeed[] = []
  ) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(address.documentId);
      const page = document?.pages.get(address.pageId);
      if (!document || !page || page.descriptor.kind !== 'cell-plane') {
        throw new Error(`Cell Plane page not found: ${address.documentId}/${address.pageId}`);
      }
      const operation = cellPlanePatchToOperation(
        `${document.doc.clientID}:${this.#operationSequence++}`,
        patch
      );
      if (!operation) {
        if (patch.replaceMarkdownBlocks) {
          const before = new Map(page.markdownBlocks);
          const next = new Map(liveMarkdownBlocks(patch.replaceMarkdownBlocks, this.#ensurePageIndex(document, page)).map(block => [block.id, block]));
          const ids = [...new Set([...before.keys(), ...next.keys()])].filter(id => !areJsonValuesEqual(before.get(id), next.get(id)));
          if (ids.length) {
            const forward = ids.map(id => ({ id, value: next.get(id) ?? null }));
            this.runTransactionAt(address, () => this.#applyMarkdownBlockChanges(page, forward), history);
            this.#captureAnchorHistory(address, [], [], normalizeHistoryMode(history), undefined, undefined,
              forward, ids.map(id => ({ id, value: before.get(id) ?? null })));
          }
        }
        return null;
      }
      const inverse = this.#createInverseCellPlaneOperation(document, page, operation);
      const anchorBefore = new Map(this.getAnchorsAt(address).map((anchor) => [anchor.id, anchor]));
      let anchorChanges: CanvasAnchorChange[] = [];
      const markdownBefore = new Map(page.markdownBlocks.entries());
      let markdownChanges: MarkdownBlockChange[] = [];
      const projected =
        page.anchors.size > 0 || createdAnchors.length > 0 || markdownBefore.size > 0 || patch.markdownBlocks?.length || patch.replaceMarkdownBlocks
          ? this.#projectOperationCells(document, page, operation)
          : null;
      try {
        this.runTransactionAt(
          address,
          () => {
            page.operations.push([
              document.operationFormat === 'legacy'
                ? toLegacyCellPlaneOperation(operation)
                : operation,
            ]);
            if (projected) {
              markdownChanges = this.#updateMarkdownBlocks(page, operation, patch, projected.getCell);
              anchorChanges = this.#refreshAnchorsAfterContent(
                page,
                projected.getCell,
                movedAnchors
              );
              anchorChanges.push(
                ...this.#createAnchorsAfterContent(
                  document,
                  page,
                  projected.getCell,
                  createdAnchors
                )
              );
            }
          },
          history
        );
      } finally {
        projected?.dispose();
      }
      if (inverse || markdownChanges.length) {
        const mode = normalizeHistoryMode(history);
        const markdownInverse = markdownChanges.map(({ id }) => ({ id, value: markdownBefore.get(id) ?? null }));
        if (anchorChanges.length > 0 || !inverse)
          this.#captureAnchorHistory(
            address,
            anchorChanges,
            anchorChanges.map(({ id }) => ({ id, value: anchorBefore.get(id) ?? null })),
            mode,
            inverse ? operation : undefined,
            inverse, markdownChanges, markdownInverse
          );
        else this.#captureHistory(address, operation, inverse, mode, markdownChanges, markdownInverse);
      }
      this.#emitMutation(
        anchorChanges.length > 0
          ? { kind: 'anchors', ...address, changes: anchorChanges, operation, markdownChanges }
          : { kind: 'cell-plane', ...address, operation, markdownChanges },
        inverse
      );
      return operation;
    });

  replaceCellPage = (address: CanvasDocumentAddress, entries: [string, GridCell][]) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(address.documentId);
      const page = document?.pages.get(address.pageId);
      if (!document || !page || page.descriptor.kind !== 'cell-plane') return false;
      this.runTransactionAt(
        address,
        () => {
          page.operations.delete(0, page.operations.length);
          page.anchors.clear();
          page.markdownBlocks.clear();
          const bootstrap = gridEntriesToCellPlaneOperation(
            `bootstrap:${address.documentId}:${address.pageId}:${this.#operationSequence++}`,
            entries
          );
          if (bootstrap)
            page.operations.push([
              document.operationFormat === 'legacy'
                ? toLegacyCellPlaneOperation(bootstrap)
                : bootstrap,
            ]);
        },
        'reset'
      );
      this.#emitMutation({
        kind: 'page-upsert',
        documentId: address.documentId,
        page: { ...page.descriptor, grid: entries, anchors: [] },
      });
      return true;
    });

  replacePage = (documentId: string, draft: CanvasPageDraft) =>
    this.#contentCommits.run(() => {
      const document = this.#documents.get(documentId);
      const page = document?.pages.get(draft.id);
      if (!document || !page) return false;
      this.updatePage(documentId, draft.id, {
        ...(draft.name !== undefined ? { name: draft.name } : {}),
        ...(draft.size ? { size: draft.size } : {}),
      });
      return this.replaceCellPage({ documentId, pageId: draft.id }, draft.grid ?? []);
    });

  dispose = () => {
    this.#contentVersions.dispose();
    if (this.#disposed) return;
    this.#disposed = true;
    this.#activeListeners.clear();
    this.#historyListeners.clear();
    this.#mutationListeners.clear();
    this.#documents.forEach((document) => {
      document.pages.forEach((page) => page.dispose());
      document.doc.destroy();
    });
    this.#documents.clear();
    this.#derivedSurfaces.clear();
    this.#derivedDocuments.clear();
    this.#recentPageIndexes.length = 0;
    this.#projectionCacheBudget.clear();
  };

  #createDocument(
    id: string,
    seed?: CanvasDocumentSeed,
    source?: Y.Doc,
    notifyLifecycle = true
  ): CanvasYDocument {
    const doc = source ?? new Y.Doc({ guid: id });
    this.migrateDocument?.(doc, id);
    const root = getCanvasDocumentRoot(doc);
    const legacyOperations = doc.share.get('cell-plane-operations');
    const storedMode = root.meta.get('mode');
    const inferredMode: CanvasMode =
      seed?.mode ?? (storedMode === 'freeform' || storedMode === 'slide' ? storedMode : 'freeform');
    if (root.pages.size === 0) {
      doc.transact(() => {
        const pages = seed?.pages?.length
          ? seed.pages
          : [
              {
                id: seed?.activePageId ?? getDefaultCanvasPageId(id),
                kind: 'cell-plane' as const,
                grid:
                  seed?.grid ??
                  (legacyOperations instanceof Y.Array
                    ? Array.from(
                        new CellPlaneIndex(
                          legacyOperations.toArray().filter(isCellPlaneOperation)
                        ).materialize()
                      )
                    : []),
              },
            ];
        pages.forEach((page) =>
          createCanvasYPage(root, page, `bootstrap:${id}:${page.id}:${this.#operationSequence++}`)
        );
        const activePageId =
          seed?.activePageId && pages.some((page) => page.id === seed.activePageId)
            ? seed.activePageId
            : pages[0]!.id;
        writeCanvasDocumentMetadata(root, id, inferredMode, activePageId);
        if (legacyOperations instanceof Y.Array) {
          legacyOperations.delete(0, legacyOperations.length);
        }
      }, HISTORY_IGNORED_ORIGIN);
    }
    const integrityIssues = new Map<string, CollaborationIntegrityIssue>();
    const document: CanvasYDocument = {
      id,
      doc,
      root,
      pages: new Map(),
      activePageId: '',
      operations: null!,
      cellPlaneIndex: null!,
      meta: root.meta,
      integrityIssues,
      undoManager: null!,
      operationFormat: 'encoded',
      collaboration: null,
      repairingCollaborationPage: false,
    };
    this.#syncDocumentPages(document);
    this.#pruneLegacyEmptyAnchors(document);
    if (seed?.activePageId && document.pages.has(seed.activePageId)) {
      this.#setActivePage(document, seed.activePageId);
    }
    this.#contentVersions.track(id, doc,
      (transaction) => transaction.origin === LOCAL_ORIGIN || this.#historyReplayDepth > 0);
    if (notifyLifecycle) this.#lifecycle?.onCreate(id, doc);
    return document;
  }

  #createPageRuntime(document: CanvasYDocument, page: CanvasYPage): CanvasPageRuntime {
    const { operations } = page;
    const rebuildContentIndex = () => {
      const valid: CellPlaneOperation[] = [];
      operations.toArray().forEach((operation, index) => {
        const key = String(index);
        const issueKey = `${page.descriptor.id}:cell-plane-operations:${key}`;
        if (isCellPlaneOperation(operation)) {
          document.integrityIssues.delete(issueKey);
          valid.push(operation);
        } else {
          document.integrityIssues.set(issueKey, {
            channel: 'cell-plane-operations',
            key,
            pageId: page.descriptor.id,
            reason: 'Invalid CellPlane operation',
          });
        }
      });
      return new CellPlaneIndex(valid, this.#projectionCacheBudget);
    };
    const runtime: CanvasPageRuntime = {
      ...page,
      cellPlaneIndex: null,
      undoManager: new Y.UndoManager(operations, {
        captureTimeout: 500,
        trackedOrigins: new Set([LOCAL_ORIGIN]),
      }),
      dispose: () => undefined,
    };
    const observeOperations = (event: Y.YArrayEvent<CellPlaneOperation>) => {
      const delta = event.changes.delta;
      const insertedCount = delta.reduce((count, item) => count + (item.insert?.length ?? 0), 0);
      const deletedCount = delta.reduce((count, item) => count + (item.delete ?? 0), 0);
      const previousLength = operations.length - insertedCount + deletedCount;
      let position = 0;
      let appendOnly = deletedCount === 0;
      const appended: CellPlaneOperation[] = [];
      for (const item of delta) {
        position += item.retain ?? 0;
        if (item.insert) {
          if (position !== previousLength + appended.length) appendOnly = false;
          appended.push(...item.insert);
          position += item.insert.length;
        }
      }
      if (appendOnly && appended.every(isCellPlaneOperation)) {
        appended.forEach((operation) => runtime.cellPlaneIndex?.append(operation));
      } else if (runtime.cellPlaneIndex) {
        runtime.cellPlaneIndex.dispose();
        runtime.cellPlaneIndex = rebuildContentIndex();
        if (document === this.#active && runtime.descriptor.id === document.activePageId) {
          document.cellPlaneIndex = runtime.cellPlaneIndex;
        }
      }
      if (!event.transaction.local && runtime.markdownBlocks.size) {
        const index = runtime.cellPlaneIndex ?? rebuildContentIndex();
        try {
          const invalid: string[] = [];
          for (const [id, raw] of runtime.markdownBlocks) {
            const block = readMarkdownBlock(raw);
            if (!block || markdownBlockProof(index, block.bounds) !== block.proof) invalid.push(id);
          }
          if (invalid.length) document.doc.transact(() => {
            invalid.forEach(id => runtime.markdownBlocks.delete(id));
          }, HISTORY_IGNORED_ORIGIN);
        } finally {
          if (index !== runtime.cellPlaneIndex) index.dispose();
        }
      }
    };
    operations.observe(observeOperations);
    const notify = () => {
      if (document === this.#active && runtime.descriptor.id === document.activePageId)
        this.#emitHistory();
    };
    runtime.undoManager.on('stack-item-added', notify);
    runtime.undoManager.on('stack-item-popped', notify);
    runtime.undoManager.on('stack-cleared', notify);
    runtime.undoManager.on('stack-item-updated', notify);
    runtime.dispose = () => {
      operations.unobserve(observeOperations);
      runtime.undoManager.off('stack-item-added', notify);
      runtime.undoManager.off('stack-item-popped', notify);
      runtime.undoManager.off('stack-cleared', notify);
      runtime.undoManager.off('stack-item-updated', notify);
      runtime.undoManager.destroy();
      runtime.cellPlaneIndex?.dispose();
      runtime.cellPlaneIndex = null;
    };
    return runtime;
  }

  #syncDocumentPages(document: CanvasYDocument) {
    const readPages = () => {
      const pages = new Map<string, CanvasPageRuntime>();
      for (const pageId of readCanvasPageOrder(document.root)) {
        const page = readCanvasYPage(document.root, pageId);
        if (!page) continue;
        const existing = document.pages.get(pageId);
        if (
          existing?.operations === page.operations &&
          existing.descriptor.kind === page.descriptor.kind
        ) {
          existing.descriptor = page.descriptor;
          pages.set(pageId, existing);
        } else {
          pages.set(pageId, this.#createPageRuntime(document, page));
        }
      }
      return pages;
    };

    let nextPages = readPages();
    if (nextPages.size === 0 && document.collaboration && !document.repairingCollaborationPage) {
      const binding = document.collaboration;
      document.repairingCollaborationPage = true;
      try {
        document.doc.transact(() => {
          createCanvasYPage(
            document.root,
            {
              id: binding.pageId,
              kind: 'cell-plane',
            },
            `collaboration-repair:v${binding.documentVersion}:${binding.sharedDocumentId}:${binding.pageId}:${this.#operationSequence++}`
          );
          writeCanvasDocumentMetadata(
            document.root,
            binding.sharedDocumentId,
            binding.mode,
            binding.pageId
          );
          document.root.meta.set('documentVersion', binding.documentVersion);
          document.root.meta.set('roomId', binding.roomId);
        }, HISTORY_IGNORED_ORIGIN);
      } finally {
        document.repairingCollaborationPage = false;
      }
      nextPages = readPages();
    }
    if (nextPages.size === 0) {
      throw new Error(`Canvas document has no valid pages: ${document.id}`);
    }

    document.pages.forEach((page, pageId) => {
      if (!nextPages.has(pageId)) page.dispose();
    });
    document.pages = nextPages;
    const storedActivePageId = document.root.meta.get('activePageId');
    const nextActivePageId =
      document.activePageId && nextPages.has(document.activePageId)
        ? document.activePageId
        : typeof storedActivePageId === 'string' && nextPages.has(storedActivePageId)
          ? storedActivePageId
          : nextPages.keys().next().value;
    if (!nextActivePageId) {
      throw new Error(`Canvas document has no valid pages: ${document.id}`);
    }
    this.#setActivePage(document, nextActivePageId);
  }

  #ensurePageIndex(document: CanvasYDocument, page: CanvasPageRuntime) {
    if (!page.cellPlaneIndex) {
      page.cellPlaneIndex = new CellPlaneIndex(
        page.operations.toArray().filter(isCellPlaneOperation),
        this.#projectionCacheBudget
      );
    }
    const existing = this.#recentPageIndexes.findIndex(
      (entry) => entry.documentId === document.id && entry.pageId === page.descriptor.id
    );
    if (existing >= 0) this.#recentPageIndexes.splice(existing, 1);
    this.#recentPageIndexes.push({
      documentId: document.id,
      pageId: page.descriptor.id,
    });
    while (this.#recentPageIndexes.length > MAX_RESIDENT_PAGE_INDEXES) {
      const victim = this.#recentPageIndexes.shift();
      if (!victim) break;
      const victimDocument = this.#documents.get(victim.documentId);
      const victimPage = victimDocument?.pages.get(victim.pageId);
      if (!victimPage?.cellPlaneIndex) continue;
      if (
        victimDocument === this.#active &&
        victimPage.descriptor.id === victimDocument.activePageId
      ) {
        this.#recentPageIndexes.push(victim);
        continue;
      }
      victimPage.cellPlaneIndex.dispose();
      victimPage.cellPlaneIndex = null;
    }
    return page.cellPlaneIndex;
  }

  #setActivePage(document: CanvasYDocument, pageId: string) {
    const page = document.pages.get(pageId);
    if (!page) throw new Error(`Canvas page not found: ${document.id}/${pageId}`);
    document.activePageId = pageId;
    document.operations = page.operations;
    document.cellPlaneIndex = this.#ensurePageIndex(document, page);
    document.undoManager = page.undoManager;
  }

  #replaceDocument(document: CanvasYDocument, seed: CanvasDocumentSeed) {
    const mode = seed.mode ?? 'freeform';
    const pages = seed.pages?.length
      ? seed.pages
      : [
          {
            id: seed.activePageId ?? getDefaultCanvasPageId(document.id),
            kind: 'cell-plane' as const,
            grid: seed.grid,
          },
        ];
    document.pages.forEach((page) => page.dispose());
    document.pages.clear();
    document.doc.transact(() => {
      for (const pageId of readCanvasPageOrder(document.root)) {
        readCanvasYPage(document.root, pageId)?.anchors.clear();
        readCanvasYPage(document.root, pageId)?.markdownBlocks.clear();
      }
      document.root.pages.clear();
      document.root.pageOrder.delete(0, document.root.pageOrder.length);
      pages.forEach((page) =>
        createCanvasYPage(
          document.root,
          page,
          `bootstrap:${document.id}:${page.id}:${this.#operationSequence++}`
        )
      );
      const activePageId =
        seed.activePageId && pages.some((page) => page.id === seed.activePageId)
          ? seed.activePageId
          : pages[0]!.id;
      writeCanvasDocumentMetadata(document.root, document.id, mode, activePageId);
    }, HISTORY_IGNORED_ORIGIN);
    this.#syncDocumentPages(document);
    this.#pruneLegacyEmptyAnchors(document);
  }

  #pruneLegacyEmptyAnchors(document: CanvasYDocument) {
    for (const page of document.pages.values()) {
      if (page.anchors.size === 0 || page.descriptor.kind !== 'cell-plane') continue;
      const reader = this.#ensurePageIndex(document, page);
      const anchors = orderCanvasAnchors(
        Array.from(page.anchors.values()).flatMap((raw) => {
          const anchor = readCanvasAnchor(raw);
          return anchor ? [anchor] : [];
        })
      );
      const removedIds = new Set(
        anchors
          .filter((anchor) => anchor.detached && !reader.getCell(anchor.point)?.char.trim())
          .map((anchor) => anchor.id)
      );
      const changes = removeCanvasAnchorsPromotingChildren(anchors, removedIds);
      if (changes.length === 0) continue;
      document.doc.transact(() => this.#applyAnchorChanges(page, changes), HISTORY_IGNORED_ORIGIN);
      this.#emitMutation({
        kind: 'anchors',
        documentId: document.id,
        pageId: page.descriptor.id,
        changes,
      });
    }
  }

  #readTransaction(document: CanvasYDocument, transaction: Y.Transaction) {
    const change: CanvasDocumentTransaction = {
      address: {
        documentId: document.id,
        pageId: document.activePageId,
      },
      contentChanged: false,
      pagesChanged: false,
      anchorsChanged: false,
    };
    const activePage = document.pages.get(document.activePageId);
    for (const [type] of transaction.changed) {
      if (Object.is(type, activePage?.operations)) change.contentChanged = true;
      else if (Object.is(type, activePage?.anchors)) change.anchorsChanged = true;
      else if (Object.is(type, document.root.pages) || Object.is(type, document.root.pageOrder))
        change.pagesChanged = true;
    }
    if (change.anchorsChanged) this.getAnchorsAt(change.address);
    return change;
  }

  #captureHistory(
    address: CanvasDocumentAddress,
    forward: CellPlaneOperation,
    inverse: CellPlaneOperation,
    mode: CanvasHistoryMode,
    markdownChanges?: readonly MarkdownBlockChange[],
    markdownInverse?: readonly MarkdownBlockChange[]
  ) {
    if (mode !== 'save' && mode !== 'merge') return;
    this.#historyJournal.capture(
      this.#historyKey(address),
      {
        forward: { kind: 'cell-plane', ...address, operation: forward, ...(markdownChanges?.length ? { markdownChanges } : {}) },
        inverse: { kind: 'cell-plane', ...address, operation: inverse, ...(markdownInverse?.length ? { markdownChanges: markdownInverse } : {}) },
      },
      mode
    );
    if (address.documentId === this.#active.id) this.#emitHistory();
  }

  #applyMarkdownBlockChanges(page: CanvasPageRuntime, changes: readonly MarkdownBlockChange[]) {
    for (const { id, value } of changes) {
      if (value) page.markdownBlocks.set(id, value);
      else page.markdownBlocks.delete(id);
    }
  }

  #updateMarkdownBlocks(
    page: CanvasPageRuntime,
    operation: CellPlaneOperation,
    patch: CanvasContentPatch,
    get: (point: Point) => GridCell | undefined,
  ): MarkdownBlockChange[] {
    const reader = {
      get,
      getContentBounds: () => null,
      visit(bounds: import('@chardesk/cell-plane/types').NodeBounds, fn: (x: number, y: number, cell: GridCell) => void) {
        for (let y = bounds.y; y < bounds.y + bounds.height; y++)
          for (let x = bounds.x; x < bounds.x + bounds.width; x++) {
            const cell = get({ x, y });
            if (cell) fn(x, y, cell);
          }
      },
    };
    const changes = new Map<string, MarkdownBlock | null>();
    const affected = { ...operation.bounds, x: operation.bounds.x - 1, width: operation.bounds.width + 2 };
    const move = patch.moveMarkdownBlocks;
    for (const [id, raw] of page.markdownBlocks) {
      const block = readMarkdownBlock(raw);
      if (!block || patch.replaceMarkdownBlocks) {
        changes.set(id, null);
      } else if (move && containsMarkdownBounds(move.source, block.bounds)) {
        const bounds = { ...block.bounds, x: block.bounds.x + move.delta.x, y: block.bounds.y + move.delta.y };
        changes.set(id, markdownBlockProof(reader, bounds) === block.proof ? { ...block, bounds } : null);
      } else if ((move && intersectsMarkdownBounds(move.source, block.bounds)) ||
        (intersectsMarkdownBounds(block.bounds, affected) && markdownBlockProof(reader, block.bounds) !== block.proof)) {
        changes.set(id, null);
      }
    }
    if (move) {
      const moved = Array.from(changes.values()).filter((value): value is MarkdownBlock => value !== null);
      for (const [id, block] of page.markdownBlocks) {
        const before = readMarkdownBlock(block);
        if (before && !changes.has(id) && moved.some(value => intersectsMarkdownBounds(before.bounds, value.bounds)))
          changes.set(id, null);
      }
    }
    for (const block of liveMarkdownBlocks(patch.replaceMarkdownBlocks ?? [], reader))
      changes.set(block.id, block);
    for (const [index, seed] of (patch.markdownBlocks ?? []).entries()) {
      const block = makeMarkdownBlock(seed, operation.id + ':' + index, reader);
      if (!block) continue;
      for (const [id, previous] of page.markdownBlocks) {
        if (intersectsMarkdownBounds(previous.bounds, block.bounds)) changes.set(id, null);
      }
      changes.set(block.id, block);
    }
    const result = Array.from(changes, ([id, value]) => ({ id, value }));
    this.#applyMarkdownBlockChanges(page, result);
    return result;
  }

  #applyAnchorChanges(page: CanvasPageRuntime, changes: readonly CanvasAnchorChange[]) {
    for (const change of changes) {
      if (change.value) page.anchors.set(change.id, change.value);
      else page.anchors.delete(change.id);
    }
  }

  #createAnchorsAfterContent(
    document: CanvasYDocument,
    page: CanvasPageRuntime,
    getCell: (point: Point) => GridCell | undefined,
    seeds: readonly CanvasAnchorSeed[]
  ): CanvasAnchorChange[] {
    if (seeds.length === 0) return [];
    const existing = Array.from(page.anchors.values()).flatMap((value) => {
      const anchor = readCanvasAnchor(value);
      return anchor ? [anchor] : [];
    });
    const byPoint = new Map(
      existing
        .filter((anchor) => !anchor.detached)
        .map((anchor) => [GridManager.toKey(anchor.point.x, anchor.point.y), anchor])
    );
    let order = existing.reduce((next, anchor) => Math.max(next, anchor.order + 1), 0);
    const parents = new Map<number, string>();
    const additions: CanvasAnchorChange[] = [];
    for (const seed of seeds) {
      if (
        !Number.isInteger(seed.level) ||
        seed.level < 1 ||
        seed.level > 3 ||
        !seed.label.trim() ||
        !getCell(seed.point)?.char.trim()
      )
        continue;
      const key = GridManager.toKey(seed.point.x, seed.point.y);
      const previous = byPoint.get(key);
      let parentId: string | null = null;
      for (let level = seed.level - 1; level >= 1; level -= 1) {
        if (parents.has(level)) {
          parentId = parents.get(level)!;
          break;
        }
      }
      const anchor: CanvasAnchor = previous ?? {
        id: `${document.doc.clientID}:${this.#operationSequence++}`,
        point: { ...seed.point },
        label: seed.label.trim(),
        order: order++,
        parentId,
        detached: false,
      };
      if (!previous) {
        additions.push({ id: anchor.id, value: anchor });
        byPoint.set(key, anchor);
      }
      parents.set(seed.level, anchor.id);
      for (let level = seed.level + 1; level <= 3; level += 1) parents.delete(level);
    }
    this.#applyAnchorChanges(page, additions);
    return additions;
  }

  #inverseAnchorChanges(
    page: CanvasPageRuntime,
    changes: readonly CanvasAnchorChange[]
  ): CanvasAnchorChange[] {
    return changes.map(({ id }) => ({
      id,
      value: readCanvasAnchor(page.anchors.get(id)),
    }));
  }

  #captureAnchorHistory(
    address: CanvasDocumentAddress,
    forward: readonly CanvasAnchorChange[],
    inverse: readonly CanvasAnchorChange[],
    mode: CanvasHistoryMode,
    operation?: CellPlaneOperation,
    inverseOperation?: CellPlaneOperation | null,
    markdownChanges?: readonly MarkdownBlockChange[],
    markdownInverse?: readonly MarkdownBlockChange[]
  ) {
    if (mode !== 'save' && mode !== 'merge') return;
    this.#historyJournal.capture(
      this.#historyKey(address),
      {
        forward: {
          kind: 'anchors',
          ...address,
          changes: forward,
          ...(markdownChanges?.length ? { markdownChanges } : {}),
          ...(operation ? { operation } : {}),
        },
        inverse: {
          kind: 'anchors',
          ...address,
          changes: inverse,
          ...(markdownInverse?.length ? { markdownChanges: markdownInverse } : {}),
          ...(inverseOperation ? { operation: inverseOperation } : {}),
        },
      },
      mode
    );
    if (address.documentId === this.#active.id) this.#emitHistory();
  }

  #commitAnchorChanges(address: CanvasDocumentAddress, changes: readonly CanvasAnchorChange[]) {
    return this.#contentCommits.run(() => {
      const page = this.#documents.get(address.documentId)?.pages.get(address.pageId);
      if (!page || changes.length === 0) return;
      const inverse = this.#inverseAnchorChanges(page, changes);
      this.runTransactionAt(address, () => {
        this.#applyAnchorChanges(page, changes);
      });
      this.#captureAnchorHistory(address, changes, inverse, 'save');
      this.#emitMutation({ kind: 'anchors', ...address, changes });
    });
  }

  #refreshAnchorsAfterContent(
    page: CanvasPageRuntime,
    getCell: (point: Point) => GridCell | undefined,
    moved?: Readonly<{
      ids: readonly string[];
      overwrittenIds?: readonly string[];
      delta: Point;
    }>,
    changedRows?: ReadonlySet<number>
  ): CanvasAnchorChange[] {
    const movedIds = new Set(moved?.ids);
    const overwrittenIds = new Set(moved?.overwrittenIds);
    const anchors: CanvasAnchor[] = [];
    const updates = new Map<string, CanvasAnchorChange>();
    const removedIds = new Set<string>();
    page.anchors.forEach((raw, id) => {
      const anchor = readCanvasAnchor(raw);
      if (!anchor) return;
      anchors.push(anchor);
      if (anchor.detached) return;
      if (changedRows && !changedRows.has(anchor.point.y)) return;
      const point =
        movedIds.has(id) && moved
          ? { x: anchor.point.x + moved.delta.x, y: anchor.point.y + moved.delta.y }
          : anchor.point;
      if (!getCell(point)?.char.trim()) {
        removedIds.add(id);
        return;
      }
      const next = overwrittenIds.has(id)
        ? { ...anchor, point, detached: true }
        : { ...anchor, point };
      if (!areJsonValuesEqual(anchor, next)) {
        updates.set(id, { id, value: next });
      }
    });
    const candidates = anchors.map((anchor) => updates.get(anchor.id)?.value ?? anchor);
    for (const change of removeCanvasAnchorsPromotingChildren(candidates, removedIds)) {
      updates.set(change.id, change);
    }
    const changes = [...updates.values()];
    this.#applyAnchorChanges(page, changes);
    return changes;
  }

  #createInverseCellPlaneOperation(
    document: CanvasYDocument,
    page: CanvasPageRuntime,
    operation: CellPlaneOperation
  ) {
    const bounds = {
      x: operation.bounds.x - 1,
      y: operation.bounds.y,
      width: operation.bounds.width + 2,
      height: operation.bounds.height,
    };
    const before = this.#ensurePageIndex(document, page).materialize(bounds);
    const bootstrap = gridEntriesToCellPlaneOperation(
      `history-base:${document.doc.clientID}:${this.#operationSequence++}`,
      Array.from(before)
    );
    const projection = new CellPlaneIndex([...(bootstrap ? [bootstrap] : []), operation]);
    const after = projection.materialize(bounds);
    projection.dispose();
    const keys = new Set([...before.keys(), ...after.keys()]);
    const changes = new Map<string, { before?: GridCell; after?: GridCell }>();
    keys.forEach((key) => {
      const previous = before.get(key);
      const next = after.get(key);
      if (!areJsonValuesEqual(previous, next)) {
        changes.set(key, { before: next, after: previous });
      }
    });
    return gridChangesToCellPlaneOperation(
      `history:${document.doc.clientID}:${this.#operationSequence++}`,
      changes
    );
  }

  #projectOperationCells(
    document: CanvasYDocument,
    page: CanvasPageRuntime,
    operation: CellPlaneOperation
  ) {
    const bounds = {
      x: operation.bounds.x - 1,
      y: operation.bounds.y,
      width: operation.bounds.width + 2,
      height: operation.bounds.height,
    };
    const reader = this.#ensurePageIndex(document, page);
    const before = reader.materialize(bounds);
    const bootstrap = gridEntriesToCellPlaneOperation(
      `anchor-projection:${document.doc.clientID}:${this.#operationSequence++}`,
      Array.from(before)
    );
    const projection = new CellPlaneIndex([...(bootstrap ? [bootstrap] : []), operation]);
    return {
      getCell: (point: Point) =>
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height
          ? projection.getCell(point)
          : reader.getCell(point),
      dispose: () => projection.dispose(),
    };
  }

  #applyMutationEnvelope(envelope: CanvasMutationEnvelope) {
    const document = this.#documents.get(envelope.documentId);
    if (!document) return;
    if (envelope.kind === 'cell-plane') {
      const page = document.pages.get(envelope.pageId);
      if (!page || page.descriptor.kind !== 'cell-plane') return;
      document.doc.transact(
        () => {
          page.operations.push([
            document.operationFormat === 'legacy'
              ? toLegacyCellPlaneOperation(envelope.operation)
              : envelope.operation,
          ]);
          this.#applyMarkdownBlockChanges(page, envelope.markdownChanges ?? []);
        },
        HISTORY_IGNORED_ORIGIN
      );
      this.#emitMutation(envelope);
      return;
    }
    if (envelope.kind === 'anchors') {
      const page = document.pages.get(envelope.pageId);
      if (!page) return;
      document.doc.transact(() => {
        if (envelope.operation)
          page.operations.push([
            document.operationFormat === 'legacy'
              ? toLegacyCellPlaneOperation(envelope.operation)
              : envelope.operation,
          ]);
        this.#applyAnchorChanges(page, envelope.changes);
        this.#applyMarkdownBlockChanges(page, envelope.markdownChanges ?? []);
      }, HISTORY_IGNORED_ORIGIN);
      this.#emitMutation(envelope);
      return;
    }
    if (envelope.kind === 'page-metadata') {
      document.doc.transact(() => {
        document.root.pages.set(envelope.page.id, envelope.page);
      }, HISTORY_IGNORED_ORIGIN);
      this.#syncDocumentPages(document);
      this.#emitMutation(envelope);
      return;
    }
    if (envelope.kind === 'page-upsert') {
      document.doc.transact(() => {
        const current = readCanvasYPage(document.root, envelope.page.id);
        if (current) {
          current.operations.delete(0, current.operations.length);
        }
        createCanvasYPage(
          document.root,
          envelope.page,
          `history:${document.id}:${this.#operationSequence++}`
        );
      }, HISTORY_IGNORED_ORIGIN);
      this.#syncDocumentPages(document);
      this.#emitMutation(envelope);
      return;
    }
    if (envelope.kind === 'page-delete') {
      document.doc.transact(() => {
        readCanvasYPage(document.root, envelope.pageId)?.anchors.clear();
        readCanvasYPage(document.root, envelope.pageId)?.markdownBlocks.clear();
        document.root.pages.delete(envelope.pageId);
        const index = document.root.pageOrder.toArray().indexOf(envelope.pageId);
        if (index >= 0) document.root.pageOrder.delete(index, 1);
      }, HISTORY_IGNORED_ORIGIN);
      this.#syncDocumentPages(document);
      this.#emitMutation(envelope);
      return;
    }
    document.doc.transact(() => {
      document.root.pageOrder.delete(0, document.root.pageOrder.length);
      document.root.pageOrder.push([...envelope.pageIds]);
      writeCanvasDocumentMetadata(document.root, document.id, envelope.mode, envelope.activePageId);
    }, HISTORY_IGNORED_ORIGIN);
    this.#syncDocumentPages(document);
    this.#emitMutation(envelope);
  }

  #historyKey(address: CanvasDocumentAddress) {
    return `${address.documentId}\u0000${address.pageId}`;
  }

  #replayHistoryAt<Result>(documentId: string, replay: () => Result): Result {
    const document = this.#documents.get(documentId);
    if (!document) throw new Error(`Canvas document not found: ${documentId}`);
    let result!: Result;
    this.#historyReplayDepth++;
    try {
      document.doc.transact(() => {
        result = replay();
      }, HISTORY_IGNORED_ORIGIN);
    } finally {
      this.#historyReplayDepth--;
    }
    return result;
  }

  #clearDocumentHistory(document: CanvasYDocument) {
    document.pages.forEach((_page, pageId) => {
      this.#historyJournal.clear(
        this.#historyKey({
          documentId: document.id,
          pageId,
        })
      );
    });
  }

  #emitHistory() {
    this.#contentCommits.deferUntilCommitted(this.#publishHistory);
  }
  #publishHistory = () => {
    const availability = this.getHistoryAvailability();
    this.#historyListeners.forEach((listener) => listener(availability));
  };

  #emitMutation(envelope: CanvasMutationEnvelope, inverse?: CellPlaneOperation | null) {
    this.#pendingMutations.push([envelope, inverse]);
    this.#contentCommits.deferUntilCommitted(this.#publishMutations);
  }
  #publishMutations = () => {
    const pending = this.#pendingMutations.splice(0);
    for (const [envelope, inverse] of pending)
      this.#mutationListeners.forEach((listener) => listener(envelope, inverse));
  };

  #readDocumentMode(document: CanvasYDocument): CanvasMode {
    const mode = document.root.meta.get('mode');
    return mode === 'freeform' || mode === 'slide' ? mode : 'freeform';
  }

  #assertActive() {
    if (this.#disposed) throw new Error('CanvasDocumentRegistry is disposed');
  }
}
