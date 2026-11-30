import { createOverlays } from "@ui-sdk/core/overlays";
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect,
  useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  resolveCellAnchorRect, resolveCellOverlayContentRect, resolveCellSurfaceContentRect,
} from "./browser-surface-geometry.js";
import { outsideOverlayEffect } from "./overlay-interaction.js";

export type CellOverlayDismissReason = "escape" | "outside";
export type CellOverlayPlacement = "bottom-start" | "top-start" | "right-start" | "right-item" | "center" | "right";

type OverlayEntry = Readonly<{
  element: HTMLElement;
  anchor: Element | null;
  modal: boolean;
  closeOnOutsideClick: boolean;
  onDismiss: (reason: CellOverlayDismissReason) => void;
}>;
type OverlayHost = Readonly<{
  layer: HTMLElement | null;
  register: (entry: OverlayEntry) => () => void;
}>;

const OverlayHostContext = createContext<OverlayHost | null>(null);

export function useCellOverlayLayer(): HTMLElement | null {
  const host = useContext(OverlayHostContext);
  if (!host) throw new Error("Cell overlay content requires CellOverlayHost.");
  return host.layer;
}

export function CellOverlayHost({ children }: Readonly<{ children: ReactNode }>) {
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const [overlays] = useState(createOverlays);
  const entries = overlays.entries as () => readonly { data: OverlayEntry }[];
  const inerted = useRef(new Map<HTMLElement, boolean>());
  const syncInert = useCallback(() => {
    if (entries().some(({ data }) => data.modal)) {
      for (const child of document.body.children) {
        if (!(child instanceof HTMLElement) || child === layer || inerted.current.has(child)) continue;
        inerted.current.set(child, child.inert);
        child.inert = true;
      }
    } else {
      for (const [child, previous] of inerted.current) child.inert = previous;
      inerted.current.clear();
    }
  }, [entries, layer]);
  useEffect(() => {
    const element = document.createElement("div");
    element.dataset.cellOverlayHost = "";
    Object.assign(element.style, {
      position: "fixed", inset: "0", pointerEvents: "none",
      zIndex: "var(--cell-overlay-layer, 1000)",
    });
    document.body.append(element);
    setLayer(element);
    return () => element.remove();
  }, []);
  const register = useCallback((entry: OverlayEntry) => {
    const id = overlays.mount("cell-overlay", entry, () => entry.element.isConnected);
    return () => overlays.unmount(id);
  }, [overlays]);
  useLayoutEffect(() => {
    const sync = () => {
      entries().forEach(({ data }, index) => {
        data.element.style.zIndex = String(index + 1);
      });
      syncInert();
    };
    sync();
    const unsubscribe = overlays.subscribe(sync);
    const observer = new MutationObserver(syncInert);
    observer.observe(document.body, { childList: true });
    return () => {
      unsubscribe();
      observer.disconnect();
      for (const [child, previous] of inerted.current) child.inert = previous;
      inerted.current.clear();
    };
  }, [entries, overlays, syncInert]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const top = entries().at(-1)?.data;
      if (!top) return;
      event.preventDefault();
      event.stopPropagation();
      top.onDismiss("escape");
    };
    const pointerdown = (event: PointerEvent) => {
      const target = event.target;
      for (const { data: entry } of [...entries()].reverse()) {
        const content = resolveCellOverlayContentRect(entry.element);
        const insideContent = content
          ? event.clientX >= content.left && event.clientX < content.right
            && event.clientY >= content.top && event.clientY < content.bottom
          : target instanceof Node && entry.element.contains(target);
        const inside = insideContent || (target instanceof Node && entry.anchor?.contains(target) === true);
        const effect = outsideOverlayEffect(inside, entry);
        if (effect === "block" || effect === "dismiss-and-block") {
          event.preventDefault();
          event.stopPropagation();
        }
        if (effect === "dismiss" || effect === "dismiss-and-block") entry.onDismiss("outside");
        if (effect !== "dismiss") break;
      }
    };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("pointerdown", pointerdown, true);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("pointerdown", pointerdown, true);
    };
  }, [entries]);
  const value = useMemo(() => ({ layer, register }), [layer, register]);
  return <OverlayHostContext.Provider value={value}>{children}</OverlayHostContext.Provider>;
}

const clamp = (value: number, maximum: number) => Math.max(0, Math.min(value, maximum));

export const positionCellOverlay = (
  anchor: DOMRect | null,
  size: Readonly<{ width: number; height: number }>,
  viewport: Readonly<{ width: number; height: number }>,
  placement: CellOverlayPlacement,
  itemOffset = 0,
): Readonly<{ left: number; top: number }> => {
  const gap = 0;
  const maxX = Math.max(0, viewport.width - size.width);
  const maxY = Math.max(0, viewport.height - size.height);
  if (placement === "center" || !anchor && placement !== "right") {
    return { left: clamp((viewport.width - size.width) / 2, maxX),
      top: clamp((viewport.height - size.height) / 2, maxY) };
  }
  if (placement === "right") return { left: maxX, top: 0 };
  if (!anchor) return { left: 0, top: 0 };
  if (placement === "right-start" || placement === "right-item") {
    const left = anchor.right + gap + size.width <= viewport.width
      ? anchor.right + gap : anchor.left - size.width - gap;
    return { left: clamp(left, maxX), top: clamp(anchor.top - (placement === "right-item" ? itemOffset : 0), maxY) };
  }
  const below = anchor.bottom + gap;
  const above = anchor.top - size.height - gap;
  const top = placement === "top-start"
    ? above >= 0 ? above : below
    : below + size.height <= viewport.height ? below : above;
  return { left: clamp(anchor.left, maxX), top: clamp(top, maxY) };
};

