import { resolveCellFeedback, type CellFeedbackConfig } from "./feedback.js";
import { isFocusableKind, isPrimitiveControlKind } from "./widget-capabilities.js";
import type { ReactElement } from "react";
import { YogaLayoutEngine, type LayoutEngine } from "./layout.js";
import { boundedDamage, changedSceneIds, damagedRegions } from "./invalidation.js";
import { CellBuffer } from "./buffer.js";
import { paintScene } from "./paint.js";
import {
  createRuntimeWidgetDescriptor,
  MarkdownDescriptorCache,
  type RootProps,
} from "./react.js";
import { composeScene, composeSceneForScroll } from "./scene.js";
import { resolveCellUiScrollLayout } from "./scroll-layout.js";
import { affectedSemanticIds, createSemanticSnapshot, updateSemanticSnapshotForChanges,
  updateSemanticSnapshotForScroll } from "./semantics.js";
import { isDescendantOf, reconcileWidgetTree, sameWidgetValue } from "./tree.js";
import { classifyWidgetChange } from "./widget-change.js";
import { createVisibleCellTextLayout, measureCellText, withCellTextScroll } from "./text.js";
import { resolveCellUiTheme, type CellUiTheme, type CellUiThemeInput } from "./theme.js";
import { resolveCellUiPresentation, type CellUiPresentation } from "./presentation.js";
import {
  resolveCellUiRecipe,
  type CellUiRecipe,
} from "./recipe.js";
import {
  isPortalKind,
  supportsActivationFeedback,
  supportsManipulationFeedback,
  supportsPressFeedback,
} from "./widget-capabilities.js";
import type {
  CellSize,
  FramePhase,
  FrameSnapshot,
  WidgetId,
  WidgetTree,
} from "./types.js";

const scrollSubtreeIds = (tree: WidgetTree, roots: ReadonlySet<WidgetId>, limit: number): Set<WidgetId> | null => {
  const ids = new Set<WidgetId>();
  const pending = [...roots];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    if (ids.size > limit) return null;
    pending.push(...(tree.nodes.get(id)?.children ?? []));
  }
  return ids;
};

const hasPortalNodes = (tree: WidgetTree): boolean => {
  for (const node of tree.nodes.values()) if (isPortalKind(node.kind)) return true;
  return false;
};

export type CellUiRuntimeOptions = Readonly<{
  viewport: CellSize;
  overlayViewport?: CellSize;
  onFrame?: (frame: FrameSnapshot) => void;
  layoutEngine?: LayoutEngine;
  theme?: CellUiThemeInput;
  recipe?: CellUiRecipe;
  presentation?: CellUiPresentation;
  feedback?: Partial<CellFeedbackConfig>;
}>;

export class CellUiRuntime {
  readonly #layout: LayoutEngine;
  #viewport: CellSize;
  #overlayViewport: CellSize;
  readonly #onFrame: ((frame: FrameSnapshot) => void) | undefined;
  #theme: CellUiTheme;
  #recipe: CellUiRecipe;
  #presentation: CellUiPresentation;
  #feedback: CellFeedbackConfig;

