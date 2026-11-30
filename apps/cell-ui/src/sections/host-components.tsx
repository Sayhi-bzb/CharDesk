import { useState, useSyncExternalStore, type MouseEvent } from "react";
import { menu, type MenuPayloadChangeReason } from "@ui-sdk/core/menu";
import { usePrimitive } from "@ui-sdk/react/primitive";
import {
  Box, Button, Menu, MenuItem, Root, Text, Toast, cellTextWidth, menuCommandEffect,
  type BadgeTone, type CellBorderShape, type CellFrame, type CellUiPresentation, type SurfaceVariant, type WidgetCommand,
} from "@chardesk/cell-ui";
import {
  CellContextMenu, CellOverlayHost, CellPopover, CellSurface, CellToastViewport,
  DEFAULT_CELL_UI_METRICS, useCellSelectState, useCellToastState, type CellOverlayDismissReason, type CellSurfaceProps,
} from "@chardesk/cell-ui/browser";
import { useGalleryAppearance } from "../appearance";
import { ComponentPlayground } from "../component-playground";
import {
  renderPlaygroundCheckboxControl, renderPlaygroundSelectControl,
  renderRichOnlySelectControl, usePlaygroundFocus,
  surfaceVariantItems, frameItems, borderShapeItems,
} from "../playground-controls";

function HostedSurface(props: CellSurfaceProps) {
  const { theme, palette, recipe, fontProfile, feedback } = useGalleryAppearance();
  return <CellSurface {...props} metrics={DEFAULT_CELL_UI_METRICS} theme={theme}
    palette={palette} recipe={recipe} fontProfile={fontProfile} feedback={feedback} />;
}

const menuTitles = ["File", "Edit", "View"] as const;
type MenuTitle = typeof menuTitles[number];
type ActiveMenu = Readonly<{ title: MenuTitle; anchor: Element }>;
type MenuEntry = Readonly<{ label: string; id: string; submenu?: boolean }>;
const menuEntries: Readonly<Record<MenuTitle, readonly MenuEntry[]>> = {
  File: [
    { id: "new", label: "New" }, { id: "open", label: "Open…" },
    { id: "export", label: "Export", submenu: true },
  ],
  Edit: [{ id: "undo", label: "Undo" }, { id: "redo", label: "Redo" }],
  View: [{ id: "zoom-in", label: "Zoom In" }, { id: "zoom-out", label: "Zoom Out" }],
};
const submenuEntries = [{ id: "export-text", label: "As Text" }, { id: "export-image", label: "As Image" }] as const;
const menuNaturalWidth = (entries: readonly MenuEntry[]) => Math.max(1,
  ...entries.map((entry) => 2 + cellTextWidth(entry.label) + (entry.submenu ? 3 : 0) + 1 + 2));
const menuItemText = (entry: MenuEntry, innerWidth: number) => entry.submenu
  ? `${entry.label}${" ".repeat(Math.max(1, innerWidth - 2 - 1 - 1 - cellTextWidth(entry.label)))}▸`
  : entry.label;
const menuTriggerId = (title: MenuTitle) => `component-menu-${title.toLowerCase()}-trigger`;
const menuItemId = (id: string) => `component-menu-${id}`;
const menuActionItem = ({ id, submenu }: MenuEntry) => ({ id: menuItemId(id), submenu });
const menuActionItems = [...Object.values(menuEntries).flat(), ...submenuEntries].map(menuActionItem);
const menuAnchor = (id: string) => document.querySelector(`[data-cell-semantic-id="${id}"]`);
const menuDismissReason = (reason: CellOverlayDismissReason) => reason === "escape" ? "escape-key" : "outside-press";

