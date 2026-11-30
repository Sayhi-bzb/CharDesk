import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  Root,
  Text,
  type WidgetCommand,
} from "./index.js";
import { CellSurface, readCellSurfaceProbe, useCellComboboxState } from "./browser.js";

const context = {
  setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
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

const ComboProduct = ({ options, onCommand, revision, copyCommand = false }: {
  options?: Parameters<typeof useCellComboboxState>[2];
  onCommand?: (command: WidgetCommand) => void;
  revision?: number;
  copyCommand?: boolean;
}) => {
  const combo = useCellComboboxState("font", [
    { id: "maple", label: "Maple Mono" },
    { id: "jetbrains", label: "JetBrains Mono" },
    { id: "plex", label: "IBM Plex Mono" },
    { id: "fusion", label: "融合像素字体" },
  ], { defaultSelectedId: "maple", ...options });
  return <CellSurface label="Combobox surface" probeId="combobox" viewport={{ width: 24, height: 8 }}
    overlayViewport={{ width: 24, height: 12 }} focusedId={combo.focusedId}
    onCommand={(command) => {
      onCommand?.(command);
      combo.dispatch(copyCommand ? { ...command } : command);
    }}
    renderNativeTextarea={options ? combo.renderNativeTextarea : undefined}
    feedback={{ activationBlinkCount: 0 }} metrics={{ cellWidth: 10, cellHeight: 20, fontSize: 15, fontFamily: "monospace" }}>
    <Root><Combobox id={combo.id} style={{ width: 22 }}>
      <ComboboxInput id={combo.inputId} label="Font" state={combo.inputSnapshot} expanded={combo.open}
        activeDescendantId={combo.activeId ?? undefined} />
      {combo.open ? <ComboboxContent id={combo.contentId} label="Font options" scrollY={combo.scrollY}
        style={{ maxHeight: 5 }}>
        {combo.filteredItems.length ? combo.filteredItems.map((item, index) => <ComboboxItem key={item.id}
          id={item.id} active={combo.activeId === item.id} selected={combo.selectedId === item.id}
          disabled={item.disabled} positionInSet={index + 1} setSize={combo.filteredItems.length}>
          <Text>{item.label}</Text>
        </ComboboxItem>) : <Text>No matches</Text>}
      </ComboboxContent> : null}
    </Combobox>{revision !== undefined ? <Text>{String(revision)}</Text> : null}</Root>
  </CellSurface>;
};

it("renders the selected closed value normally and highlights it only while editing", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  render(<><ComboProduct /><button>Outside</button></>);
  const surface = screen.getByLabelText("Combobox surface");
  const input = screen.getByRole("combobox", { name: "Font" });
  const selectedGlyph = () => readCellSurfaceProbe(surface)!.cells.find((cell) => (
    cell.ownerId === "font-input" && cell.text === "M"
  ))!;
  expect(input).toHaveValue("Maple Mono");
  expect(selectedGlyph().style.backgroundColor).toBe("#E6E6E6");
  expect(selectedGlyph().style.underline).not.toBe(true);

  input.focus();
  await waitFor(() => expect(selectedGlyph().style.backgroundColor).toBe("#000000"));
  expect(selectedGlyph().style.underline).not.toBe(true);
  screen.getByRole("button", { name: "Outside" }).focus();
  await waitFor(() => expect(selectedGlyph().style.backgroundColor).toBe("#E6E6E6"));
});

it("opens from Canvas and the real textarea, while only the arrow closes an open input", () => {
  render(<ComboProduct />);
  const surface = screen.getByLabelText("Combobox surface");
  const canvas = surface.querySelector("canvas")!;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, right: 260, bottom: 200, width: 260, height: 200,
    x: 0, y: 0, toJSON: () => ({}),
  });
  const input = screen.getByRole("combobox", { name: "Font" });
  fireEvent.pointerDown(input, { button: 0, pointerId: 1, clientX: 15, clientY: 30 });
  expect(input).toHaveAttribute("aria-expanded", "true");
  fireEvent.pointerDown(input, { button: 0, pointerId: 2, clientX: 15, clientY: 30 });
  expect(input).toHaveAttribute("aria-expanded", "true");
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 3, clientX: 225, clientY: 30 });
  expect(input).toHaveAttribute("aria-expanded", "false");
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 4, clientX: 55, clientY: 30 });
  expect(input).toHaveAttribute("aria-expanded", "true");
});

