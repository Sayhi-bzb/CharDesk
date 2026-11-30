type ComponentApiRow = Readonly<{ name: string; type: string; description: string }>;
export type ComponentContent = Readonly<{ slug: string; title: string; description: string; composition?: string; usage: string; api: readonly ComponentApiRow[] }>;
export const publicUsage = (usage: string) => usage.replaceAll("\"@chardesk/cell-ui/browser\"", "\"@/lib/cell-ui/browser\"").replaceAll("\"@chardesk/cell-ui\"", "\"@/lib/cell-ui\"");
export const installationCommands = {
  pnpm: "pnpm dlx shadcn@latest add @chardesk/cell-ui",
  npm: "npx shadcn@latest add @chardesk/cell-ui",
  yarn: "yarn dlx shadcn@latest add @chardesk/cell-ui",
  bun: "bunx shadcn@latest add @chardesk/cell-ui",
} as const;

const componentSourceFiles: Readonly<Record<string, readonly string[]>> = {
  alert: ["react.tsx", "alert.ts", "semantics.ts"],
  text: ["react.tsx", "layout.ts"],
  overlay: ["react.tsx", "anchored-overlay.ts", "interaction.ts"],
  "range-slider": ["react.tsx", "slider.ts"],
  "text-area": ["react.tsx", "browser-input.tsx"],
  list: ["react.tsx", "browser-collections.tsx"],
  menu: ["react.tsx", "browser-collections.tsx", "browser-overlay-host.tsx"],
  "context-menu": ["react.tsx", "browser-collections.tsx", "browser-overlay-host.tsx"],
  toast: ["react.tsx", "browser-toast.tsx", "browser-overlay-host.tsx"],
  tree: ["react.tsx", "browser-collections.tsx"],
  table: ["react.tsx", "table.ts", "paint.ts", "semantics.ts"],
  dialog: ["react.tsx", "interaction.ts", "browser-overlay-host.tsx"],
  accordion: ["react.tsx", "interaction.ts"],
  toggle: ["react.tsx", "press.ts"],
  progress: ["react.tsx", "progress.ts"],
  spinner: ["react.tsx", "spinner.ts"],
  tooltip: ["react.tsx", "tooltip.ts", "anchored-overlay.ts"],
  separator: ["react.tsx", "separator.ts"],
  resizable: ["editor.ts", "react.tsx", "browser.tsx", "browser-resize.ts", "browser-viewport.ts"],
  reordering: ["react.tsx", "pointer.ts", "reorder.ts", "reorder-preview.ts", "browser.tsx"],
  radio: ["react.tsx", "browser-collections.tsx"],
  button: ["react.tsx", "button.ts"],
  field: ["react.tsx", "semantics.ts", "visual.ts"],
  badge: ["react.tsx", "badge.ts", "theme.ts"],
  select: ["react.tsx", "browser-collections.tsx"],
  combobox: ["react.tsx", "combobox.ts", "browser-combobox.tsx"],
  checkbox: ["react.tsx", "primitive-behavior.ts"],
  slider: ["react.tsx", "slider.ts"],
  input: ["react.tsx", "browser-input.tsx"],
  tabs: ["react.tsx", "browser-collections.tsx", "interaction.ts"],
  "scroll-area": ["react.tsx", "scroll.ts", "scroll-layout.ts", "browser-scroll.ts"],
};

export const sourceLinksForComponent = (slug: string) =>
  (componentSourceFiles[slug] ?? ["react.tsx"]).map((file) => ({
    label: file,
    href: `https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/cell-ui/src/${file}`,
  }));

