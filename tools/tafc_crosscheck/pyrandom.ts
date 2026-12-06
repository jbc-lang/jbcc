// CPython's random.Random, for the methods fuzz.py uses: seeding with an
// int, random(), getrandbits(k) and choice(seq). The generator is MT19937
// as in Modules/_randommodule.c, so the same seed gives the same numbers
// as Python, and fuzz.ts the same programs as fuzz.py.

const N = 624;
const M = 397;
const MATRIX_A = 0x9908b0df;
const UPPER_MASK = 0x80000000;
const LOWER_MASK = 0x7fffffff;

export class Random {
  private readonly state = new Uint32Array(N);
  private index = N + 1;

  constructor(seed: number | bigint = 0) {
    this.seed(seed);
  }

  /** random_seed() with an int: init_by_array of the absolute value's
   * 32-bit words, least significant first ([0] for 0). */
  seed(a: number | bigint): void {
    let n = BigInt(a);
    if (n < 0n) n = -n;
    const key: number[] = [];
    while (n > 0n) {
      key.push(Number(n & 0xffffffffn));
      n >>= 32n;
    }
    if (key.length === 0) key.push(0);
    this.init_by_array(key);
  }

  private init_genrand(s: number): void {
    const mt = this.state;
    mt[0] = s >>> 0;
    for (let mti = 1; mti < N; mti++) {
      const prev = mt[mti - 1]! ^ (mt[mti - 1]! >>> 30);
      mt[mti] = (Math.imul(1812433253, prev) + mti) >>> 0;
    }
    this.index = N;
  }

  private init_by_array(init_key: readonly number[]): void {
    const mt = this.state;
    const key_length = init_key.length;
    this.init_genrand(19650218);
    let i = 1;
    let j = 0;
    for (let k = N > key_length ? N : key_length; k; k--) {
      const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = ((mt[i]! ^ Math.imul(prev, 1664525)) + init_key[j]! + j) >>> 0;
      i++;
      j++;
      if (i >= N) {
        mt[0] = mt[N - 1]!;
        i = 1;
      }
      if (j >= key_length) j = 0;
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

  /** genrand_uint32(): the next 32-bit output. */
  private genrand_uint32(): number {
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

  /** random(): 53 random bits as a float in [0, 1). */
  random(): number {
    const a = this.genrand_uint32() >>> 5;
    const b = this.genrand_uint32() >>> 6;
    return (a * 67108864.0 + b) * (1.0 / 9007199254740992.0);
  }

  /** getrandbits(k) for 0 <= k <= 32, which is all _randbelow needs for
   * the sequences here. */
  getrandbits(k: number): number {
    if (k < 0) throw new Error('ValueError: number of bits must be non-negative');
    if (k === 0) return 0;
    if (k > 32) throw new Error('getrandbits: more than 32 bits is not ported');
    return this.genrand_uint32() >>> (32 - k);
  }

  /** _randbelow_with_getrandbits(n): an int in [0, n), n > 0. */
  _randbelow(n: number): number {
    const k = n.toString(2).length; // n.bit_length()
    let r = this.getrandbits(k);
    while (r >= n) r = this.getrandbits(k);
    return r;
  }

  /** choice(seq) */
  choice<T>(seq: readonly T[]): T {
    if (!seq.length) throw new Error('IndexError: Cannot choose from an empty sequence');
    return seq[this._randbelow(seq.length)]!;
  }
}
