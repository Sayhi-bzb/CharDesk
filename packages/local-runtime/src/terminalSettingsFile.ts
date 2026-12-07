import { readFile } from 'node:fs/promises';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export async function readTerminalSettingsFile(path: string, legacyPath?: string) {
  let source: string;
  try {
    source = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !legacyPath) throw error;
    source = await readFile(legacyPath, 'utf8');
  }
  const raw: unknown = JSON.parse(source);
  if (!object(raw) || raw.version !== 1 || !object(raw.values))
    throw new Error('Invalid settings file');
  return { values: raw.values, shortcuts: raw.shortcuts, textProfile: raw.textProfile };
}
