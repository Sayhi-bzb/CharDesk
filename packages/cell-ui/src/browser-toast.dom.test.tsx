import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CellOverlayHost } from "./browser-overlay-host.js";
import { CellToastViewport, useCellToastState } from "./browser-toast.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function Fixture() {
  const state = useCellToastState();
  return <CellOverlayHost>
    <button onClick={() => state.push({ id: "saved", content: "Saved", durationMs: 1000 })}>Notify</button>
    <button onClick={() => state.push({ id: "other", content: "Other" })}>Keep notice</button>
    <button onClick={() => state.push({ id: "saved", content: "Updated", durationMs: 1000 })}>Replace notice</button>
    <button onClick={() => state.push({ id: "saved", content: <button>Longer</button>, durationMs: 2000 })}>Extend notice</button>
    <button onClick={() => state.push({ id: "saved", content: "Persistent", durationMs: 0 })}>Make persistent</button>
    <button onClick={() => state.dismiss("other")}>Dismiss notice</button>
    <CellToastViewport state={state} />
  </CellOverlayHost>;
}

it("portals timed feedback without moving focus", async () => {
  vi.useFakeTimers();
  render(<Fixture />);
  const button = screen.getByRole("button", { name: "Notify" });
  button.focus();
  act(() => button.click());
  expect(screen.getByRole("status").closest("[data-cell-overlay-host]")).not.toBeNull();
  expect(document.activeElement).toBe(button);
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByRole("status")).toBeNull();
});

it("moves a replacement to the end without restarting its unchanged duration", () => {
  vi.useFakeTimers();
  render(<Fixture />);
  const click = (name: string) => act(() => screen.getByRole("button", { name }).click());
  const notices = () => screen.getAllByRole("status").map((item) => item.textContent);

  click("Notify");
  act(() => vi.advanceTimersByTime(500));
  click("Keep notice");
  expect(notices()).toEqual(["Saved", "Other"]);
  click("Replace notice");
  expect(notices()).toEqual(["Other", "Updated"]);
  act(() => vi.advanceTimersByTime(500));
  expect(notices()).toEqual(["Other"]);
  click("Dismiss notice");
  expect(screen.queryByRole("status")).toBeNull();
});

it("restarts a changed duration and keeps counting during hover and focus", () => {
  vi.useFakeTimers();
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  act(() => vi.advanceTimersByTime(500));
  const extend = screen.getByRole("button", { name: "Extend notice" });
  extend.focus();
  fireEvent.click(extend);
  const notice = screen.getByRole("status");
  expect(document.activeElement).toBe(extend);
  fireEvent.pointerEnter(notice);
  const action = screen.getByRole("button", { name: "Longer" });
  action.focus();
  expect(document.activeElement).toBe(action);
  act(() => vi.advanceTimersByTime(1999));
  expect(notice.textContent).toBe("Longer");
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("status")).toBeNull();
});

it("clears the prior timeout when a replacement becomes persistent", () => {
  vi.useFakeTimers();
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  act(() => vi.advanceTimersByTime(500));
  fireEvent.click(screen.getByRole("button", { name: "Make persistent" }));
  act(() => vi.advanceTimersByTime(10_000));
  expect(screen.getByRole("status").textContent).toBe("Persistent");
});
