// Executable model of the jBASE JR (HASHR) file format, TAFC PB201214.
//
// It follows the routines of libTAFCjbase named in the comments; JR-FORMAT.md
// in jbc-internals describes the layout. Locks, the secure-update log,
// encrypted files and preallocation (MINSPLIT) are not modelled.

import {
  ascii,
  at as hexAt,
  type Clock,
  concat,
  Corrupt,
  Disk,
  type Entry,
  equal,
  field,
  type HashedFile,
  integer,
  put16,
  put32,
  put64,
  splice,
  systemClock,
  u16,
  u32,
  u64,
} from './bytes.ts';
import { baseHash } from './hash.ts';

export const MAGIC = ascii('JBC__HSR');
const PAGE = 0x1000;
const TABLE = 0xd8; // offset of the pointer table in the header
const FRAME_HEADER = 0x18;
const RECORD_HEADER = 0x0c;
const OUTSIDE = 0x10000; // flag in the key length field: the body is out of the group
const FREE_HEAD = 0x2c;
const FREE_COUNT = 0x34;
const END_OF_FILE = 0x38;
const DATA = 0xdada;
const POINTERS = 0xcafe;
const BODY = 0xbeef;
const FREE = 0xdead;
const MARK = Uint8Array.of(0xff);
export const HASH_BYTE = 0x1f; // low byte of the hash method in the header

/** HASHRRehash: the child index in a pointer frame of a given level. */
function rehash(h: number, level: number, moduli: number[]): number {
  let mask = 0xf0cc55aa;
  if (level) mask = ((mask << level) | (mask >>> (32 - level))) >>> 0;
  return ((mask ^ h) & 0x7fffffff) % moduli[Math.min(level, moduli.length - 1)]!;
}

/** Where a group is, and its records as one byte string. */
class Group {
  constructor(
    /** The file offset of the pointer to the frame. */
    public parent: number,
    /** The offset of the data frame, or 0. */
    public frame: number,
    public index: number,
    public level: number,
    public data: Uint8Array = new Uint8Array(0),
  ) {}
}

export class JRFile implements HashedFile {
  private readonly disk: Disk;
  readonly frameSize: number;
  readonly threshold: number;
  readonly revision: number;
  readonly created: number;
  readonly hashMethod: number;
  readonly flags: number;
  readonly internal: number[];
  readonly external: number[] = [];
  readonly minSplit: number;
  readonly deallocate: number;
  private readonly payload: number;
  // TAFC keeps one frame buffer per open file. Out-of-group frames are built
  // in it without clearing it, so its history is visible in the file.
  private readonly work: Uint8Array;

  constructor(
    path: string,
    writable = false,
    private readonly clock: Clock = systemClock,
  ) {
    this.disk = new Disk(path, writable ? 'r+' : 'r');
    try {
      const head = this.disk.read(0, PAGE);
      if (head.length < PAGE || !equal(head.subarray(0, 8), MAGIC)) throw new Corrupt('not a JR file');
      this.frameSize = u32(head, 0x08);
      this.threshold = u32(head, 0x0c);
      this.revision = u32(head, 0x14);
      if (this.revision > 2) throw new Corrupt(`unknown revision ${this.revision}`);
      this.created = u32(head, 0x18);
      this.hashMethod = u32(head, 0x1c);
      this.flags = u32(head, 0x20);
      const internal = [u32(head, 0x10) & 0xffff, u32(head, 0x40) & 0xffff, u32(head, 0xc4) & 0xffff];
      if (!internal[0]) throw new Corrupt('no internal modulo');
      this.internal = internal.slice(0, !internal[1] ? 1 : !internal[2] ? 2 : 3);
      for (let n = 0; n < 32; n++) {
        const modulo = u16(head, 0x84 + 2 * n);
        if (!modulo) break;
        this.external.push(modulo);
      }
      if (!this.external.length) throw new Corrupt('no external modulo');
      this.minSplit = u32(head, 0xc8) & 0xffff;
      this.deallocate = u32(head, 0xcc);
      this.payload = this.frameSize - FRAME_HEADER;
      this.work = new Uint8Array(this.frameSize);
    } catch (error) {
      this.disk.close();
      throw error;
    }
  }

