// Python semantics the ported corpus tools (check_corpus.ts,
// t24_components.ts, api_coverage.ts, c_batch.ts) share and tools/py_compat.ts does
// not carry: re's finditer/findall/sub/search on translated patterns,
// json.dumps with indent and ensure_ascii, str.splitlines, bytes.strip,
// the surrogateescape UTF-8 decoder, Counter and textwrap.fill for the
// inputs the tools give them.

import { JBC_SPACE as PY_SPACE_CLASS, JBC_WORD as PY_WORD_CLASS } from '../src/jbc-text.ts';

// --------------------------------------------------------------------- re

/** Python's \s (Unicode) as a character class; needs no flag. */
export const S = `[${PY_SPACE_CLASS}]`;
/** Python's \S (Unicode). */
export const NS = `[^${PY_SPACE_CLASS}]`;
/** Python's \w (Unicode) as a character class; needs the u flag. */
export const W = `[${PY_WORD_CLASS}]`;
/** Python's ^ under re.MULTILINE: the start, or after a \n (JavaScript's
 * m flag also starts a line after \r, U+2028 and U+2029). */
export const BOL = '(?<=^|\\n)';
/** Python's $ under re.MULTILINE: before a \n, or at the end. */
export const EOL = '(?=\\n|$)';

/** A compiled Python pattern: source is its JavaScript translation, flags
 * the JavaScript flags (u for Unicode classes, s for re.DOTALL). Indices
 * are UTF-16 units. */
export class Re {
  readonly groups: number;
  private readonly global: RegExp;
  private readonly sticky: RegExp;
  private readonly full: RegExp;

  constructor(
    readonly source: string,
    readonly flags = '',
  ) {
    this.global = new RegExp(source, flags + 'gd');
    this.sticky = new RegExp(source, flags + 'yd');
    this.full = new RegExp(`^(?:${source})$`, flags + 'd');
    this.groups = new RegExp(`${source}|`, flags).exec('')!.length - 1;
  }

  /** pattern.finditer(s) */
  *finditer(s: string): Generator<RegExpExecArray> {
    const regex = new RegExp(this.global);
    regex.lastIndex = 0;
    for (;;) {
      const m = regex.exec(s);
      if (m === null) return;
      if (m[0] === '') regex.lastIndex++;
      yield m;
    }
  }

  /** pattern.findall(s): whole matches, the one group, or tuples of the
   * groups, '' for a group that did not take part. */
  findall(s: string): any[] {
    // any: a str or a tuple of str, as in Python
    const out: any[] = []; // any: as above
    for (const m of this.finditer(s)) {
      if (this.groups === 0) out.push(m[0]);
      else if (this.groups === 1) out.push(m[1] ?? '');
      else out.push(m.slice(1).map((g) => g ?? ''));
    }
    return out;
  }

  /** pattern.search(s) */
  search(s: string): RegExpExecArray | null {
    const regex = new RegExp(this.global);
    regex.lastIndex = 0;
    return regex.exec(s);
  }

  /** pattern.match(s, pos) */
  match(s: string, pos = 0): RegExpExecArray | null {
    this.sticky.lastIndex = pos;
    return this.sticky.exec(s);
  }

  /** pattern.fullmatch(s) */
  fullmatch(s: string): RegExpExecArray | null {
    return this.full.exec(s);
  }

  /** pattern.sub(repl, s) with a callable repl. */
  sub(repl: (m: RegExpExecArray) => string, s: string): string {
    let out = '';
    let last = 0;
    for (const m of this.finditer(s)) {
      out += s.slice(last, m.index) + repl(m);
      last = m.index + m[0].length;
    }
    return out + s.slice(last);
  }
}

/** m.start(name) */
export function start(m: RegExpExecArray, group: string | number): number {
  const span = typeof group === 'number' ? m.indices![group] : m.indices!.groups![group];
  return span ? span[0] : -1;
}

/** m.end(name) */
export function end(m: RegExpExecArray, group: string | number): number {
  const span = typeof group === 'number' ? m.indices![group] : m.indices!.groups![group];
  return span ? span[1] : -1;
}

// ------------------------------------------------------------------- json

/** A JSON value as Python's json module sees it: dicts are Maps or plain
 * objects (whose keys are never integer-like, so their order is their
 * insertion order), tuples and lists arrays. */
export type Json = null | boolean | number | string | Json[] | Map<string, Json> | { [key: string]: Json };

/** json.dumps's string encoding with ensure_ascii=True. */
export function jsonString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c === 0x08) out += '\\b';
    else if (c === 0x0c) out += '\\f';
    else if (c >= 0x20 && c <= 0x7e) out += s[i];
    else out += '\\u' + c.toString(16).padStart(4, '0');
  }
  return out + '"';
}

/** json.dumps(value, indent=indent): ensure_ascii, ', ' and ': ' as
 * separators, an empty list or dict as [] or {}. With indent null, the
 * compact one-line form Python writes by default. */
