import { RGBA } from '@opentui/core';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import type { CanvasActivityEvent, CanvasAgents } from '@chardesk/local-runtime/agents';
import type { CanvasSurface } from './surface.ts';
import { MAX_WRITE_UNITS, TachyonEffects, type ReadPulse, type WriteSweep } from './tachyonfx.ts';
import { activityBadges, activityTitles } from './activityBadges.ts';
import { MutationPresentation } from './mutationPresentation.ts';

type WritePreview = { bounds: CellRect; border: CellRect[]; start: number };

type Entry = {
  event: CanvasActivityEvent;
  pulse: ReadPulse | null;
  alpha: number;
  time: number;
  expires: number;
  mutation?: { presentation: MutationPresentation; sweep: WriteSweep; preview?: WritePreview };
};
const RECENT_MS = 10_000;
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
    this.#effects ??= new TachyonEffects();
    const previous = this.#entries.get(event.agent.id);
    previous?.pulse?.dispose();
    this.#entries.delete(event.agent.id);
    if (this.#entries.size === 8) {
      const [id, oldest] = this.#entries.entries().next().value!;
      oldest.pulse?.dispose();
      this.#entries.delete(id);
    }
    const presentation =
      event.kind !== 'read'
        ? new MutationPresentation(event, this.surface.model.viewport)
        : undefined;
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
        ? { presentation, sweep: this.#effects.write(presentation.units, presentation.duration), preview }
        : undefined;
    this.#entries.set(event.agent.id, {
      event,
      pulse: mutation?.sweep ?? (event.kind === 'read' ? this.#effects.read() : null),
      mutation,
      alpha: 0,
      time,
      expires: time + RECENT_MS,
    });
    if ([...this.#entries.values()].some((entry) => entry.pulse))
      this.#stop ??= this.surface.renderer.onAnimationTick(30, () => this.#tick());
    this.#scheduleExpiry();
    this.surface.requestRender();
  }
  #validate() {
    for (const [id, entry] of this.#entries)
      if (!this.#current(entry.event) || entry.expires <= this.surface.renderer.clock.now()) {
        entry.pulse?.dispose();
        this.#entries.delete(id);
      }
    this.#idle();
    this.#scheduleExpiry();
  }
  #scheduleExpiry() {
    const clock = this.surface.renderer.clock;
    if (this.#expiry !== undefined) clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    if (!this.#entries.size) return;
    const next = Math.min(...[...this.#entries.values()].map((entry) => entry.expires));
    this.#expiry = clock.setTimeout(
      () => {
        this.#expiry = undefined;
        this.#validate();
        this.surface.requestRender();
      },
      Math.max(0, next - clock.now())
    );
  }
  #idle() {
    if (![...this.#entries.values()].some((entry) => entry.pulse)) {
      this.#stop?.();
      this.#stop = undefined;
    }
  }
  #tick() {
    const now = this.surface.renderer.clock.now();
    for (const entry of this.#entries.values()) {
      if (!entry.pulse) continue;
      const preview = entry.mutation?.preview;
      const sweepStart = preview ? preview.start + PREVIEW_MS : entry.time;
      if (now < sweepStart) continue;
      const alpha = entry.pulse.advance(Math.max(0, now - Math.max(entry.time, sweepStart)));
      entry.time = now;
      if (alpha === null) {
        entry.pulse = null;
        entry.alpha = 0;
        entry.mutation = undefined;
      } else if (entry.mutation) entry.mutation.presentation.visible = alpha;
      else entry.alpha = alpha;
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
  #tint(entry: Entry, base: RGBA, strength = entry.alpha) {
    if (strength <= 0) return base;
    const actor = this.#agentColor(entry.event.agent.id);
    if (!this.surface.appearance.getSnapshot().artifactPalette) return strength >= 0.12 ? actor : base;
    const amount = strength * 0.2;
    return RGBA.fromValues(
      base.r + (actor.r - base.r) * amount,
      base.g + (actor.g - base.g) * amount,
      base.b + (actor.b - base.b) * amount,
      base.a
    );
  }
  background(x: number, y: number, width: number, base: RGBA) {
    const area = { x, y, width, height: 1 };
    for (const entry of [...this.#entries.values()].reverse()) {
      const preview = this.#preview(entry);
      if (preview?.some((bounds) => intersectCellRects(area, bounds))) return this.#agentColor(entry.event.agent.id);
      const feedback = entry.mutation?.presentation.feedback;
      if (feedback && intersectCellRects(area, feedback)) return this.#tint(entry, base, 1);
      if (!entry.mutation && intersectCellRects(area, entry.event.bounds))
        return this.#tint(entry, base);
    }
    return base;
  }
  regions(viewport: CellRect) {
    return [...this.#entries.values()].flatMap((entry) => {
      const preview = this.#preview(entry);
      if (preview) return preview.flatMap((rect) => {
        const bounds = intersectCellRects(rect, viewport);
        return bounds ? [{ bounds, color: this.#agentColor(entry.event.agent.id) }] : [];
      });
      const feedback = entry.mutation ? entry.mutation.presentation.feedback : entry.event.bounds;
      const bounds = feedback && intersectCellRects(feedback, viewport);
      const color = this.#tint(
        entry,
        this.surface.colors.background,
        entry.mutation ? 1 : entry.alpha
      );
      return bounds && color !== this.surface.colors.background ? [{ bounds, color }] : [];
    });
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
        entry.pulse?.dispose();
        entry.pulse = null;
        entry.mutation = undefined;
        entry.alpha = 0;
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
  titles(viewport: CellRect, blocked: (rect: CellRect) => boolean) {
    const palette = this.surface.appearance.getSnapshot().artifactPalette;
    const locations = [...this.#entries.values()].reverse().flatMap((entry) => {
      if (!entry.pulse) return [];
      const { agent, bounds } = entry.event;
      return [{ id: agent.id, name: agent.name, bounds }];
    });
    return activityTitles(locations, viewport, blocked).map((title) => {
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
    entry.pulse?.dispose();
    entry.mutation = undefined;
    entry.pulse = this.#effects!.read();
    entry.alpha = 0;
    entry.time = this.surface.renderer.clock.now();
    this.#stop ??= this.surface.renderer.onAnimationTick(30, () => this.#tick());
    this.surface.requestRender();
  }
  dispose() {
    this.#stop?.();
    this.#stop = undefined;
    if (this.#expiry !== undefined) this.surface.renderer.clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    for (const entry of this.#entries.values()) entry.pulse?.dispose();
    this.#entries.clear();
    this.#effects = undefined;
    for (const dispose of this.#disposers.splice(0)) dispose();
  }
}
