import { rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { callRunningSession } from '../../packages/local-runtime/src/ipc.ts';
import { openReplayCapture } from './replay-capture.ts';
import { readLiveManifest, REPLAY_DEMO_MARKER, REPLAY_DEMO_STOP, REPLAY_EVENTS, REPLAY_STALE_MS } from './replay-recording.ts';

export async function demoReplay(values: { out?: string; seconds?: string; agents?: string; stop?: string }, library: string, command: string) {
  const stress = values.agents !== undefined;
  const maxEventBytes = 32 * 1024 * 1024;
  const batchSize = 32;
  const batchIntervalMs = 250;

  function wholeNumber(value: string | undefined, name: string, max: number) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > max)
      throw new Error(`${name} must be an integer from 1 to ${max}.`);
    return number;
  }

  if (values.stop) {
    const directory = resolve(values.stop);
    if (values.out || stress || values.seconds !== undefined || !await Bun.file(join(directory, REPLAY_DEMO_MARKER)).exists() ||
        !await readLiveManifest(directory) ||
        Date.now() - (await stat(join(directory, REPLAY_EVENTS))).mtimeMs >= REPLAY_STALE_MS)
      throw new Error('Select a running Live Agent demo with --stop <recording-directory>.');
    await writeFile(join(directory, REPLAY_DEMO_STOP), '', { mode: 0o600 });
    console.log(`Stop requested for ${basename(directory)}.`);
    return;
  }

  const agentCount = stress ? wholeNumber(values.agents, '--agents', 10_000) : 20;
  const seconds = values.seconds !== undefined ? wholeNumber(values.seconds, '--seconds', 3600) : stress ? 600 : undefined;
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);

  const colors = [39, 48, 213, 221, 75, 208, 117, 141];
  const levels = [2, 6, 10, 14];
  const agents = Array.from({ length: agentCount }, (_, index) => {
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

  await using capture = await openReplayCapture({ library, out: values.out,
    prefix: stress ? `live-agent-stress-${agentCount}.` : 'live-agent-demo.' });
  const marker = join(capture.directory, REPLAY_DEMO_MARKER);
  const stop = join(capture.directory, REPLAY_DEMO_STOP);
  await writeFile(marker, '', { flag: 'wx', mode: 0o600 });
  const deadline = seconds === undefined ? Infinity : Date.now() + seconds * 1000;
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
  if (stress) console.log(`${agentCount} scripted Agents · Read + Write · up to ${batchSize} calls per ${batchIntervalMs} ms · ${seconds}s or ~32 MiB event log`);
  console.log(`Stop with Ctrl+C or ${command} --stop "${capture.directory}"`);

  async function write(agent: typeof agents[number], at: number[], content: string) {
    const reply = await callRunningSession(capture.paths, { file: capture.file }, 'canvas_write', {
      at, content, format: 'ansi', writeMode: 'replace',
    }, agent.identity);
    if (!reply.found || reply.result.ok === false || reply.result.persistence !== 'saved')
      throw new Error(reply.found && reply.result.message || 'The demo write was not saved.');
  }

  async function runDemo() {
    for (let index = 0; !controller.signal.aborted && Date.now() < deadline; index++) {
      const agent = agents[index % agents.length]!;
      const phase = Math.floor(index / agents.length) % levels.length;
      await write(agent, agent.at, agent.frames[phase]!);
      await delay(index < agents.length - 1 ? 300 : 2000, undefined, { signal: controller.signal });
    }
  }

  async function runStress() {
    const log = join(capture.directory, REPLAY_EVENTS);
    for (let cursor = 0, batch = 0; !controller.signal.aborted && Date.now() < deadline; batch++) {
      if ((await stat(log)).size >= maxEventBytes) {
        console.log('Event log reached its size limit. Sealing the recording.');
        return;
      }
      const started = performance.now();
      const first = cursor % agents.length;
      const sweep = Math.floor(cursor / agents.length);
      const count = Math.min(batchSize, agents.length - first);
      const results = await Promise.allSettled(agents.slice(first, first + count).map(async (agent, index) => {
        const lane = Math.floor(index / 2);
        const x = 2 + lane % 4 * 19;
        const y = 2 + Math.floor(lane / 4) * 4;
        if ((index + sweep) % 2 === 0) {
          const tick = String(batch % 10_000).padStart(4, '0');
          await write(agent, [x, y], agent.frames[batch % levels.length]!.replace('\n', `  ${tick}\n`));
        } else {
          const reply = await callRunningSession(capture.paths, { file: capture.file }, 'canvas_read', {
            bounds: [x, y, 17, 2], level: 'exact', format: 'text',
          }, agent.identity);
          if (!reply.found || reply.result.ok === false)
            throw new Error(reply.found && reply.result.message || 'The demo read failed.');
        }
      }));
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      cursor += count;
      await delay(Math.max(0, batchIntervalMs - (performance.now() - started)), undefined, { signal: controller.signal });
    }
  }

  try {
    await (stress ? runStress() : runDemo());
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
}
