// Executable model of the jBASE J4 (HASH4) file format, TAFC PB201214.
//
// It follows the routines of libTAFCjbase named in the comments. J4-FORMAT.md
// in jbc-internals describes the layout. Record locks, encrypted files and
// the NETWORK flag are not modelled.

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
  put32,
  put64,
  splice,
  systemClock,
  u32,
  u64,
} from './bytes.ts';
import { baseHash, threshold } from './hash.ts';

export const MAGIC = ascii('JBC__HS4');
const HEADER_SIZE = 0x98;
const FRAME_HEADER = 0x34;
const RECORD_HEADER = 0x10;
const PAGE = 0x1000;
const FREE_INFO = 0x30; // free head (8), free count (4), end of file (8)
export const HASH_BYTE = 0x23; // low byte of the hash method in the header

/** A base frame and its overflow frames, read as one byte string. */
interface Chain {
  base: number;
  data: Uint8Array;
  overflow: number[];
  seq: number;
  flags: number;
}

/** The 0x34-byte header of a frame. */
function frameHeader(
  after: number,
  following: number,
  previous: number,
  index: number,
  base: number,
  seq: number,
  stamp: number,
  flags: number,
  used: number,
): Uint8Array {
  const head = new Uint8Array(FRAME_HEADER);
  put64(head, 0x00, after);
  put32(head, 0x08, following);
  put64(head, 0x0c, previous);
  put32(head, 0x14, index);
  put64(head, 0x18, base);
  put32(head, 0x20, seq);
  put64(head, 0x24, stamp);
  put32(head, 0x2c, flags);
  put32(head, 0x30, used);
  return head;
}

export class J4File implements HashedFile {
  private readonly disk: Disk;
  readonly frameSize: number;
  readonly secondarySize: number;
  readonly groups: number;
  readonly created: number;
  readonly hashMethod: number;
  readonly flags: number;
  readonly groupOffset: number;
  private readonly payload: number;

  constructor(
    path: string,
    writable = false,
    private readonly clock: Clock = systemClock,
  ) {
    this.disk = new Disk(path, writable ? 'r+' : 'r');
    const head = this.disk.read(0, HEADER_SIZE);
    if (head.length < HEADER_SIZE || !equal(head.subarray(0, 8), MAGIC)) {
      this.disk.close();
      throw new Corrupt('not a J4 file');
    }
    this.frameSize = u32(head, 0x08);
    this.secondarySize = u32(head, 0x0c);
    this.groups = u32(head, 0x10);
    this.created = u64(head, 0x18);
    this.hashMethod = u32(head, 0x20);
    this.flags = u32(head, 0x24);
    this.groupOffset = u64(head, 0x28);
    this.payload = this.frameSize - FRAME_HEADER;
  }

  close(): void {
    this.disk.close();
  }

  private now(): number {
    return Math.trunc(this.clock());
  }

  // Frame chains: JRunFileIOLinkRead, JRunFileIONewLink.

  private readChain(base: number): Chain {
    let frame = this.disk.read(base, this.frameSize);
    if (frame.length < this.frameSize) throw new Corrupt(`short frame at ${hexAt(base)}`);
    let used = u32(frame, 0x30);
    const following = u32(frame, 0x08);
    const seq = u32(frame, 0x20);
    const flags = u32(frame, 0x2c);
    const parts = [frame.subarray(FRAME_HEADER)];
    const overflow: number[] = [];
    let previous = base;
    let at = u64(frame, 0);
    for (let n = 0; n < following; n++) {
      frame = this.disk.read(at, this.frameSize);
      if (frame.length < this.frameSize) throw new Corrupt(`short frame at ${hexAt(at)}`);
      if (u32(frame, 0x20) !== seq || u64(frame, 0x0c) !== previous) throw new Corrupt(`broken chain at ${hexAt(at)}`);
      overflow.push(at);
      // The base frame counts as full. Each overflow frame adds the bytes
      // it uses.
      used += u32(frame, 0x30);
      parts.push(frame.subarray(FRAME_HEADER, FRAME_HEADER + u32(frame, 0x30)));
      previous = at;
      at = u64(frame, 0);
    }
    return { base, data: concat(...parts).slice(0, used), overflow, seq, flags };
  }

