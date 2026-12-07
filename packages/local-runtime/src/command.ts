import { resolveAppPaths, terminalSettingsPath } from './appPaths.ts';
import { resolveCanvasFilePath } from './document.ts';
import { LocalSessions } from './sessions.ts';
import { CanvasOwnershipBusy } from './sessionCatalog.ts';
import { TerminalWorkspace } from './workspace.ts';
import { normalizeCharDeskTextRenderProfile } from '@chardesk/chargraph/profile';
import { readTerminalSettingsFile } from './terminalSettingsFile.ts';
import { createLocalMaterialCompiler, localCapabilities } from './capabilities.ts';
import { callRunningSession } from './ipc.ts';
import { CanvasRecoveryRequired } from './recovery.ts';
import {
  parseAgentIdentity,
  parseAgentInvocation,
  type AgentIdentity,
  type AgentInvocation,
} from './agents.ts';

const LOCAL_OPEN_WAIT_MS = 1500;
const LOCAL_OPEN_RETRY_MS = 25;

export async function executeLocal(
  name: string,
  input: Record<string, unknown>,
  target: {
    file?: string;
    session?: string;
    agent?: AgentIdentity;
    invocation?: AgentInvocation;
  } = {}
) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Expected an object.');
  if (input.canvasId !== undefined && (target.file || target.session))
    throw new Error('Conflicting targets.');
  const paths = resolveAppPaths();
  const agent = parseAgentIdentity(target.agent);
  const invocation = parseAgentInvocation(target.invocation),
    originalInput = input;
  target = { file: target.file, session: target.session };
  if (target.file) target = { file: await resolveCanvasFilePath(target.file) };
  const refKey = name === 'canvas_code' ? 'scriptRef' : 'sourceRef';
  if (input[refKey] !== undefined) {
    const reference = input[refKey];
    if (
      !['canvas_write', 'canvas_code'].includes(name) ||
      typeof reference !== 'string' ||
      !reference
    )
      throw new Error(`${refKey} requires a local text file.`);
    const key = name === 'canvas_code' ? 'script' : 'content';
    if (input[key] !== undefined) throw new Error(`Provide ${refKey} or inline content, not both.`);
    const file = Bun.file(reference);
    if (file.size > 1024 * 1024) throw new Error(`${refKey} exceeds 1 MiB.`);
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await file.arrayBuffer()
    );
    if (name === 'canvas_code' && content.length > 32768)
      throw new Error('scriptRef exceeds the script limit.');
    const rest = { ...input };
    delete rest[refKey];
    input = { ...rest, [key]: content };
  }
  const metadata = agent
    ? { ...invocation, ...(input !== originalInput ? { input: originalInput } : {}) }
    : undefined;
  const remote = await callRunningSession(paths, target, name, input, agent, metadata);
  if (remote.found) return remote.result;
  const sessions = await LocalSessions.open(paths);
  const workspace = TerminalWorkspace.empty();
  try {
    await sessions.attach(workspace);
    if (target.file || target.session) {
      const path = target.file ?? sessions.catalog.get(target.session!)?.path;
      const deadline = performance.now() + LOCAL_OPEN_WAIT_MS;
      const readsSnapshot = name === 'canvas_read' || name === 'canvas_search';
      for (;;) {
        if (readsSnapshot && (await sessions.openSavedSnapshot(target))) break;
        try {
          if (target.file) await sessions.openPath(target.file);
          else await sessions.open(target.session!);
          break;
        } catch (error) {
          if (!(error instanceof CanvasOwnershipBusy) || error.path !== path)
            throw error;
          const remaining = deadline - performance.now();
          if (remaining <= 0) throw error;
          await new Promise((resolve) => setTimeout(resolve, Math.min(LOCAL_OPEN_RETRY_MS, remaining)));
          const resumed = await callRunningSession(paths, target, name, input, agent, metadata);
          if (resumed.found) return resumed.result;
        }
      }
    } else if (name !== 'canvas_manage') {
      return { ok: false, code: 'invalid_input', message: 'Specify --file or --session.' };
    }
    let compiler: Promise<ReturnType<typeof createLocalMaterialCompiler>> | undefined;
    const capabilities = localCapabilities(workspace, sessions, false, undefined, undefined,
      async (content, format, foreground) => {
        const compile = await (compiler ??= readTerminalSettingsFile(
          paths.settings, paths.overridden ? undefined : terminalSettingsPath(),
        ).then(settings => createLocalMaterialCompiler(normalizeCharDeskTextRenderProfile(settings.textProfile)),
          () => createLocalMaterialCompiler()));
        return compile(content, format, foreground);
      });
    return await capabilities.execute(name, input, {
      agent,
      invocation: agent ? { ...invocation, input: originalInput } : undefined,
    });
  } catch (error) {
    if (error instanceof CanvasRecoveryRequired) return error.result();
    throw error;
  } finally {
    await sessions.dispose();
    workspace.dispose();
  }
}
