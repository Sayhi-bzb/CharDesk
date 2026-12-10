import { resolveAppPaths, terminalSettingsPath } from './appPaths.ts';
import { resolveCanvasFilePath } from './document.ts';
import { LocalSessions } from './sessions.ts';
import { CanvasOwnershipBusy, LocalSessionCatalog } from './sessionCatalog.ts';
import { isCanvasReference } from '../../canvas-capabilities/src/canvasReference.ts';
import { TerminalWorkspace } from './workspace.ts';
import { normalizeCharDeskTextRenderProfile } from '@chardesk/chargraph/profile';
import { readTerminalSettingsFile } from './terminalSettingsFile.ts';
import { createLocalMaterialCompiler, localCapabilities } from './capabilities.ts';
import { callRunningSession } from './ipc.ts';
import { CanvasRecoveryRequired } from './recovery.ts';
import { canvasFailure, isCanvasHistoryMutation, toolNames } from '../../canvas-capabilities/src/contracts.mjs';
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
    return canvasFailure('invalid_input', 'Expected an object.');
  if (!toolNames.has(name))
    return canvasFailure('invalid_input', 'Unknown Canvas operation.');
  if (input.canvasId !== undefined && (target.file || target.session))
    return canvasFailure('invalid_input', 'Choose canvasId or a command-line target.', { fields: ['/canvasId'] });
  const paths = resolveAppPaths();
  const agent = parseAgentIdentity(target.agent);
  const invocation = parseAgentInvocation(target.invocation),
    originalInput = input;
  target = { file: target.file, session: target.session };
  if (target.file) target = { file: await resolveCanvasFilePath(target.file) };
  if (name !== 'canvas_manage' && input.canvasId !== undefined) {
    if (typeof input.canvasId !== 'string' || !input.canvasId)
      return canvasFailure('invalid_input', 'Expected a nonempty canvasId.', { fields: ['/canvasId'] });
    const { canvasId, ...parameters } = input;
    target = { session: canvasId };
    input = parameters;
  }
  const reference = target.session && isCanvasReference(target.session) ? target.session : undefined;
  if (reference) {
    const notFound = () => canvasFailure('canvas_not_found', 'Canvas not found.', { canvasId: reference });
    if (!await Bun.file(paths.catalog).exists()) return notFound();
    const catalog = new LocalSessionCatalog(paths.catalog);
    try {
      const record = catalog.resolve(reference);
      if (!record) return notFound();
      target = { session: record.id };
    } finally {
      catalog.close();
    }
  }
  const refKey = name === 'canvas_code' ? 'scriptRef' : 'sourceRef';
  if (input[refKey] !== undefined) {
    const invalidReference = (message: string) => canvasFailure('invalid_input', message, { fields: [`/${refKey}`] });
    const reference = input[refKey];
    if (
      !['canvas_write', 'canvas_code'].includes(name) ||
      typeof reference !== 'string' ||
      !reference
    )
      return invalidReference(`${refKey} requires a local text file.`);
    const key = name === 'canvas_code' ? 'script' : 'content';
    if (input[key] !== undefined)
      return canvasFailure('invalid_input', `Provide ${refKey} or inline content, not both.`, { fields: [`/${key}`, `/${refKey}`] });
    const file = Bun.file(reference);
    if (file.size > 1024 * 1024) return invalidReference(`${refKey} exceeds 1 MiB.`);
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    } catch {
      return invalidReference(`Unable to read ${refKey} as a UTF-8 text file.`);
    }
    if (name === 'canvas_code' && content.length > 32768)
      return invalidReference('scriptRef exceeds the script limit.');
    const rest = { ...input };
    delete rest[refKey];
    input = { ...rest, [key]: content };
  }
  const metadata = agent
    ? { ...invocation, ...(input !== originalInput ? { input: originalInput } : {}) }
    : undefined;
  const presentOwnerResult = (result: Record<string, unknown>) => reference && result.canvasId === target.session
    ? { ...result, canvasId: reference } : result;
  const remote = await callRunningSession(paths, target, name, input, agent, metadata);
  if (remote.found) return presentOwnerResult(remote.result);
  const sessions = await LocalSessions.open(paths);
  const workspace = TerminalWorkspace.empty();
  try {
    await sessions.attach(workspace);
    if (name === 'canvas_manage' && target.session) {
      input = { ...input, canvasId: target.session };
    } else if (target.file || target.session) {
      const path = target.file ?? sessions.catalog.get(target.session!)?.path;
      const deadline = performance.now() + LOCAL_OPEN_WAIT_MS;
      const readsSnapshot = name === 'canvas_read' || name === 'canvas_search' ||
        (name === 'canvas_history' && !isCanvasHistoryMutation(input));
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
          if (resumed.found) return presentOwnerResult(resumed.result);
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
    if (error instanceof CanvasRecoveryRequired)
      return error.result((id) => sessions.catalog.referenceFor(id) ?? id);
    throw error;
  } finally {
    await sessions.dispose();
    workspace.dispose();
  }
}
