export const outsideOverlayEffect = (
  inside: boolean,
  { closeOnOutsideClick, modal }: Readonly<{ closeOnOutsideClick?: boolean; modal: boolean }>,
): "retain" | "dismiss" | "block" | "dismiss-and-block" => {
  if (inside) return "retain";
  if (closeOnOutsideClick === false) return modal ? "block" : "retain";
  return modal ? "dismiss-and-block" : "dismiss";
};