it("keeps DOM focus on the input while active candidates and selection change", () => {
  render(<ComboProduct />);
  const input = screen.getByRole("combobox", { name: "Font" });
  fireEvent.focus(input);
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input).toHaveAttribute("aria-expanded", "true");
  expect(input).toHaveAttribute("aria-activedescendant", "cell-semantic-maple");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input).toHaveAttribute("aria-activedescendant", "cell-semantic-jetbrains");
  expect(input).toHaveFocus();

  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).toHaveValue("JetBrains Mono");
  expect(readCellSurfaceProbe(screen.getByLabelText("Combobox surface"))!.text)
    .toContain("JetBrains Mono");
});

it("filters committed composition and restores the selected label on Escape", () => {
  render(<ComboProduct />);
  const input = screen.getByRole("combobox", { name: "Font" });
  fireEvent.focus(input);
  fireEvent.input(input, { target: { value: "plex" }, data: "x", inputType: "insertText" });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["IBM Plex Mono"]);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input).toHaveValue("Maple Mono");

  fireEvent.compositionStart(input);
  fireEvent.compositionUpdate(input, { data: "像素" });
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  fireEvent.compositionEnd(input, { data: "像素" });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["融合像素字体"]);
});

it("commits pointer activation and restores the committed label on outside focus", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  render(<><ComboProduct /><button>Outside</button></>);
  const input = screen.getByRole("combobox", { name: "Font" });
  fireEvent.focus(input);
  fireEvent.input(input, { target: { value: "plex" }, data: "x", inputType: "insertText" });
  fireEvent.click(screen.getByRole("option", { name: "IBM Plex Mono" }));
  expect(input).toHaveValue("IBM Plex Mono");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

  fireEvent.input(input, { target: { value: "像素" }, data: "素", inputType: "insertText" });
  expect(screen.getByRole("option", { name: "融合像素字体" })).toBeInTheDocument();
  screen.getByRole("button", { name: "Outside" }).focus();
  await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  expect(input).toHaveValue("IBM Plex Mono");
});

it("preserves editing until the app confirms an Agent request to close a controlled Combobox", async () => {
  const agent = createAgent({ allow: () => true });
  const queries: string[] = [];
  let response: "reject" | "defer" | "accept" = "reject";
  let finishClose: (() => void) | undefined;
  function ControlledCombobox() {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    return <ComboProduct options={{ open, query, onOpenChange(next) {
      if (next || response === "accept") setOpen(next);
      else if (response === "defer") finishClose = () => setOpen(false);
    }, onQueryChange(next) {
      queries.push(next);
      setQuery(next);
    } }} />;
  }

  render(<ControlledCombobox />);
  const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Font" });
  const { ref } = agent.snapshot().find(({ component, label }) => component === "combobox" && label === "Font")!;
  const setOpen = async (open: boolean) => {
    let result!: Awaited<ReturnType<typeof agent.act>>;
    await act(async () => { result = await agent.act({ steps: [{ ref, action: "setOpen", args: [open] }] }); });
    return result;
  };
  const edit = () => {
    fireEvent.input(input, { target: { value: "plex" }, data: "x", inputType: "insertText" });
    input.setSelectionRange(1, 3, "backward");
  };
  const expectEditing = () => {
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveValue("plex");
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 3, "backward"]);
    expect(screen.getAllByRole("option").map(({ textContent }) => textContent)).toEqual(["IBM Plex Mono"]);
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, query: "plex", open: true })]));
  };

  expect(await setOpen(true)).toMatchObject({ ok: true });
  edit();
  expectEditing();
  queries.length = 0;
  expect(await setOpen(false)).toMatchObject({ ok: false });
  expectEditing();
  expect(queries).toEqual([]);

  response = "defer";
  expect(await setOpen(false)).toMatchObject({ ok: false });
  expectEditing();
  expect(queries).toEqual([]);
  act(() => finishClose!());
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).toHaveValue("Maple Mono");
  expect(queries).toEqual(["Maple Mono"]);

  response = "accept";
  expect(await setOpen(true)).toMatchObject({ ok: true });
  edit();
  queries.length = 0;
  expect(await setOpen(false)).toMatchObject({ ok: true });
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).toHaveValue("Maple Mono");
  expect(queries).toEqual([""]);
});

