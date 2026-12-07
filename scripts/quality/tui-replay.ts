import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createTestRenderer, ManualClock } from '@opentui/core/testing';
import { semanticDocumentSource } from '../../packages/editor-core/src/persistenceState.ts';
import { type CanvasActivityEvent } from '../../packages/local-runtime/src/agents.ts';
import { resolveAppPaths } from '../../packages/local-runtime/src/appPaths.ts';
import { startLocalEndpoint } from '../../packages/local-runtime/src/ipc.ts';
import { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { TerminalWorkspace } from '../../packages/local-runtime/src/workspace.ts';
import { attachControls } from '../../packages/terminal/src/controller.ts';
import { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { capture, openVideo, palette, registerFonts, sha256 } from './tui-replay-video.ts';
import {
  importStarryTrace,
  parseTrace,
  type ToolCall,
  type ToolResult,
} from './tui-replay-trace.ts';

const { values } = parseArgs({
  options: {
    run: { type: 'string' },
    'import-starry': { type: 'string' },
    out: { type: 'string' },
    initial: { type: 'string' },
    cli: { type: 'string' },
    ffmpeg: { type: 'string' },
    'font-mono': { type: 'string' },
    'font-cjk': { type: 'string' },
    'font-emoji': { type: 'string' },
    columns: { type: 'string', default: '104' },
    rows: { type: 'string', default: '56' },
    x: { type: 'string', default: '0' },
    y: { type: 'string', default: '0' },
    'idle-ms': { type: 'string' },
    help: { type: 'boolean' },
  },
});

if (values.help) {
  console.log(
    'npm run evals:replay -- --run <run-directory> [--out <directory>] [--initial <file.chardesk>] [--idle-ms <ms>]'
  );
  console.log('npm run evals:replay -- --import-starry <record-directory> --out <directory>');
  console.log(
    'Options: --cli --ffmpeg --font-mono --font-cjk --font-emoji --columns --rows --x --y'
  );
  process.exit(0);
}

if (Boolean(values.run) === Boolean(values['import-starry']) || (!values.run && !values.out))
  throw new Error('Supply --run, or supply --import-starry and --out.');

function integer(value: string, min: number, max: number, name: string) {
  const number = Number(value);
  if (!value.trim() || !Number.isInteger(number) || number < min || number > max)
    throw new Error(`--${name} must be an integer between ${min} and ${max}.`);
  return number;
}

const columns = integer(values.columns!, 48, 200, 'columns');
const rows = integer(values.rows!, 12, 120, 'rows');
const x = integer(values.x!, -1_000_000_000, 1_000_000_000, 'x');
const y = integer(values.y!, -1_000_000_000, 1_000_000_000, 'y');
const idleMs =
  values['idle-ms'] === undefined ? undefined : integer(values['idle-ms'], 0, 60_000, 'idle-ms');
const run = resolve(values.out ?? values.run!);
const recording = values['import-starry'] && resolve(values['import-starry']);
const inputTrace = values.run && resolve(values.run, 'evidence/tool-calls.jsonl');
const evidence = join(run, 'evidence');
const replay = join(run, 'replay');
const cli = resolve(values.cli ?? 'packages/cli/dist/cli.js');
const ffmpeg = values.ffmpeg ?? Bun.which('ffmpeg');
if (!ffmpeg) throw new Error('FFmpeg is required. Use --ffmpeg to select a binary.');

async function optionalRead(path: string) {
  return readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

async function version(command: string[]) {
  const child = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [output, errors, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exit !== 0) throw new Error(`${command.join(' ')}: ${errors || output}`);
  return output.trim().split('\n')[0]!;
}

const [rawTrace, initial, historical, cliVersion, cliEntry, ffmpegVersion, fonts] =
  await Promise.all([
    inputTrace ? readFile(inputTrace, 'utf8') : Promise.resolve(undefined),
    values.initial
      ? readFile(resolve(values.initial), 'utf8')
      : values.run
        ? optionalRead(resolve(values.run, 'evidence/before.chardesk'))
        : Promise.resolve(undefined),
    recording ? readFile(join(recording, 'curator/art.json'), 'utf8') : Promise.resolve(undefined),
    version([process.execPath, cli, '--version']),
    readFile(cli),
    version([ffmpeg, '-version']),
    registerFonts({
      mono: values['font-mono'],
      cjk: values['font-cjk'],
      emoji: values['font-emoji'],
    }),
  ]);
const calls = recording ? await importStarryTrace(recording) : parseTrace(rawTrace!);
const trace = rawTrace ?? calls.map((call) => JSON.stringify(call)).join('\n') + '\n';
const tracePath = join(evidence, 'tool-calls.jsonl');

const started = performance.now();

type ReplayEvent = {
  kind: CanvasActivityEvent['kind'];
  agent: string;
  bounds: CanvasActivityEvent['bounds'];
};
type Step = {
  id: string;
  agent: ToolCall['agent'];
  tool: string;
  source: { startedAt: number; finishedAt: number };
  video: { startFrame: number; resultFrame?: number; startMs: number; resultMs?: number };
  omittedIdleBeforeMs: number;
  events: ReplayEvent[];
  recorded: Record<string, unknown>;
  replayed?: Record<string, unknown>;
  differences?: string[];
};
const steps: Step[] = [];
const manifest = {
  schemaVersion: 1,
  kind: 'original-tool-replay',
  status: 'failed',
  trace: { path: '../evidence/tool-calls.jsonl', sha256: sha256(trace), calls: calls.length },
  initialCanvas: {
    kind: initial === undefined ? 'blank' : 'snapshot',
    semanticSha256: '',
    sourceSha256: initial === undefined ? null : sha256(initial),
  },
  finalCanvas: { semanticSha256: '', archivedRegion: 'unavailable' },
  renderer: {
    platform: process.platform,
    cliVersion,
    cliEntrySha256: sha256(cliEntry),
    openTuiVersion: (await Bun.file(resolve('node_modules/@opentui/core/package.json')).json())
      .version,
    segmentation: {
      bun: Bun.version,
      icu: process.versions.icu,
      unicode: process.versions.unicode,
    },
    fonts,
    viewport: { columns, rows, x, y },
    palette,
    ...capture,
  },
  time: {
    source: 'recorded invocation timestamps',
    timebase: 'frame / framesPerSecond',
    interCallIdleMs: idleMs ?? null,
    activityWindowMs: 10_000,
    omittedIdleMs: 0,
    prerollMs: 500,
    postrollMs: 1500,
  },
  encoder: { version: ffmpegVersion, output: null as string | null, bytes: 0 },
  metrics: {} as Record<string, number>,
  steps,
  error: undefined as string | undefined,
};

async function treeBytes(directory: string): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true });
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      try {
        return entry.isDirectory() ? await treeBytes(path) : (await stat(path)).size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return 0;
      }
    })
  );
  return sizes.reduce((total, size) => total + size, 0);
}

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
        key === 'content' || key === 'result' ? sha256(JSON.stringify(output[key])) : output[key],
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
      '--agent-name',
      call.agent.name,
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

