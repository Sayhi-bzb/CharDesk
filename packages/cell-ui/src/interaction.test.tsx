import { describe, expect, it } from "vitest";
import { resolveWheelInput, revealCommandForTarget } from "./interaction.js";
import {
  Box,
  CellUiRuntime,
  FocusManager,
  Root,
  ScrollArea,
  Text,
  commandForInput,
  createKeyInput,
  getScrollRange,
} from "./index.js";
import { List, ListItem, Overlay, Select, SelectContent, SelectItem, SelectTrigger } from "./react.js";
import { commandForGestureSignal } from "./pointer.js";
import { scrollCommandForOffset } from "./scroll.js";

const renderFixture = (scrollY = 0) => {
  const runtime = new CellUiRuntime({ viewport: { width: 20, height: 7 } });
  const frame = runtime.render(
    <Root id="root">
      <List id="actions" label="Actions" style={{ height: 3 }}>
        <ListItem id="new"><Text>New file</Text></ListItem>
        <ListItem id="open" focused selected><Text>Open file</Text></ListItem>
        <ListItem id="save" disabled><Text>Save</Text></ListItem>
      </List>
      <ScrollArea id="files" frame="bordered" scrollY={scrollY} style={{ height: 4 }}>
        <List id="file-list" label="Files">
          {['one', 'two', 'three', 'four'].map((id) => (
            <ListItem id={id} key={id}><Text>{id}</Text></ListItem>
          ))}
        </List>
      </ScrollArea>
    </Root>
  );
  return { runtime, frame };
};

it("hands boundary wheels to the browser when no Cell viewport can move", () => {
  const { runtime, frame } = renderFixture(0);
  const input = { type: "wheel" as const, point: { x: 2, y: 4 }, deltaX: 0, deltaY: -100 };
  expect(resolveWheelInput(frame, input)).toEqual({ consumed: false, command: null });
  expect(resolveWheelInput(frame, { ...input, deltaY: 100 })).toMatchObject({
    consumed: true, command: { type: "scroll", targetId: "files", scrollY: 1 },
  });
  expect(resolveWheelInput(frame, { ...input, point: { x: 2, y: 0 } }))
    .toEqual({ consumed: false, command: null });
  runtime.dispose();
});

it("measures nested viewports and passes boundary wheels to the outer scroll area", () => {
  const runtime = new CellUiRuntime({ viewport: { width: 20, height: 5 } });
  const view = (innerHeight: number, innerScrollY = 0) => <Root>
    <ScrollArea id="outer" style={{ height: 5 }}>
      <ScrollArea id="inner" scrollY={innerScrollY} style={{ height: 2 }}>
        <Box id="inner-content" style={{ height: innerHeight }}><Text>inner</Text></Box>
      </ScrollArea>
      <Box style={{ height: 10 }}><Text>outer</Text></Box>
    </ScrollArea>
  </Root>;
  const input = { type: "wheel" as const, point: { x: 1, y: 0 }, deltaX: 0, deltaY: -100 };
  const nested = runtime.render(view(6));
  expect(getScrollRange(nested, "outer").y.max).toBe(7);
  expect(resolveWheelInput(nested, input)).toEqual({ consumed: false, command: null });
  expect(resolveWheelInput(nested, { ...input, deltaY: 100 }).command?.targetId).toBe("inner");
  const innerAtEnd = runtime.render(view(6, 4));
  expect(resolveWheelInput(innerAtEnd, { ...input, deltaY: 100 }).command?.targetId).toBe("outer");
  const fits = runtime.render(view(1));
  expect(resolveWheelInput(fits, { ...input, deltaY: 100 }).command?.targetId).toBe("outer");
  const bothAtEnd = runtime.render(<Root><ScrollArea id="outer" scrollY={7} style={{ height: 5 }}>
    <ScrollArea id="inner" scrollY={4} style={{ height: 2 }}>
      <Box style={{ height: 6 }}><Text>inner</Text></Box>
    </ScrollArea>
    <Box style={{ height: 10 }}><Text>outer</Text></Box>
  </ScrollArea></Root>);
  expect(resolveWheelInput(bothAtEnd, { ...input, deltaY: 100 }))
    .toEqual({ consumed: false, command: null });
  runtime.dispose();
});

