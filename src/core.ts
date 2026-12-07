// The types every module shares (Token, NumericConstant, the diagnostics)
// and the Host: the filesystem and streams the compiler sees. Python's
// compiler reaches these through pathlib, sys.stderr and os; the port
// reaches them through host(), which the CLI, the playground and the
// differential harness each set to their own implementation.

import { OSError } from './errors.ts';
import { Rational } from './rational.ts';
import { joinPath } from './paths.ts';

// ------------------------------------------------------------------ Token

/** compiler.py's Token(NamedTuple): word, kind, line, column, path. */
export class Token {
  constructor(
    readonly word: string,
    readonly kind: string,
    readonly line: number,
    readonly column: number,
    readonly path: string,
  ) {}

  /** token._replace(**fields) */
  replace(fields: Partial<Pick<Token, 'word' | 'kind' | 'line' | 'column' | 'path'>>): Token {
    return new Token(
      fields.word ?? this.word,
      fields.kind ?? this.kind,
      fields.line ?? this.line,
      fields.column ?? this.column,
      fields.path ?? this.path,
    );
  }

  /** Tuple equality, as Python compares NamedTuples. */
  equals(other: unknown): boolean {
    return (
      other instanceof Token &&
      other.word === this.word &&
      other.kind === this.kind &&
      other.line === this.line &&
      other.column === this.column &&
      other.path === this.path
    );
  }

  /** A Map or Set key with the same equality as equals(). */
  key(): string {
    return [this.word, this.kind, this.line, this.column, this.path].join('\0');
  }

  /** Destructuring: const [word, kind, line, column, path] = token. */
  *[Symbol.iterator](): Generator<string | number> {
    yield this.word;
    yield this.kind;
    yield this.line;
    yield this.column;
    yield this.path;
  }
}

// -------------------------------------------------------- NumericConstant

/** compiler.py's NumericConstant(str): the C text of an expression made
 * only of number literals, with its exact value. It is a String object, so
 * template literals, concatenation and string methods work on it; compare
 * it with String(value) or pyEquals, never ===. */
export class NumericConstant extends String {
  constructor(
    text: string,
    readonly value: Rational,
  ) {
    super(text);
  }
}

/** An expression's C text: a plain string or a NumericConstant. */
export type Expr = string | NumericConstant;

/** isinstance(value, str), which is true for a NumericConstant too. */
export function isStr(value: unknown): value is string | NumericConstant {
  return typeof value === 'string' || value instanceof String;
}

/** str(value) for an expression value. */
export function str(value: string | String): string {
  return typeof value === 'string' ? value : value.toString();
}

// ------------------------------------------------------------ diagnostics

/** compiler.py's Diagnostic(Exception); String(error) is its message. */
export class Diagnostic extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Diagnostic';
  }

  override toString(): string {
    return this.message;
  }
}

export class SourceLimitError extends Diagnostic {
  constructor(message: string) {
    super(message);
    this.name = 'SourceLimitError';
  }
}

/** compiler.py's SourceEncodingError(UnicodeError). */
export class SourceEncodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceEncodingError';
  }

  override toString(): string {
    return this.message;
  }
}

/** UnicodeDecodeError: the undecodable bytes and where they start. */
export class PyUnicodeDecodeError extends Error {
  constructor(
    readonly encoding: string,
    readonly object: Uint8Array,
    readonly start: number,
    readonly end: number,
    readonly reason: string,
  ) {
    super(
      `'${encoding}' codec can't decode byte 0x${object[start]!.toString(16).padStart(2, '0')} ` +
        `in position ${start}: ${reason}`,
    );
    this.name = 'UnicodeDecodeError';
  }

  override toString(): string {
    return this.message;
  }
}

// --------------------------------------------------------------- encoding

/** bytes.decode('latin-1'): one character per byte. */
export function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

/** str.encode('latin-1'); characters above U+00FF throw, as in Python. */
export function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0xff) throw new Error(`'latin-1' codec can't encode character at position ${i}`);
    out[i] = c;
  }
  return out;
}

/** bytes.decode('utf-8') with errors='strict', reporting the first
 * invalid sequence where CPython does. */
