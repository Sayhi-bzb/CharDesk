import { useEffect, useState } from "react";
import {
  TOOLTIP_HOVER_DELAY_MS,
  dismissTooltipTarget,
  emptyTooltipTarget,
  finishTooltipHoverWait,
  syncTooltipTarget,
  tooltipHoverWait,
  tooltipTargetFor,
} from "./tooltip.js";

export const useCellTooltipTarget = (
  hoveredId: string | null,
  focusedId: string | null,
  focusVisible: boolean,
  pressActiveId: string | null,
) => {
  const focusTargetId = focusVisible ? focusedId : null;
  const [state, setState] = useState(() => syncTooltipTarget(emptyTooltipTarget, hoveredId, focusTargetId, pressActiveId));
  const current = syncTooltipTarget(state, hoveredId, focusTargetId, pressActiveId);
  if (current !== state) setState(current);
  const waitId = tooltipHoverWait(current);

  useEffect(() => {
    if (!waitId) return;
    const timer = window.setTimeout(() => {
      setState((previous) => finishTooltipHoverWait(previous, waitId));
    }, TOOLTIP_HOVER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [current.dismissedId, waitId]);

  const targetId = tooltipTargetFor(current, focusTargetId);
  return {
    targetId,
    dismissedId: current.dismissedId,
    dismiss: () => setState((previous) => dismissTooltipTarget(previous, targetId, hoveredId, focusTargetId)),
  };
};
