import {
  buildCollaborationUrl as buildRoomUrl,
  MANAGED_COLLABORATION_ENDPOINT,
  parseCollaborationUrl as parseRoomUrl,
  stripCollaborationUrl as stripRoomUrl,
  validateCollaborationEndpoint,
  type CollaborationDescriptor,
} from "@chardesk/collaboration-protocol/room-link";

export {
  createCollaborationDescriptor,
  getCollaborationDocumentId,
  isCollaborationDescriptor,
  sameCollaborationRoom,
  validateCollaborationEndpoint,
} from "@chardesk/collaboration-protocol/room-link";

export const getManagedCollaborationEndpoint = () => {
  const configured = import.meta.env.VITE_COLLABORATION_ENDPOINT?.trim();
  if (configured) return validateCollaborationEndpoint(configured);
  return import.meta.env.DEV
    ? "ws://127.0.0.1:1234"
    : MANAGED_COLLABORATION_ENDPOINT;
};

export const resolveCollaborationEndpoint = (descriptor: CollaborationDescriptor) =>
  descriptor.endpoint ?? getManagedCollaborationEndpoint();

export const buildCollaborationUrl = (descriptor: CollaborationDescriptor, baseUrl = window.location.href) =>
  buildRoomUrl(descriptor, baseUrl);

export const stripCollaborationUrl = (baseUrl = window.location.href) => stripRoomUrl(baseUrl);

export const parseCollaborationUrl = (urlValue = window.location.href) => parseRoomUrl(urlValue);
