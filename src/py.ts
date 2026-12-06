// Python semantics the port relies on, one helper per behaviour that a
// plain JavaScript translation would get wrong. TS-REWRITE.md lists them;
// PORTING.md says when to use each. Every helper matches CPython 3 exactly
// for the inputs jbcc gives it, and tests/port/py.test.ts checks them.

import {
  CASEFOLD,
  ISALPHA,
  ISDECIMAL,
  ISDIGIT,
  ISNUMERIC,
  ISSPACE,
  LOWER,
  UPPER,
} from './unicode-data.ts';

// ---------------------------------------------------------------- errors

/** Python's ValueError, KeyError, IndexError and friends, for the few
 * places where the Python code catches one. */
export class PyError extends Error {
  constructor(
    public readonly pyType: string,
    message: string,
  ) {
    super(message);
    this.name = pyType;
  }
}

/** Python's OSError: str() is "[Errno N] strerror: 'filename'". */
export class PyOSError extends Error {
  constructor(
    public readonly errno: number,
    public readonly strerror: string,
    public readonly filename?: string,
  ) {
    super(
      filename === undefined
        ? `[Errno ${errno}] ${strerror}`
        : `[Errno ${errno}] ${strerror}: ${repr(filename)}`,
    );
    this.name = 'OSError';
  }
}

// ------------------------------------------------------------ truthiness

/** Python's bool(): empty strings, arrays, maps and sets, 0, null and
 * undefined are false. Use it wherever the Python tests a value that may be
 * a container (`if items:`), never a bare JavaScript test. */
export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'string') return value.length > 0;
  if (value instanceof String) return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Map || value instanceof Set) return value.size > 0;
  if (value instanceof Rational) return !value.isZero();
  return true;
}

// ------------------------------------------------------------ arithmetic

/** Python's a // b for integers (rounds towards minus infinity). */
export function floorDiv(a: number, b: number): number {
  if (b === 0) throw new PyError('ZeroDivisionError', 'integer division or modulo by zero');
  return Math.floor(a / b);
}

/** Python's a % b for integers (takes the sign of b). */
export function floorMod(a: number, b: number): number {
  if (b === 0) throw new PyError('ZeroDivisionError', 'integer modulo by zero');
  const r = a % b;
  return r !== 0 && r < 0 !== b < 0 ? r + b : r;
}

/** Python's int(text) for a string of ASCII digits with an optional sign
 * and surrounding whitespace, as a number; throws PyError('ValueError')
 * like Python for anything else. Returns a bigint-safe number only up to
 * 2**53; use pyIntBig beyond that. */
export function pyInt(text: string): number {
  const value = pyIntBig(text);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new PyError('OverflowError', `int too large for a JavaScript number: ${text}`);
  }
  return Number(value);
}

export function pyIntBig(text: string): bigint {
  const trimmed = strip(text);
  if (!/^[+-]?[0-9]+(?:_[0-9]+)*$/.test(trimmed)) {
    throw new PyError('ValueError', `invalid literal for int() with base 10: ${repr(text)}`);
  }
  return BigInt(trimmed.replaceAll('_', ''));
}

// --------------------------------------------------------------- Fraction

