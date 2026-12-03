"""Decode a relative jump table: jumptable.py LIB TABLE_VADDR COUNT BASE_CHAR"""

import struct
import sys

lib, table, count, base = (
    sys.argv[1],
    int(sys.argv[2], 16),
    int(sys.argv[3], 0),
    int(sys.argv[4], 0),
)
data = open(lib, 'rb').read()
(phoff,) = struct.unpack_from('<Q', data, 0x20)
phentsize, phnum = struct.unpack_from('<HH', data, 0x36)


def offset(vaddr):
    for i in range(phnum):
        t, f, off, va, pa, fs, ms, al = struct.unpack_from(
            '<IIQQQQQQ', data, phoff + i * phentsize
        )
        if t == 1 and va <= vaddr < va + fs:
            return vaddr - va + off
    raise SystemExit('no segment')


o = offset(table)
by = {}
for i in range(count):
    (rel,) = struct.unpack_from('<i', data, o + 4 * i)
    by.setdefault(table + rel, []).append(base + i)
for target, chars in sorted(by.items()):
    print(
        '%x: %s'
        % (
            target,
            ' '.join(chr(c) if 32 < c < 127 else '\\x%02x' % c for c in chars),
        )
    )
