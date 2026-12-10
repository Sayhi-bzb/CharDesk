import { canvasFailure, canvasRequestIdentity, permissionFor, permissionsFor } from '@chardesk/canvas-capabilities/contracts';
import type { AgentToolExecutionContext } from '@chardesk/canvas-capabilities/types';
type LocalAgentStatus = 'idle' | 'connecting' | 'connected' | 'error';
export type LocalAgentRuntimeStatus = 'booting' | 'ready' | 'degraded' | 'unavailable';
export type LocalAgentRuntimeSnapshot = Readonly<{
  protocolVersion: 2;
  buildId: string;
  status: LocalAgentRuntimeStatus;
  persistence?: 'ready' | 'saving' | 'error';
  moduleFailure?: Readonly<{ module?: string; message: string }>;
}>;
export type LocalAgentPermission = 'inspect' | 'read' | 'search' | 'write';
export type LocalAgentPermissions = Readonly<Record<LocalAgentPermission, boolean>>;
const DEFAULT_LOCAL_AGENT_PERMISSIONS: LocalAgentPermissions = Object.freeze({ inspect: true, read: true, search: true, write: true });

type LocalAgentPort = Readonly<{
  scope: () => string | null;
  canvasId?: () => string | null;
  execute: (name: string, input: Record<string, unknown>, context?: AgentToolExecutionContext) => Promise<unknown>;
}>;

let port: LocalAgentPort | undefined;
let socket: WebSocket | undefined;
let status: LocalAgentStatus = 'idle';
let revision = 0;
const pairingKey = 'chardesk.local-agent.pairing';
const enabledKey = 'chardesk.local-agent.enabled';
const disabledKey = 'chardesk.local-agent.disabled';
const MAX_AGENT_RESPONSE_BYTES = 900 * 1024;
const DEFAULT_LOCAL_AGENT_URL = 'ws://127.0.0.1:9494/bridge';
const DEFAULT_LOCAL_AGENT_DISCOVERY_URL = 'http://127.0.0.1:9494/discover';
type Pairing = { url: string; scope: string; expiresAt: number; permissions: LocalAgentPermissions };
let retry: ReturnType<typeof setTimeout> | undefined;
let discoveryRetry: ReturnType<typeof setTimeout> | undefined;
let automatic = false;
let enabled = false;
let runtimeSnapshot: LocalAgentRuntimeSnapshot = {
  protocolVersion: 2,
  buildId: 'unknown',
  status: 'booting',
};
const readEnabled = () => {
  try { return localStorage.getItem(enabledKey) === 'true'; } catch { return enabled; }
};
const readDisabled = () => {
  try { return localStorage.getItem(disabledKey) === 'true'; } catch { return false; }
};
export function getRememberedLocalAgent(): Pairing | null {
  try {
    const saved = JSON.parse(localStorage.getItem(pairingKey) ?? 'null') as Pairing | null;
    if (saved && typeof saved.url === 'string' && typeof saved.scope === 'string'
      && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) {
      const legacyPermissions = saved.permissions ?? DEFAULT_LOCAL_AGENT_PERMISSIONS;
      if (Object.keys(DEFAULT_LOCAL_AGENT_PERMISSIONS).every((key) => typeof legacyPermissions[key as LocalAgentPermission] === 'boolean')) {
        return { ...saved, permissions: legacyPermissions };
      }
    }
    localStorage.removeItem(pairingKey);
  } catch { /* empty */ }
  return null;
}
const listeners = new Set<() => void>();
const publish = (next: LocalAgentStatus) => {
  status = next;
  revision++;
  for (const listener of listeners) listener();
};

export const subscribeLocalAgent = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getLocalAgentStatus = () => status;
export const getLocalAgentEnabled = () => enabled || readEnabled();
export const getLocalAgentRevision = () => revision;
export const getLocalAgentRuntimeSnapshot = () => runtimeSnapshot;
export const setLocalAgentRuntimeStatus = (next: Omit<LocalAgentRuntimeSnapshot, 'protocolVersion'>) => {
  runtimeSnapshot = { protocolVersion: 2, ...next };
  if (socket?.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ method: 'runtime_status', status: runtimeSnapshot })); } catch { /* empty */ }
  }
};
export const configureLocalAgent = (next: LocalAgentPort) => { port = next; enabled = readEnabled(); restoreLocalAgent(); };

