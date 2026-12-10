import type { CanvasReferenceKind } from './canvasReference.ts';

export type ToolReferenceKind = Exclude<CanvasReferenceKind, 'cv'>;
export type ReferenceMapper = (kind: ToolReferenceKind, value: string) => string;

export class ToolReferenceScopeError extends Error {
  readonly code = 'reference_not_found';
  constructor() {
    super('This reference does not belong to the selected Canvas.');
  }
}

const inputFields = { baseVersion: 'v', version: 'v', pageId: 'pg', afterPageId: 'pg', operationId: 'op' } as const;
const outputFields = {
  version: 'v', baseVersion: 'v', currentVersion: 'v', persistedVersion: 'v', parentVersion: 'v', reverts: 'v',
  pageId: 'pg', operationId: 'op',
} as const;

function mapFields(object: Record<string, unknown>, fields: Record<string, ToolReferenceKind>, map: ReferenceMapper) {
  const next = { ...object };
  for (const [field, kind] of Object.entries(fields)) {
    const value = object[field];
    if (typeof value === 'string') next[field] = map(kind, value);
  }
  return next;
}

export function resolveToolReferences(input: Record<string, unknown>, resolve: ReferenceMapper) {
  return mapFields(input, inputFields, resolve);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function presentToolReferences(name: string, result: unknown, reference: ReferenceMapper, diagnostics = false): unknown {
  if (!isRecord(result)) return result;
  const next = mapFields(result, outputFields, reference);
  if (next.version === next.persistedVersion) delete next.persistedVersion;
  if (name === 'canvas_history') {
    const historyEntry = (entry: Record<string, unknown>) => ({
      ...mapFields(entry, outputFields, reference),
      ...(isRecord(entry.actor) ? { actor: mapFields(entry.actor, { reverts: 'v' }, reference) } : {}),
    });
    if (Array.isArray(result.entries))
      next.entries = result.entries.map(entry => isRecord(entry) ? historyEntry(entry) : entry);
    if (isRecord(result.actor)) next.actor = mapFields(result.actor, { reverts: 'v' }, reference);
  }
  if (name === 'canvas_manage' && Array.isArray(result.pages))
    next.pages = result.pages.map(page => isRecord(page) ? mapFields(page, { pageId: 'pg' }, reference) : page);
  if (name === 'canvas_code') {
    if (!diagnostics) delete next.scriptHash;
    if (isRecord(result.error)) next.error = mapFields(result.error, outputFields, reference);
  }
  return next;
}
