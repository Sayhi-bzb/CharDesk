import type { CellHitPart, CellPoint, WidgetId } from "./types.js";
import { cellCenter } from "./scrollbar.js";

type ScrollDragAnchor = Readonly<{
  point: CellPoint;
  offset: number;
  maximum: number;
  trackStart: number;
  trackCross: number;
  trackLength: number;
  thumbLength: number;
}>;

type SliderDragAnchor = Readonly<{
  trackStart: number;
  trackLength: number;
}>;

export type GestureKind = "tap" | "drag" | "scroll";
export type GestureAxis = "x" | "y" | "both";
export type GesturePhase = "start" | "update" | "end" | "cancel";

export type GestureCandidate = Readonly<{
  targetId: WidgetId;
  kind: GestureKind;
  rearmable?: boolean;
  axis?: GestureAxis;
  part?: CellHitPart;
  scrollbar?: ScrollDragAnchor;
  slider?: SliderDragAnchor;
  resize?: Readonly<{ point: CellPoint; value: number }>;
}>;

export type GestureSignal = Readonly<{
  pointerId: number;
  targetId: WidgetId;
  kind: GestureKind;
  phase: GesturePhase;
  point: CellPoint;
  delta: CellPoint;
  part?: CellHitPart;
  scrollbar?: ScrollDragAnchor;
  slider?: SliderDragAnchor;
  resize?: Readonly<{ point: CellPoint; value: number }>;
  precisePoint?: CellPoint;
  preciseDelta?: CellPoint;
  totalDelta?: CellPoint;
}>;

type GestureArena = {
  start: CellPoint;
  preciseStart: CellPoint;
  previous: CellPoint;
  precisePrevious: CellPoint;
  candidates: readonly GestureCandidate[];
  winner: GestureCandidate | null;
};

const delta = (from: CellPoint, to: CellPoint): CellPoint => ({
  x: to.x - from.x,
  y: to.y - from.y,
});

const signal = (
  pointerId: number,
  candidate: GestureCandidate,
  phase: GesturePhase,
  point: CellPoint,
  movement: CellPoint,
  precisePoint = cellCenter(point),
  preciseMovement = movement,
): GestureSignal => ({
  pointerId,
  targetId: candidate.targetId,
  kind: candidate.kind,
  phase,
  point,
  delta: movement,
  part: candidate.part,
  precisePoint,
  preciseDelta: preciseMovement,
  ...(candidate.scrollbar ? {
    scrollbar: candidate.scrollbar,
    totalDelta: delta(candidate.scrollbar.point, precisePoint),
  } : {}),
  ...(candidate.slider ? { slider: candidate.slider } : {}),
  ...(candidate.resize ? { resize: candidate.resize, totalDelta: delta(candidate.resize.point, precisePoint) } : {}),
});

const acceptsAxis = (candidate: GestureCandidate, axis: "x" | "y") => {
  const candidateAxis = candidate.axis ?? (candidate.kind === "scroll" ? "y" : "both");
  return candidateAxis === "both" || candidateAxis === axis;
};

export class GestureManager {
  readonly #threshold: number;
  readonly #resizeStartsOnPress: boolean;
  readonly #arenas = new Map<number, GestureArena>();

  constructor(options: Readonly<{ threshold?: number; resizeStartsOnPress?: boolean }> = {}) {
    this.#threshold = Math.max(1, Math.trunc(options.threshold ?? 1));
    this.#resizeStartsOnPress = options.resizeStartsOnPress ?? false;
  }

  has(pointerId: number): boolean {
    return this.#arenas.has(pointerId);
  }

  get manipulatingIds(): ReadonlySet<WidgetId> {
    const ids = new Set<WidgetId>();
    for (const arena of this.#arenas.values()) {
      const candidate = arena.winner
        ? arena.winner.kind === "drag" ? arena.winner : null
        : arena.candidates.find((item) => item.kind === "drag") ?? null;
      if (candidate) ids.add(candidate.targetId);
    }
    return ids;
  }

