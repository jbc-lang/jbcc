// Executable model of the jBASE J3 (HASH3) and JP (HASHP) file formats.
//
// The two formats have one structure. JP stores file offsets in 8 bytes
// where J3 uses 4, so its headers are longer. It follows the routines of
// libTAFCjbase named in the comments; J3-JP-FORMAT.md in jbc-internals
// describes the layout. Record locks, encrypted files and the NETWORK flag
// are not modelled.

import {
  ascii,
  at as hexAt,
  type Clock,
  concat,
  Corrupt,
  Disk,
  type Entry,
  equal,
  EMPTY,
  field,
  type HashedFile,
  integer,
  putUint,
  splice,
  systemClock,
  uint,
} from './bytes.ts';
import { baseHash, threshold } from './hash.ts';

const BASE = 1; // frame types
const OVERFLOW = 2;
const DATA = 3;
const FREE = 4;
const OUTSIDE = 0x10000; // flag in the key length field: the body is out of the group
const RECORD_HEADER = 0x0c;
const MARK = Uint8Array.of(0xff);

/** Where things are for one of the two formats. */
export class Layout {
  readonly headerSize: number;
  readonly freeHead: number;
  readonly freeCount: number;
  readonly endOfFile: number;
  readonly back: number;
  readonly kind: number;
  readonly used: number;
  readonly seq: number;
  readonly stamp: number;
  readonly outside: number;
  readonly baseHeader: number;
  readonly overflowHeader: number;
  readonly dataHeader: number;

  constructor(
    readonly name: string,
    readonly magic: Uint8Array,
    /** The size of a file offset. */
    readonly pointer: number,
    /** The frame size for separation 1. */
    readonly block: number,
    readonly version: number,
    /** The header flags CREATE-FILE gives. */
    readonly flags: number,
  ) {
    this.headerSize = pointer === 4 ? 0x78 : 0x84;
    this.freeHead = 0x24 + pointer;
    this.freeCount = 0x24 + 2 * pointer;
    this.endOfFile = 0x28 + 2 * pointer;
    this.back = pointer;
    this.kind = 2 * pointer;
    this.used = 2 * pointer + 4;
    this.seq = 2 * pointer + 8;
    this.stamp = 2 * pointer + 12;
    this.outside = 2 * pointer + 16;
    this.baseHeader = 2 * pointer + 20;
    this.overflowHeader = 2 * pointer + 12;
    this.dataHeader = 2 * pointer + 4;
  }
}

export const J3 = new Layout('J3', ascii('JBC__HS3'), 4, 1024, 1, 0x20);
export const JP = new Layout('JP', ascii('JBC__HSP'), 8, 4096, 3, 0x40);

interface Group {
  base: number;
  data: Uint8Array;
  /** The overflow frames. */
  frames: number[];
  seq: number;
  stamp: number;
  /** How many records have their body out of the group. */
  outside: number;
}

export class J3File implements HashedFile {
  private readonly disk: Disk;
  readonly frameSize: number;
  readonly secondarySize: number;
  readonly groups: number;
  readonly version: number;
  readonly created: number;
  readonly hashMethod: number;
  readonly flags: number;
  readonly groupOffset: number;
  // TAFC keeps one frame buffer per open file. It reads every frame into it
  // and builds every frame in it without clearing it, so its history shows
  // in the unused bytes of overflow and body frames.
  private readonly work: Uint8Array;

  constructor(
    path: string,
    readonly layout: Layout,
    writable = false,
    private readonly clock: Clock = systemClock,
  ) {
    this.disk = new Disk(path, writable ? 'r+' : 'r');
    const head = this.disk.read(0, layout.headerSize);
    if (head.length < layout.headerSize || !equal(head.subarray(0, 8), layout.magic)) {
      this.disk.close();
      throw new Corrupt(`not a ${layout.name} file`);
    }
    this.frameSize = uint(head, 0x08);
    this.secondarySize = uint(head, 0x0c);
    this.groups = uint(head, 0x10);
    this.version = uint(head, 0x14);
    this.created = uint(head, 0x18);
    this.hashMethod = uint(head, 0x1c);
    this.flags = uint(head, 0x20);
    this.groupOffset = uint(head, 0x24, layout.pointer);
    if (this.frameSize <= layout.baseHeader || !this.groups) {
      this.disk.close();
      throw new Corrupt('bad header');
    }
    this.work = new Uint8Array(this.frameSize);
  }