function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** fractions.Fraction over bigint, for the literal arithmetic jbcc folds. */
export class Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;

  constructor(numerator: bigint, denominator: bigint = 1n) {
    if (denominator === 0n) throw new PyError('ZeroDivisionError', `Fraction(${numerator}, 0)`);
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }
    const g = gcd(numerator, denominator) || 1n;
    this.numerator = numerator / g;
    this.denominator = denominator / g;
  }

  /** Fraction('12.50') or Fraction('7'): a decimal literal. */
  static parse(text: string): Rational {
    const match = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(text);
    if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
      throw new PyError('ValueError', `Invalid literal for Fraction: ${repr(text)}`);
    }
    const whole = match[2] || '0';
    const fraction = match[3] ?? '';
    const sign = match[1] === '-' ? -1n : 1n;
    return new Rational(sign * BigInt(whole + fraction), 10n ** BigInt(fraction.length));
  }

  static of(value: number | bigint): Rational {
    return new Rational(BigInt(value));
  }

  add(other: Rational): Rational {
    return new Rational(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  sub(other: Rational): Rational {
    return new Rational(
      this.numerator * other.denominator - other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  mul(other: Rational): Rational {
    return new Rational(this.numerator * other.numerator, this.denominator * other.denominator);
  }

  /** Throws PyError('ZeroDivisionError') like Python for a zero divisor. */
  div(other: Rational): Rational {
    if (other.numerator === 0n) {
      throw new PyError('ZeroDivisionError', `Fraction(${this.numerator}, 0)`);
    }
    return new Rational(this.numerator * other.denominator, this.denominator * other.numerator);
  }

  /** this ** exponent for an integer exponent. */
  pow(exponent: bigint): Rational {
    if (exponent >= 0n) {
      return new Rational(this.numerator ** exponent, this.denominator ** exponent);
    }
    if (this.numerator === 0n) {
      throw new PyError('ZeroDivisionError', `Fraction(${this.denominator ** -exponent}, 0)`);
    }
    return new Rational(this.denominator ** -exponent, this.numerator ** -exponent);
  }

  neg(): Rational {
    return new Rational(-this.numerator, this.denominator);
  }

  abs(): Rational {
    return this.numerator < 0n ? this.neg() : this;
  }

  isZero(): boolean {
    return this.numerator === 0n;
  }

  compare(other: Rational): number {
    const left = this.numerator * other.denominator;
    const right = other.numerator * this.denominator;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  equals(other: Rational): boolean {
    return this.numerator === other.numerator && this.denominator === other.denominator;
  }

  /** int(fraction): truncates towards zero, as Python's int() does. */
  toBigInt(): bigint {
    return this.numerator / this.denominator;
  }

  /** str(Fraction): "3" or "-3/2". */
  toString(): string {
    return this.denominator === 1n
      ? `${this.numerator}`
      : `${this.numerator}/${this.denominator}`;
  }
}

// ------------------------------------------------------- characters, case

function inRanges(table: readonly number[], code: number): boolean {
  let lo = 0;
  let hi = table.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (code < table[mid * 2]!) hi = mid - 1;
    else if (code > table[mid * 2 + 1]!) lo = mid + 1;
    else return true;
  }
  return false;
}

function allChars(text: string, test: (code: number) => boolean): boolean {
  if (text.length === 0) return false;
  for (const char of text) if (!test(char.codePointAt(0)!)) return false;
  return true;
}

export const isdigit = (s: string): boolean => allChars(s, (c) => inRanges(ISDIGIT, c));
export const isdecimal = (s: string): boolean => allChars(s, (c) => inRanges(ISDECIMAL, c));
export const isnumeric = (s: string): boolean => allChars(s, (c) => inRanges(ISNUMERIC, c));
export const isalpha = (s: string): boolean => allChars(s, (c) => inRanges(ISALPHA, c));
export const isspace = (s: string): boolean => allChars(s, (c) => inRanges(ISSPACE, c));
export const isalnum = (s: string): boolean =>
  allChars(
    s,
    (c) => inRanges(ISALPHA, c) || inRanges(ISDECIMAL, c) || inRanges(ISDIGIT, c) || inRanges(ISNUMERIC, c),
  );
/** str.isascii(): true for the empty string too. */
export const isascii = (s: string): boolean => /^[\x00-\x7f]*$/.test(s);

function mapChars(text: string, table: ReadonlyMap<number, string>): string {
  // ASCII fast path.
  if (/^[\x00-\x7f]*$/.test(text)) return text;
  let out = '';
  for (const char of text) {
    const mapped = table.get(char.codePointAt(0)!);
    out += mapped ?? char;
  }
  return out;
}

const ASCII_UPPER = (s: string): string => s.replace(/[a-z]+/g, (m) => m.toUpperCase());
const ASCII_LOWER = (s: string): string => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

/** str.upper(), str.lower() and str.casefold() with Python's tables. The
 * Python lower() of U+0130 and the final-sigma rule are context free in
 * CPython, which these follow. */
// For ASCII text JavaScript's case mapping is Python's.
export const upper = (s: string): string => (isascii(s) ? s.toUpperCase() : mapChars(ASCII_UPPER(s), UPPER));
export const lower = (s: string): string => (isascii(s) ? s.toLowerCase() : mapChars(ASCII_LOWER(s), LOWER));
export const casefold = (s: string): string => (isascii(s) ? s.toLowerCase() : mapChars(ASCII_LOWER(s), CASEFOLD));

// ---------------------------------------------------------- str methods

function isWhitespaceChar(char: string): boolean {
  return inRanges(ISSPACE, char.codePointAt(0)!);
}

/** str.strip(chars): with chars undefined or null, Python whitespace. */
export function strip(s: string, chars?: string | null): string {
  return rstrip(lstrip(s, chars), chars);
}

/** Python whitespace (str.isspace) by UTF-16 code unit: every such
 * character is in the BMP, and no surrogate is whitespace. */
function isSpaceUnit(c: number): boolean {
  return c < 128 ? (c >= 9 && c <= 13) || (c >= 28 && c <= 32) : inRanges(ISSPACE, c);
}

/** chars as a set of UTF-16 code units, or null when it has a
 * surrogate (then the slow, code point path decides). */
function unitSet(chars: string): Set<number> | null {
  const set = new Set<number>();
  for (let i = 0; i < chars.length; i++) {
    const c = chars.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) return null;
    set.add(c);
  }
  return set;
}

export function lstrip(s: string, chars?: string | null): string {
  let i = 0;
  if (chars === undefined || chars === null) {
    while (i < s.length && isSpaceUnit(s.charCodeAt(i))) i++;
    return s.slice(i);
  }
  const units = unitSet(chars);
  if (units) {
    while (i < s.length && units.has(s.charCodeAt(i))) i++;
    return s.slice(i);
  }
  const chs = [...s];
  const set = new Set([...chars]);
  while (i < chs.length && set.has(chs[i]!)) i++;
  return chs.slice(i).join('');
}

export function rstrip(s: string, chars?: string | null): string {
  let j = s.length;
  if (chars === undefined || chars === null) {
    while (j > 0 && isSpaceUnit(s.charCodeAt(j - 1))) j--;
    return s.slice(0, j);
  }
  const units = unitSet(chars);
  if (units) {
    while (j > 0 && units.has(s.charCodeAt(j - 1))) j--;
    return s.slice(0, j);
  }
  const chs = [...s];
  j = chs.length;
  const set = new Set([...chars]);
  while (j > 0 && set.has(chs[j - 1]!)) j--;
  return chs.slice(0, j).join('');
}

/** str.partition(sep). */
export function partition(s: string, sep: string): [string, string, string] {
  if (sep === '') throw new PyError('ValueError', 'empty separator');
  const i = s.indexOf(sep);
  return i < 0 ? [s, '', ''] : [s.slice(0, i), sep, s.slice(i + sep.length)];
}

/** str.rpartition(sep). */
export function rpartition(s: string, sep: string): [string, string, string] {
  if (sep === '') throw new PyError('ValueError', 'empty separator');
  const i = s.lastIndexOf(sep);
  return i < 0 ? ['', '', s] : [s.slice(0, i), sep, s.slice(i + sep.length)];
}

/** str.split(sep, maxsplit). With sep undefined or null, splits on runs
 * of Python whitespace and drops empty strings, as Python does. */
export function split(s: string, sep?: string | null, maxsplit = -1): string[] {
  if (sep === undefined || sep === null) {
    const out: string[] = [];
    const chs = [...s];
    let i = 0;
    while (i < chs.length) {
      while (i < chs.length && isWhitespaceChar(chs[i]!)) i++;
      if (i >= chs.length) break;
      if (maxsplit >= 0 && out.length === maxsplit) {
        out.push(chs.slice(i).join(''));
        return out;
      }
      let j = i;
      while (j < chs.length && !isWhitespaceChar(chs[j]!)) j++;
      out.push(chs.slice(i, j).join(''));
      i = j;
    }
    return out;
  }
  if (sep === '') throw new PyError('ValueError', 'empty separator');
  if (maxsplit < 0) return s.split(sep);
  const out: string[] = [];
  let rest = s;
  while (out.length < maxsplit) {
    const i = rest.indexOf(sep);
    if (i < 0) break;
    out.push(rest.slice(0, i));
    rest = rest.slice(i + sep.length);
  }
  out.push(rest);
  return out;
}

/** str.rsplit(sep, maxsplit) for an explicit separator. */
export function rsplit(s: string, sep?: string | null, maxsplit = -1): string[] {
  if (sep === undefined || sep === null) {
    if (maxsplit < 0) return split(s);
    const chs = [...s];
    const out: string[] = [];
    let j = chs.length;
    while (j > 0) {
      while (j > 0 && isWhitespaceChar(chs[j - 1]!)) j--;
      if (j === 0) break;
      if (out.length === maxsplit) {
        out.unshift(chs.slice(0, j).join(''));
        return out;
      }
      let i = j;
      while (i > 0 && !isWhitespaceChar(chs[i - 1]!)) i--;
      out.unshift(chs.slice(i, j).join(''));
      j = i;
    }
    return out;
  }
  if (sep === '') throw new PyError('ValueError', 'empty separator');
  if (maxsplit < 0) return s.split(sep);
  const out: string[] = [];
  let rest = s;
  while (out.length < maxsplit) {
    const i = rest.lastIndexOf(sep);
    if (i < 0) break;
    out.unshift(rest.slice(i + sep.length));
    rest = rest.slice(0, i);
  }
  out.unshift(rest);
  return out;
}

/** str.count(sub): non-overlapping occurrences. */
export function count(s: string, sub: string): number {
  if (sub === '') return [...s].length + 1;
  let n = 0;
  let i = s.indexOf(sub);
  while (i >= 0) {
    n++;
    i = s.indexOf(sub, i + sub.length);
  }
  return n;
}

/** str.index(sub): like indexOf, but throws ValueError when absent. */
export function index(s: string, sub: string, start = 0): number {
  const i = s.indexOf(sub, start);
  if (i < 0) throw new PyError('ValueError', 'substring not found');
  return i;
}

/** list.index(value) with Python equality. */
export function listIndex<T>(items: readonly T[], value: T): number {
  for (let i = 0; i < items.length; i++) if (pyEquals(items[i], value)) return i;
  throw new PyError('ValueError', `${repr(value)} is not in list`);
}

/** Python's value in container, with structural equality for tuples. */
export function contains(container: unknown, value: unknown): boolean {
  if (typeof container === 'string') return container.includes(String(value));
  if (container instanceof String) return container.toString().includes(String(value));
  if (container instanceof Set || container instanceof Map) {
    if (typeof value === 'object' && value !== null && !(value instanceof String)) {
      for (const item of container.keys()) if (pyEquals(item, value)) return true;
      return false;
    }
    return container.has(value instanceof String ? value.toString() : value);
  }
  if (Array.isArray(container)) return container.some((item) => pyEquals(item, value));
  throw new TypeError(`contains: unsupported container ${typeof container}`);
}

/** s * n for strings. */
export function times(s: string, n: number): string {
  return n > 0 ? s.repeat(n) : '';
}

/** s[start:end] with Python's negative and out-of-range indices, by UTF-16
 * unit. Sources are decoded so that this matches Python's code point
 * indexing for every character the corpora use outside the astral planes;
 * see PORTING.md, "Strings". */
export function slice(s: string, start?: number | null, end?: number | null): string {
  const n = s.length;
  let a = start ?? 0;
  let b = end ?? n;
  if (a < 0) a = Math.max(0, n + a);
  if (b < 0) b = Math.max(0, n + b);
  return a >= b ? '' : s.slice(a, Math.min(b, n));
}

/** items[start:end] for arrays. */
export function sliceList<T>(items: readonly T[], start?: number | null, end?: number | null): T[] {
  const n = items.length;
  let a = start ?? 0;
  let b = end ?? n;
  if (a < 0) a = Math.max(0, n + a);
  if (b < 0) b = Math.max(0, n + b);
  return a >= b ? [] : items.slice(a, Math.min(b, n));
}

/** s[i] or items[i] with a negative index counting from the end; throws
 * IndexError when out of range, as Python does. */
export function at<T>(items: readonly T[], i: number): T;
export function at(items: string, i: number): string;
export function at(items: string | readonly unknown[], i: number): unknown {
  const n = items.length;
  const j = i < 0 ? n + i : i;
  if (j < 0 || j >= n) throw new PyError('IndexError', 'index out of range');
  return items[j];
}

// ------------------------------------------------------- repr, comparison

/** repr() of a str, as Python writes it. */
export function reprString(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of s) {
    const c = char.codePointAt(0)!;
    if (char === quote || char === '\\') out += '\\' + char;
    else if (char === '\t') out += '\\t';
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (c < 0x20 || c === 0x7f) out += '\\x' + c.toString(16).padStart(2, '0');
    else if (c >= 0x80 && !isPrintable(c)) {
      out +=
        c <= 0xff
          ? '\\x' + c.toString(16).padStart(2, '0')
          : c <= 0xffff
            ? '\\u' + c.toString(16).padStart(4, '0')
            : '\\U' + c.toString(16).padStart(8, '0');
    } else out += char;
  }
  return out + quote;
}

function isPrintable(code: number): boolean {
  // Python's str.isprintable for one character: not in categories Cc, Cf,
  // Cs, Co, Cn, Zl, Zp, Zs except the ASCII space.
  if (code === 0x20) return true;
  const char = String.fromCodePoint(code);
  return !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(char);
}

/** repr() of the values jbcc formats: str, numbers, booleans, None, lists
 * and tuples (pass tuple=true for a tuple's parentheses). */
export function repr(value: unknown, tuple = false): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'string') return reprString(value);
  if (value instanceof String) return reprString(value.toString());
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) {
    const inner = value.map((v) => repr(v)).join(', ');
    if (tuple) return value.length === 1 ? `(${inner},)` : `(${inner})`;
    return `[${inner}]`;
  }
  return String(value);
}

