import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";
import { Field, Root, Select, SelectContent, SelectItem, SelectTrigger, Text, Tooltip } from "@chardesk/cell-ui";
import { CellSurface, useCellSelectState } from "@chardesk/cell-ui/browser";

const choices = [{ id: "first", label: "First" }, { id: "second", label: "Second" }];

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("binds Field and SDK Select to the original trigger through the public consumer API", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const changed = vi.fn();
  function Example({ error, disabled }: { error?: string; disabled?: boolean }) {
    const select = useCellSelectState("choice", choices, { defaultSelectedId: "first", disabled, onSelectionChange: changed });
    return <CellSurface viewport={{ width: 36, height: 10 }} focusedId={select.focusedId}
      onCommand={select.dispatch} renderSemanticNode={select.renderSemanticNode}>
      <Root>
        <Field id="field" label="Choice" error={error}>
          <Select>
            <SelectTrigger id={select.triggerId} expanded={select.open} disabled={disabled}
              controlsId={select.open ? select.contentId : undefined}>
              <Text>{select.selectedItem?.label}</Text>
            </SelectTrigger>
            <SelectContent id={select.contentId} label="Choices" open={select.open}>
              {choices.map(({ id, label }) =>
                <SelectItem key={id} id={id} selected={id === select.selectedId}><Text>{label}</Text></SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Tooltip id="tip" targetId={select.triggerId} text="Help" />
      </Root>
    </CellSurface>;
  }

  const view = render(<Example error="Required" />);
  const trigger = screen.getByRole("button", { name: "Choice" });
  expect(trigger.tagName).toBe("DIV");
  trigger.focus();
  await waitFor(() => expect(trigger).toHaveAttribute("aria-describedby", "cell-semantic-field-error cell-semantic-tip"));
  expect(trigger).toHaveAttribute("aria-labelledby", "cell-semantic-field-label");
  expect(trigger).toHaveAttribute("aria-invalid", "true");
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
  expect(trigger).toHaveAttribute("aria-controls", "cell-semantic-choice-content");
  expect(await screen.findByRole("listbox", { name: "Choices" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("option", { name: "Second" }));
  await waitFor(() => expect(changed).toHaveBeenLastCalledWith("second"));

  const agent = createAgent();
  const entry = (await agent.query({ text: "Choice", kind: "select" }));
  expect(entry).toEqual([expect.objectContaining({ component: "select", value: "second" })]);
  const [{ ref }] = Array.isArray(entry) ? entry : [];
  await act(async () => {
    expect(await agent.act({ steps: [{ ref, action: "setValue", args: ["first"] }] })).toMatchObject({ ok: true });
  });
  await waitFor(() => expect(changed).toHaveBeenLastCalledWith("first"));

  view.rerender(<Example error="Required" disabled />);
  expect(trigger).toHaveAttribute("aria-disabled", "true");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Choice" })).toBe(trigger);
  view.rerender(<Example />);
  expect(screen.queryByRole("alert")).toBeNull();
  trigger.focus();
  await waitFor(() => expect(trigger).toHaveAttribute("aria-describedby", "cell-semantic-tip"));
  expect(trigger).not.toHaveAttribute("aria-invalid");
  expect(screen.getByRole("button", { name: "Choice" })).toBe(trigger);
});
