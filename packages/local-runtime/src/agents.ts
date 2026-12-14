import type { CellPlaneOperation } from '@chardesk/cell-plane';
import type { CellRect } from '@chardesk/cell-core';
import type { TerminalCanvas } from './model.ts';

export type AgentIdentity = { id: string; name: string };
type CanvasActivityTarget = Readonly<{
  canvasId: string;
  documentId: string;
  pageId: string;
  version: string;
  agent: Readonly<AgentIdentity>;
  bounds: Readonly<{ x: number; y: number; width: number; height: number }>;
}>;
export type CanvasMutationActivityEvent = CanvasActivityTarget &
  Readonly<{
    before: CellPlaneOperation;
    after: CellPlaneOperation;
  }> &
  (
    | Readonly<{ kind: 'write' | 'render' | 'erase' | 'fill'; writtenCells: number }>
    | Readonly<{ kind: 'code' | 'restore'; previewKey?: string }>
  );
export type CanvasHistoryActivityEvent = CanvasActivityTarget &
  Readonly<{ kind: 'history'; operation: 'show' | 'preview-revert'; previewKey?: string }>;
export type CanvasActivityEvent =
  | (CanvasActivityTarget & Readonly<{ kind: 'read'; historical?: true }>)
  | (CanvasActivityTarget & Readonly<{ kind: 'search' }>)
  | (CanvasActivityTarget & Readonly<{ kind: 'code-preview'; regions: readonly CellRect[]; previewKey?: string }>)
  | CanvasHistoryActivityEvent
  | CanvasMutationActivityEvent;

export function observationRegions(event: Pick<CanvasActivityTarget, 'bounds'> &
  ({ kind: 'code-preview'; regions: readonly CellRect[] } | { kind: Exclude<CanvasActivityEvent['kind'], 'code-preview'> })
): readonly CellRect[] {
  return event.kind === 'code-preview' ? event.regions : [event.bounds];
}

export function observeCanvasMutation<T>(
  documents: TerminalCanvas['documents'],
  address: Pick<CanvasActivityTarget, 'documentId' | 'pageId'>,
  observe: boolean,
  commit: () => T
) {
  let transition: Pick<CanvasMutationActivityEvent, 'before' | 'after'> | undefined;
  const stop = observe
    ? documents.subscribeMutations((event, inverse) => {
        if (
          (event.kind === 'cell-plane' || event.kind === 'anchors') &&
          event.operation &&
          inverse &&
          event.documentId === address.documentId &&
          event.pageId === address.pageId
        )
          transition = { before: inverse, after: event.operation };
      })
    : undefined;
  try {
    const receipt = commit();
    return { receipt, transition };
  } finally {
    stop?.();
  }
}
export function parseAgentIdentity(value: unknown): AgentIdentity | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected an agent identity.');
  const { id, name = id } = value as Record<string, unknown>;
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(name)
  )
    throw new Error(
      'Agent ID must be 1–128 ASCII letters, digits, dots, underscores, colons or hyphens; name must be 1–80 visible characters.'
    );
  return { id, name: name.trim() };
}

export type AgentActivityStatus = 'working' | 'completed' | 'failed' | 'interrupted';
export type AgentInvocation = { argv?: string[]; input?: Record<string, unknown> };
export type AgentInvocationDetails = { argv: string[] | null; input: string | null };
export function parseAgentInvocation(value: unknown): AgentInvocation | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected invocation metadata.');
  const { argv, input } = value as Record<string, unknown>;
  if (
    argv !== undefined &&
    (!Array.isArray(argv) ||
      argv.length > 256 ||
      !argv.every((arg) => typeof arg === 'string') ||
      argv.join('').length > 65536)
  )
    throw new Error('Invalid command arguments.');
  if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input)))
    throw new Error('Expected invocation input object.');
  return {
    ...(argv ? { argv: [...(argv as string[])] } : {}),
    ...(input ? { input: input as Record<string, unknown> } : {}),
  };
}
export type CanvasAgentActivity = {
  id: number;
  canvasId: string;
  agentId: string;
  name: string;
  operation: string;
  status: AgentActivityStatus;
  startedAt: number;
  updatedAt: number;
  revision: number;
  readRevision: number;
};
export type ActivityReceipt = { id: number; revision: number };
export type AgentCallUpdate = {
  canvasId: string;
  id: number;
  agentId: string;
  operation: string;
  startedAt: number;
  updatedAt: number;
  status: AgentActivityStatus;
};
export interface AgentInboxStorage {
  create(
    canvasId: string,
    identity: AgentIdentity,
    operation: string,
    now: number,
    invocation?: AgentInvocation
  ): number;
  details(canvasId: string, id: number): AgentInvocationDetails | undefined;
  finish(id: number, status: Exclude<AgentActivityStatus, 'working'>, now: number): void;
  list(canvasId: string, read: boolean, limit: number, offset: number): CanvasAgentActivity[];
  count(canvasId: string, read: boolean): number;
  markRead(canvasId: string, seen: readonly ActivityReceipt[]): void;
  markAllRead(canvasId: string): void;
  close(): void;
}

