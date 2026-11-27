import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";
import { SemanticDom, useCellAccordionState, useCellButtonAction, useCellCheckboxState, useCellRadioState, useCellTabsState, useCellToggleState } from "./browser.js";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Button, CellUiRuntime, Root, Checkbox, RadioGroup, RadioItem, Tab, TabPanel, Tabs, Text, Toggle } from "./index.js";

afterEach(cleanup);

it("runs a shared Button command once through Canvas, semantic click, and Agent press", async () => {
  const runtime = new CellUiRuntime({ viewport: { width: 24, height: 4 } });
  const agent = createAgent();
  let resolveAction: () => void = () => {};
  const pendingAction = () => new Promise<void>((resolve) => { resolveAction = resolve; });
  const action = vi.fn<() => unknown>().mockImplementationOnce(pendingAction).mockImplementationOnce(pendingAction);
  let dispatchCanvas = () => {};

  function Save({ disabled }: { disabled: boolean }) {
    const save = useCellButtonAction("save", { disabled, onActivate: action });
    dispatchCanvas = () => save.dispatch({ type: "activate", targetId: "save" });
    const frame = runtime.render(<Root><Button id="save" disabled={disabled}><Text>Save now</Text></Button></Root>);
    return <SemanticDom
      snapshot={frame.semantics}
      renderSemanticNode={save.renderSemanticNode}
      onAction={(targetId, type) => {
        if (type === "activate") save.dispatch({ targetId, type });
      }}
    />;
  }

  const view = render(<Save disabled={false} />);
  try {
    const button = screen.getByRole("button", { name: "Save now" });
    const [{ ref }] = await agent.query({ text: "Save now" });
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, actions: expect.arrayContaining(["press"]) })]));
    act(dispatchCanvas);
    expect(action).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("aria-busy", "true");
    fireEvent.click(button);
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => resolveAction());
    expect(button).not.toHaveAttribute("aria-busy");

    fireEvent.click(button);
    expect(action).toHaveBeenCalledTimes(2);
    await act(async () => resolveAction());
    await act(async () => {
      expect(await agent.act({ steps: [{ ref, action: "press" }] })).toMatchObject({ ok: true });
    });
    expect(action).toHaveBeenCalledTimes(3);

    view.rerender(<Save disabled />);
    expect(screen.getByRole("button", { name: "Save now" })).toBe(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    act(dispatchCanvas);
    expect(await agent.act({ steps: [{ ref, action: "press" }] })).toMatchObject({ ok: false });
    expect(action).toHaveBeenCalledTimes(3);
  } finally {
    view.unmount();
    runtime.dispose();
  }
});

it("shares SDK state across Cell commands, the semantic node, and official Agent actions", async () => {
  const runtime = new CellUiRuntime({ viewport: { width: 24, height: 4 } });
  const agent = createAgent({ allow: (step) => step.args?.[0] === false });

  function Controls() {
    const bold = useCellToggleState("bold");
    const autosave = useCellCheckboxState("autosave");
    const frame = runtime.render(
      <Root>
        <Toggle id="bold" label="Bold" pressed={bold.pressed}><Text>Bold</Text></Toggle>
        <Checkbox id="autosave" label="Autosave" checked={autosave.checked}><Text>Autosave</Text></Checkbox>
      </Root>,
    );
    return <SemanticDom
      snapshot={frame.semantics}
      renderSemanticNode={(node, element) => node.id === "bold"
        ? bold.renderSemanticNode(node, element)
        : autosave.renderSemanticNode(node, element)}
      onAction={(id, action) => {
        if (action !== "activate") return;
        const command = { type: "activate", targetId: id } as const;
        bold.dispatch(command);
        autosave.dispatch(command);
      }}
    />;
  }

  const screenView = render(<Controls />);
  try {
    const bold = screen.getByRole("button", { name: "Bold" });
    const autosave = screen.getByRole("checkbox", { name: "Autosave" });
    const snapshot = agent.snapshot();
    const toggleRef = snapshot.find(({ label }) => label === "Bold")!.ref;
    const checkboxRef = snapshot.find(({ label }) => label === "Autosave")!.ref;
    expect(await agent.query({ text: "Bold" })).toEqual([expect.objectContaining({ ref: toggleRef })]);

    fireEvent.click(bold);
    fireEvent.click(autosave);
    expect(bold).toHaveAttribute("aria-pressed", "true");
    expect(autosave).toHaveAttribute("aria-checked", "true");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: toggleRef, pressed: true }),
      expect.objectContaining({ ref: checkboxRef, checked: true }),
    ]));

    await act(async () => {
      expect(await agent.act({ steps: [
        { ref: toggleRef, action: "setPressed", args: [false] },
        { ref: checkboxRef, action: "setChecked", args: [false] },
      ] })).toMatchObject({ ok: true });
      expect(await agent.act({ steps: [
        { ref: toggleRef, action: "setPressed", args: [true] },
      ] })).toMatchObject({ ok: false });
    });
    expect(bold).toHaveAttribute("aria-pressed", "false");
    expect(autosave).toHaveAttribute("aria-checked", "false");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: toggleRef, pressed: false }),
      expect.objectContaining({ ref: checkboxRef, checked: false }),
    ]));
  } finally {
    screenView.unmount();
    runtime.dispose();
  }
});

