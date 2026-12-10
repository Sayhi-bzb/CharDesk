import { mkdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { atomicWrite, sourceDigest } from '../../packages/local-runtime/src/storage.ts';
import { discoverRecordings, readRecording, REPLAY_ARCHIVE, REPLAY_LIBRARY, serializeRecording } from './replay-recording.ts';

const { values } = parseArgs({ options: {
  from: { type: 'string', multiple: true },
  root: { type: 'string', multiple: true },
  out: { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean' },
} });

if (values.help) {
  console.log('npm run evals:import -- [--from <run-directory>] [--root <legacy-root>] [--out <recording-root>] [--dry-run]');
  process.exit(0);
}

const library = resolve(values.out ?? REPLAY_LIBRARY);
const roots = values.root ?? (values.from ? [] : ['evals/runs', 'test-results']);
const sources = new Set([
  ...(values.from ?? []).map((source) => resolve(source)),
  ...(await discoverRecordings(roots, { includeLegacy: true })).map(({ directory }) => directory),
]);

async function existingArchive(path: string) {
  return readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

let failed = 0;
const planned = new Map<string, string>();
for (const source of sources) {
  const id = basename(source);
  const directory = join(library, id);
  if (source === directory) continue;
  const path = join(directory, REPLAY_ARCHIVE);
  try {
    const recording = await readRecording(source);
    const archive = serializeRecording(recording);
    const existing = planned.get(path) ?? await existingArchive(path);
    if (existing !== undefined) {
      if (existing !== archive) {
        if (planned.has(path)) throw new Error(`Conflicts with ${path}`);
        const previous = await readRecording(directory);
        if (serializeRecording(previous) !== archive && previous.sourceArchiveDigest !== sourceDigest(archive))
          throw new Error(`Conflicts with ${path}`);
      }
      console.log(`Skipped ${id} (already imported)`);
      continue;
    }
    if (!values['dry-run']) {
      await mkdir(directory, { recursive: true });
      try {
        await atomicWrite(path, archive, undefined, 0o600, false);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await existingArchive(path) !== archive)
          throw error;
        console.log(`Skipped ${id} (already imported)`);
        continue;
      }
    }
    planned.set(path, archive);
    console.log(`${values['dry-run'] ? 'Would import' : 'Imported'} ${id} (${recording.evidence})`);
  } catch (error) {
    console.error(`${source}: ${error instanceof Error ? error.message : String(error)}`);
    failed++;
  }
}

process.exitCode = failed ? 1 : 0;
