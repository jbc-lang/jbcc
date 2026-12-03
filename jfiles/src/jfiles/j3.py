"""Read-only model of the jBASE J3 (HASH3) and JP (HASHP) file formats.

The two formats have one structure. JP stores file offsets in 8 bytes
where J3 uses 4, so its headers are longer. See J3-JP-FORMAT.md.
Writing is not modelled.
"""

import io
import sys

from .j4 import Corrupt, base_hash

BASE, OVERFLOW, DATA, FREE = 1, 2, 3, 4  # frame types
OUTSIDE = 0x10000  # flag in the key length field: the body is out of the group
RECORD_HEADER = 0x0C


class Layout:
    """Where things are for one of the two formats."""

    def __init__(self, name, magic, pointer):
        self.name = name
        self.magic = magic
        self.pointer = pointer  # size of a file offset
        self.header_size = 0x78 if pointer == 4 else 0x84
        self.free_head = 0x24 + pointer
        self.free_count = 0x24 + 2 * pointer
        self.end_of_file = 0x28 + 2 * pointer
        self.back = pointer
        self.kind = 2 * pointer
        self.used = 2 * pointer + 4
        self.seq = 2 * pointer + 8
        self.stamp = 2 * pointer + 12
        self.outside = 2 * pointer + 16
        self.base_header = 2 * pointer + 20
        self.overflow_header = 2 * pointer + 12
        self.data_header = 2 * pointer + 4


J3 = Layout("J3", b"JBC__HS3", 4)
JP = Layout("JP", b"JBC__HSP", 8)


def uint(buf, at, size=4):
    return int.from_bytes(buf[at : at + size], "big")


class Group:
    def __init__(self, base, data, frames, seq, stamp, outside):
        self.base = base
        self.data = data
        self.frames = frames  # the overflow frames
        self.seq = seq
        self.stamp = stamp
        self.outside = (
            outside  # how many records have their body out of the group
        )


