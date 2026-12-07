// Print a table of (name pointer, two numbers) entries from an ELF file:
//
//     bun tools/tafc_deep_dive/wordtable.ts FILE WORD
//
// WORD is one name known to be in the table. In TAFC's compiler, jbccom,
// `wordtable.ts jbccom PARASENTENCE` prints the reserved words with their
// token numbers and then the @ names with the number each one passes to
// JLibEATFUNC_BI (a negative number is a constant the compiler writes
// itself).

import { readFileSync } from 'node:fs';

import { type Command, parseCommandLine } from '../../src/command-line.ts';
import { fail, runTool } from '../tafc_crosscheck/tool.ts';

const COMMAND = {
  name: 'wordtable.ts',
  usage: 'FILE WORD',
  description: 'Print the (name, number, number) table of an ELF file that holds WORD.',
  options: {},
  positionals: { name: 'FILE WORD', min: 2, max: 2, help: 'The ELF file and one name known to be in the table.' },
} as const satisfies Command;

// Each entry: a pointer to the name, then two 32-bit numbers.
const ENTRY_SIZE = 16;

function main(): void {
  const { positionals } = parseCommandLine(COMMAND, process.argv.slice(2));
  const [file, wordText] = positionals as [string, string];
  const word = Buffer.from(wordText, 'utf8');
  const data = readFileSync(file);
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

  /** The short printable name at a virtual address, or null. */
  const nameAt = (vaddr: bigint): string | null => {
    for (const [offset, start, size] of segments) {
      if (start <= vaddr && vaddr < start + size) {
        const at = Number(vaddr - start + offset);
        const end = data.indexOf(0, at);
        if (end < 0) fail(`no end to the name at ${vaddr.toString(16)}`);
        const text = data.subarray(at, end);
        if (0 < text.length && text.length < 40 && text.every((c) => 32 <= c && c < 127)) {
          return text.toString('latin1');
        }
      }
    }
    return null;
  };

  /** The pointer at a file offset; a negative offset counts from the end. */
  const pointer = (at: number): bigint => data.readBigUInt64LE(at < 0 ? data.length + at : at);

  const found = data.indexOf(Buffer.concat([Buffer.from([0]), word, Buffer.from([0])]));
  if (found < 0) fail(`${wordText} is not in ${file}`);
  const textAt = BigInt(found + 1);
  const segment = segments.find(([offset, , size]) => offset <= textAt && textAt < offset + size);
  if (segment === undefined) fail(`${wordText} is not in a loadable segment`);
  const vaddr = textAt - segment[0] + segment[1];
  const packed = Buffer.alloc(8);
  packed.writeBigUInt64LE(vaddr);
  let at = data.indexOf(packed);
  if (at < 0) fail(`no pointer to ${wordText}`);
  while (nameAt(pointer(at - ENTRY_SIZE))) at -= ENTRY_SIZE;
  let name: string | null;
  while ((name = nameAt(pointer(at)))) {
    process.stdout.write(`${name} ${data.readInt32LE(at + 8)} ${data.readInt32LE(at + 12)}\n`);
    at += ENTRY_SIZE;
  }
}

if (import.meta.main) await runTool(main);
