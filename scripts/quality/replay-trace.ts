import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseAgentIdentity, type AgentIdentity } from '../../packages/local-runtime/src/agents.ts';
import { getGraphemeCellWidth, iterateGraphemes } from '@chardesk/protocol';
import { serializeCanvasDocument } from '../../packages/editor-core/src/documentText.ts';
import type { GridCell } from '@chardesk/cell-plane/types';

export type ToolResult = Record<string, unknown>;
export type ToolCall = {
  id: string;
  agent: AgentIdentity;
  tool: string;
  input: Record<string, unknown>;
  executedInput?: Record<string, unknown>;
  startedAt: number;
  finishedAt: number;
  code: number;
  output: ToolResult;
};

const tools = new Set([
  'canvas_read',
  'canvas_search',
  'canvas_write',
  'canvas_fill',
  'canvas_erase',
  'canvas_code',
]);
const callId = (index: number) => `call-${String(index + 1).padStart(4, '0')}`;

function records(source: string) {
  return source
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function checkCalls(calls: ToolCall[]) {
  if (!calls.length) throw new Error('The tool trace is empty.');
  const ids = new Set<string>();
  for (const [index, call] of calls.entries()) {
    if (
      !call.id ||
      ids.has(call.id) ||
      !parseAgentIdentity(call.agent) ||
      !tools.has(call.tool) ||
      !object(call.input) ||
      (call.executedInput !== undefined && !object(call.executedInput)) ||
      !Number.isFinite(call.startedAt) ||
      !Number.isFinite(call.finishedAt) ||
      call.finishedAt < call.startedAt ||
      !Number.isInteger(call.code) ||
      !object(call.output)
    ) {
      throw new Error(`Invalid tool trace entry at line ${index + 1}.`);
    }
    const input = call.executedInput ?? call.input;
    if (
      ['canvasId', 'pageId', 'sourceRef', 'scriptRef', 'file', 'session'].some(
        (key) => key in input
      )
    )
      throw new Error(`${call.id} must use inline input and the isolated Canvas target.`);
    ids.add(call.id);
  }
  const ordered = calls.toSorted((a, b) => a.startedAt - b.startedAt || a.finishedAt - b.finishedAt);
  if (ordered.some((call, index) => index > 0 && ordered[index - 1]!.finishedAt > call.startedAt))
    throw new Error('Overlapping tool calls need a concurrent replay and are outside the sequential trace contract.');
  return ordered;
}

export function parseTrace(source: string) {
  const calls = records(source)
    .filter((entry) => entry.tool)
    .map((entry, index) => {
      const identity = typeof entry.agent === 'string' ? entry.agent : entry.identity ?? entry.role;
      return {
        ...entry,
        id: entry.id ?? callId(index),
        agent: object(entry.agent) ? entry.agent : { id: identity ?? 'agent', name: identity ?? 'Agent' },
      };
    });
  return checkCalls(calls);
}

export async function readReplayInitial(directory: string): Promise<{
  source: string;
  viewport?: [number, number, number, number];
} | undefined> {
  const evidence = join(directory, 'evidence');
  const native = Bun.file(join(evidence, 'before.chardesk'));
  if (await native.exists()) return { source: await native.text() };
  const legacy = Bun.file(join(evidence, 'before.json'));
  if (!await legacy.exists()) return undefined;
  const snapshot = await legacy.json();
  if (snapshot?.format !== 'text' || snapshot.level !== 'exact' ||
      snapshot.nextViewport || Object.values(snapshot.clipped ?? {}).some(Boolean) ||
      typeof snapshot.content !== 'string' || !Array.isArray(snapshot.viewport) ||
      snapshot.viewport.length !== 4 || !snapshot.viewport.every(Number.isSafeInteger)) return undefined;
  const viewport = snapshot.viewport as [number, number, number, number];
  const [left, top, width, height] = viewport;
  const rows = snapshot.content.split('\n');
  if (width < 1 || height < 1 || rows.length !== height) return undefined;
  const spans: ReadonlyArray<{
    x: number; y: number; width: number; attributes?: { storedStyle?: Omit<GridCell, 'char'> };
  }> = Array.isArray(snapshot.spans) ? snapshot.spans : [];
  const grid: [string, GridCell][] = [];
  for (const [index, row] of rows.entries()) {
    let x = left;
    const y = top + index;
    const styles = spans.filter((span) => span.y === y);
    for (const { segment: char } of iterateGraphemes(row)) {
      const attributes = styles.find((span) => x >= span.x && x < span.x + span.width)?.attributes;
      if (char !== ' ' || attributes?.storedStyle) grid.push([`${x},${y}`, {
        color: '#000000',
        foregroundMode: attributes?.storedStyle?.color && attributes.storedStyle.color !== '#000000' ? 'fixed' : 'theme',
        ...attributes?.storedStyle, char,
      }]);
      x += getGraphemeCellWidth(char);
    }
    if (x !== left + width) return undefined;
  }
  return { viewport, source: serializeCanvasDocument({
    id: 'replay-initial', mode: 'freeform', activePageId: 'canvas',
    pages: [{ id: 'canvas', kind: 'cell-plane', grid }],
  }) };
}

export async function importStarryTrace(path: string) {
  const brush = await readFile(join(path, 'brush.js'), 'utf8');
  const folders = await readdir(path, { withFileTypes: true });
  const tracks = await Promise.all(
    folders
      .filter((entry) => entry.isDirectory())
      .map(async ({ name }) => {
        const source = await readFile(join(path, name, 'tools.jsonl'), 'utf8').catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return '';
          }
        );
        const agent = { id: `starry-${name}`, name: name.charAt(0).toUpperCase() + name.slice(1) };
        return records(source)
          .filter((entry) => entry.tool)
          .map((entry) => ({
            ...entry,
            agent,
            ...(entry.tool === 'canvas_code' && entry.input.script
              ? { executedInput: { ...entry.input, script: `${brush}\n${entry.input.script}` } }
              : {}),
          }));
      })
  );
  const ordered = tracks.flat().sort((a, b) => a.startedAt - b.startedAt);
  return checkCalls(ordered.map((entry, index) => ({ ...entry, id: callId(index) })));
}
