import type { CanvasDocumentRegistry } from "./CanvasDocumentRegistry";
import {
  activateSlide as activateDeckSlide,
  addSlideDescriptor as addDeckSlide,
  createSlideId,
  duplicateSlideDescriptor as duplicateDeckSlide,
  moveSlide as moveDeckSlide,
  removeSlide as removeDeckSlide,
  renameSlide as renameDeckSlide,
  resizeSlide as resizeDeckSnapshot,
  resizeSlideDescriptor as resizeDeckSlide,
  getSlideResizeCropCount,
  type SlideDeckDescriptor,
} from "@/domains/slides/public";
import { createSlideActivationPatch } from "./transitions/editorTransitions";
import {
  activateSlidePage,
  ensureSlidePage,
  readSlideGrid,
  removeSlidePage,
  resetSlidePage,
} from "./slideDocumentPages";
import type { CanvasStateCommitCoordinator } from "./CanvasStateCommitCoordinator";

const pageReceipt = (canvasId: string, deck: SlideDeckDescriptor, pageId: string) => {
  const index = deck.slides.findIndex(({ id }) => id === pageId);
  const page = deck.slides[index];
  if (!page) return;
  return {
    canvasId, pageId, name: page.name, index,
    size: [page.size.columns, page.size.rows] as [number, number],
    active: deck.activeSlideId === pageId,
  };
};

