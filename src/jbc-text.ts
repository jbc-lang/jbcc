// Text rules jbcc applies to jBC source where JavaScript's defaults differ.

import { PY_SPACE_CLASS } from './tables.ts';

// jbcc trims source lines of the white space Python's str.isspace() knows,
// which String.prototype.trim does not: it adds U+001C-U+001F and U+0085
// and leaves out U+FEFF.
const LEADING_SPACE = new RegExp(`^[${PY_SPACE_CLASS}]+`);
const TRAILING_SPACE = new RegExp(`[${PY_SPACE_CLASS}]+$`);

/** line without its leading jBC white space. */
export function trimSpaceStart(line: string): string {
  return line.replace(LEADING_SPACE, '');
}

/** line without its leading and trailing jBC white space. */
export function trimSpace(line: string): string {
  return trimSpaceStart(line).replace(TRAILING_SPACE, '');
}

/** Orders strings by code point, as jbcc lists names in the C it writes.
 * JavaScript's < compares UTF-16 units, which puts U+10000 and above
 * before U+E000-U+FFFF. */
export function compareCodePoints(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const x = left.next();
    const y = right.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const difference = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
}
