import { Field, FieldError, FieldLabel, useFieldControl } from "@ui-sdk/react/field";
import {
  cloneElement, createContext, useCallback, useContext, useLayoutEffect, useMemo, useState,
  type ComponentPropsWithRef, type CSSProperties, type ReactElement, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { CellNativeTextareaRenderer } from "./browser-input.js";
import type { CellSemanticRenderer } from "./browser.js";
import type { CellFieldProjection, WidgetId } from "./types.js";

const hiddenLabel: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  pointerEvents: "none",
};

const fieldErrorId = (id: WidgetId) => `${id}-error`;

type FieldOutlets = Readonly<{
  hosts: ReadonlyMap<WidgetId, HTMLDivElement>;
  register: (id: WidgetId, host: HTMLDivElement | null) => void;
  bound: ReadonlySet<WidgetId>;
  registerControl: (id: WidgetId, mounted: boolean) => void;
}>;
const FieldOutletsContext = createContext<FieldOutlets | null>(null);
const DefaultFieldContext = createContext<Readonly<{
  id: WidgetId;
  register?: FieldOutlets["registerControl"];
}> | null>(null);

export function CellFieldOutlets({ children }: { children: ReactNode }) {
  const [hosts, setHosts] = useState<ReadonlyMap<WidgetId, HTMLDivElement>>(() => new Map());
  const register = useCallback((id: WidgetId, host: HTMLDivElement | null) => {
    setHosts((current) => {
      if ((current.get(id) ?? null) === host) return current;
      const next = new Map(current);
      if (host) next.set(id, host);
      else next.delete(id);
      return next;
    });
  }, []);
  const [bound, setBound] = useState<ReadonlySet<WidgetId>>(() => new Set());
  const registerControl = useCallback((id: WidgetId, mounted: boolean) => {
    setBound((current) => {
      if (current.has(id) === mounted) return current;
      const next = new Set(current);
      if (mounted) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const outlets = useMemo(() => ({ hosts, register, bound, registerControl }), [hosts, register, bound, registerControl]);
  return <FieldOutletsContext.Provider value={outlets}>{children}</FieldOutletsContext.Provider>;
}

export function CellFieldErrorOutlet({ id, fieldId, fallback }: {
  id: WidgetId;
  fieldId: WidgetId;
  fallback: ReactElement;
}) {
  const outlets = useContext(FieldOutletsContext);
  const register = outlets?.register;
  const ref = useCallback((host: HTMLDivElement | null) => register?.(id, host), [id, register]);
  return <>
    <div ref={ref} style={{ display: "contents" }} />
    {!(outlets?.hosts.has(id) && outlets.bound.has(fieldId)) && fallback}
  </>;
}

type FieldControlProps = Readonly<{
  element: ReactElement<ComponentPropsWithRef<"textarea"> | ComponentPropsWithRef<"div">>;
  id: string;
  decorate?: (element: FieldControlProps["element"]) => ReactElement | null;
}>;

export function CellFieldSelectTrigger(props: FieldControlProps) {
  return useContext(DefaultFieldContext) ? <CellFieldControl {...props} /> : props.element;
}

export function CellFieldControl({ element, id, decorate }: FieldControlProps) {
  const field = useFieldControl({ id });
  const binding = useContext(DefaultFieldContext);
  const defaultFieldId = binding?.id;
  const registerControl = binding?.register;
  const hasField = field !== null;
  useLayoutEffect(() => {
    if (!hasField || defaultFieldId === undefined || !registerControl) return;
    registerControl(defaultFieldId, true);
    return () => registerControl(defaultFieldId, false);
  }, [hasField, defaultFieldId, registerControl]);
  const control = field ? cloneElement(element, {
    ...field.props({ ...element.props, "aria-invalid": undefined }),
    "aria-describedby": element.props["aria-describedby"],
  }) : element;
  return decorate ? decorate(control) : control;
}

function CellFieldScope({ field, errorHost, showLabel = true, children }: {
  field: CellFieldProjection;
  errorHost?: HTMLDivElement | null;
  showLabel?: boolean;
  children: ReactNode;
}) {
  const errorId = fieldErrorId(field.id);
  const errorText = field.error?.trim() ? `! ${field.error}` : undefined;
  return <Field invalid={!!errorText} style={{ display: "contents" }}>
    {showLabel && <FieldLabel id={`cell-semantic-${field.id}-label`} style={hiddenLabel}>{field.label}</FieldLabel>}
    {children}
    {errorText && errorHost && createPortal(
      <FieldError id={`cell-semantic-${errorId}`} data-cell-semantic-id={errorId}
        role="alert" aria-label={errorText} aria-invalid="true">
        {errorText}
      </FieldError>,
      errorHost,
    )}
  </Field>;
}

export function CellDefaultField({ field, children }: { field: CellFieldProjection; children: ReactNode }) {
  const outlets = useContext(FieldOutletsContext);
  const bound = outlets?.bound.has(field.id) === true;
  const outlet = bound ? outlets?.hosts.get(fieldErrorId(field.id)) : undefined;
  return <DefaultFieldContext.Provider value={{ id: field.id, register: outlets?.registerControl }}>
    <CellFieldScope field={field} errorHost={outlet} showLabel={bound}>{children}</CellFieldScope>
  </DefaultFieldContext.Provider>;
}

export function useCellTextField({ fieldId, controlId, label, error }: Readonly<{
  fieldId: WidgetId;
  controlId: WidgetId;
  label: string;
  error?: string;
}>) {
  const [errorHost, setErrorHost] = useState<HTMLDivElement | null>(null);
  const descriptor = { id: fieldId, label, error };
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === fieldErrorId(fieldId)
    ? <div key={node.id} ref={setErrorHost} style={{ display: "contents" }} />
    : element;
  const renderNativeTextarea: CellNativeTextareaRenderer = (node, element) => node.id === controlId
    ? <CellFieldScope field={descriptor} errorHost={errorHost}>
        <CellFieldControl id={`cell-semantic-${controlId}`} element={element} />
      </CellFieldScope>
    : element;
  return { descriptor, renderNativeTextarea, renderSemanticNode };
}
