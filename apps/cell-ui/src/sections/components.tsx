import { cloneElement, Fragment, useEffect, useState, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import { dialog } from "@ui-sdk/core/dialog";
import { slider } from "@ui-sdk/core/slider";
import { usePart, usePrimitive, type PrimitiveHandle } from "@ui-sdk/react/primitive";
import {
  Box,
  Alert,
  AlertTitle,
  AlertDescription,
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
  Button,
  Field,
  Badge,
  Checkbox,
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  Toggle,
  Progress,
  Spinner,
  Tooltip,
  Separator,
  RadioGroup,
  RadioItem,
  ScrollArea,
  Slider,
  Tab,
  TabPanel,
  Tabs,
  Table,
  TableRow,
  TableCell,
  Text,
  TextArea,
  TextInput,
  type ButtonVariant,
  type CellUiPresentation,
  type CellBorderShape,
  type CellFrame,
  type ProgressVariant,
  type SpinnerVariant,
  type SeparatorVariant,
  type SurfaceVariant,
  type TabsVariant,
  type TableVariant,
  type WidgetCommand,
} from "@chardesk/cell-ui";
import {
  useCellAccordionState,
  useCellButtonAction,
  useCellCheckboxState,
  useCellComboboxState,
  useCellRadioState,
  useCellSelectState,
  useCellTabsState,
  useCellTextState,
  useCellTextField,
  useCellToggleState,
} from "@chardesk/cell-ui/browser";
import { ComponentPlayground } from "../component-playground";
import {
  renderGalleryCheckbox,
  renderGallerySelect,
} from "../gallery-component-recipes";
import {
  renderPlaygroundCheckboxControl,
  renderPlaygroundSelectControl,
  renderRichOnlySelectControl,
  usePlaygroundFocus,
  playgroundControlWidth,
  surfaceVariantItems,
  frameItems,
  borderShapeItems,
} from "../playground-controls";

const dialogVariantItems = (["surface", "ghost"] as const).map((value) => ({ id: value, label: value }));
const floatingBorderItems = (["square", "rounded", "none"] as const).map((value) => ({ id: value, label: value }));
const alertBorderItems = (["none", "square", "rounded"] as const).map((value) => ({ id: value, label: value }));
const buttonVariantItems = (["solid", "surface", "outline", "ghost"] as const).map((value) => ({ id: value, label: value }));
const buttonSaveIcon = "\uEB4B";
const buttonContentItems = [
  { id: "text", label: "text", text: "Save" },
  { id: "icon-only", label: "icon-only", text: buttonSaveIcon },
  { id: "icon-text", label: "icon + text", text: `${buttonSaveIcon} Save` },
] as const;
const buttonIconSourceItems = [
  { id: "unicode", label: "Unicode" },
  { id: "svg", label: "SVG" },
] as const;
const buttonSvgIcons = {
  "component-button-save-icon": <svg width={16} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
    <path d="M17 21v-8H7v8M7 3v5h8" />
  </svg>,
};
const tableVariantItems = (["plain", "outline", "surface"] as const).map((value) => ({ id: value, label: value }));
const progressVariantItems = (["solid", "outline"] as const).map((value) => ({ id: value, label: value }));
const spinnerVariantItems = (["wheel", "dots"] as const).map((value) => ({ id: value, label: value }));
const tabsVariantItems = (["underline", "solid"] as const).map((value) => ({ id: value, label: value }));
const separatorVariantItems = [
  { id: "line", label: "───────" },
  { id: "slash", label: "///////" },
  { id: "double", label: "═══════" },
  { id: "dots", label: "·······" },
] satisfies readonly Readonly<{ id: SeparatorVariant; label: string }>[];

export const DialogComponentDemo = () => {
  const { api, instance } = usePrimitive(dialog, {});
  const { open } = useSyncExternalStore(instance.subscribe, instance.get, instance.get);
  const variant = useCellSelectState("component-dialog-variant", dialogVariantItems, {
    defaultSelectedId: "surface",
  });
  const border = useCellSelectState("component-dialog-border", floatingBorderItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus("dialog-open", [variant, border]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "dismiss" && command.targetId === "demo-dialog") api.close({ reason: "imperative" });
    if (command.type !== "activate") return;
    if (command.targetId === "dialog-open") api.setOpen(true, { reason: "trigger-press" });
    if (command.targetId === "dialog-cancel" || command.targetId === "dialog-confirm") api.close({ reason: "close-press" });
  };
  return <ComponentPlayground id="component-dialog-playground" label="Dialog component" probeId="component-dialog"
    focusedId={focus.focusedId} onCommand={dispatch} previewMinColumns={36} controlsColumns={29} rows={12} modalScope
    preview={<Box variant="ghost">
      <Button id="dialog-open"><Text>Open dialog</Text></Button>
      {open && <Dialog id="demo-dialog" initialFocusId="dialog-cancel"
        variant={variant.selectedId as SurfaceVariant}
        border={border.selectedId as "none" | CellBorderShape}>
        <DialogTitle>Continue?</DialogTitle>
        <DialogDescription>This is a preview confirmation.</DialogDescription>
        <DialogFooter>
          <Button id="dialog-cancel" variant="ghost"><Text>Cancel</Text></Button>
          <Button id="dialog-confirm"><Text>Continue</Text></Button>
        </DialogFooter>
      </Dialog>}
    </Box>}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("border", border, focus.focusedId),
    ]} />;
};

const accordionNames = ["general", "appearance", "advanced"] as const;
const accordionItems = accordionNames.map((name) => ({
  id: `accordion-${name}`, triggerId: `accordion-${name}-trigger`,
}));

