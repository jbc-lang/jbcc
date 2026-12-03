"""Print a table of (name pointer, two numbers) entries from an ELF file:
wordtable.py FILE WORD

WORD is one name known to be in the table. In TAFC's compiler, jbccom,
`wordtable.py jbccom PARASENTENCE` prints the reserved words with their
token numbers and then the @ names with the number each one passes to
JLibEATFUNC_BI (a negative number is a constant the compiler writes
itself).
"""

import struct
import sys

path, word = sys.argv[1], sys.argv[2].encode()
data = open(path, 'rb').read()
(phoff,) = struct.unpack_from('<Q', data, 0x20)
phentsize, phnum = struct.unpack_from('<HH', data, 0x36)
segments = []
for i in range(phnum):
    kind, _, offset, vaddr, _, size, _, _ = struct.unpack_from(
        '<IIQQQQQQ', data, phoff + i * phentsize
    )
    if kind == 1:
        segments.append((offset, vaddr, size))


def name_at(vaddr):
    for offset, start, size in segments:
        if start <= vaddr < start + size:
            at = vaddr - start + offset
            text = data[at : data.index(b'\0', at)]
            if 0 < len(text) < 40 and all(32 <= c < 127 for c in text):
                return text.decode()
    return None


def pointer(at):
    return struct.unpack_from('<Q', data, at)[0]


SIZE = 16
text_at = data.index(b'\0' + word + b'\0') + 1
vaddr = next(
    text_at - offset + start
    for offset, start, size in segments
    if offset <= text_at < offset + size
)
at = data.find(struct.pack('<Q', vaddr))
if at < 0:
    raise SystemExit('no pointer to %s' % sys.argv[2])
while name_at(pointer(at - SIZE)):
    at -= SIZE
while name_at(pointer(at)):
    print(name_at(pointer(at)), *struct.unpack_from('<ii', data, at + 8))
    at += SIZE