export class CanvasAgents {
  #store?: AgentInboxStorage;
  #listeners = new Set<() => void>();
  #activityListeners = new Set<(event: CanvasActivityEvent) => void>();
  #callListeners = new Set<(event: AgentCallUpdate) => void>();
  #disposed = false;
  error?: string;
  constructor(
    readonly path: string,
    createStore: () => AgentInboxStorage,
    private now = Date.now
  ) {
    try {
      this.#store = createStore();
    } catch (error) {
      this.error = String(error);
    }
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  subscribeActivity(listener: (event: CanvasActivityEvent) => void) {
    this.#activityListeners.add(listener);
    return () => {
      this.#activityListeners.delete(listener);
    };
  }
  subscribeCalls(listener: (event: AgentCallUpdate) => void) {
    this.#callListeners.add(listener);
    return () => { this.#callListeners.delete(listener); };
  }
  #publishCall(event: AgentCallUpdate) {
    for (const listener of this.#callListeners) {
      try { listener(event); } catch { continue; }
    }
  }
  get hasActivityListeners() {
    return this.#activityListeners.size > 0;
  }
  publishActivity(event: CanvasActivityEvent) {
    if (this.#disposed) return;
    for (const listener of this.#activityListeners) {
      try {
        listener(event);
      } catch {
        /* empty */
      }
    }
  }
  #emit() {
    for (const listener of this.#listeners) listener();
  }
  #access<T>(action: (store: AgentInboxStorage) => T, fallback: T, clearError = false): T {
    if (this.#disposed || !this.#store) return fallback;
    try {
      const result = action(this.#store);
      if (clearError) this.error = undefined;
      return result;
    } catch (error) {
      const message = String(error);
      if (this.error !== message) {
        this.error = message;
        this.#emit();
      }
      return fallback;
    }
  }
  list(canvasId: string, read = false, limit = 50, offset = 0) {
    return this.#access((store) => store.list(canvasId, read, limit, offset), []);
  }
  count(canvasId: string, read = false) {
    return this.#access((store) => store.count(canvasId, read), 0);
  }
  details(canvasId: string, id: number) {
    return this.#access((store) => store.details(canvasId, id), undefined);
  }
  begin(
    canvasId: string,
    identity: AgentIdentity,
    operation: string,
    invocation?: AgentInvocation
  ): ((status?: Exclude<AgentActivityStatus, 'working'>) => void) & { activityId?: number } {
    const startedAt = this.now();
    const id = this.#access(
      (store) => store.create(canvasId, identity, operation, startedAt, invocation),
      null,
      true
    );
    if (id === null) return () => {};
    const call = { canvasId, id, agentId: identity.id, operation, startedAt };
    this.#publishCall({ ...call, status: 'working', updatedAt: startedAt });
    this.#emit();
    let finished = false;
    const finish = (status: Exclude<AgentActivityStatus, 'working'> = 'completed') => {
      if (finished || this.#disposed) return;
      finished = true;
      const updatedAt = Math.max(startedAt, this.now());
      const saved = this.#access((store) => {
        store.finish(id, status, updatedAt);
        return true;
      }, false, true);
      if (saved) this.#publishCall({ ...call, status, updatedAt });
      this.#emit();
    };
    return Object.assign(finish, { activityId: id });
  }
  markRead(canvasId: string, seen: readonly ActivityReceipt[]) {
    if (!seen.length) return true;
    const saved = this.#access(
      (store) => {
        store.markRead(canvasId, seen);
        return true;
      },
      false,
      true
    );
    if (saved) this.#emit();
    return saved;
  }
  markAllRead(canvasId: string) {
    const saved = this.#access(
      (store) => {
        store.markAllRead(canvasId);
        return true;
      },
      false,
      true
    );
    if (saved) this.#emit();
    return saved;
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#listeners.clear();
    this.#activityListeners.clear();
    this.#callListeners.clear();
    try {
      this.#store?.close();
    } catch (error) {
      this.error = String(error);
    }
  }
}