export const AccordionComponentDemo = () => {
  const [disabled, setDisabled] = useState(false);
  const [separated, setSeparated] = useState(false);
  const accordion = useCellAccordionState(accordionItems, { disabled });
  const sound = useCellCheckboxState("accordion-sound", { defaultChecked: true, disabled });
  const theme = useCellSelectState("accordion-theme", [
    { id: "accordion-dark", label: "Dark" }, { id: "accordion-light", label: "Light" },
  ], { defaultSelectedId: "accordion-dark" });
  const focus = usePlaygroundFocus("accordion-general-trigger", [theme]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    accordion.dispatch(command);
    sound.dispatch(command);
    if (command.type === "activate" && command.targetId === "accordion-disabled") setDisabled((current) => !current);
    if (command.type === "activate" && command.targetId === "accordion-separator") setSeparated((current) => !current);
  };
  return <ComponentPlayground id="component-accordion-playground" label="Accordion component" probeId="component-accordion"
    focusedId={focus.focusedId} onCommand={dispatch}
    renderSemanticNode={(node, element) => node.id === "accordion-sound"
      ? sound.renderSemanticNode(node, element)
      : accordion.renderSemanticNode(node, element)}
    previewMinColumns={30} controlsColumns={25}
    preview={<Accordion id="accordion-settings" disabled={disabled} style={{ width: 30 }}>
      {accordionNames.map((name, index) => <Fragment key={name}>
        {separated && index > 0 ? <Separator id={`accordion-${name}-separator`} /> : null}
        <AccordionItem id={`accordion-${name}`} expanded={accordion.value.includes(`accordion-${name}`)}>
        <AccordionTrigger id={`accordion-${name}-trigger`}><Text>{name.charAt(0).toUpperCase() + name.slice(1)}</Text></AccordionTrigger>
        <AccordionContent style={{ paddingLeft: 4 }}>
          {name === "appearance" ? <Box style={{ width: playgroundControlWidth }}>
            {renderPlaygroundSelectControl("Theme", theme, focus.focusedId)}
            <Checkbox id="accordion-sound" label="Sound" checked={sound.checked}><Text>Sound</Text></Checkbox>
          </Box> : <Text>{name === "general" ? "Project settings" : "Advanced settings"}</Text>}
        </AccordionContent>
        </AccordionItem>
      </Fragment>)}
    </Accordion>}
    controls={[
      renderPlaygroundCheckboxControl("separator", "accordion-separator", separated, focus.focusedId),
      renderPlaygroundCheckboxControl("disabled", "accordion-disabled", disabled, focus.focusedId),
    ]} />;
};

export const ToggleComponentDemo = () => {
  const disabledControl = useCellCheckboxState("component-toggle-disabled");
  const disabled = disabledControl.checked === true;
  const bold = useCellToggleState("component-toggle-bold", { disabled });
  const focus = usePlaygroundFocus("component-toggle-bold", []);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    bold.dispatch(command);
    disabledControl.dispatch(command);
  };
  return <ComponentPlayground id="component-toggle-playground" label="Toggle component" probeId="component-toggle"
    focusedId={focus.focusedId} onCommand={dispatch}
    renderSemanticNode={(node, element) => node.id === "component-toggle-disabled"
      ? disabledControl.renderSemanticNode(node, element)
      : bold.renderSemanticNode(node, element)}
    previewMinColumns={10} controlsColumns={25}
    preview={<Toggle id="component-toggle-bold" label="Bold" pressed={bold.pressed} disabled={disabled}
      focused={focus.focusedId === "component-toggle-bold"}><Text>Bold</Text></Toggle>}
    controls={[
      renderPlaygroundCheckboxControl("disabled", "component-toggle-disabled", disabled, focus.focusedId),
    ]} />;
};

const PROGRESS_DEMO_STEPS = [
  { delayMs: 180, value: 7 },
  { delayMs: 260, value: 15 },
  { delayMs: 520, value: 18 },
  { delayMs: 160, value: 31 },
  { delayMs: 240, value: 47 },
  { delayMs: 700, value: 49 },
  { delayMs: 140, value: 68 },
  { delayMs: 360, value: 79 },
  { delayMs: 900, value: 82 },
  { delayMs: 180, value: 94 },
  { delayMs: 420, value: 100 },
  { delayMs: 800, value: 0 },
] as const;
export const ProgressComponentDemo = () => {
  const [indeterminate, setIndeterminate] = useState(false);
  const [number, setNumber] = useState(false);
  const [value, setValue] = useState(0);
  const variant = useCellSelectState("component-progress-variant", progressVariantItems, {
    defaultSelectedId: "solid",
  });
  const focus = usePlaygroundFocus("component-progress-indeterminate", [variant]);
  useEffect(() => {
    if (indeterminate) return;
    let stepIndex = 0;
    let timer: number | undefined;
    const advance = () => {
      const step = PROGRESS_DEMO_STEPS[stepIndex]!;
      timer = window.setTimeout(() => {
        setValue(step.value);
        stepIndex = (stepIndex + 1) % PROGRESS_DEMO_STEPS.length;
        advance();
      }, step.delayMs);
    };
    advance();
    return () => { if (timer !== undefined) window.clearTimeout(timer); };
  }, [indeterminate]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "activate" && command.targetId === "component-progress-indeterminate") {
      setValue(0);
      setIndeterminate((current) => !current);
    }
    if (command.type === "activate" && command.targetId === "component-progress-number") {
      setNumber((current) => !current);
    }
  };
  return <ComponentPlayground id="component-progress-playground" label="Progress component"
    probeId="component-progress" focusedId={focus.focusedId} onCommand={dispatch}
    previewMinColumns={20} controlsColumns={25}
    preview={<Progress id="component-progress-bar" label="Progress"
      value={indeterminate ? null : value} number={number} variant={variant.selectedId as ProgressVariant}
      style={{ width: 20 }} />}
    controls={[
      renderRichOnlySelectControl("variant", variant, focus.focusedId),
      renderPlaygroundCheckboxControl(
        "number",
        "component-progress-number",
        number,
        focus.focusedId,
      ),
      renderPlaygroundCheckboxControl(
        "indeterminate",
        "component-progress-indeterminate",
        indeterminate,
        focus.focusedId,
      ),
    ]} />;
};

