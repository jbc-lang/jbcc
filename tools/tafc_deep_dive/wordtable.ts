// A port of tools/tafc_deep_dive/wordtable.py.
//
// Print a table of (name pointer, two numbers) entries from an ELF file:
// wordtable.ts FILE WORD
//
// WORD is one name known to be in the table. In TAFC's compiler, jbccom,
// `wordtable.ts jbccom PARASENTENCE` prints the reserved words with their
// token numbers and then the @ names with the number each one passes to
// JLibEATFUNC_BI (a negative number is a constant the compiler writes
// itself).

import { readFileSync } from 'node:fs';

import { run_main, sys_exit } from '../tafc_crosscheck/argparse.ts';

function argv(index: number): string {
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error('IndexError: list index out of range');
  return value;
}

function main(): void {
  const [path, word] = [argv(1), Buffer.from(argv(2), 'utf8')];
  const data = readFileSync(path);
  const phoff = Number(data.readBigUInt64LE(0x20));
  const [phentsize, phnum] = [data.readUInt16LE(0x36), data.readUInt16LE(0x38)];
  // [offset, vaddr, size] of each loadable segment, as BigInts: the
  // pointers read from the table can be anything.
  const segments: [bigint, bigint, bigint][] = [];
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    const kind = data.readUInt32LE(at);
    const offset = data.readBigUInt64LE(at + 8);
    const vaddr = data.readBigUInt64LE(at + 16);
    const size = data.readBigUInt64LE(at + 32);
    if (kind === 1) segments.push([offset, vaddr, size]);
  }

  const name_at = (vaddr: bigint): string | null => {
    for (const [offset, start, size] of segments) {
      if (start <= vaddr && vaddr < start + size) {
        const at = Number(vaddr - start + offset);
        const end = data.indexOf(0, at);
        if (end < 0) throw new Error('ValueError: subsection not found');
        const text = data.subarray(at, end);
        if (0 < text.length && text.length < 40 && text.every((c) => 32 <= c && c < 127))
          return text.toString('latin1');
      }
    }
    return null;
  };

  const pointer = (at: number): bigint => {
    // struct.unpack_from counts a negative offset from the end
    return data.readBigUInt64LE(at < 0 ? data.length + at : at);
  };

  const SIZE = 16;
  const found = data.indexOf(Buffer.concat([Buffer.from([0]), word, Buffer.from([0])]));
  if (found < 0) throw new Error('ValueError: subsection not found');
  const text_at = BigInt(found + 1);
  const segment = segments.find(([offset, , size]) => offset <= text_at && text_at < offset + size);
  if (segment === undefined) throw new Error('StopIteration');
  const vaddr = text_at - segment[0] + segment[1];
  const packed = Buffer.alloc(8);
  packed.writeBigUInt64LE(vaddr);
  let at = data.indexOf(packed);
  if (at < 0) sys_exit(`no pointer to ${argv(2)}`);
  while (name_at(pointer(at - SIZE))) at -= SIZE;
  let name: string | null;
  while ((name = name_at(pointer(at)))) {
    process.stdout.write(`${name} ${data.readInt32LE(at + 8)} ${data.readInt32LE(at + 12)}\n`);
    at += SIZE;
  }
}

if (import.meta.main) await run_main(main);
