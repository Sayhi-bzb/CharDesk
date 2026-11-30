import { expect, it } from "vitest";
import { menuCommandEffect } from "./menu-interaction.js";

const items = [
  { id: "export", submenu: true },
  { id: "save" },
  { id: "locked", submenu: true, disabled: true },
];

it("maps menu input from pointer, activation and keyboard to one child effect", () => {
  expect(menuCommandEffect({ type: "hover", targetId: "export" }, items))
    .toEqual({ type: "open-submenu", targetId: "export", reason: "trigger-hover" });
  for (const type of ["activate", "enter-submenu"] as const) {
    expect(menuCommandEffect({ type, targetId: "export" }, items))
      .toEqual({ type: "open-submenu", targetId: "export", reason: "trigger-press" });
    expect(menuCommandEffect({ type, targetId: "locked" }, items)).toBeNull();
  }
  expect(menuCommandEffect({ type: "hover", targetId: "save" }, items))
    .toEqual({ type: "close-submenu", reason: "submenu-switch" });
  expect(menuCommandEffect({ type: "hover", targetId: null }, items)).toBeNull();
  expect(menuCommandEffect({ type: "enter-submenu", targetId: "save" }, items)).toBeNull();
});

it("keeps focus targets and close reasons independent of the host", () => {
  expect(menuCommandEffect({ type: "activate", targetId: "save" }, items))
    .toEqual({ type: "activate", focusId: "save" });
  expect(menuCommandEffect({ type: "activate-leaf", targetId: "export" }, items))
    .toEqual({ type: "activate", focusId: "export" });
  expect(menuCommandEffect({ type: "activate-leaf", targetId: "missing" }, items)).toBeNull();
  expect(menuCommandEffect({ type: "leave-submenu" }, items))
    .toEqual({ type: "close-submenu", reason: "back" });
  expect(menuCommandEffect({ type: "parent-close" }, items))
    .toEqual({ type: "close-submenu", reason: "parent-close" });
  expect(menuCommandEffect({ type: "switch-parent" }, items))
    .toEqual({ type: "close-submenu", reason: "submenu-switch" });
});