export const SpinnerComponentDemo = () => {
  const variant = useCellSelectState("component-spinner-variant", spinnerVariantItems, {
    defaultSelectedId: "wheel",
  });
  const focus = usePlaygroundFocus(variant.triggerId, [variant]);
  return <ComponentPlayground id="component-spinner-playground" label="Spinner component"
    probeId="component-spinner" focusedId={focus.focusedId} onCommand={focus.dispatch}
    previewMinColumns={20} controlsColumns={22}
    preview={<Box style={{ direction: "row", gap: 1 }}>
      <Spinner id="component-spinner-indicator" label="Loading" variant={variant.selectedId as SpinnerVariant} />
      <Text>Loading…</Text>
    </Box>}
    controls={[renderPlaygroundSelectControl("variant", variant, focus.focusedId)]} />;
};

export const TableComponentDemo = () => {
  const variant = useCellSelectState("component-table-variant", tableVariantItems, { defaultSelectedId: "plain" });
  const focus = usePlaygroundFocus(variant.triggerId, [variant]);
  return <ComponentPlayground id="component-table-playground" label="Table component" probeId="component-table"
    focusedId={focus.focusedId} onCommand={focus.dispatch} previewMinColumns={36} controlsColumns={22}
    rows={9}
    preview={<Table id="component-table-example" label="Files" variant={variant.selectedId as TableVariant}
      columns={[{ label: "Name", width: 12 }, { label: "Status", width: 10 }, { label: "Size", width: 7, align: "right" }]}>
      <TableRow id="component-table-notes"><TableCell>Notes.txt</TableCell><TableCell>Synced</TableCell><TableCell>12 KB</TableCell></TableRow>
      <TableRow id="component-table-draft"><TableCell>Draft.md</TableCell><TableCell>Editing</TableCell><TableCell>3 KB</TableCell></TableRow>
    </Table>}
    controls={[renderRichOnlySelectControl("variant", variant, focus.focusedId)]} />;
};

export const TooltipComponentDemo = () => {
  const variant = useCellSelectState("component-tooltip-variant", surfaceVariantItems, {
    defaultSelectedId: "surface",
  });
  const border = useCellSelectState("component-tooltip-border", floatingBorderItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus("component-tooltip-save", [variant, border]);
  return <ComponentPlayground id="component-tooltip-playground" label="Tooltip component"
    probeId="component-tooltip" focusedId={focus.focusedId} onCommand={focus.dispatch}
    previewMinColumns={28} controlsColumns={25}
    preview={<Box>
      <Button id="component-tooltip-save" label="Save document"><Text>Save</Text></Button>
      <Tooltip id="component-tooltip-help" targetId="component-tooltip-save" text="Save current document"
        variant={variant.selectedId as SurfaceVariant} border={border.selectedId as "none" | CellBorderShape} />
    </Box>}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("border", border, focus.focusedId),
    ]} />;
};

const orientationItems = ["horizontal", "vertical"].map((value) => ({ id: value, label: value }));
export const SeparatorComponentDemo = () => {
  const variant = useCellSelectState("component-separator-variant", separatorVariantItems, {
    defaultSelectedId: "line",
  });
  const orientation = useCellSelectState("component-separator-orientation", orientationItems, {
    defaultSelectedId: "horizontal",
  });
  const focus = usePlaygroundFocus(variant.triggerId, [variant, orientation]);
  const vertical = orientation.selectedId === "vertical";
  return <ComponentPlayground id="component-separator-playground" label="Separator component" probeId="component-separator"
    focusedId={focus.focusedId} onCommand={focus.dispatch} previewMinColumns={20} controlsColumns={25}
    preview={<Separator id="component-separator-line" orientation={vertical ? "vertical" : "horizontal"}
      variant={variant.selectedId as SeparatorVariant}
      style={vertical ? { height: 5 } : { width: 20 }} />}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId, (id) => id),
      renderPlaygroundSelectControl("direction", orientation, focus.focusedId),
    ]} />;
};

const radioItems = ["Light", "Dark", "System"].map((label) => ({
  id: `component-radio-${label.toLowerCase()}`, value: label.toLowerCase(), label,
}));
export const RadioComponentDemo = () => {
  const [disabled, setDisabled] = useState(false);
  const radio = useCellRadioState(radioItems, {
    groupId: "component-radio-group", defaultValue: "light", disabled,
  });
  const focus = usePlaygroundFocus(radio.focusedId ?? "component-radio-disabled", []);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    radio.dispatch(command);
    if (command.type === "select-radio" || (command.type === "activate" && radioItems.some((item) => item.id === command.targetId))) {
      focus.dispatch({ type: "focus", targetId: command.targetId });
    }
    if (command.type === "activate" && command.targetId === "component-radio-disabled") setDisabled((value) => !value);
  };
  return <ComponentPlayground id="component-radio-playground" label="Radio component" probeId="component-radio"
    focusedId={focus.focusedId} onCommand={dispatch} renderSemanticNode={radio.renderSemanticNode}
    previewMinColumns={14} controlsColumns={25}
    preview={<RadioGroup id="component-radio-group" label="Appearance" value={radio.value} disabled={disabled}>
      {radio.items.map((item) => <RadioItem key={item.id} id={item.id} value={item.value}
        focused={focus.focusedId === item.id}><Text>{item.label}</Text></RadioItem>)}
    </RadioGroup>}
    controls={[
      renderPlaygroundCheckboxControl("disabled", "component-radio-disabled", disabled, focus.focusedId),
    ]} />;
};

