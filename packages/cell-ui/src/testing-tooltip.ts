import type { InteractionClock } from "./interaction-controller.js";
import {
  TOOLTIP_HOVER_DELAY_MS, dismissTooltipTarget, emptyTooltipTarget, finishTooltipHoverWait,
  syncTooltipTarget, tooltipHoverWait, tooltipTargetFor,
} from "./tooltip.js";
import type { FrameSnapshot, WidgetId, WidgetTree } from "./types.js";

export class TestPilotTooltip {
  hoveredId: WidgetId | null = null;
  focused = true;
  #focusTargetId: WidgetId | null = null;
  #state = emptyTooltipTarget;
  #wait: { id: WidgetId; dismissedId: WidgetId | null } | null = null;
  #cancelWait: (() => void) | null = null;

  constructor(readonly clock: InteractionClock, readonly present: () => void) {}

  get targetId(): WidgetId | null {
    return tooltipTargetFor(this.#state, this.#focusTargetId);
  }

  isVisible(frame: FrameSnapshot): boolean {
    const targetId = this.targetId;
    if (!targetId) return false;
    return frame.semantics.nodes.get(targetId)?.describedByIds?.some((id) =>
      frame.tree.nodes.get(id)?.tooltipTargetId === targetId
      && frame.semantics.nodes.get(id)?.hidden === false) ?? false;
  }

  resolve(
    tree: WidgetTree,
    focusedId: WidgetId | null,
    pressActiveId: WidgetId | null,
    hoverEnabled: boolean,
  ): WidgetId | null {
    const hovered = hoverEnabled ? this.hoveredId : null;
    const focus = this.focused ? focusedId : null;
    let hoverTarget: WidgetId | null = null;
    let focusTarget: WidgetId | null = null;
    if (hovered || focus) {
      for (const node of tree.nodes.values()) {
        if (node.kind !== "tooltip" || !node.tooltipTargetId) continue;
        if (node.tooltipTargetId === hovered) hoverTarget = hovered;
        if (node.tooltipTargetId === focus) focusTarget = focus;
      }
    }
    this.#focusTargetId = focusTarget;
    this.#state = syncTooltipTarget(this.#state, hoverTarget, focusTarget, pressActiveId);
    return this.targetId;
  }

  dismiss(): void {
    this.#state = dismissTooltipTarget(this.#state, this.targetId, this.#state.hoveredId, this.#focusTargetId);
  }

  syncWait(): void {
    const id = tooltipHoverWait(this.#state);
    if (id === (this.#wait?.id ?? null) && this.#state.dismissedId === (this.#wait?.dismissedId ?? null)) return;
    this.cancelWait();
    if (!id) return;
    const wait = { id, dismissedId: this.#state.dismissedId };
    this.#wait = wait;
    this.#cancelWait = this.clock.schedule(() => {
      if (this.#wait !== wait) return;
      this.#cancelWait = null;
      this.#state = finishTooltipHoverWait(this.#state, wait.id);
      this.present();
    }, TOOLTIP_HOVER_DELAY_MS);
  }

  cancelWait(): void {
    this.#wait = null;
    this.#cancelWait?.();
    this.#cancelWait = null;
  }
}
