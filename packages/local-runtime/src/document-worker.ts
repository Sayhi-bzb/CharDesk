import { parentPort } from 'node:worker_threads';
import { parseCanvasDocument, serializeCanvasDocument } from '@chardesk/editor-core/documentText';
import { semanticDocumentSource, type SemanticContentId } from '@chardesk/editor-core/persistenceState';
import { sourceDigest } from './storage.ts';
import type { SerializationRequest, SerializationReply } from './documentSerialization.ts';

parentPort!.on('message', ({ id, title, document, source: baseline }: SerializationRequest) => {
  try {
    const draft = baseline === undefined ? document : parseCanvasDocument(baseline).document;
    if (!draft) throw new Error('Missing Canvas snapshot.');
    const source = baseline ?? serializeCanvasDocument(draft, title);
    const semanticId = sourceDigest(semanticDocumentSource(draft))! as SemanticContentId;
    parentPort!.postMessage({ id, source, semanticId } satisfies SerializationReply);
  } catch (error) {
    parentPort!.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    } satisfies SerializationReply);
  }
});
