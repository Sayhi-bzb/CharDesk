import { formatCharDeskStyleNotes, getGraphemeCellWidth, iterateGraphemes } from '@chardesk/protocol';
import { CellPlaneIndex, type CellPlaneOperation } from '@chardesk/cell-plane';
import type { CellRect } from '@chardesk/cell-core';
import { readCanvasTextRegion } from '../../packages/canvas-capabilities/src/textRegion.ts';
import { CANVAS_EXACT_READ_LIMIT } from '../../packages/canvas-capabilities/src/readWindow.ts';
import { historySurface, replaySnapshot } from '../../packages/local-runtime/src/historyProjection.ts';
import { formatAgentInput } from '../../packages/terminal/src/agentActivityFormat.ts';
import type { ReplayActivity, ReplayCall, ReplayVersion } from './replay-recording.ts';
import type { ReplayAnimationInterval } from './replay-sampler.ts';
import { replayActionAt, replayActionTool, replayCallTool, type ReplayTimelineAction } from './replay-timeline.ts';

const DETAIL_HEIGHT = 18;
const MIN_DETAIL_HEIGHT = 5;
type ReplayHistory = readonly Pick<ReplayVersion, 'version' | 'parentVersion' | 'change' | 'checkpoint'>[];

export function replayDetailTab<Ink>(agent: string, selected: boolean, color: Ink, contrast: Ink, chrome: Ink) {
  const label = ` ${agent} `;
  return { label, width: label.length + 1, foreground: selected ? contrast : color, background: selected ? color : chrome, bold: selected };
}

export function replayDetailAgent(agents: readonly string[], selected: string | undefined, direction = 0) {
  const index = selected === undefined ? -1 : agents.indexOf(selected);
  return index < 0 ? agents[0] : agents[((index + direction) % agents.length + agents.length) % agents.length];
}

export function replayDetailRows(
  actions: readonly ReplayTimelineAction[],
  options: {
    start: number; time: number; width: number; atPlayhead: string; empty: string;
    live?: { interrupted: boolean; end: number };
    historicalRead?: { read: (activity: ReplayActivity) => string | undefined; label: string; unavailable: string; empty: string };
    diff?: {
      read: (activity: ReplayActivity) => ReturnType<typeof replayActionDiff>;
      before: string; after: string; empty: string; clipped: string;
    };
    history?: { show: string; preview: string; unavailable: string };
  },
): { text: string; action?: ReplayTimelineAction }[] {
  const rows: { text: string; action?: ReplayTimelineAction }[] = [];
  for (const action of actions) {
    const text = action.kind === 'call'
      ? formatReplayActionDetails(action.call, options.start, options.live)
      : formatReplayAnimationDetails(action.animation, options.start, replayActionTool(action));
    const [summary = '', ...body] = text.split('\n');
    const [tool, ...facts] = summary.split(' · ');
    const activity = action.kind === 'animation' ? action.animation.activity : undefined;
    const event = activity?.event;
    if (event?.kind === 'history' && options.history)
      facts.unshift(event.operation === 'show' ? options.history.show : options.history.preview);
    if (replayActionAt(action, options.time)) facts.push(options.atPlayhead);
    if (rows.length) rows.push({ text: '' }, { text: '' });
    for (const line of wrapReplayActionDetails([`[${tool}]`, ...facts].join(' · '), options.width))
      rows.push({ text: line, action });
    if (activity) {
      if (activity.event.kind === 'read' && activity.event.historical && options.historicalRead) {
        const preview = options.historicalRead;
        const content = preview.read(activity);
        const text = content === undefined ? preview.unavailable : content || preview.empty;
        for (const line of wrapReplayActionDetails(`\n${preview.label}\n${text}`, options.width))
          rows.push({ text: line });
      } else if (('before' in activity.event || activity.event.kind === 'history') && options.diff) {
        const preview = options.diff;
        const diff = preview.read(activity);
        if (diff) {
          const lines = ['', preview.before, diff.before || preview.empty, '', preview.after, diff.after || preview.empty];
          if (diff.clipped) lines.push(preview.clipped);
          for (const line of wrapReplayActionDetails(lines.join('\n'), options.width)) rows.push({ text: line });
        } else if (activity.event.kind === 'history' && options.history) rows.push({ text: options.history.unavailable });
      }
    }
    for (const line of wrapReplayActionDetails(body.join('\n'), options.width)) rows.push({ text: line });
  }
  return rows.length ? rows : wrapReplayActionDetails(options.empty, options.width).map(text => ({ text }));
}

function replayRegionText(rows: readonly string[][]) {
  return rows.map(row => row.join('').replace(/\p{Cc}/gu, ' ').trimEnd()).join('\n').trimEnd();
}

function readVersionRegion(versions: ReplayHistory, activity: ReplayActivity, version: string, bounds: CellRect) {
  const { documentId, pageId } = activity.event;
  const snapshot = replaySnapshot(versions, versions.findIndex(entry => entry.version === version));
  if (!snapshot || snapshot.id !== documentId || snapshot.activePageId !== pageId) return;
  const surface = historySurface(snapshot);
  try {
    return readCanvasTextRegion(surface.reader, bounds, { includeWhitespace: true });
  } finally {
    surface.dispose();
  }
}

export function replayHistoricalReadText(versions: ReplayHistory, activity: ReplayActivity) {
  const { version, bounds } = activity.event;
  if (!Object.values(bounds).every(Number.isSafeInteger) || bounds.width < 1 || bounds.height < 1 ||
      bounds.width > CANVAS_EXACT_READ_LIMIT.width || bounds.height > CANVAS_EXACT_READ_LIMIT.height) return;
  const region = readVersionRegion(versions, activity, version, bounds);
  return region && replayRegionText(region.text);
}

