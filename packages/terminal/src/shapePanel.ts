import { cellRectContainsPoint } from '@chardesk/cell-core';
import { getTextCellWidth } from '@chardesk/protocol';
import type { KeyEvent, MouseEvent, OptimizedBuffer } from '@opentui/core';
import { drawingLabel } from './drawing.ts';
import type { CanvasSurface } from './surface.ts';
import { drawToolPanelBox, type ToolPanelLine } from './toolPanels.ts';

const rows = [['box', 'circle'], ['splitBox'], ['line'], ['stepline']] as const;
const tools = rows.flat();

export class TerminalShapePanel {
  #selected = 0;
  #closingKey: string | null = null;

  constructor(readonly surface: CanvasSurface) {}

  get isOpen() { return this.surface.toolPanels.has('shape'); }
  get layout() { return this.surface.toolPanelLayout('shape'); }
  get isVisible() {
    return this.isOpen && this.surface.toolPanelsVisible && this.layout.height > 0;
  }
  get #focused() { return this.surface.input.focusOwner === this; }
  get #activeToolIndex() {
    return tools.findIndex((id) => id === this.surface.model.currentTool);
  }

  blur() {
    if (this.surface.input.blurFloating(this)) this.surface.requestRender();
  }

  toggle() {
    const open = !this.isOpen;
    this.surface.setToolPanelOpen('shape', open);
    if (!open) {
      this.blur();
      if (this.#activeToolIndex >= 0) this.surface.setTool('edit');
      return;
    }
    this.surface.cancelGesture();
    this.surface.inspector?.blur();
    this.#selected = Math.max(0, this.#activeToolIndex);
    if (this.isVisible) this.surface.input.focusFloating(this);
  }

  #choose(index: number) {
    this.#selected = index;
    if (index === this.#activeToolIndex) this.surface.setTool('edit');
    else this.surface.model.setTool(tools[index]!);
    this.blur();
    this.surface.requestRender();
  }

  get controls() {
    const layout = this.layout;
    if (layout.compact) {
      const id = tools[this.#selected]!;
      return [{ ...layout, id, index: this.#selected, label: `[${this.surface.t(drawingLabel(id))}]` }];
    }
    return rows.flatMap((row, y) => {
      let x = layout.x + 1;
      return row.map((id) => {
        const label = `[${this.surface.t(drawingLabel(id))}]`;
        const control = { id, index: tools.indexOf(id), label, x, y: layout.y + y + 1,
          width: getTextCellWidth(label), height: 1 };
        x += control.width + 1;
        return control;
      });
    });
  }

  contains(point: { x: number; y: number }) {
    return this.isVisible && cellRectContainsPoint(this.layout, point);
  }

  mouse(event: MouseEvent) {
    const point = { x: event.x - this.surface.screenX, y: event.y - this.surface.screenY };
    if (!this.contains(point)) {
      if (event.type === 'down') this.blur();
      return false;
    }
    if (event.type === 'down' && event.button === 0) {
      this.surface.clearDockFocus();
      const control = this.controls.find((item) => cellRectContainsPoint(item, point));
      if (control) this.#choose(control.index);
      else {
        this.surface.input.focusFloating(this);
        this.surface.requestRender();
      }
    }
    return true;
  }

  key(event: KeyEvent) {
    if (event.eventType === 'repeat' && event.name === this.#closingKey) return true;
    this.#closingKey = null;
    if (!this.#focused) return false;
    if (!this.isVisible || event.ctrl || event.meta || event.super || event.option || event.name === 'tab') {
      this.blur();
      return false;
    }
    if (event.name === 'escape') {
      this.blur();
      this.#closingKey = event.name;
      return true;
    }
    if (['left', 'right', 'up', 'down'].includes(event.name)) {
      const step = event.name === 'left' || event.name === 'up' ? -1 : 1;
      const layout = this.layout;
      if (!layout.compact && (event.name === 'up' || event.name === 'down')) {
        const controls = this.controls;
        const current = controls[this.#selected]!;
        const row = (current.y - layout.y - 1 + rows.length + step) % rows.length;
        const next = controls.filter(({ y }) => y === layout.y + row + 1);
        this.#selected = next.reduce((closest, control) =>
          Math.abs(control.x - current.x) < Math.abs(closest.x - current.x) ? control : closest
        ).index;
      } else {
        this.#selected = (this.#selected + tools.length + step) % tools.length;
      }
      this.surface.requestRender();
      return true;
    }
    if (['enter', 'return', 'space'].includes(event.name)) {
      if (event.eventType !== 'repeat') this.#choose(this.#selected);
      this.#closingKey = event.name;
      return true;
    }
    this.blur();
    return false;
  }

  render(buffer: OptimizedBuffer, line: ToolPanelLine) {
    if (!this.isVisible) return;
    const layout = this.layout;
    const colors = this.surface.colors;
    const activeTool = this.#activeToolIndex;
    if (layout.compact) buffer.fillRect(layout.x, layout.y, layout.width, layout.height, colors.chrome);
    else drawToolPanelBox(buffer, line, layout, this.surface.t('Shape'), colors);
    for (const control of this.controls) {
      const focused = this.#focused && control.index === this.#selected;
      const active = control.index === activeTool;
      line(control.label, control.x, control.y, focused ? colors.selectionForeground :
        active ? colors.accent : colors.foreground, focused ? colors.selection : colors.chrome,
        Math.min(control.width, layout.x + layout.width - control.x));
    }
  }
}
