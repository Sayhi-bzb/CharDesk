import type { CanvasInteractionState } from "@/domains/editor/public";
import type { Point } from "@/shared/types";
import type { CanvasLinkHit } from "../core/linkHitTesting";
import { resolveCanvasClickDecision } from "./clickInteraction";

export type CanvasClickRouteHandler = (input: {
  clientPoint: Point;
  preventDefault: () => void;
  resolveLinkHit: (clientPoint: Point) => CanvasLinkHit | null;
  shouldOpenLink: () => boolean;
}) => boolean;

export const createCanvasClickRouteHandler = ({
  colorPickerClick,
  getInteractionMode,
  openLink,
  setHoveredLink,
}: {
  colorPickerClick: { current: boolean };
  getInteractionMode: () => CanvasInteractionState["type"];
  openLink: (href: string) => void;
  setHoveredLink: (hit: CanvasLinkHit) => void;
}): CanvasClickRouteHandler =>
  ({ clientPoint, preventDefault, resolveLinkHit, shouldOpenLink }) => {
    const linkHit = resolveLinkHit(clientPoint);
    const open = shouldOpenLink();
    const decision = resolveCanvasClickDecision({
      colorPickerClickPending: colorPickerClick.current,
      interactionMode: getInteractionMode(),
      linkHit,
      shouldOpenLink: open,
    });

    switch (decision.type) {
      case "consume-color-picker-click":
        colorPickerClick.current = false;
        preventDefault();
        return true;
      case "open-link":
        preventDefault();
        openLink(decision.hit.href);
        setHoveredLink(decision.hit);
        return true;
      case "none":
        return false;
    }
  };