  close(): void {
    this.disk.close();
  }

  private now(): number {
    return Math.trunc(this.clock()) >>> 0;
  }

  /** HASH3ReadWorkFrame: a frame, read into the frame buffer. */
  private frame(at: number): Uint8Array {
    if (at <= 0 || at % this.frameSize) throw new Corrupt(`bad frame offset ${hexAt(at)}`);
    const frame = this.disk.read(at, this.frameSize);
    if (frame.length < this.frameSize) throw new Corrupt(`short frame at ${hexAt(at)}`);
    this.work.set(frame);
    return frame;
  }

  private put(at: number, value: number, size = 4): void {
    putUint(this.work, at, value, size);
  }

  private readPointer(at: number): number {
    return uint(this.disk.read(at, this.layout.pointer), 0, this.layout.pointer);
  }

  private readCount(): number {
    return uint(this.disk.read(this.layout.freeCount, 4), 0);
  }

  private writeFreeList(head: number, count: number): void {
    this.disk.write(this.layout.freeCount, field(count >>> 0));
    this.disk.write(this.layout.freeHead, field(head, this.layout.pointer));
  }

  // Groups: JediHASH3ReadGroup, JediHASHPReadGroup.

  private groupOf(key: Uint8Array): number {
    return baseHash(key, this.hashMethod) % this.groups;
  }

  private readGroup(number: number): Group {
    const layout = this.layout;
    const base = this.groupOffset + number * this.frameSize;
    let frame = this.frame(base);
    const following = uint(frame, 0, layout.pointer);
    // JP keeps a second number in the high half of this field.
    let used = uint(frame, layout.used) & 0xffff;
    if (
      uint(frame, layout.back, layout.pointer) ||
      uint(frame, layout.kind) !== BASE ||
      (following && used !== this.frameSize) ||
      !(layout.baseHeader <= used && used <= this.frameSize)
    )
      throw new Corrupt(`bad group frame at ${hexAt(base)}`);
    const seq = uint(frame, layout.seq);
    const parts = [frame.subarray(layout.baseHeader, used)];
    const group: Group = {
      base,
      data: EMPTY,
      frames: [],
      seq,
      stamp: uint(frame, layout.stamp),
      outside: uint(frame, layout.outside),
    };
    const limit = Math.floor(this.disk.size() / this.frameSize);
    let previous = base;
    let at = following;
    while (at) {
      frame = this.frame(at);
      used = uint(frame, layout.used);
      if (
        uint(frame, layout.back, layout.pointer) !== previous ||
        uint(frame, layout.kind) !== OVERFLOW ||
        uint(frame, layout.seq) !== seq ||
        !(layout.overflowHeader <= used && used <= this.frameSize) ||
        group.frames.length > limit
      )
        throw new Corrupt(`broken chain at ${hexAt(at)}`);
      group.frames.push(at);
      parts.push(frame.subarray(layout.overflowHeader, used));
      previous = at;
      at = uint(frame, 0, layout.pointer);
    }
    group.data = concat(...parts);
    return group;
  }

  private *parse(data: Uint8Array): Generator<Entry> {
    let at = 0;
    while (data.length - at > RECORD_HEADER) {
      const flagged = uint(data, at);
      const keyLength = flagged & 0xffff;
      const length = uint(data, at + 4);
      const stamp = uint(data, at + 8);
      const keyEnd = at + RECORD_HEADER + keyLength;
      if (keyEnd >= data.length || data[keyEnd] !== 0xff) throw new Corrupt(`no key mark at ${hexAt(at)}`);
      const key = data.slice(at + RECORD_HEADER, keyEnd);
      let size: number;
      let pointer: number | null;
      if (flagged & OUTSIDE) {
        size = RECORD_HEADER + keyLength + 1 + this.layout.pointer;
        if (at + size > data.length) throw new Corrupt(`short record at ${hexAt(at)}`);
        pointer = uint(data, keyEnd + 1, this.layout.pointer);
      } else {
        size = RECORD_HEADER + keyLength + length + 2;
        if (at + size > data.length || data[at + size - 1] !== 0xff)
          throw new Corrupt(`no record mark at ${hexAt(at)}`);
        pointer = null;
      }
      yield { at, size, key, length, stamp, pointer };
      at += size;
    }
  }