export function MenuComponentDemo() {
  const [presentation, setPresentation] = useState<CellUiPresentation>("rich");
  const [disabled, setDisabled] = useState(false);
  const variant = useCellSelectState("component-menu-variant", surfaceVariantItems, { defaultSelectedId: "surface" });
  const frame = useCellSelectState("component-menu-frame", frameItems, { defaultSelectedId: "none" });
  const borderShape = useCellSelectState("component-menu-border-shape", borderShapeItems, { defaultSelectedId: "square" });
  const focus = usePlaygroundFocus(menuTriggerId("File"), [variant, frame, borderShape]);
  const submenu = usePrimitive(menu, { modal: false });
  const submenuState = useSyncExternalStore(submenu.instance.subscribe, submenu.instance.get, submenu.instance.get);
  const submenuAnchor = submenuState.open ? submenuState.payload as Element : null;
  const { api, instance } = usePrimitive(menu, {
    modal: false,
    onOpenChange(open) {
      if (!open) applyMenuEffect(menuCommandEffect({ type: "parent-close" }, menuActionItems));
    },
  });
  const menuState = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const activeMenu = menuState.open ? menuState.payload as ActiveMenu : null;
  const popupFrame: CellFrame = presentation === "text" ? "bordered" : frame.selectedId as CellFrame;
  const popupBorderShape = presentation === "text" ? "square" : borderShape.selectedId as CellBorderShape;
  const popupInset = popupFrame === "bordered" ? 2 : 0;
  const mainEntries = menuEntries[activeMenu?.title ?? "File"];
  const mainWidth = menuNaturalWidth(mainEntries);
  const submenuWidth = menuNaturalWidth(submenuEntries);
  const openMenu = (title: MenuTitle, reason: MenuPayloadChangeReason) => {
    if (disabled) return;
    const anchor = menuAnchor(menuTriggerId(title));
    if (!anchor) return;
    applyMenuEffect(menuCommandEffect({ type: "switch-parent" }, menuActionItems));
    void api.open({ reason, payload: { title, anchor } satisfies ActiveMenu });
  };
  const switchMenu = (direction: -1 | 1) => {
    if (!activeMenu) return;
    const index = menuTitles.indexOf(activeMenu.title);
    openMenu(menuTitles[(index + direction + menuTitles.length) % menuTitles.length]!, "trigger-press");
  };
  const onHoverChange = (targetId: string | null) => {
    if (disabled || !activeMenu) return;
    const title = menuTitles.find((item) => menuTriggerId(item) === targetId);
    if (title && title !== activeMenu.title) openMenu(title, "trigger-hover");
  };
  const applyMenuEffect = (effect: ReturnType<typeof menuCommandEffect>) => {
    if (!effect) return;
    if (effect.type === "activate") {
      api.close({ reason: "item-press" });
    } else if (effect.type === "close-submenu") {
      submenu.api.close({ reason: effect.reason });
    } else {
      const anchor = menuAnchor(effect.targetId);
      if (!anchor) {
        submenu.api.close({ reason: "submenu-switch" });
        return;
      }
      const current = submenu.instance.get();
      if (current.open && current.payload === anchor) return;
      void submenu.api.open({ reason: effect.reason, payload: anchor, focus: "none" });
    }
  };
  const onPopupHoverChange = (targetId: string | null) => {
    if (disabled || !activeMenu) return;
    applyMenuEffect(menuCommandEffect({ type: "hover", targetId }, mainEntries.map(menuActionItem)));
  };
  const onCommand = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type !== "activate") return;
    if (command.targetId === "component-menu-disabled") {
      if (!disabled) api.close({ reason: "imperative" });
      setDisabled((current) => !current);
      return;
    }
    if (disabled) return;
    const title = menuTitles.find((item) => menuTriggerId(item) === command.targetId);
    if (title) { openMenu(title, "trigger-press"); return; }
    applyMenuEffect(menuCommandEffect(command, menuActionItems));
  };
  return <CellOverlayHost>
    <ComponentPlayground id="component-menu-playground" label="Menu component" probeId="component-menu"
      focusedId={focus.focusedId} onCommand={onCommand} onHoverChange={onHoverChange}
      previewMinColumns={30} controlsColumns={28} rows={9}
      presentation={presentation} onPresentationChange={setPresentation}
      preview={<Box style={{ direction: "row", gap: 2, width: 30 }}>
        {menuTitles.map((title) => <Button key={title} id={menuTriggerId(title)}
          label={`${title} menu`} disabled={disabled}
          variant={activeMenu?.title === title ? "solid" : "ghost"}
          style={{ paddingLeft: 1, paddingRight: 1 }}>
          <Text>{title}</Text>
        </Button>)}
      </Box>}
      controls={[
        renderPlaygroundSelectControl("variant", variant, focus.focusedId),
        renderRichOnlySelectControl("dropdown frame", frame, focus.focusedId),
        ...(frame.selectedId === "bordered"
          ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)] : []),
        renderPlaygroundCheckboxControl("disabled", "component-menu-disabled", disabled, focus.focusedId),
      ]} />
    <CellPopover open={activeMenu !== null} anchor={activeMenu?.anchor}
      onDismiss={(reason) => api.close({ reason: menuDismissReason(reason) })}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const targetId = document.activeElement?.getAttribute("data-cell-semantic-id") ?? null;
        const effect = event.key === "ArrowRight"
          ? menuCommandEffect({ type: "enter-submenu", targetId }, menuActionItems) : null;
        if (effect) applyMenuEffect(effect);
        else switchMenu(event.key === "ArrowRight" ? 1 : -1);
      }}>
      <HostedSurface label={`${activeMenu?.title ?? "File"} menu`} probeId="component-menu-popup"
        presentation={presentation}
        viewport={{ width: mainWidth, height: (activeMenu ? menuEntries[activeMenu.title].length : 0) + popupInset }}
        focusedId={menuItemId(menuEntries[activeMenu?.title ?? "File"][0]!.id)}
        onCommand={onCommand} onHoverChange={onPopupHoverChange}>
        <Root><Box variant={variant.selectedId as SurfaceVariant} frame={popupFrame}
          borderShape={popupBorderShape} style={{ width: mainWidth }}>
          <Menu id="component-menu-list" label={activeMenu?.title ?? "File"}>
            {mainEntries.map((entry, index) =>
              <MenuItem key={entry.id} id={menuItemId(entry.id)} focused={index === 0}
                  label={entry.label} style={{ width: mainWidth - popupInset }}>
                  <Text>{menuItemText(entry, mainWidth - popupInset)}</Text>
                </MenuItem>)}
          </Menu>
        </Box></Root>
      </HostedSurface>
    </CellPopover>
    <CellPopover open={submenuAnchor !== null} anchor={submenuAnchor} placement="right-item"
      onDismiss={(reason) => submenu.api.close({ reason: menuDismissReason(reason) })} onKeyDown={(event) => {
        if (event.key !== "ArrowLeft") return;
        event.preventDefault();
        applyMenuEffect(menuCommandEffect({ type: "leave-submenu" }, menuActionItems));
      }}>
      <HostedSurface label="Export" probeId="component-menu-submenu-popup"
        presentation={presentation} viewport={{ width: submenuWidth, height: submenuEntries.length + popupInset }}
        focusedId={menuItemId("export-text")} onCommand={onCommand}>
        <Root><Box variant={variant.selectedId as SurfaceVariant} frame={popupFrame}
          borderShape={popupBorderShape} style={{ width: submenuWidth }}>
          <Menu id="component-menu-submenu" label="Export">
            {submenuEntries.map((entry, index) => <MenuItem key={entry.id} id={menuItemId(entry.id)}
              focused={index === 0} label={entry.label} style={{ width: submenuWidth - popupInset }}><Text>{entry.label}</Text></MenuItem>)}
          </Menu>
        </Box></Root>
      </HostedSurface>
    </CellPopover>
  </CellOverlayHost>;
}

