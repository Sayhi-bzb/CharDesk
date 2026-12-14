import { getGraphemeCellWidth, getTextCellWidth, iterateGraphemes } from '@chardesk/protocol';
import { CellPlaneIndex, type CellPlaneOperation } from '@chardesk/cell-plane';
import type { CellRect } from '@chardesk/cell-core';
import { isCanvasCellOccupied, readCanvasTextRegion } from '../../packages/canvas-capabilities/src/textRegion.ts';
import { CANVAS_EXACT_READ_LIMIT } from '../../packages/canvas-capabilities/src/readWindow.ts';
import { historySurface, replaySnapshot } from '../../packages/local-runtime/src/historyProjection.ts';
import { formatAgentInput } from '../../packages/terminal/src/agentActivityFormat.ts';
import type { ReplayActivity, ReplayCall, ReplayVersion } from './replay-recording.ts';
import { replayActionAt, replayActionName, replayActionPhase, type ReplayTimelineAction } from './replay-timeline.ts';

const DETAIL_HEIGHT = 18;
const MIN_DETAIL_HEIGHT = 5;
type ReplayHistory = readonly Pick<ReplayVersion, 'version' | 'parentVersion' | 'change' | 'checkpoint'>[];
type RegionCell = ReturnType<typeof readCanvasTextRegion>['cells'][number];
type PreviewRow = { text: string; cell?: RegionCell }[];

export function replayDetailTab<Ink>(agent: string, selected: boolean, color: Ink, contrast: Ink, chrome: Ink) {
  return { label: ` ${agent} `, foreground: selected ? contrast : color, background: selected ? color : chrome, bold: selected };
}

export type ReplayDetailRow = {
  text: string;
  preview?: PreviewRow;
  columns?: number;
  action?: ReplayTimelineAction;
  versionLink?: { action: ReplayTimelineAction; version: string; offset: number; column: number };
  inputToggle?: string;
  active?: boolean;
  status?: string;
  tool?: string;
};

export function replayDetailTarget(row: ReplayDetailRow, column: number) {
  const link = row.versionLink;
  if (link && column >= link.column && column < (row.columns ?? getTextCellWidth(row.text))) return link;
  return row.action && { action: row.action, version: undefined };
}

function activityId(action: ReplayTimelineAction) {
  return action.kind === 'call' ? action.call.activityId :
    action.kind === 'animation' ? action.animation.activity.activityId : undefined;
}

