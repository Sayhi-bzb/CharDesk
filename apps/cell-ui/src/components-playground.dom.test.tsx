import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readCellSurfaceProbe } from "@chardesk/cell-ui/browser";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BoxComponentDemo,
  AlertComponentDemo,
  ButtonComponentDemo,
  BadgeComponentDemo,
  CheckboxComponentDemo,
  ComboboxComponentDemo,
  DialogComponentDemo,
  ToggleComponentDemo,
  ProgressComponentDemo,
  SpinnerComponentDemo,
  TooltipComponentDemo,
  SeparatorComponentDemo,
  RadioComponentDemo,
  InputComponentDemo,
  ScrollAreaComponentDemo,
  SelectComponentDemo,
  SliderComponentDemo,
  TabsComponentDemo,
} from "./sections/components";
import { MarkdownIntroductionDemo } from "./introduction-demos";
import { MenuComponentDemo } from "./sections/host-components";
import { TextEditingDemo } from "./sections/text-editing";

const context = {
  setTransform: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  fill: vi.fn(),
  fillText: vi.fn(),
  getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  })),
  putImageData: vi.fn(),
  measureText: vi.fn(() => ({ width: 0 })),
  save: vi.fn(),
  restore: vi.fn(),
  beginPath: vi.fn(),
  closePath: vi.fn(),
  rect: vi.fn(),
  clip: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  arc: vi.fn(),
  stroke: vi.fn(),
  scale: vi.fn(),
  translate: vi.fn(),
  getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
  fillStyle: "",
  strokeStyle: "",
  lineWidth: 1,
  font: "",
  textBaseline: "",
  textAlign: "",
};