export const TextComponentDemo = () => (
  <ComponentPlayground
    id="component-text-playground"
    focusedId={null}
    onCommand={() => undefined}
    label="Text component"
    probeId="component-text"
    previewMinColumns={36}
    rows={14}
    preview={<Box id="component-text-frame" frame="bordered" style={{ width: 36, height: 14, padding: 1 }}>
        <Text id="component-text-plain" textStyle={{ bold: true }}>◆ Plain text · READY</Text>
        <Text id="component-text-unicode">→ Unicode: 世界 👋</Text>
        <Text id="component-text-move">↔ Move: ← ↑ ↓ →</Text>
        <Text id="component-text-status">✓ Status: PASS · IDLE</Text>
        <Text id="component-text-math">∞ Math: ≠ ≤ ≥ ± × ÷</Text>
        <Text id="component-text-signal">▓ Signal: ░▒▓█</Text>
        <Text id="component-text-cell-graphics">{`⣿ Cell: \ue0b0 \uee03 \uf5ee`}</Text>
        <Text id="component-text-legacy">{`Legacy: \u{1fb95} \u{1fbb0} \u{1fbc5}`}</Text>
        <Text id="component-text-wrap" textStyle={{ dim: true }}>↳ Wraps on integer Cell boundaries.</Text>
    </Box>}
  />
);

export const TextAreaComponentDemo = () => {
  const editor = useCellTextState("notes", { value: "Hello, 世界\nEdit these Cells.", multiline: true });
  const variant = useCellSelectState("component-text-area-variant", surfaceVariantItems, {
    defaultSelectedId: "surface",
  });
  const frame = useCellSelectState("component-text-area-frame", frameItems, {
    defaultSelectedId: "none",
  });
  const borderShape = useCellSelectState("component-text-area-border-shape", borderShapeItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus(variant.triggerId, [variant, frame, borderShape]);
  const dispatch = (command: WidgetCommand) => {
    editor.dispatch(command);
    focus.dispatch(command);
  };
  return <ComponentPlayground id="component-text-area-playground" label="Text area" probeId="component-text-area"
    focusedId={focus.focusedId} onCommand={dispatch} previewMinColumns={32} rows={8}
    preview={<TextArea id="notes" label="Notes" state={editor.snapshot}
      variant={variant.selectedId as SurfaceVariant}
      frame={frame.selectedId as CellFrame}
      borderShape={borderShape.selectedId as CellBorderShape}
      style={{ width: 30, height: 7 }} />}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("frame", frame, focus.focusedId),
      ...(frame.selectedId === "bordered"
        ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)]
        : []),
    ]} />;
};

export const BoxComponentDemo = () => {
  const variant = useCellSelectState("component-box-variant", surfaceVariantItems, {
    defaultSelectedId: "ghost",
  });
  const frame = useCellSelectState("component-box-frame", frameItems, {
    defaultSelectedId: "none",
  });
  const borderShape = useCellSelectState("component-box-border-shape", borderShapeItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus(variant.triggerId, [variant, frame, borderShape]);
  return <ComponentPlayground
    id="component-box-playground"
    focusedId={focus.focusedId}
    onCommand={focus.dispatch}
    label="Box component"
    probeId="component-box"
    previewMinColumns={20}
    controlsColumns={25}
    preview={
      <Box
        id="component-box-preview"
        variant={variant.selectedId as SurfaceVariant}
        frame={frame.selectedId as CellFrame}
        borderShape={frame.selectedId === "bordered" ? borderShape.selectedId as CellBorderShape : undefined}
        style={{ width: 20, height: 3, paddingLeft: 1 }}
      ><Text>Block</Text></Box>
    }
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      variant.selectedId === "surface"
        ? renderRichOnlySelectControl("frame", frame, focus.focusedId)
        : renderPlaygroundSelectControl("frame", frame, focus.focusedId),
      ...(frame.selectedId === "bordered"
        ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)]
        : []),
    ]}
  />;
};