export function replayDetailRows(
  actions: readonly ReplayTimelineAction[],
  options: {
    start: number; time: number; width: number; empty: string;
    related?: readonly ReplayTimelineAction[];
    hasVersion?: (version: string) => boolean;
    versionForCall?: (id: number) => string | undefined;
    versionLabel?: string;
    expandedInputs?: ReadonlySet<string>;
    live?: { interrupted: boolean; end: number };
    historicalRead?: { read: (activity: ReplayActivity) => string | undefined; label: string; unavailable: string; empty: string };
    diff?: {
      read: (activity: ReplayActivity) => ReturnType<typeof replayActionDiff>;
      before: string; after: string; empty: string; clipped: string;
    };
    historyUnavailable?: string;
    translate?: (label: string) => string;
  },
): ReplayDetailRow[] {
  const rows: ReplayDetailRow[] = [];
  const translate = options.translate ?? ((name: string) => name);
  const append = (text: string) => {
    for (const line of wrapReplayActionDetails(text, options.width)) rows.push({ text: line });
  };
  const related = new Map<number, ReplayTimelineAction[]>();
  const visible = new Set(actions.map(activityId));
  for (const action of options.related ?? actions) {
    const id = activityId(action);
    if (id === undefined || !visible.has(id)) continue;
    const group = related.get(id) ?? [];
    group.push(action);
    related.set(id, group);
  }
  const seen = new Set<number>();
  for (const action of actions) {
    if (action.kind === 'human') {
      if (rows.length) rows.push({ text: '' });
      rows.push({ text: `${replayActionName(action)} · ${action.commits.length} ${action.commits.length === 1 ? 'commit' : 'commits'}`,
        active: replayActionAt(action, options.time) });
      for (const commit of action.commits) rows.push({
        text: `+${commit.timestamp - options.start} ms · #${commit.sequence} · ${commit.change.cells.length} cells`,
        action: { kind: 'human', commits: [commit], start: commit.timestamp, end: commit.timestamp },
      });
      continue;
    }
    const id = activityId(action);
    if (id !== undefined && seen.has(id)) continue;
    if (id !== undefined) seen.add(id);
    const group = (id === undefined ? undefined : related.get(id)) ?? [action];
    const callAction = group.find(item => item.kind === 'call');
    const call = callAction?.call;
    const animations = group.filter(item => item.kind === 'animation');
    const event = animations[0]?.animation.activity.event;
    const status = call && replayCallStatus(call, options.live);
    const range = event?.bounds ?? call?.bounds;
    const name = replayActionName(animations[0] ?? action);
    const summary = [name, range && replayRange(range)].filter(Boolean).join(' · ');
    if (rows.length) rows.push({ text: '' }, { text: '' });
    const active = group.some(item => replayActionAt(item, options.time));
    const versionLabel = options.versionLabel ?? '[Canvas version]';
    const firstVersionAction = animations.find(item => options.hasVersion?.(item.animation.activity.event.version));
    const version = firstVersionAction?.animation.activity.event.version ??
      (id !== undefined && call ? options.versionForCall?.(id) : undefined);
    const versions = new Set<string>();
    if (version) {
      const prefix = `${summary} `;
      const text = prefix + versionLabel;
      rows.push({ text, action, active, tool: name, status, columns: getTextCellWidth(text), versionLink: {
        action: firstVersionAction ?? action, version, offset: prefix.length, column: getTextCellWidth(prefix),
      } });
      versions.add(version);
    } else {
      const summaryLines = wrapReplayActionDetails(summary, options.width);
      for (const [index, text] of summaryLines.entries())
        rows.push({ text, action, active, ...(index === 0 && { tool: name, status }) });
    }
    if (callAction && call) {
      const phase = animations.length ? undefined : replayActionPhase(callAction);
      append(`${replayToolInterval(call, options.start, options.live)} · ${cleanText(call.tool)}${phase ? ` · ${translate(phase)}` : ''}`);
    }
    for (const animation of animations) {
      const phase = replayActionPhase(animation, call);
      append(`Animation   ${animation.start - options.start}–${animation.end - options.start} ms${phase ? ` · ${translate(phase)}` : ''}`);
    }
    for (const animation of animations) {
      const activity = animation.animation.activity;
      const { event } = activity;
      if (options.hasVersion?.(event.version) && !versions.has(event.version)) {
        versions.add(event.version);
        rows.push({ text: versionLabel, columns: getTextCellWidth(versionLabel), versionLink: {
          action: animation, version: event.version, offset: 0, column: 0,
        } });
      }
      if (event.kind === 'read' && event.historical && options.historicalRead) {
        const preview = options.historicalRead;
        const content = preview.read(activity);
        append(`\n${preview.label}\n${content === undefined ? preview.unavailable : content || preview.empty}`);
      } else if (('before' in event || event.kind === 'history') && options.diff) {
        const preview = options.diff;
        const diff = preview.read(activity);
        if (diff) {
          append(`\n${preview.before}`);
          appendReplayPreview(rows, diff.before, preview.empty);
          append(`\n${preview.after}`);
          appendReplayPreview(rows, diff.after, preview.empty);
          if (diff.clipped) append(preview.clipped);
        } else if (event.kind === 'history' && options.historyUnavailable) append(options.historyUnavailable);
      }
    }
    if (call?.details && typeof call.details === 'object') {
      for (const [label, value] of Object.entries(call.details)) {
        if (value === null || value === undefined) continue;
        if (label === 'input') {
          const expanded = options.expandedInputs?.has(call.id);
          rows.push({ text: '' }, { text: expanded ? '[Input ▾]' : '[Input ▸]', inputToggle: call.id });
          if (expanded) append(cleanText(typeof value === 'string'
            ? formatAgentInput(value) : JSON.stringify(value, null, 2)));
        } else {
          const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
          append(cleanText(`\n${label.slice(0, 1).toUpperCase()}${label.slice(1)}\n${body}`));
        }
      }
    }
  }
  if (!rows.length) append(options.empty);
  return rows;
}