  /** Write data as a chain and return its base frame offset.
   *
   * A chain that exists is rewritten in its own frames. Frames it no longer
   * needs go to the free list, and frames it lacks are allocated. */
  private writeChain(data: Uint8Array, base = 0, overflow: number[] = [], seq = 0, flags = 0): number {
    const stamp = this.now();
    let count = Math.floor(data.length / this.payload);
    if (data.length % this.payload || !data.length) count += 1;
    if (!base) base = this.allocate();
    const spare = [...overflow];
    let at = base;
    let previous = 0;
    for (let index = 0; index < count; index++) {
      const chunk = data.subarray(index * this.payload, (index + 1) * this.payload);
      const following = count - 1 - index;
      const after = !following ? 0 : spare.length ? spare.shift()! : this.allocate();
      const head = frameHeader(after, following, previous, index, base, seq + 1, stamp, flags | 1, chunk.length);
      this.disk.write(at, concat(head, chunk));
      previous = at;
      at = after;
    }
    for (const frame of spare) this.release(frame);
    return base;
  }

  /** JRunFileIODeleteLink: put every frame of a chain on the free list. */
  private deleteChain(base: number): void {
    let at = base;
    while (at) {
      const after = u64(this.disk.read(at, FRAME_HEADER), 0);
      this.release(at);
      at = after;
    }
  }

  // Free space: jfgetovflink, JRunFileIOLinkOverflowRelease.

  private allocate(): number {
    const info = this.disk.read(FREE_INFO, 0x14);
    const head = u64(info, 0);
    if (head) {
      info.set(this.disk.read(head, 8), 0);
      put32(info, 8, u32(info, 8) - 1);
      this.disk.write(FREE_INFO, info);
      return head;
    }
    let end = u64(info, 0x0c);
    if (!end) end = this.disk.size();
    if (end % this.frameSize) end += this.frameSize - (end % this.frameSize);
    put64(info, 0x0c, end + this.frameSize);
    for (let part = 0; part < this.frameSize; part += PAGE) this.disk.write(end + part, new Uint8Array(PAGE));
    this.disk.write(FREE_INFO, info);
    return end;
  }

  private release(at: number): void {
    const info = this.disk.read(FREE_INFO, 0x14);
    this.disk.write(at, concat(info.subarray(0, 8), new Uint8Array(PAGE - 8)));
    put64(info, 0, at);
    put32(info, 8, u32(info, 8) + 1);
    this.disk.write(FREE_INFO, info);
  }

  freeFrames(): number[] {
    const frames: number[] = [];
    let at = u64(this.disk.read(FREE_INFO, 0x14), 0);
    while (at) {
      frames.push(at);
      at = u64(this.disk.read(at, 8), 0);
    }
    return frames;
  }

  // Groups and records: HASH4ReadGroup, HASH4FindRecord.

  private groupOf(key: Uint8Array): number {
    return baseHash(key, this.hashMethod) % this.groups;
  }

  private readGroup(number: number): Chain {
    return this.readChain(this.groupOffset + number * this.frameSize);
  }

  private writeGroup(group: Chain): void {
    this.writeChain(group.data, group.base, group.overflow, group.seq, group.flags);
  }

  /** Every record of a group's data. pointer is null when the body is in
   * the group, and the offset of its chain when it is out of the group. */
  private *parse(data: Uint8Array): Generator<Entry> {
    let at = 0;
    while (data.length - at > RECORD_HEADER) {
      const keyLength = u32(data, at) & 0x0fffffff;
      const length = u32(data, at + 4);
      const stamp = u64(data, at + 8);
      const keyEnd = at + RECORD_HEADER + keyLength;
      if (keyEnd >= data.length || data[keyEnd] !== 0xff) throw new Corrupt(`no key mark at ${hexAt(at)}`);
      const key = data.slice(at + RECORD_HEADER, keyEnd);
      let size: number;
      let pointer: number | null;
      if (length < this.secondarySize) {
        size = keyLength + length + 0x12;
        if (at + size > data.length || data[at + size - 1] !== 0xff)
          throw new Corrupt(`no record mark at ${hexAt(at)}`);
        pointer = null;
      } else {
        size = keyLength + 0x19;
        pointer = u64(data, keyEnd + 1);
      }
      yield { at, size, key, length, stamp, pointer };
      at += size;
    }
  }

  private find(group: Chain, key: Uint8Array): Entry | null {
    for (const entry of this.parse(group.data)) if (equal(entry.key, key)) return entry;
    return null;
  }

  private body(group: Chain, entry: Entry): Uint8Array {
    if (entry.pointer === null) {
      const start = entry.at + RECORD_HEADER + entry.key.length + 1;
      return group.data.slice(start, start + entry.length);
    }
    return this.readChain(entry.pointer).data.slice(0, entry.length);
  }

