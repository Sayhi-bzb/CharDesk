import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CellTextEditor, Combobox, ComboboxInput, Field, Root, Select, SelectTrigger,
  Text, TextArea, TextInput, Tooltip } from "./index.js";
import { CellSurface, useCellTextField, useCellTextState } from "./browser.js";

const context = {
  setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(),
  getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
    width, height, data: new Uint8ClampedArray(width * height * 4),
  })),
  putImageData: vi.fn(), measureText: vi.fn(() => ({ width: 0 })), save: vi.fn(), restore: vi.fn(),
  beginPath: vi.fn(), closePath: vi.fn(), rect: vi.fn(), clip: vi.fn(), moveTo: vi.fn(),
  lineTo: vi.fn(), arc: vi.fn(), stroke: vi.fn(), scale: vi.fn(), translate: vi.fn(),
  getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }), fillStyle: "", strokeStyle: "",
  lineWidth: 1, font: "", textBaseline: "", textAlign: "",
};

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each(["text-input", "text-area", "select", "combobox"] as const)(
  "exposes the %s validation message to the real browser control", (kind) => {
    const state = new CellTextEditor({ value: "" }).snapshot();
    const control = kind === "text-input" ? <TextInput id="control" state={state} />
      : kind === "text-area" ? <TextArea id="control" state={state} />
      : kind === "select" ? <Select><SelectTrigger id="control"><Text>Choose</Text></SelectTrigger></Select>
      : <Combobox><ComboboxInput id="control" state={state} /></Combobox>;
    render(<CellSurface viewport={{ width: 32, height: 6 }} onCommand={() => {}}>
      <Root><Field id="field" label="Theme" error="Required">{control}</Field></Root>
    </CellSurface>);
    const role = kind === "select" ? "button" : kind === "combobox" ? "combobox" : "textbox";
    const input = screen.getByRole(role, { name: "Theme" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "cell-semantic-field-error");
    expect(screen.getByRole("alert")).toHaveTextContent("! Required");
  },
);

it.each(["text-input", "text-area", "select", "combobox"] as const)(
  "keeps both %s descriptions through Tooltip focus and validation changes", async (kind) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const state = new CellTextEditor({ value: "" }).snapshot();
    const control = kind === "text-input" ? <TextInput id="control" state={state} />
      : kind === "text-area" ? <TextArea id="control" state={state} />
      : kind === "select" ? <Select><SelectTrigger id="control"><Text>Choose</Text></SelectTrigger></Select>
      : <Combobox><ComboboxInput id="control" state={state} /></Combobox>;
    const view = (error?: string) => <><CellSurface viewport={{ width: 32, height: 8 }}
      focusedId="control" onCommand={() => {}}>
      <Root><Field id="field" label="Theme" error={error}>{control}</Field>
        <Tooltip id="control-tip" targetId="control" text="Choose a theme" />
      </Root>
    </CellSurface><button>Outside</button></>;
    const mounted = render(view("Required"));
    const role = kind === "select" ? "button" : kind === "combobox" ? "combobox" : "textbox";
    const input = screen.getByRole(role, { name: "Theme" });
    expect(input).toHaveAttribute("aria-describedby", "cell-semantic-field-error");
    input.focus();
    await waitFor(() => expect(input).toHaveAttribute("aria-describedby",
      "cell-semantic-field-error cell-semantic-control-tip"));
    mounted.rerender(view());
    await waitFor(() => expect(input).toHaveAttribute("aria-describedby", "cell-semantic-control-tip"));
    screen.getByRole("button", { name: "Outside" }).focus();
    await waitFor(() => expect(input).not.toHaveAttribute("aria-describedby"));
  },
);

it("binds SDK Field and editor Agent to the original textarea with Cell descriptions", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  function Example({ error, disabled }: { error?: string; disabled?: boolean }) {
    const editor = useCellTextState("file", { value: "notes.txt" });
    const field = useCellTextField({ fieldId: "field", controlId: "file", label: "File name", error });
    return <CellSurface viewport={{ width: 32, height: 8 }} focusedId="file" onCommand={editor.dispatch}
      renderSemanticNode={field.renderSemanticNode} renderNativeTextarea={field.renderNativeTextarea}>
      <Root>
        <Field {...field.descriptor}><TextInput id="file" state={editor.snapshot} disabled={disabled} /></Field>
        <Tooltip id="file-tip" targetId="file" text="Name the file" />
      </Root>
    </CellSurface>;
  }
  const view = render(<Example />);
  const agent = createAgent();
  const native = screen.getByRole("textbox", { name: "File name" }) as HTMLTextAreaElement;
  expect(document.querySelector("label")).toHaveProperty("control", native);
  expect(native.closest('[data-slot="field"]')).toContainElement(native);

  native.focus();
  native.setSelectionRange(2, 5);
  await waitFor(() => expect(native).toHaveAttribute("aria-describedby", "cell-semantic-file-tip"));
  view.rerender(<Example error="Required" />);
  await waitFor(() => expect(native).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getAllByRole("alert")).toEqual([document.getElementById("cell-semantic-field-error")]);
  expect(native).toHaveAttribute("aria-describedby", "cell-semantic-field-error cell-semantic-file-tip");
  expect(screen.getByRole("textbox", { name: "File name" })).toBe(native);
  expect(native).toHaveFocus();
  expect([native.selectionStart, native.selectionEnd]).toEqual([2, 5]);

  const entry = agent.snapshot().find(({ component, label }) => component === "input" && label === "File name");
  expect(entry).toBeDefined();
  const { ref } = entry!;
  expect(await agent.query({ text: "File name" })).toEqual(expect.arrayContaining([expect.objectContaining({ ref })]));
  fireEvent.compositionStart(native);
  fireEvent.compositionUpdate(native, { data: "界" });
  await act(async () => {
    expect(await agent.act({ steps: [{ ref, action: "setValue", args: ["blocked.txt"] }] })).toMatchObject({ ok: false });
  });
  fireEvent.compositionEnd(native, { data: "界" });
  expect(native).toHaveValue("no界.txt");
  await act(async () => {
    const result = await agent.act({ steps: [{ ref, action: "setValue", args: ["agent.txt"] }] });
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });
  expect(native).toHaveValue("agent.txt");

  view.rerender(<Example error="Required" disabled />);
  expect(native).toBeDisabled();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  view.rerender(<Example />);
  await waitFor(() => expect(native).not.toHaveAttribute("aria-invalid"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("textbox", { name: "File name" })).toBe(native);
});
