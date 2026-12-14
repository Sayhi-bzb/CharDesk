import { readFile, mkdir, writeFile } from "node:fs/promises";
import { openSync } from "fontkit";

export async function generateGlyphCoverage(verify, packs = ["fonts", "font-maple", "font-fusion", "font-xiaolai"]) {
  for (const pack of packs) {
    const root = new URL(`../../packages/${pack}/`, import.meta.url);
    const css = await readFile(new URL("fonts.css", root), "utf8");
    const rows = [];
    for (const [, body] of css.matchAll(/@font-face\s*\{([^}]+)\}/g)) {
      const fields = Object.fromEntries(
        [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()])
      );
      const file = fields.src?.match(/url\(['"]?\.\/([^'"\s)]+)['"]?\)/)?.[1];
      if (!file || !fields["font-family"])
        throw new Error(`Invalid bundled font face: ${pack}`);
      const font = openSync(new URL(file, root));
      const points = fields["unicode-range"] ? [] : font.characterSet.filter(cp => font.hasGlyphForCodePoint(cp));
      for (const range of fields["unicode-range"]?.split(",") ?? []) {
        const match = range.trim().match(/^U\+([\da-f]+)(?:-([\da-f]+))?$/i);
        if (!match) throw new Error(`Invalid bundled font range: ${range}`);
        const end = parseInt(match[2] ?? match[1], 16);
        for (let cp = parseInt(match[1], 16); cp <= end; cp++)
          if (font.hasGlyphForCodePoint(cp)) points.push(cp);
      }
      const spans = [];
      for (const cp of points.sort((a, b) => a - b)) {
        const last = spans.at(-1);
        if (last && cp <= last[1] + 1) last[1] = cp;
        else spans.push([cp, cp]);
      }
      const ranges = spans.map(([a, b]) => a === b ? a.toString(36) : a.toString(36) + "-" + b.toString(36)).join(",");
      rows.push([fields["font-family"].replace(/^['"]|['"]$/g, ""), fields["font-weight"] === "700", file, ranges]);
    }
    if (!rows.length) throw new Error(`No font faces in ${pack}`);
    const output = 'export const faces: [string, boolean, string, string][] = [\n' +
      rows.map(row => '  ' + JSON.stringify(row) + ',').join('\n') + '\n];\n';
    const path = new URL("src/generated/glyph-coverage.ts", root);
    if (verify) {
      if (await readFile(path, "utf8") !== output) throw new Error(`Stale ${pack} coverage. Run npm run fonts:coverage`);
    } else {
      await mkdir(new URL(".", path), { recursive: true });
      await writeFile(path, output);
    }
  }
}
