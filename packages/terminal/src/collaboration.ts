import { EncryptedRelayProvider } from '@chardesk/collaboration-protocol/encrypted-relay-provider';
import {
  getCollaborationDocumentId,
  MANAGED_COLLABORATION_ENDPOINT,
  parseCollaborationUrl,
} from '@chardesk/collaboration-protocol/room-link';
import type { FreeformEditorSession } from '@chardesk/editor-core/runtime';
import { Awareness } from 'y-protocols/awareness';

export async function joinTerminalCollaboration(
  model: FreeformEditorSession,
  invite: string,
  signal = AbortSignal.timeout(15_000),
  WebSocketPolyfill?: typeof WebSocket
) {
  const parsed = parseCollaborationUrl(invite);
  if (parsed.status !== 'valid' || parsed.descriptor.version !== 7)
    throw new Error('Use a CharDesk V7 collaboration invite.');
  signal.throwIfAborted();
  const descriptor = parsed.descriptor;
  const id = model.documents.getActiveDocumentId();
  model.documents.prepareDocumentForCollaboration(id, {
    mode: descriptor.mode,
    roomId: descriptor.roomId,
    documentVersion: descriptor.documentVersion,
    sharedDocumentId: getCollaborationDocumentId(descriptor),
  });
  const doc = model.documents.getCollaborationDocument(id)!;
  const awareness = new Awareness(doc);
  const presence = {
    version: 1,
    mode: 'freeform',
    role: 'guest',
    documentReady: false,
    user: { id: crypto.randomUUID(), name: 'CharDesk TUI', color: '#2563eb' },
  };
  awareness.setLocalState(presence);
  let provider: EncryptedRelayProvider | undefined;
  const dispose = () => {
    provider?.destroy();
    awareness.destroy();
  };
  try {
    const relay = new EncryptedRelayProvider(
      descriptor.endpoint ?? MANAGED_COLLABORATION_ENDPOINT,
      descriptor.roomId, descriptor.key, doc, { awareness, WebSocketPolyfill }
    );
    provider = relay;
    await new Promise<void>((resolve, reject) => {
      let synced = false;
      const onAbort = () => {
        cleanup();
        reject(new Error('Timed out waiting for the shared canvas.'));
      };
      const cleanup = () => {
        awareness.off('change', checkReady);
        signal.removeEventListener('abort', onAbort);
      };
      const checkReady = () => {
        if (!synced || !Array.from(awareness.getStates()).some(
          ([clientId, state]) => clientId !== doc.clientID && state.documentReady === true
        )) return;
        cleanup();
        awareness.setLocalState({ ...presence, documentReady: true });
        resolve();
      };
      awareness.on('change', checkReady);
      signal.addEventListener('abort', onAbort, { once: true });
      relay.on('document-sync', () => {
        synced = true;
        checkReady();
      });
      relay.on('sync', (value) => { if (value === false) synced = false; });
    });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
