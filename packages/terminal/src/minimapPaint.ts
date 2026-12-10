import { cellRectContainsPoint, type CellRect } from '@chardesk/cell-core';
import { projectMinimapObservation, type MinimapFrame } from './minimap.ts';

type Observation<Ink> = { bounds: CellRect; color: Ink; observation?: true };
type MinimapPalette<Ink> = {
  foreground: Ink;
  chrome: Ink;
  muted: Ink;
  viewport: Ink;
  terminalForeground: Ink | null;
  terminalBackground: Ink | null;
  fromHex(value: string): Ink;
  components(color: Ink): readonly [number, number, number];
  fromComponents(r: number, g: number, b: number): Ink;
  feedback(role: Ink, background: Ink, foreground: Ink): { background: Ink; foreground: Ink };
};

export function paintMinimap<Ink>(
  frame: MinimapFrame,
  regions: readonly Observation<Ink>[],
  palette: MinimapPalette<Ink>,
  draw: (text: string, x: number, y: number, foreground: Ink, background: Ink, dim?: boolean) => void
) {
  const p = frame.panel;
  const width = p.width - 2;
  const { foreground, chrome, muted, terminalForeground, terminalBackground } = palette;
  draw('┌' + '─'.repeat(width) + '┐', p.x, p.y, muted, chrome);
  draw('└' + '─'.repeat(width) + '┘', p.x, p.y + p.height - 1, muted, chrome);
  for (let y = 1; y < p.height - 1; y++) {
    draw('│', p.x, p.y + y, muted, chrome);
    draw('│', p.x + p.width - 1, p.y + y, muted, chrome);
  }

  const colors = frame.colors.map(color =>
    color.kind === 'literal' ? palette.fromHex(color.value) : terminalForeground ?? foreground);
  const luma = (color: Ink) => {
    const [r, g, b] = palette.components(color);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  };
  const tint = (color: Ink) => {
    const lightness = luma(color);
    const target = terminalForeground !== null && terminalBackground !== null
      ? Math.abs(lightness - luma(terminalForeground)) >= Math.abs(lightness - luma(terminalBackground))
        ? terminalForeground : terminalBackground
      : null;
    const pole = lightness < 0.5 ? 1 : 0;
    const [r, g, b] = palette.components(color);
    const [tr, tg, tb] = target === null ? [pole, pole, pole] : palette.components(target);
    return palette.fromComponents(r + (tr - r) * 0.18, g + (tg - g) * 0.18, b + (tb - b) * 0.18);
  };
  const native = (id: number) =>
    Boolean(id && terminalForeground === null && frame.colors[id - 1]!.kind === 'foreground');
  const highlighted = colors.map((color, index) => native(index + 1) ? color : tint(color));
  const observations = regions.flatMap(({ observation, bounds, color }) =>
    observation ? [{ ...projectMinimapObservation(frame, bounds), color }] : []);

  for (let y = 0; y < p.height - 2; y++) {
    for (let x = 0; x < width; x++) {
      const top = frame.pixels[y * 2 * width + x]!;
      const bottom = frame.pixels[(y * 2 + 1) * width + x]!;
      const inside = cellRectContainsPoint(frame.viewport, { x, y });
      const inks = inside ? highlighted : colors;
      const backing = inside ? palette.viewport : terminalBackground ?? chrome;
      const lower = !top || (bottom && top !== bottom && native(bottom));
      const ink = lower ? bottom : top;
      const paper = lower ? top : bottom;
      const full = top && top === bottom;
      const observation = observations.findLast(area => cellRectContainsPoint(area, { x, y }));
      if (observation?.marker) {
        draw(observation.marker, p.x + 1 + x, p.y + 1 + y, observation.color, backing);
        continue;
      }
      const text = ink ? inks[ink - 1]! : foreground;
      const fill = paper && !full ? inks[paper - 1]! : backing;
      const overlay = observation && palette.feedback(observation.color, fill, text);
      const glyph = full ? '█' : ink ? (lower ? '▄' : '▀') : ' ';
      draw(glyph, p.x + 1 + x, p.y + 1 + y,
        overlay ? full ? overlay.background : overlay.foreground : text,
        overlay?.background ?? fill, inside && native(ink));
    }
  }
}
