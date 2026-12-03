"""Executable model of the jBASE J3 (HASH3) and JP (HASHP) file formats.

The two formats have one structure. JP stores file offsets in 8 bytes
where J3 uses 4, so its headers are longer. It follows the routines of
libTAFCjbase named in the comments. See J3-JP-FORMAT.md. Record locks,
encrypted files and the NETWORK flag are not modelled.
"""

import io
import os
import sys
import time

from .j4 import Corrupt, base_hash, threshold

BASE, OVERFLOW, DATA, FREE = 1, 2, 3, 4  # frame types
OUTSIDE = 0x10000  # flag in the key length field: the body is out of the group
RECORD_HEADER = 0x0C


class Layout:
    """Where things are for one of the two formats."""

    def __init__(self, name, magic, pointer, block, version, flags):
        self.name = name
        self.magic = magic
        self.pointer = pointer  # size of a file offset
        self.block = block  # frame size for separation 1
        self.version = version
        self.flags = flags  # the header flags CREATE-FILE gives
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


J3 = Layout("J3", b"JBC__HS3", 4, 1024, 1, 0x20)
JP = Layout("JP", b"JBC__HSP", 8, 4096, 3, 0x40)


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
    def __init__(self, path, layout, writable=False, clock=time.time):
        self.layout = layout
        self.f = io.open(path, "r+b" if writable else "rb")
        self.clock = clock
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
        # TAFC keeps one frame buffer per open file. It reads every frame
        # into it and builds every frame in it without clearing it, so its
        # history shows in the unused bytes of overflow and body frames.
        self.work = bytearray(self.frame_size)

    def close(self):
        self.f.close()

    def _read(self, at, size):
        self.f.seek(at)
        return self.f.read(size)

    def _write(self, at, data):
        self.f.seek(at)
        self.f.write(data)

    def _now(self):
        return int(self.clock()) & 0xFFFFFFFF

    def _frame(self, at):
        """HASH3ReadWorkFrame: a frame, read into the frame buffer."""
        if at <= 0 or at % self.frame_size:
            raise Corrupt("bad frame offset %#x" % at)
        frame = self._read(at, self.frame_size)
        if len(frame) < self.frame_size:
            raise Corrupt("short frame at %#x" % at)
        self.work[:] = frame
        return frame

    def _put(self, at, value, size=4):
        self.work[at : at + size] = value.to_bytes(size, "big")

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
                or len(group.frames)
                > os.fstat(self.f.fileno()).st_size // self.frame_size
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
        at = uint(
            self._read(layout.free_head, layout.pointer), 0, layout.pointer
        )
        count = uint(self._read(layout.free_count, 4), 0)
        while at and len(out) <= count:
            out.append(at)
            frame = self._read(at, layout.data_header)
            if uint(frame, layout.kind) != FREE:
                raise Corrupt("bad free frame at %#x" % at)
            at = uint(frame, 0, layout.pointer)
        return out

    # Free space: HASH3AllocateOVF, HASH3ReleaseOVF.

    def _valid(self, at):
        return (
            at > 0
            and not at % self.frame_size
            and at >= self.group_offset + self.groups * self.frame_size
        )

    def allocate(self, count):
        """Frames from the free list, or new ones at the end of the file."""
        layout = self.layout
        head = uint(
            self._read(layout.free_head, layout.pointer), 0, layout.pointer
        )
        free = uint(self._read(layout.free_count, 4), 0)
        frames = []
        for _ in range(count):
            if head:
                if not self._valid(head):
                    raise Corrupt("bad free frame %#x" % head)
                frame = self._read(head, layout.data_header)
                if uint(frame, layout.kind) != FREE:
                    raise Corrupt("bad free frame %#x" % head)
                frames.append(head)
                free -= 1
                head = uint(frame, 0, layout.pointer)
            else:
                end = os.fstat(self.f.fileno()).st_size
                self._write(end, bytes(self.frame_size))
                frames.append(end)
                self._write(
                    layout.end_of_file,
                    (end + self.frame_size).to_bytes(layout.pointer, "big"),
                )
                free = 0
        self._write(layout.free_count, (free & 0xFFFFFFFF).to_bytes(4, "big"))
        self._write(layout.free_head, head.to_bytes(layout.pointer, "big"))
        return frames

    def release(self, at):
        """Free a frame and the frames linked after it. Only the frame
        headers are rewritten. The last frame of the chain becomes the head."""
        layout = self.layout
        head = uint(
            self._read(layout.free_head, layout.pointer), 0, layout.pointer
        )
        free = uint(self._read(layout.free_count, 4), 0)
        while at:
            if not self._valid(at):
                raise Corrupt("bad frame to release %#x" % at)
            after = uint(self._read(at, layout.data_header), 0, layout.pointer)
            self._write(
                at,
                head.to_bytes(layout.pointer, "big")
                + bytes(layout.pointer)
                + FREE.to_bytes(4, "big"),
            )
            free += 1
            head, at = at, after
        self._write(layout.free_count, (free & 0xFFFFFFFF).to_bytes(4, "big"))
        self._write(layout.free_head, head.to_bytes(layout.pointer, "big"))

    # Writing: HASH3WriteGroup, HASH3WriteNewData.

    def _write_overflow(self, data, frames, group):
        layout = self.layout
        payload = self.frame_size - layout.overflow_header
        for index, frame in enumerate(frames):
            chunk = data[index * payload : (index + 1) * payload]
            self._put(
                0,
                frames[index + 1] if index + 1 < len(frames) else 0,
                layout.pointer,
            )
            self._put(
                layout.back,
                frames[index - 1] if index else group.base,
                layout.pointer,
            )
            self._put(layout.kind, OVERFLOW)
            self._put(layout.used, len(chunk) + layout.overflow_header)
            self._put(layout.seq, group.seq)
            self.work[
                layout.overflow_header : layout.overflow_header + len(chunk)
            ] = chunk
            self._write(frame, self.work)
        return frames[0]

    def write_group(self, group):
        layout = self.layout
        data = group.data
        payload = self.frame_size - layout.base_header
        rest = self.frame_size - layout.overflow_header
        needed = (
            1 if len(data) <= payload else 1 - (-(len(data) - payload) // rest)
        )
        have = 1 + len(group.frames)
        group.seq = (group.seq + 1) & 0xFFFFFFFF
        first = 0
        if needed == 1:
            if have > 1:
                self.release(group.frames[0])
        else:
            frames = group.frames
            if needed < have:
                self.release(frames[needed - 1])
                frames = frames[: needed - 1]
            elif needed > have:
                frames = frames + self.allocate(needed - have)
            first = self._write_overflow(data[payload:], frames, group)
        used = min(len(data) + layout.base_header, self.frame_size)
        self._put(0, first, layout.pointer)
        self._put(layout.back, 0, layout.pointer)
        self._put(layout.kind, BASE)
        # JP: the high half is a hint for the reader, how many frames of
        # memory the group needs. 0 for a group shorter than a frame.
        hint = len(data) // self.frame_size
        self._put(
            layout.used,
            used | ((hint + 1) << 16 if hint and layout.pointer == 8 else 0),
        )
        self._put(layout.seq, group.seq)
        self._put(layout.stamp, self._now())
        self._put(layout.outside, group.outside & 0xFFFFFFFF)
        self.work[layout.base_header : used] = data[: used - layout.base_header]
        self._write(group.base, self.work[:used])

    def _find(self, group, key):
        for record in self.parse(group.data):
            if record[2] == key:
                return record
        return None

    def write(self, key, body):
        """JediWriteRecordHASH3. A rewritten record moves to the end of its group."""
        layout = self.layout
        if len(key) > 0xFFFF:
            raise ValueError("key too long")
        pointer = 0
        if len(body) >= self.secondary_size:
            payload = self.frame_size - layout.data_header
            frames = self.allocate(-(-len(body) // payload))
            for index, frame in enumerate(frames):
                chunk = body[index * payload : (index + 1) * payload]
                self._put(
                    0,
                    frames[index + 1] if index + 1 < len(frames) else 0,
                    layout.pointer,
                )
                self._put(
                    layout.back,
                    frames[index - 1] if index else 0,
                    layout.pointer,
                )
                self._put(layout.kind, DATA)
                self.work[
                    layout.data_header : layout.data_header + len(chunk)
                ] = chunk
                self._write(frame, self.work)
            pointer = frames[0] if frames else 0
        group = self.read_group(self.group_of(key))
        record = self._find(group, key)
        old = None
        if record is not None:
            at, size, _, _, _, old = record
            del group.data[at : at + size]
        field = len(key) | (OUTSIDE if pointer else 0)
        group.data += (
            field.to_bytes(4, "big")
            + len(body).to_bytes(4, "big")
            + self._now().to_bytes(4, "big")
        )
        group.data += key + b"\xff"
        group.data += (
            pointer.to_bytes(layout.pointer, "big")
            if pointer
            else body + b"\xff"
        )
        if pointer:
            group.outside += 1
        if old:
            group.outside -= 1
        self.write_group(group)
        if old:
            self.release(old)

    def delete(self, key):
        """JediDeleteRecordHASH3. Deleting a key that is not there writes nothing."""
        group = self.read_group(self.group_of(key))
        record = self._find(group, key)
        if record is None:
            return False
        at, size, _, _, _, pointer = record
        del group.data[at : at + size]
        if pointer is not None:
            group.outside -= 1
        self.write_group(group)
        if pointer:
            self.release(pointer)
        return True

    def clear(self):
        """JediClearFileHASH3."""
        for number in range(self.groups):
            group = self.read_group(number)
            if len(group.data) <= RECORD_HEADER:
                continue
            pointers = [
                record[5]
                for record in self.parse(group.data)
                if record[5] is not None
            ]
            group.outside = 0
            del group.data[:]
            self.write_group(group)
            for pointer in pointers:
                self.release(pointer)

    def stat(self):
        return "frame=%d secondary=%d groups=%d hash=%d flags=%#x free=%d" % (
            self.frame_size,
            self.secondary_size,
            self.groups,
            self.hash_method,
            self.flags,
            len(self.free_frames()),
        )


def create(
    path, layout, modulo, separation=1, secondary=2, hash_method=5, stamp=None
):
    """JediCreateHASH3: the file CREATE-FILE makes for modulo,separation,secondary."""
    if modulo <= 0 or separation <= 0 or secondary < 0:
        raise ValueError("bad file parameters")
    if stamp is None:
        stamp = int(time.time())
    frame_size = separation * layout.block
    groups = modulo | 1
    pointer = layout.pointer
    head = bytearray(frame_size)
    head[0:8] = layout.magic
    fields = (
        frame_size,
        threshold(frame_size, secondary),
        groups,
        layout.version,
        stamp,
        hash_method,
        layout.flags,
    )
    for n, value in enumerate(fields):
        head[8 + 4 * n : 12 + 4 * n] = (value & 0xFFFFFFFF).to_bytes(4, "big")
    head[0x24 : 0x24 + pointer] = frame_size.to_bytes(pointer, "big")
    head[layout.end_of_file : layout.end_of_file + pointer] = (
        frame_size * (groups + 1)
    ).to_bytes(pointer, "big")
    frame = bytearray(frame_size)
    frame[layout.kind : layout.kind + 4] = BASE.to_bytes(4, "big")
    frame[layout.used : layout.used + 4] = layout.base_header.to_bytes(4, "big")
    frame[layout.stamp : layout.stamp + 4] = (stamp & 0xFFFFFFFF).to_bytes(
        4, "big"
    )
    with io.open(path, "xb") as f:
        f.write(head)
        for _ in range(groups):
            f.write(frame)


HASH_BYTE = 0x1F  # low byte of the hash method in the header
LAYOUT = J3


def create_from(path, params, stamp):
    """Create a file from CREATE-FILE's `modulo,separation,secondary`."""
    create(path, LAYOUT, *[int(n) for n in params.split(",")], stamp=stamp)


def open(path, writable=False, clock=time.time):
    return File(path, J3, writable, clock)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["j3.py"] + sys.argv[1:]))
