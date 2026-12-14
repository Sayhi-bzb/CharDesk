import { Database } from 'bun:sqlite';
import { join } from 'node:path';

export const REPLAY_WRITER_LOCK = '.writer.sqlite';

export class ReplayWriterBusyError extends Error {}

export function lockReplayWriter(directory: string, create = true) {
  const db = new Database(join(directory, REPLAY_WRITER_LOCK), { create });
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code === 'SQLITE_BUSY')
      throw new ReplayWriterBusyError('The recorder is still running. Stop it before managing this recording.');
    throw error;
  }
  return { [Symbol.dispose]: () => db.close() };
}

export async function checkLegacyReplayWriter(path: string) {
  const cannotCheck = 'Could not verify that the old recorder has stopped. Checking older recordings requires lsof.';
  let result;
  try {
    result = Bun.spawn(['lsof', '-nP', '-Fa', '--', path], { stdout: 'pipe', stderr: 'pipe' });
  } catch {
    throw new Error(cannotCheck);
  }
  const [code, files, diagnostics] = await Promise.all([
    result.exited, new Response(result.stdout).text(), new Response(result.stderr).text(),
  ]);
  if ((code !== 0 && code !== 1) || diagnostics.trim()) throw new Error(cannotCheck);
  if (/^a[wu]$/m.test(files))
    throw new Error('The recorder is still running. Stop it before managing this recording.');
}
