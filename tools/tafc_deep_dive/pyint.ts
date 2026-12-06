// Python's int(text, base) for the deep-dive tools: surrounding
// whitespace, a sign, underscores between digits, and for base 16 (or 0)
// an optional 0x prefix; base 0 also takes 0o and 0b and refuses leading
// zeros in a decimal. Throws "ValueError: invalid literal for int() with
// base N: 'TEXT'" otherwise. The values here fit in a double.

import { strip } from '../../src/py.ts';

export class PyValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

export function pyIntBase(text: string, base: number): number {
  const invalid = () => new PyValueError(`invalid literal for int() with base ${base}: ${pyRepr(text)}`);
  let body = strip(text);
  let sign = 1;
  if (body.startsWith('-') || body.startsWith('+')) {
    if (body[0] === '-') sign = -1;
    body = body.slice(1);
  }
  let radix = base;
  const prefix = body.slice(0, 2).toLowerCase();
  if (base === 0) {
    if (prefix === '0x') radix = 16;
    else if (prefix === '0o') radix = 8;
    else if (prefix === '0b') radix = 2;
    else radix = 10;
    if (radix !== 10) body = body.slice(2).replace(/^_/, '');
    else if (/^0+[1-9_]/.test(body) && /[1-9]/.test(body)) throw invalid();
  } else if ((base === 16 && prefix === '0x') || (base === 8 && prefix === '0o') || (base === 2 && prefix === '0b')) {
    body = body.slice(2).replace(/^_/, '');
  }
  const digits = '0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, radix);
  if (!body || body.startsWith('_') || body.endsWith('_') || body.includes('__')) throw invalid();
  let value = 0;
  for (const c of body.toLowerCase()) {
    if (c === '_') continue;
    const digit = digits.indexOf(c);
    if (digit < 0) throw invalid();
    value = value * radix + digit;
  }
  return sign * value;
}

function pyRepr(text: string): string {
  return text.includes("'") && !text.includes('"') ? `"${text}"` : `'${text.replaceAll("'", "\\'")}'`;
}