  close(): void {
    this.disk.close();
  }

  private readWork(at: number): void {
    if (at <= 0 || at % this.frameSize) throw new Corrupt(`bad frame offset ${hexAt(at)}`);
    const frame = this.disk.read(at, this.frameSize);
    if (frame.length < this.frameSize) throw new Corrupt(`short frame at ${hexAt(at)}`);
    this.work.set(frame);
  }

  private writeWork(at: number): void {
    this.disk.write(at, this.work);
  }

  private now(): number {
    return Math.trunc(this.clock()) >>> 0;
  }

  /** HASHRHashUINT: the hash for even levels and the one for odd levels. */
  private hashes(key: Uint8Array): [number, number] {
    const first = baseHash(key, this.hashMethod);
    return [first, this.revision > 1 ? baseHash(key, 6) : first];
  }

  // Free space: HASHRAllocateOVF, HASHRReleaseOVF.

  private allocate(count: number): number[] {
    const start = u64(this.disk.read(FREE_HEAD, 8), 0);
    let head = start;
    let free = u32(this.disk.read(FREE_COUNT, 4), 0);
    const frames: number[] = [];
    for (let n = 0; n < count; n++) {
      if (head) {
        const frame = this.disk.read(head, FRAME_HEADER);
        if (head % this.frameSize || u16(frame, 0) !== FREE) throw new Corrupt(`bad free frame ${hexAt(head)}`);
        frames.push(head);
        head = u64(frame, 0x10);
        free -= 1;
      } else {
        const end = this.disk.size();
        this.disk.write(end, new Uint8Array(this.frameSize));
        frames.push(end);
        this.disk.write(END_OF_FILE, field(end + this.frameSize, 8));
        free = 0;
      }
    }
    if (start) {
      this.disk.write(FREE_COUNT, field(free >>> 0));
      this.disk.write(FREE_HEAD, field(head, 8));
    }
    return frames;
  }

  /** Free a frame. For the first frame of a body chain, free the chain. */
  private release(at: number): void {
    let head = u64(this.disk.read(FREE_HEAD, 8), 0);
    let free = u32(this.disk.read(FREE_COUNT, 4), 0);
    while (at) {
      if (at % this.frameSize || at <= 0xfff) throw new Corrupt(`bad frame to release ${hexAt(at)}`);
      this.readWork(at);
      const kind = u16(this.work, 0);
      const after = u64(this.work, 0x10);
      this.work.fill(0);
      put16(this.work, 0, FREE);
      put64(this.work, 0x10, head);
      this.writeWork(at);
      if (kind !== DATA && kind !== POINTERS && kind !== BODY)
        throw new Corrupt(`unknown frame to release ${hexAt(at)}`);
      head = at;
      free += 1;
      at = kind === BODY ? after : 0;
    }
    this.disk.write(FREE_COUNT, field(free >>> 0));
    this.disk.write(FREE_HEAD, field(head, 8));
  }

  freeFrames(): number[] {
    const frames: number[] = [];
    let at = u64(this.disk.read(FREE_HEAD, 8), 0);
    while (at) {
      frames.push(at);
      at = u64(this.disk.read(at + 0x10, 8), 0);
    }
    return frames;
  }

  // Finding a group: HASHRFindRecord.

  private slot(slot: number): number {
    return u64(this.disk.read(TABLE + 8 * slot, 8), 0);
  }

