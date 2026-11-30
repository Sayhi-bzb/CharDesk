import { beginCellDrag, cancelCellDrag, cellDropTargetAtPoint, commitCellDrag, updateCellDrag } from "./drag.js";
import type { CellDragEvent, CellDragState } from "./drag.js";
import type { GestureSignal } from "./gestures.js";
import { getEventPath } from "./scene.js";
import type { FrameSnapshot } from "./types.js";
import { cellAutoScrollRequest, type CellAutoScrollRequest } from "./viewport.js";

export function sceneDragAutoScrollRequest(
  frame: FrameSnapshot,
  drag: CellDragEvent | null,
): CellAutoScrollRequest | null {
  if (drag?.type !== "preview" || drag.state.sourceId === null || drag.state.point === null) return null;
  const viewport = getEventPath(frame.scene, drag.state.sourceId)
    .map((id) => frame.scene.entries.get(id)?.scrollMetrics?.viewport).find((rect) => !!rect);
  return cellAutoScrollRequest(viewport ?? frame.scene.viewport, drag.state.point);
}

export function sceneDragForSignal(
  frame: FrameSnapshot,
  active: CellDragState | null,
  signal: GestureSignal,
): CellDragEvent | null {
  if (signal.kind !== "drag") return null;
  if (signal.phase === "start") {
    if (active) return null;
  } else {
    if (!active || active.pointerId !== signal.pointerId || active.sourceId !== signal.targetId) return null;
    if (signal.phase === "cancel") return { type: "cancel", state: cancelCellDrag(active) };
  }

  const drag = frame.tree.nodes.get(signal.targetId)?.drag;
  if (!drag) return active ? { type: "cancel", state: cancelCellDrag(active) } : null;
  const { point } = signal;
  const payload = drag.payload ?? null;
  const targets = [...frame.scene.entries.values()].flatMap((entry) => {
    const node = frame.tree.nodes.get(entry.id);
    return node?.drop && !node.disabled && entry.paintVisible
      ? [{ id: node.id, bounds: entry.hitBounds, accepts: node.drop.accepts }] : [];
  });
  const targetId = cellDropTargetAtPoint(targets, point, payload);
  const precisePoint = signal.precisePoint ?? point;

  if (signal.phase === "start") {
    const origin = { x: point.x - signal.delta.x, y: point.y - signal.delta.y };
    const preciseDelta = signal.preciseDelta ?? signal.delta;
    const preciseOrigin = { x: precisePoint.x - preciseDelta.x, y: precisePoint.y - preciseDelta.y };
    const state = beginCellDrag(signal.pointerId, signal.targetId, payload, origin, preciseOrigin, precisePoint);
    return { type: "start", state: updateCellDrag(state, point, targetId, precisePoint) };
  }

  if (!active) return null;
  const state = updateCellDrag(active, point, targetId, precisePoint);
  return signal.phase === "end" ? { type: "commit", state: commitCellDrag(state) } : { type: "preview", state };
}
