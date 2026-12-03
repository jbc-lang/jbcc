"""Executable model of the jBASE J4 (HASH4) file format, TAFC PB201214.

It follows the routines of libTAFCjbase named in the comments. J4-FORMAT.md
describes the layout. Record locks, encrypted files and the NETWORK flag
are not modelled.
"""

import io
import os
import struct
import sys
import time

MAGIC = b"JBC__HS4"
HEADER_SIZE = 0x98
FRAME_HEADER = 0x34
RECORD_HEADER = 0x10
PAGE = 0x1000
FREE_INFO = 0x30  # free head (8), free count (4), end of file (8)
CORRUPT = 2007  # 0x7d7, the status TAFC returns for a damaged group


class Corrupt(Exception):
    pass


def u32(buf, at):
    return struct.unpack_from(">I", buf, at)[0]


def u64(buf, at):
    return struct.unpack_from(">Q", buf, at)[0]


def base_hash(key, method):
    """JediBaseHashUINT: the hash of a record key for a header hash method."""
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


class Chain:
    """A base frame and its overflow frames, read as one byte string."""

    def __init__(self, base, data, overflow, seq, flags):
        self.base = base
        self.data = bytearray(data)
        self.overflow = overflow
        self.seq = seq
        self.flags = flags


class J4File:
    def __init__(self, path, writable=False, clock=time.time):
        self.f = io.open(path, "r+b" if writable else "rb")
        self.clock = clock
        head = self._read(0, HEADER_SIZE)
        if len(head) < HEADER_SIZE or head[:8] != MAGIC:
            raise Corrupt("not a J4 file")
        self.frame_size = u32(head, 0x08)
        self.secondary_size = u32(head, 0x0C)
        self.groups = u32(head, 0x10)
        self.created = u64(head, 0x18)
        self.hash_method = u32(head, 0x20)
        self.flags = u32(head, 0x24)
        self.group_offset = u64(head, 0x28)
        self.restore = head[0x54:0x94].split(b"\0")[0]
        self.payload = self.frame_size - FRAME_HEADER

    def close(self):
        self.f.close()

    def _read(self, at, size):
        self.f.seek(at)
        return self.f.read(size)

    def _write(self, at, data):
        self.f.seek(at)
        self.f.write(data)

    def _now(self):
        return int(self.clock())

    # Frame chains: JRunFileIOLinkRead, JRunFileIONewLink.

    def read_chain(self, base):
        frame = self._read(base, self.frame_size)
        if len(frame) < self.frame_size:
            raise Corrupt("short frame at %#x" % base)
        used = u32(frame, 0x30)
        following = u32(frame, 0x08)
        seq = u32(frame, 0x20)
        flags = u32(frame, 0x2C)
        data = bytearray(frame[FRAME_HEADER:])
        overflow = []
        previous, at = base, u64(frame, 0)
        for _ in range(following):
            frame = self._read(at, self.frame_size)
            if len(frame) < self.frame_size:
                raise Corrupt("short frame at %#x" % at)
            if u32(frame, 0x20) != seq or u64(frame, 0x0C) != previous:
                raise Corrupt("broken chain at %#x" % at)
            overflow.append(at)
            # The base frame counts as full. Each overflow frame adds the
            # bytes it uses.
            used += u32(frame, 0x30)
            data += frame[FRAME_HEADER : FRAME_HEADER + u32(frame, 0x30)]
            previous, at = at, u64(frame, 0)
        return Chain(base, data[:used], overflow, seq, flags)

    def write_chain(
        self, data, base=0, overflow=(), seq=0, flags=0, stamp=None
    ):
        """Write data as a chain and return its base frame offset.

        A chain that exists is rewritten in its own frames. Frames it no
        longer needs go to the free list, and frames it lacks are allocated.
        """
        if stamp is None:
            stamp = self._now()
        count, rest = divmod(len(data), self.payload)
        if rest or not data:
            count += 1
        if not base:
            base = self.allocate()
        spare = list(overflow)
        at, previous = base, 0
        for index in range(count):
            chunk = data[index * self.payload : (index + 1) * self.payload]
            following = count - 1 - index
            if not following:
                after = 0
            elif spare:
                after = spare.pop(0)
            else:
                after = self.allocate()
            head = struct.pack(
                ">QIQIQIQII",
                after,
                following,
                previous,
                index,
                base,
                seq + 1,
                stamp,
                flags | 1,
                len(chunk),
            )
            self._write(at, head + bytes(chunk))
            previous, at = at, after
        for frame in spare:
            self.release(frame)
        return base

    def delete_chain(self, base):
        """JRunFileIODeleteLink: put every frame of a chain on the free list."""
        at = base
        while at:
            after = u64(self._read(at, FRAME_HEADER), 0)
            self.release(at)
            at = after

    # Free space: jfgetovflink, JRunFileIOLinkOverflowRelease.

    def allocate(self):
        info = bytearray(self._read(FREE_INFO, 0x14))
        head = u64(info, 0)
        if head:
            info[0:8] = self._read(head, 8)
            struct.pack_into(">I", info, 8, (u32(info, 8) - 1) & 0xFFFFFFFF)
            self._write(FREE_INFO, info)
            return head
        end = u64(info, 0x0C)
        if not end:
            end = os.fstat(self.f.fileno()).st_size
        if end % self.frame_size:
            end += self.frame_size - end % self.frame_size
        struct.pack_into(">Q", info, 0x0C, end + self.frame_size)
        for part in range(0, self.frame_size, PAGE):
            self._write(end + part, bytes(PAGE))
        self._write(FREE_INFO, info)
        return end

    def release(self, at):
        info = bytearray(self._read(FREE_INFO, 0x14))
        self._write(at, info[0:8] + bytes(PAGE - 8))
        struct.pack_into(">QI", info, 0, at, (u32(info, 8) + 1) & 0xFFFFFFFF)
        self._write(FREE_INFO, info)

    def free_frames(self):
        info = self._read(FREE_INFO, 0x14)
        frames, at = [], u64(info, 0)
        while at:
            frames.append(at)
            at = u64(self._read(at, 8), 0)
        return frames

    # Groups and records: HASH4ReadGroup, HASH4FindRecord.

    def group_of(self, key):
        return base_hash(key, self.hash_method) % self.groups

    def read_group(self, number):
        return self.read_chain(self.group_offset + number * self.frame_size)

    def _write_group(self, group):
        self.write_chain(
            group.data, group.base, group.overflow, group.seq, group.flags
        )

    def parse(self, data):
        """Yield (offset, size, key, length, stamp, pointer) for each record.

        pointer is None when the record body is in the group, and the offset
        of its chain when the body is out of the group.
        """
        at = 0
        while len(data) - at > RECORD_HEADER:
            key_length = u32(data, at) & 0x0FFFFFFF
            length = u32(data, at + 4)
            stamp = u64(data, at + 8)
            key_end = at + RECORD_HEADER + key_length
            if key_end >= len(data) or data[key_end] != 0xFF:
                raise Corrupt("no key mark at %#x" % at)
            key = bytes(data[at + RECORD_HEADER : key_end])
            if length < self.secondary_size:
                size = key_length + length + 0x12
                if at + size > len(data) or data[at + size - 1] != 0xFF:
                    raise Corrupt("no record mark at %#x" % at)
                pointer = None
            else:
                size = key_length + 0x19
                pointer = u64(data, key_end + 1)
            yield at, size, key, length, stamp, pointer
            at += size

    def _find(self, group, key):
        for record in self.parse(group.data):
            if record[2] == key:
                return record
        return None

    def _body(self, group, record):
        at, _, key, length, _, pointer = record
        if pointer is None:
            start = at + RECORD_HEADER + len(key) + 1
            return bytes(group.data[start : start + length])
        return bytes(self.read_chain(pointer).data[:length])

    def read(self, key):
        """JediReadRecordHASH4. Returns None when the key is absent."""
        group = self.read_group(self.group_of(key))
        record = self._find(group, key)
        return None if record is None else self._body(group, record)

    def records(self):
        """Every (key, body) in scan order: by group, then by position."""
        for number in range(self.groups):
            group = self.read_group(number)
            for record in self.parse(group.data):
                yield record[2], self._body(group, record)

    def keys(self):
        return [key for key, _ in self.records()]

    def stat(self):
        return "frame=%d secondary=%d groups=%d hash=%d flags=%#x free=%d" % (
            self.frame_size,
            self.secondary_size,
            self.groups,
            self.hash_method,
            self.flags,
            len(self.free_frames()),
        )

    def write(self, key, body):
        """JediWriteRecordHASH4."""
        group = self.read_group(self.group_of(key))
        record = self._find(group, key)
        outside = len(body) >= self.secondary_size
        if record is None:
            at = len(group.data)
            if outside:
                tail = struct.pack(">Q", self.write_chain(body))
            else:
                tail = body + b"\xff"
            group.data += bytes(RECORD_HEADER) + key + b"\xff" + tail
        else:
            at, size, _, _, _, pointer = record
            start = at + RECORD_HEADER + len(key) + 1
            if pointer is None:
                if outside:
                    tail = struct.pack(">Q", self.write_chain(body))
                else:
                    tail = body + b"\xff"
            elif outside:
                old = self.read_chain(pointer)
                self.write_chain(
                    body, old.base, old.overflow, old.seq, old.flags
                )
                tail = struct.pack(">Q", pointer)
            else:
                self.delete_chain(pointer)
                tail = body + b"\xff"
            group.data[start : at + size] = tail
        struct.pack_into(
            ">IIQ", group.data, at, len(key), len(body), self._now()
        )
        self._write_group(group)

    def delete(self, key):
        """JediDeleteRecordHASH4. Returns False when the key is absent."""
        group = self.read_group(self.group_of(key))
        record = self._find(group, key)
        if record is None:
            # TAFC writes the group back even when it found nothing.
            self._write_group(group)
            return False
        at, size, _, _, _, pointer = record
        del group.data[at : at + size]
        self._write_group(group)
        if pointer:
            self.delete_chain(pointer)
        return True

    def clear(self):
        """JediClearFileHASH4."""
        for number in range(self.groups):
            group = self.read_group(number)
            if len(group.data) <= RECORD_HEADER:
                continue
            for record in self.parse(group.data):
                if record[5] is not None:
                    self.delete_chain(record[5])
            del group.data[:]
            self._write_group(group)


