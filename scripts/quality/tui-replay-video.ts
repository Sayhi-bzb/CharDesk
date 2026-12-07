import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { TextAttributes, type CapturedFrame, type RGBA } from '@opentui/core';
import { getGraphemeCellWidth } from '@chardesk/protocol';

export function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export const palette = {
  defaultForeground: '#d5dee7',
  defaultBackground: '#111827',
  palette: ['#182332', '#eb7a78', '#82d99b', '#e0bb6b', '#7ba9fe', '#d996ef', '#6ad8dc', '#d5dee7'],
  cursorColor: null,
  mouseForeground: null,
  mouseBackground: null,
  tekForeground: null,
  tekBackground: null,
  highlightForeground: null,
  highlightBackground: null,
};
export const capture = {
  cellWidth: 12,
  cellHeight: 18,
  fontSize: 15,
  framesPerSecond: 30,
  encoder: { codec: 'libx264', preset: 'medium', crf: 22, pixelFormat: 'yuv420p' },
};

const macFonts = {
  mono: '/System/Library/Fonts/Menlo.ttc',
  cjk: '/System/Library/Fonts/Hiragino Sans GB.ttc',
  emoji: '/System/Library/Fonts/Apple Color Emoji.ttc',
};
const fontNames = { mono: 'Replay Mono', cjk: 'Replay CJK', emoji: 'Replay Emoji' };
const emoji = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;
const cjk =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const color = (value: RGBA, foreground: boolean) =>
  value.intent === 'default'
    ? foreground
      ? palette.defaultForeground
      : palette.defaultBackground
    : '#' +
      value
        .toInts()
        .slice(0, 3)
        .map((part) => part.toString(16).padStart(2, '0'))
        .join('');

export async function registerFonts(overrides: Partial<typeof macFonts>) {
  return Promise.all(
    Object.entries(fontNames).map(async ([kind, family]) => {
      const key = kind as keyof typeof macFonts;
      const path = overrides[key] ?? (process.platform === 'darwin' ? macFonts[key] : undefined);
      if (!path) throw new Error(`Supply --font-${kind} with a local font file.`);
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      if (!GlobalFonts.registerFromPath(path, family))
        throw new Error(`Could not register font ${path}.`);
      return { role: kind, family, path, sha256: hash.digest('hex') };
    })
  );
}

export function openVideo(ffmpeg: string, path: string, columns: number, rows: number) {
  const { cellWidth, cellHeight, fontSize, framesPerSecond, encoder } = capture;
  const margin = 12,
    header = 32;
  const width = columns * cellWidth + margin * 2;
  const height = rows * cellHeight + header + margin;
  const image = createCanvas(width, height);
  const context = image.getContext('2d');
  const child = Bun.spawn(
    [
      ffmpeg,
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      `${width}x${height}`,
      '-framerate',
      String(framesPerSecond),
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      encoder.codec,
      '-preset',
      encoder.preset,
      '-crf',
      String(encoder.crf),
      '-pix_fmt',
      encoder.pixelFormat,
      '-movflags',
      '+faststart',
      path,
    ],
    { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' }
  );

  const diagnostics = new Response(child.stderr).text();
  let key: string | undefined;
  let pixels: Buffer | undefined;
  let frames = 0,
    rasterizedFrames = 0;
  let writeMs = 0;
  const started = performance.now();

  return {
    width,
    height,
    get frames() {
      return frames;
    },
    async frame(screen: CapturedFrame, caption: string) {
      const rows = screen.lines.map((line) =>
        line.spans.map((span) => ({
          text: span.text,
          width: span.width,
          fg: color(span.fg, true),
          bg: color(span.bg, false),
          attributes: span.attributes,
        }))
      );
      const nextKey = JSON.stringify([caption, rows]);
      if (nextKey !== key) {
        context.fillStyle = palette.defaultBackground;
        context.fillRect(0, 0, width, height);
        context.fillStyle = palette.defaultForeground;
        context.font = `${fontSize}px "${fontNames.mono}"`;
        context.fillText(caption, margin, 20, width - 2 * margin);
        for (const [row, spans] of rows.entries()) {
          const y = header + row * cellHeight;
          let x = margin;
          for (const span of spans) {
            const spanWidth = span.width * cellWidth;
            if (span.bg !== palette.defaultBackground) {
              context.fillStyle = span.bg;
              context.fillRect(x, y, spanWidth, cellHeight);
            }
            context.fillStyle = span.fg;
            let left = x;
            for (const { segment } of graphemes.segment(span.text)) {
              const cells = getGraphemeCellWidth(segment);
              if (cells < 1) continue;
              const advance = cells * cellWidth;
              if (segment === '▀' || segment === '▄' || segment === '█') {
                const top = y + (segment === '▄' ? cellHeight / 2 : 0);
                context.fillRect(left, top, advance, segment === '█' ? cellHeight : cellHeight / 2);
              } else if (segment.trim()) {
                const weight = span.attributes & TextAttributes.BOLD ? 'bold ' : '';
                const style = span.attributes & TextAttributes.ITALIC ? 'italic ' : '';
                const family = emoji.test(segment)
                  ? fontNames.emoji
                  : cjk.test(segment)
                    ? fontNames.cjk
                    : fontNames.mono;
                context.font = `${style}${weight}${fontSize}px "${family}"`;
                const offset = Math.max(0, (advance - context.measureText(segment).width) / 2);
                context.save();
                context.beginPath();
                context.rect(left, y, advance, cellHeight);
                context.clip();
                context.fillText(segment, left + offset, y + 14);
                context.restore();
              }
              left += advance;
            }
            if (span.attributes & TextAttributes.UNDERLINE)
              context.fillRect(x, y + 16, spanWidth, 1);
            if (span.attributes & TextAttributes.STRIKETHROUGH)
              context.fillRect(x, y + 8, spanWidth, 1);
            x += spanWidth;
          }
        }
        pixels = image.data();
        key = nextKey;
        rasterizedFrames++;
      }
      const writeStarted = performance.now();
      try {
        if ((await child.stdin.write(pixels!)) < 0) throw new Error('Encoder pipe is closed.');
        await child.stdin.flush();
      } catch (cause) {
        await child.exited;
        throw new Error(`FFmpeg closed its input pipe: ${(await diagnostics).trim()}`, { cause });
      }
      writeMs += performance.now() - writeStarted;
      frames++;
    },
    async finish() {
      await child.stdin.end();
      if ((await child.exited) !== 0) throw new Error(`FFmpeg failed: ${await diagnostics}`);
      return {
        width,
        height,
        frames,
        rasterizedFrames,
        reusedFrames: frames - rasterizedFrames,
        frameFiles: 0,
        pipeWaitMs: Math.round(writeMs),
        encoderElapsedMs: Math.round(performance.now() - started),
      };
    },
    async abort() {
      if (child.exitCode === null) child.kill();
      await child.exited;
    },
  };
}