class File:
    def __init__(self, path, layout):
        self.layout = layout
        self.f = io.open(path, "rb")
        head = self._read(0, layout.header_size)
        if len(head) < layout.header_size or head[:8] != layout.magic:
            raise Corrupt("not a %s file" % layout.name)
        self.frame_size = uint(head, 0x08)
        self.secondary_size = uint(head, 0x0C)
        self.groups = uint(head, 0x10)
        self.version = uint(head, 0x14)
        self.created = uint(head, 0x18)
        self.hash_method = uint(head, 0x1C)
        self.flags = uint(head, 0x20)
        self.group_offset = uint(head, 0x24, layout.pointer)
        self.free_head = uint(head, layout.free_head, layout.pointer)
        self.free_count = uint(head, layout.free_count)
        self.end_of_file = uint(head, layout.end_of_file, layout.pointer)
        if self.frame_size <= layout.base_header or not self.groups:
            raise Corrupt("bad header")

    def close(self):
        self.f.close()

    def _read(self, at, size):
        self.f.seek(at)
        return self.f.read(size)

    def _frame(self, at):
        if at <= 0 or at % self.frame_size:
            raise Corrupt("bad frame offset %#x" % at)
        frame = self._read(at, self.frame_size)
        if len(frame) < self.frame_size:
            raise Corrupt("short frame at %#x" % at)
        return frame

    # Groups: JediHASH3ReadGroup, JediHASHPReadGroup.

    def group_of(self, key):
        return base_hash(key, self.hash_method) % self.groups

    def read_group(self, number):
        layout = self.layout
        base = self.group_offset + number * self.frame_size
        frame = self._frame(base)
        following = uint(frame, 0, layout.pointer)
        # JP keeps a second number in the high half of this field.
        used = uint(frame, layout.used) & 0xFFFF
        if (
            uint(frame, layout.back, layout.pointer)
            or uint(frame, layout.kind) != BASE
            or (following and used != self.frame_size)
            or not layout.base_header <= used <= self.frame_size
        ):
            raise Corrupt("bad group frame at %#x" % base)
        seq = uint(frame, layout.seq)
        group = Group(
            base,
            bytearray(frame[layout.base_header : used]),
            [],
            seq,
            uint(frame, layout.stamp),
            0,
        )
        group.outside = uint(frame, layout.outside)
        previous, at = base, following
        while at:
            frame = self._frame(at)
            used = uint(frame, layout.used)
            if (
                uint(frame, layout.back, layout.pointer) != previous
                or uint(frame, layout.kind) != OVERFLOW
                or uint(frame, layout.seq) != seq
                or not layout.overflow_header <= used <= self.frame_size
                or len(group.frames) > self.end_of_file // self.frame_size
            ):
                raise Corrupt("broken chain at %#x" % at)
            group.frames.append(at)
            group.data += frame[layout.overflow_header : used]
            previous, at = at, uint(frame, 0, layout.pointer)
        return group

    def parse(self, data):
        """Yield (offset, size, key, length, stamp, pointer) for each record."""
        at = 0
        while len(data) - at > RECORD_HEADER:
            field = uint(data, at)
            key_length = field & 0xFFFF
            length = uint(data, at + 4)
            stamp = uint(data, at + 8)
            key_end = at + RECORD_HEADER + key_length
            if key_end >= len(data) or data[key_end] != 0xFF:
                raise Corrupt("no key mark at %#x" % at)
            key = bytes(data[at + RECORD_HEADER : key_end])
            if field & OUTSIDE:
                size = RECORD_HEADER + key_length + 1 + self.layout.pointer
                if at + size > len(data):
                    raise Corrupt("short record at %#x" % at)
                pointer = uint(data, key_end + 1, self.layout.pointer)
            else:
                size = RECORD_HEADER + key_length + length + 2
                if at + size > len(data) or data[at + size - 1] != 0xFF:
                    raise Corrupt("no record mark at %#x" % at)
                pointer = None
            yield at, size, key, length, stamp, pointer
            at += size

    def read_body(self, pointer, length):
        """A record body kept out of its group: a chain of data frames."""
        layout = self.layout
        out = bytearray()
        previous = 0
        while pointer and len(out) < length:
            frame = self._frame(pointer)
            if (
                uint(frame, layout.kind) != DATA
                or uint(frame, layout.back, layout.pointer) != previous
            ):
                raise Corrupt("bad data frame at %#x" % pointer)
            out += frame[layout.data_header :]
            previous, pointer = pointer, uint(frame, 0, layout.pointer)
        if len(out) < length:
            raise Corrupt("short data chain")
        return bytes(out[:length])

    def _body(self, group, record):
        at, _, key, length, _, pointer = record
        if pointer is None:
            start = at + RECORD_HEADER + len(key) + 1
            return bytes(group.data[start : start + length])
        return self.read_body(pointer, length)

    def read(self, key):
        """Returns None when the key is absent."""
        group = self.read_group(self.group_of(key))
        for record in self.parse(group.data):
            if record[2] == key:
                return self._body(group, record)
        return None

    def records(self):
        """Every (key, body) in scan order: by group, then by position."""
        for number in range(self.groups):
            group = self.read_group(number)
            for record in self.parse(group.data):
                yield record[2], self._body(group, record)

    def keys(self):
        return [key for key, _ in self.records()]

    def free_frames(self):
        layout = self.layout
        out = []
        at = self.free_head
        while at and len(out) <= self.free_count:
            out.append(at)
            frame = self._frame(at)
            if uint(frame, layout.kind) != FREE:
                raise Corrupt("bad free frame at %#x" % at)
            at = uint(frame, 0, layout.pointer)
        return out

    def stat(self):
        return "frame=%d secondary=%d groups=%d hash=%d flags=%#x free=%d" % (
            self.frame_size,
            self.secondary_size,
            self.groups,
            self.hash_method,
            self.flags,
            len(self.free_frames()),
        )


def open(path, writable=False, clock=None):
    if writable:
        raise NotImplementedError("writing J3 files is not modelled")
    return File(path, J3)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["j3.py"] + sys.argv[1:]))