  private findGroup(key: Uint8Array): Group {
    const hashes = this.hashes(key);
    const levels = this.internal.length;
    let base = 0;
    let path = 0;
    let width = 1;
    let level = 0;
    let index: number;
    let slot: number;
    let pointer: number;
    for (;;) {
      index = hashes[level & 1]! % this.internal[level]!;
      path = path * this.internal[level]! + index;
      slot = base + path;
      pointer = this.slot(slot);
      if (!(0 < pointer && pointer <= 0xfff)) break;
      if (level >= levels - 1) throw new Corrupt('internal reference where external expected');
      width *= this.internal[level]!;
      base += width;
      level += 1;
    }
    let parent = TABLE + 8 * slot;
    if (level >= levels - 1) level = 0;
    while (pointer) {
      this.readWork(pointer);
      const kind = u16(this.work, 0);
      if (kind !== DATA && kind !== POINTERS)
        throw new Corrupt(`unknown frame type 0x${kind.toString(16).padStart(4, '0')} at ${hexAt(pointer)}`);
      if (u64(this.work, 8) !== parent || u16(this.work, 4) !== index || u16(this.work, 6) !== level)
        throw new Corrupt(`bad frame header at ${hexAt(pointer)}`);
      if (kind === DATA) {
        const used = u16(this.work, 2);
        return new Group(parent, pointer, index, level, this.work.slice(FRAME_HEADER, FRAME_HEADER + used));
      }
      index = rehash(hashes[level & 1]!, level, this.external);
      parent = pointer + FRAME_HEADER + 8 * index;
      pointer = u64(this.work, FRAME_HEADER + 8 * index);
      level += 1;
    }
    return new Group(parent, 0, index, level);
  }

  private *parse(data: Uint8Array, where = 0): Generator<Entry> {
    let at = 0;
    while (data.length - at > RECORD_HEADER) {
      const flagged = u32(data, at);
      const keyLength = flagged & 0xffff;
      const length = u32(data, at + 4);
      const stamp = u32(data, at + 8);
      const keyEnd = at + RECORD_HEADER + keyLength;
      if (keyEnd >= data.length || data[keyEnd] !== 0xff) throw new Corrupt(`short group at ${hexAt(where)}`);
      const key = data.slice(at + RECORD_HEADER, keyEnd);
      let size: number;
      let pointer: number | null;
      if (flagged & OUTSIDE) {
        size = keyLength + 0x15;
        if (at + size > data.length) throw new Corrupt(`group format error at ${hexAt(where)}`);
        pointer = u64(data, keyEnd + 1);
      } else {
        size = keyLength + length + 0x0e;
        if (at + size > data.length || data[at + size - 1] !== 0xff)
          throw new Corrupt(`group format error at ${hexAt(where)}`);
        pointer = null;
      }
      yield { at, size, key, length, stamp, pointer };
      at += size;
    }
  }

  private find(group: Group, key: Uint8Array): Entry | null {
    for (const entry of this.parse(group.data, group.frame)) if (equal(entry.key, key)) return entry;
    return null;
  }

  // Record bodies out of the group: HASHRReadLinkChain.

  private readBody(pointer: number, length: number): Uint8Array {
    const parts: Uint8Array[] = [];
    let total = 0;
    let previous = 0;
    let index = 0;
    while (pointer && total < length) {
      this.readWork(pointer);
      if (u16(this.work, 0) !== BODY || u64(this.work, 8) !== previous || u16(this.work, 6) !== index)
        throw new Corrupt(`bad body frame ${hexAt(pointer)}`);
      parts.push(this.work.slice(FRAME_HEADER));
      total += this.payload;
      previous = pointer;
      pointer = u64(this.work, 0x10);
      index += 1;
    }
    if (total < length) throw new Corrupt('short body chain');
    return concat(...parts).slice(0, length);
  }

  private writeBody(body: Uint8Array): number {
    const count = Math.ceil(body.length / this.payload);
    const frames = this.allocate(count);
    frames.forEach((frame, index) => {
      const chunk = body.subarray(index * this.payload, (index + 1) * this.payload);
      put16(this.work, 0, BODY);
      put16(this.work, 4, count - 1 - index);
      put16(this.work, 6, index);
      put64(this.work, 8, index ? frames[index - 1]! : 0);
      put64(this.work, 0x10, index + 1 < count ? frames[index + 1]! : 0);
      this.work.set(chunk, FRAME_HEADER);
      this.writeWork(frame);
    });
    return frames.length ? frames[0]! : 0;
  }

