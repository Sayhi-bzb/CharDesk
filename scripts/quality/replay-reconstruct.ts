import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { atomicWrite, sourceDigest } from '../../packages/local-runtime/src/storage.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import {
  captureReplay, observeReplay, REPLAY_ARCHIVE, REPLAY_LIBRARY, serializeRecording,
  type ReplayActivity, type ReplayCall,
} from './replay-recording.ts';
import { importStarryTrace, parseTrace, readReplayInitial, type ToolCall, type ToolResult } from './replay-trace.ts';

const { values } = parseArgs({ options: {
  run: { type: 'string' },
  'import-starry': { type: 'string' },
  out: { type: 'string' },
  initial: { type: 'string' },
  cli: { type: 'string' },
  help: { type: 'boolean' },
} });

if (values.help) {
  console.log('npm run evals:reconstruct -- (--run <run-directory> | --import-starry <record-directory>) [--out <new-run-directory>] [--initial <canvas-file>] [--cli <file>]');
  process.exit(0);
}
if (Boolean(values.run) === Boolean(values['import-starry']))
  throw new Error('Supply either --run or --import-starry.');

const source = resolve((values.run ?? values['import-starry'])!);
const run = resolve(values.out ?? join(REPLAY_LIBRARY, basename(source)));
const cli = resolve(values.cli ?? 'packages/cli/dist/cli.js');
const initial = values.initial
  ? { source: await readFile(resolve(values.initial), 'utf8') }
  : values.run ? await readReplayInitial(source) : undefined;
const calls = values.run
  ? parseTrace(await readFile(join(source, 'evidence', 'tool-calls.jsonl'), 'utf8'))
  : await importStarryTrace(source);
const historical = values['import-starry'] ? await readFile(join(source, 'curator', 'art.json'), 'utf8') : undefined;

const resultFields = [
  'ok',
  'code',
  'changed',
  'bounds',
  'persistence',
  'viewport',
  'level',
  'format',
  'content',
  'matches',
  'result',
  'writtenCells',
  'styledCells',
  'erasedCells',
  'skippedWhitespaceCells',
] as const;
function summarize(exit: number, output: ToolResult) {
  return Object.fromEntries([
    ['exit', exit],
    ...resultFields
      .filter((key) => key in output)
      .map((key) => [
        key === 'content' ? 'contentSha256' : key === 'result' ? 'resultSha256' : key,
        key === 'content' || key === 'result' ? sourceDigest(JSON.stringify(output[key])) : output[key],
      ]),
  ]);
}

const terminalEnv = (home: string) => ({
  ...process.env,
  CHARDESK_HOME: home,
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
});
async function invoke(call: ToolCall, home: string, path: string) {
  const child = Bun.spawn(
    [
      process.execPath,
      cli,
      'canvas',
      call.tool.slice('canvas_'.length),
      '--file',
      path,
      '--agent',
      call.agent.id,
      '--json',
    ],
    {
      env: terminalEnv(home),
      stdin: new TextEncoder().encode(JSON.stringify(call.executedInput ?? call.input)),
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );
  const [out, err, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  try {
    return { exit, output: JSON.parse(out) as ToolResult };
  } catch {
    throw new Error(
      `${call.id} returned invalid JSON (exit ${exit}): ${err.trim() || out.slice(0, 200)}`
    );
  }
}

function verifyArchivedRegion(
  source: string,
  workspace: TerminalWorkspace,
  address: { documentId: string; pageId: string }
) {
  const archive = JSON.parse(source);
  const [left, top, width, height] = archive.viewport as [number, number, number, number];
  const content = (archive.content as string).split('\n').map((row) => Array.from(row));
  const archived = content.map((row) => row.map((char) => [char, null, null]));
  for (const span of archive.spans) {
    for (let x = span.x; x < span.x + span.width; x++) {
      const style = span.attributes.storedStyle;
      archived[span.y - top]![x - left] = [
        content[span.y - top]![x - left]!,
        style.color,
        style.bgColor ?? null,
      ];
    }
  }
  const plane = workspace.model.documents.getContentReader(address.documentId, address.pageId)!;
  const actual = Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, column) => {
      const cell = plane.get({ x: left + column, y: top + row });
      return cell ? [cell.char, cell.color, cell.bgColor ?? null] : null;
    })
  );
  assert.deepEqual(actual, archived, 'The replay does not match the archived artwork.');
}

