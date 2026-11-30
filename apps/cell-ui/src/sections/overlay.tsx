import { GallerySurface } from "../appearance";
import {
  Box,
  Root,
  Text,
  type WidgetCommand,
} from "@chardesk/cell-ui";
import { List, ListItem, Menu, MenuItem, Overlay } from "../internal-fixture-primitives";
import { useCellListState } from "@chardesk/cell-ui/browser";
import { paletteId, paletteListId, paletteTriggerId, useGalleryCommandPalette } from "./command-palette";

const launcherItems = [
  { id: paletteTriggerId, label: "Open command palette" },
] as const;

export const OverlayDemo = () => {
  const palette = useGalleryCommandPalette();
  const launcher = useCellListState(launcherItems, {
    defaultFocusedId: paletteTriggerId,
    onAction: palette.show,
  });
  const dispatch = (command: WidgetCommand) => (palette.open ? palette : launcher).dispatch(command);

  return (
      <GallerySurface
        viewport={{ width: 36, height: 12 }}
        focusedId={palette.open ? palette.activeId : launcher.focusedId}
        onCommand={dispatch}
        renderSemanticNode={palette.renderSemanticNode}
        label="Command palette workspace"
        probeId="overlay"
      >
        <Root id="overlay-root">
          <List id="overlay-launchers" label="Workspace actions" style={{ height: 1 }}>
            <ListItem
              id={paletteTriggerId}
              focused={launcher.focusedId === paletteTriggerId}
            ><Text>Open command palette</Text></ListItem>
          </List>
          <Box id="overlay-workspace" frame="bordered" style={{ width: 18, height: 3 }}>
            <Text id="overlay-workspace-label">Document workspace</Text>
            {palette.open ? (
              <Overlay
                id={paletteId}
                label="Command palette"
                position={{ x: 3, y: 2 }}
                style={{ width: 30, height: 7 }}
              >
                <Text id="palette-title" textStyle={{ bold: true }}>Commands</Text>
                <Menu id={paletteListId} label="Commands" style={{ height: 3 }}>
                  {palette.items.map((item) => (
                    <MenuItem
                      id={item.value}
                      key={item.value}
                      focused={palette.activeId === item.value}
                    ><Text>{item.label}</Text></MenuItem>
                  ))}
                </Menu>
                <Text id="palette-hint" textStyle={{ dim: true }}>Esc closes</Text>
              </Overlay>
            ) : null}
          </Box>
          <Text id="overlay-document-line-1">01  src/index.ts</Text>
          <Text id="overlay-document-line-2">02  src/app.ts</Text>
          <Text id="overlay-document-line-3">03  src/layout.ts</Text>
        </Root>
      </GallerySurface>
  );
};
