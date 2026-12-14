import { cp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function prepareSnapshotFonts(root: string, destination: string) {
  await mkdir(destination, { recursive: true });
  for (const pack of ['fonts', 'font-maple']) {
    const directory = resolve(root, 'packages', pack);
    await cp(resolve(directory, 'assets'), resolve(destination, pack, 'assets'), {
      recursive: true,
    });
    if (pack === 'font-maple')
      await cp(resolve(directory, 'LICENSE'), resolve(destination, pack, 'LICENSE'));
  }
}