  private body(group: Group, entry: Entry): Uint8Array {
    if (entry.pointer === null) {
      const start = entry.at + RECORD_HEADER + entry.key.length + 1;
      return group.data.slice(start, start + entry.length);
    }
    return this.readBody(entry.pointer, entry.length);
  }

  /** JediReadRecordHASHR. null when the key is absent. */
  read(key: Uint8Array): Uint8Array | null {
    const group = this.findGroup(key);
    const entry = this.find(group, key);
    return entry === null ? null : this.body(group, entry);
  }

  // Writing a group: HASHRWriteGrp.

  /** The header slot where the children of an internal slot start, or 0. */
  private childTable(slot: number): number {
    const mods = this.internal;
    if (mods.length === 1) return 0;
    if (slot < mods[0]!) return mods[1]! * slot + mods[0]!;
    const end = (mods[1]! + 1) * mods[0]!;
    if (slot < end && mods.length === 3) return end + mods[2]! * (slot - mods[0]!);
    return 0;
  }

  private writeFrame(kind: number, used: number, group: Group, payload: Uint8Array): void {
    this.work.fill(0);
    put16(this.work, 0, kind);
    put16(this.work, 2, used);
    put16(this.work, 4, group.index);
    put16(this.work, 6, group.level);
    put64(this.work, 8, group.parent);
    this.work.set(payload, FRAME_HEADER);
    this.writeWork(group.frame);
  }

  private writeGroup(group: Group, top: boolean): void {
    const data = group.data;
    if (0 < data.length && data.length < RECORD_HEADER) throw new Corrupt('invalid data passed to write group');
    const original = group.frame;
    if (!group.frame) group.frame = this.allocate(1)[0]!;
    let table = 0;
    if (data.length <= this.payload) {
      this.writeFrame(DATA, data.length, group, data);
    } else {
      let level = group.level;
      if (group.parent <= 0xfff) {
        const child = this.childTable((group.parent - TABLE) / 8);
        if (child) {
          table = TABLE + 8 * child;
          level += 1;
        }
      }
      const modulo = table ? this.internal[level]! : this.external[Math.min(level, this.external.length - 1)]!;
      const parity = level & 1;
      if (group.parent <= 0xfff && level >= this.internal.length - 1) level = 0;
      const parts: Uint8Array[][] = Array.from({ length: modulo }, () => []);
      for (const entry of this.parse(data, group.frame)) {
        const h = this.hashes(entry.key)[parity]!;
        const index = table ? h % modulo : rehash(h, level, this.external);
        parts[index]!.push(data.subarray(entry.at, entry.at + entry.size));
      }
      if (!table) level += 1;
      const pointers = new Uint8Array(8 * modulo);
      let used = 0;
      parts.forEach((part, index) => {
        if (!part.length) return;
        used += 1;
        const where = (table || group.frame + FRAME_HEADER) + 8 * index;
        const child = new Group(where, 0, index, level, concat(...part));
        this.writeGroup(child, false);
        put64(pointers, 8 * index, child.frame);
      });
      if (table) {
        this.disk.write(table, pointers);
        group.frame = table;
      } else {
        this.writeFrame(POINTERS, used, group, pointers);
      }
    }
    if (!top || group.frame === original) return;
    if (group.parent <= 0xfff) {
      this.disk.write(group.parent, field(group.frame, 8));
      if (table) this.release(original);
    } else {
      const base = group.parent - (group.parent % PAGE);
      this.readWork(base);
      put16(this.work, 2, u16(this.work, 2) + 1);
      put64(this.work, group.parent - base, group.frame);
      this.writeWork(base);
    }
  }

  /** JediWriteRecordHASHR. */
  write(key: Uint8Array, body: Uint8Array): void {
    if (key.length > 0xffff) throw new RangeError('key too long');
    let pointer = 0;
    if (body.length >= this.threshold) pointer = this.writeBody(body);
    const group = this.findGroup(key);
    const entry = this.find(group, key);
    let old: number | null = 0;
    if (entry !== null) {
      old = entry.pointer;
      group.data = splice(group.data, entry.at, entry.at + entry.size);
    }
    const head = new Uint8Array(RECORD_HEADER);
    put32(head, 0, key.length | (pointer ? OUTSIDE : 0));
    put32(head, 4, body.length);
    put32(head, 8, this.now());
    group.data = concat(group.data, head, key, MARK, pointer ? field(pointer, 8) : concat(body, MARK));
    this.writeGroup(group, true);
    if (old) this.release(old);
  }

