// JediBaseHashUINT: the hash of a record key, shared by the four formats.
//
// TAFC computes in 64 bits and keeps the low 31 or 32. Every step is a
// shift, add, multiply or xor, whose low 32 bits depend only on the low 32
// bits of its operands, so 32-bit arithmetic gives the same results.

export function baseHash(key: Uint8Array, method: number): number {
  let h = 0;
  switch (method) {
    case 2:
      for (const c of key) {
        h = ((h << 4) + c) >>> 0;
        const top = h & 0xf0000000;
        if (top) {
          h = (h ^ top) >>> 0;
          h = (h ^ (top >>> 24)) >>> 0;
        }
      }
      return h & 0x7fffffff;
    case 3:
      for (const c of key) h = (Math.imul(h, 10) + c) >>> 0;
      return h;
    case 4:
      for (const c of key) h = (h * 10 + c) % 0x8000_0000;
      return h;
    case 5:
    case 6:
      if (!key.length) return method === 5 ? 0x14a24a5 : 0x11c9dc5;
      h = method === 5 ? 0x14a24a5 : 0x811c9dc5;
      for (const c of key) h = Math.imul(c ^ h, 0x1000193) >>> 0;
      return h & 0x7fffffff;
    default:
      for (const c of key) h = ((h << 4) + c) >>> 0;
      return h & 0x7fffffff;
  }
}

/** The secondary size CREATE-FILE puts in a J3, J4 or JP header: so many
 * frames, at least 32 bytes. TAFC multiplies in 32 bits with a sign, so a
 * product that comes out negative gives 32 too. */
export function threshold(frameSize: number, secondary: number): number {
  const size = (frameSize * secondary) % 0x1_0000_0000;
  return size < 0x20 || size > 0x7fffffff ? 0x20 : size;
}
