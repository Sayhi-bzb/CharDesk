import { RGBA } from '@opentui/core';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { CanvasActivityEvent, CanvasAgents } from '@chardesk/local-runtime/agents';
import type { CanvasSurface } from './surface.ts';
import { MAX_WRITE_UNITS, TachyonEffects, type WriteSweep } from './tachyonfx.ts';
import { activityBadges, activityTitles } from './activityBadges.ts';
import { MutationPresentation } from './mutationPresentation.ts';

type WritePreview = { bounds: CellRect; border: CellRect[]; start: number };
type ActivityRegion = { bounds: CellRect; color: RGBA };
type ActivityLabel = { id: string; name: string; bounds: CellRect };

type Entry = {
  event: CanvasActivityEvent;
  highlightUntil?: number;
  expires: number;
  mutation?: {
    presentation: MutationPresentation;
    sweep: WriteSweep;
    time: number;
    preview?: WritePreview;
  };
};
const RECENT_MS = 10_000;
const HIGHLIGHT_MS = 1_200;
const BORDER_MS = 100;
const PREVIEW_MS = 180;
const PREVIEW_MAX_CELLS = 24;
const ROLE_SLOTS = [4, 5, 6, 3, 2] as const;
const ROLE_COLORS = { 4: 'accent', 5: 'code', 6: 'link', 3: 'warning', 2: 'success' } as const;
const roleSlot = (id: string) => {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return ROLE_SLOTS[(hash >>> 0) % ROLE_SLOTS.length]!;
};

function outline({ x, y, width, height }: CellRect): CellRect[] {
  return [
    { x: x - 1, y: y - 1, width: width + 2, height: 1 },
    { x: x - 1, y: y + height, width: width + 2, height: 1 },
    { x: x - 1, y, width: 1, height },
    { x: x + width, y, width: 1, height },
  ];
}

