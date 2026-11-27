import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it } from "vitest";
import { SemanticDom, useCellCheckboxState, useCellRadioState, useCellToggleState } from "./browser.js";
import { CellUiRuntime, Root, Checkbox, RadioGroup, RadioItem, Text, Toggle } from "./index.js";

afterEach(cleanup);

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
