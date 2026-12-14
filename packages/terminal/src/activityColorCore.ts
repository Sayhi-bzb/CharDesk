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
import { contentColorContrast, resolveContrastingColor } from '@chardesk/rendering/theme';

const MIN_FEEDBACK_DISTANCE = 0.15;
const FULL_BLEND_DISTANCE = 0.22;
const MAX_AUTHORED_WEIGHT = 0.3;
const TEXT_CONTRAST = 4.5;

const toLab = (rgb: Color) => XYZ_to_OKLab(lin_sRGB_to_XYZ(lin_sRGB(rgb)));
const toLch = (rgb: Color) => OKLab_to_OKLCH(toLab(rgb));
const fromLch = (lch: Color) => gam_sRGB(XYZ_to_lin_sRGB(OKLab_to_XYZ(OKLCH_to_OKLab(lch))));

type ColorAdapter<Ink> = {
  components(color: Ink): Color;
  fromInts(r: number, g: number, b: number): Ink;
  fromHex(hex: string): Ink;
  hex(color: Ink): string;
  identity(color: Ink): number | string;
};

export function createActivityColorResolver<Ink>(adapter: ColorAdapter<Ink>, canvasBackground: Ink, paletteKnown: boolean) {
  const lab = (color: Ink) => toLab(adapter.components(color));

  function fromLab(lab: Color) {
    const [red, green, blue] = mapGamut(OKLab_to_OKLCH(lab), fromLch, toLch);
    return adapter.fromInts(Math.round(255 * red), Math.round(255 * green), Math.round(255 * blue));
  }

  function feedbackBackground(background: Ink, role: Ink, defaultBackground: Color) {
    const [baseL, baseA, baseB] = lab(background);
    const [roleL, roleA, roleB] = lab(role);
    const distance = Math.hypot(roleL - baseL, roleA - baseA, roleB - baseB);
    const [defaultL, defaultA, defaultB] = defaultBackground;
    const deviation = Math.hypot(baseL - defaultL, baseA - defaultA, baseB - defaultB);
    const position = Math.min(1, deviation / FULL_BLEND_DISTANCE);
    const weight = MAX_AUTHORED_WEIGHT * position * position * (3 - 2 * position);
    if (weight === 0 && distance >= MIN_FEEDBACK_DISTANCE) return adapter.fromHex(adapter.hex(role));
    let l = roleL + (baseL - roleL) * weight;
    if (distance * (1 - weight) < MIN_FEEDBACK_DISTANCE)
      l = baseL + (baseL < 0.5 ? MIN_FEEDBACK_DISTANCE : -MIN_FEEDBACK_DISTANCE);
    return fromLab([l, roleA + (baseA - roleA) * weight, roleB + (baseB - roleB) * weight]);
  }

  function readableInk(ink: Ink, inkHex: string, background: string) {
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
    let result = adapter.fromHex(endpoint);
    for (let i = 0; i < 8; i++) {
      const step = (low + high) / 2;
      const candidate = fromLab([l + (target - l) * step, a, b]);
      if (contentColorContrast(adapter.hex(candidate), background) >= TEXT_CONTRAST) {
        high = step;
        result = candidate;
      } else {
        low = step;
      }
    }
    return result;
  }

  const defaultBackground = paletteKnown ? lab(canvasBackground) : undefined;
  const backgrounds = new Map<string, Ink>();
  const inks = new Map<string, Ink>();
  const mixtures = new Map<string, Ink>();
  const mixedRoles = new Set<Ink>();
  function layer(roles: readonly Ink[]) {
    const newest = roles.at(-1);
    if (roles.length < 2) return newest;
    const key = roles.map(role => adapter.hex(role)).join('');
    const cached = mixtures.get(key);
    if (cached) return cached;
    let [l, a, b] = lab(roles[0]!);
    for (const role of roles.slice(1)) {
      const [nextL, nextA, nextB] = lab(role);
      l = l * 0.4 + nextL * 0.6;
      a = a * 0.4 + nextA * 0.6;
      b = b * 0.4 + nextB * 0.6;
    }
    const mixed = fromLab([l, a, b]);
    mixtures.set(key, mixed);
    mixedRoles.add(mixed);
    return mixed;
  }
  function resolve(role: Ink, background: Ink, foreground: Ink) {
    if (!defaultBackground && !mixedRoles.has(role))
      return { background: role, foreground };
    const backgroundHex = adapter.hex(background);
    const backgroundKey = backgroundHex + adapter.hex(role);
    let fill = backgrounds.get(backgroundKey);
    if (!fill) {
      fill = defaultBackground ? feedbackBackground(background, role, defaultBackground) : role;
      backgrounds.set(backgroundKey, fill);
    }
    const inkHex = adapter.hex(foreground);
    const fillHex = adapter.hex(fill);
    const inkKey = inkHex + fillHex + adapter.identity(foreground);
    let ink = inks.get(inkKey);
    if (!ink) {
      ink = readableInk(foreground, inkHex, fillHex);
      inks.set(inkKey, ink);
    }
    return { background: fill, foreground: ink };
  }
  return Object.assign(resolve, { layer });
}
