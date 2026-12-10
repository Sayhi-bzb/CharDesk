import { rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { callRunningSession } from '../../packages/local-runtime/src/ipc.ts';
import { openReplayCapture } from './replay-capture.ts';
import { readLiveManifest, REPLAY_EVENTS, REPLAY_STALE_MS } from './replay-recording.ts';

const { values } = parseArgs({
  options: { out: { type: 'string' }, stop: { type: 'string' } },
});
const activeMarker = '.live-agent-demo';
const stopMarker = '.stop-live-agent-demo';

if (values.stop) {
  const directory = resolve(values.stop);
  if (values.out || !await Bun.file(join(directory, activeMarker)).exists() ||
      !await readLiveManifest(directory) ||
      Date.now() - (await stat(join(directory, REPLAY_EVENTS))).mtimeMs >= REPLAY_STALE_MS)
    throw new Error('Select a running Live Agent demo with --stop <recording-directory>.');
  await writeFile(join(directory, stopMarker), '', { mode: 0o600 });
  console.log(`Stop requested for ${basename(directory)}.`);
  process.exit(0);
}

const controller = new AbortController();
const interrupt = () => controller.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

const colors = [39, 48, 213, 221, 75, 208, 117, 141];
const levels = [2, 6, 10, 14];
const agents = Array.from({ length: 20 }, (_, index) => {
  const number = String(index + 1).padStart(3, '0');
  const label = `Agent ${number}`;
  const color = `\x1b[38;5;${colors[index % colors.length]}m`;
  const reset = '\x1b[0m';
  return {
    identity: { id: `live-demo-${number}`, name: label },
    at: [2 + index % 4 * 20, 1 + Math.floor(index / 4) * 4],
    frames: levels.map((_, phase) => {
      const filled = levels[(phase + index) % levels.length]!;
      return color + label + reset + '\n' + color + '━'.repeat(filled) + reset + '─'.repeat(14 - filled);
    }),
  };
});

await using capture = await openReplayCapture({ out: values.out, prefix: 'live-agent-demo.' });
const marker = join(capture.directory, activeMarker);
const stop = join(capture.directory, stopMarker);
await writeFile(marker, '', { flag: 'wx', mode: 0o600 });
const timer = setInterval(() => {
  void stat(stop).then(interrupt, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      console.error(error.message);
      interrupt();
    }
  });
}, 1000);
timer.unref();

console.log(`LIVE ${capture.directory}`);
console.log(`Stop with Ctrl+C or npm run evals:live-demo -- --stop "${capture.directory}"`);
try {
  for (let index = 0; !controller.signal.aborted; index++) {
    const agent = agents[index % agents.length]!;
    const phase = Math.floor(index / agents.length) % levels.length;
    const reply = await callRunningSession(capture.paths, { file: capture.file }, 'canvas_write', {
      at: agent.at, content: agent.frames[phase]!, format: 'ansi', writeMode: 'replace',
    }, agent.identity);
    if (!reply.found || reply.result.ok === false || reply.result.persistence !== 'saved')
      throw new Error(reply.found && reply.result.message || 'The demo write was not saved.');
    await delay(index < agents.length - 1 ? 300 : 2000, undefined, { signal: controller.signal });
  }
} catch (error) {
  if (!(error instanceof Error) || error.name !== 'AbortError') throw error;
} finally {
  clearInterval(timer);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  try {
    console.log(await capture.seal());
  } finally {
    await Promise.all([rm(marker, { force: true }), rm(stop, { force: true })]);
  }
}
