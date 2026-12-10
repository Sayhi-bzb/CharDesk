import { createTextAttributes, type RGBA } from '@opentui/core';

export function panelTabLabel(label: string) {
  return ` ${label} `;
}

export function panelTabStyle(colors: {
  foreground: RGBA;
  chrome: RGBA;
}, selected: boolean) {
  return {
    foreground: colors.foreground,
    background: colors.chrome,
    attributes: createTextAttributes({ bold: selected, inverse: selected }),
  };
}

export function wrapPanelTab(index: number, count: number) {
  return count > 0 ? ((index % count) + count) % count : 0;
}
