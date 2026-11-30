import { useState } from "react";
import { List, ListItem, Root, ScrollArea, Text } from "@chardesk/cell-ui";
import {
  useCellVirtualListState,
  type CellVirtualListState,
  type CellListItem,
} from "@chardesk/cell-ui/browser";
import { GallerySurface } from "../appearance";

const files: readonly CellListItem[] = Array.from({ length: 100_000 }, (_, index) => ({
  id: `virtual-file-${index}`,
  label: `${String(index + 1).padStart(6, "0")}  src/file-${String(index + 1).padStart(6, "0")}.ts`,
}));
const multipleFiles = files.slice();
for (const index of [2, 6]) {
  multipleFiles[index] = { ...files[index]!, disabled: true };
}

const virtualOptions = {
  scrollId: "virtual-files",
  viewportRows: 9,
  overscanRows: 2,
  defaultFocusedId: "virtual-file-0",
};
const virtualViewport = { width: 38, height: 12 };
const multipleOptions = { ...virtualOptions, selectionMode: "multiple" } as const;

function renderVirtualFiles(
  virtual: CellVirtualListState<CellListItem>,
  selectedIds?: ReadonlySet<string>,
) {
  return (
    <Root id="virtual-root">
      <Text id="virtual-stats">{`rows ${files.length}  mounted ${virtual.mountedCount}`}</Text>
      <ScrollArea
        id={virtualOptions.scrollId}
        scrollY={virtual.scrollY}
        frame="bordered"
        style={{ height: 11 }}
      >
        <List
          id="virtual-file-list"
          label="Virtual files"
          selectionMode={selectedIds ? "multiple" : undefined}
          style={{ height: virtual.totalHeight, paddingTop: virtual.paddingTop }}
        >
          {virtual.rows.map(({ item, index }) => (
            <ListItem
              id={item.id}
              key={item.id}
              disabled={item.disabled}
              focused={virtual.focusedId === item.id}
              selected={selectedIds ? selectedIds.has(item.id) : virtual.selectedId === item.id}
              positionInSet={index + 1}
              setSize={files.length}
            ><Text>{item.label}</Text></ListItem>
          ))}
        </List>
      </ScrollArea>
    </Root>
  );
}

export const VirtualizationDemo = () => {
  const virtual = useCellVirtualListState(files, virtualOptions);
  return (
    <GallerySurface
      viewport={virtualViewport}
      focusedId={virtual.focusedId}
      onCommand={virtual.dispatch}
      label="Virtual file list"
      probeId="virtualization"
    >
      {renderVirtualFiles(virtual)}
    </GallerySurface>
  );
};

export const MultipleVirtualizationDemo = () => {
  const [presentation, setPresentation] = useState<"rich" | "text">("rich");
  const virtual = useCellVirtualListState(multipleFiles, multipleOptions);
  return (
    <>
      <label>
        Presentation{" "}
        <select
          value={presentation}
          onChange={(event) => setPresentation(event.currentTarget.value === "text" ? "text" : "rich")}
        >
          <option value="rich">Rich</option>
          <option value="text">Text</option>
        </select>
      </label>{" "}
      <button type="button" onClick={() => virtual.replaceSelection(["virtual-file-1"])}>Replace selection</button>{" "}
      <span data-selection-commits={virtual.selectionCommits}>{`Selection commits: ${virtual.selectionCommits}`}</span>
      <GallerySurface
        viewport={virtualViewport}
        focusedId={virtual.focusedId}
        onCommand={virtual.dispatch}
        label="Virtual file list (multiple selection)"
        probeId="virtualization-multiple"
        focusMountedRangeTarget
        presentation={presentation}
      >
        {renderVirtualFiles(virtual, virtual.selectedIds)}
      </GallerySurface>
    </>
  );
};