export async function discoverLocalAgent(): Promise<boolean> {
  if (readDisabled() || socket || !port?.scope()) return false;
  try {
    const response = await fetch(DEFAULT_LOCAL_AGENT_DISCOVERY_URL, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Local MCP discovery returned ${response.status}`);
    const discovered = await response.json() as { bridgeUrl?: unknown };
    if (typeof discovered.bridgeUrl !== 'string') throw new Error('Local MCP discovery returned no bridge URL');
    const saved = getRememberedLocalAgent();
    connectLocalAgent(discovered.bridgeUrl, true, saved?.permissions ?? DEFAULT_LOCAL_AGENT_PERMISSIONS, saved?.scope);
    return true;
  } catch {
    if (!readDisabled() && !socket) {
      clearTimeout(discoveryRetry);
      discoveryRetry = setTimeout(() => { void discoverLocalAgent(); }, 5_000);
    }
    return false;
  }
}

export function restoreLocalAgent() {
  const saved = getRememberedLocalAgent();
  const currentScope = port?.scope();
  const currentCanvas = port?.canvasId?.() ?? currentScope;
  const matches = saved && (saved.scope === 'application' ? saved.scope === currentScope : saved.scope === currentCanvas);
  if (getLocalAgentEnabled() && !socket && currentScope && (!saved || matches)) {
    try { connectLocalAgent(matches ? saved.url : DEFAULT_LOCAL_AGENT_URL, true, matches ? saved.permissions : DEFAULT_LOCAL_AGENT_PERMISSIONS, matches ? saved.scope : undefined); } catch { /* empty */ }
  }
}

export function forgetLocalAgent() {
  try { localStorage.removeItem(pairingKey); } catch { /* empty */ }
  enabled = false;
  try { localStorage.setItem(disabledKey, 'true'); } catch { /* empty */ }
  try { localStorage.removeItem(enabledKey); } catch { /* empty */ }
  if (socket?.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ method: 'revoke' })); } catch { /* empty */ }
  }
  disconnectLocalAgent();
}

export const disconnectLocalAgent = () => {
  automatic = false;
  clearTimeout(retry);
  clearTimeout(discoveryRetry);
  const previous = socket;
  socket = undefined;
  previous?.close(1000, 'Disconnected by page');
  publish('idle');
};

export const setLocalAgentEnabled = (next: boolean, grant = DEFAULT_LOCAL_AGENT_PERMISSIONS) => {
  enabled = next;
  try {
    if (next) {
      localStorage.setItem(enabledKey, 'true');
      localStorage.removeItem(disabledKey);
    } else {
      localStorage.removeItem(enabledKey);
      localStorage.setItem(disabledKey, 'true');
    }
  } catch { /* empty */ }
  if (!next) { disconnectLocalAgent(); return; }
  const saved = getRememberedLocalAgent();
  try { connectLocalAgent(saved?.url || DEFAULT_LOCAL_AGENT_URL, true, saved?.permissions ?? grant, saved?.scope); }
  catch { /* empty */ }
  publish(status);
};

let permissions: LocalAgentPermissions = DEFAULT_LOCAL_AGENT_PERMISSIONS;

export function connectLocalAgent(value = DEFAULT_LOCAL_AGENT_URL, remember = false, grant = DEFAULT_LOCAL_AGENT_PERMISSIONS, requestedScope?: string): void {
  const url = new URL(value.trim() || DEFAULT_LOCAL_AGENT_URL);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port
    || url.pathname !== '/bridge' || url.username || url.password || url.hash
    || [...url.searchParams.keys()].some((key) => key !== 'token')
    || (url.searchParams.has('token') && !/^[a-f0-9]{64}$/.test(url.searchParams.get('token') ?? ''))) {
    throw new Error('Invalid local pairing URL');
  }
  const activePort = port;
  const applicationScope = activePort?.scope();
  const scope = requestedScope ?? applicationScope;
  const currentCanvas = activePort?.canvasId?.() ?? applicationScope;
  if (!activePort || !applicationScope || !scope || (scope !== 'application' && currentCanvas !== scope)) throw new Error('Open a Canvas first');
  if (remember) {
    enabled = true;
    try { localStorage.setItem(enabledKey, 'true'); } catch { /* empty */ }
  }
  disconnectLocalAgent();
  automatic = remember;
  permissions = { ...DEFAULT_LOCAL_AGENT_PERMISSIONS, ...grant };
  const connection = new WebSocket(url.href);
  socket = connection;
  publish('connecting');
  const timeout = window.setTimeout(() => {
    if (socket === connection && status === 'connecting') {
      connection.close();
      publish('error');
    }
  }, 10_000);
  connection.onopen = () => {
    window.clearTimeout(timeout);
    if (socket === connection) publish('connected');
  };
  connection.onerror = () => {
    if (socket === connection) publish('error');
  };
  connection.onclose = () => {
    window.clearTimeout(timeout);
    if (socket === connection) {
      socket = undefined;
      publish('error');
      const saved = getRememberedLocalAgent();
      const currentScope = saved?.scope === 'application' ? activePort.scope() : (activePort.canvasId?.() ?? activePort.scope());
      if (automatic && getLocalAgentEnabled() && (!saved || saved.scope === currentScope)) {
        retry = setTimeout(restoreLocalAgent, 5_000);
      }
    }
  };
  let writeTail = Promise.resolve();
  let queuedWriters = 0;
  let activeReaders = 0;
  let readDrain = Promise.resolve();
  let resolveReadDrain: () => void = () => undefined;
  const readOnlyRequest = (data: string) => {
    try {
      const request = JSON.parse(data) as { method?: unknown; params?: { name?: unknown; input?: { action?: unknown } } };
      if (request.method !== 'call') return false;
      const name = String(request.params?.name ?? '');
      return name === 'canvas_read' || name === 'canvas_search'
        || (name === 'canvas_manage' && ['list', 'list_pages'].includes(String(request.params?.input?.action ?? '')));
    } catch { return false; }
  };
  const withReadLock = async <T>(task: () => Promise<T>) => {
    while (queuedWriters > 0) await writeTail;
    if (activeReaders === 0) readDrain = new Promise((resolve) => { resolveReadDrain = resolve; });
    activeReaders += 1;
    try { return await task(); }
    finally {
      activeReaders -= 1;
      if (activeReaders === 0) { resolveReadDrain(); resolveReadDrain = () => undefined; }
    }
  };
  const withWriteLock = async <T>(task: () => Promise<T>) => {
    queuedWriters += 1;
    const previous = writeTail;
    let release: () => void = () => undefined;
    writeTail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      if (activeReaders > 0) await readDrain;
      return await task();
    } finally {
      queuedWriters -= 1;
      release();
    }
  };
  const completed = new Map<string, { request: string; response: string }>();
  connection.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data !== 'string' || new TextEncoder().encode(data).byteLength > 1024 * 1024) {
      connection.close(1009, 'Invalid request size');
      return;
    }
    try {
      const message = JSON.parse(data) as { method?: string; expiresAt?: number };
      if (message.method === 'paired') {
        if (socket !== connection) return;
        connection.send(JSON.stringify({ method: 'authorize', grant: {
          scope: scope === 'application' ? 'application' : 'canvas',
          ...(scope === 'application' ? {} : { canvasId: scope }),
          permissions,
        } }));
        if (remember && Number.isFinite(message.expiresAt) && message.expiresAt! > Date.now()) {
          localStorage.setItem(pairingKey, JSON.stringify({ url: url.href, scope, permissions,
            expiresAt: Math.min(message.expiresAt!, Date.now() + 30 * 24 * 60 * 60 * 1000) }));
          publish(status);
        }
        return;
      }
      if (message.method === 'authorized') {
        if (socket === connection) {
          publish('connected');
          try { connection.send(JSON.stringify({ method: 'ready', protocolVersion: 1 })); } catch { /* empty */ }
        }
        return;
      }
      if (message.method === 'ready_probe') {
        if (socket === connection && connection.readyState === WebSocket.OPEN) {
          try { connection.send(JSON.stringify({ method: 'ready', protocolVersion: 1 })); } catch { /* empty */ }
        }
        return;
      }
      if (message.method === 'runtime_probe') {
        if (socket === connection && connection.readyState === WebSocket.OPEN) {
          try { connection.send(JSON.stringify({ method: 'runtime_status', status: runtimeSnapshot })); } catch { /* empty */ }
        }
        return;
      }
      if (message.method === 'authorization_denied') {
        if (socket === connection) { automatic = false; connection.close(1008, 'Authorization denied'); publish('error'); }
        return;
      }
    } catch {
      if (remember) { automatic = false; connection.close(); publish('error'); return; }
    }
    const schedule = readOnlyRequest(data) ? withReadLock : withWriteLock;
    void schedule(async () => {
      if (socket !== connection || connection.readyState !== WebSocket.OPEN) return;
      const currentScope = scope === 'application' ? activePort.scope() : (activePort.canvasId?.() ?? activePort.scope());
      if (currentScope !== scope) { disconnectLocalAgent(); return; }
      let id: string | undefined;
      let response: string;
      let target: ReturnType<typeof canvasRequestIdentity> = {};
      let writeDispatched = false;
      let failureCode = 'invalid_request';
      const failureResponse = (code: string, message: string) =>
        JSON.stringify({ id, result: canvasFailure(code, message, target) });
      try {
        const request = JSON.parse(data) as { id?: unknown; method?: unknown; params?: { name?: unknown; input?: unknown } };
        if (typeof request.id !== 'string' || request.id.length > 128) throw new Error('Invalid request ID');
        id = request.id;
        const cached = completed.get(id);
        if (cached) {
          if (cached.request !== data) throw new Error('Request ID reused with different input');
          connection.send(cached.response);
          return;
        }
        const name = request.params?.name;
        const input = request.params?.input;
        if (request.method !== 'call' || !['canvas_manage', 'canvas_read', 'canvas_search', 'canvas_write', 'canvas_erase', 'canvas_fill', 'canvas_undo', 'canvas_code'].includes(String(name))
          || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid Canvas request');
        const authorize = (tool: string, args: Record<string, unknown>) => {
          for (const permission of permissionsFor(tool, args)) {
            if (!permissions[permission]) throw new Error(`Permission denied: canvas.${permission}`);
          }
          if (scope !== 'application' && (args.canvasId ?? activePort.canvasId?.() ?? activePort.scope()) !== scope) {
            throw new Error('Canvas authorization is limited to the paired Canvas.');
          }
        };
        failureCode = 'permission_denied';
        authorize(String(name), input as Record<string, unknown>);
        const scopedInput = scope === 'application' || String(name) !== 'canvas_manage' || (input as { action?: unknown }).action !== 'list'
          ? input as Record<string, unknown>
          : { action: 'list', canvasId: scope };
        target = canvasRequestIdentity(scope === 'application' ? scopedInput : { ...scopedInput, canvasId: scope });
        writeDispatched = permissionFor(String(name), scopedInput) === 'write';
        failureCode = 'operation_failed';
        const result = name === 'canvas_code'
          ? await activePort.execute(name, scope === 'application' ? scopedInput : { ...scopedInput, canvasId: scope }, { authorize })
          : await activePort.execute(String(name), scopedInput);
        response = JSON.stringify({ id, result });
      } catch (error) {
        response = writeDispatched
          ? failureResponse('execution_unknown', 'The Canvas write may already have executed. Inspect the target before retrying.')
          : failureResponse(failureCode, error instanceof Error ? error.message : 'Canvas request failed.');
      }
      if (new TextEncoder().encode(response).byteLength > MAX_AGENT_RESPONSE_BYTES) {
        response = writeDispatched
          ? failureResponse('execution_unknown', 'The write response is too large. Inspect the target before retrying.')
          : failureResponse('response_too_large', 'Canvas response is too large; narrow the viewport or use format: text.');
      }
      if (id && !completed.has(id)) {
        completed.set(id, { request: data, response });
        if (completed.size > 128) completed.delete(completed.keys().next().value!);
      }
      if (socket === connection && connection.readyState === WebSocket.OPEN) connection.send(response);
    }).catch(() => connection.close(1011, 'Canvas request failed'));
  };
}