function readOperationRegion(operation: CellPlaneOperation, bounds: CellRect) {
  const plane = new CellPlaneIndex([operation]);
  try {
    return readCanvasTextRegion(plane, bounds, { includeWhitespace: true });
  } finally {
    plane.dispose();
  }
}

export function replayActionDiff(versions: ReplayHistory, activity: ReplayActivity) {
  const { event } = activity;
  if (!('before' in event) && event.kind !== 'history') return;
  const { x, y, width, height } = event.bounds;
  if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1) return;
  const bounds = { x, y, width: Math.min(width, 80), height: Math.min(height, 12) };
  const parent = versions.find(entry => entry.version === event.version)?.parentVersion;
  const context = { ...bounds, x: x - 1, width: bounds.width + 2 };
  const beforeVersion = parent ? readVersionRegion(versions, activity, parent, context) : undefined;
  const afterVersion = beforeVersion && readVersionRegion(versions, activity, event.version, context);
  const pair = beforeVersion && afterVersion ? [beforeVersion, afterVersion] as const :
    'before' in event ? [readOperationRegion(event.before, bounds), readOperationRegion(event.after, bounds)] as const : undefined;
  if (!pair) return;
  const [before, after] = event.kind === 'history' && event.operation === 'preview-revert'
    ? [pair[1], pair[0]] : pair;
  let beforeText = replayRegionText(before.text);
  let afterText = replayRegionText(after.text);
  if (beforeText === afterText) {
    beforeText = [beforeText, formatCharDeskStyleNotes(before.cells)].filter(Boolean).join('\n');
    afterText = [afterText, formatCharDeskStyleNotes(after.cells)].filter(Boolean).join('\n');
  }
  return { before: beforeText, after: afterText, clipped: bounds.width < width || bounds.height < height };
}

export function replayDetailBounds({ canvas, minimap }: {
  canvas: CellRect;
  minimap: CellRect | null;
}): CellRect | undefined {
  if (canvas.width < 24) return;
  const width = Math.max(20, Math.min(48, Math.floor(canvas.width * 0.5)));
  const x = canvas.x + canvas.width - width - 1;
  const overlapsMinimap = minimap && x < minimap.x + minimap.width && x + width > minimap.x;
  const bottom = overlapsMinimap ? Math.min(canvas.y + canvas.height, minimap.y) : canvas.y + canvas.height;
  const available = bottom - canvas.y;
  if (available < MIN_DETAIL_HEIGHT) return;
  const y = canvas.y + Number(available > MIN_DETAIL_HEIGHT);
  return { x, y, width, height: Math.min(DETAIL_HEIGHT, bottom - y) };
}

export function formatReplayActionDetails(call: ReplayCall, start: number, live?: {
  interrupted: boolean;
  end: number;
}) {
  const { status, bounds, details, startedAt, endedAt } = call;
  const range = bounds ? `(${bounds.x}, ${bounds.y})   ${bounds.width} × ${bounds.height}` : '';
  const pending = status === 'working' ? live : undefined;
  const summary = [replayCallTool(call).replace(/^canvas_/, ''), pending?.interrupted ? 'interrupted' : status, range]
    .filter(Boolean).join(' · ');
  const fields = details && typeof details === 'object' ? Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([label, value]) => {
      const body = typeof value !== 'string' ? JSON.stringify(value, null, 2)
        : label === 'input' ? formatAgentInput(value) : value;
      return `${label.slice(0, 1).toUpperCase()}${label.slice(1)}\n${body}`;
    }) : [];
  const toolTime = `Tool time   ${startedAt - start}–${pending && !pending.interrupted ? '…' : (pending?.end ?? endedAt) - start} ms`;
  return [summary, toolTime, ...fields].join('\n\n').replace(/\p{Cc}/gu, char => char === '\n' ? char : ' ');
}

export function wrapReplayActionDetails(text: string, width: number) {
  return text.split('\n').flatMap(line => {
    const leadingSpaces = /^ */u.exec(line)![0].length;
    const indent = Math.min(leadingSpaces, Math.floor(width / 2));
    const glyphs = Array.from(iterateGraphemes(line.slice(leadingSpaces)), ({ segment }) => ({
      text: segment, width: getGraphemeCellWidth(segment),
    }));
    const rows: string[] = [];
    let start = 0;
    while (start < glyphs.length) {
      let end = start;
      let columns = 0;
      let breakAt = start;
      while (end < glyphs.length && columns + glyphs[end]!.width <= width - indent) {
        const glyph = glyphs[end++]!;
        columns += glyph.width;
        if (glyph.text === ' ' && columns > 1) breakAt = end;
      }
      if (end < glyphs.length && breakAt > start) end = breakAt;
      end = Math.max(start + 1, end);
      rows.push(' '.repeat(indent) + glyphs.slice(start, end).map(glyph => glyph.text).join('').trimEnd());
      start = end;
    }
    return rows.length ? rows : [''];
  });
}

const animationEffectNames: Record<ReplayAnimationInterval['effect'], string> = {
  character: 'Character by character',
  line: 'Row by row',
  highlight: 'Range highlight',
};

export function formatReplayAnimationDetails(animation: ReplayAnimationInterval, start: number, tool: string) {
  const { bounds, version } = animation.activity.event;
  const { x, y, width, height } = bounds;
  return [
    `${tool.replace(/^canvas_/, '').replace(/\p{Cc}/gu, ' ')} · (${x}, ${y})   ${width} × ${height}`,
    `Animation time   ${animation.start - start}–${animation.end - start} ms`,
    animationEffectNames[animation.effect],
    `Canvas version\n${version}`,
  ].join('\n\n');
}
