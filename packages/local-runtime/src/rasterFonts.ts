import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GlobalFonts } from '@napi-rs/canvas';
import { MAPLE_FONT_PROFILE } from '@chardesk/font-maple';
import type { CharDeskCanvasFontResolver } from '@chardesk/rendering/canvas';

const directory = new URL(import.meta.url.endsWith('/src/rasterFonts.ts') ? '../../' : './snapshot-fonts/', import.meta.url);
const loaded = new Map<string, string>();

function register(file: string) {
  let alias = loaded.get(file);
  if (!alias) {
    const path = fileURLToPath(new URL(file, directory));
    alias = `CharDesk Snapshot ${createHash('sha256').update(file).digest('hex').slice(0, 16)}`;
    if (!GlobalFonts.registerFromPath(path, alias)) throw new Error('font-unavailable');
    loaded.set(file, alias);
  }
  return `'${alias}'`;
}

export const resolveSnapshotFont: CharDeskCanvasFontResolver = ({ grapheme, bold }) =>
  MAPLE_FONT_PROFILE.resolveGlyph(grapheme, bold).files.map(register).join(', ');