export const ButtonComponentDemo = () => {
  const [disabled, setDisabled] = useState(false);
  const [danger, setDanger] = useState(false);
  const [presentation, setPresentation] = useState<CellUiPresentation>("rich");
  const variant = useCellSelectState("component-button-variant", buttonVariantItems, {
    defaultSelectedId: "solid",
  });
  const content = useCellSelectState("component-button-content", buttonContentItems, {
    defaultSelectedId: "text",
  });
  const iconSource = useCellSelectState("component-button-icon-source", buttonIconSourceItems, {
    defaultSelectedId: "unicode",
  });
  const hasIcon = content.selectedId !== "text";
  const showSvg = presentation === "rich" && iconSource.selectedId === "svg"
    && hasIcon;
  const previewText = buttonContentItems.find((item) => item.id === content.selectedId)?.text ?? "Save";
  const focus = usePlaygroundFocus("component-button-save", [variant, content, iconSource]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "activate" && command.targetId === "text" && iconSource.open) {
      iconSource.dispatch({ type: "dismiss", targetId: iconSource.contentId });
    }
    if (command.type === "activate" && command.targetId === "component-button-disabled") {
      setDisabled((current) => !current);
    }
    if (command.type === "activate" && command.targetId === "component-button-danger") {
      setDanger((current) => !current);
    }
  };
  return <ComponentPlayground
    id="component-button-playground"
    rows={9}
    focusedId={focus.focusedId}
    onCommand={dispatch}
    label="Button component"
    probeId="component-button"
    presentation={presentation}
    onPresentationChange={setPresentation}
    svgIcons={showSvg ? buttonSvgIcons : undefined}
    previewMinColumns={10}
    controlsColumns={25}
    preview={
      <Button
        id="component-button-save"
        label="Save document"
        variant={variant.selectedId as ButtonVariant}
        tone={danger ? "danger" : undefined}
        disabled={disabled}
        focused={focus.focusedId === "component-button-save"}
      >{showSvg ? <>
        <Box id="component-button-save-icon" style={{ width: 2, height: 1 }} />
        {content.selectedId === "icon-text" ? <Text> Save</Text> : null}
      </> : <Text>{previewText}</Text>}</Button>
    }
    controls={[
      renderRichOnlySelectControl("variant", variant, focus.focusedId),
      renderPlaygroundSelectControl("content", content, focus.focusedId),
      ...(hasIcon ? [renderRichOnlySelectControl("icon source", iconSource, focus.focusedId)] : []),
      renderPlaygroundCheckboxControl("danger", "component-button-danger", danger, focus.focusedId),
      renderPlaygroundCheckboxControl(
        "disabled",
        "component-button-disabled",
        disabled,
        focus.focusedId,
      ),
    ]}
  />;
};

export const BadgeComponentDemo = () => {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  return <ComponentPlayground
    id="component-badge-playground"
    focusedId={focusedId}
    onCommand={(command) => {
      if (command.type === "focus") setFocusedId(command.targetId);
    }}
    label="Badge component"
    probeId="component-badge"
    previewMinColumns={26}
    preview={<Box style={{ direction: "column", gap: 1 }}>
      <Box style={{ direction: "row", gap: 1 }}>
        <Badge id="component-badge-neutral" tone="neutral"><Text>Waiting</Text></Badge>
        <Badge id="component-badge-info" tone="info"><Text>Syncing</Text></Badge>
        <Badge id="component-badge-success" tone="success"><Text>Done</Text></Badge>
      </Box>
      <Box style={{ direction: "row", gap: 1 }}>
        <Badge id="component-badge-warning" tone="warning"><Text>Delayed</Text></Badge>
        <Badge id="component-badge-error" tone="error"><Text>Failed</Text></Badge>
      </Box>
      <Box style={{ direction: "row", gap: 1 }}>
        <Badge id="component-badge-retry" tone="error" interactive
          focused={focusedId === "component-badge-retry"}><Text>Retry</Text></Badge>
        <Badge id="component-badge-disabled" tone="neutral" interactive disabled><Text>Disabled</Text></Badge>
      </Box>
    </Box>}
  />;
};

export const AlertComponentDemo = () => {
  const [saved, setSaved] = useState(false);
  const variant = useCellSelectState("component-alert-variant", surfaceVariantItems, { defaultSelectedId: "surface" });
  const border = useCellSelectState("component-alert-border", alertBorderItems, { defaultSelectedId: "none" });
  const focus = usePlaygroundFocus("component-alert-save", [variant, border]);
  const save = useCellButtonAction("component-alert-save", { onActivate: () => setSaved(true) });
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    save.dispatch(command);
  };
  const selectedVariant = variant.selectedId as SurfaceVariant;
  const selectedBorder = border.selectedId as "none" | CellBorderShape;
  return <ComponentPlayground id="component-alert-playground" label="Alert component"
    probeId="component-alert" focusedId={focus.focusedId} onCommand={dispatch}
    renderSemanticNode={save.renderSemanticNode}
    previewMinColumns={42} controlsColumns={23} rows={27}
    preview={<Box style={{ width: 40, gap: 1 }}>
      <Alert id="component-alert-info" tone="info" variant={selectedVariant} border={selectedBorder}>
        <AlertTitle>New version available</AlertTitle>
      </Alert>
      <Alert id="component-alert-success" tone="success" variant={selectedVariant} border={selectedBorder}>
        <AlertTitle>Changes saved</AlertTitle>
      </Alert>
      <Alert id="component-alert-warning" tone={saved ? "success" : "warning"} variant={selectedVariant} border={selectedBorder}>
        <AlertTitle>{saved ? "Changes saved" : "Unsaved changes"}</AlertTitle>
        <AlertDescription>{saved ? "Available offline." : "Changes are stored locally."}</AlertDescription>
        {!saved && <Button id="component-alert-save"><Text>Save now</Text></Button>}
      </Alert>
      <Alert id="component-alert-error" tone="error" variant={selectedVariant} border={selectedBorder}>
        <AlertTitle>Save failed</AlertTitle>
      </Alert>
    </Box>}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("border", border, focus.focusedId),
    ]} />;
};

const tabItems = [
  { id: "component-tabs-code", label: "Code", panelId: "component-tabs-code-panel" },
  { id: "component-tabs-preview", label: "Preview", panelId: "component-tabs-preview-panel" },
  { id: "component-tabs-settings", label: "Settings", panelId: "component-tabs-settings-panel", disabled: true },
];