  begin(
    pointerId: number,
    point: CellPoint,
    candidates: readonly GestureCandidate[],
    precisePoint = cellCenter(point)
  ): readonly GestureSignal[] {
    const cancelled = this.cancel(pointerId);
    this.#arenas.set(pointerId, {
      start: point,
      preciseStart: precisePoint,
      previous: point,
      precisePrevious: precisePoint,
      candidates: [...candidates],
      winner: this.#resizeStartsOnPress
        ? candidates.find((candidate) => candidate.kind === "drag" && candidate.resize) ?? null
        : null,
    });
    return cancelled;
  }

  move(pointerId: number, point: CellPoint, precisePoint = cellCenter(point)): readonly GestureSignal[] {
    const arena = this.#arenas.get(pointerId);
    if (!arena) return [];
    const step = delta(arena.previous, point);
    const preciseStep = delta(arena.precisePrevious, precisePoint);
    arena.previous = point;
    arena.precisePrevious = precisePoint;
    if (arena.winner) {
      return [signal(pointerId, arena.winner, "update", point, step, precisePoint, preciseStep)];
    }

    const total = delta(arena.start, point);
    const preciseTotal = delta(arena.preciseStart, precisePoint);
    const preciseDrag = arena.candidates.find(
      (candidate) => candidate.kind === "drag" && (candidate.scrollbar || candidate.slider || candidate.resize)
    );
    if (preciseDrag && Math.abs(preciseDrag.axis === "x" ? preciseTotal.x : preciseTotal.y) >= 0.5) {
      arena.winner = preciseDrag;
      return [
        ...arena.candidates.filter((candidate) => candidate !== preciseDrag)
          .map((candidate) => signal(pointerId, candidate, "cancel", point, total, precisePoint, preciseTotal)),
        signal(pointerId, preciseDrag, "start", point, total, precisePoint, preciseTotal),
      ];
    }
    if (
      preciseDrag
      && Math.abs(preciseDrag.axis === "x" ? preciseTotal.y : preciseTotal.x) < this.#threshold
    ) return [];
    if (Math.max(Math.abs(total.x), Math.abs(total.y)) < this.#threshold) return [];
    const axis = Math.abs(total.x) > Math.abs(total.y) ? "x" : "y";
    const winner = arena.candidates.find(
      (candidate) => candidate.kind !== "tap" && acceptsAxis(candidate, axis)
    );
    if (!winner) {
      if (arena.candidates.every((candidate) => candidate.kind === "tap")
        && arena.candidates.some((candidate) => candidate.rearmable)) return [];
      this.#arenas.delete(pointerId);
      return arena.candidates.map((candidate) =>
        signal(pointerId, candidate, "cancel", point, total, precisePoint, preciseTotal)
      );
    }
    arena.winner = winner;
    return [
      ...arena.candidates
        .filter((candidate) => candidate !== winner)
        .map((candidate) => signal(pointerId, candidate, "cancel", point, total, precisePoint, preciseTotal)),
      signal(pointerId, winner, "start", point, total, precisePoint, preciseTotal),
    ];
  }

  end(pointerId: number, point: CellPoint, precisePoint = cellCenter(point)): readonly GestureSignal[] {
    const arena = this.#arenas.get(pointerId);
    if (!arena) return [];
    this.#arenas.delete(pointerId);
    if (arena.winner) {
      return [signal(
        pointerId,
        arena.winner,
        "end",
        point,
        delta(arena.previous, point),
        precisePoint,
        delta(arena.precisePrevious, precisePoint),
      )];
    }
    const tap = arena.candidates.find((candidate) => candidate.kind === "tap");
    const total = delta(arena.start, point);
    if (!tap) {
      return arena.candidates.map((candidate) =>
        signal(pointerId, candidate, "cancel", point, total, precisePoint, total)
      );
    }
    return [
      ...arena.candidates
        .filter((candidate) => candidate !== tap)
        .map((candidate) => signal(pointerId, candidate, "cancel", point, total, precisePoint, total)),
      signal(pointerId, tap, "end", point, total, precisePoint, total),
    ];
  }

  cancel(pointerId: number): readonly GestureSignal[] {
    const arena = this.#arenas.get(pointerId);
    if (!arena) return [];
    this.#arenas.delete(pointerId);
    const candidates = arena.winner ? [arena.winner] : arena.candidates;
    return candidates.map((candidate) =>
      signal(pointerId, candidate, "cancel", arena.previous, { x: 0, y: 0 })
    );
  }

  sync(valid: (candidate: GestureCandidate, active: boolean) => boolean): readonly number[] {
    const cancelled: number[] = [];
    for (const [id, arena] of this.#arenas) {
      const candidates = arena.winner ? [arena.winner] : arena.candidates;
      if (candidates.every((candidate) => valid(candidate, arena.winner !== null))) continue;
      this.cancel(id);
      cancelled.push(id);
    }
    return cancelled;
  }
}
