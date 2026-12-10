import { openDB, type DBSchema } from 'idb';
import { generateReference, isReference } from '@chardesk/canvas-capabilities/canvasReference';
import { presentToolReferences, resolveToolReferences, ToolReferenceScopeError, type ReferenceMapper, type ToolReferenceKind } from '@chardesk/canvas-capabilities/toolReferences';

type ReferenceKey = [canvasId: string, kind: ToolReferenceKind, value: string];
interface ReferenceSchema extends DBSchema {
  references: {
    key: ReferenceKey;
    value: { canvasId: string; kind: ToolReferenceKind; value: string; reference: string };
    indexes: { 'by-reference': string };
  };
}

let database: ReturnType<typeof openDB<ReferenceSchema>> | undefined;
function openReferences() {
  return database ??= openDB<ReferenceSchema>('chardesk-tool-references', 1, {
    upgrade(db) {
      db.createObjectStore('references', { keyPath: ['canvasId', 'kind', 'value'] })
        .createIndex('by-reference', 'reference', { unique: true });
    },
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
}

async function mapReferences<T>(canvasId: string, transform: (map: ReferenceMapper) => T, issuing: boolean): Promise<T> {
  const keys = new Map<string, ReferenceKey>();
  const original = transform((kind, value) => {
    if (isReference(kind, value) !== issuing) keys.set(`${kind}:${value}`, [canvasId, kind, value]);
    return value;
  });
  if (!keys.size || typeof indexedDB === 'undefined') return original;
  const db = await openReferences();
  const resolved = new Map<string, string>();
  if (issuing) {
    const transaction = db.transaction('references', 'readwrite');
    for (const [id, key] of keys) {
      const existing = await transaction.store.get(key);
      if (existing) {
        resolved.set(id, existing.reference);
        continue;
      }
      const [, kind, value] = key;
      for (let attempt = 0; attempt < 100; attempt++) {
        const reference = generateReference(kind);
        if (await transaction.store.index('by-reference').getKey(reference)) continue;
        await transaction.store.add({ canvasId, kind, value, reference });
        resolved.set(id, reference);
        break;
      }
    }
    await transaction.done;
  } else {
    const transaction = db.transaction('references');
    for (const [id, [, kind, reference]] of keys) {
      const entry = await transaction.store.index('by-reference').get(reference);
      if (!entry) continue;
      if (entry.canvasId !== canvasId || entry.kind !== kind) throw new ToolReferenceScopeError();
      resolved.set(id, entry.value);
    }
    await transaction.done;
  }
  return transform((kind, value) => resolved.get(`${kind}:${value}`) ?? value);
}

export function resolveBrowserToolReferences(canvasId: string, input: Record<string, unknown>) {
  return mapReferences(canvasId, (map) => resolveToolReferences(input, map), false);
}

export function presentBrowserToolReferences(canvasId: string, name: string, result: unknown, diagnostics = false) {
  return mapReferences(canvasId, (map) => presentToolReferences(name, result, map, diagnostics), true)
    .catch(() => presentToolReferences(name, result, (_kind, value) => value, diagnostics));
}
