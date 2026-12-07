import { TerminalShapePanel } from './shapePanel.ts';
import { toolPanelLayout, type ToolPanelId } from './toolPanels.ts';
import { resolveContrastingColor } from '@chardesk/rendering/theme';
import { activityColorResolver } from './activityColor.ts';
import { projectArtifactColors } from '@chardesk/cell-plane/artifact-style';
import { resolveGridSlot, type CanvasSurfaceReader } from '@chardesk/cell-plane';
import { WelcomeAppearance } from '@chardesk/canvas-templates/welcome-appearance';
import { TerminalInputModifiers } from './inputModifiers.ts';
import { TerminalInputContext } from './inputContext.ts';
import { TerminalViewStatus } from './viewStatus.ts';
import { TerminalShortcutsDialog } from './shortcutsDialog.ts';
import {
  mouseModifierSource,
  resolveTerminalPolicy,
  type TerminalInputPolicy,
} from './terminalPolicy.ts';
import type { GridCellSource, Point } from '@chardesk/cell-plane/types';
import {
  createTerminalShortcuts,
  effectiveTerminalShortcuts,
  type TerminalAction,
  type TerminalShortcuts,
} from './shortcuts.ts';
import {
  Renderable,
  RGBA,
  TextBuffer,
  TextBufferView,
  createTextAttributes,
  type CliRenderer,
  type OptimizedBuffer,
  type MouseEvent,
} from '@opentui/core';
import { cellRectContainsPoint, intersectCellRects, type CellRect } from '@chardesk/cell-core';
import { getGraphemeCellWidth, iterateGraphemes, type CharDeskTextRow } from '@chardesk/protocol';
import { localizedMessages, helpLines } from './copy.ts';
import type { TerminalCanvas } from '@chardesk/local-runtime/model';
import { TerminalMinimap, minimapPanel, type MinimapFrame } from './minimap.ts';
import { TerminalLinkText, type LinkedGlyph } from './linkText.ts';
import type { TerminalContextMenu } from './contextMenu.ts';
import { TerminalSettingsStore } from './settings.ts';
import { nativeMarkdownForeground, TerminalAppearanceRuntime } from './appearance.ts';
import type { TerminalActivityEffects } from './activityEffects.ts';
import { attachTerminalAppearance } from './appearanceHost.ts';
import { canEdgeScroll } from '@chardesk/editor-core/interaction/edgeScroll';
import { TerminalEdgeScroll } from './edgeScroll.ts';
import type { TerminalInspector } from './inspector.ts';
import {
  TerminalFeedback,
  noticeText,
  noticeDetail,
  noticeAction,
  type TerminalNotice,
} from './feedback.ts';

const rgbHex = (color: RGBA) =>
  '#' + color.toInts().slice(0, 3).map(byte => byte.toString(16).padStart(2, '0')).join('');

export const CANVAS_TOP = 1;
const FOOTER_ROWS = 2;
const CHROME_LABELS = {
  settings: 'Settings',
  minimap: 'Minimap',
  documents: 'Sessions',
  edit: 'Edit',
  hand: 'Hand',
  inspector: 'Style',
  shape: 'Shape',
  new: 'New',
  open: 'Open',
  'confirm-placement': 'Place',
  'cancel-placement': 'Cancel',
} as const;
type ChromeAction = keyof typeof CHROME_LABELS;

export type TerminalPanel = {
  notice?: TerminalNotice;
  dialog?: boolean;
  underlay?: TerminalPanel;
  tabs?: string[];
  trailingTab?: number;
  selectedTab?: number;
  onTab?: (index: number) => void;
  onClose?: () => void;
  status?: string;
  footerStatus?: string;
  title: string;
  input?: string;
  hint: string;
  items: string[];
  itemValues?: readonly (string | undefined)[];
  scrollArea?: {
    lines: readonly string[];
    scrollTop: number;
    onRendered?: (start: number, end: number) => void;
  };
  preview?: {
    rows: readonly CharDeskTextRow[];
    width: number;
    height: number;
    offset: number;
    left: number;
    background?: string;
    resolveForeground?: (reference: string) => RGBA | undefined;
  };
  onSelectionChange?: () => void;
  itemHints?: readonly string[];
  emptyMessage?: string;
  actions?: readonly { id: string; label: string; onPick: () => void }[];
  actionPlacement?: 'dialog-footer';
  selected: number;
  activeItem?: number;
  error?: string;
  onPick?: (index: number) => void;
  onItemsRendered?: (start: number, end: number) => void;
  readonly busy?: boolean;
  onInput?: (value: string) => void;
};

