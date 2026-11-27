import { createSelection, definePrimitive } from "@ui-sdk/core";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";

type SelectionOptions = {
  defaultSelectedId?: string;
  order: () => string[];
  selectable: (id: string) => boolean;
};

const singleSelection = definePrimitive({
  name: "cell-single-selection",
  options: { defaultSelectedId: "string", order: "callback", selectable: "callback" },
  state: (options: SelectionOptions) => ({
    keys: options.defaultSelectedId === undefined ? [] : [options.defaultSelectedId],
  }),
  slots: () => ({}),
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
  const id = useId();
  const sdkRef = useRef<ReturnType<typeof singleSelection> | null>(null);
  const options = useRef({ order, selectable });
  const selected = useRef(defaultSelectedId);
  const [selectedId, setSelectedId] = useState(defaultSelectedId ?? null);

  useLayoutEffect(() => {
    options.current = { order, selectable };
  }, [order, selectable]);

  useLayoutEffect(() => {
    const sdk = singleSelection({
      id,
      defaultSelectedId: selected.current,
      order: () => options.current.order(),
      selectable: (key) => options.current.selectable(key),
    });
    sdkRef.current = sdk;
    const unsubscribe = sdk.subscribe(() => {
      selected.current = sdk.get().keys[0];
      setSelectedId(selected.current ?? null);
    });
    return () => {
      sdkRef.current = null;
      unsubscribe();
      sdk.destroy();
    };
  }, [id]);

  const choose = useCallback((key: string) => sdkRef.current?.api.choose(key), []);
  return { selectedId, choose };
}
