import { createOverlays } from "@ui-sdk/core/overlays";
import { createToaster } from "@ui-sdk/react/toast";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCellOverlayLayer } from "./browser-overlay-host.js";

export type CellToastEntry = Readonly<{
  id: string;
  content: ReactNode;
  durationMs?: number;
}>;

export type CellToastState = Readonly<{
  toasts: readonly CellToastEntry[];
  push: (entry: CellToastEntry) => void;
  dismiss: (id: string) => void;
}>;

export function useCellToastState(): CellToastState {
  const [{ overlays, queue }] = useState(() => {
    const overlays = createOverlays();
    return { overlays, queue: createToaster({ overlays }) };
  });
  useEffect(() => overlays.attachHost(), [overlays]);
  const items = useSyncExternalStore(queue.subscribe, queue.toasts, queue.toasts);
  const push = useCallback((entry: CellToastEntry) => {
    queue.dismiss(entry.id);
    queue({ id: entry.id, data: entry });
  }, [queue]);
  const dismiss = useCallback((id: string) => queue.dismiss(id), [queue]);
  return useMemo(() => ({
    toasts: [...items].reverse().map((item) => item.data as CellToastEntry),
    push,
    dismiss,
  }), [dismiss, items, push]);
}

function TimedToast({ entry, dismiss }: Readonly<{
  entry: CellToastEntry;
  dismiss: (id: string) => void;
}>) {
  useEffect(() => {
    if (!entry.durationMs || entry.durationMs <= 0) return;
    const timer = window.setTimeout(() => dismiss(entry.id), entry.durationMs);
    return () => window.clearTimeout(timer);
  }, [dismiss, entry.durationMs, entry.id]);
  return <div data-cell-toast={entry.id} role="status" style={{ pointerEvents: "auto" }}>
    {entry.content}
  </div>;
}

export function CellToastViewport({ state }: Readonly<{ state: CellToastState }>) {
  const layer = useCellOverlayLayer();
  if (!layer || state.toasts.length === 0) return null;
  return createPortal(<div data-cell-toast-viewport=""
    style={{ position: "fixed", right: 8, bottom: 8, display: "grid", gap: 4,
      pointerEvents: "none", maxWidth: "calc(100vw - 16px)" }}>
    {state.toasts.map((entry) => <TimedToast key={entry.id} entry={entry} dismiss={state.dismiss} />)}
  </div>, layer);
}