  get feedback(): CellFeedbackConfig { return this.#feedback; }

  setFeedback(feedback?: Partial<CellFeedbackConfig>): void {
    this.#feedback = resolveCellFeedback(feedback);
  }
  #appearanceDirty = false;
  #tree: WidgetTree | undefined;
  #frame: FrameSnapshot | undefined;
  readonly #textAreaPreviewOffsets = new Map<WidgetId, { x: number; y: number }>();
  #revision = 0;
  #disposed = false;
  readonly #markdownCache = new MarkdownDescriptorCache();

  constructor(options: CellUiRuntimeOptions) {
    const overlayViewport = options.overlayViewport ?? options.viewport;
    if (
      !Number.isInteger(overlayViewport.width)
      || !Number.isInteger(overlayViewport.height)
      || overlayViewport.width < options.viewport.width
      || overlayViewport.height < options.viewport.height
    ) throw new RangeError("CellUiRuntime overlay viewport must contain the base viewport.");
    this.#layout = options.layoutEngine ?? new YogaLayoutEngine();
    this.#viewport = { ...options.viewport };
    this.#overlayViewport = { ...overlayViewport };
    this.#onFrame = options.onFrame;
    this.#theme = resolveCellUiTheme(options.theme);
    this.#recipe = resolveCellUiRecipe(options.recipe);
    this.#presentation = resolveCellUiPresentation(options.presentation);
    this.#feedback = resolveCellFeedback(options.feedback);
  }

  setTextAreaPreviewScroll(id: WidgetId, offset: { x: number; y: number }): void {
    const node = this.#frame?.tree.nodes.get(id);
    const metrics = this.#frame?.scene.entries.get(id)?.scrollMetrics;
    if (node?.kind !== "text-area" || node.focusActive || !metrics) return;
    this.#textAreaPreviewOffsets.set(id, {
      x: Math.max(0, Math.min(metrics.maxOffset.x, Math.trunc(offset.x))),
      y: Math.max(0, Math.min(metrics.maxOffset.y, Math.trunc(offset.y))),
    });
  }

  render(
    element: ReactElement<RootProps> | null,
    state: Readonly<{
      focusedId?: string | null;
      activeFocusId?: string | null;
      focusVisible?: boolean;
      hoveredId?: string | null;
      visibleScrollbarIds?: ReadonlySet<string>;
      manipulatingIds?: ReadonlySet<string>;
      pressActiveId?: string | null;
      activationFlashId?: string | null;
      activationFlashGroupId?: string | null;
      activationTargetId?: string | null;
      confirmation?: FrameSnapshot["confirmation"];
      colors?: FrameSnapshot["colors"];
      animationTimeMs?: number;
      tooltipTargetId?: string | null;
      resolveFocusedId?: (tree: WidgetTree) => string | null;
      resolveTooltipTargetId?: (tree: WidgetTree, visibleFocusedId: WidgetId | null) => WidgetId | null;
    }> = {}
  ): FrameSnapshot {
    if (this.#disposed) throw new Error("CellUiRuntime has been disposed.");
    const descriptor = createRuntimeWidgetDescriptor(element, this.#recipe, this.#presentation, this.#markdownCache);
    const reconciliation = reconcileWidgetTree(this.#tree, descriptor);
    const focusedId = state.resolveFocusedId
      ? state.resolveFocusedId(reconciliation.tree)
      : state.focusedId
        ?? [...reconciliation.tree.nodes.values()].find((node) => node.focused)?.id
        ?? null;
    const defaultActiveFocusId = (state.focusVisible ?? focusedId !== null)
      ? focusedId
      : null;
    const activeFocusId = state.activeFocusId === undefined
      ? defaultActiveFocusId
      : state.activeFocusId;
    const focusActive = focusedId !== null && activeFocusId === focusedId;
    const focusVisible = state.focusVisible ?? focusActive;
    const hoveredNode = state.hoveredId ? reconciliation.tree.nodes.get(state.hoveredId) : undefined;
    const hoveredId = focusVisible && focusedId !== null && hoveredNode && isPrimitiveControlKind(hoveredNode.kind)
      ? null : state.hoveredId;
    const animationTimeMs = typeof state.animationTimeMs === "number" && Number.isFinite(state.animationTimeMs)
      ? Math.max(0, state.animationTimeMs)
      : 0;
    const activationFlashGroupId = state.activationFlashGroupId ?? null;
    const tooltipTargetId = state.tooltipTargetId === undefined
      ? state.resolveTooltipTargetId?.(reconciliation.tree, focusVisible ? focusedId : null)
      : state.tooltipTargetId;
    const tooltipTarget = tooltipTargetId
      ? reconciliation.tree.nodes.get(tooltipTargetId)
      : undefined;
    const activeTooltipTargetId = tooltipTarget && isFocusableKind(tooltipTarget.kind) && !tooltipTarget.disabled
      ? tooltipTarget.id : null;
    const previous = this.#frame;
    const visibleScrollbarIds = state.visibleScrollbarIds;
    const scrollbarVisible = (id: WidgetId): boolean => {
      const kind = reconciliation.tree.nodes.get(id)?.kind;
      if (kind !== "text-area" && kind !== "scroll-area"
        && kind !== "select-content" && kind !== "combobox-content") return false;
      return visibleScrollbarIds?.has(id) === true
        || !!(focusVisible && focusedId && isDescendantOf(reconciliation.tree, focusedId, id))
        || [...(state.manipulatingIds ?? [])].some((targetId) =>
          isDescendantOf(reconciliation.tree, targetId, id));
    };
    for (const [id, node] of reconciliation.tree.nodes) {
      if (node.kind !== "text-area") continue;
      const wasActive = previous?.tree.nodes.get(id)?.focusActive ?? false;
      const isActive = id === focusedId && focusActive;
      if ((wasActive && !isActive) || !this.#textAreaPreviewOffsets.has(id)) {
        this.#textAreaPreviewOffsets.set(id, { x: 0, y: 0 });
      }
    }
    for (const id of this.#textAreaPreviewOffsets.keys()) {
      if (reconciliation.tree.nodes.get(id)?.kind !== "text-area") this.#textAreaPreviewOffsets.delete(id);
    }
    let tree: WidgetTree = {
      rootId: reconciliation.tree.rootId,
      nodes: new Map([...reconciliation.tree.nodes].map(([id, node]) => [
        id,
        node.focused === (id === focusedId)
          && node.focusActive === (id === focusedId && focusActive)
          && node.focusVisible === (id === focusedId && focusVisible)
          && node.hovered === (id === hoveredId && !node.disabled)
          && node.scrollbarVisible === scrollbarVisible(id)
          && node.manipulating === (state.manipulatingIds?.has(id) === true && supportsManipulationFeedback(node.kind) && !node.disabled)
          && node.pressActive === (id === state.pressActiveId && supportsPressFeedback(node.kind) && !node.disabled)
          && node.activationFlash === ((id === state.activationFlashId || (activationFlashGroupId !== null && node.activationGroupId === activationFlashGroupId))
            && supportsActivationFeedback(node.kind) && !node.disabled)
          && node.confirming === (id === state.activationTargetId && !node.disabled)
          && sameWidgetValue(node.confirmation, id === state.confirmation?.targetId ? state.confirmation : undefined)
          && node.animationTimeMs === (node.kind === "spinner" || node.progress?.value === null ? animationTimeMs : 0)
          && node.tooltipOpen === (node.kind === "tooltip" && node.tooltipTargetId === activeTooltipTargetId)
          ? node
          : {
              ...node,
              focused: id === focusedId,
              focusActive: id === focusedId && focusActive,
              focusVisible: id === focusedId && focusVisible,
              hovered: id === hoveredId && !node.disabled,
              scrollbarVisible: scrollbarVisible(id),
              manipulating: state.manipulatingIds?.has(id) === true && supportsManipulationFeedback(node.kind) && !node.disabled,
              pressActive: id === state.pressActiveId && supportsPressFeedback(node.kind) && !node.disabled,
              activationFlash: (id === state.activationFlashId || (activationFlashGroupId !== null && node.activationGroupId === activationFlashGroupId))
                && supportsActivationFeedback(node.kind) && !node.disabled,
              confirming: id === state.activationTargetId && !node.disabled,
              confirmation: id === state.confirmation?.targetId ? state.confirmation : undefined,
              animationTimeMs: node.kind === "spinner" || node.progress?.value === null ? animationTimeMs : 0,
              tooltipOpen: node.kind === "tooltip" && node.tooltipTargetId === activeTooltipTargetId,
            },
      ])),
    };
    tree = {
      ...tree,
      nodes: new Map([...tree.nodes].map(([id, node]) => {
        if (node.kind !== "text-area" || node.focusActive || !node.textEditor) return [id, node];
        const offset = this.#textAreaPreviewOffsets.get(id) ?? { x: 0, y: 0 };
        const extent = offset.x || offset.y ? measureCellText(node.textEditor) : null;
        const x = extent ? Math.max(0, Math.min(offset.x, extent.width - (node.textEditor.viewport?.columns ?? 20))) : 0;
        const y = extent ? Math.max(0, Math.min(offset.y, extent.height - (node.textEditor.viewport?.rows ?? 1))) : 0;
        if (x === node.textEditor.scrollX && y === node.textEditor.scrollY) return [id, node];
        return [id, { ...node, textEditor: withCellTextScroll(node.textEditor, x, y) }];
      })),
    };
    const viewportDirty = !!previous && (
      previous.layout.viewport.width !== this.#viewport.width
      || previous.layout.viewport.height !== this.#viewport.height
      || previous.scene.overlayViewport.width !== this.#overlayViewport.width
      || previous.scene.overlayViewport.height !== this.#overlayViewport.height
    );
    const structuralDirty = !previous || reconciliation.mutations.some(
      ({ type }) => type === "mount" || type === "unmount" || type === "move"
    );
    let layoutDirty = structuralDirty || viewportDirty;
    let geometryDirty = structuralDirty;
    let paintDirty = !previous || this.#appearanceDirty;
    let semanticsDirty = structuralDirty;
    const paintIds = new Set<WidgetId>();
    const geometryIds = new Set<WidgetId>();
    const semanticIds = new Set<WidgetId>();
    const scrollRoots = new Set<WidgetId>();
    let scrollOnlyGeometry = true;
    let semanticGlobalDirty = structuralDirty;
    for (const [id, node] of tree.nodes) {
      const before = previous?.tree.nodes.get(id);
      if (!before) {
        paintIds.add(id);
        continue;
      }
      if (before === node) continue;
      const change = classifyWidgetChange(before, node);
      if (change.layout) layoutDirty = true;
      if (change.geometry) {
        geometryDirty = true;
        geometryIds.add(id);
        if (node.kind === "scroll-area" && before.kind === node.kind
          && before.scrollAxis === node.scrollAxis
          && !sameWidgetValue(before.scrollOffset, node.scrollOffset)
          && before.tooltipOpen === node.tooltipOpen
          && before.tooltipTargetId === node.tooltipTargetId
          && sameWidgetValue(before.textEditor, node.textEditor)
          && sameWidgetValue(before.overlayPosition, node.overlayPosition)) scrollRoots.add(id);
        else scrollOnlyGeometry = false;
      }
      if (change.paint) {
        paintDirty = true;
        paintIds.add(id);
      }
      if (change.semantics) {
        semanticsDirty = true;
        semanticIds.add(id);
      }
      if (before.modal !== node.modal) semanticGlobalDirty = true;
      if (before.tooltipTargetId !== node.tooltipTargetId) {
        if (before.tooltipTargetId) semanticIds.add(before.tooltipTargetId);
        if (node.tooltipTargetId) semanticIds.add(node.tooltipTargetId);
        semanticsDirty = true;
      }
    }
    const scrollCandidate = !!previous && !structuralDirty && !viewportDirty && !layoutDirty
      && !semanticsDirty && geometryDirty && scrollOnlyGeometry && scrollRoots.size === geometryIds.size;
    const scrollAffectedIds = scrollCandidate
      ? scrollSubtreeIds(tree, scrollRoots, Math.floor(tree.nodes.size * 0.7)) : null;
    const incrementalScroll = !!scrollAffectedIds && !hasPortalNodes(tree);
    const overlayRect = {
      x: 0,
      y: 0,
      width: this.#overlayViewport.width,
      height: this.#overlayViewport.height,
    };
    const computed = layoutDirty || !previous
      ? resolveCellUiScrollLayout(tree, this.#viewport, overlayRect, this.#layout)
      : null;
    const layout = computed?.layout ?? previous!.layout;
    const candidateScene = computed?.scene ?? (geometryDirty
      ? incrementalScroll
        ? composeSceneForScroll(tree, layout, overlayRect, previous!.scene, scrollRoots)
        : composeScene(tree, layout, overlayRect)
      : previous!.scene);
    const sceneChanges = previous && candidateScene !== previous.scene
      ? changedSceneIds(previous.scene, candidateScene) : new Set<WidgetId>();
    const scene = previous && !viewportDirty && sceneChanges.size === 0 ? previous.scene : candidateScene;
    geometryDirty ||= !!computed;
    paintDirty ||= viewportDirty || sceneChanges.size > 0;
    semanticsDirty ||= sceneChanges.size > 0;
    let textLayouts: FrameSnapshot["textLayouts"] = previous?.textLayouts ?? new Map();
    if (paintDirty || geometryDirty || !previous) {
      const next = new Map([...(previous?.textLayouts ?? new Map())]
        .filter(([id]) => !!tree.nodes.get(id)?.textEditor));
      for (const node of tree.nodes.values()) {
        if (!node.textEditor) continue;
        if (previous?.tree.nodes.get(node.id)?.textEditor === node.textEditor
          && !sceneChanges.has(node.id) && next.has(node.id)) continue;
        const sceneEntry = scene.entries.get(node.id);
        const layoutEntry = layout.entries.get(node.id);
        if (sceneEntry && layoutEntry) next.set(node.id, createVisibleCellTextLayout(
          node.id, sceneEntry.layoutBounds,
          sceneEntry.scrollMetrics?.viewport ?? sceneEntry.contentBounds, node.textEditor,
        ));
        else next.delete(node.id);
      }
      textLayouts = next;
    }
    const revision = this.#revision + 1;
    const semantics = semanticsDirty || !previous
      ? incrementalScroll
        ? updateSemanticSnapshotForScroll(previous!.semantics, scene, revision,
            scrollAffectedIds!)
        : previous && !semanticGlobalDirty
          ? updateSemanticSnapshotForChanges(previous.semantics, tree, scene, revision,
              focusedId, affectedSemanticIds(tree, new Set([...semanticIds, ...sceneChanges])))
        : createSemanticSnapshot(tree, scene, revision, focusedId)
      : { ...previous.semantics, revision };
    const changedIds = new Set([...geometryIds, ...paintIds, ...sceneChanges]);
    const rawDirtyRegions = !previous || viewportDirty || this.#appearanceDirty
      ? [scene.overlayViewport]
      : [
          ...damagedRegions(changedIds, previous.scene, scene),

        ];
    const dirtyRegions = boundedDamage(rawDirtyRegions, scene.overlayViewport);
    const hasOverlayLayer = scene.paintList.some((id) => scene.entries.get(id)?.layer !== 0);
    const baseBuffer = paintDirty || !previous
      ? paintScene(tree, scene, textLayouts, this.#theme, {
          previous: previous?.baseBuffer,
          dirtyRegions,
          viewport: scene.viewport,
          layer: "base",
        })
      : previous.baseBuffer;
    let overlayBuffer: CellBuffer;
    if (hasOverlayLayer && (paintDirty || !previous)) {
      overlayBuffer = paintScene(tree, scene, textLayouts, this.#theme, {
        previous: previous?.overlayBuffer,
        dirtyRegions,
        viewport: scene.overlayViewport,
        layer: "overlay",
      });
    } else if (hasOverlayLayer) {
      overlayBuffer = previous!.overlayBuffer;
    } else if (
      previous
      && previous.overlayPlanes.length === 0
      && previous.overlayBuffer.width === scene.overlayViewport.width
      && previous.overlayBuffer.height === scene.overlayViewport.height
    ) {
      overlayBuffer = previous.overlayBuffer;
    } else {
      overlayBuffer = new CellBuffer(scene.overlayViewport);
    }
    const canUseBaseProjection = !hasOverlayLayer
      && scene.viewport.width === scene.overlayViewport.width
      && scene.viewport.height === scene.overlayViewport.height;
    const buffer = canUseBaseProjection
      ? baseBuffer
      : paintDirty || !previous
        ? new CellBuffer({
          width: scene.overlayViewport.width,
          height: scene.overlayViewport.height,
        })
        : previous.buffer;
    if (!canUseBaseProjection && (paintDirty || !previous)) {
      buffer.overlay(baseBuffer);
      buffer.overlay(overlayBuffer);
    }
    const overlayPlanes = [...tree.nodes.values()]
      .filter((node) => isPortalKind(node.kind))
      .flatMap((node) => {
        const entry = scene.entries.get(node.id);
        return entry && entry.paintVisible
          ? [{
              rootId: node.id,
              bounds: entry.outerClip,
              layer: entry.layer,
              paintOrder: entry.paintOrder,
            }]
          : [];
      })
      .sort((left, right) => left.layer - right.layer || left.paintOrder - right.paintOrder);
    const phases: FramePhase[] = [
      ...(structuralDirty ? ["tree" as const] : []),
      ...(layoutDirty ? ["layout" as const] : []),
      ...(geometryDirty ? ["geometry" as const] : []),
      ...(paintDirty ? ["paint" as const] : []),
      ...(semanticsDirty ? ["semantics" as const] : []),
      ...(dirtyRegions.length > 0 ? ["present" as const] : []),
    ];
    const frame: FrameSnapshot = {
      colors: state.colors ?? { color: this.#theme.foreground, backgroundColor: this.#theme.background },
      confirmation: state.confirmation,
      revision,
      tree,
      layout,
      scene,
      semantics,
      textLayouts,
      baseBuffer,
      overlayBuffer,
      buffer,
      overlayPlanes,
      mutations: reconciliation.mutations,
      invalidation: {
        phases,
        dirtyRegions,
        work: {
          layout: layoutDirty ? "computed" : "reused",
          geometry: geometryDirty ? "computed" : "reused",
          paint: paintDirty ? "computed" : "reused",
          semantics: semanticsDirty ? "computed" : "reused",
          present: dirtyRegions.length > 0 ? "required" : "skipped",
        },
      },
    };
    this.#revision = frame.revision;
    this.#appearanceDirty = false;
    this.#tree = reconciliation.tree;
    this.#frame = frame;
    this.#onFrame?.(frame);
    return frame;
  }

  setTheme(theme?: CellUiThemeInput): void {
    if (this.#disposed) throw new Error("CellUiRuntime has been disposed.");
    const next = resolveCellUiTheme(theme);
    if (sameWidgetValue(this.#theme, next)) return;
    this.#theme = next;
    this.#appearanceDirty = true;
  }

  setRecipe(recipe?: CellUiRecipe): void {
    if (this.#disposed) throw new Error("CellUiRuntime has been disposed.");
    this.#recipe = resolveCellUiRecipe(recipe);
  }

  setPresentation(presentation?: CellUiPresentation): void {
    if (this.#disposed) throw new Error("CellUiRuntime has been disposed.");
    const next = resolveCellUiPresentation(presentation);
    if (next === this.#presentation) return;
    this.#presentation = next;
    this.#appearanceDirty = true;
  }

  resize(viewport: CellSize, overlayViewport: CellSize = viewport): void {
    if (this.#disposed) throw new Error("CellUiRuntime has been disposed.");
    if (
      !Number.isInteger(viewport.width)
      || !Number.isInteger(viewport.height)
      || viewport.width < 0
      || viewport.height < 0
    ) throw new RangeError("CellUiRuntime viewport must use non-negative integer Cells.");
    if (
      !Number.isInteger(overlayViewport.width)
      || !Number.isInteger(overlayViewport.height)
      || overlayViewport.width < viewport.width
      || overlayViewport.height < viewport.height
    ) throw new RangeError("CellUiRuntime overlay viewport must contain the base viewport.");
    this.#viewport = { ...viewport };
    this.#overlayViewport = { ...overlayViewport };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#layout.dispose();
    this.#markdownCache.clear();
    this.#disposed = true;
  }
}
