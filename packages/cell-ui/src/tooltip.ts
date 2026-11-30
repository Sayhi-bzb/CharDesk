export { cellTextWidth as tooltipTextWidth, fitSingleLineText as fitTooltipText } from "./single-line-text.js";

export const TOOLTIP_HOVER_DELAY_MS = 500;

export type TooltipTargetState = Readonly<{
  hoveredId: string | null;
  pressActiveId: string | null;
  readyId: string | null;
  dismissedId: string | null;
}>;

export const emptyTooltipTarget: TooltipTargetState = {
  hoveredId: null,
  pressActiveId: null,
  readyId: null,
  dismissedId: null,
};

export const syncTooltipTarget = (
  state: TooltipTargetState,
  hoveredId: string | null,
  focusTargetId: string | null,
  pressActiveId: string | null,
): TooltipTargetState => {
  const dismissedId = state.dismissedId && state.dismissedId !== hoveredId && state.dismissedId !== focusTargetId
    ? null : state.dismissedId;
  if (state.hoveredId !== hoveredId || state.pressActiveId !== pressActiveId) {
    return { hoveredId, pressActiveId, readyId: null, dismissedId };
  }
  return dismissedId === state.dismissedId ? state : { ...state, dismissedId };
};

export const tooltipHoverWait = ({ hoveredId, pressActiveId, dismissedId }: TooltipTargetState): string | null =>
  !hoveredId || pressActiveId || dismissedId === hoveredId ? null : hoveredId;

export const finishTooltipHoverWait = (state: TooltipTargetState, targetId: string): TooltipTargetState =>
  tooltipHoverWait(state) === targetId ? { ...state, readyId: targetId } : state;

export const tooltipTargetFor = (state: TooltipTargetState, focusTargetId: string | null): string | null => {
  const targetId = focusTargetId ?? (state.pressActiveId ? null : state.readyId);
  return targetId === state.dismissedId ? null : targetId;
};

export const dismissTooltipTarget = (
  state: TooltipTargetState,
  targetId: string | null,
  hoveredId: string | null,
  focusTargetId: string | null,
): TooltipTargetState => ({ ...state, readyId: null, dismissedId: targetId ?? hoveredId ?? focusTargetId });

export const tooltipText = (value: string): string => value.replace(/[\r\n\t]+/gu, " ").trim();
