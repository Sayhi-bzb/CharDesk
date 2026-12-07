import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseAgentIdentity, type AgentIdentity } from '../../packages/local-runtime/src/agents.ts';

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
    if (index && calls[index - 1]!.finishedAt > call.startedAt)
      throw new Error(
        'Overlapping tool calls need a concurrent replay and are outside the sequential trace contract.'
      );
    const input = call.executedInput ?? call.input;
    if (
      ['canvasId', 'pageId', 'sourceRef', 'scriptRef', 'file', 'session'].some(
        (key) => key in input
      )
    )
      throw new Error(`${call.id} must use inline input and the isolated Canvas target.`);
    ids.add(call.id);
  }
  return calls;
}

export function parseTrace(source: string) {
  const calls = records(source)
    .filter((entry) => entry.tool)
    .map((entry, index) => ({
      ...entry,
      id: entry.id ?? callId(index),
      agent: entry.agent ?? { id: 'agent', name: 'Agent' },
    }));
  return checkCalls(calls);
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
