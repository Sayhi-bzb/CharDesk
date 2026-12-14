import { expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCastFonts } from './cast-fonts';

it('plans only missing output glyphs and respects explicit video fallback fonts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cast-coverage-'));
  const cast = join(root, 'terminal.cast');
  try {
    await writeFile(cast, [
      { version: 2, width: 80, height: 24 },
      [0, 'i', 'ℵ'],
      [1, 'o', '\x1b[31m①①\x1b[0m\u{10ffff}'],
    ].map(event => JSON.stringify(event)).join('\n'));
    const file = 'fonts/assets/julia-mono/graphics.woff2';
    const plan = await planCastFonts(cast, []);
    expect(plan.files).toEqual(new Map([[file, new Set([0x2460])]]));
    expect(plan.missing).toEqual([0x10ffff]);
    const provided = fileURLToPath(new URL('../../packages/' + file, import.meta.url));
    expect((await planCastFonts(cast, [provided])).files.size).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