export class CanvasSurface extends Renderable {
  activityEffects?: TerminalActivityEffects;
  get activityBadgeControls() {
    if (
      !this.hasDocument ||
      this.panel ||
      this.help ||
      this.closing ||
      this.placement ||
      this.contextMenu?.isOpen
    )
      return [];
    const minimap = this.minimapFrame;
    return (
      this.activityEffects?.badges(this.model.viewport, (rect) => {
        const screen = { ...rect, y: rect.y + CANVAS_TOP };
        return (
          Boolean(minimap && intersectCellRects(screen, minimap.panel)) ||
          Array.from({ length: rect.width }, (_, x) => ({ x: rect.x + x, y: screen.y })).some(
            (point) => this.inspector?.contains(point) || this.shape.contains(point)
          )
        );
      }) ?? []
    ).map((badge) => ({ ...badge, y: badge.y + CANVAS_TOP }));
  }
  readonly input = new TerminalInputContext(() => this.requestRender());
  readonly t: TerminalSettingsStore['i18n']['t'];
  readonly messages: ReturnType<typeof localizedMessages>;
  #detachSettings: () => void;
  get #dockFocus() {
    return this.input.dockFocus;
  }
  set #dockFocus(value: TerminalAction | null) {
    this.input.dockFocus = value;
  }
  contextMenu: TerminalContextMenu | null = null;
  inspector: TerminalInspector | null = null;
  readonly #toolPanels = new Set<ToolPanelId>(['inspector']);
  readonly shape = new TerminalShapePanel(this);
  get toolPanels(): ReadonlySet<ToolPanelId> { return this.#toolPanels; }
  get toolPanelsVisible() {
    return this.hasDocument && !this.panel && !this.help && !this.contextMenu?.isOpen &&
      !this.placement && !this.closing;
  }
  toolPanelLayout(id: ToolPanelId) { return toolPanelLayout(this.canvasBounds, this.#toolPanels, id); }
  setToolPanelOpen(id: ToolPanelId, open: boolean) {
    if (open) this.#toolPanels.add(id);
    else this.#toolPanels.delete(id);
    this.requestRender();
  }
  hasDocument = true;
  readonly shortcutsDialog = new TerminalShortcutsDialog(this);
  get help() {
    return this.shortcutsDialog.isOpen;
  }
  set help(open: boolean) {
    if (open) this.shortcutsDialog.open();
    else this.shortcutsDialog.close();
  }
  get panel() {
    return this.input.panel;
  }
  placement: {
    at: Point;
    source: GridCellSource;
    width: number;
    height: number;
    label: string;
  } | null = null;
  readonly feedback: TerminalFeedback;
  onFeedbackAction?: (notice: TerminalNotice) => void;
  get closing() {
    return this.input.closing;
  }
  set closing(value: boolean) {
    this.input.setClosing(value);
  }
  searchHighlights: CellRect[] = [];
  documentLabels: { label: string; active: boolean }[] = [];
  minimapOpen = false;
  #minimap = new TerminalMinimap();
  #minimapDrag: { grab: { x: number; y: number }; x: number; y: number } | null = null;
  #inputPolicy: TerminalInputPolicy;
  get inputPolicy(): TerminalInputPolicy {
    return this.#inputPolicy;
  }
  #shortcutCache: { revision: number; value: TerminalShortcuts } | undefined;
  get shortcuts(): TerminalShortcuts {
    const snapshot = this.model.editor.keymap.getSnapshot();
    if (this.#shortcutCache?.revision !== snapshot.revision)
      this.#shortcutCache = {
        revision: snapshot.revision,
        value: effectiveTerminalShortcuts(
          createTerminalShortcuts(this.platform, this.inputPolicy),
          snapshot,
          this.platform
        ),
      };
    return this.#shortcutCache.value;
  }
  get tool(): 'edit' | 'hand' {
    return this.model.currentTool === 'pan' ? 'hand' : 'edit';
  }
  get status() {
    return this.feedback.message ? noticeText(this.feedback.message) : '';
  }
  set status(value: string) {
    if (value) this.feedback.show(value);
    else this.feedback.clear();
  }
  widthFallbacks = 0;
  #measurer: TextBuffer;
  #measureView: TextBufferView;
  #links: TerminalLinkText;
  #widths = new Map<string, number>();
  readonly appearance: TerminalAppearanceRuntime;
  #ownsAppearance: boolean;
  #detachAppearance: () => void;
  #detachAppearanceHost: () => void;
  #cursorColor?: string;
  get colors() {
    return this.appearance.getSnapshot().colors;
  }
  #pointer: { x: number; y: number } | null = null;
  readonly #edgeScroll: TerminalEdgeScroll;
  readonly #detachInteraction: () => void;
  readonly inputModifiers = new TerminalInputModifiers();
  readonly viewStatus = new TerminalViewStatus(() => this.requestRender());
  setInputPolicy(policy: TerminalInputPolicy) {
    const changedSource = mouseModifierSource(this.#inputPolicy) !== mouseModifierSource(policy);
    this.#inputPolicy = policy;
    this.#shortcutCache = undefined;
    if (changedSource) {
      this.inputModifiers.clear();
      this.cancelGesture();
    }
    this.requestRender();
  }
  get hasActiveGesture() {
    return this.#minimapDrag !== null || this.model.gestureState.type !== 'idle';
  }

  cancelGesture() {
    this.#edgeScroll.stop();
    this.#minimapDrag = null;
    this.#pointer = null;
    this.model.cancelInteraction();
    this.requestRender();
  }

  settleGesture() {
    this.model.settleInteraction();
    this.cancelGesture();
  }

  setTool(tool: 'edit' | 'hand') {
    this.model.editor.transact(() => {
      this.cancelGesture();
      if (tool === 'hand' && this.model.inserting) this.model.commands.escape();
      this.model.setTool(tool === 'hand' ? 'pan' : 'select');
    });
    this.requestRender();
  }

  get canvasBounds(): CellRect {
    return {
      x: 0,
      y: CANVAS_TOP,
      width: this.width,
      height: Math.max(0, this.height - CANVAS_TOP - FOOTER_ROWS),
    };
  }

  get footerBounds(): CellRect {
    return {
      x: 0,
      y: this.canvasBounds.y + this.canvasBounds.height,
      width: this.width,
      height: Math.min(FOOTER_ROWS, this.height),
    };
  }

  get #controlsHidden() {
    return Boolean(this.panel || this.help || this.contextMenu?.isOpen || this.closing);
  }

  #controlRow(ids: readonly ChromeAction[], y: number, limit = this.width) {
    let x = 0;
    return ids.flatMap((id) => {
      const name = this.t(CHROME_LABELS[id]);
      const shortcut = ['new', 'open', 'confirm-placement', 'cancel-placement'].includes(id)
        ? `${this.shortcuts[id].label} `
        : '';
      const label = `[${shortcut}${name}]`;
      const width = this.#width(label);
      if (x + width > limit) return [];
      const control = { id, label, x, y, width, height: 1 };
      x += width + 1;
      return [control];
    });
  }

  get headerControls() {
    return this.#controlsHidden || this.placement
      ? []
      : this.#controlRow(['settings', 'minimap', 'documents'], 0);
  }

  get dockControls() {
    if (this.#controlsHidden) return [];
    const ids: readonly ChromeAction[] = !this.hasDocument
      ? ['new', 'open']
      : this.placement
        ? ['confirm-placement', 'cancel-placement']
        : ['edit', 'hand', 'inspector', 'shape'];
    const right = this.#footerContentRight;
    const notice = this.footerNotice;
    const action =
      notice && this.onFeedbackAction && (notice.action || noticeDetail(notice))
        ? noticeAction(notice) || this.t('Details')
        : '';
    const reserve = notice
      ? Math.min(8, this.#width(noticeText(notice))) + (action ? this.#width(action) + 1 : 0) + 3
      : 0;
    return this.#controlRow(ids, this.footerBounds.y, Math.max(0, right - reserve));
  }

  get chromeControls() {
    return [...this.headerControls, ...this.dockControls];
  }

  get #primaryStatusControls() {
    return this.viewStatus.layout(
      this.width,
      this.footerBounds.y,
      (text) => this.#width(text),
      (text, width) => this.#fit(text, width),
      1
    );
  }

  get #footerContentRight() {
    return Math.max(
      0,
      Math.min(this.width, ...this.#primaryStatusControls.map((control) => control.x - 1))
    );
  }

  get viewStatusControls() {
    return [
      ...this.#primaryStatusControls,
      ...(this.footerBounds.height < 2
        ? []
        : this.viewStatus.layout(
            this.width,
            this.footerBounds.y + 1,
            (text) => this.#width(text),
            (text, width) => this.#fit(text, width)
          )),
    ];
  }

  get focusableDockControls() {
    return this.dockControls.filter(
      (control) =>
        ['edit', 'hand', 'inspector', 'shape'].includes(control.id) &&
        this.model.editor.commands.canExecute(`terminal.${control.id}`, undefined)
    );
  }
  get focusedDockControl() {
    if (this.#dockFocus === null) return null;
    const control = this.focusableDockControls.find((control) => control.id === this.#dockFocus);
    if (!control) this.#dockFocus = null;
    return control ?? null;
  }
  clearDockFocus() {
    const focused = this.#dockFocus !== null;
    this.#dockFocus = null;
    if (focused) this.requestRender();
    return focused;
  }
  moveDockFocus(direction: number) {
    const controls = this.focusableDockControls;
    if (!controls.length) return;
    this.settleGesture();
    this.inspector?.blur();
    this.shape.blur();
    this.model.cancelPendingPaste();
    const current = controls.findIndex((control) => control.id === this.#dockFocus);
    let next = current + direction;
    if (current < 0) {
      next = controls.findIndex((control) => control.id === (this.hasDocument ? this.tool : 'new'));
      if (next < 0) next = direction > 0 ? 0 : controls.length - 1;
    }
    this.#dockFocus = controls[(next + controls.length) % controls.length]!.id;
    this.requestRender();
  }
  activateDock(id = this.focusedDockControl?.id) {
    const control = this.chromeControls.find((control) => control.id === id);
    this.clearDockFocus();
    if (!control || !this.model.editor.commands.canExecute(`terminal.${control.id}`, undefined))
      return;
    this.model.editor.commands.execute(`terminal.${control.id}`, undefined, 'terminal-dock');
    this.requestRender();
  }

  constructor(
    readonly renderer: CliRenderer,
    readonly model: TerminalCanvas,
    public filename: string,
    readonly platform: NodeJS.Platform = process.platform,
    initializeTool = true,
    inputPolicy: TerminalInputPolicy = resolveTerminalPolicy(),
    readonly settings = new TerminalSettingsStore(),
    appearance?: TerminalAppearanceRuntime,
    readonly welcomeAppearance = new WelcomeAppearance(() => this.appearance.getWelcomeAppearance()),
    readonly sharedMarkdownTheme = false
  ) {
    super(renderer, {
      id: 'terminal-canvas',
      width: '100%',
      height: '100%',
      buffered: true,
      onMouse: (event) => this.mouse(event),
    });
    this.t = settings.i18n.t;
    this.messages = localizedMessages(this.t);
    this.feedback = new TerminalFeedback(renderer.clock, () => this.requestRender());
    this.#detachSettings = settings.subscribe(() => this.requestRender());
    this.#inputPolicy = inputPolicy;
    this.#edgeScroll = new TerminalEdgeScroll(renderer.clock, (x, y) => this.#panOnEdge(x, y));
    this.#detachInteraction = model.subscribe(() => {
      if (!canEdgeScroll(model.gestureState)) this.#edgeScroll.stop();
      if (model.gestureState.type === 'idle') this.#pointer = null;
    });
    this.#measurer = TextBuffer.create(renderer.widthMethod, renderer.nativeScene);
    this.#measureView = TextBufferView.create(this.#measurer);
    this.#links = new TerminalLinkText(renderer);
    this.#measureView.setWrapMode('none');
    this.appearance = appearance ?? new TerminalAppearanceRuntime(settings, sharedMarkdownTheme);
    this.#ownsAppearance = !appearance;
    this.#detachAppearanceHost = attachTerminalAppearance(renderer, this.appearance);
    const applyAppearance = () => {
      renderer.setCursorStyle(this.appearance.getSnapshot().cursor);
      this.requestRender();
    };
    this.#detachAppearance = this.appearance.subscribe(applyAppearance);
    applyAppearance();
    this.selectable = false;
    if (initializeTool) this.setTool('hand');
  }

  #width(text: string) {
    if (/^[\x20-\x7e]*$/.test(text)) return text.length;
    const cached = this.#widths.get(text);
    if (cached !== undefined) return cached;
    this.#measurer.setText(text);
    const width = this.#measureView.measureForDimensions(256, 1)?.widthColsMax ?? 0;
    if (this.#widths.size >= 2048) this.#widths.clear();
    this.#widths.set(text, width);
    return width;
  }

  #line(
    buffer: OptimizedBuffer,
    text: string,
    x: number,
    y: number,
    color = this.colors.muted,
    background = this.colors.chrome,
    limit = this.width - x,
    attributes = 0
  ) {
    let column = x;
    for (const { segment } of iterateGraphemes(text.replace(/\p{Cc}/gu, ' '))) {
      const width = this.#width(segment);
      if (column + width > x + limit) break;
      buffer.drawText(segment, column, y, color, background, attributes);
      column += width;
    }
  }

  #highlight(buffer: OptimizedBuffer, rect: CellRect, color: RGBA) {
    buffer.fillRect(rect.x, rect.y, rect.width, rect.height, color);
  }

  get minimapFrame(): MinimapFrame | null {
    const panel = this.minimapOpen && !this.help ? minimapPanel(this.width, this.height) : null;
    const reader = this.contentReader;
    return panel
      ? this.#minimap.frame(
          reader,
          'getRevision' in reader && typeof reader.getRevision === 'function'
            ? reader.getRevision()
            : 0,
          this.model.viewport,
          panel,
          this.appearance.getSnapshot().artifactPalette?.color ?? null
        )
      : null;
  }
  projectContent = (source: CanvasSurfaceReader) => this.welcomeAppearance.project(source);
  get contentReader() {
    return this.projectContent(this.model.plane);
  }

  #drawMinimap(buffer: OptimizedBuffer, frame: MinimapFrame) {
    const p = frame.panel;
    buffer.fillRect(p.x, p.y, p.width, p.height, this.colors.chrome);
    const box = (x: number, y: number, width: number, height: number, color: RGBA) => {
      buffer.drawText('┌' + '─'.repeat(width - 2) + '┐', x, y, color, this.colors.chrome);
      buffer.drawText(
        '└' + '─'.repeat(width - 2) + '┘',
        x,
        y + height - 1,
        color,
        this.colors.chrome
      );
      for (let row = y + 1; row < y + height - 1; row++) {
        buffer.drawText('│', x, row, color, this.colors.chrome);
        buffer.drawText('│', x + width - 1, row, color, this.colors.chrome);
      }
    };
    box(p.x, p.y, p.width, p.height, this.colors.muted);
    const view = frame.viewport;
    const width = p.width - 2;
    const { palette, canvasTheme } = this.appearance.getSnapshot();
    const foregroundColor = canvasTheme?.foreground ?? palette?.foreground;
    const backgroundColor = canvasTheme?.background ?? palette?.background;
    const foreground = foregroundColor ? RGBA.fromHex(foregroundColor) : null;
    const background = backgroundColor ? RGBA.fromHex(backgroundColor) : null;
    const colors = frame.colors.map((color) =>
      color.kind === 'literal' ? RGBA.fromHex(color.value) : foreground ?? this.colors.foreground
    );
    const luma = (c: RGBA) => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
    const tint = (color: RGBA) => {
      let target: RGBA | null = null;
      if (foreground && background)
        target =
          Math.abs(luma(color) - luma(foreground)) >= Math.abs(luma(color) - luma(background))
            ? foreground
            : background;
      const pole = luma(color) < 0.5 ? 1 : 0;
      return RGBA.fromValues(
        color.r + ((target?.r ?? pole) - color.r) * 0.18,
        color.g + ((target?.g ?? pole) - color.g) * 0.18,
        color.b + ((target?.b ?? pole) - color.b) * 0.18
      );
    };
    const native = (id: number) =>
      Boolean(id && !foreground && frame.colors[id - 1]!.kind === 'foreground');
    const highlighted = colors.map((color, i) => (native(i + 1) ? color : tint(color)));
    for (let y = 0; y < p.height - 2; y++)
      for (let x = 0; x < width; x++) {
        const top = frame.pixels[y * 2 * width + x]!;
        const bottom = frame.pixels[(y * 2 + 1) * width + x]!;
        const inside = cellRectContainsPoint(view, { x, y });
        const inks = inside ? highlighted : colors;
        const backing = inside
          ? (canvasTheme?.selection ? RGBA.fromHex(canvasTheme.selection) : this.colors.minimapViewport)
          : background ?? this.colors.chrome;
        const lowerInk = !top || (bottom && top !== bottom && native(bottom));
        const ink = lowerInk ? bottom : top;
        const paper = lowerInk ? top : bottom;
        const full = top && top === bottom;
        let glyph = ' ';
        if (full) glyph = '█';
        else if (ink) glyph = lowerInk ? '▄' : '▀';
        buffer.drawText(
          glyph,
          p.x + 1 + x,
          p.y + 1 + y,
          ink ? inks[ink - 1]! : this.colors.foreground,
          paper && !full ? inks[paper - 1]! : backing,
          createTextAttributes({ dim: inside && native(ink) })
        );
      }
    if (!frame.hasContent)
      this.#line(
        buffer,
        ` ${this.messages.minimapEmpty} `,
        p.x + 2,
        p.y,
        this.colors.muted,
        this.colors.chrome,
        p.width - 4
      );
  }

  #moveMinimap(frame: MinimapFrame, x: number, y: number) {
    const drag = this.#minimapDrag;
    if (!drag || (drag.x === x && drag.y === y)) return;
    const target = this.#minimap.cameraOrigin(frame, x, y, drag.grab);
    this.model.pan(target.x - this.model.viewport.x, target.y - this.model.viewport.y);
    drag.x = x;
    drag.y = y;
  }

  #minimapMouse(event: MouseEvent) {
    if (this.#pointer) return false;
    const frame = this.minimapFrame;
    if (!frame) {
      this.#minimapDrag = null;
      return false;
    }
    const x = event.x - this.screenX,
      y = event.y - this.screenY;
    if (this.#minimapDrag) {
      if (event.type === 'drag') this.#moveMinimap(frame, x, y);
      else if ((event.type === 'up' || event.type === 'drag-end') && event.button === 0) {
        this.#moveMinimap(frame, x, y);
        this.#minimapDrag = null;
      }
      return true;
    }
    if (!cellRectContainsPoint(frame.panel, { x, y })) return false;
    if (
      event.type === 'down' &&
      event.button === 0 &&
      frame.hasContent &&
      x > frame.panel.x &&
      x < frame.panel.x + frame.panel.width - 1 &&
      y > frame.panel.y &&
      y < frame.panel.y + frame.panel.height - 1
    ) {
      this.model.cancelInteraction();
      const point = this.#minimap.worldPoint(frame, x, y);
      const inside = cellRectContainsPoint(frame.viewport, {
        x: x - frame.panel.x - 1,
        y: y - frame.panel.y - 1,
      });
      const v = frame.transform.viewportBounds;
      const grab = inside
        ? { x: point.x - v.x - v.width / 2, y: point.y - v.y - v.height / 2 }
        : { x: 0, y: 0 };
      this.#minimapDrag = { grab, x, y };
      if (!inside) {
        const target = this.#minimap.cameraOrigin(frame, x, y, grab);
        this.model.pan(target.x - this.model.viewport.x, target.y - this.model.viewport.y);
      }
    }
    return true;
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    const { model } = this;
    this.shortcutsDialog.refresh();
    this.contextMenu?.validate();
    this.inspector?.validate();
    buffer.clear(this.colors.background);
    if (this.width < 4 || this.height < 5) {
      this.#line(buffer, 'Resize terminal', 0, 0, this.colors.foreground, this.colors.background);
      this.renderer.setCursorPosition(0, 0, false);
      return;
    }
    model.resize(this.canvasBounds.width, this.canvasBounds.height);
    const appearance = this.appearance.getSnapshot();
    const { background: canvasBackground, foreground: canvasForeground, selection: canvasSelection } = appearance.colors;
    const { viewport } = model;
    const frame = model.frame();
    const activity = this.activityEffects?.frame(viewport);
    const activityRegions = activity?.regions ?? [];
    const activityColors = activityRegions.length
      ? activityColorResolver(canvasBackground, !!appearance.artifactPalette)
      : undefined;
    for (const region of activityRegions) {
      const bounds = intersectCellRects(region.bounds, viewport);
      if (!bounds) continue;
      buffer.fillRect(
        bounds.x - viewport.x,
        CANVAS_TOP + bounds.y - viewport.y,
        bounds.width,
        bounds.height,
        activityColors!(region.color, canvasBackground, canvasForeground).background
      );
    }
    const coverage = this.tool === 'edit'
      ? model.selectionPresentationFor({
          ...viewport,
          x: viewport.x - 1,
          width: viewport.width + 1,
        }).coverage
      : null;
    const ranges = (coverage?.areas ?? []).map((area) => ({
      x: area.start.x,
      y: area.start.y,
      width: area.end.x - area.start.x + 1,
      height: area.end.y - area.start.y + 1,
    }));
    ranges.push(...this.searchHighlights);
    for (const range of ranges) {
      const clipped = intersectCellRects(range, viewport);
      if (clipped)
        this.#highlight(buffer, {
          x: clipped.x - viewport.x,
          y: CANVAS_TOP + clipped.y - viewport.y,
          width: clipped.width,
          height: clipped.height,
        }, canvasSelection);
    }
    const minimap = this.minimapFrame;
    const blockedByModal = this.help || this.panel || this.contextMenu?.isOpen || this.closing;
    const inspectorCursor = blockedByModal ? null : this.inspector?.cursor;
    const cursorPoint = {
      x: model.cursor.x - viewport.x,
      y: CANVAS_TOP + model.cursor.y - viewport.y,
    };
    const canvasTargetVisible =
      !blockedByModal &&
      !inspectorCursor &&
      this.hasDocument &&
      !this.focusedDockControl &&
      this.tool === 'edit' &&
      !this.placement &&
      !model.selection &&
      !this.inspector?.focused &&
      !this.inspector?.contains(cursorPoint) &&
      !this.shape.contains(cursorPoint) &&
      cellRectContainsPoint(viewport, model.cursor) &&
      !(minimap && cellRectContainsPoint(minimap.panel, cursorPoint));
    const cursorActivity = activityRegions.findLast(({ bounds }) => cellRectContainsPoint(bounds, model.cursor));
    let cursorBackground = ranges.some(range => cellRectContainsPoint(range, model.cursor))
      ? canvasSelection
      : cursorActivity
        ? activityColors!(cursorActivity.color, canvasBackground, canvasForeground).background
        : canvasBackground;
    const selectionBackgroundRgb = rgbHex(canvasSelection);
    const selectionInk = rgbHex(appearance.colors.selectionForeground);
    const selectionHasRgb = canvasSelection.intent === 'rgb' || !!appearance.palette;
    this.widthFallbacks = 0;
    const activeCell = canvasTargetVisible && !model.inserting ? model.cursor : null;
    const slot = activeCell && resolveGridSlot(frame.source, activeCell);
    const focusRect = activeCell && { ...(slot ? slot.anchor : activeCell), width: slot ? slot.width : 1, height: 1 };
    const indicator = appearance.canvasTheme?.indicator ?? selectionBackgroundRgb;
    const focusBackground = (under: RGBA) =>
      under.intent !== 'rgb' && !appearance.artifactPalette ? canvasSelection :
        RGBA.fromHex(resolveContrastingColor(indicator, rgbHex(under), 3));
    if (activeCell && !slot)
      buffer.fillRect(cursorPoint.x, cursorPoint.y, 1, 1, focusBackground(cursorBackground));
    const presentation = this.activityEffects?.presentation;
    const projectCell = this.welcomeAppearance.cellProjector(model.plane);
    const linkedGlyphs: LinkedGlyph[] = [];
    this.#links.beginFrame();
    const paintCell = (
      x: number,
      y: number,
      authoredCell: import('@chardesk/cell-plane/types').GridCell,
      projected = false
    ) => {
      const cell = projectCell(authoredCell);
      const width = getGraphemeCellWidth(cell.char);
      if (!projected && presentation?.group(x, y, width)) return;
      const left = x - viewport.x,
        top = CANVAS_TOP + y - viewport.y;
      const colors = projectArtifactColors(cell, appearance.resolveColor);
      const inheritedForeground = appearance.inheritsMarkdownColors
        ? nativeMarkdownForeground(cell.foregroundRef, canvasForeground) : canvasForeground;
      const sourceFg = colors.color ? RGBA.fromHex(colors.color) : inheritedForeground;
      const sourceBg = colors.bgColor ? RGBA.fromHex(colors.bgColor) : canvasBackground;
      const selected = coverage?.contains({ x, y }) ?? false;
      const found = this.searchHighlights.some((range) => cellRectContainsPoint(range, { x, y }));
      const highlighted = selected || found;
      const feedback = highlighted
        ? undefined
        : activityRegions.findLast(({ bounds }) => intersectCellRects(bounds, { x, y, width, height: 1 }));
      const feedbackColors = feedback && activityColors!(
        feedback.color,
        cell.attrs?.inverse ? sourceFg : sourceBg,
        cell.attrs?.inverse ? sourceBg : sourceFg
      );
      const inverted = !highlighted && !feedbackColors && cell.attrs?.inverse;
      let fg = feedbackColors?.foreground ?? sourceFg;
      if (highlighted && selectionHasRgb) {
        const ink = rgbHex(sourceFg);
        const readable = resolveContrastingColor(ink, selectionBackgroundRgb, 4.5, selectionInk);
        if (readable !== ink) fg = RGBA.fromHex(readable);
      }
      let bg = highlighted
        ? canvasSelection
        : feedbackColors?.background ?? sourceBg;
      if (canvasTargetVisible && y === model.cursor.y && x <= model.cursor.x && model.cursor.x < x + width) {
        cursorBackground = inverted ? fg : bg;
        if (activeCell) {
          const fill = focusBackground(cursorBackground);
          const sourceInk = inverted ? bg : fg;
          const ink = fill.intent === 'rgb' || selectionHasRgb
            ? RGBA.fromHex(resolveContrastingColor(rgbHex(sourceInk), rgbHex(fill), 4.5, selectionInk))
            : appearance.colors.selectionForeground;
          if (inverted) {
            fg = fill;
            bg = ink;
          } else {
            fg = ink;
            bg = fill;
          }
        }
      }
      const attributes = createTextAttributes({
        ...cell.attrs,
        inverse: inverted,
        underline: cell.attrs?.underline || Boolean(cell.href) || (selected && found),
        strikethrough: cell.attrs?.strike,
      });
      const start = Math.max(0, left),
        end = Math.min(this.width, left + width);
      if (end > start) buffer.drawText(' '.repeat(end - start), start, top, fg, bg, attributes);
      if (left < 0 || left + width > this.width) {
        if (cell.href && end > start)
          linkedGlyphs.push({
            x: start,
            y: top,
            width: end - start,
            chunk: {
              __isChunk: true,
              text: ' '.repeat(end - start),
              fg,
              bg,
              attributes,
              link: { url: cell.href },
            },
          });
        return;
      }
      const actualWidth = this.#width(cell.char);
      const text = actualWidth === width ? cell.char : '?'.repeat(width);
      if (actualWidth !== width) this.widthFallbacks += 1;
      if (cell.href)
        linkedGlyphs.push({
          x: left,
          y: top,
          width,
          chunk: { __isChunk: true, text, fg, bg, attributes, link: { url: cell.href } },
        });
      else buffer.drawText(text, left, top, fg, bg, attributes);
    };
    frame.source.visit({ ...viewport, x: viewport.x - 1, width: viewport.width + 1 }, paintCell);
    presentation?.visit((x, y, cell) => paintCell(x, y, cell, true));
    this.#links.draw(buffer, linkedGlyphs, 'document');
    const writeCursor = this.activityEffects?.writeCursor;
    if (
      writeCursor &&
      cellRectContainsPoint(viewport, writeCursor) &&
      !this.panel &&
      !this.help &&
      !ranges.some((range) => intersectCellRects(range, writeCursor)) &&
      !(focusRect ? intersectCellRects(writeCursor, focusRect) :
        canvasTargetVisible && cellRectContainsPoint(writeCursor, model.cursor))
    )
      buffer.fillRect(
        writeCursor.x - viewport.x,
        CANVAS_TOP + writeCursor.y - viewport.y,
        Math.min(writeCursor.width, viewport.x + viewport.width - writeCursor.x),
        1,
        writeCursor.color
      );
    if (this.placement) {
      linkedGlyphs.length = 0;
      const placement = this.placement;
      placement.source.visit(
        {
          x: viewport.x - placement.at.x - 1,
          y: viewport.y - placement.at.y,
          width: viewport.width + 1,
          height: viewport.height,
        },
        (x, y, cell) => paintCell(x + placement.at.x, y + placement.at.y, cell, true)
      );
      this.#links.draw(buffer, linkedGlyphs, 'placement');
    }
    this.#links.endFrame();
    if (!this.panel && !this.help && !this.closing && !this.placement && !this.contextMenu?.isOpen) {
      const titles = this.activityEffects?.titles(activity?.labels ?? [], viewport, (rect) => {
        const world = { ...rect, x: rect.x + viewport.x, y: rect.y + viewport.y };
        const screen = { ...rect, y: rect.y + CANVAS_TOP };
        if (ranges.some((range) => intersectCellRects(range, world)) ||
          (focusRect ? intersectCellRects(world, focusRect) :
            canvasTargetVisible && cellRectContainsPoint(world, model.cursor)) ||
          (minimap && intersectCellRects(screen, minimap.panel)) ||
          Array.from({ length: rect.width }, (_, x) => ({ x: rect.x + x, y: screen.y })).some(
            (point) => this.inspector?.contains(point) || this.shape.contains(point)
          )) return true;
        let obscuresGlyph = false;
        frame.source.visit({ ...world, x: world.x - 1, width: world.width + 1 }, (x, y, cell) => {
          const width = getGraphemeCellWidth(cell.char);
          if ((width > 1 || cell.href) && intersectCellRects(world, { x, y, width, height: 1 })) obscuresGlyph = true;
        });
        return obscuresGlyph;
      }) ?? [];
      for (const title of titles)
        this.#line(buffer, title.label, title.x, title.y + CANVAS_TOP, title.ink, title.color, title.width);
    }
    if (minimap) this.#drawMinimap(buffer, minimap);
    this.shape.render(buffer, (text, x, y, fg, bg, width, attributes) =>
      this.#line(buffer, text, x, y, fg, bg, width, attributes)
    );
    this.inspector?.render(buffer, (text, x, y, fg, bg, width, attributes) =>
      this.#line(buffer, text, x, y, fg, bg, width, attributes)
    );
    for (const badge of this.activityBadgeControls)
      this.#line(
        buffer,
        badge.label,
        badge.x,
        badge.y,
        badge.color,
        this.colors.chrome,
        badge.width,
        createTextAttributes({ bold: true })
      );
    const footer = this.footerBounds.y;
    buffer.fillRect(0, footer, this.width, FOOTER_ROWS, this.colors.chrome);
    buffer.fillRect(0, 0, this.width, CANVAS_TOP, this.colors.chrome);
    const dock = this.dockControls;
    const controls = [...this.headerControls, ...dock];
    const focused = this.focusedDockControl;
    for (const control of controls) {
      const active =
        control.id === 'minimap'
          ? this.minimapOpen
          : control.id === 'inspector' || control.id === 'shape'
            ? this.#toolPanels.has(control.id)
            : control.id === this.tool;
      const hasFocus = control.id === focused?.id;
      const enabled = model.editor.commands.canExecute(`terminal.${control.id}`, undefined);
      this.#line(
        buffer,
        control.label,
        control.x,
        control.y,
        hasFocus
          ? this.colors.selectionForeground
          : enabled
            ? this.colors.foreground
            : this.colors.muted,
        hasFocus ? this.colors.selection : this.colors.chrome,
        control.width,
        createTextAttributes({ inverse: active && !hasFocus })
      );
    }
    const statusBar = this.statusBar;
    const titleX = dock.length ? dock.at(-1)!.x + dock.at(-1)!.width + 1 : 0;
    const feedback = this.feedbackControl;
    const labelWidth = Math.max(0, (feedback?.x ?? this.#footerContentRight) - titleX - 2);
    let footerLabel = this.#fit(statusBar.context, labelWidth);
    for (const command of statusBar.hint.split(' · ').filter(Boolean)) {
      const next = [footerLabel, command].filter(Boolean).join(' · ');
      if (this.#width(next) > labelWidth) break;
      footerLabel = next;
    }
    this.#line(
      buffer,
      ` ${footerLabel}`,
      titleX,
      footer,
      this.colors.accent,
      this.colors.chrome,
      labelWidth + 1
    );
    for (const action of this.panelFooterControls.filter((control) => control.y === footer))
      this.#line(
        buffer,
        action.label,
        action.x,
        action.y,
        this.panel?.busy ? this.colors.muted : this.colors.accent,
        this.colors.chrome,
        action.width
      );
    if (feedback) {
      this.#line(
        buffer,
        feedback.message,
        feedback.x,
        footer,
        this.#noticeColor(feedback.notice.kind)
      );
      if (feedback.action)
        this.#line(buffer, feedback.action.label, feedback.action.x, footer, this.colors.accent);
    }
    for (const control of this.viewStatusControls) {
      this.#line(
        buffer,
        control.text,
        control.x,
        control.y,
        control.tone === 'normal' ? this.colors.foreground : this.colors.muted,
        this.colors.chrome,
        control.width
      );
      if (control.badge)
        this.#line(
          buffer,
          control.badge.text,
          control.x + control.badge.offset,
          control.y,
          this.colors.danger,
          this.colors.chrome,
          control.width - control.badge.offset,
          createTextAttributes({ bold: true })
        );
    }
    if (this.panel) this.#renderPanel(buffer, this.panel);
    this.contextMenu?.render(buffer, (text, x, y, fg, bg, width) =>
      this.#line(buffer, text, x, y, fg, bg, width)
    );
    const activeCursor = inspectorCursor ?? (canvasTargetVisible && model.inserting ? cursorPoint : null);
    if (!activeCursor) {
      this.renderer.setCursorPosition(0, 0, false);
      return;
    }
    const backing = inspectorCursor?.background ?? cursorBackground;
    const background = backing.intent === 'rgb' || appearance.artifactPalette ? rgbHex(backing) : undefined;
    const color = background && resolveContrastingColor(
      appearance.canvasTheme?.indicator ?? rgbHex(appearance.colors.foreground), background, 3
    );
    if (color !== this.#cursorColor) {
      this.renderer.setCursorColor(color ? RGBA.fromHex(color) : RGBA.defaultForeground());
      this.#cursorColor = color;
    }
    this.renderer.setCursorPosition(activeCursor.x + 1, activeCursor.y + 1, true);
  }

  get footerNotice(): TerminalNotice | undefined {
    if (this.closing) return undefined;
    const current = this.feedback.current;
    if (current)
      return current === this.panel?.notice ||
        (current.key !== undefined && current.key === this.panel?.notice?.key)
        ? undefined
        : current;
    return this.model.getSnapshot().drawingError
      ? { text: this.t('Area too large'), kind: 'warning' }
      : this.minimapOpen && !this.minimapFrame
        ? {
            text: this.t('No map'),
            kind: 'warning',
            detail: this.messages.minimapSmall,
          }
        : this.widthFallbacks
          ? { text: this.t('Check glyph display'), kind: 'warning', detail: this.messages.width }
          : undefined;
  }

  get statusBar() {
    const notice = this.footerNotice;
    let context = '',
      hint = '';
    if (this.closing) context = this.messages.closing;
    else if (this.panel) {
      context = this.panel.title;
      hint = [
        ...this.panelFooterControls
          .filter((control) => control.y === this.footerBounds.y)
          .map((action) => action.label),
        this.panel.hint,
      ]
        .filter(Boolean)
        .join(' · ');
    } else if (this.contextMenu?.isOpen) {
      context = this.t('Context menu');
      hint = this.t('Enter run · Esc close');
    } else if (this.focusedDockControl) {
      hint = this
        .t`${this.shortcuts['dock-next'].label} switch · ${this.shortcuts['dock-activate'].label} choose`;
    } else context = this.placement?.label ?? '';
    return { context, hint, status: notice ? noticeText(notice) : undefined };
  }

  #fit(text: string, width: number) {
    if (width <= 0) return '';
    const clean = text.replace(/\p{Cc}/gu, ' ');
    if (this.#width(clean) <= width) return clean;
    let fitted = '',
      used = 0;
    for (const { segment } of iterateGraphemes(clean)) {
      const size = this.#width(segment);
      if (used + size > width - 1) break;
      fitted += segment;
      used += size;
    }
    return fitted + '…';
  }

  #noticeColor(kind: TerminalNotice['kind']) {
    if (kind === 'error') return this.colors.danger;
    if (kind === 'warning') return this.colors.warning;
    return kind === 'success' || kind === 'progress' ? this.colors.muted : this.colors.foreground;
  }

  get feedbackControl() {
    const notice = this.footerNotice;
    if (!notice) return null;
    const dock = this.dockControls;
    const left = dock.length ? dock.at(-1)!.x + dock.at(-1)!.width + 2 : 1;
    const right = this.#footerContentRight;
    const available = Math.max(0, right - left - 1);
    if (!available) return null;
    const label =
      this.onFeedbackAction && (notice.action || noticeDetail(notice))
        ? noticeAction(notice) || this.t('Details')
        : '';
    const actionWidth = label && this.#width(label) + 2 < available ? this.#width(label) : 0;
    const message = this.#fit(noticeText(notice), available - (actionWidth ? actionWidth + 1 : 0));
    const width = this.#width(message) + (actionWidth ? actionWidth + 1 : 0);
    const x = right - width - 1,
      y = this.footerBounds.y;
    return {
      notice,
      message,
      x,
      y,
      width,
      height: 1,
      action: actionWidth
        ? { label, x: right - actionWidth - 1, y, width: actionWidth, height: 1 }
        : null,
    };
  }

  #renderPanel(buffer: OptimizedBuffer, panel: TerminalPanel) {
    if (panel.underlay) this.#renderPanel(buffer, panel.underlay);
    const layout = this.#layoutPanel(panel);
    if (layout.height < (panel.underlay ? 4 : panel.dialog ? 8 : 4) || layout.width < 20) {
      const top = panel.dialog ? CANVAS_TOP : 0;
      buffer.fillRect(
        0,
        top,
        this.width,
        Math.max(0, this.footerBounds.y - top),
        this.colors.chrome
      );
      this.#line(
        buffer,
        'Enlarge terminal to use panel · Esc returns',
        0,
        top,
        this.colors.foreground,
        this.colors.chrome
      );
    } else {
      buffer.fillRect(layout.x, layout.y, layout.width, layout.height, this.colors.chrome);
      if (panel.dialog) {
        this.#line(
          buffer,
          '┌' + '─'.repeat(layout.width - 2) + '┐',
          layout.x,
          layout.y,
          this.colors.muted
        );
        this.#line(
          buffer,
          '└' + '─'.repeat(layout.width - 2) + '┘',
          layout.x,
          layout.y + layout.height - 1,
          this.colors.muted
        );
        for (let y = layout.y + 1; y < layout.y + layout.height - 1; y++) {
          this.#line(buffer, '│', layout.x, y, this.colors.muted);
          this.#line(buffer, '│', layout.x + layout.width - 1, y, this.colors.muted);
        }
        for (const tab of this.#panelTabs(panel))
          this.#line(
            buffer,
            tab.label,
            tab.x,
            tab.y,
            tab.index === panel.selectedTab
              ? this.colors.selectionForeground
              : this.colors.foreground,
            tab.index === panel.selectedTab ? this.colors.selection : this.colors.chrome,
            tab.width,
            createTextAttributes({ bold: tab.index === panel.selectedTab })
          );
      }
      this.#line(
        buffer,
        panel.dialog ? ` ${panel.title} ` : panel.title,
        panel.dialog ? layout.bodyX - 1 : layout.x + 1,
        layout.y,
        this.colors.foreground,
        this.colors.chrome,
        layout.width - 5,
        createTextAttributes({ bold: true })
      );
      if (panel.input !== undefined && layout.inputY !== undefined)
        this.#line(
          buffer,
          `> ${panel.input}▏`,
          panel.dialog ? layout.bodyX - 2 : layout.x + 1,
          layout.inputY,
          this.colors.foreground,
          this.colors.chrome,
          layout.width - 2
        );
      const area = panel.scrollArea;
      const start = area
        ? Math.max(0, Math.min(area.scrollTop, area.lines.length - layout.rows))
        : Math.max(0, panel.selected - layout.rows + 1);
      if (!area && !panel.items.length && panel.emptyMessage)
        this.#line(
          buffer,
          panel.emptyMessage,
          layout.bodyX,
          layout.itemsY,
          this.colors.muted,
          this.colors.chrome,
          layout.bodyWidth
        );
      const valueGap = 4;
      const labelWidth = panel.itemValues
        ? panel.items.reduce((width, item, index) => panel.itemValues?.[index] === undefined
          ? width : Math.max(width, Math.min(this.#width(item), Math.floor(layout.bodyWidth * 0.6))), 0)
        : 0;
      const valueX = layout.bodyX + labelWidth + valueGap;
      for (let row = 0; row < layout.rows; row++) {
        const index = start + row,
          item = area ? area.lines[index] : panel.items[index];
        if (item === undefined) break;
        if (area) {
          this.#line(
            buffer,
            item,
            layout.bodyX,
            layout.itemsY + row,
            this.colors.foreground,
            this.colors.chrome,
            layout.bodyWidth
          );
          continue;
        }
        const hint = panel.itemHints?.[index];
        const hintWidth = hint
          ? Math.min(this.#width(hint), Math.floor((layout.width - 6) / 2))
          : 0;
        const selected = panel.dialog && index === panel.selected;
        if (panel.dialog && index === panel.selected)
          buffer.fillRect(
            layout.x + 1,
            layout.itemsY + row,
            layout.width - 2,
            1,
            this.colors.selection
          );
        const color = selected ? this.colors.selectionForeground : index === panel.activeItem
          ? this.colors.accent : this.colors.foreground;
        const background = selected ? this.colors.selection : this.colors.chrome;
        const attributes = createTextAttributes({
          inverse: !panel.dialog && index === panel.selected,
          bold: index === panel.activeItem,
        });
        const value = panel.itemValues?.[index];
        this.#line(
          buffer,
          `${index === panel.selected ? '›' : ' '} ${value === undefined ? item : this.#fit(item, labelWidth)}`,
          panel.dialog ? layout.bodyX - 2 : layout.x + 1,
          layout.itemsY + row,
          color,
          background,
          (panel.dialog ? layout.bodyWidth + 2 : layout.width - 2) - (hintWidth ? hintWidth + 2 : 0),
          attributes
        );
        if (value !== undefined)
          this.#line(buffer, this.#fit(value, layout.bodyWidth - labelWidth - valueGap), valueX,
            layout.itemsY + row, color, background, layout.bodyWidth - labelWidth - valueGap, attributes);
        if (hintWidth)
          this.#line(
            buffer,
            this.#fit(hint!, hintWidth),
            layout.x + layout.width - 2 - hintWidth,
            layout.itemsY + row,
            selected ? this.colors.selectionForeground : this.colors.muted,
            selected ? this.colors.selection : this.colors.chrome,
            hintWidth
          );
      }
      if (area && area.lines.length > layout.rows && layout.rows > 0) {
        const size = Math.max(1, Math.floor((layout.rows * layout.rows) / area.lines.length));
        const thumb = Math.round(
          (start / (area.lines.length - layout.rows)) * (layout.rows - size)
        );
        for (let row = 0; row < layout.rows; row++)
          this.#line(
            buffer,
            row >= thumb && row < thumb + size ? '┃' : '│',
            layout.x + layout.width - 2,
            layout.itemsY + row,
            this.colors.muted
          );
      }
      if (this.panel === panel) {
        if (area) area.onRendered?.(start, Math.min(area.lines.length, start + layout.rows));
        else panel.onItemsRendered?.(start, Math.min(panel.items.length, start + layout.rows));
      }
      if (panel.preview && layout.previewRows) {
        const { rows, offset, background, resolveForeground } = panel.preview;
        const y = layout.itemsY + layout.rows;
        const x = layout.bodyX;
        const width = layout.bodyWidth;
        const bg = background ? RGBA.fromHex(background) : this.colors.chrome;
        const first = Math.min(offset, Math.max(0, panel.preview.height - layout.previewRows));
        const left = Math.min(panel.preview.left, Math.max(0, panel.preview.width - width));
        buffer.fillRect(x, y, width, layout.previewRows, bg);
        for (const row of rows) {
          if (row.y < first || row.y >= first + layout.previewRows) continue;
          for (const span of row.spans) {
            if (span.x >= left + width || span.x + span.width <= left) continue;
            let column = span.x - left;
            let start = 0;
            if (column < 0)
              for (const { segment, index } of iterateGraphemes(span.text)) {
                if (column >= 0) break;
                column += getGraphemeCellWidth(segment);
                start = index + segment.length;
              }
            this.#line(
              buffer,
              span.text.slice(start),
              x + column,
              y + row.y - first,
              (span.foregroundRef ? resolveForeground?.(span.foregroundRef) : undefined) ??
                (span.color ? RGBA.fromHex(span.color) : this.colors.foreground),
              span.bgColor ? RGBA.fromHex(span.bgColor) : bg,
              width - column,
              createTextAttributes({ ...span.attrs, strikethrough: span.attrs?.strike })
            );
          }
        }
      }
      for (const [index, note] of layout.notes.entries())
        this.#line(
          buffer,
          note,
          layout.bodyX,
          layout.itemsY + layout.rows + layout.previewRows + index,
          panel.error ? this.#noticeColor('error') : this.colors.muted,
          this.colors.chrome,
          layout.bodyWidth
        );
      if (panel.dialog && panel.actionPlacement === 'dialog-footer') {
        const actions = this.#panelFooterControls(panel);
        for (const action of actions)
          this.#line(
            buffer,
            action.label,
            action.x,
            action.y,
            this.colors.selectionForeground,
            this.colors.selection,
            action.width,
            createTextAttributes({ bold: true })
          );
        if (panel.footerStatus) {
          const left = layout.bodyX;
          const right = Math.min(
            layout.x + layout.width - 2,
            ...actions.map((action) => action.x - 1)
          );
          this.#line(
            buffer,
            this.#fit(panel.footerStatus, right - left),
            left,
            layout.y + layout.height - 2,
            this.colors.muted,
            this.colors.chrome,
            Math.max(0, right - left)
          );
        }
      }
    }
  }

  #panelNotes(width: number, panel = this.panel) {
    const text = panel?.error || panel?.status;
    if (!text || width <= 0) return [];
    const lines: string[] = [];
    let line = '';
    for (const { segment } of iterateGraphemes(text)) {
      if (segment === '\n' || this.#width(line + segment) > width) {
        lines.push(line);
        line = '';
        if (lines.length === 2) break;
      }
      if (segment !== '\n') line += segment;
    }
    if (lines.length < 2 && line) lines.push(line);
    else if (lines.length === 2) lines[1] = this.#fit(lines[1] + '…', width);
    return lines;
  }

  scrollPanelContent(delta: number) {
    const area = this.panel?.scrollArea;
    if (!area) return false;
    area.scrollTop = Math.max(
      0,
      Math.min(area.lines.length - this.panelLayout.rows, area.scrollTop + delta)
    );
    this.requestRender();
    return true;
  }

  get helpLines() {
    return helpLines(
      this.shortcuts,
      this.inputPolicy,
      this.renderer.capabilities?.hyperlinks,
      this.settings.values.panStep,
      this.t
    );
  }

  get panelTabControls() {
    return this.#panelTabs(this.panel);
  }

  #panelTabs(panel: TerminalPanel | null) {
    const layout = this.#layoutPanel(panel);
    const leftX = panel?.dialog ? layout.bodyX - 1 : layout.x + 2;
    let x = leftX;
    const names = panel?.tabs ?? [];
    const trailing = panel?.trailingTab;
    const rightLabel =
      trailing !== undefined && names[trailing] !== undefined ? ` ${names[trailing]} ` : undefined;
    const rightX = rightLabel
      ? layout.x + layout.width - 2 - this.#width(rightLabel)
      : layout.x + layout.width;
    const leftTabs = names.flatMap((name, index) => {
      if (index === trailing) return [];
      const label = ` ${name} `,
        width = this.#width(label);
      const control = { index, label, x, y: layout.tabsY, width, height: 1 };
      x += width + 1;
      return x <= (rightLabel ? rightX : layout.x + layout.width) ? [control] : [];
    });
    const selected = panel?.selectedTab;
    if (
      rightLabel &&
      selected !== undefined &&
      selected !== trailing &&
      !leftTabs.some((tab) => tab.index === selected) &&
      names[selected]
    ) {
      const label = ` ${names[selected]} `,
        width = this.#width(label);
      if (leftX + width < rightX)
        leftTabs.splice(0, leftTabs.length, {
          index: selected,
          label,
          x: leftX,
          y: layout.tabsY,
          width,
          height: 1,
        });
    }
    return [
      ...leftTabs,
      ...(rightLabel && rightX >= layout.x + 2
        ? [
            {
              index: trailing!,
              label: rightLabel,
              x: rightX,
              y: layout.tabsY,
              width: this.#width(rightLabel),
              height: 1,
            },
          ]
        : []),
    ];
  }

  get panelFooterControls() {
    return this.#panelFooterControls(this.panel);
  }

  #panelFooterControls(panel: TerminalPanel | null) {
    if (panel?.dialog && panel.actionPlacement === 'dialog-footer') {
      const layout = this.#layoutPanel(panel);
      if (layout.width < 20 || layout.height < (panel.underlay ? 4 : 8)) return [];
      let remaining = layout.width - 4;
      const actions = (panel.actions ?? []).flatMap((action) => {
        const label = `[ ${action.label} ]`,
          width = this.#width(label);
        if (width > remaining) return [];
        remaining -= width + 1;
        return [{ ...action, label, width }];
      });
      const width =
        actions.reduce((sum, action) => sum + action.width, 0) + Math.max(0, actions.length - 1);
      let x = layout.x + layout.width - 2 - width;
      return actions.map((action) => {
        const control = { ...action, x, y: layout.y + layout.height - 2, height: 1 };
        x += action.width + 1;
        return control;
      });
    }
    let x = 1;
    if (panel?.title) x += this.#width(panel.title) + 3;
    return (panel?.actions ?? []).flatMap((action) => {
      const width = this.#width(action.label);
      if (x + width > (this.feedbackControl?.x ?? this.#footerContentRight)) return [];
      const control = { ...action, x, y: this.footerBounds.y, width, height: 1 };
      x += width + 3;
      return [control];
    });
  }

  get panelLayout() {
    return this.#layoutPanel(this.panel);
  }

  #layoutPanel(panel: TerminalPanel | null) {
    if (panel?.dialog) {
      const width = Math.min(
        panel.underlay
          ? Math.min(
              48,
              Math.max(
                20,
                this.#width(panel.title) + 7,
                ...panel.items.map((item) => this.#width(item) + 6)
              )
            )
          : 76,
        Math.max(0, this.width - (panel.underlay ? 8 : 4))
      );
      const height = Math.min(
        panel.underlay ? 4 : 16,
        Math.max(0, this.height - (panel.underlay ? 6 : 4))
      );
      const x = Math.floor((this.width - width) / 2);
      const y = CANVAS_TOP + Math.floor((this.canvasBounds.height - height) / 2);
      const tabsY = y + 1;
      const tabRows = panel.tabs?.length ? 1 : 0;
      const inputY = panel.input === undefined ? undefined : tabsY + tabRows;
      const itemsY = Math.max(y + (panel.underlay ? 1 : 3), inputY === undefined ? tabsY + tabRows : inputY + 1);
      const bodyX = x + 3;
      const bodyWidth = width - 5;
      const notes = this.#panelNotes(bodyWidth, panel);
      const footerRows = panel.actionPlacement === 'dialog-footer'
        ? panel.actions?.length ? 2 : panel.footerStatus ? 1 : 0
        : 0;
      const available = Math.max(0, y + height - 1 - itemsY - notes.length - footerRows);
      const previewRows = panel.preview
        ? Math.min(panel.preview.height, Math.max(0, available - 3))
        : 0;
      return {
        x,
        y,
        width,
        height,
        tabsY,
        inputY,
        itemsY,
        bodyX,
        bodyWidth,
        notes,
        rows: available - previewRows,
        previewRows,
      };
    }
    const y = 0,
      height = Math.max(0, this.footerBounds.y);
    const itemsY = y + (panel?.input === undefined ? 1 : 2);
    const notes = this.#panelNotes(this.width - 4, panel);
    return {
      x: 0,
      y,
      width: this.width,
      height,
      tabsY: y + 1,
      inputY: panel?.input === undefined ? undefined : y + 1,
      itemsY,
      bodyX: 2,
      bodyWidth: this.width - 4,
      notes,
      rows: Math.max(0, y + height - itemsY - notes.length),
      previewRows: 0,
    };
  }

  #edgeEnabled() {
    return (
      !!this.#pointer &&
      this.renderer.useMouse &&
      this.hasDocument &&
      !this.closing &&
      !this.panel &&
      !this.help &&
      !this.contextMenu?.isOpen &&
      !this.placement &&
      !this.#minimapDrag &&
      canEdgeScroll(this.model.gestureState)
    );
  }

  #pointerCell(screen: Point, clamp: boolean): Point {
    const bounds = this.canvasBounds;
    const x = screen.x - this.screenX - bounds.x,
      y = screen.y - this.screenY - bounds.y;
    return {
      x: this.model.viewport.x + (clamp ? Math.max(0, Math.min(bounds.width - 1, x)) : x),
      y: this.model.viewport.y + (clamp ? Math.max(0, Math.min(bounds.height - 1, y)) : y),
    };
  }

  #panOnEdge(x: number, y: number) {
    if (!this.#edgeEnabled() || !this.#pointer) {
      this.#edgeScroll.stop();
      return;
    }
    try {
      const next = { x: this.model.viewport.x + x, y: this.model.viewport.y + y };
      const point = this.#pointerCell(this.#pointer, true);
      if (![next.x, next.y, point.x + x, point.y + y].every(Number.isSafeInteger))
        throw new RangeError(this.t('Canvas coordinate limit reached.'));
      const screen = this.#pointer;
      this.model.editor.transact(() => {
        this.model.pan(x, y);
        this.model.pointer({
          phase: 'move',
          screen,
          cell: this.#pointerCell(screen, true),
          delta: { x: 0, y: 0 },
        });
      });
      this.requestRender();
    } catch (error) {
      this.cancelGesture();
      if (!(error instanceof RangeError)) throw error;
      this.feedback.show(() => this.t('Canvas limit'), 'warning', error.message);
    }
  }

  #updateEdgeScroll() {
    if (!this.#edgeEnabled() || !this.#pointer) {
      this.#edgeScroll.stop();
      return;
    }
    this.#edgeScroll.update({
      clientPoint: { x: this.#pointer.x + 0.5, y: this.#pointer.y + 0.5 },
      getBounds: () => {
        const bounds = this.canvasBounds;
        return {
          left: this.screenX + bounds.x,
          top: this.screenY + bounds.y,
          width: bounds.width,
          height: bounds.height,
        };
      },
      isEnabled: () => {
        const enabled = this.#edgeEnabled();
        if (!enabled && this.#pointer) this.cancelGesture();
        return enabled;
      },
      onCameraMove: () => {},
    });
  }

  mouse(event: MouseEvent) {
    if (event.type === 'down') this.activityEffects?.finishMutations();
    if (this.#pointer && (event.type === 'move' || event.type === 'out')) this.cancelGesture();
    const dismiss =
      this.panel &&
      event.type === 'down' &&
      event.button === 0 &&
      !cellRectContainsPoint(this.panelLayout, {
        x: event.x - this.screenX,
        y: event.y - this.screenY,
      }) &&
      !this.panelFooterControls.some((control) =>
        cellRectContainsPoint(control, { x: event.x - this.screenX, y: event.y - this.screenY })
      );
    if (!this.input.admit('pointer', dismiss ? 'dismiss' : undefined)) return;
    const feedback = this.feedbackControl;
    if (
      event.type === 'down' &&
      event.button === 0 &&
      feedback?.action &&
      cellRectContainsPoint(feedback.action, {
        x: event.x - this.screenX,
        y: event.y - this.screenY,
      })
    ) {
      this.onFeedbackAction?.(feedback.notice);
      return;
    }
    if (event.type === 'down') this.clearDockFocus();
    if (event.type === 'down' && event.button === 0) {
      const point = { x: event.x - this.screenX, y: event.y - this.screenY };
      const entry = this.viewStatusControls.find((control) =>
        cellRectContainsPoint(control, point)
      );
      if (entry) {
        entry.onPick?.();
        this.requestRender();
        return;
      }
    }
    this.contextMenu?.validate();
    if (this.contextMenu?.isOpen) {
      this.contextMenu.mouse(event);
      return;
    }
    if (this.panel) {
      if (event.type === 'scroll' && event.scroll) {
        const layout = this.panelLayout;
        if (
          layout.width >= 20 &&
          layout.height >= (this.panel.underlay ? 4 : this.panel.dialog ? 8 : 4) &&
          cellRectContainsPoint(layout, { x: event.x - this.screenX, y: event.y - this.screenY }) &&
          (event.scroll.direction === 'up' || event.scroll.direction === 'down')
        ) {
          const delta =
            Math.max(1, Math.abs(event.scroll.delta)) * (event.scroll.direction === 'up' ? -1 : 1);
          if (this.panel.scrollArea) this.scrollPanelContent(delta);
          else {
            this.panel.selected = Math.max(
              0,
              Math.min(this.panel.items.length - 1, this.panel.selected + delta)
            );
            this.panel.onSelectionChange?.();
          }
          this.requestRender();
        }
        return;
      }
      if (event.type === 'down' && event.button === 0) {
        const layout = this.panelLayout,
          localY = event.y - this.screenY;
        const point = { x: event.x - this.screenX, y: localY };
        const action = this.panelFooterControls.find((control) =>
          cellRectContainsPoint(control, point)
        );
        if (action) {
          action.onPick();
          this.requestRender();
          return;
        }
        if (this.panel.dialog) {
          if (!cellRectContainsPoint(layout, point)) {
            this.panel.onClose?.();
            return;
          }
          if (layout.width < 20 || layout.height < (this.panel.underlay ? 4 : 8)) return;
          const tab = this.panelTabControls.find((control) =>
            cellRectContainsPoint(control, point)
          );
          if (tab) {
            this.panel.onTab?.(tab.index);
            return;
          }
          if (point.x <= layout.x || point.x >= layout.x + layout.width - 1) return;
        }
        if (this.panel.scrollArea) return;
        const start = Math.max(0, this.panel.selected - layout.rows + 1);
        const index = start + localY - layout.itemsY;
        if (
          localY >= layout.itemsY &&
          localY < layout.itemsY + layout.rows &&
          index < this.panel.items.length
        ) {
          this.panel.selected = index;
          this.panel.onPick?.(index);
          this.requestRender();
        }
      }
      return;
    }
    if (!this.#pointer && !this.#minimapDrag && event.type === 'down' && event.button === 0) {
      const badge = this.activityBadgeControls.find((control) =>
        cellRectContainsPoint(control, { x: event.x - this.screenX, y: event.y - this.screenY })
      );
      if (badge) {
        this.activityEffects?.locate(badge.id);
        return;
      }
    }
    if (!this.#pointer && !this.#minimapDrag && (this.inspector?.mouse(event) || this.shape.mouse(event))) return;
    if (event.type === 'down' && event.button === 0 && !this.#pointer && !this.#minimapDrag) {
      const point = { x: event.x - this.screenX, y: event.y - this.screenY };
      const control = this.chromeControls.find((control) => cellRectContainsPoint(control, point));
      if (control) {
        this.activateDock(control.id);
        return;
      }
    }
    if (!this.hasDocument) return;
    if (this.placement) {
      const local = { x: event.x - this.screenX, y: event.y - this.screenY - CANVAS_TOP };
      if (
        local.x >= 0 &&
        local.y >= 0 &&
        local.x < this.model.viewport.width &&
        local.y < this.model.viewport.height &&
        ['down', 'move', 'drag'].includes(event.type)
      ) {
        this.placement.at = {
          x: this.model.viewport.x + local.x,
          y: this.model.viewport.y + local.y,
        };
        this.requestRender();
      }
      return;
    }
    if (this.#minimapMouse(event)) {
      this.requestRender();
      return;
    }
    const screen = { x: event.x, y: event.y };
    const local = { x: event.x - this.screenX, y: event.y - this.screenY - CANVAS_TOP };
    const clamp =
      canEdgeScroll(this.model.gestureState) || this.model.gestureState.type === 'rangeMovePending';
    const cell = this.#pointerCell(screen, clamp);
    const inside =
      local.x >= 0 &&
      local.y >= 0 &&
      local.x < this.model.viewport.width &&
      local.y < this.model.viewport.height;
    if (event.type === 'down' && event.button === 2 && inside) {
      this.contextMenu?.open(cell, { x: local.x, y: local.y + CANVAS_TOP });
      return;
    }
    try {
      if (event.type === 'down' && event.button === 0 && inside) {
        const modifiers = this.inputModifiers.resolveMouse(event.modifiers, this.inputPolicy);
        this.#pointer = screen;
        this.model.pointer({
          phase: 'down',
          screen,
          cell,
          shift: modifiers.shift || (this.model.currentTool === 'select' && modifiers.alt),
          append: modifiers.ctrl,
          button: 0,
        });
        this.#updateEdgeScroll();
      } else if (event.type === 'drag' && this.#pointer) {
        const delta = { x: screen.x - this.#pointer.x, y: screen.y - this.#pointer.y };
        this.#pointer = screen;
        this.model.pointer({ phase: 'move', screen, cell, delta });
        this.#updateEdgeScroll();
      } else if (
        (event.type === 'up' || event.type === 'drag-end') &&
        event.button === 0 &&
        this.#pointer
      ) {
        this.#edgeScroll.stop();
        this.model.pointer({ phase: 'up', screen, cell });
        this.#pointer = null;
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      this.cancelGesture();
      this.feedback.show(() => this.t('Canvas limit'), 'warning', error.message);
    }
    this.requestRender();
  }

  protected override destroySelf() {
    this.input.dispose();
    this.feedback.dispose();
    this.inspector?.close();
    this.#edgeScroll.dispose();
    this.#detachInteraction();
    this.#detachSettings();
    if (this.#pointer || this.#minimapDrag) this.model.cancelInteraction();
    this.#detachAppearanceHost();
    this.#detachAppearance();
    if (this.#ownsAppearance) this.appearance.dispose();
    this.#links.destroy();
    this.#measureView.destroy();
    this.#measurer.destroy();
  }
}
