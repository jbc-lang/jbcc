// The Mersenne Twister (MT19937), seeded like CPython's random: the same
// seed gives the same numbers as Python's random.Random, so fuzz.ts
// generates the same programs from a seed as the Python fuzz.py did. Only
// what fuzz.ts uses is here: seeding with an integer, random(), randomBits(k)
// and choice(items).

const N = 624;
const M = 397;
const MATRIX_A = 0x9908b0df;
const UPPER_MASK = 0x80000000;
const LOWER_MASK = 0x7fffffff;

export class MersenneTwister {
  private readonly state = new Uint32Array(N);
  private index = N + 1;

  constructor(seed: number | bigint = 0) {
    this.seed(seed);
  }

  /** Seed with an integer as CPython does: initByArray of the absolute
   * value's 32-bit words, least significant first ([0] for 0). */
  seed(a: number | bigint): void {
    let n = BigInt(a);
    if (n < 0n) n = -n;
    const key: number[] = [];
    while (n > 0n) {
      key.push(Number(n & 0xffffffffn));
      n >>= 32n;
    }
    if (key.length === 0) key.push(0);
    this.initByArray(key);
  }

  private initGenrand(s: number): void {
    const mt = this.state;
    mt[0] = s >>> 0;
    for (let mti = 1; mti < N; mti++) {
      const prev = mt[mti - 1]! ^ (mt[mti - 1]! >>> 30);
      mt[mti] = (Math.imul(1812433253, prev) + mti) >>> 0;
    }
    this.index = N;
  }

  private initByArray(initKey: readonly number[]): void {
    const mt = this.state;
    const keyLength = initKey.length;
    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    for (let k = N > keyLength ? N : keyLength; k; k--) {
      const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = ((mt[i]! ^ Math.imul(prev, 1664525)) + initKey[j]! + j) >>> 0;
      i++;
      j++;
      if (i >= N) {
        mt[0] = mt[N - 1]!;
        i = 1;
      }
      if (j >= keyLength) j = 0;
    }
    for (let k = N - 1; k; k--) {
      const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = ((mt[i]! ^ Math.imul(prev, 1566083941)) - i) >>> 0;
      i++;
      if (i >= N) {
        mt[0] = mt[N - 1]!;
        i = 1;
      }
    }
    mt[0] = 0x80000000;
  }

  /** The next 32-bit output. */
  private genrandUint32(): number {
    const mt = this.state;
    if (this.index >= N) {
      let kk = 0;
      let y: number;
      for (; kk < N - M; kk++) {
        y = (mt[kk]! & UPPER_MASK) | (mt[kk + 1]! & LOWER_MASK);
        mt[kk] = mt[kk + M]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      }
      for (; kk < N - 1; kk++) {
        y = (mt[kk]! & UPPER_MASK) | (mt[kk + 1]! & LOWER_MASK);
        mt[kk] = mt[kk + (M - N)]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      }
      y = (mt[N - 1]! & UPPER_MASK) | (mt[0]! & LOWER_MASK);
      mt[N - 1] = mt[M - 1]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      this.index = 0;
    }
    let y = mt[this.index++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  /** 53 random bits as a float in [0, 1). */
  random(): number {
    const a = this.genrandUint32() >>> 5;
    const b = this.genrandUint32() >>> 6;
    return (a * 67108864.0 + b) * (1.0 / 9007199254740992.0);
  }

  /** k random bits, 0 <= k <= 32, which is all randBelow needs for the
   * lists here. */
  randomBits(k: number): number {
    if (k < 0) throw new RangeError('the number of bits must not be negative');
    if (k === 0) return 0;
    if (k > 32) throw new RangeError('at most 32 random bits at a time');
    return this.genrandUint32() >>> (32 - k);
  }

  /** An integer in [0, n), n > 0, as CPython's _randbelow draws it. */
  randBelow(n: number): number {
    const k = n.toString(2).length; // the bits of n
    let r = this.randomBits(k);
    while (r >= n) r = this.randomBits(k);
    return r;
  }

  /** One of items, chosen at random. */
  choice<T>(items: readonly T[]): T {
    if (!items.length) throw new RangeError('cannot choose from an empty list');
    return items[this.randBelow(items.length)]!;
  }
}
