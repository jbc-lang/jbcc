"""Executable model of the jBASE JR (HASHR) file format, TAFC PB201214.

It follows the routines of libTAFCjbase named in the comments. JR-FORMAT.md
describes the layout. Locks, the secure-update log, encrypted files and
preallocation (MINSPLIT) are not modelled.
"""

import io
import os
import struct
import sys
import time

MAGIC = b"JBC__HSR"
PAGE = 0x1000
TABLE = 0xD8  # offset of the pointer table in the header
SLOTS = 485
FRAME_HEADER = 0x18
RECORD_HEADER = 0x0C
OUTSIDE = 0x10000  # flag in the key length field: the body is out of the group
FREE_HEAD = 0x2C
FREE_COUNT = 0x34
END_OF_FILE = 0x38
DATA, POINTERS, BODY, FREE = 0xDADA, 0xCAFE, 0xBEEF, 0xDEAD
CORRUPT = 2007


class Corrupt(Exception):
    pass


def u16(buf, at):
    return struct.unpack_from(">H", buf, at)[0]


def u32(buf, at):
    return struct.unpack_from(">I", buf, at)[0]


def u64(buf, at):
    return struct.unpack_from(">Q", buf, at)[0]


def base_hash(key, method):
    """JediBaseHashUINT, the same function J4 uses."""
    h = 0
    if method == 2:
        for c in key:
            h = ((h << 4) + c) & 0xFFFFFFFFFFFFFFFF
            top = h & 0xF0000000
            if top:
                h ^= top
                h ^= top >> 24
        return h & 0x7FFFFFFF
    if method == 3:
        for c in key:
            h = (h * 10 + c) & 0xFFFFFFFFFFFFFFFF
        return h & 0xFFFFFFFF
    if method == 4:
        for c in key:
            h = (h * 10 + c) & 0x7FFFFFFF
        return h
    if method in (5, 6):
        if not key:
            return 0x14A24A5 if method == 5 else 0x11C9DC5
        h = 0x14A24A5 if method == 5 else 0x811C9DC5
        for c in key:
            h = ((c ^ h) * 0x1000193) & 0xFFFFFFFFFFFFFFFF
        return h & 0x7FFFFFFF
    for c in key:
        h = ((h << 4) + c) & 0xFFFFFFFFFFFFFFFF
    return h & 0x7FFFFFFF


def rehash(h, level, moduli):
    """HASHRRehash: the child index in a pointer frame of a given level."""
    mask = 0xF0CC55AA
    if level:
        mask = ((mask << level) | (mask >> (32 - level))) & 0xFFFFFFFF
    return ((mask ^ h) & 0x7FFFFFFF) % moduli[min(level, len(moduli) - 1)]


class Group:
    """Where a group is, and its records as one byte string."""

    def __init__(self, parent, frame, index, level, data=()):
        self.parent = parent  # file offset of the pointer to the frame
        self.frame = frame  # offset of the data frame, or 0
        self.index = index
        self.level = level
        self.data = bytearray(data)


