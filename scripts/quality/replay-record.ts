import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { atomicWrite } from '../../packages/local-runtime/src/storage.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { captureReplay, observeReplay, REPLAY_ARCHIVE, REPLAY_LIBRARY, serializeRecording, type ReplayActivity } from './replay-recording.ts';

const { values } = parseArgs({
  options: { out: { type: 'string' }, initial: { type: 'string' }, seconds: { type: 'string' }, help: { type: 'boolean' } },
});
if (values.help) {
  console.log('npm run evals:record -- [--out <new-run-directory>] [--initial <canvas-file>] [--seconds <duration>]');
  process.exit(0);
}
const seconds = values.seconds === undefined ? undefined : Number(values.seconds);
if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400))
  throw new Error('Duration must be 1–86400 seconds.');
if (!seconds && !process.stdin.isTTY) throw new Error('Supply --seconds when recording outside an interactive terminal.');

const run = values.out ? resolve(values.out) : await (async () => {
  await mkdir(REPLAY_LIBRARY, { recursive: true });
  return mkdtemp(resolve(REPLAY_LIBRARY, 'replay-run.'));
})();
if (values.out) {
  await mkdir(dirname(run), { recursive: true });
  await mkdir(run);
}
await using resources = new AsyncDisposableStack();
const home = await mkdtemp(join(tmpdir(), 'chardesk-replay-run-'));
resources.defer(() => rm(home, { recursive: true, force: true }));
const paths = resolveAppPaths({ environment: { CHARDESK_HOME: home } });
const workspace = TerminalWorkspace.empty();
resources.defer(() => workspace.dispose());
const sessions = await LocalSessions.open(paths);
resources.defer(() => sessions.dispose());
await sessions.attach(workspace);
const initial = values.initial && await readFile(values.initial, 'utf8');
const file = initial === undefined
  ? await sessions.create('Replay capture')
  : await sessions.open((await sessions.createManaged('Replay capture', initial)).id);
const canvasId = sessions.forFile(file)!.id;
const activities: ReplayActivity[] = [];
resources.defer(observeReplay(sessions, activities));
const stop = await startLocalEndpoint(paths, workspace, sessions);
resources.defer(stop);
console.log(`CHARDESK_HOME=${JSON.stringify(home)}`);
console.log(`Canvas file: ${file.path}`);
console.log('Run the agent CLI calls with this CHARDESK_HOME and file. Provide --agent with a distinct ID for each agent.');
const finish = new AbortController();
const interrupt = () => finish.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  if (seconds) {
    await delay(seconds * 1000, undefined, { signal: finish.signal });
  } else {
    const input = createInterface({ input: process.stdin, output: process.stdout });
    input.once('SIGINT', interrupt);
    input.once('close', interrupt);
    try { await input.question('Press Enter to finish the recording. ', { signal: finish.signal }); }
    finally { input.close(); }
  }
} catch (error) {
  if (!(error instanceof Error) || error.name !== 'AbortError') throw error;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
await stop();
await workspace.saveAll();
const archive = captureReplay(sessions, canvasId, basename(run), activities);
const path = join(run, REPLAY_ARCHIVE);
await atomicWrite(path, serializeRecording(archive), undefined, 0o600, false);
console.log(path);
