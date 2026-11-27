import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_CELL_UI_METRICS } from "./browser.js";
import { CellTextInputLayer, useCellTextState } from "./browser-input.js";
import { CellUiRuntime, Root, TextArea, TextInput, type WidgetCommand } from "./index.js";

afterEach(cleanup);

it.each([false, true])("routes Agent whole-value commands to the Cell editor (multiline %s)", async (multiline) => {
  const label = multiline ? "Multiline memo" : "Single line memo";
  const runtime = new CellUiRuntime({ viewport: { width: 30, height: 7 } });
  const agent = createAgent({ allow: (step) => step.args[0] !== "deny" });
  const commands: WidgetCommand[] = [];
  const changes: string[] = [];
  let edit: (command: WidgetCommand) => void;
  let buffer = "";
  function Editor({ readOnly = false, disabled = false, ignore = false }: {
    readOnly?: boolean;
    disabled?: boolean;
    ignore?: boolean;
  }) {
    const state = useCellTextState("memo", { value: "A🙂", multiline, onChange: (value) => changes.push(value) });
    const Component = multiline ? TextArea : TextInput;
    edit = state.dispatch;
    const frame = runtime.render(<Root><Component id="memo" label={label} state={state.snapshot}
      disabled={disabled} readOnly={readOnly} /></Root>);
    buffer = frame.buffer.toText();
    return <CellTextInputLayer frame={frame} metrics={DEFAULT_CELL_UI_METRICS}
      focusTarget={() => {}} dispatch={(command) => { commands.push(command); if (!ignore) state.dispatch(command); }} />;
  }

  const view = render(<Editor />);
  try {
    const element = screen.getByRole<HTMLTextAreaElement>("textbox", { name: label });
    const { ref } = agent.snapshot().find((entry) => entry.label === label)!;
    expect(await agent.query({ text: label })).toEqual([expect.objectContaining({ ref, value: "A🙂" })]);
    const run = async (action: string, args?: string[]) => {
      let result!: Awaited<ReturnType<typeof agent.act>>;
      await act(async () => { result = await agent.act({ steps: [{ ref, action, args }] }); });
      return result;
    };
    const expected = multiline ? "中\n字" : "中 字";
    if (!multiline) {
      expect(await run("setValue", ["中\n字"])).toMatchObject({ ok: false });
      expect(commands).toHaveLength(0);
      expect(element.value).toBe("A🙂");
    }
    expect(await run("setValue", [expected])).toMatchObject({ ok: true });
    expect(commands).toEqual([{
      type: "text", targetId: "memo", command: { type: "replace-range", from: 0, to: 3, text: expected },
    }]);
    expect(changes).toEqual([expected]);
    expect(element.value).toBe(expected);
    expect(element.selectionStart).toBe(expected.length);
    expect(buffer).toContain("中");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, value: expected })]));

    expect(await run("setValue", ["deny"])).toMatchObject({ ok: false });
    view.rerender(<Editor readOnly />);
    expect(await run("clear")).toMatchObject({ ok: false });
    view.rerender(<Editor disabled />);
    expect(await run("clear")).toMatchObject({ ok: false });
    view.rerender(<Editor />);
    fireEvent.compositionStart(element);
    expect(await run("clear")).toMatchObject({ steps: [{ result: false }] });
    fireEvent.compositionEnd(element, { data: "語" });
    expect(changes).toEqual([expected, expected + "語"]);
    expect(commands).toHaveLength(3);
    expect(element.value).toBe(expected + "語");

    view.rerender(<Editor ignore />);
    expect(await run("setValue", ["ignored"])).toMatchObject({ ok: false });
    expect(element.value).toBe(expected + "語");
    expect(changes).toEqual([expected, expected + "語"]);
    element.value = "";
    expect(await run("clear")).toMatchObject({ steps: [{ result: false }] });
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, value: expected + "語" })]));
    view.rerender(<Editor />);

    act(() => edit({ type: "text", targetId: "memo", command: { type: "undo" } }));
    expect(element.value).toBe(expected);
    act(() => edit({ type: "text", targetId: "memo", command: { type: "undo" } }));
    expect(element.value).toBe("A🙂");
    expect(await run("clear")).toMatchObject({ ok: true });
    expect(element.value).toBe("");
    expect(changes.at(-1)).toBe("");
  } finally {
    view.unmount();
    runtime.dispose();
  }
});