export function ContextMenuComponentDemo() {
  const [presentation, setPresentation] = useState<CellUiPresentation>("rich");
  const { api, instance } = usePrimitive(menu, { modal: false });
  const menuState = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const anchor = menuState.open ? menuState.payload as DOMRect : null;
  const variant = useCellSelectState("component-context-menu-variant", surfaceVariantItems, { defaultSelectedId: "surface" });
  const frame = useCellSelectState("component-context-menu-frame", frameItems, { defaultSelectedId: "bordered" });
  const borderShape = useCellSelectState("component-context-menu-border-shape", borderShapeItems, { defaultSelectedId: "square" });
  const focus = usePlaygroundFocus("component-context-menu", [variant, frame, borderShape]);
  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    void api.open({
      event: event.nativeEvent,
      reason: "trigger-press",
      payload: new DOMRect(event.clientX, event.clientY, 0, 0),
    });
  };
  const popupFrame: CellFrame = presentation === "text" ? "bordered" : frame.selectedId as CellFrame;
  const popupBorderShape = presentation === "text" ? "square" : borderShape.selectedId as CellBorderShape;
  const popupInset = popupFrame === "bordered" ? 2 : 0;
  const menuWidth = 20;
  const menuContentRows = 1;
  const popupHeight = menuContentRows + popupInset;
  return <CellOverlayHost>
    <ComponentPlayground id="component-context-menu-playground" label="Context menu component"
      probeId="component-context-menu" focusedId={focus.focusedId} onCommand={focus.dispatch}
      onContextMenu={onContextMenu} previewMinColumns={30} controlsColumns={28} rows={9}
      presentation={presentation} onPresentationChange={setPresentation}
      preview={<Box frame="bordered" style={{ width: 26, height: 7, paddingTop: 2, alignItems: "center" }}>
        <Text>Right click here</Text>
      </Box>}
      controls={[
        renderPlaygroundSelectControl("variant", variant, focus.focusedId),
        renderRichOnlySelectControl("dropdown frame", frame, focus.focusedId),
        ...(frame.selectedId === "bordered"
          ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)] : []),
      ]} />
    <CellContextMenu open={menuState.open} anchor={anchor}
      onDismiss={(reason) => api.close({ reason: menuDismissReason(reason) })}>
      <HostedSurface label="Context menu" probeId="component-context-menu-popup"
        presentation={presentation} viewport={{ width: menuWidth, height: popupHeight }} focusedId="component-context-menu-action"
        onCommand={(command) => {
          if (command.type === "activate" && command.targetId === "component-context-menu-action") api.close({ reason: "item-press" });
        }}>
        <Root><Box variant={variant.selectedId as SurfaceVariant} frame={popupFrame}
          borderShape={popupBorderShape} style={{ width: menuWidth }}>
          <Menu id="component-context-menu" label="Context menu">
            <MenuItem id="component-context-menu-action" focused label="Context action"
              style={{ width: menuWidth - popupInset }}>
              <Text>Context action</Text>
            </MenuItem>
          </Menu>
        </Box></Root>
      </HostedSurface>
    </CellContextMenu>
  </CellOverlayHost>;
}

