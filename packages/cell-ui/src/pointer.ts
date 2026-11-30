import { cellRectContainsPoint } from "@chardesk/cell-core";
import { clamp } from "@ui-sdk/core/number";
import type { FocusManager, WidgetCommand } from "./interaction.js";
import { commandForInput, getScrollRange, topFocusScopeId, isInFocusScope } from "./interaction.js";
import type { GestureCandidate, GestureSignal } from "./gestures.js";
import { getEventPath, hitTestCell } from "./scene.js";
import type { CellPoint, FrameSnapshot, WidgetId } from "./types.js";
import { cellCenter } from "./scrollbar.js";
import { scrollCommandForOffset, scrollOffsetFor } from "./scroll.js";
import { isActionableKind, isPortalKind, supportsPressFeedback } from "./widget-capabilities.js";
import { isMountedDragSource, isWidgetHidden } from "./widget-visibility.js";
import {
  cellRangeSliderThumbIndexAtCoordinate,
  cellSliderValueAtCoordinate,
  constrainCellRangeSliderThumbValue,
  resolveCellRangeSliderThumbContext,
  resolveCellSliderRange,
} from "./slider.js";

export const validGestureCandidate = (frame: FrameSnapshot, candidate: GestureCandidate, active = false): boolean => {
  const node = frame.tree.nodes.get(candidate.targetId);
  const entry = frame.scene.entries.get(candidate.targetId);
  if (!node || node.disabled || !entry || isWidgetHidden(frame.tree, node) || !isInFocusScope(frame.tree, node.id)) return false;
  if (!entry.paintVisible && !(active && candidate.kind === "drag" && isMountedDragSource(frame, node.id))) return false;
  if (candidate.slider) {
    const track = node.kind === "slider"
      ? entry.decorationBounds
      : node.kind === "range-slider-thumb"
        ? frame.scene.entries.get(node.parentId ?? "")?.decorationBounds
        : undefined;
    return !!track
      && candidate.slider.trackStart === track.x
      && candidate.slider.trackLength === track.width;
  }
  const anchor = candidate.scrollbar;
  if (!anchor) return true;
  const horizontal = candidate.part === "scrollbar-x";
  const metrics = entry.scrollMetrics;
  const track = horizontal ? metrics?.horizontalTrack : metrics?.verticalTrack;
  const thumb = horizontal ? metrics?.horizontalThumbAxis : metrics?.verticalThumbAxis;
  return !!track && !!thumb
    && anchor.maximum === (horizontal ? metrics?.maxOffset.x : metrics?.maxOffset.y)
    && anchor.trackStart === (horizontal ? track.x : track.y)
    && anchor.trackCross === (horizontal ? track.y : track.x)
    && anchor.trackLength === (horizontal ? track.width : track.height)
    && anchor.thumbLength === thumb.length;
};

export const resolvePointerAppearance = (frame: FrameSnapshot, point: CellPoint): {
  hoveredId: WidgetId | null; cursor: "default" | "pointer";
} => {
  const hit = hitTestCell(frame.scene, point);
  if (!hit) return { hoveredId: null, cursor: "default" };
  const path = getEventPath(frame.scene, hit.ownerId);
  const focusScopeId = topFocusScopeId(frame.tree);
  if (focusScopeId && !path.includes(focusScopeId)) return { hoveredId: null, cursor: "default" };
  for (const id of path) {
    const node = frame.tree.nodes.get(id)!;
    if (node.disabled) return { hoveredId: null, cursor: "default" };
    if (node.kind === "resize-handle") return { hoveredId: id, cursor: "pointer" };
    if (node.kind === "text-input" || node.kind === "text-area") {
      return { hoveredId: null, cursor: "default" };
    }
    if (node.kind === "range-slider") {
      const track = frame.scene.entries.get(node.id)?.decorationBounds;
      const thumbs = node.children.map((childId) => frame.tree.nodes.get(childId)!);
      if (!track || thumbs.length !== 2) return { hoveredId: null, cursor: "default" };
      const focusedIndex = thumbs.findIndex((thumb) => thumb.focused);
      const thumbIndex = cellRangeSliderThumbIndexAtCoordinate(
        point.x + 0.5,
        track.x,
        track.width,
        [thumbs[0]!.sliderValue, thumbs[1]!.sliderValue],
        resolveCellSliderRange(node.sliderMin, node.sliderMax, node.sliderStep),
        focusedIndex === 0 || focusedIndex === 1 ? focusedIndex : null,
      );
      return { hoveredId: thumbs[thumbIndex]!.id, cursor: "pointer" };
    }
    if (isActionableKind(node.kind)) {
      return { hoveredId: id, cursor: "pointer" };
    }
    if (node.kind === "overlay" || node.kind === "select-content" || node.kind === "scroll-area") break;
  }
  return { hoveredId: null, cursor: "default" };
};

