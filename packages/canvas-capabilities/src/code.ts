import type { AgentToolDefinition, AgentToolExecutionContext } from './types.ts';
import { newAsyncContext, type QuickJSHandle } from 'quickjs-emscripten';
import { CANVAS_CODE_TOOL, CANVAS_CODE_TOOL_NAME } from './definitions.ts';
import { inputContractFailure } from './inputContractFailure.ts';
import { canvasRecoveryProperties, type CanvasRecovery } from './contracts.mjs';
import { isCanvasReadViewport } from '@chardesk/editor-core/viewport';
import { invalidCanvasBounds, normalizeCanvasRegionInput } from './regionInput.ts';
import { ToolReferenceScopeError } from './toolReferences.ts';

type Capability = (input: Record<string, unknown>) => Promise<unknown>;
export type CanvasCodeDependencies = Readonly<{
  clipboard?: { readText(): Promise<string>; writeText(text: string): Promise<void> };
  onClipboardWrite?: () => void;
  read: AgentToolDefinition;
  search: AgentToolDefinition;
  write: AgentToolDefinition;
  erase?: AgentToolDefinition;
  fill?: AgentToolDefinition;
  manage: AgentToolDefinition;
  previewWrite?: AgentToolDefinition;
  draft?: boolean;
  resolveCanvasId?: (id: string) => string;
  resolveReferences?: (input: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;
  presentReferences?: (name: string, result: unknown) => unknown;
  history?: {
    beginCheckpoint?: (
      operationId?: string,
      canvasId?: string
    ) => { commit: (() => void) | (() => { changed: boolean; operationId?: string }); cancel: () => void };
    undoOperation?: (operationId: string) => boolean;
  };
}>;

const SCRIPT_FILE = 'chardesk-canvas-code.js';
const canvasRecovery = (record: Record<string, unknown>): CanvasRecovery => {
  const details: CanvasRecovery = {};
  for (const key of Object.keys(canvasRecoveryProperties) as (keyof CanvasRecovery)[]) {
    const value = record[key];
    if (key === 'nextViewport') {
      if (isCanvasReadViewport(value)) details[key] = value;
    } else if (key === 'fields') {
      if (Array.isArray(value) && value.every(field => typeof field === 'string')) details[key] = value;
    } else if (typeof value === 'string') details[key] = value;
  }
  return details;
};

class CanvasCodeScriptError extends Error {
  readonly diagnostic: CanvasRecovery & {
    name: string;
    message: string;
    code?: string;
    frames: { line: number; column?: number }[];
  };
  readonly phase: 'evaluate' | 'capability';
  constructor(value: unknown, scriptLines: number, lineOffset: number) {
    const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const message =
      typeof record.message === 'string'
        ? record.message
        : typeof value === 'string'
          ? value
          : 'Canvas code rejected.';
    super(message);
    this.phase = record.phase === 'capability' ? 'capability' : 'evaluate';
    const frames = Array.from(
      String(record.stack ?? '').matchAll(/chardesk-canvas-code\.js:(\d+)(?::(\d+))?/g)
    )
      .map((match) => ({
        line: Number(match[1]) - lineOffset,
        ...(match[2] ? { column: Number(match[2]) } : {}),
      }))
      .filter((frame) => frame.line > 0 && frame.line <= scriptLines)
      .slice(0, 20);
    this.diagnostic = {
      ...canvasRecovery(record),
      name: typeof record.name === 'string' ? record.name : 'ThrownValue',
      message,
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      frames,
    };
  }
}

const MAX_OPERATIONS = 128;
const MAX_RESULT_BYTES = 128 * 1024;
const DEFAULT_TIMEOUT = 2_000;
const RUNTIME_INIT_TIMEOUT = 10_000;
const createOperationId = () =>
  `op-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
let runtimeWarmup: Promise<void> | undefined;

class CanvasCodeRuntimeError extends Error {
  readonly code = 'runtime_unavailable';
  readonly cause: unknown;
  constructor(cause: unknown) {
    super(
      'Canvas Code runtime is unavailable. Retry Code Mode or use canvas_read, canvas_search, or canvas_write.'
    );
    this.name = 'CanvasCodeRuntimeError';
    this.cause = cause;
  }
}

export const warmCanvasCodeRuntime = () => {
  if (runtimeWarmup) return runtimeWarmup;
  runtimeWarmup = newAsyncContext()
    .then((context) => {
      context.dispose();
    })
    .catch((error) => {
      runtimeWarmup = undefined;
      throw error;
    });
  return runtimeWarmup;
};

const createCanvasCodeContext = async () => {
  try {
    const context = await newAsyncContext();
    return context;
  } catch (error) {
    throw new CanvasCodeRuntimeError(error);
  }
};

const awaitWithTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const errorResult = (code: string, message: string) => ({ ok: false, code, message });

class CanvasCapabilityError extends Error {
  readonly code: string;
  readonly recovery: CanvasRecovery;
  constructor(code: string, message: string, recovery: CanvasRecovery = {}) {
    super(message);
    this.code = code;
    this.recovery = recovery;
  }
}

const invoke = (
  tool: AgentToolDefinition,
  input: Record<string, unknown>,
  context?: AgentToolExecutionContext
) => (context ? tool.execute(input, context) : tool.execute(input));

const serializable = (value: unknown) => {
  try {
    const encoded = JSON.stringify(value === undefined ? null : value);
    if (!encoded || new TextEncoder().encode(encoded).byteLength > MAX_RESULT_BYTES)
      return { value: null, truncated: true };
    return { value: JSON.parse(encoded) as unknown, truncated: false };
  } catch {
    return { value: null, truncated: true };
  }
};

type QuickJSContext = Awaited<ReturnType<typeof newAsyncContext>>;
const MAX_BRIDGE_DEPTH = 32;
const MAX_BRIDGE_KEYS = 4096;
type PersistenceState = 'saved' | 'pending' | 'failed' | 'unavailable';
const persistenceRank: Record<PersistenceState, number> = {
  saved: 0,
  unavailable: 1,
  pending: 2,
  failed: 3,
};

const nativeToQuickJS = (
  context: QuickJSContext,
  value: unknown,
  depth = 0
): ReturnType<QuickJSContext['newObject']> => {
  if (depth > MAX_BRIDGE_DEPTH) return context.null as ReturnType<QuickJSContext['newObject']>;
  if (value === null) return context.null as ReturnType<QuickJSContext['newObject']>;
  if (value === undefined) return context.undefined as ReturnType<QuickJSContext['newObject']>;
  if (typeof value === 'string')
    return context.newString(value) as ReturnType<QuickJSContext['newObject']>;
  if (typeof value === 'number' && Number.isFinite(value))
    return context.newNumber(value) as ReturnType<QuickJSContext['newObject']>;
  if (typeof value === 'boolean')
    return (value ? context.true : context.false) as ReturnType<QuickJSContext['newObject']>;
  if (Array.isArray(value)) {
    const array = context.newArray();
    value.slice(0, MAX_BRIDGE_KEYS).forEach((item, index) => {
      const child = nativeToQuickJS(context, item, depth + 1);
      context.setProp(array, index, child);
      if (child.alive) child.dispose();
    });
    return array as ReturnType<QuickJSContext['newObject']>;
  }
  if (typeof value === 'object') {
    const object = context.newObject();
    Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_BRIDGE_KEYS)
      .forEach(([key, item]) => {
        if (!/^[A-Za-z_$][\w$]*$/u.test(key)) return;
        const child = nativeToQuickJS(context, item, depth + 1);
        context.setProp(object, key, child);
        if (child.alive) child.dispose();
      });
    return object as ReturnType<QuickJSContext['newObject']>;
  }
  return context.undefined as ReturnType<QuickJSContext['newObject']>;
};

export const createCanvasCodeTool = (
  dependencies: CanvasCodeDependencies
): AgentToolDefinition => ({
  ...CANVAS_CODE_TOOL,
  execute: async (input, executionContext) => {
    const started = performance.now();
    let executionStarted = started;
    const script = input.script;
    const mode = input.mode === undefined ? 'preview' : input.mode;
    const timeoutMs = input.timeoutMs === undefined ? DEFAULT_TIMEOUT : input.timeoutMs;
    const canvasId = input.canvasId;
    const pageId = input.pageId;
    if (
      Object.keys(input).some(
        (key) => !['script', 'canvasId', 'pageId', 'mode', 'timeoutMs', 'diagnostics'].includes(key)
      ) ||
      typeof script !== 'string' ||
      !script.trim() ||
      script.length > 32_768 ||
      (canvasId !== undefined && (typeof canvasId !== 'string' || !canvasId)) ||
      (pageId !== undefined && (typeof pageId !== 'string' || !pageId)) ||
      (mode !== 'preview' && mode !== 'apply') ||
      typeof timeoutMs !== 'number' ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 50 ||
      timeoutMs > 10_000
    ) {
      return errorResult(
        'invalid_input',
        'Expected a bounded script, mode preview|apply, and timeoutMs between 50 and 10000.'
      );
    }

    const scriptHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)))
    )
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    let operations = 0;
    let writes = 0;
    let committedOperationId: string | undefined;
    let truncated = false;
    const persistenceStates = new Set<PersistenceState>();
    const capturePersistence = (result: unknown) => {
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        const state = (result as { persistence?: unknown }).persistence;
        if (
          state === 'saved' ||
          state === 'pending' ||
          state === 'failed' ||
          state === 'unavailable'
        )
          persistenceStates.add(state);
      }
      return result;
    };
    const persistenceSummary = () =>
      [...persistenceStates].sort(
        (left, right) => persistenceRank[right] - persistenceRank[left]
      )[0];
    const checkBudget = () => {
      executionContext?.signal?.throwIfAborted();
      operations += 1;
      if (operations > MAX_OPERATIONS) throw new Error('Canvas code operation limit exceeded.');
      if (performance.now() - executionStarted > timeoutMs)
        throw new Error('Canvas code timed out.');
    };
    let undone = false;
    const checkedInput = async (name: string, raw: Record<string, unknown>) => {
      const normalized = normalizeCanvasRegionInput(name, raw);
      if (!normalized) {
        const { code, message, fields } = invalidCanvasBounds(name, raw);
        throw new CanvasCapabilityError(code, message, { fields });
      }
      const requested = normalized.canvasId;
      const targetId = typeof requested === 'string'
        ? dependencies.resolveCanvasId?.(requested) ?? requested : requested === undefined ? canvasId : requested;
      const bound = targetId === undefined ? normalized : { ...normalized, canvasId: targetId };
      if ((mode === 'apply' || dependencies.draft) && bound.canvasId !== undefined && bound.canvasId !== canvasId) {
        throw new CanvasCapabilityError('invalid_input', 'A Code call may target only one Canvas.');
      }
      let next = bound;
      try {
        if (dependencies.resolveReferences) next = await dependencies.resolveReferences(bound);
      } catch (error) {
        if (error instanceof ToolReferenceScopeError) throw new CanvasCapabilityError(error.code, error.message);
        throw error;
      }
      if (dependencies.draft && pageId !== undefined && next.pageId !== undefined && next.pageId !== pageId) {
        throw new CanvasCapabilityError('invalid_input', 'A Code call may target only one page.');
      }
      executionContext?.signal?.throwIfAborted();
      if (executionContext?.authorize) {
        try {
          executionContext.authorize(name, next);
        } catch (error) {
          throw new CanvasCapabilityError('permission_denied', error instanceof Error ? error.message : 'Canvas permission denied.');
        }
      }
      const invalid = inputContractFailure(name, next);
      if (invalid) throw new CanvasCapabilityError(invalid.code, invalid.message, { fields: invalid.fields });
      return next;
    };
    const present = (name: string, result: unknown) =>
      dependencies.presentReferences ? dependencies.presentReferences(name, result) : result;
    const call = async (tool: AgentToolDefinition, input: Record<string, unknown>) => {
      const signal = executionContext?.signal;
      const readSnapshot = tool.name === 'canvas_read' ? true : undefined;
      const result = await invoke(tool, input, checkpoint || signal || readSnapshot
        ? { ...(checkpoint ? { history: 'inherit' } : {}), signal, readSnapshot }
        : undefined);
      if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
        throw new CanvasCapabilityError(
          'code' in result && typeof result.code === 'string' ? result.code : 'operation_failed',
          'message' in result ? String(result.message) : 'Canvas operation failed.',
          canvasRecovery(result as Record<string, unknown>),
        );
      }
      if (dependencies.draft && result && typeof result === 'object' && !Array.isArray(result)) {
        const prepared = { ...result } as Record<string, unknown>;
        for (const key of ['persistence', 'persisted', 'persistedVersion', 'persistenceError', 'operationId']) {
          delete prepared[key];
        }
        return present(tool.name, prepared);
      }
      return present(tool.name, capturePersistence(result));
    };
    const scoped = (tool: AgentToolDefinition): Capability => async (raw) => {
      checkBudget();
      return call(tool, await checkedInput(tool.name, raw));
    };
    const edit = (tool: AgentToolDefinition | undefined, name: 'write' | 'erase' | 'fill'): Capability =>
      async (raw) => {
        checkBudget();
        if (!tool) throw new CanvasCapabilityError('unsupported_capability', `Canvas ${name} is unavailable.`);
        if (undone) throw new CanvasCapabilityError('invalid_input', 'Undo must run in a separate apply call.');
        const input = await checkedInput(tool.name, raw);
        writes += 1;
        if (mode === 'preview' && !dependencies.draft) {
          if (name !== 'write') return { preview: true, operation: name, ...input };
          if (!dependencies.previewWrite) throw new Error('Canvas preview renderer is unavailable.');
          return call(dependencies.previewWrite, input);
        }
        return call(tool, input);
      };
    const write = edit(dependencies.write, 'write');
    const erase = edit(dependencies.erase, 'erase');
    const fill = edit(dependencies.fill, 'fill');
    const manage = async (raw: Record<string, unknown>) => {
      checkBudget();
      const input = await checkedInput(dependencies.manage.name, raw);
      if (raw.action !== 'list' && raw.action !== 'list_pages')
        throw new CanvasCapabilityError('unsupported_capability', 'Run Canvas lifecycle changes outside Code Mode.');
      return call(dependencies.manage, input);
    };
    const undo: Capability = async (raw) => {
      checkBudget();
      const input = await checkedInput('canvas_history', { ...raw, action: 'undo' });
      if (mode !== 'apply' || writes > 0 || undone)
        throw new CanvasCapabilityError('invalid_input', 'Undo requires a separate apply call.');
      const operationId = input.operationId as string;
      if (!dependencies.history?.undoOperation?.(operationId))
        throw new CanvasCapabilityError('operation_not_undoable', 'The operation is no longer the latest Canvas edit.');
      undone = true;
      return present('canvas_history', { undone: true, operationId });
    };
    const operationId = mode === 'apply' && dependencies.history?.beginCheckpoint ? createOperationId() : undefined;
    const checkpoint =
      mode === 'apply'
        ? dependencies.history?.beginCheckpoint?.(
            operationId,
            typeof canvasId === 'string' ? canvasId : undefined
          )
        : undefined;
    let context: Awaited<ReturnType<typeof newAsyncContext>> | undefined;
    let acceptingCallbacks = true;
    let clipboardWriteStarted = false;
    let bridgeFailure: Error | undefined;
    let resultHandle: QuickJSHandle | undefined;
    const pendingHostCalls = new Set<Promise<void>>();
    const deferreds: ReturnType<QuickJSContext['newPromise']>[] = [];
    try {
      executionContext?.signal?.throwIfAborted();
      try {
        await awaitWithTimeout(
          warmCanvasCodeRuntime(),
          RUNTIME_INIT_TIMEOUT,
          'Canvas Code runtime initialization timed out.'
        );
      } catch (error) {
        throw new CanvasCodeRuntimeError(error);
      }
      const qjsContext = (context = await createCanvasCodeContext());
      executionStarted = performance.now();
      qjsContext.runtime.setMemoryLimit(32 * 1024 * 1024);
      qjsContext.runtime.setMaxStackSize(512 * 1024);
      qjsContext.runtime.setInterruptHandler(
        () => executionContext?.signal?.aborted === true || performance.now() - executionStarted > timeoutMs
      );
      const bridge = (invokeCapability: () => Promise<unknown>) => {
        const deferred = qjsContext.newPromise();
        deferreds.push(deferred);
        const task = Promise.resolve()
          .then(invokeCapability)
          .then((result) => {
            if (!acceptingCallbacks) return;
            const value = nativeToQuickJS(qjsContext, result);
            try {
              deferred.resolve(value);
            } finally {
              if (value.alive) value.dispose();
            }
          })
          .catch((error: unknown) => {
            if (!acceptingCallbacks) return;
            try {
              const value = qjsContext.newError({
                name: error instanceof Error ? error.name : 'Error',
                message: error instanceof Error ? error.message : String(error),
              });
              const code = qjsContext.newString(error instanceof CanvasCapabilityError ? error.code : 'operation_failed');
              qjsContext.setProp(value, 'code', code);
              code.dispose();
              if (error instanceof CanvasCapabilityError) {
                for (const [key, field] of Object.entries(error.recovery)) {
                  if (field === undefined) continue;
                  const handle = nativeToQuickJS(qjsContext, field);
                  qjsContext.setProp(value, key, handle);
                  handle.dispose();
                }
              }
              const phase = qjsContext.newString('capability');
              qjsContext.setProp(value, 'phase', phase);
              phase.dispose();
              try {
                deferred.reject(value);
              } finally {
                value.dispose();
              }
            } catch (failure) {
              bridgeFailure = failure instanceof Error ? failure : new Error(String(failure));
            }
          })
          .finally(() => {
            pendingHostCalls.delete(task);
          });
        pendingHostCalls.add(task);
        return deferred.handle;
      };
      const hostCall = (name: string, capability: Capability) =>
        qjsContext.newFunction(name, (inputHandle) => {
          const value: unknown = qjsContext.dump(inputHandle);
          return bridge(() => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
              checkBudget();
              throw new CanvasCapabilityError('invalid_input', 'Canvas capability input must be an object.');
            }
            return capability(value as Record<string, unknown>);
          });
        });
      const hostClipboardRead = qjsContext.newFunction('clipboardRead', () =>
        bridge(async () => {
          checkBudget();
          await checkedInput('clipboard_read', {});
          if (!dependencies.clipboard) throw new CanvasCapabilityError('unsupported_capability', 'Clipboard is unavailable.');
          return dependencies.clipboard.readText();
        })
      );
      const hostClipboardWrite = qjsContext.newFunction('clipboardWrite', (textHandle) => {
        const text = qjsContext.getString(textHandle);
        return bridge(async () => {
          checkBudget();
          await checkedInput('clipboard_write', {});
          if (mode === 'preview') return { preview: true, text };
          if (!dependencies.clipboard) throw new CanvasCapabilityError('unsupported_capability', 'Clipboard is unavailable.');
          clipboardWriteStarted = true;
          dependencies.onClipboardWrite?.();
          await dependencies.clipboard.writeText(text);
          return { written: true };
        });
      });
      qjsContext.setProp(qjsContext.global, '__read', hostCall('read', scoped(dependencies.read)));
      qjsContext.setProp(
        qjsContext.global,
        '__search',
        hostCall('search', scoped(dependencies.search))
      );
      qjsContext.setProp(qjsContext.global, '__write', hostCall('write', write));
      qjsContext.setProp(qjsContext.global, '__erase', hostCall('erase', erase));
      qjsContext.setProp(qjsContext.global, '__fill', hostCall('fill', fill));
      qjsContext.setProp(qjsContext.global, '__manage', hostCall('manage', manage));
      qjsContext.setProp(qjsContext.global, '__undo', hostCall('undo', undo));
      qjsContext.setProp(qjsContext.global, '__clipboardRead', hostClipboardRead);
      qjsContext.setProp(qjsContext.global, '__clipboardWrite', hostClipboardWrite);
      const preamble = `(async () => {
const read = async (input = {}) => {
  const { snapshot, ...result } = await __read(input);
  const viewport = result.viewport?.slice();
  const level = result.level;
  const exact = () => {
    if (level !== 'exact') {
      const error = new RangeError('Read at the exact level to access rows, columns, or cells.');
      error.code = 'read_limit';
      error.nextViewport = result.nextViewport;
      throw error;
    }
    if (!snapshot) throw new Error('Canvas snapshot is unavailable.');
    return snapshot;
  };
  Object.defineProperties(result, {
    rows: { value: () => exact().rows.slice() },
    cells: { value: () => exact().cells.map(cell => JSON.parse(JSON.stringify(cell))) },
    columns: { value: () => {
      const cells = exact().cells;
      if (!viewport) return [];
      const [x, y, width, height] = viewport;
      const columns = Array.from({ length: width }, (_, dx) =>
        Array.from({ length: height }, (_, dy) => ({ x: x + dx, y: y + dy, kind: 'empty' }))
      );
      for (const cell of cells) {
        const row = cell.y - y;
        for (let offset = 0; offset < cell.width; offset++) {
          const column = columns[cell.x + offset - x];
          if (!column || row < 0 || row >= height) continue;
          column[row] = offset ? { x: cell.x + offset, y: cell.y, kind: 'continuation', anchor: [cell.x, cell.y] }
            : { ...JSON.parse(JSON.stringify(cell)), kind: 'cell' };
        }
      }
      return columns;
    } },
  });
  return result;
};
const withOrigin = (origin) => {
  const invalidCoordinate = (message) => Object.assign(new RangeError(message), { code: 'invalid_input' });
  if (!Array.isArray(origin) || origin.length !== 2 ||
      !Number.isSafeInteger(origin[0]) || !Number.isSafeInteger(origin[1])) {
    throw invalidCoordinate('Expected origin [x,y] in safe integer Cells.');
  }
  const [originX, originY] = origin;
  const translate = (operation, fields) => async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return await operation(input);
    const absolute = { ...input };
    for (const field of fields) {
      const value = absolute[field];
      if (value === undefined) continue;
      const length = field === 'at' ? 2 : 4;
      if (!Array.isArray(value) || value.length !== length ||
          !Number.isSafeInteger(value[0]) || !Number.isSafeInteger(value[1])) {
        throw invalidCoordinate('Expected ' + field + ' to start with safe integer Cell coordinates.');
      }
      const x = originX + value[0];
      const y = originY + value[1];
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
        throw invalidCoordinate('Resolved Canvas coordinates exceed the safe integer range.');
      }
      absolute[field] = [x, y, ...value.slice(2)];
    }
    return await operation(absolute);
  };
  return Object.freeze({
    read: translate(read, ['bounds', 'viewport']),
    search: translate(__search, ['bounds', 'viewport']),
    write: translate(__write, ['at']),
    erase: translate(__erase, ['bounds', 'at']),
    fill: translate(__fill, ['bounds', 'at']),
  });
};
const canvas = Object.freeze({ read, search: async (input = {}) => await __search(input), write: async (input) => await __write(input), erase: async (input) => await __erase(input), fill: async (input) => await __fill(input), withOrigin, manage: async (input = {}) => await __manage(input), undo: async (input) => await __undo(input), clipboard: Object.freeze({ readText: () => __clipboardRead(), writeText: async (text) => await __clipboardWrite(text) }) });
`;
      const lineOffset = preamble.split('\n').length - 1;
      const source = preamble + script + '\n})()';
      const evaluation = await qjsContext.evalCodeAsync(source, SCRIPT_FILE);
      if (evaluation.error) {
        const failure: unknown = qjsContext.dump(evaluation.error);
        if (evaluation.error.alive) evaluation.error.dispose();
        throw new CanvasCodeScriptError(failure, script.split('\n').length, lineOffset);
      }
      if (!('value' in evaluation)) throw new Error('Canvas code could not be evaluated.');
      const rawHandle = (resultHandle = evaluation.value);
      let dumped = qjsContext.dump(rawHandle.dup()) as
        { type?: string; value?: unknown; error?: unknown } | unknown;
      while (
        (pendingHostCalls.size > 0 ||
          qjsContext.runtime.hasPendingJob() ||
          (dumped &&
            typeof dumped === 'object' &&
            (dumped as { type?: string }).type === 'pending')) &&
        performance.now() - executionStarted <= timeoutMs
      ) {
        executionContext?.signal?.throwIfAborted();
        if (bridgeFailure) throw bridgeFailure;
        const jobs = qjsContext.runtime.executePendingJobs(-1);
        if (jobs.error) {
          const error: unknown = qjsContext.dump(jobs.error);
          jobs.error.dispose();
          throw new CanvasCodeScriptError(error, script.split('\n').length, lineOffset);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        dumped = qjsContext.dump(rawHandle.dup()) as
          { type?: string; value?: unknown; error?: unknown } | unknown;
      }
      if (
        pendingHostCalls.size > 0 ||
        (dumped && typeof dumped === 'object' && (dumped as { type?: string }).type === 'pending')
      )
        throw new Error('Canvas code timed out.');
      if (
        dumped &&
        typeof dumped === 'object' &&
        (dumped as { type?: string }).type === 'rejected'
      ) {
        throw new CanvasCodeScriptError(
          (dumped as { error?: unknown }).error,
          script.split('\n').length,
          lineOffset
        );
      }
      const rawResult =
        dumped && typeof dumped === 'object' && (dumped as { type?: string }).type === 'fulfilled'
          ? (dumped as { value: unknown }).value
          : dumped;
      const result = serializable(rawResult);
      truncated = result.truncated;
      if (bridgeFailure) throw bridgeFailure;
      executionContext?.signal?.throwIfAborted();
      const receipt = checkpoint?.commit();
      committedOperationId = receipt ? receipt.operationId : writes > 0 ? operationId : undefined;
      return {
        mode,
        scriptHash,
        result: result.value,
        ...(receipt && writes > 0 ? { changed: receipt.changed } : {}),
        ...(committedOperationId ? { operationId: committedOperationId } : {}),
        ...(persistenceSummary() ? { persistence: persistenceSummary() } : {}),
        operations,
        writes,
        durationMs: performance.now() - started,
        truncated,
      };
    } catch (error) {
      checkpoint?.cancel();
      if (error instanceof CanvasCodeRuntimeError) {
        return {
          ok: false,
          code: error.code,
          phase: 'load',
          scriptHash,
          mutationState: 'none',
          error: { name: error.name, message: error.message, frames: [] },
          retryable: true,
          message: error.message,
          fallbackTools: [
            'canvas_read',
            'canvas_search',
            'canvas_write',
            'canvas_erase',
            'canvas_fill',
            'canvas_history',
          ],
        };
      }
      return {
        ...errorResult(
          executionContext?.signal?.aborted ? 'request_cancelled' : 'execution_failed',
          executionContext?.signal?.aborted ? 'Canvas Code cancelled.' : error instanceof Error ? error.message : 'Canvas code failed.'
        ),
        scriptHash,
        phase: error instanceof CanvasCodeScriptError ? error.phase : 'runtime',
        error:
          error instanceof CanvasCodeScriptError
            ? error.diagnostic
            : {
                name: error instanceof Error ? error.name : 'ThrownValue',
                message: error instanceof Error ? error.message : String(error),
                frames: [],
              },
        operations,
        writes,
        mutationState:
          clipboardWriteStarted || (!dependencies.draft && (pendingHostCalls.size > 0 || undone || (mode === 'apply' && writes > 0)))
            ? 'inspect'
            : mode === 'preview' && writes > 0
              ? 'preview'
              : 'none',
        ...(pendingHostCalls.size > 0 && (!dependencies.draft || clipboardWriteStarted)
          ? { pendingHostCalls: pendingHostCalls.size, executionUnknown: true }
          : {}),
      };
    } finally {
      acceptingCallbacks = false;
      for (const deferred of deferreds) if (deferred.alive) deferred.dispose();
      if (resultHandle?.alive) resultHandle.dispose();
      context?.dispose();
    }
  },
});

export { CANVAS_CODE_TOOL_NAME };
