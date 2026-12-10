import { RGBA, rgbToHex } from '@opentui/core';
import { createActivityColorResolver } from './activityColorCore.ts';

export function activityColorResolver(canvasBackground: RGBA, paletteKnown: boolean) {
  return createActivityColorResolver({
    components: color => [color.r, color.g, color.b],
    fromInts: RGBA.fromInts,
    fromHex: RGBA.fromHex,
    hex: rgbToHex,
    identity: color => color.meta,
  }, canvasBackground, paletteKnown);
}
