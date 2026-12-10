import type { Point } from "@/shared/types";
import type { CanvasLinkHit } from "../core/linkHitTesting";
import { shouldUseCanvasLinkPointer } from "../core/hitTesting";

export type HoverInteractionController = {
  updateLinkHover: (hit: CanvasLinkHit | null) => void;
  clearLinkHover: () => void;
  updateColorPickerHover: (point: Point | null) => void;
  setCursor: (cursor: string) => void;
};

export const createHoverInteractionController = ({
  setCursor,
  setHoveredLink,
  setHoveredGrid,
}: {
  setCursor: (cursor: string) => void;
  setHoveredLink: (hit: CanvasLinkHit | null) => void;
  setHoveredGrid: (point: Point | null) => void;
}): HoverInteractionController => {
  const updateLinkHover: HoverInteractionController["updateLinkHover"] = (hit) => {
    setHoveredLink(hit);
    setCursor(shouldUseCanvasLinkPointer(hit) ? "pointer" : "");
  };

  const clearLinkHover: HoverInteractionController["clearLinkHover"] = () => {
    updateLinkHover(null);
  };

  const updateColorPickerHover = (point: Point | null) => {
    setHoveredGrid(point);
    setCursor("crosshair");
  };

  return {
    updateLinkHover,
    clearLinkHover,
    updateColorPickerHover,
    setCursor,
  };
};
