import type { CollaborationIntegrityIssue } from '@chardesk/editor-core/contracts';
import type {
  CollaborationCanvasMode,
  CollaborationDescriptor,
} from '@chardesk/collaboration-protocol/room-link';
export {
  type CollaborationCanvasMode,
  type CollaborationDescriptor,
  type CollaborationDescriptorV6,
  type CollaborationDescriptorV7,
  type CollaborationLinkParseResult,
} from '@chardesk/collaboration-protocol/room-link';

type CollaborationDocumentStatus =
  'idle' | 'restoring' | 'joining' | 'ready' | 'incompatible' | 'error';

type CollaborationConnectionStatus = 'idle' | 'connecting' | 'online' | 'offline';

type CollaborationErrorKind =
  'persistence' | 'incompatible-document' | 'provider' | 'invalid-remote-data';

export type { CollaborationIntegrityIssue } from '@chardesk/editor-core/contracts';

export type CollaborationPresenceSelection = {
  mode: 'freeform';
  areas: Array<{
    start: { x: number; y: number };
    end: { x: number; y: number };
  }>;
};

export type CollaborationPresenceV1 = {
  version: 1;
  mode: CollaborationCanvasMode;
  role?: 'host' | 'guest';
  documentReady?: boolean;
  user: {
    id: string;
    name: string;
    color: string;
  };
  cursor?: { x: number; y: number } | null;
  selection?: CollaborationPresenceSelection;
  tool?: string;
};

export type CollaborationPeer = {
  clientId: number;
  id: string;
  name: string;
  color: string;
  role?: 'host' | 'guest';
  documentReady?: boolean;
  cursor?: { x: number; y: number } | null;
  selection?: CollaborationPresenceSelection;
};

export type CollaborationSnapshot = {
  descriptor: CollaborationDescriptor | null;
  documentStatus: CollaborationDocumentStatus;
  connectionStatus: CollaborationConnectionStatus;
  canEdit: boolean;
  peers: CollaborationPeer[];
  error: string | null;
  errorKind: CollaborationErrorKind | null;
  hasLocalCopy: boolean;
  integrityIssues: CollaborationIntegrityIssue[];
};
