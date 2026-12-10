const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';

export type CanvasReferenceKind = 'cv' | 'v' | 'pg' | 'op';

export function generateReference(kind: CanvasReferenceKind) {
  let value = 0;
  for (const byte of globalThis.crypto.getRandomValues(new Uint8Array(5))) value = value * 256 + byte;
  let suffix = '';
  for (let index = 0; index < 8; index++) {
    suffix = alphabet[value % alphabet.length]! + suffix;
    value = Math.floor(value / alphabet.length);
  }
  return `${kind}-${suffix}`;
}

export function isReference(kind: CanvasReferenceKind, value: string) {
  return value.startsWith(`${kind}-`) && /^[0-9a-hjkmnp-tv-z]{8}$/.test(value.slice(kind.length + 1));
}

export function generateCanvasReference() {
  return generateReference('cv');
}

export function isCanvasReference(value: string) {
  return isReference('cv', value);
}