export const gestureCandidatesForFrame = (
  frame: FrameSnapshot,
  path: readonly WidgetId[],
  point: CellPoint,
  precisePoint = cellCenter(point)
): readonly GestureCandidate[] => {
  const directItem = path.find((id) => {
    const kind = frame.tree.nodes.get(id)?.kind;
    return kind ? isActionableKind(kind) : false;
  });
  const resize = path.map((id) => frame.tree.nodes.get(id)).find((node) => node?.kind === "resize-handle");
  const rangeSlider = path
    .map((id) => frame.tree.nodes.get(id))
    .find((node) => node?.kind === "range-slider");
  const rangeTrack = rangeSlider
    ? frame.scene.entries.get(rangeSlider.id)?.decorationBounds
    : undefined;
  const rangeThumbs = rangeSlider?.children.map((id) => frame.tree.nodes.get(id)!);
  const focusedRangeThumb = rangeThumbs?.findIndex((thumb) => thumb.focused) ?? -1;
  const rangeThumbIndex = rangeSlider && rangeTrack && rangeThumbs?.length === 2
    ? cellRangeSliderThumbIndexAtCoordinate(
        precisePoint.x,
        rangeTrack.x,
        rangeTrack.width,
        [rangeThumbs[0]!.sliderValue, rangeThumbs[1]!.sliderValue],
        resolveCellSliderRange(
          rangeSlider.sliderMin,
          rangeSlider.sliderMax,
          rangeSlider.sliderStep,
        ),
        focusedRangeThumb === 0 || focusedRangeThumb === 1 ? focusedRangeThumb : null,
      )
    : null;
  const item = rangeThumbIndex !== null && rangeThumbs
    ? rangeThumbs[rangeThumbIndex]!.id
    : directItem;
  let scroll: WidgetId | undefined;
  for (const id of path) {
    const metrics = frame.scene.entries.get(id)?.scrollMetrics;
    if (metrics && (metrics.maxOffset.x > 0 || metrics.maxOffset.y > 0)) {
      scroll = id;
      break;
    }
    const node = frame.tree.nodes.get(id);
    if (node && isPortalKind(node.kind)) break;
  }
  const hit = hitTestCell(frame.scene, point);
  const metrics = scroll ? frame.scene.entries.get(scroll)?.scrollMetrics : null;
  const scrollbarPart = hit && hit.ownerId === scroll
    && (hit.part === "scrollbar-x" || hit.part === "scrollbar-y")
    ? hit.part
    : null;
  const horizontal = scrollbarPart === "scrollbar-x";
  const track = horizontal ? metrics?.horizontalTrack : metrics?.verticalTrack;
  const thumb = horizontal ? metrics?.horizontalThumbAxis : metrics?.verticalThumbAxis;
  const coordinate = horizontal ? precisePoint.x : precisePoint.y;
  const start = track ? (horizontal ? track.x : track.y) + (thumb?.start ?? 0) / 2 : 0;
  const onThumb = !!thumb && coordinate >= start && coordinate < start + thumb.length / 2;
  const scrollbar = scrollbarPart && metrics && track && thumb && scroll ? {
    point: precisePoint,
    offset: horizontal ? scrollOffsetFor(frame.tree.nodes.get(scroll)!).x : scrollOffsetFor(frame.tree.nodes.get(scroll)!).y,
    maximum: horizontal ? metrics.maxOffset.x : metrics.maxOffset.y,
    trackStart: horizontal ? track.x : track.y,
    trackCross: horizontal ? track.y : track.x,
    trackLength: horizontal ? track.width : track.height,
    thumbLength: thumb.length,
  } : undefined;
  const dragSource = path.map((id) => frame.tree.nodes.get(id)).find((node) => node?.drag && !node.disabled);
  const itemNode = item ? frame.tree.nodes.get(item) : undefined;
  const sliderBounds = itemNode?.kind === "slider"
    ? frame.scene.entries.get(itemNode.id)?.decorationBounds
    : itemNode?.kind === "range-slider-thumb"
      ? frame.scene.entries.get(itemNode.parentId ?? "")?.decorationBounds
      : undefined;
  const slider = sliderBounds
    ? { trackStart: sliderBounds.x, trackLength: sliderBounds.width }
    : undefined;
  return [
    ...(resize && !resize.disabled ? [{ targetId: resize.id, kind: "drag" as const,
      axis: resize.orientation === "vertical" ? "x" as const : "y" as const,
      resize: { point: precisePoint, value: resize.resize!.value } }] : []),
    ...(item && itemNode && !itemNode.disabled
      ? [{
          targetId: item,
          kind: "tap" as const,
          ...(supportsPressFeedback(itemNode.kind) ? { rearmable: true } : {}),
        }]
      : []),
    ...(item && slider
      ? [{ targetId: item, kind: "drag" as const, axis: "x" as const, slider }]
      : []),
    ...(dragSource ? [{ targetId: dragSource.id, kind: "drag" as const, axis: dragSource.drag?.axis ?? "both" as const }] : []),
    ...(item && itemNode?.kind === "list-item" && itemNode.reorderable
      ? [{ targetId: item, kind: "drag" as const, axis: "y" as const }]
      : []),
    ...(scrollbarPart && scroll
      ? [
          { targetId: scroll, kind: "tap" as const, part: scrollbarPart, scrollbar },
          ...(onThumb
            ? [{
                targetId: scroll,
                kind: "drag" as const,
                axis: scrollbarPart === "scrollbar-x" ? "x" as const : "y" as const,
                part: scrollbarPart,
                scrollbar,
              }]
            : []),
        ]
      : scroll && frame.tree.nodes.get(scroll)?.kind === "scroll-area"
        && metrics && (metrics.maxOffset.x > 0 || metrics.maxOffset.y > 0)
        ? [{
            targetId: scroll,
            kind: "scroll" as const,
            axis: metrics.maxOffset.x > 0 && metrics.maxOffset.y > 0
              ? "both" as const
              : metrics.maxOffset.x > 0 ? "x" as const : "y" as const,
          }]
        : []),
  ];
};

