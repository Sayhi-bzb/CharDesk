import type { WidgetId } from "./types.js";

type MenuItem = Readonly<{ id: WidgetId; disabled?: boolean; submenu?: boolean }>;

type MenuIntent =
  | Readonly<{ type: "hover" | "activate" | "activate-leaf" | "enter-submenu"; targetId: WidgetId | null }>
  | Readonly<{ type: "leave-submenu" | "parent-close" | "switch-parent" }>;

type MenuEffect =
  | Readonly<{ type: "activate"; focusId: WidgetId }>
  | Readonly<{ type: "open-submenu"; targetId: WidgetId; reason: "trigger-hover" | "trigger-press" }>
  | Readonly<{ type: "close-submenu"; reason: "back" | "parent-close" | "submenu-switch" }>;

const closeReasons = {
  "leave-submenu": "back",
  "parent-close": "parent-close",
  "switch-parent": "submenu-switch",
} as const;

export function menuCommandEffect(intent: MenuIntent, items: readonly MenuItem[]): MenuEffect | null {
  if (!("targetId" in intent)) return { type: "close-submenu", reason: closeReasons[intent.type] };
  const item = items.find(({ id, disabled }) => id === intent.targetId && !disabled);
  if (!item) return null;
  if (intent.type === "activate-leaf") return { type: "activate", focusId: item.id };
  if (item.submenu) return {
    type: "open-submenu",
    targetId: item.id,
    reason: intent.type === "hover" ? "trigger-hover" : "trigger-press",
  };
  if (intent.type === "hover") return { type: "close-submenu", reason: "submenu-switch" };
  return intent.type === "activate" ? { type: "activate", focusId: item.id } : null;
}
