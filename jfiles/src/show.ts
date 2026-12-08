// Records as trees of attributes, values and subvalues.
//
// A record body is split at the jBASE marks: 0xfe between attributes, 0xfd
// between values and 0xfc between subvalues. Each part is numbered as jBC
// numbers it, so `3.2.1` is `REC<3,2,1>`.

import { type HashedFile, utf8 } from './bytes.ts';

const ATTRIBUTE = 0xfe;
const VALUE = 0xfd;
const SUBVALUE = 0xfc;

const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });
// Python's str.isprintable: not Other (C*) and not Separator (Z*), but space.
const UNPRINTABLE = /[\p{C}\p{Z}]/u;

/** Bytes as printable text: UTF-8 if valid, else Latin-1, with escapes. */
export function text(data: Uint8Array): string {
  let decoded: string;
  try {
    decoded = STRICT_UTF8.decode(data);
  } catch {
    decoded = latin1(data);
  }
  let out = '';
  for (const c of decoded) {
    out += c === ' ' || !UNPRINTABLE.test(c) ? c : '\\x' + c.codePointAt(0)!.toString(16).padStart(2, '0');
  }
  return out;
}

/** Each byte as the code point of the same value (not TextDecoder's
 * 'latin1', which is windows-1252). */
function latin1(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 0x2000) out += String.fromCharCode(...data.subarray(i, i + 0x2000));
  return out;
}

function split(data: Uint8Array, mark: number): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === mark) {
      parts.push(data.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(data.subarray(start));
  return parts;
}

/** The lines of a record body, without the key. */
export function* tree(body: Uint8Array): Generator<string> {
  if (!body.length) return;
  for (const [a0, attribute] of split(body, ATTRIBUTE).entries()) {
    const a = a0 + 1;
    const values = split(attribute, VALUE);
    if (values.length === 1 && !attribute.includes(SUBVALUE)) {
      yield `  ${a}: ${text(attribute)}`;
      continue;
    }
    yield `  ${a}:`;
    for (const [v0, value] of values.entries()) {
      const v = v0 + 1;
      const subvalues = split(value, SUBVALUE);
      if (subvalues.length === 1) {
        yield `    ${a}.${v}: ${text(value)}`;
        continue;
      }
      yield `    ${a}.${v}:`;
      for (const [s0, subvalue] of subvalues.entries()) yield `      ${a}.${v}.${s0 + 1}: ${text(subvalue)}`;
    }
  }
}

/** Print the records with the given keys, or every record if none is
 * given. Returns 1 when a key has no record. */
export function show(file: HashedFile, keys: string[], print: (line: string) => void): number {
  let missing = 0;
  const records: Iterable<[Uint8Array, Uint8Array | null]> = keys.length
    ? keys.map((key) => [utf8(key), file.read(utf8(key))] as [Uint8Array, Uint8Array | null])
    : file.records();
  for (const [key, body] of records) {
    if (body === null) {
      print(`${text(key)}  (no such record)`);
      missing += 1;
      continue;
    }
    print(`${text(key)}  (${body.length} bytes)`);
    for (const line of tree(body)) print(line.replace(/\s+$/u, ''));
  }
  return missing ? 1 : 0;
}