  /** A record body kept out of its group: a chain of data frames. */
  private readBody(pointer: number, length: number): Uint8Array {
    const layout = this.layout;
    const parts: Uint8Array[] = [];
    let total = 0;
    let previous = 0;
    while (pointer && total < length) {
      const frame = this.frame(pointer);
      if (uint(frame, layout.kind) !== DATA || uint(frame, layout.back, layout.pointer) !== previous)
        throw new Corrupt(`bad data frame at ${hexAt(pointer)}`);
      parts.push(frame.subarray(layout.dataHeader));
      total += frame.length - layout.dataHeader;
      previous = pointer;
      pointer = uint(frame, 0, layout.pointer);
    }
    if (total < length) throw new Corrupt('short data chain');
    return concat(...parts).slice(0, length);
  }

  private body(group: Group, entry: Entry): Uint8Array {
    if (entry.pointer === null) {
      const start = entry.at + RECORD_HEADER + entry.key.length + 1;
      return group.data.slice(start, start + entry.length);
    }
    return this.readBody(entry.pointer, entry.length);
  }

  private find(group: Group, key: Uint8Array): Entry | null {
    for (const entry of this.parse(group.data)) if (equal(entry.key, key)) return entry;
    return null;
  }

  /** null when the key is absent. */
  read(key: Uint8Array): Uint8Array | null {
    const group = this.readGroup(this.groupOf(key));
    const entry = this.find(group, key);
    return entry === null ? null : this.body(group, entry);
  }

  /** Every (key, body) in scan order: by group, then by position. */
  *records(): Generator<[Uint8Array, Uint8Array]> {
    for (let number = 0; number < this.groups; number++) {
      const group = this.readGroup(number);
      for (const entry of this.parse(group.data)) yield [entry.key, this.body(group, entry)];
    }
  }

  keys(): Uint8Array[] {
    return Array.from(this.records(), ([key]) => key);
  }

  freeFrames(): number[] {
    const layout = this.layout;
    const out: number[] = [];
    let at = this.readPointer(layout.freeHead);
    const count = this.readCount();
    while (at && out.length <= count) {
      out.push(at);
      const frame = this.disk.read(at, layout.dataHeader);
      if (uint(frame, layout.kind) !== FREE) throw new Corrupt(`bad free frame at ${hexAt(at)}`);
      at = uint(frame, 0, layout.pointer);
    }
    return out;
  }

  // Free space: HASH3AllocateOVF, HASH3ReleaseOVF.

  private valid(at: number): boolean {
    return at > 0 && !(at % this.frameSize) && at >= this.groupOffset + this.groups * this.frameSize;
  }

  /** Frames from the free list, or new ones at the end of the file. */
  private allocate(count: number): number[] {
    const layout = this.layout;
    let head = this.readPointer(layout.freeHead);
    let free = this.readCount();
    const frames: number[] = [];
    for (let n = 0; n < count; n++) {
      if (head) {
        if (!this.valid(head)) throw new Corrupt(`bad free frame ${hexAt(head)}`);
        const frame = this.disk.read(head, layout.dataHeader);
        if (uint(frame, layout.kind) !== FREE) throw new Corrupt(`bad free frame ${hexAt(head)}`);
        frames.push(head);
        free -= 1;
        head = uint(frame, 0, layout.pointer);
      } else {
        const end = this.disk.size();
        this.disk.write(end, new Uint8Array(this.frameSize));
        frames.push(end);
        this.disk.write(layout.endOfFile, field(end + this.frameSize, layout.pointer));
        free = 0;
      }
    }
    this.writeFreeList(head, free);
    return frames;
  }