  /** JediDeleteRecordHASHR. false when the key is absent. */
  delete(key: Uint8Array): boolean {
    const group = this.findGroup(key);
    const entry = this.find(group, key);
    if (entry === null) return false;
    group.data = splice(group.data, entry.at, entry.at + entry.size);
    if (group.parent > 0xfff && !group.data.length && group.level >= this.minSplit) this.deallocateFrame(group.frame);
    else this.writeGroup(group, false);
    if (entry.pointer) this.release(entry.pointer);
    return true;
  }

  /** HASHRDeallocateFrame, for the frame that is in the frame buffer.
   *
   * Returns the number of frames given to the free list. A file made
   * without DEALLOCATE keeps the frame: it becomes an empty data frame, and
   * the bytes after its header stay as they were. */
  private deallocateFrame(at: number): number {
    const kind = u16(this.work, 0);
    const index = u16(this.work, 4);
    const level = u16(this.work, 6);
    const parent = u64(this.work, 8);
    const lowest = this.minSplit ? this.minSplit - 1 : 0;
    if (lowest > level) throw new Corrupt('deallocating below split level');
    if (kind !== DATA && kind !== POINTERS && kind !== BODY)
      throw new Corrupt(`illegal frame type for deallocation at ${hexAt(at)}`);
    const wanted = kind === DATA ? this.deallocate & 1 : kind === POINTERS ? this.deallocate & 2 : 1;
    const base = parent - (parent % PAGE);
    if (!wanted || lowest === level || !base) {
      put16(this.work, 0, DATA);
      put16(this.work, 2, 0);
      this.writeWork(at);
      return 0;
    }
    this.readWork(base);
    const where = FRAME_HEADER + 8 * index;
    if (where !== parent - base || u64(this.work, where) !== at || u16(this.work, 6) + 1 !== level)
      throw new Corrupt(`parent pointer mismatch at ${hexAt(at)}`);
    const left = (u16(this.work, 2) - 1) & 0xffff;
    let freed = 1;
    if (!left && this.deallocate & 2) {
      freed += Math.max(this.deallocateFrame(base), 0);
    } else {
      put16(this.work, 2, left);
      put64(this.work, where, 0);
      this.writeWork(base);
    }
    this.release(at);
    return freed;
  }

  /** JediClearFileHASHR. */
  clear(): void {
    for (const group of this.groups()) {
      const entries = [...this.parse(group.data, group.frame)];
      if (!entries.length) continue;
      this.readWork(group.frame);
      this.deallocateFrame(group.frame);
      for (const entry of entries) if (entry.pointer) this.release(entry.pointer);
    }
  }

  // Scanning: HASHRScanfileRead.

  /** Every data frame in scan order. */
  private groups(): Group[] {
    const levels = this.internal.length;
    const out: Group[] = [];
    const frames = (pointer: number, parent: number, index: number, level: number): void => {
      if (!pointer) return;
      this.readWork(pointer);
      const kind = u16(this.work, 0);
      if (kind === DATA) {
        const used = u16(this.work, 2);
        out.push(new Group(parent, pointer, index, level, this.work.slice(FRAME_HEADER, FRAME_HEADER + used)));
      } else if (kind === POINTERS) {
        const modulo = this.external[Math.min(level, this.external.length - 1)]!;
        const children = Array.from({ length: modulo }, (_, n) => u64(this.work, FRAME_HEADER + 8 * n));
        children.forEach((child, n) => frames(child, pointer + FRAME_HEADER + 8 * n, n, level + 1));
      } else {
        throw new Corrupt(`invalid frame type in scan at ${hexAt(pointer)}`);
      }
    };
    const slots = (start: number, level: number): void => {
      for (let index = 0; index < this.internal[level]!; index++) {
        const slot = start + index;
        const pointer = this.slot(slot);
        if (0 < pointer && pointer <= 0xfff) slots((pointer - TABLE) / 8, level + 1);
        else frames(pointer, TABLE + 8 * slot, index, level >= levels - 1 ? 0 : level);
      }
    };
    slots(0, 0);
    return out;
  }