export const componentContent: readonly ComponentContent[] = [
  {
    slug: "menu", title: "Menu",
    description: "Compose a Cell menubar with host-managed command menus across surfaces.",
    composition: `CellOverlayHost
├── CellSurface (trigger Buttons)
└── CellPopover | CellContextMenu (opened by app state)
    └── CellSurface
        └── Menu
            └── MenuItem (repeatable)`,
    usage: `import { useState } from "react";
import {
  Box,
  Button,
  Menu,
  MenuItem,
  Root,
  Text,
  cellTextWidth,
} from "@chardesk/cell-ui";
import { CellOverlayHost, CellPopover, CellSurface } from "@chardesk/cell-ui/browser";

const titles = ["File", "Edit", "View"] as const;
type Title = (typeof titles)[number];
const action: Record<Title, string> = { File: "Open", Edit: "Undo", View: "Zoom In" };

export function MenuExample() {
  const [menu, setMenu] = useState<{ title: Title; anchor: Element } | null>(null);
  const popupWidth = cellTextWidth(action[menu?.title ?? "File"]) + 5;
  const open = (title: Title) => {
    const anchor = document.querySelector(
      '[data-cell-semantic-id="menu-' + title + '"]',
    );
    if (anchor) setMenu({ title, anchor });
  };
  return (
    <CellOverlayHost>
      <CellSurface
        viewport={{ width: 28, height: 1 }}
        onCommand={(command) => {
          const title = titles.find((item) => command.targetId === "menu-" + item);
          if (command.type === "activate" && title) open(title);
        }}
        onHoverChange={(id) => {
          const title = menu && titles.find((item) => id === "menu-" + item);
          if (title && title !== menu.title) open(title);
        }}
      >
        <Root>
          <Box style={{ direction: "row", gap: 2, width: 28 }}>
            {titles.map((title) => (
              <Button
                key={title}
                id={"menu-" + title}
                label={title + " menu"}
                variant={menu?.title === title ? "solid" : "ghost"}
                style={{ paddingLeft: 1, paddingRight: 1 }}
              >
                <Text>{title}</Text>
              </Button>
            ))}
          </Box>
        </Root>
      </CellSurface>
      <CellPopover
        open={menu !== null}
        anchor={menu?.anchor}
        onDismiss={() => setMenu(null)}
      >
        <CellSurface
          viewport={{ width: popupWidth, height: 1 }}
          focusedId="menu-action"
          onCommand={(command) => {
            if (command.type === "activate" && command.targetId === "menu-action")
              setMenu(null);
          }}
        >
          <Root>
            <Box variant="surface" frame="none" style={{ width: popupWidth }}>
              <Menu id="command-menu" label={menu?.title ?? "File"}>
                <MenuItem id="menu-action" label={action[menu?.title ?? "File"]}>
                  <Text>{action[menu?.title ?? "File"]}</Text>
                </MenuItem>
              </Menu>
            </Box>
          </Root>
        </CellSurface>
      </CellPopover>
    </CellOverlayHost>
  );
}`,
    api: [
      { name: "Menu / MenuItem", type: "Cell descriptors", description: "Accessible command collection and its items; app state handles activate commands." },
      { name: "Box.variant?", type: '"surface" | "ghost"', description: "Popup surface recipe; applies independently of the menubar Button's active state." },
      { name: "Box.frame?", type: '"none" | "bordered"', description: "Optional dropdown border; the Menu preview defaults to none in Rich and uses a square character frame in Text." },
      { name: "Box.borderShape?", type: '"square" | "rounded"', description: "Rich border shape when frame is bordered; Text uses square characters." },
      { name: "Button.disabled?", type: "boolean", description: "Disable menubar triggers; the caller also dismisses any open menu." },
      { name: "CellSurface.presentation", type: '"rich" | "text"', description: "Pass one mode to the menubar and every hosted menu surface." },
      { name: "CellSurface.onHoverChange", type: "(id: string | null) => void", description: "Pointer hover target; use it to switch an already-open menubar." },
      { name: "CellPopover.open", type: "boolean", description: "Controlled popup visibility; mount inside CellOverlayHost." },
      { name: "CellPopover.anchor", type: "Element | DOMRect | null", description: "Element or pointer rectangle used for placement and focus return." },
      { name: "CellPopover.onDismiss", type: '(reason: "escape" | "outside") => void', description: "Close the controlled popup; Escape returns focus to its anchor." },
      { name: "CellContextMenu", type: "browser component", description: "Same host-managed menu surface, anchored to a pointer rectangle." },
    ],
  },
  {
    slug: "context-menu", title: "Context Menu",
    description: "Open a host-managed Cell menu from a pointer rectangle without coupling the menu surface to domain actions.",
    composition: `CellOverlayHost
├── CellSurface (context target)
└── CellContextMenu (opened by pointer state)
    └── CellSurface
        └── Menu
            └── MenuItem`,
    usage: `import { useState } from "react";
import { Box, Menu, MenuItem, Root, Text } from "@/lib/cell-ui";
import { CellContextMenu, CellOverlayHost, CellSurface } from "@/lib/cell-ui/browser";

export function ContextMenuExample() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const presentation = "rich";
  const close = () => setAnchor(null);
  return (
    <CellOverlayHost>
      <div
        onContextMenu={(event) => {
          event.preventDefault();
          setAnchor(new DOMRect(event.clientX, event.clientY, 0, 0));
        }}
      >
        <CellSurface viewport={{ width: 28, height: 9 }} onCommand={() => {}}>
          <Root>
            <Box
              frame="bordered"
              style={{ width: 26, height: 7, paddingTop: 2, alignItems: "center" }}
            >
              <Text>Right click here</Text>
            </Box>
          </Root>
        </CellSurface>
      </div>
      <CellContextMenu open={anchor !== null} anchor={anchor} onDismiss={close}>
        <CellSurface
          presentation={presentation}
          viewport={{ width: 20, height: 3 }}
          focusedId="context-action"
          onCommand={(command) => {
            if (command.type === "activate" && command.targetId === "context-action")
              close();
          }}
        >
          <Root>
            <Box variant="surface" frame="bordered" style={{ width: 20 }}>
              <Menu id="context-menu" label="Context menu">
                <MenuItem id="context-action" focused label="Context action">
                  <Text>Context action</Text>
                </MenuItem>
              </Menu>
            </Box>
          </Root>
        </CellSurface>
      </CellContextMenu>
    </CellOverlayHost>
  );
}`,
    api: [
      { name: "CellContextMenu.open", type: "boolean", description: "Controlled visibility for the context menu." },
      { name: "CellContextMenu.anchor", type: "DOMRect | null", description: "Pointer rectangle used for bottom-start placement." },
      { name: "CellContextMenu.onDismiss", type: '(reason: "escape" | "outside") => void', description: "Close the menu and restore focus according to the host policy." },
      { name: "CellSurface.presentation", type: '"rich" | "text"', description: "Select the visual contract for the hosted menu surface; Text uses a square character frame." },
      { name: "Box.variant / frame / borderShape", type: "surface recipe", description: "Configure the popup surface appearance independently from the right-click target." },
      { name: "Menu / MenuItem", type: "Cell descriptors", description: "Accessible menu content; the application handles activate commands." },
    ],
  },
  {
    slug: "toast", title: "Toast",
    description: "Show timed Cell notices above the workspace without moving focus.",
    composition: `CellOverlayHost
├── CellSurface (application)
└── CellToastViewport (state from useCellToastState)

toast.push({ content })
└── CellSurface (notice)
    └── Toast
        └── Cell content`,
    usage: `import { Button, Root, Text, Toast } from "@chardesk/cell-ui";
import {
  CellOverlayHost,
  CellSurface,
  CellToastViewport,
  useCellToastState,
} from "@chardesk/cell-ui/browser";

export function ToastExample() {
  const toast = useCellToastState();
  return (
    <CellOverlayHost>
      <CellSurface
        viewport={{ width: 24, height: 2 }}
        onCommand={(command) => {
          if (command.type === "activate" && command.targetId === "toast-trigger") {
            toast.push({
              id: "saved",
              durationMs: 3000,
              content: (
                <CellSurface viewport={{ width: 24, height: 3 }} onCommand={() => {}}>
                  <Root>
                    <Toast tone="success">
                      <Text>Saved to workspace</Text>
                    </Toast>
                  </Root>
                </CellSurface>
              ),
            });
          }
        }}
      >
        <Root>
          <Button id="toast-trigger" label="Show toast">
            <Text>Save</Text>
          </Button>
        </Root>
      </CellSurface>
      <CellToastViewport state={toast} />
    </CellOverlayHost>
  );
}`,
    api: [
      { name: "CellSurface.presentation", type: '"rich" | "text"', description: "Select one rendering mode for each notice surface." },
      { name: "Toast.tone?", type: '"neutral" | "info" | "success" | "warning" | "error"', description: "Shared semantic palette; neutral by default." },
      { name: "Toast.variant?", type: '"surface" | "ghost"', description: "Shared surface treatment; surface by default." },
      { name: "Toast.frame?", type: '"none" | "bordered"', description: "Rich border, bordered by default; Text always uses a square character frame." },
      { name: "Toast.borderShape?", type: '"square" | "rounded"', description: "Rich frame shape when bordered." },
      { name: "useCellToastState", type: "hook", description: "Owns the notice queue; push replaces a matching id and dismiss removes it." },
      { name: "CellToastViewport.state", type: "CellToastState", description: "Portals notices through CellOverlayHost without stealing focus." },
      { name: "push({ id, content, durationMs? })", type: "CellToastEntry", description: "Render CellSurface content; positive durationMs dismisses it automatically." },
    ],
  },
  {
    slug: "alert", title: "Alert",
    description: "Keep a status or warning visible beside the work it describes.",
    composition: `Alert
├── AlertTitle
├── AlertDescription (optional)
└── Button (optional)`,
    usage: `import {
  Alert,
  AlertTitle,
  AlertDescription,
  Button,
  Root,
  Text,
} from "@chardesk/cell-ui";

export function AlertExample() {
  return (
    <Root>
      <Alert tone="warning">
        <AlertTitle>Unsaved changes</AlertTitle>
        <AlertDescription>Changes are stored locally.</AlertDescription>
        <Button id="save">
          <Text>Save now</Text>
        </Button>
      </Alert>
    </Root>
  );
}`,
    api: [
      { name: "tone?", type: '"info" | "success" | "warning" | "error"', description: "Status meaning; info by default. Warning and error announce as alerts." },
      { name: "variant?", type: '"surface" | "ghost"', description: "Status-colored surface by default; ghost keeps tone text, icon, and border on the current background." },
      { name: "border?", type: '"none" | "square" | "rounded"', description: "None by default; framed borders use the tone's foreground color." },
      { name: "style?", type: "CellLayoutStyle", description: "Width and layout overrides; default maximum width is 44 Cells." },
      { name: "children", type: "Cell primitives", description: "One AlertTitle, optional AlertDescription, and optional Button in order." },
    ],
  },
  {
    slug: "dialog", title: "Dialog",
    description: "A named Cell dialog with shared overlay placement and focus management.",
    composition: `Dialog
├── DialogTitle
├── DialogDescription (optional)
├── Cell content (optional)
└── DialogFooter (optional)`,
    usage: `import { useState } from "react";
import {
  Root,
  Button,
  Text,
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function DialogExample() {
  const [open, setOpen] = useState(false);
  return (
    <CellSurface
      viewport={{ width: 48, height: 14 }}
      onCommand={(command) => {
        if (command.type === "activate" && command.targetId === "open") setOpen(true);
        if (
          (command.type === "dismiss" && command.targetId === "dialog") ||
          (command.type === "activate" && command.targetId === "close")
        )
          setOpen(false);
      }}
    >
      <Root>
        <Button id="open">
          <Text>Open dialog</Text>
        </Button>
        {open && (
          <Dialog id="dialog">
            <DialogTitle>Continue?</DialogTitle>
            <DialogDescription>This is a preview confirmation.</DialogDescription>
            <DialogFooter>
              <Button id="close">
                <Text>Close</Text>
              </Button>
            </DialogFooter>
          </Dialog>
        )}
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "id", type: "string", description: "Required stable dismiss-command target." },
      { name: "variant?", type: '"surface" | "ghost"', description: "Both are opaque: surface uses the elevated surface token; ghost uses the current background." },
      { name: "border?", type: '"none" | "square" | "rounded"', description: "Independent Cell border; omitted uses the theme border shape." },
      { name: "modal", type: "boolean", description: "Trap focus and exclude background semantics; default true." },
      { name: "closeOnOutsideClick", type: "boolean", description: "Request dismissal on outside pointer down; default true." },
      { name: "initialFocusId", type: "string", description: "Preferred available content control on opening." },
      { name: "children", type: "Cell primitives", description: "One direct Title, optional direct Description, and composable content/Footer." },
      { name: "CellAlertDialog", type: "browser component", description: "Host-managed cross-surface confirmation; unlike Dialog, outside input cannot dismiss it." },
    ],
  },
  {
    slug: "accordion", title: "Accordion",
    description: "Expand independent sections without losing their content state.",
    composition: `Accordion
├── AccordionItem (repeatable)
│   ├── AccordionTrigger
│   └── AccordionContent
└── Separator (optional, between items)`,
    usage: `import { useState } from "react";
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
  Root,
  Separator,
  Text,
} from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function AccordionExample() {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  return (
    <CellSurface
      viewport={{ width: 30, height: 6 }}
      onCommand={(command) => {
        if (command.type === "set-expanded")
          setExpanded((current) => {
            const next = new Set(current);
            if (command.expanded) next.add(command.targetId);
            else next.delete(command.targetId);
            return next;
          });
      }}
    >
      <Root>
        <Accordion>
          <AccordionItem id="general" expanded={expanded.has("general")}>
            <AccordionTrigger>
              <Text>General</Text>
            </AccordionTrigger>
            <AccordionContent>
              <Text>Project settings</Text>
            </AccordionContent>
          </AccordionItem>
          <Separator />
          <AccordionItem id="advanced" expanded={expanded.has("advanced")}>
            <AccordionTrigger>
              <Text>Advanced</Text>
            </AccordionTrigger>
            <AccordionContent>
              <Text>Advanced settings</Text>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "Accordion.disabled?", type: "boolean", description: "Disables all items and content controls." },
      { name: "AccordionItem.id", type: "string", description: "Stable item ID; target of set-expanded commands." },
      { name: "AccordionItem.expanded?", type: "boolean", description: "Controlled expansion; defaults to false. Items expand independently." },
      { name: "AccordionItem.disabled?", type: "boolean", description: "Disables this item and its content controls." },
      { name: "children", type: "AccordionItem | Separator", description: "Each Item has one Trigger then one Content; optional Separators sit only between Items. Collapsed content retains state." },
    ],
  },
  {
    slug: "toggle", title: "Toggle",
    description: "Show a persistent mode with a status light, separate from interaction feedback.",
    usage: `import { Root, Toggle, Text } from "@chardesk/cell-ui";
import { CellSurface, useCellToggleState } from "@chardesk/cell-ui/browser";

export function ToggleExample() {
  const bold = useCellToggleState("bold");
  return (
    <CellSurface
      viewport={{ width: 12, height: 1 }}
      onCommand={bold.dispatch}
      renderSemanticNode={bold.renderSemanticNode}
    >
      <Root>
        <Toggle id="bold" label="Bold" pressed={bold.pressed}>
          <Text>Bold</Text>
        </Toggle>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "useCellToggleState", type: "(id, options?)", description: "Supplies SDK press state, Cell command dispatch, and a semantic host." },
      { name: "pressed?", type: "boolean", description: "Persistent pressed state; defaults to false." },
      { name: "disabled?", type: "boolean", description: "Prevents focus and activation." },
      { name: "children / label", type: "ReactNode / string", description: "Cell content and accessible name." },
    ],
  },
  {
    slug: "progress", title: "Progress",
    description: "Display determinate or indeterminate progress as a solid or outlined track, with an optional percentage.",
    usage: `import { Progress, Root } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function ProgressExample() {
  return (
    <CellSurface viewport={{ width: 20, height: 1 }} onCommand={() => {}}>
      <Root>
        <Progress label="Upload" value={60} variant="outline" number />
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "value", type: "number | null", description: "Numbers are clamped to 0…max; null is indeterminate." },
      { name: "max?", type: "number", description: "Positive finite maximum; defaults to 100." },
      { name: "number?", type: "boolean", description: "Show a calculated percentage beside the track within the declared width; hidden for indeterminate progress." },
      { name: "variant?", type: '"solid" | "outline"', description: "Solid by default; outline reserves bracket Cells inside the declared width." },
      { name: "label / valueText?", type: "string", description: "Accessible name and optional value description." },
    ],
  },
  {
    slug: "spinner", title: "Spinner",
    description: "Show indeterminate activity in a single Unicode Cell, using a wheel or dots.",
    usage: `import { Box, Root, Spinner, Text } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function SpinnerExample() {
  return (
    <CellSurface viewport={{ width: 20, height: 1 }} onCommand={() => {}}>
      <Root>
        <Box style={{ direction: "row", gap: 1 }}>
          <Spinner label="Loading" variant="wheel" />
          <Text>Loading…</Text>
        </Box>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "label", type: "string", description: "Required accessible name; visible text is composed separately." },
      { name: "variant?", type: '"wheel" | "dots"', description: "Wheel by default; both variants occupy one Cell." },
      { name: "id?", type: "string", description: "Stable Cell owner and probe identifier." },
    ],
  },
  {
    slug: "tooltip", title: "Tooltip",
    description: "Explain a Cell control on delayed hover or keyboard focus without changing its layout.",
    usage: `import { Button, Root, Text, Tooltip } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function TooltipExample() {
  return (
    <CellSurface viewport={{ width: 28, height: 7 }} onCommand={() => {}}>
      <Root>
        <Button id="save" label="Save document">
          <Text>Save</Text>
        </Button>
        <Tooltip targetId="save" text="Save current document" />
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "targetId", type: "string", description: "Stable id of an existing focusable Cell control." },
      { name: "text", type: "string", description: "Non-empty, single-line supplementary text; clipped to the viewport." },
      { name: "id?", type: "string", description: "Optional stable tooltip owner and semantic identifier." },
      { name: "variant?", type: '"surface" | "ghost"', description: "Opaque elevated or current background; surface by default." },
      { name: "border?", type: '"none" | "square" | "rounded"', description: "Independent Cell border; omitted uses the theme border shape." },
    ],
  },
  {
    slug: "separator", title: "Separator",
    description: "Separate Cell content with one row or column.",
    usage: `import { Root, Separator, Text } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function SeparatorExample() {
  return (
    <CellSurface viewport={{ width: 20, height: 3 }} onCommand={() => {}}>
      <Root>
        <Text>Files</Text>
        <Separator />
        <Text>Settings</Text>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "variant?", type: '"line" | "slash" | "double" | "dots"', description: "Line by default; glyphs come from the global Cell UI theme." },
      { name: "orientation?", type: '"horizontal" | "vertical"', description: "Horizontal by default; vertical fills its container height." },
      { name: "style?", type: "CellLayoutStyle", description: "Cell length and layout constraints." },
    ],
  },
  {
    slug: "resizable", title: "Resizable",
    description: "Compose Cell-native panes with constrained, application-owned Cell sizes.",
    composition: `Split
├── Pane
├── Splitter
└── Pane`,
    usage: `import { useState } from "react";
import { Pane, Root, Split, Splitter, Text } from "@chardesk/cell-ui";
import { CellSurface, useCellResizeHandle } from "@chardesk/cell-ui/browser";

export function ResizableExample() {
  const [sizes, setSizes] = useState<readonly number[]>([20, 20]);
  const handle = useCellResizeHandle({
    orientation: "vertical",
    value: sizes[0]!,
    min: 8,
    max: 32,
    cellSize: 8,
    onChange: (value) => setSizes([value, 40 - value]),
  });

  return (
    <CellSurface viewport={{ width: 44, height: 8 }} onCommand={() => {}}>
      <Root>
        <Split orientation="horizontal" style={{ width: 42, height: 4 }}>
          <Pane style={{ width: sizes[0], height: 4 }}>
            <Text>Source</Text>
          </Pane>
          <Splitter orientation="vertical" />
          <Pane style={{ width: sizes[1], height: 4 }}>
            <Text>Preview</Text>
          </Pane>
        </Split>
      </Root>
    </CellSurface>
  );
}

// Render handle.props in a browser overlay at the Splitter bounds.`,
    api: [
      { name: "Split.orientation?", type: '"horizontal" | "vertical"', description: "Maps the composition direction to Cell rows or columns." },
      { name: "Pane.minSize?", type: "number", description: "Minimum Cell size used by the host sizing model." },
      { name: "Pane.maxSize?", type: "number", description: "Maximum Cell size used by the host sizing model." },
      { name: "Pane.collapsible?", type: "boolean", description: "Marks a pane as eligible for host-managed collapse." },
      { name: "Pane.collapsed?", type: "boolean", description: "Controlled collapsed state supplied by the application." },
      { name: "Splitter.orientation?", type: '"horizontal" | "vertical"', description: "Cell separator direction; a vertical splitter separates horizontal panes." },
      { name: "useCellResizeHandle", type: "browser hook", description: "Pointer and keyboard handle contract for controlled Cell-size updates." },
      { name: "createCellSplitModel", type: "(panes: CellPaneSize[]) => CellSplitModel", description: "Pure Cell-size model for constrained adjacent-pane resize and collapse." },
      { name: "CellPaneSize", type: "{ size, minSize?, maxSize?, collapsed? }", description: "Application-owned Cell sizing input." },
    ],
  },
  {
    slug: "radio", title: "Radio",
    description: "Choose one value with a shared group and arrow-key navigation.",
    composition: `RadioGroup
└── RadioItem (repeatable)`,
    usage: `import { RadioGroup, RadioItem, Root, Text } from "@chardesk/cell-ui";
import { CellSurface, useCellRadioState } from "@chardesk/cell-ui/browser";

const items = [
  { id: "light", value: "light", label: "Light" },
  { id: "dark", value: "dark", label: "Dark" },
];

export function RadioExample() {
  const radio = useCellRadioState(items, { defaultValue: "light" });
  return (
    <CellSurface
      viewport={{ width: 16, height: 2 }}
      focusedId={radio.focusedId}
      onCommand={radio.dispatch}
    >
      <Root>
        <RadioGroup label="Appearance" value={radio.value}>
          {radio.items.map((item) => (
            <RadioItem key={item.id} id={item.id} value={item.value}>
              <Text>{item.label}</Text>
            </RadioItem>
          ))}
        </RadioGroup>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "RadioGroup.value?", type: "string | null", description: "Controlled selection; items have unique non-empty values." },
      { name: "RadioGroup.orientation?", type: '"vertical" | "horizontal"', description: "Vertical by default." },
      { name: "disabled?", type: "boolean", description: "Disable a group or individual item." },
      { name: "useCellRadioState", type: "(items, options) => state", description: "Owns controlled/uncontrolled selection and command dispatch." },
    ],
  },
  {
    slug: "button",
    title: "Button",
    description: "Trigger one action through keyboard, pointer, or assistive input.",
    usage: `import { useState } from "react";
import { Box, Button, Root, Text, type WidgetCommand } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

const svgIcons = {
  saveIcon: (
    <svg
      width={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
      <path d="M17 21v-8H7v8M7 3v5h8" />
    </svg>
  ),
};

export function ButtonExample() {
  const [focusedId, setFocusedId] = useState("save");
  const dispatch = (command: WidgetCommand) => {
    if (command.type === "focus") setFocusedId(command.targetId);
  };
  return (
    <CellSurface
      viewport={{ width: 24, height: 3 }}
      svgIcons={svgIcons}
      focusedId={focusedId}
      onCommand={dispatch}
    >
      <Root id="root">
        <Button
          id="save"
          label="Save document"
          variant="solid"
          focused={focusedId === "save"}
        >
          <Box id="saveIcon" style={{ width: 2, height: 1 }} />
          <Text>Save</Text>
        </Button>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "id?", type: "string", description: "Stable focus and activate command target." },
      { name: "label?", type: "string", description: "Accessible name; descendant text is the fallback." },
      { name: "variant?", type: '"solid" | "surface" | "outline" | "ghost"', description: "Local visual recipe; overrides the global recipe and otherwise defaults to solid." },
      { name: "tone?", type: '"danger"', description: "Use the shared danger color for an explicitly destructive action; neutral by default." },
      { name: "disabled?", type: "boolean", description: "Prevents focus, hover, and activation." },
      { name: "focused?", type: "boolean", description: "Controlled logical focus state." },
      { name: "children?", type: "ReactNode", description: "Cell-native button content." },
      { name: "CellSurface.svgIcons?", type: "Record<WidgetId, ReactElement<SVGProps<SVGSVGElement>>>", description: "Trusted browser-only SVGs keyed by Cell node ID. Decorative: absent from copied text and headless output." },
      { name: "style?", type: "CellLayoutStyle", description: "Layout and horizontal padding; defaults to one content Cell per side." },
      { name: "textStyle?", type: "CellTextStyle", description: "Base foreground, background, and emphasis." },
    ],
  },
  {
    slug: "badge",
    title: "Badge",
    description: "Show a compact state label, optionally acting as a command target.",
    usage: `import { Badge, Root, Text } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function BadgeExample() {
  return (
    <CellSurface viewport={{ width: 22, height: 1 }} onCommand={() => {}}>
      <Root style={{ direction: "row", gap: 1 }}>
        <Badge tone="success">
          <Text>Done</Text>
        </Badge>
        <Badge id="retry" tone="error" interactive>
          <Text>Retry</Text>
        </Badge>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "tone?", type: '"neutral" | "info" | "success" | "warning" | "error"', description: "Semantic color pair; neutral by default." },
      { name: "interactive?", type: "boolean", description: "Opt in to focus, pointer, keyboard, and assistive activation; false by default." },
      { name: "id?", type: "string", description: "Required non-empty command target when interactive." },
      { name: "label?", type: "string", description: "Accessible name override; descendant text is the fallback." },
      { name: "disabled?", type: "boolean", description: "Disables an interactive Badge." },
      { name: "style?", type: "CellLayoutStyle", description: "Cell layout; one content Cell is reserved on each side by default." },
    ],
  },
  {
    slug: "select",
    title: "Select",
    description: "Choose one value from a Cell-anchored listbox.",
    composition: `Select
├── SelectTrigger
└── SelectContent (optional)
    └── SelectItem (repeatable)`,
    usage: `import {
  Root,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  Text,
} from "@chardesk/cell-ui";
import { CellSurface, useCellSelectState } from "@chardesk/cell-ui/browser";

const themes = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" },
];

export function SelectExample() {
  const select = useCellSelectState("theme", themes, {
    defaultSelectedId: "dark",
  });
  return (
    <CellSurface
      focusedId={select.focusedId}
      onCommand={select.dispatch}
      viewport={{ width: 32, height: 7 }}
    >
      <Root id="root">
        <Select id={select.id}>
          <SelectTrigger
            id={select.triggerId}
            label="Theme"
            placeholder="Select theme"
            expanded={select.open}
            controlsId={select.open ? select.contentId : undefined}
          >
            <Text>{select.selectedItem?.label ?? "Select theme"}</Text>
          </SelectTrigger>
          <SelectContent
            id={select.contentId}
            open={select.open}
            label="Theme options"
            scrollY={select.scrollY}
          >
            {select.items.map((item, index) => (
              <SelectItem
                id={item.id}
                key={item.id}
                disabled={item.disabled}
                selected={select.selectedId === item.id}
                positionInSet={index + 1}
                setSize={select.items.length}
              >
                <Text>{item.label}</Text>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "Select.style", type: "CellLayoutStyle", description: "Overrides the natural width shared by Trigger and Content." },
      { name: "children", type: "SelectTrigger, SelectContent?", description: "One direct Trigger followed by optional direct Content; Items belong directly to Content." },
      { name: "Select.variant?", type: '"surface" | "ghost"', description: "Shared surface recipe; the local value overrides the global recipe." },
      { name: "SelectTrigger.expanded", type: "boolean", description: "Controls disclosure state and chrome." },
      { name: "SelectTrigger.placeholder?", type: "string", description: "Reserves a stable natural width when the empty label is wider than every Item." },
      { name: "SelectTrigger.controlsId?", type: "string", description: "Relates the open Trigger to its listbox." },
      { name: "SelectContent", type: "Cell primitive", description: "Portaled listbox anchored to the Trigger." },
      { name: "SelectContent.open?", type: "boolean", description: "Hides the listbox while keeping Items available for stable width measurement." },
      { name: "SelectContent.frame?", type: '"none" | "bordered"', description: "Optional one-Cell dropdown frame; none by default." },
      { name: "SelectContent.borderShape?", type: '"square" | "rounded"', description: "Border glyphs when Content is bordered." },
      { name: "SelectContent.scrollY?", type: "number", description: "Controlled offset for a constrained listbox." },
      { name: "SelectItem.selected?", type: "boolean", description: "Persistent committed selection." },
      { name: "useCellSelectState", type: "CellSelectState", description: "Owns open, provisional focus, selection, listbox scroll, and commands." },
    ],
  },
  {
    slug: "combobox",
    title: "Combobox",
    description: "Click the input row to open local options, filter, then commit one value.",
    composition: `Combobox
├── ComboboxInput
└── ComboboxContent (optional)
    └── ComboboxItem (repeatable)`,
    usage: `import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  Root,
  Text,
} from "@chardesk/cell-ui";
import { CellSurface, useCellComboboxState } from "@chardesk/cell-ui/browser";

const fonts = [
  { id: "maple", label: "Maple Mono" },
  { id: "fusion", label: "Fusion Pixel 12px Mono" },
];

export function ComboboxExample() {
  const combo = useCellComboboxState("font", fonts, { defaultSelectedId: "maple" });
  return (
    <CellSurface
      viewport={{ width: 32, height: 8 }}
      focusedId={combo.focusedId}
      onCommand={combo.dispatch}
    >
      <Root>
        <Combobox id={combo.id}>
          <ComboboxInput
            id={combo.inputId}
            label="Font"
            state={combo.inputSnapshot}
            expanded={combo.open}
            activeDescendantId={combo.activeId ?? undefined}
          />
          <ComboboxContent
            id={combo.contentId}
            open={combo.open}
            label="Font options"
            scrollY={combo.scrollY}
          >
            {combo.items.map((item) => (
              <ComboboxItem
                id={item.id}
                key={item.id}
                hidden={
                  !combo.filteredItems.some((candidate) => candidate.id === item.id)
                }
                active={combo.activeId === item.id}
                selected={combo.selectedId === item.id}
              >
                <Text>{item.label}</Text>
              </ComboboxItem>
            ))}
          </ComboboxContent>
        </Combobox>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "Combobox.disabled?", type: "boolean", description: "Disables the input and every candidate." },
      { name: "ComboboxInput.state", type: "CellTextSnapshot", description: "Controlled editor state; selection underlines while editing and only the Cell Cursor inverts." },
      { name: "ComboboxInput.style?", type: "CellSingleLineInputStyle", description: "Width constraints and flex behavior; height, padding, and border belong to the component." },
      { name: "ComboboxInput.activeDescendantId?", type: "string", description: "Relates keyboard navigation to one active option without moving focus." },
      { name: "ComboboxContent", type: "Cell primitive", description: "Portaled listbox anchored to the input." },
      { name: "ComboboxContent.open?", type: "boolean", description: "Hides the listbox while keeping all Items available for stable width measurement." },
      { name: "Combobox.variant?", type: '"surface" | "ghost"', description: "Shared surface recipe; the local value overrides the global recipe." },
      { name: "ComboboxContent.frame?", type: '"none" | "bordered"', description: "Optional one-Cell dropdown frame; none by default." },
      { name: "ComboboxItem.active?", type: "boolean", description: "Provisional keyboard or pointer candidate, separate from committed selection." },
      { name: "ComboboxItem.hidden?", type: "boolean", description: "Excludes a filtered candidate from layout, semantics, and interaction without changing the natural width." },
      { name: "useCellComboboxState", type: "CellComboboxState", description: "Owns local filtering, editor state, active candidate, selection, opening, and scroll." },
    ],
  },
  {
    slug: "checkbox",
    title: "Checkbox",
    description: "Toggle boolean or indeterminate state through one Cell command path.",
    usage: `import { useState } from "react";
import { Checkbox, Root, Text, type WidgetCommand } from "@chardesk/cell-ui";
import { CellSurface, useCellCheckboxState } from "@chardesk/cell-ui/browser";

export function CheckboxExample() {
  const autosave = useCellCheckboxState("autosave", {
    defaultChecked: "indeterminate",
  });
  const [focusedId, setFocusedId] = useState("autosave");
  const dispatch = (command: WidgetCommand) => {
    if (command.type === "focus") setFocusedId(command.targetId);
    autosave.dispatch(command);
  };
  return (
    <CellSurface
      focusedId={focusedId}
      onCommand={dispatch}
      renderSemanticNode={autosave.renderSemanticNode}
      viewport={{ width: 24, height: 1 }}
    >
      <Root id="root">
        <Checkbox
          id="autosave"
          label="Autosave"
          checked={autosave.checked}
          focused={focusedId === "autosave"}
        >
          <Text>Autosave</Text>
        </Checkbox>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "checked?", type: "boolean | \"indeterminate\"", description: "Controls [ ], [x], or [-]." },
      { name: "id?", type: "string", description: "Stable focus and activate command target." },
      { name: "label?", type: "string", description: "Accessible name; descendant text is the fallback." },
      { name: "disabled?", type: "boolean", description: "Prevents focus, hover, and activation." },
      { name: "focused?", type: "boolean", description: "Controlled logical focus state." },
      { name: "children?", type: "ReactNode", description: "Cell-native label content." },
      { name: "useCellCheckboxState", type: "(id, options?)", description: "Supplies SDK checked state, Cell command dispatch, and a semantic host." },
      { name: "nextCellCheckboxState", type: "(CellCheckboxState) => CellCheckboxState", description: "Compatibility helper for Descriptor consumers that manage their own state." },
    ],
  },
  {
    slug: "slider",
    title: "Slider",
    description: "Select one stepped value or a bounded interval on a Cell-native track.",
    usage: `import { useState } from "react";
import { Root, Slider, type WidgetCommand } from "@chardesk/cell-ui";
import { CellSurface } from "@chardesk/cell-ui/browser";

export function SliderExample() {
  const [value, setValue] = useState(50);
  const dispatch = (command: WidgetCommand) => {
    if (command.type === "set-value" && command.targetId === "volume") {
      setValue(command.value);
    }
  };
  return (
    <CellSurface
      focusedId="volume"
      onCommand={dispatch}
      viewport={{ width: 26, height: 1 }}
    >
      <Root id="root" style={{ direction: "row" }}>
        <Slider
          id="volume"
          label="Volume"
          value={value}
          valueText={String(value) + " percent"}
          min={0}
          max={100}
          step={1}
          focused
          style={{ width: 26 }}
        />
      </Root>
    </CellSurface>
  );
}

// Two endpoints use the same Slider; handle set-value by thumb id.
<Slider
  id="range"
  label="Volume range"
  value={[25, 75]}
  thumbs={[
    { id: "start", label: "Minimum" },
    { id: "end", label: "Maximum" },
  ]}
/>;`,
    api: [
      { name: "value", type: "number | readonly [number, number]", description: "Controlled single value or bounded interval." },
      { name: "id / label", type: "string", description: "Required for an interval; names its group and command target." },
      { name: "min? / max?", type: "number", description: "Allowed range; defaults to 0–100." },
      { name: "step?", type: "number", description: "Keyboard and pointer increment; defaults to 1." },
      { name: "valueText?", type: "string", description: "Single-value aria-valuetext without visible UI." },
      { name: "thumbs", type: "readonly [SliderThumb, SliderThumb]", description: "Required for an interval; each endpoint has an id and label, with optional valueText and focused state." },
      { name: "disabled?", type: "boolean", description: "Prevents focus, hover, keyboard, tap, and drag." },
      { name: "focused?", type: "boolean", description: "Single-value logical focus; interval focus belongs to each thumb." },
      { name: "WidgetCommand", type: "set-value", description: "Targets the Slider id for one value or the endpoint id for an interval." },
    ],
  },
  {
    slug: "input",
    title: "Input",
    description: "Edit a single line of Unicode text on the Cell grid.",
    composition: `Field (optional)
└── TextInput | TextArea | Select | Combobox (exactly one)`,
    usage: `import { Field, Root, TextInput } from "@chardesk/cell-ui";
import {
  CellSurface,
  useCellTextField,
  useCellTextState,
} from "@chardesk/cell-ui/browser";

export function InputExample() {
  const input = useCellTextState("file-name", { value: "notes.txt" });
  const field = useCellTextField({
    fieldId: "file-name-field",
    controlId: "file-name",
    label: "File name",
    error: input.snapshot.value ? undefined : "Required",
  });
  return (
    <CellSurface
      viewport={{ width: 36, height: 3 }}
      onCommand={input.dispatch}
      renderSemanticNode={field.renderSemanticNode}
      renderNativeTextarea={field.renderNativeTextarea}
    >
      <Root id="root">
        <Field {...field.descriptor}>
          <TextInput id="file-name" state={input.snapshot} style={{ width: 36 }} />
        </Field>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "id?", type: "string", description: "Stable text command target identity." },
      { name: "state", type: "CellTextSnapshot", description: "Controlled value, selection, cursor, and scroll state." },
      { name: "label?", type: "string", description: "Accessible textbox name." },
      { name: "disabled?", type: "boolean", description: "Prevents focus and editing." },
      { name: "readOnly?", type: "boolean", description: "Allows focus and selection without editing." },
      { name: "variant?", type: '"surface" | "ghost"', description: "Local surface recipe; overrides the global recipe and otherwise defaults to surface." },
      { name: "style?", type: "CellSingleLineInputStyle", description: "Width constraints and flex behavior; height, padding, and border belong to the component." },
      { name: "textStyle?", type: "CellTextStyle", description: "Foreground, background, and emphasis." },
      { name: "Field", type: "{ id: string; label: string; error?: string; style?: CellLayoutStyle }", description: "Optional shared label and validation message for TextInput, TextArea, Select, or Combobox. The focus-bearing control receives aria-invalid and the error description." },
    ],
  },
  {
    slug: "tabs",
    title: "Tabs",
    description: "Switch between related Cell panels with one selected tab.",
    composition: `Tabs
└── Tab (repeatable)

TabPanel (sibling of Tabs; linked to Tab by ID)`,
    usage: `import { Root, Tab, TabPanel, Tabs, Text } from "@chardesk/cell-ui";
import { CellSurface, useCellTabsState } from "@chardesk/cell-ui/browser";

const items = [
  { id: "code", label: "Code", panelId: "code-panel" },
  { id: "preview", label: "Preview", panelId: "preview-panel" },
];

export function TabsExample() {
  const tabs = useCellTabsState(items, { defaultSelectedId: "code" });
  const selected = tabs.items.find((item) => item.id === tabs.selectedId);
  return (
    <CellSurface
      viewport={{ width: 28, height: 5 }}
      focusedId={tabs.focusedId}
      onCommand={tabs.dispatch}
    >
      <Root>
        <Tabs label="Views" orientation="horizontal">
          {tabs.items.map((item) => (
            <Tab
              key={item.id}
              id={item.id}
              controlsId={item.panelId}
              focused={tabs.focusedId === item.id}
              selected={tabs.selectedId === item.id}
            >
              <Text>{item.label}</Text>
            </Tab>
          ))}
        </Tabs>
        {selected && (
          <TabPanel
            id={selected.panelId}
            label={selected.label}
            labelledById={selected.id}
          >
            <Text>{selected.label} content</Text>
          </TabPanel>
        )}
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "Tabs.label?", type: "string", description: "Accessible tab-list name." },
      { name: "Tabs.orientation?", type: '"horizontal" | "vertical"', description: "Collection orientation; this example uses horizontal navigation." },
      { name: "Tabs.variant?", type: '"underline" | "solid"', description: "Underline by default; solid keeps the one-row inverse selection." },
      { name: "Tab.id", type: "string", description: "Stable focus and activation target." },
      { name: "Tab.controlsId?", type: "string", description: "ID of the associated TabPanel." },
      { name: "Tab.focused?", type: "boolean", description: "Controlled logical focus state." },
      { name: "Tab.selected?", type: "boolean", description: "Controlled selected state." },
      { name: "Tab.disabled?", type: "boolean", description: "Prevents focus and selection." },
      { name: "TabPanel.labelledById?", type: "string", description: "ID of the tab naming this panel." },
      { name: "useCellTabsState", type: "items, options", description: "Keeps focus and selection outside the renderer; dispatches Cell commands." },
    ],
  },
  {
    slug: "scroll-area",
    title: "ScrollArea",
    description: "Scroll overflowing Cell content with keys, wheel, track, or thumb.",
    usage: `import { Root, ScrollArea, Text } from "@chardesk/cell-ui";
import { CellSurface, useCellScrollState } from "@chardesk/cell-ui/browser";

export function ScrollAreaExample() {
  const scroll = useCellScrollState();
  const offset = scroll.offset("rows");
  return (
    <CellSurface viewport={{ width: 32, height: 6 }} onCommand={scroll.dispatch}>
      <Root id="root">
        <ScrollArea
          id="rows"
          frame="bordered"
          scrollX={offset.x}
          scrollY={offset.y}
          style={{ height: 6 }}
        >
          {Array.from({ length: 10 }, (_, index) => (
            <Text key={index}>Row {index + 1}</Text>
          ))}
        </ScrollArea>
      </Root>
    </CellSurface>
  );
}`,
    api: [
      { name: "id?", type: "string", description: "Stable scroll target identity." },
      { name: "scrollX?", type: "number", description: "Controlled horizontal Cell offset." },
      { name: "scrollY?", type: "number", description: "Controlled vertical Cell offset." },
      { name: "useCellScrollState", type: "CellScrollState", description: "Keeps both offsets and focus reveals by scroll target ID." },
      { name: "variant?", type: '"surface" | "ghost"', description: "Local surface recipe; overrides the global recipe and otherwise defaults to ghost." },
      { name: "frame?", type: '"none" | "bordered"', description: "Optional one-Cell border, independent of background." },
      { name: "borderShape?", type: '"square" | "rounded"', description: "Border glyphs when the viewport is bordered." },
      { name: "style?", type: "CellLayoutStyle", description: "Viewport size and padding." },
    ],
  },
  {
    slug: "text", title: "Text", description: "Render Unicode text in the Cell layout without browser text nodes.",
    usage: `import { Root, Text } from "@chardesk/cell-ui";

<Root>
  <Text textStyle={{ bold: true }}>Hello, 世界</Text>
</Root>;`,
    api: [
      { name: "children", type: "string | number", description: "Text to lay out on integer Cells." },
      { name: "textStyle?", type: "CellTextStyle", description: "Cell foreground and text emphasis." },
      { name: "style?", type: "CellLayoutStyle", description: "Cell geometry and wrapping." },
    ],
  },
  {
    slug: "text-area", title: "TextArea", description: "Edit multiline Cell text with retained selection and scrolling.",
    usage: `import { Root, TextArea } from "@chardesk/cell-ui";
import { useCellTextState } from "@chardesk/cell-ui/browser";

const editor = useCellTextState("notes", { value: "Hello", multiline: true });
<Root>
  <TextArea id="notes" label="Notes" state={editor.snapshot} style={{ height: 6 }} />
</Root>;`,
    api: [
      { name: "state", type: "CellTextSnapshot", description: "Controlled text, caret, selection, and scroll state." },
      { name: "label?", type: "string", description: "Accessible editor name." },
      { name: "variant? / frame?", type: "SurfaceVariant / CellFrame", description: "Independent background and Cell border; defaults to a frameless surface in Rich and a square border in Text." },
      { name: "borderShape?", type: "CellBorderShape", description: "Rich bordered frame shape; Text always uses a square character border." },
      { name: "style?", type: "CellLayoutStyle", description: "Editor viewport dimensions and padding; Rich frameless surface defaults to one content Cell on each horizontal side." },
    ],
  },
  {
    slug: "table", title: "Table", description: "Display read-only rows on a Cell grid with lines or alternating backgrounds.",
    composition: `Table
└── TableRow (repeatable)
    └── TableCell (one per column)`,
    usage: `import { Root, Table, TableRow, TableCell } from "@chardesk/cell-ui";

<Root>
  <Table
    label="Files"
    variant="outline"
    columns={[
      { label: "Name", width: 12 },
      { label: "Status", width: 10 },
      { label: "Size", width: 7, align: "right" },
    ]}
  >
    <TableRow>
      <TableCell>Notes.txt</TableCell>
      <TableCell>Synced</TableCell>
      <TableCell>12 KB</TableCell>
    </TableRow>
    <TableRow>
      <TableCell>Draft.md</TableCell>
      <TableCell>Editing</TableCell>
      <TableCell>3 KB</TableCell>
    </TableRow>
  </Table>
</Root>;`,
    api: [
      { name: "label", type: "string", description: "Accessible table name." },
      { name: "columns", type: "TableColumn[]", description: "Ordered headers and integer Cell widths; optional right alignment." },
      { name: "variant?", type: '"plain" | "outline" | "surface"', description: "Gap-separated, square boxed, or alternating row backgrounds." },
      { name: "TableRow / TableCell", type: "children", description: "One read-only text cell per column, in order." },
    ],
  },

];

type GuideSection = Readonly<{
  id: string;
  title: string;
  tocLabel?: string;
  body?: string;
  code?: string;
  demo?: "settings" | "progress" | "notes" | "macintosh" | "markdown";
  probeId?: string;
  installation?: boolean;
  api?: readonly ComponentApiRow[];
  codeLanguage?: "tsx" | "text";
  link?: Readonly<{ label: string; href: string }>;
  links?: readonly Readonly<{ label: string; href: string }>[];
}>;
export type GuideContent = Readonly<{ slug: string; title: string; description: string; sections: readonly GuideSection[] }>;

export const markdownPreviewSource = `# Field Notes

Cells make **structure** readable. Try *emphasis* and \`inline code\`.

Read [Philosophy](#/guides/philosophy).

## Checklist

- [x] Build UI
- [ ] Share it
- Keep notes
  - Include the details

## Steps

1. Write Markdown
2. Render Cells

> Source stays yours.

---

## Code

\`\`\`ts
const ready = true;
\`\`\`

## Table

| Element | Cell output |
| :--- | ---: |
| Link | Focusable |
| List | Structured |

Read [Installation](#/guides/installation).

## Fallbacks

~~Old wording~~ stays visible.

![Flow diagram](flow.png)`;

export const guideContent: readonly GuideContent[] = [
  {
    slug: "introduction", title: "Introduction",
    description: "Build Cell-native React interfaces for people and agents. People use the visible UI; agents inspect its editable source and committed frame to revise and verify it.",
    sections: [
      { id: "philosophy", title: "Why Cells?", body: "Try Theme and Sound below. Their labels, controls, and pointer targets share integer Cell geometry, so the interface a person uses can also be inspected in a committed frame. Cell UI ships as source you can change, with fewer built-in knobs to work around. Drag to select visible Unicode; hold Option (⌥) + Command (⌘) and drag on macOS, or Alt and drag on Windows/Linux, for a rectangular Cell Range.", link: { label: "Read the philosophy", href: "#/guides/philosophy" } },
      { id: "settings", title: "Compose a settings panel", body: "Select and Checkbox share the same Cell grid and input model; try the menu and the checkbox with pointer or keyboard.", demo: "settings", code: `const themeItems = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];
const theme = useCellSelectState("theme", themeItems, { defaultSelectedId: "dark" });
const sound = useCellCheckboxState("sound", { defaultChecked: true });

// Project theme.selectedId and sound.checked inside one Root.`, link: { label: "Select component", href: "#/components/select" } },
      { id: "progress", title: "Show progress in text", body: "The outline, fill, and empty track are Unicode Cells, not a painted approximation. Start an upload and watch it advance in uneven steps.", demo: "progress", code: `const [progress, setProgress] = useState(0); // Your task updates this value.

<Root>
  <Text>Uploading files</Text>
  <Progress
    id="upload"
    label="Upload"
    value={progress}
    variant="outline"
    style={{ width: 26 }}
  />
  <Button id="start">
    <Text>Start</Text>
  </Button>
</Root>;`, link: { label: "Progress component", href: "#/components/progress" } },
      { id: "notes", title: "Edit Unicode in place", body: "Type into the note. Text editing uses the browser's native input path while the committed frame keeps the same Cell geometry and Unicode source.", demo: "notes", code: `const note = useCellTextState("note", { value: "Hello, 世界 👋", multiline: true });

<CellSurface viewport={{ width: 32, height: 7 }} onCommand={note.dispatch}>
  <Root>
    <TextArea id="note" label="Notes" state={note.snapshot} />
  </Root>
</CellSurface>;`, link: { label: "TextArea component", href: "#/components/text-area" } },
      { id: "start", title: "Make it yours", body: "Install the complete library into your project, then edit the source directly. Use the component pages for full wiring and public props; keep product-specific choices in your own code.", link: { label: "Installation", href: "#/guides/installation" } },
    ],
  },
  {
    slug: "philosophy", title: "Philosophy",
    description: "UI as Text is the goal: people should understand and use the visible Cells, while agents inspect source, frame, and semantics to revise the interface. No single projection carries every detail. Three Cell-native principles support this shared medium.",
    sections: [
      { id: "everything-is-cell", title: "Everything is Cell", body: "Layout, paint, hit targets, scrolling, selection, and copy use integer Cells. Visible characters remain Unicode in Cell.text, whether painted by a font or Cell graphics; backgrounds are metadata, not characters. Every visible Cell belongs to a Widget or its chrome, so an outlined Table's borders can be copied and traced to their owner.", link: { label: "Cell-native design contract", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/cell-ui/design.mdx" } },
      { id: "every-input-becomes-a-command", title: "Every Input becomes a Command", tocLabel: "Input Becomes Command", body: "Keyboard, pointer, wheel, native text input, and assistive actions reach Widget commands. Keyboard operation is complete; a pointer acts directly on the visible Cell target. Enter and a complete tap on a Button reach the same action, and hover is never required to finish it.", link: { label: "Explore the visual philosophy", href: "#/guides/classic-macintosh" } },
      { id: "one-state-many-projections", title: "One State, Many Projections", tocLabel: "State & Projections", body: "Applications own business values. Focus, selection, press, expansion, disabled, and editing state that affect the interface appear in the committed Cell Scene. Canvas, Semantic DOM, Unicode clipboard, and headless tests consume that Widget commit; a Table can truncate a filename visually while its semantic label keeps the full name. Today, ordinary Cell Range copy preserves visible Unicode, not every color-only state or semantic detail. A complete UI-as-text export is a future projection of the same commit, not a change to ordinary copy.", link: { label: "See Markdown", href: "#/guides/markdown" } },
    ],
  },
  {
    slug: "classic-macintosh", title: "Classic Macintosh",
    description: "A clear visual hierarchy and direct, forgiving interaction—translated into Cell UI rather than copied as a retro skin.",
    sections: [
      { id: "direct-manipulation", title: "Direct manipulation", body: "The visible Cell is the target. Toggle Sound, then Apply or Reset in this small preferences window; pointer and keyboard act on the same controls.", demo: "macintosh" },
      { id: "immediate-feedback", title: "Immediate feedback", body: "A checkbox changes its mark when activated. Apply changes the status to Saved. The result appears in the same committed Cell frame as the control." },
      { id: "perceptual-stability", title: "Perceptual stability", body: "A control keeps its place as state changes. Sound, actions, and status stay in fixed rows, so a changing label never makes the next target jump." },
      { id: "user-control", title: "Forgiving and in control", body: "Reset restores the initial preference. Actions have visible consequences and a clear way back; no hover-only path is needed." },
      { id: "few-modes", title: "Few modes", body: "The same window contains the setting and its actions. Avoid hidden editing modes when a direct control can express the state." },
      { id: "black-and-white", title: "Black-and-white first", body: "Borders, spacing, text, and marks distinguish controls before color does. Solid and ghost Buttons show action hierarchy without depending on hue." },
      { id: "consistent-grammar", title: "Consistent grammar", body: "Square borders frame the window; a marked checkbox means on, and the primary action remains solid. These meanings should hold across Cell UI components." },
      { id: "modern-translation", title: "Cell-native, modern host", body: "Light is the canonical Macintosh-inspired palette; Dark inverts the hierarchy without changing layout or behavior. Semantic DOM, keyboard and touch input, Unicode, and accessibility remain modern Cell UI contracts—not claims of historical pixel accuracy.", link: { label: "Macintosh design standard", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/apps/docs/content/docs/development/cell-ui/macintosh.mdx" } },
    ],
  },
  {
    slug: "markdown", title: "Markdown",
    description: "Read Markdown as a Cell-native document. This Gallery publishes its source .md pages through llms.txt.",
    sections: [
      { id: "preview", title: "Preview", demo: "markdown", probeId: "markdown-example" },
      { id: "installation", title: "Installation", installation: true,
        body: "Install the editable Cell UI source with the shared registry setup.",
        link: { label: "Installation guide", href: "#/guides/installation" } },
      { id: "usage", title: "Usage", code: `import { Markdown, Root } from "@/lib/cell-ui";
import { CellSurface } from "@/lib/cell-ui/browser";

const source = "# Field Notes\\n\\n**Bold** and *italic* remain source text.";

export function MarkdownExample() {
  return (
    <CellSurface viewport={{ width: 40, height: 12 }}>
      <Root>
        <Markdown source={source} />
      </Root>
    </CellSurface>
  );
}` },
      { id: "source", title: "View source", links: [
        { label: "markdown.ts", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/cell-ui/src/markdown.ts" },
        { label: "markdown-code.ts", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/cell-ui/src/markdown-code.ts" },
        { label: "react.tsx", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/cell-ui/src/react.tsx" },
      ] },
      { id: "api", title: "API", body: "Markdown renders for reading. Headings keep plain hashes; tables align columns; thematic breaks render as /////. TSX/TS/JS, JSON, and shell code fences use syntax colors; other languages stay plain. Cell Range copies visible text. Fence markers stay hidden; safe links stay interactive; raw HTML stays inert.", link: { label: "Theming", href: "#/guides/theming" }, api: [
        { name: "source", type: "string", description: "Markdown source to render." },
        { name: "id?", type: "string", description: "Stable identity for the document root." },
        { name: "style?", type: "CellLayoutStyle", description: "Document layout overrides." },
        { name: "renderCodeBlock?", type: "(block: MarkdownCodeBlock) => ReactElement", description: "Replace a code block with Cell descriptors. The block includes raw source, code, language, and line bounds." },
        { name: "highlightCodeLine?", type: "(line: string, lineIndex: number) => MarkdownCodeToken[]", description: "Override default code colors without changing the text. Invalid token coverage falls back to built-in highlighting." },
      ] },
    ],
  },
  {
    slug: "installation", title: "Installation",
    description: "Install the complete editable Cell UI source through the shadcn registry.",
    sections: [
      {
        id: "sdk-preview",
        title: "UI SDK preview",
        body: "UI SDK supplies shared interactions and Agent actions for the integrated controls. Cell UI owns the design and Canvas rendering. To install this preview, pass the linked Registry item URL to shadcn add. Shadcn installs the dependencies pinned in that item.",
        link: { label: "Preview Registry item JSON", href: "/cell-ui.json" },
      },
      { id: "configure", title: "Configure", body: "For the published Cell UI registry, add or merge these fields in your React project's components.json:", code: `{
  "aliases": { "lib": "@/lib" },
  "registries": {
    "@chardesk": "https://sayhi-bzb.github.io/CharDesk/{name}.json"
  }
}` },
      { id: "command", title: "Command", body: "Install the full cell-ui item. The registry copies source to your lib alias and declares npm dependencies.", code: installationCommands.npm },
      { id: "github", title: "Without configuration", body: "To install without a registries entry, use the GitHub address:", code: "npx shadcn@latest add Sayhi-bzb/CharDesk/cell-ui" },
      { id: "manual", title: "Manual", body: "The published item JSON is the authoritative file and dependency list. Install its dependencies; copy each files[].content to files[].target, resolving @lib through components.json aliases.lib. Keep relative paths, including the keyboard adapter. Do not install the private workspace package.", link: { label: "Published item JSON", href: "https://sayhi-bzb.github.io/CharDesk/cell-ui.json" } },
      { id: "update", title: "Update", body: "The installed files are yours to edit. Before a later shadcn add overwrites them, review its diff against your local changes. The repository verifies fresh installation with npm run cell-ui:registry:smoke." },
    ],
  },
  {
    slug: "integration", title: "Integration",
    description: "Connect Cell descriptors, browser projection, and application-owned state.",
    sections: [
      { id: "surface", title: "Surface", body: "Import descriptors and CellUiRuntime from @/lib/cell-ui; import CellSurface and state adapters from @/lib/cell-ui/browser. Root is the top-level structural descriptor. CellSurface retains the runtime across viewport, theme, and presentation changes. Presentation defaults to rich; text is an equally interactive Unicode rendering of the same state and commands.", code: `import { Root, Text } from "@/lib/cell-ui";
import { CellSurface } from "@/lib/cell-ui/browser";

<CellSurface
  viewport={{ width: 30, height: 4 }}
  presentation="text"
  onCommand={dispatch}
>
  <Root>
    <Text>Hello, Cells</Text>
  </Root>
</CellSurface>;` },
      { id: "viewport", title: "Browser viewport", body: "Browser hosts can derive an integer Cell viewport from a measured parent without stretching Cells. useCellViewport owns ResizeObserver measurement; the host passes its viewport and returned metrics to CellSurface. Headless hosts continue to pass viewport explicitly.", code: `import { useRef } from "react";
import { Root, Text } from "@/lib/cell-ui";
import { CellSurface, useCellViewport } from "@/lib/cell-ui/browser";

function ResponsiveSurface() {
  const elementRef = useRef<HTMLDivElement>(null);
  const { viewport, metrics, ready } = useCellViewport({ elementRef });
  return (
    <div ref={elementRef}>
      {ready ? (
        <CellSurface viewport={viewport} metrics={metrics} onCommand={() => {}}>
          <Root>
            <Text>Measured Cells</Text>
          </Root>
        </CellSurface>
      ) : null}
    </div>
  );
}` },
      { id: "geometry", title: "Geometry diagnostics", body: "resolveCellSurfaceGeometry exposes the committed surface and canvas rectangles, Cell viewport, metrics, guard Cells, and content Cell rect. Use it to distinguish a small viewport from a clipped DOM surface.", code: `import { resolveCellSurfaceGeometry } from "@/lib/cell-ui/browser";

const geometry = resolveCellSurfaceGeometry(surfaceElement);
console.log(geometry?.viewport, geometry?.canvasRectPx);` },
      { id: "state", title: "State and commands", body: "Application state remains outside the renderer. Pass controlled values and focused IDs into descriptors, then handle CellSurface onCommand or use the matching /browser state adapter. Direct adapter dispatch has no presentation lifecycle." },
      { id: "virtual-multiple-selection", title: "Virtual List multi-selection", body: "Set selectionMode to multiple on List and useCellVirtualListState. Space toggles an item. Shift with the arrow keys or a pointer extends the range while keeping its anchor.", link: { label: "Open the 100,000-row multi-select fixture", href: "#/__fixtures/virtualization-multiple" } },
      { id: "reordering", title: "Reordering", body: "Use List's reorderable capability with stable List and ListItem IDs. Pointer drag previews the row and insertion point; release or Alt+↑/↓ emits a reorder command. Application state owns the final order. Try the live host fixture to drag the visible Cell rows.", link: { label: "Open live drag fixture", href: "#/__fixtures/overlay-host" }, code: `import { useState } from "react";
import { List, ListItem, Root, Text, reorderCellItems } from "@/lib/cell-ui";
import { CellSurface } from "@/lib/cell-ui/browser";

function Layers() {
  const [items, setItems] = useState([
    { id: "title", label: "Title" },
    { id: "chart", label: "Chart" },
  ]);
  return (
    <CellSurface
      viewport={{ width: 24, height: 4 }}
      onCommand={(command) => {
        if (command.type === "reorder")
          setItems((current) => [
            ...reorderCellItems(current, command.targetId, command.toIndex),
          ]);
      }}
    >
      <Root>
        <List id="layers" label="Layers" reorderable>
          {items.map((item) => (
            <ListItem key={item.id} id={item.id} label={item.label}>
              <Text>{item.label}</Text>
            </ListItem>
          ))}
        </List>
      </Root>
    </CellSurface>
  );
}` },
      { id: "overlays", title: "Overlay host", body: "Mount one CellOverlayHost around participating surfaces. It owns stacking, viewport placement, outside/Escape dismissal, modal background inertness, and focus return. Outside input closes nonmodal layers above its target; Escape closes only the top layer. App state controls visibility. Menu uses CellPopover or CellContextMenu; CellAlertDialog is modal; Toast shares the host layer without taking focus.", links: [
        { label: "Menu", href: "#/components/menu" },
        { label: "Toast", href: "#/components/toast" },
        { label: "Browser host source", href: "https://github.com/Sayhi-bzb/CharDesk/blob/main/packages/cell-ui/src/browser-overlay-host.tsx" },
      ] },
      { id: "headless", title: "Headless hosts", body: "CellUiRuntime commits a dense Cell buffer and Scene without a browser. Headless hosts supply viewport, state, focus, and animationTimeMs explicitly. The browser adapter supplies font loading, pointer, input, and semantic focus." },
    ],
  },
  {
    slug: "theming", title: "Theming",
    description: "Resolve one Cell theme into a browser palette and component recipes.",
    sections: [
      { id: "defaults", title: "Defaults", body: "CLASSIC_MAC_LIGHT_THEME is the package default; CLASSIC_MAC_DARK_THEME inverts its hierarchy. semanticColors gives info, success, warning, and danger each a text color, surface, and surface foreground. Link uses info text by default; Markdown prose and Badge/Alert also derive defaults from semanticColors. Explicit Link textStyle.color overrides that default. Markdown syntax uses codeKey, codeValue, codeCommand, and codeComment colors. Badge/Alert error maps to danger. resolveCellUiTheme(partial) accepts semanticColors, markdownColors, and badgeStyles overrides. Surface backgrounds do not alter copied Cell text." },
      { id: "css", title: "CSS tokens", body: "The /browser entry exports readCellCssTheme(element) and useCellCssTheme(ref, revision). Shared --cell-tone-{info,success,warning,danger} tokens have optional -surface and -surface-foreground partners. Markdown's --cell-markdown-* and Badge's --cell-badge-* tokens override their roles; syntax uses --cell-markdown-code-{key,value,command,comment}. Apply CSS changes before the hook's layout effect; bump revision after external stylesheet changes." },
      { id: "surface", title: "Surface and frame", body: "Every ghost surface fills with the nearest parent background, falling back to the page background; surface uses the elevated background. Box, ScrollArea, TextArea, Dialog, and Tooltip share this rule. Frame and border remain independent. Geometry belongs to CellLayoutStyle, not the theme." },
    ],
  },
  {
    slug: "testing", title: "Testing",
    description: "Inspect the committed Cell frame instead of inferring behavior from pixels.",
    sections: [
      { id: "probe", title: "Cell probe", body: "Set probeId only on development or test surfaces. readCellSurfaceProbe(element) returns the latest structured frame, including exact glyphs, styles, owners, geometry, and overlays. Without probeId no structured snapshot is created; data-cell-text remains the lightweight projection.", code: `const snapshot = readCellSurfaceProbe(
  document.querySelector('[data-cell-probe="example"]')!,
);
console.log(snapshot?.text);` },
      { id: "audit", title: "Font audit", body: "Set fontAudit explicitly to verify font measurements against Cell metrics. A ready font is measurable, not necessarily fitting every Cell. Use screenshots for rasterization, color, and DPR; use probes for text, borders, clipping, scrollbars, and interaction results." },
      { id: "pilots", title: "Headless and browser tests", body: "TestPilot consumes the same interaction controller as the browser. Verify command/state contracts headlessly and use browser E2E for focus, native input, font loading, and Canvas presentation." },
      { id: "agent-default", title: "Agent inspection", body: "Browser hosts should installCellDebugBridge() once in development. It publishes listSurfaces, snapshot, inspect, verify, trace, references, and resolveRef on window.__CELL_UI_DEBUG__ even when the visual overlay is disabled. Add ?cell-debug=1 only for CellInspectorOverlay owner highlights; agents should use the bridge rather than DOM selectors." },
    ],
  },
];
