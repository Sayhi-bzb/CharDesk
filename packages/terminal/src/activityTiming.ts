export const ACTIVITY_FRAMES_PER_SECOND = 30;
export const ACTIVITY_DURATION_UNIT_MS = 600;
export const ACTIVITY_HIGHLIGHT_MS = ACTIVITY_DURATION_UNIT_MS;

export function writeActivityDuration(mode: 'character' | 'line', units: number) {
  const perInterval = mode === 'character' ? 8 : 2;
  const maxIntervals = mode === 'character' ? 15 : 10;
  return ACTIVITY_DURATION_UNIT_MS * Math.min(maxIntervals, Math.max(1, Math.ceil(units / perInterval)));
}

export function eraseCharacterActivityDuration(units: number) {
  return ACTIVITY_DURATION_UNIT_MS * Math.min(25, Math.max(1, Math.ceil(units / 4)));
}
