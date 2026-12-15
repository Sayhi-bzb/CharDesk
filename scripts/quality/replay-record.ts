import { runReplay } from '../../packages/cli/src/replay.ts';
import { REPLAY_LIBRARY } from './replay-recording.ts';

process.exitCode = await runReplay(['record', ...process.argv.slice(2)], REPLAY_LIBRARY);