describe("Component Playground gallery demos", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => vi.restoreAllMocks());

  it("counts Enter and Semantic DOM clicks on the real Markdown link, leaving Space available", async () => {
    render(<MarkdownIntroductionDemo />);
    const surface = screen.getByLabelText("Markdown example");
    const link = await screen.findByRole("link", { name: "Philosophy" });
    act(() => link.focus());
    expect(link).toHaveFocus();
    expect(fireEvent.keyDown(link, { key: " ", code: "Space" })).toBe(true);
    expect(readCellSurfaceProbe(surface)?.text).not.toContain("Opened");
    expect(fireEvent.keyDown(link, { key: "Enter", code: "Enter" })).toBe(false);
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("Opened 1: #/guides/philosophy"));
    fireEvent.click(link);
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("Opened 2: #/guides/philosophy"));
  });

  it("preserves the focused File name when the Gallery Agent writes Document", async () => {
    const agent = createAgent({ allow: (step) => step.args[0] !== "denied" });
    render(<TextEditingDemo />);
    const name = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "File name" });
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Document" });
    act(() => {
      name.focus();
      name.setSelectionRange(1, 3, "backward");
    });
    expect(name).toHaveFocus();
    const entry = agent.snapshot().find(({ label, offPage }) => label === "Document" && !offPage);
    expect(entry?.actions).toContain("setValue");
    const ref = entry!.ref;
    const write = async (value: string) => {
      let result: Awaited<ReturnType<typeof agent.act>> | undefined;
      await act(async () => { result = await agent.act({ steps: [{ ref, action: "setValue", args: [value] }] }); });
      return result;
    };
    const original = editor.value;
    expect(await write("denied")).toMatchObject({ ok: false });
    expect(editor.value).toBe(original);
    expect(name).toHaveFocus();
    expect(await write("Agent line\n世界")).toMatchObject({ ok: true });
    expect(editor.value).toBe("Agent line\n世界");
    expect(name).toHaveFocus();
    expect([name.selectionStart, name.selectionEnd, name.selectionDirection]).toEqual([1, 3, "backward"]);

    act(() => editor.focus({ preventScroll: true }));
    expect(editor).toHaveFocus();
    fireEvent.compositionStart(editor);
    expect(await write("while composing")).toMatchObject({ ok: false });
    expect(editor.value).toBe("Agent line\n世界");
    fireEvent.compositionEnd(editor, { data: "語" });
    expect(editor.value).toBe("Agent line\n世界語");
    expect(editor).toHaveFocus();
  });

  it.each([
    { Demo: AlertComponentDemo, label: "Alert component", rows: 27, content: ["New version available", "Changes saved", "Unsaved changes", "Save failed", "variant", "border"], absent: ["first tone", "dismiss", "autoClose"] },
    { Demo: DialogComponentDemo, label: "Dialog component", rows: 12, content: ["variant", "surface", "border", "square"], absent: ["modal", "closeOnOutsideClick", "frame", "bordered", "ghost"] },
    { Demo: ToggleComponentDemo, label: "Toggle component", content: ["○ Bold", "disabled"], absent: ["variant", "pressed", "value"] },
    { Demo: BadgeComponentDemo, label: "Badge component", content: ["Waiting", "Syncing", "Done", "Delayed", "Failed", "Retry", "Disabled"], absent: ["tone", "interactive", "Activated:", "variant"] },
    { Demo: TabsComponentDemo, label: "Tabs component", content: ["Code", "Preview", "Settings", "⎺⎺⎺⎺", "variant", "underline", 'const greeting = "Hello";'], absent: ["Activated:"] },
    { Demo: ProgressComponentDemo, label: "Progress component", content: ["variant", "solid", "number", "indeterminate"], absent: ["outline", "value"] },
    { Demo: SpinnerComponentDemo, label: "Spinner component", content: ["◐ Loading…", "variant", "wheel"], absent: ["dots", "number"] },
    { Demo: TooltipComponentDemo, label: "Tooltip component", content: ["Save", "variant", "surface", "border", "square"], absent: ["frame", "bordered", "ghost"] },
    { Demo: SeparatorComponentDemo, label: "Separator component", content: ["───────", "variant", "direction", "horizontal"], absent: ["slash", "double", "dots", "value"] },
    { Demo: RadioComponentDemo, label: "Radio component", content: ["(●) Light", "( ) Dark", "disabled"], absent: ["variant", "value"] },
    { Demo: BoxComponentDemo, label: "Box component", content: ["Block", "variant", "frame"], absent: ["rounded"] },
    { Demo: SelectComponentDemo, label: "Select component", content: ["Theme", "Dark", "disabled", "variant", "dropdown frame"], absent: ["value"] },
    { Demo: MenuComponentDemo, label: "Menu component", rows: 9, content: ["File", "Edit", "View", "variant", "surface", "dropdown frame", "none", "disabled"], absent: ["border shape"] },
    { Demo: ComboboxComponentDemo, label: "Combobox component", content: ["Font", "Maple Mono", "disabled", "variant", "dropdown frame"], absent: ["value"] },
    { Demo: CheckboxComponentDemo, label: "Checkbox component", content: ["Autosave", "disabled"], absent: ["checked"] },
    { Demo: SliderComponentDemo, label: "Slider component", content: ["Volume", "range", "disabled"], absent: ["value", "step"] },
    { Demo: InputComponentDemo, label: "Input component", content: ["File name", "notes.txt", "disabled", "variant"], absent: ["border", "readOnly"] },
    { Demo: ScrollAreaComponentDemo, label: "ScrollArea component", content: ["01  Row 1", "variant", "frame"], absent: ["rounded"] },
  ])("$label exposes one Preview and its semantic props", async ({ Demo, label, content, absent, rows }) => {
    render(<Demo />);
    const surface = screen.getByLabelText(label);
    await waitFor(() => expect(readCellSurfaceProbe(surface)).not.toBeNull());
    const probe = readCellSurfaceProbe(surface)!;

    expect(probe.viewport).toEqual({ width: 64, height: rows ?? 7 });
    content.forEach((text) => expect(probe.text).toContain(text));
    absent.forEach((text) => expect(probe.text).not.toContain(text));
    expect(screen.queryByRole("checkbox", { name: "border" })).toBeNull();
  });

  it("switches Button content between text, icon-only, and icon + text without changing its name", async () => {
    render(<ButtonComponentDemo />);
    const surface = screen.getByLabelText("Button component");
    const save = screen.getByRole("button", { name: "Save document" });
    const buttonCells = () => readCellSurfaceProbe(surface)!.cells
      .filter((cell) => cell.ownerId === "component-button-save"
        || cell.ownerId?.startsWith("component-button-save/text"))
      .sort((left, right) => left.x - right.x);
    expect(screen.queryByRole("button", { name: "icon source" })).toBeNull();
    await waitFor(() => expect(buttonCells().map((cell) => cell.text).join(""))
      .toBe(" Save "));

    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon-only" }));
    await waitFor(() => expect(buttonCells().map((cell) => cell.text).join(""))
      .toBe(" \uEB4B "));
    expect(screen.getByRole("button", { name: "icon source" })).toBeInTheDocument();
    expect(save).toHaveAccessibleName("Save document");
    expect(buttonCells()).toHaveLength(3);
    await waitFor(() => expect(surface).not.toHaveAttribute("data-cell-confirmation-phase"));

    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon + text" }));
    await waitFor(() => expect(buttonCells().map((cell) => cell.text).join(""))
      .toBe(" \uEB4B Save "));
    expect(screen.getByRole("button", { name: "icon source" })).toBeInTheDocument();
    expect(save).toHaveAccessibleName("Save document");
    expect(buttonCells()).toHaveLength(8);
    await waitFor(() => expect(surface).not.toHaveAttribute("data-cell-confirmation-phase"));

    fireEvent.click(screen.getByRole("button", { name: "variant" }));
    fireEvent.click(screen.getByRole("option", { name: "outline" }));
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("[ \uEB4B Save ]"));
    expect(save).toHaveAccessibleName("Save document");
  });

  it("renders Button SVG as decoration without adding a glyph to the Cell buffer", async () => {
    render(<ButtonComponentDemo />);
    const surface = screen.getByLabelText("Button component");
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon-only" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "content" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "icon source" }));
    fireEvent.click(screen.getByRole("option", { name: "SVG" }));

    await waitFor(() => expect(surface.querySelector('[data-cell-svg-icon="component-button-save-icon"] svg'))
      .not.toBeNull());
    expect(screen.getByRole("button", { name: "Save document" })).toHaveAccessibleName("Save document");
    expect(readCellSurfaceProbe(surface)?.text).not.toContain("\uEB4B");

    await waitFor(() => expect(screen.getByRole("button", { name: "icon source" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "text" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "icon source" })).toBeNull());
    expect(surface.querySelector("[data-cell-svg-icon]")).toBeNull();

    await waitFor(() => expect(screen.getByRole("button", { name: "content" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon + text" }));
    await waitFor(() => expect(surface.querySelector('[data-cell-svg-icon="component-button-save-icon"] svg'))
      .not.toBeNull());
    expect(screen.getByRole("button", { name: "icon source" })).toBeInTheDocument();

    await waitFor(() => expect(screen.getByRole("button", { name: "content" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "presentation" }));
    fireEvent.click(screen.getByRole("option", { name: "Text" }));
    await waitFor(() => expect(surface.querySelector("[data-cell-svg-icon]")).toBeNull());
    expect(screen.queryByRole("button", { name: "icon source" })).toBeNull();
    expect(readCellSurfaceProbe(surface)?.text).toContain("\uEB4B");
  });

  it("keeps the Button icon source menu closed after switching through text content", async () => {
    render(<ButtonComponentDemo />);
    const surface = screen.getByLabelText("Button component");
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon-only" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "content" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "icon source" }));
    expect(screen.getByRole("listbox", { name: "icon source options" })).toBeInTheDocument();

    fireEvent.keyDown(surface, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: "icon source" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "text" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "icon source" })).toBeNull());
    expect(screen.queryByRole("listbox", { name: "icon source options" })).toBeNull();

    await waitFor(() => expect(screen.getByRole("button", { name: "content" }))
      .toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "content" }));
    fireEvent.click(screen.getByRole("option", { name: "icon-only" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "icon source" }))
      .toHaveAttribute("aria-expanded", "false"));
  });

  it("shows every Badge tone with only presentation configuration and no persistent activation feedback", async () => {
    render(<BadgeComponentDemo />);
    const surface = screen.getByLabelText("Badge component");
    const statuses = screen.getAllByRole("paragraph");
    for (const name of ["Waiting", "Syncing", "Done", "Delayed", "Failed"]) {
      expect(statuses.some((status) => status.textContent === name)).toBe(true);
    }
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Disabled" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "tone" })).toBeNull();
    expect(screen.getByRole("button", { name: "presentation" })).toBeTruthy();
    expect(readCellSurfaceProbe(surface)?.text).toContain("│");
    fireEvent.click(retry);
    await waitFor(() => expect(surface).not.toHaveAttribute("data-cell-confirmation-phase"));
    expect(readCellSurfaceProbe(surface)?.text).not.toContain("Activated:");
  });

  it("switches Alert fill without losing tone or border controls", async () => {
    render(<AlertComponentDemo />);
    const surface = screen.getByLabelText("Alert component");
    const marker = () => readCellSurfaceProbe(surface)?.cells.find((cell) =>
      cell.ownerId === "component-alert-info" && cell.text === "i");
    await waitFor(() => expect(marker()?.style.backgroundColor).toBe("#DDEEFF"));

    const variant = screen.getByRole("button", { name: "variant" });
    fireEvent.click(variant);
    fireEvent.click(await screen.findByRole("option", { name: "ghost" }));
    await waitFor(() => expect(variant).toHaveAttribute("aria-expanded", "false"));
    await waitFor(() => expect(marker()?.style).toMatchObject({ color: "#17476B" }));
    expect(marker()?.style.backgroundColor).toBe("#FFFFFF");

    fireEvent.click(screen.getByRole("button", { name: "border" }));
    fireEvent.click(await screen.findByRole("option", { name: "square" }));
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("┌"));
    expect(marker()?.style.color).toBe("#17476B");
  });

  it("switches Tabs panels while keeping focus, selection, and disabled state distinct", async () => {
    render(<TabsComponentDemo />);
    const surface = screen.getByLabelText("Tabs component");
    const code = screen.getByRole("tab", { name: "Code" });
    const preview = screen.getByRole("tab", { name: "Preview" });
    const settings = screen.getByRole("tab", { name: "Settings" });
    expect(screen.getByRole("tablist", { name: "Views" })).toBeInTheDocument();
    expect(code).toHaveAttribute("aria-selected", "true");
    expect(settings).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("tabpanel", { name: "Code" })).toHaveAttribute("id", code.getAttribute("aria-controls"));

    fireEvent.click(preview);
    await waitFor(() => expect(preview).toHaveAttribute("aria-selected", "true"));
    expect(code).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "Preview" })).toHaveAttribute("id", preview.getAttribute("aria-controls"));
    expect(readCellSurfaceProbe(surface)?.text).toContain("Hello");
    expect(readCellSurfaceProbe(surface)?.text).not.toContain("const greeting");
    fireEvent.click(settings);
    expect(preview).toHaveAttribute("aria-selected", "true");
  });

  it("changes Dialog border through one selector", async () => {
    render(<DialogComponentDemo />);
    const surface = screen.getByLabelText("Dialog component");
    const select = async (label: string, value: string) => {
      const trigger = screen.getByRole("button", { name: label });
      fireEvent.click(trigger);
      fireEvent.click(await screen.findByRole("option", { name: value }));
      await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    };
    expect(screen.queryByRole("checkbox", { name: "modal" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "closeOnOutsideClick" })).toBeNull();
    await select("border", "rounded");
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("rounded"));
    await select("border", "none");
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("none"));
    await select("border", "square");
    await waitFor(() => expect(readCellSurfaceProbe(surface)?.text).toContain("square"));
  });

  it("advances determinate Progress through a repeatable stalled schedule", () => {
    vi.useFakeTimers();
    try {
      render(<ProgressComponentDemo />);
      const progress = screen.getByRole("progressbar", { name: "Progress" });
      expect(progress).toHaveAttribute("aria-valuenow", "0");

      act(() => vi.advanceTimersByTime(179));
      expect(progress).toHaveAttribute("aria-valuenow", "0");
      act(() => vi.advanceTimersByTime(1));
      expect(progress).toHaveAttribute("aria-valuenow", "7");
      act(() => vi.advanceTimersByTime(260));
      expect(progress).toHaveAttribute("aria-valuenow", "15");
      act(() => vi.advanceTimersByTime(519));
      expect(progress).toHaveAttribute("aria-valuenow", "15");
      act(() => vi.advanceTimersByTime(1));
      expect(progress).toHaveAttribute("aria-valuenow", "18");

      act(() => vi.advanceTimersByTime(3_100));
      expect(progress).toHaveAttribute("aria-valuenow", "100");
      act(() => vi.advanceTimersByTime(799));
      expect(progress).toHaveAttribute("aria-valuenow", "100");
      act(() => vi.advanceTimersByTime(1));
      expect(progress).toHaveAttribute("aria-valuenow", "0");
    } finally {
      vi.useRealTimers();
    }
  });

});
