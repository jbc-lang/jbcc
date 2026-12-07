// Decode a relative jump table in an ELF library (TAFC-DEEP-DIVE.md):
//
//     bun tools/tafc_deep_dive/jumptable.ts LIB TABLE_VADDR COUNT BASE_CHAR
//
// TABLE_VADDR is the table's address in hex; COUNT and BASE_CHAR are
// literals (0x9f, 36). Prints each target with the characters that reach it.

import { readFileSync } from 'node:fs';

import { type Command, parseCommandLine, usageError } from '../../src/command-line.ts';
import { fail, runTool } from '../tafc_crosscheck/tool.ts';
import { parseHex, parseLiteral } from './numbers.ts';

const COMMAND = {
  name: 'jumptable.ts',
  usage: 'LIB TABLE_VADDR COUNT BASE_CHAR',
  description: 'Decode a relative jump table: the characters that reach each target.',
  options: {},
  positionals: {
    name: 'LIB TABLE_VADDR COUNT BASE_CHAR',
    min: 4,
    max: 4,
    help:
      "The library file, the table's address in hex, the number of entries and the character " +
      'of the first entry (literals such as 0x9f or 36).',
  },
} as const satisfies Command;

/** A character as the table shows it: printable ASCII as itself. */
function shown(c: number): string {
  if (32 < c && c < 127) return String.fromCharCode(c);
  return c < 0 ? `\\x-${(-c).toString(16)}` : `\\x${c.toString(16).padStart(2, '0')}`;
}

function main(): void {
  const { positionals } = parseCommandLine(COMMAND, process.argv.slice(2));
  const [lib, tableText, countText, baseText] = positionals as [string, string, string, string];
  const number = (text: string, parse: (text: string) => number | null, what: string): number =>
    parse(text) ?? usageError(COMMAND, `${what} is not a number: '${text}'`);
  const table = number(tableText, parseHex, 'TABLE_VADDR');
  const count = number(countText, parseLiteral, 'COUNT');
  const base = number(baseText, parseLiteral, 'BASE_CHAR');
  const data = readFileSync(lib);
  const phoff = Number(data.readBigUInt64LE(0x20));
  const [phentsize, phnum] = [data.readUInt16LE(0x36), data.readUInt16LE(0x38)];

  /** The file offset of a virtual address, from the loadable segments. */
  const offset = (vaddr: number): number => {
    for (let i = 0; i < phnum; i++) {
      const at = phoff + i * phentsize;
      // A program header: type, flags, offset, vaddr, paddr, filesz, memsz, align.
      const type = data.readUInt32LE(at);
      const fileOffset = Number(data.readBigUInt64LE(at + 8));
      const start = Number(data.readBigUInt64LE(at + 16));
      const size = Number(data.readBigUInt64LE(at + 32));
      if (type === 1 && start <= vaddr && vaddr < start + size) return vaddr - start + fileOffset;
    }
    fail('no segment');
  };

  const at = offset(table);
  const byTarget = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const target = table + data.readInt32LE(at + 4 * i);
    let chars = byTarget.get(target);
    if (chars === undefined) byTarget.set(target, (chars = []));
    chars.push(base + i);
  }
  for (const [target, chars] of [...byTarget].sort((a, b) => a[0] - b[0])) {
    process.stdout.write(`${target.toString(16)}: ${chars.map(shown).join(' ')}\n`);
  }
}

if (import.meta.main) await runTool(main);