it("only captures wheel axes that can move inside a Cell viewport", () => {
  const runtime = new CellUiRuntime({ viewport: { width: 20, height: 8 } });
  const horizontal = runtime.render(<Root><ScrollArea id="horizontal" style={{ width: 10, height: 3 }}>
    <Box style={{ width: 20, height: 1 }}><Text>wide</Text></Box>
  </ScrollArea></Root>);
  const point = { x: 1, y: 1 };
  expect(horizontal.scene.entries.get("horizontal")?.scrollMetrics?.maxOffset).toMatchObject({ y: 0 });
  expect(resolveWheelInput(horizontal, { type: "wheel", point, deltaX: 0, deltaY: 100 }))
    .toEqual({ consumed: false, command: null });
  expect(resolveWheelInput(horizontal, { type: "wheel", point, deltaX: 100, deltaY: 0 }).command)
    .toMatchObject({ type: "scroll", targetId: "horizontal", scrollX: 1 });
  const stale = runtime.render(<Root><ScrollArea id="stale" scrollY={100}
    style={{ width: 10, height: 3 }}><Text>fits</Text></ScrollArea></Root>);
  expect(resolveWheelInput(stale, { type: "wheel", point, deltaX: 0, deltaY: 100 }))
    .toEqual({ consumed: false, command: null });
  runtime.dispose();
});

it("keeps the page still under a modal focus scope", () => {
  const runtime = new CellUiRuntime({ viewport: { width: 20, height: 8 } });
  const frame = runtime.render(<Root><Overlay id="dialog" label="Dialog" modal
    position={{ x: 2, y: 1 }} style={{ width: 10, height: 4 }}><Text>Content</Text></Overlay></Root>);
  const wheel = { type: "wheel" as const, deltaX: 0, deltaY: 100 };
  expect(resolveWheelInput(frame, { ...wheel, point: { x: 3, y: 2 } }))
    .toEqual({ consumed: true, command: null });
  expect(resolveWheelInput(frame, { ...wheel, point: { x: 19, y: 7 } }))
    .toEqual({ consumed: true, command: null });
  const nested = runtime.render(<Root><Overlay id="dialog" label="Dialog" modal
    position={{ x: 2, y: 1 }} style={{ width: 10, height: 4 }}>
    <Select><SelectTrigger id="trigger" label="Theme" expanded><Text>Theme</Text></SelectTrigger>
      <SelectContent id="options"><SelectItem id="dark"><Text>Dark</Text></SelectItem></SelectContent>
    </Select>
  </Overlay></Root>);
  expect(resolveWheelInput(nested, { ...wheel, point: { x: 19, y: 7 } }))
    .toEqual({ consumed: true, command: null });
  runtime.dispose();
});

it("reveals focus through every enclosing scroll viewport", () => {
  const runtime = new CellUiRuntime({ viewport: { width: 20, height: 3 } });
  const frame = runtime.render(<Root><ScrollArea id="outer" style={{ height: 3 }}>
    <Box style={{ height: 2 }}><Text>before</Text></Box>
    <ScrollArea id="inner" style={{ height: 2 }}>
      <List id="rows" label="Rows">
        {Array.from({ length: 5 }, (_, index) => <ListItem id={`row-${index}`} key={index}><Text>{index}</Text></ListItem>)}
      </List>
    </ScrollArea>
  </ScrollArea></Root>);
  expect(revealCommandForTarget(frame, "row-4")).toEqual({
    type: "focus",
    targetId: "row-4",
    reveal: { targetId: "inner", scrollX: 0, scrollY: 3 },
    reveals: [
      { targetId: "inner", scrollX: 0, scrollY: 3 },
      { targetId: "outer", scrollX: 0, scrollY: 1 },
    ],
  });
  const row = frame.scene.entries.get("row-4")!;
  const entries = new Map(frame.scene.entries).set(row.id, {
    ...row, layoutBounds: { ...row.layoutBounds, y: row.layoutBounds.y - 0.5 },
  });
  expect(revealCommandForTarget({ ...frame, scene: { ...frame.scene, entries } }, "row-4")).toEqual({
    type: "focus",
    targetId: "row-4",
    reveal: { targetId: "inner", scrollX: 0, scrollY: 2.5 },
    reveals: [
      { targetId: "inner", scrollX: 0, scrollY: 2.5 },
      { targetId: "outer", scrollX: 0, scrollY: 1 },
    ],
  });
  runtime.dispose();
});

