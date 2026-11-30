import { createReorder, definePrimitive, type ReorderDraft } from "@ui-sdk/core";

const cellOrder = definePrimitive({
  name: "gallery-order",
  options: { order: "list" },
  state: ({ order }: { order: string[] }) => ({ order, draft: null as ReorderDraft | null }),
  api: (context) => createReorder(context, {
    slot: "item",
    key: "order",
    draft: "draft",
    set(order) {
      context.store.set({ order });
      return true;
    },
    message: () => "",
  }),
  slots: () => ({}),
});

export function reorderGalleryItemsWithSdk<T extends Readonly<{ id: string }>>(
  items: readonly T[], sourceId: string, toIndex: number,
): readonly T[] {
  const fromIndex = items.findIndex((item) => item.id === sourceId);
  if (fromIndex < 0 || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= items.length
    || fromIndex === toIndex) return items;

  const order = Array.from({ length: items.length }, (_, index) => String(index));
  const instance = cellOrder({ id: "gallery-order", order });
  try {
    if (!instance.api.move(String(fromIndex), toIndex)) return items;
    return instance.get().order.map((key) => items[Number(key)]!);
  } finally {
    instance.destroy();
  }
}
