import {
  gam_sRGB,
  lin_sRGB,
  lin_sRGB_to_XYZ,
  mapGamut,
  OKLab_to_OKLCH,
  OKLab_to_XYZ,
  OKLCH_to_OKLab,
  XYZ_to_lin_sRGB,
  XYZ_to_OKLab,
  type Color,
} from '@csstools/color-helpers';
import { RGBA, rgbToHex } from '@opentui/core';
import { contentColorContrast, resolveContrastingColor } from '@chardesk/rendering/theme';

const MIN_FEEDBACK_DISTANCE = 0.15;
const FULL_BLEND_DISTANCE = 0.22;
const MAX_AUTHORED_WEIGHT = 0.3;
const TEXT_CONTRAST = 4.5;

const toLab = (rgb: Color) => XYZ_to_OKLab(lin_sRGB_to_XYZ(lin_sRGB(rgb)));
const toLch = (rgb: Color) => OKLab_to_OKLCH(toLab(rgb));
const fromLch = (lch: Color) => gam_sRGB(XYZ_to_lin_sRGB(OKLab_to_XYZ(OKLCH_to_OKLab(lch))));
const lab = (color: RGBA) => toLab([color.r, color.g, color.b]);

function terminalColor(lab: Color) {
  const [red, green, blue] = mapGamut(OKLab_to_OKLCH(lab), fromLch, toLch);
  return RGBA.fromInts(Math.round(255 * red), Math.round(255 * green), Math.round(255 * blue));
}

function feedbackBackground(background: RGBA, role: RGBA, defaultBackground: Color) {
  const [baseL, baseA, baseB] = lab(background);
  const [roleL, roleA, roleB] = lab(role);
  const distance = Math.hypot(roleL - baseL, roleA - baseA, roleB - baseB);
  const [defaultL, defaultA, defaultB] = defaultBackground;
  const deviation = Math.hypot(baseL - defaultL, baseA - defaultA, baseB - defaultB);
  const position = Math.min(1, deviation / FULL_BLEND_DISTANCE);
  const weight = MAX_AUTHORED_WEIGHT * position * position * (3 - 2 * position);
  if (weight === 0 && distance >= MIN_FEEDBACK_DISTANCE) return RGBA.fromHex(rgbToHex(role));
  let l = roleL + (baseL - roleL) * weight;
  if (distance * (1 - weight) < MIN_FEEDBACK_DISTANCE)
    l = baseL + (baseL < 0.5 ? MIN_FEEDBACK_DISTANCE : -MIN_FEEDBACK_DISTANCE);
  return terminalColor([l, roleA + (baseA - roleA) * weight, roleB + (baseB - roleB) * weight]);
}

function readableInk(ink: RGBA, inkHex: string, background: string) {
  if (contentColorContrast(inkHex, background) >= TEXT_CONTRAST) return ink;
  const [l, a, b] = lab(ink);
  const endpoint = resolveContrastingColor(
    l < 0.5 ? '#000000' : '#ffffff',
    background,
    TEXT_CONTRAST
  );
  const target = endpoint === '#000000' ? 0 : 1;
  let low = 0;
  let high = 1;
  let result = RGBA.fromHex(endpoint);
  for (let i = 0; i < 8; i++) {
    const step = (low + high) / 2;
    const candidate = terminalColor([l + (target - l) * step, a, b]);
    if (contentColorContrast(rgbToHex(candidate), background) >= TEXT_CONTRAST) {
      high = step;
      result = candidate;
    } else {
      low = step;
    }
  }
  return result;
}

export function activityColorResolver(canvasBackground: RGBA, paletteKnown: boolean) {
  const defaultBackground = paletteKnown ? lab(canvasBackground) : undefined;
  const backgrounds = new Map<string, RGBA>();
  const inks = new Map<string, RGBA>();
  return (role: RGBA, background: RGBA, foreground: RGBA) => {
    if (!defaultBackground) return { background: role, foreground };
    const backgroundHex = rgbToHex(background);
    const backgroundKey = backgroundHex + rgbToHex(role);
    let fill = backgrounds.get(backgroundKey);
    if (!fill) {
      fill = feedbackBackground(background, role, defaultBackground);
      backgrounds.set(backgroundKey, fill);
    }
    const inkHex = rgbToHex(foreground);
    const fillHex = rgbToHex(fill);
    const inkKey = inkHex + fillHex + foreground.meta;
    let ink = inks.get(inkKey);
    if (!ink) {
      ink = readableInk(foreground, inkHex, fillHex);
      inks.set(inkKey, ink);
    }
    return { background: fill, foreground: ink };
  };
}