export const reorderDropForPoint = (
  frame: FrameSnapshot,
  sourceId: WidgetId,
  point: CellPoint,
): Readonly<{ slot: number; toIndex: number }> | null => {
  const source = frame.tree.nodes.get(sourceId);
  const list = source?.parentId ? frame.tree.nodes.get(source.parentId) : undefined;
  const bounds = list ? frame.scene.entries.get(list.id)?.contentBounds : undefined;
  if (source?.kind !== "list-item" || !source.reorderable || list?.kind !== "list"
    || !list.reorderable || !bounds || !cellRectContainsPoint(bounds, point)) return null;
  const fromIndex = list.children.indexOf(sourceId);
  if (fromIndex < 0) return null;
  const slot = list.children.findIndex((id) => {
    const row = frame.scene.entries.get(id)?.layoutBounds;
    return row && point.y < row.y + row.height * 0.4;
  });
  const resolvedSlot = slot < 0 ? list.children.length : slot;
  return { slot: resolvedSlot, toIndex: Math.max(0,
    Math.min(list.children.length - 1, resolvedSlot > fromIndex ? resolvedSlot - 1 : resolvedSlot)) };
};

export const commandForGestureSignal = (
  frame: FrameSnapshot,
  signal: GestureSignal,
  focus: FocusManager,
  shift = false,
): WidgetCommand | null => {
  if (!validGestureCandidate(frame, signal)) return null;
  if (signal.kind === "tap" && signal.phase === "end") {
    const entry = frame.scene.entries.get(signal.targetId);
    const node = frame.tree.nodes.get(signal.targetId);
    if ((node?.kind === "slider" || node?.kind === "range-slider-thumb") && entry) {
      const context = node.kind === "range-slider-thumb"
        ? resolveCellRangeSliderThumbContext(frame.tree, node.id)
        : null;
      const track = context
        ? frame.scene.entries.get(context.parent.id)?.decorationBounds
        : entry.decorationBounds;
      if (!track) return null;
      const candidate = cellSliderValueAtCoordinate(
        (signal.precisePoint ?? cellCenter(signal.point)).x,
        track.x,
        track.width,
        context?.range ?? resolveCellSliderRange(node.sliderMin, node.sliderMax, node.sliderStep)
      );
      const value = context
        ? constrainCellRangeSliderThumbValue(
            candidate,
            context.thumbIndex,
            context.values,
            context.range,
          )
        : candidate;
      if (value === node.sliderValue) return null;
      return node.sliderTransactional
        ? { type: "set-value", targetId: node.id, value, slider: { pointerId: signal.pointerId, phase: "tap" } }
        : { type: "set-value", targetId: node.id, value };
    }
    if (node && entry?.scrollMetrics && signal.part) {
      const metrics = entry.scrollMetrics;
      const horizontal = signal.part === "scrollbar-x";
      const offset = scrollOffsetFor(node);
      const currentOffset = horizontal ? offset.x : offset.y;
      const thumb = horizontal ? metrics.horizontalThumbAxis : metrics.verticalThumbAxis;
      const track = horizontal ? metrics.horizontalTrack : metrics.verticalTrack;
      const precise = signal.precisePoint ?? cellCenter(signal.point);
      if (!track || !cellRectContainsPoint(track, precise)) return null;
      const coordinate = horizontal ? precise.x : precise.y;
      const thumbStart = (horizontal ? track?.x : track?.y) ?? 0;
      const start = thumbStart + (thumb?.start ?? 0) / 2;
      if (thumb && coordinate >= start && coordinate < start + thumb.length / 2) return null;
      const page = horizontal ? metrics.viewport.width : metrics.viewport.height;
      const next = currentOffset + (coordinate < start ? -page : page);
      return scrollCommandForOffset(frame, signal.targetId, { x: horizontal ? next : offset.x, y: horizontal ? offset.y : next });
    }
    const command = commandForInput(
      { type: "pointer", phase: "up", point: signal.point, button: 0, shift },
      frame,
      focus
    );
    const commandTarget = node?.kind === "accordion-trigger" ? node.parentId : signal.targetId;
    return command?.targetId === commandTarget ? command : null;
  }
  if (
    signal.kind === "drag"
    && (signal.phase === "start" || signal.phase === "update" || signal.phase === "end")
    && frame.tree.nodes.get(signal.targetId)?.kind === "resize-handle"
  ) {
    const node = frame.tree.nodes.get(signal.targetId);
    if (!node?.resize) return null;
    const delta = node.orientation === "vertical" ? signal.totalDelta?.x : signal.totalDelta?.y;
    if (!signal.resize || delta === undefined) return null;
    const signedDelta = node.resize.direction === "reverse" ? -Math.round(delta) : Math.round(delta);
    const value = clamp(signal.resize.value + signedDelta, node.resize.min, node.resize.max);
    return value === node.resize.value ? null : { type: "set-value", targetId: node.id, value };
  }
  if (
    signal.kind === "drag"
    && signal.phase === "end"
    && !signal.slider && !signal.scrollbar
  ) {
    const source = frame.tree.nodes.get(signal.targetId);
    const list = source?.parentId ? frame.tree.nodes.get(source.parentId) : undefined;
    if (source?.kind !== "list-item" || !source.reorderable || list?.kind !== "list"
      || !list.reorderable) return null;
    const drop = reorderDropForPoint(frame, source.id, signal.precisePoint ?? cellCenter(signal.point));
    return !drop || drop.toIndex === list.children.indexOf(source.id)
      ? null : { type: "reorder", targetId: source.id, toIndex: drop.toIndex };
  }
  if (
    signal.kind === "drag"
    && (signal.phase === "start" || signal.phase === "update" || signal.phase === "end")
    && signal.slider
  ) {
    const node = frame.tree.nodes.get(signal.targetId);
    if (!node || (node.kind !== "slider" && node.kind !== "range-slider-thumb")) return null;
    const context = node.kind === "range-slider-thumb"
      ? resolveCellRangeSliderThumbContext(frame.tree, node.id)
      : null;
    const candidate = cellSliderValueAtCoordinate(
      (signal.precisePoint ?? cellCenter(signal.point)).x,
      signal.slider.trackStart,
      signal.slider.trackLength,
      context?.range ?? resolveCellSliderRange(node.sliderMin, node.sliderMax, node.sliderStep)
    );
    const value = context
      ? constrainCellRangeSliderThumbValue(
          candidate,
          context.thumbIndex,
          context.values,
          context.range,
        )
      : candidate;
    if (node.sliderTransactional) {
      return {
        type: "set-value",
        targetId: node.id,
        value,
        slider: {
          pointerId: signal.pointerId,
          phase: signal.phase === "start" ? "begin" : signal.phase === "end" ? "commit" : "preview",
        },
      };
    }
    return value === node.sliderValue
      ? null
      : { type: "set-value", targetId: node.id, value };
  }
  if (
    signal.kind === "drag"
    && (signal.phase === "start" || signal.phase === "update" || signal.phase === "end")
    && signal.part
  ) {
    const node = frame.tree.nodes.get(signal.targetId);
    const metrics = frame.scene.entries.get(signal.targetId)?.scrollMetrics;
    if (!node || !metrics) return null;
    const horizontal = signal.part === "scrollbar-x";
    const track = horizontal ? metrics.horizontalTrack : metrics.verticalTrack;
    const thumb = horizontal ? metrics.horizontalThumb : metrics.verticalThumb;
    if (!track || !thumb) return null;
    const anchor = signal.scrollbar;
    if (!anchor || !signal.totalDelta) return null;
    const travel = anchor.trackLength - anchor.thumbLength / 2;
    const cellDelta = horizontal ? signal.totalDelta.x : signal.totalDelta.y;
    const next = travel > 0 ? Math.round(anchor.offset + cellDelta * anchor.maximum / travel) : anchor.offset;
    const offset = scrollOffsetFor(node);
    return scrollCommandForOffset(frame, signal.targetId, { x: horizontal ? next : offset.x, y: horizontal ? offset.y : next });
  }
  if (
    signal.kind !== "scroll"
    || (signal.phase !== "start" && signal.phase !== "update")
    || (signal.delta.x === 0 && signal.delta.y === 0)
  ) return null;
  const node = frame.tree.nodes.get(signal.targetId);
  if (!node || node.kind !== "scroll-area") return null;
  const range = getScrollRange(frame, signal.targetId);
  const scrollX = clamp(node.scrollOffset.x - signal.delta.x, range.x.min, range.x.max);
  const scrollY = clamp(node.scrollOffset.y - signal.delta.y, range.y.min, range.y.max);
  return scrollX === node.scrollOffset.x && scrollY === node.scrollOffset.y
    ? null
    : { type: "scroll", targetId: signal.targetId, scrollX, scrollY };
};
