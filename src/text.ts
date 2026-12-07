// C string literals. (compiler.py lines 1636-1681 in the Python
// reference; Diagnostic, SourceLimitError and SourceEncodingError are in
// core.ts.)

import { decodeLatin1, encode } from './core.ts';

// ISO C99 compilers need only accept string literals of 4,095 bytes; some
// T24 tests write longer ones (TUT.md).
export const C_LITERAL_LIMIT = 4000;

/** A jBC string literal as a C expression: a C string literal, or for a
 * longer one, its pieces joined at run time. */
export function longString(value: string, encoding = 'utf-8'): string {
  const data = encode(value, encoding);
  if (data.length <= C_LITERAL_LIMIT) {
    return cString(value, encoding);
  }
  const pieces: string[] = [];
  for (let i = 0; i < data.length; i += C_LITERAL_LIMIT) {
    pieces.push(cString(decodeLatin1(data.subarray(i, i + C_LITERAL_LIMIT)), 'latin-1'));
  }
  let joined = pieces[pieces.length - 1]!;
  for (const piece of pieces.slice(0, -1).reverse()) {
    joined = `jbc_concat(${piece}, ${joined})`;
  }
  return joined;
}

export function cString(value: string, encoding = 'utf-8'): string {
  // Octal escapes have a fixed upper bound of three digits in C. Escaping
  // question marks also prevents trigraph substitution on C99 compilers.
  let out = '';
  for (const b of encode(value, encoding)) {
    out +=
      32 <= b && b < 127 && b !== 0x22 && b !== 0x5c && b !== 0x3f
        ? String.fromCharCode(b)
        : '\\' + b.toString(8).padStart(3, '0');
  }
  return '"' + out + '"';
}