async function recordVideo() {
  await using resources = new AsyncDisposableStack();
  const home = join(scratch, 'runtime');
  const paths = resolveAppPaths({ environment: { CHARDESK_HOME: home } });
  const workspace = TerminalWorkspace.empty();
  resources.defer(() => workspace.dispose());
  const sessions = await LocalSessions.open(paths);
  resources.defer(() => sessions.dispose());
  await sessions.attach(workspace);
  const file =
    initial === undefined
      ? await sessions.create('Canvas Replay')
      : await sessions.open((await sessions.createManaged('Canvas Replay', initial)).id);
  assert(file.address);
  const address = file.address;
  const clock = new ManualClock();
  const terminal = await createTestRenderer({
    width: columns,
    height: rows,
    clock,
    nativeSceneVerify: false,
  });
  resources.defer(() => terminal.dispose());
  const platform =
    process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux';
  const surface = new CanvasSurface(terminal.renderer, workspace.model, 'Canvas Replay', platform);
  terminal.renderer.root.add(surface);
  resources.defer(attachControls(surface, () => {}, undefined, workspace, sessions));
  surface.appearance.acceptPalette(palette, 'dark');
  workspace.model.viewport = { ...workspace.model.viewport, x, y };
  const endpoint = await startLocalEndpoint(paths, workspace, sessions);
  resources.defer(endpoint);
  const documentHash = () => {
    const draft = workspace.model.documents.getDocumentDraft(address.documentId)!;
    return sha256(
      semanticDocumentSource({
        ...draft,
        pages: draft.pages.map((page, index) => ({ ...page, id: `page-${index + 1}` })),
      })
    );
  };
  manifest.initialCanvas.semanticSha256 = documentHash();
  let current: Step | undefined;
  let latestActivityFrame = -Infinity;
  resources.defer(
    sessions.agents.subscribeActivity((event) => {
      current?.events.push({ kind: event.kind, agent: event.agent.id, bounds: event.bounds });
      latestActivityFrame = current?.video.resultFrame ?? latestActivityFrame;
    })
  );
  const videoPath = join(scratch, 'original.mp4');
  const fps = capture.framesPerSecond;
  const video = openVideo(ffmpeg!, videoPath, columns, rows);
  resources.defer(() => video.abort());
  let peakObservedScratchBytes = await treeBytes(scratch);
  let caption = 'Canvas Replay';
  let sourceMs = calls[0]!.startedAt;
  let clockMs = 0;
  const atMs = (frame: number) => Math.round((frame * 1000) / fps);
  const frameAt = (ms: number) => Math.round((ms * fps) / 1000);
  const advanceClock = (ms: number) => {
    clock.advance(ms);
    clockMs += ms;
  };
  let cutClockMs = 0;
  async function hold(frames: number) {
    for (let i = 0; i < frames; i++) {
      advanceClock(cutClockMs + atMs(video.frames + 1) - clockMs);
      await terminal.renderOnce();
      await video.frame(terminal.captureSpans(), caption);
    }
  }
  const lead = frameAt(manifest.time.prerollMs);
  await hold(lead);
  const origin = sourceMs;
  for (const call of calls) {
    const toStart = lead + frameAt(call.startedAt - origin) - frameAt(manifest.time.omittedIdleMs);
    const gap = Math.max(0, toStart - video.frames);
    const activityUntil = latestActivityFrame + frameAt(manifest.time.activityWindowMs);
    const keep =
      idleMs === undefined
        ? gap
        : Math.min(gap, Math.max(frameAt(idleMs), activityUntil - video.frames));
    await hold(keep);
    const skippedMs = gap > keep ? Math.min(call.startedAt - sourceMs, atMs(gap - keep)) : 0;
    cutClockMs += skippedMs;
    manifest.time.omittedIdleMs += skippedMs;
    current = {
      id: call.id,
      agent: call.agent,
      tool: call.tool,
      source: { startedAt: call.startedAt, finishedAt: call.finishedAt },
      video: { startFrame: video.frames, startMs: atMs(video.frames) },
      omittedIdleBeforeMs: skippedMs,
      events: [],
      recorded: summarize(call.code, call.output),
    };
    steps.push(current);
    caption = `${call.id}  ${call.agent.name}  ${call.tool}`;
    const untilResult = Math.max(
      1,
      lead + frameAt(call.finishedAt - origin) - frameAt(manifest.time.omittedIdleMs) - video.frames
    );
    await hold(untilResult);
    current.video.resultFrame = video.frames;
    current.video.resultMs = atMs(video.frames);
    const result = await invoke(call, home, file.path);
    const { recorded } = current;
    const replayed = summarize(result.exit, result.output);
    current.replayed = replayed;
    current.differences = [...new Set([...Object.keys(recorded), ...Object.keys(replayed)])].filter(
      (key) => JSON.stringify(recorded[key]) !== JSON.stringify(replayed[key])
    );
    caption += result.exit === 0 ? '  completed' : '  failed';
    if (result.output.code === 'execution_unknown' || result.exit !== call.code)
      throw new Error(
        `${call.id} diverged: ${String(result.output.message ?? result.output.code ?? result.exit)}`
      );
    await hold(1);
    peakObservedScratchBytes = Math.max(peakObservedScratchBytes, await treeBytes(scratch));
    sourceMs = call.finishedAt;
    console.log(
      `${call.id} ${call.agent.name} ${call.tool} ${current.events.map((event) => event.kind).join(',') || '·'}`
    );
  }
  await hold(
    Math.max(
      frameAt(manifest.time.postrollMs),
      latestActivityFrame + frameAt(manifest.time.activityWindowMs) - video.frames
    )
  );
  manifest.finalCanvas.semanticSha256 = documentHash();
  if (historical) {
    verifyArchivedRegion(historical, workspace, address);
    manifest.finalCanvas.archivedRegion = 'matched';
  }
  const metrics = await video.finish();
  manifest.metrics = {
    ...metrics,
    captureElapsedMs: Math.round(performance.now() - started),
    peakObservedScratchBytes: Math.max(peakObservedScratchBytes, await treeBytes(scratch)),
  };
  manifest.encoder.bytes = (await stat(videoPath)).size;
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

await mkdir(run, { recursive: true });
await mkdir(replay);
const scratch = await mkdtemp(join(replay, '.capture-'));
try {
  await mkdir(evidence, { recursive: true });
  if (inputTrace !== tracePath) await writeFile(tracePath, trace, { flag: 'wx' });
  const initialPath = join(evidence, 'before.chardesk');
  if (initial !== undefined && (await optionalRead(initialPath)) !== initial)
    await writeFile(initialPath, initial, { flag: 'wx' });
  await recordVideo();
  await rename(join(scratch, 'original.mp4'), join(replay, 'original.mp4'));
  manifest.encoder.output = 'original.mp4';
  manifest.status = steps.some((step) => step.differences?.length)
    ? 'completed-with-differences'
    : 'verified';
} catch (error) {
  manifest.error = String(error);
  throw error;
} finally {
  await rm(scratch, { recursive: true, force: true });
  await writeFile(join(replay, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
  });
}
