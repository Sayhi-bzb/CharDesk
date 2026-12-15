import { expect, test } from 'bun:test';
import { RGBA } from '@opentui/core';
import { raster, videoViewport } from './replay-video-frame.ts';
import type { ReplayVersion } from './replay-recording.ts';

test('the recorded viewport takes precedence over changed cells', () => {
  expect(videoViewport({ initialViewport: [-100, 20, 168, 52], versions: [] })).toEqual([
    -100, 20, 168, 52,
  ]);
});

test('auto framing retains areas erased before the final frame', () => {
  const cell = { char: '█', color: '#454545' };
  const version: ReplayVersion = {
    version: 'v1',
    sequence: 1,
    parentVersion: 'v0',
    timestamp: 10,
    actor: { action: 'write' },
    checkpoint: null,
    change: {
      cells: [
        ['-10,-5', cell, null],
        ['14,20', null, cell],
      ],
    },
  };
  expect(videoViewport({ versions: [version] })).toEqual([-12, -7, 29, 30]);
});

test('half blocks use exact halves and repaint on color changes alone', () => {
  const { width, height, draw } = raster(3, 1);
  const line = (bg: string) => [
    {
      spans: [
        { text: '▀▄█', width: 3, attributes: 0, fg: RGBA.fromHex('#ff0000'), bg: RGBA.fromHex(bg) },
      ],
    },
  ];
  const frame = draw(line('#0000ff'));
  const pixel = (x: number, y: number) =>
    Array.from(frame.subarray((y * width + x) * 4, (y * width + x) * 4 + 3));
  expect(pixel(0, height / 2 - 1)).toEqual([255, 0, 0]);
  expect(pixel(0, height / 2)).toEqual([0, 0, 255]);
  expect(pixel(width / 3, 0)).toEqual([0, 0, 255]);
  expect(pixel(width / 3, height - 1)).toEqual([255, 0, 0]);
  expect(pixel(width - 1, height - 1)).toEqual([255, 0, 0]);
  expect(draw(line('#0000ff'))).toBe(frame);
  const changed = draw(line('#00ff00'));
  expect(changed[width * height * 2 + 1]).toBe(255);
});

test('odd canvas widths retain the final column and pad to an even YUV420 width', () => {
  const { width, height } = raster(547, 153);
  expect(width).toBe(1642);
  expect(height).toBe(918);
});
