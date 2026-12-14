import type { CellPlaneOperation } from '@chardesk/cell-plane';
import type { ArchivedOperation, ArchivedRecording, ReplayActivity, ReplayVersion } from './replay-recording.ts';

export const HUMAN_EDIT_INTERVAL_MS = 800;

export function versionAt(versions: readonly Pick<ReplayVersion, 'timestamp'>[], timestamp: number) {
  let low = 0;
  let high = versions.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (versions[middle]!.timestamp <= timestamp) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export function decodeReplayActivity(entry: NonNullable<ArchivedRecording['activities']>[number]): ReplayActivity {
  const { event, highlightDurationMs } = entry;
  if (highlightDurationMs !== undefined &&
      ('before' in event || !Number.isSafeInteger(highlightDurationMs) || highlightDurationMs < 1 || highlightDurationMs > 15000))
    throw new Error('Invalid replay highlight duration.');
  if (event.kind === 'code-preview' && (!Array.isArray(event.regions) || !event.regions.length ||
      event.regions.some(region => !region ||
        ![region.x, region.y, region.width, region.height].every(Number.isSafeInteger) ||
        region.width < 1 || region.height < 1)))
    throw new Error('Invalid Code Mode preview regions.');
  const decode = (operation: ArchivedOperation): CellPlaneOperation => {
    if (!('payload' in operation)) return operation;
    if (typeof operation.payload !== 'string') throw new Error('Invalid replay activity payload.');
    const raw = operation.foregroundModes;
    const modes = raw === undefined ? undefined : Object.entries(raw).map(([index, mode], position) => {
      if (index !== String(position) || !Number.isInteger(mode) || mode < 0 || mode > 2)
        throw new Error('Invalid replay activity foreground modes.');
      return mode;
    });
    return {
      ...operation, payload: Uint8Array.from(atob(operation.payload), character => character.charCodeAt(0)),
      foregroundModes: modes && Uint8Array.from(modes),
    };
  };
  return {
    ...entry,
    event: 'before' in event ? { ...event, before: decode(event.before), after: decode(event.after) } : event,
  };
}
