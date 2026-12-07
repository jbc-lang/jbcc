// A port of tools/tafc_deep_dive/jumptable.py.
//
// Decode a relative jump table: jumptable.ts LIB TABLE_VADDR COUNT BASE_CHAR

import { readFileSync } from 'node:fs';

import { run_main, sys_exit } from '../tafc_crosscheck/argparse.ts';
import { pyIntBase } from './pyint.ts';

function argv(index: number): string {
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error('IndexError: list index out of range');
  return value;
}

function main(): void {
  const [lib, table, count, base] = [argv(1), pyIntBase(argv(2), 16), pyIntBase(argv(3), 0), pyIntBase(argv(4), 0)];
  const data = readFileSync(lib);
  const phoff = Number(data.readBigUInt64LE(0x20));
  const [phentsize, phnum] = [data.readUInt16LE(0x36), data.readUInt16LE(0x38)];

  const offset = (vaddr: number): number => {
    for (let i = 0; i < phnum; i++) {
      const at = phoff + i * phentsize;
      // '<IIQQQQQQ': type, flags, offset, vaddr, paddr, filesz, memsz, align
      const t = data.readUInt32LE(at);
      const off = Number(data.readBigUInt64LE(at + 8));
      const va = Number(data.readBigUInt64LE(at + 16));
      const fs = Number(data.readBigUInt64LE(at + 32));
      if (t === 1 && va <= vaddr && vaddr < va + fs) return vaddr - va + off;
    }
    sys_exit('no segment');
  };

  const o = offset(table);
  const by = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const rel = data.readInt32LE(o + 4 * i);
    const target = table + rel;
    if (!by.has(target)) by.set(target, []);
    by.get(target)!.push(base + i);
  }
  for (const [target, chars] of [...by].sort((a, b) => a[0] - b[0])) {
    const shown = chars.map((c) =>
      32 < c && c < 127
        ? String.fromCharCode(c)
        : `\\x${c < 0 ? '-' + (-c).toString(16).padStart(1, '0') : c.toString(16).padStart(2, '0')}`,
    );
    process.stdout.write(`${target.toString(16)}: ${shown.join(' ')}\n`);
  }
}

if (import.meta.main) await run_main(main);