await mkdir(resolve(run, '..'), { recursive: true });
await mkdir(run);
await using resources = new AsyncDisposableStack();
const home = await mkdtemp(join(tmpdir(), 'chardesk-reconstruction-'));
resources.defer(() => rm(home, { recursive: true, force: true }));
const paths = resolveAppPaths({ environment: { CHARDESK_HOME: home } });
const workspace = TerminalWorkspace.empty();
resources.defer(() => workspace.dispose());
const sessions = await LocalSessions.open(paths);
resources.defer(() => sessions.dispose());
await sessions.attach(workspace);
const file = initial === undefined
  ? await sessions.create('Canvas Reconstruction')
  : await sessions.open((await sessions.createManaged('Canvas Reconstruction', initial.source)).id);
const canvasId = sessions.forFile(file)!.id;
const events: ReplayActivity[] = [];
resources.defer(observeReplay(sessions, events));
const stop = await startLocalEndpoint(paths, workspace, sessions);
resources.defer(stop);

const sourceTimes = new Map<string, number>();
const activityTimes = new Map<number, number>();
const reconstructed = new Map<string, Pick<ReplayCall, 'activityId' | 'bounds'> & { differences: string[] }>();
const history = sessions.content.history;
let mappedVersions = history.replayVersions(canvasId).length;
const origin = calls[0]!.startedAt;
let through = origin;
let failed: { error: unknown } | undefined;
try {
  for (const call of calls) {
    const offset = events.length;
    const result = await invoke(call, home, file.path);
    if (result.output.code === 'execution_unknown' || result.exit !== call.code) {
      throw new Error(`${call.id} diverged: ${String(result.output.message ?? result.output.code ?? result.exit)}`);
    }
    const observed = events.slice(offset);
    const activityId = observed.find(({ activityId }) => activityId !== undefined)?.activityId;
    const savedVersions = history.replayVersions(canvasId);
    for (const { version } of savedVersions.slice(mappedVersions)) sourceTimes.set(version, call.finishedAt);
    mappedVersions = savedVersions.length;
    if (activityId !== undefined) activityTimes.set(activityId, call.finishedAt);
    const recorded = summarize(call.code, call.output);
    const replayed = summarize(result.exit, result.output);
    const differences = [...new Set([...Object.keys(recorded), ...Object.keys(replayed)])].filter(
      (key) => JSON.stringify(recorded[key]) !== JSON.stringify(replayed[key])
    );
    reconstructed.set(call.id, {
      activityId,
      bounds: observed.find(({ event }) => event.bounds)?.event.bounds,
      differences,
    });
    through = call.finishedAt;
  }
  if (historical) verifyArchivedRegion(historical, workspace, file.address!);
} catch (error) {
  failed = { error };
}
await stop();
await workspace.saveAll();
const recording = captureReplay(sessions, canvasId, basename(run), events);
recording.evidence = 'reconstructed';
recording.initialViewport = initial?.viewport;
if (failed) recording.historyThrough = through;
recording.calls = calls.map((call) => {
  const entry = reconstructed.get(call.id);
  return {
    id: call.id,
    agentId: call.agent.id,
    tool: call.tool,
    startedAt: call.startedAt,
    endedAt: call.finishedAt,
    status: call.code === 0 ? 'completed' : 'failed',
    activityId: entry?.activityId,
    bounds: entry?.bounds,
    details: { input: call.input, output: call.output, differences: entry?.differences },
  };
});
recording.versions = recording.versions.filter((entry) =>
  entry.parentVersion === null || sourceTimes.has(entry.version)
);
for (const entry of recording.versions) {
  entry.timestamp = entry.parentVersion === null ? origin : sourceTimes.get(entry.version)!;
}
const versions = new Set(recording.versions.map(({ version }) => version));
recording.activities = recording.activities?.flatMap((entry) => {
  const timestamp = entry.activityId === undefined ? undefined : activityTimes.get(entry.activityId);
  return timestamp === undefined || ('before' in entry.event && !versions.has(entry.event.version))
    ? [] : [{ ...entry, timestamp }];
});
const path = join(run, REPLAY_ARCHIVE);
await atomicWrite(path, serializeRecording(recording), undefined, 0o600, false);
console.log(path);
if (failed) throw failed.error;