  /** JediReadRecordHASH4. null when the key is absent. */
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

  stat(): string {
    return (
      `frame=${this.frameSize} secondary=${this.secondarySize} groups=${this.groups} ` +
      `hash=${this.hashMethod} flags=${hexAt(this.flags)} free=${this.freeFrames().length}`
    );
  }

  /** JediWriteRecordHASH4. */
  write(key: Uint8Array, body: Uint8Array): void {
    const group = this.readGroup(this.groupOf(key));
    const entry = this.find(group, key);
    const outside = body.length >= this.secondarySize;
    let at: number;
    if (entry === null) {
      at = group.data.length;
      const tail = outside ? field(this.writeChain(body), 8) : concat(body, MARK);
      group.data = concat(group.data, new Uint8Array(RECORD_HEADER), key, MARK, tail);
    } else {
      at = entry.at;
      const start = at + RECORD_HEADER + key.length + 1;
      let tail: Uint8Array;
      if (entry.pointer === null) {
        tail = outside ? field(this.writeChain(body), 8) : concat(body, MARK);
      } else if (outside) {
        const old = this.readChain(entry.pointer);
        this.writeChain(body, old.base, old.overflow, old.seq, old.flags);
        tail = field(entry.pointer, 8);
      } else {
        this.deleteChain(entry.pointer);
        tail = concat(body, MARK);
      }
      group.data = splice(group.data, start, at + entry.size, tail);
    }
    put32(group.data, at, key.length);
    put32(group.data, at + 4, body.length);
    put64(group.data, at + 8, this.now());
    this.writeGroup(group);
  }

  /** JediDeleteRecordHASH4. false when the key is absent. */
  delete(key: Uint8Array): boolean {
    const group = this.readGroup(this.groupOf(key));
    const entry = this.find(group, key);
    if (entry === null) {
      // TAFC writes the group back even when it found nothing.
      this.writeGroup(group);
      return false;
    }
    group.data = splice(group.data, entry.at, entry.at + entry.size);
    this.writeGroup(group);
    if (entry.pointer) this.deleteChain(entry.pointer);
    return true;
  }

  /** JediClearFileHASH4. */
  clear(): void {
    for (let number = 0; number < this.groups; number++) {
      const group = this.readGroup(number);
      if (group.data.length <= RECORD_HEADER) continue;
      for (const entry of this.parse(group.data)) if (entry.pointer !== null) this.deleteChain(entry.pointer);
      group.data = EMPTY;
      this.writeGroup(group);
    }
  }
}

const MARK = Uint8Array.of(0xff);

/** JediCreateFileHASH4: the file CREATE-FILE makes for modulo,separation,secondary. */
export function create(
  path: string,
  modulo: number,
  separation = 1,
  secondary = 2,
  hashMethod = 5,
  flags = 0,
  stamp: number = Math.trunc(systemClock()),
  page = PAGE,
): void {
  if (modulo <= 0 || separation <= 0 || secondary < 0) throw new RangeError('bad file parameters');
  const frameSize = separation * page;
  const groups = modulo | 1;
  const head = new Uint8Array(HEADER_SIZE);
  head.set(MAGIC, 0);
  put32(head, 0x08, frameSize);
  put32(head, 0x0c, threshold(frameSize, secondary));
  put32(head, 0x10, groups);
  put32(head, 0x14, 1);
  put64(head, 0x18, stamp);
  put32(head, 0x20, hashMethod);
  put32(head, 0x24, flags);
  put64(head, 0x28, frameSize);
  const disk = new Disk(path, 'wx');
  try {
    disk.write(0, head);
    for (let number = 0; number < groups; number++) {
      const at = frameSize * (number + 1);
      disk.write(at, concat(frameHeader(0, 0, 0, 0, at, 1, stamp, 0, 0), new Uint8Array(frameSize - FRAME_HEADER)));
    }
  } finally {
    disk.close();
  }
}

/** Create a file from CREATE-FILE's `modulo,separation,secondary`. */
export function createFrom(path: string, params: string, stamp: number): void {
  const [modulo, separation, secondary, hashMethod, flags] = params.split(',').map(integer);
  create(path, modulo!, separation, secondary, hashMethod, flags, stamp);
}

export function open(path: string, writable = false, clock: Clock = systemClock): J4File {
  return new J4File(path, writable, clock);
}