it.each([
  ["blank first", "accept"],
  ["projection first", "accept"],
  ["blank first", "reject"],
  ["projection first", "reject"],
  ["copied command", "reject"],
  ["native focusout projection", "accept"],
  ["native focusout projection", "reject"],
  ["native focusout without press", "reject"],
  ["projection without press", "reject"],
  ["settled blur without press", "accept"],
  ["settled blur without press", "reject"],
  ["untrusted press", "reject"],
  ["secondary button", "reject"],
  ["prevented press", "reject"],
  ["focusable press target", "reject"],
  ["external focus", "accept"],
  ["external focus", "reject"],
] as const)("limits atomic dismissal to a trusted page blank (%s, %s)", async (ordering, response) => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const listeners = vi.spyOn(document, "addEventListener");
  const onCommand = vi.fn<(command: WidgetCommand) => void>();
  const onOpen = vi.fn<(open: boolean) => void>();
  const onQuery = vi.fn<(query: string) => void>();
  const onSelection = vi.fn<(id: string) => void>();
  function Host({ revision }: { revision: number }) {
    const [open, setOpen] = useState(true);
    const [query, setQuery] = useState("");
    return <><ComboProduct revision={revision} onCommand={onCommand} copyCommand={ordering === "copied command"} options={{
      open, query, selectedId: "maple",
      onOpenChange(next) {
        onOpen(next);
        if (response === "accept") setOpen(next);
      },
      onQueryChange(next) { onQuery(next); setQuery(next); },
      onSelectionChange: onSelection,
    }} /><button>Outside</button></>;
  }
  const view = render(<Host revision={0} />);
  const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Font" });
  const outside = screen.getByRole("button", { name: "Outside" });
  await act(async () => {
    input.focus();
    fireEvent.input(input, { target: { value: "plex" }, data: "x", inputType: "insertText" });
  });
  input.setSelectionRange(1, 3, "backward");
  expect(input).toHaveValue("plex");
  expect(input).toHaveFocus();
  onCommand.mockClear();
  onQuery.mockClear();
  const refocus = vi.spyOn(input, "focus");

  const settledBlur = ordering === "settled blur without press";
  const nativeProjection = ordering === "native focusout projection" || ordering === "native focusout without press";
  const noPress = settledBlur || ordering === "projection without press" || ordering === "native focusout without press";
  const projectAfterExit = settledBlur || ordering === "blank first";
  if (ordering === "external focus") outside.focus();
  else {
    if (!noPress) {
      const capture = listeners.mock.calls.find(([name, , options]) => name === "mousedown" && options === true)?.[1];
      const target = ordering === "focusable press target" ? outside : document.documentElement;
      (capture as EventListener | undefined)?.({
        isTrusted: ordering !== "untrusted press",
        button: ordering === "secondary button" ? 2 : 0,
        defaultPrevented: ordering === "prevented press",
        composedPath: () => [target, document.documentElement, document, window],
      } as unknown as MouseEvent);
    }
    if (nativeProjection) {
      document.addEventListener("focusout", () => view.rerender(<Host revision={1} />), {
        capture: true, once: true,
      });
    }
    input.blur();
    if (!nativeProjection && !projectAfterExit) view.rerender(<Host revision={1} />);
  }
  await act(async () => {});
  if (projectAfterExit) view.rerender(<Host revision={1} />);

  const trustedBlank = ordering === "blank first" || ordering === "projection first"
    || ordering === "copied command" || ordering === "native focusout projection";
  const ordinaryExit = ordering === "external focus" || settledBlur;
  const confirmsExit = ordinaryExit || trustedBlank;
  const closes = confirmsExit && response === "accept";
  const dismissals = onCommand.mock.calls.flatMap(([command]) => command.type === "dismiss" ? [command] : []);
  expect(dismissals).toStrictEqual(confirmsExit ? [{
    type: "dismiss", targetId: "font-content",
    ...(trustedBlank ? { source: "outside-combobox-blank" } : {}),
  }] : []);
  if (confirmsExit) {
    expect(Reflect.ownKeys(dismissals[0]!)).toEqual(trustedBlank
      ? ["type", "targetId", "source"] : ["type", "targetId"]);
  }
  expect(onOpen.mock.calls).toEqual(confirmsExit ? [[false]] : []);
  expect(onSelection).not.toHaveBeenCalled();
  if (ordinaryExit) expect(onQuery.mock.calls).toEqual(closes ? [[""], ["Maple Mono"]] : [[""]]);
  else expect(onQuery.mock.calls).toEqual(closes ? [[""]] : []);
  expect(input).toHaveAttribute("aria-expanded", String(!closes));
  expect(input).toHaveValue(closes || ordinaryExit ? "Maple Mono" : "plex");
  if (!closes && !ordinaryExit) {
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 3, "backward"]);
  }
  if (confirmsExit) {
    expect(refocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(ordering === "external focus" ? outside : document.body);
  } else expect(input).toHaveFocus();
});
