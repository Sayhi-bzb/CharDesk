import { createChange, createCommit, definePrimitive, type ChangeDetails, type CommitDetails } from "@ui-sdk/core";
import type { WidgetCommand } from "./interaction.js";
import {
  beginCellSliderEdit,
  cancelCellSliderEdit,
  cellSliderThumbValue,
  commitCellSliderEdit,
  normalizeCellRangeSliderValues,
  normalizeCellSliderValue,
  previewCellSliderEdit,
  resolveCellSliderRange,
  type CellSliderRange,
  type CellSliderTarget,
  type CellSliderThumbIndex,
  type CellSliderValue,
} from "./slider.js";

type SliderReason = "agent" | "drag" | "step-key";
type ThumbDetail = Readonly<{ thumb: CellSliderThumbIndex | null }>;
export type CellSliderOptions<Value extends CellSliderValue = CellSliderValue> = Readonly<{
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onValueChange?: (value: CellSliderValue, details: ChangeDetails<SliderReason> & ThumbDetail) => void;
  onValueCommit?: (value: CellSliderValue, details: CommitDetails<SliderReason> & ThumbDetail) => void;
}> & (Readonly<{ value: Value; defaultValue?: never }> | Readonly<{ defaultValue: Value; value?: never }>);

type SliderOptions = CellSliderOptions & Readonly<{ id: string }>;
type Owner = "agent" | "step-key" | number;

const normalizedValue = (value: unknown, shape: CellSliderValue, range: CellSliderRange): CellSliderValue | null => {
  if (typeof shape === "number") {
    return typeof value === "number" && Number.isFinite(value) ? normalizeCellSliderValue(value, range) : null;
  }
  return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])
    ? normalizeCellRangeSliderValues(value[0], value[1], range)
    : null;
};

const equalValue = (left: CellSliderValue, right: CellSliderValue) =>
  left === right || (typeof left !== "number" && typeof right !== "number"
    && left[0] === right[0] && left[1] === right[1]);

const reasonFor = (owner: Owner): SliderReason => typeof owner === "number" ? "drag" : owner;

