import type { CharDeskTextStyle } from "./types.js";

export const isColorReference = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 &&
  /^(?:role:[a-z][a-z0-9.-]*|scope:[a-zA-Z0-9_.+-]+(?: [a-zA-Z0-9_.+-]+)*)$/u.test(value);

export const colorReferences = (
  base: CharDeskTextStyle,
  override: CharDeskTextStyle
): Pick<CharDeskTextStyle, "foregroundRef" | "backgroundRef"> => {
  const foregroundRef = override.foregroundRef ?? (override.color === undefined ? base.foregroundRef : undefined);
  const backgroundRef = override.backgroundRef ?? (override.bgColor === undefined ? base.backgroundRef : undefined);
  return {
    ...(foregroundRef ? { foregroundRef } : {}),
    ...(backgroundRef ? { backgroundRef } : {}),
  };
};