export function jsonDumps(value: unknown, indent: number | null = null): string {
  const write = (value: unknown, level: number): string => {
    if (value === null || value === undefined) return 'null';
    if (value === true) return 'true';
    if (value === false) return 'false';
    if (typeof value === 'number') {
      if (!Number.isInteger(value)) throw new Error(`jsonDumps: float ${value}`);
      return String(value);
    }
    if (typeof value === 'string') return jsonString(value);
    if (value instanceof String) return jsonString(value.toString());
    let items: string[];
    let open: string;
    let close: string;
    if (Array.isArray(value)) {
      items = value.map((item) => write(item, level + 1));
      [open, close] = ['[', ']'];
    } else {
      const entries = value instanceof Map ? [...value] : Object.entries(value as object);
      items = entries.map(([k, v]) => `${jsonString(String(k))}: ${write(v, level + 1)}`);
      [open, close] = ['{', '}'];
    }
    if (!items.length) return open + close;
    if (indent === null) return open + items.join(', ') + close;
    const inner = '\n' + ' '.repeat(indent * (level + 1));
    return open + inner + items.join(',' + inner) + '\n' + ' '.repeat(indent * level) + close;
  };
  return write(value, 0);
}

/** json.loads: objects keep their keys in order as Maps, so a dict with
 * integer-like keys keeps Python's order. */
export function jsonLoads(text: string): any {
  // any: a JSON value
  return toMaps(JSON.parse(text));
}

function toMaps(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toMaps);
  if (value && typeof value === 'object') {
    return new Map(Object.entries(value).map(([k, v]) => [k, toMaps(v)]));
  }
  return value;
}

// ---------------------------------------------------------------- strings

const LINE_BREAKS = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/;

/** str.splitlines() */
export function splitlines(s: string): string[] {
  const lines = s.split(LINE_BREAKS);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** bytes.strip() and bytes.rstrip() on a latin-1 string: ASCII white
 * space only. */
export function bytesStrip(s: string): string {
  return s.replace(/^[ \t\n\r\x0b\x0c]+|[ \t\n\r\x0b\x0c]+$/g, '');
}

export function bytesRstrip(s: string): string {
  return s.replace(/[ \t\n\r\x0b\x0c]+$/, '');
}

/** bytes.decode('utf-8', errors='surrogateescape'): each byte of an
 * invalid sequence, as CPython delimits it, becomes U+DC80..U+DCFF. */
export function decodeSurrogateescape(bytes: Uint8Array): string {
  let out = '';
  let run = 0;
  let i = 0;
  const n = bytes.length;
  const flush = (upto: number): void => {
    if (upto > run) out += new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(run, upto));
  };
  const escape = (from: number, to: number): void => {
    flush(from);
    for (let k = from; k < to; k++) out += String.fromCharCode(0xdc00 + bytes[k]!);
    run = to;
  };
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
      escape(i, i + 1);
      i++;
      continue;
    }
    let bad = -1;
    for (let k = 1; k <= need; k++) {
      if (i + k >= n) {
        bad = n;
        break;
      }
      const c = bytes[i + k]!;
      if (c < (k === 1 ? lo : 0x80) || c > (k === 1 ? hi : 0xbf)) {
        bad = i + k;
        break;
      }
    }
    if (bad >= 0) {
      escape(i, bad);
      i = bad;
      continue;
    }
    i += need + 1;
  }
  flush(n);
  return out;
}

/** Path.read_text(encoding='utf-8', errors='surrogateescape') after the
 * bytes are read: the decoding, then universal newlines. */
export function readTextSurrogateescape(bytes: Uint8Array): string {
  const text = decodeSurrogateescape(bytes);
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

// ---------------------------------------------------------------- Counter

/** collections.Counter of strings: a Map in first-seen order. */
export class Counter extends Map<string, number> {
  /** counter[key] += n */
  add(key: string, n = 1): void {
    this.set(key, (this.get(key) ?? 0) + n);
  }

  /** counter.update(iterable or mapping) */
  update(items: Iterable<string> | Map<string, number>): void {
    if (items instanceof Map) for (const [key, n] of items) this.add(key, n);
    else for (const key of items) this.add(key);
  }

  /** counter.most_common(): by count, ties in first-seen order. */
  most_common(): [string, number][] {
    return [...this]
      .map((e, i) => [e, i] as const)
      .sort((a, b) => b[0][1] - a[0][1] || a[1] - b[1])
      .map(([e]) => e);
  }
}

// --------------------------------------------------------------- textwrap

/** textwrap.fill(text, width) for text whose words hold no hyphens or
 * tabs (the API name lists api_coverage renders): words are packed onto
 * lines greedily, and a word longer than width is broken. */
export function fill(text: string, width: number): string {
  const words = text.split(/[ \t\n\r\x0b\x0c]+/).filter((w) => w);
  const lines: string[] = [];
  let line = '';
  for (let word of words) {
    while (word.length > width && !line) {
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ' ' + word;
    else {
      lines.push(line);
      line = '';
      while (word.length > width) {
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

// Re-exported for the tools' translated patterns.
export { PY_SPACE_CLASS, PY_WORD_CLASS };
