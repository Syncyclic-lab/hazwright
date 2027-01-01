import { zlibSync } from 'fflate';
import { expect, test } from 'vitest';
import { plainPng } from './report-png';

const chunk = (kind: string, body: Uint8Array) => {
  const out = new Uint8Array(12 + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set([...kind].map((c) => c.charCodeAt(0)), 4);
  out.set(body, 8); // the checksum is left blank: nothing here reads it
  return out;
};
/** A 2 by 1 picture: a red dot and a blue dot. `colour` 2 is RGB and 6 is RGB with transparency. */
function png(colour: number, { extra = [] as Uint8Array[], split = false } = {}) {
  const head = new Uint8Array(13), view = new DataView(head.buffer);
  view.setUint32(0, 2); view.setUint32(4, 1);
  head.set([8, colour, 0, 0, 0], 8);
  const pixels = zlibSync(Uint8Array.from([0, 255, 0, 0, 0, 0, 255]));
  const data = split ? [chunk('IDAT', pixels.subarray(0, 5)), chunk('IDAT', pixels.subarray(5))] : [chunk('IDAT', pixels)];
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), ...extra, ...data, chunk('IEND', new Uint8Array())];
  return { bytes: Uint8Array.from(parts.flatMap((p) => [...p])), pixels };
}

test('the pixels of a plain PNG come out still packed, and joined when in parts', () => {
  for (const split of [false, true]) {
    const { bytes, pixels } = png(2, { split });
    expect(plainPng(bytes)).toEqual({ width: 2, height: 1, data: pixels });
  }
});

test('any other PNG is refused, so that it is unpacked the long way', () => {
  expect(plainPng(png(6).bytes)).toBeNull();
  expect(plainPng(png(2, { extra: [chunk('tRNS', new Uint8Array(6))] }).bytes)).toBeNull();
  expect(plainPng(png(2).bytes.subarray(0, 60))).toBeNull();
  expect(plainPng(new Uint8Array(40))).toBeNull();
});
