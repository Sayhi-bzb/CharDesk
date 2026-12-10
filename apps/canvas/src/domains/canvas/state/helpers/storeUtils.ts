import type { EditorState } from '../interfaces';
import type { CanvasSessionDescriptor } from '@/domains/sessions/public';
import type { CanvasMode } from '@/domains/sessions/public';
import { isToolAllowedForMode, type ToolType } from '../../model/tool';
import { normalizeCanvasViewport } from '../../viewportRuntime';
import { normalizeSessionMode } from '@/domains/sessions/public';
import type { CanvasDocumentRegistry } from '../CanvasDocumentRegistry';
import {
  materializeSlideDeckContent,
  readSlideDeckDescriptor,
} from '../slideDocumentPages';

export const DEFAULT_SESSION_ID = 'cv-main';
export const DEFAULT_SESSION_NAME = 'Welcome';
export const DEFAULT_MODE = 'freeform' as const satisfies CanvasMode;
export const getSessionCanvasDocumentId = (
  session: CanvasSessionDescriptor
) =>
  session.id;

const FALLBACK_TOOL: ToolType = 'brush';

export const buildSessionSnapshot = (
  state: EditorState,
  documents: CanvasDocumentRegistry
) => {
  const viewport = normalizeCanvasViewport(
    state.canvasSessions.find((session) => session.id === state.activeCanvasId)?.viewport
  );
  if (state.canvasMode === 'slide') {
    if (!state.slideDeck) {
      throw new Error('Active slide session has no deck projection');
    }
    return {
      mode: 'slide' as const,
      slideDeck: materializeSlideDeckContent(
        documents,
        state.activeCanvasId,
        state.slideDeck
      ),
      viewport,
    };
  }
  return {
    mode: 'freeform' as const,
    grid: Array.from(state.contentSurface.reader.materialize()),
    viewport,
  };
};

export const resolveSessionDescriptorRuntime = (
  session: CanvasSessionDescriptor,
  currentTool: ToolType
) => {
  const nextMode = normalizeSessionMode(session.mode);
  const { offset: nextOffset, zoom: nextZoom } = normalizeCanvasViewport(session.viewport);

  return {
    nextMode,
    nextTool: isToolAllowedForMode(currentTool, nextMode)
      ? currentTool
      : FALLBACK_TOOL,
    nextOffset,
    nextZoom,
  };
};

export const resolveSessionDocumentRuntime = (
  documents: CanvasDocumentRegistry,
  session: CanvasSessionDescriptor,
  currentTool: ToolType
) => {
  const runtime = resolveSessionDescriptorRuntime(session, currentTool);
  return {
    ...runtime,
    nextSlideDeck:
      session.mode === 'slide'
        ? readSlideDeckDescriptor(documents, session.id)
        : null,
  };
};
