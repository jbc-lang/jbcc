// Text rules jbcc applies to jBC source where JavaScript's defaults differ.

/** jBC white space, as the inside of a character class: the characters
 * of Python's str.isspace() and its Unicode regex \s, which jbcc trims
 * from source lines and which separate INCLUDE and PROGRAM from their
 * names. JavaScript's \s and String.prototype.trim differ: they have
 * U+FEFF and lack U+001C-U+001F and U+0085. */
export const JBC_SPACE = String.raw`\t\n\x0b\x0c\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;

/** A jBC word character, as the inside of a character class: Python's
 * Unicode regex \w (str.isalnum() or '_'), which decides where a word
 * such as REM ends. JavaScript's \w and \b are ASCII, even with the u
 * flag. Needs the u flag. */
export const JBC_WORD = String.raw`\p{L}\p{N}_`;

const LEADING_SPACE = new RegExp(`^[${JBC_SPACE}]+`);
const TRAILING_SPACE = new RegExp(`[${JBC_SPACE}]+$`);

/** line without its leading jBC white space. */
export function trimSpaceStart(line: string): string {
  return line.replace(LEADING_SPACE, '');
}

/** line without its leading and trailing jBC white space. */
export function trimSpace(line: string): string {
  return trimSpaceStart(line).replace(TRAILING_SPACE, '');
}

/** The length of text in characters (code points), as jbcc counts source
 * columns: an astral character is one column, not the two UTF-16 units
 * of String.prototype.length; a lone surrogate is one. */
export function characterLength(text: string): number {
  return /[\ud800-\udfff]/.test(text) ? [...text].length : text.length;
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