export function CellOverlayPortal({ open, anchor, placement = "bottom-start", modal = false,
  closeOnOutsideClick = true, role, label, onDismiss, onKeyDown, children }: Readonly<{
  open: boolean;
  anchor?: Element | DOMRect | null;
  placement?: CellOverlayPlacement;
  modal?: boolean;
  closeOnOutsideClick?: boolean;
  role?: "dialog" | "alertdialog";
  label?: string;
  onDismiss: (reason: CellOverlayDismissReason) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}>) {
  const host = useContext(OverlayHostContext);
  if (!host) throw new Error("CellOverlayPortal requires CellOverlayHost.");
  const elementRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const previousFocus = useRef<HTMLElement | null>(null);
  const dismissReason = useRef<CellOverlayDismissReason | null>(null);
  const dismiss = useCallback((reason: CellOverlayDismissReason) => {
    dismissReason.current = reason;
    dismissRef.current(reason);
  }, []);
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!open || !element || !host.layer) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dismissReason.current = null;
    const anchorElement = anchor instanceof Element ? anchor : null;
    const update = () => {
      const physical = element.getBoundingClientRect();
      const content = resolveCellOverlayContentRect(element) ?? physical;
      const anchorBounds = (anchorElement && (resolveCellAnchorRect(anchorElement)
        ?? anchorElement.getBoundingClientRect()))
        ?? (anchor && "left" in anchor ? anchor : null);
      const anchorSurface = placement === "right-item" && anchorElement
        ? resolveCellSurfaceContentRect(anchorElement) : null;
      const placementAnchor = anchorBounds && anchorSurface
        ? new DOMRect(anchorSurface.left, anchorBounds.top, anchorSurface.width, anchorBounds.height)
        : anchorBounds;
      const firstItem = placement === "right-item"
        ? element.querySelector<HTMLElement>('[role="menuitem"]') : null;
      const itemOffset = firstItem
        ? Math.max(0, (resolveCellAnchorRect(firstItem)
          ?? firstItem.getBoundingClientRect()).top - content.top) : 0;
      const position = positionCellOverlay(placementAnchor, content,
        { width: window.innerWidth, height: window.innerHeight }, placement, itemOffset);
      const left = `${position.left - (content.left - physical.left)}px`;
      const top = `${position.top - (content.top - physical.top)}px`;
      const moved = element.style.left !== left || element.style.top !== top;
      element.style.left = left;
      element.style.top = top;
      element.style.pointerEvents = content === physical ? "auto" : "none";
      if (moved) element.ownerDocument.dispatchEvent(new Event("cell-overlay-position-change"));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (anchorElement) observer.observe(anchorElement);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    document.addEventListener("cell-surface-geometry-change", update);
    const unregister = host.register({ element, anchor: anchorElement, modal,
      closeOnOutsideClick, onDismiss: dismiss });
    const trapFocus = (event: KeyboardEvent) => {
      if (!modal || event.key !== "Tab" || event.defaultPrevented) return;
      const focusable = [...element.querySelectorAll<HTMLElement>(
        'button:not([disabled]),[href],input:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )].filter((target) => !target.inert && target.getClientRects().length > 0);
      if (focusable.length === 0) { event.preventDefault(); element.focus(); return; }
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      if (current < 0) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    element.addEventListener("keydown", trapFocus);
    const focusFirst = () => {
      const target = element.querySelector<HTMLElement>(
        '[data-focused="true"],[role="menuitem"],button,[tabindex="0"]',
      );
      if (!target) return false;
      target.focus({ preventScroll: true });
      return true;
    };
    const focusObserver = new MutationObserver(() => {
      if (focusFirst()) focusObserver.disconnect();
    });
    if (!focusFirst()) focusObserver.observe(element, { childList: true, subtree: true });
    return () => {
      focusObserver.disconnect();
      unregister();
      element.removeEventListener("keydown", trapFocus);
      observer.disconnect();
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("cell-surface-geometry-change", update);
      if (dismissReason.current !== "outside") {
        const target = anchorElement instanceof HTMLElement && anchorElement.isConnected
          && (anchorElement.hasAttribute("tabindex") || anchorElement.matches("button,[href],input,select,textarea"))
          ? anchorElement : previousFocus.current;
        if (target?.isConnected) target.focus({ preventScroll: true });
      }
    };
  }, [anchor, closeOnOutsideClick, dismiss, host, modal, open, placement]);
  return open && host.layer ? createPortal(
    <div ref={elementRef} data-cell-overlay-portal="" tabIndex={-1} onKeyDown={onKeyDown}
      role={role} aria-label={label} aria-modal={modal && role ? true : undefined}
      style={{ position: "fixed", pointerEvents: "auto" }}>{children}</div>, host.layer,
  ) : null;
}

export function CellPopover(props: Omit<Parameters<typeof CellOverlayPortal>[0], "modal">) {
  return <CellOverlayPortal {...props} />;
}

export function CellContextMenu(props: Omit<Parameters<typeof CellOverlayPortal>[0], "anchor" | "modal" | "placement"> &
  Readonly<{ anchor: DOMRect | null }>) {
  return <CellOverlayPortal {...props} placement="bottom-start" />;
}

export function CellAlertDialog(props: Omit<Parameters<typeof CellOverlayPortal>[0],
  "anchor" | "modal" | "placement" | "closeOnOutsideClick" | "role"> & Readonly<{ label: string }>) {
  return <CellOverlayPortal {...props} role="alertdialog" modal placement="center" closeOnOutsideClick={false} />;
}
