import { RGBA } from '@opentui/core';
import { terminalRoleColor } from '../../packages/terminal/src/activityEffects.ts';
import type { CanvasSurface } from '../../packages/terminal/src/surface.ts';
import { TachyonEffects } from '../../packages/terminal/src/tachyonfx.ts';
import { createReplaySampler } from './replay-sampler.ts';

export {
  DEFAULT_TIMELINE_ZOOM, TIMELINE_MIN_TICK_MS,
  timelineRulerInterval, timelineZoomSpan,
} from './replay-sampler.ts';

export function playheadColor(range: RGBA) {
  const [red, green, blue] = range.toInts();
  return RGBA.fromInts(255 - red, 255 - green, 255 - blue);
}

export function createReplayEffects(canvas: CanvasSurface) {
  let effects: TachyonEffects | undefined;
  return createReplaySampler(
    index => terminalRoleColor(canvas, index),
    (units, duration) => (effects ??= new TachyonEffects()).write(units, duration)
  );
}
