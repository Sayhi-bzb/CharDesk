import { describe, expect, it, vi } from "vitest";
import {
  createCellSliderBehavior,
  createTestPilot,
  Root,
  Slider,
  type CellSliderValue,
  type WidgetCommand,
} from "./index.js";
import {
  beginCellSliderEdit, cancelCellSliderEdit, commitCellSliderEdit, previewCellSliderEdit,
} from "./slider.js";

const bounds = { min: 0, max: 10, step: 3 };

describe("Cell Slider transactions", () => {
  it("keeps thumb identity, already accepted values, and reachable off-grid endpoints", () => {
    const first = beginCellSliderEdit([3, 6], 0)!;
    const capped = previewCellSliderEdit(first, [3, 6], "max", bounds)!;
    expect(capped.value).toEqual([6, 6]);
    expect(previewCellSliderEdit(capped.edit, capped.value, 9, bounds)).toEqual(capped);
    expect(commitCellSliderEdit(capped.edit, [3, 9])).toEqual({ edit: null, value: null });
    const completed = commitCellSliderEdit(capped.edit, [6, 9]);
    expect(completed).toEqual({ edit: null, value: [6, 9] });
    expect(commitCellSliderEdit(completed.edit, [6, 9]).value).toBeNull();
    expect(cancelCellSliderEdit(capped.edit)).toEqual({ edit: null, canceled: true });

    const upper = beginCellSliderEdit([6, 6], 1)!;
    const offGrid = previewCellSliderEdit(upper, [6, 6], "max", bounds)!;
    expect(offGrid.value).toEqual([6, 10]);
    expect(commitCellSliderEdit(offGrid.edit, [6, 10]).value).toEqual([6, 10]);
    expect(beginCellSliderEdit(6, 1)).toBeNull();
    expect(previewCellSliderEdit(offGrid.edit, [6, 10], Infinity, bounds)).toBeNull();
  });

  it("commits controlled readback once and never commits veto, cancel, disable or return to start", () => {
    const changes = vi.fn();
    const commits = vi.fn();
    const options = {
      id: "volume",
      ...bounds,
      value: 6,
      onValueChange(value: CellSliderValue, details: { cancel: () => void }) {
        changes(value);
        if (value === 3 || (value === 10 && changes.mock.calls.length === 3)) details.cancel();
      },
      onValueCommit: commits,
    };
    const slider = createCellSliderBehavior(options);
    const { api } = slider;

    expect(api.beginThumb(1)).toBe(false);
    expect(api.beginThumb(0)).toBe(true);
    expect(api.beginThumb(0)).toBe(false);
    expect(api.setValue(9)).toBe(false);
    expect(api.previewThumb(3)).toBe(false);
    expect(api.previewThumb(9)).toBe(true);
    expect(slider.get().value).toBe(6);
    slider.setOptions({ ...options, value: 9 });
    expect(api.previewThumb("max")).toBe(false);
    expect(slider.get().value).toBe(9);
    expect(commits).not.toHaveBeenCalled();
    expect(api.commitThumb()).toBe(true);
    expect(api.commitThumb()).toBe(false);
    expect(commits).toHaveBeenCalledExactlyOnceWith(9, expect.objectContaining({ thumb: 0, source: "agent" }));

    expect(api.beginThumb(0)).toBe(true);
    expect(api.previewThumb("max")).toBe(true);
    slider.setOptions({ ...options, value: 10 });
    expect(api.cancelThumb()).toBe(true);
    expect(slider.get().value).toBe(10);
    expect(api.commitThumb()).toBe(false);

    expect(api.beginThumb(0)).toBe(true);
    expect(api.previewThumb("min")).toBe(true);
    slider.setOptions({ ...options, value: 0 });
    expect(api.previewThumb("max")).toBe(true);
    slider.setOptions({ ...options, value: 10 });
    expect(api.commitThumb()).toBe(true);

    expect(api.beginThumb(0)).toBe(true);
    slider.setOptions({ ...options, value: 10, disabled: true });
    expect(api.previewThumb("min")).toBe(false);
    expect(api.commitThumb()).toBe(false);
    expect(commits).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls.flat()).toEqual([3, 9, 10, 10, 0, 10]);
    slider.destroy();
  });

  it("waits for delayed controlled acknowledgement and drops a superseded completion", () => {
    const commits = vi.fn();
    const onValueChange = vi.fn();
    const options = { id: "volume", value: 6, ...bounds, onValueChange, onValueCommit: commits };
    const behavior = createCellSliderBehavior(options);
    const { api } = behavior;
    expect(api.beginThumb(0)).toBe(true);
    expect(api.previewThumb("max")).toBe(true);
    expect(api.previewThumb("max")).toBe(false);
    expect(api.commitThumb()).toBe(true);
    expect(api.commitThumb()).toBe(false);
    expect(commits).not.toHaveBeenCalled();
    behavior.setOptions({ ...options, value: 10 });
    expect(commits).toHaveBeenCalledExactlyOnceWith(10, expect.objectContaining({ thumb: 0 }));
    behavior.setOptions({ ...options, value: 10 });
    expect(commits).toHaveBeenCalledTimes(1);

    expect(api.beginThumb(0)).toBe(true);
    expect(api.previewThumb("min")).toBe(true);
    expect(api.previewThumb("max")).toBe(false);
    expect(api.commitThumb()).toBe(true);
    behavior.setOptions({ ...options, value: 0 });
    expect(commits).toHaveBeenCalledTimes(1);

    expect(api.beginThumb(0)).toBe(true);
    expect(api.previewThumb(9)).toBe(true);
    expect(api.commitThumb()).toBe(true);
    expect(api.cancelThumb()).toBe(true);
    behavior.setOptions({ ...options, value: 9 });
    expect(commits).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledTimes(3);
    behavior.destroy();
  });

  it("uses the same WidgetCommands in TestPilot, preserving track hit, projection and cancellation", async () => {
    const commits = vi.fn();
    const behavior = createCellSliderBehavior({ id: "volume", defaultValue: [3, 6], ...bounds, onValueCommit: commits });
    const commands: WidgetCommand[] = [];
    const pilot = createTestPilot({
      viewport: { width: 20, height: 1 },
      render: () => <Root><Slider id="volume" label="Volume" transactional {...bounds}
        value={behavior.get().value as readonly [number, number]}
        thumbs={[{ id: "lower", label: "Minimum" }, { id: "upper", label: "Maximum" }]}
        style={{ width: 20 }} /></Root>,
      onCommand(command) {
        commands.push(command);
        const thumb = command.targetId === "lower" ? 0 : command.targetId === "upper" ? 1 : null;
        if (thumb !== null) behavior.api.dispatch(command, thumb);
      },
    });
    const track = pilot.frame.scene.entries.get("volume")!.decorationBounds;
    const cell = (offset: number) => ({ x: track.x + offset, y: track.y });
    const current = () => ["lower", "upper"].map((id) => pilot.frame.semantics.nodes.get(id)?.valueNow);
    const edits = () => commands.flatMap((command) => command.type === "set-value" && command.slider
      ? [[command.slider.phase, command.targetId]] : []);

    await pilot.pointerDown(cell(12));
    await pilot.pointerMove(cell(16));
    expect(current()).toEqual([3, 9]);
    await pilot.pointerMove(cell(19));
    expect(current()).toEqual([3, 10]);
    expect(pilot.frame.buffer.get(19, 0)?.ownerId).toBe("upper");
    expect(commits).not.toHaveBeenCalled();
    await pilot.pointerCancel();
    expect(current()).toEqual([3, 10]);
    expect(edits()).toEqual([["begin", "upper"], ["preview", "upper"], ["cancel", "upper"]]);
    expect(commits).not.toHaveBeenCalled();

    await pilot.pointerDown(cell(6));
    await pilot.pointerMove(cell(3));
    await pilot.pointerUp(cell(0));
    expect(current()).toEqual([0, 10]);
    expect(edits().slice(-2)).toEqual([["begin", "lower"], ["commit", "lower"]]);
    expect(commits).toHaveBeenCalledExactlyOnceWith([0, 10], expect.objectContaining({ thumb: 0 }));

    await pilot.pointerDown(cell(19));
    await pilot.pointerMove(cell(16));
    expect(current()).toEqual([0, 9]);
    await pilot.pressKey("Escape");
    await pilot.pointerUp(cell(11));
    expect(current()).toEqual([0, 9]);
    expect(edits().slice(-2)).toEqual([["begin", "upper"], ["cancel", "upper"]]);
    expect(commits).toHaveBeenCalledTimes(1);
    pilot.dispose();
    behavior.destroy();
  });
});