export const TabsComponentDemo = () => {
  const tabs = useCellTabsState(tabItems, { listId: "component-tabs-list", defaultSelectedId: "component-tabs-code" });
  const variant = useCellSelectState("component-tabs-variant", tabsVariantItems, {
    defaultSelectedId: "underline",
  });
  const focus = usePlaygroundFocus(tabs.focusedId ?? variant.triggerId, [variant]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if ((command.type === "focus" || command.type === "activate")
      && tabs.items.some((item) => item.id === command.targetId)) tabs.dispatch(command);
  };
  const selectedTab = tabs.items.find((item) => item.id === tabs.selectedId);
  return <ComponentPlayground
    id="component-tabs-playground"
    label="Tabs component"
    renderSemanticNode={tabs.renderSemanticNode}
    probeId="component-tabs"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    previewMinColumns={32}
    controlsColumns={25}
    preview={<Box style={{ direction: "column", width: 32 }}>
      <Tabs id="component-tabs-list" label="Views" orientation="horizontal"
        variant={variant.selectedId as TabsVariant}>
        {tabs.items.map((item) => <Tab
          id={item.id}
          key={item.id}
          controlsId={item.panelId}
          disabled={item.disabled}
          focused={tabs.focusedId === item.id}
          selected={tabs.selectedId === item.id}
        ><Text>{item.label}</Text></Tab>)}
      </Tabs>
      {selectedTab && <TabPanel
        id={selectedTab.panelId}
        label={`${selectedTab.label} panel`}
        labelledById={selectedTab.id}
        style={{ height: 2 }}
      ><Text>{selectedTab.id === "component-tabs-code"
        ? 'const greeting = "Hello";'
        : "Hello"}</Text></TabPanel>}
    </Box>}
    controls={[renderRichOnlySelectControl("variant", variant, focus.focusedId)]}
  />;
};

const selectItems = [
  { id: "component-select-light", label: "Light" },
  { id: "component-select-dark", label: "Dark" },
  { id: "component-select-system", label: "System" },
] as const;

type SelectDemoValue = "light" | "dark" | "system";

export const SelectComponentDemo = () => {
  const [value, setValue] = useState<SelectDemoValue>("dark");
  const [disabled, setDisabled] = useState(false);
  const select = useCellSelectState("component-select", selectItems, {
    selectedId: `component-select-${value}`,
    disabled,
    onSelectionChange: (id) => {
      setValue(id.slice("component-select-".length) as SelectDemoValue);
    },
  });
  const variant = useCellSelectState("component-select-surface-variant", surfaceVariantItems, {
    defaultSelectedId: "surface",
  });
  const frame = useCellSelectState("component-select-content-frame", frameItems, {
    defaultSelectedId: "none",
  });
  const borderShape = useCellSelectState("component-select-content-border-shape", borderShapeItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus(select.triggerId, [select, variant, frame, borderShape]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "activate" && command.targetId === "component-select-disabled") {
      setDisabled((current) => !current);
    }
  };
  return <ComponentPlayground
    id="component-select-playground"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    label="Select component"
    probeId="component-select"
    renderSemanticNode={focus.renderSemanticNode}
    previewMinColumns={30}
    controlsColumns={25}
    preview={renderGallerySelect({
      fieldId: "component-select-preview",
      labelId: "component-select-label",
      label: "Theme",
      select,
      focusedId: focus.focusedId,
      disabled,
      emptyLabel: "Select theme",
      variant: variant.selectedId as SurfaceVariant,
      contentFrame: frame.selectedId as CellFrame,
      contentBorderShape: frame.selectedId === "bordered" ? borderShape.selectedId as CellBorderShape : undefined,
    })}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("dropdown frame", frame, focus.focusedId),
      ...(frame.selectedId === "bordered"
        ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)]
        : []),
      renderPlaygroundCheckboxControl(
        "disabled",
        "component-select-disabled",
        disabled,
        focus.focusedId,
      ),
    ]}
  />;
};

const comboboxFonts = [
  { id: "component-combobox-maple", label: "Maple Mono" },
  { id: "component-combobox-fusion", label: "Fusion Pixel 12px Mono" },
  { id: "component-combobox-xiaolai", label: "Xiaolai Mono" },
] as const;

export const ComboboxComponentDemo = () => {
  const [value, setValue] = useState("component-combobox-maple");
  const [disabled, setDisabled] = useState(false);
  const combo = useCellComboboxState("component-combobox", comboboxFonts, {
    selectedId: value,
    disabled,
    onSelectionChange: setValue,
  });
  const variant = useCellSelectState("component-combobox-surface-variant", surfaceVariantItems, {
    defaultSelectedId: "surface",
  });
  const frame = useCellSelectState("component-combobox-content-frame", frameItems, {
    defaultSelectedId: "none",
  });
  const borderShape = useCellSelectState("component-combobox-content-border-shape", borderShapeItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus(combo.inputId, [variant, frame, borderShape]);
  const visiblePosition = new Map(combo.filteredItems.map((item, index) => [item.id, index + 1] as const));
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    combo.dispatch(command);
    if (command.type === "activate" && command.targetId === "component-combobox-disabled") {
      setDisabled((current) => !current);
    }
  };
  return <ComponentPlayground id="component-combobox-playground" label="Combobox component"
    probeId="component-combobox" focusedId={focus.focusedId} onCommand={dispatch}
    renderSemanticNode={focus.renderSemanticNode}
    previewMinColumns={30} controlsColumns={25}
    preview={<Box id="component-combobox-preview" variant="ghost">
      <Text>Font</Text>
      <Combobox id={combo.id} disabled={disabled} variant={variant.selectedId as SurfaceVariant}>
        <ComboboxInput id={combo.inputId} label="Font" state={combo.inputSnapshot} expanded={combo.open}
          activeDescendantId={combo.activeId ?? undefined} />
        <ComboboxContent id={combo.contentId} label="Font options" open={combo.open} scrollY={combo.scrollY}
          frame={frame.selectedId as CellFrame}
          borderShape={frame.selectedId === "bordered" ? borderShape.selectedId as CellBorderShape : undefined}
          style={{ maxHeight: 5 }}>
          {combo.items.map((item) => <ComboboxItem
            id={item.id} key={item.id} active={combo.activeId === item.id} selected={combo.selectedId === item.id}
            hidden={!visiblePosition.has(item.id)}
            disabled={item.disabled} positionInSet={visiblePosition.get(item.id)}
            setSize={combo.filteredItems.length}>
            <Text>{item.label}</Text>
          </ComboboxItem>)}
          {combo.filteredItems.length === 0 ? <Text>No matches</Text> : null}
        </ComboboxContent>
      </Combobox>
    </Box>}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderRichOnlySelectControl("dropdown frame", frame, focus.focusedId),
      ...(frame.selectedId === "bordered"
        ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)]
        : []),
      renderPlaygroundCheckboxControl("disabled", "component-combobox-disabled", disabled, focus.focusedId),
    ]} />;
};