class JRFile:
    def __init__(self, path, writable=False, clock=time.time):
        self.f = io.open(path, "r+b" if writable else "rb")
        self.clock = clock
        head = self._read(0, PAGE)
        if len(head) < PAGE or head[:8] != MAGIC:
            raise Corrupt("not a JR file")
        self.frame_size = u32(head, 0x08)
        self.threshold = u32(head, 0x0C)
        self.revision = u32(head, 0x14)
        if self.revision > 2:
            raise Corrupt("unknown revision %d" % self.revision)
        self.created = u32(head, 0x18)
        self.hash_method = u32(head, 0x1C)
        self.flags = u32(head, 0x20)
        internal = [
            u32(head, 0x10) & 0xFFFF,
            u32(head, 0x40) & 0xFFFF,
            u32(head, 0xC4) & 0xFFFF,
        ]
        if not internal[0]:
            raise Corrupt("no internal modulo")
        self.internal = internal[
            : 1 if not internal[1] else 2 if not internal[2] else 3
        ]
        self.external = []
        for n in range(32):
            modulo = u16(head, 0x84 + 2 * n)
            if not modulo:
                break
            self.external.append(modulo)
        if not self.external:
            raise Corrupt("no external modulo")
        self.min_split = u32(head, 0xC8) & 0xFFFF
        self.deallocate = u32(head, 0xCC)
        self.payload = self.frame_size - FRAME_HEADER
        # TAFC keeps one frame buffer per open file. Out-of-group frames
        # are built in it without clearing it, so its history is visible
        # in the file.
        self.work = bytearray(self.frame_size)

    def close(self):
        self.f.close()

    def _read(self, at, size):
        self.f.seek(at)
        return self.f.read(size)

    def _write(self, at, data):
        self.f.seek(at)
        self.f.write(data)

    def _read_work(self, at):
        if at <= 0 or at % self.frame_size:
            raise Corrupt("bad frame offset %#x" % at)
        frame = self._read(at, self.frame_size)
        if len(frame) < self.frame_size:
            raise Corrupt("short frame at %#x" % at)
        self.work[:] = frame

    def _write_work(self, at):
        self._write(at, self.work)

    def _now(self):
        return int(self.clock()) & 0xFFFFFFFF

    def hashes(self, key):
        """HASHRHashUINT: the hash for even levels and the one for odd levels."""
        first = base_hash(key, self.hash_method)
        return first, base_hash(key, 6) if self.revision > 1 else first

    # Free space: HASHRAllocateOVF, HASHRReleaseOVF.

    def allocate(self, count):
        head = start = u64(self._read(FREE_HEAD, 8), 0)
        free = u32(self._read(FREE_COUNT, 4), 0)
        frames = []
        for _ in range(count):
            if head:
                frame = self._read(head, FRAME_HEADER)
                if head % self.frame_size or u16(frame, 0) != FREE:
                    raise Corrupt("bad free frame %#x" % head)
                frames.append(head)
                head = u64(frame, 0x10)
                free -= 1
            else:
                end = os.fstat(self.f.fileno()).st_size
                self._write(end, bytes(self.frame_size))
                frames.append(end)
                self._write(
                    END_OF_FILE, struct.pack(">Q", end + self.frame_size)
                )
                free = 0
        if start:
            self._write(FREE_COUNT, struct.pack(">I", free & 0xFFFFFFFF))
            self._write(FREE_HEAD, struct.pack(">Q", head))
        return frames

    def release(self, at):
        """Free a frame. For the first frame of a body chain, free the chain."""
        head = u64(self._read(FREE_HEAD, 8), 0)
        free = u32(self._read(FREE_COUNT, 4), 0)
        while at:
            if at % self.frame_size or at <= 0xFFF:
                raise Corrupt("bad frame to release %#x" % at)
            self._read_work(at)
            kind, after = u16(self.work, 0), u64(self.work, 0x10)
            self.work[:] = bytes(self.frame_size)
            struct.pack_into(">H", self.work, 0, FREE)
            struct.pack_into(">Q", self.work, 0x10, head)
            self._write_work(at)
            if kind not in (DATA, POINTERS, BODY):
                raise Corrupt("unknown frame to release %#x" % at)
            head, free = at, free + 1
            at = after if kind == BODY else 0
        self._write(FREE_COUNT, struct.pack(">I", free & 0xFFFFFFFF))
        self._write(FREE_HEAD, struct.pack(">Q", head))

    def free_frames(self):
        frames, at = [], u64(self._read(FREE_HEAD, 8), 0)
        while at:
            frames.append(at)
            at = u64(self._read(at + 0x10, 8), 0)
        return frames

    # Finding a group: HASHRFindRecord.

    def _slot(self, slot):
        return u64(self._read(TABLE + 8 * slot, 8), 0)

    def find_group(self, key):
        hashes = self.hashes(key)
        levels = len(self.internal)
        base = path = 0
        width = 1
        level = 0
        while True:
            index = hashes[level & 1] % self.internal[level]
            path = path * self.internal[level] + index
            slot = base + path
            pointer = self._slot(slot)
            if not 0 < pointer <= 0xFFF:
                break
            if level >= levels - 1:
                raise Corrupt("internal reference where external expected")
            width *= self.internal[level]
            base += width
            level += 1
        parent = TABLE + 8 * slot
        if level >= levels - 1:
            level = 0
        while pointer:
            self._read_work(pointer)
            kind = u16(self.work, 0)
            if kind not in (DATA, POINTERS):
                raise Corrupt(
                    "unknown frame type %#06x at %#x" % (kind, pointer)
                )
            if (
                u64(self.work, 8) != parent
                or u16(self.work, 4) != index
                or u16(self.work, 6) != level
            ):
                raise Corrupt("bad frame header at %#x" % pointer)
            if kind == DATA:
                used = u16(self.work, 2)
                return Group(
                    parent,
                    pointer,
                    index,
                    level,
                    self.work[FRAME_HEADER : FRAME_HEADER + used],
                )
            index = rehash(hashes[level & 1], level, self.external)
            parent = pointer + FRAME_HEADER + 8 * index
            pointer = u64(self.work, FRAME_HEADER + 8 * index)
            level += 1
        return Group(parent, 0, index, level)

    def parse(self, data, where=0):
        """Yield (offset, size, key, length, stamp, pointer) for each record."""
        at = 0
        while len(data) - at > RECORD_HEADER:
            field = u32(data, at)
            key_length = field & 0xFFFF
            length = u32(data, at + 4)
            stamp = u32(data, at + 8)
            key_end = at + RECORD_HEADER + key_length
            if key_end >= len(data) or data[key_end] != 0xFF:
                raise Corrupt("short group at %#x" % where)
            key = bytes(data[at + RECORD_HEADER : key_end])
            if field & OUTSIDE:
                size = key_length + 0x15
                if at + size > len(data):
                    raise Corrupt("group format error at %#x" % where)
                pointer = u64(data, key_end + 1)
            else:
                size = key_length + length + 0x0E
                if at + size > len(data) or data[at + size - 1] != 0xFF:
                    raise Corrupt("group format error at %#x" % where)
                pointer = None
            yield at, size, key, length, stamp, pointer
            at += size

    def _find(self, group, key):
        for record in self.parse(group.data, group.frame):
            if record[2] == key:
                return record
        return None

    # Record bodies out of the group: HASHRReadLinkChain.

    def read_body(self, pointer, length):
        out = bytearray()
        previous, index = 0, 0
        while pointer and len(out) < length:
            self._read_work(pointer)
            if (
                u16(self.work, 0) != BODY
                or u64(self.work, 8) != previous
                or u16(self.work, 6) != index
            ):
                raise Corrupt("bad body frame %#x" % pointer)
            out += self.work[FRAME_HEADER:]
            previous, pointer, index = pointer, u64(self.work, 0x10), index + 1
        if len(out) < length:
            raise Corrupt("short body chain")
        return bytes(out[:length])

    def _write_body(self, body):
        count = -(-len(body) // self.payload)
        frames = self.allocate(count)
        for index, frame in enumerate(frames):
            chunk = body[index * self.payload : (index + 1) * self.payload]
            struct.pack_into(">H", self.work, 0, BODY)
            struct.pack_into(">HH", self.work, 4, count - 1 - index, index)
            struct.pack_into(
                ">Q", self.work, 8, frames[index - 1] if index else 0
            )
            struct.pack_into(
                ">Q",
                self.work,
                0x10,
                frames[index + 1] if index + 1 < count else 0,
            )
            self.work[FRAME_HEADER : FRAME_HEADER + len(chunk)] = chunk
            self._write_work(frame)
        return frames[0] if frames else 0

    def _body(self, group, record):
        at, _, key, length, _, pointer = record
        if pointer is None:
            start = at + RECORD_HEADER + len(key) + 1
            return bytes(group.data[start : start + length])
        return self.read_body(pointer, length)

    def read(self, key):
        """JediReadRecordHASHR. Returns None when the key is absent."""
        group = self.find_group(key)
        record = self._find(group, key)
        return None if record is None else self._body(group, record)

    # Writing a group: HASHRWriteGrp.

    def _child_table(self, slot):
        """The header slot where the children of an internal slot start, or 0."""
        mods = self.internal
        if len(mods) == 1:
            return 0
        if slot < mods[0]:
            return mods[1] * slot + mods[0]
        end = (mods[1] + 1) * mods[0]
        if slot < end and len(mods) == 3:
            return end + mods[2] * (slot - mods[0])
        return 0

    def _frame(self, kind, used, group, pointers=(), data=()):
        self.work[:] = bytes(self.frame_size)
        struct.pack_into(
            ">HHHHQQ",
            self.work,
            0,
            kind,
            used,
            group.index & 0xFFFF,
            group.level & 0xFFFF,
            group.parent,
            0,
        )
        payload = pointers or data
        self.work[FRAME_HEADER : FRAME_HEADER + len(payload)] = payload
        self._write_work(group.frame)

    def write_group(self, group, top):
        data = group.data
        if 0 < len(data) < RECORD_HEADER:
            raise Corrupt("invalid data passed to write group")
        original = group.frame
        if not group.frame:
            group.frame = self.allocate(1)[0]
        table = 0
        if len(data) <= self.payload:
            self._frame(DATA, len(data), group, data=data)
        else:
            level = group.level
            if group.parent <= 0xFFF:
                child = self._child_table((group.parent - TABLE) // 8)
                if child:
                    table = TABLE + 8 * child
                    level += 1
            if table:
                modulo = self.internal[level]
            else:
                modulo = self.external[min(level, len(self.external) - 1)]
            parity = level & 1
            if group.parent <= 0xFFF and level >= len(self.internal) - 1:
                level = 0
            parts = [bytearray() for _ in range(modulo)]
            for at, size, key, _, _, _ in self.parse(data, group.frame):
                h = self.hashes(key)[parity]
                index = h % modulo if table else rehash(h, level, self.external)
                parts[index] += data[at : at + size]
            if not table:
                level += 1
            pointers = bytearray(8 * modulo)
            used = 0
            for index, part in enumerate(parts):
                if not part:
                    continue
                used += 1
                where = (table or group.frame + FRAME_HEADER) + 8 * index
                child = Group(where, 0, index, level, part)
                self.write_group(child, False)
                struct.pack_into(">Q", pointers, 8 * index, child.frame)
            if table:
                self._write(table, pointers)
                group.frame = table
            else:
                self._frame(POINTERS, used, group, pointers=pointers)
        if not top or group.frame == original:
            return
        if group.parent <= 0xFFF:
            self._write(group.parent, struct.pack(">Q", group.frame))
            if table:
                self.release(original)
        else:
            base = group.parent & ~0xFFF
            self._read_work(base)
            struct.pack_into(
                ">H", self.work, 2, (u16(self.work, 2) + 1) & 0xFFFF
            )
            struct.pack_into(">Q", self.work, group.parent - base, group.frame)
            self._write_work(base)

    def write(self, key, body):
        """JediWriteRecordHASHR."""
        if len(key) > 0xFFFF:
            raise ValueError("key too long")
        pointer = 0
        if len(body) >= self.threshold:
            pointer = self._write_body(body)
        group = self.find_group(key)
        record = self._find(group, key)
        old = 0
        if record is not None:
            at, size, _, _, _, old = record
            del group.data[at : at + size]
        field = len(key) | (OUTSIDE if pointer else 0)
        group.data += (
            struct.pack(">III", field, len(body), self._now()) + key + b"\xff"
        )
        group.data += struct.pack(">Q", pointer) if pointer else body + b"\xff"
        self.write_group(group, True)
        if old:
            self.release(old)

    def delete(self, key):
        """JediDeleteRecordHASHR. Returns False when the key is absent."""
        group = self.find_group(key)
        record = self._find(group, key)
        if record is None:
            return False
        at, size, _, _, _, pointer = record
        del group.data[at : at + size]
        if (
            group.parent > 0xFFF
            and not group.data
            and group.level >= self.min_split
        ):
            self.deallocate_frame(group.frame)
        else:
            self.write_group(group, False)
        if pointer:
            self.release(pointer)
        return True

    def deallocate_frame(self, at):
        """HASHRDeallocateFrame, for the frame that is in the frame buffer.

        Returns the number of frames given to the free list. A file made
        without DEALLOCATE keeps the frame: it becomes an empty data frame,
        and the bytes after its header stay as they were.
        """
        kind, index, level, parent = (
            u16(self.work, 0),
            u16(self.work, 4),
            u16(self.work, 6),
            u64(self.work, 8),
        )
        lowest = self.min_split - 1 if self.min_split else 0
        if lowest > level:
            raise Corrupt("deallocating below split level")
        if kind not in (DATA, POINTERS, BODY):
            raise Corrupt("illegal frame type for deallocation at %#x" % at)
        wanted = {
            DATA: self.deallocate & 1,
            POINTERS: self.deallocate & 2,
            BODY: 1,
        }[kind]
        base = parent & ~0xFFF
        if not wanted or lowest == level or not base:
            struct.pack_into(">HH", self.work, 0, DATA, 0)
            self._write_work(at)
            return 0
        self._read_work(base)
        where = FRAME_HEADER + 8 * index
        if (
            where != parent - base
            or u64(self.work, where) != at
            or u16(self.work, 6) + 1 != level
        ):
            raise Corrupt("parent pointer mismatch at %#x" % at)
        left = (u16(self.work, 2) - 1) & 0xFFFF
        freed = 1
        if not left and self.deallocate & 2:
            freed += max(self.deallocate_frame(base), 0)
        else:
            struct.pack_into(">H", self.work, 2, left)
            struct.pack_into(">Q", self.work, where, 0)
            self._write_work(base)
        self.release(at)
        return freed

    def clear(self):
        """JediClearFileHASHR."""
        for group in list(self.groups()):
            records = list(self.parse(group.data, group.frame))
            if not records:
                continue
            self._read_work(group.frame)
            self.deallocate_frame(group.frame)
            for record in records:
                if record[5]:
                    self.release(record[5])

    # Scanning: HASHRScanfileRead.

    def groups(self):
        """Every data frame in scan order, as Group objects."""
        levels = len(self.internal)

        def frames(pointer, parent, index, level):
            if not pointer:
                return
            self._read_work(pointer)
            kind = u16(self.work, 0)
            if kind == DATA:
                used = u16(self.work, 2)
                yield Group(
                    parent,
                    pointer,
                    index,
                    level,
                    self.work[FRAME_HEADER : FRAME_HEADER + used],
                )
            elif kind == POINTERS:
                modulo = self.external[min(level, len(self.external) - 1)]
                children = [
                    u64(self.work, FRAME_HEADER + 8 * n) for n in range(modulo)
                ]
                for n, child in enumerate(children):
                    yield from frames(
                        child, pointer + FRAME_HEADER + 8 * n, n, level + 1
                    )
            else:
                raise Corrupt("invalid frame type in scan at %#x" % pointer)

        def slots(start, level):
            for index in range(self.internal[level]):
                slot = start + index
                pointer = self._slot(slot)
                if 0 < pointer <= 0xFFF:
                    yield from slots((pointer - TABLE) // 8, level + 1)
                else:
                    yield from frames(
                        pointer,
                        TABLE + 8 * slot,
                        index,
                        0 if level >= levels - 1 else level,
                    )

        yield from slots(0, 0)

    def records(self):
        for group in list(self.groups()):
            for record in self.parse(group.data, group.frame):
                yield record[2], self._body(group, record)

    def keys(self):
        return [key for key, _ in self.records()]

    def stat(self):
        return (
            "frame=%d threshold=%d internal=%s external=%s hash=%d flags=%#x free=%d"
            % (
                self.frame_size,
                self.threshold,
                self.internal,
                self.external,
                self.hash_method,
                self.flags,
                len(self.free_frames()),
            )
        )


def create(
    path,
    internal=(3, 7, 19),
    external=(31,),
    threshold=None,
    hash_method=5,
    deallocate=0,
    stamp=None,
    frame_size=PAGE,
):
    """JediCreateFileHASHR without preallocation: a header and nothing else."""
    if stamp is None:
        stamp = int(time.time())
    if threshold is None:
        threshold = frame_size // 2
    mods = list(internal) + [0, 0]
    head = bytearray(PAGE)
    head[0:8] = MAGIC
    struct.pack_into(
        ">IIIIIII",
        head,
        8,
        frame_size,
        max(threshold, 0x20),
        mods[0],
        2,
        stamp & 0xFFFFFFFF,
        hash_method,
        0x240,
    )
    struct.pack_into(
        ">QQIQI", head, 0x24, frame_size, 0, 0, frame_size, mods[1]
    )
    for n, modulo in enumerate(external):
        struct.pack_into(">H", head, 0x84 + 2 * n, modulo)
    struct.pack_into(">III", head, 0xC4, mods[2], 0, deallocate)
    with io.open(path, "xb") as f:
        f.write(head)


HASH_BYTE = 0x1F  # low byte of the hash method in the header


def create_from(path, params, stamp):
    """Create a file from CREATE-FILE qualifiers joined by `;`, or `-` for none."""
    options = {}
    for word in params.split(";"):
        if "=" in word:
            name, value = word.split("=")
            options[name] = value
    create(
        path,
        internal=[int(n) for n in options.get("INTMODS", "3,7,19").split(",")],
        external=[int(n) for n in options.get("EXTMODS", "31").split(",")],
        threshold=int(options["SECSIZE"]) if "SECSIZE" in options else None,
        deallocate={"D": 1, "P": 3}[options["DEALLOCATE"][0]]
        if "DEALLOCATE" in options
        else 0,
        stamp=stamp,
    )


def open(path, writable=False, clock=time.time):
    return JRFile(path, writable, clock)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["jr.py"] + sys.argv[1:]))
