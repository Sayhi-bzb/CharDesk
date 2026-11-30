import { clamp, stepFromKey } from "@ui-sdk/core/number";
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { GestureManager } from "./gestures.js";

export type CellResizeHandleOrientation = "horizontal" | "vertical";

export type CellResizeHandle = Readonly<{
  value: number;
  dragging: boolean;
  props: Readonly<{
    role: "separator";
    tabIndex: 0;
    "aria-orientation": CellResizeHandleOrientation;
    "aria-valuemin": number;
    "aria-valuemax": number;
    "aria-valuenow": number;
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  }>;
}>;

const resizePoint = (event: PointerEvent<HTMLElement>, horizontal: boolean) => ({
  x: horizontal ? event.clientX : event.clientY,
  y: 0,
});

export const useCellResizeHandle = (options: Readonly<{
  orientation: CellResizeHandleOrientation;
  value: number;
  min: number;
  max: number;
  cellSize: number;
  step?: number;
  onChange: (value: number) => void;
}>): CellResizeHandle => {
  const [dragging, setDragging] = useState(false);
  const [gestures] = useState(() => new GestureManager({ resizeStartsOnPress: true }));
  const pointerRef = useRef<number | null>(null);
  const horizontal = options.orientation === "vertical";
  const update = useCallback((value: number) => {
    options.onChange(clamp(Math.round(value), options.min, Math.max(options.min, options.max)));
  }, [options]);
  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointerRef.current !== null) gestures.cancel(pointerRef.current);
    const point = resizePoint(event, horizontal);
    gestures.begin(event.pointerId, point, [{
      targetId: "resize", kind: "drag", axis: "x", resize: { point, value: options.value },
    }], point);
    pointerRef.current = event.pointerId;
    setDragging(true);
  }, [gestures, horizontal, options.value]);
  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const point = resizePoint(event, horizontal);
    const [move] = gestures.move(event.pointerId, point, point);
    if (!move?.resize || !move.totalDelta) return;
    update(move.resize.value + move.totalDelta.x / options.cellSize);
  }, [gestures, horizontal, options.cellSize, update]);
  const finish = useCallback((event: PointerEvent<HTMLElement>) => {
    if (pointerRef.current !== event.pointerId) return;
    if (event.type === "pointerup") {
      const point = resizePoint(event, horizontal);
      gestures.end(event.pointerId, point, point);
    } else {
      gestures.cancel(event.pointerId);
    }
    pointerRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }, [gestures, horizontal]);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "PageUp" || event.key === "PageDown") return;
    const move = stepFromKey({ key: event.key }, { arrows: horizontal ? "horizontal" : "vertical" });
    if (!move) return;
    let next: number;
    if (move.bound) {
      next = options[move.bound];
    } else {
      const step = (options.step ?? 1) * (horizontal ? 1 : -1);
      next = options.value + move.direction * step;
    }
    event.preventDefault();
    update(next);
  }, [horizontal, options.max, options.min, options.step, options.value, update]);
  return {
    value: options.value,
    dragging,
    props: {
      role: "separator", tabIndex: 0, "aria-orientation": options.orientation,
      "aria-valuemin": options.min, "aria-valuemax": options.max, "aria-valuenow": options.value,
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onKeyDown,
    } as CellResizeHandle["props"],
  };
};