export const createCanvasSlideCommands = (
  commits: CanvasStateCommitCoordinator,
  documents: CanvasDocumentRegistry
) => {
  const addSlideWithOptions = (name?: string, afterSlideId?: string, activate = true) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const pageId = createSlideId(state.slideDeck.slides);
    const next = addDeckSlide(state.slideDeck, {
      id: pageId,
      ...(name ? { name } : {}),
      ...(afterSlideId ? { afterSlideId } : {}),
    });
    const created = next.slides.find((slide) => slide.id === pageId);
    if (!created) return;
    if (!activate) {
      documents.ensurePage(state.activeCanvasId, { id: created.id, kind: "cell-plane", grid: [] });
      documents.updatePage(state.activeCanvasId, created.id, { name: created.name, size: created.size });
      const slideDeck = { ...next, activeSlideId: state.slideDeck.activeSlideId };
      commits.setState({ slideDeck });
      return pageReceipt(state.activeCanvasId, slideDeck, pageId);
    }
    const active = next.slides.find((slide) => slide.id === next.activeSlideId);
    if (!active) return;
    const activeGrid = activateSlidePage(
      documents,
      state.activeCanvasId,
      active.id,
      []
    );
    documents.updatePage(state.activeCanvasId, active.id, {
      name: active.name,
      size: active.size,
    });
    commits.setState(createSlideActivationPatch(next, activeGrid, documents.getActiveAddress()));
    return pageReceipt(state.activeCanvasId, next, pageId);
  });

  return {
  addSlideWithOptions,
  addSlide: () => addSlideWithOptions(),

  duplicateSlide: (slideId: string) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const source = state.slideDeck.slides.find((slide) => slide.id === slideId);
    if (!source) return;
    const sourceGrid = readSlideGrid(
      documents,
      state.activeCanvasId,
      slideId,
      []
    );
    const next = duplicateDeckSlide(state.slideDeck, {
      sourceSlideId: slideId,
      id: createSlideId(state.slideDeck.slides),
    });
    if (next === state.slideDeck) return;
    const active = next.slides.find((slide) => slide.id === next.activeSlideId);
    if (!active) return;
    const activeGrid = activateSlidePage(
      documents,
      state.activeCanvasId,
      active.id,
      sourceGrid
    );
    documents.updatePage(state.activeCanvasId, active.id, {
      name: active.name,
      size: active.size,
    });
    commits.setState(createSlideActivationPatch(next, activeGrid, documents.getActiveAddress()));
    return pageReceipt(state.activeCanvasId, next, active.id);
  }),

  removeSlide: (slideId: string) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const next = removeDeckSlide(state.slideDeck, slideId);
    if (next === state.slideDeck) return;
    const active = next.slides.find((slide) => slide.id === next.activeSlideId);
    if (!active) return;
    const activeGrid = activateSlidePage(
      documents,
      state.activeCanvasId,
      active.id,
      []
    );
    commits.setState(createSlideActivationPatch(next, activeGrid, documents.getActiveAddress()));
    removeSlidePage(documents, state.activeCanvasId, slideId);
    return { canvasId: state.activeCanvasId, pageId: slideId, deleted: true as const };
  }),

  renameSlide: (slideId: string, name: string) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const next = renameDeckSlide(state.slideDeck, slideId, name);
    if (next === state.slideDeck) return pageReceipt(state.activeCanvasId, next, slideId);
    documents.updatePage(state.activeCanvasId, slideId, { name });
    commits.setState({
      slideDeck: next,
    });
    return pageReceipt(state.activeCanvasId, next, slideId);
  }),

  moveSlide: (slideId: string, targetIndex: number) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const next = moveDeckSlide(state.slideDeck, slideId, targetIndex);
    if (next === state.slideDeck) return pageReceipt(state.activeCanvasId, next, slideId);
    documents.reorderPages(
      state.activeCanvasId,
      next.slides.map((slide) => slide.id)
    );
    commits.setState({
      slideDeck: next,
    });
    return pageReceipt(state.activeCanvasId, next, slideId);
  }),

  activateSlide: (slideId: string) => commits.run(() => {
    const state = commits.getState();
    if (
      state.canvasMode !== "slide" ||
      !state.slideDeck ||
      state.slideDeck.activeSlideId === slideId
    ) {
      return;
    }
    const next = activateDeckSlide(state.slideDeck, slideId);
    if (next === state.slideDeck) return;
    const active = next.slides.find((slide) => slide.id === slideId);
    if (!active) return;
    const activeGrid = activateSlidePage(
      documents,
      state.activeCanvasId,
      active.id,
      []
    );
    commits.setState(createSlideActivationPatch(next, activeGrid, documents.getActiveAddress()));
  }),

  resizeSlide: (
    slideId: string,
    size: Parameters<typeof resizeDeckSnapshot>[2]
  ) => commits.run(() => {
    const state = commits.getState();
    if (state.canvasMode !== "slide" || !state.slideDeck) return;
    const source = state.slideDeck.slides.find((slide) => slide.id === slideId);
    if (!source) return;
    const sourceWithGrid = {
      ...source,
      grid: readSlideGrid(
        documents,
        state.activeCanvasId,
        slideId,
        []
      ),
    };
    const cropCount = getSlideResizeCropCount(sourceWithGrid, size);
    const contentNext = resizeDeckSnapshot(
      { slides: [sourceWithGrid], activeSlideId: slideId },
      slideId,
      size
    );
    const next = resizeDeckSlide(state.slideDeck, slideId, size);
    if (next === state.slideDeck) return;
    const resizedContent = contentNext.slides[0];
    const active = next.slides.find((slide) => slide.id === next.activeSlideId);
    if (!active || !resizedContent) return;
    documents.updatePage(state.activeCanvasId, slideId, { size });

    if (cropCount > 0) {
      resetSlidePage(
        documents,
        state.activeCanvasId,
        resizedContent.id,
        resizedContent.grid
      );
    } else {
      ensureSlidePage(
        documents,
        state.activeCanvasId,
        resizedContent.id,
        resizedContent.grid
      );
    }

    if (slideId === next.activeSlideId) {
      const activeGrid = activateSlidePage(
        documents,
        state.activeCanvasId,
        active.id,
        resizedContent.grid
      );
      commits.setState(createSlideActivationPatch(next, activeGrid, documents.getActiveAddress()));
      return;
    }
    commits.setState({
      slideDeck: next,
    });
  }),
  };
};