  /** Free a frame and the frames linked after it. Only the frame headers
   * are rewritten. The last frame of the chain becomes the head. */
  private release(at: number): void {
    const layout = this.layout;
    let head = this.readPointer(layout.freeHead);
    let free = this.readCount();
    while (at) {
      if (!this.valid(at)) throw new Corrupt(`bad frame to release ${hexAt(at)}`);
      const after = uint(this.disk.read(at, layout.dataHeader), 0, layout.pointer);
      this.disk.write(at, concat(field(head, layout.pointer), new Uint8Array(layout.pointer), field(FREE)));
      free += 1;
      head = at;
      at = after;
    }
    this.writeFreeList(head, free);
  }

  // Writing: HASH3WriteGroup, HASH3WriteNewData.

  private writeOverflow(data: Uint8Array, frames: number[], group: Group): number {
    const layout = this.layout;
    const payload = this.frameSize - layout.overflowHeader;
    frames.forEach((frame, index) => {
      const chunk = data.subarray(index * payload, (index + 1) * payload);
      this.put(0, index + 1 < frames.length ? frames[index + 1]! : 0, layout.pointer);
      this.put(layout.back, index ? frames[index - 1]! : group.base, layout.pointer);
      this.put(layout.kind, OVERFLOW);
      this.put(layout.used, chunk.length + layout.overflowHeader);
      this.put(layout.seq, group.seq);
      this.work.set(chunk, layout.overflowHeader);
      this.disk.write(frame, this.work);
    });
    return frames[0]!;
  }

  private writeGroup(group: Group): void {
    const layout = this.layout;
    const data = group.data;
    const payload = this.frameSize - layout.baseHeader;
    const rest = this.frameSize - layout.overflowHeader;
    const needed = data.length <= payload ? 1 : 1 + Math.ceil((data.length - payload) / rest);
    const have = 1 + group.frames.length;
    group.seq = (group.seq + 1) >>> 0;
    let first = 0;
    if (needed === 1) {
      if (have > 1) this.release(group.frames[0]!);
    } else {
      let frames = group.frames;
      if (needed < have) {
        this.release(frames[needed - 1]!);
        frames = frames.slice(0, needed - 1);
      } else if (needed > have) {
        frames = frames.concat(this.allocate(needed - have));
      }
      first = this.writeOverflow(data.subarray(payload), frames, group);
    }
    const used = Math.min(data.length + layout.baseHeader, this.frameSize);
    this.put(0, first, layout.pointer);
    this.put(layout.back, 0, layout.pointer);
    this.put(layout.kind, BASE);
    // JP: the high half is a hint for the reader, how many frames of memory
    // the group needs. 0 for a group shorter than a frame.
    const hint = Math.floor(data.length / this.frameSize);
    this.put(layout.used, used | (hint && layout.pointer === 8 ? (hint + 1) << 16 : 0));
    this.put(layout.seq, group.seq);
    this.put(layout.stamp, this.now());
    this.put(layout.outside, group.outside);
    this.work.set(data.subarray(0, used - layout.baseHeader), layout.baseHeader);
    this.disk.write(group.base, this.work.subarray(0, used));
  }

  /** JediWriteRecordHASH3. A rewritten record moves to the end of its group. */
  write(key: Uint8Array, body: Uint8Array): void {
    const layout = this.layout;
    if (key.length > 0xffff) throw new RangeError('key too long');
    let pointer = 0;
    if (body.length >= this.secondarySize) {
      const payload = this.frameSize - layout.dataHeader;
      const frames = this.allocate(Math.ceil(body.length / payload));
      frames.forEach((frame, index) => {
        const chunk = body.subarray(index * payload, (index + 1) * payload);
        this.put(0, index + 1 < frames.length ? frames[index + 1]! : 0, layout.pointer);
        this.put(layout.back, index ? frames[index - 1]! : 0, layout.pointer);
        this.put(layout.kind, DATA);
        this.work.set(chunk, layout.dataHeader);
        this.disk.write(frame, this.work);
      });
      pointer = frames.length ? frames[0]! : 0;
    }
    const group = this.readGroup(this.groupOf(key));
    const entry = this.find(group, key);
    let old: number | null = null;
    if (entry !== null) {
      old = entry.pointer;
      group.data = splice(group.data, entry.at, entry.at + entry.size);
    }
    const head = new Uint8Array(RECORD_HEADER);
    putUint(head, 0, key.length | (pointer ? OUTSIDE : 0));
    putUint(head, 4, body.length);
    putUint(head, 8, this.now());
    const tail = pointer ? field(pointer, layout.pointer) : concat(body, MARK);
    group.data = concat(group.data, head, key, MARK, tail);
    if (pointer) group.outside += 1;
    if (old) group.outside -= 1;
    this.writeGroup(group);
    if (old) this.release(old);
  }