export class TerminalActivityEffects {
  #effects?: TachyonEffects;
  #entries = new Map<string, Entry>();
  #stop?: () => void;
  #expiry?: ReturnType<CanvasSurface['renderer']['clock']['setTimeout']>;
  #disposers: Array<() => void>;
  constructor(
    private surface: CanvasSurface,
    agents: CanvasAgents,
    private canvasId: () => string | undefined
  ) {
    this.#disposers = [
      agents.subscribeActivity((event) => this.#activity(event)),
      surface.model.subscribe(() => this.#validate()),
    ];
  }
  #current(event: CanvasActivityEvent) {
    const documents = this.surface.model.documents;
    const address = documents.getActiveAddress();
    return (
      event.canvasId === this.canvasId() &&
      event.documentId === address.documentId &&
      event.pageId === address.pageId &&
      event.version === documents.getContentVersion()
    );
  }
  #activity(event: CanvasActivityEvent) {
    if (!this.#current(event)) return;
    const previous = this.#entries.get(event.agent.id);
    previous?.mutation?.sweep.dispose();
    this.#entries.delete(event.agent.id);
    if (this.#entries.size === 8) {
      const [id, oldest] = this.#entries.entries().next().value!;
      oldest.mutation?.sweep.dispose();
      this.#entries.delete(id);
    }
    const presentation =
      'before' in event ? new MutationPresentation(event, this.surface.model.viewport) : undefined;
    const time = this.surface.renderer.clock.now();
    const { bounds } = event;
    const preview =
      event.kind === 'write' &&
      bounds.width * bounds.height <= PREVIEW_MAX_CELLS &&
      intersectCellRects(bounds, this.surface.model.viewport)
        ? { bounds, border: outline(bounds), start: time }
        : undefined;
    const mutation =
      presentation && presentation.units > 0 && presentation.units <= MAX_WRITE_UNITS
        ? {
            presentation,
            sweep: (this.#effects ??= new TachyonEffects()).write(
              presentation.units,
              presentation.duration
            ),
            time,
            preview,
          }
        : undefined;
    this.#entries.set(event.agent.id, {
      event,
      highlightUntil: 'before' in event ? undefined : time + HIGHLIGHT_MS,
      mutation,
      expires: time + RECENT_MS,
    });
    if (mutation) this.#stop ??= this.surface.renderer.onAnimationTick(30, () => this.#tick());
    else this.#idle();
    this.#scheduleExpiry();
    this.surface.requestRender();
  }
  #validate() {
    const now = this.surface.renderer.clock.now();
    for (const [id, entry] of this.#entries) {
      if (!this.#current(entry.event) || entry.expires <= now) {
        entry.mutation?.sweep.dispose();
        this.#entries.delete(id);
      } else if (entry.highlightUntil !== undefined && entry.highlightUntil <= now) {
        entry.highlightUntil = undefined;
      }
    }
    this.#idle();
    this.#scheduleExpiry();
  }
  #scheduleExpiry() {
    const clock = this.surface.renderer.clock;
    if (this.#expiry !== undefined) clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    if (!this.#entries.size) return;
    const now = clock.now();
    let next = Infinity;
    for (const entry of this.#entries.values()) {
      next = Math.min(next, entry.expires, entry.highlightUntil ?? Infinity);
    }
    this.#expiry = clock.setTimeout(
      () => {
        this.#expiry = undefined;
        this.#validate();
        this.surface.requestRender();
      },
      Math.max(0, next - now)
    );
  }
  #idle() {
    if (![...this.#entries.values()].some((entry) => entry.mutation)) {
      this.#stop?.();
      this.#stop = undefined;
    }
  }
  #tick() {
    const now = this.surface.renderer.clock.now();
    for (const entry of this.#entries.values()) {
      const mutation = entry.mutation;
      if (!mutation) continue;
      const sweepStart = mutation.preview ? mutation.preview.start + PREVIEW_MS : mutation.time;
      if (now < sweepStart) continue;
      const visible = mutation.sweep.advance(
        Math.max(0, now - Math.max(mutation.time, sweepStart))
      );
      mutation.time = now;
      if (visible === null) entry.mutation = undefined;
      else mutation.presentation.visible = visible;
    }
    this.#idle();
    this.surface.requestRender();
  }
  #agentColor(id: string) {
    const slot = roleSlot(id);
    const { palette, canvasTheme, contentTheme } = this.surface.appearance.getSnapshot();
    if (canvasTheme) return RGBA.fromHex(contentTheme[ROLE_COLORS[slot]]);
    return RGBA.fromIndex(slot, palette ? (palette.slots[slot] ?? palette.foreground) : undefined);
  }
  #preview(entry: Entry) {
    const preview = entry.mutation?.preview;
    if (!preview) return undefined;
    const elapsed = this.surface.renderer.clock.now() - preview.start;
    if (elapsed >= PREVIEW_MS) return undefined;
    return elapsed < BORDER_MS ? preview.border : [preview.bounds];
  }
  #feedbackBounds(entry: Entry) {
    return entry.highlightUntil !== undefined
      ? entry.event.bounds
      : entry.mutation?.presentation.feedback;
  }
  frame(viewport: CellRect) {
    const regions: ActivityRegion[] = [];
    const labels: ActivityLabel[] = [];
    for (const entry of this.#entries.values()) {
      const preview = this.#preview(entry);
      const feedback = this.#feedbackBounds(entry);
      const { agent } = entry.event;
      const color = this.#agentColor(agent.id);
      for (const bounds of preview ?? (feedback ? [feedback] : []))
        if (intersectCellRects(bounds, viewport)) regions.push({ bounds, color });
      if (entry.mutation || entry.highlightUntil !== undefined)
        labels.unshift({
          id: agent.id,
          name: agent.name,
          bounds: entry.event.bounds,
        });
    }
    return { regions, labels };
  }
  get presentation() {
    return [...this.#entries.values()].find((entry) => entry.mutation)?.mutation?.presentation;
  }
  get writeCursor() {
    for (const entry of this.#entries.values()) {
      const cursor = !this.#preview(entry) && entry.mutation?.presentation.cursor;
      if (cursor)
        return {
          ...cursor,
          color: this.#agentColor(entry.event.agent.id),
        };
    }
    return null;
  }
  finishMutations() {
    let changed = false;
    for (const entry of this.#entries.values())
      if (entry.mutation) {
        entry.mutation.sweep.dispose();
        entry.mutation = undefined;
        changed = true;
      }
    this.#idle();
    if (changed) this.surface.requestRender();
  }
  badges(viewport: CellRect, blocked: (rect: CellRect) => boolean) {
    const entries = [...this.#entries.values()]
      .reverse()
      .filter((entry) => entry.expires > this.surface.renderer.clock.now());
    return activityBadges(
      entries.map((entry) => ({ id: entry.event.agent.id, bounds: entry.event.bounds })),
      viewport,
      blocked
    ).map((badge) => ({
      ...badge,
      color: this.#agentColor(badge.id),
    }));
  }
  titles(
    labels: readonly ActivityLabel[],
    viewport: CellRect,
    blocked: (rect: CellRect) => boolean
  ) {
    const palette = this.surface.appearance.getSnapshot().artifactPalette;
    return activityTitles(labels, viewport, blocked).map((title) => {
      const color = this.#agentColor(title.id);
      const ink = palette
        ? RGBA.fromHex(
            color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722 >= 0.56 ? '#111111' : '#ffffff'
          )
        : RGBA.fromIndex(15);
      return { ...title, color, ink };
    });
  }
  locate(id: string) {
    const entry = this.#entries.get(id);
    if (!entry || entry.expires <= this.surface.renderer.clock.now() || !this.#current(entry.event))
      return;
    const badge = activityBadges(
      [{ id, bounds: entry.event.bounds }],
      this.surface.model.viewport
    )[0];
    if (!badge) return;
    this.surface.cancelGesture();
    this.surface.inspector?.blur();
    this.surface.model.editor.transact(() => this.surface.model.focusPoint(badge.target));
    if (this.#entries.get(id) !== entry) return;
    entry.mutation?.sweep.dispose();
    entry.mutation = undefined;
    entry.highlightUntil = this.surface.renderer.clock.now() + HIGHLIGHT_MS;
    this.#idle();
    this.#scheduleExpiry();
    this.surface.requestRender();
  }
  dispose() {
    this.#stop?.();
    this.#stop = undefined;
    if (this.#expiry !== undefined) this.surface.renderer.clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    for (const entry of this.#entries.values()) entry.mutation?.sweep.dispose();
    this.#entries.clear();
    this.#effects = undefined;
    for (const dispose of this.#disposers.splice(0)) dispose();
  }
}