it("truncates absolute scroll requests and preserves fractional content-drag deltas", () => {
  const { runtime, frame } = renderFixture();
  try {
    const focus = new FocusManager();
    focus.sync(frame.tree, "one");
    expect(scrollCommandForOffset(frame, "files", { x: 0, y: 1.75 })).toEqual({
      type: "scroll", targetId: "files", scrollX: 0, scrollY: 1,
    });
    expect(commandForGestureSignal(frame, {
      kind: "scroll", phase: "update", targetId: "files", pointerId: 1,
      point: { x: 2, y: 4 }, delta: { x: 0, y: -1.75 },
    }, focus)).toEqual({ type: "scroll", targetId: "files", scrollX: 0, scrollY: 1.75 });
  } finally {
    runtime.dispose();
  }
});

describe("cell interaction", () => {
  it("maps pointer and keyboard input to one stable command and skips disabled items", () => {
    const { runtime, frame } = renderFixture();
    const focus = new FocusManager();
    focus.sync(frame.tree, "open");

    expect(commandForInput(createKeyInput({ key: "ArrowDown" }), frame, focus))
      .toEqual({ type: "focus", targetId: "one" });
    expect(commandForInput(createKeyInput({ key: "Enter" }), frame, focus))
      .toEqual({ type: "activate", targetId: "open" });
    expect(commandForInput({
      type: "pointer", phase: "up", point: { x: 3, y: 1 }, button: 0,
    }, frame, focus))
      .toEqual({ type: "activate", targetId: "open" });
    runtime.dispose();
  });

  it("distinguishes key phase, repeat, modifiers, and composition", () => {
    const { runtime, frame } = renderFixture();
    const focus = new FocusManager();
    focus.sync(frame.tree, "open");

    expect(commandForInput(createKeyInput({
      key: "ArrowDown",
      phase: "up",
    }), frame, focus)).toBeNull();
    expect(commandForInput(createKeyInput({
      key: "ArrowDown",
      repeat: true,
    }), frame, focus)).toEqual({ type: "focus", targetId: "one" });
    expect(commandForInput(createKeyInput({
      key: "Enter",
      repeat: true,
    }), frame, focus)).toBeNull();
    expect(commandForInput(createKeyInput({
      key: "ArrowDown",
      modifiers: { ctrl: true },
    }), frame, focus)).toBeNull();
    expect(commandForInput(createKeyInput({
      key: "Enter",
      composing: true,
    }), frame, focus)).toBeNull();
    runtime.dispose();
  });

  it("clamps scroll commands to the Cell content range", () => {
    const { runtime, frame } = renderFixture();
    const focus = new FocusManager();
    focus.sync(frame.tree, "one");
    expect(getScrollRange(frame, "files")).toEqual({
      x: { min: 0, max: 0 },
      y: { min: 0, max: 2 },
    });
    expect(commandForInput(
      { type: "wheel", point: { x: 2, y: 4 }, deltaX: 0, deltaY: 100 },
      frame,
      focus
    )).toEqual({ type: "scroll", targetId: "files", scrollX: 0, scrollY: 1 });
    runtime.dispose();
  });

  it("marks keyboard page scrolls with their focus movement", () => {
    const { runtime, frame } = renderFixture();
    const focus = new FocusManager();
    focus.sync(frame.tree, "one");
    expect(commandForInput(createKeyInput({ key: "PageDown" }), frame, focus))
      .toEqual({
        type: "scroll",
        targetId: "files",
        scrollX: 0,
        scrollY: 2,
        page: { direction: 1, cellCount: 2 },
      });
    runtime.dispose();
  });

  it("keeps page metadata at a clamped boundary and steps wheel input from the visible offset", () => {
    const { runtime, frame } = renderFixture(2);
    const stale = renderFixture(999);
    const focus = new FocusManager();
    try {
      focus.sync(frame.tree, "four");
      expect(commandForInput(createKeyInput({ key: "PageDown" }), frame, focus)).toEqual({
        type: "scroll", targetId: "files", scrollX: 0, scrollY: 2,
        page: { direction: 1, cellCount: 2 },
      });
      expect(commandForInput(createKeyInput({ key: "PageUp" }), stale.frame, focus)).toEqual({
        type: "scroll", targetId: "files", scrollX: 0, scrollY: 2,
        page: { direction: -1, cellCount: 2 },
      });
      expect(resolveWheelInput(stale.frame, {
        type: "wheel", point: { x: 2, y: 4 }, deltaX: 0, deltaY: -0.125,
      })).toEqual({
        consumed: true, command: { type: "scroll", targetId: "files", scrollX: 0, scrollY: 1 },
      });
    } finally {
      runtime.dispose();
      stale.runtime.dispose();
    }
  });

  it("reveals an arrow-focused item with the same command", () => {
    const { runtime, frame } = renderFixture();
    const focus = new FocusManager();
    focus.sync(frame.tree, "two");
    expect(commandForInput(createKeyInput({ key: "ArrowDown" }), frame, focus))
      .toEqual({
        type: "focus",
        targetId: "three",
        reveal: { targetId: "files", scrollX: 0, scrollY: 1 },
      });
    runtime.dispose();
  });

  it("projects list semantics from the same frame without DOM-per-cell", () => {
    const { runtime, frame } = renderFixture();
    expect(frame.semantics.nodes).toHaveLength(9);
    expect(frame.semantics.nodes.get("actions")).toMatchObject({
      role: "listbox",
      label: "Actions",
      activeDescendantId: "open",
    });
    expect(frame.semantics.nodes.get("open")).toMatchObject({
      role: "option",
      label: "Open file",
      focused: true,
      selected: true,
      actions: ["focus", "activate"],
    });
    expect(frame.semantics.nodes.get("save")).toMatchObject({
      disabled: true,
      actions: [],
    });
    runtime.dispose();
  });

  it("scopes modal focus, dismisses outside input, and restores the trigger", () => {
    const runtime = new CellUiRuntime({ viewport: { width: 20, height: 7 } });
    const render = (open: boolean) => runtime.render(
      <Root id="root">
        <List id="launchers" label="Launchers" style={{ height: 1 }}>
          <ListItem id="launcher" focused><Text>Commands</Text></ListItem>
        </List>
        <Box id="clipped" frame="bordered" style={{ width: 8, height: 3 }}>
          <Text>Workspace</Text>
          {open ? (
            <Overlay
              id="palette"
              label="Command palette"
              position={{ x: 3, y: 1 }}
              frame="bordered"
              style={{ width: 14, height: 4 }}
            >
              <List id="commands" label="Commands">
                <ListItem id="command-a" focused><Text>Alpha</Text></ListItem>
                <ListItem id="command-b"><Text>Beta</Text></ListItem>
              </List>
            </Overlay>
          ) : null}
        </Box>
      </Root>
    );
    const focus = new FocusManager();
    const closed = render(false);
    focus.sync(closed.tree, "launcher");
    expect(focus.focusedId).toBe("launcher");

    const opened = render(true);
    focus.sync(opened.tree);
    expect(focus.focusedId).toBe("command-a");
    expect(commandForInput(createKeyInput({ key: "ArrowDown" }), opened, focus))
      .toEqual({ type: "focus", targetId: "command-b" });
    expect(commandForInput(createKeyInput({ key: "Escape" }), opened, focus))
      .toEqual({ type: "dismiss", targetId: "palette" });
    expect(commandForInput(
      { type: "pointer", phase: "down", point: { x: 19, y: 6 }, button: 0 },
      opened,
      focus
    )).toEqual({ type: "dismiss", targetId: "palette" });
    expect(commandForInput(
      { type: "semantic", targetId: "launcher", action: "activate" },
      opened,
      focus
    )).toBeNull();
    expect(opened.semantics.roots).toEqual(["palette"]);
    expect(opened.semantics.nodes.get("palette")).toMatchObject({
      role: "dialog",
      modal: true,
    });

    focus.sync(closed.tree);
    expect(focus.focusedId).toBe("launcher");
    runtime.dispose();
  });
});
