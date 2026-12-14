import { RGBA } from '@opentui/core';
import { intersectCellRects, type CellRect } from '@chardesk/cell-core';
import { observationRegions, type CanvasActivityEvent, type CanvasAgents } from '@chardesk/local-runtime/agents';
import type { CanvasSurface } from './surface.ts';
import { MAX_WRITE_UNITS, TachyonEffects, type WriteSweep } from './tachyonfx.ts';
import { activityBadges } from './activityBadges.ts';
import { MutationPresentation } from './mutationPresentation.ts';
import { ActivitySchedule } from './activitySchedule.ts';
import { ACTIVITY_FRAMES_PER_SECOND, ACTIVITY_DURATION_UNIT_MS } from './activityTiming.ts';

export type ActivityRegion = { bounds: CellRect; color: RGBA; agentId?: string; observation?: true };
export type ActivityLabel = { id: string; name: string; bounds: CellRect; color: RGBA };

type Entry = {
  event: CanvasActivityEvent;
  highlightUntil?: number;
  expires: number;
  mutation?: {
    presentation: MutationPresentation;
    sweep?: WriteSweep;
    startedAt: number;
    time: number;
  };
};
const RECENT_MS = 10_000;
const MAX_ACTIVITIES = 8;
const ROLE_SLOTS = [4, 5, 6, 3, 2] as const;
const ROLE_COLORS = { 4: 'accent', 5: 'code', 6: 'link', 3: 'warning', 2: 'success' } as const;
const roleSlot = (id: string) => {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return ROLE_SLOTS[(hash >>> 0) % ROLE_SLOTS.length]!;
};

export function terminalAgentColor(surface: CanvasSurface, id: string) {
  return roleColor(surface, roleSlot(id));
}

export function terminalRoleColor(surface: CanvasSurface, index: number) {
  return replayRoleColor(surface.appearance.getSnapshot(), index);
}

export function replayRoleColor(appearance: ReturnType<CanvasSurface['appearance']['getSnapshot']>, index: number) {
  const slot = ROLE_SLOTS[index % ROLE_SLOTS.length]!;
  const { palette, canvasTheme, contentTheme } = appearance;
  if (canvasTheme) return RGBA.fromHex(contentTheme[ROLE_COLORS[slot]]);
  return RGBA.fromIndex(slot, palette ? (palette.slots[slot] ?? palette.foreground) : undefined);
}

function roleColor(surface: CanvasSurface, slot: typeof ROLE_SLOTS[number]) {
  const { palette, canvasTheme, contentTheme } = surface.appearance.getSnapshot();
  if (canvasTheme) return RGBA.fromHex(contentTheme[ROLE_COLORS[slot]]);
  return RGBA.fromIndex(slot, palette ? (palette.slots[slot] ?? palette.foreground) : undefined);
}

