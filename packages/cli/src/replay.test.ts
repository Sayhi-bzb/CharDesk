import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { resolveAppPaths } from '@chardesk/local-runtime/appPaths';
import { runReplay } from './replay';

const commands = vi.hoisted(() => ({
  inspectReplay: vi.fn(),
  recordReplay: vi.fn(),
  demoReplay: vi.fn(),
}));
vi.mock('../../../scripts/quality/replay-inspector.ts', () => commands);
vi.mock('../../../scripts/quality/replay-recorder.ts', () => commands);
vi.mock('../../../scripts/quality/replay-demo.ts', () => commands);

describe('chardesk replay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('uses the same per-user library for playback, capture and demos', async () => {
    const library = join(resolveAppPaths().data, 'recordings');
    expect(await runReplay([])).toBe(0);
    expect(commands.inspectReplay).toHaveBeenCalledWith({}, library);
    expect(await runReplay(['record', '--initial', 'start.chardesk', '--seconds', '3'])).toBe(0);
    expect(commands.recordReplay).toHaveBeenCalledWith({ initial: 'start.chardesk', seconds: '3' }, library);
    expect(await runReplay(['demo', '--seconds', '1'])).toBe(0);
    expect(commands.demoReplay).toHaveBeenCalledWith({ seconds: '1' }, library, 'chardesk replay demo');
  });

  it('keeps the repository library override and accepts either directory syntax', async () => {
    for (const args of [['.'], ['inspect', '--run', '.']]) {
      expect(await runReplay([...args, '--root', 'a', '--root', 'b'], 'repo')).toBe(0);
      expect(commands.inspectReplay).toHaveBeenLastCalledWith({ run: '.', root: ['a', 'b'] }, 'repo');
    }
  });

  it('rejects conflicting inputs before opening a terminal or creating a capture', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runReplay(['.', '--run', '.'])).toBe(1);
    expect(await runReplay(['record', '--run', '.'])).toBe(1);
    expect(commands.inspectReplay).not.toHaveBeenCalled();
    expect(commands.recordReplay).not.toHaveBeenCalled();
  });
});
