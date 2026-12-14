import { HUMAN_EDIT_INTERVAL_MS } from './replay-data.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { cellPlanePatchToOperation, decodeCellPlaneOperationRows, gridChangesToCellPlaneOperation, isCellPlaneOperation } from '@chardesk/cell-plane';
import { readCanvasAnchor } from '@chardesk/editor-core/canvasAnchorModel';
import { readMarkdownBlock } from '@chardesk/editor-core/markdownBlocks';
import type { CanvasMutationEnvelope } from '@chardesk/editor-core/canvasMutationEnvelope';
import type { CanvasDocumentDraft } from '@chardesk/editor-core/canvasDocumentModel';
import type { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import type { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { historyActor, withHistoryActor } from '../../packages/local-runtime/src/canvasHistory.ts';
import type { ReplayVersion } from './replay-recording.ts';

type PageMutation = Extract<CanvasMutationEnvelope, { kind: 'anchors' | 'cell-plane' }>;
export type ReplayEditConnection = { url: string; token: string };
export { HUMAN_EDIT_INTERVAL_MS };

export function readReplayEditConnection(value: unknown): ReplayEditConnection | undefined {
  const connection = value as Partial<ReplayEditConnection> | undefined;
  if (typeof connection?.token !== 'string' || !/^[a-f0-9]{64}$/.test(connection.token) ||
      typeof connection.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\/replay-edit$/.test(connection.url)) return;
  return { url: connection.url, token: connection.token };
}

type EditPacket = {
  baseVersion: string;
  id: string;
  typingGroup?: string;
  action: 'edit' | 'paste' | 'undo' | 'redo';
  mutation: PageMutation;
};

function readChanges<T extends { id: string }>(value: unknown, parse: (value: unknown) => T | null) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid Canvas metadata changes.');
  return value.map((change: { id?: unknown; value?: unknown } | null) => {
    const id = change?.id;
    if (typeof id !== 'string' || !id) throw new Error('Invalid Canvas metadata ID.');
    if (change?.value === null) return { id, value: null };
    const parsed = parse(change?.value);
    if (!parsed || parsed.id !== id) throw new Error('Invalid Canvas metadata.');
    return { id, value: parsed };
  });
}

function readMutation(value: PageMutation, address: Pick<PageMutation, 'documentId' | 'pageId'>): PageMutation {
  if (value?.kind !== 'anchors' && value?.kind !== 'cell-plane')
    throw new Error('Invalid Live Canvas edit.');
  let operation;
  if (value.operation) {
    if (!isCellPlaneOperation(value.operation) || !('rows' in value.operation))
      throw new Error('Invalid Live Canvas cell operation.');
    operation = cellPlanePatchToOperation(value.operation.id, { rows: value.operation.rows });
    if (!operation) throw new Error('Empty Live Canvas cell operation.');
  }
  const markdownChanges = readChanges(value.markdownChanges, readMarkdownBlock);
  if (value.kind === 'anchors')
    return { ...address, kind: 'anchors', operation: operation ?? undefined,
      changes: readChanges(value.changes, readCanvasAnchor), markdownChanges };
  if (!operation) throw new Error('Missing Live Canvas cell operation.');
  return { ...address, kind: 'cell-plane', operation, markdownChanges };
}

export function replayEditEndpoint(workspace: TerminalWorkspace) {
  return {
    token: randomBytes(32).toString('hex'),
    async commit(input: unknown, signal: AbortSignal) {
      const packet = input as EditPacket | null;
      if (typeof packet?.baseVersion !== 'string' || typeof packet.id !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(packet.id) ||
          (packet.typingGroup !== undefined && !/^[a-f0-9-]{36}$/.test(packet.typingGroup)) ||
          !['edit', 'paste', 'undo', 'redo'].includes(packet.action))
        throw new Error('Invalid Live Canvas edit.');
      const file = workspace.requireActive();
      const address = file.address!;
      const mutation = readMutation(packet.mutation, address);
      signal.throwIfAborted();
      file.writeGuard?.();
      const version = withHistoryActor({
        action: packet.action, human: { id: packet.id, typingGroup: packet.typingGroup },
      }, () => workspace.model.documents.commitEditorMutationAt(address, mutation, packet.baseVersion));
      await workspace.saveFile(file);
      return { version };
    },
  };
}

export class ReplayEditor {
  readonly #id = randomUUID();
  #connection?: ReplayEditConnection;
  #loadedFrom?: string;
  #version?: string;
  #pending = 0;
  #sending: Promise<void> = Promise.resolve();
  #failed = false;
  #synchronizing = false;
  #typing?: { group: string; x: number; y: number; at: number };
  #detach: () => void;
  constructor(private readonly canvas: CanvasSurface,
    private readonly failed: (connection: ReplayEditConnection, error: unknown) => void) {
    const model = canvas.model;
    this.#detach = model.documents.subscribeMutations((mutation) => {
      if (!this.active || this.#synchronizing || (mutation.kind !== 'cell-plane' && mutation.kind !== 'anchors')) return;
      const intent = model.editIntent;
      const name = historyActor()?.action;
      const action = intent?.kind === 'paste' ? 'paste' : name === 'undo' || name === 'redo' ? name : 'edit';
      const now = Date.now();
      const previous = this.#typing;
      const nextGroup = intent?.kind === 'typing'
        ? previous?.x === intent.from.x && previous.y === intent.from.y && now - previous.at <= HUMAN_EDIT_INTERVAL_MS
          ? previous.group : randomUUID()
        : undefined;
      this.#typing = intent?.kind === 'typing' ? { group: nextGroup!, ...intent.to, at: now } : undefined;
      const operation = mutation.operation;
      const wire = operation && 'payload' in operation
        ? { ...mutation, operation: { id: operation.id, bounds: operation.bounds, rows: decodeCellPlaneOperationRows(operation) } }
        : mutation;
      this.#enqueue({ id: this.#id, typingGroup: nextGroup, action, mutation: wire });
    });
  }
  get active() { return this.#connection !== undefined && !this.#failed; }
  get pending() { return this.#pending !== 0; }
  get version() { return this.#version; }
  enable(connection: ReplayEditConnection) {
    this.#connection = connection;
    this.#loadedFrom = connection.token;
    this.#failed = false;
  }
  awaitingVersion(connection: ReplayEditConnection, versions: readonly ReplayVersion[]) {
    return connection.token === this.#loadedFrom && this.#version !== undefined &&
      !versions.some(({ version }) => version === this.#version);
  }
  load(snapshot: CanvasDocumentDraft, version: string) {
    const model = this.canvas.model;
    const address = model.documents.getActiveAddress();
    const view = model.viewAt(address);
    this.#version = version;
    this.#typing = undefined;
    model.documents.resetDocument(address.documentId, {
      grid: [], mode: 'freeform', activePageId: address.pageId,
      pages: [{ ...snapshot.pages[0]!, id: address.pageId }],
    });
    this.canvas.setInspectionFrame(undefined);
    model.restoreViewAt(address, view);
  }
  update(entries: readonly ReplayVersion[]) {
    if (!entries.length) return;
    const { model } = this.canvas;
    const { type } = model.gestureState;
    if (type !== 'idle' && type !== 'selecting' && type !== 'panning') this.canvas.cancelGesture();
    const { documents } = model;
    const address = documents.getActiveAddress();
    this.#synchronizing = true;
    try {
      model.editor.transact(() => {
        for (const { version, change } of entries) {
          const operation = gridChangesToCellPlaneOperation(version, new Map(
            change.cells.map(([key, before, after]) => [key, { before: before ?? undefined, after: after ?? undefined }])
          ));
          const updates = <T extends { id: string }>(before: readonly T[], after: readonly T[]) => {
            const current = new Map(after.map(value => [value.id, value]));
            return [...before.filter(({ id }) => !current.has(id)).map(({ id }) => ({ id, value: null })),
              ...after.map(value => ({ id: value.id, value }))];
          };
          const metadata = change.metadata;
          if (operation || metadata) documents.commitEditorMutationAt(address, {
            ...address, kind: 'anchors', operation: operation ?? undefined,
            changes: metadata ? updates(metadata.before.anchors ?? [], metadata.after.anchors ?? []) : [],
            markdownChanges: metadata ? updates(metadata.before.markdownBlocks ?? [], metadata.after.markdownBlocks ?? []) : [],
          }, documents.getContentVersion(address.documentId));
          this.#version = version;
        }
      });
    } finally {
      this.#synchronizing = false;
    }
  }
  disable() {
    this.#connection = undefined;
    this.#typing = undefined;
  }
  dispose() {
    this.disable();
    this.#detach();
    return this.#sending;
  }
  #enqueue(input: Omit<EditPacket, 'baseVersion'>) {
    const connection = this.#connection!;
    this.#pending++;
    this.#sending = this.#sending.then(async () => {
      if (this.#failed) return;
      const response = await fetch(connection.url, {
        method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...input, baseVersion: this.#version }),
        signal: AbortSignal.timeout(8000),
      });
      const payload = await response.json() as { version?: string; message?: string };
      if (!response.ok || typeof payload.version !== 'string')
        throw new Error(payload.message ?? 'The Live Canvas edit was not confirmed.');
      this.#version = payload.version;
    }).catch(error => {
      this.#failed = true;
      this.failed(connection, error);
    }).finally(() => { this.#pending--; });
  }
}