/** Python's == for the values jbcc compares: primitives, strings (and
 * String objects such as NumericConstant), arrays as tuples or lists,
 * Rationals and objects with an equals method. */
export function pyEquals(a: unknown, b: unknown): boolean {
  if (a instanceof String) a = a.toString();
  if (b instanceof String) b = b.toString();
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    // True == 1 in Python.
    return Number(a) === Number(b) && (typeof a !== 'string' && typeof b !== 'string');
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => pyEquals(item, b[i]));
  }
  if (a instanceof Rational && b instanceof Rational) return a.equals(b);
  if (typeof a === 'object' && typeof b === 'object' && 'equals' in a) {
    return (a as { equals(other: unknown): boolean }).equals(b);
  }
  return false;
}

/** Python's ordering for sort keys: numbers, strings by code point (not
 * UTF-16 unit), booleans, and arrays (tuples) element by element. */
export function pyCompare(a: unknown, b: unknown): number {
  if (a instanceof String) a = a.toString();
  if (b instanceof String) b = b.toString();
  if (typeof a === 'boolean') a = Number(a);
  if (typeof b === 'boolean') b = Number(b);
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return compareCodePoints(a, b);
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (!pyEquals(a[i], b[i])) return pyCompare(a[i], b[i]);
    }
    return a.length - b.length < 0 ? -1 : a.length > b.length ? 1 : 0;
  }
  if (a instanceof Rational && b instanceof Rational) return a.compare(b);
  if (a === null && b === null) return 0;
  throw new PyError(
    'TypeError',
    `'<' not supported between ${typeof a} and ${typeof b}`,
  );
}