export const CheckboxComponentDemo = () => {
  const disabledControl = useCellCheckboxState("component-checkbox-disabled-control");
  const disabled = disabledControl.checked === true;
  const autosave = useCellCheckboxState("component-checkbox-autosave", { defaultChecked: true, disabled });
  const focus = usePlaygroundFocus("component-checkbox-autosave", []);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    autosave.dispatch(command);
    disabledControl.dispatch(command);
  };
  return <ComponentPlayground
    id="component-checkbox-playground"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    label="Checkbox component"
    renderSemanticNode={(node, element) => node.id === "component-checkbox-disabled-control"
      ? disabledControl.renderSemanticNode(node, element)
      : autosave.renderSemanticNode(node, element)}
    probeId="component-checkbox"
    previewMinColumns={14}
    controlsColumns={25}
    preview={renderGalleryCheckbox({
      id: "component-checkbox-autosave",
      label: "Autosave",
      checked: autosave.checked === true,
      disabled,
      focusedId: focus.focusedId,
    })}
    controls={[
      renderPlaygroundCheckboxControl(
        "disabled",
        "component-checkbox-disabled-control",
        disabled,
        focus.focusedId,
      ),
    ]}
  />;
};

function GallerySliderSemanticPart({ handle, element }: {
  handle: PrimitiveHandle<typeof slider>;
  element: ReactElement<ComponentProps<"div">>;
}) {
  return usePart(handle, "root", {}, {
    id: element.props.id,
    render: ({ ref }) => cloneElement(element, { ref }),
  });
}

export const SliderComponentDemo = () => {
  const [range, setRange] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const volumeHandle = usePrimitive(slider, {
    defaultValue: 50,
    disabled,
    onValueChange(next, details) {
      if (typeof next !== "number" || !Number.isFinite(next)) details.cancel();
    },
  });
  const intervalHandle = usePrimitive(slider, {
    defaultValue: [30, 70],
    disabled,
    onValueChange(next, details) {
      if (!Array.isArray(next) || next.length !== 2 || !next.every(Number.isFinite)) details.cancel();
    },
  });
  const { api: volumeApi, instance: volume } = volumeHandle;
  const { api: intervalApi, instance: interval } = intervalHandle;
  const value = useSyncExternalStore(volume.subscribe, volume.get, volume.get).value as number;
  const rangeValues = useSyncExternalStore(interval.subscribe, interval.get, interval.get).value as [number, number];
  const focus = usePlaygroundFocus("component-slider-volume", []);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "set-value") {
      if (command.targetId === "component-slider-volume") {
        volumeApi.setValue(command.value);
      } else if (command.targetId === "component-slider-start" || command.targetId === "component-slider-end") {
        const [start, end] = intervalApi.getValue() as [number, number];
        intervalApi.setValue(command.targetId === "component-slider-start"
          ? [command.value, end]
          : [start, command.value]);
      }
    }
    if (command.type === "activate" && command.targetId === "component-slider-range") {
      setRange((current) => !current);
    }
    if (command.type === "activate" && command.targetId === "component-slider-disabled") {
      setDisabled((current) => !current);
    }
  };
  return <ComponentPlayground
    id="component-slider-playground"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    renderSemanticNode={(node, element) => {
      if (node.id === "component-slider-volume") {
        return <GallerySliderSemanticPart key={node.id} handle={volumeHandle} element={element} />;
      }
      if (node.id === "component-slider-range-control") {
        return <GallerySliderSemanticPart key={node.id} handle={intervalHandle} element={element} />;
      }
      return element;
    }}
    label="Slider component"
    probeId="component-slider"
    previewMinColumns={26}
    controlsColumns={25}
    preview={
      <Box id="component-slider-preview" variant="ghost" style={{ width: 26 }}>
        <Box id="component-slider-label" variant="ghost" style={{ direction: "row" }}>
          <Text style={{ width: range ? 20 : 23 }}>Volume</Text>
          <Text>{range ? `${rangeValues[0]}–${rangeValues[1]}` : value}</Text>
        </Box>
        {range
          ? <Slider
              id="component-slider-range-control"
              label="Volume"
              value={rangeValues}
              thumbs={[
                { id: "component-slider-start", label: "Minimum volume", valueText: `${rangeValues[0]} percent`, focused: focus.focusedId === "component-slider-start" },
                { id: "component-slider-end", label: "Maximum volume", valueText: `${rangeValues[1]} percent`, focused: focus.focusedId === "component-slider-end" },
              ]}
              min={0}
              max={100}
              step={1}
              disabled={disabled}
              style={{ width: 26 }}
            />
          : <Slider
              id="component-slider-volume"
              label="Volume"
              value={value}
              valueText={`${value} percent`}
              min={0}
              max={100}
              step={1}
              disabled={disabled}
              focused={focus.focusedId === "component-slider-volume"}
              style={{ width: 26 }}
            />}
      </Box>
    }
    controls={[
      renderPlaygroundCheckboxControl(
        "range",
        "component-slider-range",
        range,
        focus.focusedId,
      ),
      renderPlaygroundCheckboxControl(
        "disabled",
        "component-slider-disabled",
        disabled,
        focus.focusedId,
      ),
    ]}
  />;
};