export const cellSliderBehavior = definePrimitive({
  name: "slider",
  options: {
    defaultValue: "value",
    value: "value",
    min: "number",
    max: "number",
    step: "number",
    disabled: "boolean",
    onValueChange: "callback",
    onValueCommit: "callback",
  },
  state: (options: SliderOptions) => {
    const range = resolveCellSliderRange(options.min, options.max, options.step);
    const initial = options.value ?? options.defaultValue;
    const fallback = typeof initial === "number" ? range.min : [range.min, range.min] as const;
    return {
      ...range,
      disabled: options.disabled === true,
      value: normalizedValue(initial, initial, range) ?? fallback,
    };
  },
  sync: (options: SliderOptions) => {
    const range = resolveCellSliderRange(options.min, options.max, options.step);
    const value = options.value === undefined ? null : normalizedValue(options.value, options.value, range);
    return { ...range, disabled: options.disabled === true, ...(value === null ? {} : { value }) };
  },
  api: (context) => {
    const { store, options } = context;
    const sourceFor = (reason: string) => reason === "agent"
      ? "agent" : reason === "step-key" ? "keyboard" : "programmatic";
    const change = createChange(context, sourceFor);
    const commit = createCommit<SliderOptions, ReturnType<typeof store.get>>(context, sourceFor);
    let edit: ReturnType<typeof beginCellSliderEdit> = null;
    let owner: Owner | null = null;
    let lastRequested: CellSliderValue | null = null;
    let pending: Readonly<{
      source: Owner;
      thumb: CellSliderThumbIndex | null;
      accepts: (value: CellSliderValue) => boolean;
      publish: (value: CellSliderValue) => void;
    }> | null = null;

    const cancel = () => {
      const canceled = cancelCellSliderEdit(edit);
      const wasActive = canceled.canceled || pending !== null;
      edit = canceled.edit;
      owner = null;
      lastRequested = null;
      pending = null;
      return wasActive;
    };
    context.onDestroy(cancel);
    context.onDestroy(store.subscribe(() => {
      const completion = pending;
      const state = store.get();
      if (!completion || state.disabled || !completion.accepts(state.value)) return;
      pending = null;
      completion.publish(state.value);
    }));
    context.onOptions((next, synced) => {
      const current = store.get();
      const boundsChanged = synced && (synced.min !== current.min || synced.max !== current.max
        || synced.step !== current.step);
      if (next.disabled || boundsChanged
        || (synced?.value !== undefined && typeof synced.value !== typeof current.value)) cancel();
      if (boundsChanged && next.value === undefined) {
        const value = normalizedValue(current.value, next.defaultValue, resolveCellSliderRange(next.min, next.max, next.step));
        if (value !== null && !equalValue(current.value, value)) store.set({ value });
      }
    });

    const begin = (thumb: CellSliderThumbIndex, source: Owner) => {
      if (edit || store.get().disabled) return false;
      const begun = beginCellSliderEdit(store.get().value, thumb);
      if (!begun) return false;
      cancel();
      edit = begun;
      owner = source;
      return true;
    };
    const preview = (target: CellSliderTarget, source: Owner) => {
      if (!edit || owner !== source || store.get().disabled) return false;
      const before = edit;
      const current = store.get();
      const next = previewCellSliderEdit(before, current.value, target, current);
      if (!next) return false;
      if (equalValue(current.value, next.value)) {
        lastRequested = null;
        return false;
      }
      if (lastRequested !== null && equalValue(lastRequested, next.value)) return false;
      const changed = change("value", next.value, { reason: reasonFor(source), thumb: before.thumb });
      if (edit !== before || owner !== source) return false;
      if (!changed) {
        lastRequested = null;
        return false;
      }
      edit = next.edit;
      lastRequested = next.value;
      return true;
    };
    const settle = (
      requested: CellSliderValue | null,
      source: Owner,
      thumb: CellSliderThumbIndex | null,
      publish: (accepted: CellSliderValue) => void,
    ) => {
      const state = store.get();
      if (state.disabled) return;
      const accepts = (value: CellSliderValue) => requested === null
        || (thumb === null ? equalValue(requested, value)
          : cellSliderThumbValue(requested, thumb) === cellSliderThumbValue(value, thumb));
      if (options().value !== undefined && !accepts(state.value)) {
        pending = { source, thumb, accepts, publish };
      } else publish(state.value);
    };
    const finish = (source: Owner) => {
      if (!edit || owner !== source || store.get().disabled) return false;
      const completed = edit;
      const requested = lastRequested;
      cancel();
      settle(requested, source, completed.thumb, (current) => {
        const accepted = commitCellSliderEdit(completed, current).value;
        if (accepted !== null) commit("value", accepted, { reason: reasonFor(source), thumb: completed.thumb });
      });
      return true;
    };

    return {
      beginThumb(index: unknown) {
        return (index === 0 || index === 1) && begin(index, "agent");
      },
      previewThumb(value: unknown) {
        return (typeof value === "number" || value === "min" || value === "max")
          && preview(value, "agent");
      },
      commitThumb: () => finish("agent"),
      cancelThumb: () => (owner === "agent" || (pending?.source === "agent" && pending.thumb !== null))
        && cancel(),
      setValue(value: unknown) {
        if (edit || store.get().disabled) return false;
        const current = store.get();
        const requested = normalizedValue(value, current.value, current);
        if (requested === null || equalValue(current.value, requested)) return false;
        cancel();
        if (!change("value", requested, { reason: "agent", thumb: null })) return false;
        settle(requested, "agent", null, (accepted) => {
          if (equalValue(accepted, requested)) commit("value", accepted, { reason: "agent", thumb: null });
        });
        return true;
      },
      dispatch(command: WidgetCommand, thumb: CellSliderThumbIndex) {
        if (command.type !== "set-value") return false;
        const gesture = command.slider;
        if (!gesture) {
          if (!begin(thumb, "step-key")) return false;
          const changed = preview(command.value, "step-key");
          finish("step-key");
          return changed;
        }
        const { pointerId, phase } = gesture;
        if (phase === "cancel") return owner === pointerId && cancel();
        if ((phase === "begin" || phase === "tap") && !begin(thumb, pointerId)) return false;
        if (!edit || owner !== pointerId || edit.thumb !== thumb) return false;
        preview(command.value, pointerId);
        return phase === "commit" || phase === "tap" ? finish(pointerId) : true;
      },
    };
  },
  slots: (slot) => ({ root: slot({ role: "group" }) }),
  agent: { actions: ["setValue", "beginThumb", "previewThumb", "commitThumb", "cancelThumb"] },
});