export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  // UTF-16 order differs from code point order only for surrogates against
  // U+E000..U+FFFF; compare by code point to be exact.
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

/** sorted(items, key=key, reverse=reverse): stable, Python ordering. */
export function sorted<T>(
  items: Iterable<T>,
  key?: ((item: T) => unknown) | null,
  reverse = false,
): T[] {
  const decorated = [...items].map((item, i) => ({ item, i, k: key ? key(item) : item }));
  decorated.sort((x, y) => {
    const c = pyCompare(x.k, y.k);
    // Python's reverse=True keeps equal items in their original order.
    return (reverse ? -c : c) || x.i - y.i;
  });
  return decorated.map((d) => d.item);
}

/** max() and min() with Python ordering; the first of equal items wins. */
export function pyMax<T>(items: Iterable<T>, key?: (item: T) => unknown): T {
  let best: T | undefined;
  let bestKey: unknown;
  let first = true;
  for (const item of items) {
    const k = key ? key(item) : item;
    if (first || pyCompare(k, bestKey) > 0) {
      best = item;
      bestKey = k;
      first = false;
    }
  }
  if (first) throw new PyError('ValueError', 'max() iterable argument is empty');
  return best as T;
}

export function pyMin<T>(items: Iterable<T>, key?: (item: T) => unknown): T {
  let best: T | undefined;
  let bestKey: unknown;
  let first = true;
  for (const item of items) {
    const k = key ? key(item) : item;
    if (first || pyCompare(k, bestKey) < 0) {
      best = item;
      bestKey = k;
      first = false;
    }
  }
  if (first) throw new PyError('ValueError', 'min() iterable argument is empty');
  return best as T;
}

