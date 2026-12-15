import { createCanvas } from '@napi-rs/canvas';
import { TextAttributes, type CapturedLine, type RGBA } from '@opentui/core';
import { getGraphemeCellWidth } from '@chardesk/protocol';
import type { ReplayRecording } from './replay-recording.ts';

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
function color(c: RGBA, fallback: string) {
  if (c.intent === 'default') return fallback;
  const [r, g, b] = c.toInts();
  return '#' + (0x1000000 + r * 65536 + g * 256 + b).toString(16).slice(1);
}

export function raster(cols: number, rows: number) {
  const unit = Math.max(2, Math.min(10, Math.floor(1920 / cols), Math.floor(1080 / (2 * rows))));
  const width = Math.ceil((cols * unit) / 2) * 2,
    height = rows * unit * 2;
  const image = createCanvas(width, height),
    ctx = image.getContext('2d');
  ctx.fillStyle = '#10121c';
  ctx.fillRect(0, 0, width, height);
  const cache: string[] = [];
  let pixels: Buffer;
  function draw(lines: CapturedLine[]) {
    let dirty = false;
    for (const [y, line] of lines.entries()) {
      const spans = line.spans.map((s) => ({
        text: s.text,
        width: s.width,
        fg: color(s.fg, '#d5dee7'),
        bg: color(s.bg, '#10121c'),
        attrs: s.attributes,
      }));
      const key = JSON.stringify(spans);
      if (cache[y] === key) continue;
      cache[y] = key;
      dirty = true;
      let x = 0;
      const top = y * unit * 2;
      for (const s of spans) {
        ctx.fillStyle = s.bg;
        ctx.fillRect(x, top, s.width * unit, unit * 2);
        ctx.fillStyle = s.fg;
        if (/^[▀▄█ ]+$/.test(s.text)) {
          for (let i = 0; i < s.text.length; i++) {
            const c = s.text[i];
            if (c !== ' ')
              ctx.fillRect(
                x + i * unit,
                top + (c === '▄' ? unit : 0),
                unit,
                c === '█' ? unit * 2 : unit
              );
          }
        } else {
          ctx.font =
            (s.attrs & TextAttributes.BOLD ? 'bold ' : '') +
            unit * 1.7 +
            'px "Replay Mono", monospace';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          let cursor = x;
          for (const { segment } of graphemes.segment(s.text)) {
            const w = unit * getGraphemeCellWidth(segment);
            if (w && segment !== ' ') ctx.fillText(segment, cursor + w / 2, top + unit, w);
            cursor += w;
          }
        }
        x += s.width * unit;
      }
    }
    if (dirty) pixels = image.data();
    return pixels;
  }
  return { width, height, draw };
}

export function videoViewport(r: Pick<ReplayRecording, 'initialViewport' | 'versions'>) {
  if (r.initialViewport) return r.initialViewport;
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  function include(key: string) {
    const [x, y] = key.split(',').map(Number);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  for (const version of r.versions) {
    for (const [key] of version.change.cells) include(key);
    for (const page of version.checkpoint?.pages ?? [])
      for (const [key] of page.grid ?? []) include(key);
  }
  return [left - 2, top - 2, right - left + 5, bottom - top + 5] as const;
}