export const InputComponentDemo = () => {
  const input = useCellTextState("component-input-field", {
    value: "notes.txt",
  });
  const [disabled, setDisabled] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const variant = useCellSelectState("component-input-variant", surfaceVariantItems, {
    defaultSelectedId: "surface",
  });
  const focus = usePlaygroundFocus("component-input-field", [variant]);
  const field = useCellTextField({
    fieldId: "component-input-frame",
    controlId: "component-input-field",
    label: "File name",
    error: invalid ? "File name is required" : undefined,
  });
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    input.dispatch(command);
    if (command.type === "activate" && command.targetId === "component-input-disabled") {
      setDisabled((current) => !current);
    }
    if (command.type === "activate" && command.targetId === "component-input-invalid") {
      setInvalid((current) => !current);
    }
  };
  return <ComponentPlayground
    id="component-input-playground"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    label="Input component"
    probeId="component-input"
    renderSemanticNode={field.renderSemanticNode}
    renderNativeTextarea={field.renderNativeTextarea}
    previewMinColumns={30}
    controlsColumns={25}
    preview={
      <Field {...field.descriptor} style={{ width: 30 }}>
        <TextInput
          id="component-input-field"
          label="File name"
          state={input.snapshot}
          focused={focus.focusedId === "component-input-field"}
          disabled={disabled}
          variant={variant.selectedId as SurfaceVariant}
          style={{ width: 30 }}
        />
      </Field>
    }
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      renderPlaygroundCheckboxControl("invalid", "component-input-invalid", invalid, focus.focusedId),
      renderPlaygroundCheckboxControl(
        "disabled",
        "component-input-disabled",
        disabled,
        focus.focusedId,
      ),
    ]}
  />;
};

const scrollItems = Array.from({ length: 10 }, (_, index) => ({
  id: `component-scroll-row-${index + 1}`,
  label: `${String(index + 1).padStart(2, "0")}  Row ${index + 1}`,
}));
const scrollDemoViewportWidth = 26;
const scrollDemoViewportHeight = 4;
const scrollDemoBorderSize = 2;
export const ScrollAreaComponentDemo = () => {
  const [scrollY, setScrollY] = useState(0);
  const variant = useCellSelectState("component-scroll-variant", surfaceVariantItems, {
    defaultSelectedId: "ghost",
  });
  const frame = useCellSelectState("component-scroll-frame", frameItems, {
    defaultSelectedId: "none",
  });
  const borderShape = useCellSelectState("component-scroll-border-shape", borderShapeItems, {
    defaultSelectedId: "square",
  });
  const focus = usePlaygroundFocus("component-scroll-row-1", [variant, frame, borderShape]);
  const dispatch = (command: WidgetCommand) => {
    focus.dispatch(command);
    if (command.type === "scroll" && command.targetId === "component-scroll-area") {
      setScrollY(command.scrollY);
    }
    if (command.type === "focus" && command.reveal?.targetId === "component-scroll-area") {
      setScrollY(command.reveal.scrollY);
    }
  };
  return <ComponentPlayground
    id="component-scroll-playground"
    focusedId={focus.focusedId}
    onCommand={dispatch}
    label="ScrollArea component"
    probeId="component-scroll-area"
    previewMinColumns={28}
    controlsColumns={25}
    preview={(presentation) => {
      const hasBorder = frame.selectedId === "bordered"
        || (presentation === "text" && variant.selectedId === "surface");
      const borderSize = hasBorder ? scrollDemoBorderSize : 0;
      return (
        <ScrollArea
          id="component-scroll-area"
          scrollY={scrollY}
          variant={variant.selectedId as SurfaceVariant}
          frame={frame.selectedId as CellFrame}
          borderShape={frame.selectedId === "bordered" ? borderShape.selectedId as CellBorderShape : undefined}
          style={{
            width: scrollDemoViewportWidth + borderSize,
            height: scrollDemoViewportHeight + borderSize,
          }}
        >
          <Box id="component-scroll-items">
            {scrollItems.map((item) => <Button id={item.id} key={item.id} variant="ghost"
              focused={focus.focusedId === item.id}><Text>{item.label}</Text></Button>)}
          </Box>
        </ScrollArea>
      );
    }}
    controls={[
      renderPlaygroundSelectControl("variant", variant, focus.focusedId),
      variant.selectedId === "surface"
        ? renderRichOnlySelectControl("frame", frame, focus.focusedId)
        : renderPlaygroundSelectControl("frame", frame, focus.focusedId),
      ...(frame.selectedId === "bordered"
        ? [renderRichOnlySelectControl("border shape", borderShape, focus.focusedId)]
        : []),
    ]}
  />;
};
