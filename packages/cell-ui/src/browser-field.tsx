import { Field, FieldError, FieldLabel, useFieldControl } from "@ui-sdk/react/field";
import { cloneElement, useState, type ComponentPropsWithRef, type CSSProperties, type ReactElement } from "react";
import { createPortal } from "react-dom";
import type { CellNativeTextareaRenderer } from "./browser-input.js";
import type { CellSemanticRenderer } from "./browser.js";
import type { WidgetId } from "./types.js";

const hiddenLabel: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  pointerEvents: "none",
};

function FieldTextarea({ element, id }: {
  element: ReactElement<ComponentPropsWithRef<"textarea">>;
  id: string;
}) {
  const field = useFieldControl({ id });
  const description = element.props["aria-describedby"];
  return field ? cloneElement(element, {
    ...field.props({ ...element.props, "aria-invalid": undefined }),
    "aria-describedby": description,
  }) : element;
}

export function useCellTextField({ fieldId, controlId, label, error }: Readonly<{
  fieldId: WidgetId;
  controlId: WidgetId;
  label: string;
  error?: string;
}>) {
  const [errorHost, setErrorHost] = useState<HTMLDivElement | null>(null);
  const descriptor = { id: fieldId, label, error };
  const errorId = `${fieldId}-error`;
  const errorText = error?.trim() ? `! ${error}` : undefined;
  const renderSemanticNode: CellSemanticRenderer = (node, element) => node.id === errorId
    ? <div key={node.id} ref={setErrorHost} style={{ display: "contents" }} />
    : element;
  const renderNativeTextarea: CellNativeTextareaRenderer = (node, element) => node.id === controlId
    ? <Field invalid={!!errorText} style={{ display: "contents" }}>
        <FieldLabel id={`cell-semantic-${fieldId}-label`} style={hiddenLabel}>{label}</FieldLabel>
        <FieldTextarea id={`cell-semantic-${controlId}`} element={element} />
        {errorText && errorHost && createPortal(
          <FieldError id={`cell-semantic-${errorId}`} data-cell-semantic-id={errorId}
            role="alert" aria-label={errorText} aria-invalid="true">
            {errorText}
          </FieldError>,
          errorHost,
        )}
      </Field>
    : element;
  return { descriptor, renderNativeTextarea, renderSemanticNode };
}
