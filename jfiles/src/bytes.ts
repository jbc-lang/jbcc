// Byte strings, big-endian fields and file I/O shared by the format models.

import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';

/** A damaged or foreign file: the reader stops at the first inconsistency. */
export class Corrupt extends Error {
  override name = 'Corrupt';
}

/** Seconds since the epoch; the models truncate it to whole seconds. */
export type Clock = () => number;
export const systemClock: Clock = () => Date.now() / 1000;

export const EMPTY = new Uint8Array(0);

export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** data with data[start:end] replaced by insert, as a new array. */
export function splice(data: Uint8Array, start: number, end: number, insert: Uint8Array = EMPTY): Uint8Array {
  return concat(data.subarray(0, start), insert, data.subarray(end));
}

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function hex(data: Uint8Array): string {
  let out = '';
  for (const byte of data) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** An offset as Python's `%#x` prints it. */
export function at(offset: number): string {
  return '0x' + offset.toString(16);
}

export function u16(buf: Uint8Array, offset: number): number {
  return ((buf[offset]! << 8) | buf[offset + 1]!) >>> 0;
}

export function u32(buf: Uint8Array, offset: number): number {
  return ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) >>> 0;
}

/** A 64-bit field; file offsets and stamps stay well below 2**53. */
export function u64(buf: Uint8Array, offset: number): number {
  return u32(buf, offset) * 0x1_0000_0000 + u32(buf, offset + 4);
}

/** A big-endian field of 4 or 8 bytes. */
export function uint(buf: Uint8Array, offset: number, size = 4): number {
  return size === 8 ? u64(buf, offset) : u32(buf, offset);
}

export function put16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

export function put32(buf: Uint8Array, offset: number, value: number): void {
  value >>>= 0;
  buf[offset] = value >>> 24;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

export function put64(buf: Uint8Array, offset: number, value: number): void {
  put32(buf, offset, Math.floor(value / 0x1_0000_0000));
  put32(buf, offset + 4, value % 0x1_0000_0000);
}

export function putUint(buf: Uint8Array, offset: number, value: number, size = 4): void {
  if (size === 8) put64(buf, offset, value);
  else put32(buf, offset, value);
}

/** value as a big-endian field of size bytes. */
export function field(value: number, size = 4): Uint8Array {
  const out = new Uint8Array(size);
  putUint(out, 0, value, size);
  return out;
}

/** An integer parameter of CREATE-FILE, as Python's int() reads it. */
export function integer(text: string): number {
  if (!/^\s*[+-]?\d+\s*$/.test(text)) throw new RangeError(`invalid number: ${JSON.stringify(text)}`);
  return Number.parseInt(text, 10);
}

/** An open file, read and written at absolute offsets. */
export class Disk {
  private readonly fd: number;

  constructor(path: string, flags: 'r' | 'r+' | 'wx') {
    this.fd = openSync(path, flags);
  }

  /** Up to size bytes from offset: fewer at the end of the file. */
  read(offset: number, size: number): Uint8Array {
    const out = new Uint8Array(size);
    let done = 0;
    while (done < size) {
      const count = readSync(this.fd, out, done, size - done, offset + done);
      if (!count) return out.slice(0, done);
      done += count;
    }
    return out;
  }

  write(offset: number, data: Uint8Array): void {
    let done = 0;
    while (done < data.length) done += writeSync(this.fd, data, done, data.length - done, offset + done);
  }

  size(): number {
    return fstatSync(this.fd).size;
  }

  close(): void {
    closeSync(this.fd);
  }
}

/** One parsed record of a group: where it is, its key, and where its body is. */
export interface Entry {
  at: number;
  size: number;
  key: Uint8Array;
  length: number;
  stamp: number;
  /** null when the body is in the group, else the offset of its chain. */
  pointer: number | null;
}

/** What every format model offers once a file is open. */
export interface HashedFile {
  read(key: Uint8Array): Uint8Array | null;
  records(): Iterable<[Uint8Array, Uint8Array]>;
  keys(): Uint8Array[];
  stat(): string;
  write(key: Uint8Array, body: Uint8Array): void;
  delete(key: Uint8Array): boolean;
  clear(): void;
  close(): void;
}

/** A format: how CREATE-FILE makes a file of it, and how to open one. */
export interface Model {
  /** Where the low byte of the hash method is in the header. */
  readonly HASH_BYTE: number;
  createFrom(path: string, params: string, stamp: number): void;
  open(path: string, writable?: boolean, clock?: Clock): HashedFile;
}
