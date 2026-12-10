import type { CellRect } from '@chardesk/cell-core';
import {
  isIncrementalCanvasSurfaceReader,
  type CanvasSurfaceReader,
  type CellPlaneRow,
} from '@chardesk/cell-plane';
import {
  describeMinimapCell,
  minimapColorKey,
  type MinimapColor,
} from '@chardesk/editor-core/minimap/content';
import {
  computeMinimapTransformFromBounds,
  computeMinimapViewportRect,
  minimapPointToWorld,
  worldPointToMinimap,
  clampMinimapCameraCenter,
  type MinimapTransform,
} from '@chardesk/editor-core/minimap/geometry';

const ROW_ASPECT = 2;
const snapViewportAxis = (origin: number, size: number, limit: number) => {
  const start = Math.max(0, Math.min(limit - 2, Math.round(origin)));
  const end = Math.min(limit, Math.max(start + 2, Math.round(origin + size)));
  return { start, size: end - start };
};

export const minimapPanel = (width: number, height: number): CellRect | null =>
  width >= 60 && height >= 18 ? { x: width - 30, y: height - 13, width: 28, height: 10 } : null;

export type MinimapFrame = {
  panel: CellRect;
  transform: MinimapTransform;
  viewport: CellRect;
  pixels: Uint32Array;
  colors: readonly MinimapColor[];
  hasContent: boolean;
};

export function projectMinimapObservation(frame: MinimapFrame, bounds: CellRect): CellRect & { marker?: string } {
  const width = frame.panel.width - 2;
  const height = frame.panel.height - 2;
  const first = worldPointToMinimap({ x: bounds.x, y: bounds.y * ROW_ASPECT }, frame.transform);
  const last = worldPointToMinimap({
    x: bounds.x + bounds.width,
    y: (bounds.y + bounds.height) * ROW_ASPECT,
  }, frame.transform);
  const left = Math.max(0, Math.floor(first.x));
  const top = Math.max(0, Math.floor(first.y / ROW_ASPECT));
  const right = Math.min(width, Math.ceil(last.x));
  const bottom = Math.min(height, Math.ceil(last.y / ROW_ASPECT));
  if (left < right && top < bottom)
    return { x: left, y: top, width: right - left, height: bottom - top };

  const x = (first.x + last.x) / 2;
  const y = (first.y + last.y) / (2 * ROW_ASPECT);
  return {
    x: Math.min(width - 1, Math.max(0, Math.floor(x))),
    y: Math.min(height - 1, Math.max(0, Math.floor(y))),
    width: 1,
    height: 1,
    marker: last.x <= 0 ? '←' : first.x >= width ? '→' : last.y <= 0 ? '↑' : '↓',
  };
}
type ContentRow = {
  groups: Map<string, { color: MinimapColor; spans: CellRect[] }>;
  bounds: CellRect | null;
};

export class TerminalMinimap {
  #reader: CanvasSurfaceReader | null = null;
  #revision: unknown;
  #groups = new Map<string, { color: MinimapColor; spans: CellRect[] }>();

  #raster: { key: string; pixels: Uint32Array; colors: MinimapColor[] } | null = null;
  #bounds: CellRect | null = null;
  #rows = new Map<number, ContentRow>();

  #updateContent(reader: CanvasSurfaceReader, revision: unknown) {
    if (reader === this.#reader && revision === this.#revision) return;
    const changes =
      reader === this.#reader &&
      typeof this.#revision === 'number' &&
      isIncrementalCanvasSurfaceReader(reader)
        ? reader.getChangesSince(this.#revision)
        : null;
    const dirty = changes && !changes.full ? changes.bounds : null;
    if (!dirty) this.#rows.clear();
    else
      for (const y of this.#rows.keys())
        if (dirty.some((box) => y >= box.y && y < box.y + box.height)) this.#rows.delete(y);
    const ranges: (CellRect | undefined)[] = [];
    if (!dirty) ranges.push(undefined);
    else {
      const left = Math.min(this.#bounds?.x ?? Infinity, ...dirty.map((box) => box.x));
      const right = Math.max(
        this.#bounds ? this.#bounds.x + this.#bounds.width : -Infinity,
        ...dirty.map((box) => box.x + box.width)
      );
      for (const box of [...dirty].sort((a, b) => a.y - b.y)) {
        const previous = ranges.at(-1);
        if (previous && box.y <= previous.y + previous.height)
          ranges[ranges.length - 1] = {
            ...previous,
            height: Math.max(previous.y + previous.height, box.y + box.height) - previous.y,
          };
        else ranges.push({ x: left, width: right - left, y: box.y, height: box.height });
      }
    }
    for (const range of ranges) {
      for (const row of reader.rows(range)) this.#rows.set(row.y, this.#describeRow(row));
    }
    this.#reader = reader;
    this.#revision = revision;
    this.#raster = null;
    this.#groups = new Map();
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const [, row] of [...this.#rows].sort(([a], [b]) => a - b)) {
      if (row.bounds) {
        left = Math.min(left, row.bounds.x);
        top = Math.min(top, row.bounds.y);
        right = Math.max(right, row.bounds.x + row.bounds.width);
        bottom = Math.max(bottom, row.bounds.y + row.bounds.height);
      }
      for (const [key, group] of row.groups) {
        const current = this.#groups.get(key);
        if (current) for (const span of group.spans) current.spans.push(span);
        else this.#groups.set(key, { color: group.color, spans: [...group.spans] });
      }
    }
    this.#bounds = Number.isFinite(left)
      ? { x: left, y: top, width: right - left, height: bottom - top }
      : null;
  }

  #describeRow(row: CellPlaneRow): ContentRow {
    const groups: ContentRow['groups'] = new Map();
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    const runs = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const span of row.spans) {
      let x = span.x;
      for (const cell of span.cells) {
        const { width, regions } = describeMinimapCell(cell);
        for (const region of regions) {
          const key = minimapColorKey(region.color);
          let group = groups.get(key);
          if (!group) {
            group = { color: region.color, spans: [] };
            groups.set(key, group);
          }
          const y = (row.y + region.y) * ROW_ASPECT;
          const height = region.height * ROW_ASPECT;
          const runKey = `${key}:${y}:${height}`;
          const run = runs.get(runKey);
          if (run && run.x + run.width === x) run.width += width;
          else {
            const next = { x, y, width, height };
            group.spans.push(next);
            runs.set(runKey, next);
          }
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + width);
          bottom = Math.max(bottom, y + height);
        }
        x += width;
      }
    }
    const bounds = Number.isFinite(left)
      ? { x: left, y: top, width: right - left, height: bottom - top }
      : null;
    return { groups, bounds };
  }

