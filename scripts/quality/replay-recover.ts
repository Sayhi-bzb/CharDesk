import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { atomicWrite, sourceDigest } from '../../packages/local-runtime/src/storage.ts';
import { discoverRecordings, readRecording, REPLAY_ARCHIVE, REPLAY_LIBRARY, serializeRecording } from './replay-recording.ts';
import { parseTrace, readReplayInitial } from './replay-trace.ts';

const { values } = parseArgs({ options: {
  root: { type: 'string', multiple: true },
  library: { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean' },
} });
if (values.help) {
  console.log('npm run evals:recover -- [--dry-run] [--root <legacy-root>] [--library <recording-root>]');
  process.exit(0);
}

const library = resolve(values.library ?? REPLAY_LIBRARY);
const target = await discoverRecordings([library]);
const sources = await discoverRecordings(values.root ?? ['evals/runs', 'test-results'], { includeLegacy: true });
const byId = new Map<string, string[]>();
for (const { directory, title } of sources) {
  if (!await Bun.file(join(directory, 'evidence/tool-calls.jsonl')).exists()) continue;
  const locations = byId.get(title) ?? [];
  locations.push(directory);
  byId.set(title, locations);
}

const mutations = new Set(['canvas_write', 'canvas_fill', 'canvas_erase']);
const contentDifferences = new Set(['bounds', 'writtenCells', 'styledCells', 'erasedCells']);
let actionOnly = 0;
let eligible = 0;
let upgraded = 0;
let failed = 0;
for (const { directory, title } of target) {
  const original = await readRecording(directory);
  if (original.evidence !== 'history unavailable') continue;
  actionOnly++;
  const locations = byId.get(title);
  let source: string;
  let calls: ReturnType<typeof parseTrace>;
  try {
    if (locations?.length !== 1) throw new Error(locations?.length ? 'Ambiguous source' : 'No source tool log');
    source = locations[0]!;
    const trace = await readFile(join(source, 'evidence/tool-calls.jsonl'), 'utf8');
    calls = parseTrace(trace);
    if (serializeRecording(await readRecording(source)) !== serializeRecording(original))
      throw new Error('Source tool log differs from the imported archive');
    if (calls.some((call) => call.tool === 'canvas_code' || 'version' in (call.executedInput ?? call.input)))
      throw new Error('Contains Code Mode or a historical version reference');
    if (!calls.some((call) => call.code === 0 && mutations.has(call.tool)))
      throw new Error('No successful Canvas mutation to reconstruct');
    if (!await readReplayInitial(source)) throw new Error('No usable starting Canvas snapshot');
  } catch (error) {
    console.log(`Skipped ${title}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  eligible++;
  if (values['dry-run']) {
    console.log(`Eligible ${title}: ${calls.length} calls`);
    continue;
  }
  const path = join(directory, REPLAY_ARCHIVE);
  const expected = await readFile(path, 'utf8');
  if (serializeRecording(await readRecording(directory)) !== serializeRecording(original)) continue;
  const scratch = await mkdtemp(join(tmpdir(), 'chardesk-recover-'));
  try {
    const out = join(scratch, title);
    const child = Bun.spawn([process.execPath,
      '--tsconfig-override', fileURLToPath(new URL('../../packages/cli/tsconfig.json', import.meta.url)),
      fileURLToPath(new URL('./replay-reconstruct.ts', import.meta.url)), '--run', source, '--out', out,
    ], {
      stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, , stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    if (exit !== 0) throw new Error(stderr.trim().split('\n').find((line) => line.startsWith('error:')) ?? `Reconstruction exited ${exit}`);
    const recording = await readRecording(out);
    if (recording.evidence !== 'reconstructed' || recording.versions.length < 2)
      throw new Error('No reconstructed Canvas changes');
    const changed = recording.calls.find((call) => mutations.has(call.tool) && call.status === 'completed' &&
      (call.details as { differences?: string[] } | undefined)?.differences?.some((field) => contentDifferences.has(field)));
    if (changed) throw new Error(`Canvas mutation differs at ${changed.id}`);
    recording.sourceArchiveDigest = sourceDigest(serializeRecording(original))!;
    await atomicWrite(path, serializeRecording(recording), async () => {
      if (await readFile(path, 'utf8') !== expected) throw new Error('Recording changed during recovery');
    });
    upgraded++;
    console.log(`Recovered ${title}: ${recording.versions.length} Canvas versions`);
  } catch (error) {
    failed++;
    console.error(`${title}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

console.log(`${actionOnly} action-only · ${eligible} eligible · ${upgraded} recovered · ${failed} failed checks`);
process.exitCode = failed ? 1 : 0;
