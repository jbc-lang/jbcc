// Errors jbcc reports outside the compiler's diagnostics, and the quoting
// their messages use.

/** text in quotes as jbcc's messages show a name: in single quotes, or in
 * double quotes when it has a single quote and no double quote, with
 * control and unprintable characters escaped (the text Python's repr()
 * gave, which the recorded messages keep). */
export function quoteText(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === quote || char === '\\') out += '\\' + char;
    else if (char === '\t') out += '\\t';
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += '\\x' + hex(code, 2);
    else if (code >= 0x80 && !isPrintable(char)) {
      out += code <= 0xff ? '\\x' + hex(code, 2) : code <= 0xffff ? '\\u' + hex(code, 4) : '\\U' + hex(code, 8);
    } else out += char;
  }
  return out + quote;
}

function hex(code: number, digits: number): string {
  return code.toString(16).padStart(digits, '0');
}

// Unprintable: a control, format, surrogate, private use, unassigned or
// separator character other than the space.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function isPrintable(char: string): boolean {
  return char === ' ' || !UNPRINTABLE.test(char);
}

/** A failed file or process operation: "[Errno N] message: 'file'". */
export class OSError extends Error {
  constructor(
    readonly errno: number,
    readonly strerror: string,
    readonly filename?: string,
  ) {
    super(
      filename === undefined ? `[Errno ${errno}] ${strerror}` : `[Errno ${errno}] ${strerror}: ${quoteText(filename)}`,
    );
    this.name = 'OSError';
  }
}
