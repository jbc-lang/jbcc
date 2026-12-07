// The numbers the deep-dive tools read from a command line or a
// disassembly listing: hexadecimal with or without 0x, or a literal that
// says its base (0x1f, 31).

/** Hexadecimal digits, with or without a 0x prefix and a sign; null for
 * anything else. */
export function parseHex(text: string): number | null {
  const match = /^\s*([+-]?)(?:0x)?_?([0-9a-f]+(?:_[0-9a-f]+)*)\s*$/i.exec(text);
  return match ? (match[1] === '-' ? -1 : 1) * Number.parseInt(match[2]!.replaceAll('_', ''), 16) : null;
}

/** A literal in the base it gives: 0x hexadecimal, 0o octal, 0b binary,
 * else decimal without leading zeros; null for anything else. */
export function parseLiteral(text: string): number | null {
  const match = /^\s*([+-]?)(?:0x_?([0-9a-f_]+)|0o_?([0-7_]+)|0b_?([01_]+)|([1-9][0-9_]*|0[0_]*))\s*$/i.exec(text);
  if (!match || /__|_$/.test(match[0].trim())) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const [radix, digits] = match[2]
    ? [16, match[2]]
    : match[3]
      ? [8, match[3]]
      : match[4]
        ? [2, match[4]]
        : [10, match[5]!];
  return sign * Number.parseInt(digits.replaceAll('_', ''), radix);
}
