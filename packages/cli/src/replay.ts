import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveAppPaths } from '@chardesk/local-runtime/appPaths';

const help = [
  'Usage:',
  '  chardesk replay [run-directory] [--root <library>]...',
  '  chardesk replay inspect [--run <run-directory>] [--root <library>]...',
  '  chardesk replay record [--out <new-directory>] [--initial <canvas-file>] [--seconds <1–86400>]',
  '  chardesk replay demo [--out <new-directory>] [--agents <count>] [--seconds <1–3600>]',
  '  chardesk replay demo --stop <run-directory>',
  '',
  'Open Replay in an interactive terminal. Press r for Records or F1 for shortcuts.',
  'Record starts an isolated Canvas. Use the printed CHARDESK_HOME and Canvas file for agent calls.',
  'Demo uses scripted agents. Stop with Ctrl+C or set --seconds.',
].join('\n');

const text = { type: 'string' } as const;
const common = { out: text, seconds: text };

export async function runReplay(args: string[], library?: string): Promise<number> {
  const [action, ...rest] = args;
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help, '\nDefault library:', library ?? 'recordings in the CharDesk data directory');
    return 0;
  }
  try {
    const root = library ?? join(resolveAppPaths().data, 'recordings');
    if (action === 'record') {
      const { values } = parseArgs({ args: rest, options: { ...common, initial: text } });
      const { recordReplay } = await import('../../../scripts/quality/replay-recorder.ts');
      await recordReplay(values, root);
    } else if (action === 'demo') {
      const { values } = parseArgs({ args: rest, options: { ...common, agents: text, stop: text } });
      const { demoReplay } = await import('../../../scripts/quality/replay-demo.ts');
      await demoReplay(values, root, library ? 'npm run evals:live-demo --' : 'chardesk replay demo');
    } else {
      const { values, positionals } = parseArgs({
        args: action === 'inspect' ? rest : args,
        options: { run: text, root: { ...text, multiple: true } },
        allowPositionals: true,
      });
      if (positionals.length + Number(values.run !== undefined) > 1)
        throw new Error('Specify one recording directory.');
      const run = values.run ?? positionals[0];
      if (run !== undefined && !(await stat(run).catch(() => undefined))?.isDirectory())
        throw new Error(`Recording directory not found: ${run}`);
      const { inspectReplay } = await import('../../../scripts/quality/replay-inspector.ts');
      await inspectReplay({ ...values, run }, root);
    }
    return 0;
  } catch (error) {
    console.error('chardesk replay:', error instanceof Error ? error.message : String(error));
    return 1;
  }
}
