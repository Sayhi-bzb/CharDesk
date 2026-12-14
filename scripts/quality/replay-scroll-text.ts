import { BoxRenderable, ScrollBoxRenderable, StyledText, TextRenderable, type MouseEvent, type RenderContext } from '@opentui/core';

type ScrollTextPainter = (start: number, end: number, width: number) => {
  offset: number; width?: number; content: StyledText | string;
};

export class ReplayScrollText {
  readonly #extent: BoxRenderable;
  readonly #text: TextRenderable;
  #size = 0;
  #paint: ScrollTextPainter | undefined;
  #pick: ((offset: number) => void) | undefined;
  #frame = '';

  constructor(ctx: RenderContext, readonly box: ScrollBoxRenderable, readonly axis: 'vertical' | 'horizontal') {
    const vertical = axis === 'vertical';
    this.#extent = new BoxRenderable(ctx, {
      width: vertical ? '100%' : 0, height: vertical ? 0 : 1, flexShrink: 0,
    });
    this.#text = new TextRenderable(ctx, {
      position: 'absolute', left: 0, top: 0, width: vertical ? '100%' : 0, height: vertical ? undefined : 1,
      wrapMode: 'none', truncate: true,
      onMouseDown: (event: MouseEvent) => {
        if (event.button !== 0) return;
        this.#pick?.(vertical ? box.scrollTop + event.y - box.viewport.screenY
          : box.scrollLeft + event.x - box.viewport.screenX);
      },
    });
    this.#extent.add(this.#text);
    box.add(this.#extent);
    (vertical ? box.verticalScrollBar : box.horizontalScrollBar).on('change', () => this.#refresh());
    box.viewport.on('resize', () => this.#refresh());
  }

  update(size: number, paint: ScrollTextPainter, pick: (offset: number) => void) {
    if (size !== this.#size) {
      this.#size = size;
      if (this.axis === 'vertical') this.#extent.height = size;
      else this.#extent.width = size;
    }
    this.#paint = paint;
    this.#pick = pick;
    this.#frame = '';
    this.#refresh();
  }

  #refresh() {
    const { viewport } = this.box;
    const vertical = this.axis === 'vertical';
    const length = vertical ? viewport.height : viewport.width;
    const scroll = vertical ? this.box.scrollTop : this.box.scrollLeft;
    const start = Math.min(Math.max(0, this.#size - length), scroll);
    const end = Math.min(this.#size, start + length);
    const frame = `${start}|${end}|${viewport.width}|${viewport.height}`;
    if (!this.#paint || frame === this.#frame) return;
    this.#frame = frame;
    const { content, offset, width } = this.#paint(start, end, viewport.width);
    if (vertical) {
      this.#text.top = offset;
      this.#text.height = end - start;
    } else {
      this.#text.left = offset;
      this.#text.width = width ?? end - offset;
    }
    this.#text.content = content;
  }
}
