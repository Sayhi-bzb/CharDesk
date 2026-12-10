import type { EditorState } from "./interfaces";
import type { Point } from "@/shared/types";
import type { GridBounds } from "@/domains/selection/public";
import { clampSlidePoint } from "@/domains/slides/public";

type SlideBoundState = {
  canvasMode: EditorState["canvasMode"];
  slideDeck?: EditorState["slideDeck"];
};

export const getActiveCanvasSlide = ({ canvasMode, slideDeck }: SlideBoundState) =>
  canvasMode === "slide" && slideDeck
    ? slideDeck.slides.find((slide) => slide.id === slideDeck.activeSlideId) ?? null
    : null;

export const getActiveSlideGridBounds = (
  state: SlideBoundState
): GridBounds | null => {
  const size = getActiveCanvasSlide(state)?.size;
  if (!size) return null;
  return {
    start: { x: 0, y: 0 },
    end: { x: size.columns - 1, y: size.rows - 1 },
  };
};

export const clampPointToActiveSlide = (state: SlideBoundState, point: Point): Point => {
  const size = getActiveCanvasSlide(state)?.size;
  return size ? clampSlidePoint(point, size) : point;
};