export class TerminalActivityEffects {
  #schedule = new ActivitySchedule();
  #effects?: TachyonEffects;
  #entries: Entry[] = [];
  #revision?: { documentId: string; pageId: string; version: string };
  #resolved: CellRect[] = [];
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
  #onActivePage(event: CanvasActivityEvent) {
    const documents = this.surface.model.documents;
    const address = documents.getActiveAddress();
    return (
      event.canvasId === this.canvasId() &&
      event.documentId === address.documentId &&
      event.pageId === address.pageId
    );
  }
  #activity(event: CanvasActivityEvent) {
    if (!this.#onActivePage(event) ||
        (event.kind !== 'history' && event.version !== this.surface.model.documents.getContentVersion())) return;
    this.#validate();
    this.#entries = this.#entries.filter((entry) =>
      entry.mutation || entry.event.kind === 'code-preview' ||
      (entry.event.kind === 'history' && !!entry.event.previewKey) || entry.event.agent.id !== event.agent.id
    );
    if (this.#entries.length === MAX_ACTIVITIES) this.#entries.shift()?.mutation?.sweep?.dispose();
    const presentation =
      'before' in event ? new MutationPresentation(event, this.surface.model.viewport) : undefined;
    if (presentation && this.#resolved.length) presentation.resolveOverlaps(this.#resolved);
    const time = this.surface.renderer.clock.now();
    const canAnimate = presentation?.active && presentation.units <= MAX_WRITE_UNITS;
    const { start, end } = this.#schedule.place(
      event, time, presentation ? (canAnimate ? presentation.duration : 0) : ACTIVITY_DURATION_UNIT_MS
    );
    const mutation = canAnimate
      ? {
            presentation,
            sweep: presentation.timedReveal ? undefined : (this.#effects ??= new TachyonEffects()).write(
              presentation.units,
              presentation.revealDuration
            ),
            startedAt: start,
            time: start,
          }
        : undefined;
    this.#entries.push({
      event,
      highlightUntil: 'before' in event ? undefined : end,
      mutation,
      expires: Math.max(time + RECENT_MS, end),
    });
    if (mutation) this.#stop ??= this.surface.renderer.onAnimationTick(ACTIVITY_FRAMES_PER_SECOND, () => this.#tick());
    else this.#idle();
    this.#scheduleExpiry();
    this.surface.requestRender();
  }
  #validate() {
    const now = this.surface.renderer.clock.now();
    const { documents } = this.surface.model;
    const address = documents.getActiveAddress();
    const version = documents.getContentVersion();
    const updated = this.#revision?.documentId !== address.documentId ||
      this.#revision.pageId !== address.pageId || this.#revision.version !== version;
    if (updated) {
      this.#revision = { ...address, version };
      this.#resolved = [];
    }
    this.#entries = this.#entries.filter((entry) => {
      if (!this.#onActivePage(entry.event) || entry.expires <= now ||
          (!('before' in entry.event) && entry.event.kind !== 'history' &&
            entry.event.kind !== 'code-preview' && entry.event.version !== version)) {
        entry.mutation?.sweep?.dispose();
        return false;
      }
      if (entry.highlightUntil !== undefined && entry.highlightUntil <= now)
        entry.highlightUntil = undefined;
      const mutation = entry.mutation;
      if (updated && mutation) {
        const resolved = mutation.presentation.reconcile(this.surface.model.plane);
        if (resolved.length) this.#resolved = this.#resolved.concat(resolved);
        if (!mutation.presentation.active) {
          mutation.sweep?.dispose();
          entry.mutation = undefined;
        }
      }
      return true;
    });
    this.#idle();
    this.#scheduleExpiry();
  }
  #scheduleExpiry() {
    const clock = this.surface.renderer.clock;
    if (this.#expiry !== undefined) clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    if (!this.#entries.length) return;
    const now = clock.now();
    let next = Infinity;
    for (const entry of this.#entries) {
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
    if (!this.#entries.some((entry) => entry.mutation)) {
      this.#stop?.();
      this.#stop = undefined;
    }
  }
  #tick() {
    const now = this.surface.renderer.clock.now();
    for (const entry of this.#entries) {
      const mutation = entry.mutation;
      if (!mutation || now < mutation.startedAt) continue;
      const { presentation } = mutation;
      const elapsed = Math.max(0, now - mutation.startedAt);
      const holding = presentation.duration > presentation.revealDuration && elapsed >= presentation.revealDuration;
      if (holding) mutation.sweep?.dispose();
      const visible = holding || presentation.timedReveal
        ? elapsed < presentation.duration ? presentation.units : null
        : mutation.sweep?.advance(Math.max(0, now - mutation.time)) ?? null;
      mutation.time = now;
      if (visible === null) entry.mutation = undefined;
      else presentation.sample(visible, elapsed);
    }
    this.#idle();
    this.surface.requestRender();
  }
  #agentColor(id: string) {
    return terminalAgentColor(this.surface, id);
  }
  #feedbackRegions(entry: Entry) {
    return entry.highlightUntil !== undefined
      ? observationRegions(entry.event)
      : entry.mutation?.presentation.feedbackRegions ?? [];
  }
  frame(viewport: CellRect) {
    const regions: ActivityRegion[] = [];
    const labels: ActivityLabel[] = [];
    for (const entry of this.#entries) {
      const { agent } = entry.event;
      const color = this.#agentColor(agent.id);
      for (const bounds of this.#feedbackRegions(entry)) {
        if (entry.highlightUntil !== undefined) regions.push({ bounds, color, agentId: agent.id, observation: true });
        else if (intersectCellRects(bounds, viewport)) regions.push({ bounds, color, agentId: agent.id });
      }
      if ((entry.mutation && this.surface.renderer.clock.now() >= entry.mutation.startedAt) || entry.highlightUntil !== undefined)
        labels.unshift({
          id: agent.id,
          name: agent.name,
          bounds: entry.event.bounds,
          color,
        });
    }
    return { regions, labels };
  }
  get presentations() {
    return this.#entries.flatMap(({ mutation }) => mutation ? [mutation.presentation] : []);
  }
  finishMutations() {
    let changed = false;
    for (const entry of this.#entries)
      if (entry.mutation) {
        entry.mutation.sweep?.dispose();
        entry.mutation = undefined;
        changed = true;
      }
    this.#idle();
    if (changed) this.surface.requestRender();
  }
  badges(viewport: CellRect, blocked: (rect: CellRect) => boolean) {
    const entries = [...this.#entries]
      .reverse()
      .filter((entry, index, all) =>
        entry.expires > this.surface.renderer.clock.now() &&
        all.findIndex(({ event }) => event.agent.id === entry.event.agent.id) === index
      );
    return activityBadges(
      entries.map((entry) => ({ id: entry.event.agent.id, bounds: entry.event.bounds })),
      viewport,
      blocked
    ).map((badge) => ({
      ...badge,
      color: this.#agentColor(badge.id),
    }));
  }
  locate(id: string) {
    const entry = this.#entries.findLast(({ event }) => event.agent.id === id);
    if (!entry || entry.expires <= this.surface.renderer.clock.now() || !this.#onActivePage(entry.event))
      return;
    const badge = activityBadges(
      [{ id, bounds: entry.event.bounds }],
      this.surface.model.viewport
    )[0];
    if (!badge) return;
    this.surface.cancelGesture();
    this.surface.inspector?.blur();
    this.surface.model.editor.transact(() => this.surface.model.focusPoint(badge.target));
    if (!this.#entries.includes(entry)) return;
    entry.mutation?.sweep?.dispose();
    entry.mutation = undefined;
    entry.highlightUntil = this.surface.renderer.clock.now() + ACTIVITY_DURATION_UNIT_MS;
    this.#idle();
    this.#scheduleExpiry();
    this.surface.requestRender();
  }
  dispose() {
    this.#stop?.();
    this.#stop = undefined;
    if (this.#expiry !== undefined) this.surface.renderer.clock.clearTimeout(this.#expiry);
    this.#expiry = undefined;
    for (const entry of this.#entries) entry.mutation?.sweep?.dispose();
    this.#entries = [];
    this.#resolved = [];
    this.#effects = undefined;
    for (const dispose of this.#disposers.splice(0)) dispose();
  }
}
