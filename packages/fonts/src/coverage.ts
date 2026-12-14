import { faces as coreFaces } from "./generated/glyph-coverage.js";
import type { CharDeskFontProfile } from "./index.js";

type Face = readonly [family: string, bold: boolean, file: string, ranges: string];
export type CharDeskGlyph = Readonly<{
  text: string;
  family: string;
  cssFamily: string;
  bold: boolean;
  files: readonly string[];
}>;

type Pack = { pack: string; faces: readonly Face[] };
const indices = new WeakMap<readonly Face[], Map<string, Map<number, string>>>();
const indexFaces = ({ pack, faces }: Pack) => {
  const cached = indices.get(faces);
  if (cached) return cached;
  const families = new Map<string, Map<number, string>>();
  for (const [family, bold, file, ranges] of faces) {
    const key = bold ? family + ":bold" : family;
    let points = families.get(key);
    if (!points) families.set(key, points = new Map());
    const path = pack + "/" + file;
    if (!ranges) continue;
    for (const range of ranges.split(",")) {
      const [start, end = start] = range.split("-");
      const last = parseInt(end!, 36);
      for (let point = parseInt(start!, 36); point <= last; point++) points.set(point, path);
    }
  }
  indices.set(faces, families);
  return families;
};

export function createGlyphResolver(profile: CharDeskFontProfile, ...packs: Pack[]) {
  packs.push({ pack: "fonts", faces: coreFaces });
  let index: Map<string, Map<number, string>> | undefined;
  const cache = new Map<string, CharDeskGlyph>();
  const resolve = (text: string, bold: boolean): CharDeskGlyph | undefined => {
    index ??= new Map(packs.flatMap(pack => [...indexFaces(pack)]));
    const spec = profile.capabilities[profile.resolveCapability(text)];
    const nativeBold = bold && spec.boldStrategy === "native";
    const stack = nativeBold ? spec.families.bold ?? spec.families.regular : spec.families.regular;
    const declared = stack.split(",").map(name => name.trim().replace(/^['"]|['"]$/g, ""));
    const families = new Set(declared);
    for (const name of index.keys()) if (!name.endsWith(":bold")) families.add(name);
    const points = Array.from(text).filter(c => !/\p{Default_Ignorable_Code_Point}/u.test(c)).map(c => c.codePointAt(0)!);
    if (!points.length) points.push(32);
    for (const family of families) {
      for (const weight of nativeBold ? [true, false] : [false]) {
        const coverage = index.get(weight ? family + ":bold" : family);
        if (!coverage || !points.every(point => coverage.has(point))) continue;
        const files = [...new Set(points.map(point => coverage.get(point)!))];
        const preferred = declared.indexOf(family);
        const cssFamily = preferred >= 0 && declared.slice(0, preferred).every(name => index!.has(name))
          ? stack
          : [`'${family}'`, ...stack.split(",").filter((_, i) => i !== preferred).map(name => name.trim())].join(", ");
        return { text, family, cssFamily, bold: weight, files };
      }
    }
    return undefined;
  };
  return (grapheme: string, bold: boolean): CharDeskGlyph => {
    const key = (bold ? "1" : "0") + grapheme;
    const cached = cache.get(key);
    if (cached) return cached;
    const text = /\p{Mark}/u.test(grapheme) ? grapheme.normalize("NFC") : grapheme;
    const glyph = resolve(text, bold) ?? resolve("□", false);
    if (!glyph) throw new Error("Bundled fonts lack the missing glyph marker");
    if (cache.size >= 8192) cache.clear();
    cache.set(key, glyph);
    return glyph;
  };
}
