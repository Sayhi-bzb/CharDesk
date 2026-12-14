import { expect, it } from "vitest";
import { resolveSnapshotFont as fontResolver } from "@chardesk/local-runtime/rasterFonts";
import { MAPLE_FONT_PROFILE } from "@chardesk/font-maple";
import { resolveCharDeskCanvasFontFace } from "@chardesk/rendering/canvas";

it("registers only the selected shards and shares browser glyph substitutions", () => {
  for (const grapheme of ["\u2061", "①", "ℵ", "中", "🦀", "\u{10ffff}"]) {
    const request = { grapheme, route: "text", bold: true, italic: false, fontProfile: MAPLE_FONT_PROFILE } as const;
    const browser = resolveCharDeskCanvasFontFace(request);
    const raster = resolveCharDeskCanvasFontFace({ ...request, fontResolver });
    expect(raster.family).toMatch(/^'CharDesk Snapshot [a-f0-9]+'$/);
    expect(raster.glyphText).toBe(grapheme === "\u{10ffff}" ? "□" : grapheme);
    expect(browser.glyphText).toBe(raster.glyphText);
    expect(browser.boldStrategy).toBe(raster.boldStrategy);
  }
});
