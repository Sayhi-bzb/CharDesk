import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openReplayCapture } from './replay-capture.ts';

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

await using capture = await openReplayCapture({
  out: values.out,
  initial: values.initial ? await readFile(values.initial, 'utf8') : undefined,
});
console.log(`CHARDESK_HOME=${JSON.stringify(capture.home)}`);
console.log(`Canvas file: ${capture.file}`);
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
console.log(await capture.seal());