  *records(): Generator<[Uint8Array, Uint8Array]> {
    for (const group of this.groups())
      for (const entry of this.parse(group.data, group.frame)) yield [entry.key, this.body(group, entry)];
  }

  keys(): Uint8Array[] {
    return Array.from(this.records(), ([key]) => key);
  }

  stat(): string {
    const list = (values: number[]) => `[${values.join(', ')}]`;
    return (
      `frame=${this.frameSize} threshold=${this.threshold} internal=${list(this.internal)} ` +
      `external=${list(this.external)} hash=${this.hashMethod} flags=${hexAt(this.flags)} ` +
      `free=${this.freeFrames().length}`
    );
  }
}

/** JediCreateFileHASHR without preallocation: a header and nothing else. */
export function create(
  path: string,
  {
    internal = [3, 7, 19],
    external = [31],
    threshold,
    hashMethod = 5,
    deallocate = 0,
    stamp = Math.trunc(systemClock()),
    frameSize = PAGE,
  }: {
    internal?: number[];
    external?: number[];
    threshold?: number;
    hashMethod?: number;
    deallocate?: number;
    stamp?: number;
    frameSize?: number;
  } = {},
): void {
  threshold ??= Math.floor(frameSize / 2);
  const mods = [...internal, 0, 0];
  const head = new Uint8Array(PAGE);
  head.set(MAGIC, 0);
  put32(head, 0x08, frameSize);
  put32(head, 0x0c, Math.max(threshold, 0x20));
  put32(head, 0x10, mods[0]!);
  put32(head, 0x14, 2);
  put32(head, 0x18, stamp);
  put32(head, 0x1c, hashMethod);
  put32(head, 0x20, 0x240);
  put64(head, 0x24, frameSize);
  put64(head, FREE_HEAD, 0);
  put32(head, FREE_COUNT, 0);
  put64(head, END_OF_FILE, frameSize);
  put32(head, 0x40, mods[1]!);
  external.forEach((modulo, n) => put16(head, 0x84 + 2 * n, modulo));
  put32(head, 0xc4, mods[2]!);
  put32(head, 0xc8, 0);
  put32(head, 0xcc, deallocate);
  const disk = new Disk(path, 'wx');
  try {
    disk.write(0, head);
  } finally {
    disk.close();
  }
}

const DEALLOCATE: Record<string, number> = { D: 1, P: 3 };

/** Create a file from CREATE-FILE qualifiers joined by `;`, or `-` for none. */
export function createFrom(path: string, params: string, stamp: number): void {
  const options = new Map<string, string>();
  for (const word of params.split(';')) {
    if (!word.includes('=')) continue;
    const parts = word.split('=');
    if (parts.length !== 2) throw new RangeError(`bad qualifier: ${word}`);
    options.set(parts[0]!, parts[1]!);
  }
  const numbers = (text: string) => text.split(',').map(integer);
  const deallocate = options.get('DEALLOCATE');
  let code = 0;
  if (deallocate !== undefined) {
    const value = DEALLOCATE[deallocate[0] ?? ''];
    if (value === undefined) throw new RangeError(`bad DEALLOCATE: ${deallocate}`);
    code = value;
  }
  const secsize = options.get('SECSIZE');
  create(path, {
    internal: numbers(options.get('INTMODS') ?? '3,7,19'),
    external: numbers(options.get('EXTMODS') ?? '31'),
    threshold: secsize === undefined ? undefined : integer(secsize),
    deallocate: code,
    stamp,
  });
}

export function open(path: string, writable = false, clock: Clock = systemClock): JRFile {
  return new JRFile(path, writable, clock);
}