it("uses the SDK radio group for Cell selection and Agent updates", async () => {
  const runtime = new CellUiRuntime({ viewport: { width: 26, height: 4 } });
  const agent = createAgent();
  const items = [
    { id: "light", value: "light", label: "Light" },
    { id: "dark", value: "dark", label: "Dark" },
    { id: "system", value: "system", label: "System", disabled: true },
  ];

  function Appearance() {
    const radio = useCellRadioState(items, { groupId: "theme", defaultValue: "light" });
    const frame = runtime.render(
      <Root><RadioGroup id="theme" label="Appearance" value={radio.value}>
        {radio.items.map(({ id, value, label, disabled }) =>
          <RadioItem id={id} key={id} value={value} disabled={disabled}><Text>{label}</Text></RadioItem>)}
      </RadioGroup></Root>,
    );
    return <SemanticDom
      snapshot={frame.semantics}
      renderSemanticNode={radio.renderSemanticNode}
      onAction={(id, action) => {
        if (action === "activate") radio.dispatch({ type: "activate", targetId: id });
      }}
    />;
  }

  const view = render(<Appearance />);
  try {
    const ref = agent.snapshot().find(({ label }) => label === "Appearance")!.ref;
    const dark = screen.getByRole("radio", { name: "Dark" });
    const light = screen.getByRole("radio", { name: "Light" });
    expect(await agent.query({ within: ref })).toEqual([expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ value: "dark" })]),
    })]);

    fireEvent.click(dark);
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, value: "dark" })]));
    await act(async () => {
      expect(await agent.act({ steps: [{ ref, action: "setValue", args: ["system"] }] })).toMatchObject({ ok: false });
      expect(await agent.act({ steps: [{ ref, action: "setValue", args: ["light"] }] })).toMatchObject({ ok: true });
    });
    expect(light).toHaveAttribute("aria-checked", "true");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, value: "light" })]));
  } finally {
    view.unmount();
    runtime.dispose();
  }
});

