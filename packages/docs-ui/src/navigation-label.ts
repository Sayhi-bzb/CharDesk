import { getTextCellWidth } from '@chardesk/protocol';

export function wrapNavigationLabel(label: string, width: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of label.trim().split(/\s+/u)) {
    const next = line ? `${line} ${word}` : word;
    if (line && getTextCellWidth(next) > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return [...lines, line].join('\n');
}
