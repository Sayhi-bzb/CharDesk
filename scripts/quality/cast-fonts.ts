import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { openSync } from 'fontkit';
import { MAPLE_FONT_PROFILE } from '../../packages/font-maple/src/index.ts';
import { runPyftsubset } from '../fonts/fonttools.mjs';

export async function planCastFonts(cast: string, paths: string[]) {
  const fonts = paths.flatMap(path => {
    const font = openSync(path);
    return 'fonts' in font ? font.fonts : [font];
  });
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const seen = new Set<string>();
  const missing = new Set<number>();
  const files = new Map<string, Set<number>>();
  const reader = createInterface({ input: createReadStream(cast), crlfDelay: Infinity });
  for await (const line of reader) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (!Array.isArray(event) || event[1] !== 'o' || typeof event[2] !== 'string') continue;
    for (const { segment } of segmenter.segment(stripVTControlCharacters(event[2]))) {
      if (seen.has(segment) || !segment.trim() || /^\p{Control}$/u.test(segment)) continue;
      seen.add(segment);
      const points = Array.from(segment).filter(c => !/\p{Default_Ignorable_Code_Point}/u.test(c))
        .map(c => c.codePointAt(0)!);
      if (fonts.some(font => points.every(point => font.hasGlyphForCodePoint(point)))) continue;
      const glyph = MAPLE_FONT_PROFILE.resolveGlyph(segment, false);
      if (glyph.text === '□' && segment !== '□') {
        for (const point of points) missing.add(point);
        continue;
      }
      for (const file of glyph.files) {
        let subset = files.get(file);
        if (!subset) files.set(file, subset = new Set());
        for (const point of points) subset.add(point);
        for (const c of glyph.text) subset.add(c.codePointAt(0)!);
      }
    }
  }
  return { files, missing: [...missing] };
}

export async function prepareCastFonts(cast: string, paths: string[], scratch: string) {
  const { files, missing } = await planCastFonts(cast, paths);
  const subsets = [];
  for (const [source, points] of files) {
    const path = join(scratch, `fallback-${subsets.length}.ttf`);
    const codes = [...points].map(cp => cp.toString(16)).join(',');
    await runPyftsubset([
      fileURLToPath(new URL('../../packages/' + source, import.meta.url)),
      '--unicodes=' + codes,
      '--output-file=' + path,
    ]);
    subsets.push({ path, source });
  }
  return { subsets, missing };
}