it("uses one SDK tab state for the Cell panel and official Agent", async () => {
  const runtime = new CellUiRuntime({ viewport: { width: 28, height: 7 } });
  const agent = createAgent();
  const items = [
    { id: "code", label: "Code", panelId: "code-panel" },
    { id: "preview", label: "Preview", panelId: "preview-panel" },
  ];
  function Views() {
    const tabs = useCellTabsState(items, { listId: "views", defaultSelectedId: "code" });
    const selected = items.find(({ id }) => id === tabs.selectedId);
    const frame = runtime.render(
      <Root>
        <Tabs id="views" label="Views" orientation="horizontal">
          {items.map(({ id, label, panelId }) => <Tab id={id} key={id} controlsId={panelId}
            selected={tabs.selectedId === id}><Text>{label}</Text></Tab>)}
        </Tabs>
        {selected && <TabPanel id={selected.panelId} labelledById={selected.id}><Text>{selected.label}</Text></TabPanel>}
      </Root>,
    );
    return <SemanticDom snapshot={frame.semantics} renderSemanticNode={tabs.renderSemanticNode}
      onAction={(id, action) => {
        if (action === "activate") tabs.dispatch({ type: "activate", targetId: id });
      }} />;
  }

  const view = render(<Views />);
  try {
    const ref = agent.snapshot().find(({ label }) => label === "Views")!.ref;
    expect(await agent.query({ within: ref })).toEqual([expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ value: "preview" })]),
    })]);
    const code = screen.getByRole("tab", { name: "Code" });
    const preview = screen.getByRole("tab", { name: "Preview" });
    expect(code).toHaveAttribute("aria-controls", "cell-semantic-code-panel");
    await act(async () => { fireEvent.click(preview); });
    expect(screen.getByRole("tab", { name: "Code" })).toBe(code);
    expect(code).toHaveAttribute("aria-controls", "cell-semantic-code-panel");
    expect(preview).toHaveAttribute("aria-controls", "cell-semantic-preview-panel");
    expect(document.getElementById("cell-semantic-code-panel")).toBeNull();
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Preview");
    expect(agent.snapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ ref, value: "preview" })]));
    await act(async () => {
      expect(await agent.act({ steps: [{ ref, action: "setValue", args: ["code"] }] })).toMatchObject({ ok: true });
    });
    expect(screen.getByRole("tab", { name: "Code" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Code");
    expect(preview).toHaveAttribute("aria-controls", "cell-semantic-preview-panel");
    expect(document.getElementById("cell-semantic-preview-panel")).toBeNull();
  } finally {
    view.unmount();
    runtime.dispose();
  }
});

it("keeps SDK Accordion expansion shared by Cell triggers and official Agent", async () => {
  const runtime = new CellUiRuntime({ viewport: { width: 30, height: 8 } });
  const agent = createAgent();
  const items = [
    { id: "general", triggerId: "general-trigger", label: "General" },
    { id: "advanced", triggerId: "advanced-trigger", label: "Advanced" },
  ];
  function Settings() {
    const accordion = useCellAccordionState(items);
    const frame = runtime.render(
      <Root><Accordion id="settings">
        {items.map(({ id, triggerId, label }) => (
          <AccordionItem key={id} id={id} expanded={accordion.value.includes(id)}>
            <AccordionTrigger id={triggerId}><Text>{label}</Text></AccordionTrigger>
            <AccordionContent><Text>{label} settings</Text></AccordionContent>
          </AccordionItem>
        ))}
      </Accordion></Root>,
    );
    return <SemanticDom snapshot={frame.semantics} renderSemanticNode={accordion.renderSemanticNode}
      onAction={(triggerId, action) => {
        const item = items.find((candidate) => candidate.triggerId === triggerId);
        if (item && (action === "expand" || action === "collapse")) {
          accordion.dispatch({ type: "set-expanded", targetId: item.id, expanded: action === "expand" });
        }
      }} />;
  }

  const view = render(<Settings />);
  try {
    const entry = agent.snapshot().find(({ component }) => component === "accordion");
    expect(entry).toBeDefined();
    const ref = entry!.ref;
    expect(await agent.query({ within: ref })).toEqual([expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ value: "advanced" })]),
    })]);
    const general = screen.getByRole("button", { name: "General" });
    fireEvent.click(general);
    expect(general).toHaveAttribute("aria-expanded", "true");
    await act(async () => {
      expect(await agent.act({ steps: [{ ref, action: "open", args: ["advanced"] }] })).toMatchObject({ ok: true });
    });
    expect(screen.getByRole("button", { name: "Advanced" })).toHaveAttribute("aria-expanded", "true");
    expect(general).toHaveAttribute("aria-expanded", "true");
  } finally {
    view.unmount();
    runtime.dispose();
  }
});