  frame(
    reader: CanvasSurfaceReader,
    revision: unknown,
    view: CellRect,
    panel: CellRect,
    foreground: string | null = null
  ): MinimapFrame {
    this.#updateContent(reader, revision);
    const width = panel.width - 2,
      height = panel.height - 2;
    const transform = computeMinimapTransformFromBounds({
      contentBounds: this.#bounds,
      offset: { x: -view.x, y: -view.y * ROW_ASPECT },
      zoom: 1,
      viewportSize: { width: view.width, height: view.height * ROW_ASPECT },
      dimensions: { width, height: height * ROW_ASPECT },
      padding: 0,
      anchorViewport: true,
    })!;
    const key = JSON.stringify([width, height, transform.worldBounds, transform.scale, foreground]);
    if (this.#raster?.key !== key)
      this.#raster = { key, ...this.#rasterize(transform, width, height * ROW_ASPECT, foreground) };
    const { pixels, colors } = this.#raster;
    const box = computeMinimapViewportRect(transform);
    const columns = snapViewportAxis(box.x, box.width, width);
    const rows = snapViewportAxis(box.y / ROW_ASPECT, box.height / ROW_ASPECT, height);
    const viewport = {
      x: columns.start,
      y: rows.start,
      width: columns.size,
      height: rows.size,
    };
    return { panel, transform, viewport, pixels, colors, hasContent: this.#bounds !== null };
  }

  #rasterize(
    transform: MinimapTransform,
    width: number,
    height: number,
    foreground: string | null
  ) {
    const pixels = new Uint32Array(width * height),
      best = new Float64Array(pixels.length),
      weights = new Float64Array(pixels.length);
    const colors: MinimapColor[] = [];
    const groups = new Map<string, { color: MinimapColor; sources: CellRect[][] }>();
    for (const group of this.#groups.values()) {
      const key = minimapColorKey(group.color, foreground),
        existing = groups.get(key);
      if (!existing) groups.set(key, { color: group.color, sources: [group.spans] });
      else {
        existing.sources.push(group.spans);
        if (group.color.kind === 'foreground') existing.color = group.color;
      }
    }
    for (const [, group] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      weights.fill(0);
      for (const spans of group.sources)
        for (const span of spans) {
          const left = (span.x - transform.worldBounds.x) * transform.scale;
          const top = (span.y - transform.worldBounds.y) * transform.scale;
          const w = span.width * transform.scale,
            h = span.height * transform.scale;
          const fromX = Math.max(0, Math.floor(left)),
            fromY = Math.max(0, Math.floor(top));
          const toX = Math.min(width, Math.max(fromX + 1, Math.ceil(left + w)));
          const toY = Math.min(height, Math.max(fromY + 1, Math.ceil(top + h)));
          for (let y = fromY; y < toY; y++) {
            const dy = Math.max(0, Math.min(h, y + 1 - top) - Math.max(0, y - top));
            for (let x = fromX; x < toX; x++) {
              const dx = Math.max(0, Math.min(w, x + 1 - left) - Math.max(0, x - left));
              weights[y * width + x] += dx * dy;
            }
          }
        }
      colors.push(group.color);
      for (let i = 0; i < pixels.length; i++) {
        const weight = weights[i]!;
        if (weight > best[i]! + Math.max(weight, best[i]!) * Number.EPSILON * 32) {
          best[i] = weight;
          pixels[i] = colors.length;
        }
      }
    }
    const usedColors: MinimapColor[] = [],
      indices = new Map<number, number>();
    for (let i = 0; i < pixels.length; i++) {
      const index = pixels[i]!;
      if (!index) continue;
      let compact = indices.get(index);
      if (compact === undefined) {
        usedColors.push(colors[index - 1]!);
        compact = usedColors.length;
        indices.set(index, compact);
      }
      pixels[i] = compact;
    }
    return { pixels, colors: usedColors };
  }

  worldPoint(frame: MinimapFrame, x: number, y: number) {
    return minimapPointToWorld(
      { x: x - frame.panel.x - 0.5, y: (y - frame.panel.y - 0.5) * ROW_ASPECT },
      frame.transform,
      true
    );
  }

  cameraOrigin(frame: MinimapFrame, x: number, y: number, grab: { x: number; y: number }) {
    const point = this.worldPoint(frame, x, y);
    const center = clampMinimapCameraCenter(
      { x: point.x - grab.x, y: point.y - grab.y },
      frame.transform.contentBounds,
      frame.transform.viewportBounds
    );
    return {
      x: Math.round(center.x - frame.transform.viewportBounds.width / 2),
      y: Math.round((center.y - frame.transform.viewportBounds.height / 2) / ROW_ASPECT),
    };
  }
}