def threshold(frame_size, secondary):
    """The secondary size CREATE-FILE puts in a header: so many frames, at
    least 32 bytes. TAFC multiplies in 32 bits with a sign, so a product
    that comes out negative gives 32 too."""
    size = (frame_size * secondary) & 0xFFFFFFFF
    return 0x20 if size < 0x20 or size > 0x7FFFFFFF else size


def create(
    path,
    modulo,
    separation=1,
    secondary=2,
    hash_method=5,
    flags=0,
    stamp=None,
    page=PAGE,
):
    """JediCreateFileHASH4: the file CREATE-FILE makes for modulo,separation,secondary."""
    if modulo <= 0 or separation <= 0 or secondary < 0:
        raise ValueError("bad file parameters")
    if stamp is None:
        stamp = int(time.time())
    frame_size = separation * page
    groups = modulo | 1
    head = bytearray(HEADER_SIZE)
    head[0:8] = MAGIC
    struct.pack_into(
        ">IIIIQIIQ",
        head,
        8,
        frame_size,
        threshold(frame_size, secondary),
        groups,
        1,
        stamp,
        hash_method,
        flags,
        frame_size,
    )
    with io.open(path, "xb") as f:
        f.write(head)
        for number in range(groups):
            at = frame_size * (number + 1)
            f.seek(at)
            f.write(struct.pack(">QIQIQIQII", 0, 0, 0, 0, at, 1, stamp, 0, 0))
            f.write(bytes(frame_size - FRAME_HEADER))


HASH_BYTE = 0x23  # low byte of the hash method in the header


def create_from(path, params, stamp):
    """Create a file from CREATE-FILE's `modulo,separation,secondary`."""
    create(path, *[int(n) for n in params.split(",")], stamp=stamp)


def open(path, writable=False, clock=time.time):
    return J4File(path, writable, clock)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["j4.py"] + sys.argv[1:]))