  /** JediDeleteRecordHASH3. Deleting a key that is not there writes nothing. */
  delete(key: Uint8Array): boolean {
    const group = this.readGroup(this.groupOf(key));
    const entry = this.find(group, key);
    if (entry === null) return false;
    group.data = splice(group.data, entry.at, entry.at + entry.size);
    if (entry.pointer !== null) group.outside -= 1;
    this.writeGroup(group);
    if (entry.pointer) this.release(entry.pointer);
    return true;
  }

  /** JediClearFileHASH3. */
  clear(): void {
    for (let number = 0; number < this.groups; number++) {
      const group = this.readGroup(number);
      if (group.data.length <= RECORD_HEADER) continue;
      const pointers: number[] = [];
      for (const entry of this.parse(group.data)) if (entry.pointer !== null) pointers.push(entry.pointer);
      group.outside = 0;
      group.data = EMPTY;
      this.writeGroup(group);
      for (const pointer of pointers) this.release(pointer);
    }
  }

  stat(): string {
    return (
      `frame=${this.frameSize} secondary=${this.secondarySize} groups=${this.groups} ` +
      `hash=${this.hashMethod} flags=${hexAt(this.flags)} free=${this.freeFrames().length}`
    );
  }
}

/** JediCreateHASH3: the file CREATE-FILE makes for modulo,separation,secondary. */
export function create(
  path: string,
  layout: Layout,
  modulo: number,
  separation = 1,
  secondary = 2,
  hashMethod = 5,
  stamp: number = Math.trunc(systemClock()),
): void {
  if (modulo <= 0 || separation <= 0 || secondary < 0) throw new RangeError('bad file parameters');
  const frameSize = separation * layout.block;
  const groups = modulo | 1;
  const pointer = layout.pointer;
  const head = new Uint8Array(frameSize);
  head.set(layout.magic, 0);
  const fields = [frameSize, threshold(frameSize, secondary), groups, layout.version, stamp, hashMethod, layout.flags];
  fields.forEach((value, n) => putUint(head, 8 + 4 * n, value % 0x1_0000_0000));
  putUint(head, 0x24, frameSize, pointer);
  putUint(head, layout.endOfFile, frameSize * (groups + 1), pointer);
  const frame = new Uint8Array(frameSize);
  putUint(frame, layout.kind, BASE);
  putUint(frame, layout.used, layout.baseHeader);
  putUint(frame, layout.stamp, stamp % 0x1_0000_0000);
  const disk = new Disk(path, 'wx');
  try {
    disk.write(0, head);
    for (let n = 0; n < groups; n++) disk.write(frameSize * (n + 1), frame);
  } finally {
    disk.close();
  }
}

/** A model of one of the two layouts, as the four format modules offer it. */
function model(layout: Layout, hashByte: number) {
  return {
    HASH_BYTE: hashByte, // low byte of the hash method in the header
    /** Create a file from CREATE-FILE's `modulo,separation,secondary`. */
    createFrom(path: string, params: string, stamp: number): void {
      const [modulo, separation, secondary, hashMethod] = params.split(',').map(integer);
      create(path, layout, modulo!, separation, secondary, hashMethod, stamp);
    },
    open(path: string, writable = false, clock: Clock = systemClock): J3File {
      return new J3File(path, layout, writable, clock);
    },
  };
}

export const j3 = model(J3, 0x1f);
export const jp = model(JP, 0x1f);