export function decodeUtf8(bytes: Uint8Array): string {
  const reason = (start: number, end: number, why: string): never => {
    throw new PyUnicodeDecodeError('utf-8', bytes, start, end, why);
  };
  let i = 0;
  const n = bytes.length;
  // Validate first, as CPython does, then decode with TextDecoder.
  while (i < n) {
    const b = bytes[i]!;
    if (b < 0x80) {
      i++;
      continue;
    }
    let need: number;
    let lo = 0x80;
    let hi = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) need = 1;
    else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      if (b === 0xe0) lo = 0xa0;
      else if (b === 0xed) hi = 0x9f;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      if (b === 0xf0) lo = 0x90;
      else if (b === 0xf4) hi = 0x8f;
    } else {
      return reason(i, i + 1, 'invalid start byte');
    }
    for (let k = 1; k <= need; k++) {
      if (i + k >= n) return reason(i, n, 'unexpected end of data');
      const c = bytes[i + k]!;
      const min = k === 1 ? lo : 0x80;
      const max = k === 1 ? hi : 0xbf;
      if (c < min || c > max) return reason(i, i + k, 'invalid continuation byte');
    }
    i += need + 1;
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** str.encode('utf-8', errors='surrogateescape'). Lone surrogates
 * U+DC80..U+DCFF become the bytes 0x80..0xFF. */
export function encodeUtf8(text: string): Uint8Array {
  // Without lone surrogates this is plain UTF-8.
  if (!/\p{Cs}/u.test(text)) return Buffer.from(text, 'utf8');
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      }
    } else if (c >= 0xdc80 && c <= 0xdcff) {
      out.push(c - 0xdc00);
      continue;
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else
      out.push(
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 63),
        0x80 | ((c >> 6) & 63),
        0x80 | (c & 63),
      );
  }
  return Uint8Array.from(out);
}

/** str.encode(encoding, errors='surrogateescape') for the two source
 * encodings, 'utf-8' and 'latin-1'. */
export function encode(text: string, encoding: string): Uint8Array {
  return encoding === 'latin-1' ? encodeLatin1(text) : encodeUtf8(text);
}

/** bytes.decode(encoding) with errors='strict'. */
export function decode(bytes: Uint8Array, encoding: string): string {
  return encoding === 'latin-1' ? decodeLatin1(bytes) : decodeUtf8(bytes);
}

// ------------------------------------------------------------------- Host

export interface Host {
  /** The bytes of a file; throws OSError when it cannot be read. */
  readBytes(path: string): Uint8Array;
  /** Whether the path names a regular file (Path.is_file()). */
  isFile(path: string): boolean;
  /** The absolute path with symbolic links resolved as far as it exists
   * (Path.resolve(), not strict). */
  resolve(path: string): string;
  /** os.getcwd() */
  cwd(): string;
  /** The directory that holds jbc.c, jbc.h and include/JBC.h (the
   * Python package directory, src/jbcc). */
  packageDir(): string;
  /** print(..., file=sys.stderr) and sys.stdout writes. */
  writeStderr(text: string): void;
  writeStdout(text: string): void;
  /** os.environ.get(name) */
  env(name: string): string | undefined;
}

let current: Host | undefined;

export function setHost(value: Host): void {
  current = value;
}

export function host(): Host {
  if (!current) throw new Error('jbcc: no Host set (call setHost first)');
  return current;
}

/** Path.read_text(encoding=encoding): strict decoding, then universal
 * newlines ("\r\n" and "\r" become "\n"). */
export function readText(path: string, encoding: string): string {
  const text = decode(host().readBytes(path), encoding);
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/** A path inside the package directory, as Path(__file__).with_name(...)
 * builds it in Python. */
export function packagePath(...segments: string[]): string {
  return joinPath(host().packageDir(), ...segments);
}

/** Whether two arrays hold the same items in the same order; null and
 * undefined equal only themselves. */
export function sameItems<T>(a: readonly T[] | null | undefined, b: readonly T[] | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/** print(text, file=sys.stderr) */
export function printStderr(text: string, end = '\n'): void {
  host().writeStderr(text + end);
}

export { OSError };
