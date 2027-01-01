// A PNG's compressed pixels are something a PDF can hold as they are. Passing them through
// takes no time or memory; unpacking 51 drawings to pack them again takes gigabytes.

export type PngPixels = { width: number; height: number; data: Uint8Array };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The compressed pixels of a plain PNG (8-bit RGB, not see-through, not interlaced), or null for any other. */
export function plainPng(png: Uint8Array): PngPixels | null {
  if (png.length < 33 || SIGNATURE.some((b, i) => png[i] !== b)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  const [depth, colour, , , interlace] = png.subarray(24, 29);
  if (depth !== 8 || colour !== 2 || interlace !== 0) return null;

  const parts: Uint8Array[] = [];
  let ended = false;
  for (let at = 8; at + 12 <= png.length && !ended; ) {
    const length = view.getUint32(at), kind = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (at + 12 + length > png.length) return null;
    if (kind === 'tRNS') return null;
    if (kind === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length));
    ended = kind === 'IEND';
    at += 12 + length;
  }
  if (!ended || !parts.length) return null;
  const data = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let to = 0;
  for (const p of parts) { data.set(p, to); to += p.length; }
  return { width, height, data };
}