/** A Map key for a Python tuple key: join the parts with NUL, which no
 * jBC word or path contains. */
export function tupleKey(...parts: readonly unknown[]): string {
  return parts
    .map((p) => (p instanceof String ? p.toString() : Array.isArray(p) ? `(${tupleKey(...p)})` : String(p)))
    .join('\0');
}

// --------------------------------------------------- textwrap and shlex

/** textwrap.dedent(text). */
export function dedent(text: string): string {
  const lines = text.split('\n');
  let margin: string | null = null;
  for (const line of lines) {
    if (strip(line, ' \t') === '') continue;
    const indent = /^[ \t]*/.exec(line)![0];
    if (margin === null) margin = indent;
    else if (indent.startsWith(margin)) continue;
    else if (margin.startsWith(indent)) margin = indent;
    else {
      let i = 0;
      while (i < margin.length && i < indent.length && margin[i] === indent[i]) i++;
      margin = margin.slice(0, i);
    }
  }
  return lines
    .map((line) => (strip(line, ' \t') === '' ? line.replace(/^[ \t]+$/, '') : line.slice((margin ?? '').length)))
    .join('\n');
}

/** shlex.split(text) in POSIX mode. Throws PyError('ValueError') for an
 * unclosed quote, with Python's messages. */
export function shlexSplit(text: string): string[] {
  const out: string[] = [];
  let word = '';
  let inWord = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      if (inWord) {
        out.push(word);
        word = '';
        inWord = false;
      }
      i++;
    } else if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) throw new PyError('ValueError', 'No closing quotation');
      word += text.slice(i + 1, j);
      inWord = true;
      i = j + 1;
    } else if (c === '"') {
      i++;
      inWord = true;
      for (;;) {
        if (i >= text.length) throw new PyError('ValueError', 'No closing quotation');
        const d = text[i]!;
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\' && i + 1 < text.length && '\\"$`\n'.includes(text[i + 1]!)) {
          word += text[i + 1];
          i += 2;
        } else {
          word += d;
          i++;
        }
      }
    } else if (c === '\\') {
      if (i + 1 >= text.length) throw new PyError('ValueError', 'No escaped character');
      word += text[i + 1];
      inWord = true;
      i += 2;
    } else if (c === '#' && !inWord) {
      // shlex.split uses comments=False, so # is an ordinary character.
      word += c;
      inWord = true;
      i++;
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  if (inWord) out.push(word);
  return out;
}

/** shlex.quote(s). */
export function shlexQuote(s: string): string {
  if (s === '') return "''";
  if (/^[\w@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replaceAll("'", "'\"'\"'") + "'";
}

/** shlex.join(words). */
export function shlexJoin(words: readonly string[]): string {
  return words.map(shlexQuote).join(' ');
}
