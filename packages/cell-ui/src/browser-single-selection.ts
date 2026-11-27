import { createSelection, definePrimitive, type SlotFactory } from "@ui-sdk/core";
import { usePrimitive } from "@ui-sdk/react/primitive";
import { useSyncExternalStore } from "react";

type SelectionOptions = {
  defaultSelectedId?: string;
  order: () => string[];
  selectable: (id: string) => boolean;
};

type SelectionState = { keys: string[] };
type SelectionApi = { choose: (id: string) => void };

const selectionSlots = (slot: SlotFactory<SelectionState, SelectionApi>) => ({ root: slot({}) });

const singleSelection = definePrimitive<
  SelectionOptions, SelectionState, SelectionApi, ReturnType<typeof selectionSlots>
>({
  name: "cell-single-selection",
  options: { defaultSelectedId: "string", order: "callback", selectable: "callback" },
  state: (options: SelectionOptions) => ({
    keys: options.defaultSelectedId === undefined ? [] : [options.defaultSelectedId],
  }),
  slots: selectionSlots,
  api(context) {
    const selection = createSelection(context, {
      key: "keys",
      order: () => context.options().order(),
      selectable: (id) => context.options().selectable(id),
      set(keys) {
        context.store.set({ keys });
        return true;
      },
    });
    return {
      choose: (id: string) => selection.choose(id, { reason: "item-press" }),
    };
  },
});

export function useSdkSingleSelection(
  defaultSelectedId: string | undefined,
  order: SelectionOptions["order"],
  selectable: SelectionOptions["selectable"],
) {
  const sdk = usePrimitive(singleSelection, { defaultSelectedId, order, selectable });
  const read = () => sdk.instance.get().keys[0] ?? null;
  const selectedId = useSyncExternalStore(sdk.instance.subscribe, read, read);
  return { selectedId, choose: sdk.api.choose };
}
