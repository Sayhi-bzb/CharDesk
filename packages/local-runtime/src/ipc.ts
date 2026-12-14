import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { atomicWrite } from './storage.ts';
import type { AppPaths } from './appPaths.ts';
import type { TerminalWorkspace } from './workspace.ts';
import type { LocalSessions } from './sessions.ts';
import { localCapabilities, type LocalMaterialCompiler } from './capabilities.ts';
import type { CanvasReadAppearance } from '../../canvas-capabilities/src/read.ts';
import { canvasFailure, canvasRequestIdentity, permissionFor } from '../../canvas-capabilities/src/contracts.mjs';
import type { CanvasSurfaceReader } from '@chardesk/cell-plane';
import {
  parseAgentIdentity,
  parseAgentInvocation,
  type AgentIdentity,
  type AgentInvocation,
} from './agents.ts';

type Endpoint = {
  version: 1;
  instance: string;
  pid: number;
  url: string;
  token: string;
  paths: string[];
  sessions: string[];
  workspace?: string;
};
export async function startLocalEndpoint(
  paths: AppPaths,
  workspace: TerminalWorkspace,
  sessions: LocalSessions,
  readAppearance?: () => CanvasReadAppearance | undefined,
  presentSurface?: (source: CanvasSurfaceReader) => CanvasSurfaceReader,
  compile?: LocalMaterialCompiler,
  control?: { workspace: string; stop: () => Promise<void> },
  replayEdit?: { token: string; commit: (input: unknown, signal: AbortSignal) => Promise<unknown> }
) {
  const directory = join(paths.state, 'runtimes');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const instance = randomUUID(),
    token = randomBytes(32).toString('hex'),
    path = join(directory, `${instance}.json`);
  const capabilities = localCapabilities(workspace, sessions, true, readAppearance, presentSurface, compile, () => workspace.model.viewport);
  let closing = false;
  const pending = new Set<Promise<void>>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 1024 * 1024,
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      const edit = pathname === '/replay-edit' ? replayEdit : undefined;
      if (
        request.headers.has('origin') ||
        request.headers.get('authorization') !== `Bearer ${edit?.token ?? token}` ||
        (!edit && request.headers.get('x-chardesk-instance') !== instance)
      )
        return new Response('Unauthorized', { status: 403 });
      if (request.method !== 'POST')
        return new Response('Not found', { status: 404 });
      if (pathname === '/stop' && control) {
        try {
          await control.stop();
          return Response.json({ ok: true });
        } catch (error) {
          return Response.json({ ok: false, message: String((error as Error).message ?? error) }, { status: 409 });
        }
      }
      if (closing) return new Response('Closing', { status: 503 });
      if (!edit && pathname !== '/call') return new Response('Not found', { status: 404 });
      if (pending.size >= 128)
        return Response.json(
          { ok: false, code: 'runtime_busy', message: 'Local runtime capacity reached.' },
          { status: 429 }
        );
      let resolve!: () => void;
      const completion = new Promise<void>((done) => (resolve = done));
      pending.add(completion);
      try {
        request.signal.throwIfAborted();
        if (edit) return Response.json(await edit.commit(await request.json(), request.signal));
        const body = (await request.json()) as {
          name: string;
          input: Record<string, unknown>;
          file?: string;
          session?: string;
          agent?: unknown;
          invocation?: unknown;
        };
        const file = body.file
          ? workspace.files.find((file) => file.path === body.file)
          : body.session
            ? workspace.files.find((file) => sessions.forFile(file)?.id === body.session)
            : undefined;
        if ((body.file || body.session) && !file)
          return Response.json({ ok: false, code: 'not_owner' }, { status: 409 });
        const input = { ...body.input, ...(file ? { canvasId: sessions.forFile(file)?.id } : {}) };
        const agent = parseAgentIdentity(body.agent);
        const invocation = parseAgentInvocation(body.invocation);
        return Response.json(
          await capabilities.execute(body.name, input, {
            signal: request.signal,
            agent,
            invocation: { ...invocation, input: invocation?.input ?? body.input },
          })
        );
      } catch (error) {
        return Response.json(
          { ok: false, code: 'invalid_request', message: String(error) },
          { status: 400 }
        );
      } finally {
        pending.delete(completion);
        resolve();
      }
    },
  });
  const snapshot = (): Endpoint => ({
    version: 1,
    instance,
    pid: process.pid,
    url: `http://127.0.0.1:${server.port}`,
    token,
    ...(control ? { workspace: control.workspace } : {}),
    paths: workspace.files.map((file) => file.path),
    sessions: workspace.files.flatMap((file) => {
      const record = sessions.forFile(file);
      return record ? [record.id] : [];
    }),
  });
  let writes = Promise.resolve();
  let published = '';
  const publish = () => {
    const value = JSON.stringify(snapshot());
    if (value === published) return;
    published = value;
    writes = writes.then(() => atomicWrite(path, value));
    void writes.catch(() => {});
  };
  publish();
  await writes;
  const detach = workspace.model.subscribe(publish);
  let stopped = false;
  const close = async () => {
    if (stopped) return;
    stopped = true;
    closing = true;
    detach();
    await Promise.allSettled([...pending]);
    await server.stop();
    await writes.catch(() => {});
    await unlink(path).catch(() => {});
  };
  return Object.assign(close, {
    replayEditUrl: replayEdit ? `http://127.0.0.1:${server.port}/replay-edit` : undefined,
    async pause() {
      closing = true;
      await Promise.allSettled([...pending]);
    },
    resume() {
      if (!stopped) closing = false;
    },
  });
}
export type LocalEndpoint = Awaited<ReturnType<typeof startLocalEndpoint>>;
async function findRunningEndpoint(paths: AppPaths, matches: (entry: Endpoint) => boolean) {
  const directory = join(paths.state, 'runtimes');
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const nameOfFile of names.filter((name) => name.endsWith('.json'))) {
    let entry: Endpoint;
    try {
      entry = JSON.parse(await readFile(join(directory, nameOfFile), 'utf8'));
    } catch {
      continue;
    }
    if (entry?.version !== 1 || !matches(entry)) continue;
    try {
      process.kill(entry.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue;
      throw error;
    }
    const url = new URL(entry.url);
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:')
      throw new Error('Invalid local endpoint.');
    return { url, headers: { authorization: `Bearer ${entry.token}`, 'x-chardesk-instance': entry.instance } };
  }
}

