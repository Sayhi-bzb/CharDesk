import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { localCapabilities } from '../../packages/local-runtime/src/capabilities.ts';
import { startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { atomicWrite } from '../../packages/local-runtime/src/storage.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { startLiveRecording } from './replay-live.ts';
import { replayEditEndpoint } from './replay-edit.ts';
import {
  captureReplay, observeReplay, removeReplayLiveFiles, REPLAY_ARCHIVE, REPLAY_LIBRARY,
  serializeRecording, type ReplayActivity,
} from './replay-recording.ts';

export async function openReplayCapture({ out, initial, library = REPLAY_LIBRARY, prefix = 'replay-run.', exposeEndpoint = true }: {
  library?: string;
  out?: string;
  initial?: string;
  prefix?: string;
  exposeEndpoint?: boolean;
} = {}) {
  const base = out ? dirname(resolve(out)) : resolve(library);
  await mkdir(base, { recursive: true });
  const directory = out ? resolve(out) : await mkdtemp(join(base, prefix));
  if (out) await mkdir(directory);

  await using setup = new AsyncDisposableStack();
  const home = await mkdtemp(join(tmpdir(), 'chardesk-replay-run-'));
  setup.defer(() => rm(home, { recursive: true, force: true }));
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: home } });
  const workspace = TerminalWorkspace.empty();
  setup.defer(() => workspace.dispose());
  const sessions = await LocalSessions.open(paths);
  setup.defer(() => sessions.dispose());
  await sessions.attach(workspace);
  const file = initial === undefined
    ? await sessions.create('Replay capture')
    : await sessions.open((await sessions.createManaged('Replay capture', initial)).id);
  const canvasId = sessions.forFile(file)!.id;
  const activities: ReplayActivity[] = [];
  setup.defer(observeReplay(sessions, activities));
  const edit = exposeEndpoint ? replayEditEndpoint(workspace) : undefined;
  const stop = edit ? await startLocalEndpoint(paths, workspace, sessions, undefined, undefined, undefined, undefined, edit) : undefined;
  if (stop) setup.defer(stop);
  const finishLive = await startLiveRecording(directory, basename(directory), sessions, canvasId, activities,
    edit && stop?.replayEditUrl ? { url: stop.replayEditUrl, token: edit.token } : undefined);
  setup.defer(async () => {
    try {
      await stop?.();
    } finally {
      await finishLive();
    }
  });
  type CapabilityContext = Parameters<ReturnType<typeof localCapabilities>['execute']>[2];
  let capabilities: ReturnType<typeof localCapabilities> | undefined;
  const resources = setup.move();

  return {
    directory, home, paths, file: file.path,
    execute(name: string, input: Record<string, unknown>, context?: CapabilityContext) {
      capabilities ??= localCapabilities(workspace, sessions, true, undefined, undefined, undefined, () => workspace.model.viewport);
      return capabilities.execute(name, { ...input, canvasId }, context);
    },
    async seal() {
      await stop?.();
      await workspace.saveAll();
      const path = join(directory, REPLAY_ARCHIVE);
      await finishLive(async (recordedThrough) => {
        const archive = { ...captureReplay(sessions, canvasId, basename(directory), activities), recordedThrough };
        await atomicWrite(path, serializeRecording(archive), undefined, 0o600, false);
        await removeReplayLiveFiles(directory);
      });
      return path;
    },
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}