export function ToastComponentDemo() {
  const [presentation, setPresentation] = useState<CellUiPresentation>("rich");
  const tone = useCellSelectState("component-toast-tone", (["neutral", "info", "success", "warning", "error"] as const)
    .map((value) => ({ id: value, label: value })), { defaultSelectedId: "neutral" });
  const variant = useCellSelectState("component-toast-variant", surfaceVariantItems, { defaultSelectedId: "surface" });
  const frame = useCellSelectState("component-toast-frame", frameItems, { defaultSelectedId: "bordered" });
  const borderShape = useCellSelectState("component-toast-border-shape", borderShapeItems, { defaultSelectedId: "square" });
  const focus = usePlaygroundFocus("component-toast-trigger", [tone, variant, frame, borderShape]);
  const toast = useCellToastState();
  const onCommand = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type !== "activate" || command.targetId !== "component-toast-trigger") return;
    const toastRows = presentation === "text" || frame.selectedId === "bordered" ? 3 : 1;
    toast.push({ id: "component-toast-saved", durationMs: 3000,
      content: <HostedSurface label="Save notice" probeId="component-toast-notice"
        presentation={presentation} viewport={{ width: 24, height: toastRows }} onCommand={() => {}}>
        <Root><Toast id="component-toast-content" tone={tone.selectedId as BadgeTone}
          variant={variant.selectedId as SurfaceVariant} frame={frame.selectedId as CellFrame}
          borderShape={borderShape.selectedId as CellBorderShape}>
          <Text>Saved to workspace</Text>
        </Toast></Root>
      </HostedSurface> });
  };
  return <CellOverlayHost>
    <ComponentPlayground id="component-toast-playground" label="Toast component" probeId="component-toast"
      focusedId={focus.focusedId} onCommand={onCommand} previewMinColumns={30} controlsColumns={28} rows={9}
      presentation={presentation} onPresentationChange={setPresentation}
      preview={<Button id="component-toast-trigger" label="Show toast"><Text>Save workspace</Text></Button>}
      controls={[
        renderPlaygroundSelectControl("tone", tone, focus.focusedId),
        renderPlaygroundSelectControl("variant", variant, focus.focusedId),
        renderRichOnlySelectControl("frame", frame, focus.focusedId),
        ...(frame.selectedId === "bordered"
          ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)] : []),
      ]} />
    <CellToastViewport state={toast} />
  </CellOverlayHost>;
}