function replayRegionText(rows: readonly string[][]) {
  return rows.map(row => row.join('').replace(/\p{Cc}/gu, ' ').trimEnd()).join('\n').trimEnd();
}

function appendReplayPreview(rows: ReplayDetailRow[], region: ReplayRegion, empty: string) {
  const lines: { chunks: PreviewRow; end: number }[] = [];
  for (const cell of region.cells) {
    if (!isCanvasCellOccupied(cell) && !cell.backgroundRef) continue;
    const column = cell.x - region.x;
    const text = cell.char.replace(/\p{Cc}/gu, ' ');
    const line = lines[cell.y - region.y] ??= { chunks: [], end: 0 };
    if (column > line.end) line.chunks.push({ text: ' '.repeat(column - line.end) });
    line.chunks.push({ text, cell });
    line.end = column + cell.width;
  }
  for (const line of lines) {
    rows.push({ text: line?.chunks.map(chunk => chunk.text).join('') ?? '', preview: line?.chunks, columns: line?.end });
  }
  if (!lines.length) rows.push({ text: empty });
}

type ReplayRegion = ReturnType<typeof readCanvasTextRegion> & { x: number; y: number };

function readVersionRegion(versions: ReplayHistory, activity: ReplayActivity, version: string, bounds: CellRect) {
  const { documentId, pageId } = activity.event;
  const snapshot = replaySnapshot(versions, versions.findIndex(entry => entry.version === version));
  if (!snapshot || snapshot.id !== documentId || snapshot.activePageId !== pageId) return;
  const surface = historySurface(snapshot);
  try {
    return { ...readCanvasTextRegion(surface.reader, bounds, { includeWhitespace: true }), x: bounds.x, y: bounds.y };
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
    return { ...readCanvasTextRegion(plane, bounds, { includeWhitespace: true }), x: bounds.x, y: bounds.y };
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
  return { before, after, clipped: bounds.width < width || bounds.height < height };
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

type LiveCall = { interrupted: boolean; end: number };

const cleanText = (text: string) => text.replace(/\p{Cc}/gu, char => char === '\n' ? char : ' ');
const replayRange = ({ x, y, width, height }: CellRect) => `[${x},${y},${width},${height}]`;
const replayCallStatus = (call: ReplayCall, live?: LiveCall) =>
  call.status === 'working' && live?.interrupted ? 'interrupted' : call.status;

function replayToolInterval(call: ReplayCall, start: number, live?: LiveCall) {
  const pending = call.status === 'working' ? live : undefined;
  const end = pending && !pending.interrupted ? '…' : (pending?.end ?? call.endedAt) - start;
  return `Tool        ${call.startedAt - start}–${end} ms`;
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

export function replayDetailSpans<Ink>(row: ReplayDetailRow, palette: {
  foreground: Ink; accent: Ink; success: Ink; danger: Ink; warning: Ink;
}) {
  const { status, tool, versionLink } = row;
  const fg = row.active ? palette.accent : palette.foreground;
  const bold = Boolean(row.active);
  if (row.inputToggle !== undefined) return [{ text: row.text, fg: palette.accent, bold: true }];
  const ink = status === 'completed' ? palette.success : status === 'failed' ? palette.danger
    : status === 'interrupted' ? palette.warning : status === 'working' ? palette.accent : fg;
  const end = versionLink?.offset ?? row.text.length;
  const toolEnd = status && tool ? tool.length : 0;
  return [
    ...(toolEnd ? [{ text: row.text.slice(0, toolEnd), fg: ink, bold }] : []),
    { text: row.text.slice(toolEnd, end), fg, bold },
    ...(versionLink ? [{ text: row.text.slice(end), fg: palette.accent, bold: true }] : []),
  ];
}
