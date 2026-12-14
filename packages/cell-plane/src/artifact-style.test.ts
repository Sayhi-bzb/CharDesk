import { expect, it } from 'vitest';
import { projectArtifactColors, type ArtifactCellStyle } from './artifact-style.js';

const project = (style: ArtifactCellStyle) => projectArtifactColors(style, ref => ref);
const plain = { color: '#000000' };
const bold = { bold: true };

it('derives inline roles from the current attributes, including after removing Markdown formatting', () => {
  for (const style of [
    plain,
    { color: '#123456', foregroundRef: 'role:foreground' },
    { color: '#123456', foregroundRef: 'role:strong' },
    { color: '#123456', foregroundRef: 'role:emphasis' },
  ]) {
    expect(project({ ...style, attrs: { bold: true, italic: true } }).color).toBe('role:strong');
    expect(project({ ...style, attrs: { italic: true } }).color).toBe('role:emphasis');
    expect(project({ ...style, attrs: { underline: true, inverse: true, strike: true } }).color)
      .toBe(style === plain ? undefined : 'role:foreground');
    expect(projectArtifactColors(style)).toEqual({});
  }
});

it('preserves explicit colors, special roles and backgrounds', () => {
  expect(project({ color: '#ff0000', attrs: bold })).toEqual({ color: '#ff0000' });
  expect(project({ ...plain, foregroundMode: 'fixed', attrs: bold })).toEqual(plain);
  expect(project({ ...plain, bgColor: '#abcdef', attrs: bold })).toEqual({ ...plain, bgColor: '#abcdef' });
  expect(project({ ...plain, foregroundMode: 'theme', bgColor: '#abcdef', attrs: bold }))
    .toEqual({ color: 'role:strong', bgColor: '#abcdef' });
  for (const foregroundRef of ['role:link', 'role:heading', 'scope:keyword', 'role:graph-strong']) {
    expect(project({ ...plain, foregroundRef, attrs: bold }).color).toBe(foregroundRef);
  }
});