export async function stopRunningWorkspace(paths: AppPaths, workspace: string) {
  const owner = await findRunningEndpoint(paths, (entry) => entry.workspace === workspace);
  if (!owner) return false;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request(new URL('/stop', owner.url), {
      method: 'POST',
      headers: owner.headers,
      agent: false,
      signal: AbortSignal.timeout(30_000),
    }, resolve).once('error', reject).end();
  });
  let body = '';
  for await (const chunk of response) body += chunk;
  const result = response.headers['content-type']?.includes('application/json') ? JSON.parse(body) : null;
  if (response.statusCode !== 200 || result?.ok !== true) {
    throw new Error(result?.message ?? 'Could not stop the running TUI.');
  }
  return true;
}

export async function callRunningSession(
  paths: AppPaths,
  target: { file?: string; session?: string },
  name: string,
  input: Record<string, unknown>,
  agent?: AgentIdentity,
  invocation?: AgentInvocation
) {
  const owner = await findRunningEndpoint(paths, (entry) => target.file
    ? entry.paths.includes(target.file)
    : Boolean(target.session && entry.sessions.includes(target.session)));
  if (!owner) return { found: false as const };
  try {
    const response = await fetch(new URL('/call', owner.url), {
      method: 'POST',
      redirect: 'error',
      headers: owner.headers,
      body: JSON.stringify({ name, input, ...target, agent, invocation }),
      signal: AbortSignal.timeout(30000),
    });
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid owner response.');
    return { found: true as const, result };
  } catch {
    const details = canvasRequestIdentity({ ...input, canvasId: target.session ?? input.canvasId });
    return {
      found: true as const,
      result: permissionFor(name, input) === 'write'
        ? canvasFailure('execution_unknown', 'Owner connection lost. Inspect the Canvas before retrying.', details)
        : canvasFailure('owner_unavailable', 'Owner connection lost. Retry the read when the Canvas is available.', details),
    };
  }
}
